"""AOE outside-map captures and offline report-input handoff. See map_collect.md."""
import argparse
import csv
import json
import math
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid

from core import adb, get_app_version, get_device_model, get_pid
from cpu_frequency import FrequencyCapture, read_core_topology
from frequency_report import publish_frequency_view
from perfetto_frequency import PerfettoFrequencyCapture, add_frequency_options
from map_evidence import SKILL, action_names, digest, load, peak_evidence, publish, read, require, save, stats
from poco_rpc import execute


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUTPUT = ROOT/"output"
PILOT = OUTPUT/"map_pilot_20261123132838"
AB = OUTPUT/"map_prepare_flat_device_20261103_205441/backend-ab"
SCENES = ("still", "pan-normal", "zoom", "pan")
PACKAGE = "com.tencent.aoeyz"
UNITY = Path("G:/AOEYZ_Trunk/UnityEditorWin/WindowsEditor/Unity.exe")
CHINA = timezone(timedelta(hours=8))
FRAME_BUDGET_SETTLE_SECONDS = 4


def now():
    return datetime.now(CHINA)


def new_batch(args):
    folder = args.out or OUTPUT/"collect"/"map"/(args.command+"-"+now().strftime("%Y%m%d-%H%M%S-%f"))
    folder = folder.resolve()
    folder.mkdir(parents=True, exist_ok=False)
    print(folder, flush=True)
    return folder


def common_meta(key, scene, variant, rnd, model, serial, build, day):
    return dict(project="aoeyz", id=key, run_label=key, scene=scene, variant=variant, round=rnd,
                device=model, device_serial=serial, version=build, build=build, date=day,
                tools=["unity-profiler"], collection_ok=False, collection_errors=[])


def failed(folder, reason):
    path = folder/"meta.json"
    meta = read(path) if path.exists() else {}
    meta.update(collection_ok=False, collection_errors=[str(reason) or type(reason).__name__])
    save(path, meta)


def convert_many(raws, unity, logs):
    require(unity.is_file(), f"Unity editor missing: {unity}")
    logs.mkdir(exist_ok=True)
    # Independent project prevents lock conflicts with concurrent report/Timeline jobs.
    with tempfile.TemporaryDirectory(prefix="map-converter-", dir=logs) as working:
        repo = Path(working)
        project = repo/"unity-converter"
        for name in ("Assets", "Packages", "ProjectSettings"):
            shutil.copytree(ROOT/"unity-converter"/name, project/name)
        staged = []
        for i,raw in enumerate(raws):
            staged_raw = repo/f"input-{i}"/raw.name
            staged_raw.parent.mkdir()
            try:
                os.link(raw, staged_raw)
            except OSError:
                shutil.copyfile(raw, staged_raw)
            staged.append(staged_raw)
        subprocess.run([sys.executable, "-X", "utf8", str(SKILL/"scripts/pipeline.py"), "convert",
                        "--repo", str(repo), "--unity", str(unity), "--input", *map(str,staged),
                        "--out-log-dir", str(logs)], check=True)
        # An interrupted converter must never leave a partial pdata at the resume path.
        for staged_raw,raw in zip(staged,raws):
            for suffix in (".counters.json", ".pdata"):
                produced = staged_raw.with_suffix(suffix)
                if produced.exists():
                    produced.replace(raw.with_suffix(suffix))


def convert(raw, unity):
    convert_many([raw],unity,raw.parent/"conversion")


def finish(folder, unity):
    with (folder/".finish.lock").open("a+b") as lock:
        lock.seek(0)
        if os.name=="nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest = folder/"report-input.json"
        if manifest.exists():
            publish_frequency_view(manifest)
            return manifest
        meta = read(folder/"meta.json")
        require(meta.get("capture_verified") is True, "Capture or restoration has not been verified")
        raw = folder/meta["raw_name"]
        require(raw.name == meta["raw_name"] and raw.suffix==".raw", "Invalid raw filename in recording")
        try:
            require(digest(raw) == meta["expected_sha256"][raw.name], "Raw checksum mismatch")
            if not raw.with_suffix(".pdata").is_file():
                convert(raw, unity)
            publish(folder, meta, raw)
        except BaseException as error:
            failed(folder,error)
            raise
        publish_frequency_view(manifest)
    print(manifest, flush=True)
    return manifest


def validate_route(scene, events, before):
    require(before["defaultLayer"] == (scene != "pan"), "Wrong route layer")
    require(abs(before["size"]-{"zoom":32,"pan":81,"pan-normal":36}[scene])<0.1, "Wrong starting height")
    lookup = {e["phase"]: e for e in events}
    origin = (before["gridX"], before["gridY"])
    names = action_names(scene)
    destination = None
    for i, name in enumerate(names):
        a = lookup[name]
        b = events[events.index(a)+1]
        if scene == "zoom":
            low, high = (32, 170) if i % 2 == 0 else (170, 32)
            require(abs(a["size"]-low)<0.1 and abs(b["size"]-high)<0.1 and a["iconLayer"] != b["iconLayer"],
                    f"Zoom endpoint/layer mismatch: {name}")
        else:
            start, end = (a["gridX"], a["gridY"]), (b["gridX"], b["gridY"])
            if destination is None:
                destination = end
            expected = before["size"]
            require(origin != destination and (start,end)==((origin,destination) if i%2==0 else (destination,origin))
                    and abs(a["size"]-expected)<0.1 and abs(b["size"]-expected)<0.1
                    and a["iconLayer"]==b["iconLayer"]==before["iconLayer"], f"Pan endpoint/layer mismatch: {name}")


def history_meta(src):
    if (src/"pilot.raw").exists() and (src/"device.json").exists():
        exp, state = read(src/"experiment.json"), read(src/"device.json")
        before, restored = read(src/"before.json"), read(src/"restored.json")
        require(state["running"] is False and not any(state.get(k) for k in
                ("error", "powerError", "stopError", "cameraError")), "Incomplete pilot")
        require(all(before[k]==restored[k] for k in ("x","y","size","power","binary","profiler","log")),
                "Pilot restoration mismatch")
        day = datetime.strptime(exp["run"].split("_")[-1][:8], "%Y%m%d").date().isoformat()
        meta = common_meta(exp["run"]+"-still", "still", "pilot", 1, before["model"],
                           exp["device"], exp["version"], day)
        meta.update(raw_name="pilot.raw", targetFps=state["fps"], events=state["samples"],
                    marker_id="pilot", marker_mode="per-frame", before=before, restored=restored,
                    expected_sha256=read(src/"index.json")["hashes"])
    else:
        cap, state = read(src/"capture.json"), read(src/"result.json")
        exp = read(src.parent.parent/"experiment.json")
        before, after = read(src/"before.json"), read(src/"after.json")
        case, scene = cap["id"], cap["scenario"]
        side = read(src/(case+".capture.json"))
        require(case==state["id"]==side["id"] and side["scenario"]==scene and scene in SCENES[1:]
                and state["success"] is True and state["running"] is False and state["phase"]=="end"
                and not state.get("error") and not (state["power"] or state["powerActive"]),
                f"Failed or mismatched recording: {case}")
        for snapshot in (before, after):
            r = snapshot["runtime"]
            require(r["scene"]=="OutsideScene" and r["fps"]==state["targetFps"] and not
                    (r["binary"] or r["active"] or r["power"] or r["loading"]), "Route conditions failed")
            require(cap["backend"] in ("legacy","flat") and bool(r.get("flat"))==(cap["backend"]=="flat"),
                    "Backend label disagrees with runtime")
        validate_route(scene, state["events"], before["runtime"])
        device = exp["device"]
        day = datetime.fromtimestamp(before["thermal"]["time"], CHINA).date().isoformat()
        meta = common_meta(exp["runId"]+"-"+case, scene, cap["backend"], side["round"], device["model"],
                           device["serial"], device["version"], day)
        meta.update(raw_name=case+".raw", targetFps=state["targetFps"], events=state["events"],
                    marker_id=case, marker_mode="boundary", before=before, after=after,
                    expected_sha256={case+".raw":cap["rawSHA256"]})
    meta.update(mode="historical-replay", original_directory=str(src))
    return meta


def replay(args):
    batch = new_batch(args)
    sources = args.source or [PILOT, *(AB/(s+"-"+v) for s in SCENES[1:] for v in ("legacy","flat"))]
    for src in sources:
        src = src.resolve()
        folder = batch/src.name
        folder.mkdir()
        try:
            meta = history_meta(src)
            save(folder/"meta.json", meta)
            raw = src/meta["raw_name"]
            for f in (raw, raw.with_suffix(".pdata"), raw.with_suffix(".counters.json")):
                if f == raw or (f.exists() and not args.reconvert):
                    shutil.copyfile(f, folder/f.name)
            # A reconversion is a new derived file. Source raw identity remains compulsory.
            if args.reconvert:
                meta["original_sha256"] = meta["expected_sha256"]
                meta["expected_sha256"] = {raw.name:meta["original_sha256"][raw.name]}
            meta["capture_verified"] = True
            save(folder/"meta.json", meta)
            finish(folder, args.unity)
        except BaseException as error:
            failed(folder, error)
            raise
    summarize(batch)


def summarize(batch):
    """One row per committed recording, including its relative manifest path."""
    rows = []
    peaks = []
    for manifest in sorted(batch.glob("*/report-input.json")):
        folder = manifest.parent
        m, meta = read(manifest), read(folder/"meta.json")
        with (folder/"action-frames.csv").open(encoding="utf-8",newline="") as stream:
            frames = [(int(r["displayFrame"]),float(r["frameMs"])) for r in csv.DictReader(stream)]
        ms = [v for _,v in frames]
        require(len(ms)==sum(p["lastFrame"]-p["firstFrame"]+1 for p in m["phases"]), "CSV and phases disagree")
        s = stats(ms)
        peak = frames[ms.index(s["maxMs"])][0]
        phase = next(p["name"] for p in m["phases"] if p["firstFrame"] <= peak <= p["lastFrame"])
        relative = manifest.relative_to(batch).as_posix()
        peaks.append(dict(id=m["id"], manifest=relative, phase=phase,
                          **peak_evidence(folder/m["sources"]["unity"]["pdata"],peak)))
        row = {k:m[k] for k in ("scene","variant","round","build","date","targetFps")}
        rows.append(dict(**row, mode=meta["mode"], frames=len(ms), seconds=s["totalMs"]/1000,
                         meanMs=s["meanMs"], p50Ms=s["p50"], p95Ms=s["p95"], p99Ms=s["p99"],
                         peakMs=s["maxMs"], peakFrame=peak,
                         overBudgetFrames=sum(v>1000/m["targetFps"] for v in ms),
                         manifest=relative))
    require(rows,"No complete recordings in batch")
    out = batch/"recordings.csv"
    with tempfile.NamedTemporaryFile(mode="w", dir=batch, delete=False, newline="", encoding="utf-8-sig") as tmp:
        writer = csv.DictWriter(tmp,fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    Path(tmp.name).replace(out)
    save(batch/"peak-frames.json",peaks)
    print(out,flush=True)


def device_cmd(serial, *args):
    return adb(*args, device=serial, check=True, capture=True).stdout.strip()


def preflight(serial, batch):
    devices = adb("devices", "-l", check=True, capture=True).stdout
    online = [parts[0] for line in devices.splitlines() if len(parts:=line.split())>=2 and parts[1]=="device"]
    if not serial:
        require(len(online)==1, f"Select one online device with --device: {online}")
        serial = online[0]
    if serial not in online:
        require(device_cmd(serial,"get-state")=="device", f"Device unavailable: {serial}")
    windows = device_cmd(serial, "shell", "dumpsys", "window")
    power = device_cmd(serial, "shell", "dumpsys", "power")
    policy = device_cmd(serial, "shell", "dumpsys", "window", "policy")
    state = dict(serial=serial, model=get_device_model(serial), version=get_app_version(PACKAGE,serial),
                 pid=get_pid(PACKAGE,serial), focus=re.findall(r"mCurrentFocus=([^\r\n]+)", windows),
                 awake="mWakefulness=Awake" in power, secureKeyguard=bool(re.search(r"\bsecure=true",policy)),
                 keyguardShowing=bool(re.search(r"\bshowing=true|\bmIsShowing=true",policy)))
    save(batch/"preflight.json",state)
    require(state["awake"] and not state["keyguardShowing"] and any(PACKAGE+"/" in w for w in state["focus"]),
            f"Unlock the device and foreground {PACKAGE}: {state}")
    require(state["pid"] and state["version"], f"Game is not running: {state}")
    return state


@contextmanager
def connection(serial):
    for entry in device_cmd(serial, "forward", "--list").splitlines():
        fields = entry.split()
        if len(fields)==3 and fields[0]==serial and fields[2]=="tcp:5001" and fields[1].startswith("tcp:"):
            yield int(fields[1][4:])
            return
    # Some adb builds create tcp:0 successfully without printing the assigned port.
    with socket.socket() as available:
        available.bind(("127.0.0.1",0))
        port = available.getsockname()[1]
    device_cmd(serial, "forward", "--no-rebind", f"tcp:{port}", "tcp:5001")
    try:
        yield port
    finally:
        device_cmd(serial, "forward", "--remove", f"tcp:{port}")


SNAPSHOT = """local p=CS.UnityEngine.Profiling.Profiler; local a=CS.UnityEngine.Application
local w=CS.AOE.GameCore.Performance; local outdoor=mgr.outsideMap and mgr.outsideMap.IsInOutside
local r={package=a.identifier,focused=a.isFocused,version=a.version,scene=mgr.scene:GetCurSceneName(),
 outside=outdoor or false,loading=mgr.scene:Loading(),binary=p.enableBinaryLog,log=p.logFile or '',
 profiler=p.enabled,fps=a.targetFrameRate,power=w:IsPowerSavingModeOpen(),active=w:IsInPowerSavingMode()}
if outdoor then local c=mgr.mapVisual.CameraCtrl;r.x,r.y=c:GetCurrentViewPosGridXY()
 r.size=mgr.infiniteZoomMgr.CameraCtrl:GetCameraSize(InfiniteZoomCamera.OutSide)
 r.iconLayer=mgr.infiniteZoomMgr:GetIconLayerLevel() end
return require('rapidjson').encode(r)"""


def snapshot(port):
    return json.loads(execute(SNAPSHOT, port, 8))


def touch_stroke(serial, stroke, screenshot, port, status):
    """One Android touch gesture. Hold briefly at the end so release doesn't fling the map."""
    x0,y0,x1,y1 = stroke
    assert all(type(v) is int and 0 <= v < 20000 for v in stroke)
    point = lambda n: (round(x0+(x1-x0)*n/16), round(y0+(y1-y0)*n/16))
    commands = [f"cmd input touchscreen motionevent DOWN {x0} {y0}",
                f"trap 'cmd input touchscreen motionevent CANCEL {x1} {y1}' EXIT"]
    for step in range(1,17):
        x,y = point(step)
        commands.extend([f"cmd input touchscreen motionevent MOVE {x} {y}", "sleep 0.017"])
    commands += ["sleep 1.5" if screenshot else "sleep 0.16",
                 f"cmd input touchscreen motionevent UP {x1} {y1}", "trap - EXIT"]
    with subprocess.Popen(["adb","-s",serial,"shell"," && ".join(commands)],
                          stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as proc:
        if screenshot:
            deadline = time.monotonic()+3
            while proc.poll() is None and time.monotonic()<deadline:
                hidden = execute(status+"local ui=mgr.mapVisual.UIMgr; return ui.cameraDragNameplateHidden and ui:_IsPrimaryPointerPressed() and 'hidden' or 'visible' end",port,4)
                if hidden == "hidden":
                    png = subprocess.check_output(["adb","-s",serial,"exec-out","screencap","-p"],timeout=10)
                    if png.startswith(b"\x89PNG") and png.rstrip().endswith(b"IEND\xaeB\x60\x82") and proc.poll() is None:
                        screenshot.write_bytes(png)
                    break
                time.sleep(.025)
        _, stderr = proc.communicate(timeout=10)
        if proc.returncode:
            detail = stderr.decode("utf-8",errors="replace").strip()
            if "INJECT_EVENTS" in detail:
                raise RuntimeError("Android denied INJECT_EVENTS. Enable USB debugging (Security settings) on the test device.")
            raise RuntimeError(f"Android touch injection failed: {detail}")


def record_timings(folder, scene, meta, state):
    events = state["events"]
    expected = ["still","end"] if scene=="still" else ["out","back","end"]
    if scene=="zoom" and meta["route"].get("fullZoom"):
        expected = [f"cycle-{i}-{way}" for i in range(1,meta["route"]["zoomCycles"]+1)
                    for way in ("out","back")] + ["end"]
    if meta["route"].get("panCycles",1)>1:
        expected = [f"round-{i}-{way}" for i in range(1,meta["route"]["panCycles"]+1)
                    for way in ("out","back")] + ["end"]
    if "settleSeconds" in meta["route"]:
        expected.insert(-1, "settle")
    require([e["phase"] for e in events]==expected, "Incomplete action boundaries")
    values = state["frameMs"]
    if scene=="still" and "stillFrames" in meta["route"]:
        require(len(values)==meta["route"]["stillFrames"],"Wrong stationary sample count")
    start = events[0]["frame"]
    require(len(values)==events[-1]["frame"]-start and all(math.isfinite(v) and v>0 for v in values),
            "Incomplete or invalid game-frame timings")
    counters = state.get("renderCounters",{})
    columns = ("drawCalls","batches","setPassCalls","triangles","vertices") if counters else ()
    for name in columns:
        require(len(counters[name])==len(values) and all(type(v) is int for v in counters[name]),
                f"Incomplete render counter: {name}")
    meta["renderCounters"] = dict(source="UnityEngine.FrameTimingManager", deviceFrameColumn="startDeviceFrame",
                                  status={k: ("observed" if any(v>0 for v in counters[k]) else "noPositiveSamples")
                                          for k in columns})
    gc_fields = [k for k in ("gcCollections","managedHeapUsedBytes") if k in state]
    for k in gc_fields:
        require(len(state[k])==len(values) and all(type(v) is int and v>=0 for v in state[k]),f"Invalid {k}")
    meta["gc"] = {k: (sum(state[k]) if k=="gcCollections" else {"min":min(state[k]),"max":max(state[k])})
                  for k in gc_fields}
    phases = {}
    with (folder/"frames.csv").open("w",newline="",encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(("phase","startDeviceFrame","endDeviceFrame","elapsedMs",*columns,*gc_fields))
        for event, following in zip(events,events[1:]):
            first, end = event["frame"], following["frame"]
            require(first < end, "Empty action phase")
            for frame in range(first,end):
                i = frame-start
                writer.writerow((event["phase"],frame,frame+1,values[i],
                                 *(counters[k][i] if counters[k][i]>=0 else None for k in columns),
                                 *(state[k][i] for k in gc_fields)))
            phases[event["phase"]] = stats(values[first-start:end-start])
    result = stats(values)
    meta.update(collection_ok=not bool(meta.get("raw_name")), targetFps=state["targetFps"],
                events=events, phaseStats=phases, actionNames=expected[:-1], frame_count=len(values))
    save(folder/"meta.json",meta)
    return dict(scene=scene,frames=len(values),targetFps=state["targetFps"],meanMs=result["meanMs"],
                p95Ms=result["p95"],peakMs=result["maxMs"],file=folder.name+"/frames.csv")


def capture_one(args, folder, key, scene, device, port, *, frame_budget=None, round_number=1):
    folder.mkdir()
    meta = common_meta(key, scene, args.variant, round_number, device["model"], device["serial"], device["version"],
                       now().date().isoformat())
    want_raw = not args.timings_only
    meta.update(mode="live" if want_raw else "game-frame-timing", tools=["unity-profiler"] if want_raw else [])
    if want_raw:
        meta.update(raw_name=scene+".raw",marker_id=key,marker_mode="boundary")
    save(folder/"meta.json",meta)
    status = "local s=MapPerfCollector; if s and s.id=='"+key+"' then "
    frequency = None
    try:
        before = snapshot(port)
        meta["before"] = before
        save(folder/"meta.json",meta)
        require(before["focused"] and before["package"]==PACKAGE and before["outside"] and not before["loading"]
                and before["scene"]=="OutsideScene" and not before["binary"] and not before["log"],
                f"Outside map not ready: {before}")
        is_pan = scene in ("pan","pan-normal")
        cfg = dict(id=key, scene=scene, package=PACKAGE, raw=want_raw,
                   origin=args.center if scene=="zoom" and args.center else args.origin, destination=args.destination)
        cfg["mapScreenshot"] = want_raw
        if is_pan:
            cfg["panCycles"] = args.pan_cycles
            if getattr(args, "warmup_pan", False):
                cfg["warmupPan"] = True
        if (is_pan or scene=="still") and args.center is not None:
            cfg["center"] = args.center
        if (is_pan or scene=="still") and args.height is not None:
            cfg["height"] = args.height
        if scene=="still" and args.still_frames is not None:
            cfg["stillFrames"] = args.still_frames
        if scene=="zoom" and args.full_zoom:
            cfg.update(fullZoom=True,zoomCycles=args.zoom_cycles)
        meta["route"] = {k: cfg[k] for k in ("center","origin","destination","height","stillFrames","panCycles","fullZoom","zoomCycles") if k in cfg}
        if frame_budget is not None:
            cfg["frameBudget"] = meta["frameBudget"] = frame_budget
            cfg["settleSeconds"] = meta["route"]["settleSeconds"] = FRAME_BUDGET_SETTLE_SECONDS
            cfg["touchPan"] = bool(getattr(args,"touch_pan",False))
            cfg["gameDrag"] = bool(getattr(args,"game_drag",False))
            if cfg["touchPan"]:
                meta["route"]["input"]="GestureSimulator.Drag3D" if cfg["gameDrag"] else "Android touchscreen"
            else:
                meta["route"]["input"]="MoveToWorldPosWithSize"
                cfg["secondsPerLeg"] = meta["route"]["secondsPerLeg"] = getattr(args, "seconds_per_leg", 4)
        mode = getattr(args, "frequency_mode", None)
        if mode is None:  # Existing experiment adapters pass the original boolean flags.
            mode = "perfetto" if getattr(args, "perfetto_frequency", False) else (
                "native" if getattr(args, "cpu_frequency", True) else "off")
        use_perfetto = mode == "perfetto"
        if mode != "off":
            topology = read_core_topology(device["serial"])
            if topology:
                meta["cpuTopology"] = topology
        if use_perfetto:
            frequency = PerfettoFrequencyCapture(device["serial"], folder)
            meta["perfettoFrequency"] = {"status": "starting", "remote": frequency.remote}
            save(folder/"meta.json", meta)
            try:
                frequency.start()
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                meta["perfettoFrequency"].update(status="unavailable", reason=str(error))
                save(folder/"meta.json", meta)
                raise
            cfg["cpuFrequency"] = True
        elif mode == "native":
            try:
                pid = get_pid(PACKAGE, device["serial"])
                frequency = FrequencyCapture(device["serial"], folder, pid)
                frequency.start()
                cfg["cpuFrequency"]=True
            except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                meta["cpuFrequency"]={"status":"unavailable","reason":str(error)}
                print(f"CPU sampler unavailable: {error}",flush=True)
        code = load(HERE/"map_capture.lua").replace("__CONFIG__", json.dumps(cfg))
        try:
            require(execute(code,port,10)==key,"Poco did not acknowledge capture")
            deadline = time.monotonic()+60+6*cfg.get("zoomCycles",0)+2*cfg.get("secondsPerLeg",4)*cfg.get("panCycles",0)
            if cfg.get("touchPan"):
                deadline += 100*(cfg["panCycles"]+1)
            while True:
                progress = execute(status+"return not s.running and 'done' or s.awaitingMapCheck and 'map-check' or s.canPhotographDrag and not s.dragPhotoFrame and 'drag-photo' or s.stroke and s.strokeAck~=s.strokeId and 'touch' or 'busy' end",port,8)
                if progress=="done":
                    break
                if cfg.get("touchPan") and progress=="touch":
                    stroke = json.loads(execute(status+"return require('rapidjson').encode({id=s.strokeId,points=s.stroke,warmup=not s.measuring}) end",port,5))
                    shot = folder/"map-drag.png" if want_raw and stroke["warmup"] and not (folder/"map-drag.png").exists() else None
                    touch_stroke(device["serial"], stroke["points"], shot, port, status)
                    token = int(stroke["id"])
                    require(execute(status+f"if s.running and s.strokeId=={token} then s.strokeAck={token}; return 'ok' end end",port,5)=="ok", "Lost touch request")
                    continue
                require(progress in ("map-check","drag-photo","busy"), "Lost capture state")
                require(time.monotonic()<deadline, "Capture timeout")
                if progress in ("drag-photo","map-check"):
                    if progress=="map-check" and cfg.get("touchPan"):
                        require((folder/"map-drag.png").is_file(), "Missing warmup screenshot with press and hidden nameplates")
                    png = subprocess.check_output(["adb","-s",device["serial"],"exec-out","screencap","-p"],timeout=12)
                    start = png.index(b"\x89PNG\r\n\x1a\n")
                    require(png.rstrip().endswith(b"IEND\xaeB\x60\x82"),"Incomplete device screenshot")
                    if progress=="drag-photo":
                        accepted=execute(status+"if not s.startAttempted and s.canPhotographDrag and mgr.mapVisual.UIMgr.cameraDragNameplateHidden then s.dragPhotoFrame=U3D.Time.frameCount; return 'ok' end end",port,6)
                        if accepted=="ok":
                            (folder/"map-drag.png").write_bytes(png[start:])
                        continue
                    (folder/"map-before.png").write_bytes(png[start:])
                    if cfg.get("gameDrag"):
                        done_file=execute(status+"if not s.startAttempted and not mgr.mapVisual.UIMgr.cameraDragNameplateHidden then s.stillPhotoFrame=U3D.Time.frameCount; s.mapChecked=true; return s.raw..'.done' end end",port,6)
                        require(isinstance(done_file,str) and done_file.endswith("/map_perf/"+key+".raw.done"), "Lost screenshot gate")
                        # During raw capture the host waits outside Unity. It sends no Poco queries or screenshot requests.
                        wait_cmd="while [ ! -f "+shlex.quote(done_file)+" ]; do sleep 2; done"
                        subprocess.run(["adb","-s",device["serial"],"shell",wait_cmd],timeout=90*(cfg["panCycles"]*2+1),check=True)
                    else:
                        require(execute(status+"s.mapChecked=true; return 'ok' end",port,6)=="ok","Lost map-check state")
                time.sleep(0.04 if cfg.get("touchPan") else 0.5)
            state = json.loads(execute(status+"return require('rapidjson').encode(s) end",port,8))
        except BaseException:
            execute(status+"s.cancelled=true end; return true",port,6)
            raise
        if use_perfetto:
            try:
                source = frequency.finish(state.get("frequencyAnchors") or {}, state.get("events", []))
                meta.setdefault("sources", {})["perfetto"] = source
                meta["tools"].append("perfetto")
                meta["perfettoFrequency"] = {"status": "ok", "config": "cpu-frequency.pbtxt"}
            except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
                meta["perfettoFrequency"].update(status="incomplete", reason=str(error))
            save(folder/"meta.json", meta)
        elif cfg.get("cpuFrequency"):
            try:
                meta["cpuFrequency"]=frequency.finish(state.get("frequencyAnchors") or {},state.get("events",[]),meta.get("cpuTopology"))
            except (OSError,RuntimeError,ValueError,KeyError,subprocess.SubprocessError) as error:
                meta["cpuFrequency"]={"status":"incomplete","reason":str(error)}
                print(f"CPU sidecar incomplete: {error}",flush=True)
        restored = snapshot(port)
        meta.update(restored=restored, events=state.get("events",[]))
        if state.get("capturedAtUnix"):
            captured = datetime.fromtimestamp(state["capturedAtUnix"], CHINA)
            meta.update(capturedAt=captured.isoformat(timespec="seconds"), date=captured.date().isoformat())
        if cfg.get("touchPan"):
            meta["touchLegs"] = state.get("touchLegs",[])
            meta["nameplatesRestoredAfterSettle"] = state.get("nameplatesRestoredAfterSettle")
            if (folder/"map-drag.png").is_file(): meta["dragScreenshot"]="map-drag.png"
            if cfg.get("gameDrag") and want_raw:
                meta["screenshotFrames"]={k:state.get(k) for k in ("dragPhotoFrame","stillPhotoFrame","rawStartFrame")}
        if frame_budget is not None:
            meta["budgetBefore"] = state.get("budgetBefore")
            meta["budgetRestored"] = state.get("budgetRestored")
            meta["budgetChecks"] = state.get("budgetChecks", 0)
        meta["uiGuard"] = state.get("uiGuard",{})
        if cfg["mapScreenshot"]:
            meta["mapScreenshot"] = "map-before.png"
        if "center" in state:
            meta["centerSample"] = state["center"]
        if "zoomRange" in state:
            meta["zoomRange"] = state["zoomRange"]
        save(folder/"meta.json",meta)
        require(state.get("success") is True and state["id"]==key and all(before[k]==restored[k] for k in
                ("x","y","power","profiler","binary","log")) and abs(before["size"]-restored["size"])<0.1,
                f"Action or restoration failed: {state.get('error') or state.get('stopError') or state.get('powerError') or state.get('cameraError') or state.get('budgetError')}")
        if frame_budget is not None:
            require(meta["budgetBefore"] is not None and meta["budgetRestored"] == meta["budgetBefore"],
                    "FrameBudget configuration was not restored")
            require(meta["budgetChecks"] == len(state["frameMs"]), "Incomplete per-frame budget checks")
            for event in meta["events"]:
                require("pendingMapTasks" in event and event.get("budgetEnabled") == frame_budget["enabled"],
                        f"Missing frame-end budget snapshot: {event['phase']}")
                if frame_budget["enabled"]:
                    require(event["poolMs"] >= 0 and event["managers"],
                            f"Shared budget was inactive at {event['phase']}")
                    require(event["poolMs"] <= frame_budget["maxSharedBudgetMs"],
                            f"Shared budget exceeded its cap at {event['phase']}: {event['poolMs']} ms")
        require(meta["uiGuard"].get("measuredIntervals")==len(state["frameMs"]), "Incomplete MessageBox guard coverage")
        row = record_timings(folder,scene,meta,state)
        if want_raw:
            remote = state["raw"]
            require(remote.endswith("/map_perf/"+key+".raw"), "Unexpected raw path")
            meta["device_raw"] = remote
            save(folder/"meta.json",meta)
            local = folder/meta["raw_name"]
            try:
                device_cmd(device["serial"],"pull","-z","lz4",remote,str(local))
            except RuntimeError:
                device_cmd(device["serial"],"pull",remote,str(local))
            checksum = device_cmd(device["serial"],"shell","sha256sum",remote).split()[0]
            require(digest(local)==checksum, "Pulled raw checksum mismatch")
            meta.update(capture_verified=True,expected_sha256={local.name:checksum})
            save(folder/"meta.json",meta)
            print(f"Raw ready: {local}",flush=True)
        if use_perfetto:
            require(meta["perfettoFrequency"]["status"] == "ok", str(meta["perfettoFrequency"]))
        return row
    except BaseException as error:
        failed(folder,error)
        raise
    finally:
        if frequency is not None:
            try:
                frequency.close()
            except (OSError,RuntimeError,subprocess.SubprocessError) as error:
                print(f"CPU sampler cleanup {frequency.remote}: {error}",flush=True)


def live(args):
    batch = new_batch(args)
    device = preflight(args.device,batch)
    with connection(device["serial"]) as port:
        if args.command=="probe":
            state = snapshot(port)
            save(batch/"runtime.json",state)
            require(state["package"]==PACKAGE and state["outside"] and state["focused"] and not state["loading"]
                    and state["scene"]=="OutsideScene" and not state["binary"] and not state["log"], str(state))
            print(state)
            return
        group = uuid.uuid4().hex
        with (batch/"recordings.csv").open("w",encoding="utf-8-sig",newline="") as stream:
            writer = csv.DictWriter(stream,fieldnames=("scene","frames","targetFps","meanMs","p95Ms","peakMs","file"))
            writer.writeheader()
            for scene in dict.fromkeys(args.scene or SCENES):
                row = capture_one(args,batch/scene,f"map-{group}-{scene}",scene,device,port)
                writer.writerow(row)
                stream.flush()
    print(batch/"recordings.csv",flush=True)
    if not args.timings_only:
        raws = [batch/s/(s+".raw") for s in dict.fromkeys(args.scene or SCENES)]
        convert_many(raws, args.unity, batch/"conversion")
        for raw in raws:
            finish(raw.parent,args.unity)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("probe","live","replay","finish","summary"):
        q = sub.add_parser(name)
        if name in ("live","probe","replay"):
            q.add_argument("--out", type=Path, help="New batch directory")
        if name in ("live","replay","finish"):
            q.add_argument("--unity", type=Path, default=UNITY)
        if name in ("live","probe"):
            q.add_argument("--device")
        if name=="live":
            add_frequency_options(q)
            q.add_argument("--still-frames",type=int,help="Exact number of stationary frame intervals")
            q.add_argument("--timings-only", action="store_true", help="Explicitly skip the Unity raw")
            q.add_argument("--pan-cycles", type=int, default=1, help="Pan round trips in a single recording")
            q.add_argument("--scene", choices=SCENES, nargs="+")
            q.add_argument("--variant", default="current", help="Descriptive label for the installed build/configuration")
            q.add_argument("--origin", nargs=2, type=int, default=[703,543])
            q.add_argument("--destination", nargs=2, type=int, default=[655,533])
            q.add_argument("--center", nargs=2, type=int, help="Visit this pressure-scene grid before positioning at the origin")
            q.add_argument("--height", type=float, help="Camera size for a fixed-height pan")
            q.add_argument("--full-zoom", action="store_true", help="Use the live outdoor camera minimum and maximum")
            q.add_argument("--zoom-cycles", type=int, default=1, help="Full low-high-low cycles in the same recording")
        if name=="replay":
            q.add_argument("--source", nargs="+", type=Path, help="Pilot directory or individual backend-ab case directories")
            q.add_argument("--reconvert", action="store_true", help="Rebuild pdata/counters from original raw")
        if name=="finish":
            q.add_argument("folder", type=Path, help="Resume a verified capture after a conversion failure")
        if name=="summary":
            q.add_argument("folder", type=Path, help="Batch directory containing per-recording subdirectories")
    args = p.parse_args()
    if args.command=="live" and (args.origin==args.destination or not args.variant.strip()):
        p.error("Choose distinct pan endpoints and a nonempty variant")
    if args.command=="live" and args.still_frames is not None and args.still_frames<=0:
        p.error("--still-frames must be positive")
    if args.command=="live" and (args.pan_cycles<1 or args.zoom_cycles < 1 or (args.zoom_cycles != 1 and not args.full_zoom)
                                 or (args.full_zoom and args.scene and "zoom" not in args.scene)):
        p.error("Use --scene zoom --full-zoom with a positive number of --zoom-cycles")
    if args.command=="live" and (args.height is not None or args.center is not None):
        if not any(s in ("still","pan","pan-normal") for s in (args.scene or SCENES)):
            p.error("Use a stationary or pan scene with fixed-height routes")
        if args.height is not None and not (math.isfinite(args.height) and args.height>0):
            p.error("--height must be finite and positive")
    if args.command=="replay":
        replay(args)
    elif args.command=="finish":
        folder = args.folder.resolve()
        finish(folder,args.unity)
    elif args.command=="summary":
        summarize(args.folder.resolve())
    else:
        live(args)


if __name__=="__main__":
    main()

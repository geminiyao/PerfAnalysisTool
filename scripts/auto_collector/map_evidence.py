"""Validate action boundaries in the Unity Main Thread and publish one recording."""
import csv
import hashlib
import heapq
import json
import math
import os
from pathlib import Path
import struct
import sys
import tempfile


# Shared v7 reader, converter and Poco client supplied by unity-device-profiler.
_bundled_skill = Path(__file__).resolve().parents[2] / ".agents/skills/unity-device-profiler"
SKILL = Path(os.environ.get("UNITY_DEVICE_PROFILER", _bundled_skill if _bundled_skill.is_dir()
                           else Path.home() / ".codex/skills/unity-device-profiler"))
sys.path.insert(0, str(SKILL / "scripts"))
from analyze_pdata import Pdata, ismain, stats


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load(path):
    return path.read_text(encoding="utf-8-sig")


def read(path):
    return json.loads(load(path))


def save(path, value):
    # The public manifest is the commit point. All data and meta are closed first.
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            stream.close()
            temp.unlink()
            raise
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def digest(path):
    require(path.is_file() and path.stat().st_size > 0, f"Missing or empty source: {path}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def action_names(scene):
    if scene == "still":
        return ["still"]
    prefix, repeats = ("cycle", 2) if scene == "zoom" else ("round", 3)
    return [f"{prefix}-{i}-{way}" for i in range(1, repeats+1) for way in ("out", "back")]


def scan(path, marker_id):
    data = Pdata(path)
    require(not data.trailingBytes and data.frames and data.offset >= 0, "Invalid pdata frame table")
    prefix = f"UP_PHASE|{marker_id}|"
    markers = {i: name[len(prefix):] for i, name in enumerate(data.names) if name.startswith(prefix)}
    loop = data.names.index("PlayerLoop")
    frames, hits = {}, []
    for num, frame in enumerate(data.frames, data.offset + 1):
        valid_loop = False
        for thread, at, count in frame["threads"]:
            if not ismain(data.threads[thread]):
                continue
            for idx, ms, _ in struct.iter_unpack("<ifi", memoryview(data.data)[at:at+12*count]):
                if idx == loop and ms > 0:
                    valid_loop = True
                if idx in markers:
                    hits.append((num, markers[idx]))
        ms = frame["ms"]
        frames[num] = ms if valid_loop and math.isfinite(ms) and ms > 0 else None
    require(hits, "No matching Main Thread phase samples")
    return data.offset, frames, hits


def action_ranges(meta, frames, hits):
    events = meta["events"]
    names = meta.get("actionNames") or action_names(meta["scene"])
    if meta["marker_mode"] == "per-frame":
        # Pilot marked every update, including its incomplete opening frame.
        marked = [f for f, tag in hits if tag == "still"]
        require(marked and marked == list(range(marked[0], marked[-1]+1)), "Incomplete still markers")
        begin, end = [e for e in events if e["phase"] in ("still_begin", "still_end")]
        require(begin["phase"] == "still_begin" and end["f"]-begin["f"] == len(marked),
                "Device still duration disagrees with pdata markers")
        for e in events:
            if e["phase"] in ("still_begin", "still", "still_end"):
                require((e["x"], e["y"], e["size"]) == (begin["x"], begin["y"], begin["size"])
                        and e["fps"] == meta["targetFps"] and not (e["active"] or e["open"]),
                        "Stationary camera or capture conditions changed")
        ranges = [(names[0], marked[0], marked[-1])]
        alignment = begin["f"] - marked[0]
    else:
        expected_events = {e["phase"]: e for e in events}
        require(len(events) == len(expected_events), "Duplicate device boundary")
        offsets, anchored = set(), {}
        for display, tag in hits:
            phase, sep, fc = tag.partition("|fc=")
            require(sep and phase in expected_events and phase not in anchored
                    and int(fc) == expected_events[phase]["frame"], f"Unmatched boundary {tag}")
            anchored[phase] = display
            offsets.add(int(fc)-display)
        require(len(offsets) == 1, "Inconsistent Time.frameCount to display alignment")
        alignment = offsets.pop()
        phases = [e["phase"] for e in events]
        require([p for p in phases if p in names] == names, "Missing or reordered actions")
        ranges = []
        for name in names:
            following = phases[phases.index(name)+1]
            require(name in anchored and following in anchored, f"Missing action boundary {name}/{following}")
            ranges.append((name, anchored[name], anchored[following]-1))

    phases = []
    for name, start, end in ranges:
        # The opening partial frame can contain markers but no complete PlayerLoop.
        if start == min(frames) and frames[start] is None:
            start += 1
        require(start <= end and all(frames.get(i) is not None for i in range(start, end+1)),
                f"Missing complete action frames: {name} {start}..{end}")
        require(not phases or start > phases[-1]["lastFrame"], "Overlapping action phases")
        phases.append(dict(name=name, firstFrame=start, lastFrame=end))
    return phases, alignment


def peak_evidence(pdata, display):
    """Three highest self-time samples per observed Main/Render Thread on the actual peak frame."""
    data = Pdata(pdata)
    index = display-data.offset-1
    require(0 <= index < len(data.frames), "Peak frame outside pdata")
    frame = data.frames[index]
    evidence = {}
    for thread, items, parents, own, _ in data.walk(frame):
        if thread.split(":")[-1].strip() not in ("Main Thread","Render Thread"):
            continue
        top = heapq.nlargest(3,(i for i,v in enumerate(own) if v>0),key=own.__getitem__)
        evidence[thread] = [dict(selfMs=own[i], chain=data.chain(items,parents,i)) for i in top]
    return dict(displayFrame=display, profilerFrameIndex=display-1, frameMs=frame["ms"], threads=evidence)


def native_sources(folder, meta):
    # Only explicit, same-recording sources. Never search neighbouring runs by time.
    sources = {}
    for kind, old_key in (("simpleperf","perf_data"), ("perfetto","pftrace")):
        declared = dict(meta.get("sources",{}).get(kind,{}))
        legacy = meta.get("file_paths",{}).get(old_key)
        if legacy and "raw" not in declared:
            declared["raw"] = legacy
        if not declared:
            continue
        entry = {}
        for key in ("raw","report"):
            if not declared.get(key):
                continue
            file = (folder/declared[key]).resolve()
            require(file.is_relative_to(folder.resolve()) and file.is_file() and file.stat().st_size>0,
                    f"Missing {kind} {key} in recording directory")
            if key=="report":
                require(file.suffix.lower() in (".html",".htm"), f"{kind} report must be offline HTML")
            entry[key] = file.relative_to(folder.resolve()).as_posix()
        require(entry, f"No files declared for {kind}")
        if "alignment" in declared:
            entry["alignment"] = declared["alignment"]
        sources[kind] = entry
    return sources


def aligned_runtime_counters(folder, meta, unity, phases, offset, count, alignment):
    """Overlay same-recording game counters only on frames with verified raw phase anchors."""
    timings = folder/"frames.csv"
    if not timings.exists() or not meta.get("renderCounters",{}).get("status"):
        return None
    base = Path(unity["raw"]).with_suffix(".counters.json")
    source = read(folder/base) if (folder/base).is_file() else dict(
        schemaVersion=1,frameIndexOffset=offset,frameCount=count,counters=[],
        frames=[dict(frameIndex=i,values=[]) for i in range(offset,offset+count)])
    require(source["frameIndexOffset"]==offset and [r["frameIndex"] for r in source["frames"]]==list(range(offset,offset+count)),
            "Converter counter table disagrees with raw frame range")
    fields = ["drawCalls","batches","setPassCalls","triangles","vertices"]
    with timings.open(encoding="utf-8-sig",newline="") as stream:
        rows = csv.DictReader(stream)
        fields.extend(k for k in ("gcCollections","managedHeapUsedBytes") if k in rows.fieldnames)
        for k in fields:
            if k not in source["counters"]:
                source["counters"].append(k)
                for frame in source["frames"]:
                    frame["values"].append(None)
        indices = [source["counters"].index(k) for k in fields]
        for frame in source["frames"]:
            for j in indices:
                frame["values"][j] = None
        wanted = {f:p["name"] for p in phases for f in range(p["firstFrame"],p["lastFrame"]+1)}
        for r in rows:
            display = int(r["startDeviceFrame"])-alignment
            if display in wanted:
                require(wanted.pop(display)==r["phase"], "Device and raw phase labels disagree")
                values = source["frames"][display-1-offset]["values"]
                for key,j in zip(fields,indices):
                    values[j] = int(r[key]) if r[key] else None
        require(not wanted, "Runtime counters missing for action frames")
    result = folder/"runtime-aligned.counters.json"
    save(result,source)
    return result


def publish(folder, meta, raw):
    require(meta.get("scene") in ("still", "pan-normal", "zoom", "pan"), "Unknown map scene")
    require(all(isinstance(meta.get(k), str) and meta[k].strip() for k in
                ("id", "variant", "build", "date", "device", "device_serial")), "Missing recording identity")
    require(type(meta.get("round")) is int and meta["round"] > 0, "Round must be a positive integer")
    require(type(meta.get("targetFps")) in (int, float) and math.isfinite(meta["targetFps"])
            and meta["targetFps"] > 0, "Missing measured FPS target")
    pdata = raw.with_suffix(".pdata")
    counter = raw.with_suffix(".counters.json")
    unity = {"raw": raw.name, "pdata": pdata.name}
    if counter.exists():
        unity["counters"] = counter.name
    hashes = {name: digest(folder/name) for name in unity.values()}
    native = native_sources(folder,meta)
    for name, expected in meta["expected_sha256"].items():
        require(hashes.get(name) == expected, f"Source hash mismatch: {name}")
    offset, frames, hits = scan(pdata, meta["marker_id"])
    phases, alignment = action_ranges(meta, frames, hits)
    if counter.exists():
        c = read(counter)
        indices = [row["frameIndex"] for row in c["frames"]]
        require(c["frameIndexOffset"] == offset and indices == list(range(offset, offset+len(frames)))
                and all(len(row["values"]) == len(c["counters"]) for row in c["frames"]),
                "Counter sidecar disagrees with pdata")
    summaries = {}
    aligned = aligned_runtime_counters(folder,meta,unity,phases,offset,len(frames),alignment)
    if aligned:
        unity["counters"] = aligned.name
        hashes[aligned.name] = digest(aligned)
    with (folder/"action-frames.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["phase", "displayFrame", "deviceFrame", "frameMs"])
        for p in phases:
            selected = range(p["firstFrame"], p["lastFrame"]+1)
            values = [frames[num] for num in selected]
            for num in selected:
                writer.writerow([p["name"], num, num+alignment, frames[num]])
            summaries[p["name"]] = {**stats(values), "maxFrame": selected[values.index(max(values))],
                                    "overBudgetFrames": sum(ms > 1000/meta["targetFps"] for ms in values)}
    meta.update(collection_ok=True, collection_errors=[], frame_count=len(frames), frameIndexOffset=offset,
                deviceMinusDisplay=alignment, sha256=hashes, phaseStats=summaries,
                file_paths={**meta.get("file_paths",{}), "raw": [raw.name], "pdata": [pdata.name]})
    save(folder/"meta.json", meta)
    manifest = {k: meta[k] for k in ("id", "scene", "variant", "round", "build", "date", "targetFps")}
    if meta.get("capturedAt"):
        manifest["capturedAt"] = meta["capturedAt"]
    manifest.update(schema=1, device={"model":meta["device"], "serial":meta["device_serial"]},
                    phases=phases, sources={"unity":unity, **native})
    frequency=meta.get("cpuFrequency",{})
    if frequency.get("status")=="ok":
        files={}
        for key in ("raw","data","report"):
            path=(folder/frequency[key]).resolve()
            require(path.is_relative_to(folder.resolve()) and path.is_file() and path.stat().st_size>0,
                    f"Missing CPU frequency {key}")
            files[key]=path.relative_to(folder.resolve()).as_posix()
        manifest["sources"]["cpuFrequency"]=files
    save(folder/"report-input.json", manifest)
    return folder/"report-input.json"

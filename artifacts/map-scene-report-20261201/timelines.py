"""Export genuine Unity sample intervals and package all report frames for offline lookup."""
import base64
import gzip
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = Path(os.environ.get("MAP_REPORT_OUT", HERE))
WORK = OUT / ".work"
BLOCK = 20
UNITY = os.environ.get("UNITY_EDITOR") or shutil.which("Unity") or "G:/AOEYZ_Trunk/UnityEditorWin/WindowsEditor/Unity.exe"


def model():
    data = json.loads((WORK / "model.json").read_text(encoding="utf-8"))
    if "--profile-captures" in sys.argv:
        data["runs"] = [r for r in data["runs"] if r.get("requireRenderCounters")]
        if not data["runs"]:
            raise ValueError("找不到本次采集的录制")
    if "--run" in sys.argv:
        key = sys.argv[sys.argv.index("--run")+1]
        data["runs"] = [r for r in data["runs"] if key in (r["id"],r.get("captureId"))]
        if not data["runs"]:
            raise ValueError(f"未知录制 {key}")
    return data


def export(cpu_only=False):
    converter = WORK / "timeline-converter"
    for name in ("Assets", "Packages", "ProjectSettings"):
        if not (converter / name).exists():
            shutil.copytree(ROOT / "unity-converter" / name, converter / name)
    method = "ExportProfilerTimeline"
    if cpu_only:
        shutil.copyfile(HERE / "ExportCpuUsage.cs", converter / "Assets/Editor/ExportCpuUsage.cs")
        method = "ExportCpuUsage"
    jobs = []
    for run in model()["runs"]:
        output = WORK / "timeline-export" / run["id"]
        jobs.append(dict(input=str(ROOT / run["sources"]["unity"]["raw"]), output=str(output),
                         frames=[f[0] for f in run["frames"]]))
    manifest = WORK / "timeline-jobs.json"
    manifest.write_text(json.dumps(dict(jobs=jobs)), encoding="utf-8")
    env = dict(os.environ, ZOOM_TIMELINE_MANIFEST=str(manifest))
    subprocess.run([str(UNITY), "-batchmode", "-nographics", "-noUpm", "-projectPath", str(converter),
                    "-executeMethod", f"AOE.Editor.Performance.{method}.Run",
                    "-quit", "-logFile", str(WORK / ("cpu-usage.log" if cpu_only else "timeline-export.log"))], env=env,
                   check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def pack():
    dest = OUT / "timeline"
    dest.mkdir(exist_ok=True)
    for run in model()["runs"]:
        folder = WORK / "timeline-export" / run["id"]
        frames = run["frames"]
        total = 0
        for start in range(0, len(frames), BLOCK):
            data = {}
            for frame, ms, *_ in frames[start:start+BLOCK]:
                buf = (folder / f"{frame}.bin").read_bytes()
                actual, tracks = struct.unpack_from("<fi", buf)
                if abs(actual-ms)>.002 or tracks<1:
                    raise ValueError((run["id"], frame, actual, ms, tracks))
                data[frame] = base64.b64encode(gzip.compress(buf, compresslevel=2, mtime=0)).decode("ascii")
            key = run["id"]+"-"+str(start//BLOCK)
            payload = "window.acceptMapTimeline("+json.dumps(key)+","+json.dumps(data,separators=(",",":"))+");"
            target = dest / (key+".js")
            target.write_bytes(payload.encode("ascii"))
            total += target.stat().st_size
        print(run["id"], len(frames), total, flush=True)
    subprocess.run(["node", "--max-old-space-size=8192", str(HERE/"marker-index.mjs"),
                    *(r["id"] for r in model()["runs"])], check=True)


if __name__ == "__main__":
    if "--cpu-only" in sys.argv:
        export(cpu_only=True)
    else:
        if "--pack-only" not in sys.argv:
            export()
            export(cpu_only=True)
        pack()

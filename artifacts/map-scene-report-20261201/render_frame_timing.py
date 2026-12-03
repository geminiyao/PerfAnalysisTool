"""Render a standalone report from a lightweight game-frame-timing capture."""
import argparse
import base64
import csv
import hashlib
import io
import json
import math
from pathlib import Path
import sys
from report_page import report_page

HERE = Path(__file__).resolve().parent


def capture(folder):
    csv_bytes = (folder / "frames.csv").read_bytes()
    meta_bytes = (folder / "meta.json").read_bytes()
    meta = json.loads(meta_bytes.decode("utf-8-sig"))
    if meta.get("mode") != "game-frame-timing" or not meta.get("collection_ok"):
        raise ValueError("需要已完成的轻量逐帧采集")
    events = meta["events"]
    if not meta["targetFps"] > 0 or len(events) < 2:
        raise ValueError("无有效目标帧率或阶段边界")
    rows = list(csv.DictReader(io.StringIO(csv_bytes.decode("utf-8-sig"))))
    if len(rows) != meta["frame_count"] or len(rows) != events[-1]["frame"] - events[0]["frame"]:
        raise ValueError("设备帧范围与 CSV 条数不一致")
    frames = []
    for start, end in zip(events, events[1:]):
        if end["frame"] <= start["frame"]:
            raise ValueError("阶段帧范围应递增")
        times = []
        for f in range(start["frame"], end["frame"]):
            row = rows[f - events[0]["frame"]]
            ms = float(row["elapsedMs"])
            if (row["phase"] != start["phase"] or int(row["startDeviceFrame"]) != f
                    or int(row["endDeviceFrame"]) != f + 1 or not math.isfinite(ms) or ms <= 0):
                raise ValueError(f"设备帧 {f} 的时间或阶段无效")
            times.append(ms)
        reference = meta["phaseStats"][start["phase"]]
        checks = [(reference["totalMs"], sum(times)), (reference["maxMs"], max(times)),
                  (reference["p95"], sorted(times)[math.ceil(.95 * len(times)) - 1])]
        if reference["n"] != len(times) or not all(math.isclose(x, y) for x, y in checks):
            raise ValueError(f"{start['phase']} 的帧数或耗时与采集清单不一致")
        frames.extend(times)
    sources = []
    for name, raw in [("frames.csv", csv_bytes), ("meta.json", meta_bytes)]:
        sources.append(dict(name=name, sha256=hashlib.sha256(raw).hexdigest(),
                            base64=base64.b64encode(raw).decode("ascii")))
    scene_names = {"pan-normal": "普通层滑动", "pan": "缩放层滑动", "zoom": "无极缩放", "still": "静态"}
    scene = meta["scene"]
    point = lambda p: "（" + ", ".join(map(str, p)) + "）"
    route = meta.get("route", {})
    info = []
    if route.get("center"):
        info.append("压测点 " + point(route["center"]))
    if route.get("origin") and route.get("destination"):
        info.append(point(route["origin"]) + " ⇄ " + point(route["destination"]))
    if "size" in events[0]:
        info.append(f"实测相机高度 {events[0]['size']:.1f}")
    rows = [[int(r["endDeviceFrame"]), ms, r["phase"]] for r, ms in zip(rows, frames)]
    jank, starts, elapsed = [], [], 0
    for i, ms in enumerate(frames):
        starts.append(elapsed)
        elapsed += ms
        prev = sum(frames[i-3:i])/3 if i >= 3 else None
        jank.append(None if prev is None else 2 if ms >= 3*prev else int(ms >= 2*prev))
    peak = max(range(len(frames)), key=frames.__getitem__)
    n = len(frames)
    stats = dict(n=n, sum=elapsed, mean=elapsed/n, p95=sorted(frames)[math.ceil(.95*n)-1],
                 max=frames[peak], peak=rows[peak][0], over=sum(ms > 1000/meta["targetFps"] for ms in frames),
                 over50=sum(ms > 50 for ms in frames))
    record = dict(id=meta["id"], captureId=meta["id"], scene=scene, device=meta["device"], build=meta["build"],
                  round=meta["round"], variant=meta["variant"], date=meta["date"], fps=meta["targetFps"],
                  frames=rows, startsMs=starts, jank=jank, stats=stats, timing=dict(files=sources, events=events),
                  sources={"timing": {"title": "游戏帧间隔"}}, cpuUsage={})
    native = meta.get("cpuFrequency", {})
    trace = meta.get("sources", {}).get("perfetto", {})
    if native.get("status") == "ok" or (meta.get("perfettoFrequency", {}).get("status") == "ok" and trace.get("raw")):
        sys.path.insert(0, str(HERE.parents[1] / "scripts/auto_collector"))
        from frequency_report import render_frequency
        record["timing"]["frequencyHtml"] = render_frequency(folder.resolve(), native if native.get("status") == "ok" else None,
                                                              trace, meta, [e["phase"] for e in events[:-1]])
    return dict(frameTiming=True, imported=True, runs=[record], scenes=[
        dict(id=scene, name=scene_names.get(scene, scene), motion=" · ".join(info))])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    model = capture(args.folder)
    html = report_page(model)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(html, encoding="utf-8")
    print(f"{args.output} · {model['runs'][0]['stats']['n']} frames")


if __name__ == "__main__":
    main()

"""Render the offline report from the extracted Unity data and any per-run companion reports."""
import base64
import json
import mmap
import math
import os
from pathlib import Path
import shutil
import struct
import sys
import zipfile

from PIL import Image
from timelines import BLOCK, OUT
from report_page import report_page


HERE = Path(__file__).resolve().parent
WORK = OUT / ".work"
INPUTS = json.loads(Path(os.environ.get("MAP_REPORT_INPUTS", HERE / "inputs.json")).read_text(encoding="utf-8"))
ROOT = (HERE / INPUTS["root"]).resolve()


def companion_reports(model):
    """A source can supply file (standalone HTML relative to its group), title and alignment."""
    generated = {run["id"]: run for run in model["runs"]}
    attachments = []
    for spec in INPUTS["runs"]:
        source_map = generated[spec["id"]]["sources"]
        if spec.get("manifest") and ("cpuFrequency" in spec["sources"] or "perfetto" in spec["sources"]):
            sys.path.insert(0, str(HERE.parents[1] / "scripts/auto_collector"))
            from frequency_report import frequency_evidence, frequency_source
            payload = frequency_evidence(Path(spec["manifest"]), source_map["unity"]["rawHash"])
            if payload:
                raw_hash, html = payload
                source_map["cpuFrequency"] = frequency_source(raw_hash)
                rel = Path(source_map["cpuFrequency"]["href"])
                (OUT / rel).parent.mkdir(exist_ok=True)
                (OUT / rel).write_text(html, encoding="utf-8")
                attachments.append(rel)
        for kind, source in spec["sources"].items():
            if kind not in ("simpleperf", "perfetto"):
                continue
            if INPUTS.get("imported"):
                meta = {"title": kind, "alignment": source.get("alignment") or "同场景对照"}
                for field in ("raw", "report"):
                    if field not in source:
                        continue
                    src = Path(INPUTS["groups"][spec["group"]]["folder"]) / source[field]
                    rel = Path("evidence") / f"{spec['id']}-{kind}-{field}{src.suffix}"
                    (OUT / rel).parent.mkdir(exist_ok=True)
                    shutil.copyfile(src, OUT / rel)
                    meta["href" if field=="report" else "rawHref"] = rel.as_posix()
                    attachments.append(rel)
                source_map[kind] = meta
                continue
            src = ROOT / INPUTS["groups"][spec["group"]]["folder"] / source["file"]
            if src.suffix.lower() not in (".html", ".htm"):
                raise ValueError(f"Expected a standalone HTML companion report: {src}")
            rel = Path("evidence") / f"{spec['id']}-{kind}.html"
            dst = OUT / rel
            dst.parent.mkdir(exist_ok=True)
            shutil.copyfile(src, dst)
            source_map[kind] = {
                "href": rel.as_posix(),
                "title": source.get("title", kind),
                "alignment": source.get("alignment", "同场景对照；未做逐帧时间对齐"),
            }
            attachments.append(rel)
    return attachments


def main():
    model = json.loads((WORK / "model.json").read_text(encoding="utf-8"))
    for relative in INPUTS.get("profileCaptures", []):
        manifest = json.loads((ROOT / relative).read_bytes())
        if not any(r.get("captureId")==manifest["id"] and r.get("renderCounters") for r in model["runs"]):
            raise ValueError(f"{relative}: 请先构建该次录制的逐帧索引和渲染曲线")
    model["timelineBlockSize"] = BLOCK
    attachments = companion_reports(model)
    for run in model["runs"]:
        colors = WORK / "timeline-export" / run["id"] / "marker-categories.json"
        if colors.is_file():
            run["markerCategories"] = json.loads(colors.read_bytes())
            assert len(run["markerCategories"]) == len(run["markerNames"])
        if run.get("requireRenderCounters"):
            folder = Path(run["manifest"]).parent
            meta = json.loads((folder / "meta.json").read_bytes())
            source = folder / meta["mapScreenshot"]
            rel = Path("evidence") / (run["id"]+"-map.png")
            (OUT / rel).parent.mkdir(exist_ok=True)
            shutil.copyfile(source, OUT / rel)
            thumb = rel.with_suffix(".jpg")
            with Image.open(source) as img:
                img.thumbnail((720, 310))
                img.convert("RGB").save(OUT / thumb, quality=84)
            run.update(screenshot=rel.as_posix(), thumbnail=thumb.as_posix())
            attachments.extend([rel,thumb])
        add_jank(run)
        for bucket in range(16):
            rel = Path("marker-index") / f"{run['id']}-{bucket}.js"
            if not (OUT / rel).is_file():
                raise FileNotFoundError(rel)
            attachments.append(rel)
        chart = json.loads((WORK / "timeline-export" / run["id"] / "cpu-usage.json").read_text(encoding="utf-8-sig"))
        indices = [f[0]-chart["first"] for f in run["frames"]]
        run["cpuUsage"] = {}
        for column in chart["columns"]:
            values = [column["values"][i] for i in indices]
            if any(not math.isfinite(v) or v<0 for v in values):
                raise ValueError((run["id"],column["name"],"invalid CPU chart duration"))
            run["cpuUsage"][column["name"]] = [round(v/1_000_000,6) for v in values]
        for block in range((len(run["frames"])+BLOCK-1)//BLOCK):
            rel = Path("timeline") / f"{run['id']}-{block}.js"
            if not (OUT / rel).is_file():
                raise FileNotFoundError(rel)
            attachments.append(rel)
    photo_data = ""
    if not INPUTS.get("imported"):
        with Image.open(ROOT / INPUTS["groups"]["field"]["folder"] / "before.png") as image:
            photo = image.convert("RGB")
            photo.thumbnail((640, 360))
            photo.save(WORK / "still.jpg", quality=82)
        photo_data = base64.b64encode((WORK / "still.jpg").read_bytes()).decode("ascii")
    html = report_page(model, (WORK / "frames.txt").read_text(encoding="utf-8"), photo_data)
    report = OUT / "地图性能报告.html"
    staged_report = WORK / "map-report.html"
    staged_archive = WORK / "map-report.zip"
    staged_report.write_text(html, encoding="utf-8", newline="\n")
    with zipfile.ZipFile(staged_archive, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as bundle:
        bundle.write(staged_report, report.name)
        for rel in attachments:
            bundle.write(OUT / rel, rel.as_posix())
    staged_report.replace(report)
    staged_archive.replace(OUT / "地图性能报告-离线包.zip")
    print(f"{report.name}: {report.stat().st_size:,} bytes")


def add_jank(run):
    """Classify once, using the preceding actual frames of this recording across range boundaries."""
    times, starts = [], []
    with (ROOT / run["sources"]["unity"]["pdata"]).open("rb") as stream, mmap.mmap(
            stream.fileno(), 0, access=mmap.ACCESS_READ) as buf:
        version, offset, n = struct.unpack_from("<iii", buf)
        assert version == 7
        pos = 12
        for _ in range(n):
            start, ms, threads = struct.unpack_from("<dfi", buf, pos)
            starts.append(start)
            times.append(ms)
            pos += 16
            for _ in range(threads):
                _, count = struct.unpack_from("<ii", buf, pos)
                pos += 8+12*count
    levels = []
    for frame, ms, *_ in run["frames"]:
        i = frame-offset-1
        assert times[i] == ms
        previous = times[i-3:i] if i>=3 else []
        if len(previous)!=3 or sum(previous)<=0:
            levels.append(None)
            continue
        ratio=ms/(sum(previous)/3)
        levels.append(2 if ratio>=3 else 1 if ratio>=2 else 0)
    run["jank"] = levels
    first = starts[run["frames"][0][0]-offset-1]
    run["startsMs"] = [round(starts[f[0]-offset-1]-first,6) for f in run["frames"]]


if __name__ == "__main__":
    main()

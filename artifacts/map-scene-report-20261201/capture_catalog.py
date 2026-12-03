"""Register individual Unity recordings from a generated map report in the local Prism library."""
import argparse
import base64
import gzip
import hashlib
import json
import math
import os
import re
import shutil
import struct
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image
from report_page import report_page

HERE = Path(__file__).resolve().parent
DEFAULT_LIBRARY = Path(os.environ.get("PERF_DATA_DIR", HERE.parents[1]/"web/data"))/"capture-reports"


def write_json(file, obj):
    file.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")


def check_exclusion(manifest):
    for folder in (manifest.parent,manifest.parent.parent):
        notice=folder/"excluded.json"
        if notice.is_file():
            reason=json.loads(notice.read_bytes())
            if reason.get("excluded") is True:
                raise ValueError(f"{manifest}: 采集侧已排除此录制。{reason.get('reason','')}")


def path_stats(run, chunks, threads):
    result = []
    n = len(run["frames"])
    for tid, thread in enumerate(threads):
        totals = {}
        count = 0
        for line in chunks[tid].splitlines():
            buf = memoryview(gzip.decompress(base64.b64decode(line)))
            pos = 0
            while pos < len(buf):
                size, = struct.unpack_from("<I", buf, pos)
                pos += 4
                for idx, own, total, calls in struct.iter_unpack("<IffI", buf[pos:pos+16*size]):
                    values = totals.setdefault(idx, [0., 0.])
                    values[0] += own
                    values[1] += total
                pos += size*16
                count += 1
        if count != n:
            raise ValueError(f"{thread}: 逐帧调用栈与采集帧数不一致")
        result.append([[idx, own/n, total/n] for idx, (own,total) in totals.items()])
    return dict(names=run["markerNames"], parents=[entry[:2] for entry in run["dict"]],
                threads=threads, rows=result)


def copy_asset(src, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(src, dest)
    except OSError:
        shutil.copyfile(src, dest)


def update_existing_recording(report, dest, run, identity, raw_hash):
    stored = json.loads((dest / "summary.json").read_bytes())
    if stored["rawHash"] != raw_hash or stored.get("captureId", identity) != identity:
        raise ValueError(f"{identity}: 同一采集 ID 对应了不同录制")
    frequency = run["sources"].get("cpuFrequency")
    if not frequency:
        return
    rel = f"evidence/cpu-frequency-{raw_hash}.html"
    if not re.fullmatch("[a-f0-9]{64}", raw_hash) or frequency.get("href") != rel:
        raise ValueError(f"{identity}: CPU 频率资源与 raw 不匹配")
    src = (report.parent / rel).resolve()
    if not src.is_relative_to(report.parent.resolve()):
        raise ValueError("报告资源路径越界")
    target = dest / rel
    target.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / target.name
        copy_asset(src, stage)
        stage.replace(target)


def register(report, library, selected=None):
    html = report.read_text(encoding="utf-8")
    model = json.loads(html.split('<script id="model" type="application/json">',1)[1].split("</script>",1)[0])
    blobs = dict(re.findall(r'id="bin-([^"]+)">([^<]+)</script>', html))
    del html
    runs = [r for r in model["runs"] if selected is None or r["id"] in selected or r.get("captureId") in selected]
    if selected and not set(selected) <= {key for r in runs for key in (r["id"],r.get("captureId"))}:
        raise ValueError("找不到所选录制")
    library.mkdir(parents=True, exist_ok=True)
    for run in runs:
        rid = run["id"]
        if not re.fullmatch(r"[A-Za-z0-9_-]+",rid):
            raise ValueError("无效录制 ID")
        identity = run.get("captureId") or rid
        key = hashlib.sha256(identity.encode()).hexdigest()[:24]
        dest = library/key
        source_hash = run["sources"]["unity"]["rawHash"]
        scene = next(s for s in model["scenes"] if s["id"]==run["scene"])
        meta = {}
        if run.get("manifest"):
            check_exclusion(Path(run["manifest"]))
            meta_file = Path(run["manifest"]).parent/"meta.json"
            if meta_file.is_file():
                meta = json.loads(meta_file.read_bytes())
                if meta.get("id") != identity or meta.get("collection_ok") is not True:
                    raise ValueError(f"{identity}: 采集元数据未通过校验")
        n = len(run["frames"])
        stats = run["stats"]
        jank = run["jank"]
        if n != stats["n"] or n != len(jank) or not n:
            raise ValueError("有效帧与摘要不一致")
        title = {"still":"静止"}.get(scene["id"],scene["name"])
        label = {"frame-budget-A":"A · 时间片关闭","frame-budget-B":"B · 时间片开启"}.get(run["variant"], run["variant"])
        gc = [f[5] for f in run["frames"]]
        def mean(values):
            return sum(values)/len(values) if values and all(isinstance(x,(int,float)) for x in values) else None
        metrics = dict(frames=n, seconds=stats["sum"]/1000, fps=n*1000/stats["sum"], mean=stats["mean"],
                       p95=stats["p95"], p99=stats["p99"], peak=stats["max"], over=100*stats["over"]/n,
                       jank=100*sum(x in (1,2) for x in jank)/n, bigJank=100*jank.count(2)/n,
                       gc=mean(gc), **{k:mean(run.get("renderCounters",{}).get(k)) for k in ("drawCalls","triangles")})
        summary = dict(id=key, captureId=identity, rawHash=source_hash, scene=scene["id"], title=title, variant=label,
                       round=run["round"], device=run.get("device",""), build=run["build"], date=run["date"],
                       targetFps=run["fps"], route=meta.get("route"), metrics=metrics,
                       modules={thread:{name:run["modTotals"][tid][i][0]/n for i,name in enumerate(model["modules"])}
                                for tid,thread in enumerate(model["threads"])})
        if captured_at := run.get("capturedAt") or meta.get("capturedAt"):
            summary["capturedAt"] = captured_at
        if dest.exists():
            update_existing_recording(report, dest, run, identity, source_hash)
            print("已收录",identity,key,flush=True)
            continue
        with tempfile.TemporaryDirectory(prefix=".register-",dir=library) as tmp:
            stage=Path(tmp)/key
            stage.mkdir()
            png = None
            if run.get("screenshot"):
                png = report.parent/run["screenshot"]
            elif meta.get("mapScreenshot"):
                png = Path(run["manifest"]).parent/meta["mapScreenshot"]
            if not png or not png.is_file():
                raise ValueError(f"{identity}: 缺少本次采集截图")
            with Image.open(png) as img:
                img.thumbnail((720,360))
                img.convert("RGB").save(stage/"cover.jpg",quality=86)
            assets = [f"timeline/{rid}-{i}.js" for i in range(math.ceil(n/model["timelineBlockSize"]))]
            assets.extend(f"marker-index/{rid}-{i}.js" for i in range(16))
            for source in run["sources"].values():
                assets.extend(source[k] for k in ("href","rawHref") if source.get(k))
            for rel in assets:
                src = (report.parent/rel).resolve()
                if not src.is_relative_to(report.parent.resolve()) or Path(rel).is_absolute() or ".." in Path(rel).parts:
                    raise ValueError("报告资源路径越界")
                copy_asset(src,stage/rel)
            chunks = [blobs[f"{rid}-{tid}"].strip() for tid in range(len(model["threads"]))]
            write_json(stage/"paths.json",path_stats(run,chunks,model["threads"]))
            single = dict(model,runs=[dict(run, captureId=identity, screenshot="cover.jpg", thumbnail="cover.jpg")],
                          scenes=[dict(scene,motion=run.get("motion") or scene.get("motion",""))],imported=True,collectionReport=True)
            tags = "\n".join(f'<script type="application/octet-stream" id="bin-{rid}-{i}">{chunk}</script>' for i,chunk in enumerate(chunks))
            (stage/"report.html").write_text(report_page(single,tags),encoding="utf-8")
            summary["importedAt"] = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            write_json(stage/"summary.json",summary)
            try:
                stage.rename(dest)
            except OSError:
                if not dest.is_dir():
                    raise
                update_existing_recording(report, dest, run, identity, source_hash)
            print("已收录",identity,key,flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report",type=Path)
    parser.add_argument("--library",type=Path,default=DEFAULT_LIBRARY)
    parser.add_argument("--record",action="append",help="只收录指定录制，可重复")
    args=parser.parse_args()
    register(args.report.resolve(),args.library.resolve(),args.record)

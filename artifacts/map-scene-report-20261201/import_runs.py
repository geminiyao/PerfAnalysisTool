"""Build an offline map report from one or more collector report-input.json files."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import zipfile
from capture_catalog import DEFAULT_LIBRARY, check_exclusion, register

HERE = Path(__file__).resolve().parent
SCENES = {"still":"静态", "pan-normal":"普通层滑屏", "zoom":"无极缩放", "pan":"缩放层滑屏"}


def prepare(path):
    path = path.resolve()
    m = json.loads(path.read_text(encoding="utf-8-sig"))
    def require(ok, message):
        if not ok:
            raise ValueError(f"{path}: {message}")
    require(type(m.get("schema")) is int and m["schema"]==1,"仅支持 schema 1")
    for field in ("id","scene","variant","build","date"):
        require(isinstance(m.get(field),str) and m[field].strip(),f"缺少 {field}")
    require(m["scene"] in SCENES,"未知地图场景")
    require(type(m.get("round")) is int and m["round"]>=1,"round 应为正整数")
    require(type(m.get("targetFps")) in (int,float) and math.isfinite(m["targetFps"]) and m["targetFps"]>0,"targetFps 应为正数")
    device=m.get("device")
    if isinstance(device,dict):
        device=" / ".join(str(device[k]) for k in ("model","serial") if device.get(k))
    require(isinstance(device,str) and device.strip(),"缺少设备名称或序列号")
    def source_file(name):
        require(isinstance(name,str) and name and not Path(name).is_absolute(),"数据源路径须相对清单")
        result=(path.parent/name).resolve()
        require(result.is_file() and result.stat().st_size>0,f"数据文件缺失或为空 {name}")
        return str(result)
    sources=m.get("sources",{})
    require(isinstance(sources,dict) and isinstance(sources.get("unity"),dict),"缺少 sources.unity")
    unity={k:source_file(sources["unity"].get(k)) for k in ("raw","pdata")}
    if sources["unity"].get("counters"):
        unity["counters"]=source_file(sources["unity"]["counters"])
    with open(unity["pdata"],"rb") as stream:
        version,offset,count=struct.unpack("<iii",stream.read(12))
    require(version==7 and count>0,"需要 Unity pdata v7")
    phases=m.get("phases")
    require(isinstance(phases,list) and phases,"缺少动作帧范围")
    end=offset
    for phase in phases:
        require(isinstance(phase,dict) and isinstance(phase.get("name"),str) and phase["name"].strip(),"阶段缺少名称")
        a,b=phase.get("firstFrame"),phase.get("lastFrame")
        require(type(a) is int and type(b) is int and end<a<=b<=offset+count,"阶段帧范围越界、乱序或重叠")
        end=b
    evidence={"unity":unity}
    if "cpuFrequency" in sources:
        source=sources["cpuFrequency"]
        require(isinstance(source,dict),"cpuFrequency 需要采样数据")
        evidence["cpuFrequency"]={"data":source_file(source.get("data"))}
    for kind in ("simpleperf","perfetto"):
        if kind not in sources: continue
        source=sources[kind]
        require(isinstance(source,dict) and (source.get("raw") or source.get("report")),f"{kind} 缺少数据文件")
        entry={k:source_file(source[k]) for k in ("raw","report") if source.get(k)}
        if "report" in entry:
            require(Path(entry["report"]).suffix.lower() in (".html",".htm"),f"{kind} 需要可离线打开的 HTML 报告")
        evidence[kind]={**entry,"alignment":source.get("alignment","")}
    original=m["id"]
    key="run-"+hashlib.sha256(original.encode("utf-8")).hexdigest()[:20]
    run={k:m[k] for k in ("scene","variant","round","targetFps","phases")}
    if m.get("capturedAt"):
        run["capturedAt"] = m["capturedAt"]
    run.update(id=key, captureId=original, group=key, device=device, manifest=str(path), sources=evidence)
    return run,{"folder":str(path.parent),"build":m["build"],"date":m["date"]}


def main():
    parser=argparse.ArgumentParser(description="将自动采集清单生成含 Timeline、火焰图和 Diff 的离线报告")
    parser.add_argument("manifests",nargs="+",type=Path,metavar="report-input.json")
    parser.add_argument("--output",type=Path,help="输出 ZIP，默认放在第一份清单旁")
    parser.add_argument("--catalog",nargs="?",const=DEFAULT_LIBRARY,type=Path,help="逐份生成独立报告并收录到 Prism，可指定报告库目录")
    parser.add_argument("--check",action="store_true",help="仅检查清单、来源文件和 pdata 显示帧范围")
    parser.add_argument("--describe",action="store_true",help="输出校验后的录制配置，供历史报告追加同次采样")
    args=parser.parse_args()
    runs,groups=[],{}
    for path in args.manifests:
        if args.catalog:
            check_exclusion(path.resolve())
        run,group=prepare(path)
        if run["id"] in groups: raise ValueError(f"重复录制 ID {run['captureId']}")
        runs.append(run);groups[run["id"]]=group
        if args.catalog and (path.parent/"meta.json").is_file():
            meta=json.loads((path.parent/"meta.json").read_bytes())
            run["requireRenderCounters"]=bool(meta.get("renderCounters") and meta.get("mapScreenshot"))
    if args.describe:
        print(json.dumps({"runs":runs,"groups":groups},ensure_ascii=True));return
    if args.check:
        print(f"通过校验：{len(runs)} 份清单");return
    dest=(args.output or (args.manifests[0].resolve().parent/"地图性能报告-离线包.zip")).resolve()
    if dest.suffix.lower()!=".zip" or dest==HERE/"地图性能报告-离线包.zip": raise ValueError("请指定独立的采集报告 ZIP")
    dest.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".map-report-",dir=dest.parent) as tmp:
        out=Path(tmp)
        spec=out/"inputs.json"
        scenes=[{"id":k,"name":v,"motion":""} for k,v in SCENES.items() if any(r["scene"]==k for r in runs)]
        spec.write_text(json.dumps(dict(schema=1,root="../..",imported=True,groups=groups,scenes=scenes,runs=runs),ensure_ascii=False),encoding="utf-8")
        env=dict(os.environ,MAP_REPORT_INPUTS=str(spec),MAP_REPORT_OUT=str(out))
        for command in (["node","--max-old-space-size=8192",str(HERE/"build.mjs")],
                        [sys.executable,"-X","utf8",str(HERE/"timelines.py")],
                        [sys.executable,"-X","utf8",str(HERE/"render.py")]):
            subprocess.run(command,env=env,check=True)
        archive=out/"地图性能报告-离线包.zip"
        with zipfile.ZipFile(archive) as bundle:
            if bundle.testzip() is not None: raise ValueError("离线包校验失败")
        if args.catalog:
            register(out/"地图性能报告.html",args.catalog.resolve())
        if args.output or not args.catalog:
            archive.replace(dest)
            print(dest)


if __name__=="__main__":
    main()

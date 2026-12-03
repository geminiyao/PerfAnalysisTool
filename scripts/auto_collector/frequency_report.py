"""Publish the optional frequency view for a verified recording to the Prism report library."""
import hashlib
from html import escape
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

REPORT_TOOLS = Path(__file__).resolve().parents[2]/"artifacts/map-scene-report-20261201"


def read(path):
    return json.loads(path.read_bytes())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def perfetto_samples(source, alignment):
    from perfetto.protos.perfetto.trace.perfetto_trace_pb2 import Trace

    phases = [dict(name=p["name"], start=p["startBootSeconds"], end=p["endBootSeconds"])
              for p in alignment["phases"]]
    polls, limits, maxima = [], [], {}
    for packet in Trace.FromString(source.read_bytes()).packet:
        if packet.HasField("cpu_info"):
            for cpu, info in enumerate(packet.cpu_info.cpus):
                if info.frequencies:
                    maxima[cpu] = max(info.frequencies)
        elif packet.HasField("sys_stats") and packet.sys_stats.cpufreq_khz:
            require(packet.timestamp_clock_id in (0, 6), "Unexpected sys_stats clock")
            polls.append((packet.timestamp / 1e9, list(packet.sys_stats.cpufreq_khz)))
        elif packet.HasField("ftrace_events"):
            bundle = packet.ftrace_events
            if bundle.ftrace_clock:
                require(bundle.HasField("boot_timestamp") and bundle.HasField("ftrace_timestamp"), "Missing ftrace clock")
            offset = bundle.boot_timestamp - bundle.ftrace_timestamp if bundle.ftrace_clock else 0
            if bundle.lost_events:
                # A missing event could invalidate a previously observed ceiling on any CPU.
                # Keep the polling curve, omit ceilings when the event stream is incomplete.
                limits = None
            if limits is not None:
                for event in bundle.event:
                    if event.HasField("cpu_frequency_limits"):
                        cap = event.cpu_frequency_limits
                        limits.append(((event.timestamp + offset) / 1e9, cap.cpu_id, cap.min_freq, cap.max_freq))
    polls.sort()
    events = iter(sorted(limits or []))
    event = next(events, None)
    size = max((len(values) for _, values in polls), default=0)
    bounds, samples = {}, []
    for t, values in polls:
        while event and event[0] <= t:
            _, cpu, low, high = event
            bounds[cpu] = (low, high)
            event = next(events, None)
        phase = next((p["name"] for p in phases if p["start"] <= t < p["end"]), None)
        if phase:
            readings = [[(values[cpu] or None) if cpu < len(values) else None, *bounds.get(cpu, (None, None))]
                        for cpu in range(size)]
            samples.append(dict(bootSeconds=t, phase=phase, policies=readings, online=None,
                                processAllowed=None, unityAllowed=None))
    require(samples, "No Perfetto frequency polls inside recorded phases")
    gaps = [b["bootSeconds"] - a["bootSeconds"] for a, b in zip(samples, samples[1:])]
    return dict(source="perfetto", present=list(range(size)), phases=phases, samples=samples, observations=[],
                policies=[dict(id=cpu, cpus=[cpu], hardwareMaxKHz=maxima.get(cpu)) for cpu in range(size)],
                clockUncertaintyMs=alignment["clockUncertaintyMs"], maxSampleGapMs=1000*max(gaps, default=0))


def frequency_evidence(manifest_path, expected_hash=None):
    manifest = read(manifest_path)
    sources = manifest["sources"]
    trace = sources.get("perfetto", {})
    alignment = trace.get("alignment")
    native = sources.get("cpuFrequency")
    dedicated_trace = isinstance(alignment, dict) and alignment.get("clock") == "CLOCK_BOOTTIME" and any(
        p.get("pollCount", 0) for p in alignment.get("phases", []))
    if not native and not dedicated_trace:
        return
    folder = manifest_path.parent.resolve()
    meta = read(folder/"meta.json")
    require(meta.get("collection_ok") and meta["id"] == manifest["id"], "Unverified capture identity")
    raw_hash = meta["sha256"][sources["unity"]["raw"]]
    require(re.fullmatch(r"[a-f0-9]{64}", raw_hash), "Missing verified Unity raw hash")
    require(expected_hash is None or raw_hash == expected_hash, "Report and manifest have different raw recordings")
    return raw_hash, render_frequency(folder, native, trace, meta, [p["name"] for p in manifest["phases"]])


def render_frequency(folder, native, trace, meta, phase_names):
    filename = native["data"] if native else trace["raw"]
    source = (folder/filename).resolve()
    require(not Path(filename).is_absolute() and source.is_relative_to(folder), "Invalid CPU evidence path")
    data = read(source) if native else perfetto_samples(source, trace["alignment"])
    topology = meta.get("cpuTopology")
    if topology and topology.get("serial") == meta.get("device_serial") and topology.get("serial"):
        data["cpuTopology"] = topology
    require([p["name"] for p in data["phases"]] == phase_names,
            "Frequency and Unity action phases disagree")
    require(data.get("policies") and any(s.get("phase") and any(v[0] is not None for v in s["policies"])
                                         for s in data.get("samples", [])), "No measured CPU frequencies in action phases")
    template = Path(__file__).with_name("cpu_frequency.html").read_text(encoding="utf-8")
    return template.replace("__MEASUREMENTS__", json.dumps(data, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c"))


def frequency_source(raw_hash):
    return dict(href=f"evidence/cpu-frequency-{raw_hash}.html", title="逐核 CPU 频率", alignment="同次录制的动作阶段")


def standalone_frequency_sections(inputs, expected_hashes=None):
    """Embed verified sibling recordings in single-file skill reports, once per capture."""
    sections = []
    included = set()
    for label, input_path in inputs:
        path = Path(input_path)
        if path.name != "report-input.json" and path.suffix.lower() not in (".raw", ".pdata"):
            continue
        if not path.is_file():
            continue
        path = path.resolve()
        manifest_path = path.parent / "report-input.json"
        if manifest_path in included or not manifest_path.is_file():
            continue
        manifest = read(manifest_path)
        sources = manifest.get("sources", {})
        if not ("cpuFrequency" in sources or "perfetto" in sources):
            continue
        if path != manifest_path:
            unity_files = sources.get("unity", {})
            if not any((path.parent / unity_files[k]).resolve() == path for k in ("raw", "pdata") if k in unity_files):
                continue
            with path.open("rb") as stream:
                actual = hashlib.file_digest(stream, "sha256").hexdigest()
            if expected_hashes and label in expected_hashes:
                require(actual == expected_hashes[label], f"Analysis and source file disagree for {label}")
            require(actual == read(path.parent / "meta.json")["sha256"].get(path.name),
                    f"CPU frequency evidence does not match {path.name}")
        payload = frequency_evidence(manifest_path)
        if payload:
            included.add(manifest_path)
            sections.append('<details class="cpu-frequency-panel" open><summary>CPU 频率 · '+escape(str(label))+
                            '</summary><iframe title="逐核 CPU 频率" sandbox="allow-scripts" loading="lazy" '+
                            'style="width:100%;height:72vh;border:0" srcdoc="'+escape(payload[1], quote=True)+
                            '"></iframe></details>')
    return "".join(sections)


def publish_frequency_view(manifest_path):
    payload = frequency_evidence(manifest_path)
    if payload is None:
        return
    raw_hash, html = payload
    library = Path(os.environ.get("PERF_DATA_DIR", Path(__file__).resolve().parents[2]/"web/data"))
    evidence = library/"capture-reports"/".frequency"
    evidence.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(read(manifest_path)["id"].encode()).hexdigest()[:24]
    target = evidence/f"{key}-{raw_hash}.html"
    with tempfile.NamedTemporaryFile(dir=evidence, delete=False) as temp:
        staging = Path(temp.name)
        try:
            temp.write(html.encode("utf-8"))
        except BaseException:
            temp.close()
            staging.unlink(missing_ok=True)
            raise
    try:
        staging.replace(target)
    finally:
        staging.unlink(missing_ok=True)
    return target


def attach_to_bundle(bundle, output, manifests):
    """Add portable frequency evidence to the source list of each matching Unity recording."""
    require(not output.exists() and output != bundle, "Choose a new ZIP path")
    entry = "地图性能报告.html"
    tag = '<script id="model" type="application/json">'
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp, zipfile.ZipFile(bundle) as source:
        before, encoded = source.read(entry).decode("utf-8").split(tag, 1)
        encoded, after = encoded.split("</script>", 1)
        model = json.loads(encoded)
        runs = {r.get("captureId"): r for r in model["runs"]}
        assets = {}
        for path in manifests:
            m = read(path)
            require(m["id"] in runs, "Manifest does not belong to this report")
            run = runs[m["id"]]
            raw_hash = run["sources"]["unity"]["rawHash"]
            payload = frequency_evidence(path, raw_hash)
            if payload:
                source_info = frequency_source(raw_hash)
                run["sources"]["cpuFrequency"] = source_info
                assets[source_info["href"]] = payload[1]
        staged = Path(tmp)/"report.zip"
        with zipfile.ZipFile(staged, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as dest:
            for info in source.infolist():
                if info.filename != entry and info.filename not in assets:
                    # A fresh ZipInfo keeps the source header offset intact during the copy.
                    with source.open(info) as src, dest.open(info.filename,"w") as dst:
                        shutil.copyfileobj(src,dst)
            body = json.dumps(model, ensure_ascii=False, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c")
            page = before+tag+body+"</script>"+after
            if assets:
                sys.path.insert(0, str(REPORT_TOOLS))
                from report_page import embed_frequency_panel
                page = embed_frequency_panel(page)
            dest.writestr(entry, page)
            for href, html in assets.items():
                dest.writestr(href, html)
        staged.rename(output)


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("manifests", type=Path, nargs="+")
    p.add_argument("--bundle", type=Path, help="Reuse an existing offline Unity report ZIP")
    p.add_argument("--output", type=Path, required=True, help="New portable report ZIP")
    p.add_argument("--catalog", action="store_true", help="Also import the portable report into the local Prism library")
    args = p.parse_args()
    manifests = [m.resolve() for m in args.manifests]
    output = args.output.resolve()
    require(output.suffix.lower()==".zip" and not output.exists(), "Choose a new ZIP path")
    output.parent.mkdir(parents=True, exist_ok=True)
    if args.bundle:
        attach_to_bundle(args.bundle.resolve(), output, manifests)
    else:
        subprocess.run([sys.executable, "-X", "utf8", str(REPORT_TOOLS/"import_runs.py"), *map(str,manifests),
                        "--output", str(output)], check=True)
    if args.catalog:
        sys.path.insert(0, str(REPORT_TOOLS))
        from capture_catalog import DEFAULT_LIBRARY, register

        with tempfile.TemporaryDirectory(dir=output.parent) as tmp, zipfile.ZipFile(output) as archive:
            stage = Path(tmp).resolve()
            require(all((stage/name).resolve().is_relative_to(stage) for name in archive.namelist()),
                    "Invalid report asset path")
            archive.extractall(stage)
            register(stage/"地图性能报告.html", DEFAULT_LIBRARY.resolve())
    print(output)

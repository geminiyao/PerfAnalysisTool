"""One matched pair of Unity raw captures to assess the cost of the frequency trace."""
import argparse
import csv
import re
import struct
import uuid
from pathlib import Path

import map_collect as collector
from map_evidence import Pdata, ismain, read, require, save, stats


def device_conditions(serial):
    battery = collector.device_cmd(serial, "shell", "dumpsys", "battery")
    thermal = collector.device_cmd(serial, "shell", "dumpsys", "thermalservice")
    temp = re.search(r"^\s*temperature:\s*(-?\d+)", battery, re.M)
    state = re.search(r"Thermal Status:\s*(\d+)", thermal, re.I)
    return dict(batteryC=int(temp[1])/10 if temp else None,
                thermalStatus=int(state[1]) if state else None)


def outcome(folder):
    manifest = read(folder/"report-input.json")
    data = Pdata(folder/manifest["sources"]["unity"]["pdata"])
    loop = data.names.index("PlayerLoop")
    frames, loops, draws, triangles = [], [], [], []
    action_device_frames = set()
    with (folder/"action-frames.csv").open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            frame = data.frames[int(row["displayFrame"])-data.offset-1]
            action_device_frames.add(int(row["deviceFrame"]))
            costs = []
            for thread, at, count in frame["threads"]:
                if ismain(data.threads[thread]):
                    nodes = memoryview(data.data)[at:at+12*count]
                    costs.extend(ms for marker, ms, _ in struct.iter_unpack("<ifi", nodes) if marker == loop)
            require(len(costs) == 1, "Missing or ambiguous PlayerLoop")
            frames.append(float(row["frameMs"]))
            loops.append(costs[0])
    with (folder/"frames.csv").open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            if int(row["startDeviceFrame"]) not in action_device_frames:
                continue
            if row.get("drawCalls"):
                draws.append(float(row["drawCalls"]))
            if row.get("triangles"):
                triangles.append(float(row["triangles"]))
    frame, main = stats(frames), stats(loops)
    return dict(frames=len(frames), targetFps=manifest["targetFps"], frameMeanMs=frame["meanMs"],
                frameP95Ms=frame["p95"], playerLoopMeanMs=main["meanMs"], playerLoopP95Ms=main["p95"],
                meanDrawCalls=sum(draws)/len(draws) if draws else None,
                meanTriangles=sum(triangles)/len(triangles) if triangles else None)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--device")
    p.add_argument("--out", type=Path)
    p.add_argument("--order", choices=("AB", "BA"), default="AB", help="A=Unity only, B=Unity+Perfetto frequency")
    p.set_defaults(command="frequency-ab", center=[2333, 290], origin=[2295, 293], destination=[2366, 293],
                   height=59.9, pan_cycles=3, warmup_pan=True, timings_only=False)
    args = p.parse_args()
    batch = collector.new_batch(args)
    plan = dict(question="Effect of Perfetto CPU frequency recording on Unity pan frame cost",
                order=args.order, A="Unity raw", B="Unity raw + frequency-only Perfetto",
                center=args.center, origin=args.origin, destination=args.destination, height=args.height,
                motion="MoveToWorldPosWithSize, 4 s/leg", warmupRoundTrips=1, measuredRoundTrips=3,
                powerSaving="disable during each run and restore original state", frames="action markers only")
    save(batch/"experiment.json", plan)
    device = collector.preflight(args.device, batch)
    conditions = {}
    with collector.connection(device["serial"]) as port:
        for arm in args.order:
            args.variant = "frequency-" + arm
            args.frequency_mode = "perfetto" if arm == "B" else "off"
            conditions[arm] = dict(before=device_conditions(device["serial"]))
            save(batch/"conditions.json", conditions)
            collector.capture_one(args, batch/arm, "frequency-"+uuid.uuid4().hex, "pan-normal", device, port)
            conditions[arm]["after"] = device_conditions(device["serial"])
            save(batch/"conditions.json", conditions)
    collector.convert_many([batch/arm/"pan-normal.raw" for arm in args.order], collector.UNITY, batch/"conversion")
    results = {}
    for arm in args.order:
        collector.finish(batch/arm, collector.UNITY)
        results[arm] = outcome(batch/arm)
    require(results["A"]["targetFps"] == results["B"]["targetFps"], "A and B have different target FPS")
    delta = {k: results["B"][k] - a for k, a in results["A"].items()
             if k not in ("frames", "targetFps") and a is not None and results["B"][k] is not None}
    save(batch/"comparison.json", dict(**results, BminusA=delta, conditions=conditions))
    print(batch/"comparison.json", flush=True)


if __name__ == "__main__":
    main()

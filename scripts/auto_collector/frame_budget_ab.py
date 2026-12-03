"""同一台设备、同一路线，对照关闭/开启 FrameBudget 时的滑屏和停手帧耗时。"""
import argparse
import csv
import json
import struct
import uuid
from pathlib import Path

import map_collect as collector
from map_evidence import Pdata, ismain, read, require, save, stats


PRESET = dict(targetFrameUsagePercent=90, maxSharedBudgetMs=3, maxBudgetGrowthPerFrameMs=0.5,
              minBudgetEveryNFrames=1, minSharedBudgetMs=3)

MANAGER_MARKERS = ("MapSignificanceMgr", "BattleHeadMgr", "BatchViewMgr.OnUpdate",
                   "LUA:BatchEntityMgr.OnLateUpdate")


def measure_manager_time(folder):
    """以主线程四个入口的包含耗时验收，只统计事先标记的滑屏阶段。"""
    meta = read(folder / "meta.json")
    data = Pdata((folder / meta["raw_name"]).with_suffix(".pdata"))
    marker_ids = {data.names.index(name): i for i, name in enumerate(MANAGER_MARKERS)}
    totals = [0.0] * len(MANAGER_MARKERS)
    hit_frames = [0] * len(MANAGER_MARKERS)
    samples = []
    slow_frame_costs = []
    enabled = meta["frameBudget"]["enabled"]
    limit = meta["frameBudget"]["maxSharedBudgetMs"]
    with (folder / "action-frames.csv").open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            if row["phase"] == "settle":
                continue
            frame = int(row["displayFrame"])
            frame_index = frame - data.offset - 1
            require(0 <= frame_index < len(data.frames), f"Missing profiler frame {frame}")
            times = [0.0] * len(MANAGER_MARKERS)
            seen = set()
            for thread, start, count in data.frames[frame_index]["threads"]:
                if not ismain(data.threads[thread]):
                    continue
                outer_depth = None
                nodes = memoryview(data.data)[start:start + 12 * count]
                for marker, ms, depth in struct.iter_unpack("<ifi", nodes):
                    if outer_depth is not None and depth > outer_depth:
                        continue
                    outer_depth = None
                    if marker in marker_ids:
                        i = marker_ids[marker]
                        times[i] += ms
                        seen.add(i)
                        outer_depth = depth
            for i in range(len(totals)):
                totals[i] += times[i]
                hit_frames[i] += i in seen
            cost = sum(times)
            samples.append((frame, cost))
            if float(row["frameMs"]) > 33.2:
                slow_frame_costs.append(cost)
    require(samples and all(hit_frames), f"No comparable four-manager profile in {folder}")
    costs = [ms for _, ms in samples]
    summary = stats(costs)
    peak_frame, peak_ms = max(samples, key=lambda item: item[1])
    over_limit = sum(ms > limit for ms in costs)
    report = dict(panFrames=len(costs), managerMeanMs={name: ms / len(costs) for name, ms in zip(MANAGER_MARKERS, totals)},
                  markerHitFrames=dict(zip(MANAGER_MARKERS, hit_frames)), sumMeanMs=summary["meanMs"],
                  sumP95Ms=summary["p95"], sumMaxMs=peak_ms, peakDisplayFrame=peak_frame,
                  framesOverLimit=over_limit, limitMs=limit, slowFrameThresholdMs=33.2,
                  slowFrames=len(slow_frame_costs), slowFrameManagerMeanMs=stats(slow_frame_costs)["meanMs"],
                  referencePanMeanMs=7.86, referenceSlowFrameManagerMeanMs=10.21,
                  criterion="everyPanFrameWithinLimit" if enabled else "legacyBaseline",
                  passed=over_limit == 0 if enabled else None)
    save(folder / "manager-time-check.json", report)
    return report


def measure(folder):
    with (folder / "frames.csv").open(encoding="utf-8", newline="") as stream:
        samples = list(csv.DictReader(stream))
    meta = read(folder / "meta.json")
    pending = {e["phase"]: e["pendingMapTasks"] for e in meta["events"]}
    measurements = {}
    for phase in ("pan", "settle"):
        values = [float(s["elapsedMs"]) for s in samples if (s["phase"] == "settle") == (phase == "settle")]
        require(values, f"{folder}: missing {phase} frames")
        timings = stats(values)
        measurements[phase] = dict(meanFrameMs=timings["meanMs"], fps=1000 / timings["meanMs"], p95Ms=timings["p95"],
                                   over30FpsBudgetPct=100 * sum(ms > 1000 / 30 for ms in values) / len(values))
    measurements["settle"].update(pendingAtStop=pending["settle"], pendingAfter4s=pending["end"])
    return meta["targetFps"], measurements


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", action="store_true", help="仅显示配置、路线和轮次")
    parser.add_argument("--device", help="ADB 设备号，单台可省略")
    parser.add_argument("--pairs", type=int, default=1, help="A/B 对数，默认 1 对（A、B 各采一次）")
    parser.add_argument("--pan-cycles", type=int, default=1, help="每份录制中连续滑动的往返次数")
    parser.add_argument("--center", nargs=2, type=int, help="每次先到达的压测点")
    parser.add_argument("--origin", nargs=2, type=int, default=[2295, 293])
    parser.add_argument("--destination", nargs=2, type=int, default=[2366, 293])
    parser.add_argument("--height", type=float, default=59.9)
    parser.add_argument("--input", choices=("game", "android", "camera"), default="game",
                        help="游戏内 Drag3D、Android 触摸或连续相机平移")
    parser.add_argument("--seconds-per-leg", type=float, help="连续相机平移的单程秒数，默认 4 秒")
    parser.add_argument("--out", type=Path, help="本次采集的新目录")
    parser.add_argument("--timings-only", action="store_true", help="只录帧间隔和预算快照，跳过 Unity raw")
    collector.add_frequency_options(parser)
    parser.set_defaults(command="frame-budget-ab", touch_pan=True)
    args = parser.parse_args()
    args.game_drag = args.input == "game"
    args.touch_pan = args.input != "camera"
    if args.seconds_per_leg is not None and (args.touch_pan or not 0 < args.seconds_per_leg < float("inf")):
        parser.error("--seconds-per-leg 仅用于相机平移，必须是正的有限秒数")
    if args.seconds_per_leg is None:
        args.seconds_per_leg = 4
    if args.pairs < 1 or args.pan_cycles < 1 or args.origin == args.destination or not 0 < args.height < float("inf"):
        parser.error("需要正数对数、不同的起止格和有效的相机高度")
    order = ["AB" if i % 2 == 0 else "BA" for i in range(args.pairs)]
    plan = dict(order=order, A=dict(PRESET, enabled=False), B=dict(PRESET, enabled=True),
                center=args.center, origin=args.origin, destination=args.destination, height=args.height,
                warmupRoundTrips=int(args.touch_pan), measuredRoundTrips=args.pan_cycles,
                input={"game":"GestureSimulator.Drag3D", "android":"Android touchscreen",
                       "camera":"MoveToWorldPosWithSize"}[args.input],
                screenshots="before raw and measured frames",
                settleSeconds=collector.FRAME_BUDGET_SETTLE_SECONDS)
    if not args.touch_pan:
        plan["secondsPerLeg"] = args.seconds_per_leg
    print(json.dumps(plan, ensure_ascii=False, indent=2), flush=True)
    if args.plan:
        return

    batch = collector.new_batch(args)
    save(batch / "experiment.json", plan)
    device = collector.preflight(args.device, batch)
    raws = []
    expected_fps = None
    with collector.connection(device["serial"]) as port, (batch / "comparison.csv").open(
            "w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["pair", "targetFps", "phase", "metric", "A", "B", "B_minus_A"])
        for pair, arms in enumerate(order, 1):
            results = {}
            for arm in arms:
                args.variant = "frame-budget-" + arm
                folder = batch / f"{pair:02d}-{arm}"
                collector.capture_one(args, folder, "frame-budget-" + uuid.uuid4().hex, "pan-normal",
                                      device, port, frame_budget=plan[arm], round_number=pair)
                fps, results[arm] = measure(folder)
                if expected_fps is None:
                    expected_fps = fps
                require(fps == expected_fps, f"Target FPS changed from {expected_fps} to {fps} in {folder}")
                if not args.timings_only:
                    raws.append(folder / "pan-normal.raw")
            for phase, metrics in results["A"].items():
                for metric, a in metrics.items():
                    b = results["B"][phase][metric]
                    writer.writerow([pair, fps, phase, metric, a, b, b - a])
            stream.flush()
    print(batch / "comparison.csv", flush=True)
    if raws:
        collector.convert_many(raws, collector.UNITY, batch / "conversion")
        for raw in raws:
            collector.finish(raw.parent, collector.UNITY)
            check = measure_manager_time(raw.parent)
            status = "legacy baseline" if check["passed"] is None else f"every frame within limit={check['passed']}"
            print(f"{raw.parent.name}: {status}, "
                  f"mean {check['sumMeanMs']:.2f} ms, peak {check['sumMaxMs']:.2f} ms")


if __name__ == "__main__":
    main()

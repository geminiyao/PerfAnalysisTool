"""Frequency-only Perfetto sidecar for one Unity recording."""
import math
import re
import subprocess
import uuid

from map_evidence import require


CONFIG = """buffers { size_kb: 16384 fill_policy: RING_BUFFER }
duration_ms: 600000
data_sources { config { name: "linux.ftrace" ftrace_config {
  ftrace_events: "power/cpu_frequency"
  ftrace_events: "power/cpu_frequency_limits"
} } }
data_sources { config { name: "linux.sys_stats" sys_stats_config { cpufreq_period_ms: 250 } } }
"""


def decode_trace(path, anchors, events):
    from google.protobuf.message import DecodeError
    from perfetto.protos.perfetto.trace.perfetto_trace_pb2 import Trace

    try:
        trace = Trace.FromString(path.read_bytes())
    except DecodeError as error:
        raise ValueError("Invalid Perfetto trace protobuf") from error
    shifts, polls, changes, limits = [], [], [], []
    missing_events = set()
    lost_bundles = 0
    final_stats = False
    for packet in trace.packet:
        if packet.HasField("clock_snapshot"):
            clocks = {c.clock_id: c.timestamp * (c.unit_multiplier_ns or 1)
                      for c in packet.clock_snapshot.clocks if not c.is_incremental}
            if 1 in clocks and 6 in clocks:  # REALTIME and BOOTTIME in the same packet
                shifts.append((clocks[6] - clocks[1]) / 1e9)
        elif packet.HasField("sys_stats") and packet.sys_stats.cpufreq_khz:
            require(not packet.HasField("timestamp_clock_id") or packet.timestamp_clock_id == 6,
                    "Unexpected Perfetto sys_stats clock")
            polls.append((packet.timestamp / 1e9, tuple(packet.sys_stats.cpufreq_khz)))
        elif packet.HasField("ftrace_stats"):
            final_stats |= packet.ftrace_stats.phase == packet.ftrace_stats.END_OF_TRACE
            missing_events.update(packet.ftrace_stats.unknown_ftrace_events)
            missing_events.update(packet.ftrace_stats.failed_ftrace_events)
        elif packet.HasField("ftrace_events"):
            bundle = packet.ftrace_events
            lost_bundles += int(bundle.lost_events)
            offset = 0
            if bundle.ftrace_clock:
                require(bundle.HasField("boot_timestamp") and bundle.HasField("ftrace_timestamp"),
                        "Missing ftrace clock mapping")
                offset = bundle.boot_timestamp - bundle.ftrace_timestamp
            for event in bundle.event:
                ts = (event.timestamp + offset) / 1e9
                if event.HasField("cpu_frequency"):
                    changes.append((ts, event.cpu_frequency.cpu_id))
                elif event.HasField("cpu_frequency_limits"):
                    limits.append((ts, event.cpu_frequency_limits.cpu_id))

    require(final_stats, "Perfetto did not flush final ftrace statistics")
    require(shifts and max(shifts) - min(shifts) <= 0.01, "Missing or unstable trace clock mapping")
    lower, upper = [], []
    for name in ("before", "after"):
        a = anchors[name]
        tol = 0.002 + 2 ** (math.frexp(max(a["unityAfter"], 1))[1] - 24)
        lower.append(a["utc"] + min(shifts) - a["unityAfter"] - tol)
        upper.append(a["utc"] + max(shifts) - a["unityBefore"] + tol)
    lo, hi = max(lower), min(upper)
    require(0 <= hi - lo <= 0.05, "Unity and Perfetto clock anchors disagree")
    offset = (lo + hi) / 2
    phases = [dict(name=a["phase"], startBootSeconds=a["time"] + offset, endBootSeconds=b["time"] + offset)
              for a, b in zip(events, events[1:])]
    require(phases and all(p["startBootSeconds"] < p["endBootSeconds"] for p in phases), "Missing action window")
    start, end = phases[0]["startBootSeconds"], phases[-1]["endBootSeconds"]
    polls.sort()
    require(polls and polls[0][0] <= start and polls[-1][0] >= end, "Frequency polls did not bracket the action")
    for phase in phases:
        left, right = phase["startBootSeconds"], phase["endBootSeconds"]
        active = [values for t, values in polls if left <= t < right]
        cpus = sorted({cpu for values in active for cpu, khz in enumerate(values) if khz > 0})
        phase.update(pollCount=len(active), polledCpus=cpus,
                     frequencyEvents=sum(left <= t < right for t, _ in changes),
                     limitEvents=sum(left <= t < right for t, _ in limits))
        require(cpus or phase["frequencyEvents"], "No CPU frequency data in phase " + phase["name"])
    return dict(clock="CLOCK_BOOTTIME", method="Perfetto ClockSnapshot REALTIME/BOOTTIME + Unity UTC anchors",
                anchors=anchors, clockUncertaintyMs=(hi-lo)*500, phases=phases,
                lostFtraceBundles=lost_bundles, unavailableEvents=sorted(missing_events))


class PerfettoFrequencyCapture:
    def __init__(self, serial, folder):
        self.adb = ["adb", "-s", serial]
        self.folder = folder
        self.remote = "/data/misc/perfetto-traces/map-freq-" + uuid.uuid4().hex + ".pftrace"
        self.pid = None
        self.verified = False

    def shell(self, command, **kwargs):
        result = subprocess.run([*self.adb, "shell", command], capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=40, **kwargs)
        if result.returncode:
            raise RuntimeError((result.stderr or result.stdout).strip() or f"adb shell failed ({result.returncode})")
        return result.stdout.strip()

    def start(self):
        try:
            from perfetto.protos.perfetto.trace import perfetto_trace_pb2  # host decoder
        except ImportError as error:
            raise RuntimeError("Install the Python perfetto and protobuf packages for --perfetto-frequency") from error

        (self.folder / "cpu-frequency.pbtxt").write_text(CONFIG, encoding="ascii")
        output = self.shell(f"perfetto --background-wait --txt -c - -o {self.remote}", input=CONFIG)
        require(re.fullmatch(r"[1-9][0-9]*", output), f"Missing Perfetto session PID: {output}")
        self.pid = int(output)

    def stop(self):
        if self.pid is None:
            return
        # Check the unique output argument before signalling, including on cleanup retries.
        owner = f"tr '\\000' '\\n' </proc/{self.pid}/cmdline 2>/dev/null | grep -Fxq {self.remote}"
        self.shell(f"if {owner}; then kill -TERM {self.pid} || exit 1; fi; "
                   f"for i in $(seq 1 100); do if ! ( {owner} ); then exit 0; fi; sleep 0.1; done; exit 1")
        self.pid = None

    def finish(self, anchors, events):
        self.stop()
        path = self.folder / "cpu-frequency.pftrace"
        staging = path.with_suffix(".pftrace.partial")
        subprocess.run([*self.adb, "pull", self.remote, str(staging)], check=True, timeout=60, capture_output=True)
        require(staging.stat().st_size == int(self.shell(f"wc -c < {self.remote}")), "Incomplete frequency trace pull")
        staging.replace(path)
        alignment = decode_trace(path, anchors, events)
        self.verified = True
        return dict(raw=path.name, alignment=alignment)

    def close(self):
        self.stop()
        if self.verified:
            self.shell("rm -f " + self.remote)


def add_frequency_options(parser):
    group = parser.add_mutually_exclusive_group()
    parser.set_defaults(frequency_mode="native")
    group.add_argument("--cpu-frequency", dest="frequency_mode", action="store_const", const="native",
                       help="Native 250 ms policy and affinity sampler (default)")
    group.add_argument("--no-cpu-frequency", dest="frequency_mode", action="store_const", const="off",
                       help="Disable CPU frequency capture for this recording")
    group.add_argument("--perfetto-frequency", dest="frequency_mode", action="store_const", const="perfetto",
                       help="Perfetto CPU frequency and limit events with 250 ms cpufreq polling")

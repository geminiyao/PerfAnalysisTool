import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from perfetto_frequency import CONFIG, decode_trace

try:
    from google.protobuf.text_format import Parse
    from perfetto.protos.perfetto.trace.perfetto_trace_pb2 import Trace, TraceConfig
except ImportError:
    Trace = None


@unittest.skipUnless(Trace, "Perfetto decoder is an optional capture dependency")
class FrequencyTraceTest(unittest.TestCase):
    def test_minimal_config(self):
        sources = {s.config.name: s.config for s in Parse(CONFIG, TraceConfig()).data_sources}
        self.assertEqual(set(sources), {"linux.ftrace", "linux.sys_stats"})
        self.assertEqual(list(sources["linux.ftrace"].ftrace_config.ftrace_events),
                         ["power/cpu_frequency", "power/cpu_frequency_limits"])
        self.assertEqual(sources["linux.sys_stats"].sys_stats_config.cpufreq_period_ms, 250)

    def test_poll_fallback_and_half_open_boundaries(self):
        trace = Trace()
        packet = trace.packet.add()
        for clock, seconds in ((1, 1000), (6, 100)):
            packet.clock_snapshot.clocks.add(clock_id=clock, timestamp=seconds*10**9)
        for t in (100, 100.25, 100.5, 100.75, 101):
            packet = trace.packet.add(timestamp=int(t*1e9))
            packet.sys_stats.cpufreq_khz.extend([1200000, 1500000])
        bundle = trace.packet.add().ftrace_events
        bundle.event.add(timestamp=100500000000).cpu_frequency_limits.max_freq = 1500000
        trace.packet.add().ftrace_stats.phase = 2
        anchors = {k: dict(utc=utc, unityBefore=t, unityAfter=t)
                   for k, utc, t in (("before", 1000, 0), ("after", 1001, 1))}
        events = [dict(phase=p, time=t) for p, t in (("out", 0), ("back", 0.5), ("end", 1))]
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp)/"freq.pftrace"
            file.write_bytes(trace.SerializeToString())
            phases = decode_trace(file, anchors, events)["phases"]
            self.assertEqual([(p["pollCount"], p["frequencyEvents"], p["limitEvents"]) for p in phases],
                             [(2, 0, 0), (2, 0, 1)])
            events[-1]["time"] = 2
            with self.assertRaisesRegex(ValueError, "bracket"):
                decode_trace(file, anchors, events)
            del trace.packet[-1]
            file.write_bytes(trace.SerializeToString())
            with self.assertRaisesRegex(ValueError, "flush"):
                decode_trace(file, anchors, events)

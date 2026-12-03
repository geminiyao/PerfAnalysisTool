import argparse
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from cpu_frequency import align, parse
from perfetto_frequency import add_frequency_options


class FrequencyTest(unittest.TestCase):
    def test_live_frequency_selection(self):
        parser = argparse.ArgumentParser()
        add_frequency_options(parser)
        for flags, mode in (([], "native"), (["--cpu-frequency"], "native"),
                            (["--no-cpu-frequency"], "off"), (["--perfetto-frequency"], "perfetto")):
            with self.subTest(flags=flags):
                self.assertEqual(parser.parse_args(flags).frequency_mode, mode)

    def read(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/"samples.tsv"
            p.write_text("device\t0-3\t42\t-1\npolicy\t0\t0 1 2 3\t2000000\n"
                         "sample\t50.0\t0-3\t0,1,2,3\t?\t800000/300000/2000000\t50.001\t1050.0\n"
                         "sample\t50.25\t0-3\t0,1,2,3\t?\t700000/300000/2000000\t50.251\t1050.25\n"
                         "sample\t50.5\t0-2\t0,1\t?\t1500000/1500000/1500000\t50.501\t1050.5\n"
                         "sample\t50.75\t0-3\t0,1,2,3\t?\t?/300000/?\t50.751\t1050.75\n"
                         "end\t51.0\t0.001\n",encoding="ascii")
            return parse(p)

    def test_cap_offline_and_affinity_have_distinct_evidence(self):
        result=self.read()
        anchors={"before":{"utc":1050.01,"unityBefore":10.01,"unityAfter":10.011},
                 "after":{"utc":1050.73,"unityBefore":10.73,"unityAfter":10.731}}
        align(result,anchors,[{"phase":"slide","time":10.1},{"phase":"end","time":10.7}])
        self.assertEqual(result["actionSamples"],2)
        self.assertEqual(result["policies"][0]["cpus"],[0,1,2,3])
        self.assertEqual([x["kind"] for x in result["observations"]],
                         ["policyCap","fixedPolicy","offline","processAllowed"])
        self.assertIsNone(result["samples"][2]["unityAllowed"])
        self.assertEqual(result["observations"][2]["cpus"],[3])
        self.assertAlmostEqual(result["samplerPercentOneCore"],0.1)

    def test_disagreeing_clocks_cannot_publish(self):
        with self.assertRaisesRegex(ValueError,"anchors disagree"):
            align(self.read(),{"before":{"utc":1050.1,"unityBefore":10.1,"unityAfter":10.101},
                               "after":{"utc":1050.7,"unityBefore":10.4,"unityAfter":10.401}},[])

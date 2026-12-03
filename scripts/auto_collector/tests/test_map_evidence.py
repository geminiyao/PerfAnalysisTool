import csv
import json
from pathlib import Path
import shutil
import struct
import sys
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from map_collect import PACKAGE, capture_one, finish
from map_evidence import digest, read, save


class MapEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.folder = Path.cwd()/(".map-evidence-test-"+uuid.uuid4().hex)
        self.folder.mkdir()
        self.addCleanup(shutil.rmtree,self.folder)
        self.raw = self.folder/"capture.raw"
        self.raw.write_bytes(b"fixture")
        self.meta = dict(id="unit", scene="still", variant="current", round=1, build="test", date="2026-12-01",
                         device="model", device_serial="serial", capture_verified=True, targetFps=60,
                         expected_sha256={self.raw.name:digest(self.raw)}, raw_name=self.raw.name,
                         marker_mode="boundary", marker_id="unit",
                         events=[{"phase":"still","frame":700}, {"phase":"settle","frame":703}])
        names = ["PlayerLoop","UP_PHASE|unit|still|fc=700","UP_PHASE|unit|settle|fc=703"]
        buf = bytearray(struct.pack("<iii",7,17,4))
        for i, indices in enumerate(([1],[0],[0],[0,2])):
            buf.extend(struct.pack("<dfiii",17.0*i,17.0,1,0,len(indices)))
            for idx in indices:
                buf.extend(struct.pack("<ifi",idx,1.0,0))
        for table in (names,["1:Main Thread"]):
            buf.extend(struct.pack("<i",len(table)))
            for item in table:
                buf.append(len(item))
                buf.extend(item.encode())
        self.raw.with_suffix(".pdata").write_bytes(buf)

    def run_finish(self):
        save(self.folder/"meta.json",self.meta)
        return finish(self.folder,Path("unused-editor"))

    def test_inclusive_display_offset_partial_frame_and_repeat(self):
        manifest = self.run_finish()
        self.assertEqual(read(manifest)["phases"],[dict(name="still",firstFrame=19,lastFrame=20)])
        self.assertEqual(read(manifest)["sources"]["unity"],dict(raw="capture.raw",pdata="capture.pdata"))
        with (self.folder/"action-frames.csv").open() as f:
            self.assertEqual([r["deviceFrame"] for r in csv.DictReader(f)],["701","702"])
        first = manifest.stat().st_mtime_ns
        self.assertEqual(finish(self.folder,Path("unused-editor")), manifest)
        self.assertEqual(manifest.stat().st_mtime_ns,first)

    def test_device_and_profiler_disagree(self):
        self.meta["events"][1]["frame"] = 704
        with self.assertRaisesRegex(ValueError,"Unmatched boundary"):
            self.run_finish()
        self.assertFalse((self.folder/"report-input.json").exists())
        self.assertFalse(read(self.folder/"meta.json")["collection_ok"])

    def test_failed_capture_cannot_be_finished(self):
        self.meta["capture_verified"] = False
        with self.assertRaisesRegex(ValueError,"not been verified"):
            self.run_finish()
        self.assertFalse((self.folder/"report-input.json").exists())

    def test_wrong_raw_and_stale_counters(self):
        self.raw.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError,"checksum mismatch"):
            self.run_finish()
        self.meta["expected_sha256"] = {self.raw.name:digest(self.raw)}
        save(self.raw.with_suffix(".counters.json"),dict(frameIndexOffset=0,frames=[],counters=[]))
        with self.assertRaisesRegex(ValueError,"Counter sidecar"):
            self.run_finish()
        self.assertFalse((self.folder/"report-input.json").exists())

    def test_explicit_native_source_and_alignment(self):
        (self.folder/"trace.pftrace").write_bytes(b"native fixture")
        self.meta["file_paths"] = {"pftrace": str(self.folder/"trace.pftrace")}
        self.meta["sources"] = {"perfetto":{"alignment":"same recording sync marker"}}
        m = read(self.run_finish())
        self.assertEqual(m["sources"]["perfetto"],dict(raw="trace.pftrace", alignment="same recording sync marker"))
        self.assertNotIn("simpleperf",m["sources"])

    def test_live_counters_follow_raw_display_offset_and_action(self):
        self.meta["renderCounters"] = {"status":{"drawCalls":"observed"}}
        (self.folder/"frames.csv").write_text(
            "phase,startDeviceFrame,drawCalls,batches,setPassCalls,triangles,vertices,gcCollections,managedHeapUsedBytes\n"
            "still,700,5,4,3,500,300,0,800\nstill,701,7,6,4,701,601,1,810\n"
            "still,702,8,7,5,702,602,0,820\n",encoding="utf-8")
        manifest = read(self.run_finish())
        side = read(self.folder/manifest["sources"]["unity"]["counters"])
        self.assertEqual([r["frameIndex"] for r in side["frames"]],[17,18,19,20])
        self.assertEqual([r["values"][0] for r in side["frames"]],[None,7,8,None])
        self.assertEqual(side["frames"][1]["values"][side["counters"].index("gcCollections")],1)

    def capture_timings(self, output, **options):
        before = dict(package=PACKAGE,focused=True,outside=True,loading=False,scene="OutsideScene",
                      binary=False,log="",x=10,y=20,size=36,profiler=False,power=True)
        state = dict(id="unit",success=True,targetFps=60,frameMs=[16,18],uiGuard={"measuredIntervals":2},
                     renderCounters=dict(drawCalls=[123,220],batches=[100,190],setPassCalls=[30,50],
                                         triangles=[45001,61002],vertices=[40321,53002]),
                     events=[dict(phase="out",frame=100),dict(phase="back",frame=101),dict(phase="end",frame=102)])
        device = dict(model="model",serial="serial",version="test")
        args = SimpleNamespace(variant="current",origin=[1,2],destination=[3,4],height=59.9,center=[2,3],
                               timings_only=True,pan_cycles=1,**options)
        with patch("map_collect.snapshot",return_value=before), \
                patch("map_collect.execute",side_effect=["unit","done",json.dumps(state)]), \
                patch("map_collect.convert",side_effect=AssertionError("unexpected converter")), \
                patch("map_collect.device_cmd",side_effect=AssertionError("unexpected device file operation")):
            return capture_one(args,output,"unit","pan",device,1)

    def test_live_single_pass_without_profiler_files(self):
        output = self.folder/"one"
        row = self.capture_timings(output, frequency_mode="off")
        self.assertEqual(row["frames"],2)
        self.assertEqual(sorted(p.name for p in output.iterdir()),["frames.csv","meta.json"])
        with (output/"frames.csv").open() as f:
            rows = list(csv.DictReader(f))
            self.assertEqual([(r["startDeviceFrame"],r["drawCalls"],r["triangles"]) for r in rows],
                             [("100","123","45001"),("101","220","61002")])

    def test_default_live_sampler_and_unavailable_device_counter(self):
        for status in ("ok", "unavailable"):
            with self.subTest(status=status), patch("map_collect.read_core_topology", return_value=None), \
                    patch("map_collect.get_pid", return_value="42"), patch("map_collect.FrequencyCapture") as factory:
                output = self.folder / status
                sampler = factory.return_value
                if status == "unavailable":
                    sampler.start.side_effect = RuntimeError("no cpufreq access")
                sampler.finish.return_value = {"status": "ok"}
                self.assertEqual(self.capture_timings(output)["frames"], 2)
                factory.assert_called_once_with("serial", output, "42")
                sampler.start.assert_called_once()
                sampler.close.assert_called_once()
                self.assertEqual(sampler.finish.call_count, int(status == "ok"))
                self.assertEqual(read(output / "meta.json")["cpuFrequency"]["status"], status)


if __name__=="__main__":
    unittest.main()

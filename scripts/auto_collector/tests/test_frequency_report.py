import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from frequency_report import attach_to_bundle


class PortableFrequencyTest(unittest.TestCase):
    def test_same_recording_only(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, PERF_DATA_DIR=tmp):
            folder = Path(tmp)
            manifest = folder/"report-input.json"
            (folder/"data.json").write_text(json.dumps({"phases":[{"name":"out"}], "policies":[{"id":0}],
                                                        "samples":[{"phase":"out","policies":[[1000,500,1500]]}]}))
            (folder/"meta.json").write_text(json.dumps({"id":"with","collection_ok":True,"sha256":{"run.raw":"a"*64}}))
            manifest.write_text(json.dumps({"id":"with","phases":[{"name":"out"}],"sources":{
                "unity":{"raw":"run.raw"},"cpuFrequency":{"data":"data.json"}}}))
            bare = folder/"bare.json"
            bare.write_text(json.dumps({"id":"without","sources":{"unity":{}}}))
            source = folder/"source.zip"
            tag = '<script id="model" type="application/json">'
            for raw_hash in ["0"*64, "a"*64]:
                runs = [dict(captureId=key,sources={"unity":{"rawHash":raw_hash}}) for key in ("with","without")]
                with zipfile.ZipFile(source, "w") as archive:
                    archive.writestr("地图性能报告.html",tag+json.dumps({"runs":runs})+"</script>")
                output = folder/"result.zip"
                if raw_hash.startswith("0"):
                    with self.assertRaisesRegex(ValueError, "different raw"):
                        attach_to_bundle(source,output,[manifest,bare])
                    self.assertFalse(output.exists())
                else:
                    attach_to_bundle(source,output,[manifest,bare])
                    with zipfile.ZipFile(output) as archive:
                        text = archive.read("地图性能报告.html").decode()
                        on,off = json.loads(text.split(tag)[1].split("</script>")[0])["runs"]
                        self.assertIn(on["sources"]["cpuFrequency"]["href"],archive.namelist())
                        self.assertNotIn("cpuFrequency",off["sources"])

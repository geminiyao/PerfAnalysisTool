import csv
import json
from contextlib import nullcontext, redirect_stdout
from io import StringIO
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import frame_budget_ab as experiment
from map_collect import PACKAGE


class FrameBudgetABTest(unittest.TestCase):
    def run_capture(self, output, pool):
        before = dict(package=PACKAGE, focused=True, outside=True, loading=False, scene="OutsideScene",
                      binary=False, log="", x=10, y=20, size=36, profiler=False, power=True)
        device = dict(model="test", serial="serial", version="1")
        arms = []
        def poco(code, port, timeout):
            if "__CONFIG__" not in code and "local cfg = " in code:
                cfg = json.loads(code.split("[==[", 1)[1].split("]==]", 1)[0])
                enabled = cfg["frameBudget"]["enabled"]
                arms.append(enabled)
                ms = [25, 40, 20, 22] if enabled else [35, 45, 20, 24]
                events = [dict(phase=name, frame=f, budgetEnabled=enabled, pendingMapTasks=count,
                               poolMs=pool, managers={"MapSignificanceMgr": {"grantedMs": 0.82}})
                          for name, f, count in zip(["out","back","settle","end"], [20,21,22,24], [2,3,6,1])]
                state.clear()
                state.update(id=cfg["id"], success=True, events=events, frameMs=ms, targetFps=60, budgetChecks=len(ms),
                             uiGuard={"measuredIntervals":4}, budgetBefore={"enabled": False},
                             budgetRestored={"enabled":False})
                return cfg["id"]
            return json.dumps(state) if "rapidjson" in code else "done"
        state = {}
        with (patch("sys.argv", ["ab", "--out", str(output), "--timings-only", "--pairs", "3", "--no-cpu-frequency"]),
              patch("map_collect.preflight", return_value=device), patch("map_collect.connection", return_value=nullcontext(1)),
              patch("map_collect.snapshot", return_value=before), patch("map_collect.execute", side_effect=poco),
              redirect_stdout(StringIO())):
            experiment.main()
        return arms

    def test_each_pair_compares_motion_and_recovery_separately(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
            output = Path(tmp) / "runs"
            self.assertEqual(self.run_capture(output, 3), [False,True,True,False,False,True])
            preset = json.loads((output / "experiment.json").read_text(encoding="utf-8"))["B"]
            self.assertEqual((preset["minBudgetEveryNFrames"], preset["minSharedBudgetMs"], preset["maxSharedBudgetMs"]),
                             (1, 3, 3))
            with (output / "comparison.csv").open(encoding="utf-8-sig") as stream:
                rows = list(csv.DictReader(stream))
            for pair in ("1", "2", "3"):
                delta = {(r["phase"],r["metric"]):float(r["B_minus_A"]) for r in rows if r["pair"] == pair}
                self.assertEqual(delta[("pan","p95Ms")], -5)
                self.assertEqual(delta[("settle","p95Ms")], -2)
                self.assertEqual(delta[("pan","over30FpsBudgetPct")], -50)
                self.assertEqual(delta[("settle","pendingAfter4s")], 0)

    def test_fallback_cannot_pass_as_enabled(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
            with self.assertRaisesRegex(ValueError, "Shared budget was inactive"):
                self.run_capture(Path(tmp) / "runs", -1)

    def test_capture_rejects_pool_over_cap(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
            with self.assertRaisesRegex(ValueError, "Shared budget exceeded its cap"):
                self.run_capture(Path(tmp) / "runs", 3.01)

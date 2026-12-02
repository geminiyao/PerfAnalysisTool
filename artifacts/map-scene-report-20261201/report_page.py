"""Assemble the shared offline map report for either capture format."""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent


def report_page(model, blobs="", photo=""):
    scripts = [HERE / "profile-views.js", HERE / "marker-view.js", HERE / "imported-views.js", HERE / "viewer.js", HERE / "report-archive.js"]
    if model.get("frameTiming"):
        scripts.insert(0, HERE / "frame-timing.js")
    else:
        scripts.insert(0, HERE.parent / "map_motion_261124/frame_timeline.js")
    notes = HERE / "case-notes"
    if not model.get("imported") and (notes / "history.js").is_file():
        scripts.insert(0, notes / "history.js")
    for run in model["runs"]:
        capture = run.get("captureId") or ""
        if re.fullmatch(r"[a-zA-Z0-9_-]+", capture):
            guide = notes / (capture + ".js")
            if guide.is_file() and guide not in scripts:
                scripts.insert(0, guide)
    html = (HERE / "report.template.html").read_text(encoding="utf-8")
    values = {"@@JS@@": "\n".join(p.read_text(encoding="utf-8") for p in scripts),
              "@@MODEL@@": json.dumps(model, ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("<", "\\u003c"),
              "@@PHOTO@@": photo, "@@BLOBS@@": blobs}
    return re.sub(r"@@(?:JS|MODEL|PHOTO|BLOBS)@@", lambda m: values[m[0]], html)

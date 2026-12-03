"""Optional Android CPU policy sampler for a single Unity recording."""
import csv
from datetime import datetime, timezone
import json
import math
import os
import re
from pathlib import Path
import subprocess
import uuid

from map_evidence import save


def read_core_topology(serial):
    """Read static Arm part IDs before recording; kernels may omit them."""
    try:
        text = subprocess.check_output(["adb", "-s", serial, "shell", "cat", "/proc/cpuinfo"],
                                       encoding="utf-8", errors="replace", timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    return parse_core_topology(text, serial)


def parse_core_topology(text, serial):
    # Arm implementer and part IDs from Linux arch/arm64/include/asm/cputype.h.
    models = {"0xd80": ("Cortex-A520", "小核"), "0xd81": ("Cortex-A720", "中核"),
              "0xd82": ("Cortex-X4", "大核")}
    cores = {}
    for block in re.split(r"(?m)(?=^processor\s*:)", text):
        fields = {}
        for line in block.splitlines():
            key, separator, value = line.partition(":")
            if separator:
                fields[key.strip()] = value.strip().lower()
        cpu = fields.get("processor", "")
        if cpu.isdecimal():
            core = cores[cpu] = dict(implementer=fields.get("CPU implementer"), part=fields.get("CPU part"))
            if core["implementer"] == "0x41" and core["part"] in models:
                core["model"] = models[core["part"]][0]
    if not any("model" in core for core in cores.values()):
        return None
    # These relative tiers are established for this three-model configuration.
    if {c.get("model") for c in cores.values()} == {model for model, _ in models.values()}:
        for core in cores.values():
            core["tier"] = models[core["part"]][1]
    return dict(serial=serial, source="/proc/cpuinfo", observedAt=datetime.now(timezone.utc).isoformat(), cores=cores)


def build_native(batch):
    dest = batch / "cpu-frequency-sampler"
    if dest.is_file():
        return dest
    ndks = [Path(os.environ[key]) for key in ("ANDROID_NDK_HOME", "ANDROID_NDK_ROOT") if os.environ.get(key)]
    if sdk := os.environ.get("ANDROID_SDK_ROOT") or os.environ.get("ANDROID_HOME"):
        ndks.extend(sorted((Path(sdk)/"ndk").glob("*"), reverse=True))
        ndks.extend(sorted(Path(sdk).parent.glob("android-ndk-*"), reverse=True))
    pattern = "toolchains/llvm/prebuilt/*/bin/clang" + (".exe" if os.name=="nt" else "")
    clang = next((p for ndk in ndks for p in ndk.glob(pattern)), None)
    if not clang:
        raise RuntimeError("Set ANDROID_NDK_HOME to an installed Android NDK")
    subprocess.run([str(clang), "--target=aarch64-linux-android24", "-O2", "-Wall", "-Werror",
                    str(Path(__file__).with_suffix(".c")), "-o", str(dest)], check=True)
    return dest


def cpu_list(value):
    if value == "?":
        return None
    cpus = []
    for token in value.replace(",", " ").split():
        first, _, last = token.partition("-")
        cpus.extend(range(int(first), int(last or first)+1))
    return sorted(set(cpus))


def parse(path):
    policies, samples = [], []
    result = {"policies": policies, "samples": samples}
    number = lambda v: None if v == "?" else int(v)
    with path.open(encoding="ascii", newline="") as stream:
        for row in csv.reader(stream, delimiter="\t"):
            if row[0] == "device":
                result.update(present=cpu_list(row[1]), pid=int(row[2]), unityTid=int(row[3]) if int(row[3])>0 else None)
            elif row[0] == "policy":
                policies.append(dict(id=int(row[1]), cpus=cpu_list(row[2]), hardwareMaxKHz=number(row[3])))
            elif row[0] == "sample":
                if len(row) not in (6+len(policies),7+len(policies)):
                    raise ValueError("Incomplete policy sample")
                last=5+len(policies)
                samples.append(dict(bootSeconds=float(row[1]), readEndSeconds=float(row[last]), online=cpu_list(row[2]),
                                    utcSeconds=float(row[last+1]) if len(row)>last+1 else None,
                                    processAllowed=cpu_list(row[3]), unityAllowed=cpu_list(row[4]),
                                    policies=[[number(x) for x in v.split("/")] for v in row[5:last]]))
            elif row[0] == "end":
                result.update(endBootSeconds=float(row[1]), samplerCpuSeconds=float(row[2]))
    if not samples or "endBootSeconds" not in result:
        raise ValueError("Incomplete CPU frequency capture")
    result["samplerPercentOneCore"]=100*result["samplerCpuSeconds"]/(result["endBootSeconds"]-samples[0]["bootSeconds"])
    return result


def align(result, anchors, events):
    # The native process pairs REALTIME and BOOTTIME on every tick. Reject
    # wall-clock jumps before using the two independent Unity UTC anchors.
    samples=result["samples"]
    shifts=[s["bootSeconds"]-s["utcSeconds"] for s in samples if s["utcSeconds"] is not None]
    if len(shifts)!=len(samples) or max(shifts)-min(shifts)>0.01:
        raise ValueError("Missing or unstable system clock mapping")
    # Unity stores its timestamp as a float; include one ULP at its uptime.
    lows, highs = [], []
    for name in ("before","after"):
        a = anchors[name]
        if not samples[0]["utcSeconds"]<=a["utc"]<=samples[-1]["utcSeconds"]:
            raise ValueError("System clock samples do not bracket Unity anchor")
        tolerance=0.002+2**(math.frexp(max(a["unityAfter"],1))[1]-24)
        lows.append(a["utc"]+min(shifts)-a["unityAfter"]-tolerance)
        highs.append(a["utc"]+max(shifts)-a["unityBefore"]+tolerance)
    lo, hi = max(lows), min(highs)
    if lo>hi or hi-lo>0.05:
        raise ValueError("Unity and device clock anchors disagree")
    offset=(lo+hi)/2
    phases=[dict(name=a["phase"], start=a["time"]+offset, end=b["time"]+offset)
            for a,b in zip(events,events[1:])]
    if not phases or samples[0]["bootSeconds"]>phases[0]["start"] or samples[-1]["bootSeconds"]<phases[-1]["end"]:
        raise ValueError("Sampler does not cover all recorded phases")
    result.update(clock="CLOCK_BOOTTIME", policySampleFields=["currentKHz","minKHz","maxKHz"],
                  anchors=anchors, clockUncertaintyMs=500*(hi-lo), phases=phases)
    for s in samples:
        s["phase"]=next((p["name"] for p in phases if p["start"]<=s["bootSeconds"]<p["end"]),None)
    active=[s for s in samples if s["phase"]]
    if not active or not any(v[0] is not None for s in active for v in s["policies"]):
        raise ValueError("No frequency observations inside action phases")
    result["actionSamples"]=len(active)
    result["maxSampleGapMs"]=max(1000*(b["bootSeconds"]-a["bootSeconds"]) for a,b in zip(samples,samples[1:])
                                  if b["bootSeconds"]>=phases[0]["start"] and a["bootSeconds"]<=phases[-1]["end"])
    findings=[]
    for p,policy in enumerate(result["policies"]):
        for s in active:
            cur,minimum,maximum=s["policies"][p]
            if maximum and policy["hardwareMaxKHz"] and maximum<policy["hardwareMaxKHz"]:
                findings.append(dict(kind="policyCap",policy=policy["id"],bootSeconds=s["bootSeconds"],maxKHz=maximum))
            if minimum and minimum==maximum:
                findings.append(dict(kind="fixedPolicy",policy=policy["id"],bootSeconds=s["bootSeconds"],kHz=minimum))
    for s in active:
        if s["online"] is not None and result["present"] is not None:
            if offline:=sorted(set(result["present"])-set(s["online"])):
                findings.append(dict(kind="offline",cpus=offline,bootSeconds=s["bootSeconds"]))
        for field in ("unityAllowed","processAllowed"):
            if s[field] is not None and s["online"] is not None:
                if excluded:=sorted(set(s["online"])-set(s[field])):
                    findings.append(dict(kind=field,excluded=excluded,bootSeconds=s["bootSeconds"]))
    result["observations"]=findings


class FrequencyCapture:
    def __init__(self, serial, folder, pid):
        self.adb=["adb","-s",serial]
        self.folder=folder
        self.pid=pid
        self.remote="/data/local/tmp/map-freq-"+uuid.uuid4().hex
        self.process=None
        self.created=False

    def command(self,*args,timeout=20):
        return subprocess.run([*self.adb,*args],capture_output=True,encoding="utf-8",errors="replace",
                              timeout=timeout,check=True).stdout.strip()

    def start(self):
        if not str(self.pid).isdecimal() or int(self.pid)<=0:
            raise RuntimeError("No running game PID for CPU telemetry")
        binary=build_native(self.folder.parent)
        if "arm64-v8a" not in self.command("shell","getprop","ro.product.cpu.abilist"):
            raise RuntimeError("CPU sampler requires an arm64 Android device")
        self.command("shell","mkdir",self.remote)
        self.created=True
        self.command("push",str(binary),self.remote+"/sampler")
        self.command("shell","chmod","700",self.remote+"/sampler")
        self.process=subprocess.Popen([*self.adb,"shell",f"cd {self.remote} && exec ./sampler {self.pid} 300"],
                                      stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        self.command("shell",f"cd {self.remote} && for i in 1 2 3 4 5 6 7 8 9 10; do [ -f ready ] && exit 0; sleep 0.1; done; exit 1")

    def stop(self):
        if self.process is not None and self.process.poll() is None:
            self.command("shell","touch",self.remote+"/stop")
            self.process.wait(timeout=10)

    def finish(self, anchors, events, topology=None):
        self.stop()
        if self.process.returncode:
            raise RuntimeError(f"CPU sampler exited {self.process.returncode}")
        path=self.folder/"cpu-frequency.tsv"
        self.command("pull",self.remote+"/samples.tsv",str(path))
        result=parse(path)
        align(result,anchors,events)
        if topology:
            result["cpuTopology"] = topology
        save(self.folder/"cpu-frequency.json",result)
        html=Path(__file__).with_name("cpu_frequency.html").read_text(encoding="utf-8")
        (self.folder/"cpu-frequency.html").write_text(html.replace("__MEASUREMENTS__",json.dumps(result,separators=(",",":"))),encoding="utf-8")
        return dict(status="ok",raw=path.name,data="cpu-frequency.json",report="cpu-frequency.html",
                    samples=result["actionSamples"],samplerPercentOneCore=result["samplerPercentOneCore"],
                    clockUncertaintyMs=result["clockUncertaintyMs"])

    def close(self):
        if self.created:
            self.stop()
            # Remove only the files owned by this UUID, after our process exits.
            self.command("shell","rm","-f",*[self.remote+"/"+n for n in ("sampler","ready","samples.tsv","stop")])
            self.command("shell","rmdir",self.remote)

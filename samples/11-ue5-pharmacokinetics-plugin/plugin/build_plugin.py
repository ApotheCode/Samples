# @provenance new
#
# Builds and packages the Kinetics plugin with the engine's BuildPlugin
# command, for Win64, and verifies the result.
#
# The engine copies only the plugin directory into a temporary host project, and
# the plugin compiles the kinetics core from <sample>/core, outside that directory.
# So this script first stages a self-contained copy of the plugin under
# build/ue-stage, with the core's include/ and src/ under Source/KineticsCore
# (the location the module's Build.cs looks for first), and verifies the copy by
# SHA-256. Staging never deletes: if the stage holds a file this script did not
# put there (for example after a file was renamed), it refuses and names the file.
#
# It then runs RunUAT BuildPlugin with a wall-clock deadline, requires exit code 0 and
# the engine's own success lines, checks the packaged binaries, and measures the build
# output against a size limit. Only then does it print its completion marker. It never
# launches the editor.
#
# Process-tree lifetime. Before starting RunUAT, the wrapper places itself in a Windows
# Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, so RunUAT, UnrealBuildTool and the
# compilers are all in that job. Only the wrapper holds the job handle, so the whole tree
# ends whenever the wrapper exits, including a hard kill of the wrapper alone. In
# addition, the deadline and every abnormal exit from the read loop (an exception,
# Ctrl+C) kill the tree explicitly. If the job cannot be set up, the wrapper refuses.
#
# Progress. For the caller's stall rule the wrapper prints "UPLUGIN-PROGRESS: ..." only
# when the build advances: a new UnrealBuildTool invocation, a new action batch, a new
# highest action number in the batch, an invocation's end, or one of the wrapper's own
# stages. Repeated, warning or other log lines are not progress.
#
# Usage:
#   py -3 plugin/build_plugin.py [--engine-root <UE root>] [--timeout-sec N] [--max-gib X]
#   py -3 plugin/build_plugin.py --self-test
#
# The engine is found from --engine-root, else the KINETICS_UE_ROOT environment
# variable, else <ProgramFiles>/Epic Games/UE_5.6 (the version the plugin was
# developed against), else the newest installed UE_5.x.

import argparse
import ctypes
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

PLUGIN_NAME = "Kinetics"
SUCCESS_LINES = ("BUILD SUCCESSFUL", "AutomationTool exiting with ExitCode=0 (Success)")
FAILURE_PATTERNS = (re.compile(r"\berror [A-Z]+\d+\s*:"), re.compile(r"BUILD FAILED"))
# The stage's Config/FilterPlugin.ini is written here, so that BuildPlugin does not write its own.
FILTER_INI = "[FilterPlugin]\n"
GIB = 1024 ** 3


# UnrealBuildTool refuses any action path of MAX_PATH (260) characters or more. BuildPlugin
# builds in <package>/HostProject/Plugins/<plugin>, and the longest file it writes there is
# the linker response file of the test module's DLL. The short names (plugin "Kinetics",
# package directory "ue") keep this under the limit for a sample directory path of up to
# 118 characters.
MAX_PATH = 260


def longest_predicted_path(package_dir: Path) -> str:
    module_dir = package_dir / "HostProject" / "Plugins" / PLUGIN_NAME / "Intermediate" / "Build" / "Win64" / "x64" / "UnrealEditor" / "Development"
    return str(module_dir / f"{PLUGIN_NAME}Tests" / f"UnrealEditor-{PLUGIN_NAME}Tests.dll.rsp")


class StageError(Exception):
    pass


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def files_under(root: Path):
    """Regular files under root, relative, without following links or junctions."""
    out = []
    stack = [root]
    while stack:
        d = stack.pop()
        with os.scandir(d) as it:
            for e in it:
                if e.is_symlink() or (hasattr(e, "is_junction") and e.is_junction()):
                    raise StageError(f"link or junction in the tree: {e.path}")
                if e.is_dir(follow_symlinks=False):
                    stack.append(Path(e.path))
                elif e.is_file(follow_symlinks=False):
                    out.append(Path(e.path).relative_to(root))
    return sorted(out)


def stage_plan(plugin_dir: Path, core_dir: Path):
    """Maps each staged relative path to its source file (None for generated files)."""
    plan = {}
    for rel in files_under(plugin_dir):
        if rel.parts[0] in ("Binaries", "Intermediate", "Saved"):
            continue
        plan[rel] = plugin_dir / rel
    for sub in ("include", "src"):
        for rel in files_under(core_dir / sub):
            plan[Path("Source", "KineticsCore", sub) / rel] = core_dir / sub / rel
    plan[Path("Config", "FilterPlugin.ini")] = None
    return plan


def stage(plugin_dir: Path, core_dir: Path, stage_dir: Path) -> int:
    """Copies the plugin and the core into stage_dir and verifies every byte. Returns the file count."""
    plan = stage_plan(plugin_dir, core_dir)
    if stage_dir.exists():
        unexpected = [str(r) for r in files_under(stage_dir) if r not in plan]
        if unexpected:
            raise StageError("the stage holds files that are not part of the plugin; remove " + str(stage_dir)
                             + " by hand and rerun: " + ", ".join(unexpected))
    for rel, src in plan.items():
        dst = stage_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        data = FILTER_INI.encode() if src is None else src.read_bytes()
        dst.write_bytes(data)
        if hashlib.sha256(data).hexdigest() != sha256_of(dst):
            raise StageError(f"staged copy differs from its source: {rel}")
    return len(plan)


def tree_bytes(root: Path) -> int:
    """Total size of the regular files under root (links are not followed)."""
    if not root.exists():
        return 0
    return sum((root / rel).stat().st_size for rel in files_under(root))


def judge_log(text: str):
    """Reasons the build log does not show success (empty when it does)."""
    reasons = [f"missing success line: {s}" for s in SUCCESS_LINES if s not in text]
    for pat in FAILURE_PATTERNS:
        m = pat.search(text)
        if m:
            reasons.append(f"failure in log: {m.group(0)}")
    return reasons


def find_engine(explicit):
    if explicit:
        return Path(explicit)
    if os.environ.get("KINETICS_UE_ROOT"):
        return Path(os.environ["KINETICS_UE_ROOT"])
    epic = Path(os.environ.get("ProgramFiles", "")) / "Epic Games"
    preferred = epic / "UE_5.6"
    if (preferred / "Engine/Build/BatchFiles/RunUAT.bat").is_file():
        return preferred
    installed = []
    if epic.is_dir():
        for d in epic.iterdir():
            m = re.fullmatch(r"UE_5\.(\d+)", d.name)
            if m and (d / "Engine/Build/BatchFiles/RunUAT.bat").is_file():
                installed.append((int(m.group(1)), d))
    return max(installed)[1] if installed else None


def kill_tree(proc):
    if proc.poll() is None:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class JobError(Exception):
    pass


class _BasicLimit(ctypes.Structure):
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", ctypes.c_uint32), ("SchedulingClass", ctypes.c_uint32)]


class _IoCounters(ctypes.Structure):
    _fields_ = [(n, ctypes.c_uint64) for n in ("ReadOps", "WriteOps", "OtherOps", "ReadBytes", "WriteBytes", "OtherBytes")]


class _ExtendedLimit(ctypes.Structure):
    _fields_ = [("BasicLimitInformation", _BasicLimit), ("IoInfo", _IoCounters),
                ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]


_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_SYNCHRONIZE = 0x00100000
_WAIT_OBJECT_0 = 0
_WAIT_TIMEOUT = 0x102


def _kernel32():
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    H = ctypes.c_void_p
    k.CreateJobObjectW.restype = H
    k.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
    k.SetInformationJobObject.restype = ctypes.c_int
    k.SetInformationJobObject.argtypes = [H, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    k.AssignProcessToJobObject.restype = ctypes.c_int
    k.AssignProcessToJobObject.argtypes = [H, H]
    k.GetCurrentProcess.restype = H
    k.OpenProcess.restype = H
    k.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    k.IsProcessInJob.restype = ctypes.c_int
    k.IsProcessInJob.argtypes = [H, H, ctypes.POINTER(ctypes.c_int)]
    k.WaitForSingleObject.restype = ctypes.c_uint32
    k.WaitForSingleObject.argtypes = [H, ctypes.c_uint32]
    k.CloseHandle.argtypes = [H]
    return k


class KillOnCloseJob:
    """A Job Object with KILL_ON_JOB_CLOSE that holds this process, so every process it starts
    afterwards is in the job too. The handle is not inheritable and is never closed explicitly:
    it closes when this process exits, however it exits, and the system then ends every
    process still in the job."""

    def __init__(self):
        if os.name != "nt":
            raise JobError("job objects need Windows")
        k = self._k = _kernel32()
        self.handle = k.CreateJobObjectW(None, None)
        if not self.handle:
            raise JobError(f"CreateJobObjectW failed (error {ctypes.get_last_error()})")
        info = _ExtendedLimit()
        info.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not k.SetInformationJobObject(self.handle, _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, ctypes.byref(info), ctypes.sizeof(info)):
            raise JobError(f"SetInformationJobObject failed (error {ctypes.get_last_error()})")
        if not k.AssignProcessToJobObject(self.handle, k.GetCurrentProcess()):
            raise JobError(f"AssignProcessToJobObject failed (error {ctypes.get_last_error()})")

    def contains(self, pid: int) -> bool:
        k = self._k
        h = k.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not h:
            return False
        try:
            result = ctypes.c_int(0)
            return bool(k.IsProcessInJob(h, self.handle, ctypes.byref(result))) and bool(result.value)
        finally:
            k.CloseHandle(h)


class ProgressTracker:
    """Turns build log lines into progress events. A line is progress only if it advances
    the build's state; repeats and all other lines (warnings, notes) return None."""

    UBT_START = re.compile(r"^Running: .*UnrealBuildTool", re.IGNORECASE)
    BATCH = re.compile(r"^-+ Building (\d+) action\(s\) started -+$")
    ACTION = re.compile(r"^\[(\d+)/(\d+)\] \S")
    UBT_END = re.compile(r"^Took [\d.]+s to run \S+, ExitCode=(-?\d+)")

    def __init__(self):
        self.invocation = 0
        self.batch = 0
        self.highest = 0
        self.ended = True

    def observe(self, line: str):
        s = line.strip()
        if self.UBT_START.match(s):
            self.invocation += 1
            self.batch, self.highest, self.ended = 0, 0, False
            return f"build tool invocation {self.invocation} started"
        if self.invocation == 0 or self.ended:
            return None
        m = self.BATCH.match(s)
        if m:
            self.batch, self.highest = int(m.group(1)), 0
            return f"invocation {self.invocation}: {self.batch} actions queued"
        m = self.ACTION.match(s)
        if m:
            n, total = int(m.group(1)), int(m.group(2))
            if total == self.batch and self.highest < n <= total:
                self.highest = n
                return f"invocation {self.invocation}: action {n}/{total}"
            return None
        m = self.UBT_END.match(s)
        if m:
            self.ended = True
            return f"invocation {self.invocation} finished (exit code {m.group(1)})"
        return None


def progress(msg: str):
    print(f"UPLUGIN-PROGRESS: {msg}", flush=True)


def run_tree(argv, log_path: Path, timeout_sec: int, on_line=None, on_start=None):
    """Runs argv with a wall-clock deadline, copying its output to log_path and stdout.
    The process tree is killed on the deadline and on any abnormal exit from this function
    (an exception in on_start, on_line or logging, KeyboardInterrupt). Returns (code, text, timed_out)."""
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    state = {"timed_out": False}

    def on_deadline():
        state["timed_out"] = True
        kill_tree(proc)

    timer = threading.Timer(timeout_sec, on_deadline)
    timer.start()
    chunks = []
    try:
        if on_start is not None:
            on_start(proc)
        with log_path.open("wb") as log:
            for line in proc.stdout:
                log.write(line)
                chunks.append(line)
                text = line.decode("utf-8", "replace")
                sys.stdout.write(text)
                if on_line is not None:
                    on_line(proc, text)
        code = proc.wait()
    except BaseException:
        kill_tree(proc)
        raise
    finally:
        timer.cancel()
    return code, b"".join(chunks).decode("utf-8", "replace"), state["timed_out"]


def run_build_plugin(run_uat: Path, uplugin: Path, package: Path, log_path: Path, timeout_sec: int, job: KillOnCloseJob):
    argv = [str(run_uat), "BuildPlugin", f"-Plugin={uplugin}", f"-Package={package}", "-TargetPlatforms=Win64", "-Rocket"]
    print("running: " + " ".join(argv), flush=True)
    tracker = ProgressTracker()

    def on_start(proc):
        if not job.contains(proc.pid):
            raise JobError("RunUAT is not in the wrapper's job object")

    def on_line(proc, text):
        msg = tracker.observe(text)
        if msg:
            progress(msg)

    return run_tree(argv, log_path, timeout_sec, on_line, on_start)


def build(args) -> int:
    plugin_root = Path(__file__).resolve().parent
    sample = plugin_root.parent
    plugin_dir = plugin_root / PLUGIN_NAME
    core_dir = sample / "core"
    build_dir = sample / "build"
    stage_dir = build_dir / "ue-stage" / PLUGIN_NAME
    package_dir = build_dir / "ue"
    log_path = build_dir / "ue-build.log"

    engine = find_engine(args.engine_root)
    if engine is None:
        print("no Unreal Engine 5 installation found (use --engine-root or KINETICS_UE_ROOT)")
        return 2
    run_uat = engine / "Engine/Build/BatchFiles/RunUAT.bat"
    version_file = engine / "Engine/Build/Build.version"
    if not run_uat.is_file():
        print(f"RunUAT.bat not found under {engine}")
        return 2
    version = json.loads(version_file.read_text(encoding="utf-8"))
    version_text = f"{version['MajorVersion']}.{version['MinorVersion']}.{version['PatchVersion']}"
    print(f"engine: {engine.name} (version {version_text})", flush=True)

    longest = longest_predicted_path(package_dir)
    if len(longest) >= MAX_PATH:
        print(f"refused: the engine's build would need a {len(longest)}-character path (limit {MAX_PATH - 1}): {longest}")
        print("move the repository to a shorter path")
        return 2
    print(f"longest predicted intermediate path: {len(longest)} characters (limit {MAX_PATH - 1})", flush=True)

    build_dir.mkdir(exist_ok=True)
    try:
        n = stage(plugin_dir, core_dir, stage_dir)
    except StageError as e:
        print(f"staging refused: {e}")
        return 1
    print(f"staged {n} files (verified by SHA-256) into build/ue-stage/{PLUGIN_NAME}", flush=True)
    progress("stage verified")

    try:
        job = KillOnCloseJob()
    except JobError as e:
        print(f"refused: cannot bind the build's process tree to this wrapper's lifetime: {e}")
        return 2
    print("process tree bound to this wrapper by a kill-on-close job object", flush=True)

    t0 = time.monotonic()
    try:
        code, text, timed_out = run_build_plugin(run_uat, stage_dir / f"{PLUGIN_NAME}.uplugin", package_dir, log_path, args.timeout_sec, job)
    except JobError as e:
        print(f"refused: {e} (process tree killed)")
        return 2
    elapsed = time.monotonic() - t0
    progress("BuildPlugin exited")
    reasons = []
    if timed_out:
        reasons.append(f"timed out after {args.timeout_sec} s (process tree killed)")
    if code != 0:
        reasons.append(f"RunUAT exit code {code}")
    reasons += judge_log(text)

    expected = [
        package_dir / f"{PLUGIN_NAME}.uplugin",
        package_dir / "Binaries/Win64" / f"UnrealEditor-{PLUGIN_NAME}.dll",
        package_dir / "Binaries/Win64" / f"UnrealEditor-{PLUGIN_NAME}Tests.dll",
    ]
    for p in expected:
        if not p.is_file():
            reasons.append(f"expected artefact missing: {p.relative_to(sample)}")
        elif p.stat().st_mtime < time.time() - elapsed - 5:
            reasons.append(f"artefact not refreshed by this build: {p.relative_to(sample)}")
    # Game targets: the package carries the runtime module's precompiled objects, and the
    # core must be among them (compiled through the bridge translation unit).
    for config in ("Development", "Shipping"):
        objs = list((package_dir / "Intermediate/Build/Win64").glob(f"**/UnrealGame/{config}/{PLUGIN_NAME}/KineticsCoreBridge.cpp.obj"))
        if not objs:
            reasons.append(f"no UnrealGame {config} object for the core (KineticsCoreBridge.cpp.obj) in the package")

    progress("artefacts checked")
    sizes = {name: tree_bytes(build_dir / name) for name in ("ue-stage", "ue")}
    total = sum(sizes.values()) + (log_path.stat().st_size if log_path.exists() else 0)
    for name, b in sizes.items():
        print(f"size build/{name}: {b / (1024 ** 2):.1f} MiB")
    print(f"size of plugin build output: {total / (1024 ** 2):.1f} MiB (limit {args.max_gib} GiB)")
    if total > args.max_gib * GIB:
        reasons.append(f"build output {total} bytes exceeds the {args.max_gib} GiB limit")

    print(f"BuildPlugin wall time: {elapsed:.0f} s; log: build/ue-build.log")
    if reasons:
        for r in reasons:
            print(f"FAILED: {r}")
        return 1
    print(f"UPLUGIN-BUILD: OK engine={version_text} seconds={elapsed:.0f} output_mib={total / (1024 ** 2):.1f}")
    return 0


# A child that starts a grandchild, reports the grandchild's PID, and waits. Both sleep at
# most 60 s, so a failed check cannot leave a long-lived process behind.
_TREE_CHILD = ("import subprocess, sys, time\n"
               "g = subprocess.Popen([sys.executable, '-I', '-c', 'import time; time.sleep(60)'])\n"
               "print('READY', g.pid, flush=True)\n"
               "time.sleep(60)\n")


def _open_for_wait(pid: int):
    return _kernel32().OpenProcess(_SYNCHRONIZE, False, pid)


def _ended_within(handle, ms: int) -> bool:
    return _kernel32().WaitForSingleObject(handle, ms) == _WAIT_OBJECT_0


def _finish(handle, pid: int):
    """Ends a test grandchild that is still running (this self-test started it) and closes the handle."""
    if not _ended_within(handle, 0):
        subprocess.run(["taskkill", "/PID", str(pid), "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        _ended_within(handle, 10000)
    _kernel32().CloseHandle(handle)


def job_probe(pid_file: Path, token: str, use_job: bool) -> int:
    """Self-test helper process: optionally joins a kill-on-close job, starts a grandchild,
    reports its PID with the caller's token, then waits to be killed."""
    job = KillOnCloseJob() if use_job else None
    g = subprocess.Popen([sys.executable, "-I", "-c", "import time; time.sleep(60)"], stdin=subprocess.DEVNULL)
    pid_file.write_text(f"{token} {g.pid}\n")
    time.sleep(60)
    return 0 if job or not use_job else 1


def hard_kill_leaves_grandchild(root: Path, use_job: bool):
    """Hard-kills a probe process alone (TerminateProcess, no tree kill). Returns True if its
    grandchild was still running afterwards, False if it ended, None if the probe failed."""
    token = os.urandom(8).hex()
    pid_file = root / f"job-probe-{'job' if use_job else 'nojob'}.txt"
    argv = [sys.executable, "-I", str(Path(__file__).resolve()), "--job-probe", str(pid_file), "--job-probe-token", token]
    if not use_job:
        argv.append("--no-job")
    probe = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    gpid = None
    limit = time.monotonic() + 30
    while time.monotonic() < limit and probe.poll() is None:
        try:
            parts = pid_file.read_text().split()
        except OSError:
            parts = []
        if len(parts) == 2 and parts[0] == token:
            gpid = int(parts[1])
            break
        time.sleep(0.1)
    if gpid is None:
        kill_tree(probe)
        return None
    h = _open_for_wait(gpid)
    probe.kill()
    probe.wait(10)
    survived = not _ended_within(h, 10000 if use_job else 2000)
    _finish(h, gpid)
    return survived


def tree_ended_after(root: Path, name: str, timeout_sec: int, fail_on_ready: bool):
    """Runs _TREE_CHILD through run_tree. With fail_on_ready, on_line raises when the child
    reports; otherwise the deadline must end it. Returns (grandchild ended, timed_out, raised)."""
    seen = {}

    def on_line(proc, text):
        if text.startswith("READY "):
            seen["pid"] = int(text.split()[1])
            seen["h"] = _open_for_wait(seen["pid"])
            if fail_on_ready:
                raise RuntimeError("simulated wrapper failure")

    raised, timed_out = False, False
    try:
        _, _, timed_out = run_tree([sys.executable, "-I", "-c", _TREE_CHILD], root / f"{name}.log", timeout_sec, on_line)
    except RuntimeError:
        raised = True
    if "h" not in seen:
        return False, timed_out, raised
    ended = _ended_within(seen["h"], 10000)
    _finish(seen["h"], seen["pid"])
    return ended, timed_out, raised


def self_test() -> int:
    """Checks the staging and log-judging logic without an engine, with negative controls."""
    sample = Path(__file__).resolve().parent.parent
    root = sample / "build" / "selftest"
    plugin_dir = Path(__file__).resolve().parent / PLUGIN_NAME
    core_dir = sample / "core"
    failures = 0

    def expect(ok, what):
        nonlocal failures
        print(f"  [{'ok  ' if ok else 'FAIL'}] {what}")
        failures += 0 if ok else 1

    clean = root / "clean" / PLUGIN_NAME
    n = stage(plugin_dir, core_dir, clean)
    plan = stage_plan(plugin_dir, core_dir)
    expect(n == len(plan) and n >= 10, f"staging copies every planned file ({n})")
    expect(all(sha256_of(clean / r) == sha256_of(s) for r, s in plan.items() if s is not None), "staged files are byte-identical to their sources")
    expect((clean / "Source/KineticsCore/src/one_compartment.cpp").is_file(), "the core source is staged where the Build.cs looks first")
    expect((clean / "Config/FilterPlugin.ini").read_text() == FILTER_INI, "the stage carries its own FilterPlugin.ini")
    expect(stage(plugin_dir, core_dir, clean) == n, "staging again over an existing stage succeeds")

    # Negative control: a file the plan does not contain makes staging refuse. The planted
    # file is never removed, so this directory refuses on every run.
    planted = root / "planted" / PLUGIN_NAME
    planted.mkdir(parents=True, exist_ok=True)
    (planted / "Stale.cpp").write_text("// left over\n")
    try:
        stage(plugin_dir, core_dir, planted)
        expect(False, "staging refuses a stage that holds an unplanned file")
    except StageError as e:
        expect("Stale.cpp" in str(e), "staging refuses a stage that holds an unplanned file, and names it")

    ok_log = "...\nBUILD SUCCESSFUL\nAutomationTool exiting with ExitCode=0 (Success)\n"
    expect(judge_log(ok_log) == [], "a log with both success lines is accepted")
    expect(len(judge_log("AutomationTool exiting with ExitCode=0 (Success)\n")) == 1, "a log without BUILD SUCCESSFUL is rejected")
    expect(len(judge_log(ok_log + "Foo.cpp(3): error C2065: 'x': undeclared identifier\n")) == 1, "a compiler error in the log is rejected")
    expect(len(judge_log("BUILD FAILED\n")) >= 3, "a failed build is rejected")

    # Progress: only state advances count (synthetic log lines in the engine's formats).
    t = ProgressTracker()
    synthetic = [
        "Running: dotnet.exe UnrealBuildTool.dll Target -Mode=Build",
        "Note: something informative",
        "------ Building 3 action(s) started ------",
        "[1/3] Compile [x64] A.cpp",
        "[1/3] Compile [x64] A.cpp",
        "Foo.cpp(3): warning C4996: deprecated",
        "[3/3] Link [x64] A.dll",
        "[2/3] Compile [x64] B.cpp",
        "[9/9] Compile [x64] stray.cpp",
        "Took 9.5s to run dotnet.exe, ExitCode=0",
        "[3/3] Link [x64] A.dll",
    ]
    events = [e for e in (t.observe(x) for x in synthetic) if e]
    expect(events == ["build tool invocation 1 started", "invocation 1: 3 actions queued", "invocation 1: action 1/3",
                      "invocation 1: action 3/3", "invocation 1 finished (exit code 0)"],
           f"progress events are state advances only ({len(events)})")
    # Negative control: a log that grows without advancing (a loop of warnings and repeated
    # action lines) yields no progress, so the caller's stall rule can fire.
    t = ProgressTracker()
    t.observe("Running: dotnet.exe UnrealBuildTool.dll")
    t.observe("------ Building 4 action(s) started ------")
    t.observe("[2/4] Compile [x64] A.cpp")
    flood = ["Foo.cpp(3): warning C4996: deprecated", "[2/4] Compile [x64] A.cpp", "[1/4] Compile [x64] B.cpp", "Waiting for actions"] * 500
    expect(not any(t.observe(x) for x in flood), "a growing log without new actions is not progress")
    expect(not any(ProgressTracker().observe(x) for x in ["[1/2] Compile [x64] A.cpp", "Took 1.0s to run dotnet.exe, ExitCode=0"]),
           "action lines outside a build tool invocation are not progress")

    # Process-tree lifetime (Windows): the deadline and an abnormal exit end the grandchild.
    ended, timed_out, _ = tree_ended_after(root, "run-tree-deadline", 3, False)
    expect(timed_out and ended, "the deadline kills the whole process tree")
    ended, _, raised = tree_ended_after(root, "run-tree-exception", 60, True)
    expect(raised and ended, "an exception in the read loop kills the whole process tree before it propagates")
    # A hard kill of the wrapper alone: the job ends the grandchild; the control without the
    # job shows the grandchild would otherwise survive (it is then ended by this self-test).
    expect(hard_kill_leaves_grandchild(root, True) is False, "a hard kill of a process in the kill-on-close job ends its grandchild")
    expect(hard_kill_leaves_grandchild(root, False) is True, "control: without the job, the grandchild survives a hard kill of its parent")

    expect(tree_bytes(clean) == sum((clean / r).stat().st_size for r in plan), "size accounting counts every staged byte")
    expect(len(longest_predicted_path(sample / "build" / "ue")) < MAX_PATH, "this sample's predicted build paths are under the limit")
    expect(len(longest_predicted_path(Path("D:/" + "x" * 140))) >= MAX_PATH, "a package path that is too long is detected")

    if failures:
        print(f"self-test: {failures} failure(s)")
        return 1
    print("BUILD-PLUGIN-SELFTEST: OK")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--engine-root")
    ap.add_argument("--timeout-sec", type=int, default=3300)
    ap.add_argument("--max-gib", type=float, default=1.0)
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--job-probe", help=argparse.SUPPRESS)
    ap.add_argument("--job-probe-token", help=argparse.SUPPRESS)
    ap.add_argument("--no-job", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()
    if args.job_probe:
        return job_probe(Path(args.job_probe), args.job_probe_token, not args.no_job)
    return self_test() if args.self_test else build(args)


if __name__ == "__main__":
    sys.exit(main())

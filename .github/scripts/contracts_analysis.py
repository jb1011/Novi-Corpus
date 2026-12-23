#!/usr/bin/env python3
"""Helper for .github/workflows/contracts-analysis.yml.

Subcommands:
  suites     print, for each in-scope file, the suites its mutants run and the suites whose
             imports reach it
  gen        generate the mutants of the in-scope files with Slither's own mutators
  plan       turn the generated mutants into the mutation matrix
  run        run one shard of one file's mutants against that file's suites
  summarize  merge the shard results into totals per file
  bugs       list the known bugs of one solc version, with a settings check per bug
  slither    group Slither's JSON findings by impact, in-scope files only

Only the Python standard library is used, except by `gen`, which imports slither.
Paths are relative to the Foundry root (`back/`) unless said otherwise.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections import Counter, defaultdict
from pathlib import Path

# ---------------------------------------------------------------------------------------------
# Scope
# ---------------------------------------------------------------------------------------------

SCOPE = [
    "src/NoviController.sol",
    "src/LegalBodyFactory.sol",
    "src/LegalBody.sol",
    "src/BreakGlassOneShot.sol",
    "src/TextStore.sol",
    "src/TreasuryRecord.sol",
    "src/CompanyRecord.sol",
    "src/AgentReceiver.sol",
    "src/AgentReceiverFactory.sol",
    "src/libraries/ControllerSelectors.sol",
    "src/libraries/SignatureRule.sol",
    "src/libraries/GatewayBurnIntent.sol",
]

# The suites each file's mutants are run against. Globs under the Foundry root; files whose
# name contains "Fork" are always dropped (they need a network). "closure" stands for every
# suite whose imports reach the file, directly or through a helper.
RECEIVER = [
    "test/AgentReceiver*.t.sol",
    "test/DeployTreasury.t.sol",
    "test/TreasuryFuzz.t.sol",
    "test/TreasuryInvariant.t.sol",
    "test/TreasurySurface.t.sol",
]
TREASURY = [
    "test/TreasuryRecord*.t.sol",
    "test/TreasuryFuzz.t.sol",
    "test/TreasuryInvariant.t.sol",
    "test/TreasurySurface.t.sol",
    "test/DeployTreasury.t.sol",
    "test/AgentReceiver*.t.sol",
    "test/CompanyRecord.t.sol",
]
CONTROLLER = [
    "test/NoviController.t.sol",
    "test/NoviControllerPins.t.sol",
    "test/DeployMinimal.t.sol",
    "test/LegalBodyFactoryRelay.t.sol",
    "test/LegalBodyReleaseRehearsal.t.sol",
]
LEGAL_BODY = ["test/LegalBody*.t.sol", "test/DeployMinimal.t.sol"]

# sec: measured wall seconds of one mutant run (compile of what the change dirties plus the
# suites) on one worker. workers: parallel forge runs in one job. Both size the shards.
PLAN = {
    "src/AgentReceiverFactory.sol": {"tests": RECEIVER, "sec": 300, "workers": 4},
    "src/AgentReceiver.sol": {"tests": RECEIVER, "sec": 300, "workers": 4},
    "src/libraries/GatewayBurnIntent.sol": {"tests": RECEIVER, "sec": 300, "workers": 4},
    "src/CompanyRecord.sol": {"tests": ["test/CompanyRecord.t.sol", "test/DeployTreasury.t.sol",
                                        "test/TreasurySurface.t.sol"], "sec": 300, "workers": 4},
    "src/TreasuryRecord.sol": {"tests": TREASURY, "sec": 600, "workers": 3},
    "src/libraries/SignatureRule.sol": {"tests": TREASURY, "sec": 600, "workers": 3},
    "src/TextStore.sol": {"tests": ["test/TextStore.t.sol"] + TREASURY, "sec": 600, "workers": 3},
    "src/NoviController.sol": {"tests": CONTROLLER, "sec": 400, "workers": 3},
    "src/libraries/ControllerSelectors.sol": {"tests": CONTROLLER, "sec": 400, "workers": 3},
    "src/BreakGlassOneShot.sol": {"tests": CONTROLLER, "sec": 400, "workers": 3},
    "src/LegalBody.sol": {"tests": LEGAL_BODY, "sec": 900, "workers": 2},
    "src/LegalBodyFactory.sol": {"tests": LEGAL_BODY, "sec": 900, "workers": 2},
}

# Extra suite sets that are only timed (no mutants), to compare their cost with the plan's.
TIMING_VARIANTS = {
    "src/LegalBody.sol": ["closure"],
    "src/LegalBodyFactory.sol": ["closure"],
}

# Test settings of every mutant run, and of the unmutated runs before them.
TEST_ENV = {
    "FOUNDRY_FUZZ_RUNS": "64",
    "FOUNDRY_INVARIANT_RUNS": "16",
    "FOUNDRY_FUZZ_SEED": "0x2a",
    "NO_COLOR": "1",
}

STATUSES = ["caught", "not_caught", "did_not_compile", "timed_out", "error", "not_run"]


def short_name(path: str) -> str:
    return Path(path).stem


# ---------------------------------------------------------------------------------------------
# Suites
# ---------------------------------------------------------------------------------------------

IMPORT_RE = re.compile(r'^\s*import\s+(?:[^"\';]*?from\s+)?["\']([^"\']+)["\']', re.M)


def _local_imports(root: Path, rel: str, seen: set[str]) -> None:
    if rel in seen:
        return
    path = root / rel
    if not path.is_file():
        return
    seen.add(rel)
    for spec in IMPORT_RE.findall(path.read_text(encoding="utf8")):
        if spec.startswith("."):
            dep = os.path.normpath(os.path.join(os.path.dirname(rel), spec))
            _local_imports(root, dep, seen)


def importing_suites(root: Path, target: str) -> list[str]:
    out = []
    for suite in sorted(glob.glob(str(root / "test" / "*.t.sol"))):
        rel = os.path.relpath(suite, root)
        if "Fork" in os.path.basename(rel):
            continue
        seen: set[str] = set()
        _local_imports(root, rel, seen)
        if target in seen:
            out.append(rel)
    return out


def expand_suites(root: Path, patterns: list[str], target: str) -> list[str]:
    files: set[str] = set()
    for pattern in patterns:
        if pattern == "closure":
            files.update(importing_suites(root, target))
            continue
        hits = glob.glob(str(root / pattern))
        if not hits:
            raise SystemExit(f"suite pattern {pattern!r} matches no file")
        files.update(os.path.relpath(h, root) for h in hits)
    files = {f for f in files if "Fork" not in os.path.basename(f)}
    for f in files:
        if os.path.dirname(f) != "test":
            raise SystemExit(f"suite {f} is not directly under test/")
    return sorted(files)


def match_path(suites: list[str]) -> str:
    if len(suites) == 1:
        return suites[0]
    return "test/{" + ",".join(os.path.basename(s) for s in suites) + "}"


def cmd_suites(a: argparse.Namespace) -> None:
    root = Path(a.root)
    lines = ["| File | Suites run for each mutant | Other suites whose imports reach the file |",
             "|---|---|---|"]
    for f in SCOPE:
        run = expand_suites(root, PLAN[f]["tests"], f)
        reach = importing_suites(root, f)
        other = [s for s in reach if s not in run]
        lines.append(f"| `{f}` | {len(run)}: " + ", ".join(os.path.basename(s) for s in run)
                     + f" | {len(other)}: " + (", ".join(os.path.basename(s) for s in other) or "none")
                     + " |")
    text = "\n".join(lines) + "\n"
    print(text)
    if a.out:
        Path(a.out).write_text(text, encoding="utf8")


# ---------------------------------------------------------------------------------------------
# Mutant generation (Slither's mutators, no tests run)
# ---------------------------------------------------------------------------------------------


def cmd_gen(a: argparse.Namespace) -> None:
    import inspect
    import tempfile

    import slither  # noqa: F401
    from slither import Slither
    from slither.tools.mutator.mutators import all_mutators
    from slither.tools.mutator.mutators.abstract_mutator import AbstractMutator

    root = Path(a.root).resolve()
    try:
        from importlib.metadata import version

        slither_version = version("slither-analyzer")
    except Exception:  # pragma: no cover
        slither_version = "unknown"

    print("AbstractMutator.__init__" + str(inspect.signature(AbstractMutator.__init__)))
    mutators = sorted(
        (c for c in (getattr(all_mutators, n) for n in dir(all_mutators))
         if inspect.isclass(c) and issubclass(c, AbstractMutator) and c is not AbstractMutator),
        key=lambda c: c.NAME,
    )
    print("mutators: " + ", ".join(f"{m.NAME} ({m.HELP})" for m in mutators))

    # Reads the build-info forge already wrote; compiles nothing.
    sl = Slither(str(root), foundry_ignore_compile=True)
    scratch = Path(tempfile.mkdtemp())

    files: dict[str, dict] = {}
    for f in SCOPE:
        content = (root / f).read_bytes()
        files[f] = {"sha256": hashlib.sha256(content).hexdigest(), "contracts": [],
                    "mutants": [], "duplicates_dropped": 0, "noop_dropped": 0,
                    "old_text_differs": 0, "per_mutator_raw": Counter()}
    keyed: dict[tuple, dict] = {}
    seen_contracts: set[tuple] = set()

    for cu in sl.compilation_units:
        for contract in cu.contracts:
            if contract.is_interface:
                continue
            rel = os.path.relpath(contract.source_mapping.filename.absolute, root)
            if rel not in files:
                continue
            cid = (rel, contract.name)
            first_sight = cid not in seen_contracts
            seen_contracts.add(cid)
            if first_sight:
                files[rel]["contracts"].append(contract.name)
            content = (root / rel).read_bytes()
            for M in mutators:
                m = M(cu, 0, "", "", contract, None, False, scratch, [])
                try:
                    result = m._mutate()
                except Exception as e:  # a mutator that fails is reported, not hidden
                    print(f"::warning::{M.NAME} failed on {contract.name}: {e}")
                    files[rel].setdefault("mutator_errors", []).append(f"{M.NAME}: {e}")
                    continue
                for pfile, patches in result.get("patches", {}).items():
                    prel = os.path.relpath(pfile, root)
                    if prel != rel:
                        continue
                    for p in patches:
                        if first_sight:
                            files[rel]["per_mutator_raw"][M.NAME] += 1
                        key = (rel, p["start"], p["end"], p["new_string"])
                        original = content[p["start"]:p["end"]].decode("utf8", errors="replace")
                        if key in keyed:
                            entry = keyed[key]
                            if M.NAME != entry["mutator"] and M.NAME not in entry["also"]:
                                entry["also"].append(M.NAME)
                                files[rel]["duplicates_dropped"] += 1
                            continue
                        if p["new_string"] == original:
                            if first_sight:
                                files[rel]["noop_dropped"] += 1
                            continue
                        entry = {
                            "mutator": M.NAME, "also": [], "contract": contract.name,
                            "line": p["line_number"], "start": p["start"], "end": p["end"],
                            "original": original, "mutated": p["new_string"],
                        }
                        if p.get("old_string") != original:
                            entry["slither_old_text"] = p.get("old_string")
                            files[rel]["old_text_differs"] += 1
                        keyed[key] = entry
                        files[rel]["mutants"].append(entry)

    for rel, fd in files.items():
        fd["mutants"].sort(key=lambda e: (e["start"], e["end"], e["mutator"], e["mutated"]))
        for i, e in enumerate(fd["mutants"]):
            e["id"] = i
        fd["per_mutator"] = dict(Counter(e["mutator"] for e in fd["mutants"]))
        fd["per_mutator_raw"] = dict(fd["per_mutator_raw"])
        if not fd["contracts"]:
            raise SystemExit(f"no contract of {rel} found in the build-info")

    out = {"slither_version": slither_version,
           "mutators": {m.NAME: m.HELP for m in mutators},
           "files": files}
    Path(a.out).write_text(json.dumps(out, indent=1), encoding="utf8")
    print(f"slither-analyzer {slither_version}")
    for rel, fd in files.items():
        print(f"{rel}: {len(fd['mutants'])} mutants ({', '.join(fd['contracts'])}); "
              f"same text from two mutators dropped: {fd['duplicates_dropped']}; "
              f"no-op dropped: {fd['noop_dropped']}; per mutator: {fd['per_mutator']}")


# ---------------------------------------------------------------------------------------------
# Matrix
# ---------------------------------------------------------------------------------------------


def cmd_plan(a: argparse.Namespace) -> None:
    data = json.loads(Path(a.mutants).read_text(encoding="utf8"))
    budget = a.budget_minutes * 60
    include = []
    rows = ["| Entry | File | Mutants | Shard | Workers | Suites |", "|---|---|---|---|---|---|"]

    def add(name, f, shard, shards, workers, tests, max_mutants):
        include.append({"name": name, "file": f, "shard": shard, "shards": shards,
                        "workers": workers, "tests": " ".join(tests), "max_mutants": max_mutants})
        rows.append(f"| {name} | `{f}` | {len(data['files'][f]['mutants'])} | {shard + 1}/{shards} "
                    f"| {workers} | {' '.join(tests)} |")

    for f in SCOPE:
        p = PLAN[f]
        n = len(data["files"][f]["mutants"])
        mutate = a.mode == "full" or (a.mode == "first" and f in a.mutate)
        if mutate:
            shards = max(1, math.ceil(n * p["sec"] / (p["workers"] * budget)))
            for k in range(shards):
                add(f"{short_name(f)}-{k + 1}of{shards}", f, k, shards, p["workers"], p["tests"], -1)
        elif a.mode == "first":
            add(f"{short_name(f)}-timing", f, 0, 1, p["workers"], p["tests"], 0)
            for variant in TIMING_VARIANTS.get(f, []):
                add(f"{short_name(f)}-timing-{variant}", f, 0, 1, p["workers"], [variant], 0)
    matrix = json.dumps({"include": include}, separators=(",", ":"))
    print("\n".join(rows))
    print(f"{len(include)} entries")
    if a.github_output:
        with open(a.github_output, "a", encoding="utf8") as fh:
            fh.write(f"matrix={matrix}\n")
    if a.summary:
        with open(a.summary, "a", encoding="utf8") as fh:
            fh.write("### Mutation matrix\n\n" + "\n".join(rows) + "\n\n")


# ---------------------------------------------------------------------------------------------
# Running mutants
# ---------------------------------------------------------------------------------------------

ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def clean(text: str) -> str:
    return ANSI.sub("", text)


class MemoryWatch(threading.Thread):
    """Lowest MemAvailable seen, from /proc/meminfo."""

    def __init__(self) -> None:
        super().__init__(daemon=True)
        self.total_mb, self.min_avail_mb = self._read()
        self.stop = threading.Event()

    @staticmethod
    def _read() -> tuple[int, int]:
        info = {}
        with open("/proc/meminfo", encoding="ascii") as fh:
            for line in fh:
                k, v = line.split(":", 1)
                info[k] = int(v.split()[0]) // 1024
        return info["MemTotal"], info["MemAvailable"]

    def run(self) -> None:
        while not self.stop.wait(2):
            self.min_avail_mb = min(self.min_avail_mb, self._read()[1])

    @property
    def peak_used_mb(self) -> int:
        return self.total_mb - self.min_avail_mb


def run_forge(cmd: list[str], cwd: Path, env: dict, timeout: float) -> dict:
    """Run one forge command in its own process group; kill the whole group on timeout."""
    start = time.time()
    with open(cwd / ".forge-run.log", "w+b") as log:
        proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT,
                                start_new_session=True)
        timed_out = False
        status = rusage = None
        while True:
            pid, status, rusage = os.wait4(proc.pid, os.WNOHANG)
            if pid:
                break
            if time.time() - start > timeout:
                timed_out = True
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                _, status, rusage = os.wait4(proc.pid, 0)
                break
            time.sleep(0.25)
        proc.returncode = os.waitstatus_to_exitcode(status)
        log.seek(0)
        out = clean(log.read().decode("utf8", errors="replace"))
    m = re.findall(r"Compiling (\d+) files? with", out)
    return {
        "rc": proc.returncode, "timed_out": timed_out, "seconds": round(time.time() - start, 1),
        "out": out, "compiled_files": sum(int(x) for x in m) if m else 0,
        "max_rss_mb": int(rusage.ru_maxrss // 1024) if rusage else None,
    }


def classify(r: dict) -> tuple[str, str]:
    out = r["out"]
    if r["timed_out"]:
        return "timed_out", ""
    if r["rc"] == 0:
        return "not_caught", ""
    if "Compiler run failed" in out or re.search(r"^Error: Compilation failed", out, re.M):
        m = re.search(r"^(Error \(\d+\):.*?)$\s*-->\s*(\S+)", out, re.M)
        if m:
            return "did_not_compile", f"{m.group(1)} at {m.group(2)}"[:300]
        errs = [x for x in re.findall(r"^(Error.*)$", out, re.M)
                if not re.match(r"Error: (Compiler run failed|Compilation failed)", x)]
        return "did_not_compile", (errs[0] if errs else "")[:300]
    fails = re.findall(r"^\[FAIL[^\n]*", out, re.M)
    if fails or re.search(r"Suite result: FAILED|Encountered \d+ failing tests?", out):
        return "caught", (fails[0] if fails else "")[:300]
    tail = "\n".join(out.strip().splitlines()[-15:])
    return "error", f"exit {r['rc']}: {tail}"[:1500]


def copy_tree(src: Path, dst: Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    for name in ["foundry.toml", "remappings.txt", "src", "test", "script", "lib", "out", "cache"]:
        if (src / name).exists():
            subprocess.run(["cp", "-a", str(src / name), str(dst / name)], check=True)


def cmd_run(a: argparse.Namespace) -> None:
    root = Path(a.root).resolve()
    outdir = Path(a.out).resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    data = json.loads(Path(a.mutants).read_text(encoding="utf8"))
    fdata = data["files"][a.file]
    original = (root / a.file).read_bytes()
    if hashlib.sha256(original).hexdigest() != fdata["sha256"]:
        raise SystemExit(f"{a.file} differs from the file the mutants were generated from")

    patterns = a.tests.split()
    suites = expand_suites(root, patterns, a.file)
    pattern = match_path(suites)
    cmd = ["forge", "test", "--match-path", pattern, "--fail-fast"]
    env = dict(os.environ, **TEST_ENV)
    mine = [m for m in fdata["mutants"] if m["id"] % a.shards == a.shard]
    if a.max_mutants >= 0:
        mine = mine[: a.max_mutants]
    hard_deadline = a.deadline_epoch

    meta = {
        "file": a.file, "shard": a.shard, "shards": a.shards, "workers": a.workers,
        "suites": suites, "command": " ".join(cmd[:3]) + f" '{pattern}' " + " ".join(cmd[4:]),
        "env": TEST_ENV, "mutants_in_file": len(fdata["mutants"]), "mutants_in_shard": len(mine),
        "slither_version": data["slither_version"],
    }
    print(json.dumps(meta, indent=1))
    (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")

    mem = MemoryWatch()
    mem.start()
    work = Path(a.work)
    workers = [work / f"w{i}" for i in range(a.workers)]
    t = time.time()
    for w in workers:
        copy_tree(root, w)
    print(f"copied the project into {a.workers} worker folders in {time.time() - t:.0f}s")

    def parallel(fn):
        results = [None] * len(workers)

        def go(i):
            results[i] = fn(i, workers[i])

        threads = [threading.Thread(target=go, args=(i,)) for i in range(len(workers))]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        return results

    def write_log(name: str, r: dict) -> None:
        (outdir / name).write_text(r["out"], encoding="utf8")

    # 1. The unmutated command, in every worker folder. It must pass.
    base = parallel(lambda i, w: run_forge(cmd, w, env, a.baseline_timeout))
    for i, r in enumerate(base):
        write_log(f"baseline-w{i}.log", r)
        print(f"baseline w{i}: exit {r['rc']} in {r['seconds']}s, compiled {r['compiled_files']} files, "
              f"max rss {r['max_rss_mb']} MB, timed out {r['timed_out']}")
    bad = [i for i, r in enumerate(base) if r["rc"] != 0 or r["timed_out"]]
    if bad:
        r = base[bad[0]]
        print("\n".join(r["out"].splitlines()[-60:]))
        meta["baseline"] = "FAILED"
        (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")
        raise SystemExit(f"BASELINE FAILED: the unmutated command does not pass in worker {bad[0]} "
                         f"(exit {r['rc']}, timed out {r['timed_out']}); no mutant was run")

    # 2. Timing: the same command after a change that recompiles what a mutant recompiles
    #    (a comment appended to the file), in every worker at once. It must pass too.
    def timing(i, w):
        (w / a.file).write_bytes(original + f"\n// timing run {i}\n".encode())
        try:
            return run_forge(cmd, w, env, a.baseline_timeout)
        finally:
            (w / a.file).write_bytes(original)

    calib = parallel(timing)
    for i, r in enumerate(calib):
        write_log(f"timing-w{i}.log", r)
        print(f"timing w{i}: exit {r['rc']} in {r['seconds']}s, compiled {r['compiled_files']} files, "
              f"max rss {r['max_rss_mb']} MB")
    bad = [i for i, r in enumerate(calib) if r["rc"] != 0 or r["timed_out"]]
    if bad:
        r = calib[bad[0]]
        print("\n".join(r["out"].splitlines()[-60:]))
        meta["baseline"] = "FAILED (timing run)"
        (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")
        raise SystemExit(f"BASELINE FAILED: the recompiled unmutated command does not pass in worker "
                         f"{bad[0]}; no mutant was run")
    slowest = max(r["seconds"] for r in calib)
    per_mutant_timeout = max(a.min_timeout, a.timeout_factor * slowest)
    meta.update({
        "baseline": "passed",
        "baseline_seconds": [r["seconds"] for r in base],
        "timing_seconds": [r["seconds"] for r in calib],
        "timing_compiled_files": [r["compiled_files"] for r in calib],
        "timing_max_rss_mb": [r["max_rss_mb"] for r in calib],
        "per_mutant_timeout_seconds": round(per_mutant_timeout),
    })
    (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")
    print(f"per-mutant timeout: {per_mutant_timeout:.0f}s ({a.timeout_factor} x slowest timing run, "
          f"at least {a.min_timeout}s); peak memory so far {mem.peak_used_mb} MB of {mem.total_mb} MB")

    # 3. The mutants.
    lock = threading.Lock()
    queue = list(mine)
    results: list[dict] = []
    durations: list[float] = []
    jsonl = open(outdir / "results.jsonl", "w", encoding="utf8")
    started = time.time()

    def record(m: dict, status: str, detail: str, r: dict | None) -> None:
        row = {
            "id": m["id"], "file": a.file, "line": m["line"], "mutator": m["mutator"],
            "kind": data["mutators"].get(m["mutator"], ""), "also": m["also"],
            "original": m["original"], "mutated": m["mutated"], "status": status,
            "detail": detail,
        }
        if r:
            row.update({"seconds": r["seconds"], "compiled_files": r["compiled_files"],
                        "max_rss_mb": r["max_rss_mb"]})
        with lock:
            results.append(row)
            jsonl.write(json.dumps(row) + "\n")
            jsonl.flush()
            n = len(results)
            print(f"[{n}/{len(mine)}] #{m['id']} L{m['line']} {m['mutator']} "
                  f"{m['original'][:60]!r} -> {m['mutated'][:60]!r}: {status}"
                  + (f" ({r['seconds']}s, {r['compiled_files']} files)" if r else ""), flush=True)

    def worker(i, w):
        target = w / a.file
        while True:
            with lock:
                if not queue:
                    return
                median = sorted(durations)[len(durations) // 2] if durations else slowest
                if time.time() + 1.5 * median > hard_deadline:
                    return
                m = queue.pop(0)
            mutated = original[: m["start"]] + m["mutated"].encode("utf8") + original[m["end"]:]
            target.write_bytes(mutated)
            try:
                limit = min(per_mutant_timeout, max(1, hard_deadline - time.time()))
                r = run_forge(cmd, w, env, limit)
            finally:
                target.write_bytes(original)
            if r["timed_out"] and limit < per_mutant_timeout:
                with lock:
                    queue.insert(0, m)
                return
            status, detail = classify(r)
            if status == "error":
                (outdir / f"error-{m['id']}.log").write_text(r["out"], encoding="utf8")
            with lock:
                durations.append(r["seconds"])
            record(m, status, detail, r)

    parallel(worker)
    for m in queue:
        record(m, "not_run", "stopped before the job's time limit", None)
    jsonl.close()
    mem.stop.set()

    totals = Counter(r["status"] for r in results)
    meta.update({
        "totals": {s: totals.get(s, 0) for s in STATUSES},
        "mutant_phase_seconds": round(time.time() - started),
        "peak_memory_used_mb": mem.peak_used_mb, "memory_total_mb": mem.total_mb,
    })
    (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")
    print(json.dumps(meta["totals"]))
    print(f"peak memory used: {mem.peak_used_mb} MB of {mem.total_mb} MB")
    if a.summary:
        with open(a.summary, "a", encoding="utf8") as fh:
            fh.write(f"### {a.file} shard {a.shard + 1}/{a.shards}\n\n"
                     f"Suites: {', '.join(suites)}\n\n"
                     + " | ".join(f"{s}: {meta['totals'][s]}" for s in STATUSES) + "\n\n")


# ---------------------------------------------------------------------------------------------
# Summary of all shards
# ---------------------------------------------------------------------------------------------


def md_code(text: str) -> str:
    text = text.replace("\n", " ").replace("|", "\\|")
    if len(text) > 120:
        text = text[:117] + "..."
    return "`" + text.replace("`", "'") + "`" if text else "(empty)"


def cmd_summarize(a: argparse.Namespace) -> None:
    data = json.loads(Path(a.mutants).read_text(encoding="utf8"))
    metas, rows = [], []
    for meta_path in sorted(Path(a.inp).glob("**/meta.json")):
        meta = json.loads(meta_path.read_text(encoding="utf8"))
        meta["_dir"] = str(meta_path.parent)
        metas.append(meta)
        res = meta_path.parent / "results.jsonl"
        if res.exists():
            rows += [json.loads(x) for x in res.read_text(encoding="utf8").splitlines() if x.strip()]
    by_file = defaultdict(list)
    for r in rows:
        by_file[r["file"]].append(r)

    lines = ["# Mutation testing results", "",
             f"Mutants generated with the mutators of slither-analyzer {data['slither_version']}.",
             "Test settings: " + ", ".join(f"{k}={v}" for k, v in TEST_ENV.items() if k != "NO_COLOR"),
             "", "| File | Generated | Run | Caught | Not caught | Did not compile | Timed out | Error | Not run | Shards reported |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    totals_json = {}
    for f in SCOPE:
        rs = by_file.get(f, [])
        c = Counter(r["status"] for r in rs)
        fmetas = [m for m in metas if m["file"] == f]
        shards = {m["shards"] for m in fmetas} or {0}
        gen = len(data["files"][f]["mutants"])
        reported = len({m["shard"] for m in fmetas if m.get("baseline") == "passed"})
        ran = sum(c[s] for s in STATUSES if s != "not_run")
        missing = gen - len(rs)
        totals_json[f] = {"generated": gen, "recorded": len(rs), "missing": missing,
                          **{s: c.get(s, 0) for s in STATUSES}}
        lines.append(f"| `{f}` | {gen} | {ran} | {c['caught']} | {c['not_caught']} | "
                     f"{c['did_not_compile']} | {c['timed_out']} | {c['error']} | "
                     f"{c['not_run'] + missing} | {reported}/{max(shards)} |")
    lines += ["", "Not run = stopped by the job time limit, or in a shard that did not report.", ""]
    lines += ["## Shards", "", "| File | Shard | Baseline | Timing run (s) | Files recompiled | Max RSS (MB) | Timeout per mutant (s) | Mutant phase (s) | Peak memory (MB) |",
              "|---|---|---|---|---|---|---|---|---|"]
    for m in sorted(metas, key=lambda m: (m["file"], m["shard"])):
        lines.append(f"| `{m['file']}` | {m['shard'] + 1}/{m['shards']} | {m.get('baseline', 'not reached')} | "
                     f"{m.get('timing_seconds', '')} | {m.get('timing_compiled_files', '')} | "
                     f"{m.get('timing_max_rss_mb', '')} | {m.get('per_mutant_timeout_seconds', '')} | "
                     f"{m.get('mutant_phase_seconds', '')} | {m.get('peak_memory_used_mb', '')} |")
    lines += ["", "## Suites per file", ""]
    seen = set()
    for m in sorted(metas, key=lambda m: m["file"]):
        if m["file"] in seen:
            continue
        seen.add(m["file"])
        lines.append(f"- `{m['file']}`: `{m['command']}`")
    lines += ["", "## Mutants not caught", ""]
    for f in SCOPE:
        nc = sorted((r for r in by_file.get(f, []) if r["status"] == "not_caught"),
                    key=lambda r: (r["line"], r["id"]))
        if not nc:
            continue
        lines += [f"### {f} ({len(nc)})", "", "| Line | Kind | Original | Mutated |", "|---|---|---|---|"]
        for r in nc:
            kind = r["mutator"] + (f" (also {', '.join(r['also'])})" if r.get("also") else "")
            lines.append(f"| {r['line']} | {kind} | {md_code(r['original'])} | {md_code(r['mutated'])} |")
        lines.append("")
    for status, title in [("timed_out", "Mutants that timed out"), ("error", "Runs that ended in a tool error")]:
        rs = [r for r in rows if r["status"] == status]
        if rs:
            lines += [f"## {title}", "", "| File | Line | Kind | Original | Mutated |", "|---|---|---|---|---|"]
            for r in sorted(rs, key=lambda r: (r["file"], r["line"])):
                lines.append(f"| `{r['file']}` | {r['line']} | {r['mutator']} | {md_code(r['original'])} | {md_code(r['mutated'])} |")
            lines.append("")
    Path(a.out).mkdir(parents=True, exist_ok=True)
    (Path(a.out) / "mutation-summary.md").write_text("\n".join(lines) + "\n", encoding="utf8")
    (Path(a.out) / "mutation-totals.json").write_text(json.dumps(totals_json, indent=1), encoding="utf8")
    with open(Path(a.out) / "mutation-all.jsonl", "w", encoding="utf8") as fh:
        for r in sorted(rows, key=lambda r: (r["file"], r["id"])):
            fh.write(json.dumps(r) + "\n")
    print("\n".join(lines[:40]))
    if a.summary:
        with open(a.summary, "a", encoding="utf8") as fh:
            fh.write("\n".join(lines[:60]) + "\n")


# ---------------------------------------------------------------------------------------------
# Known compiler bugs
# ---------------------------------------------------------------------------------------------

EVM_ORDER = ["homestead", "tangerineWhistle", "spuriousDragon", "byzantium", "constantinople",
             "petersburg", "istanbul", "berlin", "london", "paris", "shanghai", "cancun", "prague",
             "osaka"]


def evm_matches(cond: str, evm: str) -> bool:
    m = re.fullmatch(r"(>=|<=|>|<|=)?\s*(\w+)", cond.strip())
    if not m or m.group(2) not in EVM_ORDER:
        raise SystemExit(f"unknown evmVersion condition {cond!r}")
    op, ver = m.group(1) or "=", m.group(2)
    a_, b_ = EVM_ORDER.index(evm), EVM_ORDER.index(ver)
    return {"=": a_ == b_, ">=": a_ >= b_, "<=": a_ <= b_, ">": a_ > b_, "<": a_ < b_}[op]


def cmd_bugs(a: argparse.Namespace) -> None:
    by_version = json.loads(Path(a.by_version).read_text(encoding="utf8"))
    bugs = {b["name"]: b for b in json.loads(Path(a.bugs).read_text(encoding="utf8"))}
    entry = by_version[a.version]
    settings = {"viaIR": True, "optimizer": True, "yulOptimizer": True, "evm": a.evm}
    lines = [f"# Known bugs of solc {a.version}", "",
             f"Source: `docs/bugs_by_version.json` and `docs/bugs.json` of the Solidity repository, "
             f"commit `{a.source_commit}` (fetched {time.strftime('%Y-%m-%d', time.gmtime())}).",
             f"solc {a.version} was released {entry.get('released', '?')}; the list names "
             f"{len(entry['bugs'])} bugs for it.", "",
             f"Settings checked: via-IR on, optimizer on with {a.runs} runs (this also turns the Yul "
             f"optimizer on, its default), EVM version `{a.evm}`, ABI coder v2 (the default of 0.8.x). "
             "Each line says only whether the bug's trigger conditions can hold under these settings. "
             "It does not say whether any contract is affected.", ""]
    rows = []
    for name in entry["bugs"]:
        b = bugs[name]
        cond = b.get("conditions") or {}
        checks = []
        match = True
        for k, v in cond.items():
            if k == "viaIR":
                ok = v == settings["viaIR"]
                checks.append(f"via-IR must be {'on' if v else 'off'}: {'matches' if ok else 'does not match'}")
            elif k == "optimizer":
                ok = v == settings["optimizer"]
                checks.append(f"evmasm optimizer must be {'on' if v else 'off'}: {'matches' if ok else 'does not match'} (optimizer on)")
            elif k == "yulOptimizer":
                ok = v == settings["yulOptimizer"]
                checks.append(f"Yul optimizer must be {'on' if v else 'off'}: {'matches' if ok else 'does not match'}")
            elif k == "ABIEncoderV2":
                ok = v is True
                checks.append("ABI coder v2 required: matches (0.8.x default)" if v else
                              "ABI coder v1 required: does not match the default; only a file that says `pragma abicoder v1` would")
            elif k == "evmVersion":
                ok = evm_matches(v, a.evm)
                checks.append(f"EVM version {v}: {'matches' if ok else 'does not match'} `{a.evm}`")
            else:
                ok = True
                checks.append(f"unknown condition {k}={v}: not checked")
            match = match and ok
        if not cond:
            checks.append("no conditions: present under any settings")
        verdict = "CAN APPLY under these settings" if match else "does not apply under these settings"
        rows.append((b, cond, checks, verdict))
    lines += ["| Bug | Severity | Conditions | Settings check |", "|---|---|---|---|"]
    for b, cond, checks, verdict in rows:
        lines.append(f"| {b['name']} | {b.get('severity', '?')} | `{json.dumps(cond) if cond else 'none'}` | {verdict} |")
    lines.append("")
    for b, cond, checks, verdict in rows:
        lines += [f"## {b['name']}", "",
                  f"- Severity: {b.get('severity', '?')}",
                  f"- Introduced: {b.get('introduced', 'n/a')}; fixed: {b.get('fixed', 'n/a')}; published: {b.get('publish', 'n/a')}",
                  f"- Summary: {b.get('summary', '').strip()}",
                  f"- Trigger conditions: `{json.dumps(cond) if cond else 'none listed'}`",
                  f"- Settings check: {verdict}. " + "; ".join(checks) + ".",
                  f"- Link: {b.get('link', 'n/a')}", ""]
    Path(a.out).write_text("\n".join(lines), encoding="utf8")
    print("\n".join(lines))


# ---------------------------------------------------------------------------------------------
# Slither findings
# ---------------------------------------------------------------------------------------------

IMPACTS = ["High", "Medium", "Low", "Informational", "Optimization"]
CONFIDENCES = ["High", "Medium", "Low"]


def primary_location(det: dict) -> tuple[str, int | None]:
    for el in det.get("elements", []):
        sm = el.get("source_mapping") or {}
        path = sm.get("filename_relative") or sm.get("filename_short") or ""
        if path:
            lines = sm.get("lines") or [None]
            return path, lines[0]
    return "", None


def in_scope(path: str) -> bool:
    return any(path.endswith(f) for f in SCOPE)


def cmd_slither(a: argparse.Namespace) -> None:
    data = json.loads(Path(a.json).read_text(encoding="utf8"))
    if not data.get("success"):
        raise SystemExit(f"slither JSON reports failure: {data.get('error')}")
    dets = data.get("results", {}).get("detectors", [])
    kept, other = [], []
    for d in dets:
        path, line = primary_location(d)
        (kept if in_scope(path) else other).append((d, path, line))
    count = Counter((d["impact"], d["confidence"]) for d, _, _ in kept)
    lines = ["# Slither findings, in-scope files", "",
             f"slither-analyzer {a.version}. {len(kept)} findings whose first element is in an "
             f"in-scope file; {len(other)} findings reported only because a later element is in scope "
             "(listed at the end).", "",
             "| Impact | " + " | ".join(f"Confidence {c}" for c in CONFIDENCES) + " | Total |",
             "|---|" + "---|" * (len(CONFIDENCES) + 1)]
    for imp in IMPACTS:
        row = [count.get((imp, c), 0) for c in CONFIDENCES]
        lines.append(f"| {imp} | " + " | ".join(map(str, row)) + f" | {sum(row)} |")
    lines.append("")
    for imp in IMPACTS:
        group = [x for x in kept if x[0]["impact"] == imp]
        if not group:
            continue
        lines += [f"## {imp} ({len(group)})", ""]
        for d, path, line in sorted(group, key=lambda x: (CONFIDENCES.index(x[0]["confidence"]), x[0]["check"], x[1], x[2] or 0)):
            desc = " ".join(d.get("description", "").split())
            if len(desc) > 600:
                desc = desc[:597] + "..."
            lines.append(f"- [{d['check']}] confidence {d['confidence']}, `{path}#L{line}`: {desc}")
        lines.append("")
    if other:
        lines += ["## Reported only through a later in-scope element", ""]
        for d, path, line in other:
            lines.append(f"- [{d['check']}] {d['impact']}/{d['confidence']}, first element `{path}#L{line}`")
    Path(a.out).write_text("\n".join(lines) + "\n", encoding="utf8")
    print("\n".join(lines[:20]))


# ---------------------------------------------------------------------------------------------


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("suites")
    s.add_argument("--root", default="back")
    s.add_argument("--out")

    s = sub.add_parser("gen")
    s.add_argument("--root", default="back")
    s.add_argument("--out", required=True)

    s = sub.add_parser("plan")
    s.add_argument("--mutants", required=True)
    s.add_argument("--mode", choices=["first", "full"], required=True)
    s.add_argument("--mutate", nargs="*", default=["src/AgentReceiverFactory.sol"])
    s.add_argument("--budget-minutes", type=int, default=280)
    s.add_argument("--github-output")
    s.add_argument("--summary")

    s = sub.add_parser("run")
    s.add_argument("--root", default="back")
    s.add_argument("--mutants", required=True)
    s.add_argument("--file", required=True)
    s.add_argument("--tests", required=True)
    s.add_argument("--shard", type=int, required=True)
    s.add_argument("--shards", type=int, required=True)
    s.add_argument("--workers", type=int, default=2)
    s.add_argument("--max-mutants", type=int, default=-1)
    s.add_argument("--work", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--deadline-epoch", type=float, required=True)
    s.add_argument("--baseline-timeout", type=float, default=7200)
    s.add_argument("--timeout-factor", type=float, default=3.0)
    s.add_argument("--min-timeout", type=float, default=300)
    s.add_argument("--summary")

    s = sub.add_parser("summarize")
    s.add_argument("--mutants", required=True)
    s.add_argument("--in", dest="inp", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--summary")

    s = sub.add_parser("bugs")
    s.add_argument("--version", required=True)
    s.add_argument("--bugs", required=True)
    s.add_argument("--by-version", required=True)
    s.add_argument("--evm", default="paris")
    s.add_argument("--runs", type=int, default=200)
    s.add_argument("--source-commit", default="unknown")
    s.add_argument("--out", required=True)

    s = sub.add_parser("slither")
    s.add_argument("--json", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--version", default="")

    a = p.parse_args()
    {"suites": cmd_suites, "gen": cmd_gen, "plan": cmd_plan, "run": cmd_run,
     "summarize": cmd_summarize, "bugs": cmd_bugs, "slither": cmd_slither}[a.cmd](a)


if __name__ == "__main__":
    main()

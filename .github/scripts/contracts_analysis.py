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
    "test/CompanyRecord*.t.sol",
]
CONTROLLER = [
    "test/NoviController.t.sol",
    "test/NoviControllerPins.t.sol",
    "test/DeployMinimal.t.sol",
    "test/LegalBodyFactoryRelay.t.sol",
    "test/LegalBodyReleaseRehearsal.t.sol",
]
LEGAL_BODY = ["test/LegalBody*.t.sol", "test/DeployMinimal.t.sol"]

# first: the suites run first for each mutant; the file's other suites run only when these
# pass. A list of lists is several steps, run in order, each only when the ones before pass;
# the file's remaining suites are the last step. sec: expected wall seconds per mutant for one
# forge slot; slots: forge runs expected at once in one job (the runner caps them by measured
# memory). Both only size the shards. The values come from the 8-mutant samples of run
# 51404443432 (step-2 share taken as at least a quarter where the sample had none), with a
# margin of about a quarter; the factory's from the full run 51445618727, where a mutant took
# about 320 s on average and the second step (14 suites, 18 files to compile, 10.8 GB) caught
# 654 mutants, 403 of them in the three suites that are now a step of their own.
PLAN = {
    "src/AgentReceiverFactory.sol": {"tests": RECEIVER, "first": ["test/AgentReceiverFactory.t.sol"], "sec": 100, "slots": 3},
    "src/AgentReceiver.sol": {"tests": RECEIVER, "first": ["test/AgentReceiver.t.sol"], "sec": 240, "slots": 3},
    "src/libraries/GatewayBurnIntent.sol": {"tests": RECEIVER, "first": ["test/AgentReceiver.t.sol"], "sec": 240, "slots": 3},
    "src/CompanyRecord.sol": {"tests": ["test/CompanyRecord*.t.sol", "test/DeployTreasury.t.sol",
                                        "test/TreasurySurface.t.sol"],
                              "first": ["test/CompanyRecord.t.sol"], "sec": 120, "slots": 3},
    "src/TreasuryRecord.sol": {"tests": TREASURY, "first": ["test/TreasuryRecord*.t.sol"], "sec": 300, "slots": 3},
    "src/libraries/SignatureRule.sol": {"tests": TREASURY, "first": ["test/TreasuryRecordAct.t.sol"], "sec": 180, "slots": 2},
    "src/TextStore.sol": {"tests": ["test/TextStore.t.sol"] + TREASURY, "first": ["test/TextStore.t.sol"], "sec": 150, "slots": 2},
    "src/NoviController.sol": {"tests": CONTROLLER, "first": ["test/NoviController.t.sol"], "sec": 150, "slots": 3},
    "src/libraries/ControllerSelectors.sol": {"tests": CONTROLLER, "first": ["test/NoviController.t.sol"], "sec": 400, "slots": 3},
    "src/BreakGlassOneShot.sol": {"tests": CONTROLLER, "first": ["test/NoviController.t.sol"], "sec": 150, "slots": 3},
    "src/LegalBody.sol": {"tests": LEGAL_BODY, "first": ["test/LegalBody.t.sol"], "sec": 130, "slots": 1},
    "src/LegalBodyFactory.sol": {"tests": LEGAL_BODY,
                                 "first": [["test/LegalBodyFactory.t.sol"],
                                           ["test/LegalBodyUpgrade.t.sol", "test/LegalBodyGuardianChange.t.sol",
                                            "test/LegalBodyDisavow.t.sol"]],
                                 "sec": 330, "slots": 1},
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



# ---------------------------------------------------------------------------------------------
# Text helpers of this script's own mutators (no Slither import, so they can be tested alone)
# ---------------------------------------------------------------------------------------------

# One comparison operator standing alone: not part of <<, >>, =>, <=, >=, ==, != or a longer one.
REL_OP_RE = {
    "<": r"(?<![<=>!])<(?![<=])",
    ">": r"(?<![<=>!-])>(?![>=])",
    "<=": r"(?<![<])<=(?!=)",
    ">=": r"(?<![>])>=(?!=)",
    "==": r"(?<![=!<>])==(?!=)",
    "!=": r"!=(?!=)",
}


def _byte_offset(text: str, pos: int) -> int:
    return len(text[:pos].encode("utf8"))


def operator_span(src: bytes, exp: tuple[int, int], left_end: int | None, right_start: int | None,
                  op: str) -> tuple[int, int] | None:
    """Byte span of the operator `op` of one comparison whose text is src[exp[0]:exp[1]].
    First between its two operands, where only whitespace and parentheses may stand beside it;
    else the one standalone `op` in the comparison's text; else None (the comparison is skipped
    and reported, never guessed)."""
    if left_end is not None and right_start is not None and exp[0] <= left_end <= right_start <= exp[1]:
        gap = src[left_end:right_start].decode("utf8", errors="replace")
        m = re.fullmatch(r"([\s()]*)" + re.escape(op) + r"[\s()]*", gap)
        if m:
            start = left_end + _byte_offset(gap, len(m.group(1)))
            return start, start + len(op.encode("utf8"))
    text = src[exp[0]:exp[1]].decode("utf8", errors="replace")
    hits = list(re.finditer(REL_OP_RE[op], text))
    if len(hits) == 1:
        start = exp[0] + _byte_offset(text, hits[0].start())
        return start, start + len(op.encode("utf8"))
    return None


def modifier_spans(src: bytes, fn: tuple[int, int], names: list[str]) -> list[tuple[int, int]]:
    """Byte spans of each invocation of the modifiers `names` in the header of the function
    whose text is src[fn[0]:fn[1]]: the name and its arguments, if any. The header is the text
    after the parameter list and before the body's opening brace (or the ';' of no body)."""
    text = src[fn[0]:fn[1]].decode("utf8", errors="replace")
    i = text.find("(")
    if i < 0:
        return []
    depth, j = 0, i
    while j < len(text):
        if text[j] == "(":
            depth += 1
        elif text[j] == ")":
            depth -= 1
            if depth == 0:
                break
        j += 1
    head0, depth, k = j + 1, 0, j + 1
    while k < len(text):
        ch = text[k]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        elif ch in "{;" and depth == 0:
            break
        k += 1
    header = text[head0:k]
    spans = []
    for name in names:
        for m in re.finditer(r"\b" + re.escape(name) + r"\b\s*(\((?:[^()]|\([^()]*\))*\))?", header):
            a = fn[0] + _byte_offset(text, head0 + m.start())
            b = fn[0] + _byte_offset(text, head0 + m.start() + len(m.group(0).rstrip()))
            spans.append((a, b))
    return sorted(set(spans))


class _OnePart:
    """A view of a contract that shows a mutator one function, or one state variable, of it:
    for a mutator that fails on the whole contract, so one bad part loses only its own
    mutants."""

    def __init__(self, contract, functions: list, variables: list) -> None:
        self.__dict__["_contract"] = contract
        self.__dict__["functions_and_modifiers_declared"] = functions
        self.__dict__["functions_declared"] = [f for f in functions if f in contract.functions_declared]
        self.__dict__["state_variables_declared"] = variables

    def __getattr__(self, name):
        return getattr(self.__dict__["_contract"], name)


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


    from slither.core.declarations import Modifier
    from slither.core.expressions import Literal
    from slither.slithir.operations import Binary, BinaryType
    from slither.tools.mutator.utils.patch import create_patch_with_line

    def span_of(e) -> tuple[int, int] | None:
        sm = getattr(e, "source_mapping", None)
        if sm is None or sm.start is None or sm.length is None:
            return None
        return sm.start, sm.start + sm.length

    rel_types = [BinaryType.LESS, BinaryType.GREATER, BinaryType.LESS_EQUAL, BinaryType.GREATER_EQUAL,
                 BinaryType.EQUAL, BinaryType.NOT_EQUAL]
    notes: list[str] = []

    class OwnROR(AbstractMutator):
        """Slither 0.11.6's ROR builds the new text from the whole statement and writes it over
        the comparison alone: in run 51445618727 that made 90 mutants that cannot compile and
        others that were not the intended change, and on TreasuryRecord it raised
        'list index out of range' and made none. This one replaces the operator alone, on any
        operand type (Slither's skips an address on the left)."""

        NAME = "ROR"
        HELP = "Relational Operator Replacement (this script's: the operator alone is replaced)"

        def _mutate(self) -> dict:
            result: dict = {}
            src = Path(self.in_file).read_bytes()
            for function in self.contract.functions_and_modifiers_declared:
                for node in function.nodes:
                    if not self.should_mutate_node(node):
                        continue
                    for ir in node.irs:
                        if not (isinstance(ir, Binary) and ir.type in rel_types):
                            continue
                        e = ir.expression
                        span = None
                        exp = span_of(e)
                        if exp is not None:
                            left = getattr(e, "expression_left", None)
                            right = getattr(e, "expression_right", None)
                            if left is None and len(getattr(e, "expressions", []) or []) == 2:
                                left, right = e.expressions
                            ls, rs = span_of(left), span_of(right)
                            span = operator_span(src, exp, ls[1] if ls else None, rs[0] if rs else None,
                                                 ir.type.value)
                        if span is None:
                            notes.append(f"ROR skipped a comparison in {self.contract.name}.{function.name} "
                                         f"line {node.source_mapping.lines[0]}: {e}")
                            continue
                        start, end = span
                        line = src[:start].count(b"\n") + 1
                        for op in rel_types:
                            if op != ir.type:
                                create_patch_with_line(result, self.in_file, start, end,
                                                       ir.type.value, op.value, line)
            return result

    class OwnMVIE(AbstractMutator):
        """Slither 0.11.6's MVIE with two guards: a variable with no expression of its own (one
        of a tuple declaration, as `(bool ok, uint256 x) = f();`) is skipped, which raised
        "'NoneType' object has no attribute 'source_mapping'" on LegalBodyFactory; and a state
        variable with no initialisation node takes its own line."""

        NAME = "MVIE"
        HELP = "variable initialization using an expression (this script's: tuple declarations skipped)"

        def _mutate(self) -> dict:
            result: dict = {}

            def add(v, line: int) -> None:
                e = v.expression
                if e is None or isinstance(e, Literal) or line in self.dont_mutate_line:
                    return
                old = v.source_mapping.content
                eq = old.find("=")
                if eq < 0:
                    return
                create_patch_with_line(result, self.in_file, v.source_mapping.start,
                                       e.source_mapping.start + e.source_mapping.length, old, old[:eq], line)

            for v in self.contract.state_variables_declared:
                if v.initialized and not v.is_constant:
                    node = getattr(v, "node_initialization", None)
                    add(v, (node.source_mapping if node is not None else v.source_mapping).lines[0])
            for function in self.contract.functions_and_modifiers_declared:
                for v in function.local_variables:
                    if v.initialized:
                        add(v, v.source_mapping.lines[0])
            return result

    class OwnMR(AbstractMutator):
        """Slither's CR comments a modifier out to the end of its line, and with the brace on
        that line the file no longer compiles (26 of 29 in run 51445618727). This one removes
        one modifier invocation, name and arguments, from one function."""

        NAME = "MR"
        HELP = "Modifier Removal (this script's: one modifier removed from one function)"

        def _mutate(self) -> dict:
            result: dict = {}
            src = Path(self.in_file).read_bytes()
            for function in self.contract.functions_declared:
                names = sorted({m.name for m in function.modifiers if isinstance(m, Modifier)})
                fn = span_of(function)
                if not names or fn is None or function.source_mapping.filename.absolute != self.in_file:
                    continue
                for start, end in modifier_spans(src, fn, names):
                    create_patch_with_line(result, self.in_file, start, end, src[start:end], "",
                                           src[:start].count(b"\n") + 1)
            return result

    print("AbstractMutator.__init__" + str(inspect.signature(AbstractMutator.__init__)))
    mine = {M.NAME: M for M in (OwnROR, OwnMVIE, OwnMR)}
    mutators = sorted(
        [c for c in (getattr(all_mutators, n) for n in dir(all_mutators))
         if inspect.isclass(c) and issubclass(c, AbstractMutator) and c is not AbstractMutator
         and c.NAME not in mine] + list(mine.values()),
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
                    print(f"::warning::{M.NAME} failed on {contract.name}: {e}; retried part by part")
                    files[rel].setdefault("mutator_errors", []).append(f"{M.NAME}: {e}")
                    result = {"patches": defaultdict(list)}
                    parts = ([([], [v]) for v in contract.state_variables_declared]
                             + [([f], []) for f in contract.functions_and_modifiers_declared])
                    for fs, vs in parts:
                        piece = M(cu, 0, "", "", _OnePart(contract, fs, vs), None, False, scratch, [])
                        try:
                            got = piece._mutate()
                        except Exception as e2:
                            what = (fs or vs)[0].name
                            print(f"::warning::{M.NAME} failed on {contract.name}.{what}: {e2}")
                            files[rel].setdefault("parts_lost", []).append(f"{M.NAME} {contract.name}.{what}: {e2}")
                            continue
                        for pf, ps in got.get("patches", {}).items():
                            result["patches"][pf].extend(ps)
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
           "own_mutators": sorted(mine),
           "own_mutator_notes": sorted(set(notes)),
           "files": files}
    for n in sorted(set(notes)):
        print(f"::notice::{n}")
    Path(a.out).write_text(json.dumps(out, indent=1), encoding="utf8")
    print(f"slither-analyzer {slither_version}")
    for rel, fd in files.items():
        print(f"{rel}: {len(fd['mutants'])} mutants ({', '.join(fd['contracts'])}); "
              f"same text from two mutators dropped: {fd['duplicates_dropped']}; "
              f"no-op dropped: {fd['noop_dropped']}; per mutator: {fd['per_mutator']}")


# ---------------------------------------------------------------------------------------------
# Matrix
# ---------------------------------------------------------------------------------------------


def first_steps(first: list) -> str:
    """PLAN's "first" as the run command's --first: suites of one step separated by spaces,
    steps by ';'."""
    groups = first if first and isinstance(first[0], list) else [first]
    return ";".join(" ".join(g) for g in groups if g)


def cmd_plan(a: argparse.Namespace) -> None:
    """first: one file's mutants in full and a small sample of every other file's (timing and
    a check of the two steps). full: every mutant, the shards sized from PLAN."""
    data = json.loads(Path(a.mutants).read_text(encoding="utf8"))
    budget = a.budget_minutes * 60
    include = []
    rows = ["| Entry | File | Mutants in file | Shard | Max mutants | Workers | First step | All suites |",
            "|---|---|---|---|---|---|---|---|"]

    def add(name, f, shard, shards, max_mutants):
        p = PLAN[f]
        workers = max(p["slots"], a.workers)
        first = first_steps(p["first"])
        include.append({"name": name, "file": f, "shard": shard, "shards": shards, "workers": workers,
                        "tests": " ".join(p["tests"]), "first": first,
                        "max_mutants": max_mutants})
        rows.append(f"| {name} | `{f}` | {len(data['files'][f]['mutants'])} | {shard + 1}/{shards} | "
                    f"{'all' if max_mutants < 0 else max_mutants} | {workers} | {first} | "
                    f"{' '.join(p['tests'])} |")

    # The longest files first, so their shards start in the first wave.
    order = sorted(SCOPE, key=lambda f: -len(data["files"][f]["mutants"]) * PLAN[f]["sec"] / PLAN[f]["slots"])
    for f in order:
        p = PLAN[f]
        n = len(data["files"][f]["mutants"])
        if a.mode == "full" or f in a.mutate:
            shards = max(1, math.ceil(n * p["sec"] / (p["slots"] * budget)))
            for k in range(shards):
                add(f"{short_name(f)}-{k + 1}of{shards}", f, k, shards, -1)
        else:
            add(f"{short_name(f)}-sample", f, 0, 1, a.sample)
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


class MemoryBudget:
    """First come, first served: a forge run starts when its expected memory fits next to the
    runs already going, or when nothing else runs."""

    def __init__(self, budget_mb: float) -> None:
        self.budget = budget_mb
        self.used = 0.0
        self.cv = threading.Condition()
        self.next_ticket = 0
        self.serving = 0

    def acquire(self, mb: float) -> None:
        with self.cv:
            ticket = self.next_ticket
            self.next_ticket += 1
            while not (self.serving == ticket and (self.used == 0 or self.used + mb <= self.budget)):
                self.cv.wait()
            self.serving += 1
            self.used += mb
            self.cv.notify_all()

    def release(self, mb: float) -> None:
        with self.cv:
            self.used -= mb
            self.cv.notify_all()


def forge_test(suites: list[str]) -> list[str]:
    return ["forge", "test", "--match-path", match_path(suites), "--fail-fast"]


def show(cmd: list[str]) -> str:
    return " ".join(cmd[:3]) + f" '{cmd[3]}' " + " ".join(cmd[4:])


def cmd_run(a: argparse.Namespace) -> None:
    root = Path(a.root).resolve()
    outdir = Path(a.out).resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    data = json.loads(Path(a.mutants).read_text(encoding="utf8"))
    fdata = data["files"][a.file]
    original = (root / a.file).read_bytes()
    if hashlib.sha256(original).hexdigest() != fdata["sha256"]:
        raise SystemExit(f"{a.file} differs from the file the mutants were generated from")

    # The file's suites, in two steps: its own suites first, then the others only for a
    # mutant the first step did not catch. A mutant is caught when any of its suites fails.
    suites = expand_suites(root, a.tests.split(), a.file)
    groups = [expand_suites(root, g.split(), a.file) for g in a.first.split(";") if g.strip()]
    steps, taken = [], set()
    for g in groups:
        if not set(g) <= set(suites):
            raise SystemExit(f"first-step suites {g} are not all in {suites}")
        g = [x for x in g if x not in taken]
        if g:
            steps.append(g)
            taken.update(g)
    rest = [s for s in suites if s not in taken]
    if rest:
        steps.append(rest)
    if not steps:
        steps = [suites]
    cmds = [forge_test(x) for x in steps]
    full = forge_test(suites)
    env = dict(os.environ, **TEST_ENV)
    mine = [m for m in fdata["mutants"] if m["id"] % a.shards == a.shard]
    # A fixed shuffled order, so a shard stopped by the time limit has still sampled the whole file.
    mine.sort(key=lambda m: hashlib.sha256(f"{a.file}:{m['id']}".encode()).hexdigest())
    if a.max_mutants >= 0:
        mine = mine[: a.max_mutants]
    hard_deadline = a.deadline_epoch

    meta = {
        "file": a.file, "shard": a.shard, "shards": a.shards, "workers": a.workers,
        "suites": suites, "steps": steps, "command": show(full),
        "step_commands": [show(c) for c in cmds],
        "env": TEST_ENV, "mutants_in_file": len(fdata["mutants"]), "mutants_in_shard": len(mine),
        "slither_version": data["slither_version"],
    }
    print(json.dumps(meta, indent=1))
    (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")

    def save_meta() -> None:
        (outdir / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf8")

    def write_log(name: str, r: dict) -> None:
        (outdir / name).write_text(r["out"], encoding="utf8")

    mem = MemoryWatch()
    mem.start()
    work = Path(a.work)
    workers = [work / f"w{i}" for i in range(a.workers)]
    t = time.time()
    for w in workers:
        copy_tree(root, w)
    print(f"copied the project into {a.workers} worker folders in {time.time() - t:.0f}s")

    # 1. The unmutated command (all of the file's suites at once). It must pass.
    base = run_forge(full, workers[0], env, a.baseline_timeout)
    write_log("baseline.log", base)
    print(f"baseline: exit {base['rc']} in {base['seconds']}s, compiled {base['compiled_files']} files, "
          f"max rss {base['max_rss_mb']} MB, timed out {base['timed_out']}")
    tests_line = re.findall(r"^Ran \d+ test suites.*$", base["out"], re.M)
    if tests_line:
        print(tests_line[-1])
        meta["baseline_tests"] = tests_line[-1]
    if base["rc"] != 0 or base["timed_out"]:
        print("\n".join(base["out"].splitlines()[-60:]))
        meta["baseline"] = "FAILED"
        save_meta()
        raise SystemExit(f"BASELINE FAILED: the unmutated command does not pass (exit {base['rc']}, "
                         f"timed out {base['timed_out']}); no mutant was run")

    # 2. Timing: each step after a change that recompiles what a mutant recompiles (a comment
    #    appended to the file), on one worker alone. Each must pass. Their time sets the
    #    timeouts and their peak memory the number of forge runs that go at once.
    (workers[0] / a.file).write_bytes(original + b"\n// timing run\n")
    timing = []
    try:
        for k, c in enumerate(cmds):
            r = run_forge(c, workers[0], env, a.baseline_timeout)
            write_log(f"timing-step{k + 1}.log", r)
            print(f"timing step {k + 1}: exit {r['rc']} in {r['seconds']}s, compiled {r['compiled_files']} "
                  f"files, max rss {r['max_rss_mb']} MB")
            timing.append(r)
            if r["rc"] != 0 or r["timed_out"]:
                print("\n".join(r["out"].splitlines()[-60:]))
                meta["baseline"] = f"FAILED (timing run, step {k + 1})"
                save_meta()
                raise SystemExit(f"BASELINE FAILED: step {k + 1} does not pass after a recompile; "
                                 "no mutant was run")
    finally:
        (workers[0] / a.file).write_bytes(original)
    timeouts = [max(a.min_timeout, a.timeout_factor * r["seconds"]) for r in timing]
    need_mb = [max(r["max_rss_mb"] or 1, 1) * 1.15 for r in timing]
    budget = MemoryBudget(mem.total_mb * a.memory_share)
    meta.update({
        "baseline": "passed", "baseline_seconds": base["seconds"],
        "timing_seconds": [r["seconds"] for r in timing],
        "timing_compiled_files": [r["compiled_files"] for r in timing],
        "timing_max_rss_mb": [r["max_rss_mb"] for r in timing],
        "per_mutant_timeout_seconds": [round(x) for x in timeouts],
        "memory_budget_mb": round(budget.budget),
    })
    save_meta()
    print(f"timeouts per step: {[round(x) for x in timeouts]}s ({a.timeout_factor} x the timing run, "
          f"at least {a.min_timeout}s); memory budget {budget.budget:.0f} MB, per run "
          f"{[round(x) for x in need_mb]} MB", flush=True)

    # 3. The mutants.
    lock = threading.Lock()
    queue = list(mine)
    results: list[dict] = []
    durations: list[float] = []
    jsonl = open(outdir / "results.jsonl", "w", encoding="utf8")
    started = time.time()

    def record(m: dict, status: str, detail: str, runs: list[dict]) -> None:
        row = {
            "id": m["id"], "file": a.file, "line": m["line"], "mutator": m["mutator"],
            "kind": data["mutators"].get(m["mutator"], ""), "also": m["also"],
            "original": m["original"], "mutated": m["mutated"], "status": status,
            "detail": detail, "step": len(runs),
            "seconds": round(sum(r["seconds"] for r in runs), 1),
            "step_seconds": [r["seconds"] for r in runs],
            "compiled_files": [r["compiled_files"] for r in runs],
            "max_rss_mb": [r["max_rss_mb"] for r in runs],
        }
        with lock:
            results.append(row)
            jsonl.write(json.dumps(row) + "\n")
            jsonl.flush()
            print(f"[{len(results)}/{len(mine)}] #{m['id']} L{m['line']} {m['mutator']} "
                  f"{m['original'][:60]!r} -> {m['mutated'][:60]!r}: {status}"
                  + (f" at step {len(runs)} ({row['seconds']}s)" if runs else ""), flush=True)

    def worker(i: int, w: Path) -> None:
        target = w / a.file
        while True:
            with lock:
                if not queue:
                    return
                typical = sorted(durations)[len(durations) // 2] if durations else timing[0]["seconds"]
                if time.time() + 1.5 * typical > hard_deadline:
                    return
                m = queue.pop(0)
            target.write_bytes(original[: m["start"]] + m["mutated"].encode("utf8") + original[m["end"]:])
            runs: list[dict] = []
            cut = False
            status, detail = "not_caught", ""
            try:
                for k, c in enumerate(cmds):
                    budget.acquire(need_mb[k])
                    try:
                        # Set once the memory is ours: a run that waited for memory gets only
                        # the time left before the job's stop (run 51445618727 lost five shards
                        # to a limit set before the wait).
                        limit = min(timeouts[k], hard_deadline - time.time())
                        if limit < 5:
                            cut = True
                            break
                        r = run_forge(c, w, env, limit)
                    finally:
                        budget.release(need_mb[k])
                    if r["timed_out"] and limit < timeouts[k]:
                        cut = True
                        break
                    runs.append(r)
                    status, detail = classify(r)
                    if status == "error":
                        (outdir / f"error-{m['id']}-step{k + 1}.log").write_text(r["out"], encoding="utf8")
                    if status != "not_caught":
                        break
            finally:
                target.write_bytes(original)
            if cut:
                with lock:
                    queue.insert(0, m)
                return
            with lock:
                durations.append(sum(r["seconds"] for r in runs))
            record(m, status, detail, runs)

    threads = [threading.Thread(target=worker, args=(i, w)) for i, w in enumerate(workers)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    for m in queue:
        record(m, "not_run", "stopped before the job's time limit", [])
    jsonl.close()
    mem.stop.set()

    totals = Counter(r["status"] for r in results)
    meta.update({
        "totals": {s: totals.get(s, 0) for s in STATUSES},
        "decided_at_step": dict(Counter(str(r["step"]) for r in results if r["status"] != "not_run")),
        "mutant_phase_seconds": round(time.time() - started),
        "peak_memory_used_mb": mem.peak_used_mb, "memory_total_mb": mem.total_mb,
    })
    save_meta()
    print(json.dumps(meta["totals"]))
    print(f"decided at step: {meta['decided_at_step']}; peak memory used: {mem.peak_used_mb} MB "
          f"of {mem.total_mb} MB")
    if a.summary:
        with open(a.summary, "a", encoding="utf8") as fh:
            fh.write(f"### {a.file} shard {a.shard + 1}/{a.shards}\n\n"
                     + "".join(f"- step {k + 1}: `{show(c)}`\n" for k, c in enumerate(cmds)) + "\n"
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
    lines += ["## Shards", "", "Timing, files, RSS and timeouts are per step (first step, then the rest).", "",
              "| File | Shard | Mutants in shard | Baseline | Timing run (s) | Files recompiled | Max RSS (MB) | Timeout per mutant (s) | Decided at step | Mutant phase (s) | Peak memory (MB) |",
              "|---|---|---|---|---|---|---|---|---|---|---|"]
    for m in sorted(metas, key=lambda m: (m["file"], m["shard"])):
        lines.append(f"| `{m['file']}` | {m['shard'] + 1}/{m['shards']} | {m.get('mutants_in_shard', '')} | "
                     f"{m.get('baseline', 'not reached')} | "
                     f"{m.get('timing_seconds', '')} | {m.get('timing_compiled_files', '')} | "
                     f"{m.get('timing_max_rss_mb', '')} | {m.get('per_mutant_timeout_seconds', '')} | "
                     f"{m.get('decided_at_step', '')} | "
                     f"{m.get('mutant_phase_seconds', '')} | {m.get('peak_memory_used_mb', '')} |")
    lines += ["", "## Suites per file", ""]
    seen = set()
    for m in sorted(metas, key=lambda m: m["file"]):
        if m["file"] in seen:
            continue
        seen.add(m["file"])
        steps = m.get("step_commands") or [m["command"]]
        lines.append(f"- `{m['file']}`: " + "; then, if not caught: ".join(f"`{c}`" for c in steps))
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
    s.add_argument("--sample", type=int, default=8)
    s.add_argument("--workers", type=int, default=4, help="forge slots per job (memory caps them)")
    s.add_argument("--budget-minutes", type=int, default=290)
    s.add_argument("--github-output")
    s.add_argument("--summary")

    s = sub.add_parser("run")
    s.add_argument("--root", default="back")
    s.add_argument("--mutants", required=True)
    s.add_argument("--file", required=True)
    s.add_argument("--tests", required=True)
    s.add_argument("--first", default="",
                   help="suites run first, steps separated by ';'; each step only if the ones before pass")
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
    s.add_argument("--memory-share", type=float, default=0.8,
                   help="share of RAM (swap not counted) the parallel forge runs may plan to use")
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

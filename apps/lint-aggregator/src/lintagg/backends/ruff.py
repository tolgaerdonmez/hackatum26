"""Ruff backend for Python.

Ruff (https://docs.astral.sh/ruff/) runs at a pinned version through uv (``uvx --from ruff==<version> ruff``): uv
downloads it once into its own cache, so nothing is installed globally. Without ``uvx`` on PATH the run is skipped.

Rulesets:

- ``baseline``: ``rulesets/ruff/baseline.toml``, the same for every repository: pyflakes (F), pycodestyle errors
  (E7, E9), flake8-bugbear (B), flake8-bandit security checks (S, without the assert and pseudo-random rules), Pylint
  errors and warnings (PLE, PLW), blind excepts (BLE) and performance anti-patterns (PERF). No formatting, naming,
  import-order or docstring rules. Security and unused-argument rules are off in test files.
  Ruff runs with ``--config <baseline>``, so the target's own configuration is never read.
- ``repo``: the target's own configuration (``ruff.toml``, ``.ruff.toml`` or a ``[tool.ruff]`` table in
  ``pyproject.toml`` at the root). Skipped when there is none.

Ruff reads the files and writes nothing (``--no-cache``). Complexity and size come from lizard, not from ruff.
"""

import json
import os
import shutil
from pathlib import Path
from typing import List, Sequence

from .. import toolcache
from ..files import SourceFile
from ..model import Finding
from .base import Backend, BackendOutput, ScanContext, SkipRun

RUFF_VERSION = "0.17.6"
RULESET_DIR = Path(__file__).resolve().parent.parent / "rulesets" / "ruff"
BASELINE_CONFIG = RULESET_DIR / "baseline.toml"
BATCH = 400

# Rule code prefix -> (category, severity); the longest matching prefix wins.
_CLASSES = (
    ("F401", "unused", "note"), ("F841", "unused", "note"), ("F811", "unused", "warning"), ("F82", "bug-risk", "error"),
    ("F", "bug-risk", "warning"), ("E9", "bug-risk", "error"), ("E722", "bug-risk", "warning"), ("E7", "style", "note"),
    ("B", "bug-risk", "warning"), ("S", "security", "warning"), ("PLE", "bug-risk", "error"), ("PLW", "bug-risk", "warning"),
    ("BLE", "bug-risk", "warning"), ("PERF", "performance", "note"), ("ARG", "unused", "note"),
)


def classify(code: str):
    best = ("other", "warning", 0)
    for prefix, category, severity in _CLASSES:
        if code.startswith(prefix) and len(prefix) > best[2]:
            best = (category, severity, len(prefix))
    return best[0], best[1]


def _repo_config(root: Path):
    for name in ("ruff.toml", ".ruff.toml"):
        if (root / name).is_file():
            return root / name
    pyproject = root / "pyproject.toml"
    if pyproject.is_file() and "[tool.ruff" in pyproject.read_text(encoding="utf-8", errors="replace"):
        return pyproject
    return None


def convert(items: list, root: Path) -> List[Finding]:
    """Turn ruff's JSON output into findings with repository-relative paths."""
    out: List[Finding] = []
    base = os.path.realpath(str(root))
    for d in items:
        code = d.get("code") or "syntax-error"
        path = os.path.realpath(d.get("filename") or "")
        rel = os.path.relpath(path, base).replace(os.sep, "/") if path.startswith(base + os.sep) else (d.get("filename") or "")
        loc, end = d.get("location") or {}, d.get("end_location") or {}
        category, severity = classify(code) if d.get("code") else ("bug-risk", "error")
        out.append(Finding(
            backend="ruff", ruleset="baseline", rule=code, severity=severity, category=category, path=rel,
            start_line=int(loc.get("row") or 0), end_line=int(end.get("row") or 0), start_col=int(loc.get("column") or 0),
            message=str(d.get("message") or ""), rule_url=str(d.get("url") or "")))
    return out


class RuffBackend(Backend):
    name = "ruff"
    tool = "ruff"
    languages = ("python",)
    rulesets = ("baseline", "repo")

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        uvx = shutil.which("uvx")
        if not uvx:
            raise SkipRun("uvx (https://docs.astral.sh/uv/) is not on PATH")
        if ruleset == "repo":
            config = _repo_config(ctx.root)
            if config is None:
                raise SkipRun("no ruff configuration in the target (ruff.toml, .ruff.toml or [tool.ruff] in pyproject.toml)")
        else:
            config = BASELINE_CONFIG
        cmd = [uvx, "--quiet", "--from", "ruff==%s" % RUFF_VERSION, "ruff", "check", "--no-cache", "--no-fix",
               "--output-format", "json", "--exit-zero", "--force-exclude", "--config", str(config)]
        findings: List[Finding] = []
        paths = [f.path for f in files]
        for i in range(0, len(paths), BATCH):
            proc = toolcache.run(cmd + ["--"] + paths[i:i + BATCH], cwd=ctx.root, timeout=ctx.timeout)
            try:
                items = json.loads(proc.stdout or "[]")
            except ValueError as exc:
                raise toolcache.ToolError("ruff wrote no JSON: %s" % exc)
            batch = convert(items, ctx.root)
            for f in batch:
                f.ruleset = ruleset
            findings.extend(batch)
        return BackendOutput(tool_version=RUFF_VERSION, findings=findings)

"""Complexity backend: per-file size and complexity metrics and threshold findings from lizard.

lizard (https://github.com/terryyin/lizard) is installed at a pinned version into a virtual environment in
the tool cache and run in a subprocess through ``_lizard_driver.py``, which uses lizard's Python API and
writes one JSON document. lintagg never imports lizard itself.

Every analysed file gets one ``FileMetric``. Findings (category ``complexity``, ruleset ``baseline``):

=====================  =========================================  ======================================
rule                   warning                                    error
=====================  =========================================  ======================================
high-complexity        function CCN > ``CCN_WARNING`` (15)        CCN > ``CCN_ERROR`` (30)
long-function          function NLOC > ``FUNCTION_NLOC_WARNING``  NLOC > ``FUNCTION_NLOC_ERROR`` (200)
                       (80)
too-many-parameters    parameters > ``PARAMETERS_WARNING`` (6)    -
large-file             file NLOC > ``FILE_NLOC_WARNING`` (1000)   NLOC > ``FILE_NLOC_ERROR`` (2500)
parse-error            (note) lizard could not read or parse the file; the file gets no metric
=====================  =========================================  ======================================

CCN is McCabe cyclomatic complexity as lizard counts it; NLOC is lines of code without blanks and
comments. Function findings span the function's lines; file findings use start line 0. Constructors with
many injected dependencies are reported like any other function.

Known lizard behaviour (1.26.1) worth knowing when reading results:

* Nested functions, lambdas in JavaScript/TypeScript and arrow callbacks are separate functions named
  ``(anonymous)``; their complexity does not count towards the enclosing function. Java lambdas do count
  towards the enclosing method.
* For a TypeScript arrow function whose parameter list spans several lines, lizard starts the function at
  the ``=>`` line while counting the parameter lines in its NLOC. The start line is then moved up to
  ``end_line - nloc + 1`` (exact when the function contains no blank or comment lines).
* ``.mts`` and ``.cts`` files are analysed with lizard's TypeScript reader.
"""

import json
import os
import sys
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from .. import toolcache
from ..files import SourceFile, language_of
from ..model import FileMetric, Finding
from .base import Backend, BackendOutput, ScanContext

# Pinned tool versions. pygments is imported by lizard_languages at start-up; pathspec (lizard's other
# dependency) is only used for lizard's own file discovery, which the driver does not use.
LIZARD_VERSION = "1.26.1"
LIZARD_SHA256 = "344e2bfb1b41d31207223ba844fac1f84da80053edf901b3df4ee051b152d0f5"  # lizard-1.26.1-py2.py3-none-any.whl
PYGMENTS_VERSION = "2.21.0"
PYGMENTS_SHA256 = "2363c69b61c4a97c838da3b130dcd6468f4848992b21a82f2a63ec34377137d9"  # pygments-2.21.0-py3-none-any.whl

# Thresholds: a value strictly greater than the threshold is reported.
CCN_WARNING = 15
CCN_ERROR = 30
FUNCTION_NLOC_WARNING = 80
FUNCTION_NLOC_ERROR = 200
PARAMETERS_WARNING = 6
FILE_NLOC_WARNING = 1000
FILE_NLOC_ERROR = 2500

CATEGORY = "complexity"
RULESET = "baseline"
DRIVER = Path(__file__).with_name("_lizard_driver.py")

# Languages of files.LANGUAGE_BY_EXT that lizard 1.26.1 has a reader for (all of them).
LANGUAGES = (
    "c", "cpp", "csharp", "dart", "go", "java", "javascript", "kotlin", "php", "python", "ruby", "rust",
    "scala", "swift", "typescript",
)


def _venv_python(venv: Path) -> Path:
    return venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def _install(tmp: Path) -> None:
    venv = tmp / "venv"
    toolcache.run([sys.executable, "-m", "venv", str(venv)], timeout=300)
    requirements = tmp / "requirements.txt"
    requirements.write_text(
        "lizard==%s --hash=sha256:%s\npygments==%s --hash=sha256:%s\n"
        % (LIZARD_VERSION, LIZARD_SHA256, PYGMENTS_VERSION, PYGMENTS_SHA256),
        encoding="utf-8",
    )
    toolcache.run(
        [str(_venv_python(venv)), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
         "--no-input", "--no-deps", "--require-hashes", "--only-binary=:all:", "-r", str(requirements)],
        timeout=600,
    )
    proc = toolcache.run([str(_venv_python(venv)), "-I", "-c", "from lizard_ext import version; print(version)"], timeout=60)
    if proc.stdout.strip() != LIZARD_VERSION:
        raise toolcache.ToolError("installed lizard reports version %r, expected %s" % (proc.stdout.strip(), LIZARD_VERSION))


def ensure_lizard(cache: Path) -> Path:
    """Path of the python interpreter of the cached lizard venv, installing it on first use."""
    return _venv_python(toolcache.install_once(cache, "lizard-%s" % LIZARD_VERSION, _install) / "venv")


def run_driver(python: Path, root: Path, paths: Sequence[str], work: Path, jobs: int, timeout: Optional[float]) -> dict:
    """Run the driver on ``paths`` (relative to ``root``) and return its JSON document."""
    request, output = work / "lizard-request.json", work / "lizard-output.json"
    request.write_text(json.dumps({"root": str(root), "jobs": jobs, "files": list(paths)}), encoding="utf-8")
    toolcache.run([str(python), "-I", str(DRIVER), str(request), str(output)], timeout=timeout)
    try:
        data = json.loads(output.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise toolcache.ToolError("lizard driver wrote no readable output: %s" % exc)
    if [f.get("path") for f in data.get("files", [])] != list(paths):
        raise toolcache.ToolError("lizard driver output does not match the requested files")
    return data


def _display_name(function: dict) -> str:
    name = function.get("name") or "(anonymous)"
    return "Anonymous function" if name == "(anonymous)" else "Function `%s`" % name


def _function_findings(path: str, function: dict) -> List[Finding]:
    found = []
    end = int(function.get("end_line") or 0)
    start = int(function.get("start_line") or 0)
    nloc, ccn, params = int(function.get("nloc") or 0), int(function.get("ccn") or 0), int(function.get("parameters") or 0)
    if end and nloc > end - start + 1:  # lizard started the function after a multi-line parameter list
        start = max(1, end - nloc + 1)
    who = _display_name(function)

    def add(rule: str, severity: str, message: str) -> None:
        found.append(Finding(
            backend="lizard", ruleset=RULESET, rule=rule, severity=severity, category=CATEGORY,
            path=path, start_line=start, end_line=end, message=message))

    if ccn > CCN_WARNING:
        limit, severity = (CCN_ERROR, "error") if ccn > CCN_ERROR else (CCN_WARNING, "warning")
        add("high-complexity", severity, "%s has cyclomatic complexity %d (threshold %d)" % (who, ccn, limit))
    if nloc > FUNCTION_NLOC_WARNING:
        limit, severity = (FUNCTION_NLOC_ERROR, "error") if nloc > FUNCTION_NLOC_ERROR else (FUNCTION_NLOC_WARNING, "warning")
        add("long-function", severity, "%s has %d lines of code (threshold %d)" % (who, nloc, limit))
    if params > PARAMETERS_WARNING:
        add("too-many-parameters", "warning", "%s has %d parameters (threshold %d)" % (who, params, PARAMETERS_WARNING))
    return found


def convert(data: dict) -> Tuple[List[Finding], List[FileMetric]]:
    """Turn the driver's JSON document into findings and file metrics, in the driver's file order."""
    findings: List[Finding] = []
    metrics: List[FileMetric] = []
    for entry in data.get("files", []):
        path = str(entry["path"]).replace(os.sep, "/")
        if "error" in entry:
            findings.append(Finding(
                backend="lizard", ruleset=RULESET, rule="parse-error", severity="note", category="other",
                path=path, start_line=0, message="lizard could not analyse this file: %s" % entry["error"]))
            continue
        functions = entry.get("functions") or []
        ccns = [int(f.get("ccn") or 0) for f in functions]
        nloc = int(entry.get("nloc") or 0)
        metrics.append(FileMetric(
            path=path, language=language_of(path) or "", nloc=nloc, functions=len(functions),
            max_ccn=max(ccns) if ccns else 0, avg_ccn=round(sum(ccns) / len(ccns), 2) if ccns else 0.0))
        if nloc > FILE_NLOC_WARNING:
            limit, severity = (FILE_NLOC_ERROR, "error") if nloc > FILE_NLOC_ERROR else (FILE_NLOC_WARNING, "warning")
            findings.append(Finding(
                backend="lizard", ruleset=RULESET, rule="large-file", severity=severity, category=CATEGORY,
                path=path, start_line=0, message="File has %d lines of code (threshold %d)" % (nloc, limit)))
        for function in functions:
            findings.extend(_function_findings(path, function))
    return findings, metrics


class LizardBackend(Backend):
    name = "lizard"
    tool = "lizard"
    languages = LANGUAGES
    rulesets = ("baseline",)

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        python = ensure_lizard(ctx.cache)
        data = run_driver(python, ctx.root, [f.path for f in files], ctx.work, ctx.jobs, ctx.timeout)
        findings, metrics = convert(data)
        return BackendOutput(tool_version=str(data.get("version") or LIZARD_VERSION), findings=findings, file_metrics=metrics)

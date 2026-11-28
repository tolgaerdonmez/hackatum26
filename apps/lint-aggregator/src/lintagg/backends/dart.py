"""Dart analyzer backend (``dart analyze``) for Dart and Flutter packages.

The analyzer needs the package's dependencies resolved, which ``pub get`` writes next to the pubspec
(``.dart_tool/``, ``pubspec.lock``). lintagg never writes into the scanned checkout, so the backend copies the
tracked files into its scratch directory, runs ``pub get`` in every package that holds analysed files (with the
target's own ``pubspec.lock`` when it is tracked, so the analysed dependency versions are the ones the repository
pins) and analyses the copy. A package that depends on the Flutter SDK needs ``flutter``; a plain Dart package
``dart``. The SDK comes from the ``LINTAGG_FLUTTER`` variable (path of the ``flutter`` executable), else
``LINTAGG_DART``, else ``flutter`` / ``dart`` on PATH, for example inside ``nix shell nixpkgs#flutter``;
without one the run is skipped. Pub's cache defaults to ``<tool cache>/pub-cache`` (``PUB_CACHE`` overrides it).

Rulesets:

- ``baseline``: ``rulesets/dart/analysis_options.yaml``, the same for every repository, replaces the package's
  own analysis options: the analyzer's errors, warnings and hints plus a fixed list of correctness lints (closing
  sinks and subscriptions, unawaited futures, BuildContext across async gaps, empty catches, ...). No style lints.
- ``repo``: the package's own ``analysis_options.yaml`` (its ``include:`` of flutter_lints or lints resolved by
  pub get). Skipped when no package has one.

When ``pub get`` cannot solve the pinned versions with the SDK at hand (an app written for an older Flutter pins
a package the newer SDK pins differently, for example ``intl``), the backend retries up to three times with a
``pubspec_overrides.yaml`` in the copy that lets the direct dependencies named in pub's explanation float
(``any``); the overridden packages are logged, and the analysis then uses newer dependency versions than the
repository's lock file.

Pub needs network access on first use. The tool version is the SDK's (``dart --version``).
"""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from .. import toolcache
from ..files import SourceFile
from ..model import Finding
from .base import Backend, BackendOutput, ScanContext, SkipRun

RULESET_DIR = Path(__file__).resolve().parent.parent / "rulesets" / "dart"
BASELINE_OPTIONS = RULESET_DIR / "analysis_options.yaml"

_SEVERITY = {"ERROR": "error", "WARNING": "warning", "INFO": "note"}
_UNUSED = ("unused_", "dead_code", "unnecessary_")
_DESIGN = ("avoid_classes_with_only_static_members", "library_private_types_in_public_api")
_PERFORMANCE = ("avoid_slow_async_io",)


def classify(code: str, kind: str) -> str:
    if code.startswith(_UNUSED):
        return "unused"
    if code in _DESIGN:
        return "design"
    if code in _PERFORMANCE:
        return "performance"
    if kind in ("COMPILE_TIME_ERROR", "SYNTACTIC_ERROR", "STATIC_WARNING", "STATIC_TYPE_WARNING", "LINT", "HINT"):
        return "bug-risk"
    return "other"


def _sdk() -> Tuple[Optional[str], Optional[str]]:
    """(flutter, dart) executables, either may be None."""
    flutter = os.getenv("LINTAGG_FLUTTER") or shutil.which("flutter")
    dart = os.getenv("LINTAGG_DART") or shutil.which("dart")
    if flutter and not dart:
        # The Flutter SDK layout: bin/flutter next to bin/dart, or the SDK's own bin/cache/dart-sdk/bin/dart.
        here = os.path.dirname(os.path.realpath(flutter))
        for bundled in (os.path.join(here, "dart"), os.path.join(here, "cache", "dart-sdk", "bin", "dart")):
            if os.path.exists(bundled):
                dart = bundled
                break
    return flutter, dart


def direct_dependencies(pubspec: str) -> List[str]:
    """Names under the pubspec's top-level dependencies and dev_dependencies (two-space indented keys)."""
    names: List[str] = []
    section = None
    for line in pubspec.splitlines():
        if line and not line[0].isspace():
            section = line.split(":", 1)[0].strip()
            continue
        m = re.match(r"^  ([a-z_][a-z0-9_]*):", line)
        if m and section in ("dependencies", "dev_dependencies"):
            names.append(m.group(1))
    return names


def conflicting(message: str, direct: Sequence[str], sdk: Sequence[str]) -> List[str]:
    """Direct dependencies pub names in a version-solving failure, SDK packages excluded."""
    words = set(re.findall(r"[a-z_][a-z0-9_]*", message))
    return sorted(n for n in direct if n in words and n not in sdk)


def _pub_get(cmd: List[str], pkg_dir: Path, pubspec: str, extra: dict, timeout: float, log) -> List[str]:
    """Run pub get; on a version-solving failure retry with overrides. Returns the overridden packages."""
    direct = direct_dependencies(pubspec)
    sdk = re.findall(r"^  ([a-z_][a-z0-9_]*):\s*\n\s+sdk:", pubspec, re.M)
    overrides: List[str] = []
    for _ in range(4):
        try:
            toolcache.run(cmd, cwd=pkg_dir, env=extra, timeout=timeout)
            return overrides
        except toolcache.ToolError as exc:
            more = [n for n in conflicting(str(exc), direct, sdk) if n not in overrides]
            if "version solving failed" not in str(exc) or not more or len(overrides) >= 12:
                raise
            overrides.extend(more)
            (pkg_dir / "pubspec_overrides.yaml").write_text(
                "dependency_overrides:\n" + "".join("  %s: any\n" % n for n in sorted(overrides)), encoding="utf-8")
            log("[dart] pub could not solve the pinned versions; retrying with overrides for %s" % ", ".join(sorted(overrides)))
    raise toolcache.ToolError("pub get failed after overriding %s" % ", ".join(overrides))


def _tracked(root: Path) -> List[str]:
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True).stdout
    return [p for p in out.decode("utf-8", "surrogateescape").split("\0") if p]


def packages_of(files: Sequence[SourceFile], tracked: Sequence[str]) -> Dict[str, List[str]]:
    """Package directory ('' = root) -> analysed files in it: the nearest tracked pubspec.yaml above each file."""
    roots = sorted({os.path.dirname(p) for p in tracked if os.path.basename(p) == "pubspec.yaml"}, key=len, reverse=True)
    out: Dict[str, List[str]] = {}
    for f in files:
        for r in roots:
            if r == "" or f.path.startswith(r + "/"):
                out.setdefault(r, []).append(f.path)
                break
    return out


def convert(doc: dict, copy_root: Path, ruleset: str, wanted: set) -> List[Finding]:
    """Findings for the diagnostics on ``wanted`` paths; diagnostics on other files (generated, ignored) are dropped."""
    found: List[Finding] = []
    base = os.path.realpath(str(copy_root))
    for d in doc.get("diagnostics", []):
        loc = d.get("location") or {}
        path = os.path.realpath(loc.get("file") or "")
        if not path.startswith(base + os.sep):
            continue
        rel = os.path.relpath(path, base).replace(os.sep, "/")
        if rel not in wanted:
            continue
        rng = loc.get("range") or {}
        start, end = rng.get("start") or {}, rng.get("end") or {}
        code = str(d.get("code") or "unknown")
        found.append(Finding(
            backend="dart", ruleset=ruleset, rule=code, severity=_SEVERITY.get(str(d.get("severity")), "warning"),
            category=classify(code, str(d.get("type") or "")), path=rel,
            start_line=int(start.get("line") or 0), end_line=int(end.get("line") or 0), start_col=int(start.get("column") or 0),
            message=str(d.get("problemMessage") or ""), rule_url=str(d.get("documentation") or "")))
    return found


class DartBackend(Backend):
    name = "dart"
    tool = "dart analyze"
    languages = ("dart",)
    rulesets = ("baseline", "repo")

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        flutter, dart = _sdk()
        if not flutter and not dart:
            raise SkipRun("needs the Dart or Flutter SDK: set LINTAGG_FLUTTER or LINTAGG_DART, or run inside nix shell nixpkgs#flutter")
        tracked = _tracked(ctx.root)
        packages = packages_of(files, tracked)
        if not packages:
            raise SkipRun("no Dart package (pubspec.yaml) holds the analysed files")
        extra = {"PUB_CACHE": os.getenv("PUB_CACHE") or str(ctx.cache / "pub-cache"), "FLUTTER_SUPPRESS_ANALYTICS": "true", "CI": "true"}
        copy = ctx.work / "src"
        for p in tracked:
            src = ctx.root / p
            if src.is_file() and not src.is_symlink():
                dest = copy / p
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(str(src), str(dest))
        findings: List[Finding] = []
        version = ""
        analysed = 0
        for pkg, paths in sorted(packages.items()):
            pkg_dir = copy / pkg if pkg else copy
            pubspec = (pkg_dir / "pubspec.yaml").read_text(encoding="utf-8", errors="replace")
            uses_flutter = "sdk: flutter" in pubspec
            if uses_flutter and not flutter:
                raise SkipRun("package %s needs the Flutter SDK (set LINTAGG_FLUTTER)" % (pkg or "."))
            if not dart:
                raise SkipRun("no dart executable next to flutter; set LINTAGG_DART")
            options = pkg_dir / "analysis_options.yaml"
            if ruleset == "repo":
                if not options.is_file():
                    continue
            else:
                shutil.copyfile(str(BASELINE_OPTIONS), str(options))
            _pub_get([flutter if uses_flutter else dart, "pub", "get"], pkg_dir, pubspec, extra, ctx.timeout, ctx.log)
            if not version:
                proc = toolcache.run([dart, "--version"], env=extra, timeout=120)
                version = (proc.stdout or proc.stderr).strip().split(" (")[0].replace("Dart SDK version: ", "")
            proc = toolcache.run([dart, "analyze", "--format=json", "--no-fatal-warnings", "."], cwd=pkg_dir, env=extra,
                                 timeout=ctx.timeout, ok_codes=(0, 1, 2, 3))
            text = proc.stdout.strip()
            start = text.find("{")
            try:
                doc = json.loads(text[start:]) if start >= 0 else {}
            except ValueError as exc:
                raise toolcache.ToolError("dart analyze wrote no JSON: %s" % exc)
            findings.extend(convert(doc, copy, ruleset, set(paths)))
            analysed += len(paths)
        if ruleset == "repo" and not analysed:
            raise SkipRun("no package has its own analysis_options.yaml")
        return BackendOutput(tool_version=version, findings=findings, files_analyzed=analysed if analysed != len(files) else None)

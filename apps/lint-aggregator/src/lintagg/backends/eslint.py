"""ESLint backend for TypeScript and JavaScript.

Rulesets:

- ``baseline``: the flat config ``rulesets/eslint/baseline.config.mjs`` with the pinned toolchain from
  ``rulesets/eslint/package-lock.json``, installed into the tool cache with ``npm ci``. ESLint runs with
  ``--no-config-lookup -c <config>`` so the target's own config is never loaded. Inline
  ``eslint-disable`` comments in the target are honoured, unused disable directives are not reported,
  and the target's bulk suppressions file (``eslint-suppressions.json``) is not applied. Messages that
  only say an inline comment names a rule the baseline does not load ("Definition for rule ... was not
  found") are dropped: they come from the target's plugins, not from its code.
- ``repo``: the target's own ``eslint.config.{js,mjs,cjs,ts}`` with the target's own installed ESLint
  (``<root>/node_modules/.bin/eslint``). Skipped when either is missing; dependencies are never
  installed into the target.

ESLint runs with the target root as working directory (it writes nothing there without ``--cache``)
and receives repository-relative paths, in batches that keep the command line short.
"""

import hashlib
import json
import os
import re
import shutil
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence

from .. import toolcache
from ..files import SourceFile
from ..model import Finding
from .base import Backend, BackendOutput, ScanContext, SkipRun

RULESET_DIR = Path(__file__).resolve().parent.parent / "rulesets" / "eslint"
BASELINE_CONFIG = "baseline.config.mjs"
REPO_CONFIGS = ("eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts")

# Keep each ESLint command line well below Linux' ARG_MAX (2 MB) and its 128 kB per-argument limit.
BATCH_CHARS = 50000
# Upper bound on ESLint worker threads. Each holds its own parser and ASTs: on Artemis (5,071 files)
# 4 threads peaked at 2.5 GB RSS in 32 s, 8 threads with smaller batches at 3.1 GB in 42 s.
MAX_THREADS = 4
# Files per worker thread below which ESLint's threads cost more than they save.
FILES_PER_THREAD = 40

_UNKNOWN_RULE = re.compile(r"^Definition for rule '[^']*' was not found\.?$")
_IGNORED = re.compile(r"^File ignored\b")

_CATEGORY_GROUPS = {
    "complexity": (
        "complexity", "max-depth", "max-lines", "max-lines-per-function", "max-nested-callbacks",
        "max-params", "@typescript-eslint/max-params", "max-statements", "max-classes-per-file",
    ),
    "unused": (
        "no-unused-vars", "@typescript-eslint/no-unused-vars", "no-unused-expressions",
        "@typescript-eslint/no-unused-expressions", "no-unused-labels", "no-unused-private-class-members",
        "no-unreachable", "no-useless-assignment", "no-useless-catch", "no-empty", "no-empty-pattern",
        "no-empty-static-block", "no-empty-function", "@typescript-eslint/no-empty-function",
        "no-unassigned-vars", "@typescript-eslint/no-unnecessary-type-constraint",
    ),
    "security": (
        "no-eval", "no-implied-eval", "@typescript-eslint/no-implied-eval", "no-new-func", "no-script-url",
    ),
    "design": (
        "@typescript-eslint/no-explicit-any", "@typescript-eslint/ban-ts-comment", "no-param-reassign",
        "@typescript-eslint/no-namespace", "@typescript-eslint/no-empty-object-type",
        "@typescript-eslint/no-unsafe-function-type", "@typescript-eslint/no-wrapper-object-types",
        "@typescript-eslint/no-require-imports", "@typescript-eslint/no-unsafe-declaration-merging",
        "@typescript-eslint/no-misused-new", "@typescript-eslint/no-this-alias",
        "@typescript-eslint/triple-slash-reference", "no-global-assign", "no-console", "no-debugger",
        "no-restricted-imports", "no-restricted-syntax",
    ),
    "style": (
        "prefer-const", "no-var", "prefer-rest-params", "prefer-spread", "no-useless-escape",
        "no-extra-boolean-cast", "no-irregular-whitespace", "no-regex-spaces", "no-octal",
        "no-nonoctal-decimal-escape", "@typescript-eslint/prefer-as-const",
        "@typescript-eslint/prefer-namespace-keyword", "@typescript-eslint/no-array-constructor",
        "@typescript-eslint/consistent-type-definitions", "@typescript-eslint/no-inferrable-types",
    ),
    "bug-risk": (
        "eqeqeq", "constructor-super", "for-direction", "getter-return", "no-async-promise-executor",
        "no-case-declarations", "no-class-assign", "no-compare-neg-zero", "no-cond-assign",
        "no-const-assign", "no-constant-binary-expression", "no-constant-condition", "no-control-regex",
        "no-delete-var", "no-dupe-args", "no-dupe-class-members", "no-dupe-else-if", "no-dupe-keys",
        "no-duplicate-case", "no-empty-character-class", "no-ex-assign", "no-fallthrough", "no-func-assign",
        "no-import-assign", "no-invalid-regexp", "no-loss-of-precision", "no-misleading-character-class",
        "no-new-native-nonconstructor", "no-obj-calls", "no-prototype-builtins", "no-redeclare",
        "no-self-assign", "no-setter-return", "no-shadow-restricted-names", "no-sparse-arrays",
        "no-this-before-super", "no-undef", "no-unexpected-multiline", "no-unsafe-finally",
        "no-unsafe-negation", "no-unsafe-optional-chaining", "no-useless-backreference", "no-with",
        "preserve-caught-error", "require-yield", "use-isnan", "valid-typeof",
        "@typescript-eslint/no-duplicate-enum-values", "@typescript-eslint/no-extra-non-null-assertion",
        "@typescript-eslint/no-non-null-asserted-optional-chain", "@typescript-eslint/no-non-null-assertion",
        "@typescript-eslint/no-floating-promises", "@typescript-eslint/no-misused-promises",
    ),
}
CATEGORY_BY_RULE: Dict[str, str] = {rule: cat for cat, rules in _CATEGORY_GROUPS.items() for rule in rules}


def category_of(rule: str) -> str:
    return CATEGORY_BY_RULE.get(rule, "other")


def _rel(path: str, root: Path) -> Optional[str]:
    """Repository-relative path, or None when ``path`` lies outside ``root``."""
    if not os.path.isabs(path):
        path = os.path.join(str(root), path)
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(str(root)))
    if rel == ".." or rel.startswith(".." + os.sep):
        return None
    return rel.replace(os.sep, "/")


def parse_output(doc, root: Path, ruleset: str) -> List[Finding]:
    """Findings from ESLint's ``json-with-metadata`` output (or the plain ``json`` result list)."""
    if isinstance(doc, list):
        results, rules_meta = doc, {}
    else:
        results = doc.get("results", [])
        rules_meta = (doc.get("metadata") or {}).get("rulesMeta") or {}
    findings: List[Finding] = []
    for result in results:
        path = _rel(result.get("filePath", ""), root)
        if path is None:
            continue
        for msg in result.get("messages", []):
            rule = msg.get("ruleId") or ""
            text = (msg.get("message") or "").strip()
            if not rule:
                if not msg.get("fatal"):
                    if _IGNORED.match(text):
                        continue  # the file was not analysed (ignore pattern or no matching config)
                    rule = "eslint-notice"
                else:
                    rule = "parse-error"
            elif rule not in rules_meta and _UNKNOWN_RULE.match(text):
                continue  # inline comment names a rule from a plugin the ruleset does not load
            severity = "error" if msg.get("severity") == 2 or msg.get("fatal") else "warning"
            url = ((rules_meta.get(rule) or {}).get("docs") or {}).get("url") or ""
            findings.append(Finding(
                backend="eslint", ruleset=ruleset, rule=rule, severity=severity,
                category="other" if rule == "eslint-notice" else category_of(rule), path=path,
                start_line=int(msg.get("line") or 0), end_line=int(msg.get("endLine") or 0),
                start_col=int(msg.get("column") or 0), message=text, rule_url=url,
            ))
    return findings


def batches(paths: Sequence[str], max_chars: int = BATCH_CHARS) -> List[List[str]]:
    """Split ``paths`` into consecutive batches whose joined length stays under ``max_chars``."""
    out: List[List[str]] = []
    current: List[str] = []
    size = 0
    for path in paths:
        if current and size + len(path) + 1 > max_chars:
            out.append(current)
            current, size = [], 0
        current.append(path)
        size += len(path) + 1
    if current:
        out.append(current)
    return out


def _arg(path: str) -> str:
    # A leading "-" would be read as an option.
    return "./" + path if path.startswith("-") else path


def toolchain_name() -> str:
    """Cache directory name: pinned ESLint version plus a hash of package.json and the lockfile."""
    digest = hashlib.sha256()
    for name in ("package.json", "package-lock.json"):
        digest.update((RULESET_DIR / name).read_bytes())
    return "eslint-%s-%s" % (pinned_version(), digest.hexdigest()[:12])


def pinned_version() -> str:
    data = json.loads((RULESET_DIR / "package.json").read_text(encoding="utf-8"))
    return data["dependencies"]["eslint"]


def install_toolchain(cache: Path, timeout: float = 900) -> Path:
    """Install the pinned toolchain into the cache (once) and return its directory."""

    def install(tmp: Path) -> None:
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(str(RULESET_DIR / name), str(tmp / name))
        npm = shutil.which("npm")
        if not npm:
            raise toolcache.ToolError("npm not found on PATH; it is needed to install ESLint")
        toolcache.run([npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"],
                      cwd=tmp, timeout=timeout)
        if not (tmp / "node_modules" / ".bin" / "eslint").exists():
            raise toolcache.ToolError("npm ci did not install eslint")

    return toolcache.install_once(cache, toolchain_name(), install)


class EslintBackend(Backend):
    name = "eslint"
    tool = "ESLint"
    languages = ("typescript", "javascript")

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        deadline = time.monotonic() + ctx.timeout
        if ruleset == "baseline":
            home = install_toolchain(ctx.cache)
            eslint = home / "node_modules" / ".bin" / "eslint"
            config = ctx.work / BASELINE_CONFIG
            shutil.copyfile(str(RULESET_DIR / BASELINE_CONFIG), str(config))
            # The config imports the pinned packages; let Node find them next to the config copy.
            os.symlink(str(home / "node_modules"), str(ctx.work / "node_modules"))
            suppressions = ctx.work / "no-suppressions.json"
            suppressions.write_text("{}\n", encoding="utf-8")
            options = ["--no-config-lookup", "-c", str(config), "--suppressions-location", str(suppressions)]
            version = pinned_version()
            supported = None  # the pinned version supports every option used
        elif ruleset == "repo":
            config_path = next((ctx.root / c for c in REPO_CONFIGS if (ctx.root / c).is_file()), None)
            if config_path is None:
                raise SkipRun("no ESLint flat config (%s) at the repository root" % ", ".join(REPO_CONFIGS))
            eslint = ctx.root / "node_modules" / ".bin" / "eslint"
            if not eslint.exists():
                raise SkipRun("%s found but the repository's dependencies are not installed "
                              "(no node_modules/.bin/eslint); lintagg does not install them" % config_path.name)
            version = toolcache.run([eslint, "--version"], cwd=ctx.root, timeout=120).stdout.strip().lstrip("v")
            supported = toolcache.run([eslint, "--help"], cwd=ctx.root, timeout=120).stdout
            options = ["-c", str(config_path)]
        else:
            raise SkipRun("unsupported ruleset %r" % ruleset)

        def has(flag: str) -> bool:
            return supported is None or flag in supported

        if has("--no-warn-ignored"):
            options.append("--no-warn-ignored")
        if ruleset == "repo" and has("--pass-on-unpruned-suppressions"):
            options.append("--pass-on-unpruned-suppressions")
        threads_ok = has("--concurrency")
        env = {"ESLINT_USE_FLAT_CONFIG": "true"}

        findings: List[Finding] = []
        paths = [f.path for f in files]
        for number, batch in enumerate(batches(paths), 1):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise toolcache.ToolError("timed out after %ss" % ctx.timeout)
            out = ctx.work / ("eslint-%d.json" % number)
            cmd = [str(eslint)] + options + ["-f", "json-with-metadata", "-o", str(out)]
            threads = min(ctx.jobs, MAX_THREADS, len(batch) // FILES_PER_THREAD)
            if threads_ok and threads > 1:
                cmd += ["--concurrency", str(threads)]
            cmd += [_arg(p) for p in batch]
            # Exit code 1 means lint errors were found, which is a successful run for us.
            proc = toolcache.run(cmd, cwd=ctx.root, env=env, timeout=remaining, ok_codes=(0, 1))
            if not out.is_file():
                tail = (proc.stderr or proc.stdout or "").strip()[-2000:]
                raise toolcache.ToolError("eslint wrote no output: %s" % tail)
            doc = json.loads(out.read_text(encoding="utf-8"))
            findings.extend(parse_output(doc, ctx.root, ruleset))
            ctx.log("[eslint/%s] batch %d: %d files" % (ruleset, number, len(batch)))
        return BackendOutput(tool_version=version, findings=findings)

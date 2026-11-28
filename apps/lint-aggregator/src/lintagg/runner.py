"""Run backends against a target and assemble the result."""

import os
import re
import shutil
import subprocess
import tempfile
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from . import fingerprint
from .backends.base import Backend, BackendOutput, ScanContext, SkipRun
from .files import SourceFile, discover_with_ignored, is_test_path
from .ignore import IgnoreSpec, summarise
from .model import CATEGORIES, SEVERITIES, FileMetric, Finding, RunInfo, ScanResult, Target, finding_sort_key
from .toolcache import cache_root
from .trace import tracer


def _git(root: Path, *args: str) -> str:
    try:
        return subprocess.run(
            ["git", "-C", str(root)] + list(args),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, universal_newlines=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def normalise_remote(url: str) -> str:
    """https page URL for a git remote, without credentials or a ``.git`` suffix."""
    url = url.strip()
    match = re.match(r"^(?:ssh://)?git@([^:/]+)[:/](.+)$", url)
    if match:
        url = "https://%s/%s" % (match.group(1), match.group(2))
    url = re.sub(r"^(https?://)[^/@]+@", r"\1", url)
    if not url.startswith(("http://", "https://")):
        return ""
    return re.sub(r"(\.git)?/?$", "", url)


def describe_target(root: Path, name: Optional[str] = None) -> Target:
    remote = normalise_remote(_git(root, "remote", "get-url", "origin"))
    default_name = remote.rsplit("/", 1)[-1] if remote else root.name
    return Target(name=name or default_name, commit=_git(root, "rev-parse", "HEAD"), remote_url=remote)


def _clean(findings: List[Finding], backend: Backend, ruleset: str, known: Dict[str, SourceFile]) -> List[Finding]:
    for f in findings:
        f.backend, f.ruleset = backend.name, ruleset
        f.path = f.path.replace(os.sep, "/")
        if f.path.startswith("./"):
            f.path = f.path[2:]
        if f.severity not in SEVERITIES:
            f.severity = "warning"
        if f.category not in CATEGORIES:
            f.category = "other"
        f.start_line = max(int(f.start_line or 0), 0)
        f.end_line = max(int(f.end_line or 0), 0)
        f.start_col = max(int(f.start_col or 0), 0)
        f.message = " ".join((f.message or "").split())
        source = known.get(f.path)
        f.is_test = source.is_test if source else is_test_path(f.path)
    return findings


def _one_run(
    backend: Backend, ruleset: str, base_ctx: ScanContext, known: Dict[str, SourceFile]
) -> Tuple[RunInfo, Optional[BackendOutput], float]:
    t = tracer()
    args = {"backend": backend.name, "ruleset": ruleset, "tool": backend.tool or backend.name, "languages": list(backend.languages)}
    with t.span("backend", "backend.run", target="%s/%s" % (backend.name, ruleset), target_kind="tool", args=args) as span:
        info, output, elapsed = _one_run_untraced(backend, ruleset, base_ctx, known)
        span.status = "error" if info.status == "failed" else info.status
        span.result = {"status": info.status, "files": info.files_analyzed, "findings": info.finding_count,
                       "tool_version": info.tool_version or None, "reason": info.reason or None}
        if t.enabled and output is not None:
            _trace_file_findings(t, backend.name, ruleset, output, known)
    return info, output, elapsed


def _trace_file_findings(t, backend: str, ruleset: str, output: BackendOutput, known: Dict[str, SourceFile]) -> None:
    """One event per file with findings of this run (files the scan gave to backends only)."""
    per_file: Dict[str, Counter] = {}
    for f in output.findings:
        if f.path in known:
            per_file.setdefault(f.path, Counter())[f.severity] += 1
    for path in sorted(per_file):
        c = per_file[path]
        t.point("backend", "file.findings", target=path, target_kind="file",
                args={"backend": backend, "ruleset": ruleset},
                result={"findings": sum(c.values()), "error": c["error"], "warning": c["warning"], "note": c["note"]})


def _one_run_untraced(
    backend: Backend, ruleset: str, base_ctx: ScanContext, known: Dict[str, SourceFile]
) -> Tuple[RunInfo, Optional[BackendOutput], float]:
    info = RunInfo(backend=backend.name, ruleset=ruleset, status="ok", tool=backend.tool or backend.name)
    started = time.monotonic()
    work = Path(tempfile.mkdtemp(prefix="lintagg-%s-%s-" % (backend.name, ruleset)))
    output: Optional[BackendOutput] = None
    try:
        ctx = ScanContext(
            root=base_ctx.root, files=base_ctx.files, cache=base_ctx.cache, work=work,
            jobs=base_ctx.jobs, timeout=base_ctx.timeout, log=base_ctx.log,
        )
        files = backend.select_files(ctx)
        if not files:
            raise SkipRun("no %s files in target" % "/".join(backend.languages))
        info.files_analyzed = len(files)
        base_ctx.log("[%s/%s] analysing %d files" % (backend.name, ruleset, len(files)))
        output = backend.run(ctx, ruleset, files)
        info.tool_version = output.tool_version
        if output.files_analyzed is not None:
            info.files_analyzed = output.files_analyzed
        _clean(output.findings, backend, ruleset, known)
        for metric in output.file_metrics:
            source = known.get(metric.path)
            metric.is_test = source.is_test if source else is_test_path(metric.path)
        info.finding_count = len(output.findings)
    except SkipRun as exc:
        info.status, info.reason, info.files_analyzed, output = "skipped", str(exc), 0, None
    except Exception as exc:  # isolate every backend failure
        info.status, info.reason, output = "failed", "%s: %s" % (type(exc).__name__, exc), None
    finally:
        shutil.rmtree(str(work), ignore_errors=True)
    elapsed = time.monotonic() - started
    base_ctx.log(
        "[%s/%s] %s%s in %.1fs"
        % (backend.name, ruleset, info.status,
           " (%d findings)" % info.finding_count if info.status == "ok" else ": " + info.reason, elapsed)
    )
    return info, output, elapsed


def scan(
    root: Path,
    backends: Sequence[Backend],
    rulesets: Sequence[str] = ("baseline",),
    jobs: Optional[int] = None,
    timeout: float = 3600,
    exclude: Sequence[str] = (),
    include_tests: bool = True,
    name: Optional[str] = None,
    cache: Optional[Path] = None,
    log: Callable[[str], None] = print,
    ignore: Optional[IgnoreSpec] = None,
    postprocess: Optional[Callable[[List[Finding]], List[Finding]]] = None,
) -> Tuple[ScanResult, dict]:
    """Scan ``root`` and return the result and a run log (timings; not part of the result).

    With ``ignore`` the source files it matches are never given to a backend, and findings or metrics a backend
    still reports for them (a repository configuration can scan whole directories) are dropped.
    ``postprocess`` (the .tnil rule overrides) may drop or re-level each run's findings before they are aggregated.
    """
    root = Path(root).resolve()
    if not root.is_dir():
        raise NotADirectoryError(str(root))
    t = tracer()
    with t.span("discover", "files.discover", target=root.name, target_kind="repo",
                args={"ignore": ignore.source if ignore is not None else None, "exclude": list(exclude)}) as span:
        files, ignored = discover_with_ignored(root, exclude, ignore)
        span.result = {"files": len(files), "ignored": len(ignored),
                       "languages": dict(sorted(Counter(f.language for f in files).items()))}
    if ignore is not None:
        log("ignore: %s leaves out %d source files" % (ignore.source, len(ignored)))
    if not include_tests:
        files = [f for f in files if not f.is_test]
    known = {f.path: f for f in files}
    jobs = jobs or os.cpu_count() or 1
    planned = [(b, r) for b in backends for r in (b.run_rulesets if b.run_rulesets is not None else rulesets)
               if r in b.rulesets]
    # Tools parallelise internally, so share the cores between concurrent runs.
    per_run_jobs = max(1, jobs // max(1, min(len(planned), 2)))
    ctx = ScanContext(
        root=root, files=files, cache=cache or cache_root(), work=root,
        jobs=per_run_jobs, timeout=timeout, log=log,
    )
    result = ScanResult(target=describe_target(root, name))
    result.source_files = dict(sorted(Counter(f.language for f in files).items()))
    started = time.time()
    with ThreadPoolExecutor(max_workers=max(1, min(len(planned), 2))) as pool:
        outcomes = list(pool.map(lambda pair: _one_run(pair[0], pair[1], ctx, known), planned))

    run_log = {"started_at": started, "runs": []}
    metrics: Dict[str, FileMetric] = {}
    for info, output, elapsed in outcomes:
        result.runs.append(info)
        run_log["runs"].append({"backend": info.backend, "ruleset": info.ruleset, "status": info.status, "seconds": round(elapsed, 2)})
        if output is None:
            continue
        if ignore is not None:
            kept = [f for f in output.findings if ignore.match(f.path) is None]
            info.finding_count -= len(output.findings) - len(kept)
            output.findings = kept
            output.file_metrics = [m for m in output.file_metrics if ignore.match(m.path) is None]
        if postprocess is not None:
            kept = postprocess(output.findings)
            info.finding_count -= len(output.findings) - len(kept)
            output.findings = kept
        result.findings.extend(output.findings)
        for metric in output.file_metrics:
            metrics.setdefault(metric.path, metric)
    with t.span("merge", "findings.merge", target=root.name, target_kind="repo") as span:
        fingerprint.assign(result.findings, fingerprint.read_lines(root))
        result.findings.sort(key=finding_sort_key)
        span.result = {"findings": len(result.findings), "files_with_metrics": len(metrics)}
    result.file_metrics = [metrics[p] for p in sorted(metrics)]
    if ignore is not None:
        result.ignored = summarise(ignore, ignored)
    run_log["seconds"] = round(time.time() - started, 2)
    return result, run_log


def has_failures(result: ScanResult) -> bool:
    return any(r.status == "failed" for r in result.runs)

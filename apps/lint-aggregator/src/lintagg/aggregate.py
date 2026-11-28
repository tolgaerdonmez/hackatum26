"""Roll a scan result up into modules, files, rules and rankings.

Everything here is computed from the :class:`~lintagg.model.ScanResult` alone.

Modules (implementation plan D7)
    The directory tree of every path in the result (findings and file metrics)
    is split recursively from the root: a directory holding more than
    ``MODULE_SHARE`` of all files is divided into its child directories, as long
    as it has any. Undivided directories are modules; the files directly inside
    a divided directory form a module named after that directory. Directories
    with a single child directory and no files of their own are descended
    through, so a module is never a bare ``de/tum`` style chain. With
    ``module_depth=N`` the first N directory segments of a path name its module.

Score (D8)
    ``score = 5 * errors + 2 * warnings + 0.5 * notes``, counted over the
    *scoring ruleset* only: ``baseline`` when the result contains it (the
    comparable one across repositories), otherwise the only ruleset present.
    Findings of other rulesets are reported in their own columns but never
    scored. ``density`` is the score per 1,000 lines of code (nloc from the file
    metrics) and ``None`` when nloc is unknown. Rankings sort by score
    descending, then by path; production code and test code are ranked
    separately.

Hotspots
    Production files that have both findings and file metrics. Each gets two
    percentiles among those files: ``p_score`` of its score and
    ``p_complexity`` of its complexity, where complexity is ``max_ccn`` with
    ``nloc`` breaking ties. A percentile is the share of files whose value is
    less than or equal to the file's value. ``hotspot = 100 * sqrt(p_score *
    p_complexity)``, rounded to one decimal, so a file only ranks high when it
    is high on both. Ties: higher score, then higher max_ccn, then path.
"""

import math
from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

from .model import SEVERITIES, ScanResult

MODULE_SHARE = 0.10  # a directory with more than this share of all files is divided
WEIGHTS = {"error": 5.0, "warning": 2.0, "note": 0.5}
SCORE_FORMULA = "score = 5 x errors + 2 x warnings + 0.5 x notes; density = score per 1,000 lines of code"
HOTSPOT_FORMULA = "hotspot = 100 x sqrt(percentile of score x percentile of max complexity), production files with metrics"
ROOT = "."


def weighted(counts: Dict[str, int]) -> float:
    return sum(WEIGHTS.get(s, 0.0) * n for s, n in counts.items())


def density_of(score: float, nloc: Optional[int]) -> Optional[float]:
    if not nloc:
        return None
    return round(score * 1000.0 / nloc, 2)


def _sorted_counter(counter: Dict[str, int]) -> Dict[str, int]:
    return {k: counter[k] for k in sorted(counter) if counter[k]}


def _severity_counts(counter: Dict[str, int]) -> Dict[str, int]:
    return {s: counter.get(s, 0) for s in SEVERITIES}


@dataclass
class FileStat:
    path: str
    module: str = ""
    is_test: bool = False
    language: str = ""
    nloc: Optional[int] = None
    functions: Optional[int] = None
    max_ccn: Optional[int] = None
    avg_ccn: Optional[float] = None
    severity: Dict[str, int] = field(default_factory=dict)  # scoring ruleset
    by_backend: Dict[str, int] = field(default_factory=dict)  # scoring ruleset
    by_category: Dict[str, int] = field(default_factory=dict)  # scoring ruleset
    by_ruleset: Dict[str, int] = field(default_factory=dict)  # every ruleset
    findings: int = 0  # scoring ruleset
    score: float = 0.0
    density: Optional[float] = None


@dataclass
class Rollup:
    """Sums over a set of files (one module, or one part of it)."""

    files: int = 0
    files_with_findings: int = 0
    nloc: int = 0
    nloc_files: int = 0  # files whose nloc is known
    max_ccn: Optional[int] = None
    severity: Dict[str, int] = field(default_factory=dict)
    by_backend: Dict[str, int] = field(default_factory=dict)
    by_category: Dict[str, int] = field(default_factory=dict)
    by_ruleset: Dict[str, int] = field(default_factory=dict)
    findings: int = 0
    score: float = 0.0
    density: Optional[float] = None

    def add(self, f: FileStat) -> None:
        self.files += 1
        if f.findings or f.by_ruleset:
            self.files_with_findings += 1
        if f.nloc is not None:
            self.nloc += f.nloc
            self.nloc_files += 1
        if f.max_ccn is not None and (self.max_ccn is None or f.max_ccn > self.max_ccn):
            self.max_ccn = f.max_ccn
        for target, source in ((self.severity, f.severity), (self.by_backend, f.by_backend),
                               (self.by_category, f.by_category), (self.by_ruleset, f.by_ruleset)):
            for k, n in source.items():
                target[k] = target.get(k, 0) + n
        self.findings += f.findings

    def finish(self) -> None:
        self.severity = _severity_counts(self.severity)
        self.by_backend = _sorted_counter(self.by_backend)
        self.by_category = _sorted_counter(self.by_category)
        self.by_ruleset = _sorted_counter(self.by_ruleset)
        self.score = weighted(self.severity)
        self.density = density_of(self.score, self.nloc if self.nloc_files else None)


@dataclass
class ModuleStat:
    path: str  # full directory path, "." for the root
    name: str  # short name: the path below the directory it was split from
    area: str  # the directory it was split from, with pass-through chains shortened
    all: Rollup = field(default_factory=Rollup)
    production: Rollup = field(default_factory=Rollup)
    test: Rollup = field(default_factory=Rollup)

    @property
    def label(self) -> str:
        return "%s (%s)" % (self.name, self.area) if self.area else self.name


@dataclass
class RuleStat:
    backend: str
    ruleset: str
    rule: str
    count: int = 0
    production: int = 0
    test: int = 0
    files: int = 0
    severity: str = ""  # most frequent severity of this rule
    category: str = ""  # most frequent category of this rule
    rule_url: str = ""
    score: float = 0.0


@dataclass
class Hotspot:
    path: str
    module: str
    hotspot: float
    score: float
    max_ccn: int
    nloc: int
    severity: Dict[str, int]


@dataclass
class Totals:
    findings: int = 0  # every ruleset
    by_ruleset: Dict[str, int] = field(default_factory=dict)
    by_run: Dict[Tuple[str, str], Dict[str, int]] = field(default_factory=dict)  # (backend, ruleset) -> severity
    # The rest counts the scoring ruleset only:
    scored: int = 0
    severity: Dict[str, int] = field(default_factory=dict)
    by_backend: Dict[str, Dict[str, int]] = field(default_factory=dict)  # backend -> severity
    by_category: Dict[str, Dict[str, int]] = field(default_factory=dict)  # category -> severity
    production: Dict[str, int] = field(default_factory=dict)  # severity
    test: Dict[str, int] = field(default_factory=dict)  # severity
    files: int = 0
    files_with_metrics: int = 0
    nloc: int = 0
    score: float = 0.0
    density: Optional[float] = None


@dataclass
class Aggregation:
    score_ruleset: str
    rulesets: List[str]
    module_mode: str  # "auto" or "depth N"
    modules: Dict[str, ModuleStat]  # by path, sorted by path
    files: Dict[str, FileStat]  # by path, sorted by path
    modules_production: List[ModuleStat]  # ranked, modules with production files
    modules_test: List[ModuleStat]
    files_production: List[FileStat]  # ranked
    files_test: List[FileStat]
    rules: List[RuleStat]  # every ruleset, by count
    hotspots: List[Hotspot]
    totals: Totals

    def module_of(self, path: str) -> str:
        return self.files[path].module


# ---------------------------------------------------------------- modules

def _split_parts(path: str) -> Tuple[str, ...]:
    return tuple(p for p in path.split("/") if p)


def _join(parts: Sequence[str]) -> str:
    return "/".join(parts) if parts else ROOT


def detect_modules(paths: Sequence[str], share: float = MODULE_SHARE) -> Dict[str, Tuple[str, str, str]]:
    """Map each path to ``(module path, name, area)`` by recursive splitting."""
    unique = sorted(set(paths))
    limit = share * len(unique)
    split_at: Dict[str, Tuple[Tuple[str, ...], int]] = {}  # path -> (module parts, length of the split parent)
    passthrough = set()  # directories with one child directory and no files

    def shorten(parts: Tuple[str, ...], start: int, end: int) -> str:
        """``parts[start:end]`` joined, with runs of pass-through directories inside it shown as one ellipsis."""
        out: List[str] = []
        skipping = False
        for i in range(start, end):
            middle = start < i < end - 1 and parts[:i] in passthrough and parts[:i + 1] in passthrough
            if middle:
                if not skipping:
                    out.append("\u2026")
                skipping = True
            else:
                out.append(parts[i])
                skipping = False
        return "/".join(out)

    def assign(module: Tuple[str, ...], parent_len: int, items: List[Tuple[Tuple[str, ...], str]]) -> None:
        for _, path in items:
            split_at[path] = (module, parent_len)

    def rec(prefix: Tuple[str, ...], parent_len: int, items: List[Tuple[Tuple[str, ...], str]]) -> None:
        depth = len(prefix)
        direct = [i for i in items if len(i[0]) == depth + 1]
        children: Dict[str, List[Tuple[Tuple[str, ...], str]]] = {}
        for item in items:
            if len(item[0]) > depth + 1:
                children.setdefault(item[0][depth], []).append(item)
        if children and not direct and len(children) == 1:
            passthrough.add(prefix)
            (child,) = children
            rec(prefix + (child,), parent_len, items)
        elif children and len(items) > limit:
            if direct:
                assign(prefix, max(depth - 1, 0), direct)
            for child in sorted(children):
                rec(prefix + (child,), depth, children[child])
        else:
            assign(prefix, min(parent_len, max(depth - 1, 0)), items)

    items = [(_split_parts(p), p) for p in unique]
    if items:
        rec((), 0, items)
    result: Dict[str, Tuple[str, str, str]] = {}
    names: Dict[Tuple[Tuple[str, ...], int], Tuple[str, str, str]] = {}
    for path, key in split_at.items():
        entry = names.get(key)
        if entry is None:
            module, parent_len = key
            entry = names[key] = (
                _join(module), shorten(module, parent_len, len(module)) or ROOT, shorten(module, 0, parent_len))
        result[path] = entry
    return result


def depth_modules(paths: Sequence[str], depth: int) -> Dict[str, Tuple[str, str, str]]:
    out = {}
    for path in set(paths):
        dirs = _split_parts(path)[:-1]
        module = _join(dirs[:max(depth, 0)])
        out[path] = (module, module, "")
    return out


# ---------------------------------------------------------------- aggregation

def _score_ruleset(result: ScanResult) -> str:
    present = {r.ruleset for r in result.runs} | {f.ruleset for f in result.findings}
    if "baseline" in present or not present:
        return "baseline"
    return sorted(present)[0]


def _percentiles(values: List[tuple]) -> List[float]:
    ordered = sorted(values)
    n = len(ordered)
    return [bisect_right(ordered, v) / n for v in values]


def _rank_files(files: List[FileStat]) -> List[FileStat]:
    return sorted(files, key=lambda f: (-f.score, f.path))


def _rank_modules(modules: List[ModuleStat], part: str) -> List[ModuleStat]:
    chosen = [m for m in modules if getattr(m, part).files]
    return sorted(chosen, key=lambda m: (-getattr(m, part).score, m.path))


def aggregate(result: ScanResult, module_depth: Optional[int] = None) -> Aggregation:
    score_rs = _score_ruleset(result)
    files: Dict[str, FileStat] = {}

    def stat(path: str, is_test: bool) -> FileStat:
        fs = files.get(path)
        if fs is None:
            fs = files[path] = FileStat(path=path, is_test=is_test)
        return fs

    for m in result.file_metrics:
        fs = stat(m.path, m.is_test)
        fs.language, fs.nloc, fs.functions, fs.max_ccn, fs.avg_ccn = m.language, m.nloc, m.functions, m.max_ccn, m.avg_ccn

    totals = Totals()
    by_ruleset: Counter = Counter()
    by_run: Dict[Tuple[str, str], Counter] = {}
    rules: Dict[Tuple[str, str, str], dict] = {}
    for f in result.findings:
        fs = files.get(f.path)
        if fs is None:
            fs = stat(f.path, f.is_test)
        fs.by_ruleset[f.ruleset] = fs.by_ruleset.get(f.ruleset, 0) + 1
        by_ruleset[f.ruleset] += 1
        run_key = (f.backend, f.ruleset)
        run = by_run.get(run_key)
        if run is None:
            run = by_run[run_key] = Counter()
        run[f.severity] += 1
        key = (f.backend, f.ruleset, f.rule)
        rule = rules.get(key)
        if rule is None:
            rule = rules[key] = {"n": 0, "test": 0, "files": set(), "sev": Counter(), "cat": Counter(), "url": set()}
        rule["n"] += 1
        if fs.is_test:
            rule["test"] += 1
        rule["files"].add(f.path)
        rule["sev"][f.severity] += 1
        rule["cat"][f.category] += 1
        if f.rule_url:
            rule["url"].add(f.rule_url)
        if f.ruleset != score_rs:
            continue
        fs.findings += 1
        fs.severity[f.severity] = fs.severity.get(f.severity, 0) + 1
        fs.by_backend[f.backend] = fs.by_backend.get(f.backend, 0) + 1
        fs.by_category[f.category] = fs.by_category.get(f.category, 0) + 1

    # Modules
    paths = list(files)
    if module_depth is not None:
        mapping, mode = depth_modules(paths, module_depth), "depth %d" % module_depth
    else:
        mapping, mode = detect_modules(paths), "auto"
    modules: Dict[str, ModuleStat] = {}
    for path in sorted(files):
        fs = files[path]
        fs.severity = _severity_counts(fs.severity)
        fs.by_backend = _sorted_counter(fs.by_backend)
        fs.by_category = _sorted_counter(fs.by_category)
        fs.by_ruleset = _sorted_counter(fs.by_ruleset)
        fs.score = weighted(fs.severity)
        fs.density = density_of(fs.score, fs.nloc)
        module, name, area = mapping[path]
        fs.module = module
        ms = modules.get(module)
        if ms is None:
            ms = modules[module] = ModuleStat(path=module, name=name, area=area)
        ms.all.add(fs)
        (ms.test if fs.is_test else ms.production).add(fs)
    modules = {k: modules[k] for k in sorted(modules)}
    for ms in modules.values():
        for part in (ms.all, ms.production, ms.test):
            part.finish()
    files = {k: files[k] for k in sorted(files)}

    # Totals
    totals.findings = len(result.findings)
    totals.by_ruleset = _sorted_counter(by_ruleset)
    totals.by_run = {k: _severity_counts(by_run[k]) for k in sorted(by_run)}
    sev, prod, test = Counter(), Counter(), Counter()
    backend_sev: Dict[str, Counter] = {}
    category_sev: Dict[str, Counter] = {}
    for fs in files.values():
        if fs.nloc is not None:
            totals.files_with_metrics += 1
            totals.nloc += fs.nloc
        for s, n in fs.severity.items():
            sev[s] += n
            (test if fs.is_test else prod)[s] += n
    for f in result.findings:
        if f.ruleset == score_rs:
            backend_sev.setdefault(f.backend, Counter())[f.severity] += 1
            category_sev.setdefault(f.category, Counter())[f.severity] += 1
    totals.files = len(files)
    totals.severity = _severity_counts(sev)
    totals.scored = sum(totals.severity.values())
    totals.production = _severity_counts(prod)
    totals.test = _severity_counts(test)
    totals.by_backend = {b: _severity_counts(backend_sev[b]) for b in sorted(backend_sev)}
    totals.by_category = {c: _severity_counts(category_sev[c]) for c in sorted(category_sev)}
    totals.score = weighted(totals.severity)
    totals.density = density_of(totals.score, totals.nloc if totals.files_with_metrics else None)

    # Rules
    rule_stats = []
    for (backend, ruleset, rule), r in rules.items():
        sev_counter: Counter = r["sev"]
        severity = sorted(sev_counter.items(), key=lambda kv: (-kv[1], SEVERITIES.index(kv[0]) if kv[0] in SEVERITIES else 9))[0][0]
        category = sorted(r["cat"].items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        rule_stats.append(RuleStat(
            backend=backend, ruleset=ruleset, rule=rule, count=r["n"], production=r["n"] - r["test"], test=r["test"],
            files=len(r["files"]), severity=severity, category=category, rule_url=min(r["url"]) if r["url"] else "",
            score=weighted(sev_counter),
        ))
    rule_stats.sort(key=lambda r: (r.ruleset != score_rs, -r.count, r.backend, r.ruleset, r.rule))

    # Hotspots
    candidates = [fs for fs in files.values() if not fs.is_test and fs.score > 0 and fs.max_ccn is not None]
    hotspots: List[Hotspot] = []
    if candidates:
        p_score = _percentiles([(fs.score,) for fs in candidates])
        p_cx = _percentiles([(fs.max_ccn, fs.nloc or 0) for fs in candidates])
        for fs, ps, pc in zip(candidates, p_score, p_cx):
            hotspots.append(Hotspot(
                path=fs.path, module=fs.module, hotspot=round(100.0 * math.sqrt(ps * pc), 1), score=fs.score,
                max_ccn=fs.max_ccn or 0, nloc=fs.nloc or 0, severity=dict(fs.severity),
            ))
        hotspots.sort(key=lambda h: (-h.hotspot, -h.score, -h.max_ccn, h.path))

    production_files = [fs for fs in files.values() if not fs.is_test]
    test_files = [fs for fs in files.values() if fs.is_test]
    module_list = list(modules.values())
    rulesets = sorted({r.ruleset for r in result.runs} | set(by_ruleset))
    return Aggregation(
        score_ruleset=score_rs,
        rulesets=rulesets,
        module_mode=mode,
        modules=modules,
        files=files,
        modules_production=_rank_modules(module_list, "production"),
        modules_test=_rank_modules(module_list, "test"),
        files_production=_rank_files(production_files),
        files_test=_rank_files(test_files),
        rules=rule_stats,
        hotspots=hotspots,
        totals=totals,
    )

"""Self-contained HTML report of a scan result.

The page is ``report_template.html`` with the data embedded as one JSON document
in a ``<script type="application/json">`` element. Findings are embedded as
compact rows that point into string tables; aggregates come from
:mod:`lintagg.aggregate` and always cover every finding, even when the embedded
finding rows are capped at :data:`MAX_FINDINGS`.
"""

import html
import json
from pathlib import Path
from typing import Dict, List, Optional

from . import __version__
from .aggregate import HOTSPOT_FORMULA, SCORE_FORMULA, WEIGHTS, Aggregation, Rollup
from .model import CATEGORIES, SEVERITIES, ScanResult

MAX_FINDINGS = 100_000  # finding rows embedded in the report; aggregates always count all
TEMPLATE = Path(__file__).with_name("report_template.html")
DATA_TOKEN = "/*__LINTAGG_DATA__*/"
TITLE_TOKEN = "__LINTAGG_TITLE__"


class _Table:
    """String table: each distinct string gets the index of its first use."""

    def __init__(self) -> None:
        self.items: List[str] = []
        self.index: Dict[str, int] = {}

    def __call__(self, value: str) -> int:
        i = self.index.get(value)
        if i is None:
            i = self.index[value] = len(self.items)
            self.items.append(value)
        return i


def _num(value):
    """JSON-friendly number: integral floats become ints."""
    if isinstance(value, float) and value == int(value):
        return int(value)
    return value


def _rollup(r: Rollup, backends: List[str], categories: List[str], others: List[str]) -> list:
    return [
        r.files, r.nloc if r.nloc_files else None, r.max_ccn,
        [r.severity.get(s, 0) for s in SEVERITIES], _num(r.score), r.density,
        [r.by_backend.get(b, 0) for b in backends], [r.by_category.get(c, 0) for c in categories],
        [r.by_ruleset.get(o, 0) for o in others], r.files_with_findings,
    ]


def build_data(result: ScanResult, agg: Aggregation, max_findings: int = MAX_FINDINGS) -> dict:
    """Everything the page needs, as plain JSON-compatible structures."""
    sev_index = {s: i for i, s in enumerate(SEVERITIES)}
    backends = sorted({r.backend for r in result.runs} | {f.backend for f in result.findings})
    categories = [c for c in CATEGORIES] + sorted({f.category for f in result.findings} - set(CATEGORIES))
    cat_index = {c: i for i, c in enumerate(categories)}
    rulesets = list(agg.rulesets)
    others = [r for r in rulesets if r != agg.score_ruleset]
    backend_index = {b: i for i, b in enumerate(backends)}

    module_paths = list(agg.modules)
    module_index = {p: i for i, p in enumerate(module_paths)}
    modules = [
        [m.path, m.name, m.area,
         _rollup(m.all, backends, categories, others), _rollup(m.production, backends, categories, others),
         _rollup(m.test, backends, categories, others)]
        for m in agg.modules.values()
    ]

    file_paths = list(agg.files)
    file_index = {p: i for i, p in enumerate(file_paths)}
    files = [
        [f.path, module_index[f.module], 1 if f.is_test else 0, f.language, f.nloc, f.max_ccn,
         [f.severity.get(s, 0) for s in SEVERITIES], _num(f.score), f.density,
         [f.by_ruleset.get(o, 0) for o in others], [f.by_backend.get(b, 0) for b in backends], f.functions]
        for f in agg.files.values()
    ]

    rule_index: Dict[tuple, int] = {}
    rules = []
    for i, r in enumerate(agg.rules):
        rule_index[(r.backend, r.ruleset, r.rule)] = i
        rules.append([backend_index[r.backend], rulesets.index(r.ruleset) if r.ruleset in rulesets else 0, r.rule,
                      sev_index.get(r.severity, 1), cat_index.get(r.category, len(CATEGORIES) - 1), r.rule_url,
                      r.count, r.production, r.test, r.files])

    # Pick and order the embedded findings: most severe first, then files with the highest score.
    score_of = {p: f.score for p, f in agg.files.items()}
    order = sorted(
        range(len(result.findings)),
        key=lambda i: _priority(result.findings[i], sev_index, score_of),
    )
    shown = order[:max(max_findings, 0)]
    messages = _Table()
    rows = []
    for i in shown:
        f = result.findings[i]
        rows.append([file_index[f.path], f.start_line, rule_index[(f.backend, f.ruleset, f.rule)],
                     sev_index.get(f.severity, 1), cat_index.get(f.category, len(CATEGORIES) - 1), messages(f.message)])

    t = agg.totals
    runs = [[r.backend, r.ruleset, r.tool, r.tool_version, r.status, r.reason, r.files_analyzed, r.finding_count]
            for r in result.runs]
    hotspots = [[file_index[h.path], h.hotspot] for h in agg.hotspots[:50]]
    return {
        "version": __version__,
        "target": {"name": result.target.name, "commit": result.target.commit, "remote": result.target.remote_url},
        "sourceFiles": dict(sorted(result.source_files.items())),
        "scoreRuleset": agg.score_ruleset,
        "rulesets": rulesets,
        "otherRulesets": others,
        "moduleMode": agg.module_mode,
        "formula": SCORE_FORMULA,
        "hotspotFormula": HOTSPOT_FORMULA,
        "weights": [WEIGHTS[s] for s in SEVERITIES],
        "severities": list(SEVERITIES),
        "categories": categories,
        "backends": backends,
        "runs": runs,
        "totals": {
            "findings": t.findings,
            "byRuleset": t.by_ruleset,
            "scored": t.scored,
            "severity": [t.severity.get(s, 0) for s in SEVERITIES],
            "production": [t.production.get(s, 0) for s in SEVERITIES],
            "test": [t.test.get(s, 0) for s in SEVERITIES],
            "byBackend": [[b, [c.get(s, 0) for s in SEVERITIES]] for b, c in t.by_backend.items()],
            "byCategory": [[c, [v.get(s, 0) for s in SEVERITIES]] for c, v in t.by_category.items()],
            "files": t.files,
            "filesWithMetrics": t.files_with_metrics,
            "nloc": t.nloc,
            "score": _num(t.score),
            "density": t.density,
        },
        "modules": modules,
        "modulesProduction": [module_index[m.path] for m in agg.modules_production],
        "modulesTest": [module_index[m.path] for m in agg.modules_test],
        "files": files,
        "rules": rules,
        "hotspots": hotspots,
        "messages": messages.items,
        "findings": rows,
        "cap": {"shown": len(rows), "total": len(result.findings), "limit": max_findings},
    }


def _priority(f, sev_index, score_of):
    return (sev_index.get(f.severity, 1), -score_of.get(f.path, 0.0), f.path, f.start_line, f.start_col,
            f.backend, f.ruleset, f.rule, f.message)


def embed_json(data) -> str:
    """JSON that is safe inside a ``<script>`` element of an HTML document.

    ``<``, ``>`` and ``&`` only occur inside JSON strings, where their ``\\uXXXX``
    escapes mean the same; U+2028/2029 are escaped for old JavaScript parsers.
    """
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return (text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
            .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def render_html(result: ScanResult, agg: Aggregation, max_findings: Optional[int] = None) -> str:
    data = build_data(result, agg, MAX_FINDINGS if max_findings is None else max_findings)
    template = TEMPLATE.read_text(encoding="utf-8")
    head, tail = template.split(DATA_TOKEN)
    title = "Lint report: %s" % result.target.name
    head = head.replace(TITLE_TOKEN, html.escape(" ".join(title.split()), quote=True))
    return head + embed_json(data) + tail

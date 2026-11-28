"""Ranked Markdown summary of a scan result (GitHub-flavoured, plain tables, no HTML)."""

import re
from typing import List, Optional, Sequence

from .aggregate import HOTSPOT_FORMULA, SCORE_FORMULA, Aggregation, FileStat, ModuleStat, Rollup
from .model import SEVERITIES, ScanResult, source_url

_MD_SPECIAL = re.compile(r"([\\`*_\[\]<>|#~])")


def md(text: str) -> str:
    """Text safe inside a Markdown table cell or link label."""
    text = " ".join(str(text).split())
    return _MD_SPECIAL.sub(r"\\\1", text)


def _url(url: str) -> str:
    return url.replace(" ", "%20").replace("(", "%28").replace(")", "%29").replace("<", "%3C").replace(">", "%3E")


def link(label: str, url: Optional[str]) -> str:
    if not url or not url.startswith(("http://", "https://")):
        return label
    return "[%s](%s)" % (label, _url(url))


def num(n) -> str:
    if n is None:
        return "-"
    if isinstance(n, float):
        if n == int(n):
            return "{:,}".format(int(n))
        return "{:,.2f}".format(n).rstrip("0").rstrip(".")
    return "{:,}".format(n)


def table(headers: Sequence[str], rows: List[Sequence[str]], align: Optional[Sequence[str]] = None) -> str:
    align = align or ["l"] * len(headers)
    marks = {"l": "---", "r": "---:", "c": ":---:"}
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join(marks[a] for a in align) + " |"]
    lines += ["| " + " | ".join(r) + " |" for r in rows]
    return "\n".join(lines)


def _status(status: str) -> str:
    return {"ok": "ok", "skipped": "**SKIPPED**", "failed": "**FAILED**"}.get(status, md(status))


def _other_rulesets(agg: Aggregation) -> List[str]:
    return [r for r in agg.rulesets if r != agg.score_ruleset]


def _module_rows(mods: List[ModuleStat], part: str, agg: Aggregation, top: int, brief: bool) -> List[List[str]]:
    rows = []
    others = _other_rulesets(agg)
    for i, m in enumerate(mods[:top], 1):
        r: Rollup = getattr(m, part)
        row = [str(i), md(m.name), md(m.area) or "-", num(r.files), num(r.nloc if r.nloc_files else None)]
        if not brief:
            row += [num(r.severity.get(s, 0)) for s in SEVERITIES]
        row += [num(r.score), num(r.density)]
        if not brief:
            row += [num(r.by_ruleset.get(o, 0)) for o in others]
        rows.append(row)
    return rows


def _module_headers(agg: Aggregation, brief: bool):
    headers = ["#", "Module", "In", "Files", "nloc"]
    if not brief:
        headers += ["Errors", "Warnings", "Notes"]
    headers += ["Score", "Density"]
    if not brief:
        headers += ["%s findings" % o for o in _other_rulesets(agg)]
    return headers, ["r", "l", "l"] + ["r"] * (len(headers) - 3)


def code(text: str) -> str:
    """An inline code span that cannot break out of a table cell."""
    return "`%s`" % " ".join(str(text).split()).replace("`", "'").replace("|", "\\|")


def _file_label(result: ScanResult, path: str) -> str:
    return link(code(path), source_url(result.target, path))


def _file_rows(files: List[FileStat], result: ScanResult, agg: Aggregation, top: int, brief: bool) -> List[List[str]]:
    rows = []
    for i, f in enumerate(files[:top], 1):
        row = [str(i), _file_label(result, f.path)]
        if not brief:
            row.append(md(agg.modules[f.module].name))
        row += [num(f.nloc), num(f.max_ccn)]
        if not brief:
            row += [num(f.severity.get(s, 0)) for s in SEVERITIES]
        row += [num(f.score), num(f.density)]
        if not brief:
            row.append(", ".join("%s %s" % (md(b), num(n)) for b, n in f.by_backend.items()) or "-")
        rows.append(row)
    return rows


def _file_headers(brief: bool):
    headers = ["#", "File"] + ([] if brief else ["Module"]) + ["nloc", "Max CCN"]
    if not brief:
        headers += ["Errors", "Warnings", "Notes"]
    headers += ["Score", "Density"] + ([] if brief else ["Backends"])
    align = ["r", "l"] + ([] if brief else ["l"]) + ["r"] * (len(headers) - (2 if brief else 4)) + ([] if brief else ["l"])
    return headers, align


def render_markdown(result: ScanResult, agg: Aggregation, top: int = 20) -> str:
    top = max(int(top), 1)
    t = result.target
    out: List[str] = ["# Lint summary: %s" % md(t.name), ""]
    commit = "`%s`" % t.commit[:12] if t.commit else "unknown"
    if t.commit and t.remote_url:
        commit = link(commit, "%s/tree/%s" % (t.remote_url, t.commit))
    out.append("- Commit: %s" % commit)
    out.append("- Remote: %s" % (link(md(t.remote_url), t.remote_url) if t.remote_url else "unknown"))
    if result.source_files:
        out.append("- Source files: %s" % ", ".join("%s %s" % (num(n), md(lang)) for lang, n in sorted(result.source_files.items())))
    out.append("- Scored ruleset: `%s`%s" % (agg.score_ruleset, "; other rulesets are counted in their own columns and not scored"
                                              if _other_rulesets(agg) else ""))
    out.append("- Scoring: %s; production and test code are ranked separately." % SCORE_FORMULA)
    out.append("- Modules: %s" % ("detected from the directory tree" if agg.module_mode == "auto" else "first %s directories"
                                  % agg.module_mode.split()[-1]))
    out.append("")

    # Runs
    out += ["## Runs", ""]
    bad = [r for r in result.runs if r.status != "ok"]
    if bad:
        failed = sum(1 for r in bad if r.status == "failed")
        skipped = len(bad) - failed
        parts = []
        if failed:
            parts.append("%d run%s failed" % (failed, "" if failed == 1 else "s"))
        if skipped:
            parts.append("%d run%s skipped" % (skipped, "" if skipped == 1 else "s"))
        out += ["> **Incomplete scan:** %s. Their findings are missing from every number below." % " and ".join(parts), ""]
    rows = [[md(r.backend), md(r.ruleset), md(r.tool) or "-", md(r.tool_version) or "-", _status(r.status),
             num(r.files_analyzed), num(r.finding_count), md(r.reason) or "-"] for r in result.runs]
    out += [table(["Backend", "Ruleset", "Tool", "Version", "Status", "Files", "Findings", "Reason"], rows,
                  ["l", "l", "l", "l", "l", "r", "r", "l"]) if rows else "No runs recorded.", ""]

    # Totals
    tot = agg.totals
    out += ["## Totals", ""]
    sentence = "%s findings in total" % num(tot.findings)
    if len(tot.by_ruleset) > 1:
        sentence += " (%s)" % ", ".join("%s %s" % (md(r), num(n)) for r, n in tot.by_ruleset.items())
    sentence += "; %s in the scored `%s` ruleset across %s files" % (num(tot.scored), agg.score_ruleset, num(tot.files))
    if tot.files_with_metrics:
        sentence += " (%s lines of code in %s files with metrics, density %s)" % (
            num(tot.nloc), num(tot.files_with_metrics), num(tot.density))
    out += [sentence + ".", ""]
    rows = [[label] + [num(counts.get(s, 0)) for s in SEVERITIES] + [num(sum(counts.values()))]
            for label, counts in (("Production", tot.production), ("Test", tot.test), ("All", tot.severity))]
    out += [table(["Code", "Errors", "Warnings", "Notes", "Total"], rows, ["l", "r", "r", "r", "r"]), ""]
    if tot.by_backend:
        rows = [[md(b)] + [num(c.get(s, 0)) for s in SEVERITIES] + [num(sum(c.values()))] for b, c in tot.by_backend.items()]
        out += [table(["Backend", "Errors", "Warnings", "Notes", "Total"], rows, ["l", "r", "r", "r", "r"]), ""]
    if tot.by_category:
        cats = sorted(tot.by_category.items(), key=lambda kv: (-sum(kv[1].values()), kv[0]))
        rows = [[md(c)] + [num(v.get(s, 0)) for s in SEVERITIES] + [num(sum(v.values()))] for c, v in cats]
        out += [table(["Category", "Errors", "Warnings", "Notes", "Total"], rows, ["l", "r", "r", "r", "r"]), ""]

    # Production rankings
    out += ["## Top modules (production)", ""]
    mods = [m for m in agg.modules_production if m.production.score > 0]
    headers, align = _module_headers(agg, False)
    out += [table(headers, _module_rows(mods, "production", agg, top, False), align) if mods else "No findings in production code.", ""]

    out += ["## Top files (production)", ""]
    files = [f for f in agg.files_production if f.score > 0]
    headers, align = _file_headers(False)
    out += [table(headers, _file_rows(files, result, agg, top, False), align) if files else "No findings in production code.", ""]

    out += ["## Hotspots", "", "Files that are high on both findings and complexity: %s." % HOTSPOT_FORMULA, ""]
    if agg.hotspots:
        rows = [[str(i), _file_label(result, h.path), md(agg.modules[h.module].name), num(h.hotspot), num(h.score),
                 num(h.max_ccn), num(h.nloc)] for i, h in enumerate(agg.hotspots[:top], 1)]
        out += [table(["#", "File", "Module", "Hotspot", "Score", "Max CCN", "nloc"], rows,
                      ["r", "l", "l", "r", "r", "r", "r"]), ""]
    else:
        out += ["No hotspots: no production file has both findings and file metrics.", ""]

    out += ["## Top rules", ""]
    rules = [r for r in agg.rules if r.ruleset == agg.score_ruleset]
    if rules:
        rows = [[str(i), md(r.backend), link(code(r.rule), r.rule_url), md(r.severity), md(r.category),
                 num(r.count), num(r.production), num(r.test), num(r.files)] for i, r in enumerate(rules[:top], 1)]
        out += [table(["#", "Backend", "Rule", "Severity", "Category", "Findings", "Production", "Test", "Files"], rows,
                      ["r", "l", "l", "l", "l", "r", "r", "r", "r"]), ""]
    else:
        out += ["No findings in the scored ruleset.", ""]

    # Test code, briefly
    brief_top = max(1, min(top, 10))
    out += ["## Test code", "", "### Top modules (test)", ""]
    mods = [m for m in agg.modules_test if m.test.score > 0]
    headers, align = _module_headers(agg, True)
    out += [table(headers, _module_rows(mods, "test", agg, brief_top, True), align) if mods else "No findings in test code.", ""]
    out += ["### Top files (test)", ""]
    files = [f for f in agg.files_test if f.score > 0]
    headers, align = _file_headers(True)
    out += [table(headers, _file_rows(files, result, agg, brief_top, True), align) if files else "No findings in test code.", ""]
    return "\n".join(out).rstrip("\n") + "\n"

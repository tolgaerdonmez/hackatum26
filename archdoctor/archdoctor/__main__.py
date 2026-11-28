import argparse, json, os, subprocess
from .ingest import load_files
from .model import build
from .analyze import coupling_metrics, find_cycles, layer_findings
from . import history
from .schema import Report

def main():
    ap = argparse.ArgumentParser(prog="archdoctor")
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("analyze")
    a.add_argument("repo"); a.add_argument("--out", default="report")
    a.add_argument("--include-tests", action="store_true")
    a.add_argument("--since", default="12 months ago", help="history window passed to git log")
    a.add_argument("--no-history", action="store_true")
    args = ap.parse_args()

    files = load_files(args.repo, args.include_tests)
    nodes, edges, file_edges, mod_of = build(files)
    coupling_metrics(nodes, edges)

    fstats = None; extra_findings, extra_edges, hist_summary = [], [], None
    if not args.no_history:
        try:
            fstats, mstats, cochange, hist_summary = history.analyze_history(args.repo, args.since, files, mod_of)
            history.apply_to_nodes(nodes, mstats)
            pairs = {(e.src, e.dst) for e in edges}
            cf, extra_edges = history.cochange_findings(cochange, mstats, pairs)
            extra_findings = history.hotspot_findings(fstats, files, mod_of) + cf
        except Exception as ex:        # not a git repo, git missing... the static analysis still works
            print("history skipped:", ex)

    findings = list(find_cycles(nodes, edges))
    health = {"modules": len(nodes), "cycles": len(findings), "layering": {}, "history": hist_summary}
    for lang in sorted({n.lang for n in nodes}):
        fs, stats = layer_findings(nodes, edges, file_edges, mod_of, lang, fstats)
        findings += fs; health["layering"][lang] = stats
    findings += extra_findings
    try:
        commit = subprocess.check_output(["git", "-C", args.repo, "rev-parse", "HEAD"], text=True).strip()
    except Exception:
        commit = "unknown"
    rep = Report(repo=os.path.abspath(args.repo), commit=commit, nodes=nodes, edges=edges + extra_edges,
                 findings=findings, health=health)
    os.makedirs(args.out, exist_ok=True)
    json.dump(rep.to_dict(), open(os.path.join(args.out, "report.json"), "w"), indent=1)
    print(f"{len(files)} files -> {len(nodes)} modules, {len(edges)} dependencies, {len(findings)} findings")
    if hist_summary:
        print(f"  history: {hist_summary['commits']} commits since '{hist_summary['since']}'"
              + ("  [WARNING: shallow clone does not cover the window]" if hist_summary["truncated_by_shallow_clone"] else ""))
    for lang, s in health["layering"].items():
        print(f"  {lang}: {s['violating_pct']}% of import weight goes against layering "
              f"({s['violating_module_pairs']} module pairs, {s['violating_files']} files); acyclic after fix: {s['acyclic_after_fix']}")

main()

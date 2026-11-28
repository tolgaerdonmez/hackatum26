"""Human-readable summary of report/report.json.  Usage: python3 show.py [report/report.json]"""
import json, sys
r = json.load(open(sys.argv[1] if len(sys.argv) > 1 else "report/report.json"))
nm = lambda m: m.split("/")[-1]
print(f"Repo commit {r['commit'][:8]} | {r['health']['modules']} modules | {len(r['edges'])} dependencies")

for lang, s in r["health"]["layering"].items():
    print(f"\n=== {lang.upper()} ===")
    print(f"{s['violating_pct']}% of import weight goes against the inferred layering "
          f"(upper bound; {s['violating_module_pairs']} module pairs, {s['violating_files']} files).")
    print("Inferred layers, foundation first:\n  " + " < ".join(nm(m) for m in s["layer_order"]))
    print("\nWorst wrong-direction dependencies:")
    fs = [f for f in r["findings"] if f["type"] == "layer-violation" and f["nodes"][0].startswith(lang + ":")]
    for f in fs[:10]:
        e = f["evidence"]; ex = e["examples"][0] if e["examples"] else ["", ""]
        print(f"  {e['weight']:4}  {nm(f['nodes'][0])} -> {nm(f['nodes'][1])}   "
              f"{e['source_files']} files, e.g. {ex[0].split('/')[-1]} imports {ex[1].split('/')[-1]}")
    print("\nFiles with the most wrong-direction imports:")
    for f, c in s["top_files"][:5]:
        print(f"  {c:3}  {f}")

# ---- history-based sections (present only if the report was built with git history)
h = r["health"].get("history")
if h:
    print(f"\n=== HISTORY: {h['commits']} commits since '{h['since']}' ===")
    if h.get("truncated_by_shallow_clone"):
        print("WARNING: shallow clone does not cover the window; results are incomplete.")
    print("\nHotspots (change often AND are big; LOC is a stand-in for complexity):")
    for f in [f for f in r["findings"] if f["type"] == "hotspot"][:8]:
        e = f["evidence"]
        print(f"  {f['severity']:.2f}  {e['commits']:3} commits {e['loc']:5} LOC {e['authors']:2} authors  {e['file']}")
    print("\nHidden change coupling (modules that change together but do not import each other):")
    for f in [f for f in r["findings"] if f["type"] == "change-coupling"][:8]:
        e = f["evidence"]; a, b = f["nodes"]
        print(f"  {f['severity']:.2f}  [{a.split(':')[0]}] {nm(a)} <-> {nm(b)}: {e['co_commits']} co-commits "
              f"(confidence {e['confidence']}), e.g. \"{e['sample_commits'][0][:60]}\"")
    print("\nLayer violations ranked by weight x recent activity:")
    for f in sorted([f for f in r["findings"] if f["type"] == "layer-violation"], key=lambda f: -f["score"])[:8]:
        e = f["evidence"]
        print(f"  {f['score']:.2f}  [{f['nodes'][0].split(':')[0]}] {nm(f['nodes'][0])} -> {nm(f['nodes'][1])}  "
              f"weight {e['weight']}, activity {e['recent_commits']}")

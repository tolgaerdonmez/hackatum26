# 8. Recommended architecture-analysis design

## 8.1 Pipeline mapped to the 7 stages

| Stage | What we do | Tools | Output (all keyed by pinned SHA) |
|---|---|---|---|
| 1 Repository | `--filter=blob:none` full-history clone (32 s) plus a working tree at the pinned SHA; rename map from mass-rename commits; bot/generated filters | git | `repo.json` (sha, date, filters, rename map) |
| 2 Parse | tree-sitter Java + TS: declarations, methods with line spans, imports, annotations (`@Service`/`@RestController`/`@RequestMapping`), constructor params, Angular `inject()` and decorators, `api/…` literals; scc/lizard for LOC and complexity | py-tree-sitter (about 2 s for Artemis), scc | `entities.jsonl` (id, kind, file, start/end line) |
| 3 Model | three-level graph (module → package/folder → file/class) with typed edges: import, injection, inheritance, REST (client → server by path prefix), co-change; module = declared package/folder (config file per repo, auto-detected default = first level under the root package/app dir) | own code, networkx | `graph.json` |
| 4 Visualize | module map (aggregated, expandable), DSM, hotspot treemap, drift view | see section 6 | static web app reading the JSONs |
| 5 Analyze | SCCs and cheap cycle breaks, boundary violations against declared rules, hub/god/unstable deps, Ca/Ce/I, hotspots with decay, change coupling across module boundaries, ownership, drift deltas | own code (deterministic, seeded, path tie-break) | `findings.json` (id = hash of rule + location, score per signal, evidence edges, file:line ranges) |
| 6 LLM judge | per top-N finding only: send the fact bundle (metrics, edge list, the 2 to 3 most relevant code excerpts by line range) and ask for a judgment that must cite given file:line; validate citations mechanically; cache by finding id + SHA | CHECK24 LLM budget | `judgments.json` |
| 7 Explain / rank | RRF fusion of percentile scores; group by module/root cause; top 10 with stability badges; LLM writes the module-level summary from the ranked facts | own code | report (HTML/MD) with deep links |

## 8.2 Mapped to the judging criteria

| Criterion | Design choice that earns it |
|---|---|
| **Actionability** | Top-N by RRF; "cheap cycle break" findings with an exact edit size (e.g. "remove 3 imports"); one finding per root cause; violations of the team's own rule rank above generic smells |
| **Traceability** | Every finding has a stable ID, its graph elements (node/edge IDs) and file:line ranges; it opens the graph focused on those edges and a GitHub permalink at the pinned SHA with `#Lstart-Lend` |
| **Understandability** | Landing view = module map of declared modules sized by LOC, edges by weight, colored by violation/hotspot share; client and server side by side with REST edges between them; one-paragraph LLM summary per module |
| **Robustness** | Pure deterministic stages 1 to 5 with pinned SHA and end date; decay weighting; ranking stability measured (Jaccard/RBO under window and end-date perturbation) and shown; LLM output cached and never used for ranking |
| **Efficiency** | LLM only in stages 6 and 7, only for the top N (about 10 to 30 calls per repo), with fact bundles instead of whole files; everything else runs in seconds without a model |

## 8.3 Bonus (before/after March 2025)

1. Pick the "before" snapshot as the last commit before 2025-03-01 (Artemis: `93eba08f0`). Pick "after" as either HEAD or a commit 12 months after it.
2. Apply the rename map before comparing.
3. Run stages 2 to 5 on both snapshots.
4. Show three things:
   - A drift view: added and removed module edges, new modules, split modules.
   - Emerging hotspots: rank gain between the two windows.
   - The AI-signal panel from section 5.4.
5. Label intended drift (module extractions that reduce violations per class) separately from erosion (new cycles and violations).

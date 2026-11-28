# 6. Interactive visualization

## 6.1 Techniques

| Technique | Best for | Notes / source |
|---|---|---|
| **Module map (node-link, aggregated)** | understandability: main modules and how they connect "within minutes" | aggregate to about 35 modules / a few hundred packages; expand on click |
| **DSM (hierarchical matrix)** | cycles and layering violations at scale; no hairball | Sangal et al. OOPSLA'05 ([PDF](https://groups.csail.mit.edu/sdg/pubs/2005/oopsla05-dsm.pdf)); cells above the diagonal (after layering order) = back edges |
| **Hierarchical edge bundling** | showing cross-module edges on a containment tree | Holten TVCG 2006 ([TU/e](https://research.tue.nl/nl/publications/hierarchical-edge-bundles-visualization-of-adjacency-relations-in/)) |
| **Treemap / icicle / sunburst / circle pack** | where the code is; hotspot color | d3-hierarchy `treemap`, `partition`, `pack` ([docs](https://d3js.org/d3-hierarchy)); CodeScene uses nested circles ([docs](https://docs.enterprise.codescene.io/versions/4.5.0/guides/technical/hotspots.html)) |
| **Code city (CodeCharta)** | wow factor; delta mode for before/after | BSD-3 ([repo](https://github.com/MaibornWolff/codecharta)); `?file=a.cc.json&file=b.cc.json&mode=Delta` ([URL docs](https://maibornwolff.github.io/codecharta/how-to/load_map_using_url/)); **no per-building deep link**, so it cannot carry our traceability |
| **C4 view** | communicating the target architecture | Structurizr DSL elements take `url` properties ([docs](https://docs.structurizr.com/dsl/language)) |

## 6.2 Libraries at thousands of nodes

| Library | License | Scale evidence | Fit |
|---|---|---|---|
| **Sigma.js 4 + graphology** | MIT | WebGL, aims at "hundreds of thousands" of nodes/edges ([repo](https://github.com/jacomyal/sigma.js)); ForceAtlas2 in a Web Worker ([FA2](https://graphology.github.io/standard-library/layout-forceatlas2.html)) | **Main graph** (file/class level overview, thousands of nodes) |
| **Cytoscape.js 3.35** | MIT | canvas: 1.2k nodes / 16k edges at about 20 FPS; WebGL mode >100 FPS on the same graph ([blog](https://blog.js.cytoscape.org/2025/01/13/webgl-preview/)); compound nodes; fcose/elk/dagre layouts | **Module map with nested package boxes** (≤ 2k nodes) |
| **ELK.js 0.12** | EPL-2.0 | layered layout with hierarchy; no published benchmark; run in a worker or precompute ([repo](https://github.com/kieler/elkjs)) | Precompute layered module layouts offline |
| **D3 7.9** | ISC | SVG degrades at large mark counts; use canvas beyond a few thousand ([EG paper](https://diglib.eg.org/bitstreams/e5783eb9-1259-4a5a-9370-2bbf1398455c/download)) | Treemap, DSM (canvas), charts |
| deck.gl 9 | MIT | 60 FPS up to about 1M points ([perf](https://deck.gl/docs/developer-guide/performance)) | Overkill |
| G6 5 (AntV) | MIT | "thousands" claimed; no FPS numbers | Alternative |
| vis-network | MIT/Apache | physics stabilization freezes at about 9k edges ([docs](https://visjs.github.io/vis-network/docs/network/physics.html)) | Avoid |
| React Flow | MIT | practical ceiling about 1,000 DOM nodes ([perf](https://reactflow.dev/learn/advanced-use/performance)) | Only for small C4 boxes |
| ECharts / echarts-gl | Apache-2.0 | graphGL benchmark at 20k nodes / 50k edges ([doc](https://apache.googlesource.com/echarts-doc/+/refs/tags/4.8.0/en/option-gl/series/graphGL.md)) | Alternative for treemap/sunburst |

## 6.3 Traceability mechanics

| Piece | Implementation |
|---|---|
| Finding record | `{id, rule, score, sha, nodeIds[], edgeIds[], evidence:[{path, startLine, endLine}]}` |
| Deep link into our app | URL hash state, e.g. `#/artemis/finding/F-0042?view=graph&focus=module:hyperion` (Sourcegraph's "a URL for every function" idea, [blog](https://sourcegraph.com/blog/toward-a-url-for-every-function-in-the-world)) |
| Link to source | `https://github.com/<o>/<r>/blob/<sha>/<path>#L120-L188` (permalink at pinned SHA) |
| Inline code panel | fetch `https://raw.githubusercontent.com/<o>/<r>/<sha>/<path>`; it sends `access-control-allow-origin: *`, so no backend is needed; highlight with Shiki transformers ([docs](https://shiki.style/packages/transformers)) or Monaco decorations + `revealLinesInCenter` ([API](https://microsoft.github.io/monaco-editor/typedoc/interfaces/editor.IStandaloneCodeEditor.html)) |
| Edge evidence | every aggregated module edge keeps its underlying `(file, line, imported symbol)` list, so clicking `foundation → admin` lists `foundation/service/base-api-http.service.ts:1` |
| Layouts | precompute positions in the pipeline (ELK / FA2 headless) so the view is the same on every run (robustness) and loads instantly |

**Recommended 1-day stack:**
- A static Vite site reading per-repo/per-snapshot JSON.
- Cytoscape.js (compound module → package boxes) for the landing module map.
- Sigma.js for the large file-level graph.
- d3 canvas for the DSM and the treemap.
- A Shiki code panel loaded from raw.githubusercontent.
- An optional CodeCharta Delta link for the bonus.

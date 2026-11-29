/* depgraph viewer. Plain browser JS, no build step.
 * Input: window.__DEPGRAPH__ written by src/viewer/emit.ts (column-oriented, interned paths and specs).
 * Views: "overview" (one node per feature group) and "group" (one group expanded into files / directory clusters,
 * every other connected group collapsed into a ring around it). */
(function () {
  'use strict';
  const T0 = performance.now();
  const D = window.__DEPGRAPH__;
  if (!D || typeof cytoscape !== 'function') {
    document.body.innerHTML = '<p style="padding:24px">graph-data.js or cytoscape.min.js failed to load.</p>';
    return;
  }

  // ------------------------------------------------------------------ constants
  const AUTO_CAP = 45;          // max nodes when a group is first expanded
  const FLAT_CAP = 60;          // max individual files shown for one directory before the rest is bundled
  const MORE_CAP = 200;         // files revealed when a "+N more" bundle is opened
  const RING_CAP = 20;          // collapsed groups drawn around an expanded group; the rest share one node
  const ROWS = 150;             // rows rendered per list before "show more"
  const BG = '#0f1215';
  const FONT = 'Inter, "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const LANG_COLORS = ['#5b9cf0', '#6cc0a0', '#c39be8', '#d9a65b', '#e07a7f', '#56b6c2', '#a3be8c', '#b08968'];

  // ------------------------------------------------------------------ decode + indexes
  const NF = D.files.path.length;
  const NE = D.edges.from.length;
  const NG = D.groups.length;
  const UN = NG; // pseudo-group index for the files without a feature group ("Not a feature"), split by bucket
  const KINDS = D.kinds;
  const fPath = D.files.path;
  const fLang = Int32Array.from(D.files.lang);
  const fCode = Int32Array.from(D.files.code);
  const fComment = Int32Array.from(D.files.comment);
  const fBlank = Int32Array.from(D.files.blank);
  const fTest = Uint8Array.from(D.files.test);
  // generated-code marker and non-feature bucket per file (index into D.buckets, -1 = in a feature group or unknown);
  // older viewer data has neither
  const fGen = D.files.generated ? Uint8Array.from(D.files.generated) : new Uint8Array(NF);
  const fBucket = D.files.bucket ? Int32Array.from(D.files.bucket) : new Int32Array(NF).fill(-1);
  const BUCKETS = D.buckets || [];
  const BUCKET_NAMES = { generated: 'generated code', templates: 'templates', ci: 'CI and deployment', config: 'config and resources', scripts: 'scripts', docs: 'docs', tests: 'tests', other: 'other' };
  const bucketName = (id) => BUCKET_NAMES[id] || id;
  const fGroup = new Int32Array(NF);
  for (let i = 0; i < NF; i++) { const g = D.files.group[i]; fGroup[i] = g < 0 ? UN : g; }
  const eFrom = Int32Array.from(D.edges.from);
  const eTo = Int32Array.from(D.edges.to);
  const eKind = Uint8Array.from(D.edges.kind);
  const eLine = Int32Array.from(D.edges.line);
  const eSpec = Int32Array.from(D.edges.spec);
  const specs = D.specs;

  const fBase = new Array(NF), fDir = new Array(NF), fLower = new Array(NF), fBaseLower = new Array(NF);
  for (let i = 0; i < NF; i++) {
    const p = fPath[i], k = p.lastIndexOf('/');
    fBase[i] = p.slice(k + 1);
    fDir[i] = k < 0 ? '' : p.slice(0, k);
    fLower[i] = p.toLowerCase();
    fBaseLower[i] = fBase[i].toLowerCase();
  }

  const G = D.groups.map((g, i) => ({ idx: i, id: g.id, name: g.name, source: g.source, evidence: g.evidence || [], metrics: g.metrics, node: 'g:' + i }));
  G.push({ idx: UN, id: '(unassigned)', name: 'Not a feature', source: 'unassigned', evidence: ['Files that belong to no module: configuration and resources, templates, CI and deployment, scripts, docs, tests no module claimed, generated code and other files outside the feature folders. They are sorted into these buckets by fixed path rules and are never ranked as a feature.'], metrics: null, node: 'g:' + UN });

  // files per group (CSR)
  const gStart = new Int32Array(NG + 2);
  for (let f = 0; f < NF; f++) gStart[fGroup[f] + 1]++;
  for (let g = 0; g <= NG; g++) gStart[g + 1] += gStart[g];
  const gFiles = new Int32Array(NF);
  { const cur = gStart.slice(); for (let f = 0; f < NF; f++) gFiles[cur[fGroup[f]]++] = f; }
  const groupFiles = (g) => gFiles.subarray(gStart[g], gStart[g + 1]);
  const hasUnassigned = gStart[UN + 1] > gStart[UN];

  // edge adjacency by file (CSR over edge indices)
  function csr(key) {
    const start = new Int32Array(NF + 1);
    for (let e = 0; e < NE; e++) start[key[e] + 1]++;
    for (let i = 0; i < NF; i++) start[i + 1] += start[i];
    const idx = new Int32Array(NE), cur = start.slice();
    for (let e = 0; e < NE; e++) idx[cur[key[e]]++] = e;
    return { start, idx };
  }
  const OUT = csr(eFrom), IN = csr(eTo);
  const outEdges = (f) => OUT.idx.subarray(OUT.start[f], OUT.start[f + 1]);
  const inEdges = (f) => IN.idx.subarray(IN.start[f], IN.start[f + 1]);

  // metrics for the pseudo group (and fallback for groups without upstream metrics): production files and
  // production-to-production edges, as the group metrics in graph.json; test files are counted in `tests`
  function computeMetrics(g) {
    const m = { files: 0, loc: 0, tests: { files: 0, loc: 0 }, languages: {}, internalEdges: 0, outgoingEdges: 0, incomingEdges: 0, cohesion: 0, dependsOn: 0, dependedOnBy: 0 };
    const dep = new Set(), depBy = new Set();
    for (const f of groupFiles(g)) {
      if (fTest[f]) { m.tests.files++; m.tests.loc += fCode[f]; continue; }
      m.files++; m.loc += fCode[f];
      const l = D.langs[fLang[f]]; m.languages[l] = (m.languages[l] || 0) + fCode[f];
      for (const e of outEdges(f)) { if (fTest[eTo[e]]) continue; const tg = fGroup[eTo[e]]; if (tg === g) m.internalEdges++; else { m.outgoingEdges++; dep.add(tg); } }
      for (const e of inEdges(f)) { if (fTest[eFrom[e]]) continue; const sg = fGroup[eFrom[e]]; if (sg !== g) { m.incomingEdges++; depBy.add(sg); } }
    }
    const tot = m.internalEdges + m.outgoingEdges + m.incomingEdges;
    m.cohesion = tot ? m.internalEdges / tot : 0;
    m.dependsOn = dep.size; m.dependedOnBy = depBy.size;
    return m;
  }
  for (const g of G) if (!g.metrics) g.metrics = computeMetrics(g.idx);

  const langRank = Object.entries(D.totals.languages).sort((a, b) => b[1].code - a[1].code).map((e) => e[0]);
  const langColor = (l) => { const i = langRank.indexOf(l); return i >= 0 && i < LANG_COLORS.length ? LANG_COLORS[i] : '#5f6873'; };

  // ------------------------------------------------------------------ helpers
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Math.round(n).toLocaleString('en-US');
  const short = (n) => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(Math.round(n));
  const pct = (x) => (x * 100).toFixed(0) + '%';
  const plural = (n, w) => fmt(n) + ' ' + (n === 1 ? w : w.endsWith('y') ? w.slice(0, -1) + 'ies' : w + 's');
  function seeded(fn) {
    const orig = Math.random; let s = 0x2545f491;
    Math.random = function () { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    try { return fn(); } finally { Math.random = orig; }
  }
  function shortDir(d, max) {
    if (!d) return '';
    if (d.length <= max) return d + '/';
    return '…' + d.slice(d.length - max + 1) + '/';
  }
  const pathHTML = (f, max) => `<a class="path" data-act="file" data-f="${f}" title="${esc(fPath[f])}"><span class="dir">${esc(shortDir(fDir[f], max || 48))}</span><b>${esc(fBase[f])}</b></a>`;
  const editorHref = (f, line) => D.repo && D.repo.root ? 'vscode://file' + encodeURI(D.repo.root.replace(/\/$/, '') + '/' + fPath[f]) + ':' + line : '#';
  const lnHTML = (f, line) => `<a class="ln" href="${esc(editorHref(f, line))}" title="Open ${esc(fPath[f])}:${line} in VS Code">L${line}</a>`;
  const kindHTML = (k) => `<span class="kind k${k}">${esc(KINDS[k])}</span>`;
  const fileTags = (f) => (fTest[f] ? ' <span class="badge test">test</span>' : '') + (fGen[f] ? ' <span class="badge gen">generated</span>' : '');
  let toastTimer = 0;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600); }

  // ------------------------------------------------------------------ state + filters
  // Tests are hidden by default, so group sizes, group edges and cycles are production-only like graph.json and
  // architecture.json; "tests=show" in the URL hash shows them (lenses.js and arch.js write it back).
  const S = { hideTests: new URLSearchParams(location.hash.replace(/^#/, '')).get('tests') !== 'show', kinds: KINDS.map(() => true), view: 'overview', minW: null, edgePanel: null };
  $('hideTests').checked = S.hideTests;
  const edgeOK = (e) => S.kinds[eKind[e]] && (!S.hideTests || (!fTest[eFrom[e]] && !fTest[eTo[e]]));
  const fileOK = (f) => !S.hideTests || !fTest[f];

  // ------------------------------------------------------------------ group-level aggregation (respects filters)
  let AG = null;
  function tarjan(adj) {
    const n = adj.length, index = new Int32Array(n).fill(-1), low = new Int32Array(n), on = new Uint8Array(n), comp = new Int32Array(n).fill(-1);
    const stack = []; let idx = 0, c = 0;
    for (let s = 0; s < n; s++) {
      if (index[s] !== -1) continue;
      const work = [[s, 0]]; index[s] = low[s] = idx++; stack.push(s); on[s] = 1;
      while (work.length) {
        const top = work[work.length - 1], v = top[0];
        if (top[1] < adj[v].length) {
          const w = adj[v][top[1]++];
          if (index[w] === -1) { index[w] = low[w] = idx++; stack.push(w); on[w] = 1; work.push([w, 0]); }
          else if (on[w]) low[v] = Math.min(low[v], index[w]);
        } else {
          work.pop();
          if (work.length) { const u = work[work.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
          if (low[v] === index[v]) { let w; do { w = stack.pop(); on[w] = 0; comp[w] = c; } while (w !== v); c++; }
        }
      }
    }
    return comp;
  }
  function aggregate() {
    const K = NG + 1, M = new Map();
    for (let e = 0; e < NE; e++) {
      if (!edgeOK(e)) continue;
      const a = fGroup[eFrom[e]], b = fGroup[eTo[e]];
      if (a === b) continue;
      const key = a * K + b;
      let p = M.get(key);
      if (!p) { p = { a, b, edges: [], cycle: false }; M.set(key, p); }
      p.edges.push(e);
    }
    const list = [...M.values()].sort((x, y) => y.edges.length - x.edges.length || x.a - y.a || x.b - y.b);
    // cycles: strongly connected components among real groups (unassigned files are not a group)
    const adj = Array.from({ length: NG }, () => []);
    for (const p of list) if (p.a < NG && p.b < NG) adj[p.a].push(p.b);
    const comp = tarjan(adj), size = new Int32Array(NG);
    for (let g = 0; g < NG; g++) size[comp[g]]++;
    for (const p of list) p.cycle = p.a < NG && p.b < NG && comp[p.a] === comp[p.b] && size[comp[p.a]] > 1;
    const sccs = new Map();
    for (let g = 0; g < NG; g++) if (size[comp[g]] > 1) { if (!sccs.has(comp[g])) sccs.set(comp[g], []); sccs.get(comp[g]).push(g); }
    const loc = new Float64Array(K), cnt = new Int32Array(K);
    for (let f = 0; f < NF; f++) if (fileOK(f)) { loc[fGroup[f]] += fCode[f]; cnt[fGroup[f]]++; }
    const out = Array.from({ length: K }, () => []), inc = Array.from({ length: K }, () => []);
    for (const p of list) { out[p.a].push(p); inc[p.b].push(p); }
    const weightsAsc = [...new Set(list.map((p) => p.edges.length))].sort((x, y) => x - y);
    AG = { K, M, list, loc, cnt, out, inc, sccs: [...sccs.values()], weightsAsc };
  }
  const pairOf = (a, b) => AG.M.get(a * AG.K + b);

  // ------------------------------------------------------------------ cytoscape
  const SIDE_COL = { server: '#5b8fd6', client: '#5fbf9f' };
  /** Per module the share (0..100) of its lines under the filters on the server and the client side, by the first
   *  folder below the repository's main source trunk (groupings.js sideOf naming); null when the repository has no
   *  such split. */
  let SIDES;
  function sideShares() {
    if (SIDES !== undefined) return SIDES;
    SIDES = null;
    const H = window.DepgraphGroupings;
    if (!H || !H.dominantPrefix) return SIDES;
    const all = [];
    for (let f = 0; f < NF; f++) if (!fTest[f] && !fGen[f]) all.push(f);
    const trunk = H.dominantPrefix(all, fPath, 0.8); // the share clusters.js uses for sides
    const sideOfFile = (f) => {
      const p = fPath[f];
      if (trunk && !p.startsWith(trunk + '/')) return null;
      const seg = (trunk ? p.slice(trunk.length + 1) : p).split('/')[0];
      return H.SIDE_NAMES[seg] || null;
    };
    const fs = new Int8Array(NF);
    let server = 0, client = 0;
    for (const f of all) { const x = sideOfFile(f); fs[f] = x === 'server' ? 1 : x === 'client' ? 2 : 0; if (fs[f] === 1) server++; else if (fs[f] === 2) client++; }
    if (!server || !client) return SIDES;
    SIDES = { side: fs };
    return SIDES;
  }
  function moduleSides(gi) {
    const sd = sideShares();
    if (!sd) return null;
    let a = 0, b = 0, t = 0;
    for (const f of groupFiles(gi)) { if (!fileOK(f)) continue; t += fCode[f]; if (sd.side[f] === 1) a += fCode[f]; else if (sd.side[f] === 2) b += fCode[f]; }
    return t ? { server: Math.round((100 * a) / t), client: Math.round((100 * b) / t) } : null;
  }
  const STYLE = [
    { selector: 'node', style: {
      width: 'data(size)', height: 'data(size)', label: 'data(label)', 'font-family': FONT, 'font-size': 'data(fs)',
      color: '#d5dae0', 'text-valign': 'bottom', 'text-halign': 'center', 'text-margin-y': 5, 'text-wrap': 'wrap', 'text-max-width': 1200,
      'text-outline-color': BG, 'text-outline-width': 2.5, 'text-outline-opacity': 1, 'min-zoomed-font-size': 7,
      'text-background-color': BG, 'text-background-opacity': 0.55, 'text-background-padding': 1, 'text-background-shape': 'round-rectangle',
      'background-color': '#2a3442', 'border-width': 1.5, 'border-color': '#7f8fa3', 'overlay-opacity': 0, 'z-index-compare': 'manual', 'z-index': 5,
    } },
    { selector: 'node.lbl', style: { 'z-index': 7 } },
    { selector: 'node.grp.declared', style: { 'background-color': '#1f3b5c', 'border-color': '#5b9cf0' } },
    { selector: 'node.grp.inferred', style: { 'background-color': '#283039', 'border-color': '#9aa8ba', 'border-style': 'dashed', 'border-width': 2 } },
    // assigned by the repository's .tnil/group-loader.js
    { selector: 'node.grp.loader', style: { 'background-color': '#1f3a38', 'border-color': '#5cc0b0', 'border-style': 'double', 'border-width': 3 } },
    { selector: 'node.grp.unassigned', style: { 'background-color': '#1d2126', 'border-color': '#5f6873', 'border-style': 'dotted', 'border-width': 2, color: '#98a1ac' } },
    { selector: 'node.ring', style: { color: '#aab3bd' } },
    // Map: share of a module's lines on the server and the client side (sideShares), Structure view only
    { selector: 'node.grp.sides', style: {
      'pie-size': '100%', 'pie-1-background-color': SIDE_COL.server, 'pie-1-background-size': 'data(pServer)', 'pie-1-background-opacity': 0.8,
      'pie-2-background-color': SIDE_COL.client, 'pie-2-background-size': 'data(pClient)', 'pie-2-background-opacity': 0.8,
    } },
    // collapsed groups around an opened group put their label on the side away from it
    { selector: 'node.ring.lt', style: { 'text-valign': 'top', 'text-margin-y': -5 } },
    { selector: 'node.ring.ll', style: { 'text-valign': 'center', 'text-halign': 'left', 'text-margin-y': 0, 'text-margin-x': -6, 'text-justification': 'right' } },
    { selector: 'node.ring.lr', style: { 'text-valign': 'center', 'text-halign': 'right', 'text-margin-y': 0, 'text-margin-x': 6, 'text-justification': 'left' } },
    { selector: 'node.others', style: { 'background-color': '#1a1e24', 'border-color': '#5f6873', 'border-style': 'dashed', 'border-width': 2, color: '#98a1ac' } },
    // the expanded group is a plain node drawn behind its units (not a compound parent, which cose packs poorly)
    { selector: 'node.frame', style: {
      shape: 'round-rectangle', width: 'data(fw)', height: 'data(fh)', 'background-color': '#121922', 'border-width': 1.5, 'border-color': '#35577f',
      label: 'data(label)', 'text-valign': 'top', 'text-halign': 'center', 'text-margin-y': -12, 'font-size': 'data(fs)', 'font-weight': 'bold',
      color: '#e3e6ea', 'corner-radius': 18, 'z-index': 0, 'min-zoomed-font-size': 0,
    } },
    { selector: 'node.frame.inferred', style: { 'border-style': 'dashed', 'border-color': '#5c6878' } },
    { selector: 'node.frame.loader', style: { 'border-color': '#3f8f84' } },
    { selector: 'node.frame.unassigned', style: { 'border-style': 'dotted', 'border-color': '#5f6873' } },
    { selector: 'node.unit.dir', style: { shape: 'round-rectangle', 'background-color': '#1a2f4a', 'border-color': '#4f7fbf', 'corner-radius': 5 } },
    { selector: 'node.unit.more', style: { shape: 'round-rectangle', 'background-color': '#1a1e24', 'border-color': '#5f6873', 'border-style': 'dashed', color: '#98a1ac' } },
    { selector: 'node.unit.file', style: { 'background-color': '#2a3442', 'border-color': '#7f8fa3', color: '#c3cad2' } },
    { selector: 'node.unit.test', style: { 'background-color': '#2d2838', 'border-color': '#9c8cbf' } },
    // generated code: a neutral dashed node, never a group or legend colour
    { selector: 'node.unit.gen', style: { 'background-color': '#202328', 'border-color': '#8a929c', 'border-style': 'dashed', color: '#98a1ac' } },
    { selector: 'node.unit.bucket', style: { 'border-style': 'dotted', 'border-width': 2, 'border-color': '#7f8892' } },
    { selector: 'edge', style: {
      'curve-style': 'bezier', 'control-point-step-size': 24, width: 'data(w)', 'line-color': '#56606e', 'target-arrow-color': '#56606e',
      'target-arrow-shape': 'triangle', 'arrow-scale': 0.75, opacity: 0.5, 'overlay-opacity': 0, 'z-index-compare': 'manual', 'z-index': 2,
    } },
    // module dependencies on the Map: brighter, with arrowheads that read at the fit zoom
    { selector: 'edge.ov', style: { 'line-color': '#6b7686', 'target-arrow-color': '#8d99a9', 'arrow-scale': 1.25, opacity: 0.6, 'target-distance-from-node': 3 } },
    { selector: 'edge.cycle', style: { 'line-color': '#e8833a', 'target-arrow-color': '#e8833a', opacity: 0.75 } },
    { selector: 'edge.internal', style: { 'line-color': '#5a7090', 'target-arrow-color': '#5a7090', opacity: 0.3 } },
    { selector: 'edge.ext', style: { 'line-style': 'solid', opacity: 0.35 } },
    { selector: 'edge.ext.cycle', style: { opacity: 0.6 } },
    { selector: 'edge.detail', style: { 'line-color': '#8fb8ef', 'target-arrow-color': '#8fb8ef', opacity: 0.85 } },
    { selector: 'edge.minor', style: { display: 'none' } },
    { selector: 'edge.minor.reveal', style: { display: 'element' } },
    { selector: 'edge.hl', style: { opacity: 0.95, 'z-index': 4 } },
    { selector: 'node.faded', style: { opacity: 0.22, 'text-opacity': 0.35 } },
    { selector: 'edge.faded', style: { opacity: 0.05 } },
    { selector: 'node:selected', style: { 'border-color': '#ffffff', 'border-width': 3, 'border-style': 'solid', 'z-index': 15 } },
    { selector: 'node.frame:selected', style: { 'border-width': 2, 'border-color': '#5b9cf0', 'z-index': 0 } },
    { selector: 'edge:selected', style: { 'line-color': '#f2f4f7', 'target-arrow-color': '#f2f4f7', opacity: 1, 'z-index': 10 } },
  ];
  // findings layer (viewer data built with --findings): analytics in quality.js, lens UI in lenses.js
  const Q = D.findings && window.DepgraphQuality && window.DepgraphLenses ? window.DepgraphQuality.create(D) : null;
  // architecture layer (viewer data built with an `arch` block): lens and detail sections in arch.js
  const HAS_ARCH = !!(D.arch && window.DepgraphArch);
  let AC = null;
  let L = null;
  // clustering cross-check (viewer data with a clustering block): panel UI in clusters.js
  let CL = null;
  // labels the declutter pass hides (too small, dimmed or overlapping a more important label); kept last so it wins
  const LABEL_STYLE = [{ selector: 'node.nolbl', style: { 'text-opacity': 0 } }];
  const cy = cytoscape({
    container: $('cy'), style: STYLE.concat(HAS_ARCH ? window.DepgraphArch.STYLE : [], Q ? window.DepgraphLenses.STYLE : [], D.clustering && window.DepgraphClusters ? window.DepgraphClusters.STYLE : [], LABEL_STYLE), minZoom: 0.03, maxZoom: 6, boxSelectionEnabled: false, selectionType: 'single', textureOnViewport: false,
  });

  // The HUD (breadcrumbs and lens question at the top; legend, threshold slider and Fit at the bottom) floats over the
  // stage. Fitting keeps the graph in the band between them, measured from the HUD as it is drawn right now.
  function hudInsets() {
    const st = $('cy').getBoundingClientRect();
    const cr = $('crumbs').getBoundingClientRect();
    let bottom = 24;
    for (const el of document.querySelectorAll('.hud-bottom > *')) {
      const r = el.getBoundingClientRect();
      if (el.hidden || !r.height) continue;
      bottom = Math.max(bottom, st.bottom - r.top + 14);
    }
    return { top: Math.max(24, cr.bottom - st.top + 14), bottom, side: 28 };
  }
  function fitOnce(eles, maxZoom) {
    const bb = eles.boundingBox({ includeLabels: true, includeOverlays: false });
    const el = $('cy'), W = el.clientWidth, H = el.clientHeight;
    const { top, bottom, side } = hudInsets();
    const z = Math.max(cy.minZoom(), Math.min((W - 2 * side) / Math.max(1, bb.w), (H - top - bottom) / Math.max(1, bb.h), maxZoom || 1.6));
    cy.zoom(z);
    cy.pan({ x: (W - bb.w * z) / 2 - bb.x1 * z, y: top + (H - top - bottom - bb.h * z) / 2 - bb.y1 * z });
  }
  // Labels keep a readable size on screen, so their extent depends on the zoom: fit, resize the labels, fit again.
  function fitView(eles, maxZoom) {
    eles = eles && eles.nonempty() ? eles : cy.elements();
    fitOnce(eles, maxZoom);
    updateLabels();
    fitOnce(eles, maxZoom);
    updateLabels();
  }

  // ------------------------------------------------------------------ labels
  // Every node has a natural font size (data fs0, model units) and a target size on screen (data px). A label that is
  // shown is drawn at least at its target size, so it stays readable at any zoom; labels that would be too small to
  // matter, belong to dimmed nodes or would overlap a more important label are hidden (class nolbl) and come back as
  // the user zooms in. Priority: selection and hover, the blast-radius seed and affected nodes, the lens colour step,
  // then size. Group names in the overview and the groups around an opened group are always candidates.
  const LABEL_TOP_N = 8;        // most important units that get a label candidate regardless of their size on screen
  const LABEL_MIN_NODE = 16;    // otherwise a unit needs at least this rendered size (px) before its label is tried
  let hoverNode = null, lblRaf = 0, lblZoom = 0;
  function scheduleLabels() { if (!lblRaf) lblRaf = requestAnimationFrame(() => { lblRaf = 0; updateLabels(); }); }
  cy.on('viewport', () => { if (Math.abs(cy.zoom() - lblZoom) > lblZoom * 1e-3) scheduleLabels(); });
  function labelRank(n) {
    if (n.selected() || n.hasClass('hover') || (hoverNode && n.same(hoverNode)) || n.hasClass('bseed')) return { p: 1e7, must: true };
    if (n.hasClass('faded') || n.hasClass('ldim') || n.hasClass('bdim')) return null;
    let p = n.data('size') || 0, must = false;
    if (n.hasClass('bpie')) { p += 1e6 + (n.data('pie') || 0) * 1000; must = true; }
    // lens colour step: q0..q5 in Fix first (arch.js), h0..h5 in the lint lenses (lenses.js)
    for (let s = 5; s >= 0; s--) if (n.hasClass('q' + s) || n.hasClass('h' + s)) { p += s * 1e4; break; }
    if (n.hasClass('grp') || n.hasClass('others')) { p += 2e6; must = true; }
    return { p, must };
  }
  // natural size when that is readable, never below the target on screen and never above 1.7 x the target
  const labelFs = (fs0, px, z) => Math.min(Math.max(fs0, px / z), (1.7 * px) / z);
  function updateLabels() {
    if (lblRaf) { cancelAnimationFrame(lblRaf); lblRaf = 0; }
    const z = cy.zoom(); lblZoom = z;
    const frame = cy.$id('cmp');
    const cands = [], off = [];
    let units = [];
    cy.nodes().forEach((n) => {
      if (n.hasClass('frame')) return;
      const r = labelRank(n);
      if (!r) { off.push(n); return; }
      const c = { n, p: r.p, must: r.must };
      cands.push(c);
      if (!r.must) units.push(c);
    });
    // the most important units by lens step and size are candidates even when small on screen
    units.sort((a, b) => b.p - a.p);
    units.slice(0, LABEL_TOP_N).forEach((c) => (c.must = true));
    const keep = cands.filter((c) => c.must || (c.n.data('size') || 0) * z >= LABEL_MIN_NODE);
    const keepSet = new Set(keep.map((c) => c.n.id()));
    cy.batch(() => {
      if (frame.nonempty()) frame.data('fs', labelFs(frame.data('fs0') || 28, frame.data('px') || 15, z));
      for (const c of keep) { const n = c.n; n.data('fs', labelFs(n.data('fs0') || n.data('fs'), n.data('px') || 11, z)); n.removeClass('nolbl'); }
      for (const c of cands) if (!keepSet.has(c.n.id())) { c.n.data('fs', c.n.data('fs0') || c.n.data('fs')); c.n.addClass('nolbl'); }
      for (const n of off) { n.data('fs', n.data('fs0') || n.data('fs')); n.addClass('nolbl'); }
    });
    // greedy placement: most important first, skip a label that would overlap one already placed
    keep.sort((a, b) => b.p - a.p);
    const pad = 3 / z, placed = [];
    const box = (n) => n.boundingBox({ includeNodes: false, includeEdges: false, includeLabels: true, includeOverlays: false, includeUnderlays: false, includeOutlines: false });
    if (frame.nonempty()) placed.push(box(frame));
    // a node with a shown label is drawn above plain nodes (class lbl), so its label is not cut by them; the selection
    // and highlighted nodes are drawn higher still, so no other label may run over them
    const bodies = [];
    cy.nodes(':selected, .bseed, .hover').not('.frame').forEach((n) => bodies.push({ n, b: n.boundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false, includeOutlines: true }) }));
    const over = (b, q) => b.x1 - pad < q.x2 && b.x2 + pad > q.x1 && b.y1 - pad < q.y2 && b.y2 + pad > q.y1;
    const hide = [];
    for (const c of keep) {
      const b = box(c.n);
      if (!(b.w > 0)) continue;
      const hit = placed.some((q) => over(b, q)) || bodies.some((x) => !x.n.same(c.n) && over(b, x.b));
      if (hit && c.p < 1e7) hide.push(c.n); else placed.push(b);
    }
    const hidden = new Set(hide.map((n) => n.id()));
    cy.batch(() => {
      hide.forEach((n) => { n.addClass('nolbl'); n.data('fs', n.data('fs0') || n.data('fs')); });
      cy.nodes().forEach((n) => n.toggleClass('lbl', keepSet.has(n.id()) && !hidden.has(n.id())));
    });
  }

  // ------------------------------------------------------------------ overview
  let overviewPos = null;
  const edgeWidth = (w, maxW) => 1 + 9 * Math.log1p(w) / Math.log1p(Math.max(maxW, 2));

  // The Map draws at most MAP_EDGES module dependencies by default (the heaviest ones; ties are dropped together, so
  // the count never goes over), so it reads without the panel; a selected module still shows all of its own.
  const MAP_EDGES = 60;
  function drawnPairs() { return AG.list.filter((p) => AG.cnt[p.a] && AG.cnt[p.b]); }
  function defaultMinW() {
    const ws = drawnPairs().map((p) => p.edges.length);
    if (ws.length <= MAP_EDGES) return 1;
    // the smallest weight that keeps at most MAP_EDGES pairs (ws is sorted heaviest first)
    let i = MAP_EDGES - 1;
    while (i > 0 && ws[i] === ws[MAP_EDGES]) i--;
    return ws[i];
  }
  // The overview layout keeps the denser edge set it was tuned with (about 2.5 per module), so node positions do not
  // move when the drawn default changes; the layout never depends on the lens or the slider.
  function layoutMinW() {
    const visibleNodes = G.filter((g) => AG.cnt[g.idx] > 0).length;
    const target = Math.max(40, Math.round(visibleNodes * 2.5));
    if (AG.list.length <= target) return 1;
    return AG.list[target - 1].edges.length;
  }
  function currentMinW() { return S.minW == null ? defaultMinW() : S.minW; }
  // When one cycle holds more than half the modules, nearly every arrow is in it: orange would separate nothing, so
  // cycle arrows are not painted and the Map panel says it once (body.cycq also drops the legend entry).
  function cycleQuiet() {
    const shown = G.filter((g) => AG.cnt[g.idx] > 0 && g.idx !== UN).length;
    const big = AG.sccs.reduce((m, c) => Math.max(m, c.length), 0);
    const quiet = big > shown / 2;
    document.body.classList.toggle('cycq', quiet);
    return quiet;
  }

  function renderOverview() {
    S.view = 'overview'; GV = null;
    const maxLoc = Math.max(1, ...AG.loc);
    const maxW = AG.list.length ? AG.list[0].edges.length : 1;
    const minW = currentMinW();
    const quiet = cycleQuiet();
    const els = [];
    for (const g of G) {
      if (AG.cnt[g.idx] === 0) continue;
      const r = Math.sqrt(AG.loc[g.idx] / maxLoc);
      const sd = g.idx !== UN ? moduleSides(g.idx) : null;
      els.push({ group: 'nodes', data: { id: g.node, gi: g.idx, label: g.name + '\n' + short(AG.loc[g.idx]) + ' LOC', size: 30 + 110 * r, fs: 17 + 7 * r, fs0: 17 + 7 * r, px: 11 + 2 * r, pServer: sd ? sd.server : 0, pClient: sd ? sd.client : 0 }, classes: 'grp ' + g.source + (sd && (!L || L.lens === 'structure') ? ' sides' : '') });
    }
    for (const p of AG.list) {
      if (!AG.cnt[p.a] || !AG.cnt[p.b]) continue;
      const w = p.edges.length;
      els.push({ group: 'edges', data: { id: 'ge:' + p.a + ':' + p.b, source: G[p.a].node, target: G[p.b].node, weight: w, w: edgeWidth(w, maxW) }, classes: 'ov' + (p.cycle && !quiet ? ' cycle' : '') + (w < minW ? ' minor' : '') });
    }
    cy.startBatch();
    cy.elements().remove();
    cy.add(els);
    cy.endBatch();
    // layout before the lens paints, so positions never depend on the lens (lens styles change border widths)
    if (!overviewPos) layoutOverview();
    else cy.nodes().forEach((n) => { const p = overviewPos[n.id()]; if (p) n.position(p); });
    if (L) L.paint();
    if (CL) CL.paint();
    renderCrumbs();
    syncThreshold();
    fitView();
    showDefaultPanel();
  }

  function layoutOverview() {
    const nodes = cy.nodes(), n = nodes.length;
    nodes.forEach((nd, i) => nd.position({ x: 500 * Math.cos((2 * Math.PI * i) / n), y: 500 * Math.sin((2 * Math.PI * i) / n) }));
    const maxW = AG.list.length ? AG.list[0].edges.length : 1;
    // drive the layout by the heavier edges plus each group's two heaviest links, so no group floats free
    const lw = layoutMinW();
    let layoutEdges = cy.edges().filter((e) => e.data('weight') >= lw);
    nodes.forEach((nd) => { layoutEdges = layoutEdges.union(nd.connectedEdges().sort((a, b) => b.data('weight') - a.data('weight')).slice(0, 2)); });
    seeded(() => nodes.union(layoutEdges).layout({
      name: 'cose', animate: false, randomize: false, fit: false, nodeDimensionsIncludeLabels: true,
      idealEdgeLength: (e) => 150 - 60 * Math.log1p(e.data('weight')) / Math.log1p(maxW),
      edgeElasticity: () => 100,
      nodeRepulsion: (nd) => 250000 + nd.data('size') * nd.data('size') * 60,
      nodeOverlap: 40, gravity: 60, numIter: 3000, coolingFactor: 0.97, componentSpacing: 60,
    }).run());
    // group names are drawn at a fixed size on screen: estimate the fit zoom, size the labels for it and push apart
    // what then overlaps; spreading lowers the zoom, so repeat a few times. The HUD height is a fixed estimate, so
    // the layout does not depend on the lens or filters the viewer was opened with.
    for (let k = 0; k < 4; k++) {
      const bb = nodes.boundingBox({ includeLabels: true }), el = $('cy'), ins = { top: 120, bottom: 130, side: 28 };
      const z = Math.min((el.clientWidth - 2 * ins.side) / Math.max(1, bb.w), (el.clientHeight - ins.top - ins.bottom) / Math.max(1, bb.h), 1.6);
      cy.batch(() => nodes.forEach((nd) => nd.data('fs', Math.max(nd.data('fs0'), nd.data('px') / Math.max(z, 0.05)))));
      removeOverlaps(nodes, 14 / Math.max(z, 0.05), 400);
    }
    overviewPos = {};
    cy.nodes().forEach((nd) => (overviewPos[nd.id()] = { ...nd.position() }));
  }

  function syncThreshold() {
    if (CL && CL.boxed()) return;
    const box = $('threshold');
    box.hidden = S.view !== 'overview';
    if (S.view !== 'overview') return;
    const ws = AG.weightsAsc, minW = currentMinW();
    const slider = $('w');
    slider.max = String(Math.max(0, ws.length - 1));
    let i = ws.findIndex((w) => w >= minW); if (i < 0) i = ws.length - 1;
    slider.value = String(Math.max(0, i));
    applyThreshold(minW);
  }
  function applyThreshold(minW) {
    $('wOut').textContent = fmt(minW);
    let shown = 0, total = 0;
    cy.batch(() => cy.edges().forEach((e) => {
      total++;
      const minor = e.data('weight') < minW;
      e.toggleClass('minor', minor);
      if (!minor) shown++;
    }));
    $('wInfo').textContent = `${fmt(shown)} of ${fmt(total)} module dependencies shown. Selecting a module shows all of its dependencies.`;
  }
  $('w').addEventListener('input', (ev) => {
    if (CL && CL.boxed()) { CL.threshold(+ev.target.value); return; }
    const w = AG.weightsAsc[+ev.target.value] || 1;
    S.minW = w;
    applyThreshold(w);
    refocus();
  });

  // ------------------------------------------------------------------ group view (one group expanded)
  let GV = null;
  // a folder tree; the tag (the bucket of a "Not a feature" tree) keeps unit ids unique across trees
  const dirNode = (path, tag) => ({ path, tag, dirs: new Map(), files: [], count: 0, loc: 0 });
  function treeOf(files, tag) {
    const root = dirNode('', tag);
    for (const f of files) {
      if (!fileOK(f)) continue;
      let node = root; node.count++; node.loc += fCode[f];
      if (fDir[f]) for (const part of fDir[f].split('/')) {
        let next = node.dirs.get(part);
        if (!next) { next = dirNode(node.path ? node.path + '/' + part : part, tag); node.dirs.set(part, next); }
        node = next; node.count++; node.loc += fCode[f];
      }
      node.files.push(f);
    }
    return compress(root);
  }
  const buildTree = (gi) => treeOf(groupFiles(gi), '');
  /** Files of a group per non-feature bucket under the filters (groupings.js bucketRows): { rows: [{ b, files, loc }] in
   *  bucket order (b = -1 = no bucket, last), files, loc, hidden, hiddenTests (test files left out by "Hide tests") }. */
  const bucketSplit = (files) => window.DepgraphGroupings.bucketRows(files, (f) => fBucket[f], (f) => fCode[f], fileOK, (f) => fTest[f]);
  const bucketsOf = (files) => bucketSplit(files).rows;
  const bucketLabel = (b) => (b < 0 ? 'no bucket' : bucketName(BUCKETS[b]));
  /** "Not a feature" opens into one node per bucket (when there are at least two); a bucket opens into its folders. */
  function bucketUnits() {
    const list = bucketsOf(groupFiles(UN));
    if (list.length < 2) return null;
    return list.map((x) => {
      const root = treeOf(x.files, 'k' + x.b);
      return root.count === 1 ? fileUnit(firstFile(root)) : { kind: 'dir', id: 'u:k:' + x.b, node: root, count: root.count, loc: root.loc, bucket: x.b };
    });
  }
  function compress(node) { while (node.files.length === 0 && node.dirs.size === 1) node = node.dirs.values().next().value; return node; }
  function eachFile(node, cb) { for (const f of node.files) cb(f); for (const d of node.dirs.values()) eachFile(d, cb); }
  function firstFile(node) { if (node.files.length) return node.files[0]; for (const d of node.dirs.values()) return firstFile(d); return -1; }
  const fileUnit = (f) => ({ kind: 'file', id: 'u:f:' + f, f, count: 1, loc: fCode[f] });
  const dirUnit = (node) => ({ kind: 'dir', id: 'u:d:' + (node.tag ? node.tag + ':' : '') + node.path, node, count: node.count, loc: node.loc });
  const moreUnit = (key, files, dir, own) => ({ kind: 'more', id: 'u:m:' + key, files, dir, own, count: files.length, loc: files.reduce((s, f) => s + fCode[f], 0) });

  // A directory opens into its subdirectories plus its own files. When it has subdirectories and more than
  // OWN_FILES files of its own, those files stay bundled in one node; otherwise up to FLAT_CAP files are shown.
  const OWN_FILES = 6;
  function childrenUnits(node) {
    const out = [];
    for (const d of node.dirs.values()) {
      const c = compress(d);
      out.push(c.count === 1 ? fileUnit(firstFile(c)) : dirUnit(c));
    }
    const files = node.files.slice().sort((a, b) => fCode[b] - fCode[a] || a - b);
    if (node.dirs.size && files.length > OWN_FILES) out.push(moreUnit(node.path + ':own', files, node.path, true));
    else if (files.length > FLAT_CAP) {
      for (const f of files.slice(0, FLAT_CAP)) out.push(fileUnit(f));
      out.push(moreUnit(node.path + ':' + FLAT_CAP, files.slice(FLAT_CAP), node.path, false));
    } else for (const f of files) out.push(fileUnit(f));
    return out;
  }
  function autoCluster(root) {
    let units = [root.count === 1 ? fileUnit(firstFile(root)) : dirUnit(root)];
    const blocked = new Set();
    for (;;) {
      let best = -1;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u.kind === 'dir' && !blocked.has(u) && (best < 0 || u.count > units[best].count)) best = i;
      }
      if (best < 0) break;
      const ch = childrenUnits(units[best].node);
      if (units.length - 1 + ch.length <= AUTO_CAP) units.splice(best, 1, ...ch);
      else blocked.add(units[best]);
    }
    return units;
  }
  function assignUnits() {
    GV.unitOf = new Map();
    GV.units.forEach((u, i) => {
      u.i = i;
      if (u.kind === 'file') GV.unitOf.set(u.f, i);
      else if (u.kind === 'dir') eachFile(u.node, (f) => GV.unitOf.set(f, i));
      else for (const f of u.files) GV.unitOf.set(f, i);
    });
  }
  function splitUnit(u, mustInclude) {
    let ch;
    if (u.kind === 'dir') ch = childrenUnits(u.node);
    else if (u.kind === 'more') {
      const cap = u.own ? FLAT_CAP : MORE_CAP;
      let head = u.files.slice(0, cap), rest = u.files.slice(cap);
      if (mustInclude != null && rest.includes(mustInclude)) { rest = rest.filter((f) => f !== mustInclude); rest.unshift(head.pop()); head.push(mustInclude); }
      ch = head.map(fileUnit);
      if (rest.length) ch.push(moreUnit(u.id + '+', rest, u.dir, false));
    } else return false;
    GV.units.splice(u.i, 1, ...ch);
    assignUnits();
    return true;
  }
  function splitTo(f) {
    for (let guard = 0; guard < 64; guard++) {
      const i = GV.unitOf.get(f);
      if (i == null) return false;
      const u = GV.units[i];
      if (u.kind === 'file') return true;
      splitUnit(u, f);
    }
    return false;
  }

  function expandGroup(gi, focusFile) {
    if (!overviewPos) { renderOverview(); }
    const root = buildTree(gi);
    GV = { gi, root, units: (gi === UN && bucketUnits()) || autoCluster(root), lists: new Map(), unitExt: new Map() };
    assignUnits();
    if (focusFile != null) splitTo(focusFile);
    S.view = 'group';
    renderGroupView();
  }

  function unitLabel(u) {
    if (u.kind === 'file') return fBase[u.f];
    if (u.bucket != null) return bucketLabel(u.bucket) + '\n' + fmt(u.count) + ' files';
    if (u.kind === 'more') return u.own ? (u.dir.split('/').pop() || '(root)') + '/*\n' + fmt(u.count) + ' own files' : '+' + fmt(u.count) + ' more files';
    let rel = u.node.path;
    const rp = GV.root.path;
    if (rp && rel.startsWith(rp + '/')) rel = rel.slice(rp.length + 1);
    else if (rel === rp) rel = rel.split('/').pop() || '(root)';
    const parts = rel.split('/');
    if (parts.length > 2) rel = '…/' + parts.slice(-2).join('/');
    // long folder names: keep the last segment only, so a shown label does not cover half the group
    if (rel.length > 30 && parts.length > 1) rel = '…/' + parts[parts.length - 1];
    return rel + '/\n' + fmt(u.count) + ' files';
  }

  function renderGroupView(keepSelection) {
    const gi = GV.gi, g = G[gi];
    GV.lists = new Map(); GV.unitExt = new Map(); GV.unitInternal = new Int32Array(GV.units.length);
    const els = [{ group: 'nodes', data: { id: 'cmp', gi, label: g.name, fw: 10, fh: 10, fs: 28, fs0: 28, px: 15 }, classes: 'frame ' + g.source, grabbable: false }];
    const maxLoc = Math.max(1, ...GV.units.map((u) => u.loc));
    for (const u of GV.units) {
      const r = Math.sqrt(u.loc / maxLoc);
      const isTest = u.kind === 'file' && fTest[u.f], isGen = u.kind === 'file' && fGen[u.f];
      els.push({ group: 'nodes', data: { id: u.id, ui: u.i, label: unitLabel(u), size: (u.kind === 'file' ? 14 : 24) + (u.kind === 'file' ? 30 : 60) * r, fs: u.kind === 'file' ? 14 : 16, fs0: u.kind === 'file' ? 14 : 16, px: 11 }, classes: 'unit ' + u.kind + (isTest ? ' test' : '') + (isGen ? ' gen' : '') + (u.bucket != null ? ' bucket' : '') });
    }
    // aggregate file edges onto units and onto the collapsed groups around
    const U = GV.units.length, internal = new Map(), extOut = new Map(), extIn = new Map();
    const push = (m, k, e) => { let l = m.get(k); if (!l) m.set(k, (l = [])); l.push(e); };
    for (const f of groupFiles(gi)) {
      if (!fileOK(f)) continue;
      const ua = GV.unitOf.get(f);
      for (const e of outEdges(f)) {
        if (!edgeOK(e)) continue;
        const t = eTo[e], tg = fGroup[t];
        if (tg === gi) {
          const ub = GV.unitOf.get(t);
          if (ub === ua) GV.unitInternal[ua]++;
          else push(internal, ua * U + ub, e);
        } else {
          push(extOut, tg, e);
          let m = GV.unitExt.get(ua); if (!m) GV.unitExt.set(ua, (m = new Map()));
          let x = m.get(tg); if (!x) m.set(tg, (x = { out: [], inc: [] })); x.out.push(e);
        }
      }
      for (const e of inEdges(f)) {
        if (!edgeOK(e)) continue;
        const sg = fGroup[eFrom[e]];
        if (sg === gi) continue;
        push(extIn, sg, e);
        let m = GV.unitExt.get(ua); if (!m) GV.unitExt.set(ua, (m = new Map()));
        let x = m.get(sg); if (!x) m.set(sg, (x = { out: [], inc: [] })); x.inc.push(e);
      }
    }
    let maxW = 1;
    for (const l of internal.values()) maxW = Math.max(maxW, l.length);
    for (const [k, l] of internal) {
      const a = Math.floor(k / U), b = k % U, id = 'ie:' + a + ':' + b;
      els.push({ group: 'edges', data: { id, source: GV.units[a].id, target: GV.units[b].id, weight: l.length, w: 0.8 + 0.8 * edgeWidth(l.length, maxW) / 2 }, classes: 'internal' });
      GV.lists.set(id, { edges: l, a: { unit: a }, b: { unit: b } });
    }
    // the RING_CAP most connected groups surround the expanded group; the rest are combined into one node
    const linkCount = new Map();
    for (const [o, l] of extOut) linkCount.set(o, (linkCount.get(o) || 0) + l.length);
    for (const [o, l] of extIn) linkCount.set(o, (linkCount.get(o) || 0) + l.length);
    const ranked = [...linkCount.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map((e) => e[0]);
    const ringCap = ranked.length > RING_CAP + 1 ? RING_CAP : ranked.length;
    const others = new Set(ranked.slice(0, ringCap)), rest = ranked.slice(ringCap);
    GV.rest = rest;
    GV.ringNode = (o) => (others.has(o) ? G[o].node : 'g:others');
    const maxGroupLoc = Math.max(1, ...AG.loc);
    let maxX = 1;
    for (const l of extOut.values()) maxX = Math.max(maxX, l.length);
    for (const l of extIn.values()) maxX = Math.max(maxX, l.length);
    for (const o of others) {
      const r = Math.sqrt(AG.loc[o] / maxGroupLoc);
      els.push({ group: 'nodes', data: { id: G[o].node, gi: o, label: G[o].name, size: 18 + 40 * r, fs: 19 + 3 * r, fs0: 19 + 3 * r, px: 11.5 }, classes: 'grp ring ' + G[o].source });
    }
    const restOut = [], restIn = [];
    for (const o of rest) { if (extOut.has(o)) restOut.push(...extOut.get(o)); if (extIn.has(o)) restIn.push(...extIn.get(o)); }
    if (rest.length) {
      els.push({ group: 'nodes', data: { id: 'g:others', label: '+' + rest.length + ' more modules', size: 34, fs: 19, fs0: 19, px: 11.5 }, classes: 'ring others' });
      maxX = Math.max(maxX, restOut.length, restIn.length);
      if (restOut.length) { els.push({ group: 'edges', data: { id: 'xo:out', source: 'cmp', target: 'g:others', weight: restOut.length, w: edgeWidth(restOut.length, maxX) }, classes: 'ext' }); GV.lists.set('xo:out', { edges: restOut, a: { group: gi }, b: { label: rest.length + ' more modules' } }); }
      if (restIn.length) { els.push({ group: 'edges', data: { id: 'xo:in', source: 'g:others', target: 'cmp', weight: restIn.length, w: edgeWidth(restIn.length, maxX) }, classes: 'ext' }); GV.lists.set('xo:in', { edges: restIn, a: { label: rest.length + ' more modules' }, b: { group: gi } }); }
    }
    for (const [o, l] of extOut) {
      if (!others.has(o)) continue;
      const p = pairOf(gi, o);
      els.push({ group: 'edges', data: { id: 'xe:' + gi + ':' + o, source: 'cmp', target: G[o].node, weight: l.length, w: edgeWidth(l.length, maxX) }, classes: 'ext' + (p && p.cycle ? ' cycle' : '') });
    }
    for (const [o, l] of extIn) {
      if (!others.has(o)) continue;
      const p = pairOf(o, gi);
      els.push({ group: 'edges', data: { id: 'xe:' + o + ':' + gi, source: G[o].node, target: 'cmp', weight: l.length, w: edgeWidth(l.length, maxX) }, classes: 'ext' + (p && p.cycle ? ' cycle' : '') });
    }
    GV.others = others;
    if (cycleQuiet()) for (const el of els) if (el.classes === 'ext cycle') el.classes = 'ext';
    cy.startBatch();
    cy.elements().remove();
    cy.add(els);
    cy.endBatch();
    layoutGroupView();
    if (L) L.paint();
    if (CL) CL.paint();
    renderCrumbs();
    syncThreshold();
    fitView();
    if (!keepSelection) showDefaultPanel();
  }

  // Push apart nodes whose boxes (including labels) overlap; cose leaves some overlaps behind.
  function removeOverlaps(nodes, pad, iterations) {
    const items = nodes.map((n) => {
      const bb = n.boundingBox({ includeLabels: true, includeOverlays: false }), p = n.position();
      return { n, x: p.x, y: p.y, ox: (bb.x1 + bb.x2) / 2 - p.x, oy: (bb.y1 + bb.y2) / 2 - p.y, w: bb.w + pad, h: bb.h + pad };
    });
    for (let it = 0; it < (iterations || 120); it++) {
      let moved = false;
      for (let i = 0; i < items.length; i++) {
        const a = items[i];
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j];
          const dx = b.x + b.ox - (a.x + a.ox), dy = b.y + b.oy - (a.y + a.oy);
          const ox = (a.w + b.w) / 2 - Math.abs(dx), oy = (a.h + b.h) / 2 - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          moved = true;
          if (ox < oy) { const d = ((dx >= 0 ? 1 : -1) * ox) / 2; a.x -= d; b.x += d; }
          else { const d = ((dy >= 0 ? 1 : -1) * oy) / 2; a.y -= d; b.y += d; }
        }
      }
      if (!moved) break;
    }
    cy.batch(() => items.forEach((i) => i.n.position({ x: i.x, y: i.y })));
  }

  function layoutGroupView() {
    const units = cy.nodes('.unit');
    const stageEl = $('cy'), aspectStage = Math.max(1, Math.min(2.2, stageEl.clientWidth / Math.max(1, stageEl.clientHeight)));
    let area = 0;
    units.forEach((n) => { const b = n.boundingBox({ includeLabels: true }); area += (b.w + 40) * (b.h + 40); });
    const boxH = Math.sqrt((area * 1.15) / aspectStage), boxW = boxH * aspectStage;
    seeded(() => units.union(cy.edges('.internal')).layout({
      name: 'cose', animate: false, randomize: true, fit: false, nodeDimensionsIncludeLabels: true, boundingBox: { x1: 0, y1: 0, w: boxW, h: boxH },
      idealEdgeLength: () => 90, edgeElasticity: () => 80, nodeRepulsion: () => 160000, nodeOverlap: 40,
      gravity: 80, numIter: 1500, coolingFactor: 0.96, componentSpacing: 50,
    }).run());
    removeOverlaps(units, 14);
    const bb = units.boundingBox({ includeLabels: true });
    const PAD = 48;
    const cx = (bb.x1 + bb.x2) / 2, cyy = (bb.y1 + bb.y2) / 2;
    const frame = cy.$id('cmp');
    frame.data({ fw: bb.w + 2 * PAD, fh: bb.h + 2 * PAD });
    frame.position({ x: cx, y: cyy });
    const ring = cy.nodes('.ring');
    const n = ring.length;
    if (!n) return;
    // keep the overview's mental map: place each collapsed group at its overview bearing from the expanded group
    const home = overviewPos && overviewPos[G[GV.gi].node];
    const items = ring.map((nd) => {
      const p = overviewPos && overviewPos[nd.id()];
      const ang = home && p ? Math.atan2(p.y - home.y, p.x - home.x) : Math.PI * 0.999;
      return { nd, ang };
    }).sort((a, b) => a.ang - b.ang);
    // collapsed groups sit on a rectangle hugging the frame, at their overview bearing
    const M = 130;
    let hw = bb.w / 2 + PAD + M, hh = bb.h / 2 + PAD + M;
    const need = n * 150; // perimeter per collapsed group (node + label)
    const per = 4 * (hw + hh);
    if (per < need) { const k = need / per; hw *= k; hh *= k; }
    const gap = ((2 * Math.PI) / n) * 0.7;
    let prev = -Infinity;
    items.forEach((it, i) => {
      let a = home ? it.ang : (2 * Math.PI * i) / n;
      if (a < prev + gap) a = prev + gap;
      it.a = a; prev = a;
    });
    // wrap-around overflow: rescale if the spread exceeds a full circle
    const span = items[items.length - 1].a - items[0].a + gap;
    const scale = span > 2 * Math.PI ? (2 * Math.PI) / span : 1;
    const a0 = items[0].a;
    for (const it of items) {
      const a = a0 + (it.a - a0) * scale;
      const c = Math.cos(a), sn = Math.sin(a);
      const tx = Math.abs(c) > 1e-9 ? hw / Math.abs(c) : Infinity, ty = Math.abs(sn) > 1e-9 ? hh / Math.abs(sn) : Infinity;
      const t = Math.min(tx, ty);
      it.nd.position({ x: cx + t * c, y: cyy + t * sn });
      // label away from the frame: above on the top edge, below on the bottom edge, outside on the sides
      it.nd.removeClass('lt ll lr').addClass(ty <= tx ? (sn < 0 ? 'lt' : '') : c < 0 ? 'll' : 'lr');
    }
  }

  function showUnitDetail(ui) {
    cy.edges('.detail').remove();
    const m = GV && GV.unitExt.get(ui);
    if (!m) return;
    const u = GV.units[ui], agg = new Map();
    for (const [o, x] of m) {
      const node = GV.ringNode(o);
      let a = agg.get(node); if (!a) agg.set(node, (a = { out: [], inc: [], group: node === 'g:others' ? null : o }));
      a.out.push(...x.out); a.inc.push(...x.inc);
    }
    let maxX = 1;
    for (const x of agg.values()) maxX = Math.max(maxX, x.out.length, x.inc.length);
    const els = [];
    const end = (x) => (x.group == null ? { label: GV.rest.length + ' more modules' } : { group: x.group });
    for (const [node, x] of agg) {
      if (x.out.length) { const id = 'ud:' + u.id + '>' + node; els.push({ group: 'edges', data: { id, source: u.id, target: node, weight: x.out.length, w: 0.6 + edgeWidth(x.out.length, maxX) / 3 }, classes: 'detail' }); GV.lists.set(id, { edges: x.out, a: { unit: ui }, b: end(x) }); }
      if (x.inc.length) { const id = 'ud:' + node + '>' + u.id; els.push({ group: 'edges', data: { id, source: node, target: u.id, weight: x.inc.length, w: 0.6 + edgeWidth(x.inc.length, maxX) / 3 }, classes: 'detail' }); GV.lists.set(id, { edges: x.inc, a: end(x), b: { unit: ui } }); }
    }
    cy.add(els);
  }

  function showOthersPanel() {
    S.edgePanel = null; S.redraw = showOthersPanel;
    const gi = GV.gi;
    const rows = GV.rest.map((o) => { const po = pairOf(gi, o), pi = pairOf(o, gi); return { o, out: po ? po.edges.length : 0, inc: pi ? pi.edges.length : 0 }; });
    setPanel(`
      <div class="head"><div><h1>${rows.length} more modules</h1><div class="sub">Modules with fewer links to ${esc(G[gi].name)} share this node so the view stays readable.</div></div></div>
      <h2>Modules <span>imports out / in</span></h2>
      <div class="list">${rows.map((r) => `<div class="it" data-act="gedge" data-a="${r.out >= r.inc ? gi : r.o}" data-b="${r.out >= r.inc ? r.o : gi}"><span class="n">${esc(G[r.o].name)}</span><span class="c">${fmt(r.out)} out · ${fmt(r.inc)} in</span></div>`).join('')}</div>
      <div class="note">Click a module to list the imports in its heavier direction.</div>`);
  }

  // ------------------------------------------------------------------ focus / selection
  let focused = null;
  function focus(ele) {
    focused = ele;
    scheduleLabels();
    cy.batch(() => {
      cy.elements().removeClass('faded hl reveal');
      if (!ele || ele.removed()) return;
      if (ele.isNode() && ele.hasClass('frame')) return;
      if (L && L.customFocus(ele)) return;
      let keep;
      if (ele.isNode()) {
        keep = ele.closedNeighborhood();
        keep.edges().addClass('hl reveal');
      } else {
        keep = ele.union(ele.connectedNodes());
        ele.addClass('hl reveal');
      }
      cy.elements().not(keep).not('node.frame').addClass('faded');
    });
  }
  function refocus() { if (focused && !focused.removed()) focus(focused); }
  function select(ele) {
    cy.$(':selected').unselect();
    if (!ele || ele.empty()) { focus(null); if (L) L.selectionChanged(); return; }
    if (ele.isNode() && ele.hasClass('unit')) {
      showUnitDetail(ele.data('ui'));
      ele = cy.$id(ele.id());
    } else if (!(ele.isEdge() && ele.hasClass('detail'))) cy.edges('.detail').remove();
    ele.select();
    focus(ele);
    if (L) L.selectionChanged();
  }
  function centerOn(ele, around) {
    if (!ele || ele.empty()) return;
    if (around) { fitView(ele.closedNeighborhood().nodes().union(ele), 1.1); }
    else cy.center(ele);
  }
  function panIntoView(n) {
    const ext = cy.extent(), p = n.position();
    if (p.x < ext.x1 || p.x > ext.x2 || p.y < ext.y1 || p.y > ext.y2) cy.center(n);
  }
  cy.on('tap', (ev) => {
    if (ev.target === cy) { select(null); showDefaultPanel(); return; }
    const t = ev.target;
    if (t.isNode() && t.hasClass('frame')) { select(null); showGroupPanel(t.data('gi')); return; }
    select(t);
    panelFor(t);
  });
  // the detail panel for a selected element; a lens may take it over (blast radius, flagged dependency)
  function panelFor(t) {
    if (L && L.onSelect(t)) return;
    if (t.isNode()) {
      if (t.hasClass('others')) showOthersPanel();
      else if (t.hasClass('grp')) showGroupPanel(t.data('gi'));
      else if (t.hasClass('unit')) showUnitPanel(GV.units[t.data('ui')]);
    } else showEdgePanelFor(t.id());
  }
  cy.on('dbltap', 'node', (ev) => {
    const t = ev.target;
    if (t.hasClass('grp')) { expandGroup(t.data('gi')); return; }
    if (t.hasClass('unit')) openUnit(GV.units[t.data('ui')]);
  });
  function openUnit(u) {
    if (!u || u.kind === 'file') return;
    const before = GV.units.length, at = u.i;
    splitUnit(u);
    const opened = GV.units.slice(at, at + GV.units.length - before + 1).map((x) => x.id);
    renderGroupView(true);
    let eles = cy.collection();
    for (const id of opened) eles = eles.union(cy.$id(id));
    fitView(eles, 1.1);
    toast(`Opened ${u.kind === 'dir' ? 'directory' : 'file bundle'}: ${fmt(before)} → ${fmt(GV.units.length)} nodes`);
    showGroupPanel(GV.gi);
  }

  // hover tooltip
  const tip = $('tip');
  cy.on('mouseover', 'node, edge', (ev) => {
    const t = ev.target;
    let html = '';
    if (t.isNode()) {
      if (t.hasClass('others')) html = `<b>${GV.rest.length} more modules</b><br><span class="m">Less connected modules, combined. Click to list them.</span>`;
      else if (t.hasClass('grp')) { const gi = t.data('gi'); html = `<b>${esc(G[gi].name)}</b><br>${plural(AG.cnt[gi], 'file')} · ${fmt(AG.loc[gi])} lines of code<br><span class="m">Click for details, double-click to open</span>`; }
      else if (t.hasClass('unit')) {
        const u = GV.units[t.data('ui')];
        html = u.kind === 'file' ? `<b>${esc(fPath[u.f])}</b>${fileTags(u.f)}<br>${fmt(fCode[u.f])} LOC · ${esc(D.langs[fLang[u.f]])}` : `<b>${esc(u.bucket != null ? 'Not a feature: ' + bucketLabel(u.bucket) : u.kind === 'dir' ? u.node.path + '/' : (u.own ? 'Files directly in ' : 'More files in ') + u.dir + '/')}</b><br>${plural(u.count, 'file')} · ${fmt(u.loc)} LOC<br><span class="m">Double-click to open</span>`;
      } else return;
    } else {
      html = `<b>${plural(t.data('weight'), 'import')}</b>${t.hasClass('cycle') ? ' <span style="color:var(--cycle)">· in a cycle</span>' : ''}<br><span class="m">Click to list files and lines</span>`;
    }
    if (L) { const x = L.tooltipHTML(t); if (x) html += '<div class="tl">' + x + '</div>'; }
    tip.innerHTML = html; tip.hidden = false;
    const p = ev.renderedPosition || t.renderedMidpoint?.() || { x: 0, y: 0 };
    tip.style.left = Math.min(p.x + 14, $('cy').clientWidth - 370) + 'px';
    tip.style.top = p.y + 14 + 'px';
  });
  cy.on('mouseout', 'node, edge', () => { tip.hidden = true; if (hoverNode) { hoverNode = null; scheduleLabels(); } });
  cy.on('mouseover', 'node', (ev) => { if (!ev.target.hasClass('frame')) { hoverNode = ev.target; scheduleLabels(); } });
  cy.on('viewport', () => (tip.hidden = true));

  // ------------------------------------------------------------------ crumbs + legend
  // The breadcrumb is a path only ("Artemis / exercise"); how to read the graph sits behind the "?" button. Cluster
  // mode (clusters.js) keeps its one-line question while it colours the graph.
  const REPO_NAME = String((D.repo && D.repo.name) || 'Repository');
  let helpOpen = false;
  function helpHTML() {
    if (S.view === 'overview') {
      // the same module count as the summary and the cycle sentence (every module); say which ones are not drawn
      const shown = G.filter((g) => AG.cnt[g.idx] > 0 && g.idx !== UN).length, hidden = NG - shown;
      const sd = sideShares();
      return `<p><b>${fmt(NG)} modules</b>${hidden ? ` (${fmt(hidden)} ${hidden === 1 ? 'holds' : 'hold'} only test files and ${hidden === 1 ? 'is' : 'are'} hidden with the tests)` : ''}. Circles are modules sized by lines of code${sd ? `, filled by their share of <span class="sidek" style="--c:${SIDE_COL.server}">server</span> and <span class="sidek" style="--c:${SIDE_COL.client}">client</span> code` : ''}. An arrow points from a module to the module it uses; thicker arrows carry more imports.</p>
        <p>Only the heaviest dependencies are drawn (imports ≥ N, bottom right); a selected module shows all of its own. Click a module or arrow for details, double-click a module to open it. Keys: <b>/</b> search, <b>F</b> fit, <b>Esc</b> back.</p>`;
    }
    const total = GV.root.count, n = GV.units.length;
    const clustered = GV.units.some((u) => u.kind !== 'file');
    const byBucket = GV.units.some((u) => u.bucket != null);
    const ringNote = GV.rest.length ? ` The ${RING_CAP} most connected modules surround it; ${GV.rest.length} others share one node.` : ' Connected modules surround it.';
    const body = byBucket
      ? `${plural(total, 'file')} without a module, one node per bucket (config, templates, CI, scripts, docs, tests, generated code, other). Double-click a bucket to open its folders.${ringNote}`
      : clustered
        ? `${plural(total, 'file')} shown as ${fmt(n)} nodes: the largest folders are opened first while the view stays under ${AUTO_CAP} nodes. Double-click a folder or bundle to open it.${ringNote}`
        : `${plural(total, 'file')}, one node each.${ringNote}`;
    return `<p>${body}</p><p>Select a node to see its own links. <b>Esc</b> goes back to all modules.</p>`;
  }
  const helpBits = () => `<button type="button" class="helpbtn" data-help="1" aria-expanded="${helpOpen}" aria-controls="helppop" title="How to read this graph">?</button>
    <div class="helppop" id="helppop" role="note"${helpOpen ? '' : ' hidden'}>${helpHTML()}</div>`;
  function renderCrumbs() {
    const c = $('crumbs');
    const boxCrumbs = CL && CL.crumbsHTML();
    const clusterLine = (CL && CL.questionHTML()) || '';
    if (boxCrumbs) c.innerHTML = boxCrumbs;
    else if (S.view === 'overview') c.innerHTML = `<div class="path"><b>All modules</b></div>${helpBits()}${clusterLine}`;
    else {
      const g = G[GV.gi];
      c.innerHTML = `<div class="path"><a data-act="overview" title="Back to all modules (Esc)">All modules</a><span class="sep">/</span><b>${esc(g.name)}</b></div>${helpBits()}${clusterLine}`;
    }
    const lg = $('legend');
    const lensLegend = (CL && CL.legendHTML()) || (L && L.legendHTML());
    if (CL) CL.place();
    if (lensLegend) { lg.innerHTML = lensLegend; lg.classList.add('lens'); return; }
    lg.classList.remove('lens');
    const common = `<span class="li"><span class="ln-sw dep"></span>dependency (thicker = more imports)</span><span class="li"><span class="ln-sw cycle"></span>in a cycle</span>`;
    // the Map's circles are pies of server and client code (sideShares); the grey rest is neither
    const sides = sideShares()
      ? `<span class="li"><span class="sw side" style="--c:${SIDE_COL.server}"></span>server</span><span class="li"><span class="sw side" style="--c:${SIDE_COL.client}"></span>client</span><span class="li"><span class="sw side other"></span>other code</span>`
      : '';
    lg.innerHTML = (S.view === 'overview'
      ? sides  // the "Not a feature" circle carries its own label
      : `<span class="li"><span class="sw dir"></span>directory</span><span class="li"><span class="sw more"></span>bundled files</span><span class="li"><span class="sw file"></span>file</span><span class="li"><span class="sw test"></span>test file</span>${GV && GV.gi === UN && groupFiles(UN).some((f) => fGen[f]) ? '<span class="li"><span class="sw gen"></span>generated file</span>' : ''}<span class="li"><span class="sw inferred"></span>other module</span>`) + common;
  }
  $('crumbs').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="overview"]')) { goOverview(); return; }
    if (ev.target.closest('[data-help]')) setHelp(!helpOpen);
  });
  function setHelp(open) {
    helpOpen = open;
    const pop = $('helppop'), b = document.querySelector('#crumbs [data-help]');
    if (pop) pop.hidden = !open;
    if (b) b.setAttribute('aria-expanded', String(open));
  }
  document.addEventListener('mousedown', (ev) => { if (helpOpen && !ev.target.closest('#helppop, [data-help]')) setHelp(false); });
  function goOverview() { renderOverview(); }
  const fitAll = () => (CL && CL.boxed() ? CL.fit() : fitView());
  $('fit').addEventListener('click', fitAll);

  // ------------------------------------------------------------------ panels
  const panel = $('panel');
  // findings and architecture sections of a file, group or folder panel; with the Churn colouring the architecture
  // section (churn block first) leads, so a most-changed row lands on its evidence
  function sections(t) {
    const f = L ? L.findingsHTML(t) : '', a = AC ? AC.sectionHTML(t) : '';
    return L && L.lens === 'arch' && AC && AC.metric === 'churn' ? a + f : f + a;
  }
  function setPanel(html) {
    panel.innerHTML = html; panel.scrollTop = 0;
    // clickable rows are divs: make them reachable and operable from the keyboard
    panel.querySelectorAll('[data-act]:not(a):not(button):not(input):not(summary [data-act])').forEach((el) => { el.tabIndex = 0; el.setAttribute('role', 'button'); });
  }
  panel.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('[data-act][role="button"]')) { ev.preventDefault(); ev.target.click(); }
  });
  function showDefaultPanel() {
    if (CL && CL.defaultPanel()) return;
    if (L && L.defaultPanel()) return;
    if (S.view === 'group') showGroupPanel(GV.gi); else showSummary();
  }
  // only what differs from the defaults (tests hidden, every edge kind shown)
  const filterNote = () => (!S.hideTests || S.kinds.some((k) => !k) ? `<div class="note">Filters: ${[!S.hideTests ? 'test files included' : '', ...KINDS.filter((k, i) => !S.kinds[i]).map((k) => k + ' edges hidden')].filter(Boolean).join(', ')}.</div>` : '');
  // Secondary detail sits in collapsed sections; what the user opened or closed stays that way across redraws
  // (S.sects: data-sect key -> open). lenses.js reads the same map for its sections.
  if (!S.sects) S.sects = new Map();
  const sectOpen = (key, def) => (S.sects.has(key) ? S.sects.get(key) : !!def);
  const fold = (key, title, aux, body, def) => (body ? `<details class="sect" data-sect="${key}"${sectOpen(key, def) ? ' open' : ''}><summary>${title}${aux ? ` <span>${aux}</span>` : ''}</summary>${body}</details>` : '');
  panel.addEventListener('toggle', (ev) => { const d = ev.target; if (d instanceof HTMLDetailsElement && d.dataset.sect) S.sects.set(d.dataset.sect, d.open); }, true);
  // a section another module renders with its own <h2> (clusters.js), folded under our summary line
  const dropHead = (html) => String(html || '').replace(/^\s*<h2>[\s\S]*?<\/h2>/, '');
  // Fix-first header (arch.js, C4) when the target belongs to the active Fix-first item
  const banner = (t) => (AC && AC.bannerHTML ? AC.bannerHTML(t) || '' : '');
  // "Show on graph" beside a Used by heading: colours the graph by what depends on the file or module (lenses.js)
  const blastSw = (t) => (L && L.blastSwitchHTML ? L.blastSwitchHTML(t) : '');
  // "uses N · used by N": distinct modules under the filters, "Not a feature" left out
  const usesCount = (gi) => AG.out[gi].filter((p) => p.b !== UN && AG.cnt[p.b]).length;
  const usedByCount = (gi) => AG.inc[gi].filter((p) => p.a !== UN && AG.cnt[p.a]).length;

  /** What the repository's ignore file left out (D.ignored, from analysis/ignore/<repo>.yml): per category the files and why. */
  function ignoredHTML() {
    const I = D.ignored;
    if (!I) return '<div class="note">Every tracked source file is analysed: there is no analysis/ignore file for this repository.</div>';
    const rows = I.categories.map((c) => `<details class="row ign"><summary><span class="cnt">${fmt(c.files)}</span><div class="pp"><b>${esc(c.label)}</b><div class="to">${fmt(c.tracked)} tracked files${c.files ? ` · ${short(c.loc)} lines of code` : ''}</div></div></summary>
        <div class="locs">${c.reasons.map((r) => `<div class="note">${esc(r)}</div>`).join('')}${c.examples.length ? `<div class="note mono">e.g. ${c.examples.map(esc).join(', ')}</div>` : ''}</div></details>`).join('');
    return `<div class="note">${fmt(I.files)} source files (${short(I.loc)} lines of code) and the ${fmt(I.edges)} dependencies into them are left out of every number in this report. Per category: source files left out, then all matching tracked files.</div>
      <div class="ignlist">${rows}</div>`;
  }

  function showSummary() {
    S.edgePanel = null; S.redraw = showSummary;
    const T = D.totals;
    const langs = Object.entries(T.languages).sort((a, b) => b[1].code - a[1].code);
    const mods = G.filter((g) => g.idx !== UN && AG.cnt[g.idx] > 0).sort((a, b) => AG.loc[b.idx] - AG.loc[a.idx] || a.idx - b.idx);
    const maxLoc = Math.max(1, ...mods.map((g) => AG.loc[g.idx]));
    const cycles = AG.sccs.slice().sort((a, b) => b.length - a.length);
    const bigCycle = cycles.length ? cycles[0].length : 0;
    const quiet = cycleQuiet();
    const cycleLine = !bigCycle ? 'No module is in a dependency cycle.'
      : quiet ? `<b>${fmt(bigCycle)} of ${fmt(NG)} modules sit in one dependency cycle</b>: almost every module can reach every other one through its imports.`
        : `<b>${fmt(bigCycle)} of ${fmt(NG)} modules</b> sit in the largest dependency cycle${cycles.length > 1 ? ` (${cycles.length} cycles)` : ''}; its arrows are orange.`;
    const row = (g) => `<div class="it" data-act="group" data-g="${g.idx}"><span class="n">${esc(g.name)}</span><span class="c">${short(AG.loc[g.idx])} LOC · uses ${fmt(usesCount(g.idx))} · used by ${fmt(usedByCount(g.idx))}</span><span class="bar"><i style="width:${(100 * AG.loc[g.idx]) / maxLoc}%"></i></span></div>`;
    const langBody = `<table class="t"><thead><tr><th>Language</th><th>Files</th><th>Code</th><th>Comment</th><th>Blank</th></tr></thead><tbody>
        ${langs.map(([l, v]) => `<tr><td><span class="lang"><i style="background:${langColor(l)}"></i>${esc(l)}</span></td><td>${fmt(v.files)}</td><td>${fmt(v.code)}</td><td>${fmt(v.comment)}</td><td>${fmt(v.blank)}</td></tr>`).join('')}
      </tbody><tfoot><tr><td>Total</td><td>${fmt(T.files)}</td><td>${fmt(T.loc.code)}</td><td>${fmt(T.loc.comment)}</td><td>${fmt(T.loc.blank)}</td></tr></tfoot></table>
      <div class="note">${plural(D.unresolved.internal, 'import')} did not resolve to a file of the repository (${fmt(D.unresolved.external)} more point outside it).</div>`;
    const cycleBody = cycles.map((c) => `<div class="cyc"><span class="note">${c.length} of ${NG} modules depend on each other</span><div class="chips">${c.map((g) => `<span class="chip" data-act="group" data-g="${g}">${esc(G[g].name)}</span>`).join('')}</div></div>`).join('');
    setPanel(`
      <div class="head"><div><h1>Overview</h1></div></div>
      <div class="stats">
        <div><div class="v">${fmt(NG)}</div><div class="k">modules</div></div>
        <div><div class="v">${fmt(T.files)}</div><div class="k">files</div></div>
        <div><div class="v">${short(T.loc.code)}</div><div class="k">lines of code</div></div>
        <div><div class="v">${short(NE)}</div><div class="k">imports</div></div>
      </div>
      <div class="lead">${cycleLine}</div>
      <h2>Modules <span>by lines of code</span></h2>
      <div class="list">${capped(mods.map(row), 20)}</div>
      <div class="folds">
      ${hasUnassigned ? fold('unassigned', 'Not a feature', `${plural(AG.cnt[UN], 'file')} · ${short(AG.loc[UN])} LOC`, bucketListHTML()) : ''}
      ${fold('cycles', 'Dependency cycles', bigCycle ? `largest: ${fmt(bigCycle)} of ${fmt(NG)} modules` : 'none', cycleBody)}
      ${fold('langs', 'Languages', `${plural(langs.length, 'language')} · ${short(T.loc.comment)} comment lines`, langBody)}
      ${fold('ignored', 'Left out', D.ignored ? `${plural(D.ignored.files, 'file')} · ${esc(D.ignored.source)}` : 'nothing', ignoredHTML())}
      ${CL ? fold('groupings', 'Groupings compared', '', dropHead(CL.summaryHTML())) : ''}
      </div>
      ${filterNote()}`);
  }

  /** The "Not a feature" files by bucket under the filters; a row opens that bucket on the graph. */
  function bucketListHTML() {
    const split = bucketSplit(groupFiles(UN)), list = split.rows;
    // "Hide tests" (on by default) hides the tests bucket and any other unassigned test file: say so, do not drop them silently
    const hiddenNote = split.hiddenTests ? `<div class="note">${plural(split.hiddenTests, 'test file')} without a module hidden (Hide tests).</div>` : '';
    if (!list.length) return `<div class="note">None under the current filters.</div>${hiddenNote}`;
    const max = Math.max(1, ...list.map((x) => x.loc));
    const rows = list.map((x) => `<div class="it" data-act="bucket" data-b="${x.b}"><span class="n"><span class="sw unassigned" style="width:9px;height:9px;margin-right:8px;vertical-align:-1px"></span>${esc(bucketLabel(x.b))}</span><span class="c">${fmt(x.files.length)} files · ${short(x.loc)} LOC</span><span class="bar"><i style="width:${(100 * x.loc) / max}%"></i></span></div>`).join('');
    return `<div class="list">${rows}</div>${hiddenNote}<div class="note">Files outside every module, sorted into buckets by fixed path rules. They are not a feature: the lint rankings of modules leave them out.</div>`;
  }
  function openBucket(b) {
    if (CL && CL.boxed()) { CL.showFeatureGroup(UN); return; }
    if (!(S.view === 'group' && GV && GV.gi === UN)) expandGroup(UN);
    const n = cy.$id('u:k:' + b);
    if (n.nonempty()) { select(n); panelFor(n); } else showGroupPanel(UN);
  }

  /** Clickable module rows for one direction, the first `cap` shown and the rest behind "Show all". */
  function depList(pairs, side, cap) {
    if (!pairs.length) return '<div class="note">None.</div>';
    const max = pairs[0].edges.length, quiet = cycleQuiet();
    const one = (p) => {
      const o = side === 'out' ? p.b : p.a, cyc = p.cycle && !quiet;
      return `<div class="it${cyc ? ' cycle' : ''}" data-act="gedge" data-a="${p.a}" data-b="${p.b}"><span class="n">${esc(G[o].name)}${cyc ? ' <span class="badge cycle">cycle</span>' : ''}</span><span class="c">${fmt(p.edges.length)}</span><span class="bar"><i style="width:${(100 * p.edges.length) / max}%"></i></span></div>`;
    };
    const head = pairs.slice(0, cap).map(one).join('');
    if (pairs.length <= cap) return `<div class="list">${head}</div>`;
    return `<div class="list">${head}<div class="clip" hidden>${pairs.slice(cap).map(one).join('')}</div><button type="button" class="linkbtn showall" data-act="unclip">Show all ${fmt(pairs.length)}</button></div>`;
  }
  /** At most `cap` rows of html, the rest behind "Show all n". */
  function capped(rows, cap) {
    if (rows.length <= cap) return rows.join('');
    return rows.slice(0, cap).join('') + `<div class="clip" hidden>${rows.slice(cap).join('')}</div><button type="button" class="linkbtn showall" data-act="unclip">Show all ${fmt(rows.length)}</button>`;
  }
  /** Middle-truncated folder: first folder, an ellipsis, then the last two folders (the part that tells files apart). */
  function midDir(d) {
    if (!d) return '';
    const parts = d.split('/');
    if (d.length <= 46 || parts.length <= 3) return d + '/';
    return parts[0] + '/…/' + parts.slice(-2).join('/') + '/';
  }

  function langsHTML(languages) {
    const ls = Object.entries(languages).sort((a, b) => b[1] - a[1]);
    const tot = ls.reduce((s, x) => s + x[1], 0) || 1;
    return `<div class="langbar">${ls.map(([l, v]) => `<i style="width:${(100 * v) / tot}%;background:${langColor(l)}" title="${esc(l)}"></i>`).join('')}</div>
      <div class="langlist">${ls.slice(0, 8).map(([l, v]) => `<span><i style="background:${langColor(l)}"></i>${esc(l)} ${pct(v / tot)}</span>`).join('')}</div>`;
  }

  function showGroupPanel(gi) {
    S.edgePanel = null; S.redraw = () => showGroupPanel(gi);
    const g = G[gi], m = g.metrics;
    const files = Array.from(groupFiles(gi)).filter(fileOK);
    const topLoc = files.slice().sort((a, b) => fCode[b] - fCode[a] || a - b).slice(0, 10);
    // most used from outside the group
    const fanIn = new Map();
    for (const f of files) { let n = 0; for (const e of inEdges(f)) if (edgeOK(e) && fGroup[eFrom[e]] !== gi) n++; if (n) fanIn.set(f, n); }
    const topIn = [...fanIn.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 10);
    const expanded = S.view === 'group' && GV.gi === gi;
    const fileRow = (f, c) => `<div class="it" data-act="file" data-f="${f}"><span class="n mono">${esc(fBase[f])} <span style="color:var(--faint)">${esc(shortDir(fDir[f], 40))}</span></span><span class="c">${c}</span></div>`;
    const out = AG.out[gi], inc = AG.inc[gi];
    const tests = m.tests && m.tests.files ? ` · ${plural(m.tests.files, 'test file')}` : '';
    setPanel(`
      ${banner({ group: gi })}
      <div class="head"><span class="sw ${g.source}"></span><div><h1>${esc(g.name)}</h1><div class="sub">${gi === UN ? 'files outside every module' : 'module'}${g.source === 'loader' ? ' · <span class="badge loader" title="Assigned by the repository\'s group loader (.tnil/group-loader.js); see Why this module exists">group loader</span>' : ''} · ${plural(m.files, 'file')} · ${short(m.loc)} lines of code${tests}</div></div></div>
      <div class="actions">${expanded ? '<button class="btn" data-act="overview">← All modules</button>' : `<button class="btn" data-act="expand" data-g="${gi}">Open module</button>`}</div>
      ${gi === UN ? `<h2>Buckets <span>files outside every module</span></h2>${bucketListHTML()}` : ''}
      <h2>Depends on <span>${out.length > 5 ? `top 5 of ${fmt(out.length)} · ` : ''}imports</span></h2>${depList(out, 'out', 5)}
      <h2 class="withsw">Used by <span>${inc.length > 5 ? `top 5 of ${fmt(inc.length)} · ` : ''}imports</span>${blastSw({ group: gi })}</h2>${depList(inc, 'in', 5)}
      ${sections({ group: gi, fold: true })}
      ${CL && CL.on() ? CL.groupHTML(gi) : ''}
      <div class="folds">
      ${fold('gfiles', 'Largest files', 'lines of code', `<div class="list">${topLoc.map((f) => fileRow(f, fmt(fCode[f]))).join('')}</div>`)}
      ${fold('gfanin', 'Most used from other modules', 'incoming imports', `<div class="list">${topIn.map(([f, n]) => fileRow(f, fmt(n))).join('') || '<div class="note">None.</div>'}</div>`)}
      ${fold('glangs', 'Languages', '', langsHTML(m.languages))}
      ${fold('gwhy', 'Why this module exists', '', `<ul class="ev">${g.evidence.map((e) => `<li>${esc(e)}</li>`).join('') || '<li>No evidence recorded.</li>'}</ul>`)}
      ${CL && !CL.on() ? fold('ggroupings', 'Groupings compared', '', dropHead(CL.groupHTML(gi))) : ''}
      </div>
      ${filterNote()}`);
  }

  function showUnitPanel(u) {
    S.edgePanel = null; S.redraw = () => showUnitPanel(u);
    if (u.kind === 'file') { showFilePanel(u.f); return; }
    const files = [];
    if (u.kind === 'dir') eachFile(u.node, (f) => files.push(f)); else files.push(...u.files);
    files.sort((a, b) => fCode[b] - fCode[a] || a - b);
    const ext = GV.unitExt.get(u.i);
    const extRows = ext ? [...ext.entries()].map(([o, x]) => ({ o, out: x.out.length, inc: x.inc.length })).sort((a, b) => b.out + b.inc - a.out - a.inc) : [];
    const langs = {};
    for (const f of files) { const l = D.langs[fLang[f]]; langs[l] = (langs[l] || 0) + fCode[f]; }
    setPanel(`
      <div class="head"><span class="sw ${u.bucket != null ? 'unassigned' : u.kind === 'dir' ? 'dir' : 'more'}"></span><div><h1>${u.bucket != null ? esc(bucketLabel(u.bucket)) : u.kind === 'dir' ? esc(u.node.path.split('/').pop()) + '/' : u.own ? esc(u.dir.split('/').pop() || '(root)') + '/*' : 'More files'}</h1><div class="sub mono">${u.bucket != null ? 'Not a feature · bucket' : u.kind === 'dir' ? esc(u.node.path) + '/' : u.own ? 'Files directly in ' + esc(u.dir) + '/' : 'Smaller files of ' + esc(u.dir) + '/ beyond the largest shown'}</div></div></div>
      <div class="actions"><button class="btn" data-act="open" data-u="${u.i}">${u.bucket != null ? 'Open bucket' : u.kind === 'dir' ? 'Open directory' : 'Show these files'}</button><button class="btn" data-act="showgroup">Module details</button></div>
      <div class="stats">
        <div><div class="v">${fmt(u.count)}</div><div class="k">files</div></div>
        <div><div class="v">${short(u.loc)}</div><div class="k">lines of code</div></div>
        <div><div class="v">${fmt(GV.unitInternal[u.i] || 0)}</div><div class="k">imports inside</div></div>
      </div>
      ${sections({ files, fold: true })}
      <h2>Links to other modules <span>out / in</span></h2>
      <div class="list">${extRows.slice(0, 20).map((r) => `<div class="it" data-act="group" data-g="${r.o}"><span class="n">${esc(G[r.o].name)}</span><span class="c">${fmt(r.out)} out · ${fmt(r.inc)} in</span></div>`).join('') || '<div class="note">None.</div>'}</div>
      <h2>Files <span>${fmt(files.length)}, largest first</span></h2>
      <div class="list">${files.slice(0, 40).map((f) => `<div class="it" data-act="file" data-f="${f}"><span class="n mono">${esc(fBase[f])}</span><span class="c">${fmt(fCode[f])}</span></div>`).join('')}${files.length > 40 ? `<div class="more">+${fmt(files.length - 40)} more</div>` : ''}</div>
      <div class="folds">${fold('ulangs', 'Languages', '', langsHTML(langs))}</div>`);
  }

  function showFilePanel(f) {
    S.edgePanel = null; S.redraw = () => showFilePanel(f);
    const outs = Array.from(outEdges(f)).filter(edgeOK).sort((a, b) => eLine[a] - eLine[b] || a - b);
    const ins = Array.from(inEdges(f)).filter(edgeOK).sort((a, b) => fGroup[eFrom[a]] - fGroup[eFrom[b]] || eFrom[a] - eFrom[b] || eLine[a] - eLine[b]);
    const gi = fGroup[f];
    const LIM = 300, CAP = 10;
    // one line per import: line link, file name (full path and import text in the tooltip), module when it is another one
    const depRow = (lnF, other, e) => `<div class="dep1">${lnHTML(lnF, eLine[e])}<a class="path" data-act="file" data-f="${other}" title="${esc(fPath[other])}\n${esc(specs[eSpec[e]])}"><b>${esc(fBase[other])}</b></a><span class="m">${eKind[e] ? kindHTML(eKind[e]) + ' ' : ''}${fGroup[other] !== gi ? esc(G[fGroup[other]].name) : ''}</span></div>`;
    const outRows = outs.slice(0, LIM).map((e) => depRow(f, eTo[e], e));
    const inRows = ins.slice(0, LIM).map((e) => depRow(eFrom[e], eFrom[e], e));
    const more = (all) => (all.length > LIM ? `<div class="more note">+${fmt(all.length - LIM)} more</div>` : '');
    const hosted = Q && Q.sourceUrl ? Q.sourceUrl(f) : null;
    setPanel(`
      ${banner({ file: f })}
      <div class="head"><span class="sw ${fTest[f] ? 'test' : 'file'}"></span><div><h1>${esc(fBase[f])}</h1><div class="sub mono fpath" title="${esc(fPath[f])}">${esc(midDir(fDir[f]))}</div></div></div>
      <div class="facts"><span>${esc(D.langs[fLang[f]])}</span><span>${fmt(fCode[f])} lines of code</span><span class="chip" data-act="group" data-g="${gi}" title="Module">${esc(G[gi].name)}</span>${gi === UN && fBucket[f] >= 0 ? `<span class="chip" data-act="bucket" data-b="${fBucket[f]}">${esc(bucketLabel(fBucket[f]))}</span>` : ''}${fileTags(f)}
        <span class="open">${hosted ? `<a class="linkbtn" href="${esc(hosted)}" target="_blank" rel="noopener" title="Open on GitHub at the analysed commit">GitHub ↗</a><a class="linkbtn" href="${esc(editorHref(f, 1))}" title="Open in VS Code">VS Code</a>` : `<a class="linkbtn" href="${esc(editorHref(f, 1))}">Open in VS Code</a>`}</span></div>
      ${fGen[f] ? '<div class="note">Generated code (a generated-code marker in its header): not a feature, left out of the lint rankings.</div>' : ''}
      ${AC ? AC.sectionHTML({ file: f }) : ''}
      ${L ? L.findingsHTML({ file: f }) : ''}
      <h2>Depends on <span>${plural(outs.length, 'import')}</span></h2><div class="deps">${outRows.length ? capped(outRows, CAP) : '<div class="note">None.</div>'}${more(outs)}</div>
      <h2 class="withsw">Used by <span>${plural(ins.length, 'import')}</span>${blastSw({ file: f })}</h2><div class="deps">${inRows.length ? capped(inRows, CAP) : '<div class="note">None.</div>'}${more(ins)}</div>
      ${CL ? `<div class="folds">${fold('fgroupings', 'Groupings compared', '', CL.fileHTML(f))}</div>` : ''}
      ${filterNote()}`);
  }

  // edge panel: the file-level edges behind any aggregated edge; the first EDGE_ROWS rows, then "show more"
  const EDGE_ROWS = 25;
  function endLabel(x) {
    if (x.label != null) return esc(x.label);
    if (x.group != null) return esc(G[x.group].name);
    const u = GV.units[x.unit];
    if (u.kind === 'file') return esc(fBase[u.f]);
    if (u.kind === 'dir') return esc(u.node.path.split('/').pop()) + '/';
    return esc(u.dir.split('/').pop() || '(root)') + '/*';
  }
  function showEdgePanelFor(id) {
    let info;
    if (id.startsWith('ge:') || id.startsWith('xe:')) {
      const [, a, b] = id.split(':').map(Number);
      const p = pairOf(a, b); if (!p) return;
      const rev = pairOf(b, a);
      info = { title: `${esc(G[a].name)} <span style="color:var(--faint)">→</span> ${esc(G[b].name)}`, edges: p.edges, cycle: p.cycle && !cycleQuiet(), reverse: rev ? rev.edges.length : 0, rev: rev ? [b, a] : null, pair: [a, b] };
    } else {
      const l = GV && GV.lists.get(id); if (!l) return;
      info = { title: `${endLabel(l.a)} <span style="color:var(--faint)">→</span> ${endLabel(l.b)}`, edges: l.edges, cycle: false, reverse: 0 };
    }
    S.edgePanel = { info, tab: 'pairs', sort: 'count', limit: EDGE_ROWS, rows: [] };
    drawEdgePanel();
  }
  function showEdges(titleHTML, edges) {
    S.edgePanel = { info: { title: titleHTML, edges, cycle: false, reverse: 0 }, tab: 'pairs', sort: 'count', limit: EDGE_ROWS, rows: [] };
    drawEdgePanel();
  }
  function drawEdgePanel() {
    const P = S.edgePanel, { info } = P;
    S.redraw = drawEdgePanel;
    const kc = KINDS.map(() => 0);
    for (const e of info.edges) kc[eKind[e]]++;
    const M = new Map();
    for (const e of info.edges) {
      const key = P.tab === 'pairs' ? eFrom[e] * NF + eTo[e] : P.tab === 'sources' ? eFrom[e] : eTo[e];
      let r = M.get(key);
      if (!r) M.set(key, (r = { from: eFrom[e], to: eTo[e], edges: [], others: new Set() }));
      r.edges.push(e);
      r.others.add(P.tab === 'sources' ? eTo[e] : eFrom[e]);
    }
    const rows = [...M.values()];
    const by = P.sort === 'count' ? (a, b) => b.edges.length - a.edges.length || a.from - b.from || a.to - b.to
      : P.sort === 'from' ? (a, b) => a.from - b.from || a.to - b.to : (a, b) => a.to - b.to || a.from - b.from;
    rows.sort(by);
    P.rows = rows;
    const shown = rows.slice(0, P.limit);
    const rowHTML = (r, i) => {
      const main = P.tab === 'pairs' ? `<div>${pathHTML(r.from)}</div><div class="to">${pathHTML(r.to)}</div>`
        : P.tab === 'sources' ? `<div>${pathHTML(r.from)}</div><div class="note" style="margin:2px 0 0">→ ${plural(r.others.size, 'target file')}</div>`
          : `<div>${pathHTML(r.to)}</div><div class="note" style="margin:2px 0 0">← used by ${plural(r.others.size, 'file')}</div>`;
      return `<details class="row" data-i="${i}"><summary><span class="cnt">${fmt(r.edges.length)}</span><div class="pp">${main}</div></summary><div class="locs"></div></details>`;
    };
    setPanel(`
      ${info.pair ? banner({ edge: info.pair }) : ''}
      <div class="head"><div><h1>${info.title}</h1><div class="sub">${plural(info.edges.length, 'import')} in ${plural(rows.length, P.tab === 'pairs' ? 'file pair' : P.tab === 'sources' ? 'source file' : 'target file')}</div></div></div>
      ${info.cycle || info.reverse ? `<div class="actions">${info.cycle ? '<span class="badge cycle">part of a module cycle</span>' : ''}${info.reverse ? `<button class="btn" data-act="gedge" data-a="${info.rev[0]}" data-b="${info.rev[1]}">Reverse direction: ${plural(info.reverse, 'import')}</button>` : ''}</div>` : ''}
      <div class="kinds">${kc.map((c, k) => (c ? `${kindHTML(k)}<span class="note" style="margin:0 8px 0 -2px">${fmt(c)}</span>` : '')).join('')}</div>
      <div class="tabs">
        <button data-act="tab" data-tab="pairs" class="${P.tab === 'pairs' ? 'on' : ''}">File pairs</button>
        <button data-act="tab" data-tab="sources" class="${P.tab === 'sources' ? 'on' : ''}">Source files</button>
        <button data-act="tab" data-tab="targets" class="${P.tab === 'targets' ? 'on' : ''}">Target files</button>
        <select id="esort" aria-label="Sort"><option value="count"${P.sort === 'count' ? ' selected' : ''}>Most imports</option><option value="from"${P.sort === 'from' ? ' selected' : ''}>Source path</option><option value="to"${P.sort === 'to' ? ' selected' : ''}>Target path</option></select>
      </div>
      <div class="note" style="margin:-4px 0 6px">Expand a row for every import and its line.</div>
      <div>${shown.map(rowHTML).join('')}</div>
      ${rows.length > shown.length ? `<button class="btn showmore" data-act="more">Show ${fmt(Math.min(ROWS * 4, rows.length - shown.length))} more of ${fmt(rows.length - shown.length)}</button>` : ''}`);
    const sel = $('esort');
    sel.addEventListener('change', () => { P.sort = sel.value; P.limit = EDGE_ROWS; drawEdgePanel(); });
  }
  panel.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!(d instanceof HTMLDetailsElement) || !d.open || !S.edgePanel) return;
    const box = d.querySelector('.locs');
    if (box.childElementCount) return;
    const r = S.edgePanel.rows[+d.dataset.i];
    const tab = S.edgePanel.tab;
    const es = r.edges.slice().sort((a, b) => eFrom[a] - eFrom[b] || eLine[a] - eLine[b] || eTo[a] - eTo[b]);
    box.innerHTML = es.slice(0, 500).map((e) => {
      const tgt = tab === 'sources' ? `<div class="tgt">→ ${pathHTML(eTo[e], 40)}</div>` : tab === 'targets' ? `<div class="tgt">← ${pathHTML(eFrom[e], 40)}</div>` : '';
      return `<div class="loc">${lnHTML(eFrom[e], eLine[e])}<span class="spec" title="${esc(specs[eSpec[e]])}">${esc(specs[eSpec[e]])}</span>${kindHTML(eKind[e])}${tgt}</div>`;
    }).join('') + (es.length > 500 ? `<div class="note">+${fmt(es.length - 500)} more</div>` : '');
  }, true);

  panel.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || !panel.contains(el)) return;
    const act = el.dataset.act;
    if (el.tagName === 'A' && act === 'file') ev.preventDefault();
    if (act === 'file') { ev.preventDefault(); jumpToFile(+el.dataset.f); }
    else if (act === 'group') jumpToGroup(+el.dataset.g);
    else if (act === 'bucket') openBucket(+el.dataset.b);
    else if (act === 'gedge') selectGroupEdge(+el.dataset.a, +el.dataset.b);
    else if (act === 'expand') expandGroup(+el.dataset.g);
    else if (act === 'overview') goOverview();
    else if (act === 'showgroup') { select(null); showGroupPanel(GV.gi); }
    else if (act === 'open') openUnit(GV.units[+el.dataset.u]);
    else if (act === 'unclip') { const c = el.previousElementSibling; if (c && c.classList.contains('clip')) c.hidden = false; el.remove(); }
    else if (act === 'tab') { S.edgePanel.tab = el.dataset.tab; S.edgePanel.limit = EDGE_ROWS; drawEdgePanel(); }
    else if (act === 'more') { const y = panel.scrollTop; S.edgePanel.limit += ROWS * 4; drawEdgePanel(); panel.scrollTop = y; }
    else if (CL && CL.act(act, el)) { /* clustering panel */ }
    else if (L) L.act(act, el);
  });

  // ------------------------------------------------------------------ navigation
  function jumpToGroup(gi) {
    if (CL && CL.boxed()) { CL.showFeatureGroup(gi); return; }
    if (S.view === 'group') {
      if (gi === GV.gi) { select(null); showGroupPanel(gi); return; }
      const n = cy.$id(G[gi].node);
      if (n.nonempty()) { select(n); centerOn(n); panelFor(n); return; }
      renderOverview();
    }
    const n = cy.$id(G[gi].node);
    if (n.empty()) { toast('That module has no files under the current filters'); return; }
    select(n); centerOn(n); panelFor(n);
  }
  function selectGroupEdge(a, b) {
    if (S.view === 'group' && (a === GV.gi || b === GV.gi)) {
      const e = cy.$id('xe:' + a + ':' + b);
      if (e.nonempty()) { select(e); panelFor(e); return; }
    }
    if (S.view !== 'overview') renderOverview();
    const e = cy.$id('ge:' + a + ':' + b);
    if (e.nonempty()) { select(e); panelFor(e); return; }
    showEdgePanelFor('ge:' + a + ':' + b);
  }
  function jumpToFile(f) {
    if (S.hideTests && fTest[f]) { S.hideTests = false; $('hideTests').checked = false; aggregate(); toast('Showing test files again to reach ' + fBase[f]); GV = null; if (CL && CL.boxed()) { renderOverview(); CL.filtersChanged(); } }
    if (CL && CL.boxed()) { CL.revealFile(f); return; }
    const gi = fGroup[f];
    if (S.view === 'group' && GV && GV.gi === gi) {
      const before = GV.units.length;
      splitTo(f);
      if (GV.units.length !== before || cy.$id('u:f:' + f).empty()) renderGroupView(true);
    } else expandGroup(gi, f);
    const n = cy.$id('u:f:' + f);
    // in a findings lens the question is about the whole group: keep the zoom and only pan when the file is off screen
    if (n.nonempty()) { select(n); if (L && L.wideFit()) panIntoView(n); else centerOn(n, true); panelFor(n); }
    else showFilePanel(f);
  }

  // ------------------------------------------------------------------ filters UI
  $('kinds').innerHTML = KINDS.map((k, i) => {
    let c = 0; for (let e = 0; e < NE; e++) if (eKind[e] === i) c++;
    return `<button data-k="${i}" class="on" title="${fmt(c)} ${k} edges"><span class="dot"></span>${k} <small>${short(c)}</small></button>`;
  }).join('');
  $('kinds').addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const k = +b.dataset.k; S.kinds[k] = !S.kinds[k]; b.classList.toggle('on', S.kinds[k]);
    filtersChanged();
  });
  $('hideTests').addEventListener('change', (ev) => { S.hideTests = ev.target.checked; filtersChanged(); });
  function filtersChanged() {
    if (L) L.structureChanged(); else writeTestsHash();
    aggregate();
    if (S.view === 'group' && GV) expandGroup(GV.gi); else renderOverview();
    if (CL) CL.filtersChanged();
  }

  /** Without a lens layer nobody else writes the hash: keep the tests flag in it. */
  function writeTestsHash() {
    const p = new URLSearchParams(location.hash.replace(/^#/, ''));
    if (S.hideTests) p.delete('tests'); else p.set('tests', 'show');
    const h = p.toString();
    try { history.replaceState(null, '', h ? '#' + h : location.pathname + location.search); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ search
  const q = $('q'), results = $('results');
  let hits = [], hit = 0, qTimer = 0;
  function runSearch() {
    const s = q.value.trim().toLowerCase();
    if (!s) { results.hidden = true; hits = []; return; }
    const gh = G.filter((g) => (g.idx !== UN || hasUnassigned) && (g.name.toLowerCase().includes(s) || g.id.toLowerCase().includes(s))).slice(0, 6).map((g) => ({ t: 'g', g: g.idx }));
    const a = [], b = [], c = [];
    for (let f = 0; f < NF && a.length < 14; f++) {
      if (fBaseLower[f].startsWith(s)) a.push(f);
      else if (b.length < 14 && fBaseLower[f].includes(s)) b.push(f);
      else if (c.length < 14 && fLower[f].includes(s)) c.push(f);
    }
    const fh = a.concat(b, c).slice(0, 14).map((f) => ({ t: 'f', f }));
    hits = gh.concat(fh); hit = 0;
    drawResults();
  }
  function drawResults() {
    if (!hits.length) { results.innerHTML = '<div class="empty">No matching file or module</div>'; results.hidden = false; return; }
    let html = '', sec = '';
    hits.forEach((h, i) => {
      if (h.t !== sec) { sec = h.t; html += `<div class="sec">${h.t === 'g' ? 'Modules' : 'Files'}</div>`; }
      html += h.t === 'g'
        ? `<div class="r${i === hit ? ' on' : ''}" data-i="${i}"><span class="sw ${G[h.g].source}" style="width:9px;height:9px"></span><span class="name">${esc(G[h.g].name)}</span><span class="sub">${fmt(G[h.g].metrics.files)} files</span></div>`
        : `<div class="r${i === hit ? ' on' : ''}" data-i="${i}" title="${esc(fPath[h.f])}"><span class="name mono">${esc(fBase[h.f])}</span><span class="sub"><bdi>${esc(fDir[h.f])}</bdi></span></div>`;
    });
    results.innerHTML = html; results.hidden = false;
  }
  function pick(i) {
    const h = hits[i]; if (!h) return;
    results.hidden = true; q.blur();
    if (MP && MP.isOpen()) MP.close();
    if (RP && RP.isOpen()) RP.close();
    if (h.t === 'g') jumpToGroup(h.g); else jumpToFile(h.f);
  }
  q.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(runSearch, 60); });
  q.addEventListener('focus', () => { if (q.value.trim()) runSearch(); });
  q.addEventListener('blur', () => setTimeout(() => { results.hidden = true; if (!q.value.trim()) $('search').classList.remove('open'); }, 120));
  // below 1200px the search is an icon that opens the field over the top bar
  function openSearch() { $('search').classList.add('open'); q.focus(); q.select(); }
  $('searchBtn').addEventListener('click', openSearch);
  q.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { hit = Math.min(hits.length - 1, hit + 1); drawResults(); ev.preventDefault(); }
    else if (ev.key === 'ArrowUp') { hit = Math.max(0, hit - 1); drawResults(); ev.preventDefault(); }
    else if (ev.key === 'Enter') { clearTimeout(qTimer); runSearch(); pick(hit); }
    else if (ev.key === 'Escape') { results.hidden = true; q.value = ''; q.blur(); }
  });
  results.addEventListener('mousedown', (ev) => { const r = ev.target.closest('.r'); if (r) { ev.preventDefault(); pick(+r.dataset.i); } });
  document.addEventListener('keydown', (ev) => {
    if (ev.target === q || ev.target.tagName === 'SELECT') return;
    if (ev.key === '/') { ev.preventDefault(); openSearch(); }
    else if (ev.key === 'f' || ev.key === 'F') fitAll();
    else if ((ev.key === 'c' || ev.key === 'C') && CL && !ev.metaKey && !ev.ctrlKey) CL.toggle();
    else if (ev.key === 'Escape') {
      if (helpOpen) { setHelp(false); return; }
      if (L && L.escape()) return;
      if (CL && CL.boxed()) { if (!CL.escape()) CL.close(); return; }
      if (CL && CL.on() && cy.$(':selected').empty()) { CL.close(); return; }
      if (cy.$(':selected').nonempty()) { select(null); showDefaultPanel(); }
      else if (S.view === 'group') goOverview();
    }
  });

  // ------------------------------------------------------------------ shell: the three views and More
  // Top bar navigation over the lens controller (lenses.js, or arch.js standalone without findings): three primary
  // views, everything else behind More. Contract C3: body[data-lens] and body[data-view] follow every lens change.
  const VIEWS = [
    { view: 'fix', lens: 'arch', name: 'Fix first', title: 'What to fix first, ranked' },
    { view: 'map', lens: 'structure', name: 'Map', title: 'The modules and how they depend on each other' },
    { view: 'lint', lens: 'heat', name: 'Lint findings', title: 'Where the lint findings sit' },
  ];
  const MORE_LENSES = [
    { lens: 'rules', name: 'Rule spread', sub: 'Is a lint rule a local problem or everywhere?' },
    { lens: 'blast', name: 'Blast radius', sub: 'Which problem files the most code depends on' },
    { lens: 'bounds', name: 'Boundaries', sub: 'Where clean modules depend on finding-heavy ones' },
  ];
  // the Rules tab (lens rules) belongs to Lint findings: the tab stays underlined there and More keeps its name
  const LINT_LENSES = ['heat', 'rules'];
  const viewOf = (lens) => (LINT_LENSES.indexOf(lens) >= 0 ? 'lint' : (VIEWS.find((v) => v.lens === lens) || { view: 'more' }).view);
  const keyOf = (lens) => (L && L.lensIds ? L.lensIds.indexOf(lens) + 1 : 0);
  function initShell() {
    const ids = (L && L.lensIds) || [];
    const views = VIEWS.filter((v) => ids.indexOf(v.lens) >= 0);
    const nav = $('viewnav');
    nav.hidden = views.length < 2;
    nav.innerHTML = views.map((v) => `<button type="button" data-view-lens="${v.lens}" title="${esc(v.title)} (key ${keyOf(v.lens)})">${esc(v.name)}</button>`).join('');
    // number keys follow the lens order (lensIds): list the More entries in that order, so the hints read 3, 4, 5
    $('moreLenses').innerHTML = MORE_LENSES.filter((m) => ids.indexOf(m.lens) >= 0).sort((a, b) => keyOf(a.lens) - keyOf(b.lens))
      .map((m) => `<button type="button" class="mm-item" data-view-lens="${m.lens}" title="${esc(m.sub)}"><span>${esc(m.name)}</span><kbd>${keyOf(m.lens)}</kbd></button>`).join('');
    nav.addEventListener('click', (ev) => { const b = ev.target.closest('[data-view-lens]'); if (b) goView(b.dataset.viewLens, true); });
    $('moreLenses').addEventListener('click', (ev) => { const b = ev.target.closest('[data-view-lens]'); if (b) { closeMore(); goView(b.dataset.viewLens, false); } });
    $('moreBtn').addEventListener('click', () => ($('moreMenu').hidden ? openMore() : closeMore()));
    document.addEventListener('mousedown', (ev) => { if (!$('moreMenu').hidden && !ev.target.closest('#more')) closeMore(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || $('moreMenu').hidden) return;
      closeMore(); $('moreBtn').focus(); ev.stopImmediatePropagation(); ev.preventDefault();
    }, true);
    syncShell();
  }
  /** A view tab or More entry: leave the full report and the groupings comparison, then switch the lens. */
  function goView(lens, primary) {
    if (MP && MP.isOpen()) MP.close();
    if (RP && RP.isOpen()) RP.close();
    if (primary && CL && CL.on()) CL.close();
    if (L && L.setLens) L.setLens(lens);
  }
  function openMore() {
    $('moreMenu').hidden = false; $('moreBtn').setAttribute('aria-expanded', 'true');
    const first = $('moreMenu').querySelector('button:not([hidden]), input'); if (first) first.focus();
  }
  function closeMore() { $('moreMenu').hidden = true; $('moreBtn').setAttribute('aria-expanded', 'false'); }
  function syncShell() {
    const lens = L ? L.lens : 'structure', view = viewOf(lens);
    document.body.dataset.lens = lens;
    document.body.dataset.view = view;
    $('viewnav').querySelectorAll('[data-view-lens]').forEach((b) => {
      const on = viewOf(b.dataset.viewLens) === view;
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    const extra = view === 'more' ? MORE_LENSES.find((m) => m.lens === lens) : null;
    $('moreMenu').querySelectorAll('[data-view-lens]').forEach((b) => b.classList.toggle('on', b.dataset.viewLens === lens));
    // the full report (body.mpage) and Compare groupings (body.compare) are reached from More too: it names them
    const page = document.body.classList.contains('mpage') ? 'Full report' : document.body.classList.contains('compare') ? 'Compare groupings' : null;
    $('moreBtn').classList.toggle('on', !!(page || extra));
    $('moreBtn').querySelector('.mlbl').textContent = page || (extra ? extra.name : 'More');
  }
  new MutationObserver(syncShell).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // ------------------------------------------------------------------ boot
  $('repo').innerHTML = `<b>${esc(REPO_NAME)}</b>${D.repo.commit ? `<code title="Commit ${esc(D.repo.commit)}">${esc(D.repo.commit.slice(0, 8))}</code>` : ''}`;
  document.title = REPO_NAME + ' · code quality report';
  let LOAD_MS = 0;
  const lensCtx = {
    D, Q, cy, esc, fmt, short, plural, G, NG, UN, KINDS, fPath, fBase, fDir, fCode, fGroup, fTest, fGen, fBucket, bucketName, groupFiles, S, panel,
    get GV() { return GV; }, shortDir, eachFile, unitTitle: (u) => unitLabel(u).split('\n')[0], fileTags,
    select, selectNone: () => select(null), refocus, centerOn, panIntoView, panelFor, setPanel, showDefaultPanel, showFilePanel, showGroupPanel,
    showEdgePanelFor, renderCrumbs, jumpToFile, jumpToGroup, selectGroupEdge, expandGroup, labels: scheduleLabels, touch: () => { if (L) L.touch(); },
    filterKey: () => (S.hideTests ? 't' : '') + S.kinds.map((k) => (k ? 1 : 0)).join(''),
    // contract C1: switch the lens (view) from anywhere; lens ids structure, heat, blast, rules, bounds, arch
    setLens: (id) => { if (L && L.setLens) L.setLens(id); },
    lensChanged: () => syncShell(),
  };
  if (HAS_ARCH) { AC = window.DepgraphArch.create(lensCtx); lensCtx.arch = AC; }
  if (!Q && AC) L = window.DepgraphArch.standalone(lensCtx, AC);
  if (Q) {
    L = window.DepgraphLenses.create(lensCtx);
    // the lens state may come from the URL hash, including the test and edge-kind filters
    $('kinds').querySelectorAll('button').forEach((b) => b.classList.toggle('on', S.kinds[+b.dataset.k]));
  }
  if (D.clustering && window.DepgraphClusters) {
    CL = window.DepgraphClusters.create({
      D, G, UN, esc, fmt, short, fBase, fDir, fCode, fGroup, fGen, fBucket, bucketName, S, setPanel, shortDir, cy, groupFiles, eachFile,
      get GV() { return GV; }, renderCrumbs, labels: scheduleLabels, showDefaultPanel, selectNone: () => select(null),
      // for the regrouped panes (boxes.js)
      fPath, eFrom, eTo, outEdges, inEdges, fileOK, edgeOK, filterKey: () => (S.hideTests ? 't' : '') + S.kinds.map((k) => (k ? 1 : 0)).join(''),
      showEdges, showFilePanel, toast, syncThreshold,
    });
    $('clustersBtn').hidden = false;
    $('clustersBtn').addEventListener('click', () => { closeMore(); if (MP && MP.isOpen()) MP.close(); if (lensCtx.referencePage && lensCtx.referencePage.isOpen()) lensCtx.referencePage.close(); CL.toggle(); });
  }
  let MP = null;
  if (HAS_ARCH && window.DepgraphMetrics) {
    lensCtx.clusters = CL;
    MP = window.DepgraphMetrics.create({ ...lensCtx, D, clusters: CL, arch: AC });
    if (MP) { $('metricsBtn').hidden = false; $('metricsBtn').addEventListener('click', () => { closeMore(); MP.toggle(); }); lensCtx.metricsPage = MP; }
  }
  // Reference page (reference.js): only with a reference block (depgraph --reference); it and the full report replace each other
  let RP = null;
  if (D.reference && window.DepgraphReference) {
    RP = window.DepgraphReference.create(lensCtx);
    if (RP) {
      $('refBtn').hidden = false;
      $('refBtn').addEventListener('click', () => { closeMore(); RP.toggle(); });
      lensCtx.referencePage = RP;
      document.addEventListener('depgraph:page', (ev) => { if (ev.detail === 'reference' && CL && CL.on()) CL.close(); });
    }
  }
  initShell();
  aggregate();
  renderOverview();
  LOAD_MS = performance.now() - T0;
  showDefaultPanel();
  if (L) L.restore();
  window.__DEPGRAPH_VIEWER__ = { ready: true, loadMs: LOAD_MS, cy, fitView, expandGroup, jumpToFile, jumpToGroup, selectGroupEdge, goOverview, lenses: L, clusters: CL, metrics: MP, reference: RP };
  console.info(`depgraph viewer ready in ${Math.round(LOAD_MS)} ms (${NF} files, ${NE} edges)`);
})();

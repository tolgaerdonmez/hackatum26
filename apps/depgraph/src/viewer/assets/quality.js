/* depgraph quality analytics. Pure functions over the viewer data; no DOM access, no dependencies.
 *
 * LOADING
 *   Browser: <script src="quality.js"></script> after graph-data.js; the API is window.DepgraphQuality.
 *   Node:    a classic script, so run it with vm.runInThisContext(source) and read globalThis.DepgraphQuality
 *            (the package is "type": "module", so require() does not apply); under CommonJS module.exports is set too.
 *
 * CONVENTIONS
 *   f    file index into D.files.path (0..NF-1).
 *   g    group index into D.groups (0..NG-1); g === NG (Q.UN) is the pseudo group of unassigned files, as in app.js.
 *        Arrays "per group" have length NG + 1, the last entry being the unassigned files.
 *   Severity order is ['error', 'warning', 'note']; score = 5 x errors + 2 x warnings + 0.5 x notes (lint aggregator).
 *   density = score per 1,000 lines of code (D.files.code); only code of *analysed* files counts (a file with 0 code
 *   lines counts as 1). density is null for something that has no analysed file.
 *   "Analysed" = visible (not hidden by hideTests) and covered by at least one run (backend + ruleset, status ok)
 *   whose backend and ruleset are selected in the filter. Not-analysed code is never shown as clean: its step is -1.
 *   hideTests uses the graph's test flag (D.files.test), exactly like the viewer's "Hide tests" switch: hidden files,
 *   their findings and every edge touching them are left out. Edges are filtered by edgeKinds like app.js edgeOK().
 *
 * ENTRY POINT
 *   const Q = DepgraphQuality.create(window.__DEPGRAPH__)       // v1 or v2 data
 *   Q.hasFindings            boolean; false for data built without --findings (finding functions then return empty
 *                            results; dependents work regardless)
 *   Q.NF, Q.NG, Q.UN         counts; UN === NG
 *   Q.meta                   null without findings, else { target: {name, commit, remote_url},
 *                              commit: {findings, graph, match: true|false|null},   // match false => show a warning
 *                              severities, weights, backends: string[], rulesets: string[], scoring: string (ruleset
 *                              the aggregator scores), categories: string[], discovery: 'file_metrics'|'rules',
 *                              runs: [{backend, ruleset, status, tool, version, reason, files, findings, languages,
 *                                      expected, covered, partial}], unmatched: {findings, files, top: [{path,count}]},
 *                              rules: [{id, backend, rule, category, url}] }
 *   Q.defaultFilter()        { severities: [...all], backends: [...all], categories: [...all], rulesets: [scoring],
 *                              hideTests: false, edgeKinds: [...D.kinds] }
 *   Q.view(filter)           -> V, memoised per normalised filter (last 16 kept). Missing fields take the default;
 *                              arrays hold names. Pass ONE ruleset for scores comparable with the aggregator; several
 *                              rulesets are summed (the aggregator never scores repo findings with baseline).
 *   Q.sourceUrl(f, line)     hosted source link (remote_url/blob/commit/path#Lline) or null
 *   Q.coverage(f)            runs that analysed f regardless of filter: [{run, backend, ruleset, tool, partial}]
 *   Q.THRESHOLDS, Q.FORMULAS constants/strings to show in legends (see bottom); also on DepgraphQuality itself.
 *
 * VIEW (one filter state; every method is cheap after the first call and memoised inside V)
 *   V.filter                 normalised filter (names, sorted); V.key its cache key
 *   V.heat                   Layer over all findings passing the filter (Heat lens, panels)
 *   V.file(f)                FileStat: { file, path, group, test, visible, analysed, coveredBy (Q.coverage(f)),
 *                              findings, counts: {error, warning, note}, score, density, step }
 *   V.fileFindings(f, {all}) findings of f grouped by rule and ruleset, for the detail panel; all: true ignores the
 *                            filter. [{ rule (id), name, backend, category, url, ruleset, severity (worst), count,
 *                              score, lines: number[], items: [{line, end, severity, message}] }] sorted by score
 *                              desc, then first line.
 *   V.hotFiles({by, limit, minCode, tests, generated})  by 'score' (default) | 'density'; limit 20; minCode default 0
 *                            for score, 50 for density (tiny files otherwise dominate); tests false (default, production
 *                            only, as the aggregator ranks them separately) | true (both) | 'only'; generated false
 *                            (default: files with a generated-code marker, D.files.generated, are left out) | true.
 *                            Hidden and unanalysed files are always excluded.
 *                            -> [{file, path, group, findings, score, density, code}]
 *   V.hotGroups({by, limit, minCode})  by 'density' (default) | 'score'; groups with analysed code incl. unassigned
 *                            (flagged `unassigned`; the Heat panel ranks feature groups only and shows it apart);
 *                            minCode (default 0) drops groups with less analysed code (the Heat panel's size floor
 *                            THRESHOLDS.groupDensityMinCode for the density sort). -> [GroupStat & {group, unassigned}]
 *   V.summary()              { findings, score, files, analysedFiles, code, analysedCode, density,
 *                              notAnalysed: { files, code, byLang: [{lang, files, code}] } }   (visible files only)
 *   V.dependents()           { direct: Int32Array(NF), transitive: Int32Array(NF), cycleSize: Int32Array(NF), ms }
 *                            distinct files depending on each file directly / transitively under edgeKinds + hideTests
 *                            (SCC condensation + bitsets, cached per edge state, shared by views with the same edge
 *                            state). cycleSize = files in the file's import cycle (1 = not in a cycle); all files of
 *                            one cycle share the same transitive count, so say so when cycleSize is large.
 *   V.dependentsOf(sel, depth)  sel {file: f} | {group: g} | {files: f[]} (a directory or bundle); depth 1, 2 or
 *                            Infinity (default). Files that depend on
 *                            the selection (the selection's own files excluded) ->
 *                            { seeds, depth, total, files: Int32Array, dist: Int32Array (hops, aligned with files,
 *                              sorted by dist then f), groupsAffected,
 *                              groups: [{group, affected, files (visible files in group), share}] by affected desc }
 *   V.risk({limit, generated})  Blast-radius ranking over production files (graph test flag off) with score > 0;
 *                            generated false (default: files with a generated-code marker are left out, as in
 *                            V.hotFiles) | true. A generated file still counts as a dependent of the files it imports:
 *                            only its own rank entry goes, and the percentiles are taken over the ranked files.
 *                            reach = (pct(direct dependents) + pct(transitive dependents)) / 2,
 *                            risk = 100 x sqrt(pct(score) x reach), pct = share of those files with a value <= the
 *                            file's, rounded to 0.1. Direct dependents keep the ranking informative inside a large
 *                            import cycle, where every file has the same transitive count. Ties: score, transitive, path.
 *                            -> [{file, path, group, score, findings, counts, direct, transitive, cycleSize, pScore,
 *                                 pDirect, pTransitive, pDependents (= reach), risk}]
 *   V.ruleSpread()           { rules: Spread[], categories: Spread[] } for findings passing the filter, by score desc.
 *                            Spread = { kind: 'rule'|'category', id, key ('r:<id>' | 'c:<id>'), name, backend (rule
 *                              only), category, url (rule only), rules (category only: number of rules), count,
 *                              score, files, groups (real groups with >= 1 finding), eligibleGroups, topGroup,
 *                              topCount, topShare (topCount / count, unassigned findings included in count),
 *                              unassigned (count), label: 'local'|'spread'|'systemic' }
 *                            eligibleGroups = real groups with analysed code that the rule could hit: for a rule,
 *                            files covered by its backend's selected runs; for a category, any analysed file.
 *   V.ruleLayer(sel)         sel {rule: id} | {category: id} | 'r:<id>' | 'c:<id>'. A Layer restricted to that rule
 *                            or category (for a rule, "analysed" means covered by its backend) plus
 *                            .detail = { spread: Spread, groups: [{group, count, score, files, density}],
 *                                        files: [{file, path, group, count, score, density}] } by count desc.
 *   V.boundaries()           { threshold, topGroups, flagged: Flag[], flaggedKeys: Set('<from>><to>'), cycles, mutual }
 *                            Flag = { from, to, edges (file edges), fromDensity, toDensity, ratio, inCycle,
 *                                     hotTargets (target files with score > 0 that from imports) } by edges desc.
 *                            Flagged when to's density is in the top quarter of real groups with analysed code
 *                            (>= threshold, > 0) and >= 2 x from's density; unanalysed or unassigned ends never flag.
 *                            cycles = group cycles under the edge filter, [{groups (by score desc), score,
 *                            findings, density, pairs: [{from, to, edges}]}] by score desc.
 *                            mutual = reciprocal group pairs (a < b, both directions have file edges), the readable
 *                            parts of a large cycle: [{a, b, edgesAB, edgesBA, back (the weaker direction), score,
 *                            findings (both groups together)}] by score desc, then back desc.
 *   V.boundaryEvidence(from, to)  { edges, targets: [{file, path, score, findings, density, analysed, edges,
 *                            importerCount, importers: [{file, line, kind}]}] by score desc, hotCount }
 *
 * LAYER (V.heat, V.ruleLayer(...))
 *   fileScore Float64Array, fileCount Int32Array, fileDensity Float64Array (NaN = not analysed / hidden)
 *   fileStep Int8Array: -2 hidden, -1 not analysed, 0 no findings, 1..5 quantile step of density
 *   groups GroupStat[NG + 1], groupStep Int8Array(NG + 1) (same codes; -2 when the group has no visible file)
 *   fileSteps, groupSteps    Steps over analysed files / groups (see quantileSteps)
 *   stepOf(density, 'file'|'group')  step for any density; colour directories and bundles with the 'file' steps
 *   aggregate(files)         Stat over any iterable of file indexes (directory units, "+N more" bundles)
 *   dir(g, prefix)           Stat over the files of group g whose directory is prefix or below ('' = whole group)
 *   Stat / GroupStat = { files, analysedFiles, notAnalysedFiles, code, analysedCode, notAnalysedCode, findings,
 *                        filesWithFindings, counts: {error, warning, note}, score, density (null if nothing analysed),
 *                        step }
 *
 * PURE HELPERS (DepgraphQuality.*)
 *   quantileSteps(values, n = 5) -> Steps = { n, breaks: number[n-1], zero, count, steps: [{step, min, max, count}],
 *     of(v) }: zero values form step 0; non-zero values are cut at the nearest-rank quantiles k/n into steps 1..n
 *     (step = 1 + number of breaks below v); NaN / null -> -1. Empty steps (ties) have min = max = null, count 0.
 *   percentileRanks(values) -> Float64Array, share of values <= each value (lint aggregator semantics).
 *   spreadLabel(groups, topShare, eligibleGroups) -> 'local' | 'spread' | 'systemic' (thresholds in THRESHOLDS).
 *   scc(n, start, adj) -> { comp: Int32Array, count } Tarjan over a CSR graph; components in reverse topological
 *     order (an edge u -> v between components implies comp[v] < comp[u]).
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.DepgraphQuality = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SEV = ['error', 'warning', 'note'];
  const WEIGHTS = [5, 2, 0.5];
  const THRESHOLDS = {
    steps: 5,
    local: { topShareAtLeast: 0.5, groupsAtMost: 3 },
    systemic: { groupShareAtLeast: 0.5, topShareBelow: 0.25 },
    flag: { topQuarter: 0.25, ratioAtLeast: 2 },
    densityMinCode: 50,
    groupDensityMinCode: 10000,
  };
  const FORMULAS = {
    score: 'score = 5 x errors + 2 x warnings + 0.5 x notes',
    density: 'density = score per 1,000 lines of analysed code',
    risk: 'risk = 100 x sqrt(percentile of score x reach), reach = mean of the percentiles of direct and of transitive dependents; production files with findings, generated code left out',
    spread: 'local: top group holds >= 50% or <= 3 groups affected; systemic: >= half of the groups it could hit and top group < 25%; spread otherwise',
    flag: 'flagged: target group density in the top quarter of groups and >= 2 x the source group density',
    steps: 'colour steps: zero findings, then 5 quantile steps over non-zero densities',
  };
  const MAX_VIEWS = 16;

  // ------------------------------------------------------------------ pure helpers
  function round1(x) { return Math.round(x * 10) / 10; }
  function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  function quantileSteps(values, n) {
    n = n || THRESHOLDS.steps;
    const nz = [];
    let zero = 0;
    for (const v of values) {
      if (v == null || Number.isNaN(v)) continue;
      if (v <= 0) zero++; else nz.push(v);
    }
    nz.sort((a, b) => a - b);
    const m = nz.length, breaks = [];
    if (m) for (let k = 1; k < n; k++) breaks.push(nz[Math.min(m - 1, Math.max(0, Math.ceil((k * m) / n) - 1))]);
    const of = (v) => {
      if (v == null || Number.isNaN(v)) return -1;
      if (v <= 0) return 0;
      let s = 1;
      for (const b of breaks) if (v > b) s++;
      return Math.min(s, n);
    };
    const steps = [{ step: 0, min: zero ? 0 : null, max: zero ? 0 : null, count: zero }];
    for (let s = 1; s <= n; s++) steps.push({ step: s, min: null, max: null, count: 0 });
    for (const v of nz) {
      const st = steps[of(v)];
      if (st.min === null || v < st.min) st.min = v;
      if (st.max === null || v > st.max) st.max = v;
      st.count++;
    }
    return { n, breaks, zero, count: m, steps, of };
  }

  function percentileRanks(values) {
    const sorted = Float64Array.from(values).sort();
    const out = new Float64Array(values.length);
    const n = sorted.length;
    for (let i = 0; i < values.length; i++) {
      // bisect_right: number of values <= v
      let lo = 0, hi = n;
      const v = values[i];
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (sorted[mid] <= v) lo = mid + 1; else hi = mid; }
      out[i] = n ? lo / n : 0;
    }
    return out;
  }

  function spreadLabel(groups, topShare, eligibleGroups) {
    const L = THRESHOLDS.local, S = THRESHOLDS.systemic;
    if (topShare >= L.topShareAtLeast || groups <= L.groupsAtMost) return 'local';
    if (eligibleGroups > 0 && groups >= eligibleGroups * S.groupShareAtLeast && topShare < S.topShareBelow) return 'systemic';
    return 'spread';
  }

  function scc(n, start, adj) {
    const index = new Int32Array(n).fill(-1), low = new Int32Array(n), comp = new Int32Array(n).fill(-1);
    const onStack = new Uint8Array(n), stack = new Int32Array(n), callV = new Int32Array(n), callI = new Int32Array(n);
    let sp = 0, idx = 0, nc = 0;
    for (let s = 0; s < n; s++) {
      if (index[s] !== -1) continue;
      let cp = 1;
      callV[0] = s; callI[0] = start[s];
      index[s] = low[s] = idx++; stack[sp++] = s; onStack[s] = 1;
      while (cp > 0) {
        const v = callV[cp - 1];
        if (callI[cp - 1] < start[v + 1]) {
          const w = adj[callI[cp - 1]++];
          if (index[w] === -1) {
            index[w] = low[w] = idx++; stack[sp++] = w; onStack[w] = 1;
            callV[cp] = w; callI[cp] = start[w]; cp++;
          } else if (onStack[w] && index[w] < low[v]) low[v] = index[w];
        } else {
          cp--;
          if (cp > 0) { const u = callV[cp - 1]; if (low[v] < low[u]) low[u] = low[v]; }
          if (low[v] === index[v]) {
            let w;
            do { w = stack[--sp]; onStack[w] = 0; comp[w] = nc; } while (w !== v);
            nc++;
          }
        }
      }
    }
    return { comp, count: nc };
  }

  function popcnt(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }

  /** CSR over n nodes from parallel key/value arrays, keeping only entries where keep(i); duplicates removed. */
  function csrUnique(n, key, val, keep) {
    const m = key.length, start = new Int32Array(n + 1);
    for (let i = 0; i < m; i++) if (keep(i)) start[key[i] + 1]++;
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    const raw = new Int32Array(start[n]), cur = start.slice(0, n);
    for (let i = 0; i < m; i++) if (keep(i)) raw[cur[key[i]]++] = val[i];
    const stamp = new Int32Array(n).fill(-1), outStart = new Int32Array(n + 1), out = new Int32Array(start[n]);
    let w = 0;
    for (let v = 0; v < n; v++) {
      outStart[v] = w;
      for (let j = start[v]; j < start[v + 1]; j++) { const u = raw[j]; if (stamp[u] !== v) { stamp[u] = v; out[w++] = u; } }
    }
    outStart[n] = w;
    return { start: outStart, adj: out.subarray(0, w) };
  }

  // ------------------------------------------------------------------ model
  function create(D) {
    const NF = D.files.path.length, NG = D.groups.length, UN = NG, K = NG + 1, NE = D.edges.from.length;
    const KINDS = D.kinds;
    const fPath = D.files.path;
    const fCode = Int32Array.from(D.files.code);
    const fTest = Uint8Array.from(D.files.test);
    const fGen = D.files.generated ? Uint8Array.from(D.files.generated) : new Uint8Array(NF);
    const fLang = Int32Array.from(D.files.lang);
    const fGroup = new Int32Array(NF);
    for (let f = 0; f < NF; f++) { const g = D.files.group[f]; fGroup[f] = g < 0 ? UN : g; }
    const fDir = new Array(NF);
    for (let f = 0; f < NF; f++) { const p = fPath[f], k = p.lastIndexOf('/'); fDir[f] = k < 0 ? '' : p.slice(0, k); }
    const eFrom = Int32Array.from(D.edges.from), eTo = Int32Array.from(D.edges.to), eKind = Uint8Array.from(D.edges.kind);
    const eLine = Int32Array.from(D.edges.line);

    const gStart = new Int32Array(K + 1);
    for (let f = 0; f < NF; f++) gStart[fGroup[f] + 1]++;
    for (let g = 0; g < K; g++) gStart[g + 1] += gStart[g];
    const gFiles = new Int32Array(NF);
    { const cur = gStart.slice(0, K); for (let f = 0; f < NF; f++) gFiles[cur[fGroup[f]]++] = f; }
    const groupFiles = (g) => gFiles.subarray(gStart[g], gStart[g + 1]);

    // ---- findings decode
    const F = D.findings || null;
    const NI = F ? F.items.file.length : 0;
    const iFile = F ? Int32Array.from(F.items.file) : new Int32Array(0);
    const iRule = F ? Int32Array.from(F.items.rule) : new Int32Array(0);
    const iSev = F ? Uint8Array.from(F.items.severity) : new Uint8Array(0);
    const iRs = F ? Uint8Array.from(F.items.ruleset) : new Uint8Array(0);
    const iLine = F ? Int32Array.from(F.items.line) : new Int32Array(0);
    const iEnd = F ? Int32Array.from(F.items.end || F.items.line) : new Int32Array(0);
    const iMsg = F ? Int32Array.from(F.items.message) : new Int32Array(0);
    const NR = F ? F.rules.rule.length : 0;
    const rBackend = F ? Int32Array.from(F.rules.backend) : new Int32Array(0);
    const rCat = F ? Int32Array.from(F.rules.category) : new Int32Array(0);
    const iBackend = new Int32Array(NI), iCat = new Int32Array(NI);
    for (let i = 0; i < NI; i++) { iBackend[i] = rBackend[iRule[i]]; iCat[i] = rCat[iRule[i]]; }
    const coverage = F ? Int32Array.from(F.coverage) : new Int32Array(NF);
    const runs = F ? F.runs : [];
    // items are sorted by file: CSR offsets
    const fiStart = new Int32Array(NF + 1);
    for (let i = 0; i < NI; i++) fiStart[iFile[i] + 1]++;
    for (let f = 0; f < NF; f++) fiStart[f + 1] += fiStart[f];
    const fiIdx = new Int32Array(NI);
    { const cur = fiStart.slice(0, NF); for (let i = 0; i < NI; i++) fiIdx[cur[iFile[i]]++] = i; }

    const backends = F ? F.backends : [], rulesets = F ? F.rulesets : [], categories = F ? F.categories : [];
    const meta = F ? {
      target: F.target, commit: F.commit, severities: SEV.slice(), weights: WEIGHTS.slice(),
      backends: backends.slice(), rulesets: rulesets.slice(), scoring: rulesets[F.scoring], categories: categories.slice(),
      discovery: F.discovery, unmatched: F.unmatched,
      runs: runs.map((r) => Object.assign({}, r, { backend: backends[r.backend], ruleset: rulesets[r.ruleset] })),
      rules: F.rules.rule.map((name, id) => ({ id, backend: backends[rBackend[id]], rule: name, category: categories[rCat[id]], url: F.rules.url[id] || '' })),
    } : null;

    function defaultFilter() {
      return {
        severities: SEV.slice(), backends: backends.slice(), categories: categories.slice(),
        rulesets: F ? [rulesets[F.scoring]] : [], hideTests: false, edgeKinds: KINDS.slice(),
      };
    }

    function normalise(filter) {
      const d = defaultFilter(), src = filter || {}, x = {};
      for (const k of Object.keys(d)) x[k] = src[k] != null ? src[k] : d[k];
      const pick = (list, names) => list.filter((n) => names.indexOf(n) >= 0);
      const n = {
        severities: pick(SEV, x.severities || []), backends: pick(backends, x.backends || []),
        categories: pick(categories, x.categories || []), rulesets: pick(rulesets, x.rulesets || []),
        hideTests: !!x.hideTests, edgeKinds: pick(KINDS, x.edgeKinds || []),
      };
      const mask = (list, names) => names.reduce((m, nm) => m | (1 << list.indexOf(nm)), 0);
      const sevMask = mask(SEV, n.severities), rsMask = mask(rulesets, n.rulesets), kindMask = mask(KINDS, n.edgeKinds);
      const bSel = new Uint8Array(backends.length), cSel = new Uint8Array(categories.length);
      for (const b of n.backends) bSel[backends.indexOf(b)] = 1;
      for (const c of n.categories) cSel[categories.indexOf(c)] = 1;
      let runMask = 0;
      runs.forEach((r, ri) => { if (r.status === 'ok' && bSel[r.backend] && (rsMask >> r.ruleset) & 1) runMask |= 1 << ri; });
      const key = JSON.stringify([n.severities, n.backends, n.categories, n.rulesets, n.hideTests, n.edgeKinds]);
      return { n, key, sevMask, rsMask, kindMask, bSel, cSel, runMask };
    }

    // ---- edge state: cached per (edgeKinds, hideTests)
    const edgeStates = new Map();
    function edgeState(kindMask, hideTests) {
      const key = kindMask + ':' + (hideTests ? 1 : 0);
      let es = edgeStates.get(key);
      if (es) return es;
      const ok = new Uint8Array(NE);
      for (let e = 0; e < NE; e++) {
        if (!((kindMask >> eKind[e]) & 1)) continue;
        if (hideTests && (fTest[eFrom[e]] || fTest[eTo[e]])) continue;
        ok[e] = 1;
      }
      const keep = (e) => ok[e] === 1 && eFrom[e] !== eTo[e];
      const fwd = csrUnique(NF, eFrom, eTo, keep), rev = csrUnique(NF, eTo, eFrom, keep);
      const direct = new Int32Array(NF);
      for (let f = 0; f < NF; f++) direct[f] = rev.start[f + 1] - rev.start[f];
      // group pairs, as in app.js aggregate()
      const pairs = new Map();
      for (let e = 0; e < NE; e++) {
        if (!ok[e]) continue;
        const a = fGroup[eFrom[e]], b = fGroup[eTo[e]];
        if (a === b) continue;
        const k = a * K + b;
        let p = pairs.get(k);
        if (!p) { p = { from: a, to: b, edges: [] }; pairs.set(k, p); }
        p.edges.push(e);
      }
      const gs = new Int32Array(NG + 1), gl = [];
      for (const p of pairs.values()) if (p.from < NG && p.to < NG) gs[p.from + 1]++;
      for (let g = 0; g < NG; g++) gs[g + 1] += gs[g];
      const ga = new Int32Array(gs[NG]), gc = gs.slice(0, NG);
      for (const p of pairs.values()) if (p.from < NG && p.to < NG) ga[gc[p.from]++] = p.to;
      const gscc = scc(NG, gs, ga), size = new Int32Array(gscc.count);
      for (let g = 0; g < NG; g++) size[gscc.comp[g]]++;
      const cyc = new Map();
      for (let g = 0; g < NG; g++) if (size[gscc.comp[g]] > 1) { const c = gscc.comp[g]; if (!cyc.has(c)) { cyc.set(c, []); gl.push(cyc.get(c)); } cyc.get(c).push(g); }
      const inCycle = (a, b) => a < NG && b < NG && gscc.comp[a] === gscc.comp[b] && size[gscc.comp[a]] > 1;
      es = { key, ok, fwd, rev, direct, pairs, cycles: gl, inCycle, transitive: null, cycleSize: null, ms: 0 };
      edgeStates.set(key, es);
      return es;
    }

    function transitive(es) {
      if (es.transitive) return es.transitive;
      const t0 = Date.now();
      const { comp, count: NC } = scc(NF, es.fwd.start, es.fwd.adj);
      const cStart = new Int32Array(NC + 1);
      for (let f = 0; f < NF; f++) cStart[comp[f] + 1]++;
      for (let c = 0; c < NC; c++) cStart[c + 1] += cStart[c];
      const cMem = new Int32Array(NF);
      { const cur = cStart.slice(0, NC); for (let f = 0; f < NF; f++) cMem[cur[comp[f]]++] = f; }
      // condensed predecessors (comps with an edge into c), deduplicated
      const pStart = new Int32Array(NC + 1), pList = [];
      const stamp = new Int32Array(NC).fill(-1);
      for (let c = 0; c < NC; c++) {
        pStart[c] = pList.length;
        for (let j = cStart[c]; j < cStart[c + 1]; j++) {
          const v = cMem[j];
          for (let k = es.rev.start[v]; k < es.rev.start[v + 1]; k++) {
            const d = comp[es.rev.adj[k]];
            if (d !== c && stamp[d] !== c) { stamp[d] = c; pList.push(d); }
          }
        }
      }
      pStart[NC] = pList.length;
      // rows only for comps that have predecessors or are predecessors
      const row = new Int32Array(NC).fill(-1);
      let rows = 0;
      for (let c = 0; c < NC; c++) if (pStart[c + 1] > pStart[c]) row[c] = rows++;
      for (const d of pList) if (row[d] < 0) row[d] = rows++;
      const W = (NF + 31) >>> 5, bits = new Int32Array(rows * W);
      // Tarjan numbers sinks first, so every predecessor d of c has d > c: descending order sees complete sets.
      for (let c = NC - 1; c >= 0; c--) {
        if (pStart[c + 1] === pStart[c]) continue;
        const base = row[c] * W;
        for (let j = pStart[c]; j < pStart[c + 1]; j++) {
          const d = pList[j], db = row[d] * W;
          for (let w = 0; w < W; w++) bits[base + w] |= bits[db + w];
          for (let k = cStart[d]; k < cStart[d + 1]; k++) { const m = cMem[k]; bits[base + (m >>> 5)] |= 1 << (m & 31); }
        }
      }
      const out = new Int32Array(NF), compCount = new Int32Array(NC);
      for (let c = 0; c < NC; c++) {
        let n = cStart[c + 1] - cStart[c] - 1;
        if (pStart[c + 1] > pStart[c]) { const base = row[c] * W; for (let w = 0; w < W; w++) n += popcnt(bits[base + w]); }
        compCount[c] = n;
      }
      const cycleSize = new Int32Array(NF);
      for (let f = 0; f < NF; f++) { out[f] = compCount[comp[f]]; cycleSize[f] = cStart[comp[f] + 1] - cStart[comp[f]]; }
      es.cycleSize = cycleSize;
      es.transitive = out;
      es.ms = Date.now() - t0;
      return out;
    }

    function coverageOf(f) {
      const out = [], c = coverage[f];
      runs.forEach((r, ri) => { if ((c >> ri) & 1) out.push({ run: ri, backend: backends[r.backend], ruleset: rulesets[r.ruleset], tool: r.tool, partial: !!r.partial }); });
      return out;
    }

    function sourceUrl(f, line) {
      if (!F || !F.target || !F.target.remote_url || !F.target.commit) return null;
      const base = F.target.remote_url.replace(/\.git$/, '').replace(/\/$/, '');
      return base + '/blob/' + F.target.commit + '/' + fPath[f].split('/').map(encodeURIComponent).join('/') + (line ? '#L' + line : '');
    }

    // ---- views
    const views = new Map();
    function view(filter) {
      const nf = normalise(filter);
      let V = views.get(nf.key);
      if (V) { views.delete(nf.key); views.set(nf.key, V); return V; }
      V = makeView(nf);
      views.set(nf.key, V);
      if (views.size > MAX_VIEWS) views.delete(views.keys().next().value);
      return V;
    }

    function makeView(nf) {
      const visible = new Uint8Array(NF);
      for (let f = 0; f < NF; f++) visible[f] = nf.n.hideTests && fTest[f] ? 0 : 1;
      const passes = new Uint8Array(NI);
      for (let i = 0; i < NI; i++) {
        passes[i] = visible[iFile[i]] && (nf.sevMask >> iSev[i]) & 1 && nf.bSel[iBackend[i]] && nf.cSel[iCat[i]] && (nf.rsMask >> iRs[i]) & 1 ? 1 : 0;
      }
      const analysedMask = (runMask) => {
        const a = new Uint8Array(NF);
        for (let f = 0; f < NF; f++) a[f] = visible[f] && (coverage[f] & runMask) !== 0 ? 1 : 0;
        return a;
      };
      const baseAnalysed = analysedMask(nf.runMask);
      const backendRunMask = (b) => runs.reduce((m, r, ri) => ((nf.runMask >> ri) & 1 && r.backend === b ? m | (1 << ri) : m), 0);

      function makeLayer(include, analysed) {
        const fileScore = new Float64Array(NF), fileCount = new Int32Array(NF), fileSev = new Int32Array(NF * 3);
        for (let i = 0; i < NI; i++) {
          if (!include(i)) continue;
          const f = iFile[i];
          fileScore[f] += WEIGHTS[iSev[i]];
          fileCount[f]++;
          fileSev[f * 3 + iSev[i]]++;
        }
        const fileDensity = new Float64Array(NF).fill(NaN);
        const dens = [];
        for (let f = 0; f < NF; f++) if (analysed[f]) { fileDensity[f] = (fileScore[f] * 1000) / Math.max(1, fCode[f]); dens.push(fileDensity[f]); }
        const fileSteps = quantileSteps(dens);
        const fileStep = new Int8Array(NF);
        for (let f = 0; f < NF; f++) fileStep[f] = !visible[f] ? -2 : !analysed[f] ? -1 : fileSteps.of(fileDensity[f]);

        function aggregate(files) {
          const s = { files: 0, analysedFiles: 0, notAnalysedFiles: 0, code: 0, analysedCode: 0, notAnalysedCode: 0, findings: 0, filesWithFindings: 0, counts: { error: 0, warning: 0, note: 0 }, score: 0, density: null, step: -2 };
          for (const f of files) {
            if (!visible[f]) continue;
            s.files++; s.code += fCode[f];
            if (!analysed[f]) { s.notAnalysedFiles++; s.notAnalysedCode += fCode[f]; continue; }
            s.analysedFiles++; s.analysedCode += fCode[f];
            if (fileCount[f]) {
              s.filesWithFindings++; s.findings += fileCount[f]; s.score += fileScore[f];
              s.counts.error += fileSev[f * 3]; s.counts.warning += fileSev[f * 3 + 1]; s.counts.note += fileSev[f * 3 + 2];
            }
          }
          if (s.analysedFiles) s.density = (s.score * 1000) / Math.max(1, s.analysedCode);
          return s;
        }
        const groups = [];
        for (let g = 0; g < K; g++) groups.push(aggregate(groupFiles(g)));
        const groupSteps = quantileSteps(groups.map((s) => (s.density == null ? NaN : s.density)));
        const groupStep = new Int8Array(K);
        groups.forEach((s, g) => { s.step = groupStep[g] = s.files === 0 ? -2 : s.density == null ? -1 : groupSteps.of(s.density); });
        const stepOf = (d, which) => (d == null ? -1 : (which === 'group' ? groupSteps : fileSteps).of(d));
        const withStep = (s) => { s.step = s.files === 0 ? -2 : s.density == null ? -1 : fileSteps.of(s.density); return s; };
        const dirs = new Map();
        function dir(g, prefix) {
          const k = g + '\0' + prefix;
          let s = dirs.get(k);
          if (s) return s;
          const p = prefix ? prefix + '/' : '';
          const list = [];
          for (const f of groupFiles(g)) if (!prefix || fDir[f] === prefix || fDir[f].startsWith(p)) list.push(f);
          s = withStep(aggregate(list));
          dirs.set(k, s);
          return s;
        }
        return {
          fileScore, fileCount, fileSev, fileDensity, fileStep, fileSteps, groups, groupStep, groupSteps, analysed,
          stepOf, aggregate: (files) => withStep(aggregate(files)), dir,
        };
      }

      const heat = makeLayer((i) => passes[i] === 1, baseAnalysed);
      const memo = new Map();
      const once = (k, fn) => { if (!memo.has(k)) memo.set(k, fn()); return memo.get(k); };
      const es = edgeState(nf.kindMask, nf.n.hideTests);

      function file(f) {
        return {
          file: f, path: fPath[f], group: fGroup[f], test: !!fTest[f], visible: !!visible[f], analysed: !!heat.analysed[f],
          coveredBy: coverageOf(f), findings: heat.fileCount[f],
          counts: { error: heat.fileSev[f * 3], warning: heat.fileSev[f * 3 + 1], note: heat.fileSev[f * 3 + 2] },
          score: heat.fileScore[f], density: heat.analysed[f] ? heat.fileDensity[f] : null, step: heat.fileStep[f],
        };
      }

      function fileFindings(f, opts) {
        if (!F) return [];
        const all = !!(opts && opts.all);
        const byKey = new Map();
        for (let j = fiStart[f]; j < fiStart[f + 1]; j++) {
          const i = fiIdx[j];
          if (!all && !passes[i]) continue;
          const k = iRule[i] * 64 + iRs[i];
          let e = byKey.get(k);
          if (!e) {
            const r = iRule[i];
            e = { rule: r, name: F.rules.rule[r], backend: backends[rBackend[r]], category: categories[rCat[r]], url: F.rules.url[r] || '', ruleset: rulesets[iRs[i]], severity: SEV[iSev[i]], sev: iSev[i], count: 0, score: 0, lines: [], items: [] };
            byKey.set(k, e);
          }
          e.count++; e.score += WEIGHTS[iSev[i]];
          if (iSev[i] < e.sev) { e.sev = iSev[i]; e.severity = SEV[iSev[i]]; }
          e.lines.push(iLine[i]);
          e.items.push({ line: iLine[i], end: iEnd[i], severity: SEV[iSev[i]], message: F.messages[iMsg[i]] });
        }
        const out = [...byKey.values()];
        for (const e of out) delete e.sev;
        return out.sort((a, b) => b.score - a.score || a.lines[0] - b.lines[0] || cmpStr(a.name, b.name));
      }

      function hotFiles(opts) {
        const o = opts || {}, by = o.by || 'score', limit = o.limit || 20, tests = o.tests == null ? false : o.tests, gen = !!o.generated;
        const minCode = o.minCode != null ? o.minCode : by === 'density' ? THRESHOLDS.densityMinCode : 0;
        const rows = [];
        for (let f = 0; f < NF; f++) {
          if (!heat.analysed[f] || !heat.fileCount[f] || fCode[f] < minCode) continue;
          if (tests === 'only' ? !fTest[f] : !tests && fTest[f]) continue;
          if (!gen && fGen[f]) continue;
          rows.push({ file: f, path: fPath[f], group: fGroup[f], findings: heat.fileCount[f], score: heat.fileScore[f], density: heat.fileDensity[f], code: fCode[f] });
        }
        const key = by === 'density' ? 'density' : 'score', other = key === 'density' ? 'score' : 'density';
        rows.sort((a, b) => b[key] - a[key] || b[other] - a[other] || cmpStr(a.path, b.path));
        return rows.slice(0, limit);
      }

      function hotGroups(opts) {
        const o = opts || {}, by = o.by === 'score' ? 'score' : 'density', limit = o.limit || 20, minCode = o.minCode || 0;
        const rows = [];
        heat.groups.forEach((s, g) => { if (s.density != null && s.analysedCode >= minCode) rows.push(Object.assign({ group: g, unassigned: g === UN }, s)); });
        const other = by === 'density' ? 'score' : 'density';
        rows.sort((a, b) => b[by] - a[by] || b[other] - a[other] || a.group - b.group);
        return rows.slice(0, limit);
      }

      function summary() {
        return once('summary', () => {
          const all = heat.aggregate(Array.from({ length: NF }, (_, f) => f));
          const byLang = new Map();
          for (let f = 0; f < NF; f++) {
            if (!visible[f] || heat.analysed[f]) continue;
            const l = D.langs[fLang[f]];
            const e = byLang.get(l) || { lang: l, files: 0, code: 0 };
            e.files++; e.code += fCode[f]; byLang.set(l, e);
          }
          return {
            findings: all.findings, score: all.score, files: all.files, analysedFiles: all.analysedFiles, code: all.code,
            analysedCode: all.analysedCode, density: all.density,
            notAnalysed: { files: all.notAnalysedFiles, code: all.notAnalysedCode, byLang: [...byLang.values()].sort((a, b) => b.files - a.files || cmpStr(a.lang, b.lang)) },
          };
        });
      }

      function dependents() {
        const t = transitive(es);
        return { direct: es.direct, transitive: t, cycleSize: es.cycleSize, ms: es.ms };
      }

      function dependentsOf(sel, depth) {
        const maxD = depth == null ? Infinity : depth;
        const dist = new Int32Array(NF).fill(-1);
        const queue = new Int32Array(NF);
        let qh = 0, qt = 0;
        const own = new Uint8Array(NF);
        if (sel && sel.file != null) { own[sel.file] = 1; if (visible[sel.file]) { dist[sel.file] = 0; queue[qt++] = sel.file; } }
        else if (sel && sel.group != null) for (const f of groupFiles(sel.group)) { own[f] = 1; if (visible[f]) { dist[f] = 0; queue[qt++] = f; } }
        else if (sel && sel.files) for (const f of sel.files) { if (own[f]) continue; own[f] = 1; if (visible[f]) { dist[f] = 0; queue[qt++] = f; } }
        const seeds = qt;
        while (qh < qt) {
          const v = queue[qh++];
          if (dist[v] >= maxD) continue;
          for (let k = es.rev.start[v]; k < es.rev.start[v + 1]; k++) {
            const u = es.rev.adj[k];
            if (dist[u] === -1) { dist[u] = dist[v] + 1; queue[qt++] = u; }
          }
        }
        const list = [];
        for (let j = seeds; j < qt; j++) if (!own[queue[j]]) list.push(queue[j]);
        list.sort((a, b) => dist[a] - dist[b] || a - b);
        const files = Int32Array.from(list), d = Int32Array.from(list.map((f) => dist[f]));
        const perGroup = new Int32Array(K);
        for (const f of list) perGroup[fGroup[f]]++;
        const groups = [];
        for (let g = 0; g < K; g++) if (perGroup[g]) {
          let vis = 0;
          for (const f of groupFiles(g)) if (visible[f]) vis++;
          groups.push({ group: g, affected: perGroup[g], files: vis, share: vis ? perGroup[g] / vis : 0 });
        }
        groups.sort((a, b) => b.affected - a.affected || a.group - b.group);
        return { seeds, depth: maxD, total: list.length, files, dist: d, groupsAffected: groups.length, groups };
      }

      function risk(opts) {
        const gen = !!(opts && opts.generated);
        const rows = once(gen ? 'risk:generated' : 'risk', () => {
          const t = transitive(es);
          const cand = [];
          for (let f = 0; f < NF; f++) if (visible[f] && !fTest[f] && (gen || !fGen[f]) && heat.analysed[f] && heat.fileScore[f] > 0) cand.push(f);
          const pS = percentileRanks(cand.map((f) => heat.fileScore[f]));
          const pDir = percentileRanks(cand.map((f) => es.direct[f]));
          const pTr = percentileRanks(cand.map((f) => t[f]));
          const out = cand.map((f, j) => {
            const pD = (pDir[j] + pTr[j]) / 2;
            return {
              file: f, path: fPath[f], group: fGroup[f], score: heat.fileScore[f], findings: heat.fileCount[f],
              counts: { error: heat.fileSev[f * 3], warning: heat.fileSev[f * 3 + 1], note: heat.fileSev[f * 3 + 2] },
              direct: es.direct[f], transitive: t[f], cycleSize: es.cycleSize[f], pScore: pS[j], pDirect: pDir[j], pTransitive: pTr[j],
              pDependents: pD, risk: round1(100 * Math.sqrt(pS[j] * pD)),
            };
          });
          return out.sort((a, b) => b.risk - a.risk || b.score - a.score || b.transitive - a.transitive || cmpStr(a.path, b.path));
        });
        return opts && opts.limit ? rows.slice(0, opts.limit) : rows;
      }

      // eligible groups per backend (rule spread) and for "any selected run" (categories)
      function eligibleGroups(analysed) {
        const seen = new Uint8Array(NG);
        let n = 0;
        for (let f = 0; f < NF; f++) { const g = fGroup[f]; if (g < NG && analysed[f] && !seen[g]) { seen[g] = 1; n++; } }
        return n;
      }
      const backendAnalysed = (b) => once('ba:' + b, () => analysedMask(backendRunMask(b)));

      function spreadOf(kind, id, include, analysed, extra) {
        const per = new Int32Array(K), files = new Set();
        let count = 0, score = 0;
        for (let i = 0; i < NI; i++) {
          if (!include(i)) continue;
          count++; score += WEIGHTS[iSev[i]]; per[fGroup[iFile[i]]]++; files.add(iFile[i]);
        }
        let groups = 0, top = -1;
        for (let g = 0; g < NG; g++) if (per[g]) { groups++; if (top < 0 || per[g] > per[top]) top = g; }
        const topCount = top < 0 ? 0 : per[top], topShare = count ? topCount / count : 0, eligible = eligibleGroups(analysed);
        return Object.assign({ kind, id, key: (kind === 'rule' ? 'r:' : 'c:') + id }, extra, {
          count, score, files: files.size, groups, eligibleGroups: eligible, topGroup: top, topCount, topShare,
          unassigned: per[UN], label: spreadLabel(groups, topShare, eligible),
        });
      }

      function ruleSpread() {
        return once('spread', () => {
          const ruleSeen = new Uint8Array(NR), catSeen = new Uint8Array(categories.length);
          for (let i = 0; i < NI; i++) if (passes[i]) { ruleSeen[iRule[i]] = 1; catSeen[iCat[i]] = 1; }
          const rules = [], cats = [];
          for (let r = 0; r < NR; r++) if (ruleSeen[r]) rules.push(ruleSpreadRow(r));
          for (let c = 0; c < categories.length; c++) if (catSeen[c]) cats.push(catSpreadRow(c));
          const order = (a, b) => b.score - a.score || b.count - a.count || cmpStr(a.name, b.name);
          return { rules: rules.sort(order), categories: cats.sort(order) };
        });
      }
      function ruleSpreadRow(r) {
        return once('sr:' + r, () => spreadOf('rule', r, (i) => passes[i] === 1 && iRule[i] === r, backendAnalysed(rBackend[r]),
          { name: F.rules.rule[r], backend: backends[rBackend[r]], category: categories[rCat[r]], url: F.rules.url[r] || '' }));
      }
      function catSpreadRow(c) {
        return once('sc:' + c, () => {
          let nRules = 0;
          for (let r = 0; r < NR; r++) if (rCat[r] === c) nRules++;
          return spreadOf('category', c, (i) => passes[i] === 1 && iCat[i] === c, baseAnalysed, { name: categories[c], category: categories[c], rules: nRules });
        });
      }

      function ruleLayer(sel) {
        let kind, id;
        if (typeof sel === 'string') { kind = sel[0] === 'r' ? 'rule' : 'category'; id = +sel.slice(2); }
        else if (sel && sel.rule != null) { kind = 'rule'; id = sel.rule; }
        else { kind = 'category'; id = sel ? sel.category : -1; }
        return once('rl:' + kind + ':' + id, () => {
          const isRule = kind === 'rule';
          const include = isRule ? (i) => passes[i] === 1 && iRule[i] === id : (i) => passes[i] === 1 && iCat[i] === id;
          const layer = makeLayer(include, isRule ? backendAnalysed(rBackend[id]) : baseAnalysed);
          const groups = [];
          layer.groups.forEach((s, g) => { if (s.findings) groups.push({ group: g, count: s.findings, score: s.score, files: s.filesWithFindings, density: s.density }); });
          groups.sort((a, b) => b.count - a.count || b.score - a.score || a.group - b.group);
          const files = [];
          for (let f = 0; f < NF; f++) if (layer.fileCount[f]) files.push({ file: f, path: fPath[f], group: fGroup[f], count: layer.fileCount[f], score: layer.fileScore[f], density: layer.analysed[f] ? layer.fileDensity[f] : null });
          files.sort((a, b) => b.count - a.count || b.score - a.score || cmpStr(a.path, b.path));
          layer.detail = { spread: isRule ? ruleSpreadRow(id) : catSpreadRow(id), groups, files };
          return layer;
        });
      }

      function boundaries() {
        return once('boundaries', () => {
          const dens = [];
          for (let g = 0; g < NG; g++) if (heat.groups[g].density != null) dens.push(heat.groups[g].density);
          dens.sort((a, b) => b - a);
          const topN = Math.ceil(dens.length * THRESHOLDS.flag.topQuarter);
          const threshold = topN ? dens[topN - 1] : Infinity;
          const flagged = [], flaggedKeys = new Set();
          for (const p of es.pairs.values()) {
            if (p.from >= NG || p.to >= NG) continue;
            const dF = heat.groups[p.from].density, dT = heat.groups[p.to].density;
            if (dF == null || dT == null || !(dT > 0) || dT < threshold || dT < THRESHOLDS.flag.ratioAtLeast * dF) continue;
            const hot = new Set();
            for (const e of p.edges) if (heat.fileScore[eTo[e]] > 0 && heat.analysed[eTo[e]]) hot.add(eTo[e]);
            flagged.push({ from: p.from, to: p.to, edges: p.edges.length, fromDensity: dF, toDensity: dT, ratio: dF > 0 ? dT / dF : Infinity, inCycle: es.inCycle(p.from, p.to), hotTargets: hot.size });
            flaggedKeys.add(p.from + '>' + p.to);
          }
          flagged.sort((a, b) => b.edges - a.edges || b.toDensity - a.toDensity || a.from - b.from || a.to - b.to);
          const cycles = es.cycles.map((gs) => {
            const inSet = new Set(gs);
            const s = heat.aggregate((function* () { for (const g of gs) yield* groupFiles(g); })());
            const pairs = [];
            for (const p of es.pairs.values()) if (inSet.has(p.from) && inSet.has(p.to)) pairs.push({ from: p.from, to: p.to, edges: p.edges.length });
            pairs.sort((a, b) => b.edges - a.edges || a.from - b.from || a.to - b.to);
            return { groups: gs.slice().sort((a, b) => heat.groups[b].score - heat.groups[a].score || a - b), score: s.score, findings: s.findings, density: s.density, pairs };
          }).sort((a, b) => b.score - a.score || b.groups.length - a.groups.length || a.groups[0] - b.groups[0]);
          const mutual = [];
          for (const p of es.pairs.values()) {
            if (p.from >= NG || p.to >= NG || p.from > p.to) continue;
            const q = es.pairs.get(p.to * K + p.from);
            if (!q) continue;
            const a = heat.groups[p.from], c = heat.groups[p.to];
            mutual.push({ a: p.from, b: p.to, edgesAB: p.edges.length, edgesBA: q.edges.length, back: Math.min(p.edges.length, q.edges.length), score: a.score + c.score, findings: a.findings + c.findings });
          }
          mutual.sort((x, y) => y.score - x.score || y.back - x.back || x.a - y.a || x.b - y.b);
          return { threshold, topGroups: topN, flagged, flaggedKeys, cycles, mutual };
        });
      }

      function boundaryEvidence(from, to) {
        return once('ev:' + from + '>' + to, () => {
          const p = es.pairs.get(from * K + to);
          if (!p) return { edges: 0, targets: [], hotCount: 0 };
          const byTarget = new Map();
          for (const e of p.edges) {
            const t = eTo[e];
            let r = byTarget.get(t);
            if (!r) { r = { file: t, path: fPath[t], score: heat.fileScore[t], findings: heat.fileCount[t], density: heat.analysed[t] ? heat.fileDensity[t] : null, analysed: !!heat.analysed[t], edges: 0, importerCount: 0, importers: [], seen: new Set() }; byTarget.set(t, r); }
            r.edges++;
            const s = eFrom[e];
            if (!r.seen.has(s)) { r.seen.add(s); r.importers.push({ file: s, line: eLine[e], kind: KINDS[eKind[e]] }); }
          }
          const targets = [...byTarget.values()];
          for (const r of targets) { r.importerCount = r.importers.length; r.importers.sort((a, b) => a.file - b.file); delete r.seen; }
          targets.sort((a, b) => b.score - a.score || b.importerCount - a.importerCount || cmpStr(a.path, b.path));
          return { edges: p.edges.length, targets, hotCount: targets.filter((r) => r.score > 0).length };
        });
      }

      return {
        filter: nf.n, key: nf.key, heat, file, fileFindings, hotFiles, hotGroups, summary, dependents, dependentsOf,
        risk, ruleSpread, ruleLayer, boundaries, boundaryEvidence,
      };
    }

    return {
      hasFindings: !!F, NF, NG, UN, meta, defaultFilter, view, sourceUrl, coverage: coverageOf,
      THRESHOLDS, FORMULAS,
    };
  }

  return { create, quantileSteps, percentileRanks, spreadLabel, scc, THRESHOLDS, FORMULAS, SEVERITIES: SEV, WEIGHTS };
});

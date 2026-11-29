/* depgraph architecture lens. Plain browser JS, loaded after lenses.js and before app.js.
 * Presents the `arch` block of the viewer data (src/arch/: repo-declared rules, layer 1 graph, history and class-level
 * metrics, the "Fix first" ranking); it computes nothing beyond colour steps and lookups.
 * window.DepgraphArch.create(ctx) returns a controller with the lens hooks lenses.js delegates to while the
 * Architecture lens ("Fix first") is active (paint, legendHTML, defaultPanel, onSelect, customFocus, tooltipHTML, act),
 * sectionHTML(target), the architecture section of file, group and folder panels in every lens, and bannerHTML(target),
 * the "← Fix first · n of N" header of a panel reached from the Fix-first list (target {file}, {group} or {edge: [a, b]};
 * '' unless it belongs to the item being traced; when it returns a banner, sectionHTML leaves out what the banner says).
 * goFix(i) shows item i on the graph; ctx.setLens('arch') when present. activeFix() is the traced item (1-based, null when
 * no banner is on screen) and openFix(n) opens item n: the hash parameter fix=<n>.
 * "Colour by" in the legend picks the ramp (Fix first priority, Hotspot, Churn, Rule breaks); `metric` is the pick and
 * setMetric(id) restores it from the hash. With Churn, "Where does the code change most?" replaces the Fix-first list and
 * churn leads the module, file and folder panels (app.js sections() then puts this section first).
 * Without a findings layer, standalone(ctx) wraps it in a two-lens switch (Structure, Architecture) with the same
 * hook interface app.js expects from lenses.js. */
(function () {
  'use strict';

  const RAMP = ['#2a2f36', '#4b3f86', '#8a4aa0', '#c4569a', '#ee7a7e', '#f8cf96'];
  const RAMP_LINE = ['#4c545e', '#7466c0', '#b170c8', '#e483bf', '#f9a4a6', '#fde6c4'];
  const VIOL = '#ff5d8f';   // rule violations (edges, badges)
  const CUT = '#e8833a';    // cheapest cut of a mutual dependency: the cycle colour
  const AGENT = '#c39be8';  // arch-agent findings (rules + LLM review)
  const KIND = { hotspot: 'Hotspot', boundary: 'Rule', cycle: 'Cycle', coupling: 'Coupling', drift: 'Drift', agent: 'Agent' };

  const STYLE = [
    ...RAMP.map((c, s) => ({ selector: 'node.q' + s, style: { 'background-color': c, 'border-color': RAMP_LINE[s], 'border-style': 'solid', 'border-width': 1.5 } })),
    { selector: 'node.qq', style: { 'background-color': '#1b1f25', 'border-color': '#3a424c', 'border-style': 'solid', color: '#8a939e' } },
    { selector: 'edge.alq', style: { 'line-color': '#4a535f', 'target-arrow-color': '#4a535f', opacity: 0.25 } },
    { selector: 'edge.aviol', style: { 'line-color': VIOL, 'target-arrow-color': VIOL, opacity: 0.9, 'z-index': 6 } },
    { selector: 'edge.acut', style: { 'line-color': CUT, 'target-arrow-color': CUT, 'line-style': 'dashed', opacity: 0.95, 'z-index': 7 } },
    { selector: 'edge.minor.afixe', style: { display: 'element' } },
    { selector: 'edge.aviol.faded, edge.acut.faded', style: { opacity: 0.08 } },
    { selector: 'node:selected', style: { 'border-color': '#ffffff', 'border-width': 3, 'border-style': 'solid', 'z-index': 15 } },
    { selector: 'node.frame:selected', style: { 'border-width': 2, 'border-color': '#5b9cf0', 'z-index': 0 } },
    { selector: 'node.hover', style: { 'border-color': '#ffffff', 'border-width': 3, opacity: 1, 'text-opacity': 1, 'z-index': 20 } },
    // a file selected in this lens: its links inside the module, quietly; links that leave the module are not drawn
    { selector: 'edge.aown', style: { 'line-color': '#8fb8ef', 'target-arrow-color': '#8fb8ef', opacity: 0.45, 'z-index': 4 } },
    { selector: 'edge.aoff', style: { display: 'none' } },
    // the trace (Fix first item on the graph). The file: a halo of at least HALO_PX on screen (data halo, kept up to
    // date on zoom) and its label. The edge of a rule or cycle item: solid, at least EDGE_PX wide on screen (data aw),
    // with an arrowhead, drawn even below the edge-weight threshold.
    { selector: 'node.afocus', style: { 'underlay-color': '#ffd479', 'underlay-opacity': 0.42, 'underlay-padding': 'data(halo)', 'underlay-shape': 'ellipse', 'border-color': '#ffd479', 'border-width': 3, 'border-style': 'solid', opacity: 1, 'text-opacity': 1, 'font-weight': 'bold', 'z-index': 18 } },
    { selector: 'edge.atrace', style: { display: 'element', width: 'data(aw)', 'line-style': 'solid', opacity: 1, 'arrow-scale': 1.5, 'target-arrow-shape': 'triangle', 'z-index': 12 } },
    // modules a trace lights on the module map (coupling across modules, drift): halo and opacity by share (data aop);
    // the rest of the map steps back
    { selector: 'node.alit', style: { opacity: 'data(aop)', 'text-opacity': 1, 'underlay-color': '#ffd479', 'underlay-opacity': 0.3, 'underlay-padding': 'data(halo)', 'underlay-shape': 'ellipse', 'border-color': '#ffd479', 'border-width': 3, 'border-style': 'solid', 'z-index': 16 } },
    { selector: 'node.adim', style: { opacity: 0.16, 'text-opacity': 0.3 } },
    { selector: 'edge.adim', style: { opacity: 0.04 } },
    { selector: 'edge.acouple', style: { 'curve-style': 'straight', width: 'data(aw)', 'line-color': '#7cc0ff', 'line-style': 'dashed', 'line-dash-pattern': [9, 6], 'target-arrow-shape': 'none', opacity: 1, 'z-index': 14,
      label: 'changes together', 'font-size': 'data(fs)', color: '#cfe6ff', 'text-rotation': 'none', 'text-background-color': '#0f1318', 'text-background-opacity': 0.85, 'text-background-padding': 3, 'min-zoomed-font-size': 0 } },
  ];

  const METRICS = [
    { id: 'fix', name: 'Fix first priority', q: 'The highest priority of the Fix-first items behind a node, from 0 to 1' },
    { id: 'hot', name: 'Hotspot', q: 'How often a file changes and how complex it is: percentile of changes × percentile of complexity' },
    { id: 'churn', name: 'Churn', q: 'Changed lines (added + deleted) in the git history window; a moved file counts only its edited lines, the lines a new file is created with count at a reduced weight. Files and folders: churn score (folders sum their files); modules: churn score per 100 lines of code (a module under 2,000 lines is measured as 2,000). Generated code left out' },
    { id: 'viol', name: 'Rule breaks', q: 'Imports that break one of the repository’s own architecture rules, counted at the importing file' },
  ];

  function create(ctx) {
    const { D, cy, esc, fmt, short, plural, G, NG, fPath, fBase, fDir, fGroup, fTest, groupFiles, S } = ctx;
    const fGen = ctx.fGen || [];
    const A = D.arch;
    const F = A.files;
    const H = A.history;
    const NF = fPath.length;
    // kind: the kind chip filtering the list (null = all); active: the Fix-first item the user is tracing, whose banner
    // (bannerHTML) tops the panels that belong to it; listScroll: where the list was, to return to it;
    // churnLimit, churnGroupLimit, churnHereLimit: rows shown in the Churn panels
    const st = { metric: 'fix', fixLimit: 5, groupLimit: 5, kind: null, active: null, listScroll: 0, startView: null, clOpened: false, churnLimit: 5, churnGroupLimit: 5, churnHereLimit: 5 };
    const NO_HISTORY = 'No git history in this build (not a git checkout, or --history-months 0): churn and hotspots are off';
    const needsHistory = (id) => (id === 'churn' || id === 'hot') && !H;
    const r2 = (x) => (x == null ? '–' : (Math.round(x * 100) / 100).toFixed(2));
    const pct = (x) => Math.round(x * 100) + '%';
    const href = (f, line, end) => A.sourceBase ? A.sourceBase + fPath[f].split('/').map(encodeURIComponent).join('/') + (line ? '#L' + line + (end > line ? '-L' + end : '') : '')
      : (D.repo && D.repo.root ? 'vscode://file' + encodeURI(D.repo.root.replace(/\/$/, '') + '/' + fPath[f]) + ':' + (line || 1) : null);
    const gname = (g) => (g >= 0 && g < NG ? G[g].name : 'unassigned');
    // a panel title; the item's type, when it has one, starts the muted line below it ("module · …")
    const head = (type, title, sub) => { const s = [type ? esc(type) : '', sub].filter(Boolean).join(' · '); return `<div class="lhead"><h1>${title}</h1>${s ? `<div class="sub">${s}</div>` : ''}</div>`; };
    const colHead = (val, aux, name) => `<div class="hhead" aria-hidden="true"><span class="nm">${name || ''}</span><span class="val">${val || ''}</span><span class="aux">${aux || ''}</span></div>`;

    // ------------------------------------------------------------ indexes
    // best Fix-first score per file (as the item's file or one of its code locations) and per group
    const fileFix = new Float64Array(NF), groupFix = new Float64Array(NG + 1);
    A.fixFirst.forEach((it) => {
      const touch = (f) => { if (f != null && f >= 0 && f < NF) { fileFix[f] = Math.max(fileFix[f], it.score); const g = fGroup[f]; groupFix[g] = Math.max(groupFix[g], it.score); } };
      touch(it.file);
      for (const v of it.at) touch(v.from);
      if (it.pair) for (const g of it.pair) groupFix[g] = Math.max(groupFix[g], it.score);
    });
    // rule violations per group pair (graph groups, not the rule's modules), for edges and edge panels
    const K = NG + 1;
    const gpViol = new Map();
    const groupViolOut = new Float64Array(K), groupViolIn = new Float64Array(K);
    A.rules.forEach((r, ri) => r.pairs.forEach((p) => p.violations.forEach((v) => {
      const a = fGroup[v.from], b = fGroup[v.to];
      groupViolOut[a]++; groupViolIn[b]++;
      if (a === b) return;
      const k = a * K + b;
      let x = gpViol.get(k);
      if (!x) gpViol.set(k, (x = []));
      x.push({ rule: ri, from: v.from, to: v.to, line: v.line, pair: p.from + ' → ' + p.to });
    })));
    // group pairs behind Fix-first items: shown in the Fix first colouring even below the edge-weight threshold
    const fixPairs = new Map();
    A.fixFirst.forEach((it) => { if (it.pair && (it.kind === 'boundary' || it.kind === 'cycle' || it.kind === 'agent')) { const k = it.pair[0] * (NG + 1) + it.pair[1]; if (!fixPairs.has(k)) fixPairs.set(k, it.kind); } });
    // arch-agent findings indexed by file and by group for node panels and tooltips
    const agentFindings = (A.agent && A.agent.findings) || [];
    const agentByFile = new Map(), agentByGroup = new Map(), agentFixIdx = new Map();
    A.fixFirst.forEach((it, i) => {
      if (it.kind === 'agent' && it.agent && !agentFixIdx.has(it.agent.id)) agentFixIdx.set(it.agent.id, i);
      // an arch-agent finding merged into an item on the same line leads to that item
      for (const a of it.also || []) if (a.agentId && !agentFixIdx.has(a.agentId)) agentFixIdx.set(a.agentId, i);
    });
    agentFindings.forEach((af) => {
      const fs = new Set();
      if (af.file != null) fs.add(af.file);
      for (const v of af.at) { fs.add(v.from); if (v.to != null) fs.add(v.to); }
      for (const f of fs) { let l = agentByFile.get(f); if (!l) agentByFile.set(f, (l = [])); l.push(af); }
      const gs = new Set();
      if (af.group != null && af.group < NG) gs.add(af.group);
      if (af.pair) for (const g of af.pair) if (g < NG) gs.add(g);
      for (const f of fs) { const g = fGroup[f]; if (g < NG) gs.add(g); }
      for (const g of gs) { let l = agentByGroup.get(g); if (!l) agentByGroup.set(g, (l = [])); l.push(af); }
    });
    const cutOf = new Map();
    A.mutual.forEach((m, i) => cutOf.set(m.cutFrom * K + m.cutTo, i));
    const godOf = new Map();
    for (const g of A.godClasses) if (!godOf.has(g.file)) godOf.set(g.file, g);
    const coupledOf = new Map();
    A.coupling.forEach((c, i) => { for (const f of [c.a, c.b]) { let l = coupledOf.get(f); if (!l) coupledOf.set(f, (l = [])); l.push(i); } });
    const hotRank = [];
    for (let f = 0; f < NF; f++) if (F.hotspot[f] > 0) hotRank.push(f);
    hotRank.sort((a, b) => F.hotspot[b] - F.hotspot[a] || F.revisions[b] - F.revisions[a] || a - b);
    const groupHot = new Float64Array(K), groupHub = new Float64Array(K);
    for (let f = 0; f < NF; f++) { const g = fGroup[f]; if (F.hotspot[f] > groupHot[g]) groupHot[g] = F.hotspot[f]; }
    A.groups.forEach((g, i) => (groupHub[i] = g.hub));
    // churn: changed lines in the window per production code file (generated code left out), summed per module;
    // the added / deleted split and the monthly series (A.history.buckets) exist only in newer viewer data
    const CH = F.churn || [], REV = F.revisions || [];
    // churn score (newer data): churn with the lines a file was created with in the window weighted by
    // H.newFileWeight, so a new file does not outrank the files that keep changing; raw churn in older data
    const CHS = F.churnScore || CH, NEW = F.created || [];
    const WEIGHT = H && F.churnScore && H.newFileWeight != null ? H.newFileWeight : null;
    const SPLIT = !!(H && F.added && F.deleted);
    const NB = H && H.buckets ? H.buckets.length : 0;
    const SER = NB && F.churnSeries ? F.churnSeries : null;
    const churnOK = (f) => !!F.prod[f] && !fGen[f];
    const groupChurn = new Float64Array(K), groupAdded = new Float64Array(K), groupDeleted = new Float64Array(K), groupChanged = new Float64Array(K);
    const groupScore = new Float64Array(K), groupLoc = new Float64Array(K), groupRate = new Float64Array(K);
    const groupSeries = SER ? Array.from({ length: K }, () => new Float64Array(NB)) : null;
    const churnRank = [];
    for (let f = 0; f < NF; f++) {
      if (!churnOK(f)) continue;
      const g = fGroup[f];
      groupLoc[g] += ctx.fCode ? ctx.fCode[f] || 0 : 0;
      if (!(CH[f] > 0)) continue;
      churnRank.push(f);
      groupChurn[g] += CH[f]; groupScore[g] += CHS[f] || 0; groupChanged[g]++;
      if (SPLIT) { groupAdded[g] += F.added[f]; groupDeleted[g] += F.deleted[f]; }
      const s = SER && SER[f];
      if (s) for (let i = 0; i < NB; i++) groupSeries[g][i] += s[i] || 0;
    }
    // modules are compared by churn score per 100 lines of code: the plain sum mostly ranks them by size. A module
    // under RATE_FLOOR lines is measured as RATE_FLOOR lines, so a tiny module does not lead by a handful of edits.
    const RATE_FLOOR = 2000;
    for (let g = 0; g < K; g++) groupRate[g] = groupLoc[g] > 0 ? Math.round((1000 * groupScore[g]) / Math.max(groupLoc[g], RATE_FLOOR)) / 10 : 0;
    churnRank.sort((a, b) => CHS[b] - CHS[a] || CH[b] - CH[a] || REV[b] - REV[a] || a - b);
    const churnGroups = [];
    for (let g = 0; g < NG; g++) if (groupChurn[g] > 0) churnGroups.push(g);
    churnGroups.sort((a, b) => groupRate[b] - groupRate[a] || groupScore[b] - groupScore[a] || a - b);
    const rate = (x) => (x >= 100 ? fmt(Math.round(x)) : (Math.round(x * 10) / 10).toFixed(1));
    const churnRankOf = new Map(churnRank.map((f, i) => [f, i]));

    // ------------------------------------------------------------ colour steps (5 quantile steps over non-zero values)
    function steps(values) {
      const nz = values.filter((v) => v > 0).sort((a, b) => a - b);
      const cuts = [1, 2, 3, 4].map((q) => (nz.length ? nz[Math.min(nz.length - 1, Math.ceil((q * nz.length) / 5) - 1)] : 0));
      return { cuts, min: nz[0] || 0, max: nz[nz.length - 1] || 0, step: (v) => (v > 0 ? 1 + cuts.filter((c) => v > c).length : 0) };
    }
    const fileValue = (f) => {
      if (!F.prod[f]) return null;
      const m = st.metric;
      if (m === 'churn') return fGen[f] ? null : CHS[f] || 0;
      return m === 'fix' ? fileFix[f] : m === 'hot' ? F.hotspot[f] : m === 'viol' ? F.violationsOut[f] : F.hub[f];
    };
    const groupValue = (g) => {
      const m = st.metric;
      if (g >= NG) return m === 'viol' ? groupViolOut[g] : null;
      if (m === 'churn') return groupRate[g];
      return m === 'fix' ? groupFix[g] : m === 'hot' ? groupHot[g] : m === 'viol' ? groupViolOut[g] : (A.groups[g].distance || 0);
    };
    let scale = null;
    function scales() {
      if (scale && scale.metric === st.metric) return scale;
      const fv = [];
      for (let f = 0; f < NF; f++) { const v = fileValue(f); if (v != null) fv.push(v); }
      const gv = [];
      for (let g = 0; g < NG; g++) { const v = groupValue(g); if (v != null) gv.push(v); }
      scale = { metric: st.metric, files: steps(fv), groups: steps(gv) };
      return scale;
    }
    // Churn sums over folders, so inside a module its files and folders are stepped against each other, not against
    // single files, which would put nearly every folder on the top step. The steps come from the module's units when it
    // is first drawn (per filter setting) and stay while folders are opened, so a node keeps its colour.
    const unitScales = new Map();
    function unitSteps() {
      const GV = ctx.GV;
      if (st.metric !== 'churn' || S.view !== 'group' || !GV) return null;
      const key = GV.gi + '|' + (ctx.filterKey ? ctx.filterKey() : '');
      let sc = unitScales.get(key);
      if (!sc) {
        const vals = [];
        for (const u of GV.units) { const v = unitValue(unitFiles(u)); if (v != null) vals.push(v); }
        unitScales.set(key, (sc = steps(vals)));
      }
      return sc;
    }
    function unitValue(files) {
      let v = 0, any = false;
      for (const f of files) { const x = fileValue(f); if (x == null) continue; any = true; v = st.metric === 'viol' || st.metric === 'churn' ? v + x : Math.max(v, x); }
      return any ? v : null;
    }
    function unitFiles(u) {
      if (u.kind === 'file') return [u.f];
      const files = [];
      if (u.kind === 'dir') ctx.eachFile(u.node, (f) => files.push(f)); else files.push(...u.files);
      return files;
    }
    function nodeStep(n) {
      if (n.hasClass('frame') || n.hasClass('others')) return null;
      const sc = scales();
      if (n.hasClass('grp')) {
        if (S.view === 'group') return 'quiet';
        const v = groupValue(n.data('gi'));
        return v == null ? 'quiet' : sc.groups.step(v);
      }
      if (n.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[n.data('ui')];
        if (!u) return null;
        const v = unitValue(unitFiles(u));
        return v == null ? 'quiet' : (unitSteps() || sc.files).step(v);
      }
      return null;
    }

    // ------------------------------------------------------------ painting
    const CLASSES = 'q0 q1 q2 q3 q4 q5 qq';
    // leaving the lens (lenses.js, standalone) also removes what a trace drew
    function clear() { clearPaint(); clearTrace(); }
    function clearPaint() {
      cy.nodes().removeClass(CLASSES);
      cy.edges().removeClass('alq aviol acut afixe aown aoff');
    }
    function edgePair(e) {
      const id = e.id();
      if (!(id.startsWith('ge:') || id.startsWith('xe:'))) return null;
      const [, a, b] = id.split(':').map(Number);
      return [a, b];
    }
    function paint() {
      cy.batch(() => {
        clearPaint();
        cy.nodes().forEach((n) => {
          const s = nodeStep(n);
          if (s == null) return;
          n.addClass(s === 'quiet' ? 'qq' : 'q' + s);
        });
        // edges: Fix first marks the pairs behind its items, Rule violations every pair with a violation; Hotspot none
        cy.edges().forEach((e) => {
          const p = edgePair(e), k = p ? p[0] * K + p[1] : -1;
          if (st.metric === 'fix' && fixPairs.has(k)) e.addClass((fixPairs.get(k) === 'cycle' ? 'acut' : 'aviol') + ' afixe');
          else if (st.metric === 'viol' && gpViol.has(k)) e.addClass('aviol');
          else e.addClass('alq');
        });
      });
      ctx.labels();
    }
    function customFocus(ele) {
      cy.edges().removeClass('aown aoff');
      if (!ele || !ele.isNode()) return false;
      const own = ele.connectedEdges();
      if (ele.hasClass('unit')) {
        // a file or folder inside an opened module: its links inside the module, quietly; the links to the modules
        // around (they leave the stage when the module fills it) are not drawn
        const inside = own.filter('.internal');
        inside.addClass('hl reveal aown');
        cy.edges('.detail, .ext').addClass('aoff');
        cy.edges().not(inside).addClass('faded');
        cy.nodes('.ring, .others').addClass('faded');
        return true;
      }
      own.addClass('hl reveal');
      cy.edges().not(own).addClass('faded');
      return true;
    }
    cy.on('unselect', () => cy.edges('.aown, .aoff').removeClass('aown aoff'));

    // ------------------------------------------------------------ legend
    // "Colour by" picks what the ramp means (Fix first priority, hotspot, rule breaks); the ramp reads "low … high" and
    // its tooltip gives the exact bounds of the five steps, so the legend stays one short line
    const fv = (x) => (st.metric === 'viol' ? fmt(x) : st.metric === 'churn' ? (S.view !== 'group' ? rate(x) : short(x)) : r2(x));
    const windowText = () => (H ? `last ${H.months} months` : 'no history');
    // the sub line of the Fix first and Churn panels
    const historyText = () => (H ? `Git history ${esc(H.since)} to ${esc(H.until)}` : 'No git history');
    function legendHTML() {
      const sc = scales(), groupScale = S.view !== 'group', churn = st.metric === 'churn';
      const s = groupScale ? sc.groups : unitSteps() || sc.files;
      const m = METRICS.find((x) => x.id === st.metric) || METRICS[0];
      const unit = churn ? (groupScale ? `modules: churn score per 100 lines of code, ${windowText()}` : `files and folders of this module: churn score, ${windowText()}`)
        : groupScale ? 'modules' : 'files and folders';
      const ticks = [s.min].concat(s.cuts, [s.max]);
      const bounds = [1, 2, 3, 4, 5].map((k) => `step ${k}: ${fv(ticks[k - 1])}–${fv(ticks[k])}`).join(', ');
      const pick = `<label class="acolor" title="${esc(m.q)} (${esc(unit)})"><span>Colour by</span><select data-acolor aria-label="Colour the graph by">${METRICS.map((x) => `<option value="${x.id}"${x.id === st.metric ? ' selected' : ''}${needsHistory(x.id) ? ` disabled title="${esc(NO_HISTORY)}"` : ''}>${esc(x.name)}${needsHistory(x.id) ? ' (no history)' : ''}</option>`).join('')}</select></label>`;
      const ramp = `<span class="ramp aramp" title="${esc(m.q)}. ${esc(unit)} from ${fv(s.min)} to ${fv(s.max)} in five steps of equal count (${esc(bounds)}); none = 0">`
        + `<i class="az" style="background:${RAMP[0]};border-color:${RAMP_LINE[0]}" title="none: 0"></i>`
        + `<span class="alh">low</span><span class="rsteps">${[1, 2, 3, 4, 5].map((k) => `<i style="background:${RAMP[k]};border-color:${RAMP_LINE[k]}"></i>`).join('')}</span><span class="alh">high</span></span>`;
      // the two edge marks are drawn on the module map only
      const edges = S.view === 'group' ? ''
        : (st.metric === 'fix' || st.metric === 'viol' ? `<span class="li"><span class="ln-sw" style="width:16px;border-color:${VIOL};border-top-width:3px"></span>${st.metric === 'fix' ? 'rule break' : 'breaks a repo rule'}</span>` : '')
        + (st.metric === 'fix' ? `<span class="li"><span class="ln-sw" style="width:16px;border-color:${CUT};border-top-width:3px;border-top-style:dashed"></span>cycle cut</span>` : '');
      // grey: inside a module, tests, non-code and the modules around; on the map only "Not a feature", which says so itself
      const quiet = S.view === 'group' ? `<span class="li"><span class="sw" style="background:#1b1f25;border-color:#3a424c"></span>tests, non-code${churn ? ', generated' : ''}, other modules</span>` : '';
      const shallow = churn && H && H.truncated ? `<span class="li" style="color:${CUT}" title="The clone’s history starts after the window: changed lines are undercounted">shallow history: undercounted</span>` : '';
      return `${pick}${ramp}${quiet}${edges}${shallow}`;
    }
    function setColour(v, keepPanel) {
      if (!METRICS.some((x) => x.id === v) || needsHistory(v) || v === st.metric) return;
      const was = st.metric;
      st.metric = v; scale = null;
      paint(); ctx.renderCrumbs();
      // the panel follows the colouring (the Churn panel replaces the list, churn leads module and file panels);
      // a traced panel stays as it is
      if (!keepPanel && (was === 'churn' || v === 'churn') && !ctx.panel.querySelector('.fixtrace')) redrawKeep(true);
      if (ctx.touch) ctx.touch();
    }
    const legendEl = document.getElementById('legend');
    if (legendEl) legendEl.addEventListener('change', (ev) => { const t = ev.target; if (t && t.matches && t.matches('select[data-acolor]')) setColour(t.value); });

    // ------------------------------------------------------------ Fix first list (the landing panel)
    const KIND_ORDER = Object.keys(KIND);
    const RANK_WHY = {
      hotspot: 'Activity: how often the file changed. Badness: how much it imports times the rule-breaking imports it makes or receives (complexity and lint score in a repository without rule violations). Impact: how many files depend on it.',
      boundary: 'Activity: how often the importing files changed. Badness: this pair’s share of all rule-breaking imports. Impact: how widely the reached internal files are used.',
      cycle: 'Activity: how often the files of the cut changed. Badness: fewer imports to cut rank higher. Impact: how widely the two modules are used.',
      coupling: 'Activity: how many commits the two files share. Badness: how often one changes with the other. Impact: how widely the two files are used.',
      drift: 'Activity: how often the drifting files changed (it only lifts the item). Badness: how clear and stable the drift is across clustering runs. Impact: how much code it touches.',
      agent: 'Activity: git changes in the cited files (it only lifts the item). Badness: arch-agent deterministic impact score. Impact: how widely the primary or target file is used.',
    };
    // a link into the code: "File.java:55" for a line, "File.java:120–145" for a range, the file name without a line
    const span = (line, end) => (end > line ? line + '–' + end : '' + line);
    function evLink(f, line, label, end) {
      const u = href(f, line > 1 ? line : 0, end);
      const text = label || (line > 1 ? fBase[f] + ':' + span(line, end) : fBase[f]);
      return `<a class="evl" data-act="aln"${u ? ` href="${esc(u)}" target="_blank" rel="noopener"` : ''} title="${esc(fPath[f])}${line > 1 ? ':' + span(line, end) : ''}">${esc(text)}</a>`;
    }
    // the code at a location (arch/evidence.ts): numbered lines, the line itself marked when it is a single line
    function codeHTML(v) {
      const s = v.snippet;
      if (!s || !s.lines.length) return '';
      // drop the indentation every non-empty line shares, so deeply nested code starts at the left edge
      const pre = s.lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0]);
      let cut = pre.length ? pre[0] : '';
      for (const x of pre) while (!x.startsWith(cut)) cut = cut.slice(0, -1);
      const rows = s.lines.map((l, k) => { const n = s.start + k; return `<span class="cl${!v.end && n === v.line ? ' hit' : ''}"><span class="cn">${n}</span>${esc(l.slice(cut.length)) || ' '}</span>`; }).join('');
      const more = v.end && v.end > s.start + s.lines.length - 1 ? `<span class="cl more"><span class="cn"></span>… ${fmt(v.end - (s.start + s.lines.length - 1))} more lines</span>` : '';
      return `<pre class="ftcode">${rows}${more}</pre>`;
    }
    const navFile = (f) => `<a class="evf" data-act="file" data-f="${f}" title="Show ${esc(fPath[f])} on the graph">${esc(fBase[f])}</a>`;
    // "File.java:55 → Target.java": the name shows the file on the graph, ":55" opens the line; the folder below
    const vrow = (from, line, to, meta, noDir) => {
      const sub = [noDir ? '' : `<span class="mono">${esc(ctx.shortDir(fDir[from], 60))}</span>`, meta || ''].filter(Boolean).join(' · ');
      return `<div class="avrow"><div>${navFile(from)}${evLink(from, line, ':' + line)}${to != null ? ` <span class="tgt"><span class="arr">→</span> ${navFile(to)}</span>` : ''}</div>${sub ? `<div class="fp">${sub}</div>` : ''}</div>`;
    };
    // the full path of a file as a link to its code; CSS cuts it at the start when it does not fit
    const pathLink = (f) => {
      const u = href(f, 0);
      return `<a class="evl evp" data-act="aln"${u ? ` href="${esc(u)}" target="_blank" rel="noopener"` : ''} title="${esc(fPath[f])}"><bdi>${esc(fPath[f])}</bdi></a>`;
    };
    // where a landing row points: the item's own file (hotspot, coupling, misplaced file), else its first evidence line
    function whereLink(it) {
      const v = it.at[0];
      if (v && v.line > 1) return evLink(v.from, v.line, null, v.end);
      if (it.file != null) return pathLink(it.file);
      return v ? pathLink(v.from) : '';
    }
    const ruleTag = (ri) => (A.rules.length > 1 ? `<span style="color:${VIOL}">${esc(A.rules[ri].id)}</span>` : '');
    function fixCard(it, i) {
      const where = whereLink(it);
      const sub = it.agent ? `<span class="asub">${it.agent.origin === 'rule-check' ? 'Rule' : it.agent.origin === 'agent-discovered' ? 'Beyond the metrics' : it.agent.origin === 'reference' ? 'Reference architecture' : it.agent.verdict ? 'Verdict' : 'Review'}</span> ` : '';
      return `<div class="afcard" data-act="afix" data-i="${i}">
        <span class="rk">${i + 1}</span>
        <span class="aft"><span class="akind k-${it.kind}">${esc(KIND[it.kind] || it.kind)}</span>${sub}${esc(it.title)}</span>
        <span class="apri" title="Priority from 0 to 1 (activity × badness); the impact is shown with the item">${r2(it.score)}</span>
        <span class="afw">${esc(it.why)}</span>
        ${it.action ? `<span class="afa">${esc(it.action)}</span>` : ''}
        ${alsoHTML(it, 'afal')}
        ${where ? `<span class="afe">${where}</span>` : ''}
      </div>`;
    }
    // "Also found by": the other analyses whose items on the same line were merged into this one
    function alsoHTML(it, cls) {
      if (!it.also || !it.also.length) return '';
      const name = (a) => (a.kind === 'agent' ? (a.origin === 'rule-check' ? 'arch-agent rule check' : a.origin === 'reference' ? 'reference architecture' : 'arch-agent review') : (KIND[a.kind] || a.kind).toLowerCase());
      const names = [...new Set(it.also.map(name))];
      return `<span class="${cls}" title="${esc(it.also.map((a) => name(a) + ': ' + a.title).join('\n'))}">Also found by ${esc(names.join(', '))}</span>`;
    }
    const fixCards = (pairs) => `<div class="afcards">${pairs.map((x) => fixCard(x.it, x.i)).join('')}</div>`;
    // indexes of the list as filtered by the kind chips: the order "previous" and "next" walk
    const order = () => A.fixFirst.map((it, i) => i).filter((i) => !st.kind || A.fixFirst[i].kind === st.kind);
    function headlines() {
      const out = [];
      const LC = D.largestCycle;
      if (LC && LC.groups > 1) out.push({ k: 'cycle', m: 'fix', html: `<b>${fmt(LC.groups)} of ${fmt(LC.of)}</b> modules sit in one dependency cycle` });
      else if (A.repo.mutualPairs) out.push({ k: 'cycle', m: 'fix', html: `<b>${fmt(A.repo.mutualPairs)}</b> module pairs depend on each other` });
      if (A.rules.length) {
        const imports = A.rules.reduce((s, r) => s + r.imports, 0), unenf = A.rules.reduce((s, r) => s + (r.unenforcedImports || 0), 0);
        const name = A.rules.length === 1 ? `own <span class="nw">${esc(A.rules[0].id)}</span> rule` : `own ${A.rules.length} architecture rules`;
        out.push({ k: 'boundary', m: 'viol', html: imports ? `<b>${fmt(imports)}</b> imports break the repository’s ${name}${unenf ? `; ${pct(unenf / imports)} go to modules its own check does not cover` : ''}` : `No import breaks the repository’s ${name}` });
      }
      if (A.history) {
        let n = 0;
        for (let f = 0; f < NF; f++) if (F.hotspot[f] >= 0.8) n++;
        out.push({ k: 'hotspot', m: 'hot', html: `<b>${fmt(n)}</b> hotspot files change often and are complex` });
      }
      return out;
    }
    function listPanel() {
      S.edgePanel = null;
      S.redraw = homePanel;
      const counts = {};
      for (const it of A.fixFirst) counts[it.kind] = (counts[it.kind] || 0) + 1;
      const idx = order(), shown = idx.slice(0, st.fixLimit);
      let h = `<div class="lhead afhead"><h1>What to fix first</h1><div class="sub">${plural(A.fixFirst.length, 'item')} ranked by priority, at most two of one kind in any five</div><div class="sub">${historyText()}</div></div>`;
      const hl = headlines();
      if (hl.length) h += `<div class="ahls">${hl.map((x) => `<div class="ahl k-${x.k}${st.kind === x.k ? ' on' : ''}" data-act="ahead" data-k="${x.k}" data-m="${x.m}" title="Show the ${esc(KIND[x.k])} items${x.m !== 'fix' ? ' and colour the graph by ' + esc(METRICS.find((m) => m.id === x.m).name) : ''}">${x.html}</div>`).join('')}</div>`;
      const chips = [`<button type="button" class="achip${st.kind ? '' : ' on'}" data-act="akind" data-k="" aria-pressed="${!st.kind}">All <small>${fmt(A.fixFirst.length)}</small></button>`]
        .concat(KIND_ORDER.filter((k) => counts[k]).map((k) => `<button type="button" class="achip k-${k}${st.kind === k ? ' on' : ''}" data-act="akind" data-k="${k}" aria-pressed="${st.kind === k}" title="${plural(counts[k], esc(KIND[k]).toLowerCase() + ' item')}">${esc(KIND[k])} <small>${fmt(counts[k])}</small></button>`));
      h += `<div class="achips${chips.length > 5 ? ' many' : ''}" role="group" aria-label="Filter Fix first by kind">${chips.join('')}</div>`;
      h += shown.length ? `<div class="afcols" aria-hidden="true"><span>priority</span></div>` + fixCards(shown.map((i) => ({ it: A.fixFirst[i], i }))) : '<div class="emptyst ok">Nothing to fix first: no item passes the thresholds.</div>';
      if (idx.length > st.fixLimit) h += `<button class="btn showmore" data-act="aset" data-k="fixLimit" data-v="${st.fixLimit + 10}">Show ${fmt(Math.min(10, idx.length - st.fixLimit))} more</button>`;
      h += `<div class="afoot"><button type="button" class="linkbtn" data-act="areport">Full report</button></div>`;
      ctx.setPanel(h);
    }
    // ------------------------------------------------------------ Churn (Colour by: Churn)
    // While the graph is coloured by churn, "Where does the code change most?" takes the place of the Fix-first list,
    // churn leads the module panel and the architecture section of file and folder panels, and the files and modules
    // are ranked by churn score. Otherwise churn is a collapsed part of those sections.
    const archOn = () => { const L = viewer().lenses; return !L || L.lens == null || L.lens === 'arch'; };
    const churnMode = () => st.metric === 'churn' && !!H && archOn();
    function homePanel() { if (churnMode()) churnPanel(); else listPanel(); }
    const showMore = (k, limit, total) => `<button class="btn showmore" data-act="aset" data-k="${k}" data-v="${limit + 10}">Show ${fmt(Math.min(10, total - limit))} more</button>`;
    const rampSw = (s) => (s > 0 ? `<span class="sw" style="background:${RAMP[s]};border-color:${RAMP_LINE[s]}"></span>` : '<span class="sw" style="background:#1b1f25;border-color:#3a424c"></span>');
    const plusMinus = (a, d) => `<span class="cadd">+${short(a)}</span> <span class="cdel">−${short(d)}</span>`;
    const shallowNote = () => (H && H.truncated ? '<div class="na-box"><span class="sw na"></span><div><b>Shallow clone.</b> Its history starts after the window, so churn and coupling are undercounted.</div></div>' : '');
    // sum of the series of the given files (production code, generated left out), or null without series
    function seriesOf(files) {
      if (!SER) return null;
      const out = new Float64Array(NB);
      for (const f of files) { const s = churnOK(f) && SER[f]; if (s) for (let i = 0; i < NB; i++) out[i] += s[i] || 0; }
      return out;
    }
    // monthly changed lines as an inline SVG bar sparkline (one bar per bucket, oldest first)
    function spark(s) {
      if (!s || !NB) return '';
      let max = 0, active = 0;
      for (let i = 0; i < NB; i++) { max = Math.max(max, s[i] || 0); if (s[i] > 0) active++; }
      if (!max) return '';
      const W = 240, HT = 36, bw = W / NB;
      const bars = Array.from({ length: NB }, (_, i) => {
        const v = s[i] || 0, h = v ? Math.max(1.5, (v / max) * (HT - 2)) : 0;
        const to = i + 1 < NB ? H.buckets[i + 1] : H.until;
        return `<g data-m="${esc(H.buckets[i])} to ${esc(to)}: ${fmt(v)} changed lines"><title>${esc(H.buckets[i])} to ${esc(to)}: ${fmt(v)} changed lines</title><rect class="hit" x="${(i * bw).toFixed(2)}" y="0" width="${bw.toFixed(2)}" height="${HT}"></rect>${h ? `<rect class="bar" x="${(i * bw + 1).toFixed(2)}" y="${(HT - h).toFixed(2)}" width="${(bw - 2).toFixed(2)}" height="${h.toFixed(2)}"></rect>` : ''}</g>`;
      }).join('');
      return `<div class="spark"><svg viewBox="0 0 ${W} ${HT}" preserveAspectRatio="none" role="img" aria-label="Changed lines per month, ${fmt(active)} of ${fmt(NB)} months with changes"><line x1="0" x2="${W}" y1="${HT - 0.5}" y2="${HT - 0.5}"></line>${bars}</svg>
        <div class="spark-k"><span>${esc(H.buckets[0])}</span><span class="spark-m"><b>${fmt(active)}</b> of ${fmt(NB)} months · peak ${short(max)} lines</span><span>${esc(H.until)}</span></div></div>`;
    }
    // hovering a bar shows its month and value in the caption (the native title is slow and easy to miss)
    document.addEventListener('mouseover', (ev) => {
      const g = ev.target.closest && ev.target.closest('.spark g[data-m]');
      const cap = g && g.closest('.spark').querySelector('.spark-m');
      if (!cap) return;
      if (cap.dataset.rest == null) cap.dataset.rest = cap.innerHTML;
      cap.textContent = g.dataset.m;
      g.closest('svg').addEventListener('mouseleave', () => { cap.innerHTML = cap.dataset.rest; }, { once: true });
    });
    // stats and sparkline for one file, a module or a set of files; hd: 'h2' heads it "Churn · last n months", else bare
    function churnBlock(lines, added, deleted, third, series, rank, hd) {
      if (!H) return '';
      const top = hd === 'h2' ? `<h2>Churn <span>${windowText()}${H.truncated ? ' · undercounted: shallow history' : ''}</span></h2>` : '';
      if (!lines) return `${top}<div class="note">No changed lines in the window (${esc(H.since)} to ${esc(H.until)}).</div>`;
      return `${top}
        <div class="stats">
          <div><div class="v">${fmt(lines)}</div><div class="k">changed lines${rank || ''}</div></div>
          <div><div class="v">${SPLIT ? plusMinus(added, deleted) : '–'}</div><div class="k">${SPLIT ? 'added / deleted' : 'added / deleted: not in this data'}</div></div>
          <div><div class="v">${third[0]}</div><div class="k">${third[1]}</div></div>
        </div>${spark(series)}`;
    }
    // a collapsed churn block (the open state survives redraws, S.sects): "Churn: 1,234 changed lines in 12 months"
    function churnFold(key, lines, body) {
      if (!H) return '';
      const open = S.sects && S.sects.has(key) ? S.sects.get(key) : false;
      return `<details class="aall" data-sect="${key}"${open ? ' open' : ''}><summary>Churn: ${lines ? `${fmt(lines)} changed lines` : 'no changed lines'} in ${H.months} months</summary>${body}</details>`;
    }
    function churnFileRows(files) {
      const top = CHS[files[0]] || 1;
      return `<div class="hlist">${colHead(WEIGHT != null ? 'score' : 'lines', 'changes', 'file')}${files.map((f) => `<div class="hrow" data-act="file" data-f="${f}"><span class="nm"><span class="fn">${esc(fBase[f])}</span><span class="fp">${NEW[f] > 0 && WEIGHT != null ? `<span class="cnew" title="Created in the window: the lines it was created with count at ${pct(WEIGHT)}">new</span> · ` : ''}${SPLIT ? `+${short(F.added[f])} −${short(F.deleted[f])} · ` : ''}<span class="mono">${esc(ctx.shortDir(fDir[f], SPLIT ? (NEW[f] > 0 ? 18 : 24) : 40))}</span></span></span><span class="val">${short(CHS[f])}</span><span class="aux">${fmt(REV[f])}</span><span class="sharebar warm"><i style="width:${(100 * CHS[f]) / top}%"></i></span></div>`).join('')}</div>`;
    }
    function churnPanel() {
      S.edgePanel = null;
      S.redraw = homePanel;
      let h = `<div class="backnav"><button type="button" class="linkbtn" data-act="aset" data-k="metric" data-v="fix">← Fix first</button></div>`;
      h += `<div class="lhead afhead"><h1>Where does the code change most?</h1><div class="sub">${historyText()}</div></div>`;
      h += shallowNote();
      let lines = 0, added = 0, deleted = 0;
      for (let g = 0; g < K; g++) { lines += groupChurn[g]; added += groupAdded[g]; deleted += groupDeleted[g]; }
      let series = null;
      if (groupSeries) { series = new Float64Array(NB); for (const gs of groupSeries) for (let i = 0; i < NB; i++) series[i] += gs[i]; }
      h += churnBlock(lines, added, deleted, [fmt(H.commits), 'commits'], series, ` · ${fmt(churnRank.length)} of ${fmt(A.codeFiles)} files`);
      h += `<h2>Most-changed files <span>of ${fmt(churnRank.length)} changed</span></h2>`;
      if (WEIGHT != null) h += `<div class="anote">Ranked by churn score: changed lines, with the lines a new file is created with counted at ${pct(WEIGHT)}. Generated code left out.</div>`;
      h += churnRank.length ? churnFileRows(churnRank.slice(0, st.churnLimit)) : '<div class="note">No production file changed in the window.</div>';
      if (churnRank.length > st.churnLimit) h += showMore('churnLimit', st.churnLimit, churnRank.length);
      const sc = scales().groups, top = groupRate[churnGroups[0]] || 1;
      h += `<h2>Most-changed modules <span>per 100 lines of code</span></h2>`;
      h += `<div class="anote">Per 100 lines of production code, so large modules do not lead by size alone; a module under ${fmt(RATE_FLOOR)} lines is measured as ${fmt(RATE_FLOOR)}.</div>`;
      h += churnGroups.length ? `<div class="hlist">${colHead('per 100', 'lines', 'module')}${churnGroups.slice(0, st.churnGroupLimit).map((g) => `<div class="hrow" data-act="expand" data-g="${g}" title="Open ${esc(G[g].name)} and its most-changed files">${rampSw(sc.step(groupRate[g]))}<span class="nm"><span class="fn">${esc(G[g].name)}</span><span class="fp">${SPLIT ? `+${short(groupAdded[g])} −${short(groupDeleted[g])} · ` : ''}${fmt(groupChanged[g])} of ${fmt(A.groups[g].files)} files changed</span></span><span class="val">${rate(groupRate[g])}</span><span class="aux">${short(groupChurn[g])}</span><span class="sharebar warm"><i style="width:${(100 * groupRate[g]) / top}%"></i></span></div>`).join('')}</div>` : '<div class="note">No module changed in the window.</div>';
      if (churnGroups.length > st.churnGroupLimit) h += showMore('churnGroupLimit', st.churnGroupLimit, churnGroups.length);
      if (groupChurn[NG] > 0) h += `<div class="note">Not a feature (files outside every module, not ranked): ${fmt(groupChurn[NG])} changed lines in ${plural(groupChanged[NG], 'file')}.</div>`;
      h += `<div class="afoot"><button type="button" class="linkbtn" data-act="areport">Full report</button></div>`;
      ctx.setPanel(h);
    }
    function fileChurnHTML(f, hd) {
      const ri = churnRankOf.has(f) ? churnRankOf.get(f) : -1;
      const commits = A.sourceBase && A.sourceBase.includes('/blob/') ? `changes · <a href="${esc(A.sourceBase.replace('/blob/', '/commits/') + fPath[f].split('/').map(encodeURIComponent).join('/'))}" target="_blank" rel="noopener">commits touching it</a>` : 'changes (commits touching it)';
      let h = churnBlock(CH[f] || 0, SPLIT ? F.added[f] : 0, SPLIT ? F.deleted[f] : 0, [fmt(REV[f] || 0), commits], SER ? SER[f] : null, ri >= 0 ? ` · #${fmt(ri + 1)} of ${fmt(churnRank.length)} changed files` : '', hd);
      if (WEIGHT != null && NEW[f] > 0) h += `<div class="note"><span class="cnew">New file:</span> created in the window with ${fmt(NEW[f])} lines, which count at ${pct(WEIGHT)}. Churn score <b>${fmt(CHS[f])}</b> instead of ${fmt(CH[f])}.</div>`;
      if (fGen[f] && CH[f]) h += '<div class="note">Generated code: left out of the Churn colouring and rankings.</div>';
      return h;
    }
    function groupChurnHTML(gi, hd) {
      const ri = churnGroups.indexOf(gi);
      // the third cell: the rate modules are ranked by (files outside every module are not ranked: files changed)
      const third = gi < NG && groupLoc[gi] > 0 ? [rate(groupRate[gi]), `churn score per 100 lines of code${ri >= 0 ? ` · #${fmt(ri + 1)} of ${fmt(churnGroups.length)} modules` : ''}`] : [fmt(groupChanged[gi]), 'files changed'];
      return churnBlock(groupChurn[gi], groupAdded[gi], groupDeleted[gi], third, groupSeries ? groupSeries[gi] : null, gi < NG ? ` · ${fmt(groupChanged[gi])} of ${fmt(A.groups[gi].files)} files` : '', hd);
    }

    function defaultPanel() {
      S.edgePanel = null;
      S.redraw = () => defaultPanel();
      if (S.view === 'group' && ctx.GV) { groupPanel(ctx.GV.gi); return true; }
      homePanel();
      return true;
    }
    // the module panel of this view (a click on a module, or the opened module): its Fix-first items first
    function groupPanel(gi) {
      S.edgePanel = null;
      S.redraw = () => groupPanel(gi);
      const opened = S.view === 'group' && ctx.GV && ctx.GV.gi === gi;
      // with the Churn colouring the module's churn and its most-changed files come first
      const churn = churnMode();
      let h = bannerHTML({ group: gi });
      h += head('module', esc(G[gi].name), plural(A.groups[gi].files, 'file'));
      h += `<div class="actions">${opened ? '<button class="btn" data-act="overview">← All modules</button>' : `<button class="btn" data-act="expand" data-g="${gi}">Open module</button>`}<button class="btn" data-act="lstruct" data-g="${gi}">Module details</button></div>`;
      if (churn) {
        const here = churnRank.filter((f) => fGroup[f] === gi);
        h += groupChurnHTML(gi, 'h2');
        h += `<h2>Most-changed files here <span>${plural(here.length, 'changed file')}</span></h2>${here.length ? churnFileRows(here.slice(0, st.churnHereLimit)) : '<div class="note">No production file of this module changed in the window.</div>'}`;
        if (here.length > st.churnHereLimit) h += showMore('churnHereLimit', st.churnHereLimit, here.length);
      }
      const items = A.fixFirst.map((it, i) => ({ it, i })).filter(({ it }) => (it.file != null && fGroup[it.file] === gi) || (it.pair && it.pair.indexOf(gi) >= 0) || it.group === gi || it.at.some((v) => fGroup[v.from] === gi));
      h += `<h2>Fix first in this module <span>${fmt(items.length)} of the top ${fmt(A.fixFirst.length)}</span></h2>${items.length ? fixCards(items.slice(0, st.groupLimit)) : '<div class="note">None of the top items is in this module.</div>'}`;
      if (items.length > st.groupLimit) h += `<button class="btn showmore" data-act="aset" data-k="groupLimit" data-v="${st.groupLimit + 10}">Show ${fmt(Math.min(10, items.length - st.groupLimit))} more</button>`;
      const hot = churn ? [] : hotRank.filter((f) => fGroup[f] === gi).slice(0, 5);
      if (hot.length) h += `<h2>Hotspots here <span>changes</span></h2><div class="hlist">${hot.map((f) => `<div class="hrow" data-act="file" data-f="${f}"><span class="nm"><span class="fn">${esc(fBase[f])}</span><span class="fp">complexity ${fmt(F.complexity[f])} · hotspot ${r2(F.hotspot[f])}</span></span><span class="val">${fmt(F.revisions[f])}</span><span class="aux"></span></div>`).join('')}</div>`;
      h += groupSection(gi, churn);
      ctx.setPanel(h);
    }

    // ------------------------------------------------------------ the trace: "← Fix first · n of N" (contract C4)
    const driftOf = () => (A.drift ? A.drift.groupings.find((g) => g.id === A.drift.primary) : null);
    // the drift finding behind a drift item
    function driftFinding(it) {
      if (it.kind !== 'drift' || !it.drift) return null;
      const d = driftOf();
      return (d && d.findings[it.drift.index]) || null;
    }
    // the file a drift item is about (a misplaced file), for matching panels to the active item
    function driftFile(it) {
      const x = driftFinding(it);
      return x && x.type === 'misplaced' ? x.file : null;
    }
    function belongs(it, t) {
      if (!it || !t) return false;
      if (t.file != null) return it.file === t.file || driftFile(it) === t.file || it.at.some((v) => v.from === t.file || ((it.kind === 'coupling' || it.kind === 'agent') && v.to === t.file));
      if (t.group != null) return it.group === t.group || (!!it.pair && it.pair.indexOf(t.group) >= 0 && it.kind !== 'coupling');
      if (t.edge) { const [a, b] = t.edge; return !!it.pair && ((it.pair[0] === a && it.pair[1] === b) || (it.kind === 'cycle' && it.pair[0] === b && it.pair[1] === a)); }
      return false;
    }
    // the item being traced when its banner is on screen (contract K2: sections leave out what the banner says)
    const tracedFor = (t) => (st.active != null && A.fixFirst[st.active] && belongs(A.fixFirst[st.active], t) ? A.fixFirst[st.active] : null);
    // Evidence, for every kind: one row per file for hotspots and change coupling ("File.java:55", or the name and
    // folder without a line), the first imports for rules, cycles and drift ("File.java:55 → Target.java")
    function evidenceHTML(it) {
      if (!it.at.length) return '';
      // a hotspot about one file without a line: the panel below is that file's panel, so no row would add anything
      if (it.kind === 'hotspot' && it.at.every((v) => v.from === it.file && !(v.line > 1))) return '';
      // one row per location: the name shows the file on the graph, the line or range opens the code (without a line,
      // the folder follows the name), the import target for rules, cycles and drift; then what it shows and its code
      const own = it.kind === 'hotspot' || it.kind === 'coupling';
      const row = (v) => `<div class="ftrow">${navFile(v.from)}${v.line > 1 ? evLink(v.from, v.line, ':' + span(v.line, v.end), v.end) : ` <span class="ftdir">${esc(ctx.shortDir(fDir[v.from], 48))}</span>`}${!own && v.to !== v.from ? ` <span class="tgt"><span class="arr">→</span> ${navFile(v.to)}</span>` : ''}</div>${v.note ? `<div class="ftnote">${esc(v.note)}</div>` : ''}${codeHTML(v)}`;
      const seen = new Set();
      const rows = it.at.slice(0, own ? 8 : it.kind === 'drift' ? 4 : 3).filter((v) => { const k = v.from + ':' + v.line + ':' + v.to; if (seen.has(k)) return false; seen.add(k); return true; }).map(row);
      return `<div class="ftev">${rows.join('')}</div>`;
    }
    /** The header of a detail panel reached from the Fix-first list: back link, position, previous and next, the item's
     *  title, why, evidence and ranking. '' unless the target ({file}, {group} or {edge: [a, b]}) belongs to the active
     *  item. Contract K1: a panel with this banner need not repeat the reason or the evidence. */
    function bannerHTML(t, force) {
      const i = st.active;
      if (i == null || !A.fixFirst[i]) return '';
      const it = A.fixFirst[i];
      if (!force && !belongs(it, t)) return '';
      let ord = order(), pos = ord.indexOf(i);
      if (pos < 0) { ord = A.fixFirst.map((x, j) => j); pos = i; }
      const label = st.kind && ord.length < A.fixFirst.length ? `${esc(KIND[st.kind])} ${fmt(pos + 1)} of ${fmt(ord.length)}` : `${fmt(i + 1)} of ${fmt(A.fixFirst.length)}`;
      const x = driftFinding(it), CL = clusters();
      const clLink = x && x.type !== 'misplaced' && CL && !CL.on() ? '<div class="ftcl"><button type="button" class="linkbtn" data-act="aclopen" title="The clustering behind this finding, next to the modules">Open in Compare groupings</button></div>' : '';
      const ag = it.agent;
      const agMeta = ag ? `<div class="ftag">${agentOriginBadge(ag)} ${ag.ruleId ? `<span class="badge">${esc(ag.ruleId)}</span> ` : ''}${ag.confidence != null ? `<span class="note" style="display:inline">confidence ${r2(ag.confidence)}</span>` : ''}</div>${ag.suggestedFix ? `<div class="ftfix"><b>Suggested fix:</b> ${esc(ag.suggestedFix)}</div>` : ''}` : '';
      return `<div class="fixtrace" data-fix="${i}">
        <div class="ftnav"><button type="button" class="linkbtn ftback" data-act="aback" title="Back to the list (Escape)">← Fix first</button><span class="ftpos">· ${label}</span>
          <span class="ftpn"><button type="button" data-act="anav" data-d="-1"${pos > 0 ? '' : ' disabled'} aria-label="Previous item" title="Previous item (←)">‹</button><button type="button" data-act="anav" data-d="1"${pos < ord.length - 1 ? '' : ' disabled'} aria-label="Next item" title="Next item (→)">›</button></span></div>
        <div class="ftt"><span class="akind k-${it.kind}">${esc(KIND[it.kind] || it.kind)}</span>${esc(it.title)}</div>
        ${agMeta}
        <div class="ftw">${esc(it.why)}</div>
        ${alsoHTML(it, 'ftal')}
        ${it.action && !(ag && ag.suggestedFix) ? `<div class="ftfix"><b>What to do:</b> ${esc(it.action)}</div>` : ''}
        ${t && t.edge && (it.kind === 'cycle' || it.kind === 'boundary') ? '' : evidenceHTML(it)}${clLink}
        <details class="ahow"><summary>Why this ranks</summary>
          <div class="ftf">priority <b>${r2(it.score)}</b> = activity ${r2(it.activity)} × badness ${r2(it.badness)}; impact ${r2(it.reach)}</div>
          <div class="note">${esc(RANK_WHY[it.kind] || '')} Each factor is a percentile within this repository, from 0 to 1. The impact says how widely the code is used; it is not part of the priority, because being widely used does not locate a problem. The list is ranked by priority, with at most two items of one kind in any five places, so an item can sit above one with a slightly higher priority.</div>
        </details>
      </div>`;
    }

    // ------------------------------------------------------------ the trace on the graph
    // A file item opens its module, fits the module box to the stage and haloes the file; a rule or cycle item selects
    // the module edge and draws it thick; a coupling across modules and a fused or split drift item stay on the module
    // map, light the modules involved and fade the rest. Everything drawn here goes when the trace moves on.
    const HALO_PX = 40, EDGE_PX = 5, LINK_PX = 3;
    const viewer = () => window.__DEPGRAPH_VIEWER__ || {};
    function sizeTrace() {
      const z = cy.zoom();
      cy.batch(() => {
        cy.nodes('.afocus').forEach((n) => n.data('halo', Math.max(5 / z, (HALO_PX / z - n.width()) / 2)));
        cy.nodes('.alit').forEach((n) => n.data('halo', 7 / z));
        cy.edges('.atrace').forEach((e) => e.data('aw', Math.max(e.data('w') || 1, EDGE_PX / z)));
        cy.edges('.acouple').forEach((e) => e.data({ aw: LINK_PX / z, fs: 12 / z }));
      });
    }
    let sizeRaf = 0;
    cy.on('viewport', () => {
      if (sizeRaf || cy.$('.afocus, .alit, .atrace, .acouple').empty()) return;
      sizeRaf = requestAnimationFrame(() => { sizeRaf = 0; sizeTrace(); });
    });
    // the module map decorations (lit modules, faded rest, the coupling link): gone at the next click on the graph
    function clearMap() {
      cy.batch(() => {
        cy.elements('.alit, .adim').removeClass('alit adim');
        cy.remove(cy.$id('acpl'));
      });
    }
    function clearTrace() {
      cy.batch(() => {
        cy.nodes('.afocus').removeClass('afocus');
        cy.edges('.atrace').removeClass('atrace');
      });
      clearMap();
    }
    cy.on('unselect', 'node.afocus', (ev) => ev.target.removeClass('afocus'));
    cy.on('unselect', 'edge.atrace', (ev) => ev.target.removeClass('atrace'));
    cy.on('tap', () => { if (cy.$('.alit, .adim').nonempty()) clearMap(); });
    function ensureArch() {
      if (ctx.setLens) { ctx.setLens('arch'); return; }
      // until the shell provides setLens (contract C1): the lens switch in the toolbar
      const b = document.querySelector('[data-lens="arch"]');
      if (b && !b.classList.contains('on')) b.click();
    }
    // files: open the module of the first, halo every file shown, fit the module box to the stage
    function fileTrace(files) {
      ctx.jumpToFile(files[0]);
      for (const f of files) {
        const n = cy.$id('u:f:' + f);
        if (n.nonempty()) { n.data('halo', 9); n.addClass('afocus'); }
      }
      const frame = cy.$id('cmp'), V = viewer();
      if (frame.nonempty() && V.fitView) V.fitView(frame);
      sizeTrace();
      ctx.labels();
    }
    // the module map with the modules of `shares` (module -> weight) lit by weight and the rest faded; `link` draws a
    // dashed "changes together" line between two modules
    function mapTrace(shares, link) {
      const V = viewer();
      if (S.view !== 'overview' && V.goOverview) V.goOverview();
      if (cy.$(':selected').nonempty()) ctx.selectNone();
      const max = Math.max(1e-9, ...shares.values());
      cy.batch(() => {
        cy.nodes().forEach((n) => {
          if (n.hasClass('frame')) return;
          const s = n.hasClass('grp') ? shares.get(n.data('gi')) : null;
          if (s) n.data({ aop: 0.6 + (0.4 * s) / max, halo: 6 }).addClass('alit');
          else n.addClass('adim');
        });
        cy.edges().forEach((e) => { if (!(e.source().hasClass('alit') && e.target().hasClass('alit'))) e.addClass('adim'); });
        if (link) {
          const a = cy.$id(G[link[0]].node), b = cy.$id(G[link[1]].node);
          if (a.nonempty() && b.nonempty()) cy.add({ group: 'edges', data: { id: 'acpl', source: a.id(), target: b.id(), aw: 3, fs: 12 }, classes: 'acouple' });
        }
      });
      if (V.fitView) V.fitView();
      sizeTrace();
      ctx.labels();
    }
    // the modules a fused or split drift item spans, from the clustering run it was found in: module -> share of files
    function driftShares(x) {
      const d = driftOf(), m = new Map();
      const toGraph = (dg) => (d && d.viewGroup && dg >= 0 ? d.viewGroup[dg] : -1);
      const table = x.cluster && d && d.clusters ? d.clusters.find((t) => t.algorithm === x.cluster.algorithm) : null;
      const c = table && table.clusters.find((y) => y.cluster === x.cluster.cluster);
      if (c) for (const [dg, , share] of c.top) { const g = toGraph(dg); if (g >= 0 && g < NG && share >= 0.04) m.set(g, Math.max(m.get(g) || 0, share)); }
      if (x.type === 'split' && x.group != null) { const g = toGraph(x.group); if (g >= 0 && g < NG) m.set(g, Math.max(...m.values(), 0.01)); }
      if (!m.size) {
        let n = 0;
        for (const f of x.files || []) { const g = fGroup[f]; if (g < NG) { m.set(g, (m.get(g) || 0) + 1); n++; } }
        for (const [g, k] of m) if (k / n < 0.04) m.delete(g); else m.set(g, k / n);
      }
      return m;
    }
    // the panel of a trace that selects nothing: the banner, then the modules it lights
    function mapPanel(rows, head2) {
      S.edgePanel = null;
      S.redraw = () => mapPanel(rows, head2);
      let h = bannerHTML(null, true);
      if (rows.length) h += `<h2>${head2}</h2><div class="list">${rows.map(([g, s]) => `<div class="it" data-act="group" data-g="${g}"><span class="n">${esc(gname(g))}</span><span class="c">${s == null ? '' : pct(s)}</span></div>`).join('')}</div>`;
      ctx.setPanel(h);
    }
    function navigate(it) {
      const x = driftFinding(it);
      if (x && x.type === 'misplaced') { fileTrace([x.file]); return; }
      if (x && (x.type === 'fused' || x.type === 'split')) {
        const shares = driftShares(x);
        mapTrace(shares, null);
        mapPanel([...shares].sort((p, q) => q[1] - p[1] || p[0] - q[0]), 'Modules it spans <span>share of its files</span>');
        return;
      }
      if (it.kind === 'drift' && it.group != null) { ctx.jumpToGroup(it.group); return; }
      if (it.kind === 'coupling' && it.at.length) {
        const a = it.at[0].from, b = it.at[0].to;
        if (fGroup[a] === fGroup[b]) { fileTrace([a, b]); return; }
        mapTrace(new Map([[fGroup[a], 1], [fGroup[b], 1]]), [fGroup[a], fGroup[b]]);
        ctx.showFilePanel(it.file != null ? it.file : a);
        return;
      }
      if (it.kind === 'hotspot' || it.kind === 'coupling' || !it.pair) { if (it.file != null) fileTrace([it.file]); return; }
      ctx.selectGroupEdge(it.pair[0], it.pair[1]);
      const e = cy.edges(':selected');
      if (e.nonempty()) { e.data('aw', e.data('w') || 1).addClass('atrace'); sizeTrace(); }
    }
    const clusters = () => ctx.clusters || (window.__DEPGRAPH_VIEWER__ && window.__DEPGRAPH_VIEWER__.clusters) || null;
    // "Open in Compare groupings" on a drift banner opens the groupings view; leave it again when the trace moves on or ends
    function openTraceClusters() {
      const it = st.active != null && A.fixFirst[st.active], x = it && driftFinding(it), CL = clusters(), d = driftOf();
      if (!x || !CL || !d) return;
      const before = CL.on();
      clearMap();
      if (x.type === 'fused') CL.highlight(x.cluster.algorithm, '#' + x.cluster.cluster);
      else if (x.type === 'split') CL.highlight(d.id, d.names[x.group]);
      if (CL.on() && !before) st.clOpened = true;
      if (!ctx.panel.querySelector('.fixtrace')) { ctx.panel.insertAdjacentHTML('afterbegin', bannerHTML(null, true)); ctx.panel.scrollTop = 0; }
    }
    function closeTraceClusters() {
      const CL = clusters();
      if (st.clOpened && CL && CL.on()) CL.close();
      st.clOpened = false;
    }
    function goFix(i) {
      const it = A.fixFirst[i];
      if (!it) return;
      // remember where the list was, to come back to it (Escape or "← Fix first")
      if (S.redraw === homePanel) st.listScroll = ctx.panel.scrollTop;
      else if (st.active == null) st.listScroll = 0;
      if (st.active == null || S.redraw === homePanel) st.startView = S.view;
      ensureArch();
      clearTrace();
      closeTraceClusters();
      st.active = i;
      navigate(it);
      // panels that do not ask for the banner themselves get it on top, so the reason stays on screen
      if (!ctx.panel.querySelector('.fixtrace')) {
        ctx.panel.insertAdjacentHTML('afterbegin', bannerHTML(null, true));
        ctx.panel.scrollTop = 0;
      }
      if (ctx.touch) ctx.touch();
    }
    function step(d) {
      if (st.active == null) return;
      let ord = order(), pos = ord.indexOf(st.active);
      if (pos < 0) { ord = A.fixFirst.map((x, j) => j); pos = st.active; }
      const next = ord[pos + d];
      if (next != null) goFix(next);
    }
    function backToList() {
      const y = st.listScroll || 0;
      ensureArch();
      clearTrace();
      closeTraceClusters();
      st.active = null;
      if (cy.$(':selected').nonempty()) ctx.selectNone();
      // the trace opened a module: go back to the overview the list was read on
      const V = viewer();
      if (st.startView === 'overview' && S.view === 'group' && V.goOverview) V.goOverview();
      homePanel();
      ctx.panel.scrollTop = y;
      if (ctx.touch) ctx.touch();
    }
    // on a traced panel: Escape returns to the list (before app.js clears the selection and shows the default panel),
    // the left and right arrow keys step to the previous and next item
    document.addEventListener('keydown', (ev) => {
      const k = ev.key;
      if ((k !== 'Escape' && k !== 'ArrowLeft' && k !== 'ArrowRight') || st.active == null || ev.defaultPrevented) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      const t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (document.body.classList.contains('mpage') || document.querySelector('[aria-expanded="true"]') || document.getElementById('howpop')) return;
      if (!ctx.panel.querySelector('.fixtrace')) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (k === 'Escape') backToList(); else step(k === 'ArrowLeft' ? -1 : 1);
    }, true);
    // contract K3: the traced item, 1-based, while its banner is on screen; open item n (the hash parameter fix=<n>)
    function activeFix() { return st.active != null && ctx.panel.querySelector('.fixtrace') ? st.active + 1 : null; }
    function openFix(n) {
      n = Math.floor(+n);
      if (!(n >= 1 && n <= A.fixFirst.length)) return false;
      if (activeFix() === n) return true;
      goFix(n - 1);
      return true;
    }
    // a URL with fix=<n> reopens that trace once the viewer is up, unless the shell already did (K3)
    const hashFix = new URLSearchParams(location.hash.replace(/^#/, '')).get('fix');
    if (hashFix) setTimeout(() => { if (st.active == null) openFix(hashFix); }, 0);

    // ------------------------------------------------------------ detail sections (every lens)
    function sectionHTML(t) {
      if (t.file != null) return fileSection(t.file);
      if (t.group != null) return groupSection(t.group);
      if (t.files) return filesSection(t.files);
      return '';
    }
    const fixChip = (i) => (i >= 0 ? ` <button type="button" class="linkbtn afchip" data-act="afix" data-i="${i}">Fix first #${i + 1}</button>` : '');
    const agentOriginBadge = (af) => `<span class="badge ${af.origin === 'rule-check' ? 'agent-rule' : 'agent-rev'}">${(af.origin === 'rule-check' ? 'Agent rule' : af.origin === 'agent-discovered' ? 'Beyond the metrics' : af.origin === 'reference' ? 'Reference architecture' : af.verdict ? 'Verdict: ' + af.verdict : 'LLM review')}</span>${af.source === 'both' ? ' <span class="badge" title="arch-agent and the reference architecture both found it">+ reference</span>' : ''}${af.impact ? ` <span class="badge" title="Impact and effort as arch-reference-agent's compare agent judged them">impact ${esc(af.impact)} · effort ${esc(af.effort || '-')}</span>` : ''}${af.candidate ? ` <span class="badge" title="Candidate of the reviewer's dossier and the signals that named it">${esc(af.candidate)}${af.signals && af.signals.length ? ' · ' + esc(af.signals.join(', ')) : ''}</span>` : ''}`;
    function agentItemsHTML(afs, showFiles) {
      if (!afs.length) return '';
      const renderOne = (af) => {
        const fi = agentFixIdx.has(af.id) ? agentFixIdx.get(af.id) : -1;
        const locs = af.at.slice(0, 3).map((v) => vrow(v.from, v.line, v.to !== v.from ? v.to : null, '', true)).join('');
        const cross = af.confirmedBy && af.confirmedBy.length ? `<div class="note">Confirmed by review (${esc(af.confirmedBy.join(', '))})</div>`
          : af.confirms && af.confirms.length ? `<div class="note">Confirms rule finding (${esc(af.confirms.join(', '))})</div>` : '';
        return `<div class="agent-item">
          <div class="agent-head">${agentOriginBadge(af)}${af.ruleId ? ` <span class="badge">${esc(af.ruleId)}</span>` : ''}${af.origin !== 'rule-check' ? ` <span class="note" style="display:inline">conf ${r2(af.confidence)}</span>` : ''}${fixChip(fi)}</div>
          <div class="agent-title">${esc(af.title)}</div>
          <div class="agent-why">${esc(af.explanation)}</div>
          ${af.suggestedFix ? `<div class="agent-fix"><b>Fix:</b> ${esc(af.suggestedFix)}</div>` : ''}
          ${cross}
          ${showFiles && locs ? `<div class="avrows">${locs}</div>` : (!showFiles && af.file != null ? `<div class="agent-where">${navFile(af.file)}</div>` : '')}
        </div>`;
      };
      const cap = showFiles ? 6 : 5;
      const head = afs.slice(0, cap).map(renderOne).join('');
      const rest = afs.slice(cap, 40).map(renderOne).join('');
      return `<div class="agent-list">${head}${rest ? `<details class="amore"><summary>Show all ${fmt(afs.length)}</summary>${rest}${afs.length > 40 ? `<div class="note">+${fmt(afs.length - 40)} more in arch-agent findings.json</div>` : ''}</details>` : ''}</div>`;
    }
    function fileSection(f) {
      if (!F.prod[f]) return `<h2>Architecture</h2><div class="note">${fTest[f] ? 'Test file' : 'Not production code'}: left out of the architecture metrics.</div>`;
      const g = godOf.get(f);
      const afs = agentByFile.get(f) || [];
      const outs = [], ins = [];
      A.rules.forEach((r) => r.pairs.forEach((p) => p.violations.forEach((v) => { if (v.from === f) outs.push({ r, p, v }); if (v.to === f) ins.push({ r, p, v }); })));
      // the Fix-first item traced to this file: its banner already gives the changes, the users and the position (K2)
      const traced = tracedFor({ file: f });
      const partner = traced && traced.kind === 'coupling' ? new Set(traced.at.flatMap((v) => [v.from, v.to])) : null;
      const coupled = (coupledOf.get(f) || []).map((i) => A.coupling[i]).filter((c) => !partner || !partner.has(c.a === f ? c.b : c.a));
      const fixI = traced ? -1 : A.fixFirst.findIndex((it) => it.file === f || it.at.some((v) => v.from === f));
      const hr = hotRank.indexOf(f);
      // one headline line; the full grid is collapsed below
      const facts = [];
      if (!traced) {
        if (A.history) facts.push(`${plural(F.revisions[f], 'change')} in ${A.history.months} months`);
        facts.push(`${plural(F.fanIn[f], 'file')} ${F.fanIn[f] === 1 ? 'depends' : 'depend'} on it`);
      }
      if (outs.length) facts.push(`<span class="viol">${plural(outs.length, 'import')} ${outs.length === 1 ? 'breaks' : 'break'} a repo rule</span>`);
      if (afs.length) facts.push(`<span class="agent">${plural(afs.length, 'agent finding')}</span>`);
      if (F.cycle[f] > 1) facts.push(`<span class="cyc">in an import cycle of ${fmt(F.cycle[f])} files</span>`);
      if (facts.length) facts[0] = facts[0].replace(/^(<span class="\w+">)?(\w)/, (m, sp, c) => (sp || '') + c.toUpperCase());
      // with the Churn colouring the churn block leads, so a click on a most-changed row lands on its evidence
      const churn = churnMode();
      let h = `${churn ? fileChurnHTML(f, 'h2') : ''}<h2>Architecture</h2>${facts.length || fixI >= 0 ? `<div class="aline">${facts.join(', ')}${fixChip(fixI)}</div>` : ''}`;
      let more = `<div class="stats">
          <div><div class="v">${fmt(F.fanIn[f])}</div><div class="k">files using it</div></div>
          <div><div class="v">${fmt(F.fanOut[f])}</div><div class="k">files it uses</div></div>
          <div><div class="v">${fmt(F.hub[f])}</div><div class="k">hub: the smaller of the two</div></div>
          <div><div class="v">${A.history ? fmt(F.revisions[f]) : '–'}</div><div class="k">changes in ${A.history ? A.history.months + ' months' : 'the window'}</div></div>
          <div><div class="v">${A.history ? fmt(F.authors[f]) : '–'}</div><div class="k">authors · main ${pct(F.mainShare[f])}</div></div>
          <div><div class="v">${r2(F.hotspot[f])}</div><div class="k">hotspot${hr >= 0 ? ' · #' + fmt(hr + 1) : ''}</div></div>
          <div><div class="v">${fmt(F.complexity[f])}</div><div class="k"${A.complexitySource === 'lizard' ? ' title="Sum of the cyclomatic complexity (CCN) of its functions, measured by lizard"' : ''}>${A.complexitySource === 'lizard' ? 'complexity · max ' + fmt(F.maxCcn[f]) + ' in ' + plural(F.functions[f], 'function') : 'lines of code (complexity proxy)'}</div></div>
          <div><div class="v" style="color:${outs.length ? VIOL : 'inherit'}">${fmt(outs.length)}</div><div class="k">rule-breaking imports · ${fmt(ins.length)} into it</div></div>
        </div>`;
      // grouping drift of the primary intended grouping: where its dependencies and its cluster say it belongs
      const dg = A.drift && A.drift.groupings.find((x) => x.id === A.drift.primary);
      if (dg && dg.files.own[f] >= 0 && dg.files.ownShare[f] >= 0) {
        const b = dg.files.best[f];
        more += `<div class="note">${dg.files.misplaced[f] ? '<span class="akind k-drift">Misplaced</span>' : 'Drift:'} ${pct(dg.files.ownShare[f])} of its dependencies are with its own module ${esc(dg.names[dg.files.own[f]])}${b >= 0 ? `, ${pct(dg.files.bestShare[f])} with ${esc(dg.names[b])}` : ''}; its cluster is mostly another module in ${pct(dg.files.away[f])} of the runs.</div>`;
      }
      const badges = [];
      if (F.abstract[f]) badges.push('<span class="badge">abstract: interfaces and abstract classes only</span>');
      if (g) badges.push(`<span class="badge">god class ${evLink(f, g.line, g.line > 1 ? 'line ' + g.line : fBase[f])} · ${g.wmc ?? '?'} weighted methods, ${g.atfd ?? '?'} foreign data accesses, ${g.tcc ?? '?'}% cohesion</span>`);
      if (badges.length) more += `<div class="chips">${badges.join(' ')}</div>`;
      h += `<details class="aall"><summary>All architecture metrics</summary>${more}</details>`;
      if (!churn) h += churnFold('achurn', CH[f] || 0, fileChurnHTML(f));
      const depRow = (x) => vrow(x.v.from, x.v.line, x.v.to, [A.rules.length > 1 ? `<span style="color:${VIOL}">${esc(x.r.id)}</span>` : '', 'module ' + esc(x.p.from) + ' → ' + esc(x.p.to)].filter(Boolean).join(' '), true);
      const capped = (rows, n) => rows.slice(0, n).join('') + (rows.length > n ? `<details class="amore"><summary>Show all ${fmt(rows.length)}</summary>${rows.slice(n, 200).join('')}${rows.length > 200 ? `<div class="note">+${fmt(rows.length - 200)} more in the full report</div>` : ''}</details>` : '');
      if (outs.length) h += `<h3 class="ah3">Imports that break a repo rule <span>${fmt(outs.length)}</span></h3><div class="avrows">${capped(outs.map(depRow), 6)}</div>`;
      if (ins.length) h += `<h3 class="ah3">Rule-breaking imports into it <span>${fmt(ins.length)}</span></h3><div class="avrows">${capped(ins.map(depRow), 4)}</div>`;
      if (afs.length) h += `<h3 class="ah3">Agent findings <span>${fmt(afs.length)}</span></h3>${agentItemsHTML(afs, true)}`;
      if (coupled.length) h += `<h3 class="ah3">Changes together with <span>no import between them</span></h3><div class="hlist">${colHead('shared commits', 'coupling')}${coupled.slice(0, 5).map((c) => { const o = c.a === f ? c.b : c.a; return `<div class="hrow" data-act="file" data-f="${o}"><span class="nm"><span class="fn">${esc(fBase[o])}</span><span class="fp">${esc(gname(fGroup[o]))}</span></span><span class="val">${fmt(c.shared)}</span><span class="aux">${pct(c.degree)}</span></div>`; }).join('')}</div>`;
      return h;
    }
    // noChurn: the panel already shows the module's churn (the module panel with the Churn colouring)
    function groupSection(gi, noChurn) {
      const lead = !noChurn && churnMode();
      const churnHead = lead ? groupChurnHTML(gi, 'h2') : '';
      const churnTail = noChurn || lead ? '' : churnFold('achurn', groupChurn[gi], groupChurnHTML(gi));
      if (gi >= NG) return `${churnHead}<h2>Architecture</h2><div class="note">Files outside every module have no module metrics. ${plural(groupViolOut[gi], 'rule-breaking import')} start here.</div>${churnTail}`;
      const g = A.groups[gi];
      const ags = agentByGroup.get(gi) || [];
      const mutual = A.mutual.filter((m) => m.a === gi || m.b === gi);
      const outPairs = [];
      for (let b = 0; b < K; b++) { const x = gpViol.get(gi * K + b); if (x) outPairs.push({ b, n: x.length }); }
      outPairs.sort((x, y) => y.n - x.n || x.b - y.b);
      // the panel frame already lists what the module uses and what uses it; a traced item's banner gives its position (K2)
      const fixI = tracedFor({ group: gi }) ? -1 : A.fixFirst.findIndex((it) => it.group === gi || (it.pair && it.pair.indexOf(gi) >= 0 && it.kind !== 'coupling'));
      const facts = [];
      if (groupViolOut[gi] || groupViolIn[gi]) facts.push(`<span class="viol">${plural(groupViolOut[gi], 'rule-breaking import')} out, ${fmt(groupViolIn[gi])} in</span>`);
      if (ags.length) facts.push(`<span class="agent">${plural(ags.length, 'agent finding')}</span>`);
      if (mutual.length) facts.push(`<span class="cyc">depends both ways with ${plural(mutual.length, 'module')}</span>`);
      if (facts.length) facts[0] = facts[0].replace(/^(<span class="\w+">)(\w)/, (m, sp, c) => sp + c.toUpperCase());
      let h = `${churnHead}<h2>Architecture</h2>${facts.length || fixI >= 0 ? `<div class="aline">${facts.join('; ')}${fixChip(fixI)}</div>` : ''}`;
      if (outPairs.length) h += `<h3 class="ah3">Rule-breaking imports out <span>by target module · imports</span></h3><div class="list">${outPairs.slice(0, 5).map((x) => `<div class="it" data-act="gedge" data-a="${gi}" data-b="${x.b}"><span class="n">${esc(gname(x.b))}</span><span class="c">${fmt(x.n)}</span></div>`).join('')}</div>`;
      if (ags.length) h += `<h3 class="ah3">Agent findings <span>${fmt(ags.length)}</span></h3>${agentItemsHTML(ags, false)}`;
      h += `<details class="aall"><summary>All architecture metrics</summary>
        <div class="stats">
          <div><div class="v">${fmt(g.ca)}</div><div class="k">Ca · files outside using it</div></div>
          <div><div class="v">${fmt(g.ce)}</div><div class="k">Ce · files outside it uses</div></div>
          <div><div class="v">${r2(g.instability)}</div><div class="k">instability I = Ce / (Ca + Ce)</div></div>
          <div><div class="v">${r2(g.abstractness)}</div><div class="k">abstractness A: share of interfaces</div></div>
          <div><div class="v">${r2(g.distance)}</div><div class="k">distance D = |A + I − 1|</div></div>
          <div><div class="v" style="color:${groupViolOut[gi] ? VIOL : 'inherit'}">${fmt(groupViolOut[gi])}</div><div class="k">rule-breaking imports out · ${fmt(groupViolIn[gi])} in</div></div>
        </div>
        ${mutual.length ? `<h3 class="ah3">Depends both ways with <span>imports to cut · other way</span></h3><div class="list">${mutual.slice(0, 8).map((m) => { const o = m.a === gi ? m.b : m.a; return `<div class="it" data-act="gedge" data-a="${m.cutFrom}" data-b="${m.cutTo}"><span class="n">${esc(gname(o))} <span class="badge cycle">cut ${esc(gname(m.cutFrom))} → ${esc(gname(m.cutTo))}</span></span><span class="c">${fmt(m.cut.length)} · ${fmt(m.cutFrom === m.a ? m.ba : m.ab)}</span></div>`; }).join('')}</div>` : ''}
      </details>${churnTail}`;
      return h;
    }
    function filesSection(files) {
      let viol = 0, hot = 0, best = -1, cyc = 0, lines = 0, added = 0, deleted = 0, changed = 0, prod = 0;
      const seenAg = new Set(), afs = [];
      for (const f of files) {
        viol += F.violationsOut[f]; if (F.hotspot[f] > hot) { hot = F.hotspot[f]; best = f; } if (F.cycle[f] > 1) cyc++;
        for (const af of agentByFile.get(f) || []) if (!seenAg.has(af.id)) { seenAg.add(af.id); afs.push(af); }
        if (churnOK(f)) { prod++; if (CH[f] > 0) { changed++; lines += CH[f]; if (SPLIT) { added += F.added[f]; deleted += F.deleted[f]; } } }
      }
      const facts = [];
      if (viol) facts.push(`<span class="viol">${plural(viol, 'rule-breaking import')}</span>`);
      if (afs.length) facts.push(`<span class="agent">${plural(afs.length, 'agent finding')}</span>`);
      if (best >= 0) facts.push(`top hotspot ${navFile(best)} (${r2(hot)})`);
      if (cyc) facts.push(`<span class="cyc">${plural(cyc, 'file')} in import cycles</span>`);
      const churn = churnMode();
      const block = (hd) => (prod ? churnBlock(lines, added, deleted, [fmt(changed), `of ${fmt(prod)} production files changed`], seriesOf(files), '', hd) : '');
      return `${churn ? block('h2') : ''}<h2>Architecture</h2><div class="aline">${facts.join(' · ') || 'No rule breaks, hotspots or import cycles here.'}</div>${afs.length ? `<h3 class="ah3">Agent findings <span>${fmt(afs.length)}</span></h3>${agentItemsHTML(afs, false)}` : ''}${!churn && prod ? churnFold('achurn', lines, block()) : ''}`;
    }

    // ------------------------------------------------------------ selection, tooltips, actions
    // import rows sorted by path, the folder printed once per run of rows that share it
    function dirRows(vs, mk) {
      let prev = null;
      return vs.map((v) => {
        const d = fDir[v.from], hd = d !== prev ? `<div class="avdir">${esc(ctx.shortDir(d, 60))}</div>` : '';
        prev = d;
        return hd + mk(v);
      }).join('');
    }
    const byPath = (x, y) => (fPath[x.from] < fPath[y.from] ? -1 : fPath[x.from] > fPath[y.from] ? 1 : x.line - y.line || x.to - y.to);
    const EV_ROWS = 10;
    function cappedRows(vs, mk) {
      const all = vs.slice().sort(byPath), rest = all.slice(EV_ROWS, 400);
      return `<div class="avrows">${dirRows(all.slice(0, EV_ROWS), mk)}${rest.length ? `<details class="amore"><summary>Show all ${fmt(all.length)}</summary>${dirRows(rest, mk)}${all.length > 400 ? `<div class="note">+${fmt(all.length - 400)} more in the full report</div>` : ''}</details>` : ''}</div>`;
    }
    function edgeEvidence(a, b) {
      const vs = gpViol.get(a * K + b) || [];
      const ci = cutOf.get(a * K + b);
      if (!vs.length && ci == null) return false;
      S.edgePanel = null;
      S.redraw = () => edgeEvidence(a, b);
      const banner = bannerHTML({ edge: [a, b] });
      let h = banner;
      // the sub line says what the sections below hold, so their headings carry no count
      const facts = [];
      if (ci != null) facts.push(`${plural(A.mutual[ci].cut.length, 'import')} to cut`);
      if (vs.length) facts.push(`${fmt(vs.length)} ${vs.length === 1 ? 'breaks' : 'break'} a repo rule`);
      h += head('dependency', `${esc(gname(a))} → ${esc(gname(b))}`, facts.join(' · '));
      h += `<div class="actions"><button class="btn" data-act="ledges" data-a="${a}" data-b="${b}">All imports</button></div>`;
      if (vs.length) h += `<h2>Imports that break a repo rule</h2>${cappedRows(vs, (v) => vrow(v.from, v.line, v.to, ruleTag(v.rule), true))}`;
      if (ci != null) {
        const m = A.mutual[ci];
        h += `<h2>Imports to cut</h2>`;
        // the banner of a traced cycle already says what the cut does
        if (!banner) h += `<div class="note">${esc(gname(m.a))} and ${esc(gname(m.b))} depend on each other (${fmt(m.cutFrom === m.a ? m.ab : m.ba)} imports this way, ${fmt(m.cutFrom === m.a ? m.ba : m.ab)} the other). Removing these imports breaks the cycle.</div>`;
        h += cappedRows(m.cut, (v) => vrow(v.from, v.line, v.to, '', true));
      }
      ctx.setPanel(h);
      return true;
    }
    function onSelect(ele) {
      if (!ele || (ele.empty && ele.empty())) return false;
      if (ele.isEdge()) { const p = edgePair(ele); return p ? edgeEvidence(p[0], p[1]) : false; }
      // a module: what to fix in it first; "Module details" leads to the Map panel
      if (ele.isNode() && ele.hasClass('grp') && !ele.hasClass('others')) {
        const gi = ele.data('gi');
        if (gi != null && gi >= 0 && gi < NG) { groupPanel(gi); return true; }
      }
      return false;
    }
    function tooltipHTML(t) {
      if (t.isEdge()) {
        const p = edgePair(t);
        if (!p) return '';
        const n = (gpViol.get(p[0] * K + p[1]) || []).length, ci = cutOf.get(p[0] * K + p[1]);
        return [n ? `<span style="color:${VIOL}">${plural(n, 'rule-breaking import')}</span>` : '', ci != null ? `<span style="color:${CUT}">cut ${plural(A.mutual[ci].cut.length, 'import')} to break the cycle</span>` : ''].filter(Boolean).join(' · ');
      }
      if (t.hasClass('grp')) {
        const gi = t.data('gi');
        if (st.metric === 'churn' && H) return (groupLoc[gi] > 0 && gi < NG ? `churn score <b>${rate(groupRate[gi])}</b> per 100 lines of code · ` : '') + churnTip(groupChurn[gi], gi < NG ? `${fmt(groupChanged[gi])} of ${fmt(A.groups[gi].files)} code files changed` : plural(groupChanged[gi], 'file') + ' changed, not ranked', groupAdded[gi], groupDeleted[gi]);
        if (gi >= NG) return '';
        const g = A.groups[gi];
        const agn = (agentByGroup.get(gi) || []).length;
        return `used by <b>${fmt(g.ca)}</b> files outside${groupFix[gi] ? ` · priority ${r2(groupFix[gi])}` : ''}${groupViolOut[gi] ? ` · <span style="color:${VIOL}">${fmt(groupViolOut[gi])} rule-breaking imports</span>` : ''}${agn ? ` · <span style="color:${AGENT}">${plural(agn, 'agent finding')}</span>` : ''}`;
      }
      if (t.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[t.data('ui')];
        if (!u) return '';
        if (u.kind === 'file') {
          const f = u.f;
          if (!F.prod[f]) return '<span class="m">not production code</span>';
          if (st.metric === 'churn' && H) return fGen[f] ? '<span class="m">generated code: left out of churn</span>' : churnTip(CH[f] || 0, plural(REV[f] || 0, 'change') + (WEIGHT != null && NEW[f] > 0 ? ` · new file, score ${fmt(CHS[f])}` : ''), SPLIT ? F.added[f] : 0, SPLIT ? F.deleted[f] : 0);
          const agn = (agentByFile.get(f) || []).length;
          return `hotspot <b>${r2(F.hotspot[f])}</b> · ${fmt(F.revisions[f])} changes · used by ${fmt(F.fanIn[f])} files${F.violationsOut[f] ? ` · <span style="color:${VIOL}">${fmt(F.violationsOut[f])} rule-breaking imports</span>` : ''}${agn ? ` · <span style="color:${AGENT}">${plural(agn, 'agent finding')}</span>` : ''}`;
        }
        const files = unitFiles(u);
        if (st.metric === 'churn' && H) {
          let c = 0, n = 0, a = 0, d = 0;
          for (const f of files) if (churnOK(f) && CH[f] > 0) { c += CH[f]; n++; if (SPLIT) { a += F.added[f]; d += F.deleted[f]; } }
          return churnTip(c, plural(n, 'file') + ' changed', a, d);
        }
        let v = 0;
        for (const f of files) v += F.violationsOut[f];
        return v ? `<span style="color:${VIOL}">${plural(v, 'rule-breaking import')}</span>` : '';
      }
      return '';
    }
    function churnTip(lines, rest, a, d) {
      return `<b>${fmt(lines)}</b> changed lines${SPLIT && lines ? ` (${plusMinus(a, d)})` : ''} · ${rest} · ${windowText()}${H && H.truncated ? ` · <span style="color:${CUT}">undercounted</span>` : ''}`;
    }
    function redrawKeep(top) {
      const y = ctx.panel.scrollTop;
      if (S.redraw) S.redraw(); else defaultPanel();
      ctx.panel.scrollTop = top ? 0 : y;
    }
    function act(name, el) {
      if (name === 'afix') { goFix(+el.dataset.i); return true; }
      if (name === 'aback') { backToList(); return true; }
      if (name === 'anav') { step(+el.dataset.d); return true; }
      if (name === 'aln') return true;  // a code link: the browser opens it
      if (name === 'aclopen') { openTraceClusters(); return true; }
      if (name === 'akind' || name === 'ahead') {
        const k = el.dataset.k || null;
        const off = name === 'ahead' && st.kind === k;
        st.kind = off ? null : k;
        st.fixLimit = 5;
        if (name === 'ahead') setColour(off ? 'fix' : el.dataset.m || 'fix', true);
        redrawKeep(false);
        return true;
      }
      if (name === 'areport') { if (ctx.metricsPage) ctx.metricsPage.open('summary'); return true; }
      if (name === 'aset') {
        const k = el.dataset.k, v = el.dataset.v;
        if (k === 'metric') { setColour(v); return true; }
        if (k === 'fixLimit') st.fixLimit = +v;
        else if (k === 'groupLimit') st.groupLimit = +v;
        else if (k === 'churnLimit' || k === 'churnGroupLimit' || k === 'churnHereLimit') st[k] = +v;
        redrawKeep(false);
        if (ctx.touch) ctx.touch();
        return true;
      }
      if (name === 'ledges') { ctx.showEdgePanelFor('ge:' + el.dataset.a + ':' + el.dataset.b); return true; }
      if (name === 'lstruct') { ctx.showGroupPanel(+el.dataset.g); return true; }
      return false;
    }

    return {
      paint, clear, legendHTML, defaultPanel, onSelect, customFocus, tooltipHTML, act, sectionHTML, bannerHTML, goFix, activeFix, openFix,
      get metric() { return st.metric; },
      get active() { return st.active; },
      // the hash parameter metric=<id> (lenses.js, standalone); churn and hotspots need git history
      setMetric(m) { if (METRICS.some((x) => x.id === m) && !needsHistory(m)) { st.metric = m; scale = null; } },
      question: 'What to fix first, and why?',
    };
  }

  /* Without a findings layer: Map (structure) and Fix first (arch), exposing the hook interface of lenses.js.
   * The top bar (app.js) renders the view navigation from lensIds and calls setLens; keys 1 and 2 still switch. */
  function standalone(ctx, AC) {
    const { cy, S } = ctx;
    const LENSES = [{ id: 'structure', name: 'Structure' }, { id: 'arch', name: 'Architecture', q: AC.question }];
    const H = new URLSearchParams(location.hash.replace(/^#/, ''));
    // with no lens in the hash: Fix first, the landing view
    const st = { lens: H.get('lens') === 'structure' ? 'structure' : 'arch' };
    if (H.get('metric')) AC.setMetric(H.get('metric'));
    const on = () => st.lens === 'arch';
    function setLens(id) {
      if (id === st.lens || !LENSES.some((l) => l.id === id)) return;
      st.lens = id;
      if (ctx.lensChanged) ctx.lensChanged(id);
      ctx.refocus(); paint(); ctx.renderCrumbs();
      const sel = cy.$(':selected');
      if (sel.nonempty()) ctx.panelFor(sel[0]); else ctx.showDefaultPanel();
      touch();
    }
    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA'))) return;
      if (ev.key === '1' || ev.key === '2') { setLens(LENSES[+ev.key - 1].id); ev.preventDefault(); }
    });
    function paint() { if (on()) AC.paint(); else { AC.clear(); ctx.labels(); } }
    let timer = 0;
    function touch() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const p = new URLSearchParams(location.hash.replace(/^#/, ''));
        p.set('lens', st.lens);
        if (on()) p.set('metric', AC.metric); else p.delete('metric');
        // a traced Fix-first item is its own deep link (contract K3): fix=<1-based index> instead of sel
        const fix = on() && AC.activeFix ? AC.activeFix() : null;
        if (fix) { p.set('fix', String(fix)); p.delete('sel'); } else p.delete('fix');
        if (S.hideTests) p.delete('tests'); else p.set('tests', 'show');  // tests are hidden by default
        const h = '#' + p.toString();
        if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { location.replace(h); } }
      }, 120);
    }
    return {
      get lens() { return st.lens; },
      lensIds: LENSES.map((l) => l.id),
      setLens,
      paint,
      legendHTML: () => (on() ? AC.legendHTML() : null),
      questionHTML: () => '',
      defaultPanel: () => (on() ? AC.defaultPanel() : false),
      onSelect: (e) => (on() ? AC.onSelect(e) : false),
      customFocus: (e) => (on() ? AC.customFocus(e) : false),
      findingsHTML: () => '',
      tooltipHTML: (t) => (on() ? AC.tooltipHTML(t) : ''),
      act: (n, el) => AC.act(n, el),
      selectionChanged: touch,
      escape: () => false,
      restore() {
        const fix = parseInt(H.get('fix') || '', 10);
        if (fix >= 1 && on() && AC.openFix) { AC.openFix(fix); touch(); return; }
        const sel = H.get('sel') || '';
        if (sel.startsWith('f:')) { const f = ctx.fPath.indexOf(sel.slice(2)); if (f >= 0) ctx.jumpToFile(f); }
        touch();
      },
      touch,
      structureChanged() { touch(); },
      wideFit: () => on(),
    };
  }

  window.DepgraphArch = { create, standalone, STYLE, METRICS };
})();

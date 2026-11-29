/* depgraph Reference page (key R): the current architecture next to the reference architecture of an arch-reference-agent
 * run (the viewer data's "reference" block, built with --reference), both drawn as layered architecture diagrams with
 * the same grammar (assets/archdiagram.js, laid out by ELK), the mapping from current to target modules, the gaps with
 * their ranked findings and file:line evidence, and the target design itself. Plain browser JS, loaded after
 * archdiagram.js and metrics.js and before app.js. The current module graph is computed here from the graph data: the
 * developers' declared modules when the build has them, else the feature groups, production code only, limited to the
 * modules the reference names (the analysed part).
 * window.DepgraphReference.create(ctx) returns { open(tab), close(), toggle(), isOpen(), hashParams(p) } or null without
 * a "reference" block; window.DepgraphReference.model(D) is pure and tested in node (tests/reference.test.ts).
 * State in the URL hash: page=reference, rt = tab. */
(function (root) {
  'use strict';

  const TABS = [
    { id: 'compare', name: 'Diagrams' },
    { id: 'mapping', name: 'Mapping' },
    { id: 'gaps', name: 'Gaps' },
    { id: 'design', name: 'Target design' },
  ];
  const SEV = { high: 3, medium: 2, low: 1 };
  const ACTION_COL = { keep: '#6cc0a0', rename: '#9aa8ba', split: '#5b9cf0', 'move-parts': '#c39be8', dissolve: '#e8833a', merge: '#e8b45a' };
  const ACTION_TXT = { keep: 'keep', rename: 'rename', split: 'split', 'move-parts': 'move parts', dissolve: 'dissolve', merge: 'merge' };
  const KIND_COL = { platform: '#5b9cf0', feature: '#6cc0a0', 'shared-kernel': '#c39be8', integration: '#e8b45a', application: '#8fa3bf', peripheral: '#9aa3ad' };
  const actionCol = (a) => ACTION_COL[a] || '#98a1ac';
  const kindCol = (k) => KIND_COL[k] || '#98a1ac';
  const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const K = (a, b) => a + '\u0000' + b;

  /** The comparison model: current and target module graphs, the mapping between them, the gaps and the summary. */
  function model(D) {
    const R = D.reference;
    if (!R) return null;
    const canon = new Map();
    const addCur = (s) => { const k = norm(s); if (k && !canon.has(k)) canon.set(k, s); };
    R.mapping.forEach((m) => addCur(m.current));
    R.modules.forEach((m) => m.current.forEach(addCur));
    R.forbidden.forEach((f) => { addCur(f.from); addCur(f.to); });
    const declared = !!D.modules;
    const NF = D.files.path.length;
    const groupKey = D.groups.map((g) => (canon.has(norm(g.id)) ? norm(g.id) : canon.has(norm(g.name)) ? norm(g.name) : null));
    const keyOf = new Array(NF);
    const outside = new Set();
    for (let f = 0; f < NF; f++) {
      let k = null, raw = null;
      if (declared) { const mi = D.modules.file_module[f]; if (mi >= 0) { raw = D.modules.names[mi]; k = norm(raw); } }
      else { const gi = D.files.group[f]; if (gi >= 0) { raw = D.groups[gi].id; k = groupKey[gi]; } }
      const prod = !D.files.test[f] && !D.files.generated[f];
      if (prod && raw != null && !(k && canon.has(k))) outside.add(raw);
      keyOf[f] = prod && k && canon.has(k) ? k : null;
    }
    const cur = new Map();
    for (const [k, name] of canon) cur.set(k, { key: k, name, files: 0, loc: 0, action: null, detail: '', targets: [], gaps: [], group: -1 });
    for (let f = 0; f < NF; f++) { const k = keyOf[f]; if (k) { const c = cur.get(k); c.files++; c.loc += D.files.code[f]; } }
    if (!declared) D.groups.forEach((g, gi) => { const k = groupKey[gi]; if (k && cur.has(k)) cur.get(k).group = gi; });
    // current module dependencies with their import lines
    const pairs = new Map();
    const E = D.edges, NE = E.from.length;
    for (let e = 0; e < NE; e++) {
      const a = keyOf[E.from[e]], b = keyOf[E.to[e]];
      if (!a || !b || a === b) continue;
      const k = K(a, b);
      let p = pairs.get(k);
      if (!p) pairs.set(k, (p = { from: a, to: b, imports: 0, at: [], forbidden: null }));
      p.imports++;
      if (p.at.length < 60) p.at.push([E.from[e], E.line[e], E.to[e]]);
    }
    const forb = new Map(R.forbidden.map((f) => [K(norm(f.from), norm(f.to)), f]));
    for (const p of pairs.values()) { p.forbidden = forb.get(K(p.from, p.to)) || null; p.at.sort((x, y) => D.files.path[x[0]].localeCompare(D.files.path[y[0]]) || x[1] - y[1]); }
    // target modules and the mapping
    const tgt = R.modules.map((m, i) => Object.assign({}, m, { i, currents: [], gaps: [], merged: false }));
    const tBy = new Map(tgt.map((t) => [norm(t.name), t]));
    const links = [], seen = new Set(), unresolved = [];
    const link = (c, t, action) => {
      const k = K(c.key, t.i);
      if (seen.has(k)) return;
      seen.add(k); links.push({ c: c.key, t: t.i, action }); c.targets.push(t.i); t.currents.push(c.key);
    };
    for (const m of R.mapping) {
      const c = cur.get(norm(m.current)); if (!c) continue;
      c.action = m.action; c.detail = m.detail;
      for (const tn of m.target) { const t = tBy.get(norm(tn)); if (t) link(c, t, m.action); else unresolved.push(tn); }
    }
    for (const t of tgt) for (const cn of t.current) { const c = cur.get(norm(cn)); if (c) link(c, t, c.action || 'keep'); }
    tgt.forEach((t) => { t.merged = t.currents.length > 1; });
    // target dependencies: allowed ones, and whether the current code already has an import between their modules
    const tEdges = [];
    for (const t of tgt) for (const dn of t.may_depend_on) {
      const u = tBy.get(norm(dn));
      if (!u || u === t) continue;
      let exists = false;
      for (const a of t.currents) for (const b of u.currents) if (a === b || pairs.has(K(a, b))) exists = true;
      tEdges.push({ from: t.i, to: u.i, fresh: !exists });
    }
    // gaps: the modules they name (current or target), and their ranked findings
    const ranked = R.ranked || [];
    const gaps = R.gaps.map((g) => {
      const rk = ranked.filter((r) => r.gap_ids.indexOf(g.id) >= 0).sort((a, b) => a.rank - b.rank);
      const cs = [], ts = [];
      for (const m of g.modules) { const k = norm(m); if (cur.has(k)) cs.push(k); if (tBy.has(k)) ts.push(tBy.get(k).i); }
      return Object.assign({}, g, { ranked: rk, best: rk.length ? rk[0].rank : Infinity, curs: cs, tgts: ts });
    }).sort((a, b) => (SEV[b.severity] || 0) - (SEV[a.severity] || 0) || a.best - b.best || a.id.localeCompare(b.id, undefined, { numeric: true }));
    for (const g of gaps) { g.curs.forEach((k) => cur.get(k).gaps.push(g.id)); g.tgts.forEach((i) => tgt[i].gaps.push(g.id)); }
    // the reference projected onto today's files: current_files and current_symbols of the target modules (assign phase);
    // without them a current module that becomes one target module gives it all its files, the others stay unassigned
    const pathIdx = new Map(D.files.path.map((p, i) => [p, i]));
    const fileTarget = new Int32Array(NF).fill(-1);
    const symCount = new Map();
    const projected = tgt.some((t) => (t.current_files && t.current_files.length) || (t.current_symbols && t.current_symbols.length));
    if (projected) {
      tgt.forEach((t) => {
        (t.current_files || []).forEach((p) => { const f = pathIdx.get(p); if (f != null && keyOf[f]) fileTarget[f] = t.i; });
        (t.current_symbols || []).forEach((s) => { const f = pathIdx.get(s.path); if (f == null || !keyOf[f]) return; const m = symCount.get(f) || symCount.set(f, new Map()).get(f); m.set(t.i, (m.get(t.i) || 0) + 1); });
      });
      for (const [f, m] of symCount) if (fileTarget[f] < 0) fileTarget[f] = [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    } else {
      for (let f = 0; f < NF; f++) { const k = keyOf[f]; if (!k) continue; const c = cur.get(k); if (c.targets.length === 1) fileTarget[f] = c.targets[0]; }
    }
    // fragments: the part of a current module that becomes one target module (t = -1: not assigned)
    const frags = new Map();
    const fragOf = (k, t) => { const id = k + '\u0000' + t; let x = frags.get(id); if (!x) frags.set(id, (x = { id, c: k, t, files: 0, loc: 0, shared: 0 })); return x; };
    // with a projection the assign phase placed every file of the analysed part, so a file it left out is outside the
    // part (client code of a server module, say) and is not drawn
    const inPart = (f) => !!keyOf[f] && (!projected || fileTarget[f] >= 0);
    for (let f = 0; f < NF; f++) {
      const k = keyOf[f]; if (!inPart(f)) continue;
      const split = symCount.get(f);
      if (split && split.size > 1) { for (const t of split.keys()) { const x = fragOf(k, t); x.files++; x.shared++; x.loc += Math.round(D.files.code[f] * split.get(t) / [...split.values()].reduce((s, v) => s + v, 0)); } }
      else { const x = fragOf(k, fileTarget[f]); x.files++; x.loc += D.files.code[f]; }
    }
    const allowed = new Set(tEdges.map((e) => e.from + '>' + e.to));
    const fpairs = new Map();
    for (let e = 0; e < NE; e++) {
      const a = keyOf[E.from[e]], b = keyOf[E.to[e]];
      if (!inPart(E.from[e]) || !inPart(E.to[e])) continue;
      const ta = fileTarget[E.from[e]], tb = fileTarget[E.to[e]];
      const fa = a + '\u0000' + ta, fb = b + '\u0000' + tb;
      if (fa === fb) continue;
      const id = fa + '\u0001' + fb;
      let p = fpairs.get(id);
      if (!p) fpairs.set(id, (p = { from: fa, to: fb, ta, tb, imports: 0, at: [], forbidden: ta >= 0 && tb >= 0 && ta !== tb && !allowed.has(ta + '>' + tb), cycle: false }));
      p.imports++;
      if (p.at.length < 60) p.at.push([E.from[e], E.line[e], E.to[e]]);
    }
    for (const p of fpairs.values()) { p.cycle = fpairs.has(p.to + '\u0001' + p.from); p.at.sort((x, y) => D.files.path[x[0]].localeCompare(D.files.path[y[0]]) || x[1] - y[1]); }
    const fedges = [...fpairs.values()].sort((a, b) => b.imports - a.imports || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    let inScope = 0, placed = 0;
    for (let f = 0; f < NF; f++) if (inPart(f)) { inScope++; if (fileTarget[f] >= 0) placed++; }
    const curList = [...cur.values()].filter((c) => c.files > 0 || c.action).sort((a, b) => b.loc - a.loc || a.name.localeCompare(b.name));
    const edges = [...pairs.values()].sort((a, b) => b.imports - a.imports || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    const actions = {};
    for (const c of curList) if (c.action) actions[c.action] = (actions[c.action] || 0) + 1;
    const sev = {};
    for (const g of gaps) sev[g.severity] = (sev[g.severity] || 0) + 1;
    const summary = {
      curModules: curList.length, tgtModules: tgt.length, outside: outside.size,
      curDeps: edges.length, curImports: edges.reduce((s, e) => s + e.imports, 0),
      tgtDeps: tEdges.length, fresh: tEdges.filter((e) => e.fresh).length,
      forbidden: R.forbidden.length, forbiddenImports: R.forbidden.reduce((s, f) => s + f.imports, 0),
      forbiddenSeen: edges.filter((e) => e.forbidden).length,
      actions, merged: tgt.filter((t) => t.merged).length, newTargets: tgt.filter((t) => !t.currents.length).length,
      gaps: gaps.length, sev, interfaceGaps: gaps.filter((g) => g.kind === 'interface').length,
      ranked: ranked.length, rankedFromReference: ranked.filter((r) => r.source === 'reference' || r.source === 'both').length,
      projected, files: inScope, placedFiles: placed, fragments: frags.size, fragmentDeps: fedges.length,
      fragmentForbidden: fedges.filter((e) => e.forbidden).length, fragmentForbiddenImports: fedges.filter((e) => e.forbidden).reduce((s, e) => s + e.imports, 0), fragmentCycles: fedges.filter((e) => e.cycle).length,
    };
    return { R, declared, cur, curList, edges, tgt, tBy, tEdges, links, unresolved, gaps, summary, keyOf, fileTarget, fileSplit: symCount, frags, fedges };
  }

  function create(ctx) {
    const { D, esc, fmt, fPath } = ctx;
    if (!D.reference || !root.DepgraphDiagram) return null;
    const page = document.getElementById('refPage');
    if (!page) return null;
    const M = model(D);
    const R = M.R;
    const DG = root.DepgraphDiagram;
    const H = new URLSearchParams(location.hash.replace(/^#/, ''));
    const st = { open: false, built: false, tab: TABS.some((t) => t.id === H.get('rt')) ? H.get('rt') : 'compare', sel: null };
    const gapById = new Map(M.gaps.map((g) => [g.id, g]));
    const fileIdx = new Map(fPath.map((p, i) => [p, i]));
    const A = D.arch;
    const plural = (n, w) => fmt(n) + ' ' + w + (n === 1 ? '' : 's');
    const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

    // ------------------------------------------------------------ code and graph links
    const webP = (p, line) => (A && A.sourceBase ? A.sourceBase + p.split('/').map(encodeURIComponent).join('/') + (line > 1 ? '#L' + line : '') : null);
    const vsP = (p, line) => (D.repo && D.repo.root ? 'vscode://file' + encodeURI(D.repo.root.replace(/\/$/, '') + '/' + p) + ':' + (line || 1) : null);
    const base = (p) => p.split('/').pop();
    function locHTML(p, line, end, note) {
      const u = webP(p, line) || vsP(p, line);
      const lbl = esc(base(p)) + (line ? ':' + line + (end && end > line ? '–' + end : '') : '');
      const fi = fileIdx.get(p);
      return '<div class="rloc">' + (u ? '<a class="mcode" href="' + esc(u) + '" target="_blank" rel="noopener" title="Open ' + esc(p) + (line ? ':' + line : '') + (webP(p, line) ? ' on GitHub at the analysed commit' : ' in VS Code') + '">' + lbl + '</a>' : '<span>' + lbl + '</span>')
        + (note ? ' <span class="rmuted">' + note + '</span>' : '')
        + (fi != null ? ' <a class="rgo" data-ract="file" data-f="' + fi + '" title="Show ' + esc(p) + ' on the graph">graph</a>' : '')
        + '<small>' + esc(p.split('/').slice(0, -1).join('/')) + '</small></div>';
    }
    const curLink = (k) => { const c = M.cur.get(k); return c ? '<a class="rlnk" data-ract="cur" data-k="' + esc(k) + '">' + esc(c.name) + '</a>' : esc(k); };
    const tgtLink = (i) => '<a class="rlnk t" data-ract="tgt" data-i="' + i + '" style="--c:' + kindCol(M.tgt[i].kind) + '">' + esc(M.tgt[i].name) + '</a>';
    const gapLink = (g) => '<a class="rlnk g" data-ract="gap" data-g="' + esc(g.id) + '"><span class="rsev ' + esc(g.severity) + '">' + esc(g.severity) + '</span>' + esc(g.title) + '</a>';
    const actChip = (a) => '<span class="ract" style="--c:' + actionCol(a) + '">' + esc(ACTION_TXT[a] || a) + '</span>';
    const kindChip = (k) => '<span class="ract" style="--c:' + kindCol(k) + '">' + esc(k) + '</span>';

    // ------------------------------------------------------------ the two architecture diagrams
    const dia = { all: false, stacked: false, zoom: { current: 'fit', reference: 'fit' }, spec: {}, laid: {}, busy: null };
    function sets(s) {
      if (!s) return null;
      const cs = new Set(), ts = new Set();
      const addCur = (k) => { if (!M.cur.has(k)) return; cs.add(k); M.cur.get(k).targets.forEach((i) => ts.add(i)); };
      const addTgt = (i) => { ts.add(i); M.tgt[i].currents.forEach((k) => cs.add(k)); };
      if (s.t === 'cur') addCur(s.k);
      else if (s.t === 'link') { cs.add(s.k); ts.add(s.i); }
      else if (s.t === 'tgt') addTgt(s.i);
      else if (s.t === 'edge') { addCur(s.a); addCur(s.b); }
      else if (s.t === 'tedge') { addTgt(s.a); addTgt(s.b); }
      else if (s.t === 'gap') { const g = gapById.get(s.g); g.curs.forEach(addCur); g.tgts.forEach((i) => ts.add(i)); }
      else if (s.t === 'fedge') { const e = M.fedges[s.j]; for (const id of [e.from, e.to]) { const [k, t] = id.split('\u0000'); cs.add(k); if (+t >= 0) ts.add(+t); } }
      else if (s.t === 'ext') R.externals[s.j].used_by.forEach((u) => { const k = norm(u); if (M.tBy.has(k)) addTgt(M.tBy.get(k).i); else addCur(k); });
      return { cs, ts };
    }
    const sameRef = (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
    function nodeOn(ref, S) {
      if (!ref) return false;
      if (ref.t === 'cur') return S.cs.has(ref.k);
      if (ref.t === 'link') return S.cs.has(ref.k) && S.ts.has(ref.i);
      if (ref.t === 'tgt') return S.ts.has(ref.i);
      if (ref.t === 'ext') return !!st.sel && st.sel.t === 'ext' && st.sel.j === ref.j;
      return false;
    }
    function highlight() {
      const S = sets(st.sel);
      for (const side of ['current', 'reference']) {
        const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
        const sp = dia.spec[side];
        if (!host || !sp) continue;
        const byId = new Map(DG.allNodes(sp).map((n) => [n.id, n]));
        const on = new Set();
        host.querySelectorAll('.anode').forEach((el) => {
          const n = byId.get(el.dataset.id);
          const x = !!S && nodeOn(n && n.ref, S);
          if (x) on.add(el.dataset.id);
          el.classList.toggle('hl', x);
          el.classList.toggle('dim', !!S && !x);
        });
        const eById = new Map(sp.edges.map((e) => [e.id, e]));
        host.querySelectorAll('.aedge').forEach((el) => {
          const e = eById.get(el.dataset.id);
          const sel = !!e && sameRef(e.ref, st.sel);
          const x = !!S && !!e && (sel || (on.has(e.from) && on.has(e.to)));
          el.classList.toggle('hl', x);
          el.classList.toggle('sel', sel);
          el.classList.toggle('dim', !!S && !x);
        });
      }
    }
    function paneHTML(side) {
      const z = dia.zoom[side];
      return '<div class="rdpane" data-side="' + side + '"><header><b>' + (side === 'current' ? 'Current' : 'Reference') + '</b><span class="rdinfo"></span>'
        + '<span class="rdtools"><button type="button" class="ghost sm" data-ract="zoom" data-z="out" data-side="' + side + '" title="Zoom out (or Option + scroll)">−</button><button type="button" class="ghost sm" data-ract="zoom" data-z="in" data-side="' + side + '" title="Zoom in (or Option + scroll); drag to pan">+</button><button type="button" class="ghost sm" data-ract="zoom" data-z="fit" data-side="' + side + '" title="Fit the diagram to the pane">Fit</button><button type="button" class="ghost sm" data-ract="fs" data-side="' + side + '" title="Show this diagram full screen (Escape leaves)">Full screen</button><i class="rdsep"></i>'
        + '<button type="button" class="ghost sm" data-ract="export" data-side="' + side + '" data-fmt="svg" title="Download the diagram as SVG (dark, as shown)">SVG</button>'
        + '<button type="button" class="ghost sm" data-ract="export" data-side="' + side + '" data-fmt="svg-light" title="Download the diagram as SVG on white, for slides">SVG light</button>'
        + '<button type="button" class="ghost sm" data-ract="export" data-side="' + side + '" data-fmt="png" title="Download the diagram as PNG (2x)">PNG</button></span></header>'
        + '<div class="rdscroll" data-side="' + side + '"><p class="rmuted rdwait">Laying out with ELK…</p></div></div>';
    }
    function drawDiagrams() {
      if (!root.ELK) { page.querySelectorAll('.rdscroll').forEach((el) => { el.innerHTML = '<p class="rmuted">ELK (elk.bundled.js) did not load: no diagrams.</p>'; }); return; }
      const elk = new root.ELK();
      const run = {};
      dia.busy = run;
      ['current', 'reference'].forEach((side) => {
        const sp = DG.spec(M, side, D, { all: dia.all });
        DG.layout(elk, sp).then((g) => {
          if (dia.busy !== run) return;
          dia.spec[side] = sp; dia.laid[side] = g;
          const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
          if (!host) return;
          host.innerHTML = DG.svg(sp, g, { theme: 'dark' });
          applyZoom(side);
          const info = page.querySelector('.rdpane[data-side="' + side + '"] .rdinfo');
          const deps = sp.edges.filter((e) => e.cls !== 'ext').length;
          const parts = sp.nodes.filter((n) => n.container && !n.extGroup).reduce((k, n) => k + n.children.length, 0);
          if (info) info.textContent = (side === 'current' ? M.summary.curModules + ' modules in ' + parts + ' parts' : M.tgt.length + ' modules') + ' · ' + deps + (dia.all ? ' dependencies' : ' key dependencies') + (side === 'current' ? ' · ' + sp.edges.filter((e) => e.cls === 'bad').length + ' forbidden' : '');
          highlight();
        }).catch((e) => {
          const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
          if (host) host.innerHTML = '<p class="rmuted">ELK layout failed: ' + esc(e && e.message ? e.message : String(e)) + '</p>';
        });
      });
    }
    function download(name, blob) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    function exportDiagram(side, kind) {
      const sp = dia.spec[side], g = dia.laid[side];
      if (!sp || !g) return;
      const name = (D.repo.name || 'repo') + '-' + side + '-architecture';
      if (kind === 'svg' || kind === 'svg-light') {
        download(name + (kind === 'svg-light' ? '-light' : '') + '.svg', new Blob([DG.svg(sp, g, { theme: kind === 'svg-light' ? 'light' : 'dark' })], { type: 'image/svg+xml' }));
        return;
      }
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.width * 2; c.height = img.height * 2;
        const x = c.getContext('2d'); x.scale(2, 2); x.drawImage(img, 0, 0);
        c.toBlob((b) => { if (b) download(name + '.png', b); }, 'image/png');
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(DG.svg(sp, g, { theme: 'dark' }));
    }
    function fitScale(side) {
      const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
      const svg = host && host.querySelector('svg');
      if (!svg) return 1;
      return Math.min(1, (host.clientWidth - 2) / +svg.getAttribute('width'));
    }
    function applyZoom(side) {
      const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
      const svg = host && host.querySelector('svg');
      if (!svg) return;
      const z = dia.zoom[side] === 'fit' ? fitScale(side) : dia.zoom[side];
      svg.style.width = Math.round(+svg.getAttribute('width') * z) + 'px';
      svg.style.height = Math.round(+svg.getAttribute('height') * z) + 'px';
    }
    function zoomBy(side, f, cx, cy) {
      const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
      if (!host || !host.querySelector('svg')) return;
      const cur = dia.zoom[side] === 'fit' ? fitScale(side) : dia.zoom[side];
      if (f === 'fit') { dia.zoom[side] = 'fit'; applyZoom(side); host.scrollTo(0, 0); return; }
      const next = Math.max(0.15, Math.min(3, cur * f));
      const r = host.getBoundingClientRect();
      const px = cx == null ? host.clientWidth / 2 : cx - r.left, py = cy == null ? host.clientHeight / 2 : cy - r.top;
      const ux = (host.scrollLeft + px) / cur, uy = (host.scrollTop + py) / cur;
      dia.zoom[side] = next;
      applyZoom(side);
      host.scrollLeft = ux * next - px; host.scrollTop = uy * next - py;
    }
    /** Zooms a diagram to its highlighted boxes (no zooming out below fit, no zooming in beyond 1:1). */
    function focusSel(side) {
      const host = page.querySelector('.rdscroll[data-side="' + side + '"]');
      const svg = host && host.querySelector('svg');
      if (!svg) return;
      const hl = [...svg.querySelectorAll('.anode.hl')];
      if (!hl.length) return;
      const vb = svg.viewBox.baseVal;
      const ctm = (el) => { const b = el.getBBox(), m = el.getCTM(), s = svg.getCTM(); const k = s ? s.inverse().multiply(m) : m; return { x: b.x * k.a + k.e, y: b.y * k.d + k.f, w: b.width * k.a, h: b.height * k.d }; };
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const el of hl) { const r = ctm(el.querySelector('rect')); x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
      const pad = 60;
      const z = Math.max(fitScale(side), Math.min(1, host.clientWidth / (x1 - x0 + 2 * pad), host.clientHeight / (y1 - y0 + 2 * pad)));
      dia.zoom[side] = z;
      applyZoom(side);
      const sx = svg.clientWidth / vb.width;
      host.scrollLeft = ((x0 + x1) / 2) * sx - host.clientWidth / 2;
      host.scrollTop = ((y0 + y1) / 2) * sx - host.clientHeight / 2;
    }
    let drag = null;
    page.addEventListener('pointerdown', (ev) => {
      const host = ev.target.closest('.rdscroll');
      if (!host || ev.button !== 0) return;
      drag = { host, x: ev.clientX, y: ev.clientY, sl: host.scrollLeft, st: host.scrollTop, moved: false };
    });
    window.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      drag.moved = true; drag.host.classList.add('panning');
      drag.host.scrollLeft = drag.sl - dx; drag.host.scrollTop = drag.st - dy;
    });
    window.addEventListener('pointerup', () => { if (drag) { drag.host.classList.remove('panning'); if (drag.moved) drag.suppress = Date.now(); dia.lastDrag = drag; } drag = null; });
    page.addEventListener('wheel', (ev) => {
      const host = ev.target.closest('.rdscroll');
      // Option (Alt), Ctrl or Cmd + scroll zooms around the pointer; a trackpad pinch arrives as Ctrl + wheel
      if (!host || !(ev.altKey || ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      zoomBy(host.dataset.side, ev.deltaY < 0 ? 1.15 : 1 / 1.15, ev.clientX, ev.clientY);
    }, { passive: false });
    document.addEventListener('fullscreenchange', () => {
      page.querySelectorAll('.rdpane').forEach((p) => {
        const on = document.fullscreenElement === p;
        const b = p.querySelector('[data-ract="fs"]');
        if (b) b.textContent = on ? 'Exit full screen' : 'Full screen';
        const sd = p.dataset.side;
        requestAnimationFrame(() => { dia.zoom[sd] = 'fit'; applyZoom(sd); });
      });
    });
    window.addEventListener('resize', () => { if (st.open) ['current', 'reference'].forEach((s) => { if (dia.zoom[s] === 'fit') applyZoom(s); }); });
    function onDiagramClick(ev) {
      if (dia.lastDrag && dia.lastDrag.suppress && Date.now() - dia.lastDrag.suppress < 300) return;
      const host = ev.target.closest('.rdscroll');
      if (!host) return;
      const sp = dia.spec[host.dataset.side];
      if (!sp) return;
      const n = ev.target.closest('.anode'), e = ev.target.closest('.aedge');
      const x = n ? DG.allNodes(sp).find((y) => y.id === n.dataset.id) : e ? sp.edges.find((y) => y.id === e.dataset.id) : null;
      select(x ? x.ref : null, host.dataset.side);
    }

    // ------------------------------------------------------------ mapping (Sankey-like bands)
    function mappingSVG() {
      const slot = 15, gap = 7, x0 = 250, x1 = 750, bw = 10;
      const left = M.curList.filter((c) => c.targets.length || c.action);
      const ly = new Map();
      let y = 10;
      for (const c of left) { const h = Math.max(1, c.targets.length) * slot; ly.set(c.key, { y, h, used: 0 }); y += h + gap; }
      const leftH = y;
      const center = (k) => { const b = ly.get(k); return b ? b.y + b.h / 2 : 0; };
      const bary = (t) => (t.currents.length ? t.currents.reduce((s, k) => s + center(k), 0) / t.currents.length : Infinity);
      const right = M.tgt.slice().sort((a, b) => bary(a) - bary(b) || a.i - b.i);
      const ry = new Map();
      y = 10;
      for (const t of right) { const h = Math.max(1, t.currents.length) * slot; ry.set(t.i, { y, h, used: 0 }); y += h + gap; }
      const Ht = Math.max(leftH, y) + 10;
      // a module's bands are ordered by the position of their other end, so bands do not cross at the bars
      const order = M.links.filter((l) => ly.has(l.c)).sort((a, b) => ry.get(a.t).y - ry.get(b.t).y || ly.get(a.c).y - ly.get(b.c).y);
      const bands = [];
      for (const l of order) { const L = ly.get(l.c); bands.push({ l, y0: L.y + L.used * slot }); L.used++; }
      bands.slice().sort((a, b) => a.y0 - b.y0).forEach((b) => { const Rb = ry.get(b.l.t); b.y1 = Rb.y + Rb.used * slot; Rb.used++; });
      const xm = (x0 + bw + x1) / 2;
      const o = ['<svg class="rsankey" viewBox="0 0 1000 ' + Ht + '" width="100%" role="img" aria-label="Current modules mapped to target modules">'];
      for (const b of bands) {
        const a = x0 + bw, z = x1, t0 = b.y0 + 1, t1 = b.y1 + 1, h = slot - 2;
        const merged = M.tgt[b.l.t].merged && b.l.action !== 'split';
        o.push('<path class="rib" data-ract="link" data-k="' + esc(b.l.c) + '" data-i="' + b.l.t + '" fill="' + (merged ? ACTION_COL.merge : actionCol(b.l.action)) + '" d="M' + a + ' ' + t0 + 'C' + xm + ' ' + t0 + ' ' + xm + ' ' + t1 + ' ' + z + ' ' + t1 + 'L' + z + ' ' + (t1 + h) + 'C' + xm + ' ' + (t1 + h) + ' ' + xm + ' ' + (t0 + h) + ' ' + a + ' ' + (t0 + h) + 'Z"><title>' + esc(M.cur.get(b.l.c).name + ' → ' + M.tgt[b.l.t].name + ' (' + (merged ? 'merge' : ACTION_TXT[b.l.action] || b.l.action) + ')') + '</title></path>');
      }
      for (const c of left) {
        const L = ly.get(c.key);
        o.push('<g class="rbar" data-ract="cur" data-k="' + esc(c.key) + '"><rect x="' + x0 + '" y="' + L.y + '" width="' + bw + '" height="' + L.h + '" rx="2" fill="' + actionCol(c.action) + '"/>'
          + '<text x="' + (x0 - 8) + '" y="' + (L.y + L.h / 2 + 4) + '" text-anchor="end">' + esc(clip(c.name, 28)) + '<tspan class="d"> ' + esc(ACTION_TXT[c.action] || '') + ' · ' + fmt(c.files) + ' files</tspan></text><title>' + esc(c.name) + '</title></g>');
      }
      for (const t of right) {
        const Rb = ry.get(t.i);
        const tag = !t.currents.length ? ' · new' : t.merged ? ' · from ' + t.currents.length : '';
        o.push('<g class="rbar" data-ract="tgt" data-i="' + t.i + '"><rect x="' + x1 + '" y="' + Rb.y + '" width="' + bw + '" height="' + Rb.h + '" rx="2" fill="' + kindCol(t.kind) + '"/>'
          + '<text x="' + (x1 + bw + 8) + '" y="' + (Rb.y + Rb.h / 2 + 4) + '">' + esc(clip(t.name, 30)) + '<tspan class="d">' + esc(tag) + '</tspan></text><title>' + esc(t.name + ' (' + t.kind + ')') + '</title></g>');
      }
      o.push('</svg>');
      return o.join('');
    }
    function markMapping() {
      const svg = page.querySelector('.rsankey');
      if (!svg) return;
      const s = st.sel;
      svg.classList.toggle('has-sel', !!s);
      svg.querySelectorAll('.rib').forEach((p) => {
        const k = p.dataset.k, i = +p.dataset.i;
        let on = false;
        if (s && s.t === 'cur') on = k === s.k;
        else if (s && s.t === 'tgt') on = i === s.i;
        else if (s && s.t === 'link') on = k === s.k && i === s.i;
        else if (s && s.t === 'gap') { const g = gapById.get(s.g); on = g.curs.indexOf(k) >= 0 || g.tgts.indexOf(i) >= 0; }
        else if (s && s.t === 'edge') on = k === s.a || k === s.b;
        p.classList.toggle('on', on);
      });
    }

    // ------------------------------------------------------------ detail panel
    function rankedHTML(r) {
      const src = r.source === 'both' ? 'reference + arch-agent' : r.source === 'reference' ? 'reference only' : r.source;
      return '<div class="rrank"><div class="rrh"><b>#' + r.rank + '</b> ' + esc(r.title) + '</div>'
        + '<div class="rmeta">' + esc(src) + (r.impact ? ' · impact ' + esc(r.impact) : '') + (r.effort ? ' · effort ' + esc(r.effort) : '') + '</div>'
        + (r.suggested_fix ? '<p><span class="rk">Fix</span> ' + esc(r.suggested_fix) + '</p>' : '')
        + (r.locations.length ? '<div class="rlocs">' + r.locations.slice(0, 6).map((l) => locHTML(l.path, l.start_line, l.end_line, l.target_path ? '→ ' + esc(base(l.target_path)) : '')).join('') + '</div>' : '')
        + '</div>';
    }
    function gapDetail(g) {
      const evid = g.locations.map((l) => locHTML(l.path, l.start_line, l.end_line)).join('');
      return '<div class="rdh"><span class="rsev ' + esc(g.severity) + '">' + esc(g.severity) + '</span> <span class="rkind">' + esc(g.kind) + ' gap ' + esc(g.id) + '</span></div>'
        + '<h3>' + esc(g.title) + '</h3>'
        + (g.modules.length ? '<div class="rrow">' + g.modules.map((m) => { const k = norm(m); return M.cur.has(k) ? curLink(k) : M.tBy.has(k) ? tgtLink(M.tBy.get(k).i) : esc(m); }).join(' ') + '</div>' : '')
        + '<dl class="rdl"><dt>Now</dt><dd>' + esc(g.current) + '</dd><dt>Target</dt><dd>' + esc(g.target) + '</dd><dt>Fix</dt><dd>' + esc(g.fix) + '</dd></dl>'
        + (evid ? '<h4>Evidence <span>' + g.locations.length + '</span></h4><div class="rlocs">' + evid + '</div>' : '')
        + '<h4>In the ranked list <span>' + (g.ranked.length || 'not ranked') + '</span></h4>'
        + (g.ranked.length ? g.ranked.map(rankedHTML).join('') : '<p class="rmuted">The ranked list has no finding for this gap' + (R.ranked ? '' : ' (no ranked.json beside the reference)') + '.</p>');
    }
    function depRows(list, out) {
      if (!list.length) return '<p class="rmuted">None.</p>';
      return '<table class="rtbl"><tbody>' + list.map((e) => '<tr data-ract="edge" data-a="' + esc(e.from) + '" data-b="' + esc(e.to) + '" class="' + (e.forbidden ? 'bad' : '') + '"><td>' + esc(M.cur.get(out ? e.to : e.from).name) + '</td><td class="n">' + fmt(e.imports) + '</td><td>' + (e.forbidden ? '<span class="rbad">forbidden</span>' : '') + '</td></tr>').join('') + '</tbody></table>';
    }
    function curDetail(c) {
      const out = M.edges.filter((e) => e.from === c.key), inn = M.edges.filter((e) => e.to === c.key);
      return '<div class="rdh"><span class="rkind">current ' + (M.declared ? 'declared module' : 'feature group') + '</span> ' + (c.action ? actChip(c.action) : '') + '</div>'
        + '<h3>' + esc(c.name) + '</h3><div class="rmeta">' + plural(c.files, 'production file') + ' · ' + fmt(c.loc) + ' LOC</div>'
        + (c.group >= 0 ? '<p><a class="rgo" data-ract="group" data-g="' + c.group + '">Show the module on the graph</a></p>' : '')
        + (c.detail ? '<p>' + esc(c.detail) + '</p>' : '')
        + '<h4>Becomes <span>' + c.targets.length + '</span></h4><div class="rrow">' + (c.targets.map(tgtLink).join(' ') || '<span class="rmuted">no target module</span>') + '</div>'
        + (c.gaps.length ? '<h4>Gaps <span>' + c.gaps.length + '</span></h4><div class="rcol">' + c.gaps.map((id) => gapLink(gapById.get(id))).join('') + '</div>' : '')
        + '<h4>Depends on <span>' + out.length + ' modules · ' + out.filter((e) => e.forbidden).length + ' forbidden</span></h4>' + depRows(out, true)
        + '<h4>Used by <span>' + inn.length + '</span></h4>' + depRows(inn, false);
    }
    function tgtDetail(t) {
      const deps = M.tEdges.filter((e) => e.from === t.i), users = M.tEdges.filter((e) => e.to === t.i);
      const curGaps = [...new Set(t.currents.flatMap((k) => M.cur.get(k).gaps))].filter((id) => t.gaps.indexOf(id) < 0);
      const ul = (xs) => '<ul>' + xs.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>';
      return '<div class="rdh"><span class="rkind">target module</span> ' + kindChip(t.kind) + (t.merged ? ' ' + actChip('merge') : '') + (!t.currents.length ? ' <span class="rnew">new</span>' : '') + '</div>'
        + '<h3>' + esc(t.name) + '</h3>'
        + (t.responsibility ? '<p>' + esc(t.responsibility) + '</p>' : '')
        + (t.owns.length ? '<h4>Owns</h4>' + ul(t.owns) : '')
        + '<h4>Public interface <span>' + t.public_interface.length + '</span></h4>' + (t.public_interface.length ? ul(t.public_interface) : '<p class="rmuted">None named.</p>')
        + '<h4>Comes from <span>' + t.currents.length + '</span></h4><div class="rrow">' + (t.currents.map(curLink).join(' ') || '<span class="rmuted">nothing yet: a new module</span>') + '</div>'
        + '<h4>May depend on <span>' + deps.length + '</span></h4><div class="rrow">' + (deps.map((e) => tgtLink(e.to) + (e.fresh ? '<sup class="rnew" title="No import between the current modules yet">new</sup>' : '')).join(' ') || '<span class="rmuted">nothing: a foundation module</span>') + '</div>'
        + '<h4>Used by <span>' + users.length + '</span></h4><div class="rrow">' + users.map((e) => tgtLink(e.from)).join(' ') + '</div>'
        + (t.gaps.length ? '<h4>Gaps <span>' + t.gaps.length + '</span></h4><div class="rcol">' + t.gaps.map((id) => gapLink(gapById.get(id))).join('') + '</div>' : '')
        + (curGaps.length ? '<h4>Gaps on its current modules <span>' + curGaps.length + '</span></h4><div class="rcol">' + curGaps.map((id) => gapLink(gapById.get(id))).join('') + '</div>' : '');
    }
    function edgeDetail(a, b) {
      const e = M.edges.find((x) => x.from === a && x.to === b);
      const f = (e && e.forbidden) || R.forbidden.find((x) => norm(x.from) === a && norm(x.to) === b);
      const related = M.gaps.filter((g) => g.curs.indexOf(a) >= 0 && g.curs.indexOf(b) >= 0);
      const n = e ? e.imports : 0;
      return '<div class="rdh"><span class="rkind">current dependency</span>' + (f ? ' <span class="rbad">forbidden by the reference</span>' : '') + '</div>'
        + '<h3>' + curLink(a) + ' → ' + curLink(b) + '</h3><div class="rmeta">' + plural(n, 'import') + ' in production code</div>'
        + (f ? '<p>The reference does not allow <b>' + esc(f.targetFrom) + '</b> → <b>' + esc(f.targetTo) + '</b>' + (f.imports !== n ? ' (' + fmt(f.imports) + ' imports when the run counted them)' : '') + '.</p>' : '<p class="rmuted">Not forbidden: the reference allows the target modules of the one to depend on those of the other, or does not check the pair.</p>')
        + (related.length ? '<h4>Gaps <span>' + related.length + '</span></h4><div class="rcol">' + related.map(gapLink).join('') + '</div>' : '')
        + (e && e.at.length ? '<h4>Imports <span>' + (e.at.length < n ? 'first ' + e.at.length + ' of ' + fmt(n) : fmt(n)) + '</span></h4><div class="rlocs">' + e.at.map((x) => locHTML(fPath[x[0]], x[1], 0, '→ ' + esc(base(fPath[x[2]])))).join('') + '</div>' : '');
    }
    const fragName = (id) => { const [k, t] = id.split('\u0000'); return (M.cur.get(k) ? M.cur.get(k).name : k) + ' / ' + (+t >= 0 ? M.tgt[+t].name : 'not assigned'); };
    function fragDetail(k, i) {
      const id = k + '\u0000' + i, x = M.frags.get(id), c = M.cur.get(k), t = M.tgt[i];
      const files = [];
      for (let f = 0; f < M.keyOf.length && files.length < 400; f++) {
        if (M.keyOf[f] !== k) continue;
        const sp = M.fileSplit.get(f);
        if (sp && sp.size > 1 ? sp.has(i) : M.fileTarget[f] === i) files.push(f);
      }
      const syms = (t.current_symbols || []).filter((s) => fileIdx.has(s.path) && M.keyOf[fileIdx.get(s.path)] === k);
      const out = M.fedges.map((e, j) => ({ e, j })).filter(({ e }) => e.from === id), inn = M.fedges.map((e, j) => ({ e, j })).filter(({ e }) => e.to === id);
      const rows = (list, dir) => (list.length ? '<table class="rtbl"><tbody>' + list.slice(0, 30).map(({ e, j }) => '<tr data-ract="fedge" data-j="' + j + '" class="' + (e.forbidden ? 'bad' : '') + '"><td>' + esc(fragName(dir === 'out' ? e.to : e.from)) + '</td><td class="n">' + fmt(e.imports) + '</td><td>' + (e.forbidden ? '<span class="rbad">forbidden</span>' : e.cycle ? '<span class="rmuted">both ways</span>' : '') + '</td></tr>').join('') + '</tbody></table>' : '<p class="rmuted">None.</p>');
      return '<div class="rdh">part of ' + curLink(k) + ' that becomes ' + tgtLink(i) + '</div>'
        + '<h3>' + esc(c.name) + ' / ' + esc(t.name) + '</h3><div class="rmeta">' + plural(x ? x.files : files.length, 'file') + (x && x.shared ? ', ' + x.shared + ' of them split by symbol' : '') + ' · ' + fmt(x ? x.loc : 0) + ' LOC</div>'
        + (t.responsibility ? '<p>' + esc(t.responsibility) + '</p>' : '')
        + (syms.length ? '<h4>Symbols of split files <span>' + syms.length + '</span></h4><div class="rlocs">' + syms.slice(0, 40).map((s) => '<div class="rloc"><code>' + esc(s.symbol) + '</code> <span class="rmuted">in ' + esc(base(s.path)) + '</span></div>').join('') + '</div>' : '')
        + '<h4>Depends on <span>' + out.length + ' parts · ' + out.filter(({ e }) => e.forbidden).length + ' forbidden</span></h4>' + rows(out, 'out')
        + '<h4>Used by <span>' + inn.length + '</span></h4>' + rows(inn, 'in')
        + '<h4>Files <span>' + files.length + '</span></h4><div class="rlocs">' + files.slice(0, 60).map((f) => locHTML(fPath[f], 0)).join('') + (files.length > 60 ? '<p class="rmuted">and ' + (files.length - 60) + ' more</p>' : '') + '</div>';
    }
    function fedgeDetail(j) {
      const e = M.fedges[j];
      const [ka, ta] = e.from.split('\u0000'), [kb, tb] = e.to.split('\u0000');
      const why = e.forbidden ? '<p>The reference does not let <b>' + esc(M.tgt[+ta].name) + '</b> depend on <b>' + esc(M.tgt[+tb].name) + '</b>.</p>' : +ta >= 0 && +ta === +tb ? '<p class="rmuted">Both parts become the same target module: this dependency stays inside it.</p>' : '<p class="rmuted">Allowed, or a part that is not assigned.</p>';
      return '<div class="rdh">imports between parts' + (e.forbidden ? ' · <span class="rbad">forbidden by the reference</span>' : '') + (e.cycle ? ' · <span class="rmuted">both ways</span>' : '') + '</div>'
        + '<h3>' + esc(fragName(e.from)) + ' → ' + esc(fragName(e.to)) + '</h3><div class="rmeta">' + plural(e.imports, 'import') + '</div>' + why
        + (e.at.length ? '<h4>Imports <span>' + (e.at.length < e.imports ? 'first ' + e.at.length + ' of ' + fmt(e.imports) : fmt(e.imports)) + '</span></h4><div class="rlocs">' + e.at.map((x) => locHTML(fPath[x[0]], x[1], 0, '→ ' + esc(base(fPath[x[2]])))).join('') + '</div>' : '');
    }
    function tedgeDetail(a, b) {
      const e = M.tEdges.find((x) => x.from === a && x.to === b);
      return '<div class="rdh"><span class="rkind">allowed target dependency</span>' + (e && e.fresh ? ' <span class="rnew">new</span>' : '') + '</div>'
        + '<h3>' + tgtLink(a) + ' → ' + tgtLink(b) + '</h3>'
        + '<p>' + (e && e.fresh ? 'No current import connects the modules these two come from: the dependency appears with the change.' : 'The current code already has imports between the modules these two come from.') + '</p>';
    }
    function extDetail(j) {
      const x = R.externals[j];
      return '<div class="rdh"><span class="rkind">external system</span> ' + kindChip(x.kind) + '</div><h3>' + esc(x.name) + '</h3>'
        + (x.purpose ? '<p>' + esc(x.purpose) + '</p>' : '')
        + '<h4>Used by <span>' + x.used_by.length + '</span></h4><div class="rrow">' + x.used_by.map((u) => { const k = norm(u); return M.tBy.has(k) ? tgtLink(M.tBy.get(k).i) : M.cur.has(k) ? curLink(k) : esc(u); }).join(' ') + '</div>';
    }
    function defaultDetail() {
      const s = M.summary;
      return '<div class="rdh"><span class="rkind">reference architecture</span></div><h3>' + esc(clip(R.paradigm, 160)) + '</h3>'
        + (R.summary ? '<p>' + esc(R.summary) + '</p>' : '')
        + '<p class="rmuted">Click a box, an arrow, a band or a gap. Left: the current ' + (M.declared ? 'declared modules' : 'feature groups') + ' as containers (border: what the reference does with them), each cut into the parts that become a target module (' + (M.summary.projected ? fmt(M.summary.placedFiles) + ' of ' + fmt(M.summary.files) + ' files assigned' : 'only modules that become one target module are assigned') + '); red arrows are imports between parts that the reference forbids, dashed orange ones go both ways. Right: the target modules by kind; dashed blue arrows are allowed dependencies with no import between the current modules yet.</p>'
        + '<h4>Top gaps</h4><div class="rcol">' + M.gaps.slice(0, 6).map(gapLink).join('') + '</div>'
        + (s.outside ? '<p class="rmuted">' + plural(s.outside, 'module') + ' outside the analysed part ' + (s.outside === 1 ? 'is' : 'are') + ' not shown.</p>' : '');
    }
    function renderDetail() {
      const el = page.querySelector('.rdetail');
      if (!el) return;
      const s = st.sel;
      el.innerHTML = !s ? defaultDetail() : s.t === 'link' ? fragDetail(s.k, s.i) : s.t === 'fedge' ? fedgeDetail(s.j) : s.t === 'cur' ? curDetail(M.cur.get(s.k)) : s.t === 'tgt' ? tgtDetail(M.tgt[s.i]) : s.t === 'edge' ? edgeDetail(s.a, s.b)
        : s.t === 'tedge' ? tedgeDetail(s.a, s.b) : s.t === 'gap' ? gapDetail(gapById.get(s.g)) : s.t === 'ext' ? extDetail(s.j) : defaultDetail();
      el.scrollTop = 0;
    }
    const selKey = (s) => (s.t === 'gap' ? 'g:' + s.g : s.t === 'edge' ? 'e:' + K(s.a, s.b) : s.t === 'tgt' ? 't:' + s.i : s.t === 'cur' || s.t === 'link' ? 'c:' + s.k : '');
    function select(s, fromSide) {
      st.sel = s;
      highlight();
      if (s && st.tab === 'compare') ['current', 'reference'].forEach((sd) => { if (sd !== fromSide) focusSel(sd); });
      markMapping();
      page.querySelectorAll('[data-sel-row]').forEach((r) => r.classList.toggle('on', !!s && r.dataset.selRow === selKey(s)));
      renderDetail();
    }

    // ------------------------------------------------------------ tabs
    function summaryHTML() {
      const s = M.summary;
      const acts = Object.keys(s.actions).sort((a, b) => s.actions[b] - s.actions[a]).map((a) => '<span style="color:' + actionCol(a) + '">' + s.actions[a] + ' ' + esc(ACTION_TXT[a] || a) + '</span>').join(' · ');
      const sev = ['high', 'medium', 'low'].filter((k) => s.sev[k]).map((k) => '<span class="rsev ' + k + '">' + s.sev[k] + ' ' + k + '</span>').join(' ');
      return '<div class="rfig"><div class="v">' + s.curModules + ' → ' + s.tgtModules + '</div><div class="l">modules, current → target</div><div class="x">' + (s.merged ? s.merged + ' merged from several · ' : '') + s.newTargets + ' new</div></div>'
        + '<div class="rfig"><div class="v sm">' + acts + '</div><div class="l">current modules</div><div class="x">what the reference does with each</div></div>'
        + (s.projected
          ? '<div class="rfig warn"><div class="v' + (s.fragmentForbidden ? '' : ' zero') + '">' + (s.fragmentForbidden ? '−' : '') + s.fragmentForbidden + '</div><div class="l">dependencies to remove</div><div class="x">' + fmt(s.fragmentForbiddenImports) + ' imports between parts that the reference forbids, of ' + s.fragmentDeps + ' between ' + s.fragments + ' parts</div></div>'
          : '<div class="rfig warn"><div class="v' + (s.forbidden ? '' : ' zero') + '">' + (s.forbidden ? '−' : '') + s.forbidden + '</div><div class="l">dependencies to remove</div><div class="x">' + fmt(s.forbiddenImports) + ' imports the reference forbids, of ' + s.curDeps + ' current module dependencies</div></div>')
        + '<div class="rfig fresh"><div class="v' + (s.fresh ? '' : ' zero') + '">' + (s.fresh ? '+' : '') + s.fresh + '</div><div class="l">dependencies to add</div><div class="x">allowed in the target, no import between the current modules yet (' + s.tgtDeps + ' allowed in all)</div></div>'
        + '<div class="rfig"><div class="v">' + s.gaps + '</div><div class="l">gaps</div><div class="x">' + sev + (s.interfaceGaps ? ' · ' + s.interfaceGaps + ' missing interfaces' : '') + '</div></div>';
    }
    const gapRows = (withFix) => M.gaps.map((g) => '<tr data-ract="gap" data-g="' + esc(g.id) + '" data-sel-row="g:' + esc(g.id) + '"><td><span class="rsev ' + esc(g.severity) + '">' + esc(g.severity) + '</span></td><td>' + esc(g.kind) + '</td><td class="wrap"><b>' + esc(g.title) + '</b>' + (withFix ? '<div class="rmuted">' + esc(clip(g.fix, 170)) + '</div>' : '') + '</td><td class="wrap">' + g.modules.map(esc).join(', ') + '</td><td class="n">' + (g.ranked.length ? '#' + g.best : '–') + '</td><td class="n">' + g.locations.length + '</td></tr>').join('');
    const gapHead = '<thead><tr><th>Severity</th><th>Kind</th><th>Gap</th><th>Modules</th><th class="n" title="Best place of its finding in the ranked list">Ranked</th><th class="n">Evidence</th></tr></thead>';
    function compareHTML() {
      return '<div class="rdbar"><label class="switch" title="Also draw the weaker dependencies and those into the platform and shared-kernel bands"><input type="checkbox" data-ract="all"' + (dia.all ? ' checked' : '') + '><span class="track"></span>All dependencies</label>'
        + '<label class="switch" title="One diagram above the other, each at the full width"><input type="checkbox" data-ract="stacked"' + (dia.stacked ? ' checked' : '') + '><span class="track"></span>Stacked</label>'
        + '<span class="rmuted">Same grammar on both sides: bands are layers, boxes are modules, lollipops are public interfaces, dashed rounded boxes are external systems. On the left each current module is a container cut into the parts that become each target module, so a part sits in the same band as its target on the right; click a part to see its target.</span></div>'
        + '<div class="rdgrid' + (dia.stacked ? ' stacked' : '') + '">' + paneHTML('current') + paneHTML('reference') + '</div>'
        + '<h2>Gaps <span>' + M.gaps.length + ': click one to see its modules on both diagrams, with its ranked finding, fix and file:line evidence</span></h2>'
        + '<div class="mtable"><table>' + gapHead + '<tbody>' + gapRows(true) + '</tbody></table></div>';
    }
    function mappingHTML() {
      const rows = M.curList.filter((c) => c.action || c.targets.length).map((c) => '<tr data-ract="cur" data-k="' + esc(c.key) + '" data-sel-row="c:' + esc(c.key) + '"><td><b>' + esc(c.name) + '</b></td><td class="n">' + fmt(c.files) + '</td><td>' + (c.action ? actChip(c.action) : '') + '</td><td class="wrap">' + c.targets.map((i) => esc(M.tgt[i].name)).join(', ') + '</td><td class="wrap">' + esc(c.detail) + '</td></tr>').join('');
      return '<h2>Current → target modules <span>bands coloured by what happens to the current module; amber bands merge into a target module with several sources</span></h2><div class="rsk">' + mappingSVG() + '</div>'
        + (M.unresolved.length ? '<p class="rmuted">Mapping targets the reference does not define: ' + M.unresolved.map(esc).join(', ') + '</p>' : '')
        + '<h2>Mapping table</h2><div class="mtable"><table><thead><tr><th>Current module</th><th class="n">Files</th><th>Action</th><th>Target modules</th><th>What moves</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }
    function gapsHTML() {
      const fr = R.forbidden.slice().sort((a, b) => b.imports - a.imports).map((f) => { const a = norm(f.from), b = norm(f.to); return '<tr data-ract="edge" data-a="' + esc(a) + '" data-b="' + esc(b) + '" data-sel-row="e:' + esc(K(a, b)) + '"><td>' + esc(f.from) + '</td><td>' + esc(f.to) + '</td><td class="n">' + fmt(f.imports) + '</td><td>' + esc(f.targetFrom) + ' → ' + esc(f.targetTo) + '</td></tr>'; }).join('');
      return '<h2>Gaps <span>' + M.gaps.length + ', most severe first, then by their best place in the ranked list</span></h2><div class="mtable"><table>' + gapHead + '<tbody>' + gapRows(false) + '</tbody></table></div>'
        + '<h2>Current dependencies the reference forbids <span>' + R.forbidden.length + ' module pairs, ' + fmt(M.summary.forbiddenImports) + ' imports</span></h2><div class="mtable"><table><thead><tr><th>From</th><th>To</th><th class="n">Imports</th><th>Not allowed in the target</th></tr></thead><tbody>' + (fr || '<tr><td class="empty" colspan="4">None</td></tr>') + '</tbody></table></div>';
    }
    function designHTML() {
      const layers = R.layers.map((l) => '<tr><td><b>' + esc(l.name) + '</b></td><td class="wrap">' + esc(l.responsibility) + '</td><td class="wrap">' + (l.may_depend_on.map(esc).join(', ') || '–') + '</td></tr>').join('');
      const mods = M.tgt.map((t) => '<tr data-ract="tgt" data-i="' + t.i + '" data-sel-row="t:' + t.i + '"><td><b>' + esc(t.name) + '</b></td><td>' + kindChip(t.kind) + '</td><td class="wrap">' + esc(t.responsibility) + '</td><td class="wrap">' + t.public_interface.map(esc).join('; ') + '</td><td class="wrap">' + t.currents.map((k) => esc(M.cur.get(k).name)).join(', ') + '</td></tr>').join('');
      const rules = R.rules.map((r) => '<tr><td><code>' + esc(r.id) + '</code></td><td>' + esc(r.kind) + '</td><td class="wrap">' + esc(r.statement) + '</td><td class="wrap">' + esc(r.rationale) + '</td></tr>').join('');
      const ext = R.externals.map((e, j) => '<tr data-ract="ext" data-j="' + j + '"><td><b>' + esc(e.name) + '</b></td><td>' + esc(e.kind) + '</td><td class="wrap">' + esc(e.purpose) + '</td><td class="wrap">' + e.used_by.map(esc).join(', ') + '</td></tr>').join('');
      return '<h2>Paradigm</h2><p class="rlead">' + esc(R.paradigm) + '</p>' + (R.summary ? '<p>' + esc(R.summary) + '</p>' : '') + (R.rationale ? '<p class="rmuted">' + esc(R.rationale) + '</p>' : '')
        + (R.principles.length ? '<h2>Principles</h2><ul class="rul">' + R.principles.map((p) => '<li>' + esc(p) + '</li>').join('') + '</ul>' : '')
        + (layers ? '<h2>Package layers inside a module <span>' + R.layers.length + '</span></h2><div class="mtable"><table><thead><tr><th>Layer</th><th>Responsibility</th><th>May depend on</th></tr></thead><tbody>' + layers + '</tbody></table></div>' : '')
        + '<h2>Target modules <span>' + M.tgt.length + '</span></h2><div class="mtable"><table><thead><tr><th>Module</th><th>Kind</th><th>Responsibility</th><th>Public interface</th><th>From</th></tr></thead><tbody>' + mods + '</tbody></table></div>'
        + (rules ? '<h2>Rules <span>' + R.rules.length + '</span></h2><div class="mtable"><table><thead><tr><th>Rule</th><th>Kind</th><th>Statement</th><th>Rationale</th></tr></thead><tbody>' + rules + '</tbody></table></div>' : '')
        + (ext ? '<h2>External systems <span>' + R.externals.length + '</span></h2><div class="mtable"><table><thead><tr><th>System</th><th>Kind</th><th>Purpose</th><th>Used by</th></tr></thead><tbody>' + ext + '</tbody></table></div>' : '');
    }
    function build() {
      const stale = R.commit && D.repo.commit && R.commit !== D.repo.commit;
      page.innerHTML = '<div class="mhead">'
        + '<div class="mtitle"><h1>Reference architecture</h1><span class="sub">' + esc(D.repo.name) + ' · run ' + esc(R.run) + (R.model ? ' · ' + esc(R.model) : '') + '</span></div>'
        + '<nav class="mtabs">' + TABS.map((t) => '<button type="button" data-ract="tab" data-k="' + t.id + '">' + esc(t.name) + '</button>').join('') + '</nav>'
        + (stale ? '<span class="rstale" title="The graph and the reference were built at different commits">reference at ' + esc(R.commit.slice(0, 8)) + ', graph at ' + esc(D.repo.commit.slice(0, 8)) + '</span>' : '')
        + '<button type="button" class="ghost" data-ract="close" title="Back to the graph (R or Escape)">Back to graph</button></div>'
        + '<div class="rmain"><div class="rtabs"><div class="rsum">' + summaryHTML() + '</div>'
        + '<div class="rtab" data-tab="compare">' + compareHTML() + '</div>'
        + '<div class="rtab" data-tab="mapping" hidden>' + mappingHTML() + '</div>'
        + '<div class="rtab" data-tab="gaps" hidden>' + gapsHTML() + '</div>'
        + '<div class="rtab" data-tab="design" hidden>' + designHTML() + '</div>'
        + '</div><aside class="rdetail" aria-label="Details"></aside></div>';
      st.built = true;
    }
    function showTab() {
      page.querySelectorAll('.mtabs button').forEach((b) => b.classList.toggle('on', b.dataset.k === st.tab));
      page.querySelectorAll('.rtab').forEach((t) => { t.hidden = t.dataset.tab !== st.tab; });
      if (st.tab === 'compare' && !dia.busy) drawDiagrams();
      markMapping();
    }

    // ------------------------------------------------------------ open, close, hash
    function open(tab) {
      if (tab) st.tab = tab;
      document.dispatchEvent(new CustomEvent('depgraph:page', { detail: 'reference' }));
      if (!st.built) build();
      st.open = true;
      page.hidden = false;
      document.body.classList.add('rpage');
      const b = document.getElementById('refBtn');
      if (b) b.classList.add('on');
      showTab();
      renderDetail();
      writeHash();
    }
    function close() {
      if (!st.open) return;
      st.open = false;
      page.hidden = true;
      document.body.classList.remove('rpage');
      const b = document.getElementById('refBtn');
      if (b) b.classList.remove('on');
      writeHash();
    }
    function hashParams(p) {
      if (!st.open) { if (p.get('page') === 'reference') p.delete('page'); p.delete('rt'); return; }
      p.set('page', 'reference');
      if (st.tab !== 'compare') p.set('rt', st.tab); else p.delete('rt');
    }
    function writeHash() {
      const p = new URLSearchParams(location.hash.replace(/^#/, ''));
      hashParams(p);
      const h = '#' + p.toString();
      if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { location.replace(h); } }
    }
    page.addEventListener('change', (ev) => {
      if (ev.target.dataset && ev.target.dataset.ract === 'all') { dia.all = ev.target.checked; drawDiagrams(); }
      if (ev.target.dataset && ev.target.dataset.ract === 'stacked') { dia.stacked = ev.target.checked; page.querySelector('.rdgrid').classList.toggle('stacked', dia.stacked); ['current', 'reference'].forEach(applyZoom); }
    });
    page.addEventListener('click', (ev) => {
      const el = ev.target.closest('[data-ract]');
      if (!el) { onDiagramClick(ev); return; }
      const a = el.dataset.ract, d = el.dataset;
      if (a === 'all' || a === 'stacked') return;
      if (a === 'close') { close(); return; }
      if (a === 'tab') { st.tab = d.k; showTab(); page.querySelector('.rtabs').scrollTop = 0; writeHash(); return; }
      if (a === 'zoom') { zoomBy(d.side, d.z === 'fit' ? 'fit' : d.z === 'in' ? 1.4 : 1 / 1.4); return; }
      if (a === 'export') { exportDiagram(d.side, d.fmt); return; }
      if (a === 'fs') {
        const pane = page.querySelector('.rdpane[data-side="' + d.side + '"]');
        const max = () => { pane.classList.toggle('max'); el.textContent = pane.classList.contains('max') ? 'Exit full screen' : 'Full screen'; requestAnimationFrame(() => { dia.zoom[d.side] = 'fit'; applyZoom(d.side); }); };
        if (document.fullscreenElement) document.exitFullscreen();
        else if (pane.classList.contains('max')) max();
        else if (pane.requestFullscreen) pane.requestFullscreen().catch(max);
        else max();
        return;
      }
      if (a === 'file') { ev.preventDefault(); close(); ctx.jumpToFile(+d.f); return; }
      if (a === 'group') { ev.preventDefault(); close(); ctx.jumpToGroup(+d.g); return; }
      if (a === 'cur') select({ t: 'cur', k: d.k });
      else if (a === 'tgt') select({ t: 'tgt', i: +d.i });
      else if (a === 'gap') {
        select({ t: 'gap', g: d.g });
        // a gap row under the diagrams: bring the diagrams, where it is now highlighted, into view
        if (st.tab === 'compare' && el.tagName === 'TR') page.querySelector('.rdgrid').scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
      else if (a === 'edge') select({ t: 'edge', a: d.a, b: d.b });
      else if (a === 'link') select({ t: 'link', k: d.k, i: +d.i });
      else if (a === 'ext') select({ t: 'ext', j: +d.j });
      else if (a === 'fedge') select({ t: 'fedge', j: +d.j });
    });
    document.addEventListener('depgraph:page', (ev) => { if (ev.detail !== 'reference') close(); });
    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === 'r' || ev.key === 'R') { ev.preventDefault(); ev.stopImmediatePropagation(); if (st.open) close(); else open(); }
      else if (ev.key === 'Escape' && st.open) {
        ev.preventDefault(); ev.stopImmediatePropagation();
        const mx = page.querySelector('.rdpane.max');
        if (mx) { mx.querySelector('[data-ract="fs"]').click(); return; }
        if (st.sel) select(null); else close();
      }
    }, true);
    if (H.get('page') === 'reference') setTimeout(() => open(), 0);
    return { open, close, toggle: () => (st.open ? close() : open()), isOpen: () => st.open, hashParams, model: M };
  }

  root.DepgraphReference = { create, model };
})(typeof window !== 'undefined' ? window : globalThis);

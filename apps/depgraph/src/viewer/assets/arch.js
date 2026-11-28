/* depgraph architecture lens. Plain browser JS, loaded after lenses.js and before app.js.
 * Presents the `arch` block of the viewer data (src/arch/: repo-declared rules, layer 1 graph, history and class-level
 * metrics, the "Fix first" ranking); it computes nothing beyond colour steps and lookups.
 * window.DepgraphArch.create(ctx) returns a controller with the lens hooks lenses.js delegates to while the
 * Architecture lens is active (paint, legendHTML, defaultPanel, onSelect, customFocus, tooltipHTML, act) and
 * sectionHTML(target), the architecture section of file, group and folder panels in every lens.
 * Without a findings layer, standalone(ctx) wraps it in a two-lens switch (Structure, Architecture) with the same
 * hook interface app.js expects from lenses.js. */
(function () {
  'use strict';

  const RAMP = ['#2a2f36', '#4b3f86', '#8a4aa0', '#c4569a', '#ee7a7e', '#f8cf96'];
  const RAMP_LINE = ['#4c545e', '#7466c0', '#b170c8', '#e483bf', '#f9a4a6', '#fde6c4'];
  const VIOL = '#ff5d8f';   // rule violations (edges, badges)
  const CUT = '#e8833a';    // cheapest cut of a mutual dependency: the cycle colour
  const KIND = { hotspot: 'Hotspot', boundary: 'Rule', cycle: 'Cycle', coupling: 'Coupling', drift: 'Drift' };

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
  ];

  const METRICS = [
    { id: 'fix', name: 'Fix first', q: 'best Fix-first score of the items behind a node' },
    { id: 'hot', name: 'Hotspot', q: 'percentile of changes × percentile of complexity' },
    { id: 'churn', name: 'Churn', q: 'churn score: changed lines (added + deleted) in the git history window; a moved file counts only its edited lines, the lines a new file is created with count at a reduced weight. Files and folders: score (folders sum their files); groups: score per 100 lines of code (a group under 2,000 lines is measured as 2,000). Generated code left out' },
    { id: 'viol', name: 'Rule violations', q: 'imports that break a repo-declared rule, counted at the importing file' },
    { id: 'dist', name: 'Distance D', q: 'groups: main-sequence distance |A + I − 1|; files: hub score min(fan-in, fan-out)' },
  ];

  function create(ctx) {
    const { D, cy, esc, fmt, short, plural, G, NG, fPath, fBase, fDir, fGroup, fTest, groupFiles, S } = ctx;
    const fGen = ctx.fGen || [];
    const A = D.arch;
    const F = A.files;
    const H = A.history;
    const NF = fPath.length;
    const st = { metric: 'fix', fixLimit: 15, churnLimit: 15, churnGroupsAll: false, pairsAll: {}, groupsAll: false, open: null };
    const r2 = (x) => (x == null ? '–' : (Math.round(x * 100) / 100).toFixed(2));
    const pct = (x) => Math.round(x * 100) + '%';
    const href = (f, line) => A.sourceBase ? A.sourceBase + fPath[f].split('/').map(encodeURIComponent).join('/') + (line ? '#L' + line : '')
      : (D.repo && D.repo.root ? 'vscode://file' + encodeURI(D.repo.root.replace(/\/$/, '') + '/' + fPath[f]) + ':' + (line || 1) : null);
    const ln = (f, line) => { const u = href(f, line); return `<a class="ln"${u ? ` href="${esc(u)}" target="_blank" rel="noopener"` : ''} title="${esc(fPath[f])}:${line}">L${line}</a>`; };
    const fileLink = (f, max) => `<a class="path" data-act="file" data-f="${f}" title="${esc(fPath[f])}"><span class="dir">${esc(ctx.shortDir(fDir[f], max || 40))}</span><b>${esc(fBase[f])}</b></a>`;
    const gname = (g) => (g >= 0 && g < NG ? G[g].name : 'unassigned');
    const head = (kick, title, sub) => `<div class="lhead"><div class="kicker">${esc(kick)}</div><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
    const colHead = (val, aux, name) => `<div class="hhead" aria-hidden="true"><span class="nm">${name || ''}</span><span class="val">${val || ''}</span><span class="aux">${aux || ''}</span></div>`;
    // options: [value, label, reason it is unavailable (disables the button)]
    const seg = (name, value, options) => `<span class="mseg" role="group">${options.map(([v, l, off]) => `<button type="button" data-act="aset" data-k="${name}" data-v="${v}" class="${String(value) === String(v) ? 'on' : ''}" aria-pressed="${String(value) === String(v)}"${off ? ` disabled title="${esc(off)}"` : ''}>${l}</button>`).join('')}</span>`;
    const NO_HISTORY = 'No git history in this build (not a git checkout, or --history-months 0): churn and hotspots are off';
    const metricSeg = () => seg('metric', st.metric, METRICS.map((m) => [m.id, m.name, (m.id === 'churn' || m.id === 'hot') && !H ? NO_HISTORY : null]));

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
    A.fixFirst.forEach((it) => { if (it.pair && (it.kind === 'boundary' || it.kind === 'cycle')) { const k = it.pair[0] * (NG + 1) + it.pair[1]; if (!fixPairs.has(k)) fixPairs.set(k, it.kind); } });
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
    // churn: changed lines in the window per production code file (generated code left out), summed per group;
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
    // groups are compared by churn score per 100 lines of code: the plain sum mostly ranks them by size. A group
    // under RATE_FLOOR lines is measured as RATE_FLOOR lines, so a tiny group does not lead by a handful of edits.
    const RATE_FLOOR = 2000;
    for (let g = 0; g < K; g++) groupRate[g] = groupLoc[g] > 0 ? Math.round((1000 * groupScore[g]) / Math.max(groupLoc[g], RATE_FLOOR)) / 10 : 0;
    churnRank.sort((a, b) => CHS[b] - CHS[a] || CH[b] - CH[a] || REV[b] - REV[a] || a - b);
    const churnGroups = [];
    for (let g = 0; g < NG; g++) if (groupChurn[g] > 0) churnGroups.push(g);
    churnGroups.sort((a, b) => groupRate[b] - groupRate[a] || groupScore[b] - groupScore[a] || a - b);
    const rate = (x) => (x >= 100 ? fmt(Math.round(x)) : (Math.round(x * 10) / 10).toFixed(1));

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
      if (m === 'churn') return groupRate[g];
      if (g >= NG) return m === 'viol' ? groupViolOut[g] : null;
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
    // Churn sums over folders, so inside a group its files and folders are stepped against each other, not against
    // single files, which would put nearly every folder on the top step. The steps come from the group's units when it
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
    function clear() {
      cy.nodes().removeClass(CLASSES);
      cy.edges().removeClass('alq aviol acut afixe');
    }
    function edgePair(e) {
      const id = e.id();
      if (!(id.startsWith('ge:') || id.startsWith('xe:'))) return null;
      const [, a, b] = id.split(':').map(Number);
      return [a, b];
    }
    function paint() {
      cy.batch(() => {
        clear();
        cy.nodes().forEach((n) => {
          const s = nodeStep(n);
          if (s == null) return;
          n.addClass(s === 'quiet' ? 'qq' : 'q' + s);
        });
        // edges: Fix first marks the pairs behind its items, Rule violations every pair with a violation,
        // Distance the cheapest cut of every mutual pair; Hotspot none
        cy.edges().forEach((e) => {
          const p = edgePair(e), k = p ? p[0] * K + p[1] : -1;
          if (st.metric === 'fix' && fixPairs.has(k)) e.addClass((fixPairs.get(k) === 'cycle' ? 'acut' : 'aviol') + ' afixe');
          else if (st.metric === 'viol' && gpViol.has(k)) e.addClass('aviol');
          else if (st.metric === 'dist' && cutOf.has(k)) e.addClass('acut');
          else e.addClass('alq');
        });
      });
      ctx.labels();
    }
    function customFocus(ele) {
      if (!ele || !ele.isNode()) return false;
      const own = ele.connectedEdges();
      own.addClass('hl reveal');
      cy.edges().not(own).addClass('faded');
      return true;
    }

    // ------------------------------------------------------------ legend
    const fv = (x) => (st.metric === 'churn' ? (S.view !== 'group' ? rate(x) : short(x)) : st.metric === 'viol' || st.metric === 'dist' && S.view === 'group' ? fmt(x) : r2(x));
    const windowText = () => (H ? `last ${H.months} months` : 'no history');
    function legendHTML() {
      const sc = scales(), groupScale = S.view !== 'group';
      const s = groupScale ? sc.groups : unitSteps() || sc.files;
      const m = METRICS.find((x) => x.id === st.metric);
      const ticks = [s.min].concat(s.cuts, [s.max]);
      const unit = st.metric === 'dist' ? (groupScale ? 'distance D · groups' : 'hub score · files, folders')
        : st.metric === 'churn' ? `churn score${groupScale ? ' per 100 lines of code' : ''} · ${windowText()}${groupScale ? ' · groups' : ' · files and folders of this group'}`
          : m.name.toLowerCase() + (groupScale ? ' · groups' : ' · files, folders');
      const ramp = `<span class="ramp"><span class="rz"><i style="background:${RAMP[0]};border-color:${RAMP_LINE[0]}"></i><span>0</span></span><span class="rscale" style="width:${5 * 44}px"><span class="rsteps">${[1, 2, 3, 4, 5].map((k) => `<i style="background:${RAMP[k]};border-color:${RAMP_LINE[k]}" title="Step ${k} of 5"></i>`).join('')}</span><span class="ticks">${ticks.map((v, i) => `<span class="${i === 0 ? 'first' : i === ticks.length - 1 ? 'last' : ''}" style="left:${(100 * i) / 5}%">${fv(v)}</span>`).join('')}</span></span></span>`;
      const edges = (st.metric === 'fix' || st.metric === 'viol' ? `<span class="li"><span class="ln-sw" style="border-color:${VIOL};border-top-width:3px"></span>${st.metric === 'fix' ? 'Fix-first rule item' : 'breaks a repo rule'}</span>` : '')
        + (st.metric === 'fix' || st.metric === 'dist' ? `<span class="li"><span class="ln-sw" style="border-color:${CUT};border-top-width:3px;border-top-style:dashed"></span>cheapest cut of a mutual dependency</span>` : '')
        + (st.metric === 'churn' && H && H.truncated ? `<span class="li" style="color:${CUT}" title="The clone's history starts after the window: changed lines are undercounted">shallow history: undercounted</span>` : '');
      return `<span class="lg-t">${esc(unit)}</span>${ramp}<span class="li"><span class="sw" style="background:#1b1f25;border-color:#3a424c"></span>tests, non-code${st.metric === 'churn' ? ', generated' : ''}${S.view === 'group' ? ', other groups' : ''}</span>${edges}<span class="lg-t" style="opacity:.75">${esc(m.q)}</span>`;
    }

    // ------------------------------------------------------------ churn (panels and sections)
    const rampSw = (s) => (s > 0 ? `<span class="sw" style="background:${RAMP[s]};border-color:${RAMP_LINE[s]}"></span>` : `<span class="sw" style="background:#1b1f25;border-color:#3a424c"></span>`);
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
        <div class="spark-k"><span>${esc(H.buckets[0])}</span><span class="spark-m">changed in <b>${fmt(active)}</b> of ${fmt(NB)} months · busiest ${short(max)} lines</span><span>${esc(H.until)}</span></div></div>`;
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
    // stats and sparkline for one file, a group or a set of files
    function churnBlock(lines, added, deleted, third, series, rank, bare) {
      if (!H) return '';
      const h3 = bare ? '' : `<h3 class="ah3">Churn <span>${windowText()}${H.truncated ? ' · undercounted: shallow history' : ''}</span></h3>`;
      if (!lines) return `${h3}<div class="note">No changed lines in the window (${esc(H.since)} to ${esc(H.until)}).</div>`;
      return `${h3}
        <div class="stats">
          <div><div class="v">${fmt(lines)}</div><div class="k">changed lines${rank || ''}</div></div>
          <div><div class="v">${SPLIT ? plusMinus(added, deleted) : '–'}</div><div class="k">${SPLIT ? 'added / deleted' : 'added / deleted: not in this data'}</div></div>
          <div><div class="v">${third[0]}</div><div class="k">${third[1]}</div></div>
        </div>${spark(series)}`;
    }
    const scoreNote = () => (WEIGHT != null ? `<div class="note">Ranked by churn score: changed lines, with the lines a new file is created with counted at ${pct(WEIGHT)}. A moved file counts only its edited lines.</div>` : '');
    function churnFileRows(files, max) {
      const top = CHS[files[0]] || 1;
      return `<div class="hlist">${colHead(WEIGHT != null ? 'score' : 'lines', 'changes', 'file')}${files.map((f) => `<div class="hrow" data-act="file" data-f="${f}"><span class="nm"><span class="fn">${esc(fBase[f])}</span><span class="fp">${NEW[f] > 0 ? '<span class="cnew" title="Created in the window: the lines it was created with count at ' + pct(WEIGHT) + '">new</span> · ' : ''}${SPLIT ? `+${short(F.added[f])} −${short(F.deleted[f])} · ` : ''}${esc(ctx.shortDir(fDir[f], SPLIT ? (NEW[f] > 0 ? 18 : 24) : max || 40))}</span></span><span class="val">${short(CHS[f])}</span><span class="aux">${fmt(REV[f])}</span><span class="sharebar warm"><i style="width:${(100 * CHS[f]) / top}%"></i></span></div>`).join('')}</div>`;
    }
    function churnHTML() {
      if (!H) return `<h2>Where does the code change most?</h2><div class="note">${esc(NO_HISTORY)}.</div>`;
      let lines = 0, added = 0, deleted = 0;
      for (let g = 0; g < K; g++) { lines += groupChurn[g]; added += groupAdded[g]; deleted += groupDeleted[g]; }
      const sc = scales().groups, top = groupRate[churnGroups[0]] || 1;
      let series = null;
      if (groupSeries) { series = new Float64Array(NB); for (const gs of groupSeries) for (let i = 0; i < NB; i++) series[i] += gs[i]; }
      let h = `<h2>Where does the code change most? <span>${windowText()}</span></h2>${shallowNote()}`;
      h += churnBlock(lines, added, deleted, [fmt(H.commits), `commits · ${fmt(churnRank.length)} of ${fmt(A.codeFiles)} production files changed`], series, '', true);
      h += `<h3 class="ah3">Most-changed files <span>production code, generated left out</span></h3>${scoreNote()}`;
      h += churnRank.length ? churnFileRows(churnRank.slice(0, st.churnLimit), 40) : '<div class="note">No production file changed in the window.</div>';
      if (churnRank.length > 15) h += `<div class="listfoot"><span>${plural(churnRank.length, 'changed file')}</span><button type="button" class="linkbtn" data-act="aset" data-k="churnLimit" data-v="${st.churnLimit > 15 ? 15 : 50}">${st.churnLimit > 15 ? 'Show 15' : 'Show 50'}</button></div>`;
      h += `<h3 class="ah3">Most-changed groups <span>churn score per 100 lines of code</span></h3><div class="note">Per 100 lines of production code, so large groups do not lead by size alone; a group under ${fmt(RATE_FLOOR)} lines is measured as ${fmt(RATE_FLOOR)}.</div><div class="hlist">${colHead('per 100', 'lines', 'feature group')}${churnGroups.slice(0, st.churnGroupsAll ? NG : 12).map((g) => `<div class="hrow" data-act="expand" data-g="${g}" title="Open ${esc(G[g].name)} and its most-changed files">${rampSw(sc.step(groupRate[g]))}<span class="nm"><span class="fn">${esc(G[g].name)}</span><span class="fp">${SPLIT ? `+${short(groupAdded[g])} −${short(groupDeleted[g])} · ` : ''}${fmt(groupChanged[g])} of ${fmt(A.groups[g].files)} files changed</span></span><span class="val">${rate(groupRate[g])}</span><span class="aux">${short(groupChurn[g])}</span><span class="sharebar warm"><i style="width:${(100 * groupRate[g]) / top}%"></i></span></div>`).join('') || '<div class="note">No group changed in the window.</div>'}</div>`;
      if (churnGroups.length > 12) h += `<div class="listfoot"><span>${plural(churnGroups.length, 'changed group')}</span><button type="button" class="linkbtn" data-act="aset" data-k="churnGroupsAll" data-v="${st.churnGroupsAll ? 0 : 1}">${st.churnGroupsAll ? 'Show 12' : 'Show all'}</button></div>`;
      if (groupChurn[NG] > 0) h += `<div class="note">Not a feature (files without a feature group, not ranked): ${fmt(groupChurn[NG])} changed lines in ${plural(groupChanged[NG], 'file')}.</div>`;
      return h;
    }

    // ------------------------------------------------------------ panels
    function fixRow(it, i) {
      const at = it.at.slice(0, 3).map((v) => `${ln(v.from, v.line)}`).join('');
      return `<div class="rrow afix" data-act="afix" data-i="${i}">
        <span class="rk">${i + 1}</span>
        <span class="nm"><span class="fn"><span class="akind k-${it.kind}">${KIND[it.kind]}</span>${esc(it.title)}</span><span class="fp">${esc(it.why)}</span></span>
        <span class="rv">${r2(it.score)}</span>
        <span class="mini" title="activity ${r2(it.activity)} · badness ${r2(it.badness)} · reach ${r2(it.reach)}"><span><i style="width:${100 * it.activity}%"></i></span><span class="r"><i style="width:${100 * it.reach}%"></i></span></span>
        <span class="meta">activity <b>${r2(it.activity)}</b> × badness <b>${r2(it.badness)}</b> × reach <b>${r2(it.reach)}</b> ${at}</span>
      </div>`;
    }
    function fixList(items, limit, offsetOf) {
      return `<div class="rlist">${items.slice(0, limit).map((it) => fixRow(it, offsetOf(it))).join('')}</div>`;
    }
    function rulesHTML() {
      if (!A.rules.length) return `<h2>Repo-declared rules</h2><div class="note">No rules file for this repository. Declare the repository's own rules in <code>rules/${esc(D.repo.name)}.yml</code> (see rules/README.md) to check them here.</div>`;
      return A.rules.map((r, ri) => {
        const src = r.source ? `<div class="note">Stated in <code>${esc(r.source.file)}${r.source.line ? ':' + r.source.line : ''}</code>${r.source.quote ? `: “${esc(r.source.quote)}”` : ''}</div>` : '';
        const all = st.pairsAll[ri];
        const pairs = all ? r.pairs : r.pairs.slice(0, 10);
        const gap = r.unenforcedImports != null && r.imports ? `<div class="formula"><b>${pct(r.unenforcedImports / r.imports)}</b> of the violating imports (${fmt(r.unenforcedImports)} of ${fmt(r.imports)}) target modules the repository's own check does not cover; it checks ${plural(r.enforcedFor.length, 'module')} of ${fmt(r.modules)}.</div>` : '';
        return `<h2>${esc(r.name)} <span>${esc(r.id)}</span></h2>${src}
          <div class="stats">
            <div><div class="v" style="color:${r.imports ? VIOL : 'inherit'}">${fmt(r.imports)}</div><div class="k">violating imports</div></div>
            <div><div class="v">${fmt(r.filePairs)}</div><div class="k">file pairs</div></div>
            <div><div class="v">${fmt(r.pairs.length)}</div><div class="k">${r.kind === 'module-access' ? 'module pairs, of ' + fmt(r.modules) + ' modules' : 'rule pairs'}</div></div>
          </div>
          <div class="note">${esc(r.allows)}.${r.note ? ' ' + esc(r.note) : ''}</div>${gap}
          ${r.pairs.length ? `<div class="hlist">${colHead('file pairs', 'imports', 'importing module → target module')}${pairs.map((p, pi) => `<details class="evrow"><summary><span class="nm"><span class="fn">${esc(p.from)} → ${esc(p.to)}${p.enforced === false ? ' <span class="badge" title="No enforcing check in the repository covers the target module">unchecked</span>' : p.enforced ? ' <span class="badge" title="The repository checks this target module; these imports are likely exempted there">checked</span>' : ''}</span><span class="fp">${plural(new Set(p.violations.map((v) => v.to)).size, 'internal file')} reached</span></span><span class="val">${fmt(p.filePairs)}</span><span class="aux">${fmt(p.imports)}</span></summary>
            <div class="locs">${p.violations.slice(0, 60).map((v) => `<div class="loc">${ln(v.from, v.line)}${fileLink(v.from, 30)}<div class="tgt">→ ${fileLink(v.to, 30)}</div></div>`).join('')}${p.violations.length > 60 ? `<div class="note">+${fmt(p.violations.length - 60)} more in architecture.json</div>` : ''}</div></details>`).join('')}</div>
          ${r.pairs.length > 10 ? `<div class="listfoot"><span>${plural(r.pairs.length, 'pair')}</span><button type="button" class="linkbtn" data-act="aset" data-k="pairsAll" data-v="${ri}">${all ? 'Show top 10' : 'Show all ' + r.pairs.length}</button></div>` : ''}` : '<div class="emptyst ok">No violations: the code follows this rule everywhere it applies.</div>'}`;
      }).join('');
    }
    function structureHTML() {
      const R = A.repo;
      const langs = Object.entries(R.byLanguage).map(([l, x]) => `${esc(l)} ${r2(x.propagationCost)} <small>(${fmt(x.files)} files)</small>`).join(' · ');
      const cuts = A.mutual.slice(0, 10);
      return `<h2>Structure <span>production code graph</span></h2>
        <div class="stats">
          <div><div class="v">${pct(R.propagationCost)}</div><div class="k">propagation cost: share of the code an average file reaches</div></div>
          <div><div class="v">${fmt(R.largestCycle)}</div><div class="k">files in the largest import cycle · ${fmt(R.filesInCycles)} in cycles</div></div>
          <div><div class="v">${fmt(R.mutualPairs)}</div><div class="k">mutual group pairs · cut ${fmt(R.cutImports)} imports to break all</div></div>
        </div>
        <div class="note">Propagation cost by language (same-language edges only): ${langs || '–'}.</div>
        <h3 class="ah3">Cheapest cuts <span>fewest imports in the weaker direction</span></h3>
        <div class="hlist">${colHead('cut', 'other way', 'mutual dependency')}${cuts.map((m) => `<div class="hrow" data-act="gedge" data-a="${m.cutFrom}" data-b="${m.cutTo}"><span class="nm"><span class="fn">${esc(gname(m.cutFrom))} → ${esc(gname(m.cutTo))}</span><span class="fp">${m.cut.slice(0, 2).map((v) => esc(fBase[v.from]) + ':' + v.line).join(', ')}${m.cut.length > 2 ? '…' : ''}</span></span><span class="val">${fmt(m.cut.length)}</span><span class="aux">${fmt(m.cutFrom === m.a ? m.ba : m.ab)}</span></div>`).join('') || '<div class="note">No mutual group dependencies.</div>'}</div>`;
    }
    function groupsHTML() {
      const rows = A.groups.map((g, i) => ({ g, i })).filter((x) => x.g.files > 0).sort((a, b) => (b.g.distance ?? -1) - (a.g.distance ?? -1) || a.i - b.i);
      const shown = st.groupsAll ? rows : rows.slice(0, 12);
      return `<h3 class="ah3">Groups by main-sequence distance <span>D = |A + I − 1|</span></h3>
        <table class="t atab"><thead><tr><th>Group</th><th title="Production code files">Files</th><th title="Afferent coupling: files outside that depend on the group">Ca</th><th title="Efferent coupling: files outside the group depends on">Ce</th><th title="Instability Ce / (Ca + Ce)">I</th><th title="Abstractness: interfaces and abstract classes / typed files">A</th><th>D</th></tr></thead><tbody>
        ${shown.map(({ g, i }) => `<tr class="click" data-act="group" data-g="${i}"><td>${esc(G[i].name)}</td><td>${fmt(g.files)}</td><td>${fmt(g.ca)}</td><td>${fmt(g.ce)}</td><td>${r2(g.instability)}</td><td>${r2(g.abstractness)}</td><td><b>${r2(g.distance)}</b></td></tr>`).join('')}
        </tbody></table>
        ${rows.length > 12 ? `<div class="listfoot"><span>${plural(rows.length, 'group')}</span><button type="button" class="linkbtn" data-act="aset" data-k="groupsAll" data-v="${!st.groupsAll}">${st.groupsAll ? 'Show 12' : 'Show all'}</button></div>` : ''}
        <div class="note">D near 1 with I near 0: stable and concrete, hard to change (zone of pain); with I near 1 and A near 1: abstractions nobody uses.</div>`;
    }
    function hubsHTML() {
      const files = [];
      for (let f = 0; f < NF; f++) if (F.prod[f] && F.hub[f] > 0) files.push(f);
      files.sort((a, b) => F.hub[b] - F.hub[a] || F.fanIn[b] - F.fanIn[a] || a - b);
      return `<h3 class="ah3">Hub files <span>min(fan-in, fan-out)</span></h3><div class="hlist">${colHead('hub', 'in / out')}${files.slice(0, 8).map((f) => `<div class="hrow" data-act="file" data-f="${f}"><span class="nm"><span class="fn">${esc(fBase[f])}</span><span class="fp">${esc(ctx.shortDir(fDir[f], 46))}</span></span><span class="val">${fmt(F.hub[f])}</span><span class="aux">${fmt(F.fanIn[f])} / ${fmt(F.fanOut[f])}</span></div>`).join('')}</div>`;
    }
    function historyHTML() {
      const H = A.history;
      if (!H) return '<h2>History</h2><div class="note">No git history (not a git checkout, or --history-months 0): churn, hotspots, ownership and change coupling are off.</div>';
      const single = hotRank.slice(0, 100).filter((f) => F.authors[f] === 1 || F.mainShare[f] >= 0.8).length;
      return `<h2>History <span>${esc(H.since)} to ${esc(H.until)}</span></h2>
        <div class="stats">
          <div><div class="v">${fmt(H.commits)}</div><div class="k">commits · ${fmt(H.authors)} authors</div></div>
          <div><div class="v">${fmt(A.coupling.length)}</div><div class="k">hidden change couplings</div></div>
          <div><div class="v">${fmt(single)}</div><div class="k">of the top 100 hotspots have one main author (80%+)</div></div>
        </div>
        ${H.truncated ? '<div class="na-box"><span class="sw na"></span><div><b>Shallow clone.</b> Its history starts after the window, so churn and coupling are undercounted.</div></div>' : ''}
        <h3 class="ah3">Hotspots <span>changes × complexity (${A.complexitySource === 'lizard' ? 'lizard sum of CCN' : 'lines of code'})</span></h3>
        <div class="hlist">${colHead('hotspot', 'changes')}${hotRank.slice(0, 10).map((f) => `<div class="hrow" data-act="file" data-f="${f}"><span class="nm"><span class="fn">${esc(fBase[f])}</span><span class="fp">complexity ${fmt(F.complexity[f])} · ${plural(F.authors[f], 'author')}, main ${pct(F.mainShare[f])}</span></span><span class="val">${r2(F.hotspot[f])}</span><span class="aux">${fmt(F.revisions[f])}</span></div>`).join('')}</div>
        <h3 class="ah3">Change coupling without a dependency <span>different groups, no static import</span></h3>
        <div class="hlist">${colHead('shared', 'coupling')}${A.coupling.slice(0, 10).map((c) => `<div class="hrow" data-act="file" data-f="${c.a}"><span class="nm"><span class="fn">${esc(fBase[c.a])} + ${esc(fBase[c.b])}</span><span class="fp">${esc(gname(fGroup[c.a]))} · ${esc(gname(fGroup[c.b]))}</span></span><span class="val">${fmt(c.shared)}</span><span class="aux">${pct(c.degree)}</span></div>`).join('') || '<div class="note">No pair passes the filter.</div>'}</div>
        <div class="note">Pairs from commits with at most ${fmt(H.maxCommitFiles)} files, at least ${fmt(H.minShared)} shared commits and ${pct(H.minDegree)} coupling; tests, translations and generated files left out.</div>`;
    }
    function classHTML() {
      const gc = A.godClasses;
      return `<h2>Classes <span>from the lint aggregator</span></h2>
        <div class="stats">
          <div><div class="v">${fmt(gc.length)}</div><div class="k">god classes (PMD GodClass)</div></div>
          <div><div class="v">${fmt(A.duplication.length)}</div><div class="k">files with duplicated code</div></div>
        </div>
        ${A.duplication.length ? '' : '<div class="note">No duplication findings: no CPD-style backend ran in the findings file.</div>'}
        ${gc.length ? `<div class="hlist">${colHead('WMC', 'TCC')}${gc.slice(0, 8).map((g) => `<div class="hrow" data-act="file" data-f="${g.file}"><span class="nm"><span class="fn">${esc(fBase[g.file])}</span><span class="fp">ATFD ${g.atfd ?? '–'} · ${esc(gname(fGroup[g.file]))}</span></span><span class="val">${g.wmc ?? '–'}</span><span class="aux">${g.tcc == null ? '–' : g.tcc + '%'}</span></div>`).join('')}</div>` : ''}`;
    }
    function howHTML() {
      return `<details class="ahow"><summary>How Fix first is ranked</summary><ul>
        <li><b>score = activity × badness × reach</b>, each 0 to 1 as a repo-relative percentile (share of production code files with a value at or below).</li>
        <li><b>Hotspot</b>: activity = changes, badness = complexity (and finding score with a findings layer), reach = fan-in.</li>
        <li><b>Rule</b>: one item per broken rule and module pair; activity = mean changes of the importing files, badness = imports of the pair among all pairs, reach = mean fan-in of the reached internal files.</li>
        <li><b>Cycle</b>: one item per mutual group dependency; activity = changes of the cut's importing files, badness = 1 / (1 + log2 imports to cut), reach = the two groups' afferent coupling.</li>
        <li><b>Coupling</b>: files of different groups that change together without an import; activity = shared commits, badness = coupling degree, reach = fan-in.</li>
        <li>Kinds are interleaved: the best of each kind first, so one kind cannot crowd out the others.</li></ul></details>`;
    }
    function defaultPanel() {
      S.edgePanel = null;
      S.redraw = () => defaultPanel();
      if (S.view === 'group' && ctx.GV) { groupPanel(ctx.GV.gi); return true; }
      const H = A.history;
      let h = head('Architecture', 'Which architecture rules break, and what to fix first?', `${D.repo.commit ? '<code>' + esc(D.repo.commit.slice(0, 12)) + '</code> · ' : ''}${H ? esc(H.since) + ' to ' + esc(H.until) : 'no history'} · ${fmt(A.codeFiles)} production code files`);
      h += `<div class="actions">${metricSeg()}</div>`;
      if (!H) h += '<div class="note">Churn is unavailable: no git history in this build (not a git checkout, or --history-months 0).</div>';
      if (st.metric === 'churn') h += churnHTML();
      h += `<h2>Fix first <span>top root causes</span></h2>${howHTML()}`;
      h += fixList(A.fixFirst, st.fixLimit, (it) => A.fixFirst.indexOf(it));
      if (A.fixFirst.length > st.fixLimit) h += `<button class="btn showmore" data-act="aset" data-k="fixLimit" data-v="${st.fixLimit + 35}">Show more of ${fmt(A.fixFirst.length - st.fixLimit)}</button>`;
      h += rulesHTML() + structureHTML() + groupsHTML() + hubsHTML() + historyHTML() + classHTML();
      ctx.setPanel(h);
      return true;
    }
    function groupPanel(gi) {
      let h = head('Architecture · group', esc(G[gi].name), '');
      h += `<div class="actions"><button class="btn" data-act="overview">← All feature groups</button><button class="btn" data-act="lstruct" data-g="${gi}">Group details</button>${metricSeg()}</div>`;
      if (st.metric === 'churn' && H) {
        const top = churnRank.filter((f) => fGroup[f] === gi).slice(0, 12);
        h += groupChurnHTML(gi) + `<h3 class="ah3">Most-changed files here <span>production code, generated left out</span></h3>${top.length ? churnFileRows(top, 40) : '<div class="note">No production file of this group changed in the window.</div>'}`;
        h += groupSection(gi, true);
      } else h += sectionHTML({ group: gi });
      const items = A.fixFirst.filter((it) => (it.file != null && fGroup[it.file] === gi) || (it.pair && it.pair.indexOf(gi) >= 0) || it.at.some((v) => fGroup[v.from] === gi));
      h += `<h2>Fix first in this group <span>${fmt(items.length)} of the top ${fmt(A.fixFirst.length)}</span></h2>${items.length ? fixList(items, 20, (it) => A.fixFirst.indexOf(it)) : '<div class="note">None of the top items is in this group.</div>'}`;
      const hot = hotRank.filter((f) => fGroup[f] === gi).slice(0, 10);
      if (hot.length) h += `<h2>Hotspots here</h2><div class="hlist">${colHead('hotspot', 'changes')}${hot.map((f) => `<div class="hrow" data-act="file" data-f="${f}"><span class="nm"><span class="fn">${esc(fBase[f])}</span><span class="fp">complexity ${fmt(F.complexity[f])}</span></span><span class="val">${r2(F.hotspot[f])}</span><span class="aux">${fmt(F.revisions[f])}</span></div>`).join('')}</div>`;
      ctx.setPanel(h);
    }

    // ------------------------------------------------------------ detail sections (every lens)
    function sectionHTML(t) {
      if (t.file != null) return fileSection(t.file);
      if (t.group != null) return groupSection(t.group);
      if (t.files) return filesSection(t.files);
      return '';
    }
    function fileSection(f) {
      if (!F.prod[f]) return `<h2>Architecture</h2><div class="note">${fTest[f] ? 'Test file' : 'Not production code'}: left out of the architecture metrics.</div>`;
      const g = godOf.get(f);
      const outs = [], ins = [];
      A.rules.forEach((r) => r.pairs.forEach((p) => p.violations.forEach((v) => { if (v.from === f) outs.push({ r, p, v }); if (v.to === f) ins.push({ r, p, v }); })));
      const coupled = (coupledOf.get(f) || []).map((i) => A.coupling[i]);
      const fixI = A.fixFirst.findIndex((it) => it.file === f || it.at.some((v) => v.from === f));
      // with the Churn colouring the churn block leads, so a click on a most-changed row lands on its evidence
      let h = `${H && st.metric === 'churn' ? fileChurnHTML(f) : ''}<h2>Architecture <span>layer 1 and repo rules</span></h2>
        <div class="stats">
          <div><div class="v">${fmt(F.fanIn[f])}</div><div class="k">fan-in · files using it</div></div>
          <div><div class="v">${fmt(F.fanOut[f])}</div><div class="k">fan-out · files it uses</div></div>
          <div><div class="v">${fmt(F.hub[f])}</div><div class="k">hub score</div></div>
          <div><div class="v">${A.history ? fmt(F.revisions[f]) : '–'}</div><div class="k">changes in ${A.history ? A.history.months + ' months' : 'the window'}</div></div>
          <div><div class="v">${A.history ? fmt(F.authors[f]) : '–'}</div><div class="k">authors · main ${pct(F.mainShare[f])}</div></div>
          <div><div class="v">${r2(F.hotspot[f])}</div><div class="k">hotspot${hotRank.indexOf(f) >= 0 ? ' · #' + fmt(hotRank.indexOf(f) + 1) : ''}</div></div>
          <div><div class="v">${fmt(F.complexity[f])}</div><div class="k">${A.complexitySource === 'lizard' ? 'sum of CCN · max ' + fmt(F.maxCcn[f]) + ' in ' + plural(F.functions[f], 'function') : 'lines of code (complexity proxy)'}</div></div>
          <div><div class="v" style="color:${outs.length ? VIOL : 'inherit'}">${fmt(outs.length)}</div><div class="k">rule-breaking imports · ${fmt(ins.length)} into it</div></div>
        </div>`;
      // grouping drift of the primary intended grouping: where its dependencies and its cluster say it belongs
      const dg = A.drift && A.drift.groupings.find((x) => x.id === A.drift.primary);
      if (dg && dg.files.own[f] >= 0 && dg.files.ownShare[f] >= 0) {
        const one = dg.id === 'modules' ? 'module' : 'group', b = dg.files.best[f];
        h += `<div class="note">${dg.files.misplaced[f] ? '<span class="akind k-drift">Misplaced</span>' : 'Drift:'} ${pct(dg.files.ownShare[f])} of its dependencies are with its own ${one} ${esc(dg.names[dg.files.own[f]])}${b >= 0 ? `, ${pct(dg.files.bestShare[f])} with ${esc(dg.names[b])}` : ''}; its cluster is mostly another ${one} in ${pct(dg.files.away[f])} of the runs.</div>`;
      }
      const badges = [];
      if (F.cycle[f] > 1) badges.push(`<span class="badge cycle">in an import cycle of ${fmt(F.cycle[f])} files</span>`);
      if (F.abstract[f]) badges.push('<span class="badge">abstract: interfaces / abstract classes only</span>');
      if (g) badges.push(`<span class="badge" style="border-color:${VIOL};color:${VIOL}">god class ${ln(f, g.line)} WMC ${g.wmc ?? '?'} · ATFD ${g.atfd ?? '?'} · TCC ${g.tcc ?? '?'}%</span>`);
      if (fixI >= 0) badges.push(`<span class="badge chip" data-act="afix" data-i="${fixI}">Fix first #${fixI + 1}</span>`);
      if (badges.length) h += `<div class="chips">${badges.join(' ')}</div>`;
      if (H && st.metric !== 'churn') h += fileChurnHTML(f);
      if (outs.length) h += `<h3 class="ah3">Imports that break a repo rule <span>${fmt(outs.length)}</span></h3><div class="deps">${outs.slice(0, 40).map((x) => `<div class="dep">${ln(f, x.v.line)}<div>${fileLink(x.v.to, 40)}<div class="meta"><span class="kind" style="color:${VIOL}">${esc(x.r.id)}</span> ${esc(x.p.from)} → ${esc(x.p.to)}</div></div></div>`).join('')}</div>`;
      if (ins.length) h += `<h3 class="ah3">Rule-breaking imports into it <span>${fmt(ins.length)}</span></h3><div class="deps">${ins.slice(0, 20).map((x) => `<div class="dep">${ln(x.v.from, x.v.line)}<div>${fileLink(x.v.from, 40)}<div class="meta">${esc(x.p.from)} → ${esc(x.p.to)}</div></div></div>`).join('')}${ins.length > 20 ? `<div class="note">+${fmt(ins.length - 20)} more</div>` : ''}</div>`;
      if (coupled.length) h += `<h3 class="ah3">Changes together with <span>no import between them</span></h3><div class="hlist">${colHead('shared', 'coupling')}${coupled.slice(0, 8).map((c) => { const o = c.a === f ? c.b : c.a; return `<div class="hrow" data-act="file" data-f="${o}"><span class="nm"><span class="fn">${esc(fBase[o])}</span><span class="fp">${esc(gname(fGroup[o]))}</span></span><span class="val">${fmt(c.shared)}</span><span class="aux">${pct(c.degree)}</span></div>`; }).join('')}</div>`;
      return h;
    }
    function groupSection(gi, noChurn) {
      if (gi >= NG) return `<h2>Architecture</h2><div class="note">Unassigned files are not a group: no group metrics. ${fmt(groupViolOut[gi])} rule-breaking imports start here.</div>${noChurn ? '' : groupChurnHTML(gi)}`;
      const g = A.groups[gi];
      const mutual = A.mutual.filter((m) => m.a === gi || m.b === gi);
      const outPairs = [];
      for (let b = 0; b < K; b++) { const x = gpViol.get(gi * K + b); if (x) outPairs.push({ b, n: x.length }); }
      outPairs.sort((x, y) => y.n - x.n || x.b - y.b);
      const lead = !noChurn && st.metric === 'churn';
      return `${lead ? groupChurnHTML(gi) : ''}<h2>Architecture <span>layer 1 and repo rules</span></h2>
        <div class="stats">
          <div><div class="v">${fmt(g.ca)}</div><div class="k">Ca · files outside using it</div></div>
          <div><div class="v">${fmt(g.ce)}</div><div class="k">Ce · files outside it uses</div></div>
          <div><div class="v">${r2(g.instability)}</div><div class="k">instability I</div></div>
          <div><div class="v">${r2(g.abstractness)}</div><div class="k">abstractness A</div></div>
          <div><div class="v">${r2(g.distance)}</div><div class="k">distance D = |A + I − 1|</div></div>
          <div><div class="v" style="color:${groupViolOut[gi] ? VIOL : 'inherit'}">${fmt(groupViolOut[gi])}</div><div class="k">rule-breaking imports out · ${fmt(groupViolIn[gi])} in</div></div>
        </div>
        ${outPairs.length ? `<h3 class="ah3">Rule-breaking imports to <span>imports</span></h3><div class="list">${outPairs.slice(0, 8).map((x) => `<div class="it" data-act="gedge" data-a="${gi}" data-b="${x.b}"><span class="n">${esc(gname(x.b))}</span><span class="c">${fmt(x.n)}</span></div>`).join('')}</div>` : ''}
        ${mutual.length ? `<h3 class="ah3">Mutual dependencies <span>cut · other way</span></h3><div class="list">${mutual.slice(0, 8).map((m) => { const o = m.a === gi ? m.b : m.a; return `<div class="it" data-act="gedge" data-a="${m.cutFrom}" data-b="${m.cutTo}"><span class="n">${esc(gname(o))} <span class="badge cycle">cut ${esc(gname(m.cutFrom))} → ${esc(gname(m.cutTo))}</span></span><span class="c">${fmt(m.cut.length)} · ${fmt(m.cutFrom === m.a ? m.ba : m.ab)}</span></div>`; }).join('')}</div>` : ''}
        ${noChurn || lead ? '' : groupChurnHTML(gi)}`;
    }
    function fileChurnHTML(f) {
      const ri = churnRank.indexOf(f);
      const commits = A.sourceBase && A.sourceBase.includes('/blob/') ? `changes · <a href="${esc(A.sourceBase.replace('/blob/', '/commits/') + fPath[f].split('/').map(encodeURIComponent).join('/'))}" target="_blank" rel="noopener">commits touching it</a>` : 'changes (commits touching it)';
      let h = churnBlock(CH[f] || 0, SPLIT ? F.added[f] : 0, SPLIT ? F.deleted[f] : 0, [fmt(REV[f] || 0), commits], SER ? SER[f] : null, ri >= 0 ? ` · #${fmt(ri + 1)} of ${fmt(churnRank.length)} changed files` : '');
      if (WEIGHT != null && NEW[f] > 0) h += `<div class="note"><span class="cnew">New file:</span> created in the window with ${fmt(NEW[f])} lines, which count at ${pct(WEIGHT)}. Churn score <b>${fmt(CHS[f])}</b> instead of ${fmt(CH[f])}.</div>`;
      if (fGen[f] && CH[f]) h += '<div class="note">Generated code: left out of the Churn colouring and rankings.</div>';
      return h;
    }
    function groupChurnHTML(gi) {
      const ri = churnGroups.indexOf(gi);
      return churnBlock(groupChurn[gi], groupAdded[gi], groupDeleted[gi], [fmt(groupChanged[gi]), `of ${fmt(gi < NG ? A.groups[gi].files : groupChanged[gi])} production code files changed`], groupSeries ? groupSeries[gi] : null, (groupLoc[gi] > 0 ? ` · score ${rate(groupRate[gi])} per 100 lines of code` : '') + (ri >= 0 ? ` · #${fmt(ri + 1)} of ${fmt(churnGroups.length)} groups` : ''));
    }
    function filesSection(files) {
      let viol = 0, hot = 0, best = -1, cyc = 0, lines = 0, added = 0, deleted = 0, changed = 0, prod = 0;
      for (const f of files) {
        viol += F.violationsOut[f]; if (F.hotspot[f] > hot) { hot = F.hotspot[f]; best = f; } if (F.cycle[f] > 1) cyc++;
        if (churnOK(f)) { prod++; if (CH[f] > 0) { changed++; lines += CH[f]; if (SPLIT) { added += F.added[f]; deleted += F.deleted[f]; } } }
      }
      return `<h2>Architecture</h2><div class="stats">
        <div><div class="v" style="color:${viol ? VIOL : 'inherit'}">${fmt(viol)}</div><div class="k">rule-breaking imports</div></div>
        <div><div class="v">${r2(hot)}</div><div class="k">top hotspot${best >= 0 ? ' · ' + esc(fBase[best]) : ''}</div></div>
        <div><div class="v">${fmt(cyc)}</div><div class="k">files in import cycles</div></div></div>
        ${prod ? churnBlock(lines, added, deleted, [fmt(changed), `of ${fmt(prod)} production files changed`], seriesOf(files), '') : ''}`;
    }

    // ------------------------------------------------------------ selection, tooltips, actions
    function edgeEvidence(a, b) {
      const vs = gpViol.get(a * K + b) || [];
      const ci = cutOf.get(a * K + b);
      if (!vs.length && ci == null) return false;
      S.edgePanel = null;
      S.redraw = () => edgeEvidence(a, b);
      let h = head('Architecture · dependency', `${esc(gname(a))} → ${esc(gname(b))}`, '');
      h += `<div class="actions"><button class="btn" data-act="ledges" data-a="${a}" data-b="${b}">All file edges</button></div>`;
      if (ci != null) {
        const m = A.mutual[ci];
        h += `<h2>Cheapest cut <span>${plural(m.cut.length, 'import')}</span></h2><div class="note">${esc(gname(m.a))} and ${esc(gname(m.b))} depend on each other (${fmt(m.cutFrom === m.a ? m.ab : m.ba)} imports this way, ${fmt(m.cutFrom === m.a ? m.ba : m.ab)} the other). Removing these imports breaks the mutual dependency.</div>
          <div class="deps">${m.cut.slice(0, 60).map((v) => `<div class="dep">${ln(v.from, v.line)}<div>${fileLink(v.from, 40)}<div class="meta">→ ${esc(fBase[v.to])}</div></div></div>`).join('')}</div>`;
      }
      if (vs.length) {
        h += `<h2>Imports that break a repo rule <span>${fmt(vs.length)}</span></h2><div class="deps">${vs.slice(0, 80).map((v) => `<div class="dep">${ln(v.from, v.line)}<div>${fileLink(v.from, 40)}<div class="meta"><span class="kind" style="color:${VIOL}">${esc(A.rules[v.rule].id)}</span> ${esc(v.pair)} · → ${esc(fBase[v.to])}</div></div></div>`).join('')}${vs.length > 80 ? `<div class="note">+${fmt(vs.length - 80)} more</div>` : ''}</div>`;
      }
      ctx.setPanel(h);
      return true;
    }
    function onSelect(ele) {
      if (!ele || (ele.empty && ele.empty())) return false;
      if (ele.isEdge()) { const p = edgePair(ele); return p ? edgeEvidence(p[0], p[1]) : false; }
      return false;
    }
    function tooltipHTML(t) {
      if (t.isEdge()) {
        const p = edgePair(t);
        if (!p) return '';
        const n = (gpViol.get(p[0] * K + p[1]) || []).length, ci = cutOf.get(p[0] * K + p[1]);
        return [n ? `<span style="color:${VIOL}">${plural(n, 'rule-breaking import')}</span>` : '', ci != null ? `<span style="color:${CUT}">cheapest cut: ${plural(A.mutual[ci].cut.length, 'import')}</span>` : ''].filter(Boolean).join(' · ');
      }
      if (t.hasClass('grp')) {
        const gi = t.data('gi');
        if (st.metric === 'churn' && H) return (groupLoc[gi] > 0 ? `score <b>${rate(groupRate[gi])}</b> per 100 lines of code · ` : '') + churnTip(groupChurn[gi], gi < NG ? `${fmt(groupChanged[gi])} of ${fmt(A.groups[gi].files)} code files changed` : plural(groupChanged[gi], 'file') + ' changed', groupAdded[gi], groupDeleted[gi]);
        if (gi >= NG) return '';
        const g = A.groups[gi];
        return `D <b>${r2(g.distance)}</b> · I ${r2(g.instability)} · A ${r2(g.abstractness)}${groupViolOut[gi] ? ` · <span style="color:${VIOL}">${fmt(groupViolOut[gi])} rule-breaking imports</span>` : ''}`;
      }
      if (t.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[t.data('ui')];
        if (!u) return '';
        if (u.kind === 'file') {
          const f = u.f;
          if (!F.prod[f]) return '<span class="m">not production code</span>';
          if (st.metric === 'churn') return fGen[f] ? '<span class="m">generated code: left out of churn</span>' : churnTip(CH[f] || 0, plural(REV[f] || 0, 'change') + (WEIGHT != null && NEW[f] > 0 ? ` · new file, score ${fmt(CHS[f])}` : ''), SPLIT ? F.added[f] : 0, SPLIT ? F.deleted[f] : 0);
          return `hotspot <b>${r2(F.hotspot[f])}</b> · ${fmt(F.revisions[f])} changes · fan-in ${fmt(F.fanIn[f])}${F.violationsOut[f] ? ` · <span style="color:${VIOL}">${fmt(F.violationsOut[f])} rule-breaking imports</span>` : ''}`;
        }
        const files = unitFiles(u);
        if (st.metric === 'churn') {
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
      return `<b>${fmt(lines)}</b> changed lines${SPLIT && lines ? ` (${plusMinus(a, d)})` : ''} · ${rest} · ${windowText()}${H && H.truncated ? ' · <span style="color:' + CUT + '">undercounted</span>' : ''}`;
    }
    function goFix(i) {
      const it = A.fixFirst[i];
      if (!it) return;
      if (it.kind === 'drift' && it.drift && A.drift) {
        const d = A.drift.groupings.find((g) => g.id === A.drift.primary);
        const x = d && d.findings[it.drift.index];
        const CL = ctx.clusters || (window.__DEPGRAPH_VIEWER__ && window.__DEPGRAPH_VIEWER__.clusters);
        if (x && x.type === 'misplaced') { ctx.jumpToFile(x.file); return; }
        if (x && x.type === 'fused' && CL && CL.highlight(x.cluster.algorithm, '#' + x.cluster.cluster)) return;
        if (x && x.type === 'split' && CL && CL.highlight(d.id, d.names[x.group])) return;
        if (it.group != null) { ctx.jumpToGroup(it.group); return; }
      }
      if (it.kind === 'hotspot' || it.kind === 'coupling' || !it.pair) { if (it.file != null) ctx.jumpToFile(it.file); return; }
      ctx.selectGroupEdge(it.pair[0], it.pair[1]);
    }
    function act(name, el) {
      if (name === 'afix') { goFix(+el.dataset.i); return true; }
      if (name === 'aset') {
        const k = el.dataset.k, v = el.dataset.v;
        if (k === 'metric') { if (v === 'churn' && !H) return true; st.metric = v; scale = null; paint(); ctx.renderCrumbs(); }
        else if (k === 'fixLimit') st.fixLimit = +v;
        else if (k === 'churnLimit') st.churnLimit = +v;
        else if (k === 'churnGroupsAll') st.churnGroupsAll = v === '1';
        else if (k === 'groupsAll') st.groupsAll = v === 'true';
        else if (k === 'pairsAll') st.pairsAll[v] = !st.pairsAll[v];
        const y = ctx.panel.scrollTop;
        if (S.redraw) S.redraw(); else defaultPanel();
        if (k !== 'metric') ctx.panel.scrollTop = y;
        if (ctx.touch) ctx.touch();
        return true;
      }
      if (name === 'ledges') { ctx.showEdgePanelFor('ge:' + el.dataset.a + ':' + el.dataset.b); return true; }
      if (name === 'lstruct') { ctx.showGroupPanel(+el.dataset.g); return true; }
      return false;
    }

    return {
      paint, clear, legendHTML, defaultPanel, onSelect, customFocus, tooltipHTML, act, sectionHTML,
      get metric() { return st.metric; },
      setMetric(m) { if (METRICS.some((x) => x.id === m) && (m !== 'churn' || H)) { st.metric = m; scale = null; } },
      question: 'Which architecture rules break, and what to fix first?',
    };
  }

  /* Without a findings layer: a lens switch with Structure and Architecture, exposing the hook interface of lenses.js. */
  function standalone(ctx, AC) {
    const { cy, esc, S } = ctx;
    const LENSES = [{ id: 'structure', name: 'Structure' }, { id: 'arch', name: 'Architecture', q: AC.question }];
    const H = new URLSearchParams(location.hash.replace(/^#/, ''));
    const st = { lens: H.get('lens') === 'arch' ? 'arch' : 'structure' };
    if (H.get('metric')) AC.setMetric(H.get('metric'));
    const bar = document.createElement('div');
    bar.className = 'lensbar';
    bar.id = 'lensbar';
    document.querySelector('header.top').insertAdjacentElement('afterend', bar);
    const on = () => st.lens === 'arch';
    function renderBar() {
      bar.innerHTML = `<div class="seg lenses" role="group" aria-label="Lens">${LENSES.map((l, i) => `<button type="button" data-lens="${l.id}" class="${st.lens === l.id ? 'on' : ''}" aria-pressed="${st.lens === l.id}"><kbd>${i + 1}</kbd>${esc(l.name)}</button>`).join('')}</div><div class="ffilters idle"><span class="note">No findings layer: build with --findings for the lint lenses.</span></div>`;
    }
    function setLens(id) {
      if (id === st.lens) return;
      st.lens = id;
      renderBar(); ctx.refocus(); paint(); ctx.renderCrumbs();
      const sel = cy.$(':selected');
      if (sel.nonempty()) ctx.panelFor(sel[0]); else ctx.showDefaultPanel();
      touch();
    }
    bar.addEventListener('click', (ev) => { const b = ev.target.closest('[data-lens]'); if (b) setLens(b.dataset.lens); });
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
        if (S.hideTests) p.delete('tests'); else p.set('tests', 'show');  // tests are hidden by default
        const h = '#' + p.toString();
        if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { location.replace(h); } }
      }, 120);
    }
    renderBar();
    return {
      get lens() { return st.lens; },
      paint,
      legendHTML: () => (on() ? AC.legendHTML() : null),
      questionHTML: () => (on() ? `<div class="lensq"><span class="k">Architecture</span>${esc(AC.question)}</div>` : ''),
      defaultPanel: () => (on() ? AC.defaultPanel() : false),
      onSelect: (e) => (on() ? AC.onSelect(e) : false),
      customFocus: (e) => (on() ? AC.customFocus(e) : false),
      findingsHTML: () => '',
      tooltipHTML: (t) => (on() ? AC.tooltipHTML(t) : ''),
      act: (n, el) => AC.act(n, el),
      selectionChanged: touch,
      escape: () => false,
      restore() {
        const sel = H.get('sel') || '';
        if (sel.startsWith('f:')) { const f = ctx.fPath.indexOf(sel.slice(2)); if (f >= 0) ctx.jumpToFile(f); }
        touch();
      },
      touch,
      structureChanged() { renderBar(); touch(); },
      wideFit: () => on(),
    };
  }

  window.DepgraphArch = { create, standalone, STYLE, METRICS };
})();

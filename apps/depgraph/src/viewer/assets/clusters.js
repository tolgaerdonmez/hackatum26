/* depgraph "Compare groupings" view: regroups the graph by one of several groupings of the same files (or colours the
 * feature groups by one) and compares them.
 * Plain browser JS, loaded after groupings.js and before boxes.js and app.js.
 * Two modes: "boxes" (the default) hands the stage to boxes.js, which draws one to four panes, each regrouped by one
 * grouping; "pies" keeps the feature-group boxes of the main graph and colours each as a pie of the chosen grouping.
 * Groupings (all over the clustered files, so every comparison sees the same files):
 *   louvain, leiden   calculated: community detection on the dependency graph (D.clustering)
 *   modules           declared: the developers' modules (D.modules, from modules/<repo>.yml)
 *   features          depgraph's feature groups
 * window.DepgraphClusters.STYLE is appended to the cytoscape style by app.js (after the lens styles, so it wins).
 * window.DepgraphClusters.create(ctx) returns the controller app.js calls through a few hooks:
 *   toggle() / show() / close()   the view: the toolbar button and key C toggle it, Close and Escape end it
 *   on()               true while the view colours the graph
 *   paint()            recolour the nodes after every render (no-op when off; never moves a node)
 *   legendHTML()       colour legend while on, else null
 *   questionHTML()     one line under the breadcrumbs while on, else ''
 *   defaultPanel()     true when it drew the "nothing selected" panel (the comparison panel while on)
 *   summaryHTML(), groupHTML(gi), fileHTML(f)   sections for the summary, group and file panels
 *   act(name, el)      true when the panel click action is one of ours
 *   boxed()            true while the regrouped panes are shown; then app.js routes these to them:
 *   crumbsHTML(), place(), fit(), escape(), threshold(i), filtersChanged(), revealFile(f), showFeatureGroup(gi)
 * Every metric comes from D.clustering (src/clustering/index.ts); the viewer's test and edge filters do not change it. */
(function () {
  'use strict';

  const SHOWN = 30;
  const MAX_ROWS = 24, MAX_COLS = 14;
  // cluster names (groupings.js clusterName): up to NAME_MAX feature groups, after the largest each holding at least
  // NAME_SHARE of the cluster's files; "mixed (a, b, …)" when the largest holds less than MIXED_BELOW; prefixed with
  // the side (client, server, ...) that holds at least SIDE_SHARE of its files
  const NAME_MAX = 3, NAME_SHARE = 0.1, MIXED_BELOW = 0.3, SIDE_SHARE = 0.8;
  // Categorical palette for the largest groups of the colouring grouping; smaller groups share OTHER.
  const PALETTE = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#8cd17d', '#d4a6c8', '#499894'];
  const OTHER = '#5d6672';
  const MUTED = '#2b3139';
  const HILITE = '#f2f4f7';
  const SLICES = PALETTE.length + 1;

  const slices = {};
  for (let i = 1; i <= SLICES; i++) {
    slices[`pie-${i}-background-color`] = `data(c${i})`;
    slices[`pie-${i}-background-size`] = `data(p${i})`;
    slices[`pie-${i}-background-opacity`] = 1;
  }
  const STYLE = [
    { selector: 'node.clp', style: Object.assign({
      'background-color': '#15181c', 'background-image': 'none', 'pie-size': '100%', 'border-color': '#c3cad2', 'border-width': 1.5, 'border-style': 'solid',
      width: 'data(size)', height: 'data(size)', 'outline-width': 0, 'underlay-opacity': 0, color: '#d5dae0',
    }, slices) },
    { selector: 'node.clnone', style: {
      'background-color': '#15181c', 'background-image': 'none', 'pie-size': '0%', 'border-color': '#4a525d', 'border-width': 1.5, 'border-style': 'dashed',
      width: 'data(size)', height: 'data(size)', 'outline-width': 0, 'underlay-opacity': 0, color: '#98a1ac',
    } },
    { selector: 'node.clfade', style: { opacity: 0.2, 'text-opacity': 0.35 } },
    { selector: 'node.clhit', style: { 'border-color': '#ffffff', 'border-width': 3 } },
    { selector: 'node.clp:selected, node.clnone:selected', style: { 'border-color': '#ffffff', 'border-width': 3.5, 'border-style': 'solid' } },
  ];

  function create(ctx) {
    const { D, G, UN, esc, fmt, short, fBase, fDir, fCode, fGroup, fGen, fBucket, bucketName, S, setPanel, shortDir, cy } = ctx;
    const H = window.DepgraphGroupings;
    const C = D.clustering;
    const NF = fGroup.length;
    const okAlgs = C.algorithms.filter((a) => a.status === 'ok');
    const byId = new Map(G.map((g) => [g.id, g.idx]));

    // ------------------------------------------------------------ the groupings, as labels per file
    const inGraph = new Uint8Array(NF);
    for (const a of okAlgs) a.membership.forEach((c, f) => { if (c) inGraph[f] = 1; });
    const summary = new Map(C.groupings.map((g) => [g.id, g]));
    const GR = [];
    // generated files are never compared or coloured, even if the clustering kept them
    const label = (fn) => Array.from({ length: NF }, (_, f) => (inGraph[f] && !fGen[f] ? fn(f) : null));
    // labels: over the compared files only (colours, matrix, agreement); boxLabels: over every file (the boxes of the
    // "Group the graph by" view, where files without a group share the noneName box)
    const all = (fn) => Array.from({ length: NF }, (_, f) => fn(f));
    for (const a of okAlgs) {
      const lab = label((f) => (a.membership[f] ? '#' + a.membership[f] : null));
      GR.push({ id: a.algorithm, kind: 'calculated', name: a.algorithm === 'louvain' ? 'Louvain clusters' : 'Leiden clusters', one: a.algorithm === 'louvain' ? 'Louvain cluster' : 'Leiden cluster',
        labels: lab, boxLabels: lab, noneName: 'Not clustered', show: (l) => l, alg: a });
    }
    if (D.modules) {
      const M = D.modules, mod = (f) => (M.file_module[f] >= 0 ? M.names[M.file_module[f]] : null);
      GR.push({ id: 'modules', kind: 'declared', name: 'Developer modules', one: 'Developer module', labels: label(mod), boxLabels: all(mod), noneName: 'No module', show: (l) => l });
    }
    const feat = (f) => (fGroup[f] === UN ? null : G[fGroup[f]].id);
    // files without a feature group are labelled by their non-feature bucket ("~config") where the regrouped view
    // and the cluster names need it: one box per bucket instead of one "Not a feature" box
    const featOrBucket = (f) => (fGroup[f] !== UN ? G[fGroup[f]].id : fBucket[f] >= 0 ? '~' + D.buckets[fBucket[f]] : null);
    const nameLabel = all(featOrBucket);
    const featureShow = (id) => (id == null ? '' : id[0] === '~' ? bucketName(id.slice(1)) : byId.has(id) ? G[byId.get(id)].name : id);
    GR.push({ id: 'features', kind: 'features', name: 'Feature groups', one: 'Feature group', labels: label(feat), boxLabels: nameLabel, noneName: 'Not a feature',
      show: (l) => (l[0] === '~' ? 'not a feature: ' + bucketName(l.slice(1)) : featureShow(l)), faint: (l) => l != null && l[0] === '~' });
    const gr = (id) => GR.find((g) => g.id === id);
    // a grouping's name inside a sentence: "Louvain clusters", "developer modules"
    const lc = (g) => g.name.replace(/^(Developer|Feature)/, (m) => m.toLowerCase());
    for (const g of GR) {
      g.ranked = H.rankLabels(g.labels);
      g.rank = new Map(g.ranked.map((x, i) => [x.label, i + 1]));
      g.colour = (l) => { const r = g.rank.get(l); return r && r <= PALETTE.length ? PALETTE[r - 1] : OTHER; };
    }

    let active = false;
    // 'boxes': the graph is regrouped by the panes' groupings (boxes.js); 'pies': feature-group boxes as pies of colourBy
    let mode = window.DepgraphBoxes ? 'boxes' : 'pies';
    let paneG = [GR[0].id];
    const firstCalc = (GR.find((g) => g.kind === 'calculated') || GR[0]).id;
    // regrouped by calculated clusters: colour by feature groups; by modules or feature groups: by the first clustering
    const boxColour = () => (paneG.some((id) => gr(id).kind === 'calculated') ? 'features' : firstCalc);
    const splitDefault = (n) => {
      const pref = [gr('modules') ? 'modules' : 'features', firstCalc, ...GR.map((g) => g.id)];
      return [...new Set(pref)].slice(0, n);
    };
    // a calculated cluster's name, from the feature groups (or buckets) of its files and the side it sits on
    const trunks = new Map();
    function nameCluster(gid, files) {
      const g = gr(gid);
      if (!trunks.has(gid)) { const all = []; g.labels.forEach((l, f) => { if (l !== null) all.push(f); }); trunks.set(gid, H.dominantPrefix(all, ctx.fPath, SIDE_SHARE)); }
      return H.clusterName(files, nameLabel, { show: featureShow, max: NAME_MAX, minShare: NAME_SHARE, mixedBelow: MIXED_BELOW, side: H.sideOf(files, ctx.fPath, trunks.get(gid), SIDE_SHARE), none: 'not a feature' }).name;
    }
    const BX = window.DepgraphBoxes ? window.DepgraphBoxes.create({
      H, GR, esc, fmt, short, fBase, fPath: ctx.fPath, fCode, fGen, eFrom: ctx.eFrom, eTo: ctx.eTo, PALETTE, OTHER, MUTED, HILITE,
      nameLabel, featureShow, nameCluster,
      fileOK: ctx.fileOK, edgeOK: ctx.edgeOK, outEdges: ctx.outEdges, inEdges: ctx.inEdges, filterKey: ctx.filterKey,
      showEdges: ctx.showEdges,
      setPane: (i, id) => { paneG = paneG.slice(); paneG[i] = id; boxesChanged(); },
      removePane: (i) => { if (paneG.length > 1) { paneG = paneG.filter((_, j) => j !== i); boxesChanged(); } },
      onPick: (x) => {
        if (x.file != null) { active = true; focus = { files: new Set([x.file]), title: x.title, colour: HILITE }; focusPanel = null; refresh(); ctx.showFilePanel(x.file); return; }
        showFiles(x.title, x.files, HILITE);
      },
      onClear: () => { if (focus) { focus = null; refresh(); } drawPanel(); },
    }) : null;
    const boxed = () => active && mode === 'boxes' && !!BX;
    let colourBy = GR[0].id;
    let rowsBy = gr('modules') ? 'modules' : 'features';
    let colsBy = GR[0].id;
    let focus = null; // { files: Set<number>, title, colour } highlighted on the graph, or null
    let table = null; // the cross table on screen
    let focusPanel = null; // redraws the panel of the highlighted files
    let methodOpen = false; // "Method and agreement" stays open across redraws once opened

    const f2 = (x) => (x == null ? '-' : x.toFixed(2));
    const pct = (x) => Math.round(100 * x) + '%';
    const range = (s) => (!s ? '-' : s.min === s.max ? f2(s.mean) : `${f2(s.mean)} <span class="rng" title="range over seeds">${f2(s.min)}–${f2(s.max)}</span>`);
    const sw = (col) => `<span class="clsw" style="background:${col}"></span>`;
    const labelChip = (g, l, extra) => `<span class="chip cl" data-act="cl-label" data-g="${g.id}" data-l="${esc(l)}">${g.id === colourNow() ? sw(g.colour(l)) : ''}${esc(g.show(l))}${extra ? ' ' + extra : ''}</span>`;
    const filesOfLabel = (g, l) => { const out = []; g.labels.forEach((x, f) => { if (x === l) out.push(f); }); return out; };

    // ------------------------------------------------------------ graph colouring
    function filesOfNode(n) {
      if (n.hasClass('frame') || n.hasClass('others')) return null;
      if (n.hasClass('grp')) return ctx.groupFiles(n.data('gi'));
      if (n.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[n.data('ui')];
        if (!u) return null;
        if (u.kind === 'file') return [u.f];
        if (u.kind === 'dir') { const fs = []; ctx.eachFile(u.node, (f) => fs.push(f)); return fs; }
        return u.files;
      }
      return null;
    }
    function setSlices(n, sizes, colours) {
      for (let i = 1; i <= SLICES; i++) {
        n.data('p' + i, sizes[i - 1] || 0);
        n.data('c' + i, colours[i - 1] || MUTED);
      }
    }
    /** Percentages that sum to exactly 100 (largest remainder), so the pie is always closed. */
    function percents(counts, total) {
      const raw = counts.map((k) => (100 * k) / total);
      const out = raw.map(Math.floor);
      let rest = 100 - out.reduce((s, x) => s + x, 0);
      const order = raw.map((x, i) => [x - Math.floor(x), i]).filter(([, i]) => counts[i] > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      for (let k = 0; rest > 0 && order.length; k = (k + 1) % order.length, rest--) out[order[k][1]]++;
      return out;
    }
    function paintNode(n, g) {
      const files = filesOfNode(n);
      if (!files) { if (n.hasClass('others')) n.addClass('clnone'); return; }
      const counts = new Array(SLICES).fill(0);
      let total = 0, hit = 0;
      for (const f of files) {
        const l = g.labels[f];
        if (l === null) continue;
        total++;
        const r = g.rank.get(l);
        counts[r <= PALETTE.length ? r - 1 : SLICES - 1]++;
        if (focus && focus.files.has(f)) hit++;
      }
      if (!total) { n.addClass('clnone'); if (focus) n.addClass('clfade'); return; }
      n.addClass('clp');
      if (!focus) { setSlices(n, percents(counts, total), [...PALETTE, OTHER]); return; }
      setSlices(n, percents([hit, total - hit], total), [focus.colour, MUTED]);
      n.addClass(hit ? 'clhit' : 'clfade');
    }
    // the grouping that colours the graph right now
    const colourNow = () => (boxed() ? boxColour() : colourBy);
    function paint() {
      cy.batch(() => {
        cy.nodes().removeClass('clp clnone clfade clhit');
        // regrouped: the panes draw over the main graph, which keeps its lens colours underneath
        if (!active || boxed()) return;
        const g = gr(colourBy);
        cy.nodes().forEach((n) => paintNode(n, g));
      });
      if (boxed()) { BX.setColour(boxColour()); BX.paint(focus); }
      ctx.labels();
    }
    function refresh() { paint(); ctx.renderCrumbs(); syncButton(); }
    /** Show or update the regrouped panes (or hide them in pies mode or when the view is off). */
    function boxesChanged() {
      if (!BX) return;
      if (boxed()) { BX.setColour(boxColour()); BX.show(paneG); } else { BX.hide(); ctx.syncThreshold(); }
      refresh();
      if (!focus) drawPanel();
    }
    function syncButton() {
      const b = document.getElementById('clustersBtn');
      if (!b) return;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    }

    function legendHTML() {
      if (!active) return null;
      const g = gr(colourNow());
      const named = g.ranked.slice(0, PALETTE.length).map((x) => `<span class="li">${sw(g.colour(x.label))}${esc(g.show(x.label))} <small>${fmt(x.files)}</small></span>`).join('');
      const rest = g.ranked.length - Math.min(PALETTE.length, g.ranked.length);
      const focusNote = focus ? `<span class="li">${sw(focus.colour)}${esc(focus.title)}</span><span class="li">${sw(MUTED)}the rest</span>` : '';
      const by = paneG.map((id) => gr(id));
      // one line: what a box is and what its pie shows; the cluster naming rule is in the panel's "Method and agreement"
      const note = boxed()
        ? `Boxes: ${by.length > 1 ? 'each pane\'s groups' : esc(lc(by[0]))}, sized by files; pies: their ${esc(lc(g))}. C returns to the lens view.`
        : `Pies: the ${esc(lc(g))} of each node's files. C returns to the lens view.`;
      return `<span class="li"><b>${esc(g.name)}</b> (files)</span>${focus ? focusNote : named + (rest ? `<span class="li">${sw(OTHER)}${rest} smaller</span>` : '')}
        <span class="li"><span class="clsw none"></span>not in the comparison${g.kind === 'calculated' ? ' (no dependencies)' : ''}</span>
        <span class="li note">${note}</span>`;
    }
    function questionHTML() {
      if (!active) return '';
      const lit = focus ? ` · highlighting <b>${esc(focus.title)}</b>` : '';
      if (boxed()) {
        const by = paneG.map((id) => `<b>${esc(lc(gr(id)))}</b>`);
        return `<div class="lensq"><span class="k">Groupings</span>${by.length > 1 ? `Side by side: ${by.join(' | ')}` : `Grouped by ${by[0]}`} · coloured by <b>${esc(lc(gr(boxColour())))}</b>${lit}</div>`;
      }
      return `<div class="lensq"><span class="k">Groupings</span>Feature groups coloured by <b>${esc(lc(gr(colourBy)))}</b>${lit}</div>`;
    }
    /** Breadcrumbs while the graph is regrouped (the panes have their own); null otherwise. */
    function crumbsHTML() {
      if (!boxed()) return null;
      return `<div class="path"><b>Groupings</b><span class="sep">/</span><span>${paneG.length > 1 ? `${paneG.length} groupings side by side` : 'the graph regrouped'}</span></div>${questionHTML()}`;
    }

    // ------------------------------------------------------------ panels
    const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five'];
    // the naming rule of the calculated clusters (was the legend caption)
    const NAMING = `A calculated cluster is named by its largest feature groups joined with "+" (each at least ${pct(NAME_SHARE)} of its files), or "mixed" when none holds ${pct(MIXED_BELOW)}, prefixed with the side (client, server, ...) that holds ${pct(SIDE_SHARE)} of it${window.DepgraphBoxes ? `; clusters under ${window.DepgraphBoxes.SMALL} files share one box` : ''}.`;
    const EXPLAINER = `<b>${WORDS[GR.length] || GR.length} groupings</b> of the same files: `
      + [
        okAlgs.length ? `<b>${okAlgs.map((a) => (a.algorithm === 'louvain' ? 'Louvain' : 'Leiden')).join('</b> and <b>')} clusters</b> come only from the dependencies (no folder names)` : '',
        D.modules ? '<b>developer modules</b> are the split the developers declared' : '',
        '<b>feature groups</b> are depgraph\'s split by feature across server and client',
      ].filter(Boolean).join('; ') + '. '
      + 'The tables say how much each pair agrees; the matrix shows where one grouping\'s files land in another. ' + esc(NAMING)
      + (D.modules ? '' : ' No developer modules are declared for this repository (add modules/&lt;repo&gt;.yml).');

    const pairName = (id) => (summary.get(id) ? summary.get(id).name : id);
    function pairsTable() {
      const rows = C.pairs.filter((p) => !p.byConstruction).map((p) => {
        // two groupings that agree by construction (for example both cut at the same folder level) are not evidence
        const bc = p.byConstruction ? `<span class="bycon" title="${esc(p.byConstruction)} (NMI ${f2(p.nmi)}, ARI ${f2(p.ari)})">same by construction</span>` : '';
        const nums = p.byConstruction ? '<td class="m">–</td><td class="m">–</td>' : `<td>${f2(p.nmi)}</td><td>${f2(p.ari)}</td>`;
        return `<tr class="click${(rowsBy === p.a && colsBy === p.b) || (rowsBy === p.b && colsBy === p.a) ? ' on' : ''}" data-act="cl-pair" data-a="${p.a}" data-b="${p.b}"><td class="l">${esc(pairName(p.a))} ↔ ${esc(pairName(p.b))}${bc}</td>${nums}<td>${fmt(p.files)}</td></tr>`;
      }).join('');
      const bc = C.pairs.filter((p) => p.byConstruction);
      return `<table class="t cltab"><thead><tr><th>Pair</th><th>NMI</th><th>ARI</th><th>Files</th></tr></thead><tbody>${rows}</tbody></table>`
        + bc.map((p) => `<div class="note bycon">${esc(pairName(p.a))} and ${esc(pairName(p.b))} are not compared: they are the same by construction (${esc(p.byConstruction)}).</div>`).join('');
    }
    /** Seed-to-seed stability: mean and minimum pairwise ARI, and the cluster count over seeds. */
    function seedsText(a) {
      const counts = (a.runs || []).map((r) => r.clusters);
      const lo = counts.length ? Math.min(...counts) : a.clusters, hi = counts.length ? Math.max(...counts) : a.clusters;
      const ari = a.stability && a.stability.ari;
      return {
        clusters: `${fmt(a.clusters)}${lo !== hi ? ` <span class="rng" title="cluster count over ${counts.length} seeds">${fmt(lo)}–${fmt(hi)}</span>` : ''}`,
        ari: ari ? `${f2(ari.mean)} <span class="rng" title="lowest agreement between two seeds">min ${f2(ari.min)}</span>` : '-',
        plain: `${fmt(lo)}${lo !== hi ? `–${fmt(hi)}` : ''} clusters over ${counts.length || 1} seeds${ari ? `, seed-to-seed ARI ${f2(ari.mean)} (min ${f2(ari.min)})` : ''}`,
      };
    }
    function groupingsTable() {
      const rows = C.groupings.map((g) => `<tr class="click${g.id === (boxed() ? paneG[0] : colourBy) ? ' on' : ''}" data-act="cl-colour" data-g="${g.id}"><td class="l">${esc(g.name)}</td><td>${fmt(g.groups)}</td><td>${f2(g.modularity)}</td><td>${fmt(g.labelled)}</td></tr>`).join('');
      return `<table class="t cltab"><thead><tr><th>Grouping</th><th>Groups</th><th>Modularity</th><th>Files</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    const seg = (act, current, title) => `<div class="clpick"><span>${title}</span><div class="seg clseg">${GR.map((g) => `<button type="button" data-act="${act}" data-g="${g.id}" class="${g.id === current ? 'on' : ''}">${esc(g.name.replace(/ (clusters|modules|groups)$/, ''))}</button>`).join('')}</div></div>`;

    function matrixHTML() {
      const R = gr(rowsBy), Cg = gr(colsBy);
      table = H.crosstab(R.labels, Cg.labels, MAX_ROWS, MAX_COLS);
      if (!table.total) return '<div class="note">No file is in both groupings.</div>';
      const best = H.bestMatch(table);
      const head = table.cols.map((c, j) => `<th class="vh" title="${esc(c.label === null ? `${c.others} smaller groups` : Cg.show(c.label))}: ${fmt(c.files)} files"><span>${c.label === null ? `+${c.others} more` : esc(Cg.show(c.label))}</span>${c.label !== null && Cg.id === colourNow() ? sw(Cg.colour(c.label)) : ''}</th>`).join('');
      const body = table.rows.map((r, i) => {
        const cells = table.cols.map((c, j) => {
          const n = table.cells[i][j];
          if (!n) return '<td class="z"></td>';
          const share = n / r.files;
          return `<td class="cell${best[i].col === j ? ' best' : ''}" data-act="cl-cell" data-r="${i}" data-c="${j}" style="background:rgba(91,156,240,${(0.12 + 0.88 * share).toFixed(3)})" title="${fmt(n)} files: ${esc(r.label === null ? 'smaller groups' : R.show(r.label))} → ${esc(c.label === null ? 'smaller groups' : Cg.show(c.label))} (${pct(share)} of the row)">${n >= 1000 ? short(n) : fmt(n)}</td>`;
        }).join('');
        return `<tr><th class="rh" data-act="cl-cell" data-r="${i}" data-c="-1" title="${fmt(r.files)} files">${r.label !== null && R.id === colourNow() ? sw(R.colour(r.label)) : ''}${r.label === null ? `+${r.others} more` : esc(R.show(r.label))}<small>${pct(best[i].share)}</small></th>${cells}</tr>`;
      }).join('');
      return `<div class="clmatrix"><table><thead><tr><th class="corner">${esc(R.name)} ↓ / ${esc(Cg.name)} →</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
        <div class="note">Each row is one ${esc(R.one.toLowerCase())}; a cell counts its files that fall into one ${esc(Cg.one.toLowerCase())}, shaded by its share of the row; the outlined cell holds most of the row, and the percentage next to the row name is that share. ${fmt(table.total)} files are in both groupings${table.skipped ? `, ${fmt(table.skipped)} are in only one and left out` : ''}. Click a cell or a row name to light up its files.</div>`;
    }

    function clusterList(a) {
      const g = gr(a.algorithm);
      return a.composition.slice(0, SHOWN).map((c) => {
        const l = '#' + c.cluster;
        return `<div class="it" data-act="cl-label" data-g="${a.algorithm}" data-l="${l}">
          <span class="n">${sw(g.colour(l))}${l}</span><span class="c">${fmt(c.size)} files · ${pct(c.purity)} one feature group</span>
          <span class="cname">${esc(nameCluster(a.algorithm, filesOfLabel(g, l)))}</span>
          <span class="minis">${c.groups.slice(0, 4).map(([id, n]) => `<span class="mini">${esc(byId.has(id) ? G[byId.get(id)].name : id)} ${fmt(n)}</span>`).join('')}${c.groups.length > 4 ? `<span class="mini more">+${c.groups.length - 4} more</span>` : ''}</span>
          <span class="bar"><i style="width:${100 * c.purity}%;background:${g.colour(l)}"></i></span></div>`;
      }).join('') + (a.composition.length > SHOWN ? `<div class="more">+${fmt(a.composition.length - SHOWN)} smaller clusters</div>` : '');
    }

    function hintHTML() {
      if (!boxed()) return `Boxes are feature groups, each a pie of the ${esc(lc(gr(colourBy)))} its files belong to.`;
      if (paneG.length > 1) return 'Each pane groups the same files its own way; hover or click a box or file to light up those files in every pane.';
      const g = gr(paneG[0]), c = gr(boxColour());
      return `Boxes are ${esc(lc(g))}; double-click one to see its files coloured by ${esc(c.one.replace(/^(Developer|Feature)/, (m) => m.toLowerCase()))}.`;
    }
    /** The grouping picker, on the panel's first screen. */
    function pickerHTML() {
      if (!BX || mode === 'pies') return seg('cl-colour', colourBy, 'Colour the graph by');
      return paneG.length === 1 ? seg('cl-box', paneG[0], 'Group the graph by') : '<div class="note">Each pane has its own grouping picker above it.</div>';
    }
    /** The view modes (one graph, side by side, pies), inside "Method and agreement". */
    function modesHTML() {
      if (!BX) return '';
      const panesSeg = `<div class="clpick"><span>View</span><div class="seg clseg">${[1, 2, 3, 4].filter((n) => n <= Math.min(BX.MAX_PANES, GR.length)).map((n) => `<button type="button" data-act="cl-panes" data-n="${n}" class="${boxed() && paneG.length === n ? 'on' : ''}">${n === 1 ? 'One graph' : n + ' panes'}</button>`).join('')}</div></div>`;
      const pies = `<label class="switch clswitch" title="Keep the feature-group boxes and colour each as a pie of the chosen grouping (the earlier view)"><input type="checkbox" data-act="cl-pies"${mode === 'pies' ? ' checked' : ''}><span class="track"></span>Pies on feature groups instead</label>`;
      return panesSeg + pies;
    }

    function drawPanel() {
      S.edgePanel = null; S.redraw = () => drawPanel();
      const cg = boxed() ? gr(paneG.find((id) => gr(id).kind === 'calculated') || firstCalc) : gr(colourBy);
      const calc = cg.kind === 'calculated' ? cg.alg : okAlgs[0];
      const algRows = C.algorithms.map((a) => (a.status === 'ok'
        ? `<tr><td class="l">${a.algorithm === 'louvain' ? 'Louvain' : 'Leiden'}</td><td>${seedsText(a).clusters}</td><td>${range(a.vsGroups.nmi)}</td><td>${seedsText(a).ari}</td></tr>`
        : `<tr><td class="l">${a.algorithm}</td><td colspan="3" class="l">${esc(a.status)}: ${esc(a.reason)}</td></tr>`)).join('');
      setPanel(`
        <div class="head clhead"><div><h1>Compare groupings</h1><div class="sub">${GR.length} groupings of the same ${fmt(C.graph.nodes)} files</div></div><button class="btn" data-act="cl-close" title="Back to the lens view (C or Escape)">Close</button></div>
        <div class="clhint">${hintHTML()}</div>
        ${pickerHTML()}
        <details class="clmethod"${methodOpen ? ' open' : ''}><summary>Method and agreement</summary>
        <p class="clexplain">${EXPLAINER}</p>
        ${modesHTML()}
        <h2>How much the groupings agree <span>click a pair to map it below</span></h2>
        ${pairsTable()}
        <div class="note">NMI and ARI: 1 = the same grouping, about 0 = unrelated; computed over the files in both groupings.</div>
        <h2>The groupings <span>click one to ${boxed() ? 'group' : 'colour'} the graph by it</span></h2>
        ${groupingsTable()}
        <div class="note">Modularity: how much more files depend on files of their own group than chance predicts. ${fmt(C.graph.nodes)} ${C.scope.tests ? '' : 'production '}files with dependencies are compared (all edge kinds); ${fmt(C.graph.unconnected)} without any are not.${D.modules ? ` Developer modules come from <code>${esc(D.modules.file)}</code>.` : ''}</div>
        <h2>Where the files of one grouping go in another</h2>
        ${seg('cl-rows', rowsBy, 'Rows')}
        ${seg('cl-cols', colsBy, 'Columns')}
        ${matrixHTML()}
        <h2>Seeds <span>the calculated clusters change between seeds</span></h2>
        <table class="t"><thead><tr><th>Algorithm</th><th>Clusters</th><th>NMI vs feature groups</th><th>Seed-to-seed ARI</th></tr></thead><tbody>${algRows}</tbody></table>
        <div class="note">The reference run (highest modularity of ${C.scope.seeds.length} seeds) is drawn; Clusters is its count, then the range over the seeds. Seed-to-seed ARI is the mean over every pair of seeds, then the lowest pair; 1 = the clusters do not change between seeds.</div>
        </details>
        ${calc ? `<h2>${calc.algorithm === 'louvain' ? 'Louvain' : 'Leiden'} clusters <span>largest first; click one to highlight it</span></h2><div class="list">${clusterList(calc)}</div>` : ''}`);
      const det = document.querySelector('details.clmethod');
      if (det) det.addEventListener('toggle', () => { methodOpen = det.open; });
    }

    /** Panel for a set of highlighted files: where they sit in every grouping, and the largest files. */
    function showFiles(title, files, colour, back) {
      active = true;
      focus = { files: new Set(files), title, colour };
      refresh();
      focusPanel = () => showFiles(title, files, colour, back);
      S.edgePanel = null; S.redraw = focusPanel;
      const sorted = files.slice().sort((x, y) => fCode[y] - fCode[x] || x - y);
      const loc = files.reduce((s, f) => s + fCode[f], 0);
      const where = GR.map((g) => {
        const ranked = H.rankLabels(files.map((f) => g.labels[f]));
        if (!ranked.length) return '';
        const n = ranked.reduce((s, x) => s + x.files, 0);
        return `<div class="clrow"><b>${esc(g.name)}</b>: ${ranked.length === 1 ? 'all in' : `${ranked.length} groups;`} ${ranked.slice(0, 4).map((x) => labelChip(g, x.label, `${pct(x.files / n)}`)).join(' ')}${ranked.length > 4 ? ` +${ranked.length - 4} more` : ''}</div>`;
      }).join('');
      setPanel(`
        <div class="head"><span class="clsw big" style="background:${colour}"></span><div><h1>${esc(title)}</h1><div class="sub">highlighted on the graph</div></div></div>
        <div class="actions"><button class="btn" data-act="cl-open">← Compare groupings</button><button class="btn" data-act="cl-close">Close</button></div>
        <div class="stats">
          <div><div class="v">${fmt(files.length)}</div><div class="k">files</div></div>
          <div><div class="v">${short(loc)}</div><div class="k">lines of code</div></div>
        </div>
        <div class="note">On the graph, the highlighted part of each node is its share of these files; nodes without any are faded.</div>
        <h2>Where these files are in each grouping</h2>${where}
        <h2>Files <span>${fmt(files.length)}, largest first</span></h2>
        <div class="list">${sorted.slice(0, 40).map((f) => `<div class="it" data-act="file" data-f="${f}"><span class="n mono">${esc(fBase[f])} <span style="color:var(--faint)">${esc(shortDir(fDir[f], 36))}</span></span><span class="c">${fGen[f] ? '<span class="badge gen">generated</span> ' : ''}${esc(featureShow(nameLabel[f]) || G[fGroup[f]].name)} · ${fmt(fCode[f])}</span></div>`).join('')}${files.length > 40 ? `<div class="more">+${fmt(files.length - 40)} more</div>` : ''}</div>`);
    }

    function showLabel(gid, l) {
      const g = gr(gid);
      if (!g) return;
      const colour = g.id === colourNow() && g.rank.get(l) <= PALETTE.length ? g.colour(l) : HILITE;
      showFiles(`${g.one} ${g.show(l)}`, filesOfLabel(g, l), colour);
    }

    function showCell(r, c) {
      if (!table) return;
      const R = gr(rowsBy), Cg = gr(colsBy);
      const row = table.rows[r];
      if (!row) return;
      const rowName = row.label === null ? `smaller ${R.name.toLowerCase()}` : `${R.one} ${R.show(row.label)}`;
      if (c < 0) {
        const files = [];
        table.cols.forEach((_, j) => files.push(...table.files(r, j)));
        showFiles(rowName, files.sort((x, y) => x - y), row.label !== null && R.id === colourNow() ? R.colour(row.label) : HILITE);
        return;
      }
      const col = table.cols[c];
      const colName = col.label === null ? `smaller ${Cg.name.toLowerCase()}` : `${Cg.one} ${Cg.show(col.label)}`;
      showFiles(`${rowName} ∩ ${colName}`, table.files(r, c), HILITE);
    }

    function show() {
      // every time the view opens it starts on one regrouped graph
      if (!active && BX) { mode = 'boxes'; paneG = [GR[0].id]; }
      active = true; focus = null;
      if (boxed()) { BX.setColour(boxColour()); BX.show(paneG); }
      refresh();
      drawPanel();
    }
    function close() {
      if (!active) return false;
      active = false; focus = null;
      if (BX) { BX.hide(); ctx.syncThreshold(); }
      refresh();
      ctx.showDefaultPanel();
      return true;
    }
    function toggle() { if (active) close(); else { ctx.selectNone(); show(); } }
    function defaultPanel() {
      if (!active) return false;
      if (focus && focusPanel) focusPanel(); else drawPanel();
      return true;
    }

    function summaryHTML() {
      // plain words for the default views; the numbers (NMI, ARI, seeds) stay inside Compare groupings
      const vs = C.pairs.filter((p) => !p.byConstruction && [p.a, p.b].some((id) => gr(id) && gr(id).kind === 'calculated') && [p.a, p.b].some((id) => gr(id) && gr(id).kind !== 'calculated'));
      const best = vs.length ? Math.max(...vs.map((p) => p.nmi)) : null;
      const how = best == null ? '' : best >= 0.7 ? 'mostly agree' : best >= 0.5 ? 'partly agree' : 'agree only weakly';
      return `<h2>Groupings</h2>
        <div class="note">${how ? `Clusters calculated from the dependencies alone ${how} with the modules.` : 'Clusters calculated from the dependencies alone, compared with the modules.'}</div>
        <div class="actions"><button class="btn" data-act="cl-open">Compare groupings</button></div>`;
    }

    function groupHTML(gi) {
      if (gi === UN) return '';
      const files = Array.from(ctx.groupFiles(gi)).filter((f) => inGraph[f]);
      if (!files.length) return '';
      const rows = GR.filter((g) => g.id !== 'features').map((g) => {
        const ranked = H.rankLabels(files.map((f) => g.labels[f]));
        if (!ranked.length) return '';
        const n = ranked.reduce((s, x) => s + x.files, 0);
        const stack = g.id === colourNow() ? `<span class="stack wide">${ranked.map((x) => `<i style="width:${(100 * x.files) / n}%;background:${g.colour(x.label)}" title="${esc(g.show(x.label))}: ${pct(x.files / n)}"></i>`).join('')}</span>` : '';
        return `<div class="clrow"><b>${esc(g.name)}</b>: ${ranked.length === 1 ? 'all in' : `${ranked.length} groups;`} ${ranked.slice(0, 3).map((x) => labelChip(g, x.label, pct(x.files / n))).join(' ')}${ranked.length > 3 ? ` +${ranked.length - 3} more` : ''}${stack}</div>`;
      }).join('');
      return `<details class="clmore"><summary>Groupings <span>where its ${fmt(files.length)} compared files sit in the calculated clusters</span></summary>${rows}<div class="actions">${active ? '<button class="btn" data-act="cl-open">← Compare groupings</button>' : '<button class="btn" data-act="cl-open">Compare groupings</button>'}</div></details>`;
    }

    function fileHTML(f) {
      // Louvain and Leiden appear only while Compare groupings is open
      if (!active || !inGraph[f]) return '';
      return `<div class="clrow">Groupings: ${GR.map((g) => (g.labels[f] === null ? '' : `${esc(g.name.replace(/ (clusters|modules|groups)$/, ''))} ${labelChip(g, g.labels[f])}`)).filter(Boolean).join(' · ')}</div>`;
    }

    function act(name, el) {
      const d = el.dataset;
      if (name === 'cl-open') { ctx.selectNone(); show(); return true; }
      if (name === 'cl-close') { close(); return true; }
      if (name === 'cl-colour' && boxed()) { paneG = paneG.slice(); paneG[0] = d.g; boxesChanged(); return true; }
      if (name === 'cl-colour') { colourBy = d.g; if (!focus) { refresh(); drawPanel(); } else refresh(); return true; }
      if (name === 'cl-box') { paneG = [d.g]; boxesChanged(); return true; }
      if (name === 'cl-panes') {
        const n = +d.n;
        mode = 'boxes';
        if (n === 1) paneG = [paneG.length > 1 ? paneG.find((id) => gr(id).kind === 'calculated') || paneG[0] : paneG[0]];
        else if (paneG.length !== n) { const def = splitDefault(n); paneG = paneG.length > 1 ? [...new Set(paneG.slice(0, n).concat(def))].slice(0, n) : def; }
        boxesChanged();
        return true;
      }
      if (name === 'cl-pies') { mode = el.checked ? 'pies' : 'boxes'; boxesChanged(); return true; }
      if (name === 'cl-rows') { rowsBy = d.g; drawPanel(); return true; }
      if (name === 'cl-cols') { colsBy = d.g; drawPanel(); return true; }
      if (name === 'cl-pair') { rowsBy = d.a; colsBy = d.b; drawPanel(); const m = document.querySelector('.clmatrix'); if (m) m.scrollIntoView({ block: 'center' }); return true; }
      if (name === 'cl-cell') { ctx.selectNone(); showCell(+d.r, +d.c); return true; }
      if (name === 'cl-label') { ctx.selectNone(); showLabel(d.g, d.l); return true; }
      return false;
    }

    // ------------------------------------------------------------ hooks app.js calls while the graph is regrouped
    const boxHooks = {
      boxed,
      crumbsHTML,
      place: () => { if (BX) BX.place(); },
      fit: () => BX.fit(),
      // Escape: back out of an opened box, then drop the lit files, then (app.js) close the view
      escape: () => { if (BX.escape()) return true; if (focus) { focus = null; refresh(); drawPanel(); return true; } return false; },
      threshold: (i) => BX.threshold(i),
      filtersChanged: () => { if (boxed()) BX.filtersChanged(); },
      /** A file picked in a panel or the search: open it in the first pane and light it up in the others. */
      revealFile: (f) => {
        active = true; focus = { files: new Set([f]), title: fBase[f], colour: HILITE }; focusPanel = null;
        refresh();
        if (!BX.revealFile(f)) ctx.toast('That file is hidden by the current filters');
        ctx.showFilePanel(f);
      },
      showFeatureGroup: (gi) => { ctx.selectNone(); if (gi === UN) { showFiles(G[UN].name, Array.from(ctx.groupFiles(gi)), HILITE); return; } showFiles(`Feature group ${G[gi].name}`, Array.from(ctx.groupFiles(gi)), gr('features').colour(G[gi].id) === OTHER || colourNow() !== 'features' ? HILITE : gr('features').colour(G[gi].id)); },
      boxesOf: (gid) => (BX ? BX.boxesOf(gid) : null),
      panes: () => (BX ? BX.panes() : []),
    };

    // light up one group of a grouping (a cluster '#3', a module name, a feature group id), opening the view first
    function highlight(gid, l) {
      if (!gr(gid)) return false;
      if (!active) show();
      ctx.selectNone();
      showLabel(gid, l);
      return true;
    }
    return { show, close, toggle, on: () => active, paint, legendHTML, questionHTML, defaultPanel, summaryHTML, groupHTML, fileHTML, act, highlight, ...boxHooks };
  }

  window.DepgraphClusters = { create, STYLE, PALETTE };
})();

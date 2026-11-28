/* depgraph "Group the graph by" view: the graph regrouped by one grouping, in one pane or in up to four linked panes.
 * Plain browser JS, loaded after groupings.js and clusters.js and before app.js; clusters.js creates it while the
 * Groupings view is on, and it draws over the main graph (which keeps its lens state underneath).
 * Each pane has its own cytoscape instance and grouping: one box per group (Louvain or Leiden cluster, developer module,
 * feature group), sized by files, with the file edges between boxes aggregated (the threshold slider hides light ones).
 * Calculated clusters under SMALL files share one "small clusters (n)" box; files without a feature group get one box
 * per non-feature bucket (config, CI, generated, ...).
 * Double-clicking a box opens it: its files (a large box first shows one bundle per colour group, which opens into its
 * files), the edges between them and the most connected other boxes around it. Every node is a pie of the colour
 * grouping (feature groups when a pane shows calculated clusters, else the first calculated clustering).
 * Hovering a node lights up the same files in the other panes; clicking one keeps them lit in every pane.
 * window.DepgraphBoxes.create(ctx) returns { show(gids), hide(), on(), setColour(id), paint(focus), fit(), escape(),
 * filtersChanged(), revealFile(f), place(), panes() }; ctx is documented in clusters.js where it is built. */
(function () {
  'use strict';

  const FILE_CAP = 150;   // a box with at most this many files opens straight into its files
  const BUNDLE_CAP = 24;  // otherwise into one bundle per colour group, this many at most (the rest share one)
  const OPEN_CAP = 200;   // files shown when a bundle is opened; the smaller rest stays bundled
  const RING_CAP = 16;    // other boxes drawn around an opened box: the most connected ones
  const SMALL = 5;        // calculated clusters with fewer files are folded into one "small clusters" box
  const MAX_PANES = 4;
  const BG = '#0f1215';
  const FONT = 'Inter, "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function seeded(fn) {
    const orig = Math.random; let s = 0x2545f491;
    Math.random = function () { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    try { return fn(); } finally { Math.random = orig; }
  }
  /** Push apart nodes whose boxes (labels included) overlap; cose leaves some behind. */
  function removeOverlaps(cy, nodes, pad, iterations) {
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
          if (ox < oy) { const d = ((dx >= 0 ? 1 : -1) * ox) / 2; a.x -= d; b.x += d; } else { const d = ((dy >= 0 ? 1 : -1) * oy) / 2; a.y -= d; b.y += d; }
        }
      }
      if (!moved) break;
    }
    cy.batch(() => items.forEach((i) => i.n.position({ x: i.x, y: i.y })));
  }
  /** Percentages that sum to exactly 100 (largest remainder), so a pie is always closed. */
  function percents(counts, total) {
    const raw = counts.map((k) => (100 * k) / total);
    const out = raw.map(Math.floor);
    let rest = 100 - out.reduce((s, x) => s + x, 0);
    const order = raw.map((x, i) => [x - Math.floor(x), i]).filter(([, i]) => counts[i] > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let k = 0; rest > 0 && order.length; k = (k + 1) % order.length, rest--) out[order[k][1]]++;
    return out;
  }
  // every node carries pie data from the start, so styles never map a missing field
  function blankPie(data, slices, muted) { for (let i = 1; i <= slices; i++) { data['p' + i] = 0; data['c' + i] = muted; } return data; }
  const edgeWidth = (w, maxW) => 1 + 9 * Math.log1p(w) / Math.log1p(Math.max(maxW, 2));
  const labelFs = (fs0, px, z) => Math.min(Math.max(fs0, px / z), (1.7 * px) / z);

  function makeStyle(slices) {
    const pie = {};
    for (let i = 1; i <= slices; i++) {
      pie[`pie-${i}-background-color`] = `data(c${i})`;
      pie[`pie-${i}-background-size`] = `data(p${i})`;
      pie[`pie-${i}-background-opacity`] = 1;
    }
    return [
      { selector: 'node', style: Object.assign({
        width: 'data(size)', height: 'data(size)', label: 'data(label)', 'font-family': FONT, 'font-size': 'data(fs)',
        color: '#d5dae0', 'text-valign': 'bottom', 'text-halign': 'center', 'text-margin-y': 5, 'text-wrap': 'wrap', 'text-max-width': 1200,
        'text-outline-color': BG, 'text-outline-width': 2.5, 'text-outline-opacity': 1, 'min-zoomed-font-size': 6,
        'text-background-color': BG, 'text-background-opacity': 0.55, 'text-background-padding': 1, 'text-background-shape': 'round-rectangle',
        'background-color': '#15181c', 'pie-size': '100%', 'border-width': 1.5, 'border-color': '#c3cad2', 'border-style': 'solid',
        'overlay-opacity': 0, 'z-index-compare': 'manual', 'z-index': 5,
      }, pie) },
      { selector: 'node.lbl', style: { 'z-index': 7 } },
      { selector: 'node.box', style: { 'border-width': 2 } },
      { selector: 'node.nonebox', style: { 'border-style': 'dotted', 'border-color': '#7f8892', color: '#98a1ac' } },
      { selector: 'node.smallbox', style: { 'border-style': 'double', 'border-width': 3 } },
      { selector: 'node.bundle', style: { shape: 'round-rectangle', 'corner-radius': 6 } },
      // generated code: never a legend colour, a neutral dashed node of its own
      { selector: 'node.gen', style: { 'background-color': '#202328', 'border-color': '#8a929c', 'border-style': 'dashed', color: '#98a1ac' } },
      { selector: 'node.ring', style: { color: '#aab3bd' } },
      { selector: 'node.ring.lt', style: { 'text-valign': 'top', 'text-margin-y': -5 } },
      { selector: 'node.ring.ll', style: { 'text-valign': 'center', 'text-halign': 'left', 'text-margin-y': 0, 'text-margin-x': -6, 'text-justification': 'right' } },
      { selector: 'node.ring.lr', style: { 'text-valign': 'center', 'text-halign': 'right', 'text-margin-y': 0, 'text-margin-x': 6, 'text-justification': 'left' } },
      { selector: 'node.nocmp', style: { 'pie-size': '0%', 'border-style': 'dashed', 'border-color': '#4a525d', color: '#98a1ac' } },
      { selector: 'node.frame', style: {
        shape: 'round-rectangle', width: 'data(fw)', height: 'data(fh)', 'background-color': '#121922', 'pie-size': '0%', 'border-color': '#35577f',
        'text-valign': 'top', 'text-margin-y': -12, 'font-weight': 'bold', color: '#e3e6ea', 'corner-radius': 18, 'z-index': 0, 'min-zoomed-font-size': 0,
      } },
      { selector: 'node.fade', style: { opacity: 0.2, 'text-opacity': 0.35 } },
      { selector: 'node.hit', style: { 'border-color': '#ffffff', 'border-width': 3 } },
      { selector: 'node.src', style: { 'border-color': '#ffffff', 'border-width': 3.5, 'underlay-color': '#ffffff', 'underlay-opacity': 0.16, 'underlay-padding': 8, 'underlay-shape': 'ellipse', opacity: 1, 'text-opacity': 1, 'z-index': 12 } },
      { selector: 'node:selected', style: { 'border-color': '#ffffff', 'border-width': 3.5, 'border-style': 'solid', 'z-index': 15 } },
      { selector: 'node.frame:selected', style: { 'border-width': 2, 'border-color': '#5b9cf0', 'z-index': 0 } },
      { selector: 'edge', style: {
        'curve-style': 'bezier', 'control-point-step-size': 24, width: 'data(w)', 'line-color': '#56606e', 'target-arrow-color': '#56606e',
        'target-arrow-shape': 'triangle', 'arrow-scale': 0.75, opacity: 0.45, 'overlay-opacity': 0, 'z-index-compare': 'manual', 'z-index': 2,
      } },
      { selector: 'edge.noneedge', style: { 'line-style': 'dashed', opacity: 0.18 } },
      { selector: 'edge.internal', style: { 'line-color': '#5a7090', 'target-arrow-color': '#5a7090', opacity: 0.3 } },
      { selector: 'edge.minor', style: { display: 'none' } },
      { selector: 'edge.minor.reveal', style: { display: 'element' } },
      { selector: 'edge.hl', style: { opacity: 0.95, 'z-index': 4 } },
      { selector: 'edge.fade', style: { opacity: 0.06 } },
      { selector: 'edge:selected', style: { 'line-color': '#f2f4f7', 'target-arrow-color': '#f2f4f7', opacity: 1, 'z-index': 10 } },
      { selector: 'node.nolbl', style: { 'text-opacity': 0 } },
    ];
  }

  function create(ctx) {
    const { H, GR, esc, fmt, short, fBase, fPath, fCode, fGen, eFrom, eTo, PALETTE, OTHER, MUTED, nameLabel, featureShow, nameCluster } = ctx;
    const plural = (n, one, many) => fmt(n) + ' ' + (n === 1 ? one : many || (one.endsWith('y') ? one.slice(0, -1) + 'ies' : one + 's'));
    const SLICES = PALETTE.length + 1;
    const STYLE = makeStyle(SLICES);
    const gr = (id) => GR.find((g) => g.id === id);
    const $ = (id) => document.getElementById(id);
    const stage = $('cy').parentElement;
    const root = document.createElement('div');
    root.className = 'boxstage';
    root.hidden = true;
    $('cy').insertAdjacentElement('afterend', root);
    const tip = $('tip');

    let active = false;
    let colourBy = 'features';
    let focus = null;   // { files: Set, colour } kept lit in every pane (clusters.js owns it), or null
    let hover = null;   // { pane, files: Set, colour } lit in the other panes while a node is hovered
    let minW = null;    // threshold set with the slider; null = default
    const panes = [];
    const parts = new Map();

    // ------------------------------------------------------------ partitions (one per grouping, built once)
    function partOf(gid) {
      let p = parts.get(gid);
      if (p) return p;
      const g = gr(gid), calc = g.kind === 'calculated';
      const P = calc ? H.foldSmall(H.partition(g.boxLabels), SMALL) : H.partition(g.boxLabels);
      const boxes = P.boxes.map((b, k) => {
        let name, tag = null;
        if (b.none) name = g.noneName;
        else if (b.small) name = `small clusters (${b.small})`;
        else if (calc) {
          name = nameCluster(gid, b.files);
          tag = g.show(b.label);
        } else name = g.show(b.label);
        // faint: files without a group, or a non-feature bucket; their dependencies are drawn faintly
        return { k, label: b.label, none: b.none, small: b.small || 0, faint: b.none || !!(g.faint && g.faint(b.label)), files: b.files, name, tag };
      });
      p = { gid, g, of: P.of, boxes, edges: new Map(), vis: new Map() };
      parts.set(gid, p);
      return p;
    }
    const boxTitle = (b) => (b.tag ? `${b.tag} ${b.name}` : b.name);
    const boxLabel = (b, n) => `${b.name}\n${b.tag ? b.tag + ' · ' : ''}${plural(n, 'file')}`;
    function visOf(p) {
      const key = ctx.filterKey();
      let v = p.vis.get(key);
      if (!v) { v = p.boxes.map((b) => b.files.filter(ctx.fileOK)); p.vis.set(key, v); }
      return v;
    }
    function pairsOf(p) {
      const key = ctx.filterKey();
      let l = p.edges.get(key);
      if (!l) { l = H.boxEdges(p.of, eFrom, eTo, ctx.edgeOK); p.edges.set(key, l); }
      return l;
    }

    // ------------------------------------------------------------ panes
    function makePane() {
      const el = document.createElement('div');
      el.className = 'bpane';
      el.innerHTML = '<div class="bphead"></div><div class="bpcy"></div>';
      root.appendChild(el);
      const pane = { el, head: el.firstChild, cyEl: el.lastChild, gid: null, open: null, home: null, pos: new Map(), lists: new Map(), lblRaf: 0, lblZoom: 0 };
      pane.cy = cytoscape({ container: pane.cyEl, style: STYLE, minZoom: 0.03, maxZoom: 6, boxSelectionEnabled: false, selectionType: 'single', textureOnViewport: false });
      wire(pane);
      return pane;
    }
    const indexOf = (pane) => panes.indexOf(pane);

    function setPanes(gids) {
      gids = gids.slice(0, MAX_PANES);
      while (panes.length > gids.length) { const p = panes.pop(); p.cy.destroy(); p.el.remove(); }
      while (panes.length < gids.length) panes.push(makePane());
      root.classList.toggle('split', panes.length > 1);
      panes.forEach((p, i) => { if (p.gid !== gids[i]) { p.gid = gids[i]; p.open = null; p.home = null; } });
      hover = null;
      place();
      for (const p of panes) { p.cy.resize(); render(p); }
      syncThreshold();
    }
    function render(pane) {
      if (pane.open) openBox(pane, pane.open.k, null, true); else renderOverview(pane);
    }

    // ------------------------------------------------------------ overview of one pane: one node per box
    /** A pane's own threshold: about 2.5 edges per box stay visible (as the feature-group overview). */
    function defaultMinW(pane) {
      const p = partOf(pane.gid), vis = visOf(p), list = pairsOf(p).filter((e) => vis[e.a].length && vis[e.b].length);
      const target = Math.max(40, Math.round(vis.filter((x) => x.length).length * 2.5));
      return list.length <= target ? 1 : list[target - 1].edges.length;
    }
    // until the slider is moved, every pane uses its own default (edge weights differ a lot between groupings)
    const currentMinW = (pane) => (minW == null ? defaultMinW(pane) : minW);

    function renderOverview(pane) {
      const p = partOf(pane.gid), vis = visOf(p), list = pairsOf(p);
      pane.open = null; pane.lists = new Map();
      const maxN = Math.max(1, ...vis.map((x) => x.length));
      const els = [];
      p.boxes.forEach((b, k) => {
        const n = vis[k].length;
        if (!n) return;
        const r = Math.sqrt(n / maxN);
        els.push({ group: 'nodes', data: blankPie({ id: 'b:' + k, k, label: boxLabel(b, n), size: 28 + 100 * r, fs: 16 + 7 * r, fs0: 16 + 7 * r, px: 11 + 2 * r }, SLICES, MUTED), classes: 'box' + (b.faint ? ' nonebox' : '') + (b.small ? ' smallbox' : '') });
      });
      const maxW = list.length ? list[0].edges.length : 1, mw = currentMinW(pane), lay = defaultMinW(pane);
      for (const e of list) {
        if (!vis[e.a].length || !vis[e.b].length) continue;
        const id = 'be:' + e.a + ':' + e.b, w = e.edges.length;
        // edges of the box of files without a group (tests, files without dependencies) are drawn faintly and do not shape the layout
        const none = p.boxes[e.a].faint || p.boxes[e.b].faint;
        // the layout always uses the pane's default threshold, so moving the slider never moves a box
        els.push({ group: 'edges', data: { id, source: 'b:' + e.a, target: 'b:' + e.b, weight: w, w: edgeWidth(w, maxW), lay: w >= lay && !none }, classes: (w < mw ? 'minor' : '') + (none ? ' noneedge' : '') });
        pane.lists.set(id, { edges: e.edges, a: boxTitle(p.boxes[e.a]), b: boxTitle(p.boxes[e.b]) });
      }
      pane.cy.startBatch();
      pane.cy.elements().remove();
      pane.cy.add(els);
      pane.cy.endBatch();
      const key = pane.gid + '|' + ctx.filterKey() + '|' + pane.cyEl.clientWidth + 'x' + pane.cyEl.clientHeight;  // positions per pane size
      const saved = pane.pos.get(key);
      if (saved) pane.cy.nodes().forEach((n) => { const q = saved[n.id()]; if (q) n.position(q); });
      else layoutOverview(pane, key);
      pane.home = pane.pos.get(key);
      paintPane(pane);
      head(pane);
      fit(pane);
    }

    function layoutOverview(pane, key) {
      const cy = pane.cy, nodes = cy.nodes(), n = nodes.length;
      nodes.forEach((nd, i) => nd.position({ x: 500 * Math.cos((2 * Math.PI * i) / n), y: 500 * Math.sin((2 * Math.PI * i) / n) }));
      const maxW = Math.max(1, ...cy.edges().map((e) => e.data('weight')));
      // the visible edges plus each box's two heaviest links drive the layout, so no box floats free
      let layoutEdges = cy.edges().filter((e) => e.data('lay'));
      nodes.forEach((nd) => { layoutEdges = layoutEdges.union(nd.connectedEdges().not('.noneedge').sort((a, b) => b.data('weight') - a.data('weight')).slice(0, 2)); });
      seeded(() => nodes.union(layoutEdges).layout({
        name: 'cose', animate: false, randomize: false, fit: false, nodeDimensionsIncludeLabels: true,
        idealEdgeLength: (e) => 150 - 60 * Math.log1p(e.data('weight')) / Math.log1p(maxW),
        edgeElasticity: () => 100,
        nodeRepulsion: (nd) => 250000 + nd.data('size') * nd.data('size') * 60,
        nodeOverlap: 40, gravity: 60, numIter: 2500, coolingFactor: 0.97, componentSpacing: 60,
      }).run());
      // stretch the layout to the pane's shape (panes side by side are tall and narrow), keeping its area
      {
        const bb = nodes.boundingBox({ includeLabels: false }), W = pane.cyEl.clientWidth || 800, Hh = Math.max(1, (pane.cyEl.clientHeight || 600) - 110);
        const a0 = Math.max(1, bb.w) / Math.max(1, bb.h), a = Math.max(0.3, Math.min(3, W / Hh));
        const sx = Math.sqrt(a / a0), sy = Math.sqrt(a0 / a), cx = (bb.x1 + bb.x2) / 2, cyy = (bb.y1 + bb.y2) / 2;
        if (Number.isFinite(sx) && Math.abs(Math.log(a / a0)) > 0.2) cy.batch(() => nodes.forEach((nd) => { const q = nd.position(); nd.position({ x: cx + (q.x - cx) * sx, y: cyy + (q.y - cyy) * sy }); }));
      }
      // labels are drawn at a fixed size on screen: estimate the fit zoom, size the labels for it, push apart overlaps
      for (let k = 0; k < 4; k++) {
        const bb = nodes.boundingBox({ includeLabels: true }), W = pane.cyEl.clientWidth || 800, Hh = pane.cyEl.clientHeight || 600;
        // a zoom floor keeps labels from growing without bound when a sparse graph spreads out
        const z = Math.max(0.12, Math.min((W - 40) / Math.max(1, bb.w), (Hh - 110) / Math.max(1, bb.h), 1.6));
        cy.batch(() => nodes.forEach((nd) => nd.data('fs', Math.max(nd.data('fs0'), nd.data('px') / z))));
        removeOverlaps(cy, nodes, 14 / z, 400);
      }
      const pos = {};
      nodes.forEach((nd) => (pos[nd.id()] = { ...nd.position() }));
      pane.pos.set(key, pos);
    }

    // ------------------------------------------------------------ an opened box: its files, bundled by colour group when large
    const byLoc = (files) => files.slice().sort((a, b) => fCode[b] - fCode[a] || a - b);
    const fileUnit = (f) => ({ kind: 'file', id: 'u:f:' + f, f, files: [f] });
    const NONE_KEY = '\u0000';
    function initialUnits(files) {
      if (files.length <= FILE_CAP) return byLoc(files).map(fileUnit);
      const cg = gr(colourBy), groups = new Map();
      for (const f of files) {
        const l = cg.labels[f], key = l === null ? NONE_KEY : l;
        let a = groups.get(key);
        if (!a) groups.set(key, (a = []));
        a.push(f);
      }
      const ranked = [...groups].sort((a, b) => b[1].length - a[1].length || cmp(a[0], b[0]));
      const keep = ranked.length > BUNDLE_CAP ? BUNDLE_CAP - 1 : ranked.length;
      const out = ranked.slice(0, keep).map(([key, fs]) => (fs.length === 1 ? fileUnit(fs[0]) : { kind: 'bundle', id: 'u:b:' + key, files: fs, cl: key === NONE_KEY ? null : key }));
      if (keep < ranked.length) {
        const rest = ranked.slice(keep);
        out.push({ kind: 'bundle', id: 'u:b:rest', files: rest.flatMap((x) => x[1]).sort((a, b) => a - b), cl: undefined, groups: rest.length });
      }
      return out;
    }
    function assignUnits(o) {
      o.unitOf = new Map();
      o.units.forEach((u, i) => { u.i = i; for (const f of u.files) o.unitOf.set(f, i); });
    }
    function splitUnit(o, u, must) {
      if (u.kind !== 'bundle') return false;
      const fs = byLoc(u.files);
      let headF = fs.slice(0, OPEN_CAP), rest = fs.slice(OPEN_CAP);
      if (must != null && rest.includes(must)) { rest = rest.filter((f) => f !== must); rest.unshift(headF.pop()); headF.push(must); }
      const ch = headF.map(fileUnit);
      if (rest.length) ch.push({ kind: 'bundle', id: u.id + '+', files: rest.sort((a, b) => a - b), cl: u.cl, groups: u.groups, more: true });
      o.units.splice(u.i, 1, ...ch);
      assignUnits(o);
      return true;
    }
    function splitTo(o, f) {
      for (let guard = 0; guard < 64; guard++) {
        const i = o.unitOf.get(f);
        if (i == null) return false;
        if (o.units[i].kind === 'file') return true;
        splitUnit(o, o.units[i], f);
      }
      return false;
    }
    const unitLoc = (u) => u.files.reduce((s, f) => s + fCode[f], 0);
    function unitLabel(u) {
      if (u.kind === 'file') return fBase[u.f];
      if (u.more) return `+${fmt(u.files.length)} more files`;
      if (u.cl === undefined) return `${plural(u.groups, 'smaller group')}\n${plural(u.files.length, 'file')}`;
      const cg = gr(colourBy);
      return `${u.cl === null ? 'not compared' : cg.show(u.cl)}\n${plural(u.files.length, 'file')}`;
    }

    /** Open box k in a pane (keep = rebuild the same opened box after a filter or colour change). */
    function openBox(pane, k, focusFile, keep) {
      if (!pane.home) renderOverview(pane);
      const p = partOf(pane.gid), files = visOf(p)[k];
      if (!files || !files.length) { renderOverview(pane); return; }
      const prev = keep && pane.open && pane.open.k === k ? pane.open : null;
      pane.open = { k, units: initialUnits(files) };
      assignUnits(pane.open);
      if (prev) for (const u of prev.units) if (u.kind === 'file') splitTo(pane.open, u.f);
      if (focusFile != null) splitTo(pane.open, focusFile);
      renderOpen(pane);
    }

    function renderOpen(pane) {
      const p = partOf(pane.gid), o = pane.open, k = o.k, b = p.boxes[k], vis = visOf(p);
      pane.lists = new Map();
      const els = [{ group: 'nodes', data: blankPie({ id: 'cmp', k, label: boxTitle(b), fw: 10, fh: 10, fs: 26, fs0: 26, px: 14 }, SLICES, MUTED), classes: 'frame', grabbable: false }];
      const maxLoc = Math.max(1, ...o.units.map(unitLoc));
      for (const u of o.units) {
        const r = Math.sqrt(unitLoc(u) / maxLoc), isB = u.kind === 'bundle';
        els.push({ group: 'nodes', data: blankPie({ id: u.id, ui: u.i, label: unitLabel(u), size: (isB ? 24 : 14) + (isB ? 60 : 30) * r, fs: isB ? 15 : 13, fs0: isB ? 15 : 13, px: 11 }, SLICES, MUTED), classes: 'unit ' + u.kind + (!isB && fGen[u.f] ? ' gen' : '') });
      }
      const U = o.units.length, internal = new Map(), ext = new Map();
      const push = (m, key, e) => { let l = m.get(key); if (!l) m.set(key, (l = [])); l.push(e); };
      for (const f of vis[k]) {
        const ua = o.unitOf.get(f);
        for (const e of ctx.outEdges(f)) {
          if (!ctx.edgeOK(e)) continue;
          const t = eTo[e], tb = p.of[t];
          if (tb === k) { const ub = o.unitOf.get(t); if (ub != null && ub !== ua) push(internal, ua * U + ub, e); }
          else push(ext, tb * 2, e);
        }
        for (const e of ctx.inEdges(f)) {
          if (!ctx.edgeOK(e)) continue;
          const sb = p.of[eFrom[e]];
          if (sb !== k) push(ext, sb * 2 + 1, e);
        }
      }
      let maxI = 1;
      for (const l of internal.values()) maxI = Math.max(maxI, l.length);
      for (const [key, l] of internal) {
        const a = Math.floor(key / U), c = key % U, id = 'ie:' + a + ':' + c;
        els.push({ group: 'edges', data: { id, source: o.units[a].id, target: o.units[c].id, weight: l.length, w: 0.8 + 0.4 * edgeWidth(l.length, maxI) }, classes: 'internal' });
        pane.lists.set(id, { edges: l, a: unitLabel(o.units[a]).split('\n')[0], b: unitLabel(o.units[c]).split('\n')[0] });
      }
      // the most connected other boxes surround the opened one
      const links = new Map();
      for (const [key, l] of ext) links.set(key >> 1, (links.get(key >> 1) || 0) + l.length);
      const ranked = [...links].sort((x, y) => y[1] - x[1] || x[0] - y[0]).map((x) => x[0]);
      const ring = ranked.slice(0, RING_CAP);
      o.rest = ranked.length - ring.length;
      const maxN = Math.max(1, ...vis.map((x) => x.length));
      let maxX = 1;
      for (const l of ext.values()) maxX = Math.max(maxX, l.length);
      for (const ob of ring) {
        const r = Math.sqrt(vis[ob].length / maxN), bo = p.boxes[ob];
        els.push({ group: 'nodes', data: blankPie({ id: 'b:' + ob, k: ob, label: bo.tag ? `${bo.tag} ${bo.name}` : bo.name, size: 18 + 40 * r, fs: 18 + 3 * r, fs0: 18 + 3 * r, px: 11.5 }, SLICES, MUTED), classes: 'box ring' + (bo.faint ? ' nonebox' : '') + (bo.small ? ' smallbox' : '') });
        for (const dir of [0, 1]) {
          const l = ext.get(ob * 2 + dir);
          if (!l) continue;
          const id = (dir ? 'xi:' : 'xo:') + ob;
          els.push({ group: 'edges', data: { id, source: dir ? 'b:' + ob : 'cmp', target: dir ? 'cmp' : 'b:' + ob, weight: l.length, w: edgeWidth(l.length, maxX) } });
          pane.lists.set(id, dir ? { edges: l, a: boxTitle(bo), b: boxTitle(b) } : { edges: l, a: boxTitle(b), b: boxTitle(bo) });
        }
      }
      pane.cy.startBatch();
      pane.cy.elements().remove();
      pane.cy.add(els);
      pane.cy.endBatch();
      layoutOpen(pane);
      paintPane(pane);
      head(pane);
      fit(pane);
      syncThreshold();
    }

    function layoutOpen(pane) {
      const cy = pane.cy, units = cy.nodes('.unit');
      const aspect = Math.max(1, Math.min(2.2, (pane.cyEl.clientWidth || 800) / Math.max(1, pane.cyEl.clientHeight || 600)));
      let area = 0;
      units.forEach((n) => { const bb = n.boundingBox({ includeLabels: true }); area += (bb.w + 40) * (bb.h + 40); });
      const boxH = Math.sqrt((area * 1.15) / aspect), boxW = boxH * aspect;
      seeded(() => units.union(cy.edges('.internal')).layout({
        name: 'cose', animate: false, randomize: true, fit: false, nodeDimensionsIncludeLabels: true, boundingBox: { x1: 0, y1: 0, w: boxW, h: boxH },
        idealEdgeLength: () => 90, edgeElasticity: () => 80, nodeRepulsion: () => 160000, nodeOverlap: 40,
        gravity: 80, numIter: 1200, coolingFactor: 0.96, componentSpacing: 50,
      }).run());
      removeOverlaps(cy, units, 14);
      const bb = units.boundingBox({ includeLabels: true }), PAD = 48;
      const cx = (bb.x1 + bb.x2) / 2, cyy = (bb.y1 + bb.y2) / 2;
      cy.$id('cmp').data({ fw: bb.w + 2 * PAD, fh: bb.h + 2 * PAD }).position({ x: cx, y: cyy });
      const ring = cy.nodes('.ring'), n = ring.length;
      if (!n) return;
      // keep the overview's mental map: each surrounding box sits at its overview bearing from the opened one
      const home = pane.home && pane.home['b:' + pane.open.k];
      const items = ring.map((nd) => {
        const q = pane.home && pane.home[nd.id()];
        return { nd, ang: home && q ? Math.atan2(q.y - home.y, q.x - home.x) : 0 };
      }).sort((a, b) => a.ang - b.ang || cmp(a.nd.id(), b.nd.id()));
      let hw = bb.w / 2 + PAD + 120, hh = bb.h / 2 + PAD + 120;
      const per = 4 * (hw + hh), need = n * 150;
      if (per < need) { const s = need / per; hw *= s; hh *= s; }
      const gap = ((2 * Math.PI) / n) * 0.7;
      let prev = -Infinity;
      items.forEach((it, i) => { let a = home ? it.ang : (2 * Math.PI * i) / n; if (a < prev + gap) a = prev + gap; it.a = a; prev = a; });
      const span = items[items.length - 1].a - items[0].a + gap, scale = span > 2 * Math.PI ? (2 * Math.PI) / span : 1, a0 = items[0].a;
      for (const it of items) {
        const a = a0 + (it.a - a0) * scale, c = Math.cos(a), s = Math.sin(a);
        const tx = Math.abs(c) > 1e-9 ? hw / Math.abs(c) : Infinity, ty = Math.abs(s) > 1e-9 ? hh / Math.abs(s) : Infinity, t = Math.min(tx, ty);
        it.nd.position({ x: cx + t * c, y: cyy + t * s });
        it.nd.removeClass('lt ll lr').addClass(ty <= tx ? (s < 0 ? 'lt' : '') : c < 0 ? 'll' : 'lr');
      }
    }

    // ------------------------------------------------------------ colouring and highlighting
    function nodeFiles(pane, n) {
      if (n.hasClass('frame')) return null;
      if (n.hasClass('box')) return visOf(partOf(pane.gid))[n.data('k')];
      if (n.hasClass('unit') && pane.open) { const u = pane.open.units[n.data('ui')]; return u ? u.files : null; }
      return null;
    }
    function setSlices(n, sizes, colours) {
      for (let i = 1; i <= SLICES; i++) { n.data('p' + i, sizes[i - 1] || 0); n.data('c' + i, colours[i - 1] || MUTED); }
    }
    function paintPane(pane) {
      const cg = gr(colourBy);
      const lit = hover && hover.pane !== pane ? hover : focus;
      pane.cy.batch(() => {
        pane.cy.nodes().forEach((n) => {
          n.removeClass('nocmp fade hit');
          const files = nodeFiles(pane, n);
          if (!files) { setSlices(n, [], []); return; }
          if (lit) {
            let hit = 0;
            for (const f of files) if (lit.files.has(f)) hit++;
            setSlices(n, percents([hit, files.length - hit], files.length), [lit.colour, MUTED]);
            n.addClass(hit ? 'hit' : 'fade');
            return;
          }
          const counts = new Array(SLICES).fill(0);
          let total = 0;
          for (const f of files) {
            const l = cg.labels[f];
            if (l === null) continue;
            total++;
            const r = cg.rank.get(l);
            counts[r <= PALETTE.length ? r - 1 : SLICES - 1]++;
          }
          if (!total) { setSlices(n, [], []); n.addClass('nocmp'); return; }
          setSlices(n, percents(counts, total), [...PALETTE, OTHER]);
        });
        pane.cy.edges().removeClass('fade');
        if (lit) pane.cy.edges().forEach((e) => { if (e.source().hasClass('fade') && e.target().hasClass('fade')) e.addClass('fade'); });
      });
      scheduleLabels(pane, true);
    }
    function paintAll() { for (const p of panes) paintPane(p); }

    // ------------------------------------------------------------ labels: readable size on screen, no overlaps
    function scheduleLabels(pane, now) {
      if (now) { if (pane.lblRaf) cancelAnimationFrame(pane.lblRaf); pane.lblRaf = 0; updateLabels(pane); return; }
      if (!pane.lblRaf) pane.lblRaf = requestAnimationFrame(() => { pane.lblRaf = 0; updateLabels(pane); });
    }
    function updateLabels(pane) {
      const cy = pane.cy, z = cy.zoom();
      pane.lblZoom = z;
      const cands = [];
      cy.batch(() => cy.nodes().forEach((n) => {
        n.data('fs', labelFs(n.data('fs0'), n.data('px'), z));
        if (n.hasClass('frame')) return;
        let p = n.data('size') || 0;
        if (n.selected() || n.hasClass('src')) p += 1e7;
        else if (n.hasClass('fade')) { n.addClass('nolbl'); return; }
        if (n.hasClass('box')) p += 1e6;
        if (n.hasClass('hit')) p += 1e5;
        if (n.hasClass('bundle')) p += 1e4;
        if (p < 1e4 && (n.data('size') || 0) * z < 14) { n.addClass('nolbl'); return; }
        cands.push({ n, p });
      }));
      cands.sort((a, b) => b.p - a.p);
      const pad = 3 / z, placed = [], hide = [];
      const frame = cy.$id('cmp');
      const box = (n) => n.boundingBox({ includeNodes: false, includeEdges: false, includeLabels: true, includeOverlays: false, includeUnderlays: false, includeOutlines: false });
      if (frame.nonempty()) placed.push(box(frame));
      const over = (b, q) => b.x1 - pad < q.x2 && b.x2 + pad > q.x1 && b.y1 - pad < q.y2 && b.y2 + pad > q.y1;
      for (const c of cands) {
        c.n.removeClass('nolbl');
        const b = box(c.n);
        if (!(b.w > 0)) continue;
        if (c.p < 1e7 && placed.some((q) => over(b, q))) hide.push(c.n); else placed.push(b);
      }
      cy.batch(() => {
        hide.forEach((n) => n.addClass('nolbl'));
        const shown = new Set(cands.map((c) => c.n.id()));
        hide.forEach((n) => shown.delete(n.id()));
        cy.nodes().forEach((n) => n.toggleClass('lbl', shown.has(n.id())));
      });
    }

    // ------------------------------------------------------------ fitting
    function insets(pane) {
      const r = pane.cyEl.getBoundingClientRect();
      let bottom = 16;
      for (const el of document.querySelectorAll('.hud-bottom > *')) {
        const q = el.getBoundingClientRect();
        if (el.hidden || !q.height || q.right < r.left || q.left > r.right) continue;
        bottom = Math.max(bottom, r.bottom - q.top + 12);
      }
      return { top: 16, bottom: Math.min(bottom, r.height * 0.45), side: 18 };
    }
    function fitOnce(pane, eles, maxZoom) {
      const cy = pane.cy, bb = eles.boundingBox({ includeLabels: true, includeOverlays: false });
      const W = pane.cyEl.clientWidth, Hh = pane.cyEl.clientHeight, ins = insets(pane);
      const z = Math.max(cy.minZoom(), Math.min((W - 2 * ins.side) / Math.max(1, bb.w), (Hh - ins.top - ins.bottom) / Math.max(1, bb.h), maxZoom || 1.6));
      cy.zoom(z);
      cy.pan({ x: (W - bb.w * z) / 2 - bb.x1 * z, y: ins.top + (Hh - ins.top - ins.bottom - bb.h * z) / 2 - bb.y1 * z });
    }
    function fit(pane, eles, maxZoom) {
      if (!pane.cyEl.clientWidth) return;
      eles = eles && eles.nonempty() ? eles : pane.cy.elements();
      if (eles.empty()) return;
      fitOnce(pane, eles, maxZoom); updateLabels(pane);
      fitOnce(pane, eles, maxZoom); updateLabels(pane);
    }
    /** Keep the panes clear of the breadcrumbs above them. The stage itself stays covered from its top edge: the
     *  breadcrumbs sit on the pane area's padding (they come later in the DOM, so they paint above it), and no node
     *  of the main graph shows through between them and the pane toolbar. */
    function place() {
      if (!active) return;
      const st = stage.getBoundingClientRect(), cr = $('crumbs').getBoundingClientRect();
      const pad = Math.max(0, Math.round(cr.bottom - st.top + 8)) + 'px';
      if (root.style.paddingTop !== pad) root.style.paddingTop = pad;
    }
    let resizeTimer = 0;
    new ResizeObserver(() => {
      if (!active) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { for (const p of panes) { p.cy.resize(); render(p); } }, 120);
    }).observe(root);

    // ------------------------------------------------------------ pane header: grouping picker and breadcrumb
    function head(pane) {
      const i = indexOf(pane), p = partOf(pane.gid), g = p.g;
      const n = visOf(p).filter((x) => x.length).length;
      const picker = `<div class="seg clseg" role="group" aria-label="Group pane ${i + 1} by">${GR.map((x) => `<button type="button" data-bp="${i}" data-g="${x.id}" class="${x.id === pane.gid ? 'on' : ''}" aria-pressed="${x.id === pane.gid}">${esc(x.name.replace(/ (clusters|modules|groups)$/, ''))}</button>`).join('')}</div>`;
      const crumb = pane.open
        ? `<a data-bpback="${i}" title="Back to all ${esc(g.name.toLowerCase())} (Escape)">← ${esc(g.name)}</a><span class="sep">/</span><b title="${esc(boxTitle(p.boxes[pane.open.k]))}">${esc(boxTitle(p.boxes[pane.open.k]))}</b><span class="m">${plural(pane.open.units.reduce((s, u) => s + u.files.length, 0), 'file')}${pane.open.rest ? ` · ${plural(pane.open.rest, 'less connected box', 'less connected boxes')} not drawn` : ''}</span>`
        : `<b>${esc(g.name)}</b><span class="m">${plural(n, 'box', 'boxes')}</span>`;
      pane.head.innerHTML = `${picker}<span class="bpcrumb">${crumb}</span>${panes.length > 1 ? `<button type="button" class="bpx" data-bpx="${i}" title="Remove this pane" aria-label="Remove pane ${i + 1}">×</button>` : ''}`;
    }
    root.addEventListener('click', (ev) => {
      const t = ev.target.closest('[data-bp], [data-bpback], [data-bpx]');
      if (!t) return;
      if (t.dataset.bp != null) ctx.setPane(+t.dataset.bp, t.dataset.g);
      else if (t.dataset.bpback != null) { const p = panes[+t.dataset.bpback]; if (p) { p.open = null; renderOverview(p); syncThreshold(); } }
      else if (t.dataset.bpx != null) ctx.removePane(+t.dataset.bpx);
    });

    // ------------------------------------------------------------ interaction
    function titleOf(pane, n) {
      const p = partOf(pane.gid);
      if (n.hasClass('box')) return `${p.g.one} ${boxTitle(p.boxes[n.data('k')])}`;
      const u = pane.open && pane.open.units[n.data('ui')];
      if (!u) return '';
      if (u.kind === 'file') return fBase[u.f];
      return `${unitLabel(u).split('\n')[0]} in ${boxTitle(p.boxes[pane.open.k])}`;
    }
    function tooltip(pane, n, ev) {
      const files = nodeFiles(pane, n);
      if (!files) return;
      let html;
      if (n.hasClass('unit') && pane.open.units[n.data('ui')].kind === 'file') {
        const f = pane.open.units[n.data('ui')].f;
        const nl = nameLabel[f];
        html = `<b>${esc(fPath[f])}</b>${fGen[f] ? ' <span class="badge gen">generated</span>' : ''}<br>${fmt(fCode[f])} LOC · ${nl == null ? 'not a feature' : nl[0] === '~' ? 'not a feature: ' + esc(featureShow(nl)) : esc(featureShow(nl))}`;
      } else {
        const loc = files.reduce((s, f) => s + fCode[f], 0);
        html = `<b>${esc(titleOf(pane, n))}</b><br>${plural(files.length, 'file')} · ${short(loc)} LOC<br><span class="m">${n.hasClass('box') ? 'Click to light up its files' + (panes.length > 1 ? ' in every pane' : '') + ', double-click to open' : 'Double-click to show its files'}</span>`;
      }
      const lit = hover && hover.pane !== pane ? hover : focus;
      if (lit) { let hit = 0; for (const f of files) if (lit.files.has(f)) hit++; html += `<div class="tl">${fmt(hit)} of ${plural(files.length, 'file')} lit</div>`; }
      tip.innerHTML = html; tip.hidden = false;
      const st = stage.getBoundingClientRect(), r = pane.cyEl.getBoundingClientRect(), q = ev.renderedPosition || { x: 0, y: 0 };
      tip.style.left = Math.min(r.left - st.left + q.x + 14, st.width - 370) + 'px';
      tip.style.top = r.top - st.top + q.y + 14 + 'px';
    }
    let hoverRaf = 0;
    function repaintOthers(pane) {
      if (hoverRaf) cancelAnimationFrame(hoverRaf);
      hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; for (const p of panes) if (p !== pane) paintPane(p); });
    }
    function wire(pane) {
      const cy = pane.cy;
      cy.on('viewport', () => { tip.hidden = true; if (Math.abs(cy.zoom() - pane.lblZoom) > pane.lblZoom * 1e-3) scheduleLabels(pane); });
      cy.on('mouseover', 'node', (ev) => {
        const n = ev.target;
        if (n.hasClass('frame')) return;
        tooltip(pane, n, ev);
        if (panes.length < 2) return;
        const files = nodeFiles(pane, n);
        if (!files) return;
        hover = { pane, files: new Set(files), colour: ctx.HILITE };
        n.addClass('src');
        repaintOthers(pane);
      });
      cy.on('mouseout', 'node', (ev) => {
        tip.hidden = true;
        ev.target.removeClass('src');
        if (hover && hover.pane === pane) { hover = null; repaintOthers(pane); }
      });
      cy.on('mouseover', 'edge', (ev) => {
        const l = pane.lists.get(ev.target.id());
        if (!l) return;
        tip.innerHTML = `<b>${esc(l.a)} → ${esc(l.b)}</b><br>${plural(l.edges.length, 'file-level dependency', 'file-level dependencies')}<br><span class="m">Click to list files and lines</span>`;
        tip.hidden = false;
        const st = stage.getBoundingClientRect(), r = pane.cyEl.getBoundingClientRect(), q = ev.renderedPosition || { x: 0, y: 0 };
        tip.style.left = Math.min(r.left - st.left + q.x + 14, st.width - 370) + 'px';
        tip.style.top = r.top - st.top + q.y + 14 + 'px';
      });
      cy.on('mouseout', 'edge', () => (tip.hidden = true));
      cy.on('tap', (ev) => {
        for (const p of panes) if (p !== pane) p.cy.$(':selected').unselect();
        cy.edges().removeClass('hl reveal');
        if (ev.target === cy) { ctx.onClear(); return; }
        const t = ev.target;
        if (t.isEdge()) {
          const l = pane.lists.get(t.id());
          t.addClass('hl reveal');
          if (l) ctx.showEdges(`${esc(l.a)} <span style="color:var(--faint)">→</span> ${esc(l.b)}`, l.edges);
          return;
        }
        if (t.hasClass('frame')) { const b = partOf(pane.gid).boxes[pane.open.k]; ctx.onPick({ files: visOf(partOf(pane.gid))[pane.open.k], title: `${partOf(pane.gid).g.one} ${boxTitle(b)}` }); return; }
        t.connectedEdges().addClass('hl reveal');
        const files = nodeFiles(pane, t);
        if (!files) return;
        const u = t.hasClass('unit') ? pane.open.units[t.data('ui')] : null;
        ctx.onPick(u && u.kind === 'file' ? { files: [u.f], title: fBase[u.f], file: u.f } : { files, title: titleOf(pane, t) });
        t.select();
      });
      cy.on('dbltap', 'node', (ev) => {
        const t = ev.target;
        if (t.hasClass('box')) { openBox(pane, t.data('k')); return; }
        if (t.hasClass('unit') && pane.open) {
          const u = pane.open.units[t.data('ui')];
          if (u.kind !== 'bundle') return;
          const at = u.i, before = pane.open.units.length;
          splitUnit(pane.open, u);
          const ids = pane.open.units.slice(at, at + pane.open.units.length - before + 1).map((x) => x.id);
          renderOpen(pane);
          let eles = pane.cy.collection();
          for (const id of ids) eles = eles.union(pane.cy.$id(id));
          fit(pane, eles, 1.1);
        }
      });
    }

    // ------------------------------------------------------------ threshold slider (shared by the panes)
    function syncThreshold() {
      if (!active) return;
      const box = $('threshold'), over = panes.filter((p) => !p.open);
      box.hidden = !over.length;
      if (!over.length) return;
      const ws = [...new Set(over.flatMap((p) => pairsOf(partOf(p.gid)).map((e) => e.edges.length)))].sort((a, b) => a - b);
      const mw = currentMinW(over[0]), slider = $('w');
      slider.max = String(Math.max(0, ws.length - 1));
      let i = ws.findIndex((w) => w >= mw); if (i < 0) i = ws.length - 1;
      slider.value = String(Math.max(0, i));
      slider.dataset.box = JSON.stringify(ws);
      applyThreshold();
    }
    function applyThreshold() {
      let shown = 0, total = 0;
      const own = [];
      for (const p of panes) {
        if (p.open) continue;
        const mw = currentMinW(p);
        own.push(mw);
        p.cy.batch(() => p.cy.edges().forEach((e) => { total++; const minor = e.data('weight') < mw; e.toggleClass('minor', minor); if (!minor) shown++; }));
      }
      const same = own.every((x) => x === own[0]);
      $('wOut').textContent = same ? fmt(own[0]) : own.map(fmt).join(' / ');
      $('wInfo').textContent = `${fmt(shown)} of ${fmt(total)} box dependencies shown${panes.length > 1 ? ' over all panes' + (same ? '' : ' (each pane starts at its own threshold; moving the slider sets one for all)') : ''}. Selecting a box shows all of its dependencies.`;
    }
    function threshold(i) {
      const ws = JSON.parse($('w').dataset.box || '[]');
      minW = ws[i] || 1;
      applyThreshold();
    }

    // ------------------------------------------------------------ the controller
    function show(gids) {
      active = true;
      root.hidden = false;
      $('cy').setAttribute('aria-hidden', 'true');
      setPanes(gids);
    }
    function hide() {
      if (!active) return;
      active = false; hover = null; focus = null;
      root.hidden = true;
      $('cy').removeAttribute('aria-hidden');
      tip.hidden = true;
      $('w').dataset.box = '';
    }
    function setColour(id) {
      if (id === colourBy) return;
      colourBy = id;
      // bundles of an opened box follow the colour grouping
      for (const p of panes) if (p.open) openBox(p, p.open.k, null, true);
    }
    function paint(f) { focus = f; if (active) paintAll(); }
    function escape() {
      const open = panes.filter((p) => p.open);
      if (!open.length) return false;
      for (const p of open) { p.open = null; renderOverview(p); }
      syncThreshold();
      return true;
    }
    function filtersChanged() {
      if (!active) return;
      for (const p of panes) render(p);
      syncThreshold();
    }
    /** Show file f in the first pane: open its box, open the bundle holding it, select it. */
    function revealFile(f) {
      const pane = panes[0];
      if (!pane) return false;
      const p = partOf(pane.gid), k = p.of[f];
      if (!ctx.fileOK(f)) return false;
      if (pane.open && pane.open.k === k) { if (splitTo(pane.open, f) || pane.cy.$id('u:f:' + f).empty()) renderOpen(pane); }
      else openBox(pane, k, f);
      const n = pane.cy.$id('u:f:' + f);
      if (n.empty()) return false;
      pane.cy.$(':selected').unselect();
      n.select();
      n.connectedEdges().addClass('hl reveal');
      const ext = pane.cy.extent(), q = n.position();
      if (q.x < ext.x1 || q.x > ext.x2 || q.y < ext.y1 || q.y > ext.y2) pane.cy.center(n);
      scheduleLabels(pane, true);
      return true;
    }
    function fitAll() { for (const p of panes) fit(p); }

    return {
      show, hide, on: () => active, setColour, paint, fit: fitAll, escape, filtersChanged, revealFile, place, threshold,
      panes: () => panes.map((p) => ({ gid: p.gid, open: p.open ? p.open.k : null, cy: p.cy })),
      boxesOf: (gid) => partOf(gid).boxes.map((b) => ({ name: b.name, tag: b.tag, none: b.none, small: b.small, faint: b.faint, files: b.files.length })),
      MAX_PANES,
    };
  }

  window.DepgraphBoxes = { create, SMALL };
})();

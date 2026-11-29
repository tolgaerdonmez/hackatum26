/* depgraph architecture diagrams for the Reference page: the current modules and the reference architecture drawn as
 * layered component diagrams with the same grammar. Bands top to bottom: peripheral tools, application and composition,
 * feature modules, integration adapters, platform services, shared kernel, external systems. A target module sits in the
 * band of its kind; a current module in the band of the target modules it mostly becomes. Boxes are modules (target: by
 * kind; current: by what the reference does with them), a lollipop on a box is its public interface (target: the
 * reference's public_interface; current: an api package), dashed boxes are external systems. Only the important
 * dependencies are drawn: module to module, not into the platform and shared-kernel bands, the current side's strongest
 * per module, the forbidden ones with the most imports and those between modules a gap names (red). The layout is ELK
 * layered (elkjs, direction down, one partition per band; opts.wrapAt wraps a wider band into rows, off by default), so the same data always gives the same picture. No DOM: the viewer and the export command (src/diagram-cli.ts)
 * both use it. root.DepgraphDiagram = { spec(M, side, D, opts), elkGraph(spec), layout(elk, spec), svg(spec, laid, opts) }.
 */
(function (root) {
  'use strict';

  const BANDS = [
    { id: 'peripheral', name: 'Peripheral and tooling', kinds: ['peripheral'] },
    { id: 'application', name: 'Application and composition', kinds: ['application'] },
    { id: 'feature', name: 'Feature modules', kinds: ['feature'] },
    { id: 'integration', name: 'Integration adapters', kinds: ['integration'] },
    { id: 'platform', name: 'Platform services', kinds: ['platform'] },
    { id: 'shared', name: 'Shared kernel', kinds: ['shared-kernel'] },
    { id: 'external', name: 'External systems', kinds: [] },
  ];
  const FOUNDATION = { platform: true, shared: true };
  const KIND_COL = { platform: '#5b9cf0', feature: '#6cc0a0', 'shared-kernel': '#c39be8', integration: '#e8b45a', application: '#8fa3bf', peripheral: '#9aa3ad' };
  const ACTION_COL = { keep: '#6cc0a0', rename: '#9aa8ba', split: '#5b9cf0', 'move-parts': '#c39be8', dissolve: '#e8833a' };
  const ACTION_TXT = { keep: 'keep', rename: 'rename', split: 'split', 'move-parts': 'move parts', dissolve: 'dissolve' };
  const PALETTE = {
    dark: { bg: '#0f1215', band: ['#151a20', '#12161b'], bandLine: '#232a33', bandText: '#98a1ac', box: '#1a212b', ext: '#161a1f', text: '#e3e6ea', sub: '#98a1ac', edge: '#7d8896', bad: '#ff5d5d', fresh: '#5b9cf0', extEdge: '#5f6873', port: '#e3e6ea', title: '#e3e6ea' },
    light: { bg: '#ffffff', band: ['#f4f6f9', '#eaeef3'], bandLine: '#d5dbe3', bandText: '#4a5563', box: '#ffffff', ext: '#f1f3f5', text: '#1d232b', sub: '#5b6573', edge: '#6f7a88', bad: '#d92d2d', fresh: '#2f6fd0', extEdge: '#8a939e', port: '#1d232b', title: '#1d232b' },
  };
  const BOX_H = 50, PORT = 8, GUTTER = 170, MAX_W = 230, MIN_W = 128;
  const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const bandOfKind = (k) => (BANDS.find((b) => b.kinds.indexOf(k) >= 0) || BANDS[2]).id;
  const textW = (s, px) => Math.round(String(s).length * px * 0.58);
  const fit = (s, w, px) => { s = String(s); const n = Math.max(4, Math.floor((w - 20) / (px * 0.58))); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const boxW = (title, sub) => Math.max(MIN_W, Math.min(MAX_W, Math.max(textW(title, 12), textW(sub || '', 10.5)) + 30));

  /** The diagram of one side ('current' or 'reference') of the comparison model M (reference.js model). */
  function spec(M, side, D, opts) {
    opts = opts || {};
    const all = !!opts.all, wrapAt = opts.wrapAt || 999, maxRow = opts.perRow || 12, perModule = opts.perModule || 2, maxBad = opts.maxBad || 20;
    const nodes = [], edges = [];
    const tgtBand = (i) => bandOfKind(M.tgt[i].kind);
    const curBand = new Map();
    for (const c of M.curList) {
      const count = {};
      for (const i of c.targets) count[tgtBand(i)] = (count[tgtBand(i)] || 0) + 1;
      let best = 'feature', n = 0;
      for (const b of BANDS) if ((count[b.id] || 0) > n) { best = b.id; n = count[b.id]; }
      curBand.set(c.key, best);
    }
    if (side === 'reference') {
      for (const t of M.tgt) {
        const from = t.currents.map((k) => M.cur.get(k).name);
        nodes.push({
          id: 't' + t.i, ref: { t: 'tgt', i: t.i }, band: tgtBand(t.i), title: t.name, col: KIND_COL[t.kind] || '#98a1ac',
          sub: from.length ? 'from ' + from.slice(0, 2).join(', ') + (from.length > 2 ? ' +' + (from.length - 2) : '') : 'new module',
          area: from[0] || '~', fresh: !from.length,
          port: t.public_interface.length ? { label: t.public_interface.length + ' public interface' + (t.public_interface.length > 1 ? 's' : ''), items: t.public_interface } : null,
        });
      }
      // weight of an allowed dependency: the current imports between the modules both ends come from
      const imp = new Map(M.edges.map((e) => [e.from + '\u0000' + e.to, e.imports]));
      const weight = (e) => { let w = 0; for (const a of M.tgt[e.from].currents) for (const b of M.tgt[e.to].currents) w += imp.get(a + '\u0000' + b) || 0; return w; };
      const byFrom = new Map();
      for (const e of M.tEdges) {
        if (!all && FOUNDATION[tgtBand(e.to)]) continue;
        (byFrom.get(e.from) || byFrom.set(e.from, []).get(e.from)).push({ e, w: weight(e) });
      }
      for (const list of byFrom.values()) {
        list.sort((p, q) => q.w - p.w || p.e.to - q.e.to);
        // the strongest allowed ones (by current imports), plus one new one per module
        let fresh = 0;
        list.filter((x, k) => all || k < perModule || (x.e.fresh && fresh++ < 1)).forEach(({ e, w }) => edges.push({
          id: 'te' + e.from + '-' + e.to, from: 't' + e.from, to: 't' + e.to, cls: e.fresh ? 'fresh' : '', w, ref: { t: 'tedge', a: e.from, b: e.to },
          tip: M.tgt[e.from].name + ' → ' + M.tgt[e.to].name + (e.fresh ? ' (new: no current import between their modules)' : ' (' + w + ' current imports between their modules)'),
        }));
      }
    } else {
      // api packages of the current modules: files whose directory path has an "api" segment
      const api = new Map();
      if (D && M.keyOf) for (let f = 0; f < M.keyOf.length; f++) { const k = M.keyOf[f]; if (k && /(^|\/)api\//.test(D.files.path[f])) api.set(k, (api.get(k) || 0) + 1); }
      for (const c of M.curList) {
        nodes.push({
          id: 'c' + nodes.length, key: c.key, ref: { t: 'cur', k: c.key }, band: curBand.get(c.key), title: c.name, col: ACTION_COL[c.action] || '#9aa8ba',
          sub: c.files + ' files' + (c.action ? ' · ' + (ACTION_TXT[c.action] || c.action) + (c.action === 'split' ? ' into ' + c.targets.length : '') : ''),
          area: c.name, port: api.get(c.key) ? { label: 'api package, ' + api.get(c.key) + ' files', items: [] } : null,
        });
      }
      const id = new Map(nodes.map((n) => [n.key, n.id]));
      const pick = new Set();
      // the forbidden ones with the most imports (all of them with opts.all), then each module's strongest other dependencies
      M.edges.filter((e) => e.forbidden).slice(0, all ? Infinity : maxBad).forEach((e) => pick.add(e));
      // and every forbidden one between two modules a gap names
      for (const g of M.gaps) for (const e of M.edges) if (e.forbidden && g.curs.indexOf(e.from) >= 0 && g.curs.indexOf(e.to) >= 0) pick.add(e);
      const byFrom = new Map();
      for (const e of M.edges) { if (e.forbidden) continue; if (!all && FOUNDATION[curBand.get(e.to)]) continue; (byFrom.get(e.from) || byFrom.set(e.from, []).get(e.from)).push(e); }
      for (const list of byFrom.values()) list.slice(0, all ? list.length : perModule).forEach((e) => pick.add(e));
      for (const e of M.edges) if (pick.has(e) && id.has(e.from) && id.has(e.to)) {
        edges.push({ id: 'ce' + edges.length, from: id.get(e.from), to: id.get(e.to), cls: e.forbidden ? 'bad' : '', w: e.imports, ref: { t: 'edge', a: e.from, b: e.to },
          tip: M.cur.get(e.from).name + ' → ' + M.cur.get(e.to).name + ': ' + e.imports + ' imports' + (e.forbidden ? ' (forbidden by the reference)' : '') });
      }
    }
    // external systems: edges only from a few users, else the box says how many use it
    const byName = new Map(nodes.map((n) => [norm(n.title), n.id]));
    const tgtCur = (name) => { const t = M.tBy.get(norm(name)); return t ? t.currents : M.cur.has(norm(name)) ? [norm(name)] : []; };
    (M.R.externals || []).forEach((x, j) => {
      let users;
      if (side === 'reference') users = [...new Set(x.used_by.map((u) => byName.get(norm(u))).filter(Boolean))];
      else { const keys = new Set(x.used_by.flatMap(tgtCur)); users = nodes.filter((n) => keys.has(n.key)).map((n) => n.id); }
      const xid = 'x' + j;
      nodes.push({ id: xid, ref: { t: 'ext', j }, band: 'external', title: x.name, sub: x.kind + (users.length > 6 ? ' · used by ' + users.length : ''), area: x.kind, ext: true, col: '#7f8892', port: null });
      if (users.length <= 6) users.forEach((u) => edges.push({ id: 'xe' + j + '-' + u, from: u, to: xid, cls: 'ext', ref: { t: 'ext', j }, tip: x.name + ' (' + x.kind + ')' }));
    });
    // partitions: one per band row; a band wraps after perRow boxes (ordered by feature area, then name)
    const bands = [];
    let p = 0;
    for (const b of BANDS) {
      const inBand = nodes.filter((n) => n.band === b.id).sort((x, y) => x.area.localeCompare(y.area) || x.title.localeCompare(y.title));
      if (!inBand.length) continue;
      const rows = inBand.length > wrapAt ? Math.ceil(inBand.length / maxRow) : 1;
      const perRow = Math.ceil(inBand.length / rows);
      inBand.forEach((n, k) => { n.part = p + Math.floor(k / perRow); n.order = k; });
      bands.push({ id: b.id, name: b.name, count: inBand.length, parts: [p, p + rows - 1] });
      p += rows;
    }
    nodes.sort((x, y) => x.part - y.part || x.order - y.order);
    const title = side === 'reference' ? 'Reference architecture' : 'Current architecture';
    return { side, title, repo: M.R.repo || (D && D.repo && D.repo.name) || '', bands, nodes, edges, all };
  }

  function elkGraph(s) {
    const portOf = new Map();
    const children = s.nodes.map((n) => {
      const w = boxW(n.title, n.sub);
      const c = { id: n.id, width: w, height: BOX_H, layoutOptions: { 'elk.partitioning.partition': String(n.part), 'elk.portConstraints': 'FIXED_SIDE' } };
      if (n.port) { c.ports = [{ id: n.id + '.p', width: PORT, height: PORT, layoutOptions: { 'elk.port.side': 'NORTH' } }]; portOf.set(n.id, n.id + '.p'); }
      n.w = w;
      return c;
    });
    return {
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered', 'elk.direction': 'DOWN', 'elk.partitioning.activate': 'true', 'elk.edgeRouting': 'ORTHOGONAL',
        'elk.separateConnectedComponents': 'false', 'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
        'elk.layered.spacing.nodeNodeBetweenLayers': '64', 'elk.spacing.nodeNode': '22', 'elk.layered.spacing.edgeNodeBetweenLayers': '18',
        'elk.spacing.edgeEdge': '6', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        // bounded layer width: a band of many independent modules stacks into several rows instead of one very wide one
        'elk.layered.layering.strategy': 'MIN_WIDTH', 'elk.layered.layering.minWidth.upperBoundOnWidth': '4', 'elk.padding': '[top=20,left=20,bottom=20,right=20]',
      },
      children,
      edges: s.edges.map((e) => ({ id: e.id, sources: [e.from], targets: [portOf.get(e.to) || e.to] })),
    };
  }

  /** Runs ELK on the spec; resolves the laid-out ELK graph. */
  function layout(elk, s) { return elk.layout(elkGraph(s)); }

  function legendItems(s, P) {
    const items = [];
    if (s.side === 'reference') {
      for (const k of Object.keys(KIND_COL)) if (s.nodes.some((n) => !n.ext && n.col === KIND_COL[k])) items.push(['box', KIND_COL[k], k]);
      items.push(['dbox', P.sub, 'new module']);
      items.push(['line', P.edge, 'allowed dependency']);
      items.push(['dash', P.fresh, 'new dependency']);
    } else {
      for (const a of Object.keys(ACTION_COL)) if (s.nodes.some((n) => !n.ext && n.col === ACTION_COL[a])) items.push(['box', ACTION_COL[a], ACTION_TXT[a]]);
      items.push(['line', P.edge, 'dependency']);
      items.push(['line', P.bad, 'forbidden by the reference']);
    }
    items.push(['port', P.port, 'public interface']);
    items.push(['ext', '#7f8892', 'external system']);
    return items;
  }

  /** The diagram as a standalone SVG document (inline styles, so an exported file looks the same). */
  function svg(s, g, opts) {
    opts = opts || {};
    const P = PALETTE[opts.theme] || PALETTE.dark;
    const pos = new Map(g.children.map((c) => [c.id, c]));
    const top = 56;
    // the drawing's real extent: every box, port and edge point (ELK's own width can be smaller), and the legend row
    let maxX = g.width, maxY = g.height;
    for (const c of g.children) { maxX = Math.max(maxX, c.x + c.width); maxY = Math.max(maxY, c.y + c.height); }
    for (const e of g.edges || []) for (const sec of e.sections || []) for (const p of [sec.startPoint].concat(sec.bendPoints || [], [sec.endPoint])) { maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    const legendW = legendItems(s, P).reduce((w, it) => w + 24 + textW(it[2], 11.5) + 22, 40);
    const W = Math.ceil(Math.max(maxX + GUTTER + 24, legendW, 760)), legendH = 74;
    // bands: the vertical extent of their boxes, the boundary halfway between neighbouring bands
    const ext = s.bands.map((b) => {
      const ns = s.nodes.filter((n) => n.band === b.id).map((n) => pos.get(n.id));
      return { b, y0: Math.min(...ns.map((c) => c.y)) - 22, y1: Math.max(...ns.map((c) => c.y + c.height)) + 14 };
    });
    for (let k = 1; k < ext.length; k++) { const m = (ext[k - 1].y1 + ext[k].y0) / 2; ext[k - 1].y1 = m; ext[k].y0 = m; }
    if (ext.length) { ext[0].y0 = Math.min(ext[0].y0, 8); ext[ext.length - 1].y1 = Math.max(ext[ext.length - 1].y1, maxY + 8); }
    const H = Math.ceil(top + maxY + 12 + legendH + 16);
    const o = [];
    o.push('<svg xmlns="http://www.w3.org/2000/svg" class="adiag" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" font-family="Inter, \'IBM Plex Sans\', system-ui, -apple-system, Segoe UI, Roboto, sans-serif">');
    o.push('<defs>' + ['edge', 'bad', 'fresh', 'extEdge'].map((k) => '<marker id="ah-' + k + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="' + P[k] + '"/></marker>').join('') + '</defs>');
    o.push('<rect width="' + W + '" height="' + H + '" fill="' + P.bg + '"/>');
    o.push('<text x="20" y="30" font-size="18" font-weight="700" fill="' + P.title + '">' + esc((s.repo ? s.repo + ' · ' : '') + s.title) + '</text>');
    o.push('<text x="20" y="47" font-size="11.5" fill="' + P.sub + '">' + esc(s.nodes.filter((n) => !n.ext).length + ' modules in ' + s.bands.filter((b) => b.id !== 'external').length + ' layers · ' + s.edges.filter((e) => e.cls !== 'ext').length + (s.all ? ' dependencies' : ' key dependencies (into platform and shared kernel not drawn)')) + '</text>');
    o.push('<g transform="translate(0,' + top + ')">');
    ext.forEach((e, k) => {
      o.push('<rect class="aband" x="0" y="' + e.y0 + '" width="' + W + '" height="' + (e.y1 - e.y0) + '" fill="' + P.band[k % 2] + '" stroke="' + P.bandLine + '"/>');
      o.push('<text x="16" y="' + (e.y0 + 22) + '" font-size="12" font-weight="650" fill="' + P.bandText + '">' + esc(e.b.name) + '</text>');
      o.push('<text x="16" y="' + (e.y0 + 38) + '" font-size="11" fill="' + P.bandText + '" opacity="0.8">' + e.b.count + (e.b.id === 'external' ? ' system' : ' module') + (e.b.count === 1 ? '' : 's') + '</text>');
    });
    o.push('<g transform="translate(' + GUTTER + ',0)">');
    const spec = new Map(s.edges.map((e) => [e.id, e]));
    for (const e of g.edges || []) {
      const se = spec.get(e.id);
      const sec = e.sections && e.sections[0];
      if (!sec) continue;
      const pts = [sec.startPoint].concat(sec.bendPoints || [], [sec.endPoint]);
      const d = 'M' + pts.map((p) => Math.round(p.x * 10) / 10 + ' ' + Math.round(p.y * 10) / 10).join('L');
      const k = se.cls === 'bad' ? 'bad' : se.cls === 'fresh' ? 'fresh' : se.cls === 'ext' ? 'extEdge' : 'edge';
      const w = se.cls === 'bad' ? 1.4 + Math.min(2.6, Math.log10(1 + (se.w || 1))) : se.w ? 0.9 + Math.min(2, Math.log10(1 + se.w) * 0.8) : 1.1;
      o.push('<g class="aedge ' + (se.cls || '') + '" data-id="' + esc(e.id) + '" opacity="' + (se.cls === 'bad' ? 0.9 : 0.7) + '"><title>' + esc(se.tip || '') + '</title>'
        + '<path class="v" d="' + d + '" fill="none" stroke="' + P[k] + '" stroke-width="' + w.toFixed(2) + '"' + (se.cls === 'fresh' ? ' stroke-dasharray="6 4"' : se.cls === 'ext' ? ' stroke-dasharray="2 3"' : '') + ' marker-end="url(#ah-' + k + ')"/>'
        + '<path class="hit" d="' + d + '" fill="none" stroke="transparent" stroke-width="9"/></g>');
    }
    for (const n of s.nodes) {
      const c = pos.get(n.id);
      if (!c) continue;
      const x = c.x, y = c.y, w = c.width, h = c.height;
      o.push('<g class="anode" data-id="' + esc(n.id) + '"><title>' + esc(n.title + ' · ' + n.sub + (n.port && n.port.items.length ? '\nPublic interface:\n- ' + n.port.items.join('\n- ') : '')) + '</title>');
      if (n.ext) o.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="14" fill="' + P.ext + '" stroke="' + n.col + '" stroke-width="1.4" stroke-dasharray="5 3"/>');
      else {
        o.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="5" fill="' + P.box + '" stroke="' + n.col + '" stroke-width="1.5"' + (n.fresh ? ' stroke-dasharray="5 3"' : '') + '/>');
        o.push('<rect x="' + (x + 1) + '" y="' + (y + 1) + '" width="5" height="' + (h - 2) + '" rx="2" fill="' + n.col + '"/>');
      }
      o.push('<text x="' + (x + 14) + '" y="' + (y + 21) + '" font-size="12" font-weight="650" fill="' + P.text + '">' + esc(fit(n.title, w - 6, 12)) + '</text>');
      o.push('<text x="' + (x + 14) + '" y="' + (y + 37) + '" font-size="10.5" fill="' + P.sub + '">' + esc(fit(n.sub, w - 6, 10.5)) + '</text>');
      const port = c.ports && c.ports[0];
      if (port) {
        const px = x + port.x + PORT / 2, py = y + port.y + PORT / 2;
        o.push('<line x1="' + px + '" y1="' + y + '" x2="' + px + '" y2="' + (py - 4) + '" stroke="' + P.port + '" stroke-width="1.2"/><circle cx="' + px + '" cy="' + (py - 7) + '" r="4" fill="' + P.bg + '" stroke="' + P.port + '" stroke-width="1.4"/>');
      }
      o.push('</g>');
    }
    o.push('</g></g>');
    // legend
    const ly = top + maxY + 34;
    const items = legendItems(s, P);
    let lx = 20;
    o.push('<g class="alegend" font-size="11.5" fill="' + P.sub + '"><text x="20" y="' + ly + '" font-weight="650">Legend</text>');
    const iy = ly + 22;
    for (const [t, col, label] of items) {
      if (t === 'box' || t === 'dbox') o.push('<rect x="' + lx + '" y="' + (iy - 10) + '" width="18" height="13" rx="3" fill="' + P.box + '" stroke="' + col + '" stroke-width="1.5"' + (t === 'dbox' ? ' stroke-dasharray="4 2"' : '') + '/>');
      else if (t === 'ext') o.push('<rect x="' + lx + '" y="' + (iy - 10) + '" width="18" height="13" rx="6" fill="' + P.ext + '" stroke="' + col + '" stroke-dasharray="3 2"/>');
      else if (t === 'port') o.push('<line x1="' + (lx + 9) + '" y1="' + (iy + 3) + '" x2="' + (lx + 9) + '" y2="' + (iy - 3) + '" stroke="' + col + '"/><circle cx="' + (lx + 9) + '" cy="' + (iy - 6) + '" r="4" fill="' + P.bg + '" stroke="' + col + '" stroke-width="1.4"/>');
      else o.push('<line x1="' + lx + '" y1="' + (iy - 3) + '" x2="' + (lx + 18) + '" y2="' + (iy - 3) + '" stroke="' + col + '" stroke-width="2"' + (t === 'dash' ? ' stroke-dasharray="4 3"' : '') + '/>');
      o.push('<text x="' + (lx + 24) + '" y="' + iy + '">' + esc(label) + '</text>');
      lx += 24 + textW(label, 11.5) + 22;
    }
    o.push('</g></svg>');
    return o.join('');
  }

  root.DepgraphDiagram = { BANDS, spec, elkGraph, layout, svg };
})(typeof window !== 'undefined' ? window : globalThis);

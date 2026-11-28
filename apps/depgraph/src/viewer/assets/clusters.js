/* depgraph clustering cross-check: cluster colouring of the graph plus its panel. Plain browser JS, loaded before app.js.
 * window.DepgraphClusters.STYLE is appended to the cytoscape style by app.js (after the lens styles, so it wins).
 * window.DepgraphClusters.create(ctx) returns the controller app.js calls through a few hooks:
 *   toggle() / show(alg) / close()   cluster mode: the Clusters button and key C toggle it, Close and Escape end it
 *   on()               true while cluster mode is on (graph coloured by cluster)
 *   paint()            recolour the nodes by cluster after every render (no-op when off; never moves a node)
 *   legendHTML()       cluster colour legend while on, else null
 *   questionHTML()     one-line explanation under the breadcrumbs while on, else ''
 *   defaultPanel()     true when it drew the "nothing selected" panel (the clusters panel while on)
 *   summaryHTML(), groupHTML(gi), fileHTML(f)   sections for the summary, group and file panels
 *   act(name, el)      true when the panel click action is one of ours
 * Every number comes from D.clustering (src/clustering/index.ts); the viewer's test and edge filters do not change it. */
(function () {
  'use strict';

  const NAMES = { louvain: 'Louvain', leiden: 'Leiden' };
  const SHOWN = 30;
  // Categorical palette for the largest clusters (cluster #1 gets the first colour); smaller clusters share OTHER.
  const PALETTE = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#8cd17d', '#d4a6c8', '#499894'];
  const OTHER = '#5d6672';
  const MUTED = '#2b3139';
  const SLICES = PALETTE.length + 1;
  const colourOf = (c) => (c >= 1 && c <= PALETTE.length ? PALETTE[c - 1] : OTHER);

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
    const { D, G, UN, esc, fmt, short, fBase, fDir, fCode, fGroup, S, setPanel, shortDir, cy } = ctx;
    const C = D.clustering;
    const algs = C.algorithms.filter((a) => a.status === 'ok');
    const byId = new Map(G.map((g) => [g.id, g.idx]));
    const groupIdx = (id) => (byId.has(id) ? byId.get(id) : UN);
    let current = algs.length ? algs[0].algorithm : null;
    let active = false;
    let focusCluster = null; // cluster highlighted on the graph, or null
    const alg = (name) => C.algorithms.find((a) => a.algorithm === name);

    // files per reference cluster, largest first
    const members = new Map();
    for (const a of algs) {
      const m = new Map();
      a.membership.forEach((c, f) => { if (c) (m.get(c) || m.set(c, []).get(c)).push(f); });
      for (const fs of m.values()) fs.sort((x, y) => fCode[y] - fCode[x] || x - y);
      members.set(a.algorithm, m);
    }

    const f2 = (x) => (x == null ? '-' : x.toFixed(2));
    const pct = (x) => Math.round(100 * x) + '%';
    const range = (s) => (!s ? '-' : s.min === s.max ? f2(s.mean) : `${f2(s.mean)} <span class="rng" title="range over seeds">${f2(s.min)}–${f2(s.max)}</span>`);
    const groupName = (id) => esc(G[groupIdx(id)].name);
    const sw = (c) => `<span class="clsw" style="background:${colourOf(c)}"></span>`;
    const groupChip = (id, extra) => `<span class="chip" data-act="group" data-g="${groupIdx(id)}">${groupName(id)}${extra ? ' ' + extra : ''}</span>`;
    const clusterChip = (a, c, extra) => `<span class="chip cl" data-act="cl-cluster" data-a="${a}" data-c="${c}">${a === current ? sw(c) : ''}#${c}${extra ? ' ' + extra : ''}</span>`;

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

    function paintNode(n, a) {
      const files = filesOfNode(n);
      if (!files) { if (n.hasClass('others')) n.addClass('clnone'); return; }
      const counts = new Array(SLICES).fill(0);
      let total = 0, hit = 0;
      for (const f of files) {
        const c = a.membership[f];
        if (!c) continue;
        total++;
        counts[c <= PALETTE.length ? c - 1 : SLICES - 1]++;
        if (c === focusCluster) hit++;
      }
      if (!total) { n.addClass('clnone'); if (focusCluster != null) n.addClass('clfade'); return; }
      n.addClass('clp');
      if (focusCluster == null) {
        setSlices(n, percents(counts, total), [...PALETTE, OTHER]);
        return;
      }
      const sizes = percents([hit, total - hit], total);
      setSlices(n, sizes, [colourOf(focusCluster), MUTED]);
      n.addClass(hit ? 'clhit' : 'clfade');
    }

    function paint() {
      cy.batch(() => {
        cy.nodes().removeClass('clp clnone clfade clhit');
        if (!active) return;
        const a = alg(current);
        if (!a || a.status !== 'ok') return;
        cy.nodes().forEach((n) => paintNode(n, a));
      });
      ctx.labels();
    }

    function refresh() { paint(); ctx.renderCrumbs(); syncButton(); }

    function syncButton() {
      const b = document.getElementById('clustersBtn');
      if (!b) return;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    }

    function legendHTML() {
      if (!active) return null;
      const a = alg(current);
      if (!a || a.status !== 'ok') return null;
      const named = a.composition.slice(0, PALETTE.length).map((c) => `<span class="li">${sw(c.cluster)}#${c.cluster} <small>${fmt(c.size)}</small></span>`).join('');
      const rest = a.composition.length - Math.min(PALETTE.length, a.composition.length);
      const focusNote = focusCluster != null ? `<span class="li"><span class="clsw" style="background:${MUTED}"></span>other clusters (cluster #${focusCluster} highlighted)</span>` : '';
      return `<span class="li"><b>${NAMES[a.algorithm]} clusters</b> (files per cluster)</span>${named}${rest ? `<span class="li">${sw(0)}${rest} smaller clusters</span>` : ''}
        <span class="li"><span class="clsw none"></span>no dependencies (not clustered)</span>${focusNote}
        <span class="li note">A node's pie shows which clusters its files fall into. Close the panel or press C to return to the lens colours.</span>`;
    }

    function questionHTML() {
      if (!active) return '';
      return `<div class="lensq"><span class="k">Clusters</span>Do the feature groups match how the code depends on itself?${focusCluster != null ? ` · highlighting <b>cluster #${focusCluster}</b>` : ''}</div>`;
    }

    // ------------------------------------------------------------ panels
    const EXPLAINER = 'A cluster is a set of files that depend on each other much more than on the rest of the code. '
      + 'The algorithms find clusters from the dependencies alone; they never see folder names or the feature groups. '
      + 'On the graph every node is a pie of the clusters its files fall into, one colour per cluster. '
      + 'A group drawn in one colour is a unit of its own in the code as well. '
      + 'A group with several colours is split: its files belong more closely to other code than to each other, so that feature does not stand alone. '
      + 'Different seeds give somewhat different clusters, so treat this as a cross-check, not as a score.';

    function compareTable() {
      const rows = [`<tr><td>Feature groups</td><td>${fmt(C.groups.count)}</td><td>${f2(C.groups.modularity)}</td><td>-</td><td>-</td><td>-</td></tr>`];
      for (const a of C.algorithms) {
        if (a.status !== 'ok') { rows.push(`<tr><td>${NAMES[a.algorithm]}</td><td colspan="5" class="l">${esc(a.status)}: ${esc(a.reason)}</td></tr>`); continue; }
        rows.push(`<tr class="click${a.algorithm === current ? ' on' : ''}" data-act="cl-alg" data-a="${a.algorithm}"><td>${NAMES[a.algorithm]}</td><td>${fmt(a.clusters)}</td><td>${f2(a.modularity)}</td><td>${range(a.vsGroups.nmi)}</td><td>${range(a.vsGroups.ari)}</td><td>${range(a.stability && a.stability.ari)}</td></tr>`);
      }
      return `<table class="t cltab"><thead><tr><th>Grouping</th><th>Groups</th><th>Modularity</th><th>NMI vs groups</th><th>ARI vs groups</th><th>Seed-to-seed ARI</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
    }

    function show(name) {
      if (name && alg(name)) current = name;
      active = true; focusCluster = null;
      refresh();
      S.edgePanel = null; S.redraw = () => drawPanel();
      drawPanel();
    }

    function drawPanel() {
      const a = current && alg(current);
      const seeds = C.scope.seeds;
      const tabs = algs.length > 1 ? `<div class="seg clseg">${algs.map((x) => `<button type="button" data-act="cl-alg" data-a="${x.algorithm}" class="${x.algorithm === current ? 'on' : ''}">${NAMES[x.algorithm]}</button>`).join('')}</div>` : '';
      let body = '<div class="note">No algorithm produced a grouping.</div>';
      if (a && a.status === 'ok') {
        const clusters = a.composition.slice(0, SHOWN).map((c) => `<div class="it" data-act="cl-cluster" data-a="${a.algorithm}" data-c="${c.cluster}">
            <span class="n">${sw(c.cluster)}#${c.cluster}</span><span class="c">${fmt(c.size)} files · ${pct(c.purity)} one group</span>
            <span class="minis">${c.groups.slice(0, 4).map(([g, n]) => `<span class="mini">${groupName(g)} ${fmt(n)}</span>`).join('')}${c.groups.length > 4 ? `<span class="mini more">+${c.groups.length - 4} more</span>` : ''}</span>
            <span class="bar"><i style="width:${100 * c.purity}%;background:${colourOf(c.cluster)}"></i></span></div>`).join('');
        const groups = a.groups.slice(0, SHOWN).map((g) => `<div class="it" data-act="group" data-g="${groupIdx(g.group)}">
            <span class="n">${groupName(g.group)}</span><span class="c">${fmt(g.size)} files · ${g.clusters.length} cluster${g.clusters.length === 1 ? '' : 's'} · ${pct(g.clusters[0][2])} in largest</span>
            <span class="minis">${g.clusters.slice(0, 5).map(([c, n]) => `<span class="mini">${sw(c)}#${c} ${fmt(n)}</span>`).join('')}${g.clusters.length > 5 ? `<span class="mini more">+${g.clusters.length - 5} more</span>` : ''}</span>
            <span class="stack">${g.clusters.map(([c, , s]) => `<i style="width:${100 * s}%;background:${colourOf(c)}"></i>`).join('')}</span></div>`).join('');
        body = `
          <h2>${NAMES[a.algorithm]} clusters <span>largest first; click one to highlight it on the graph</span></h2>
          <div class="list">${clusters}${a.composition.length > SHOWN ? `<div class="more">+${fmt(a.composition.length - SHOWN)} smaller clusters</div>` : ''}</div>
          <h2>How each group is split <span>colours = clusters of its files; click to select the group</span></h2>
          <div class="list">${groups}${a.groups.length > SHOWN ? `<div class="more">+${fmt(a.groups.length - SHOWN)} smaller groups</div>` : ''}</div>
          <h2>Runs <span>one per seed; the reference run is drawn</span></h2>
          <table class="t"><thead><tr><th>Seed</th><th>Clusters</th><th>Modularity</th><th>NMI</th><th>ARI</th></tr></thead><tbody>
            ${a.runs.map((r) => `<tr${r.seed === a.referenceSeed ? ' class="on"' : ''}><td>${r.seed}${r.seed === a.referenceSeed ? ' (reference)' : ''}</td><td>${fmt(r.clusters)}</td><td>${f2(r.modularity)}</td><td>${f2(r.nmi)}</td><td>${f2(r.ari)}</td></tr>`).join('')}
          </tbody></table>
          <div class="note">Library: <code>${esc(a.library)}</code>, modularity objective, resolution 1.</div>`;
      }
      setPanel(`
        <div class="head"><div><h1>Clusters</h1><div class="sub">feature groups vs ${algs.map((x) => NAMES[x.algorithm]).join(' and ')} clusters, ${seeds.length} seed${seeds.length === 1 ? '' : 's'} each</div></div></div>
        <div class="actions"><button class="btn" data-act="cl-close" title="Back to the lens colours (C or Escape)">Close clusters</button></div>
        <p class="clexplain">${esc(EXPLAINER)}</p>
        ${tabs}
        ${compareTable()}
        <div class="note">NMI and ARI: 1 = same grouping as the feature groups, about 0 = unrelated; mean over seeds, then the range. Seed-to-seed ARI: how much the clusters change between seeds (1 = not at all). Modularity: how much more files depend on files of their own group than chance predicts. ${fmt(C.graph.nodes)} ${C.scope.tests ? '' : 'production '}files with dependencies are clustered (all edge kinds); ${fmt(C.graph.unconnected)} files without any are not. The test and edge filters above do not change these numbers.</div>
        ${body}`);
    }

    function showCluster(name, c) {
      const a = alg(name);
      const entry = a && a.composition.find((x) => x.cluster === c);
      if (!entry) return;
      current = name;
      active = true; focusCluster = c;
      refresh();
      S.edgePanel = null; S.redraw = () => showCluster(name, c);
      const files = members.get(name).get(c) || [];
      const loc = files.reduce((s, f) => s + fCode[f], 0);
      setPanel(`
        <div class="head"><span class="clsw big" style="background:${colourOf(c)}"></span><div><h1>${NAMES[name]} cluster #${c}</h1><div class="sub">highlighted on the graph · ${fmt(a.clusters)} clusters in all</div></div></div>
        <div class="actions"><button class="btn" data-act="cl-open" data-a="${name}">← All clusters</button><button class="btn" data-act="cl-close">Close clusters</button></div>
        <div class="stats">
          <div><div class="v">${fmt(entry.size)}</div><div class="k">files</div></div>
          <div><div class="v">${short(loc)}</div><div class="k">lines of code</div></div>
          <div><div class="v">${pct(entry.purity)}</div><div class="k">in its largest group</div></div>
        </div>
        <div class="note">On the graph, the coloured part of each node is its share of files in this cluster; nodes without any are faded.</div>
        <h2>Feature groups in this cluster <span>files</span></h2>
        <div class="list">${entry.groups.map(([g, n, s]) => `<div class="it" data-act="group" data-g="${groupIdx(g)}"><span class="n">${groupName(g)}</span><span class="c">${fmt(n)} · ${pct(s)}</span><span class="bar"><i style="width:${100 * s}%;background:${colourOf(c)}"></i></span></div>`).join('')}</div>
        <h2>Files <span>${fmt(files.length)}, largest first</span></h2>
        <div class="list">${files.slice(0, 40).map((f) => `<div class="it" data-act="file" data-f="${f}"><span class="n mono">${esc(fBase[f])} <span style="color:var(--faint)">${esc(shortDir(fDir[f], 36))}</span></span><span class="c">${esc(G[fGroup[f]].name)} · ${fmt(fCode[f])}</span></div>`).join('')}${files.length > 40 ? `<div class="more">+${fmt(files.length - 40)} more</div>` : ''}</div>`);
    }

    function close() {
      if (!active) return false;
      active = false; focusCluster = null;
      refresh();
      ctx.showDefaultPanel();
      return true;
    }
    function toggle() { if (active) close(); else { ctx.selectNone(); show(); } }
    function defaultPanel() {
      if (!active) return false;
      if (focusCluster != null) showCluster(current, focusCluster); else { S.edgePanel = null; S.redraw = () => drawPanel(); drawPanel(); }
      return true;
    }

    function summaryHTML() {
      const parts = algs.map((a) => `${NAMES[a.algorithm]}: ${fmt(a.clusters)} clusters, NMI ${f2(a.vsGroups.nmi.mean)}, seed-to-seed ARI ${f2(a.stability ? a.stability.ari.mean : null)}`);
      return `<h2>Clusters <span>${fmt(C.groups.count)} groups, modularity ${f2(C.groups.modularity)}</span></h2>
        <div class="note">${parts.length ? esc(parts.join(' · ')) : 'No algorithm produced a grouping.'}</div>
        <div class="actions"><button class="btn" data-act="cl-open">Colour the graph by cluster</button></div>`;
    }

    function groupHTML(gi) {
      if (!algs.length || gi === UN) return '';
      const id = G[gi].id;
      const rows = algs.map((a) => {
        const g = a.groups.find((x) => x.group === id);
        if (!g) return '';
        const [c, n, s] = g.clusters[0];
        const mates = a.composition.find((x) => x.cluster === c).groups.filter(([o]) => o !== id && o !== '(unassigned)').slice(0, 3);
        const stack = a.algorithm === current ? `<span class="stack wide">${g.clusters.map(([cc, , ss]) => `<i style="width:${100 * ss}%;background:${colourOf(cc)}" title="#${cc}: ${pct(ss)}"></i>`).join('')}</span>` : '';
        return `<div class="clrow"><b>${NAMES[a.algorithm]}</b> ${g.clusters.length === 1 ? `keeps all ${fmt(g.size)} clustered files of this group in one cluster,` : `splits the ${fmt(g.size)} clustered files of this group over ${g.clusters.length} clusters; ${pct(s)} (${fmt(n)}) are in`} ${clusterChip(a.algorithm, c)}${mates.length ? `, together with files of ${mates.map(([o, k]) => groupChip(o, fmt(k))).join(' ')}` : ''}.${stack}</div>`;
      }).join('');
      return rows ? `<h2>Clusters <span>${active ? 'the node’s pie on the graph shows the same split' : ''}</span></h2>${rows}<div class="actions">${active ? '<button class="btn" data-act="cl-open">← All clusters</button>' : '<button class="btn" data-act="cl-open">Colour the graph by cluster</button>'}</div>` : '';
    }

    function fileHTML(f) {
      const chips = algs.filter((a) => a.membership[f]).map((a) => `${NAMES[a.algorithm]} ${clusterChip(a.algorithm, a.membership[f])}`);
      if (!chips.length) return algs.length ? '<div class="clrow">Clusters: none (the file has no dependencies in the clustered graph)</div>' : '';
      return `<div class="clrow">Clusters: ${chips.join(' · ')}</div>`;
    }

    function act(name, el) {
      if (name === 'cl-open' || name === 'cl-alg') { ctx.selectNone(); show(el.dataset.a); return true; }
      if (name === 'cl-cluster') { ctx.selectNone(); showCluster(el.dataset.a, +el.dataset.c); return true; }
      if (name === 'cl-close') { close(); return true; }
      return false;
    }

    return { show, close, toggle, on: () => active, paint, legendHTML, questionHTML, defaultPanel, summaryHTML, groupHTML, fileHTML, act };
  }

  window.DepgraphClusters = { create, STYLE, PALETTE };
})();

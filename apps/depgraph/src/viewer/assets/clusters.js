/* depgraph clustering cross-check panel. Plain browser JS, loaded before app.js.
 * window.DepgraphClusters.create(ctx) returns the controller app.js calls through a few hooks:
 *   show()             draw the clustering panel (also opened with the "Clusters" toolbar button or key C)
 *   summaryHTML()      section for the repository summary panel
 *   groupHTML(gi)      section for a feature group panel
 *   fileHTML(f)        section for a file panel
 *   act(name, el)      true when the panel click action is one of ours
 * Every number comes from D.clustering (src/clustering/index.ts); nothing is recomputed here, and the viewer's
 * test and edge-kind filters do not change it. */
(function () {
  'use strict';

  const NAMES = { louvain: 'Louvain', leiden: 'Leiden' };
  const SHOWN = 30;

  function create(ctx) {
    const { D, G, UN, esc, fmt, short, fBase, fDir, fCode, fGroup, S, setPanel, shortDir } = ctx;
    const C = D.clustering;
    const algs = C.algorithms.filter((a) => a.status === 'ok');
    const byId = new Map(G.map((g) => [g.id, g.idx]));
    const groupIdx = (id) => (byId.has(id) ? byId.get(id) : UN);
    let current = algs.length ? algs[0].algorithm : null;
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
    const groupChip = (id, extra) => `<span class="chip" data-act="group" data-g="${groupIdx(id)}">${groupName(id)}${extra ? ' ' + extra : ''}</span>`;
    const clusterChip = (a, c, extra) => `<span class="chip cl" data-act="cl-cluster" data-a="${a}" data-c="${c}">#${c}${extra ? ' ' + extra : ''}</span>`;
    const CAVEAT = 'Community detection groups files by their dependencies alone, without directory names or feature groups. '
      + 'Its answer changes between seeds, so read it as a cross-check of the feature groups (which groups do not stand alone), not as a score.';

    function compareTable() {
      const rows = [`<tr><td>Feature groups</td><td>${fmt(C.groups.count)}</td><td>${f2(C.groups.modularity)}</td><td>-</td><td>-</td><td>-</td></tr>`];
      for (const a of C.algorithms) {
        if (a.status !== 'ok') { rows.push(`<tr><td>${NAMES[a.algorithm]}</td><td colspan="5" class="l">${esc(a.status)}: ${esc(a.reason)}</td></tr>`); continue; }
        rows.push(`<tr class="click${a.algorithm === current ? ' on' : ''}" data-act="cl-alg" data-a="${a.algorithm}"><td>${NAMES[a.algorithm]}</td><td>${fmt(a.clusters)}</td><td>${f2(a.modularity)}</td><td>${range(a.vsGroups.nmi)}</td><td>${range(a.vsGroups.ari)}</td><td>${range(a.stability && a.stability.ari)}</td></tr>`);
      }
      return `<table class="t cltab"><thead><tr><th>Grouping</th><th>Groups</th><th>Modularity</th><th>NMI vs groups</th><th>ARI vs groups</th><th>Seed-to-seed ARI</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
    }

    function show(name) {
      if (name) current = name;
      S.edgePanel = null; S.redraw = () => show();
      const a = current && alg(current);
      const seeds = C.scope.seeds;
      const tabs = algs.length > 1 ? `<div class="seg clseg">${algs.map((x) => `<button type="button" data-act="cl-alg" data-a="${x.algorithm}" class="${x.algorithm === current ? 'on' : ''}">${NAMES[x.algorithm]}</button>`).join('')}</div>` : '';
      let body = '<div class="note">No algorithm produced a grouping.</div>';
      if (a) {
        const clusters = a.composition.slice(0, SHOWN).map((c) => `<div class="it" data-act="cl-cluster" data-a="${a.algorithm}" data-c="${c.cluster}">
            <span class="n">#${c.cluster}</span><span class="c">${fmt(c.size)} files · ${pct(c.purity)} one group</span>
            <span class="minis">${c.groups.slice(0, 4).map(([g, n]) => `<span class="mini">${groupName(g)} ${fmt(n)}</span>`).join('')}${c.groups.length > 4 ? `<span class="mini more">+${c.groups.length - 4} more</span>` : ''}</span>
            <span class="bar"><i style="width:${100 * c.purity}%"></i></span></div>`).join('');
        const groups = a.groups.slice(0, SHOWN).map((g) => `<div class="it" data-act="group" data-g="${groupIdx(g.group)}">
            <span class="n">${groupName(g.group)}</span><span class="c">${fmt(g.size)} files · ${g.clusters.length} cluster${g.clusters.length === 1 ? '' : 's'} · ${pct(g.clusters[0][2])} in largest</span>
            <span class="minis">${g.clusters.slice(0, 5).map(([c, n]) => `<span class="mini">#${c} ${fmt(n)}</span>`).join('')}${g.clusters.length > 5 ? `<span class="mini more">+${g.clusters.length - 5} more</span>` : ''}</span>
            <span class="bar"><i style="width:${100 * g.clusters[0][2]}%"></i></span></div>`).join('');
        body = `
          <h2>${NAMES[a.algorithm]} clusters <span>reference seed ${a.referenceSeed}, by size; bar = share of the largest group</span></h2>
          <div class="list">${clusters}${a.composition.length > SHOWN ? `<div class="more">+${fmt(a.composition.length - SHOWN)} smaller clusters</div>` : ''}</div>
          <h2>How each group is split <span>bar = share in its largest cluster</span></h2>
          <div class="list">${groups}${a.groups.length > SHOWN ? `<div class="more">+${fmt(a.groups.length - SHOWN)} smaller groups</div>` : ''}</div>
          <h2>Runs <span>one per seed</span></h2>
          <table class="t"><thead><tr><th>Seed</th><th>Clusters</th><th>Modularity</th><th>NMI</th><th>ARI</th></tr></thead><tbody>
            ${a.runs.map((r) => `<tr${r.seed === a.referenceSeed ? ' class="on"' : ''}><td>${r.seed}${r.seed === a.referenceSeed ? ' (reference)' : ''}</td><td>${fmt(r.clusters)}</td><td>${f2(r.modularity)}</td><td>${f2(r.nmi)}</td><td>${f2(r.ari)}</td></tr>`).join('')}
          </tbody></table>
          <div class="note">Library: <code>${esc(a.library)}</code>, modularity objective, resolution 1.</div>`;
      }
      setPanel(`
        <div class="head"><div><h1>Clustering cross-check</h1><div class="sub">feature groups vs Louvain and Leiden, ${seeds.length} seed${seeds.length === 1 ? '' : 's'} each</div></div></div>
        <div class="note">${esc(CAVEAT)}</div>
        ${compareTable()}
        <div class="note">NMI and ARI: 1 = same grouping, about 0 = unrelated; mean over seeds, then the range. Modularity: how much more files depend on files of their own group than chance predicts. The graph has ${fmt(C.graph.nodes)} ${C.scope.tests ? '' : 'production '}files with dependencies (${fmt(C.graph.edges)} file pairs, all edge kinds); ${fmt(C.graph.unconnected)} files without any are left out. Unassigned files take part in the clustering but not in NMI and ARI, and count as one group each for the groups' modularity. The test and edge filters above do not apply here.</div>
        ${tabs}
        ${body}`);
    }

    function showCluster(name, c) {
      const a = alg(name);
      const entry = a && a.composition.find((x) => x.cluster === c);
      if (!entry) return;
      S.edgePanel = null; S.redraw = () => showCluster(name, c);
      const files = members.get(name).get(c) || [];
      const loc = files.reduce((s, f) => s + fCode[f], 0);
      setPanel(`
        <div class="head"><div><h1>${NAMES[name]} cluster #${c}</h1><div class="sub">reference seed ${a.referenceSeed} · ${fmt(a.clusters)} clusters in all</div></div></div>
        <div class="actions"><button class="btn" data-act="cl-open" data-a="${name}">← All clusters</button></div>
        <div class="stats">
          <div><div class="v">${fmt(entry.size)}</div><div class="k">files</div></div>
          <div><div class="v">${short(loc)}</div><div class="k">lines of code</div></div>
          <div><div class="v">${pct(entry.purity)}</div><div class="k">in its largest group</div></div>
        </div>
        <h2>Feature groups in this cluster <span>files</span></h2>
        <div class="list">${entry.groups.map(([g, n, s]) => `<div class="it" data-act="group" data-g="${groupIdx(g)}"><span class="n">${groupName(g)}</span><span class="c">${fmt(n)} · ${pct(s)}</span><span class="bar"><i style="width:${100 * s}%"></i></span></div>`).join('')}</div>
        <h2>Files <span>${fmt(files.length)}, largest first</span></h2>
        <div class="list">${files.slice(0, 40).map((f) => `<div class="it" data-act="file" data-f="${f}"><span class="n mono">${esc(fBase[f])} <span style="color:var(--faint)">${esc(shortDir(fDir[f], 36))}</span></span><span class="c">${esc(G[fGroup[f]].name)} · ${fmt(fCode[f])}</span></div>`).join('')}${files.length > 40 ? `<div class="more">+${fmt(files.length - 40)} more</div>` : ''}</div>`);
    }

    function summaryHTML() {
      const parts = algs.map((a) => `${NAMES[a.algorithm]}: ${fmt(a.clusters)} clusters, NMI ${f2(a.vsGroups.nmi.mean)}, seed-to-seed ARI ${f2(a.stability ? a.stability.ari.mean : null)}`);
      return `<h2>Clustering cross-check <span>${fmt(C.groups.count)} groups, modularity ${f2(C.groups.modularity)}</span></h2>
        <div class="note">${parts.length ? esc(parts.join(' · ')) : 'No algorithm produced a grouping.'}</div>
        <div class="actions"><button class="btn" data-act="cl-open">Compare groups with clusters</button></div>`;
    }

    function groupHTML(gi) {
      if (!algs.length || gi === UN) return '';
      const id = G[gi].id;
      const rows = algs.map((a) => {
        const g = a.groups.find((x) => x.group === id);
        if (!g) return '';
        const [c, n, s] = g.clusters[0];
        const mates = a.composition.find((x) => x.cluster === c).groups.filter(([o]) => o !== id).slice(0, 3);
        return `<div class="clrow"><b>${NAMES[a.algorithm]}</b> ${g.clusters.length === 1 ? 'keeps all its clustered files in' : `splits its ${fmt(g.size)} clustered files over ${g.clusters.length} clusters; ${pct(s)} (${fmt(n)}) are in`} ${clusterChip(a.algorithm, c)}${mates.length ? `, together with ${mates.map(([o, k]) => groupChip(o, fmt(k))).join(' ')}` : ' and nothing else'}.</div>`;
      }).join('');
      return rows ? `<h2>Clustering cross-check</h2>${rows}<div class="actions"><button class="btn" data-act="cl-open">All clusters</button></div>` : '';
    }

    function fileHTML(f) {
      const chips = algs.filter((a) => a.membership[f]).map((a) => `${NAMES[a.algorithm]} ${clusterChip(a.algorithm, a.membership[f])}`);
      if (!chips.length) return '';
      return `<div class="clrow">Clusters: ${chips.join(' · ')}</div>`;
    }

    function act(name, el) {
      if (name === 'cl-open') { show(el.dataset.a); return true; }
      if (name === 'cl-alg') { show(el.dataset.a); return true; }
      if (name === 'cl-cluster') { showCluster(el.dataset.a, +el.dataset.c); return true; }
      return false;
    }

    return { show, summaryHTML, groupHTML, fileHTML, act };
  }

  window.DepgraphClusters = { create };
})();

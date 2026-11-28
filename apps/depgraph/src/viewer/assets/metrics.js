/* depgraph Full report page (key M): the Fix-first list, then every layer 1 metric and the grouping drift in sortable,
 * filterable tables. Plain browser JS, loaded after arch.js and clusters.js and before app.js.
 * It presents the `arch` block of the viewer data (src/arch/, src/drift/) and computes only sums and counts over it.
 * window.DepgraphMetrics.create(ctx) returns { open(tab), close(), toggle(), isOpen(), hashParams(p) } or null without an
 * `arch` block. The page covers the graph; every row links back to the graph (closing the page and selecting the node)
 * and to the code (hosted source or the local file). Its state is kept in the URL hash (page, mt = tab, mg = grouping,
 * ma = algorithm) next to the lens state. */
(function () {
  'use strict';

  const TABS = [
    { id: 'problems', name: 'Fix first' },
    { id: 'summary', name: 'Repository' },
    { id: 'groups', name: 'Modules' },
    { id: 'files', name: 'Files' },
    { id: 'clusters', name: 'Clusters (advanced)' },
  ];
  const KIND = { hotspot: 'Hotspot', boundary: 'Rule', cycle: 'Cycle', coupling: 'Coupling', drift: 'Drift', agent: 'Agent' };
  const DRIFT = { misplaced: 'misplaced file', split: 'split module', fused: 'fused cluster' };

  function create(ctx) {
    const { D, esc, fmt, fPath, fBase, fDir, fCode, fGroup, fTest, G, UN } = ctx;
    const A = D.arch;
    if (!A) return null;
    const F = A.files;
    const DR = A.drift;
    const NF = fPath.length;
    const page = document.getElementById('metricsPage');
    const H = new URLSearchParams(location.hash.replace(/^#/, ''));
    const groupings = DR ? DR.groupings : [];
    // The Modules and Files tables count like the Map: by its modules (the feature groups) when the drift has them.
    // A second grouping (the developers' modules) is offered only when it is not the same by construction.
    const sameGroupings = (a, b) => !!(D.clustering && D.clustering.pairs.some((p) => p.byConstruction && ((p.a === a && p.b === b) || (p.a === b && p.b === a))));
    const defGrouping = groupings.some((g) => g.id === 'features') ? 'features' : DR ? DR.primary : 'features';
    const pickGrouping = groupings.length > 2 || (groupings.length === 2 && !sameGroupings(groupings[0].id, groupings[1].id));
    const st = {
      open: false,
      tab: TABS.some((t) => t.id === H.get('mt')) ? H.get('mt') : 'problems',
      grouping: pickGrouping && groupings.some((g) => g.id === H.get('mg')) ? H.get('mg') : defGrouping,
      alg: null,
      sort: { groups: ['fixscore', -1], files: ['fix', -1], clusters: ['size', -1] },
      q: { groups: '', files: '', clusters: '' },
      limit: { files: 100, problems: 30 },
      kinds: Object.keys(KIND),
      onlyDrift: false,
      // "More columns": the Modules and Files tables show a short default set until it is on
      more: { groups: H.get('mc') === '1', files: H.get('mc') === '1' },
    };
    const algs = DR && DR.groupings.length ? DR.groupings[0].clusters.map((c) => c.algorithm) : [];
    const refAlg = DR && DR.reference && algs.indexOf(DR.reference) >= 0 ? DR.reference : algs[0] || null;
    st.alg = algs.indexOf(H.get('ma')) >= 0 ? H.get('ma') : refAlg;

    // ------------------------------------------------------------ helpers
    const r2 = (x) => (x == null || x < 0 ? '–' : (Math.round(x * 100) / 100).toFixed(2));
    const pct = (x) => (x == null || x < 0 ? '–' : Math.round(x * 100) + '%');
    const num = (x) => (x == null ? '–' : fmt(x));
    // Code links: the hosted source pinned to the analysed commit first (GitHub), the local checkout in VS Code second.
    // Line 1 is no evidence (hotspot and coupling items point at a whole file), so it reads "open file".
    const webHref = (f, line) => (A.sourceBase ? A.sourceBase + fPath[f].split('/').map(encodeURIComponent).join('/') + (line > 1 ? '#L' + line : '') : null);
    const vsHref = (f, line) => (D.repo && D.repo.root ? 'vscode://file' + encodeURI(D.repo.root.replace(/\/$/, '') + '/' + fPath[f]) + ':' + (line || 1) : null);
    const href = (f, line) => webHref(f, line) || vsHref(f, line);
    const where = (f, line) => esc(fPath[f]) + (line > 1 ? ':' + line : '');
    const codeLink = (f, line, text) => {
      const u = href(f, line);
      if (!u) return '';
      return `<a class="mcode" href="${esc(u)}" target="_blank" rel="noopener" title="Open ${where(f, line)} ${webHref(f, line) ? 'on GitHub at the analysed commit' : 'in VS Code'}">${text || (line > 1 ? 'L' + line : 'open file')}</a>`;
    };
    const graphFile = (f, max) => `<a class="mgo path" data-mact="file" data-f="${f}" title="Show ${esc(fPath[f])} on the graph"><span class="dir">${esc(ctx.shortDir(fDir[f], max || 34))}</span><b>${esc(fBase[f])}</b></a>`;
    // Evidence in the landing card's format: "File.java:55 → Target.java". The first name opens the code at the line
    // (the card's one open-file link); the target is plain text. A change-coupling pair reads "A.java ↔ B.java".
    const evidenceHTML = (it) => {
      const v = it.at[0];
      if (!v) return '';
      const f = v.from, label = esc(fBase[f]) + (v.line > 1 ? ':' + v.line : '');
      const head = codeLink(f, v.line, label) || `<span class="mevf">${label}</span>`;
      const tail = v.to == null || v.to === f ? '' : ` <span class="arr">${it.kind === 'coupling' ? '↔' : '→'}</span> ${esc(fBase[v.to])}`;
      return `<span class="mev" title="${esc(fPath[f])}${v.line > 1 ? ':' + v.line : ''}${tail ? ' → ' + esc(fPath[v.to]) : ''}">${head}${tail}</span>`;
    };
    const explain = (cols) => `<details class="mhelp"><summary>What the columns mean</summary><dl>${cols.filter((c) => c.title).map((c) => `<dt>${esc(c.name)}</dt><dd>${esc(c.title)}</dd>`).join('')}</dl></details>`;
    const grouping = () => groupings.find((g) => g.id === st.grouping) || null;
    // K5: the Map's modules are "modules"; the developers' declared ones, when they differ, "developer modules"
    const oneName = (gid) => (gid === 'modules' && pickGrouping ? 'developer module' : 'module');
    const cap = (w) => w[0].toUpperCase() + w.slice(1);
    const groupName = (gd, x) => (x >= 0 ? (gd ? gd.names[x] : G[x].name) : 'none');

    // group per file for the chosen grouping (every file, not only the clustered ones)
    function fileGroupOf(gid) {
      if (gid === 'modules' && D.modules) return D.modules.file_module;
      return Array.from(fGroup, (g) => (g === UN ? -1 : g));
    }
    function groupNames(gid) {
      if (gid === 'modules' && D.modules) return D.modules.names;
      return G.slice(0, ctx.NG).map((g) => g.id);
    }
    function groupArch(gid) { return gid === 'modules' && A.modules ? A.modules : { names: groupNames('features'), groups: A.groups, mutual: A.mutual }; }

    // god classes and best Fix-first score per file
    const god = new Uint8Array(NF);
    for (const gc of A.godClasses) god[gc.file] = 1;
    const fileFix = new Float64Array(NF);
    A.fixFirst.forEach((it) => {
      const t = (f) => { if (f != null && f >= 0 && f < NF) fileFix[f] = Math.max(fileFix[f], it.score); };
      t(it.file);
      for (const v of it.at) t(v.from);
    });

    // ------------------------------------------------------------ navigation back to the graph
    function close() {
      if (!st.open) return;
      st.open = false;
      page.hidden = true;
      document.body.classList.remove('mpage');
      const b = document.getElementById('metricsBtn');
      if (b) b.classList.remove('on');
      writeHash();
    }
    function showFile(f) { close(); ctx.jumpToFile(f); }
    /** A module name: close the report and select the module on the Map (contract K4), never in Compare groupings. */
    function showGroup(gid, x) {
      close();
      if (ctx.clusters && ctx.clusters.on()) ctx.clusters.close();
      if (ctx.setLens) ctx.setLens('structure');
      const gd = groupings.find((g) => g.id === gid);
      const vg = gd && gd.viewGroup ? gd.viewGroup[x] : x;
      if (vg >= 0) { ctx.jumpToGroup(vg); return; }
      // a developer module the Map has no circle for: its largest production file
      const fg = fileGroupOf(gid);
      let best = -1;
      for (let f = 0; f < NF; f++) if (fg[f] === x && !fTest[f] && (best < 0 || fCode[f] > fCode[best])) best = f;
      if (best >= 0) ctx.jumpToFile(best);
    }
    function showCluster(alg, c) {
      close();
      if (ctx.clusters) ctx.clusters.highlight(alg, '#' + c);
    }
    function showFix(i) {
      close();
      // the item lives in the Fix first view: switch to it first, so its panel (not a generic one) opens
      const V = window.__DEPGRAPH_VIEWER__;
      const setLens = ctx.setLens || (V && V.lenses && V.lenses.setLens);
      if (setLens) setLens('arch');
      if (ctx.arch) ctx.arch.act('afix', { dataset: { i: String(i) } });
    }

    // ------------------------------------------------------------ tables
    function sortRows(rows, cols, key) {
      const [cid, dir] = st.sort[key];
      const col = cols.find((c) => c.id === cid) || cols[0];
      const v = col.sort || col.get;
      return rows.slice().sort((a, b) => {
        const x = v(a), y = v(b);
        const nx = x == null || (typeof x === 'number' && x < 0 && col.num), ny = y == null || (typeof y === 'number' && y < 0 && col.num);
        if (nx !== ny) return nx ? 1 : -1;
        if (x < y) return -dir;
        if (x > y) return dir;
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      });
    }
    function tableHTML(key, cols, rows, limit) {
      const [cid, dir] = st.sort[key];
      const groupsRow = cols.some((c) => c.group) ? `<tr class="cg">${(() => {
        const out = []; let cur = null, span = 0;
        for (const c of cols) { if (c.group === cur) span++; else { if (span) out.push(`<th colspan="${span}" class="${cur ? 'g-' + cur.toLowerCase().replace(/\W+/g, '') : ''}">${esc(cur || '')}</th>`); cur = c.group; span = 1; } }
        out.push(`<th colspan="${span}" class="${cur ? 'g-' + cur.toLowerCase().replace(/\W+/g, '') : ''}">${esc(cur || '')}</th>`);
        return out.join('');
      })()}</tr>` : '';
      const head = cols.map((c) => `<th class="${c.num ? 'n' : ''}${c.id === cid ? ' on' : ''}${c.group ? ' g-' + c.group.toLowerCase().replace(/\W+/g, '') : ''}" data-mact="sort" data-t="${key}" data-c="${c.id}" title="${esc(c.title || '')}">${esc(c.name)}${c.id === cid ? (dir < 0 ? ' ↓' : ' ↑') : ''}</th>`).join('');
      const shown = rows.slice(0, limit || rows.length);
      const body = shown.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? 'n' : ''}${c.cls ? ' ' + c.cls(r) : ''}">${c.html ? c.html(r) : esc(String(c.fmt ? c.fmt(c.get(r)) : c.get(r) == null ? '–' : c.get(r)))}</td>`).join('')}</tr>`).join('');
      return `<div class="mtable"><table><thead>${groupsRow}<tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${cols.length}" class="empty">Nothing matches.</td></tr>`}</tbody></table></div>`;
    }
    function filterBox(key, placeholder, count, total, unit) {
      return `<div class="mfilter"><input type="search" data-mq="${key}" value="${esc(st.q[key])}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off"><span class="cnt">${fmt(count)} of ${fmt(total)}${unit ? ' ' + esc(unit) : ''}</span></div>`;
    }
    const matches = (key, text) => { const q = st.q[key].trim().toLowerCase(); return !q || text.toLowerCase().indexOf(q) >= 0; };
    function seg(name, value, options) {
      return `<span class="mseg">${options.map(([v, l]) => `<button type="button" data-mact="set" data-k="${name}" data-v="${esc(v)}" class="${String(value) === String(v) ? 'on' : ''}">${esc(l)}</button>`).join('')}</span>`;
    }

    /** The columns on screen: the default set, or every column with "More columns" on (then with group headers). */
    function shownCols(key, cols) {
      const out = st.more[key] ? cols : cols.filter((c) => !c.more).map((c) => Object.assign({}, c, { group: undefined }));
      // a sort on a column that is no longer shown falls back to the table's default sort
      if (!out.some((c) => c.id === st.sort[key][0])) st.sort[key] = key === 'groups' ? ['fixscore', -1] : ['fix', -1];
      return out;
    }
    const moreSwitch = (key) => `<label class="switch" title="Show every metric column, with a plain explanation on each header"><input type="checkbox" data-mact="morecols" data-k="${key}"${st.more[key] ? ' checked' : ''}><span class="track"></span>More columns</label>`;

    // ------------------------------------------------------------ Fix first
    function problemsHTML() {
      const items = A.fixFirst.map((it, i) => ({ it, i })).filter(({ it }) => st.kinds.indexOf(it.kind) >= 0);
      const counts = {};
      for (const it of A.fixFirst) counts[it.kind] = (counts[it.kind] || 0) + 1;
      const chips = Object.keys(KIND).filter((k) => counts[k]).map((k) => `<button type="button" class="mchip k-${k}${st.kinds.indexOf(k) >= 0 ? ' on' : ''}" data-mact="kind" data-k="${k}" title="Show or hide ${KIND[k].toLowerCase()} items (alt-click: only this kind)">${KIND[k]} <small>${counts[k]}</small></button>`).join('');
      const rows = items.slice(0, st.limit.problems).map(({ it, i }) => {
        const sub = it.drift ? ` <span class="msub">${DRIFT[it.drift.type]}</span>`
          : it.agent ? ` <span class="msub">${(it.agent.origin === 'rule-check' ? 'Agent rule' : it.agent.origin === 'agent-discovered' ? 'Beyond the metrics' : it.agent.origin === 'reference' ? 'Reference architecture' : it.agent.verdict ? 'Verdict: ' + it.agent.verdict : 'LLM review')}${it.agent.ruleId ? ' · ' + esc(it.agent.ruleId) : ''}</span>` : '';
        const how = `priority ${r2(it.score)} = activity ${r2(it.activity)} × badness ${r2(it.badness)}, each a percentile within the repository; impact ${r2(it.reach)} (how widely the code is used) is not part of the priority`;
        const fix = it.agent && it.agent.suggestedFix ? `<div class="why"><b>Fix:</b> ${esc(it.agent.suggestedFix)}</div>` : '';
        return `<li class="mprob">
          <span class="rk">${i + 1}</span>
          <div class="body">
            <div class="t"><span class="akind k-${it.kind}">${KIND[it.kind]}</span>${sub}<b>${esc(it.title)}</b><span class="score" title="${esc(how)}">${r2(it.score)}</span></div>
            <div class="why">${esc(it.why)}</div>${fix}
            <div class="acts">${evidenceHTML(it)}<a class="mbtn" data-mact="fix" data-i="${i}">Show on graph</a></div>
          </div>
        </li>`;
      }).join('');
      return `<div class="mintro"><p>The ${fmt(A.fixFirst.length)} root causes to fix first, ranked across hotspots, breaks of the repository's own rules, cycles between modules, hidden change coupling, drift from the declared modules${A.agent ? ' and arch-agent findings (rules + LLM review)' : ''}. Kinds take turns, so one cycle is not buried under twenty hotspots; hover a priority to see how it is calculated.${A.suppressed ? ` ${fmt(A.suppressed.count)} ${A.suppressed.count === 1 ? 'item is' : 'items are'} suppressed by the repository's configuration (see Configuration on the Repository tab).` : ''}</p></div>
        <div class="mbar"><span class="lbl">Kinds</span>${chips}</div>
        <ol class="mprobs">${rows || '<li class="empty">No item of the selected kinds.</li>'}</ol>
        ${items.length > st.limit.problems ? `<button type="button" class="btn showmore" data-mact="more" data-k="problems">Show more (${fmt(items.length - st.limit.problems)} left)</button>` : ''}`;
    }

    // ------------------------------------------------------------ repository summary
    function card(value, label, note, cls) {
      return `<div class="mcard${cls ? ' ' + cls : ''}"><div class="v">${value}</div><div class="l">${esc(label)}</div>${note ? `<div class="x">${note}</div>` : ''}</div>`;
    }
    function summaryHTML() {
      const rp = A.repo;
      const T = D.totals;
      let h = '<h2>Size and scope</h2><div class="mcards">';
      h += card(fmt(T.files), 'files analysed', `${fmt(T.loc.code)} lines of code; ${fmt(A.codeFiles)} production code files are the population of the per-file metrics`);
      if (D.ignored) h += card(fmt(D.ignored.files), 'files left out', `${fmt(D.ignored.loc)} lines by the ignore file (${esc(D.ignored.source)}): ${D.ignored.categories.filter((c) => c.files).map((c) => `${esc(c.category)} ${fmt(c.files)}`).join(', ')}`);
      else h += card('0', 'files left out', 'no ignore file');
      h += card(fmt(D.unresolved.internal), 'unresolved internal imports', `${fmt(D.unresolved.external)} external (libraries, JDK)`);
      h += '</div><h2>Structure</h2><div class="mcards">';
      h += card(pct(rp.propagationCost), 'propagation cost', `mean share of production code a file reaches through dependencies, itself included${Object.keys(rp.byLanguage).length ? ': ' + Object.entries(rp.byLanguage).map(([l, x]) => `${esc(l)} ${pct(x.propagationCost)}`).join(', ') : ''}`);
      h += card(fmt(rp.largestCycle), 'files in the largest import cycle', `${fmt(rp.filesInCycles)} files are in an import cycle`);
      h += card(fmt(rp.mutualPairs), 'module pairs that depend on each other', `cutting the weaker direction of every pair takes ${fmt(rp.cutImports)} imports`);
      if (pickGrouping && A.modules && A.modules.mutual.length !== rp.mutualPairs) h += card(fmt(A.modules.mutual.length), 'declared-module pairs that depend on each other', `cheapest cuts total ${fmt(A.modules.mutual.reduce((s, m) => s + m.cut.length, 0))} imports`);
      for (const r of A.rules) h += card(fmt(r.imports), `imports break ${r.id}`, `${esc(r.name)}: ${fmt(r.filePairs)} file pairs in ${fmt(r.pairs.length)} module pairs${r.unenforcedImports != null ? `; ${fmt(r.unenforcedImports)} into modules the repository's own check does not cover` : ''}`, 'viol');
      h += card(fmt(A.godClasses.length), 'god classes', 'classes that are large, complex and use much data of other classes (PMD GodClass)');
      if (A.agent) h += card(fmt(A.agent.counts.total), 'agent findings (arch-agent)', `${fmt(A.agent.counts.ruleCheck)} from rules, ${fmt(A.agent.counts.review)} from LLM review across ${fmt(A.agent.counts.files)} files`, 'agent');
      h += '</div><h2>History</h2><div class="mcards">';
      if (A.history) {
        const hi = A.history;
        h += card(fmt(hi.commits), 'commits in the window', `${esc(hi.since)} to ${esc(hi.until)} (${hi.months} months), ${fmt(hi.authors)} authors${hi.truncated ? '; the clone is shallow, so the window is truncated' : ''}`);
        h += card(fmt(A.coupling.length), 'hidden change couplings', `file pairs in different modules that change together in at least ${hi.minShared} commits without a static dependency`);
        const hot = F.hotspot.filter((x) => x >= 0.8).length;
        h += card(fmt(hot), 'hotspot files', 'hotspot score at least 0.8 (percentile of changes × percentile of complexity)');
      } else h += card('–', 'no history', 'built without git history (history window 0 or not a git checkout)');
      h += '</div>';
      if (DR) {
        h += `<h2>Grouping drift</h2><div class="mintro"><p>Where the intended structure and the dependency graph disagree, counted only when it holds in at least ${pct(DR.options.minStable)} of the ${DR.runs} clustering runs (${DR.algorithms.join(', ')}). Dependencies on shared kernels (${esc(sharedNames().join(', ') || 'none')}) do not count for where a file belongs.</p></div><div class="mcards">`;
        // the drift the Fix-first list uses (DR.primary); both groupings only when they are not the same by construction
        for (const g of pickGrouping ? groupings : groupings.filter((x) => x.id === DR.primary)) {
          const s = g.summary, one = oneName(g.id), of = pickGrouping ? ` (${g.name.toLowerCase()})` : '';
          h += card(fmt(s.misplaced), `misplaced files${of}`, `depend mostly on another ${one}, and their cluster is mostly that ${one} too; of ${fmt(s.files)} files`, 'drift');
          h += card(fmt(s.splitGroups), `split ${one}s${of}`, `files spread over several clusters in most runs (main share under ${pct(DR.options.splitShare)} within each part)`, 'drift');
          h += card(fmt(s.fusedClusters), `fused clusters${of}`, `stable clusters in which at least two ${one}s hold ${pct(DR.options.mixShare)} each`, 'drift');
          h += card(r2(s.agreement), `agreement${of}`, `size-weighted best F1 between a ${one} and any cluster, averaged over the runs; 1 = every ${one} is exactly one cluster`, 'drift');
          h += card(pct(s.crossShare), `dependencies across ${one}s${of}`, `share of the dependency weight between files of different ${one}s`, 'drift');
        }
        h += '</div>';
        if (DR.history) h += historyHTML(DR.history);
      }
      if (D.config) h += configHTML(D.config);
      return h;
    }
    // the .tnil/ configuration the build used (graph.config); only present when one was in play
    function configHTML(c) {
      const sha = (x) => (x ? String(x).slice(0, 8) : '');
      const names = Object.keys(c.files).sort();
      let h = `<h2>Configuration</h2><div class="mintro"><p>This build was shaped by ${c.dir ? `the configuration directory <span class="mono">${esc(c.dir)}</span>` : 'configuration flags'}; the numbers above follow it.</p></div><div class="mcards">`;
      h += card(fmt(names.length), names.length === 1 ? 'configuration file' : 'configuration files', names.map((k) => { const f = c.files[k]; return `${esc(k)}: ${esc(f.path)} (${esc(f.origin)}${f.sha256 ? `, sha256 ${esc(sha(f.sha256))}` : ''})`; }).join('<br>') || 'none');
      const L = c.loader || { status: 'none' };
      if (L.status === 'ran') h += card(fmt(L.assigned || 0), 'files assigned by the group loader', `${fmt(L.excluded || 0)} kept out of every module${L.sha256 ? `; sha256 ${esc(sha(L.sha256))}` : ''}`);
      else if (L.status === 'skipped-untrusted') h += card('skipped', 'group loader', `found in the configuration but not run: pass --trust-config to run it${L.sha256 ? `; sha256 ${esc(sha(L.sha256))}` : ''}`);
      else h += card('–', 'no group loader', 'modules come from the features file and inference');
      h += card(fmt(c.overrides.length), 'config.yml keys overridden', c.overrides.length ? c.overrides.map(esc).join(', ') : 'every knob at its built-in value');
      const by = A.suppressed ? A.suppressed.byReason : [];
      h += card(fmt(c.suppressed), 'Fix-first items suppressed', by.length ? by.map((r) => `${fmt(r.count)}: ${esc(r.reason)}`).join('<br>') : 'no suppression matched');
      return h + '</div>';
    }
    function agreementHTML() {
      const C = D.clustering;
      let h = '';
      if (C) {
        const nm = (id) => (C.groupings.find((g) => g.id === id) || { name: id }).name;
        h += `<h2>Groupings and agreement</h2><div class="mintro"><p>The same ${fmt(C.graph.nodes)} files (production files with a dependency) grouped four ways: by the developers' modules, by the feature groups, and by community detection on the dependency graph (Louvain and Leiden, ${C.scope.seeds.length} seeds each). NMI and ARI are 1 for the same grouping and about 0 for unrelated ones; modularity says how well a grouping separates the graph (higher = fewer dependencies between groups).</p></div>`;
        h += `<div class="mtable compact"><table><thead><tr><th>Grouping</th><th class="n">Groups</th><th class="n" title="Q: share of dependencies inside groups minus what chance would give">Modularity</th><th class="n" title="Mean pairwise ARI between the seed runs of one algorithm; 1 = every seed gives the same clusters">Seed-to-seed ARI</th></tr></thead><tbody>${C.groupings.map((g) => {
          const a = C.algorithms.find((x) => x.algorithm === g.id);
          return `<tr><td>${esc(g.name)}</td><td class="n">${fmt(g.groups)}</td><td class="n">${r2(g.modularity)}</td><td class="n">${a && a.stability ? r2(a.stability.ari.mean) : '–'}</td></tr>`;
        }).join('')}</tbody></table></div>`;
        h += `<div class="mtable compact"><table><thead><tr><th>Pair</th><th class="n">Files</th><th class="n">NMI</th><th class="n">ARI</th></tr></thead><tbody>${C.pairs.filter((p) => !p.byConstruction).map((p) => `<tr><td>${esc(nm(p.a))} · ${esc(nm(p.b))}</td><td class="n">${fmt(p.files)}</td><td class="n">${r2(p.nmi)}</td><td class="n">${r2(p.ari)}</td></tr>`).join('')}</tbody></table></div>`;
        // a pair that agrees by construction is no evidence: one line instead of a row of 1.00s
        h += C.pairs.filter((p) => p.byConstruction).map((p) => `<div class="mintro"><p>${esc(nm(p.a))} and ${esc(nm(p.b))} are not compared: they are the same by construction (${esc(p.byConstruction)}).</p></div>`).join('');
      }
      return h;
    }
    function sharedNames() {
      const g = grouping();
      return g ? g.names.filter((_, i) => g.shared[i]) : [];
    }
    function historyHTML(hi) {
      const g = groupings.find((x) => x.id === hi.grouping);
      const worse = hi.groups.filter((x) => x.filesNow >= 20).map((x) => ({ x, d: x.partMainNow - x.partMainThen })).sort((a, b) => a.d - b.d).slice(0, 8);
      return `<h2>Drift since ${esc(hi.baseline.date ? hi.baseline.date.slice(0, 10) : '')} <span>${esc((hi.baseline.commit || '').slice(0, 8))}</span></h2><div class="mcards">
        ${card(fmt(hi.newMisplaced.length), 'files became misplaced', 'existed then with the same placement and were not misplaced', 'drift')}
        ${card(fmt(hi.misplacedNewFiles), 'new files that are misplaced', 'did not exist then (or had no group)', 'drift')}
        ${card(fmt(hi.stillMisplaced), 'still misplaced', 'misplaced then and now', 'drift')}
        ${card(fmt(hi.resolved), 'no longer misplaced', 'misplaced then, fine now', 'drift')}
        ${card(fmt(hi.newGroups.length), `new ${oneName(hi.grouping)}s`, hi.newGroups.slice(0, 8).map((x) => esc(g.names[x])).join(', '))}
      </div>
      <div class="mtable compact"><table><thead><tr><th>${esc(cap(oneName(hi.grouping)))} that got more spread</th><th class="n">Files then → now</th><th class="n" title="Size-weighted share of each part's files in its main cluster">Main share then → now</th><th class="n" title="2^entropy of the files over the clusters">Effective clusters then → now</th><th class="n">Misplaced then → now</th></tr></thead><tbody>${worse.map(({ x }) => `<tr><td><a class="mgo" data-mact="group" data-g="${hi.grouping}" data-x="${x.group}">${esc(g.names[x.group])}</a></td><td class="n">${fmt(x.filesThen)} → ${fmt(x.filesNow)}</td><td class="n">${pct(x.partMainThen)} → <b>${pct(x.partMainNow)}</b></td><td class="n">${r2(x.effThen)} → <b>${r2(x.effNow)}</b></td><td class="n">${fmt(x.misplacedThen)} → ${fmt(x.misplacedNow)}</td></tr>`).join('')}</tbody></table></div>`;
    }

    // ------------------------------------------------------------ modules / feature groups
    function groupRows() {
      const gid = st.grouping;
      const names = groupNames(gid);
      const fg = fileGroupOf(gid);
      const ga = groupArch(gid);
      const gd = grouping();
      const agg = names.map(() => ({ files: 0, tests: 0, code: 0, rev: 0, churn: 0, hot: 0, vout: 0, vin: 0, cyc: 0, god: 0, fix: 0 }));
      for (let f = 0; f < NF; f++) {
        const x = fg[f];
        if (x < 0 || x >= names.length) continue;
        const a = agg[x];
        if (fTest[f]) { a.tests++; continue; }
        a.files++;
        a.code += fCode[f];
        a.rev += F.revisions[f]; a.churn += F.churn[f];
        if (F.hotspot[f] >= 0.8) a.hot++;
        a.vout += F.violationsOut[f]; a.vin += F.violationsIn[f];
        if (F.prod[f] && F.cycle[f] > 1) a.cyc++;
        if (god[f]) a.god++;
        a.fix = Math.max(a.fix, fileFix[f]);
      }
      const mutualOf = names.map(() => ({ pairs: 0, cut: 0 }));
      for (const m of ga.mutual) { for (const x of [m.a, m.b]) { mutualOf[x].pairs++; } mutualOf[m.cutFrom].cut += m.cut.length; }
      const hist = DR && DR.history && DR.history.grouping === gid ? new Map(DR.history.groups.map((h) => [h.group, h])) : null;
      return names.map((name, x) => ({
        key: name, x, name, a: agg[x], m: ga.groups[x] || null, mu: mutualOf[x], d: gd ? gd.groups[x] : null, shared: gd ? gd.shared[x] : false,
        h: hist ? hist.get(x) || null : null,
      })).filter((r) => r.a.files); // a module of test files only (Playwright page objects) is not on the Map either
    }
    function groupCols() {
      const gd = grouping();
      const one = oneName(st.grouping);
      const K = 'At a glance', L = 'Coupling and design', DD = 'Drift';
      // the default set first (no "more" flag), then the columns "More columns" reveals
      const cols = [
        { id: 'name', group: K, name: cap(one), get: (r) => r.name, html: (r) => `<a class="mgo" data-mact="group" data-g="${st.grouping}" data-x="${r.x}" title="Show on the graph">${esc(r.name)}</a>${r.shared ? ' <span class="mtag" title="A shared kernel: every module may use it">shared</span>' : ''}` },
        { id: 'files', group: K, name: 'Files', num: true, get: (r) => r.a.files, fmt: num, title: `Production files of the ${one}, counted as on the Map; its test files are under Tests (More columns)` },
        { id: 'loc', group: K, name: 'LOC', num: true, get: (r) => r.a.code, fmt: num, title: 'Lines of code of its production files' },
        { id: 'dep', group: K, name: 'Uses', num: true, get: (r) => (r.m ? r.m.dependsOn : null), fmt: num, title: `Other ${one}s its production files depend on, as on the Map` },
        { id: 'used', group: K, name: 'Used by', num: true, get: (r) => (r.m ? r.m.dependedOnBy : null), fmt: num, title: `Other ${one}s whose production files depend on it, as on the Map` },
        { id: 'cyc', group: K, name: 'In cycles', num: true, get: (r) => r.a.cyc, fmt: num, title: 'Its production code files that sit in an import cycle' },
        { id: 'rev', group: K, name: 'Changes', num: true, get: (r) => r.a.rev, fmt: num, title: 'Commits changing its files in the history window (sum over files)' },
        { id: 'vout', group: K, name: 'Rule breaks', num: true, get: (r) => r.a.vout, fmt: num, cls: (r) => (r.a.vout ? 'viol' : ''), title: "Imports from it that break one of the repository's own architecture rules" },
        { id: 'hot', group: K, name: 'Hotspots', num: true, get: (r) => r.a.hot, fmt: num, title: 'Files that change often and are complex (hotspot score at least 0.8)' },
        { id: 'fixscore', group: K, name: 'Priority', num: true, get: (r) => r.a.fix || null, fmt: r2, title: 'Highest Fix-first priority (0 to 1) of an item at one of its files' },
        { id: 'tests', more: true, group: L, name: 'Tests', num: true, get: (r) => r.a.tests, fmt: num, title: `Test files of the ${one}; not counted in Files or any other column` },
        { id: 'ca', more: true, group: L, name: 'Ca', num: true, get: (r) => (r.m ? r.m.ca : null), fmt: num, title: `Used by: production code files outside the ${one} that depend on it (afferent coupling)` },
        { id: 'ce', more: true, group: L, name: 'Ce', num: true, get: (r) => (r.m ? r.m.ce : null), fmt: num, title: `Uses: production code files outside the ${one} it depends on (efferent coupling)` },
        { id: 'i', more: true, group: L, name: 'I', num: true, get: (r) => (r.m ? r.m.instability : null), fmt: r2, title: 'Instability, Ce / (Ca + Ce): 0 = only used by others, 1 = only uses others' },
        { id: 'abs', more: true, group: L, name: 'A', num: true, get: (r) => (r.m ? r.m.abstractness : null), fmt: r2, title: 'Abstractness: share of its typed files that declare only interfaces or abstract classes' },
        { id: 'dist', more: true, group: L, name: 'D', num: true, get: (r) => (r.m ? r.m.distance : null), fmt: r2, title: 'Distance from the main sequence, |A + I − 1|: high = concrete and heavily used (hard to change) or abstract and unused' },
        { id: 'hub', more: true, group: L, name: 'Hub', num: true, get: (r) => (r.m ? r.m.hub : null), fmt: num, title: 'min(Ca, Ce): high when it both uses many files and is used by many' },
        { id: 'mutual', more: true, group: L, name: 'Mutual', num: true, get: (r) => r.mu.pairs, fmt: num, title: `Other ${one}s it depends on in both directions` },
        { id: 'cut', more: true, group: L, name: 'Cut', num: true, get: (r) => r.mu.cut, fmt: num, title: 'Imports to remove from it to break its mutual dependencies (the weaker direction of each pair)' },
        { id: 'churn', more: true, group: L, name: 'Churn', num: true, get: (r) => r.a.churn, fmt: num, title: 'Added + deleted lines in the history window' },
        { id: 'vin', more: true, group: L, name: 'Broken into', num: true, get: (r) => r.a.vin, fmt: num, title: 'Rule-breaking imports from other modules that reach into it' },
        { id: 'god', more: true, group: L, name: 'God classes', num: true, get: (r) => r.a.god, fmt: num, title: 'Classes PMD flags as god classes (large, complex, using much foreign data)' },
      ];
      if (gd) cols.push(
        { more: true, id: 'cfiles', group: DD, name: 'Clustered', num: true, get: (r) => (r.d ? r.d.files : null), fmt: num, title: 'Files in the clustered graph (production files with a dependency)' },
        { more: true, id: 'coh', group: DD, name: 'Cohesion', num: true, get: (r) => (r.d ? r.d.cohesion : null), fmt: pct, title: `Dependency weight inside the ${one} / weight touching it` },
        { more: true, id: 'partner', group: DD, name: 'Most coupled to', get: (r) => (r.d && r.d.topPartner >= 0 ? gd.names[r.d.topPartner] : null), html: (r) => (r.d && r.d.topPartner >= 0 ? `${esc(gd.names[r.d.topPartner])} <small>${pct(r.d.topPartnerShare)}</small>` : '–'), title: `The other ${one} with the most dependency weight, and its share of the external weight` },
        { more: true, id: 'agree', group: DD, name: 'Agreement', num: true, get: (r) => (r.d ? r.d.agreement : null), fmt: r2, title: `Best F1 between the ${one} and any cluster, averaged over the runs: 1 = it is exactly one cluster` },
        { more: true, id: 'main', group: DD, name: 'Main share', num: true, get: (r) => (r.d ? r.d.mainShare : null), fmt: pct, title: 'Share of its files in its largest cluster, averaged over the runs' },
        { more: true, id: 'pmain', group: DD, name: 'Per part', num: true, get: (r) => (r.d ? r.d.partMainShare : null), fmt: pct, title: 'The same within each part (server, client), weighted by size: the expected split between parts is not drift' },
        { more: true, id: 'eff', group: DD, name: 'Eff. clusters', num: true, get: (r) => (r.d ? r.d.effClusters : null), fmt: r2, title: '2^entropy of its files over the clusters: how many clusters it effectively spreads over' },
        { more: true, id: 'k80', group: DD, name: '80% in', num: true, get: (r) => (r.d ? r.d.clusters80 : null), fmt: (x) => (x == null ? '–' : (Math.round(x * 10) / 10).toFixed(1)), title: 'Clusters needed to hold 80% of its files, averaged' },
        { more: true, id: 'split', group: DD, name: 'Split', num: true, get: (r) => (r.d ? r.d.splitStable : null), fmt: pct, cls: (r) => (r.d && r.d.splitStable >= DR.options.minStable && r.d.files >= DR.options.minGroupFiles ? 'drift' : ''), title: `Share of runs in which the per-part main share is under ${pct(DR.options.splitShare)}` },
        { more: true, id: 'mout', group: DD, name: 'Misplaced out', num: true, get: (r) => (r.d ? r.d.misplacedOut : null), fmt: num, cls: (r) => (r.d && r.d.misplacedOut ? 'drift' : ''), title: `Its files that belong more to another ${one}` },
        { more: true, id: 'min', group: DD, name: 'Misplaced in', num: true, get: (r) => (r.d ? r.d.misplacedIn : null), fmt: num, title: `Files of other ${one}s that belong more to this one` },
      );
      if (gd && DR.history && DR.history.grouping === st.grouping) cols.push(
        { more: true, id: 'effthen', group: 'Since ' + (DR.history.baseline.date || '').slice(0, 10), name: 'Eff. then', num: true, get: (r) => (r.h ? r.h.effThen : null), fmt: r2, title: 'Effective clusters at the baseline commit' },
        { more: true, id: 'pmaindelta', group: 'Since ' + (DR.history.baseline.date || '').slice(0, 10), name: 'Per part Δ', num: true, get: (r) => (r.h ? Math.round((r.h.partMainNow - r.h.partMainThen) * 100) : null), fmt: (x) => (x == null ? '–' : (x > 0 ? '+' : '') + x + ' pts'), cls: (r) => (r.h && r.h.partMainNow - r.h.partMainThen <= -0.1 ? 'drift' : ''), title: 'Change of the per-part main share since the baseline: negative = more spread now' },
      );
      return cols;
    }
    function groupsHTML() {
      const allCols = groupCols();
      const cols = shownCols('groups', allCols);
      const all = groupRows();
      const rows = sortRows(all.filter((r) => matches('groups', r.name)), cols, 'groups');
      const pick = pickGrouping ? `<span class="lbl">Grouping</span>${seg('grouping', st.grouping, groupings.map((g) => [g.id, g.name]))}` : '';
      return `<div class="mintro"><p>Every ${oneName(st.grouping)} with its size, dependencies, history and rule breaks. Click a column to sort, a name to show it on the graph; More columns adds coupling, design and drift metrics.</p></div>
        <div class="mbar">${pick}${moreSwitch('groups')}${filterBox('groups', 'Filter by name', rows.length, all.length, oneName(st.grouping) + (all.length === 1 ? '' : 's'))}</div>${tableHTML('groups', cols, rows)}${explain(cols)}`;
    }

    // ------------------------------------------------------------ files
    function fileRows() {
      const gd = grouping();
      const fg = fileGroupOf(st.grouping);
      const names = groupNames(st.grouping);
      const newMis = DR && DR.history && DR.history.grouping === st.grouping ? new Set(DR.history.newMisplaced) : null;
      const out = [];
      for (let f = 0; f < NF; f++) {
        if (fTest[f]) continue;
        const clustered = gd && gd.files.away[f] >= 0;
        if (!F.prod[f] && !clustered) continue;
        if (st.onlyDrift && !(gd && gd.files.misplaced[f])) continue;
        out.push({ key: fPath[f], f, g: fg[f] >= 0 ? names[fg[f]] : null, d: gd, newMis: newMis ? newMis.has(f) : false });
      }
      return out;
    }
    function fileCols() {
      const gd = grouping();
      const one = oneName(st.grouping);
      const K = 'At a glance', L = 'Coupling, history and design', DD = 'Drift';
      const fv = (k) => (r) => F[k][r.f];
      const cols = [
        { id: 'path', group: K, name: 'File', get: (r) => r.key, html: (r) => `${graphFile(r.f)} ${codeLink(r.f, 1)}` },
        { id: 'grp', group: K, name: cap(one), get: (r) => r.g, html: (r) => esc(r.g || '–') },
        { id: 'loc', group: K, name: 'LOC', num: true, get: (r) => fCode[r.f], fmt: num, title: 'Lines of code' },
        { id: 'fanin', group: K, name: 'Used by', num: true, get: fv('fanIn'), fmt: num, title: 'Fan-in: production code files that depend on it' },
        { id: 'rev', group: K, name: 'Changes', num: true, get: fv('revisions'), fmt: num, title: 'Commits changing it in the history window' },
        { id: 'cx', group: K, name: A.complexitySource === 'lizard' ? 'Complexity' : 'Size', num: true, get: fv('complexity'), fmt: num, title: A.complexitySource === 'lizard' ? 'Sum of cyclomatic complexity (lizard)' : 'Lines of code (no lizard metrics)' },
        { id: 'hot', group: K, name: 'Hotspot', num: true, get: fv('hotspot'), fmt: r2, title: 'Changes often and is complex: percentile of changes × percentile of complexity (0 to 1)' },
        { id: 'vout', group: K, name: 'Rule breaks', num: true, get: fv('violationsOut'), fmt: num, cls: (r) => (F.violationsOut[r.f] ? 'viol' : ''), title: "Its imports that break one of the repository's own architecture rules" },
        { id: 'fix', group: K, name: 'Priority', num: true, get: (r) => fileFix[r.f] || null, fmt: r2, title: 'Highest Fix-first priority (0 to 1) of an item at the file' },
        { more: true, id: 'fanout', group: L, name: 'Uses', num: true, get: fv('fanOut'), fmt: num, title: 'Fan-out: production code files it depends on' },
        { more: true, id: 'hub', group: L, name: 'Hub', num: true, get: fv('hub'), fmt: num, title: 'min(fan-in, fan-out)' },
        { more: true, id: 'cycle', group: L, name: 'Cycle', num: true, get: (r) => (F.cycle[r.f] > 1 ? F.cycle[r.f] : 0), fmt: (x) => (x ? fmt(x) : '–'), title: 'Size of the import cycle it is in' },
        { more: true, id: 'churn', group: L, name: 'Churn', num: true, get: fv('churn'), fmt: num, title: 'Added + deleted lines in the window' },
        { more: true, id: 'authors', group: L, name: 'Authors', num: true, get: fv('authors'), fmt: num, title: 'Distinct authors in the window' },
        { more: true, id: 'own', group: L, name: 'Main author', num: true, get: (r) => (F.revisions[r.f] ? F.mainShare[r.f] : null), fmt: pct, title: "Main author's share of the changes" },
        { more: true, id: 'ccn', group: L, name: 'Max CCN', num: true, get: (r) => F.maxCcn[r.f] || null, fmt: num, title: 'Cyclomatic complexity of its most complex function' },
        { more: true, id: 'vin', group: L, name: 'Broken into', num: true, get: fv('violationsIn'), fmt: num, title: 'Rule-breaking imports that reach it' },
        { more: true, id: 'god', group: L, name: 'God class', get: (r) => (god[r.f] ? 1 : 0), html: (r) => (god[r.f] ? '<span class="mtag warn">god class</span>' : ''), title: 'PMD GodClass finding' },
      ];
      if (gd) cols.push(
        { more: true, id: 'ownshare', group: DD, name: `Own ${one}`, num: true, get: (r) => gd.files.ownShare[r.f], fmt: pct, title: `Share of its counted dependencies (both directions, shared kernels left out) with its own ${one}` },
        { more: true, id: 'best', group: DD, name: 'Belongs more to', get: (r) => (gd.files.best[r.f] >= 0 ? gd.names[gd.files.best[r.f]] : null), html: (r) => (gd.files.best[r.f] >= 0 ? `${esc(gd.names[gd.files.best[r.f]])} <small>${pct(gd.files.bestShare[r.f])}</small>` : '–'), title: `The other ${one} with the most dependency weight, and its share` },
        { more: true, id: 'deg', group: DD, name: 'Counted deps', num: true, get: (r) => (gd.files.away[r.f] >= 0 ? gd.files.degree[r.f] : null), fmt: num, title: 'Dependency weight counted for the shares (a file pair weighs 1, or 2 when both depend on each other)' },
        { more: true, id: 'away', group: DD, name: 'Cluster elsewhere', num: true, get: (r) => gd.files.away[r.f], fmt: pct, title: `Share of the ${DR.runs} runs in which its cluster is mostly another ${one}` },
        { id: 'mis', group: DD, name: 'Misplaced', get: (r) => gd.files.misplaced[r.f] * 2 + (r.newMis ? 1 : 0), html: (r) => (gd.files.misplaced[r.f] ? `<span class="mtag drift">misplaced</span>${r.newMis ? ' <span class="mtag">new</span>' : ''}` : ''), title: `Depends mostly on another ${one} (at least half) and its cluster agrees in most runs; "new" = not misplaced at the baseline` },
      );
      return cols;
    }
    function filesHTML() {
      const allCols = fileCols();
      const cols = shownCols('files', allCols);
      const all = fileRows();
      const rows = sortRows(all.filter((r) => matches('files', r.key + ' ' + (r.g || ''))), cols, 'files');
      const pick = pickGrouping ? `<span class="lbl">Grouping</span>${seg('grouping', st.grouping, groupings.map((g) => [g.id, g.name]))}` : '';
      // the header counts production code files (A.codeFiles); the table adds the other production files of the graph
      let nCode = 0;
      for (const r of all) if (F.prod[r.f]) nCode++;
      const scope = nCode === all.length ? `The ${fmt(nCode)} production code files with their metrics.`
        : `The ${fmt(nCode)} production code files with their metrics, and ${fmt(all.length - nCode)} other production files of the dependency graph (templates, styles, configuration) that have only module and drift figures.`;
      return `<div class="mintro"><p>${scope} Sort by any column to get the top files by that metric; the filter matches path and ${oneName(st.grouping)}. A file name shows it on the graph, <i>open file</i> opens it on GitHub.</p></div>
        <div class="mbar">${pick}${moreSwitch('files')}<label class="switch"><input type="checkbox" data-mact="onlydrift"${st.onlyDrift ? ' checked' : ''}><span class="track"></span>Only misplaced</label>${filterBox('files', 'Filter by path or ' + oneName(st.grouping), rows.length, all.length, 'files')}</div>
        ${tableHTML('files', cols, rows, st.limit.files)}
        ${rows.length > st.limit.files ? `<button type="button" class="btn showmore" data-mact="more" data-k="files">Show ${fmt(Math.min(200, rows.length - st.limit.files))} more of ${fmt(rows.length - st.limit.files)}</button>` : ''}${explain(cols)}`;
    }

    // ------------------------------------------------------------ clusters
    function clustersHTML() {
      const gd = grouping();
      if (!gd || !st.alg) return '<div class="note">Built without clustering (--no-clustering): no clusters to show.</div>';
      const intro = `<div class="mintro"><p>A cross-check for researchers: community detection groups the files by their dependencies alone, and the tables compare that with the declared modules. It is not part of the Fix-first ranking except through drift.</p></div>`;
      const table = gd.clusters.find((t) => t.algorithm === st.alg);
      const one = oneName(st.grouping);
      const cols = [
        { id: 'cluster', name: 'Cluster', num: true, get: (r) => r.c.cluster, html: (r) => `<a class="mgo" data-mact="cluster" data-a="${st.alg}" data-c="${r.c.cluster}" title="Light up its files on the graph">#${r.c.cluster}</a>` },
        { id: 'size', name: 'Files', num: true, get: (r) => r.c.size, fmt: num, title: 'Files in the cluster' },
        { id: 'top', name: `Largest ${one}s`, get: (r) => r.key, html: (r) => r.c.top.filter(([x]) => x >= 0).slice(0, 5).map(([x, , s]) => `<span class="mtag${gd.shared[x] ? '' : ' grp'}">${esc(gd.names[x])} ${pct(s)}</span>`).join(' ') },
        { id: 'purity', name: 'Purity', num: true, get: (r) => r.c.purity, fmt: pct, title: `Share of the largest non-kernel ${one} among the cluster's non-kernel files: low = it mixes ${one}s` },
        { id: 'eff', name: `Eff. ${one}s`, num: true, get: (r) => r.c.effGroups, fmt: r2, title: `2^entropy of its non-kernel files over the ${one}s` },
        { id: 'mixed', name: 'Mixed', num: true, get: (r) => r.c.mixed, fmt: num, title: `Non-kernel ${one}s holding at least ${pct(DR.options.mixShare)} of it` },
        { id: 'kernel', name: 'Kernel share', num: true, get: (r) => r.c.sharedShare, fmt: pct, title: 'Share of its files in shared kernels' },
        { id: 'cross', name: 'Cross deps', num: true, get: (r) => r.c.crossWeight, fmt: num, title: `Dependency weight inside the cluster between files of different non-kernel ${one}s: hidden coupling` },
        { id: 're', name: 'Reappears', num: true, get: (r) => r.c.reappear, fmt: pct, title: `Share of the algorithm's other seed runs with a cluster of Jaccard similarity above 0.5 to it: low = unstable, ignore it` },
        { id: 'fused', name: 'Fused', get: (r) => (r.c.fused ? 1 : 0), html: (r) => (r.c.fused ? '<span class="mtag drift">fuses</span>' : ''), title: `At least ${DR.options.minClusterFiles} files, two or more mixed ${one}s and reappears in at least ${pct(DR.options.minStable)} of the runs` },
      ];
      const all = table.clusters.map((c) => ({ key: c.top.filter(([x]) => x >= 0).map(([x]) => gd.names[x]).join(' '), c }));
      const rows = sortRows(all.filter((r) => matches('clusters', '#' + r.c.cluster + ' ' + r.key)), cols, 'clusters');
      const pickG = pickGrouping ? `<span class="lbl">Composition by</span>${seg('grouping', st.grouping, groupings.map((g) => [g.id, g.name]))}` : '';
      const pickA = `<span class="lbl">Clusters</span>${seg('alg', st.alg, gd.clusters.map((t) => [t.algorithm, (t.algorithm === 'louvain' ? 'Louvain' : 'Leiden') + ' (seed ' + t.referenceSeed + ')']))}`;
      return `${intro}${agreementHTML()}<h2>Clusters</h2><div class="mintro"><p>The clusters of the reference run (highest modularity) of ${st.alg === 'louvain' ? 'Louvain' : 'Leiden'}; its runs match each other at ${pct(table.stability)} on average (best Jaccard match per cluster, size-weighted). A cluster that mixes ${one}s is a hidden-coupling candidate when it reappears across seeds.</p></div>
        <div class="mbar">${pickA}${pickG}${filterBox('clusters', 'Filter by ' + oneName(st.grouping), rows.length, all.length)}</div>${tableHTML('clusters', cols, rows)}${explain(cols)}`;
    }

    // ------------------------------------------------------------ page
    function render() {
      const body = st.tab === 'problems' ? problemsHTML() : st.tab === 'summary' ? summaryHTML() : st.tab === 'groups' ? groupsHTML() : st.tab === 'files' ? filesHTML() : clustersHTML();
      page.innerHTML = `<div class="mhead">
          <div class="mtitle"><h1>Full report</h1><span class="sub">${esc(D.repo.name)}${D.repo.commit ? ' · ' + esc(D.repo.commit.slice(0, 8)) : ''} · ${fmt(A.codeFiles)} production code files</span></div>
          <nav class="mtabs">${TABS.filter((t) => t.id !== 'clusters' || (DR && st.alg)).map((t) => `<button type="button" data-mact="tab" data-k="${t.id}" class="${st.tab === t.id ? 'on' : ''}">${esc(t.name)}</button>`).join('')}</nav>
          <button type="button" class="ghost" data-mact="close" title="Back to the graph (M or Escape)">Back to graph</button>
        </div><div class="mbody">${body}</div>`;
    }
    function open(tab) {
      if (tab) st.tab = tab;
      st.open = true;
      page.hidden = false;
      document.body.classList.add('mpage');
      page.setAttribute('aria-label', 'Full report');
      const b = document.getElementById('metricsBtn');
      if (b) b.classList.add('on');
      render();
      writeHash();
    }
    function hashParams(p) {
      if (!st.open) { p.delete('page'); p.delete('mt'); p.delete('mg'); p.delete('ma'); p.delete('mc'); return; }
      p.set('page', 'metrics');
      p.set('mt', st.tab);
      if (st.grouping !== defGrouping) p.set('mg', st.grouping); else p.delete('mg');
      if (st.alg && st.alg !== refAlg) p.set('ma', st.alg); else p.delete('ma');
      if (st.more.groups || st.more.files) p.set('mc', '1'); else p.delete('mc');
    }
    function writeHash() {
      const p = new URLSearchParams(location.hash.replace(/^#/, ''));
      hashParams(p);
      const h = '#' + p.toString();
      if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { location.replace(h); } }
    }

    page.addEventListener('click', (ev) => {
      const el = ev.target.closest('[data-mact]');
      if (!el) return;
      const a = el.dataset.mact, d = el.dataset;
      if (a === 'onlydrift') { st.onlyDrift = el.checked; render(); return; }
      if (a === 'morecols') { st.more[d.k] = el.checked; render(); writeHash(); return; }
      ev.preventDefault();
      if (a === 'close') { close(); return; }
      if (a === 'tab') { st.tab = d.k; render(); page.querySelector('.mbody').scrollTop = 0; writeHash(); return; }
      if (a === 'file') { showFile(+d.f); return; }
      if (a === 'group') { showGroup(d.g, +d.x); return; }
      if (a === 'cluster') { showCluster(d.a, +d.c); return; }
      if (a === 'fix') { showFix(+d.i); return; }
      const y = page.querySelector('.mbody') ? page.querySelector('.mbody').scrollTop : 0;
      if (a === 'sort') {
        const cur = st.sort[d.t];
        st.sort[d.t] = cur[0] === d.c ? [d.c, -cur[1]] : [d.c, d.c === 'name' || d.c === 'path' || d.c === 'grp' || d.c === 'cluster' ? 1 : -1];
      } else if (a === 'kind') {
        const i = st.kinds.indexOf(d.k);
        if (ev.altKey) st.kinds = [d.k];
        else if (i >= 0) st.kinds.splice(i, 1); else st.kinds.push(d.k);
      } else if (a === 'more') st.limit[d.k] += d.k === 'files' ? 200 : 30;
      else if (a === 'set') { st[d.k] = d.v; writeHash(); }
      render();
      const b = page.querySelector('.mbody');
      if (b) b.scrollTop = y;
    });
    let qTimer = 0;
    page.addEventListener('input', (ev) => {
      const el = ev.target;
      if (!el.dataset || !el.dataset.mq) return;
      st.q[el.dataset.mq] = el.value;
      clearTimeout(qTimer);
      qTimer = setTimeout(() => {
        const pos = el.selectionStart;
        render();
        const again = page.querySelector(`[data-mq="${el.dataset.mq}"]`);
        if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) { /* not a text input */ } }
      }, 120);
    });
    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) { if (ev.key === 'Escape' && st.open) t.blur(); return; }
      if (ev.key === 'm' || ev.key === 'M') { ev.preventDefault(); ev.stopImmediatePropagation(); if (st.open) close(); else open(); }
      else if (ev.key === 'Escape' && st.open) { ev.preventDefault(); ev.stopImmediatePropagation(); close(); }
    }, true);

    if (H.get('page') === 'metrics') setTimeout(() => open(), 0);
    return { open, close, toggle: () => (st.open ? close() : open()), isOpen: () => st.open, hashParams };
  }

  window.DepgraphMetrics = { create };
})();

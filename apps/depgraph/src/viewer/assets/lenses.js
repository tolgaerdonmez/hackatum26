/* depgraph findings lenses. Plain browser JS, loaded after quality.js and before app.js.
 * window.DepgraphLenses.create(ctx) returns the lens controller app.js calls through a few hooks:
 *   paint()                 recolour nodes and edges for the active lens (never moves a node)
 *   legendHTML()            legend for the active lens, or null in Structure
 *   questionHTML()          one-line lens question under the breadcrumbs
 *   defaultPanel()          true when the lens drew the "nothing selected" panel
 *   onSelect(ele)           true when the lens drew the panel for a selected element
 *   customFocus(ele)        true when the lens owns highlighting for the selection
 *   findingsHTML(target)    findings section for file / group / unit detail panels (every lens)
 *   tooltipHTML(target)     extra tooltip line with the lens metric
 *   act(name, el)           panel click actions owned by the lenses
 *   selectionChanged()      repaint / hash update after a selection change
 *   escape()                true when Escape was consumed (leave a picked rule)
 *   restore()               re-apply selection, open group and rule from the URL hash after boot
 * All numbers come from window.DepgraphQuality (quality.js); this file only presents them. */
(function () {
  'use strict';

  // 0 = analysed, no findings; 1..5 = quantile steps of density. One red hue whose lightness rises monotonically
  // (readable without hue), so a lint screenshot cannot be mistaken for Fix first and its violet-to-gold priority ramp
  // (arch.js). The node classes are h0..h5, apart from the q0..q5 of arch.js, so each lens keeps its own ramp.
  const RAMP = ['#2a2f36', '#4d2a2e', '#7a3337', '#a8403f', '#d65a4f', '#ff9b85'];
  const RAMP_LINE = ['#4c545e', '#6e3a3f', '#9c4a4c', '#c95c58', '#f07f70', '#ffc6b8'];
  const NA_FILL = '#121519', NA_LINE = '#7c8592';
  const ACCENT = '#e8833a';           // flags and cycles only
  const AFFECT = '#7cc0ff';           // blast radius: share of a node that depends on the selection
  // error / warning / note: red, amber, grey; markers also differ in shape (square, round, hollow) so they read without hue
  const SEV_COL = ['#ff6b6b', '#e8b34b', '#8b949e'];
  const HATCH = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M-2 2l4-4M0 10L10 0M8 12l4-4" stroke="#6b7480" stroke-width="1.4"/></svg>');

  const LENSES = [
    { id: 'structure', name: 'Structure', q: '' },
    { id: 'heat', name: 'Heat', q: 'Where do findings sit?' },
    { id: 'blast', name: 'Blast radius', q: 'Which problem files does the most code depend on?' },
    { id: 'rules', name: 'Rule spread', q: 'Is a rule a local problem or a systemic one?' },
    { id: 'bounds', name: 'Boundaries', q: 'Where does clean code depend on problem code?' },
  ];
  const SEV = ['error', 'warning', 'note'];

  const STYLE = [
    ...RAMP.map((c, s) => ({ selector: 'node.h' + s, style: { 'background-color': c, 'border-color': RAMP_LINE[s], 'border-style': 'solid', 'border-width': 1.5 } })),
    { selector: 'node.qna', style: {
      'background-color': NA_FILL, 'border-color': NA_LINE, 'border-style': 'dashed', 'border-width': 1.5,
      'background-image': HATCH, 'background-repeat': 'repeat', 'background-width': 10, 'background-height': 10, 'background-image-opacity': 0.9,
    } },
    { selector: 'node.qq', style: { 'background-color': '#1b1f25', 'border-color': '#3a424c', 'border-style': 'solid', color: '#8a939e' } },
    { selector: 'edge.lq', style: { 'line-color': '#4a535f', 'target-arrow-color': '#4a535f', opacity: 0.32 } },
    { selector: 'edge.lq.hl', style: { 'line-color': '#8f9aa8', 'target-arrow-color': '#8f9aa8', opacity: 0.9 } },
    { selector: 'edge.flag', style: { 'line-color': ACCENT, 'target-arrow-color': ACCENT, opacity: 0.95, 'z-index': 6 } },
    { selector: 'edge.minor.flag', style: { display: 'element' } },
    // blast radius: unaffected nodes stay visible as shapes (labels hidden), affected ones get a blue ring and a minimum
    // size (data bsize), the selection a white fill with an outline ring
    { selector: 'node.bz', style: { 'background-color': '#1e232a', 'border-color': '#5a6572', 'border-style': 'solid', 'border-width': 1.5 } },
    { selector: 'node.bdim', style: { opacity: 0.65 } },
    { selector: 'node.bpie', style: {
      'pie-size': '100%', 'pie-1-background-color': AFFECT, 'pie-1-background-size': 'data(pie)', 'pie-1-background-opacity': 1,
      'border-color': AFFECT, 'border-width': 2.5, width: 'data(bsize)', height: 'data(bsize)', color: '#e6f2ff',
      'underlay-color': AFFECT, 'underlay-opacity': 0.2, 'underlay-padding': 5, 'z-index': 8,
    } },
    { selector: 'node.bpie.lbl', style: { 'z-index': 9 } },
    { selector: 'node.bseed', style: {
      'background-color': '#f2f4f7', 'border-color': '#ffffff', 'border-width': 3, 'border-style': 'solid', width: 'data(bsize)', height: 'data(bsize)',
      'outline-color': '#ffffff', 'outline-width': 2.5, 'outline-offset': 5, 'outline-opacity': 1,
      'underlay-color': '#ffffff', 'underlay-opacity': 0.14, 'underlay-padding': 16, color: '#ffffff', 'font-weight': 'bold', 'z-index': 12,
    } },
    { selector: 'node.ldim', style: { opacity: 0.28, 'text-opacity': 0.45 } },
    { selector: 'edge.ldim', style: { opacity: 0.05 } },
    { selector: 'edge.bin', style: { 'line-color': AFFECT, 'target-arrow-color': AFFECT, opacity: 0.8, 'z-index': 5 } },
    // keep selection and hover visible above the lens colours
    { selector: 'node:selected', style: { 'border-color': '#ffffff', 'border-width': 3, 'border-style': 'solid', 'z-index': 15, 'outline-color': '#ffffff', 'outline-width': 2, 'outline-offset': 4, 'outline-opacity': 0.9 } },
    { selector: 'node.frame:selected', style: { 'border-width': 2, 'border-color': '#5b9cf0', 'z-index': 0, 'outline-width': 0 } },
    { selector: 'edge.flag:selected', style: { 'line-color': '#ffb27a', 'target-arrow-color': '#ffb27a', opacity: 1 } },
    { selector: 'edge.flag.faded', style: { opacity: 0.1 } },
    { selector: 'edge.flag.hl', style: { opacity: 1, 'z-index': 8 } },
    { selector: 'node.hover', style: { 'border-color': '#ffffff', 'border-width': 3, 'underlay-color': '#ffffff', 'underlay-opacity': 0.16, 'underlay-padding': 8, opacity: 1, 'text-opacity': 1, 'z-index': 20 } },
  ];

  function create(ctx) {
    const { D, Q, cy, esc, fmt, short, plural, G, NG, UN, KINDS, fPath, fBase, fDir, fCode, fGroup, fTest, fGen, groupFiles, S, panel } = ctx;
    // a folder unit's numbers: by path inside the group, except in a bucket tree of "Not a feature", which holds only
    // that bucket's files
    const unitFiles = (u) => { if (u.kind === 'file') return [u.f]; const fs = []; if (u.kind === 'dir') ctx.eachFile(u.node, (f) => fs.push(f)); else fs.push(...u.files); return fs; };
    const unitStat = (L, u) => (u.kind === 'dir' && !u.node.tag ? L.dir(ctx.GV.gi, u.node.path) : L.aggregate(unitFiles(u)));
    const $ = (id) => document.getElementById(id);
    const M = Q.meta;
    const FI = D.findings;
    const pct = (x) => (x >= 0.995 || x === 0 ? (x * 100).toFixed(0) : x >= 0.1 ? (x * 100).toFixed(0) : (x * 100).toFixed(1)) + '%';
    const fd = (x) => (x == null || Number.isNaN(x) ? '–' : x === 0 ? '0' : x < 10 ? x.toFixed(1) : fmt(x));
    const fs = (x) => (Number.isInteger(x) || x >= 100 ? fmt(x) : x.toFixed(1));
    const langName = (f) => D.langs[D.files.lang[f]];
    // architecture lens (arch.js): present when the viewer data has an `arch` block; this file delegates to it
    const A = ctx.arch || null;
    const LENS_LIST = LENSES.concat(A ? [{ id: 'arch', name: 'Architecture', q: A.question }] : []);

    // ------------------------------------------------------------ state
    // with no lens in the URL hash the viewer opens on Fix first (arch) when the data has it, else on the lint findings
    const st = {
      lens: A ? 'arch' : 'heat', sev: SEV.slice(), backends: M.backends.slice(), cats: M.categories.slice(), repo: false,
      depth: Infinity, rule: null,
      heatGroupSort: 'density', heatFileSort: 'score', heatGroupsAll: false, heatFilesMore: false, riskLimit: 30,
      heatGroupFloor: true, heatFileFloor: true, fileRulesAll: false,
      ruleTab: 'rules', ruleLabel: 'all', ruleSort: 'count', ruleQuery: '', ruleCat: '', ruleLimit: 60,
    };
    const hasRepo = M.rulesets.indexOf('repo') >= 0 && M.rulesets.length > 1;
    const scoring = M.scoring;
    const otherRuleset = M.rulesets.find((r) => r !== scoring) || null;

    function filter() {
      return {
        severities: st.sev, backends: st.backends, categories: st.cats,
        rulesets: [st.repo && otherRuleset ? otherRuleset : scoring],
        hideTests: S.hideTests, edgeKinds: KINDS.filter((k, i) => S.kinds[i]),
      };
    }
    const V = () => Q.view(filter());
    const layer = () => (st.lens === 'rules' && st.rule ? V().ruleLayer(st.rule) : V().heat);
    const findingsFiltered = () => st.sev.length < 3 || st.backends.length < M.backends.length || st.cats.length < M.categories.length || st.repo;

    // ------------------------------------------------------------ toolbar
    // The views themselves are switched from the top bar (app.js renders #viewnav and #moreMenu from lensIds and
    // calls setLens). This bar holds only the findings filters: a strip at the top of the right column, shown in the
    // lint lenses and hidden in Map (structure) and Fix first (arch), where the filters do nothing.
    const bar = document.createElement('div');
    bar.className = 'lensbar';
    bar.id = 'lensbar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Findings filters');
    const side = $('side');
    if (side) side.insertBefore(bar, $('panel')); else document.querySelector('header.top').insertAdjacentElement('afterend', bar);
    const filtersApply = () => st.lens !== 'structure' && st.lens !== 'arch';

    function facetCounts() {
      // counts per severity / backend / category under the other findings filters (ruleset, tests)
      const it = FI.items, rB = FI.rules.backend, rC = FI.rules.category;
      const rs = M.rulesets.indexOf(filter().rulesets[0]);
      const bSel = M.backends.map((b) => st.backends.indexOf(b) >= 0), cSel = M.categories.map((c) => st.cats.indexOf(c) >= 0);
      const sSel = SEV.map((s) => st.sev.indexOf(s) >= 0);
      const sev = [0, 0, 0], be = new Array(M.backends.length).fill(0), ca = new Array(M.categories.length).fill(0);
      for (let i = 0; i < it.file.length; i++) {
        if (it.ruleset[i] !== rs || (S.hideTests && fTest[it.file[i]])) continue;
        const r = it.rule[i], b = rB[r], c = rC[r], s = it.severity[i];
        if (bSel[b] && cSel[c]) sev[s]++;
        if (sSel[s] && cSel[c]) be[b]++;
        if (sSel[s] && bSel[b]) ca[c]++;
      }
      return { sev, be, ca };
    }

    function renderBar() {
      bar.hidden = !filtersApply();
      if (bar.hidden) { bar.innerHTML = ''; return; }
      const fc = facetCounts();
      const sevBtns = SEV.map((s, i) => `<button type="button" class="sevchip${st.sev.indexOf(s) >= 0 ? ' on' : ''}" data-sev="${s}" aria-pressed="${st.sev.indexOf(s) >= 0}" title="${s === 'error' ? 'Weight 5' : s === 'warning' ? 'Weight 2' : 'Weight 0.5'} in the score"><i style="background:${SEV_COL[i]}"></i>${s}<small>${short(fc.sev[i])}</small></button>`).join('');
      const dd = (id, label, all, sel, counts, title) => {
        const n = sel.length, allOn = n === all.length;
        return `<div class="dd" data-dd="${id}"><button type="button" class="ddbtn${allOn ? '' : ' act'}" aria-haspopup="true" aria-expanded="false" title="${esc(title)}">${label} <b>${allOn ? 'all' : n === 1 ? esc(sel[0]) : n + ' of ' + all.length}</b><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3"/></svg></button>
          <div class="menu" hidden>${all.map((x, i) => `<label><input type="checkbox" data-${id}="${esc(x)}"${sel.indexOf(x) >= 0 ? ' checked' : ''}><span>${esc(x)}</span><small>${fmt(counts[i])}</small></label>`).join('')}
          <div class="mfoot"><button type="button" data-ddall="${id}">All</button><span>Alt-click a box: only that one</span></div></div></div>`;
      };
      const mismatch = M.commit && M.commit.match === false
        ? `<span class="warnpill" title="Findings were computed on commit ${esc(String(M.commit.findings || '?').slice(0, 12))}, the graph on ${esc(String(M.commit.graph || '?').slice(0, 12))}. Paths may have moved; some findings may sit on the wrong lines.">⚠ findings and graph from different commits</span>` : '';
      bar.innerHTML = `${mismatch ? `<div class="ffilters">${mismatch}</div>` : ''}
        <div class="ffilters">
          <div class="sevs" role="group" aria-label="Severity">${sevBtns}</div>
        </div>
        <div class="ffilters">
          ${dd('be', 'Backend', M.backends, st.backends, fc.be, 'Lint backends. Java is checked by PMD, Checkstyle and lizard; TypeScript by ESLint and lizard.')}
          ${dd('cat', 'Category', M.categories, st.cats, fc.ca, 'Rule categories as normalised by the lint aggregator')}
          ${hasRepo ? `<label class="switch" title="Show the repository's own ruleset instead of the baseline. Repo-ruleset findings are never mixed into the scored baseline, so the two are shown one at a time."><input type="checkbox" id="repoRules"${st.repo ? ' checked' : ''}><span class="track"></span>Repo rules</label>` : ''}
          ${findingsFiltered() ? '<button type="button" class="reset" data-reset="1" title="Back to all severities, backends and categories on the baseline ruleset">Reset</button>' : ''}
        </div>`;
    }

    function closeMenus(except) {
      bar.querySelectorAll('.dd').forEach((d) => {
        if (d === except) return;
        d.querySelector('.menu').hidden = true;
        d.querySelector('.ddbtn').setAttribute('aria-expanded', 'false');
      });
    }
    bar.addEventListener('click', (ev) => {
      // <body data-lens> matches too: only a lens button inside the bar switches the lens
      const lb = ev.target.closest('[data-lens]');
      if (lb && bar.contains(lb)) { setLens(lb.dataset.lens); return; }
      const sb = ev.target.closest('[data-sev]');
      if (sb) {
        const s = sb.dataset.sev, i = st.sev.indexOf(s);
        if (ev.altKey) st.sev = [s];
        else if (i >= 0) st.sev = st.sev.filter((x) => x !== s); else st.sev = SEV.filter((x) => x === s || st.sev.indexOf(x) >= 0);
        findingsChanged();
        return;
      }
      const ddb = ev.target.closest('.ddbtn');
      if (ddb) {
        const d = ddb.parentElement, menu = d.querySelector('.menu');
        closeMenus(d);
        menu.hidden = !menu.hidden;
        ddb.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) { const first = menu.querySelector('input'); if (first) first.focus(); }
        return;
      }
      const all = ev.target.closest('[data-ddall]');
      if (all) { if (all.dataset.ddall === 'be') st.backends = M.backends.slice(); else st.cats = M.categories.slice(); findingsChanged(all.dataset.ddall); return; }
      if (ev.target.closest('[data-reset]')) { st.sev = SEV.slice(); st.backends = M.backends.slice(); st.cats = M.categories.slice(); st.repo = false; findingsChanged(); }
    });
    bar.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.id === 'repoRules') { st.repo = t.checked; st.rule = null; findingsChanged(); return; }
      const pickIn = (list, all, name, on, only) => (only ? [name] : on ? all.filter((x) => x === name || list.indexOf(x) >= 0) : list.filter((x) => x !== name));
      if (t.dataset.be != null) { st.backends = pickIn(st.backends, M.backends, t.dataset.be, t.checked, lastAlt); findingsChanged('be'); }
      else if (t.dataset.cat != null) { st.cats = pickIn(st.cats, M.categories, t.dataset.cat, t.checked, lastAlt); findingsChanged('cat'); }
    });
    let lastAlt = false;
    bar.addEventListener('mousedown', (ev) => { lastAlt = ev.altKey; }, true);
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      const open = bar.querySelector('.menu:not([hidden])');
      if (open) { closeMenus(); open.parentElement.querySelector('.ddbtn').focus(); ev.stopImmediatePropagation(); ev.preventDefault(); }
      else if ($('howpop')) { $('howpop').remove(); ev.stopImmediatePropagation(); }
    }, true);
    document.addEventListener('mousedown', (ev) => { if (!ev.target.closest('.dd')) closeMenus(); });

    function setLens(id) {
      if (!LENS_LIST.some((l) => l.id === id) || id === st.lens) return;
      st.lens = id;
      renderBar();
      if (ctx.lensChanged) ctx.lensChanged(id);
      ctx.refocus();
      paint();
      ctx.renderCrumbs();
      redrawPanelForLens();
      touch();
    }
    function redrawPanelForLens() {
      const sel = cy.$(':selected');
      if (sel.nonempty()) ctx.panelFor(sel[0]);
      else ctx.showDefaultPanel();
    }
    function findingsChanged(keepMenu) {
      const openId = keepMenu ? keepMenu : null;
      // re-rendering the bar replaces its controls: put keyboard focus back on the same control
      const a = document.activeElement, focusSel = a && bar.contains(a)
        ? (a.dataset.be != null ? `[data-be="${a.dataset.be}"]` : a.dataset.cat != null ? `[data-cat="${a.dataset.cat}"]` : a.dataset.sev ? `[data-sev="${a.dataset.sev}"]` : a.id ? '#' + a.id : a.dataset.ddall ? `[data-ddall="${a.dataset.ddall}"]` : null)
        : null;
      renderBar();
      if (openId) {
        const d = bar.querySelector(`.dd[data-dd="${openId}"]`);
        if (d) { d.querySelector('.menu').hidden = false; d.querySelector('.ddbtn').setAttribute('aria-expanded', 'true'); }
      }
      if (focusSel) { const el = bar.querySelector(focusSel); if (el) el.focus(); }
      paint();
      ctx.renderCrumbs();
      redraw();
      touch();
    }
    function redraw() {
      const y = panel.scrollTop;
      if (S.redraw) S.redraw(); else ctx.showDefaultPanel();
      panel.scrollTop = y;
    }

    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA'))) return;
      const n = +ev.key;
      if (n >= 1 && n <= LENS_LIST.length) { setLens(LENS_LIST[n - 1].id); ev.preventDefault(); }
    });

    // ------------------------------------------------------------ painting
    const LENS_CLASSES = 'h0 h1 h2 h3 h4 h5 qna qq bz bpie bseed bdim ldim hover';
    function stepOfNode(n, L) {
      if (n.hasClass('frame') || n.hasClass('others')) return null;
      if (n.hasClass('grp')) {
        const gi = n.data('gi');
        if (S.view === 'group') return 'quiet';
        return L.groupStep[gi];
      }
      if (n.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[n.data('ui')];
        if (!u) return null;
        if (u.kind === 'file') return L.fileStep[u.f];
        return unitStat(L, u).step;
      }
      return null;
    }
    function restoreLabels() {
      cy.nodes().forEach((n) => { const l0 = n.data('label0'); if (l0 != null) { n.data('label', l0); n.removeData('label0'); } });
    }
    function setLabel(n, extra) {
      if (n.data('label0') == null) n.data('label0', n.data('label'));
      n.data('label', n.data('label0') + '\n' + extra);
    }

    function blastSelection() {
      if (st.lens !== 'blast') return null;
      const sel = cy.$('node:selected');
      if (sel.empty()) return null;
      const n = sel[0];
      if (n.hasClass('grp')) return { sel: { group: n.data('gi') }, node: n, label: G[n.data('gi')].name };
      if (n.hasClass('frame')) return { sel: { group: n.data('gi') }, node: n, label: G[n.data('gi')].name };
      if (n.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[n.data('ui')];
        if (u.kind === 'file') return { sel: { file: u.f }, node: n, label: fBase[u.f], file: u.f };
        const files = [];
        if (u.kind === 'dir') ctx.eachFile(u.node, (f) => files.push(f)); else files.push(...u.files);
        return { sel: { files }, node: n, label: u.kind === 'dir' ? u.node.path.split('/').pop() + '/' : 'bundle', files };
      }
      return null;
    }

    function paint() {
      // the server / client fill of the Map belongs to the Structure view only (lens colours replace it)
      cy.nodes('.grp').forEach((n) => n.toggleClass('sides', st.lens === 'structure' && S.view === 'overview' && n.data('pServer') + n.data('pClient') > 0));
      if (st.lens === 'arch') {
        cy.batch(() => { cy.nodes().removeClass(LENS_CLASSES); cy.edges().removeClass('lq flag ldim bin'); restoreLabels(); });
        A.paint();
        return;
      }
      if (A) A.clear();
      cy.batch(() => {
        cy.nodes().removeClass(LENS_CLASSES);
        cy.edges().removeClass('lq flag ldim bin');
        restoreLabels();
        if (st.lens === 'structure') return;
        const L = layer();
        cy.nodes().forEach((n) => {
          const s = stepOfNode(n, L);
          if (s == null || s === -2) return;
          if (s === 'quiet') n.addClass('qq');
          else if (s === -1) n.addClass('qna');
          else n.addClass('h' + s);
        });
        if (st.lens !== 'bounds') cy.edges().addClass('lq');
        if (st.lens === 'bounds') paintBounds();
        if (st.lens === 'blast') paintBlast();
      });
      ctx.labels();
    }

    function edgePair(e) {
      const id = e.id();
      if (!(id.startsWith('ge:') || id.startsWith('xe:'))) return null;
      const [, a, b] = id.split(':').map(Number);
      return [a, b];
    }
    function paintBounds() {
      const B = V().boundaries();
      cy.edges().forEach((e) => {
        const p = edgePair(e);
        if (p && B.flaggedKeys.has(p[0] + '>' + p[1])) e.addClass('flag');
        else e.addClass('lq ldim');
      });
      if (S.view === 'group') {
        // ring groups: colour them on the group scale is avoided (two scales in one view); show the flagged ends instead
        cy.nodes('.grp.ring').forEach((n) => {
          const gi = n.data('gi'), g0 = ctx.GV.gi;
          if (!B.flaggedKeys.has(g0 + '>' + gi) && !B.flaggedKeys.has(gi + '>' + g0)) n.addClass('ldim');
        });
      }
    }

    let lastBlast = null;
    function paintBlast() {
      lastBlast = null;
      const bs = blastSelection();
      if (!bs) return;
      const v = V();
      const res = v.dependentsOf(bs.sel, st.depth);
      lastBlast = { bs, res };
      const share = new Map();
      for (const g of res.groups) share.set(g.group, g);
      cy.edges().addClass('ldim');
      if (S.view !== 'group') {
        cy.nodes('.grp').forEach((n) => {
          const gi = n.data('gi');
          n.removeClass('h0 h1 h2 h3 h4 h5 qna qq');
          if (bs.sel.group === gi) { n.data('bsize', Math.max(n.data('size'), 44)); n.addClass('bseed'); return; }
          const x = share.get(gi);
          if (!x) { n.addClass('bz bdim'); return; }
          n.data('bsize', n.data('size'));
          n.addClass('bz bpie');
          n.data('pie', Math.max(3, Math.round(x.share * 100)));
          setLabel(n, pct(x.share));
        });
        const seedNode = bs.sel.group != null ? G[bs.sel.group].node : null;
        if (seedNode) cy.$id(seedNode).incomers('edge').forEach((e) => { if (share.has(e.source().data('gi'))) e.removeClass('ldim').addClass('bin'); });
        return;
      }
      const GV = ctx.GV;
      const per = new Int32Array(GV.units.length);
      for (const f of res.files) { const ui = GV.unitOf.get(f); if (ui != null) per[ui]++; }
      cy.nodes('.unit').forEach((n) => {
        const ui = n.data('ui'), u = GV.units[ui];
        n.removeClass('h0 h1 h2 h3 h4 h5 qna qq');
        if (n.same(bs.node)) { n.data('bsize', Math.max(n.data('size'), 48)); n.addClass('bseed'); return; }
        if (!per[ui]) { n.addClass('bz bdim'); return; }
        const sh = per[ui] / Math.max(1, u.count);
        n.data('bsize', Math.max(n.data('size'), u.kind === 'file' ? 34 : 44));
        n.addClass('bz bpie');
        n.data('pie', Math.max(3, Math.round(sh * 100)));
        if (u.kind !== 'file') setLabel(n, pct(sh));
      });
      cy.nodes('.grp.ring').forEach((n) => {
        const gi = n.data('gi');
        n.removeClass('qq');
        const x = share.get(gi);
        if (!x) { n.addClass('bz bdim'); return; }
        n.data('bsize', n.data('size'));
        n.addClass('bz bpie');
        n.data('pie', Math.max(3, Math.round(x.share * 100)));
        setLabel(n, pct(x.share));
      });
      cy.nodes('.others').addClass('bdim');
      cy.$id('cmp').removeClass('ldim');
    }

    function customFocus(ele) {
      if (st.lens === 'arch') return A.customFocus(ele);
      if (st.lens === 'structure' || !ele || !ele.isNode()) return false;
      if (st.lens === 'blast' && !ele.hasClass('others')) return true;
      // colour lenses: the node colours are the answer, so do not fade other nodes; show only the selection's links
      const own = ele.connectedEdges();
      own.addClass('hl reveal');
      cy.edges().not(own).addClass('faded');
      return true;
    }
    function selectionChanged() {
      if (st.lens === 'blast') { paint(); ctx.renderCrumbs(); }
      touch();
    }

    // ------------------------------------------------------------ legend
    // Ramp with tick labels on the boundaries between steps (min and max at the ends), so every value has a place:
    // a step covers values above its left tick up to and including its right tick. Empty steps (ties) are left out.
    function rampHTML(steps, unit) {
      const z = steps.steps[0], nz = steps.steps.slice(1).filter((s) => s.count > 0);
      let h = '<span class="ramp">';
      if (z.count) h += `<span class="rz" title="Analysed, no findings: ${plural(z.count, unit)}"><i style="background:${RAMP[0]};border-color:${RAMP_LINE[0]}"></i><span>0</span></span>`;
      if (nz.length) {
        const ticks = [nz[0].min].concat(nz.map((s) => s.max));
        h += `<span class="rscale" style="width:${nz.length * 44}px"><span class="rsteps">${nz.map((s, i) => `<i style="background:${RAMP[s.step]};border-color:${RAMP_LINE[s.step]}" title="Step ${s.step} of 5: ${i ? 'over ' + fd(ticks[i]) : 'from ' + fd(ticks[0])} up to ${fd(ticks[i + 1])} · ${plural(s.count, unit)}"></i>`).join('')}</span>`
          + `<span class="ticks">${ticks.map((v, i) => `<span class="${i === 0 ? 'first' : i === ticks.length - 1 ? 'last' : ''}" style="left:${(100 * i) / nz.length}%">${fd(v)}</span>`).join('')}</span></span>`;
      }
      return h + '</span>';
    }
    function legendHTML() {
      if (st.lens === 'structure') return null;
      if (st.lens === 'arch') return A.legendHTML();
      const how = `<button type="button" class="howbtn" data-how="1" aria-expanded="false" aria-label="How this is calculated" title="How this is calculated">How?</button>`;
      if (st.lens === 'blast' && lastBlast) {
        return `<span class="lg-t">Blast radius of <b>${esc(lastBlast.bs.label)}</b></span>
          <span class="li"><span class="sw" style="background:#f2f4f7;border-color:#fff"></span>selection</span>
          <span class="li"><span class="sw pie"></span>share of the node that depends on it</span>
          <span class="li"><span class="sw" style="background:#1e232a;border-color:#5a6572;opacity:.65"></span>not affected</span>${how}`;
      }
      const L = layer();
      const groupScale = S.view !== 'group';
      const steps = groupScale ? L.groupSteps : L.fileSteps;
      const ruleName = st.lens === 'rules' && st.rule && L.detail ? L.detail.spread.name : null;
      const title = (ruleName ? L.detail.spread.kind + ' ' : 'lint ') + 'score per 1k lines';
      const na = `<span class="li"><span class="sw na"></span>${st.lens === 'rules' && st.rule && L.detail && L.detail.spread.kind === 'rule' ? 'not checked by ' + esc(L.detail.spread.backend) : 'not analysed'}</span>`;
      const quiet = S.view === 'group' && st.lens !== 'bounds' ? '<span class="li"><span class="sw" style="background:#1b1f25;border-color:#3a424c"></span>other modules</span>' : '';
      const flag = st.lens === 'bounds' ? '<span class="li"><span class="ln-sw" style="border-color:' + ACCENT + ';border-top-width:3px"></span>flagged: into a finding-heavy module</span>' : '';
      return `<span class="lg-t" title="Colour scale of the ${groupScale ? 'modules' : 'files and folders'}">${title}</span>${rampHTML(steps, groupScale ? 'module' : 'file')}${na}${quiet}${flag}${how}`;
    }
    function howHTML() {
      const F = Q.FORMULAS;
      return `<div class="howpop" id="howpop" role="dialog" aria-label="How this is calculated">
        <b>How this is calculated</b>
        <ul>
          <li>${esc(F.score)}; only the ${esc(filter().rulesets[0])} ruleset is scored (repo rules are never mixed in).</li>
          <li>${esc(F.density)}. Code no selected backend checked is <i>not analysed</i>: hatched, never shown as clean, left out of densities and rankings.</li>
          <li>Colour: zero findings is its own quiet step; non-zero densities are cut into 5 quantile steps, so each step holds about a fifth of the ${S.view === 'group' ? 'files' : 'modules'} with findings. Ranges in the legend are the real values.</li>
          ${st.lens === 'blast' ? `<li>${esc(F.risk)}.</li>` : ''}
          ${st.lens === 'rules' ? `<li>${esc(F.spread)}.</li>` : ''}
          ${st.lens === 'bounds' ? `<li>${esc(F.flag)}.</li>` : ''}
          <li>Java is checked by three backends (PMD, Checkstyle, lizard) and TypeScript by two (ESLint, lizard), so densities are not comparable across languages. Narrow the backend filter to compare like with like.</li>
        </ul></div>`;
    }
    document.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-how]');
      const pop = $('howpop');
      if (b) {
        if (pop) { pop.remove(); b.setAttribute('aria-expanded', 'false'); return; }
        $('legend').insertAdjacentHTML('beforeend', howHTML());
        b.setAttribute('aria-expanded', 'true');
        return;
      }
      if (pop && !ev.target.closest('#howpop')) pop.remove();
    });

    function questionHTML() {
      const l = LENS_LIST.find((x) => x.id === st.lens);
      if (!l || !l.q) return '';
      let extra = '';
      if (st.lens === 'rules' && st.rule) { const d = layer().detail; if (d) extra = ` · coloured by <b>${esc(d.spread.name)}</b>`; }
      return `<div class="lensq"><span class="k">${esc(l.name)}</span>${esc(l.q)}${extra}</div>`;
    }

    // ------------------------------------------------------------ shared HTML pieces
    const swatch = (step) => step == null || step === -2 ? '' : step === -1 ? '<span class="sw na"></span>' : `<span class="sw" style="background:${RAMP[step]};border-color:${RAMP_LINE[step]}"></span>`;
    function sevBar(counts, value, max) {
      const w = [5 * counts.error, 2 * counts.warning, 0.5 * counts.note], tot = w[0] + w[1] + w[2] || 1;
      const width = max > 0 ? Math.max(1.5, (100 * value) / max) : 0;
      return `<span class="sevbar" title="${fmt(counts.error)} errors · ${fmt(counts.warning)} warnings · ${fmt(counts.note)} notes"><span style="width:${width}%">${w.map((x, i) => (x ? `<i style="flex:${x / tot};background:${SEV_COL[i]}"></i>` : '')).join('')}</span></span>`;
    }
    // severity marker: colour plus shape (error square, warning round, note hollow)
    const sevDot = (i, title) => `<i class="sd s${i}" style="--c:${SEV_COL[i]}"${title ? ` title="${esc(title)}"` : ''}></i>`;
    const sevKey = () => `<span class="sevkey">${SEV.map((s, i) => `<span>${sevDot(i)}${s}</span>`).join('')}</span>`;
    // the findings filters that differ from the defaults (baseline ruleset, all severities, backends and categories,
    // tests hidden); empty when nothing differs, so panels do not repeat the defaults under every title
    const filterLine = () => {
      const parts = [];
      if (filter().rulesets[0] !== scoring) parts.push(filter().rulesets[0] + ' ruleset');
      if (st.sev.length < 3) parts.push(st.sev.join(' + ') || 'no severity');
      if (st.backends.length < M.backends.length) parts.push(st.backends.join(', ') || 'no backend');
      if (st.cats.length < M.categories.length) parts.push(st.cats.length + ' of ' + M.categories.length + ' categories');
      if (!S.hideTests) parts.push('tests included');
      return parts.length ? 'Filtered: ' + parts.join(' · ') : '';
    };
    // Where / Rules: the two views of the lint findings, as panel tabs
    const lintTabs = (on) => `<div class="ptabs" role="tablist" aria-label="Lint findings">${[['heat', 'Where'], ['rules', 'Rules']].map(([id, l]) => `<button type="button" role="tab" data-act="llens" data-v="${id}" class="${on === id ? 'on' : ''}" aria-selected="${on === id}">${l}</button>`).join('')}</div>`;
    const sectOpen = (key, def) => (S.sects && S.sects.has(key) ? S.sects.get(key) : !!def);
    const lintLens = () => st.lens === 'heat' || st.lens === 'rules' || st.lens === 'bounds';
    const empty = (msg) => `<div class="emptyst">${msg || 'No findings match the filters.'}${findingsFiltered() ? ' <button type="button" class="linkbtn" data-act="lreset">Reset filters</button>' : ''}</div>`;
    const fileName = (f, max) => `<span class="fn">${esc(fBase[f])}</span><span class="fp mono">${esc(ctx.shortDir(fDir[f], max || 52))}</span>`;
    // column header for a ranked list (.hlist): names the bold value and the grey value at the right of each row
    const colHead = (val, aux, name) => `<div class="hhead" aria-hidden="true"><span class="nm">${name || ''}</span><span class="val">${val || ''}</span><span class="aux">${aux || ''}</span></div>`;
    // a size floor on a density ranking, shown as a removable chip with what it hides
    function floorChip(key, on, min, hidden, what) {
      return on
        ? `<button type="button" class="fchip on" data-act="lset" data-k="${key}" data-v="false" title="Densities of small ${what}s are noisy, so ${what}s under ${fmt(min)} analysed lines are left out of this ranking. Click to remove the floor.">at least ${short(min)} lines · hides ${plural(hidden, what)}<span class="x" aria-hidden="true">×</span></button>`
        : `<button type="button" class="fchip" data-act="lset" data-k="${key}" data-v="true" title="Leave ${what}s under ${fmt(min)} analysed lines out of this ranking">+ hide ${what}s under ${short(min)} lines</button>`;
    }
    function seg(name, value, options) {
      return `<span class="mseg" role="group">${options.map(([v, l]) => `<button type="button" data-act="lset" data-k="${name}" data-v="${v}" class="${String(value) === String(v) ? 'on' : ''}" aria-pressed="${String(value) === String(v)}">${l}</button>`).join('')}</span>`;
    }

    // ------------------------------------------------------------ findings section (detail panels, every lens)
    function coverageLine(f) {
      const cov = Q.coverage(f);
      if (!cov.length) return `<div class="na-box"><span class="sw na"></span><div><b>Not analysed.</b> No lint backend checks ${esc(langName(f))} files, so this file has no findings because nobody looked, not because it is clean.</div></div>`;
      const sel = new Set(filter().rulesets);
      const other = cov.filter((c) => !sel.has(c.ruleset));
      const names = cov.filter((c) => sel.has(c.ruleset)).map((c) => `<span class="cov${sel.has(c.ruleset) && st.backends.indexOf(c.backend) >= 0 ? '' : ' off'}" title="${esc(c.tool || c.backend)} · ${esc(c.ruleset)}${c.partial ? ' · partial run: may have skipped this file' : ''}">${esc(c.backend)}${c.ruleset !== scoring ? '<small>' + esc(c.ruleset) + '</small>' : ''}${c.partial ? '<small>partial</small>' : ''}</span>`).join(', ');
      return `<div class="covline"><span class="k">Checked by</span>${names || '<span class="cov off">no run of this ruleset</span>'}${other.length ? `<span class="covother" title="Runs of other rulesets; not part of these numbers">${esc(other[0].ruleset)}: ${esc([...new Set(other.map((c) => c.backend + (c.partial ? ' (partial)' : '')))].join(', '))}</span>` : ''}</div>`;
    }
    function statsRow(s, scaleNote) {
      return `<div class="fstats">
        <div><div class="v">${fmt(s.findings)}</div><div class="k">findings</div></div>
        <div><div class="v">${fs(s.score)}</div><div class="k">lint score</div></div>
        <div><div class="v">${swatch(s.step)}${fd(s.density)}</div><div class="k">lint score per 1k lines${scaleNote ? ' · ' + scaleNote : ''}</div></div>
        <div class="sevcounts">${sevCountsHTML(s.counts)}</div>
      </div>`;
    }
    const sevCountsHTML = (c) => SEV.map((x, i) => `<span class="${c[x] ? '' : 'zero'}">${sevDot(i)}${fmt(c[x])} ${x}${c[x] === 1 ? '' : 's'}</span>`).join('');
    // one line: findings, severities, lint score per 1k lines
    const lintLine = (s) => `${plural(s.findings, 'finding')} · ${s.counts.error ? `<b class="err">${plural(s.counts.error, 'error')}</b> · ` : ''}${fd(s.density)} per 1k lines`;
    // A file's findings by rule: worst severity first, then most findings. Inside a rule, identical messages are
    // shown once with their count and their lines as links to the hosted source.
    const RULES_SHOWN = 8, MSGS_SHOWN = 6, LINES_SHOWN = 24;
    function lineLinks(f, lines) {
      const link = (l) => { const url = Q.sourceUrl(f, l); return `<a class="ln"${url ? ` href="${esc(url)}" target="_blank" rel="noopener" title="Open line ${l} in the hosted repository"` : ''}>L${l}</a>`; };
      const head = lines.slice(0, LINES_SHOWN).map(link).join('');
      if (lines.length <= LINES_SHOWN) return head;
      return head + `<span class="clip" hidden>${lines.slice(LINES_SHOWN).map(link).join('')}</span><button type="button" class="linkbtn" data-act="lunclip">show all ${fmt(lines.length)}</button>`;
    }
    function ruleGroupsHTML(f, rules) {
      rules = rules.slice().sort((a, b) => SEV.indexOf(a.severity) - SEV.indexOf(b.severity) || b.count - a.count || a.lines[0] - b.lines[0] || (a.name < b.name ? -1 : 1));
      const one = (r) => {
        const sevI = SEV.indexOf(r.severity);
        const byMsg = new Map();
        for (const it of r.items) { let m = byMsg.get(it.message); if (!m) byMsg.set(it.message, (m = { message: it.message, lines: [] })); m.lines.push(it.line); }
        const msgs = [...byMsg.values()];
        for (const m of msgs) m.lines = [...new Set(m.lines)].sort((a, b) => a - b);
        msgs.sort((a, b) => b.lines.length - a.lines.length || a.lines[0] - b.lines[0]);
        const msgHTML = (m) => `<div class="fm"><div class="msg">${esc(m.message)}${m.lines.length > 1 ? ` <span class="mc">×${fmt(m.lines.length)}</span>` : ''}</div><div class="lns">${lineLinks(f, m.lines)}</div></div>`;
        const shown = msgs.slice(0, MSGS_SHOWN).map(msgHTML).join('');
        const rest = msgs.length > MSGS_SHOWN ? `<div class="clip" hidden>${msgs.slice(MSGS_SHOWN).map(msgHTML).join('')}</div><button type="button" class="linkbtn" data-act="lunclip">show all ${fmt(msgs.length)} messages</button>` : '';
        const lines = [...new Set(r.lines)].sort((a, b) => a - b);
        return `<details class="rulegrp"><summary>${sevDot(sevI, r.severity)}<span class="rn">${esc(r.name)}</span><span class="rc">${r.count > 1 ? '×' + r.count : ''}</span><span class="rm">${esc(r.backend)} · ${esc(r.category)}${r.ruleset !== scoring ? ' · ' + esc(r.ruleset) : ''} · ${msgs.length > 1 ? fmt(msgs.length) + ' messages · ' : ''}L${lines.slice(0, 6).join(', ')}${lines.length > 6 ? '…' : ''}</span></summary>
          <div class="fis">${shown}${rest}${r.url ? `<a class="docs" href="${esc(r.url)}" target="_blank" rel="noopener">Rule documentation ↗</a>` : ''}</div></details>`;
      };
      const head = rules.slice(0, RULES_SHOWN).map(one).join('');
      if (rules.length <= RULES_SHOWN) return head;
      if (st.fileRulesAll) return head + rules.slice(RULES_SHOWN).map(one).join('') + `<button type="button" class="linkbtn morerules" data-act="lset" data-k="fileRulesAll" data-v="false">Show the first ${RULES_SHOWN} rules</button>`;
      return head + `<button type="button" class="linkbtn morerules" data-act="lset" data-k="fileRulesAll" data-v="true">Show all ${fmt(rules.length)} rules</button>`;
    }
    function findingsHTML(t) {
      const v = V(), L = v.heat;
      if (t.file != null) {
        const f = t.file, x = v.file(f);
        const cyc = v.dependents().cycleSize[f];
        let h = `<h2>Lint findings <span>${esc(filterLine())}</span></h2>`;
        if (!x.visible) return h + '<div class="note">Hidden by the test filter.</div>';
        if (!x.analysed) {
          h += coverageLine(f);
          if (Q.coverage(f).length) h += '<div class="na-box"><span class="sw na"></span><div><b>Not analysed under the current filters.</b> The backends that check this file are filtered out.</div></div>';
          return h;
        }
        h += `<div class="lintline"><span class="big">${fmt(x.findings)}</span> ${x.findings === 1 ? 'finding' : 'findings'} <span class="sevcounts">${sevCountsHTML(x.counts)}</span><span class="aux" title="Lint score: errors weigh 5, warnings 2, notes 0.5">lint score ${fs(x.score)} · ${fd(x.density)} per 1k lines</span></div>`;
        h += coverageLine(f);
        // the architecture section already names the import cycle
        if (cyc > 1 && !A) h += `<div class="cycnote"><span class="badge cycle">in a cycle of ${fmt(cyc)} files</span> Every file in this import cycle reaches every other one.</div>`;
        const rules = v.fileFindings(f);
        if (!rules.length) {
          const all = v.fileFindings(f, { all: true }).reduce((s, r) => s + r.count, 0);
          h += all ? empty(`No findings match the filters; ${plural(all, 'finding')} hidden.`) : '<div class="emptyst ok">No findings. Every selected backend checked this file.</div>';
          return h;
        }
        return h + `<div class="rulegrps">${ruleGroupsHTML(f, rules)}</div>`;
      }
      let s, files, scaleNote = 'files';
      if (t.group != null) { s = L.groups[t.group]; files = groupFiles(t.group); scaleNote = 'modules'; }
      else { files = t.files; s = L.aggregate(files); }
      // folded (module and folder panels): one summary line that opens into the details, open in the lint lenses
      if (t.fold) {
        const body = s && s.files ? groupFindingsBody(s, files, scaleNote) : '<div class="note">No visible files.</div>';
        const line = !s || !s.files ? 'no visible files' : s.density == null ? 'not analysed' : lintLine(s);
        return `<details class="sect lintsect" data-sect="lint"${sectOpen('lint', lintLens()) ? ' open' : ''}><summary>Lint findings <span>${line}</span></summary>${filterLine() ? `<div class="note">${esc(filterLine())}</div>` : ''}${body}</details>`;
      }
      const h = `<h2>Lint findings <span>${esc(filterLine())}</span></h2>`;
      if (!s || s.files === 0) return h + '<div class="note">No visible files.</div>';
      return h + groupFindingsBody(s, files, scaleNote);
    }
    function groupFindingsBody(s, files, scaleNote) {
      const L = V().heat;
      let h = statsRow(s, scaleNote);
      h += `<div class="note">${fmt(s.filesWithFindings)} of ${plural(s.analysedFiles, 'analysed file')} have findings${s.notAnalysedFiles ? `; <b>${plural(s.notAnalysedFiles, 'file')}</b> (${short(s.notAnalysedCode)} lines) not analysed${notAnalysedLangs(files)}` : ''}.</div>`;
      const top = [];
      for (const f of files) if (L.analysed[f] && L.fileCount[f] && !fGen[f]) top.push(f);
      top.sort((a, b) => L.fileScore[b] - L.fileScore[a] || a - b);
      if (!top.length) return h + (s.analysedFiles ? empty() : '');
      const max = L.fileScore[top[0]];
      h += `<h2>Files with the highest lint score</h2><div class="hlist">${colHead('lint score', 'findings')}${top.slice(0, 8).map((f) => `<div class="hrow" data-act="file" data-f="${f}">${swatch(L.fileStep[f])}<span class="nm">${fileName(f, 40)}</span><span class="val">${fs(L.fileScore[f])}</span><span class="aux">${fmt(L.fileCount[f])}</span>${sevBar(sevCounts(L, f), L.fileScore[f], max)}</div>`).join('')}</div>`;
      const rules = topRules(top);
      if (rules.length) h += `<h2>Most frequent rules here</h2><div class="hlist">${colHead('findings')}${rules.slice(0, 6).map((r) => `<div class="hrow" data-act="rule" data-k="r:${r.rule}"><span class="nm"><span class="fn">${esc(r.name)}</span><span class="fp">${esc(r.backend)} · ${esc(r.category)}</span></span><span class="val">${fmt(r.count)}</span><span class="aux"></span></div>`).join('')}</div>`;
      return h;
    }
    const sevCounts = (L, f) => ({ error: L.fileSev[f * 3], warning: L.fileSev[f * 3 + 1], note: L.fileSev[f * 3 + 2] });

    // "Show on graph" beside the Used by heading of file and module panels: shows what depends on it on the graph (the
    // blast radius lens, left again with the same switch)
    let blastFrom = null;
    const blastSwitch = (on) => `<button type="button" class="swbtn${on ? ' on' : ''}" data-act="lblast" aria-pressed="${on}" title="${on ? 'Back to the previous view' : 'Colour the graph by what depends on this'}"><span class="track" aria-hidden="true"></span>Show on graph</button>`;
    /** The "Show on graph" switch for the Used by heading of a file or module panel; '' when nothing depends on it. */
    function blastSwitchHTML(t) {
      const v = V();
      let all;
      if (t.file != null) all = v.dependents().transitive[t.file];
      else if (t.group != null) all = v.dependentsOf({ group: t.group }, 1).total;
      else return '';
      return all ? blastSwitch(st.lens === 'blast') : '';
    }
    function notAnalysedLangs(files) {
      const L = V().heat, m = new Map();
      for (const f of files) if (!L.analysed[f] && !(S.hideTests && fTest[f])) m.set(langName(f), (m.get(langName(f)) || 0) + 1);
      const list = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([l, n]) => `${esc(l)} ${fmt(n)}`);
      return list.length ? ` (${list.join(', ')})` : '';
    }
    function topRules(files) {
      const v = V(), m = new Map();
      for (const f of files.slice(0, 400)) for (const r of v.fileFindings(f)) {
        const e = m.get(r.rule) || { rule: r.rule, name: r.name, backend: r.backend, category: r.category, count: 0 };
        e.count += r.count; m.set(r.rule, e);
      }
      return [...m.values()].sort((a, b) => b.count - a.count || a.rule - b.rule);
    }

    // ------------------------------------------------------------ default panels
    function defaultPanel() {
      if (st.lens === 'structure') return false;
      if (st.lens === 'arch') return A.defaultPanel();
      S.edgePanel = null;
      S.redraw = () => defaultPanel();
      if (st.lens === 'heat') heatPanel();
      else if (st.lens === 'blast') blastPanel();
      else if (st.lens === 'rules') { if (st.rule) rulePanel(); else rulesPanel(); }
      else bounds();
      return true;
    }
    // a panel title; the item's type, when it has one, starts the muted line below it ("module · …")
    function head(type, title, sub) {
      const s = [type ? esc(type) : '', sub].filter(Boolean).join(' · ');
      return `<div class="lhead"><h1>${title}</h1>${s ? `<div class="sub">${s}</div>` : ''}</div>`;
    }

    function heatPanel() {
      const v = V(), L = v.heat;
      if (S.view === 'group' && ctx.GV) return heatGroupPanel(ctx.GV.gi);
      const sum = v.summary();
      const withF = L.groups.reduce((s, g) => s + g.filesWithFindings, 0);
      const naPct = sum.files ? sum.notAnalysed.files / sum.files : 0;
      const naCode = sum.code ? sum.notAnalysed.code / sum.code : naPct;
      let h = lintTabs('heat') + head('', 'Where do findings sit?', esc(filterLine()));
      h += `<div class="stats">
        <div><div class="v">${fmt(sum.findings)}</div><div class="k">findings</div></div>
        <div><div class="v">${fd(sum.density)}</div><div class="k">lint score per 1k lines</div></div>
        <div><div class="v">${fmt(withF)} <small>of ${short(sum.analysedFiles)}</small></div><div class="k">files with findings</div></div>
      </div>`;
      if (sum.notAnalysed.files) {
        const I = D.ignored && D.ignored.files ? D.ignored : null;
        h += `<details class="naline" data-sect="nalint"${sectOpen('nalint') ? ' open' : ''}><summary><span class="sw na"></span>${pct(naCode)} of code not linted</summary>
          <div class="note">No selected lint backend checks these languages, so they are hatched on the graph and never counted as clean:</div>
          <div class="nalangs">${sum.notAnalysed.byLang.map((x) => `<span>${esc(x.lang)} <b>${fmt(x.files)}</b></span>`).join('')}</div>
          ${I ? `<div class="note">Not in any number either: ${plural(I.files, 'file')} (${short(I.loc)} lines) left out by ${esc(I.source)}, listed under Left out on the Map.</div>` : ''}</details>`;
      }
      if (!sum.findings) { setPanelH(h + empty()); return; }
      const by = st.heatGroupSort, T = Q.THRESHOLDS;
      const gFloor = by === 'density' && st.heatGroupFloor;
      // feature groups only: the files without one are not a feature and get a line of their own below
      const groups = v.hotGroups({ by, limit: 1000, minCode: gFloor ? T.groupDensityMinCode : 0 }).filter((g) => !g.unassigned);
      const gHidden = by === 'density' ? v.hotGroups({ by, limit: 1000 }).filter((g) => !g.unassigned).length - groups.length : 0;
      const nf = L.aggregate(Array.from(groupFiles(UN)).filter((f) => !fGen[f]));
      const shown = st.heatGroupsAll ? groups : groups.slice(0, 10);
      const maxG = Math.max(...groups.map((g) => g[by] || 0), 0);
      h += `<h2>${by === 'density' ? 'Modules with the densest findings' : 'Modules with the highest lint score'} ${seg('heatGroupSort', by, [['density', 'per 1k'], ['score', 'total']])}</h2>${sevKey()}
        ${by === 'density' ? `<div class="floors">${floorChip('heatGroupFloor', gFloor, T.groupDensityMinCode, gHidden, 'module')}</div>` : ''}
        <div class="hlist">${colHead(by === 'density' ? 'per 1k lines' : 'lint score', by === 'density' ? 'score' : 'per 1k')}${shown.map((g) => `<div class="hrow" data-act="group" data-g="${g.group}">${swatch(g.step)}<span class="nm"><span class="fn">${esc(G[g.group].name)}</span><span class="fp">${short(g.analysedCode)} lines${g.notAnalysedFiles ? ' · ' + fmt(g.notAnalysedFiles) + ' not analysed' : ''}</span></span><span class="val">${by === 'density' ? fd(g.density) : short(g.score)}</span><span class="aux">${by === 'density' ? short(g.score) : fd(g.density)}</span>${sevBar(g.counts, g[by], maxG)}</div>`).join('')}</div>
        <div class="listfoot"><span>${plural(groups.length, 'module')} with analysed code</span>${groups.length > 10 ? `<button type="button" class="linkbtn" data-act="lset" data-k="heatGroupsAll" data-v="${!st.heatGroupsAll}">${st.heatGroupsAll ? 'Show top 10' : 'Show all ' + groups.length}</button>` : ''}</div>`;
      if (nf.density != null && nf.findings) h += `<div class="hlist lnote"><div class="hrow" data-act="group" data-g="${UN}" title="Files without a module (config, templates, CI, scripts, docs, tests, other; generated code left out). Not ranked as a module.">${swatch(nf.step)}<span class="nm"><span class="fn">Not a feature <small class="cnt">not ranked</small></span><span class="fp">${short(nf.analysedCode)} lines · config, templates, CI, scripts, ...</span></span><span class="val">${by === 'density' ? fd(nf.density) : short(nf.score)}</span><span class="aux">${by === 'density' ? short(nf.score) : fd(nf.density)}</span></div></div>`;
      if (by === 'density' && !gFloor) h += `<div class="note">Small modules can top this list: check the line count. Tooling modules (scripts, CI config) are often small and dense.</div>`;
      const fby = st.heatFileSort;
      const fFloor = fby === 'density' && st.heatFileFloor;
      const files = v.hotFiles({ by: fby, limit: st.heatFilesMore ? 60 : 10, minCode: fFloor ? T.densityMinCode : 0 });
      const fHidden = fby === 'density' ? v.hotFiles({ by: fby, limit: 1e9, minCode: 0 }).length - v.hotFiles({ by: fby, limit: 1e9, minCode: T.densityMinCode }).length : 0;
      const maxF = Math.max(...files.map((r) => r[fby]), 0);
      h += `<h2>${fby === 'score' ? 'Files with the highest lint score' : 'Files with the densest findings'} ${seg('heatFileSort', fby, [['score', 'total'], ['density', 'per 1k']])}</h2>
        ${fby === 'density' ? `<div class="floors">${floorChip('heatFileFloor', fFloor, T.densityMinCode, fHidden, 'file')}</div>` : ''}
        <div class="hlist">${colHead(fby === 'score' ? 'lint score' : 'per 1k lines', 'findings')}${files.map((r) => `<div class="hrow" data-act="file" data-f="${r.file}">${swatch(L.fileStep[r.file])}<span class="nm">${fileName(r.file, 46)}</span><span class="val">${fby === 'score' ? fs(r.score) : fd(r.density)}</span><span class="aux">${fmt(r.findings)}</span>${sevBar(sevCounts(L, r.file), r[fby], maxF)}</div>`).join('') || empty()}</div>
        <div class="listfoot"><span>production files, generated code left out</span>${files.length >= 10 ? `<button type="button" class="linkbtn" data-act="lset" data-k="heatFilesMore" data-v="${!st.heatFilesMore}">${st.heatFilesMore ? 'Show 10' : 'Show 60'}</button>` : ''}</div>`;
      setPanelH(h);
    }
    function heatGroupPanel(gi) {
      const v = V(), L = v.heat, GV = ctx.GV, s = L.groups[gi];
      let h = lintTabs('heat') + head('module', esc(G[gi].name), esc(filterLine()));
      h += `<div class="actions"><button class="btn" data-act="overview">← All modules</button><button class="btn" data-act="lstruct" data-g="${gi}">Module details</button></div>`;
      h += statsRow(s, 'modules');
      h += `<div class="note">${fmt(s.filesWithFindings)} of ${plural(s.analysedFiles, 'analysed file')} have findings${s.notAnalysedFiles ? `; ${plural(s.notAnalysedFiles, 'file')} not analysed${notAnalysedLangs(groupFiles(gi))}` : ''}. Inside the module, nodes use the file scale in the legend.</div>`;
      const units = GV.units.filter((u) => u.kind !== 'file').map((u) => ({ u, s: unitStat(L, u) })).filter((x) => x.s.findings > 0).sort((a, b) => b.s.score - a.s.score);
      if (units.length) {
        const max = units[0].s.score;
        h += `<h2>Folders with the highest lint score</h2>${sevKey()}<div class="hlist">${colHead('lint score', 'per 1k')}${units.slice(0, 10).map(({ u, s: x }) => `<div class="hrow" data-act="unit" data-u="${u.i}">${swatch(x.step)}<span class="nm" title="${esc(u.kind === 'dir' ? u.node.path + '/' : u.dir + '/')}"><span class="fn">${esc(ctx.unitTitle(u))} <small class="cnt">${fmt(u.count)} files</small></span><span class="fp mono">${esc(ctx.shortDir(u.kind === 'dir' ? u.node.path : u.dir, 52))}</span></span><span class="val">${fs(x.score)}</span><span class="aux">${fd(x.density)}</span>${sevBar(x.counts, x.score, max)}</div>`).join('')}</div>`;
      }
      const top = [];
      for (const f of groupFiles(gi)) if (L.analysed[f] && L.fileCount[f] && !fGen[f]) top.push(f);
      top.sort((a, b) => L.fileScore[b] - L.fileScore[a] || a - b);
      if (!top.length) { setPanelH(h + empty()); return; }
      const max = L.fileScore[top[0]];
      h += `<h2>Files with the highest lint score</h2><div class="hlist">${colHead('lint score', 'findings')}${top.slice(0, 15).map((f) => `<div class="hrow" data-act="file" data-f="${f}">${swatch(L.fileStep[f])}<span class="nm">${fileName(f, 46)}</span><span class="val">${fs(L.fileScore[f])}</span><span class="aux">${fmt(L.fileCount[f])}</span>${sevBar(sevCounts(L, f), L.fileScore[f], max)}</div>`).join('')}</div>`;
      setPanelH(h);
    }
    function setPanelH(html) { ctx.setPanel(html); }

    // ---- blast radius
    function riskRowHTML(r, rank, max) {
      const cyc = r.cycleSize > 1 ? `<span class="badge cycle" title="In an import cycle of ${fmt(r.cycleSize)} files: they all share the same transitive dependents">cycle ${short(r.cycleSize)}</span>` : '';
      return `<div class="rrow" data-act="file" data-f="${r.file}">
        <span class="rk">${rank}</span>
        <span class="nm"><span class="fn" title="${esc(fPath[r.file])}">${esc(fBase[r.file])}</span>${cyc}<span class="fp">${esc(G[r.group].name)} · <span class="mono">${esc(ctx.shortDir(fDir[r.file], 40))}</span></span></span>
        <span class="rv">${r.risk.toFixed(1)}</span>
        <span class="mini" title="Score percentile ${pct(r.pScore)} · reach percentile ${pct(r.pDependents)}"><span><i style="width:${100 * r.pScore}%"></i></span><span class="r"><i style="width:${100 * r.pDependents}%"></i></span></span>
        <span class="meta">score <b>${fs(r.score)}</b> · <b>${fmt(r.direct)}</b> direct · <b>${fmt(r.transitive)}</b> transitive dependents</span>
      </div>`;
    }
    function blastPanel() {
      const v = V();
      const rows = v.risk();
      // generated files are left out of the ranking as in Heat (they still count as dependents of what they import)
      const genOut = v.risk({ generated: true }).length - rows.length;
      const dep = v.dependents();
      const inGroup = S.view === 'group' && ctx.GV ? ctx.GV.gi : null;
      let ranked = rows.map((r, i) => ({ r, rank: i + 1 }));
      if (inGroup != null) ranked = ranked.filter((x) => x.r.group === inGroup);
      let maxCyc = 0;
      for (let f = 0; f < dep.cycleSize.length; f++) if (dep.cycleSize[f] > maxCyc) maxCyc = dep.cycleSize[f];
      let h = head('', inGroup != null ? 'Riskiest files in ' + esc(G[inGroup].name) : 'Which problem files does the most code depend on?', esc(filterLine()));
      h += `<div class="formula"><b>risk</b> = 100 × √(score percentile × reach percentile)<br><b>reach</b> = mean of the percentiles of direct and transitive dependents<div class="note">Over ${fmt(rows.length)} production files with findings${genOut ? `; ${plural(genOut, 'generated file')} with findings left out` : ''}. Select a file or module to see what depends on it.</div></div>`;
      if (maxCyc > 50) h += `<div class="note">${fmt(maxCyc)} files form one import cycle and share the same transitive dependents, so direct dependents also count: they still separate heavily used files inside the cycle.</div>`;
      if (!ranked.length) { setPanelH(h + empty(inGroup != null ? 'No production file in this module has findings under the filters.' : undefined)); return; }
      h += `<h2>Riskiest files <span>risk · <i class="k1"></i>score <i class="k2"></i>reach</span></h2><div class="rlist">${ranked.slice(0, st.riskLimit).map((x) => riskRowHTML(x.r, x.rank)).join('')}</div>
        <div class="listfoot"><span>production files, generated code left out</span></div>`;
      if (ranked.length > st.riskLimit) h += `<button class="btn showmore" data-act="lset" data-k="riskLimit" data-v="${st.riskLimit + 50}">Show 50 more of ${fmt(ranked.length - st.riskLimit)}</button>`;
      h += `<div class="foot">Transitive dependents computed in ${fmt(dep.ms)} ms</div>`;
      setPanelH(h);
    }
    function blastSelectionPanel() {
      const v = V();
      const lb = lastBlast;
      if (!lb) return false;
      const { bs, res } = lb;
      S.edgePanel = null;
      S.redraw = () => { if (!blastSelectionPanel()) ctx.showDefaultPanel(); };
      const dep = v.dependents();
      let title, sub, stats = '', own = '';
      if (bs.file != null) {
        const f = bs.file, cyc = dep.cycleSize[f];
        const rows = v.risk(), ri = rows.findIndex((r) => r.file === f);
        title = esc(fBase[f]); sub = `<span class="mono">${esc(fPath[f])}</span>${fGen[f] ? ' <span class="badge gen">generated</span>' : ''}`;
        stats = `<div class="stats">
          <div><div class="v">${fmt(dep.direct[f])}</div><div class="k">direct dependents</div></div>
          <div><div class="v">${fmt(dep.transitive[f])}</div><div class="k">transitive dependents</div></div>
          <div><div class="v">${ri >= 0 ? rows[ri].risk.toFixed(1) : '–'}</div><div class="k">${ri >= 0 ? 'risk · rank ' + fmt(ri + 1) + ' of ' + fmt(rows.length) : 'not ranked (' + (fGen[f] ? 'generated code' : fTest[f] ? 'test file' : 'no findings') + ')'}</div></div></div>
          ${cyc > 1 ? `<div class="cycnote"><span class="badge cycle">in a cycle of ${fmt(cyc)} files</span> All of them reach each other, so they share one transitive count.</div>` : ''}`;
        own = findingsHTML({ file: f });
      } else if (bs.sel.group != null) {
        const gi = bs.sel.group;
        title = esc(G[gi].name); sub = 'module';
        own = findingsHTML({ group: gi });
      } else {
        title = esc(bs.label); sub = `${plural(bs.files.length, 'file')}`;
        own = findingsHTML({ files: bs.files });
      }
      const depthSeg = seg('depth', st.depth === Infinity ? 'all' : st.depth, [[1, 'Direct'], [2, '2 steps'], ['all', 'All']]);
      let h = head('', title, sub) + `<div class="actions">${blastSwitch(true)}</div>` + stats;
      h += `<div class="blasthead"><div class="big"><b>${fmt(res.total)}</b> ${res.total === 1 ? 'file' : 'files'} in <b>${fmt(res.groupsAffected)}</b> ${res.groupsAffected === 1 ? 'module depends' : 'modules depend'} on this</div><div class="depth"><span>Depth</span>${depthSeg}</div></div>`;
      if (res.groups.length) {
        const max = res.groups[0].affected;
        h += `<h2>Affected modules</h2><div class="hlist">${colHead('share', 'files')}${res.groups.slice(0, 25).map((g) => `<div class="hrow" data-act="group" data-g="${g.group}"><span class="nm"><span class="fn">${esc(G[g.group].name)}</span><span class="fp">${fmt(g.affected)} of ${fmt(g.files)} files</span></span><span class="val">${pct(g.share)}</span><span class="aux">${fmt(g.affected)}</span><span class="sharebar"><i style="width:${(100 * g.affected) / max}%"></i></span></div>`).join('')}</div>${res.groups.length > 25 ? `<div class="note">+${res.groups.length - 25} more modules</div>` : ''}`;
      } else h += '<div class="emptyst">Nothing depends on this under the current edge filters.</div>';
      h += own;
      if (bs.file != null) h += `<div class="actions"><button class="btn" data-act="lfile" data-f="${bs.file}">Dependencies and usages</button></div>`;
      ctx.setPanel(h);
      return true;
    }

    // ---- rule spread
    const LABEL_TXT = { local: 'Local', spread: 'Spread', systemic: 'Systemic' };
    function spreadGlyph(r) {
      const g = r.eligibleGroups ? r.groups / r.eligibleGroups : 0;
      return `<span class="glyph" title="${fmt(r.groups)} of ${fmt(r.eligibleGroups)} modules it could hit · top module holds ${pct(r.topShare)}"><span class="g1"><i style="width:${100 * g}%"></i></span><span class="g2"><i style="width:${100 * r.topShare}%"></i></span></span><span class="gtxt">${r.groups}/${r.eligibleGroups}</span>`;
    }
    function ruleRow(r) {
      return `<div class="srow" data-act="rule" data-k="${r.key}">
        <span class="fn" title="${esc(r.name)}">${esc(r.name)}</span><span class="val">${fmt(r.count)}</span>
        <span class="fp">${r.kind === 'rule' ? esc(r.backend) + ' · ' + esc(r.category) : fmt(r.rules) + ' rules'}</span>${spreadGlyph(r)}<span class="lbl l-${r.label}">${LABEL_TXT[r.label]}</span>
      </div>`;
    }
    function rulesPanel() {
      const v = V(), sp = v.ruleSpread();
      const list0 = st.ruleTab === 'rules' ? sp.rules : sp.categories;
      const counts = { all: list0.length, local: 0, spread: 0, systemic: 0 };
      for (const r of list0) counts[r.label]++;
      const T = Q.THRESHOLDS;
      let h = lintTabs('rules') + head('', 'Is a rule a local problem or a systemic one?', esc(filterLine()));
      h += `<div class="rctl">${seg('ruleTab', st.ruleTab, [['rules', 'Rules ' + sp.rules.length], ['categories', 'Categories ' + sp.categories.length]])}</div>`;
      h += `<div class="rctl">${seg('ruleLabel', st.ruleLabel, [['all', 'All ' + counts.all], ['local', 'Local ' + counts.local], ['spread', 'Spread ' + counts.spread], ['systemic', 'Systemic ' + counts.systemic]])}</div>`;
      if (st.ruleTab === 'rules') {
        h += `<div class="rctl"><input type="search" id="ruleq" placeholder="Filter rules" value="${esc(st.ruleQuery)}" aria-label="Filter rules" autocomplete="off" spellcheck="false">
          <select id="rulecat" aria-label="Category"><option value="">All categories</option>${M.categories.map((c) => `<option value="${esc(c)}"${st.ruleCat === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>
          <select id="rulesort" aria-label="Sort"><option value="count"${st.ruleSort === 'count' ? ' selected' : ''}>Most findings</option><option value="groups"${st.ruleSort === 'groups' ? ' selected' : ''}>Most modules</option><option value="score"${st.ruleSort === 'score' ? ' selected' : ''}>Highest score</option></select></div>`;
      }
      h += `<details class="how"><summary>How the labels are set</summary><ul>
        <li><span class="lbl l-local">Local</span>: the top module holds at least ${pct(T.local.topShareAtLeast)} of the findings, or at most ${T.local.groupsAtMost} modules are affected.</li>
        <li><span class="lbl l-systemic">Systemic</span>: at least ${pct(T.systemic.groupShareAtLeast)} of the modules the rule could hit are affected and the top module holds under ${pct(T.systemic.topShareBelow)}.</li>
        <li><span class="lbl l-spread">Spread</span>: everything in between.</li>
        <li>"Could hit" = modules with code checked by the rule's backend (for a category: any analysed code). The glyph shows modules affected of those (top bar) and the top module's share (bottom bar).</li></ul></details>`;
      h += `<div class="srow shead"><span class="fn">${st.ruleTab === 'rules' ? 'rule' : 'category'} <span class="ghd">· bars: modules hit of those it could hit, top module's share</span></span><span class="val">findings</span></div><div id="rulelist" class="slist"></div>`;
      setPanelH(h);
      drawRuleList();
      const q = $('ruleq');
      if (q) q.addEventListener('input', () => { st.ruleQuery = q.value; st.ruleLimit = RULE_ROWS; drawRuleList(); });
      const c = $('rulecat');
      if (c) c.addEventListener('change', () => { st.ruleCat = c.value; drawRuleList(); });
      const so = $('rulesort');
      if (so) so.addEventListener('change', () => { st.ruleSort = so.value; drawRuleList(); });
    }
    const RULE_ROWS = 25;
    function drawRuleList() {
      const box = $('rulelist');
      if (!box) return;
      // the first page is RULE_ROWS rules (the state's initial 60 predates the panel diet)
      if (st.ruleLimit === 60) st.ruleLimit = RULE_ROWS;
      const sp = V().ruleSpread();
      let list = (st.ruleTab === 'rules' ? sp.rules : sp.categories).slice();
      if (st.ruleLabel !== 'all') list = list.filter((r) => r.label === st.ruleLabel);
      if (st.ruleTab === 'rules') {
        const q = st.ruleQuery.trim().toLowerCase();
        if (q) list = list.filter((r) => r.name.toLowerCase().includes(q) || r.backend.toLowerCase().includes(q));
        if (st.ruleCat) list = list.filter((r) => r.category === st.ruleCat);
        const k = st.ruleSort;
        list.sort((a, b) => b[k] - a[k] || b.count - a.count || (a.name < b.name ? -1 : 1));
      }
      setTimeout(() => box.querySelectorAll('[data-act]:not(button)').forEach((el) => { el.tabIndex = 0; el.setAttribute('role', 'button'); }));
      box.innerHTML = list.length ? list.slice(0, st.ruleLimit).map(ruleRow).join('') + (list.length > st.ruleLimit ? `<button class="btn showmore" data-act="lset" data-k="ruleLimit" data-v="${st.ruleLimit + 100}">Show ${fmt(list.length - st.ruleLimit)} more</button>` : '') : empty(findingsFiltered() || st.ruleQuery || st.ruleCat || st.ruleLabel !== 'all' ? 'No rules match.' : undefined);
    }
    function rulePanel() {
      const v = V(), L = v.ruleLayer(st.rule), d = L.detail, r = d.spread;
      const T = Q.THRESHOLDS;
      const why = r.label === 'local'
        ? (r.topShare >= T.local.topShareAtLeast ? `${pct(r.topShare)} of its findings sit in ${esc(r.topGroup >= 0 ? G[r.topGroup].name : '–')}` : `only ${plural(r.groups, 'module')} affected`)
        : r.label === 'systemic' ? `${r.groups} of ${r.eligibleGroups} modules it could hit are affected and no module holds more than ${pct(r.topShare)}`
          : `${r.groups} of ${r.eligibleGroups} modules affected; top module holds ${pct(r.topShare)}`;
      let h = `<div class="backnav"><button type="button" class="linkbtn" data-act="lrules">← All ${st.ruleTab === 'rules' ? 'rules' : 'categories'}</button></div>`;
      h += head(r.kind === 'rule' ? 'rule' : 'category', esc(r.name), r.kind === 'rule' ? `${esc(r.backend)} · ${esc(r.category)}${r.url ? ` · <a class="docs" href="${esc(r.url)}" target="_blank" rel="noopener">documentation ↗</a>` : ''}` : `${fmt(r.rules)} rules`);
      h += `<div class="labelbox l-${r.label}"><span class="lbl l-${r.label}">${LABEL_TXT[r.label]}</span>: ${why}.</div>`;
      if (!r.count) { setPanelH(h + empty('No findings of this ' + r.kind + ' match the filters.')); return; }
      h += `<div class="stats"><div><div class="v">${fmt(r.count)}</div><div class="k">findings</div></div><div><div class="v">${fmt(r.files)}</div><div class="k">files</div></div><div><div class="v">${r.groups}<small> / ${r.eligibleGroups}</small></div><div class="k">modules affected</div></div></div>`;
      if (r.unassigned) h += `<div class="note">${plural(r.unassigned, 'finding')} in files without a module (not a feature).</div>`;
      const gmax = d.groups.length ? d.groups[0].count : 1;
      h += `<h2>Affected modules</h2><div class="hlist">${colHead('findings', 'files')}${d.groups.slice(0, 20).map((g) => `<div class="hrow" data-act="group" data-g="${g.group}">${swatch(L.groupStep[g.group])}<span class="nm"><span class="fn">${esc(G[g.group].name)}</span><span class="fp">${fd(g.density)} per 1k lines</span></span><span class="val">${fmt(g.count)}</span><span class="aux">${fmt(g.files)}</span><span class="sharebar warm"><i style="width:${(100 * g.count) / gmax}%"></i></span></div>`).join('')}</div>${d.groups.length > 20 ? `<div class="note">+${d.groups.length - 20} more modules</div>` : ''}`;
      h += `<h2>Top files</h2><div class="hlist">${colHead('findings')}${d.files.slice(0, 15).map((x) => `<div class="hrow" data-act="file" data-f="${x.file}">${swatch(L.fileStep[x.file])}<span class="nm">${fileName(x.file, 46)}</span><span class="val">${fmt(x.count)}</span><span class="aux"></span></div>`).join('')}</div>`;
      setPanelH(h);
    }
    function pickRule(key) {
      st.rule = key;
      if (st.lens !== 'rules') { st.lens = 'rules'; renderBar(); }
      ctx.selectNone();
      paint();
      ctx.renderCrumbs();
      defaultPanel();
      touch();
    }

    // ---- boundaries
    function bounds() {
      const v = V(), B = v.boundaries();
      const nAnalysed = v.heat.groups.slice(0, NG).filter((g) => g.density != null).length;
      let h = head('', 'Where does clean code depend on problem code?', esc(filterLine()));
      h += `<div class="formula">A module dependency is <b style="color:${ACCENT}">flagged</b> when the target module's density is in the top quarter of modules (≥ <b>${fd(B.threshold)}</b> per 1k lines, ${B.topGroups} of ${nAnalysed} modules) and at least <b>2×</b> the source module's.</div>`;
      if (!B.flagged.length) h += empty('No module dependency is flagged under the current filters.');
      else {
        const max = B.flagged[0].edges;
        h += `<h2>Flagged dependencies <span>${B.flagged.length}</span></h2><div class="hlist">${colHead('file edges')}${B.flagged.map((x) => `<div class="hrow flagrow" data-act="flag" data-a="${x.from}" data-b="${x.to}"><span class="nm"><span class="fn">${esc(G[x.from].name)} <span class="arr">→</span> ${esc(G[x.to].name)}</span><span class="fp">${swatch(v.heat.groupStep[x.from])}${fd(x.fromDensity)} → ${swatch(v.heat.groupStep[x.to])}${fd(x.toDensity)} · ${Number.isFinite(x.ratio) ? x.ratio.toFixed(1) + '×' : 'clean source'} · ${plural(x.hotTargets, 'hot file')}</span></span><span class="val">${fmt(x.edges)}</span><span class="aux"></span><span class="sharebar flag"><i style="width:${(100 * x.edges) / max}%"></i></span></div>`).join('')}</div>`;
      }
      const big = B.cycles[0];
      const most = B.cycles.reduce((m, c) => Math.max(m, c.groups.length), 0);
      if (B.cycles.length > 1) {
        h += `<h2>Module cycles <span>largest: ${most} of ${NG} modules · ${B.cycles.length} cycles by findings score</span></h2>${B.cycles.map((c) => `<div class="cyc"><span class="note">${c.groups.length} modules · ${fmt(c.findings)} findings · score ${short(c.score)} · ${fd(c.density)} per 1k lines</span><div class="chips">${c.groups.map((g) => `<span class="chip" data-act="group" data-g="${g}">${esc(G[g].name)}</span>`).join('')}</div></div>`).join('')}`;
      } else if (big) h += `<h2>Module cycles <span>largest: ${big.groups.length} of ${NG} modules</span></h2><div class="note" style="margin-top:0">The largest module cycle spans <b>${big.groups.length} of ${NG}</b> modules (${short(big.findings)} findings)${big.groups.length > NG / 2 ? ': almost every module can reach almost every other one, so a cycle ranking would say little' : ''}. The mutual pairs below are the readable parts of it.</div>`;
      if (B.mutual.length) {
        h += `<h2>Mutual dependencies <span>${B.mutual.length} pairs</span></h2><div class="hlist">${colHead('score')}${B.mutual.slice(0, 20).map((m) => {
          const weakAB = m.edgesAB <= m.edgesBA;
          const [wa, wb] = weakAB ? [m.a, m.b] : [m.b, m.a];
          return `<div class="hrow" data-act="gedge" data-a="${wa}" data-b="${wb}" title="Opens the weaker direction, usually the one to cut"><span class="nm"><span class="fn">${esc(G[m.a].name)} <span class="arr">⇄</span> ${esc(G[m.b].name)}</span><span class="fp">${fmt(m.edgesAB)} → · ← ${fmt(m.edgesBA)} file edges · weaker: ${esc(G[wa].name)} → ${esc(G[wb].name)}</span></span><span class="val">${short(m.score)}</span><span class="aux"></span></div>`;
        }).join('')}</div>${B.mutual.length > 20 ? `<div class="note">+${B.mutual.length - 20} more pairs</div>` : ''}`;
      }
      setPanelH(h);
    }
    function evidencePanel(a, b) {
      const v = V(), B = v.boundaries();
      const x = B.flagged.find((y) => y.from === a && y.to === b);
      if (!x) return false;
      const ev = v.boundaryEvidence(a, b);
      S.edgePanel = null;
      S.redraw = () => { if (!evidencePanel(a, b)) ctx.showDefaultPanel(); };
      let h = `<div class="backnav"><button type="button" class="linkbtn" data-act="lbounds">← All flagged dependencies</button></div>`;
      h += head('flagged dependency', `${esc(G[a].name)} <span class="arr">→</span> ${esc(G[b].name)}`, `${plural(ev.edges, 'file edge')} · ${plural(ev.targets.length, 'target file')}, ${fmt(ev.hotCount)} with findings`);
      h += `<div class="stats"><div><div class="v">${swatch(v.heat.groupStep[a])}${fd(x.fromDensity)}</div><div class="k">${esc(G[a].name)} per 1k lines</div></div><div><div class="v">${swatch(v.heat.groupStep[b])}${fd(x.toDensity)}</div><div class="k">${esc(G[b].name)} per 1k lines</div></div><div><div class="v">${Number.isFinite(x.ratio) ? x.ratio.toFixed(1) + '×' : '∞'}</div><div class="k">ratio · threshold ≥ ${fd(B.threshold)}</div></div></div>`;
      h += `<h2>Hot files ${esc(G[a].name)} depends on</h2><div class="note" style="margin:-4px 0 4px">Expand a file for the files in ${esc(G[a].name)} that import it.</div>`;
      const hot = ev.targets.filter((t) => t.score > 0);
      h += hot.length ? `<div class="evhead" aria-hidden="true"><span></span><span class="val">findings</span><span class="aux">importers</span></div>` + hot.slice(0, 40).map((t) => `<details class="evrow" data-f="${t.file}"><summary><span class="nm"><span class="fn">${esc(fBase[t.file])}</span><span class="fp mono">${esc(ctx.shortDir(fDir[t.file], 50))}</span></span><span class="val">${fmt(t.findings)}</span><span class="aux">${fmt(t.importerCount)}</span></summary>
          <div class="imps"><div class="impo"><a class="linkbtn" data-act="file" data-f="${t.file}">Open ${esc(fBase[t.file])} with its findings</a></div><div class="note" style="margin:2px 0 4px">imported by</div>${t.importers.slice(0, 40).map((im) => `<div class="imp"><span class="ln">L${im.line}</span><a class="path" data-act="file" data-f="${im.file}"><span class="dir">${esc(ctx.shortDir(fDir[im.file], 34))}</span><b>${esc(fBase[im.file])}</b></a></div>`).join('')}${t.importers.length > 40 ? `<div class="note">+${t.importers.length - 40} more</div>` : ''}</div></details>`).join('') + (hot.length > 40 ? `<div class="note">+${hot.length - 40} more hot files</div>` : '') : empty('None of the depended-on files has findings under the filters.');
      const clean = ev.targets.length - hot.length;
      if (clean) h += `<div class="note">${plural(clean, 'other target file')} without findings.</div>`;
      h += `<div class="actions"><button class="btn" data-act="ledges" data-a="${a}" data-b="${b}">All ${fmt(ev.edges)} file edges</button></div>`;
      ctx.setPanel(h);
      return true;
    }

    // ------------------------------------------------------------ selection hooks
    function onSelect(ele) {
      if (!ele || ele.empty && ele.empty()) return false;
      if (st.lens === 'arch') return A.onSelect(ele);
      if (st.lens === 'blast' && ele.isNode() && !ele.hasClass('others')) {
        if (!lastBlast) paint();
        return blastSelectionPanel();
      }
      if (st.lens === 'bounds' && ele.isEdge()) {
        const p = edgePair(ele);
        if (p && evidencePanel(p[0], p[1])) return true;
      }
      return false;
    }

    function act(name, el) {
      if (name === 'lset') {
        const k = el.dataset.k, raw = el.dataset.v;
        let val = raw === 'true' ? true : raw === 'false' ? false : /^\d+$/.test(raw) ? +raw : raw;
        if (k === 'depth') {
          st.depth = raw === 'all' ? Infinity : +raw;
          paint(); ctx.renderCrumbs(); blastSelectionPanel(); touch();
          return true;
        }
        if (k === 'ruleTab') { st.ruleLabel = 'all'; }
        st[k] = val;
        if (k === 'ruleLabel') { drawRuleList(); panel.querySelectorAll('[data-k="ruleLabel"]').forEach((b) => { b.classList.toggle('on', b.dataset.v === raw); b.setAttribute('aria-pressed', String(b.dataset.v === raw)); }); return true; }
        if (k === 'ruleLimit') { drawRuleList(); return true; }
        redraw();
        return true;
      }
      if (name === 'llens') { setLens(el.dataset.v); return true; }
      if (name === 'lblast') {
        if (st.lens === 'blast') setLens(blastFrom && blastFrom !== 'blast' ? blastFrom : 'structure');
        else { blastFrom = st.lens; setLens('blast'); }
        return true;
      }
      if (name === 'lunclip') { const c = el.previousElementSibling; if (c && c.classList.contains('clip')) c.hidden = false; el.remove(); return true; }
      if (name === 'rule') { pickRule(el.dataset.k); return true; }
      if (name === 'lrules') { st.rule = null; paint(); ctx.renderCrumbs(); defaultPanel(); touch(); return true; }
      if (name === 'lbounds') { ctx.selectNone(); defaultPanel(); touch(); return true; }
      if (name === 'flag') { ctx.selectGroupEdge(+el.dataset.a, +el.dataset.b); return true; }
      if (name === 'ledges') { ctx.showEdgePanelFor('ge:' + el.dataset.a + ':' + el.dataset.b); return true; }
      if (name === 'lfile') { ctx.showFilePanel(+el.dataset.f); return true; }
      if (name === 'lstruct') { ctx.showGroupPanel(+el.dataset.g); return true; }
      if (name === 'unit') { const u = ctx.GV && ctx.GV.units[+el.dataset.u]; if (u) { const n = cy.$id(u.id); ctx.select(n); ctx.panIntoView(n); ctx.panelFor(n); } return true; }
      if (name === 'lreset') { st.sev = SEV.slice(); st.backends = M.backends.slice(); st.cats = M.categories.slice(); st.repo = false; findingsChanged(); return true; }
      return A ? A.act(name, el) : false;
    }

    // hovering a ranked row highlights its node
    let hovered = null;
    function nodeForRow(el) {
      const GV = ctx.GV;
      if (el.dataset.f != null) {
        const f = +el.dataset.f;
        if (S.view === 'group' && GV && GV.gi === fGroup[f]) { const ui = GV.unitOf.get(f); return ui != null ? cy.$id(GV.units[ui].id) : null; }
        return cy.$id(G[fGroup[f]].node);
      }
      if (el.dataset.u != null && GV) { const u = GV.units[+el.dataset.u]; return u ? cy.$id(u.id) : null; }
      if (el.dataset.g != null && el.dataset.act === 'group') {
        const g = +el.dataset.g;
        if (S.view === 'group' && GV && GV.gi === g) return cy.$id('cmp');
        return cy.$id(G[g].node);
      }
      if (el.dataset.a != null && el.dataset.b != null) {
        const a = +el.dataset.a, b = +el.dataset.b;
        return cy.$id(G[a].node).union(cy.$id(G[b].node));
      }
      return null;
    }
    panel.addEventListener('mouseover', (ev) => {
      const row = ev.target.closest('.hrow, .rrow, .srow, .evrow summary, .it');
      const n = row ? nodeForRow(row.dataset.act ? row : row.closest('[data-f]') || row.querySelector('[data-f]') || row) : null;
      if (hovered && (!n || !n.same(hovered))) { hovered.removeClass('hover'); hovered = null; ctx.labels(); }
      if (n && n.nonempty() && !hovered) { hovered = n; n.addClass('hover'); ctx.labels(); }
    });
    panel.addEventListener('mouseleave', () => { if (hovered) { hovered.removeClass('hover'); hovered = null; ctx.labels(); } });

    function tooltipHTML(t) {
      if (st.lens === 'arch') return A.tooltipHTML(t);
      if (st.lens === 'structure' || !t.isNode()) {
        if (st.lens === 'bounds' && t.isEdge()) {
          const p = edgePair(t);
          if (p) { const x = V().boundaries().flagged.find((y) => y.from === p[0] && y.to === p[1]); if (x) return `<span style="color:${ACCENT}">Flagged:</span> ${fd(x.fromDensity)} → ${fd(x.toDensity)} per 1k lines`; }
        }
        return '';
      }
      const L = layer();
      let s = null;
      if (t.hasClass('grp')) s = L.groups[t.data('gi')];
      else if (t.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[t.data('ui')];
        if (u.kind === 'file') {
          const f = u.f;
          if (st.lens === 'blast' && lastBlast) return blastTip(t);
          if (!L.analysed[f]) return '<span class="m">not analysed</span>';
          const cyc = V().dependents().cycleSize[f];
          return `${fmt(L.fileCount[f])} findings · score ${fs(L.fileScore[f])} · <b>${fd(L.fileDensity[f])}</b> per 1k lines${st.lens === 'blast' ? ` · ${fmt(V().dependents().direct[f])} direct / ${fmt(V().dependents().transitive[f])} transitive dependents` : ''}${cyc > 1 ? ` · <span style="color:${ACCENT}">in a cycle of ${fmt(cyc)} files</span>` : ''}`;
        }
        s = unitStat(L, u);
      }
      if (st.lens === 'blast' && lastBlast) return blastTip(t);
      if (!s) return '';
      if (s.density == null) return '<span class="m">not analysed</span>';
      return `${fmt(s.findings)} findings · score ${fs(s.score)} · <b>${fd(s.density)}</b> per 1k lines${s.notAnalysedFiles ? ` · ${fmt(s.notAnalysedFiles)} files not analysed` : ''}`;
    }
    function blastTip(t) {
      const { res } = lastBlast;
      if (t.hasClass('bseed')) return '<b>selected</b>';
      if (t.hasClass('grp')) { const x = res.groups.find((g) => g.group === t.data('gi')); return x ? `<b>${pct(x.share)}</b> depend on the selection (${fmt(x.affected)} of ${fmt(x.files)} files)` : 'nothing here depends on the selection'; }
      const u = ctx.GV && ctx.GV.units[t.data('ui')];
      if (!u) return '';
      const set = new Set(res.files);
      let n = 0;
      if (u.kind === 'file') n = set.has(u.f) ? 1 : 0;
      else if (u.kind === 'dir') ctx.eachFile(u.node, (f) => { if (set.has(f)) n++; });
      else for (const f of u.files) if (set.has(f)) n++;
      return n ? (u.kind === 'file' ? '<b>depends on the selection</b>' : `<b>${fmt(n)} of ${fmt(u.count)}</b> files depend on the selection`) : 'does not depend on the selection';
    }

    function escape() {
      if (st.lens === 'rules' && st.rule && cy.$(':selected').empty()) { act('lrules'); return true; }
      return false;
    }

    // ------------------------------------------------------------ URL hash
    let hashTimer = 0;
    function touch() { clearTimeout(hashTimer); hashTimer = setTimeout(writeHash, 120); }
    function ruleKeyName(key) {
      if (!key) return '';
      const id = +key.slice(2);
      return key[0] === 'r' ? 'r:' + M.rules[id].backend + '/' + M.rules[id].rule : 'c:' + M.categories[id];
    }
    function ruleKeyFrom(name) {
      if (!name) return null;
      if (name.startsWith('r:')) { const [b, ...rest] = name.slice(2).split('/'); const r = rest.join('/'); const x = M.rules.find((y) => y.backend === b && y.rule === r); return x ? 'r:' + x.id : null; }
      if (name.startsWith('c:')) { const c = M.categories.indexOf(name.slice(2)); return c >= 0 ? 'c:' + c : null; }
      return null;
    }
    function selToken() {
      const sel = cy.$(':selected');
      if (sel.empty()) return '';
      const e = sel[0];
      if (e.isEdge()) { const p = edgePair(e); return p ? 'e:' + G[p[0]].id + '~' + G[p[1]].id : ''; }
      if (e.hasClass('grp')) return 'g:' + G[e.data('gi')].id;
      if (e.hasClass('unit') && ctx.GV) {
        const u = ctx.GV.units[e.data('ui')];
        if (u.kind === 'file') return 'f:' + fPath[u.f];
        if (u.kind === 'dir') return 'd:' + u.node.path;
      }
      return '';
    }
    function writeHash() {
      const p = new URLSearchParams();
      p.set('lens', st.lens);
      if (st.sev.length < 3) p.set('sev', st.sev.join(',') || 'none');
      if (st.backends.length < M.backends.length) p.set('be', st.backends.join(',') || 'none');
      if (st.cats.length < M.categories.length) p.set('cat', st.cats.join(',') || 'none');
      if (st.repo) p.set('repo', '1');
      if (!S.hideTests) p.set('tests', 'show');  // tests are hidden by default
      if (S.kinds.some((k) => !k)) p.set('kinds', KINDS.filter((k, i) => S.kinds[i]).join(',') || 'none');
      // a traced Fix-first item (arch.js, contract K3) is its own deep link: fix=<1-based index> instead of open / sel
      const fix = st.lens === 'arch' && A && A.activeFix ? A.activeFix() : null;
      if (fix) p.set('fix', String(fix));
      else {
        if (S.view === 'group' && ctx.GV) p.set('open', G[ctx.GV.gi].id);
        const s = selToken();
        if (s) p.set('sel', s);
      }
      if (st.rule && st.lens === 'rules') p.set('rule', ruleKeyName(st.rule));
      if (st.depth !== Infinity && st.lens === 'blast') p.set('depth', String(st.depth));
      if (st.lens === 'arch' && A.metric !== 'fix') p.set('metric', A.metric);
      if (ctx.metricsPage) ctx.metricsPage.hashParams(p);
      const h = '#' + [...p.entries()].map(([k, x]) => k + '=' + encodeURIComponent(x).replace(/%2F/g, '/').replace(/%3A/g, ':').replace(/%2C/g, ',').replace(/%7E/g, '~')).join('&');
      if (location.hash === h) return;
      try { history.replaceState(null, '', h); } catch (e) { location.replace(h); }
    }
    const H = new URLSearchParams(location.hash.replace(/^#/, ''));
    const list = (v, all) => (v == null ? all.slice() : v === 'none' ? [] : v.split(',').filter((x) => all.indexOf(x) >= 0));
    if (H.get('lens') && LENS_LIST.some((l) => l.id === H.get('lens'))) st.lens = H.get('lens');
    if (A && H.get('metric')) A.setMetric(H.get('metric'));
    st.sev = list(H.get('sev'), SEV);
    st.backends = list(H.get('be'), M.backends);
    st.cats = list(H.get('cat'), M.categories);
    st.repo = H.get('repo') === '1' && hasRepo;
    if (H.get('depth') === '1' || H.get('depth') === '2') st.depth = +H.get('depth');
    st.rule = ruleKeyFrom(H.get('rule'));
    // tests: app.js reads the hash ("tests=show"; hidden otherwise) before the lenses are created
    if (H.get('kinds') != null) {
      const ks = list(H.get('kinds'), KINDS);
      KINDS.forEach((k, i) => { S.kinds[i] = ks.indexOf(k) >= 0; });
    }
    renderBar();

    function restore() {
      const fix = parseInt(H.get('fix') || '', 10);
      if (fix >= 1 && st.lens === 'arch' && A && A.openFix) { A.openFix(fix); touch(); return; }
      const gid = (id) => G.findIndex((g) => g.id === id);
      const open = H.get('open'), sel = H.get('sel') || '';
      if (sel.startsWith('f:')) {
        const f = fPath.indexOf(sel.slice(2));
        if (f >= 0) { ctx.jumpToFile(f); return; }
      }
      if (open && gid(open) >= 0) ctx.expandGroup(gid(open));
      if (sel.startsWith('g:') && gid(sel.slice(2)) >= 0) ctx.jumpToGroup(gid(sel.slice(2)));
      else if (sel.startsWith('d:') && ctx.GV) {
        const u = ctx.GV.units.find((x) => x.kind === 'dir' && x.node.path === sel.slice(2));
        if (u) { const n = cy.$id(u.id); ctx.select(n); ctx.panIntoView(n); ctx.panelFor(n); }
      } else if (sel.startsWith('e:')) {
        const [a, b] = sel.slice(2).split('~').map(gid);
        if (a >= 0 && b >= 0) ctx.selectGroupEdge(a, b);
      }
      touch();
    }

    // lensIds (in number-key order) and setLens(id) drive the view navigation in the top bar (app.js)
    return {
      get lens() { return st.lens; }, lensIds: LENS_LIST.map((l) => l.id), setLens,
      paint, legendHTML, questionHTML, defaultPanel, onSelect, customFocus, findingsHTML,
      tooltipHTML, act, selectionChanged, escape, restore, touch,
      structureChanged() { renderBar(); touch(); },
      wideFit: () => st.lens !== 'structure',
      blastSwitchHTML,
    };
  }

  window.DepgraphLenses = { create, STYLE, RAMP, LENSES };
})();

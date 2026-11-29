/*
 * Replay model: everything the viewer computes from an event log and depgraph's graph, without the DOM.
 * Loaded as a classic script in the browser (window.ReplayModel) and with node:vm by the pack step and the tests.
 *
 *   compactGraph(graph.json)            the parts of the graph the replay draws (same shape pack.ts writes)
 *   buildModel(events, graph, options)  sorted events with relative times, spans, agents, layouts, time warp, log
 *   new ReplayState(model).applyUntil(t) counters and per-file state at real time t (ms since the first event)
 */
(function (root) {
    'use strict';

    var COMPONENTS = ['pipeline', 'lint-aggregator', 'depgraph', 'arch-agent', 'arch-reference'];
    var EDGE_STEPS = ['Java', 'TypeScript', 'HTTP', 'Python', 'Dart', 'C/C++', 'other'];
    var TS_LANGS = { TypeScript: 1, JavaScript: 1, Astro: 1, Vue: 1, Svelte: 1, HTML: 1 };
    var STEP_OF_ACTION = { 'imports.java.resolve': 0, 'imports.typescript': 1, 'imports.http': 2, 'imports.python': 3, 'imports.dart': 4, 'imports.cpp': 5 };
    var C_LANGS = { C: 1, 'C++': 1, 'Objective-C': 1 };
    /** Smallest on-screen duration (display ms) of a span, so short steps can be seen; ONCE: first occurrence only. */
    var MIN_DISPLAY = { 'files.discover': 900, 'backend.run': 2200, 'files.scan': 2600, 'imports.java.parse': 1000, 'imports.java.resolve': 1800, 'imports.cpp': 1800, 'imports.typescript': 1800, 'imports.http': 900, 'groups.build': 2600, 'clustering.run': 7000, 'cluster.seed': 250, 'rule.check': 500, 'drift.compute': 1500, 'signals.compute': 1500, 'fixfirst.rank': 1800, 'agent-findings.join': 1800, 'dossier.build': 1500, 'rules.check': 1500 };
    var ONCE = { 'files.scan': 1, 'imports.java.parse': 1, 'imports.java.resolve': 1, 'imports.typescript': 1, 'imports.http': 1, 'groups.build': 1, 'clustering.run': 1, 'cluster.seed': 1, 'drift.compute': 1 };
    /** Gaps longer than this (real ms) are compressed when idle time is skipped; beyond it 2% of the gap remains. */
    var IDLE_CAP = 1200;
    var BULK = { 'note': 1, 'filter.decision': 1, 'gap': 1, 'group.dispatch': 1, 'compare.rank': 1, 'scan.file': 1, 'file.findings': 1, 'rule.violation': 1, 'group.formed': 1, 'cluster.run': 1, 'cluster.seed': 1, 'signal.file': 1, 'signal.pair': 1, 'agent.finding': 1, 'output.write': 1, 'unit.plan': 1, 'rule.check': 1, 'fixfirst.item': 0, 'finding': 0 };

    function parseJsonl(text) {
        var out = [];
        var lines = text.split('\n');
        for (var i = 0; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            try { out.push(JSON.parse(lines[i])); } catch (e) { throw new Error('line ' + (i + 1) + ' is not JSON: ' + e.message); }
        }
        return out;
    }

    function stepOfFile(lang, kind) {
        if (kind === 'template') return 1;
        if (kind === 'http') return 2;
        if (lang === 'Java') return 0;
        if (TS_LANGS[lang]) return 1;
        if (lang === 'Python') return 3;
        if (lang === 'Dart') return 4;
        if (C_LANGS[lang]) return 5;
        return 6;
    }

    /** graph.json of depgraph -> the compact graph the replay draws; an already compact graph is returned as it is. */
    function compactGraph(g) {
        var files = g.files || [];
        if (typeof files[0] === 'string') return g;
        var index = new Map(files.map(function (f, i) { return [f.id, i]; }));
        var langs = Array.from(new Set(files.map(function (f) { return f.lang; }))).sort();
        var groups = (g.groups || []).map(function (x) { return { id: x.id, name: x.name || x.id, bucket: false }; });
        var gi = new Map(groups.map(function (x, i) { return [x.id, i]; }));
        files.forEach(function (f) {
            var b = '~' + (f.bucket || 'other');
            if (!f.group && !gi.has(b)) { gi.set(b, groups.length); groups.push({ id: b, name: f.bucket || 'other', bucket: true }); }
        });
        var modules = (g.modules && g.modules.modules) || [];
        var mi = new Map(modules.map(function (m, i) { return [m, i]; }));
        var louvain = ((g.clustering && g.clustering.algorithms) || []).filter(function (a) { return a.algorithm === 'louvain' && a.status === 'ok'; })[0];
        var seen = new Set(), edges = [], edgeStep = [];
        (g.edges || []).forEach(function (e) {
            var a = index.get(e.from), b = index.get(e.to);
            if (a === undefined || b === undefined || a === b) return;
            var key = a * 1e6 + b;
            if (seen.has(key)) return;
            seen.add(key);
            edges.push(a, b);
            edgeStep.push(stepOfFile(files[a].lang, e.kind));
        });
        var assignment = (g.modules && g.modules.assignment) || files.map(function () { return null; });
        return {
            repo: { name: (g.repo && g.repo.name) || 'repo', commit: (g.repo && g.repo.commit) || null },
            files: files.map(function (f) { return f.id; }), langs: langs,
            lang: files.map(function (f) { return langs.indexOf(f.lang); }),
            loc: files.map(function (f) { return (f.loc && f.loc.code) || 0; }),
            test: files.map(function (f) { return f.test ? 1 : 0; }),
            group: files.map(function (f) { var k = f.group || '~' + (f.bucket || 'other'); return gi.has(k) ? gi.get(k) : -1; }),
            groups: groups, modules: modules,
            module: assignment.map(function (m) { return m === null || !mi.has(m) ? -1 : mi.get(m); }),
            cluster: louvain ? louvain.membership : files.map(function () { return 0; }),
            edges: edges, edgeStep: edgeStep, edgeSteps: EDGE_STEPS.slice(),
        };
    }

    // ---- layout -------------------------------------------------------------------------------------------------

    var GOLDEN = Math.PI * (3 - Math.sqrt(5));

    /** Positions of n dots in a sunflower disc of the given spacing around (cx, cy). */
    function sunflower(n, cx, cy, spacing, out, ids) {
        for (var k = 0; k < n; k++) {
            var r = spacing * Math.sqrt(k + 0.5), a = k * GOLDEN;
            out[2 * ids[k]] = cx + r * Math.cos(a);
            out[2 * ids[k] + 1] = cy + r * Math.sin(a);
        }
    }

    /**
     * Places circles (radius r) without overlap: deterministic start on a spiral by size, then a fixed number of steps of
     * collision, a pull to the centre and a pull along the weighted links (w normalised).
     */
    function packCircles(radii, links) {
        var n = radii.length, order = radii.map(function (_, i) { return i; }).sort(function (a, b) { return radii[b] - radii[a] || a - b; });
        var x = new Float64Array(n), y = new Float64Array(n);
        var total = 0;
        order.forEach(function (i, k) {
            var r = Math.sqrt(k) * (radii[order[0]] * 0.9 + 2), a = k * GOLDEN;
            x[i] = r * Math.cos(a); y[i] = r * Math.sin(a); total += radii[i] * radii[i];
        });
        var maxW = 0;
        links.forEach(function (l) { if (l[2] > maxW) maxW = l[2]; });
        var span = Math.sqrt(total) * 2;
        for (var it = 0; it < 360; it++) {
            var cool = 1 - it / 360;
            for (var li = 0; li < links.length; li++) {
                var l = links[li], a = l[0], b = l[1];
                var dx = x[b] - x[a], dy = y[b] - y[a], d = Math.sqrt(dx * dx + dy * dy) || 1;
                var want = radii[a] + radii[b] + 2;
                var f = 0.02 * cool * (l[2] / maxW) * (d - want) / d;
                x[a] += dx * f; y[a] += dy * f; x[b] -= dx * f; y[b] -= dy * f;
            }
            for (var i = 0; i < n; i++) { x[i] -= x[i] * 0.01 * cool; y[i] -= y[i] * 0.01 * cool; }
            for (var p = 0; p < n; p++) for (var q = p + 1; q < n; q++) {
                var ex = x[q] - x[p], ey = y[q] - y[p], dd = Math.sqrt(ex * ex + ey * ey) || 0.001, min = radii[p] + radii[q] + 1.5;
                if (dd < min) {
                    var push = (min - dd) / dd * 0.5;
                    x[p] -= ex * push; y[p] -= ey * push; x[q] += ex * push; y[q] += ey * push;
                }
            }
        }
        void span;
        return { x: x, y: y };
    }

    /** File positions: scan (one disc by path), groups (a disc per feature group), clusters (a disc per Louvain cluster). */
    function layouts(g) {
        var n = g.files.length, SP = 1;
        var byPath = g.files.map(function (_, i) { return i; }).sort(function (a, b) { return g.files[a] < g.files[b] ? -1 : 1; });
        var scan = new Float32Array(2 * n);
        sunflower(n, 0, 0, SP, scan, byPath);

        function discs(of, count) {
            var members = []; for (var k = 0; k < count; k++) members.push([]);
            byPath.forEach(function (i) { if (of[i] >= 0) members[of[i]].push(i); });
            var radii = members.map(function (m) { return Math.sqrt(Math.max(1, m.length)) * SP + 1.6; });
            var w = new Map();
            for (var e = 0; e < g.edges.length; e += 2) {
                var a = of[g.edges[e]], b = of[g.edges[e + 1]];
                if (a < 0 || b < 0 || a === b) continue;
                var key = a < b ? a * 100000 + b : b * 100000 + a;
                w.set(key, (w.get(key) || 0) + 1);
            }
            var links = []; w.forEach(function (v, key) { links.push([Math.floor(key / 100000), key % 100000, v]); });
            links.sort(function (p, q) { return q[2] - p[2] || p[0] - q[0] || p[1] - q[1]; });
            var c = packCircles(radii, links.slice(0, 600));
            var pos = new Float32Array(2 * n);
            members.forEach(function (m, k) {
                // Modules inside a group sit together: order by developer module, then path.
                m.sort(function (a, b) { return (g.module[a] - g.module[b]) || (g.files[a] < g.files[b] ? -1 : 1); });
                sunflower(m.length, c.x[k], c.y[k], SP, pos, m);
            });
            return { pos: pos, cx: c.x, cy: c.y, r: radii, members: members.map(function (m) { return m.length; }) };
        }
        var groups = discs(g.group, g.groups.length);
        var nc = 0; g.cluster.forEach(function (c) { if (c > nc) nc = c; });
        var clusterOf = g.cluster.map(function (c) { return c > 0 ? c - 1 : -1; });
        var clusters = discs(clusterOf, nc);
        // Files outside any cluster (tests, generated, unconnected) keep their group position.
        for (var i = 0; i < n; i++) if (clusterOf[i] < 0) { clusters.pos[2 * i] = groups.pos[2 * i]; clusters.pos[2 * i + 1] = groups.pos[2 * i + 1]; }
        return { scan: scan, groups: groups, clusters: clusters, clusterOf: clusterOf };
    }

    // ---- time warp ----------------------------------------------------------------------------------------------

    /** Piecewise-linear map from real time to display time: idle gaps compressed, short key spans stretched. */
    function timeWarp(events, spans, compress) {
        var ts = Array.from(new Set(events.map(function (e) { return e.t; }))).sort(function (a, b) { return a - b; });
        var seg = new Float64Array(Math.max(0, ts.length - 1));
        for (var i = 0; i < seg.length; i++) {
            var gap = ts[i + 1] - ts[i];
            seg[i] = !compress || gap <= IDLE_CAP ? gap : IDLE_CAP + (gap - IDLE_CAP) * 0.02;
        }
        var idx = function (t) { var lo = 0, hi = ts.length - 1; while (lo < hi) { var mid = (lo + hi) >> 1; if (ts[mid] < t) lo = mid + 1; else hi = mid; } return lo; };
        var seenOnce = {};
        spans.slice().sort(function (a, b) { return a.t0 - b.t0; }).forEach(function (s) {
            var min = MIN_DISPLAY[s.action];
            if (!min || s.t1 === null) return;
            if (ONCE[s.action]) { var key = s.action; if (seenOnce[key]) return; seenOnce[key] = 1; }
            var a = idx(s.t0), b = idx(s.t1), len = 0;
            for (var k = a; k < b; k++) len += seg[k];
            if (b <= a) return;
            if (len < min) { var f = len > 0 ? min / len : 0; for (var k2 = a; k2 < b; k2++) seg[k2] = len > 0 ? seg[k2] * f : min / (b - a); }
        });
        var disp = new Float64Array(ts.length);
        for (var j = 1; j < ts.length; j++) disp[j] = disp[j - 1] + seg[j - 1];
        function toDisplay(t) {
            if (!ts.length) return 0;
            if (t <= ts[0]) return 0;
            if (t >= ts[ts.length - 1]) return disp[ts.length - 1];
            var k = idx(t); if (ts[k] > t) k--;
            var span = ts[k + 1] - ts[k];
            return disp[k] + (span > 0 ? (t - ts[k]) / span * (disp[k + 1] - disp[k]) : 0);
        }
        function toReal(d) {
            if (!ts.length) return 0;
            if (d <= 0) return ts[0];
            if (d >= disp[ts.length - 1]) return ts[ts.length - 1];
            var lo = 0, hi = ts.length - 1;
            while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (disp[mid] <= d) lo = mid; else hi = mid - 1; }
            var k = Math.min(lo, ts.length - 2), dd = disp[k + 1] - disp[k];
            return ts[k] + (dd > 0 ? (d - disp[k]) / dd * (ts[k + 1] - ts[k]) : 0);
        }
        return { toDisplay: toDisplay, toReal: toReal, total: disp.length ? disp[disp.length - 1] : 0 };
    }

    // ---- text -----------------------------------------------------------------------------------------------------

    function num(n) { return n === undefined || n === null ? '-' : Number(n).toLocaleString('en-US'); }
    function short(p) { if (!p) return ''; var s = String(p); var k = s.lastIndexOf('/'); return k >= 0 ? s.slice(k + 1) : s; }
    function tokens(n) { return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n); }
    function usd(n) { return '$' + (n || 0).toFixed(n >= 1 ? 2 : 4); }

    /** One log line for an event (the first of a bulk run when count > 1). */
    function describe(e, count) {
        var r = e.result || {}, a = e.args || {}, who = e.agent ? e.agent + ' ' : '';
        var many = count > 1;
        switch (e.action) {
            case 'pipeline.run': return e.kind === 'start' ? 'pipeline run on ' + e.target : 'pipeline ' + (e.status || 'ok');
            case 'stage.run': return e.kind === 'start' ? 'stage ' + e.phase + ' starts' : 'stage ' + e.phase + ' ' + (e.status === 'ok' ? 'done' : 'failed (exit ' + r.exit_code + ')') + ' in ' + (r.seconds != null ? r.seconds : Math.round((e.duration_ms || 0) / 1000)) + 's';
            case 'lintagg.scan': return e.kind === 'start' ? 'lint-aggregator scans ' + e.target + ' (' + (a.backends || []).join(', ') + ')' : 'lint-aggregator done';
            case 'files.discover': return e.kind === 'start' ? 'discovering source files' : num(r.files) + ' source files, ' + num(r.ignored) + ' ignored';
            case 'backend.run': return e.kind === 'start' ? e.target + ': ' + (a.tool || '') + ' on ' + (a.languages || []).join('/') + ' files' : e.target + ' ' + r.status + (r.status === 'ok' ? ': ' + num(r.findings) + ' findings in ' + num(r.files) + ' files' : r.reason ? ': ' + String(r.reason).slice(0, 80) : '') + ' (' + ((e.duration_ms || 0) / 1000).toFixed(1) + 's)';
            case 'file.findings': return many ? 'findings on ' + num(count) + ' files (' + (a.backend || '') + '/' + (a.ruleset || '') + ')' : short(e.target) + ': ' + r.findings + ' findings (' + a.backend + ')';
            case 'findings.merge': return e.kind === 'end' ? 'merged ' + num(r.findings) + ' findings, fingerprinted' : 'merging findings';
            case 'findings.write': return 'findings.json: ' + num(r.findings) + ' findings';
            case 'report.render': return e.kind === 'end' ? 'report: summary.md, report.html' : 'rendering report';
            case 'depgraph.build': return e.kind === 'start' ? 'depgraph builds ' + e.target + (a.agentFindings ? ' with the agent findings' : '') : 'depgraph done: ' + num(r.files) + ' files, ' + num(r.edges) + ' edges, ' + num(r.groups) + ' groups';
            case 'files.scan': return e.kind === 'start' ? 'scanning tracked files' : 'scanned ' + num(r.files) + ' of ' + num(r.tracked) + ' tracked files';
            case 'scan.file': return many ? 'scanned ' + num(count) + ' files' : 'scanned ' + short(e.target);
            case 'imports.resolve': return e.kind === 'start' ? 'resolving imports' : num(r.edges) + ' dependencies, ' + num(r.unresolved) + ' unresolved';
            case 'imports.java.parse': return e.kind === 'start' ? 'parsing ' + num(a.files) + ' Java files (tree-sitter)' : 'Java parsed';
            case 'imports.java.resolve': case 'imports.typescript': case 'imports.http': case 'imports.python': case 'imports.dart': case 'imports.cpp':
                return e.kind === 'start' ? e.target + ': resolving (' + num(a.files) + ')' : e.target + ': +' + num(r.edges) + ' edges';
            case 'groups.build': return e.kind === 'start' ? 'building feature groups' : num(r.groups) + ' feature groups, ' + num(r.unassigned) + ' files outside, ' + num(r.cycles) + ' group cycles';
            case 'group.formed': return many ? num(count) + ' groups formed' : 'group ' + e.target + ' (' + r.files + ' files)';
            case 'files.ignored': return num(r.files) + ' ignored files left out';
            case 'clustering.run': return e.kind === 'start' ? 'clustering cross-check: Louvain and Leiden' : 'clustering: ' + num(r.runs) + ' runs on ' + num(r.nodes) + ' files';
            case 'cluster.seed': return many ? num(count) + ' clustering runs' : e.target + (e.kind === 'end' ? ': ' + r.clusters + ' clusters' : '');
            case 'cluster.run': return many ? 'modularity of ' + num(count) + ' runs' : e.target + ': modularity ' + r.modularity;
            case 'cluster.reference': return e.target + ' reference seed ' + r.seed + ': ' + r.clusters + ' clusters, modularity ' + r.modularity;
            case 'findings.join': return e.kind === 'start' ? 'joining lint findings to the graph' : num(r.attached) + ' findings on ' + num(r.files) + ' files';
            case 'history.read': return e.kind === 'start' ? 'reading git history' : num(r.commits) + ' commits in the window';
            case 'arch.build': return e.kind === 'start' ? 'architecture layer' : 'architecture: propagation cost ' + r.propagationCost + ', largest cycle ' + num(r.largestCycle);
            case 'arch.declarations': return e.kind === 'start' ? 'scanning declarations' : 'declarations scanned';
            case 'arch.metrics': return e.kind === 'start' ? 'graph metrics' : 'propagation cost ' + r.propagationCost + ', ' + num(r.mutualPairs) + ' mutual group pairs';
            case 'arch.rules': return e.kind === 'start' ? 'checking ' + num(a.rules) + ' declared rules' : num(r.violations) + ' violating imports';
            case 'rule.check': return e.component === 'arch-agent' ? (many ? num(count) + ' registry rules checked' : 'rule ' + e.target + ': ' + num(r.violations) + ' violations') : (e.kind === 'start' ? 'rule ' + e.target : 'rule ' + e.target + ': ' + num(r.imports) + ' violating imports in ' + num(r.pairs) + ' module pairs');
            case 'rule.violation': return many ? num(count) + ' rule violations' + (a.rule ? ' (' + a.rule + ')' : '') : short(e.target) + ' -> ' + short(a.to) + ' breaks ' + a.rule;
            case 'arch.history': return e.kind === 'start' ? 'churn and change coupling' : num(r.couplings) + ' hidden change couplings';
            case 'arch.classlevel': return e.kind === 'start' ? 'class-level metrics' : num(r.godClasses) + ' god classes';
            case 'drift.compute': return e.kind === 'start' ? 'grouping drift over ' + num(a.runs) + ' runs' : 'drift: ' + num(r.misplaced) + ' misplaced files, ' + num(r.splitGroups) + ' split groups';
            case 'agent-findings.join': return e.kind === 'start' ? 'joining ' + num(a.findings) + ' agent findings' : num(r.total) + ' agent findings attached (' + num(r.verdicts) + ' verdicts)';
            case 'agent.finding': return many ? num(count) + ' agent findings on the graph' : 'agent finding ' + (r.title || '');
            case 'fixfirst.rank': return e.kind === 'start' ? 'ranking Fix first' : num(r.items) + ' Fix-first items';
            case 'fixfirst.item': return 'Fix first #' + r.rank + ': ' + (r.title || e.target);
            case 'signals.compute': return e.kind === 'start' ? 'combining metrics into signals' : num(r.files) + ' files and ' + num(r.pairs) + ' module pairs with a signal';
            case 'signal.file': return many ? num(count) + ' strongest signal files' : 'signal ' + short(e.target);
            case 'signal.pair': return many ? num(count) + ' module pairs with boundary signals' : 'boundary ' + e.target;
            case 'viewer.emit': return e.kind === 'start' ? 'writing the viewer' : 'viewer written';
            case 'output.write': return many ? 'wrote ' + num(count) + ' files' : 'wrote ' + e.target;
            case 'arch-agent.run': return e.kind === 'start' ? 'arch-agent ' + (a.command || '') + ' ' + e.target + ' (' + a.scope + ', ' + a.model + ')' : 'arch-agent ' + r.status + ': ' + num(r.findings) + ' findings, ' + num(r.llm_calls) + ' LLM calls, ' + usd(r.cost_usd);
            case 'rules.check': return e.kind === 'start' ? 'checking ' + num(a.rules) + ' registry rules (no LLM)' : num(r.violations) + ' violations, ' + num(r.findings) + ' rule-check findings';
            case 'unit.plan': return many ? num(count) + ' review units planned' : 'unit ' + e.target + ': ' + num(r.files) + ' files';
            case 'dossier.build': return e.kind === 'start' ? 'building dossiers from the signals (no LLM)' : num(r.candidates) + ' candidates in ' + num(r.units) + ' dossiers';
            case 'dossier': return 'dossier ' + e.target + ': ' + (r.candidates || []).length + ' candidates';
            case 'review.run': return e.kind === 'start' ? 'review: ' + num(a.units) + ' units, ' + num(a.concurrency) + ' reviewers at a time' : 'review: ' + num(r.done) + '/' + num(r.units) + ' units done';
            case 'agent.session': return e.kind === 'start' ? e.agent + ' starts' + (a.module ? ' (' + num(a.files) + ' files)' : '') : e.agent + ' settles: ' + num(r.llm_calls) + ' LLM calls, ' + tokens(r.tokens || 0) + ' tokens, ' + usd(r.cost_usd);
            case 'llm.call': return e.kind === 'start' ? who + 'thinks…' : who + '<- ' + short(e.target) + ' ' + tokens((e.llm && e.llm.total_tokens) || 0) + ' tokens' + ((r.tool_calls || []).length ? ', calls ' + r.tool_calls.join(', ') : '');
            case 'tool.call': return e.kind === 'start' ? who + '-> ' + (a.tool || '') + ' ' + (e.target_kind === 'file' ? short(e.target) : (e.target || '')) : who + (a.tool || r.tool || '') + (e.status === 'rejected' ? ' REJECTED' : '') + ' (' + num(r.chars) + ' chars)';
            case 'verdict': return (r.verdict === 'confirmed' ? 'confirmed ' : 'rejected ') + (r.candidate || '') + ': ' + (r.verdict === 'confirmed' ? r.title || '' : r.reason || '');
            case 'finding': return 'finding ' + (r.origin ? '[' + r.origin + '] ' : '') + (r.title || r.id || '');
            case 'unit.done': return 'unit ' + e.target + ' ' + r.status + ': ' + num(r.confirmed) + ' confirmed, ' + num(r.rejected) + ' rejected';
            case 'report.write': return e.kind === 'start' ? 'ranking and writing the report' : 'report written: ' + num(r.findings) + ' findings';
            case 'registry.recorded': return 'registry recorded: ' + num(r.rules) + ' rules';
            case 'phase.run': return e.kind === 'start' ? 'arch-reference ' + e.phase + ' phase' : 'arch-reference ' + e.phase + ' ' + (r.status || '') + ': ' + num(r.llm_calls) + ' LLM calls, ' + usd(r.cost_usd);
            case 'step.run': return e.kind === 'start' ? 'arch-reference ' + e.phase + ': agents at work' : 'arch-reference ' + e.phase + ' step done';
            case 'group.dispatch': return many ? num(count) + ' map subagents dispatched' : e.agent + ' dispatched: ' + (r.modules || []).join(', ');
            case 'note': return many ? num(count) + ' notes recorded' + (e.agent ? ' by ' + e.agent : '') : who + 'note [' + r.category + '] ' + (r.title || '');
            case 'filter.decision': return many ? 'Jev judged ' + num(count) + ' notes' : 'Jev ' + (r.keep ? 'keeps ' : 'drops ') + (r.id || '') + (r.p !== null && r.p !== undefined ? ' (p ' + r.p + ', ' + r.why + ')' : ' (no answer: kept)');
            case 'reference.recorded': return 'reference architecture: ' + num(r.modules) + ' target modules, ' + num(r.gaps) + ' gaps, ' + num(r.rules) + ' rules';
            case 'gap': return many ? num(count) + ' gaps between the code and the reference' : 'gap [' + r.severity + '] ' + (r.title || '');
            case 'compare.rank': return many ? num(count) + ' fixes ranked' : 'ranked #' + r.rank + ' (' + r.source + '): ' + (r.title || '');
            default: return e.component + ' ' + e.action + (e.target ? ' ' + short(e.target) : '');
        }
    }

    // ---- model ----------------------------------------------------------------------------------------------------

    function buildModel(raw, graph, opts) {
        opts = opts || {};
        var g = graph || { repo: { name: 'repo', commit: null }, files: [], langs: [], lang: [], loc: [], test: [], group: [], groups: [], modules: [], module: [], cluster: [], edges: [], edgeStep: [], edgeSteps: EDGE_STEPS.slice() };
        var events = raw.map(function (e, k) { var c = Object.assign({}, e); c.k = k; c.t = Date.parse(e.ts); return c; })
            .filter(function (e) { return !isNaN(e.t); })
            .sort(function (a, b) { return a.t - b.t || a.k - b.k; });
        var t0 = events.length ? events[0].t : 0;
        var fileIndex = new Map(g.files.map(function (p, i) { return [p, i]; }));
        var moduleIndex = new Map(g.modules.map(function (m, i) { return [m, i]; }));
        var groupIndex = new Map(g.groups.map(function (x, i) { return [x.id, i]; }));
        var spans = new Map(), agents = new Map(), agentList = [];
        events.forEach(function (e, i) {
            e.t -= t0; e.i = i;
            e.fi = e.target !== undefined && fileIndex.has(e.target) ? fileIndex.get(e.target) : -1;
            e.ti = e.args && e.args.to !== undefined && fileIndex.has(e.args.to) ? fileIndex.get(e.args.to) : -1;
            e.gi = e.target_kind === 'group' && groupIndex.has(e.target) ? groupIndex.get(e.target) : -1;
            if (e.target_kind === 'module-pair' && e.target) {
                var mp = String(e.target).split('|');
                e.pair = moduleIndex.has(mp[0]) && moduleIndex.has(mp[1]) ? [moduleIndex.get(mp[0]), moduleIndex.get(mp[1])] : null;
            }
            if (e.kind === 'start') spans.set(e.span_id, { id: e.span_id, parent: e.parent_id || null, component: e.component, phase: e.phase, action: e.action, target: e.target, t0: e.t, t1: null, start: e, end: null, depth: 0 });
            else if (e.kind === 'end' && spans.has(e.span_id)) { var s = spans.get(e.span_id); s.t1 = e.t; s.end = e; }
            if (e.agent) {
                if (!agents.has(e.agent)) { var ag = { name: e.agent, idx: agentList.length, module: -1, unit: null, component: e.component }; agents.set(e.agent, ag); agentList.push(ag); }
                e.ai = agents.get(e.agent).idx;
                // A reference map subagent sits on the first module of its group.
                var mods = e.action === 'group.dispatch' && e.result && e.result.modules;
                if (mods && mods.length && moduleIndex.has(mods[0])) { agents.get(e.agent).module = moduleIndex.get(mods[0]); agents.get(e.agent).unit = e.target; }
                if (e.action === 'agent.session' && e.kind === 'start' && e.args && e.args.module !== undefined && moduleIndex.has(e.args.module)) {
                    agents.get(e.agent).module = moduleIndex.get(e.args.module);
                    agents.get(e.agent).unit = e.target;
                }
            } else e.ai = -1;
        });
        var end = events.length ? events[events.length - 1].t : 0;
        var spanList = Array.from(spans.values());
        spanList.forEach(function (s) {
            if (s.t1 === null) s.open = true;
            var d = 0, p = s.parent;
            while (p && spans.has(p) && d < 30) { d++; p = spans.get(p).parent; }
            s.depth = d;
            var parent = s.parent && spans.get(s.parent);
            s.root = !parent || parent.component !== s.component;
        });
        spanList.forEach(function (s) { if (s.t1 === null) s.t1Shown = end; });
        // Lanes: components in pipeline order, then any other.
        var comps = COMPONENTS.filter(function (c) { return events.some(function (e) { return e.component === c; }); });
        events.forEach(function (e) { if (comps.indexOf(e.component) < 0) comps.push(e.component); });

        var warp = timeWarp(events, spanList, opts.compress !== false);

        // Edge steps: when each language step of the first imports run starts and ends (real time).
        var steps = EDGE_STEPS.map(function () { return null; });
        spanList.forEach(function (s) {
            var k = STEP_OF_ACTION[s.action];
            if (k !== undefined && !steps[k]) steps[k] = { t0: s.t0, t1: s.t1 === null ? end : s.t1 };
        });
        var firstOf = function (action) { return spanList.filter(function (s) { return s.action === action; }).sort(function (a, b) { return a.t0 - b.t0; })[0] || null; };
        var groupsSpan = firstOf('groups.build'), clusterSpan = firstOf('clustering.run'), scanSpan = firstOf('files.scan');
        var lay = g.files.length ? layouts(g) : null;

        // Group pairs for the dependency bundles, with the edge count each language step brings.
        var G = g.groups.length, pairs = new Map();
        for (var e2 = 0; e2 < g.edges.length; e2 += 2) {
            var ga = g.group[g.edges[e2]], gb = g.group[g.edges[e2 + 1]];
            if (ga < 0 || gb < 0 || ga === gb) continue;
            var key = ga * G + gb, p = pairs.get(key);
            if (!p) { p = { a: ga, b: gb, total: 0, byStep: EDGE_STEPS.map(function () { return 0; }) }; pairs.set(key, p); }
            p.total++; p.byStep[g.edgeStep[e2 / 2]]++;
        }
        var groupPairs = Array.from(pairs.values()).sort(function (x, y) { return y.total - x.total; }).slice(0, 400);

        // Log: one entry per event, bulk events of one kind merged while they come in quick succession.
        var log = [], last = null;
        events.forEach(function (e) {
            if (e.action === 'tool.call' && e.kind === 'end' && e.status !== 'rejected') return;
            if (e.action === 'llm.call' && e.kind === 'start') return;
            if ((e.action === 'cluster.seed' || e.action === 'rule.check') && e.kind === 'start') return;
            var bulk = BULK[e.action] === 1 && !(e.action === 'rule.check' && e.component === 'depgraph');
            if (bulk && last && last.action === e.action && last.component === e.component && e.t - last.tLast < 1000 && last.kind === e.kind) {
                last.count++; last.tLast = e.t; return;
            }
            last = { t: e.t, tLast: e.t, action: e.action, component: e.component, kind: e.kind, count: 1, ev: e, agent: e.agent || null, status: e.status || null };
            log.push(last);
        });

        return {
            graph: g, events: events, spans: spanList, spanById: spans, agents: agentList, components: comps, duration: end, t0: t0,
            warp: warp, layout: lay, steps: steps, groupsSpan: groupsSpan, clusterSpan: clusterSpan, scanSpan: scanSpan,
            groupPairs: groupPairs, log: log, describe: describe,
        };
    }

    // ---- state ----------------------------------------------------------------------------------------------------

    function emptyCounters() {
        return { notes: 0, kept: 0, dropped: 0, gaps: 0, ranked: 0, spans: 0, tools: 0, llm: 0, tokens: 0, cost: 0, findings: 0, verdictsOk: 0, verdictsKo: 0, violations: 0, files: 0, edges: 0, groups: 0, backends: 0, filesWithFindings: 0, elapsed: 0 };
    }

    /** Counters and per-file state at a real time; apply events in order, reset to go back. */
    function ReplayState(model) { this.m = model; this.reset(); }
    ReplayState.prototype.reset = function () {
        var n = this.m.graph.files.length;
        this.next = 0; this.now = 0;
        this.c = {}; var self = this; this.m.components.forEach(function (k) { self.c[k] = emptyCounters(); });
        this.scanned = new Float32Array(n).fill(-1);
        this.lint = new Uint16Array(n);
        this.touchT = new Float32Array(n).fill(-1e9);
        this.touchK = new Uint8Array(n);
        this.verdict = new Int8Array(n); // 1 confirmed, -1 rejected
        this.finding = new Uint8Array(n);
        this.fix = new Uint8Array(n); // Fix-first rank (1..), 0 none
        this.gap = new Uint8Array(n); // a reference gap points here
        this.rankItems = [];
        this.signal = new Float32Array(n);
        this.recent = []; // transient effects {t, k, i, j, a}
        this.agents = this.m.agents.map(function () { return { active: 0, file: -1, tool: null, toolT: -1e9, thinking: false, since: -1e9, trail: [] }; });
        this.groupsFormed = 0; this.badges = []; this.pairVerdicts = []; this.fixItems = []; this.phase = null; this.lastEvent = null;
        this.backendActive = new Map();
    };
    var TOUCH = { scan: 1, lint: 2, violation: 3, read: 4, verdictOk: 5, verdictKo: 6, finding: 7, signal: 8, fix: 9, agentFinding: 10, note: 11, keep: 12, drop: 13, gap: 14, rank: 15 };
    ReplayState.TOUCH = TOUCH;
    ReplayState.prototype.touch = function (i, k, t) { if (i >= 0) { this.touchT[i] = t; this.touchK[i] = k; } };
    ReplayState.prototype.apply = function (e) {
        var c = this.c[e.component], r = e.result || {}, a = e.args || {};
        if (e.kind === 'end') c.spans++;
        // Model calls outside pi sessions (Jev in the reference filter) carry their usage on their own event.
        if (e.llm && e.action !== 'llm.call') { c.llm++; c.tokens += e.llm.total_tokens || 0; c.cost += e.llm.cost_usd || 0; }
        switch (e.action) {
            case 'note': c.notes++; this.touch(e.fi, TOUCH.note, e.t); break;
            case 'filter.decision':
                if (r.keep) c.kept++; else c.dropped++;
                this.touch(e.fi, r.keep ? TOUCH.keep : TOUCH.drop, e.t);
                break;
            case 'gap': c.gaps++; if (e.fi >= 0) this.gap[e.fi] = 1; this.touch(e.fi, TOUCH.gap, e.t); break;
            case 'compare.rank':
                c.ranked++;
                this.touch(e.fi, TOUCH.rank, e.t);
                if (r.rank <= 10) this.rankItems.push({ rank: r.rank, title: r.title, source: r.source, fi: e.fi, t: e.t });
                break;
            case 'depgraph.build':
                // A second build (with the agent's findings) starts its counts again.
                if (e.kind === 'start') { c.files = 0; c.edges = 0; c.groups = 0; c.violations = 0; this.scanned.fill(-1); }
                break;
            case 'fixfirst.rank':
                if (e.kind === 'start') { this.fixItems = []; this.fix.fill(0); }
                break;
            case 'backend.run':
                if (e.kind === 'start') { c.tools++; this.backendActive.set(e.span_id, { langs: a.languages || [], t: e.t, target: e.target }); }
                else { c.backends++; this.backendActive.delete(e.span_id); }
                break;
            case 'file.findings':
                if (e.fi >= 0) { if (!this.lint[e.fi]) c.filesWithFindings++; this.lint[e.fi] = Math.min(65535, this.lint[e.fi] + (r.findings || 0)); this.touch(e.fi, TOUCH.lint, e.t); }
                c.findings += r.findings || 0;
                break;
            case 'scan.file':
                if (e.fi >= 0 && this.scanned[e.fi] < 0) { this.scanned[e.fi] = e.t; c.files++; }
                this.touch(e.fi, TOUCH.scan, e.t);
                break;
            case 'imports.java.resolve': case 'imports.typescript': case 'imports.http': case 'imports.python': case 'imports.dart': case 'imports.cpp':
                if (e.kind === 'end') c.edges += r.edges || 0;
                break;
            case 'group.formed': c.groups++; this.groupsFormed++; break;
            case 'rule.violation':
                c.violations++;
                this.touch(e.fi, TOUCH.violation, e.t);
                this.recent.push({ t: e.t, k: TOUCH.violation, i: e.fi, j: e.ti });
                break;
            case 'signal.file': if (e.fi >= 0) { this.signal[e.fi] = Math.max(r.hotspot || 0, r.godClass || 0, r.fatController || 0); this.touch(e.fi, TOUCH.signal, e.t); } break;
            case 'fixfirst.item':
                if (e.fi >= 0 && r.rank <= 10 && !this.fix[e.fi]) this.fix[e.fi] = r.rank;
                this.touch(e.fi, TOUCH.fix, e.t);
                if (r.rank <= 10) this.fixItems.push({ rank: r.rank, title: r.title, fi: e.fi, gi: e.gi, t: e.t, target: e.target });
                break;
            case 'agent.finding': this.touch(e.fi, TOUCH.agentFinding, e.t); break;
            case 'llm.call':
                if (e.kind !== 'start') { c.llm++; if (e.llm) { c.tokens += e.llm.total_tokens || 0; c.cost += e.llm.cost_usd || 0; } }
                if (e.ai >= 0) this.agents[e.ai].thinking = e.kind === 'start';
                break;
            case 'tool.call':
                if (e.kind === 'start') {
                    c.tools++;
                    if (e.ai >= 0) {
                        var ag = this.agents[e.ai];
                        ag.tool = a.tool || null; ag.toolT = e.t;
                        if (e.fi >= 0) { ag.file = e.fi; ag.trail.push({ t: e.t, i: e.fi }); if (ag.trail.length > 24) ag.trail.shift(); this.touch(e.fi, TOUCH.read, e.t); }
                    }
                }
                break;
            case 'agent.session':
                if (e.ai >= 0) { var s = this.agents[e.ai]; s.active += e.kind === 'start' ? 1 : -1; if (e.kind === 'start') s.since = e.t; else s.thinking = false; }
                break;
            case 'verdict':
                if (r.verdict === 'confirmed') { c.verdictsOk++; if (e.fi >= 0) this.verdict[e.fi] = 1; this.touch(e.fi, TOUCH.verdictOk, e.t); }
                else { c.verdictsKo++; if (e.fi >= 0 && this.verdict[e.fi] !== 1) this.verdict[e.fi] = -1; this.touch(e.fi, TOUCH.verdictKo, e.t); }
                this.badges.push({ t: e.t, fi: e.fi, ok: r.verdict === 'confirmed', text: r.candidate || '', agent: e.ai });
                if (e.pair) this.pairVerdicts.push({ t: e.t, a: e.pair[0], b: e.pair[1], ok: r.verdict === 'confirmed' });
                break;
            case 'finding':
                c.findings++;
                if (e.fi >= 0) this.finding[e.fi] = 1;
                this.touch(e.fi, TOUCH.finding, e.t);
                break;
        }
        if (e.kind === 'start' && e.component !== 'pipeline' && e.action !== 'tool.call' && e.action !== 'llm.call' && e.action !== 'agent.session') this.phase = e;
        this.lastEvent = e;
        if (this.recent.length > 4000) this.recent.splice(0, this.recent.length - 3000);
    };
    /** Applies every event up to real time t (resets first when t is earlier than the last call). */
    ReplayState.prototype.applyUntil = function (t) {
        if (t < this.now) this.reset();
        var ev = this.m.events;
        while (this.next < ev.length && ev[this.next].t <= t) this.apply(ev[this.next++]);
        this.now = t;
        // Time spent per component so far: its root spans, clipped to now.
        var self = this;
        this.m.components.forEach(function (k) { self.c[k].elapsed = 0; });
        this.m.spans.forEach(function (s) {
            if (!s.root) return;
            var t1 = s.t1 === null ? self.m.duration : s.t1;
            self.c[s.component].elapsed += Math.max(0, Math.min(t, t1) - s.t0);
        });
        return this;
    };
    /** Open spans at the current time (innermost last), for the phase banner. */
    ReplayState.prototype.openSpans = function () {
        var t = this.now;
        return this.m.spans.filter(function (s) { return s.t0 <= t && (s.t1 === null || s.t1 >= t); }).sort(function (a, b) { return a.depth - b.depth || a.t0 - b.t0; });
    };

    var api = { COMPONENTS: COMPONENTS, EDGE_STEPS: EDGE_STEPS, parseJsonl: parseJsonl, compactGraph: compactGraph, buildModel: buildModel, ReplayState: ReplayState, describe: describe, layouts: layouts, timeWarp: timeWarp, fmt: { num: num, short: short, tokens: tokens, usd: usd } };
    root.ReplayModel = api;
})(typeof window !== 'undefined' ? window : globalThis);

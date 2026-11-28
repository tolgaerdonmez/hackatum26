/*
 * Pipeline replay: plays an event log back on the module graph. Data comes from replay-data.js (written by
 * npm run pipeline -- pack) or from a trace.jsonl (and graph.json) loaded in the page. model.js does the computing;
 * this file draws: the file graph on a canvas, the side counters and action log, and the timeline.
 */
(function () {
    'use strict';
    var RM = window.ReplayModel, F = RM.fmt, T = RM.ReplayState.TOUCH;
    var COMP_COLOR = { pipeline: '#9aa4b2', 'lint-aggregator': '#f2b134', depgraph: '#38bdf8', 'arch-agent': '#a78bfa', 'arch-reference': '#f472b6' };
    var LANG_COLOR = { Java: '#f59e0b', TypeScript: '#60a5fa', JavaScript: '#facc15', HTML: '#fb7185', CSS: '#c084fc', SCSS: '#c084fc', Less: '#c084fc', Python: '#4ade80', Dart: '#2dd4bf', Kotlin: '#e879f9', Groovy: '#94a3b8', Shell: '#a3e635', YAML: '#64748b', XML: '#64748b', JSON: '#64748b', SQL: '#93c5fd', 'C++': '#f472b6', C: '#f9a8d4', Go: '#67e8f9', Rust: '#fdba74' };
    var AGENT_COLORS = ['#c4b5fd', '#f9a8d4', '#67e8f9', '#fdba74', '#86efac', '#fde047', '#93c5fd', '#fca5a5', '#d8b4fe', '#5eead4'];
    var TOUCH_COLOR = {};
    TOUCH_COLOR[T.scan] = '#7dd3fc'; TOUCH_COLOR[T.lint] = '#fbbf24'; TOUCH_COLOR[T.violation] = '#f43f5e'; TOUCH_COLOR[T.read] = '#e9d5ff';
    TOUCH_COLOR[T.verdictOk] = '#ef4444'; TOUCH_COLOR[T.verdictKo] = '#34d399'; TOUCH_COLOR[T.finding] = '#fb923c'; TOUCH_COLOR[T.signal] = '#c084fc'; TOUCH_COLOR[T.fix] = '#fde047'; TOUCH_COLOR[T.agentFinding] = '#a78bfa';
    TOUCH_COLOR[T.note] = '#f9a8d4'; TOUCH_COLOR[T.keep] = '#86efac'; TOUCH_COLOR[T.drop] = '#64748b'; TOUCH_COLOR[T.gap] = '#f472b6'; TOUCH_COLOR[T.rank] = '#f472b6';
    var GLOW_MS = 1400, VIOLATION_MS = 1700, SPEEDS = [0.5, 1, 2, 4, 8, 16, 32, 64];

    var $ = function (id) { return document.getElementById(id); };
    var world = $('world'), wctx = world.getContext('2d'), tl = $('timeline'), tctx = tl.getContext('2d');
    var M = null, S = null, data = null;
    var disp = 0, playing = false, speed = 4, compress = true, lastFrame = 0, sideAt = 0;
    var view = { s: 1, x: 0, y: 0, fitted: false }, dpr = window.devicePixelRatio || 1, W = 0, H = 0;
    var pos = null, stepEdges = null, langOfFile = null, moduleFiles = null, agentPos = [], tlCache = null, hover = -1;

    function hexToRgb(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    function mix(a, b, t) { var x = hexToRgb(a), y = hexToRgb(b); return 'rgb(' + Math.round(x[0] + (y[0] - x[0]) * t) + ',' + Math.round(x[1] + (y[1] - x[1]) * t) + ',' + Math.round(x[2] + (y[2] - x[2]) * t) + ')'; }
    function ease(t) { t = Math.max(0, Math.min(1, t)); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
    function clock(ms) { ms = Math.max(0, ms); var s = Math.floor(ms / 1000), m = Math.floor(s / 60); return m + ':' + String(s % 60).padStart(2, '0'); }

    // ---- loading --------------------------------------------------------------------------------------------------

    function folderGraph(events) {
        // No graph.json: the files the events name, grouped by their first folders.
        var files = [], seen = new Set();
        events.forEach(function (e) { if (e.target_kind === 'file' && e.target && !seen.has(e.target)) { seen.add(e.target); files.push(e.target); } });
        files.sort();
        var groups = [], gi = new Map();
        var group = files.map(function (p) {
            var parts = p.split('/'), key = parts.slice(0, Math.min(parts.length - 1, 3)).join('/') || '.';
            if (!gi.has(key)) { gi.set(key, groups.length); groups.push({ id: key, name: key, bucket: false }); }
            return gi.get(key);
        });
        var ext = function (p) { var m = /\.([a-z0-9]+)$/i.exec(p); var e = m ? m[1].toLowerCase() : ''; return e === 'java' ? 'Java' : /^(ts|tsx)$/.test(e) ? 'TypeScript' : /^(js|mjs|cjs|jsx)$/.test(e) ? 'JavaScript' : e === 'py' ? 'Python' : e === 'dart' ? 'Dart' : e === 'html' ? 'HTML' : 'other'; };
        var langs = Array.from(new Set(files.map(ext))).sort();
        return { repo: { name: 'repo', commit: null }, files: files, langs: langs, lang: files.map(function (p) { return langs.indexOf(ext(p)); }), loc: files.map(function () { return 100; }), test: files.map(function () { return 0; }), group: group, groups: groups, modules: [], module: files.map(function () { return -1; }), cluster: files.map(function () { return 0; }), edges: [], edgeStep: [], edgeSteps: RM.EDGE_STEPS.slice() };
    }

    function load(d) {
        data = d;
        M = RM.buildModel(d.events, d.graph || folderGraph(d.events), { compress: compress });
        S = new RM.ReplayState(M);
        var g = M.graph;
        langOfFile = g.lang.map(function (k) { return g.langs[k]; });
        stepEdges = g.edgeSteps.map(function () { return []; });
        for (var e = 0; e < g.edgeStep.length; e++) stepEdges[g.edgeStep[e]].push(e);
        moduleFiles = g.modules.map(function () { return []; });
        g.module.forEach(function (m, i) { if (m >= 0) moduleFiles[m].push(i); });
        pos = new Float32Array(2 * g.files.length);
        agentPos = M.agents.map(function () { return null; });
        var root = M.events.filter(function (e) { return e.action === 'pipeline.run' && e.kind === 'start'; })[0] || M.events[0];
        var cost = M.events.reduce(function (s, e) { return s + (e.llm ? e.llm.cost_usd || 0 : 0); }, 0);
        $('runinfo').textContent = (g.repo.name || 'repo') + (g.repo.commit ? '@' + g.repo.commit.slice(0, 10) : '') + ' · run ' + (d.runId || (root && root.run_id) || '?') + ' · ' + F.num(M.events.length) + ' events · ' + clock(M.duration) + ' real time · LLM ' + F.usd(cost);
        $('legend-top').innerHTML = M.components.map(function (c) { return '<span style="--c:' + (COMP_COLOR[c] || '#888') + '">' + c + '</span>'; }).join('');
        var total = M.warp.total;
        speed = SPEEDS.filter(function (s) { return s >= 1 && total / s <= 150000; })[0] || 64;
        buildSpeeds();
        buildLegend();
        $('drop').hidden = true;
        tlCache = null; view.fitted = false;
        readHash();
        resize();
    }

    function readHash() {
        var h = new URLSearchParams(location.hash.slice(1));
        if (h.has('speed')) speed = Number(h.get('speed')) || speed;
        if (h.has('t')) disp = Math.min(M.warp.total, Number(h.get('t')) * 1000 || 0);
        else if (h.has('at')) disp = M.warp.total * Math.max(0, Math.min(1, Number(h.get('at'))));
        playing = h.get('play') === '1';
        buildSpeeds();
    }

    function onFiles(list) {
        var files = Array.from(list), traceFile = null, graphFile = null;
        files.forEach(function (f) { if (/\.jsonl$/i.test(f.name)) traceFile = f; else if (/\.json$/i.test(f.name)) graphFile = f; });
        if (!traceFile) { alert('Pick a trace.jsonl (and optionally depgraph\'s graph.json).'); return; }
        var read = function (f) { return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = no; r.readAsText(f); }); };
        Promise.all([read(traceFile), graphFile ? read(graphFile) : Promise.resolve(null)]).then(function (x) {
            var events = RM.parseJsonl(x[0]);
            var graph = x[1] ? JSON.parse(x[1]) : null;
            if (graph && !Array.isArray(graph.files)) graph = null;
            if (graph && graph.files.length && typeof graph.files[0] === 'object') graph = RM.compactGraph(graph);
            load({ runId: events[0] && events[0].run_id, events: events, graph: graph });
        }).catch(function (e) { alert('Could not load: ' + e.message); });
    }

    // ---- layout over time -----------------------------------------------------------------------------------------

    /** Which layout the files are in at display time d: scan disc, groups, clusters, with the blends between. */
    function layoutAt(d) {
        var L = M.layout, w = M.warp;
        if (!L) return { a: null, b: null, t: 0, groupAlpha: 0, clusterAlpha: 0 };
        if (!M.groupsSpan) return { a: L.groups.pos, b: null, t: 0, groupAlpha: 1, clusterAlpha: 0 };
        var g1 = w.toDisplay(M.groupsSpan.t1 === null ? M.duration : M.groupsSpan.t1), GT = 1800;
        if (d < g1) return { a: L.scan, b: null, t: 0, groupAlpha: 0, clusterAlpha: 0 };
        if (d < g1 + GT) { var u = ease((d - g1) / GT); return { a: L.scan, b: L.groups.pos, t: u, groupAlpha: u, clusterAlpha: 0 }; }
        if (M.clusterSpan) {
            var c0 = w.toDisplay(M.clusterSpan.t0), c1 = w.toDisplay(M.clusterSpan.t1 === null ? M.duration : M.clusterSpan.t1);
            var IN = Math.min(2400, Math.max(600, (c1 - c0) * 0.35)), OUT = 2200, HOLD = 900;
            if (d >= c0 && d < c0 + IN) { var v = ease((d - c0) / IN); return { a: L.groups.pos, b: L.clusters.pos, t: v, groupAlpha: 1 - v, clusterAlpha: v }; }
            if (d >= c0 + IN && d < c1 + HOLD) return { a: L.clusters.pos, b: null, t: 0, groupAlpha: 0, clusterAlpha: 1 };
            if (d >= c1 + HOLD && d < c1 + HOLD + OUT) { var q = ease((d - c1 - HOLD) / OUT); return { a: L.clusters.pos, b: L.groups.pos, t: q, groupAlpha: q, clusterAlpha: 1 - q }; }
        }
        return { a: L.groups.pos, b: null, t: 0, groupAlpha: 1, clusterAlpha: 0 };
    }

    function stepProgress(k, real) {
        var s = M.steps[k];
        if (!s) return real >= 0 && M.steps.some(function (x) { return x && real >= x.t1; }) ? 1 : 0;
        if (real <= s.t0) return 0;
        if (real >= s.t1) return 1;
        return (real - s.t0) / Math.max(1, s.t1 - s.t0);
    }

    // ---- drawing --------------------------------------------------------------------------------------------------

    function fit() {
        if (!M || !M.layout) return;
        var L = M.layout.groups, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (var k = 0; k < L.r.length; k++) {
            if (!L.members[k]) continue;
            minX = Math.min(minX, L.cx[k] - L.r[k]); maxX = Math.max(maxX, L.cx[k] + L.r[k]);
            minY = Math.min(minY, L.cy[k] - L.r[k]); maxY = Math.max(maxY, L.cy[k] + L.r[k]);
        }
        var sr = Math.sqrt(M.graph.files.length) * 1.05;
        minX = Math.min(minX, -sr); maxX = Math.max(maxX, sr); minY = Math.min(minY, -sr); maxY = Math.max(maxY, sr);
        // Room on the right for the Fix-first panel.
        var padTop = 90, padBottom = 40, padSide = 30, padRight = W > 1100 ? 320 : 30;
        view.s = Math.min((W - padSide - padRight) / (maxX - minX), (H - padTop - padBottom) / (maxY - minY));
        view.x = padSide + (W - padSide - padRight) / 2 - (minX + maxX) / 2 * view.s;
        view.y = padTop + (H - padTop - padBottom) / 2 - (minY + maxY) / 2 * view.s;
        view.fitted = true;
    }
    function sx(x) { return x * view.s + view.x; }
    function sy(y) { return y * view.s + view.y; }

    function resize() {
        dpr = window.devicePixelRatio || 1;
        var r = world.getBoundingClientRect();
        W = r.width; H = r.height;
        world.width = Math.round(W * dpr); world.height = Math.round(H * dpr);
        var tr = tl.getBoundingClientRect();
        tl.width = Math.round(tr.width * dpr); tl.height = Math.round(tr.height * dpr);
        tlCache = null;
        if (M && !view.fitted) fit();
    }

    function computePositions(lay) {
        var n = M.graph.files.length, a = lay.a, b = lay.b, t = lay.t;
        if (!a) return;
        if (!b) { pos.set(a); return; }
        for (var i = 0; i < 2 * n; i++) pos[i] = a[i] + (b[i] - a[i]) * t;
    }

    function drawWorld(real) {
        var ctx = wctx, g = M.graph, n = g.files.length;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#0b0f17'; ctx.fillRect(0, 0, W, H);
        if (!M.layout) return;
        var lay = layoutAt(disp);
        computePositions(lay);
        var s = view.s, L = M.layout;

        // Group and cluster discs.
        var discs = function (D, alpha, stroke, fill, labels, names) {
            if (alpha <= 0.01) return;
            ctx.globalAlpha = alpha;
            for (var k = 0; k < D.r.length; k++) {
                if (!D.members[k]) continue;
                var x = sx(D.cx[k]), y = sy(D.cy[k]), r = D.r[k] * s;
                ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
                ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke();
                if (labels && r > 16) {
                    ctx.fillStyle = '#9fb0c6'; ctx.font = (r > 60 ? 12 : 10.5) + 'px ui-sans-serif, system-ui'; ctx.textAlign = 'center';
                    ctx.fillText(names(k), x, y - r - 4);
                }
            }
            ctx.globalAlpha = 1;
        };
        var groupsFormed = M.groupsSpan && real >= (M.groupsSpan.t1 || 0);
        discs(L.groups, lay.groupAlpha * (groupsFormed ? 1 : 0), '#243247', 'rgba(56,189,248,0.035)', true, function (k) { return g.groups[k].name; });
        discs(L.clusters, lay.clusterAlpha, '#3b2f5c', 'rgba(167,139,250,0.05)', true, function (k) { return 'cluster ' + (k + 1); });

        // Dependency bundles between groups, growing with each resolver step.
        if (lay.groupAlpha > 0.05 && M.groupPairs.length) {
            var prog = M.graph.edgeSteps.map(function (_, k) { return stepProgress(k, real); });
            ctx.globalAlpha = 0.55 * lay.groupAlpha;
            ctx.lineCap = 'round';
            for (var p = 0; p < M.groupPairs.length; p++) {
                var gp = M.groupPairs[p], vis = 0;
                for (var k2 = 0; k2 < gp.byStep.length; k2++) vis += gp.byStep[k2] * prog[k2];
                if (vis < 1) continue;
                var x1 = sx(L.groups.cx[gp.a]), y1 = sy(L.groups.cy[gp.a]), x2 = sx(L.groups.cx[gp.b]), y2 = sy(L.groups.cy[gp.b]);
                var mx = (x1 + x2) / 2 + (y1 - y2) * 0.12, my = (y1 + y2) / 2 + (x2 - x1) * 0.12;
                ctx.strokeStyle = 'rgba(96,165,250,' + Math.min(0.5, 0.05 + Math.log2(1 + vis) / 22) + ')';
                ctx.lineWidth = Math.min(5, 0.4 + Math.log2(1 + vis) / 3);
                ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo(mx, my, x2, y2); ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }

        // File edges flickering in while a resolver step runs.
        for (var k3 = 0; k3 < stepEdges.length; k3++) {
            var st = M.steps[k3];
            if (!st || real < st.t0 || real > st.t1 + 400 || !stepEdges[k3].length) continue;
            var list = stepEdges[k3], count = Math.min(list.length, 90), seed = Math.floor(disp / 90);
            ctx.strokeStyle = k3 === 0 ? 'rgba(245,158,11,0.35)' : k3 === 2 ? 'rgba(244,114,182,0.45)' : 'rgba(96,165,250,0.35)';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            for (var c = 0; c < count; c++) {
                var e = list[(seed * 7919 + c * 104729) % list.length], a = g.edges[2 * e], b = g.edges[2 * e + 1];
                ctx.moveTo(sx(pos[2 * a]), sy(pos[2 * a + 1])); ctx.lineTo(sx(pos[2 * b]), sy(pos[2 * b + 1]));
            }
            ctx.stroke();
        }

        // Rule violations: a red line from the importing file to the forbidden target, fading out.
        var vFrom = M.warp.toReal(disp - VIOLATION_MS), drawn = 0;
        ctx.lineWidth = 1;
        for (var v = S.recent.length - 1; v >= 0 && drawn < 1400; v--) {
            var fx = S.recent[v];
            if (fx.t < vFrom) break;
            if (fx.i < 0 || fx.j < 0) continue;
            var age = (disp - M.warp.toDisplay(fx.t)) / VIOLATION_MS;
            ctx.strokeStyle = 'rgba(244,63,94,' + (0.55 * (1 - age)).toFixed(3) + ')';
            ctx.beginPath(); ctx.moveTo(sx(pos[2 * fx.i]), sy(pos[2 * fx.i + 1])); ctx.lineTo(sx(pos[2 * fx.j]), sy(pos[2 * fx.j + 1])); ctx.stroke();
            drawn++;
        }

        // Files: batched by colour.
        var active = []; S.backendActive.forEach(function (b) { active.push(b.langs.map(function (x) { return String(x).toLowerCase(); })); });
        var activeLangs = {}; active.forEach(function (ls) { ls.forEach(function (l) { activeLangs[l] = 1; }); });
        var pulse = 0.5 + 0.5 * Math.sin(disp / 160);
        var buckets = new Map(), r0 = Math.max(0.9, 0.42 * s);
        for (var i = 0; i < n; i++) {
            var lang = langOfFile[i], scanned = S.scanned[i] >= 0, lint = S.lint[i], key;
            if (!scanned) {
                var busy = activeLangs[String(lang).toLowerCase()] || (activeLangs.typescript && lang === 'JavaScript');
                key = lint ? 'ember' + Math.min(3, Math.floor(Math.log2(1 + lint) / 2)) : busy ? 'busy' : 'ghost';
            } else key = 'L' + lang + (lint ? Math.min(2, Math.floor(Math.log2(1 + lint) / 2.5)) : 0);
            var bkt = buckets.get(key); if (!bkt) { bkt = []; buckets.set(key, bkt); } bkt.push(i);
        }
        buckets.forEach(function (ids, key) {
            var col;
            if (key === 'ghost') col = '#1c2432';
            else if (key === 'busy') col = mix('#1c2432', '#f2b134', 0.25 + 0.35 * pulse);
            else if (key.indexOf('ember') === 0) col = mix('#3b2a12', '#fbbf24', 0.35 + 0.2 * Number(key.slice(5)));
            else { var lg = key.slice(1, -1), heat = Number(key.slice(-1)); col = heat ? mix(LANG_COLOR[lg] || '#94a3b8', '#fb923c', 0.25 * heat) : (LANG_COLOR[lg] || '#94a3b8'); }
            ctx.fillStyle = col;
            for (var q = 0; q < ids.length; q++) {
                var j = ids[q], rr = key === 'ghost' ? r0 * 0.7 : r0 * (0.75 + Math.min(0.6, Math.sqrt(g.loc[j]) / 45));
                ctx.fillRect(sx(pos[2 * j]) - rr, sy(pos[2 * j + 1]) - rr, 2 * rr, 2 * rr);
            }
        });

        // Glows: files touched in the last GLOW_MS of display time.
        var gFrom = M.warp.toReal(disp - GLOW_MS);
        for (var i2 = 0; i2 < n; i2++) {
            var tt = S.touchT[i2];
            if (tt < gFrom || tt > real) continue;
            var ag = (disp - M.warp.toDisplay(tt)) / GLOW_MS;
            if (ag < 0 || ag > 1) continue;
            var kind = S.touchK[i2], big = kind >= T.verdictOk && kind !== T.note && kind !== T.keep && kind !== T.drop, rad = r0 * (1.6 + 3.2 * ag) * (big ? 1.8 : 1);
            ctx.globalAlpha = (1 - ag) * (kind === T.scan ? 0.35 : 0.85);
            ctx.strokeStyle = TOUCH_COLOR[kind] || '#fff'; ctx.lineWidth = big ? 2 : 1.2;
            ctx.beginPath(); ctx.arc(sx(pos[2 * i2]), sy(pos[2 * i2 + 1]), rad, 0, 2 * Math.PI); ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Persistent marks: signals (after the signals step), findings, verdicts, Fix first.
        for (var i3 = 0; i3 < n; i3++) {
            var x3 = sx(pos[2 * i3]), y3 = sy(pos[2 * i3 + 1]);
            if (S.signal[i3] >= 0.35) { ctx.strokeStyle = 'rgba(192,132,252,' + (0.25 + 0.5 * S.signal[i3]).toFixed(2) + ')'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x3, y3, r0 * 2.2, 0, 2 * Math.PI); ctx.stroke(); }
            if (S.gap[i3]) { var rg = Math.max(4, r0 * 2.6); ctx.strokeStyle = '#f472b6'; ctx.lineWidth = 1.6; ctx.strokeRect(x3 - rg, y3 - rg, 2 * rg, 2 * rg); }
            if (S.finding[i3] && !S.verdict[i3]) { ctx.fillStyle = '#fb923c'; ctx.beginPath(); ctx.moveTo(x3, y3 - r0 * 2); ctx.lineTo(x3 + r0 * 1.6, y3); ctx.lineTo(x3, y3 + r0 * 2); ctx.lineTo(x3 - r0 * 1.6, y3); ctx.closePath(); ctx.globalAlpha = 0.8; ctx.fill(); ctx.globalAlpha = 1; }
            if (S.verdict[i3]) {
                var ok = S.verdict[i3] === 1, rv = Math.max(5, r0 * 3);
                ctx.lineWidth = 2; ctx.strokeStyle = ok ? '#ef4444' : '#34d399'; ctx.fillStyle = ok ? 'rgba(239,68,68,0.25)' : 'rgba(52,211,153,0.18)';
                ctx.beginPath(); ctx.arc(x3, y3, rv, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
                ctx.fillStyle = ok ? '#fecaca' : '#bbf7d0'; ctx.font = 'bold ' + Math.round(rv * 1.3) + 'px ui-sans-serif, system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText(ok ? '!' : '✓', x3, y3 + 0.5); ctx.textBaseline = 'alphabetic';
            }
        }
        S.fixItems.forEach(function (f) {
            var x4, y4;
            if (f.fi >= 0) { x4 = sx(pos[2 * f.fi]); y4 = sy(pos[2 * f.fi + 1]); }
            else if (f.gi >= 0 && lay.groupAlpha > 0.5) { x4 = sx(L.groups.cx[f.gi]); y4 = sy(L.groups.cy[f.gi] - L.groups.r[f.gi]); }
            else return;
            var pop = Math.min(1, (disp - M.warp.toDisplay(f.t)) / 500), rf = 9 * (0.6 + 0.4 * ease(pop));
            ctx.fillStyle = '#fde047'; ctx.strokeStyle = '#0b0f17'; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(x4, y4, rf, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#1a1400'; ctx.font = 'bold 10px ui-sans-serif, system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(String(f.rank), x4, y4 + 0.5); ctx.textBaseline = 'alphabetic';
        });

        // Verdicts on module pairs (boundary candidates): a dashed line between the two modules, a badge in the middle.
        S.pairVerdicts.forEach(function (pv) {
            var ca = moduleCentre(pv.a), cb = moduleCentre(pv.b);
            if (!ca || !cb) return;
            var x1 = sx(ca[0]), y1 = sy(ca[1]), x2 = sx(cb[0]), y2 = sy(cb[1]);
            ctx.setLineDash([5, 4]); ctx.lineWidth = 1.6; ctx.strokeStyle = pv.ok ? 'rgba(239,68,68,0.75)' : 'rgba(52,211,153,0.6)';
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
            var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
            ctx.fillStyle = pv.ok ? '#ef4444' : '#10b981'; ctx.beginPath(); ctx.arc(mx, my, 6, 0, 2 * Math.PI); ctx.fill();
            ctx.fillStyle = '#fff'; ctx.font = 'bold 9px ui-sans-serif, system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(pv.ok ? '!' : '✓', mx, my + 0.5); ctx.textBaseline = 'alphabetic';
        });
        // The reference swarm's ranked fixes: pink numbered pins, beside any Fix-first pin.
        S.rankItems.forEach(function (f) {
            if (f.fi < 0) return;
            var x5 = sx(pos[2 * f.fi]) + 11, y5 = sy(pos[2 * f.fi + 1]) - 9, pop = Math.min(1, (disp - M.warp.toDisplay(f.t)) / 500), rr5 = 8 * (0.6 + 0.4 * ease(pop));
            ctx.fillStyle = '#f472b6'; ctx.strokeStyle = '#0b0f17'; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(x5, y5, rr5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#2a0718'; ctx.font = 'bold 9.5px ui-sans-serif, system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(String(f.rank), x5, y5 + 0.5); ctx.textBaseline = 'alphabetic';
        });
        drawAgents(real);
        if (hover >= 0) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(sx(pos[2 * hover]), sy(pos[2 * hover + 1]), r0 * 2.5, 0, 2 * Math.PI); ctx.stroke(); }
    }

    function moduleCentre(m) {
        var fs = moduleFiles[m]; if (!fs || !fs.length) return null;
        var x = 0, y = 0; for (var k = 0; k < fs.length; k++) { x += pos[2 * fs[k]]; y += pos[2 * fs[k] + 1]; }
        return [x / fs.length, y / fs.length];
    }

    var PLAY_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M4.5 2.5v11l9-5.5z"/></svg>';
    var PAUSE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>';

    function drawAgents(real) {
        var ctx = wctx, placed = [];
        M.agents.forEach(function (a, k) {
            var st = S.agents[k];
            if (st.active <= 0) { agentPos[k] = null; return; }
            var color = AGENT_COLORS[k % AGENT_COLORS.length], target = null;
            if (st.file >= 0) target = [pos[2 * st.file], pos[2 * st.file + 1]];
            else if (a.module >= 0) target = moduleCentre(a.module);
            if (!target) target = [0, 0];
            var p = agentPos[k];
            if (!p) p = agentPos[k] = (a.module >= 0 && moduleCentre(a.module)) || target.slice();
            var ease2 = playing ? 0.12 : 1;
            p[0] += (target[0] - p[0]) * ease2; p[1] += (target[1] - p[1]) * ease2;
            // Trail through the files it read.
            if (st.trail.length > 1) {
                ctx.strokeStyle = color; ctx.lineWidth = 1.4;
                for (var q = 1; q < st.trail.length; q++) {
                    var u = st.trail[q - 1].i, v = st.trail[q].i;
                    ctx.globalAlpha = 0.08 + 0.4 * q / st.trail.length;
                    ctx.beginPath(); ctx.moveTo(sx(pos[2 * u]), sy(pos[2 * u + 1])); ctx.lineTo(sx(pos[2 * v]), sy(pos[2 * v + 1])); ctx.stroke();
                }
                ctx.globalAlpha = 1;
            }
            var x = sx(p[0]), y = sy(p[1]);
            if (st.thinking) {
                var ph = (disp % 1200) / 1200;
                ctx.strokeStyle = color; ctx.globalAlpha = 1 - ph; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(x, y, 8 + 14 * ph, 0, 2 * Math.PI); ctx.stroke(); ctx.globalAlpha = 1;
            }
            ctx.fillStyle = color; ctx.strokeStyle = '#0b0f17'; ctx.lineWidth = 2.5;
            ctx.beginPath(); ctx.arc(x, y, 7, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
            var label = a.name.replace(/^reviewer:/, '');
            var toolAge = real - st.toolT;
            var sub = st.thinking ? 'thinking…' : st.tool && toolAge < 6000 ? st.tool : '';
            ctx.font = '600 11.5px ui-sans-serif, system-ui'; ctx.textAlign = 'left';
            var w = Math.max(ctx.measureText(label).width, sub ? ctx.measureText(sub).width * 0.92 : 0) + 12;
            // Labels never overlap: try right, then left of the marker, then without the second line; else the marker stands alone.
            var bh = sub ? 30 : 17, by = y - 13, bx = x + 10;
            var hit = function (bx) { return placed.some(function (r) { return bx < r[0] + r[2] && bx + w > r[0] && by < r[1] + r[3] && by + bh > r[1]; }); };
            if (hit(bx)) bx = x - 10 - w;
            if (hit(bx) && sub) { sub = ''; bh = 17; w = ctx.measureText(label).width + 12; bx = x + 10; if (hit(bx)) bx = x - 10 - w; }
            if (hit(bx)) return;
            placed.push([bx, by, w, bh]);
            ctx.fillStyle = 'rgba(11,15,23,0.82)'; ctx.fillRect(bx, by, w, bh);
            ctx.fillStyle = color; ctx.fillText(label, bx + 6, y - 1);
            if (sub) { ctx.fillStyle = '#cbd5e1'; ctx.font = '10.5px ui-sans-serif, system-ui'; ctx.fillText(sub, bx + 6, y + 12); }
        });
    }

    // ---- timeline -------------------------------------------------------------------------------------------------

    var TL = { left: 112, top: 16, lane: 20 };
    function laneRows() {
        // One lane per component; arch-agent and arch-reference sessions get extra rows below their lane.
        var rows = [], sessionRows = {};
        M.components.forEach(function (c) {
            rows.push({ comp: c, kind: 'lane' });
            var sess = M.spans.filter(function (s) { return s.component === c && s.action === 'agent.session'; }).sort(function (a, b) { return a.t0 - b.t0; });
            if (!sess.length) return;
            var ends = [];
            sess.forEach(function (s) {
                var r = ends.findIndex(function (e) { return e <= s.t0; });
                if (r < 0) { r = ends.length; ends.push(0); }
                ends[r] = s.t1 === null ? M.duration : s.t1;
                sessionRows[s.id] = r;
            });
            for (var k = 0; k < Math.min(ends.length, 8); k++) rows.push({ comp: c, kind: 'sessions', row: k });
        });
        return { rows: rows, sessionRows: sessionRows };
    }

    function drawTimeline(real) {
        var ctx = tctx, w = tl.width / dpr, h0 = tl.height / dpr, total = Math.max(1, M.warp.total);
        if (!tlCache) {
            var lr = laneRows(), rows = lr.rows, need = TL.top + rows.reduce(function (s, r) { return s + (r.kind === 'lane' ? TL.lane : 7); }, 0) + 6;
            if (Math.abs(need - h0) > 2) { tl.style.height = need + 'px'; tl.height = Math.round(need * dpr); h0 = need; }
            var off = document.createElement('canvas'); off.width = tl.width; off.height = tl.height;
            var o = off.getContext('2d'); o.setTransform(dpr, 0, 0, dpr, 0, 0);
            var X = function (t) { return TL.left + M.warp.toDisplay(t) / total * (w - TL.left - 10); };
            var y = TL.top, laneY = {};
            o.font = '11px ui-sans-serif, system-ui';
            rows.forEach(function (r) {
                var color = COMP_COLOR[r.comp] || '#888';
                if (r.kind === 'lane') {
                    laneY[r.comp] = y;
                    o.fillStyle = '#131b29'; o.fillRect(TL.left, y + 2, w - TL.left - 10, TL.lane - 4);
                    o.fillStyle = color; o.textAlign = 'right'; o.fillText(r.comp, TL.left - 8, y + 14);
                    M.spans.forEach(function (s) {
                        if (s.component !== r.comp || s.action === 'agent.session' || s.action === 'llm.call' || s.action === 'tool.call') return;
                        var parent = s.parent && M.spanById.get(s.parent), depth = s.root ? 0 : parent && parent.root ? 1 : 2;
                        if (depth > 1) return;
                        var x1 = X(s.t0), x2 = Math.max(x1 + 1.5, X(s.t1 === null ? M.duration : s.t1));
                        o.globalAlpha = depth === 0 ? 0.28 : (s.end && s.end.status === 'error' ? 0.9 : 0.75);
                        o.fillStyle = s.end && s.end.status === 'error' ? '#f43f5e' : color;
                        o.fillRect(x1, y + (depth === 0 ? 2 : 5), x2 - x1, TL.lane - (depth === 0 ? 4 : 10));
                        o.globalAlpha = 1;
                        if (depth === 1 && x2 - x1 > 46) {
                            o.fillStyle = '#0b0f17'; o.textAlign = 'left';
                            var lbl = s.action === 'stage.run' ? s.phase : s.action === 'backend.run' ? s.target : s.phase !== s.action.split('.')[0] ? s.phase : s.action;
                            o.save(); o.beginPath(); o.rect(x1, y, x2 - x1 - 2, TL.lane); o.clip(); o.fillText(lbl, x1 + 4, y + 14); o.restore();
                        }
                    });
                    // Points as ticks.
                    o.fillStyle = color; o.globalAlpha = 0.35;
                    var lastX = -1;
                    M.events.forEach(function (e) { if (e.component !== r.comp || e.kind !== 'point') return; var x = Math.round(X(e.t)); if (x === lastX) return; lastX = x; o.fillRect(x, y + TL.lane - 4, 1, 3); });
                    o.globalAlpha = 1;
                    y += TL.lane;
                } else {
                    M.spans.forEach(function (s) {
                        if (s.component !== r.comp || s.action !== 'agent.session' || lr.sessionRows[s.id] !== r.row) return;
                        var x1 = X(s.t0), x2 = Math.max(x1 + 1, X(s.t1 === null ? M.duration : s.t1));
                        o.fillStyle = color; o.globalAlpha = 0.55; o.fillRect(x1, y + 1, x2 - x1, 5); o.globalAlpha = 1;
                    });
                    y += 7;
                }
            });
            // Display-time axis ticks in real time.
            o.fillStyle = '#4b5563'; o.textAlign = 'center'; o.font = '10px ui-sans-serif, system-ui';
            var stepS = [5, 10, 15, 30, 60, 120, 300, 600].filter(function (s) { return M.duration / 1000 / s <= 14; })[0] || 900;
            var lastLabel = -1e9;
            for (var t = 0; t <= M.duration; t += stepS * 1000) { var xt = X(t); o.fillRect(xt, TL.top - 4, 1, 3); if (xt - lastLabel > 34) { o.fillText(clock(t), xt, TL.top - 6); lastLabel = xt; } }
            tlCache = off;
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, tl.width, tl.height);
        ctx.drawImage(tlCache, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var px = TL.left + disp / total * (w - TL.left - 10);
        ctx.fillStyle = '#ffffff'; ctx.fillRect(px - 0.75, 4, 1.5, h0 - 6);
        ctx.beginPath(); ctx.moveTo(px - 5, 2); ctx.lineTo(px + 5, 2); ctx.lineTo(px, 8); ctx.fill();
    }

    // ---- side panel -----------------------------------------------------------------------------------------------

    function card(comp, c, real) {
        var color = COMP_COLOR[comp] || '#888', rows = [];
        var kv = function (k, v) { rows.push('<div><span class="k">' + k + '</span><span class="v">' + v + '</span></div>'); };
        if (comp === 'pipeline') { kv('stages', c.spans); kv('events', F.num(S.next)); kv('of', F.num(M.events.length)); }
        if (comp === 'lint-aggregator') { kv('tool runs', c.tools); kv('files w/ findings', F.num(c.filesWithFindings)); kv('findings', F.num(c.findings)); }
        if (comp === 'depgraph') { kv('files scanned', F.num(c.files)); kv('edges', F.num(c.edges)); kv('groups', c.groups); kv('violations', F.num(c.violations)); kv('steps', c.spans); kv('', ''); }
        if (comp === 'arch-agent' || comp === 'arch-reference') {
            var act = S.agents.filter(function (a, k) { return a.active > 0 && M.agents[k].component === comp; }).length;
            kv('agents live', act); kv('tool calls', F.num(c.tools)); kv('LLM calls', F.num(c.llm));
            kv('tokens', F.tokens(c.tokens)); kv('cost', F.usd(c.cost));
            if (comp === 'arch-agent') { kv('confirmed', '<span class="bad">' + F.num(c.verdictsOk) + '</span>'); kv('findings', F.num(c.findings)); kv('violations', F.num(c.violations)); kv('rejected', '<span class="ok">' + F.num(c.verdictsKo) + '</span>'); }
            else { kv('notes', F.num(c.notes)); kv('Jev kept', F.num(c.kept)); kv('Jev dropped', F.num(c.dropped)); kv('gaps / ranked', F.num(c.gaps) + ' / ' + F.num(c.ranked)); }
        }
        var open = M.spans.some(function (s) { return s.component === comp && s.root && s.t0 <= real && (s.t1 === null || s.t1 >= real); });
        var started = M.spans.some(function (s) { return s.component === comp && s.t0 <= real; });
        return '<div class="card' + (open ? ' active' : started ? '' : ' idle') + '" style="--c:' + color + '"><h3><span class="n">' + comp + '</span><span class="t">' + clock(c.elapsed) + '</span></h3><div class="kv">' + rows.join('') + '</div></div>';
    }

    function updateSide(real) {
        $('counters').innerHTML = M.components.map(function (k) { return card(k, S.c[k], real); }).join('');
        // Action log: the newest entries up to now.
        var lo = 0, hi = M.log.length;
        while (lo < hi) { var mid = (lo + hi) >> 1; if (M.log[mid].t <= real) lo = mid + 1; else hi = mid; }
        var from = Math.max(0, lo - 80), html = [];
        for (var k = from; k < lo; k++) {
            var en = M.log[k], e = en.ev, cls = k === lo - 1 ? 'now' : '';
            if (e.action === 'verdict') cls += e.result && e.result.verdict === 'confirmed' ? ' verdict-ok' : ' verdict-ko';
            if (e.status === 'error' || e.status === 'rejected') cls += ' err';
            var text = M.describe(e, en.count);
            html.push('<li class="' + cls + '" data-t="' + en.t + '" style="--c:' + (COMP_COLOR[e.component] || '#888') + '"><span class="tm">' + clock(en.t) + '</span><span class="dot"></span><span class="tx" title="' + escapeHtml(text) + '">' + escapeHtml(text) + '</span></li>');
        }
        $('log').innerHTML = html.join('');
        $('logcount').textContent = F.num(lo) + ' / ' + F.num(M.log.length);
        // Banner: the innermost open span outside the pipeline's own stage span.
        var open = S.openSpans().filter(function (s) { return s.component !== 'pipeline' && s.action !== 'llm.call' && s.action !== 'tool.call' && s.action !== 'agent.session'; });
        var cur = open[open.length - 1], stage = S.openSpans().filter(function (s) { return s.action === 'stage.run'; }).pop();
        var comp = cur ? cur.component : stage ? stage.target : M.components[0];
        $('banner-comp').textContent = (comp || '') + (stage && stage.phase !== comp ? ' · ' + stage.phase : '');
        $('banner-comp').style.setProperty('--c', COMP_COLOR[comp] || '#9aa4b2');
        $('banner-phase').textContent = cur ? M.describe(cur.start, 1) : real >= M.duration ? 'Run complete' : stage ? 'stage ' + stage.phase : 'Waiting';
        var last = S.lastEvent;
        $('banner-detail').textContent = last && last !== (cur && cur.start) ? M.describe(last, 1) : '';
        // Fix first, once the last depgraph run ranked it.
        var items = S.fixItems.slice(-10).sort(function (a, b) { return a.rank - b.rank; });
        var box = $('fixfirst');
        box.hidden = !items.length;
        if (items.length) box.querySelector('ol').innerHTML = items.map(function (f) { return '<li><span>' + escapeHtml(f.title || f.target || '') + '</span></li>'; }).join('');
        var ranked = S.rankItems.slice().sort(function (a, b) { return a.rank - b.rank; }), rbox = $('ranked');
        rbox.hidden = !ranked.length;
        if (ranked.length) rbox.querySelector('ol').innerHTML = ranked.map(function (f) { return '<li><span>' + escapeHtml(f.title || '') + '</span> <em>' + escapeHtml(f.source || '') + '</em></li>'; }).join('');
        $('clock').innerHTML = '<b>' + clock(real) + '</b> / ' + clock(M.duration) + ' real · ' + clock(disp) + ' / ' + clock(M.warp.total) + ' replay';
        if ($('play').dataset.state !== String(playing)) {
            $('play').dataset.state = String(playing);
            $('play').innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
            $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
        }
    }
    function escapeHtml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

    function buildSpeeds() {
        $('speeds').innerHTML = SPEEDS.map(function (s) { return '<button data-s="' + s + '" class="' + (s === speed ? 'on' : '') + '">' + s + '×</button>'; }).join('');
    }
    function buildLegend() {
        var langs = M.graph.langs.filter(function (l) { return LANG_COLOR[l]; }).slice(0, 7);
        var html = langs.map(function (l) { return '<span><span class="sw" style="background:' + LANG_COLOR[l] + '"></span>' + l + '</span>'; });
        html.push('<span><span class="sw" style="background:#fbbf24"></span>lint findings</span>');
        html.push('<span><span class="ring" style="border-color:#f43f5e"></span>rule violation</span>');
        html.push('<span><span class="ring" style="border-color:#c084fc"></span>signal</span>');
        html.push('<span><span class="ring" style="border-color:#ef4444;background:rgba(239,68,68,.3)"></span>confirmed verdict</span>');
        html.push('<span><span class="ring" style="border-color:#34d399"></span>rejected verdict</span>');
        html.push('<span><span class="sw" style="background:#fb923c"></span>finding</span>');
        html.push('<span><span class="sw" style="background:#fde047"></span>Fix first</span>');
        html.push('<span><span class="sw" style="background:#c4b5fd"></span>agent</span>');
        if (M.components.indexOf('arch-reference') >= 0) { html.push('<span><span class="ring" style="border-color:#f472b6;border-radius:2px"></span>reference gap</span>'); html.push('<span><span class="sw" style="background:#f472b6"></span>ranked fix</span>'); }
        $('legend').innerHTML = html.join('');
    }

    // ---- loop and input -------------------------------------------------------------------------------------------

    function frame(ts) {
        var dt = lastFrame ? Math.min(100, ts - lastFrame) : 0;
        lastFrame = ts;
        if (M) {
            if (playing) { disp += dt * speed; if (disp >= M.warp.total) { disp = M.warp.total; playing = false; } }
            var real = M.warp.toReal(disp);
            S.applyUntil(real);
            drawWorld(real);
            drawTimeline(real);
            if (ts - sideAt > 120 || !playing) { updateSide(real); sideAt = ts; }
        }
        requestAnimationFrame(frame);
    }

    function seekDisplay(d) { disp = Math.max(0, Math.min(M.warp.total, d)); agentPos = M.agents.map(function () { return null; }); }
    function timelineToDisplay(ev) {
        var r = tl.getBoundingClientRect(), x = ev.clientX - r.left;
        return (x - TL.left) / (r.width - TL.left - 10) * M.warp.total;
    }
    var scrubbing = false;
    tl.addEventListener('mousedown', function (ev) { if (!M) return; scrubbing = true; seekDisplay(timelineToDisplay(ev)); });
    window.addEventListener('mousemove', function (ev) { if (scrubbing) seekDisplay(timelineToDisplay(ev)); });
    window.addEventListener('mouseup', function () { scrubbing = false; dragging = null; world.classList.remove('dragging'); });
    $('play').addEventListener('click', function () { if (!M) return; if (disp >= M.warp.total) seekDisplay(0); playing = !playing; });
    $('restart').addEventListener('click', function () { if (M) seekDisplay(0); });
    $('speeds').addEventListener('click', function (ev) { var b = ev.target.closest('button'); if (!b) return; speed = Number(b.dataset.s); buildSpeeds(); });
    $('compress').addEventListener('change', function (ev) {
        if (!data) return;
        var real = M.warp.toReal(disp); compress = ev.target.checked;
        M = RM.buildModel(data.events, data.graph || folderGraph(data.events), { compress: compress }); S = new RM.ReplayState(M); tlCache = null;
        stepEdges = M.graph.edgeSteps.map(function () { return []; }); for (var e = 0; e < M.graph.edgeStep.length; e++) stepEdges[M.graph.edgeStep[e]].push(e);
        disp = M.warp.toDisplay(real);
    });
    $('log').addEventListener('click', function (ev) { var li = ev.target.closest('li'); if (li && M) seekDisplay(M.warp.toDisplay(Number(li.dataset.t))); });
    $('file').addEventListener('change', function (ev) { onFiles(ev.target.files); });
    document.addEventListener('keydown', function (ev) {
        if (!M || ev.target.tagName === 'INPUT') return;
        if (ev.code === 'Space') { ev.preventDefault(); $('play').click(); }
        else if (ev.key === 'ArrowRight') seekDisplay(disp + 5000);
        else if (ev.key === 'ArrowLeft') seekDisplay(disp - 5000);
        else if (ev.key === 'Home') seekDisplay(0);
        else if (ev.key === 'End') seekDisplay(M.warp.total);
        else if (ev.key === '+' || ev.key === ']') { speed = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(speed) + 1)] || speed; buildSpeeds(); }
        else if (ev.key === '-' || ev.key === '[') { speed = SPEEDS[Math.max(0, SPEEDS.indexOf(speed) - 1)] || speed; buildSpeeds(); }
        else if (ev.key === 'f' || ev.key === 'F') fit();
    });
    // Pan, zoom, hover.
    var dragging = null;
    world.addEventListener('mousedown', function (ev) { dragging = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y }; world.classList.add('dragging'); });
    world.addEventListener('mousemove', function (ev) {
        if (dragging) { view.x = dragging.vx + ev.clientX - dragging.x; view.y = dragging.vy + ev.clientY - dragging.y; return; }
        if (!M || !pos) return;
        var r = world.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, best = -1, bd = 64;
        for (var i = 0; i < M.graph.files.length; i++) { var dx = sx(pos[2 * i]) - mx, dy = sy(pos[2 * i + 1]) - my, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } }
        hover = best;
        var tip = $('tooltip');
        if (best < 0) { tip.hidden = true; return; }
        var g = M.graph, gr = g.groups[g.group[best]];
        var bits = ['<b>' + escapeHtml(g.files[best]) + '</b>', langOfFile[best] + ', ' + F.num(g.loc[best]) + ' LOC' + (gr ? ', group ' + escapeHtml(gr.name) : '') + (g.module[best] >= 0 ? ', module ' + escapeHtml(g.modules[g.module[best]]) : '')];
        if (S.lint[best]) bits.push(F.num(S.lint[best]) + ' lint findings');
        if (S.signal[best]) bits.push('signal ' + S.signal[best].toFixed(2));
        if (S.verdict[best]) bits.push(S.verdict[best] === 1 ? 'confirmed by a reviewer' : 'rejected by a reviewer');
        if (S.fix[best]) bits.push('Fix first #' + S.fix[best]);
        tip.innerHTML = bits.join('<br>'); tip.hidden = false;
        tip.style.left = Math.min(mx + 14, W - 430) + 'px'; tip.style.top = (my + 14) + 'px';
    });
    world.addEventListener('mouseleave', function () { hover = -1; $('tooltip').hidden = true; });
    world.addEventListener('wheel', function (ev) {
        ev.preventDefault();
        var r = world.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, f = Math.exp(-ev.deltaY / 400);
        view.x = mx - (mx - view.x) * f; view.y = my - (my - view.y) * f; view.s *= f;
    }, { passive: false });
    world.addEventListener('dblclick', fit);
    window.addEventListener('resize', function () { view.fitted = false; resize(); });
    var stage = $('stage');
    ['dragenter', 'dragover'].forEach(function (n) { stage.addEventListener(n, function (ev) { ev.preventDefault(); $('drop').hidden = false; $('drop').classList.add('over'); }); });
    stage.addEventListener('dragleave', function () { $('drop').classList.remove('over'); });
    stage.addEventListener('drop', function (ev) { ev.preventDefault(); $('drop').classList.remove('over'); onFiles(ev.dataTransfer.files); });
    window.addEventListener('hashchange', function () { if (M) readHash(); });

    window.replay = { state: function () { return { disp: disp, real: M && M.warp.toReal(disp), total: M && M.warp.total, playing: playing, speed: speed, events: M && M.events.length, applied: S && S.next }; }, seek: function (sec) { seekDisplay(sec * 1000); }, play: function (on) { playing = on !== false; } };

    resize();
    if (window.REPLAY_DATA) load(window.REPLAY_DATA); else $('drop').hidden = false;
    requestAnimationFrame(frame);
})();

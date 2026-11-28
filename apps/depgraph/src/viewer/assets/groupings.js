/* depgraph grouping helpers: pure functions for comparing two groupings of the same files (no DOM).
 * Loaded as a classic browser script before clusters.js; tests load it with node:vm (tests/groupings.test.ts).
 * A labelling is an array with one label per file (string, or null when the file has no group in that grouping). */
(function (root) {
  'use strict';

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  /** Labels by number of files, largest first, ties by label; with their counts. */
  function rankLabels(labels) {
    const n = new Map();
    for (const l of labels) if (l !== null && l !== undefined) n.set(l, (n.get(l) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).map(([label, files]) => ({ label, files }));
  }

  /**
   * Cross table of two labellings over the files labelled in both. Rows and columns are the labels by size; labels past
   * maxRows / maxCols are combined into one trailing "other" row / column (label null, `others` = how many labels).
   * Returns { rows, cols, cells, files, total, skipped }: cells[r][c] = file count, files(r, c) = sorted file indexes,
   * total = files in the table, skipped = files missing a label on either side.
   */
  function crosstab(rowLabels, colLabels, maxRows, maxCols) {
    if (rowLabels.length !== colLabels.length) throw new Error('labellings differ in length');
    const both = [];
    for (let f = 0; f < rowLabels.length; f++) if (rowLabels[f] != null && colLabels[f] != null) both.push(f);
    const rank = (labels, max) => {
      const ranked = rankLabels(both.map((f) => labels[f]));
      const shown = ranked.slice(0, max == null ? ranked.length : max);
      const rest = ranked.slice(shown.length);
      const index = new Map(shown.map((x, i) => [x.label, i]));
      const list = shown.map((x) => ({ label: x.label, files: x.files, others: 0 }));
      if (rest.length) list.push({ label: null, files: rest.reduce((s, x) => s + x.files, 0), others: rest.length });
      return { list, at: (l) => (index.has(l) ? index.get(l) : shown.length) };
    };
    const R = rank(rowLabels, maxRows), C = rank(colLabels, maxCols);
    const cells = R.list.map(() => new Array(C.list.length).fill(0));
    const members = new Map();
    for (const f of both) {
      const r = R.at(rowLabels[f]), c = C.at(colLabels[f]);
      cells[r][c]++;
      const k = r * C.list.length + c;
      (members.get(k) || members.set(k, []).get(k)).push(f);
    }
    let skipped = 0;
    for (let f = 0; f < rowLabels.length; f++) if ((rowLabels[f] != null || colLabels[f] != null) && !(rowLabels[f] != null && colLabels[f] != null)) skipped++;
    return {
      rows: R.list, cols: C.list, cells, total: both.length, skipped,
      files: (r, c) => (members.get(r * C.list.length + c) || []).slice(),
    };
  }

  /** For each row, the column holding most of its files and that share (how well the row maps onto one column). */
  function bestMatch(table) {
    return table.rows.map((row, r) => {
      let best = 0;
      for (let c = 1; c < table.cols.length; c++) if (table.cells[r][c] > table.cells[r][best]) best = c;
      return { col: best, share: row.files ? table.cells[r][best] / row.files : 0 };
    });
  }

  /**
   * Regroup the files into boxes, one per label: the boxes of the "Group the graph by" view.
   * Boxes are ordered by number of files, largest first, ties by label (as rankLabels); files without a label share
   * one trailing box (label null, none true) when there are any. Returns { boxes: [{ label, files, none }], of }, where
   * files are ascending file indexes and of[f] is the box index of file f.
   */
  function partition(labels) {
    const ranked = rankLabels(labels);
    const index = new Map(ranked.map((x, i) => [x.label, i]));
    const boxes = ranked.map((x) => ({ label: x.label, files: [], none: false }));
    const of = new Int32Array(labels.length);
    let none = -1;
    for (let f = 0; f < labels.length; f++) {
      const l = labels[f];
      let k;
      if (l === null || l === undefined) {
        if (none < 0) { none = boxes.length; boxes.push({ label: null, files: [], none: true }); }
        k = none;
      } else k = index.get(l);
      of[f] = k;
      boxes[k].files.push(f);
    }
    return { boxes, of };
  }

  /**
   * What a box is made of in another grouping: the labels its files have there, largest first. `top` keeps the largest
   * label and then up to max - 1 more that each hold at least minShare of the labelled files; it names a calculated
   * cluster by its dominant feature groups ("exercise + assessment"). Returns { top, ranked, labelled }.
   */
  function topLabels(files, labels, max, minShare) {
    const ranked = rankLabels(files.map((f) => labels[f]));
    const labelled = ranked.reduce((s, x) => s + x.files, 0);
    const top = ranked.filter((x, i) => i === 0 || (i < max && x.files >= minShare * labelled));
    return { top, ranked, labelled };
  }

  /**
   * Deepest folder ('' = the repository root) that holds at least `share` of the files: walk down from the root into
   * the subfolder with the most of them (ties by name) while it still holds that share. paths[f] is the file's
   * repo-relative path. Over all files it finds the trunk where a repository splits into sides (for Artemis
   * src/main, which splits into src/main/java and src/main/webapp); over one cluster, where most of its files sit.
   */
  function dominantPrefix(files, paths, share) {
    const need = Math.max(1, share * files.length);
    let prefix = '', set = files;
    for (;;) {
      const n = new Map();
      for (const f of set) {
        const rest = prefix ? paths[f].slice(prefix.length + 1) : paths[f];
        const k = rest.indexOf('/');
        if (k > 0) { const seg = rest.slice(0, k); n.set(seg, (n.get(seg) || 0) + 1); }
      }
      let best = null, bn = 0;
      for (const [seg, c] of n) if (c > bn || (c === bn && cmp(seg, best) < 0)) { best = seg; bn = c; }
      if (best === null || bn < need) return prefix;
      prefix = prefix ? prefix + '/' + best : best;
      const p = prefix + '/';
      set = set.filter((f) => paths[f].startsWith(p));
    }
  }

  /** Short names for common side folders; any other side is named by its folder. */
  const SIDE_NAMES = { webapp: 'client', web: 'client', frontend: 'client', client: 'client', ui: 'client', java: 'server', kotlin: 'server', backend: 'server', server: 'server' };

  /**
   * The side of the repository a set of files sits on, or null: the first folder below `trunk` (see dominantPrefix)
   * that holds at least `share` of the files, by its short name (SIDE_NAMES, else the folder name). Deterministic and
   * path-only, so it also works on repositories without client and server trees.
   */
  function sideOf(files, paths, trunk, share) {
    if (!files.length) return null;
    const p = dominantPrefix(files, paths, share);
    if (p === trunk || (trunk && !p.startsWith(trunk + '/'))) return null;
    const seg = (trunk ? p.slice(trunk.length + 1) : p).split('/')[0];
    return Object.prototype.hasOwnProperty.call(SIDE_NAMES, seg) ? SIDE_NAMES[seg] : seg;
  }

  /**
   * Name of a calculated cluster from what its files are in another grouping (labels[f]; null = nothing known).
   * Shares are of all the cluster's files. When the largest label holds less than mixedBelow, the cluster is
   * "mixed (a, b, …)" with its two largest labels; otherwise the largest label and up to max - 1 more that each hold
   * at least minShare, joined with " + ". A side (sideOf) prefixes the name ("client: mixed (exercise, course, …)")
   * unless it repeats the largest label.
   * opts: { show(label) -> display name, max (3), minShare (0.1), mixedBelow (0.3), side (null), none ('no group') }.
   * Returns { name, core, side, mixed, share (of the largest label), top: [{ label, files }] }.
   */
  function clusterName(files, labels, opts) {
    const o = opts || {}, show = o.show || ((l) => l), max = o.max || 3;
    const minShare = o.minShare == null ? 0.1 : o.minShare, mixedBelow = o.mixedBelow == null ? 0.3 : o.mixedBelow;
    const n = files.length, ranked = rankLabels(files.map((f) => labels[f]));
    let core, top = [], mixed = false, share = 0;
    if (!ranked.length) core = o.none || 'no group';
    else {
      share = n ? ranked[0].files / n : 0;
      mixed = share < mixedBelow;
      if (mixed) {
        top = ranked.slice(0, 2);
        core = `mixed (${top.map((x) => show(x.label)).join(', ')}${ranked.length > 2 ? ', …' : ''})`;
      } else {
        top = ranked.filter((x, i) => i === 0 || (i < max && x.files >= minShare * n));
        core = top.map((x) => show(x.label)).join(' + ');
      }
    }
    const side = o.side && !(top.length && !mixed && show(top[0].label) === o.side) ? o.side : null;
    return { name: side ? `${side}: ${core}` : core, core, side, mixed, share, top };
  }

  /**
   * Fold boxes with fewer than minFiles files into one box, so many tiny clusters do not clutter the view. Takes and
   * returns partition() output; the folded box ({ label: null, none: false, small: number of boxes folded, labels,
   * files }) comes after the other boxes and before the box of files without a label. Nothing is folded unless at
   * least two boxes are that small.
   */
  function foldSmall(P, minFiles) {
    const isSmall = (b) => !b.none && b.files.length < minFiles;
    const small = P.boxes.filter(isSmall);
    if (small.length < 2) return P;
    const boxes = [], map = new Int32Array(P.boxes.length);
    P.boxes.forEach((b, k) => { if (!b.none && !isSmall(b)) { map[k] = boxes.length; boxes.push(b); } });
    const fk = boxes.length;
    boxes.push({ label: null, none: false, small: small.length, labels: small.map((b) => b.label), files: small.flatMap((b) => b.files).sort((a, b) => a - b) });
    P.boxes.forEach((b, k) => { if (b.none) { map[k] = boxes.length; boxes.push(b); } else if (isSmall(b)) map[k] = fk; });
    return { boxes, of: Int32Array.from(P.of, (k) => map[k]) };
  }

  /**
   * File edges aggregated between boxes: one entry per ordered box pair (a depends on b) with the edge indexes behind
   * it. Edges inside one box, edges of files without a box (of < 0) and edges `keep` rejects are left out. Sorted by
   * edge count, largest first, then by a and b, so the order is deterministic.
   */
  function boxEdges(of, from, to, keep) {
    let K = 0;
    for (let f = 0; f < of.length; f++) if (of[f] + 1 > K) K = of[f] + 1;
    const M = new Map();
    for (let e = 0; e < from.length; e++) {
      if (keep && !keep(e)) continue;
      const a = of[from[e]], b = of[to[e]];
      if (a < 0 || b < 0 || a === b) continue;
      const key = a * K + b;
      let p = M.get(key);
      if (!p) M.set(key, (p = { a, b, edges: [] }));
      p.edges.push(e);
    }
    return [...M.values()].sort((x, y) => y.edges.length - x.edges.length || x.a - y.a || x.b - y.b);
  }

  /**
   * Files without a feature group per non-feature bucket, under a file filter (the "Not a feature" panel and its graph
   * nodes). bucket(f) is an index into the bucket list (-1 = no bucket), code(f) the lines of code, ok(f) the filter
   * ("Hide tests"), test(f) the test flag. Returns { rows: [{ b, files, loc }] in bucket order with "no bucket" last,
   * files and loc (the rows' totals, so a header count always matches the list), hidden (files the filter left out),
   * hiddenTests (those of them that are test files) }.
   */
  function bucketRows(files, bucket, code, ok, test) {
    const by = new Map();
    let n = 0, loc = 0, hidden = 0, hiddenTests = 0;
    for (const f of files) {
      if (ok && !ok(f)) { hidden++; if (test && test(f)) hiddenTests++; continue; }
      const b = bucket(f);
      let x = by.get(b);
      if (!x) by.set(b, (x = { b, files: [], loc: 0 }));
      const c = code ? code(f) : 0;
      x.files.push(f); x.loc += c; n++; loc += c;
    }
    const rows = [...by.values()].sort((x, y) => (x.b < 0 ? Infinity : x.b) - (y.b < 0 ? Infinity : y.b));
    return { rows, files: n, loc, hidden, hiddenTests };
  }

  root.DepgraphGroupings = { rankLabels, crosstab, bestMatch, partition, topLabels, dominantPrefix, sideOf, clusterName, foldSmall, boxEdges, bucketRows, SIDE_NAMES };
})(typeof window !== 'undefined' ? window : globalThis);

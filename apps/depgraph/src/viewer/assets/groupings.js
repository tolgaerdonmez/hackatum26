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

  root.DepgraphGroupings = { rankLabels, crosstab, bestMatch };
})(typeof window !== 'undefined' ? window : globalThis);

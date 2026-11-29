# Implementation Plan

## Technical Decisions

### D1: Where the combined view lives

- **Options considered**:
  - Extend the depgraph viewer with a findings layer - one product, graph code is reused.
  - A third app that reads both outputs - clean separation, duplicates the graph viewer.
  - A graph tab in the lint aggregator report - pulls Cytoscape and graph logic into a standard-library-only Python tool.
- **Choice**: Extend the depgraph viewer; promote the spike to `apps/depgraph/`.
- **Rationale**: Decided by Taytay on 2026-11-27 (orchestration thread for issue #6).

### D2: Which findings views to build

- **Options considered**: Heat, Blast radius, Rule spread, Bad dependencies - any subset.
- **Choice**: All four, as lenses on one graph.
- **Rationale**: Decided by Taytay on 2026-11-27.

### D3: Where aggregates are computed

- **Options considered**:
  - At build time in TypeScript - fast page, but filters would need every combination precomputed.
  - In the browser from embedded findings - filters recompute everything; needs care for transitive dependents.
- **Choice**: In the browser, in a pure module (`viewer/assets/quality.js`) that also loads under Node for tests.
- **Rationale**: Spec "Filters" scenario; 17,000 findings and 120,000 edges are small enough.

### D4: Transitive dependents

- **Options considered**:
  - Breadth-first search per file - simple, too slow for a ranking over all files.
  - Strongly connected components, then bitset union over the condensed graph in reverse topological order - exact, about 17 MB of bitsets on Artemis.
- **Choice**: SCC condensation with bitsets, cached per (edge kinds, tests hidden) state.
- **Rationale**: design.md risk "must be fast in the browser".

### D5: Scores and labels

- **Options considered**: New formulas, or the lint aggregator's.
- **Choice**: Score = 5 x errors + 2 x warnings + 0.5 x notes; density per 1,000 code lines (depgraph `loc.code`); risk = 100 x sqrt(pct(score) x reach) over production files with a score, where reach = mean of pct(direct dependents) and pct(transitive dependents); direct dependents keep the ranking informative inside a large import cycle (on Artemis 1,051 Java files share one cycle and so the same transitive count). Rule labels: local when the top group holds at least 50% of the rule's findings or at most 3 groups are affected; systemic when at least half of the groups with analysed code are affected and the top group holds under 25%; spread otherwise. A group dependency is flagged when the target's density is in the top quarter of groups and at least twice the source's density.
- **Rationale**: Same scoring as `apps/lint-aggregator` so numbers agree between the two tools; thresholds are heuristics shown in the view.

### D6: Colour encoding

- **Options considered**:
  - Continuous ramp on raw density - a few extreme files flatten everything else.
  - Five quantile steps of one sequential ramp, separate neutral hatch for "not analysed", zero findings as its own quiet step.
- **Choice**: Quantile steps; one ramp for all lenses, an orange accent reserved for flags and cycles.
- **Rationale**: Density is heavily skewed; spec "Unanalysed code" scenario.

### D7: Tests

- **Options considered**: Vitest, or Node's built-in test runner through `tsx`.
- **Choice**: `node:test` run with `tsx --test`; no new dependencies.
- **Rationale**: The spike already depends on `tsx`.

## File / Module Layout

- `apps/depgraph/` (moved from `notes/spikes/depgraph/`)
  - `README.md` (new) usage, data flow, lenses, formulas and thresholds, limits
  - `src/cli.ts` (modified) `--findings`, `--out`, `--features`, `--help`
  - `src/findings.ts` (new) read and validate `findings.json`, join to graph files, coverage per file
  - `src/types.ts` (modified) findings types
  - `src/viewer/emit.ts` (modified) viewer data v2 with optional `findings` block
  - `src/viewer/assets/quality.js` (new) pure analytics: filters, aggregates, dependents, risk, rule spread, boundary flags
  - `src/viewer/assets/lenses.js` (new) lens switch, findings filters, legends, lens panels and findings sections, URL hash
  - `src/viewer/assets/app.js`, `index.html`, `styles.css` (modified) hooks for the lenses, keyboard-reachable panel rows, lens styles
  - `tests/findings.test.ts`, `tests/quality.test.ts` (new), `tests/fixtures/` small graph and findings
- `AGENTS.md`, `docs/` index (modified) list `apps/depgraph`
- `.gitignore` (modified) `apps/depgraph/out/`

## Data & Migrations

Viewer data `v: 2` adds optional `findings`: interned tables (`rules` with backend, category and URL; `messages`), columns per finding (`file`, `rule`, `severity`, `ruleset`, `line`, `message`, `test`), `coverage` per file (bitmask of backends that analysed it), `backends`, `runs`, `target`, and counts of unmatched findings. `graph.json` is unchanged. No migration; outputs are regenerated.

## Build Steps

1. Move the spike to `apps/depgraph/`, fix paths, add README skeleton and test script - `npm run typecheck` passes and the viewer builds for Artemis as before.
2. Findings join and viewer data v2 - `src/findings.ts`, `emit.ts`, `cli.ts` - build with `--findings` reports attached and unmatched counts.
3. Analytics module with tests - `quality.js`, `tests/quality.test.ts` - all spec numbers reproducible on the fixture.
4. Lens UI - header lens switch and filters, Heat, Blast radius, Rule spread, Boundaries, findings sections in detail panels.
5. One UI/UX review round on screenshots, fixes, README and index updates.

## Test Plan

- Unit `tests/findings.test.ts`: join by path, unmatched count, commit mismatch warning, coverage from runs (spec "Join findings to the dependency graph", "Unanalysed code").
- Unit `tests/quality.test.ts`: score and density, filter recomputation, transitive dependents including a cycle, risk order, rule labels at each threshold, flagged dependency rule, cycle ranking (spec "Filters", "Risk ranking", "Spread label", "Flagged dependency").
- Manual, with screenshots: each lens on Artemis, selection in each lens, viewer without findings (remaining scenarios).

## Verification

- `cd apps/depgraph && npm ci && npm run typecheck && npm test` - no errors, all tests pass.
- `npm run depgraph -- ../../references/artemis --findings <findings.json> --out out/artemis` - prints attached and unmatched counts; `out/artemis/index.html` opens from `file://` with all five lenses.
- Same command without `--findings` - viewer has no findings controls and no console errors.
- `npx openspec validate add-quality-map --strict` - valid.

# Proposal

## Why

The lint aggregator tells us which files have findings, and the depgraph spike tells us how files and feature groups depend on each other, but nothing shows the two together.
Judging code quality needs exactly that combination: where problems sit, which of them matter because much code depends on them, whether a rule is a local or a systemic problem, and where problems cross feature-group boundaries (issue #6).

## What Changes

- Promote the dependency graph spike from `notes/spikes/depgraph/` to a component under `apps/depgraph/`.
- Let it read a lint aggregator result file (`--findings findings.json`) and join the findings to the graph by repository-relative path.
- Add a findings layer to its interactive viewer with four lenses on top of the existing structure view: Heat, Blast radius, Rule spread and Boundaries.
- Without a findings file the viewer behaves as before.

## Capabilities

### New Capabilities

- `quality-map`: showing lint findings on the file and feature-group dependency graph and deriving dependency-aware rankings from the two.

### Modified Capabilities

None. The lint aggregator and its result file are unchanged.

## Impact

- `notes/spikes/depgraph/` moves to `apps/depgraph/` (second component under `apps/`); it gets a README and tests.
- The viewer's embedded data format gains an optional findings block.
- No new runtime dependencies, no LLM use.

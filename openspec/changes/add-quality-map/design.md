# Design

## Context

See proposal.md - Why.
`findings.json` (lint aggregator, schema_version 1) and the depgraph graph both identify files by repository-relative posix path, so they join without a mapping.
The viewer is a static, offline page (Cytoscape, vanilla JS) that shows feature groups, lets the user open a group down to directories and files, and has a detail panel.
On Artemis the inputs are about 11,800 files, 120,000 file edges and 17,000 findings.

## Goals / Non-Goals

**Goals:**

- One product: the graph viewer with a findings layer, opened from one `index.html`.
- Every number in the view is traceable to findings (rule, file, line) and to file edges.
- Never show unanalysed code as clean.
- The scoring matches the lint aggregator (5 x errors + 2 x warnings + 0.5 x notes, baseline ruleset, density per 1,000 lines of code).

**Non-Goals:**

- Changing lint aggregator backends, rulesets, scoring or its own report.
- LLM judgement, git-history analysis, comparing several repositories in one view.

## Approach

Three parts:

1. **Join (build time)**: the CLI reads `findings.json`, checks that it describes the same commit as the checkout (warns when not), and embeds a compact findings block in the viewer data: findings with interned rule, backend, category and message tables, plus per-file analysis coverage (which backends analysed the file).
2. **Analytics (browser, pure functions)**: one module computes everything the lenses show from the embedded data and the active filters: per-file, per-directory and per-group scores and densities, transitive dependents, risk ranking, rule spread and boundary flags. It has no DOM access and is unit-tested under Node.
3. **Lenses (viewer UI)**: a lens switch in the header changes the node colouring, the legend and the panel shown when nothing is selected. Selection, search, drill-down and the edge-kind and test filters keep working in every lens.

### Lenses

- **Structure**: the existing view. Detail panels gain a findings section.
- **Heat**: nodes are coloured by finding density in five quantile steps of one sequential ramp; node size stays lines of code. Code that no backend analysed has its own neutral, hatched look and is labelled "not analysed". Default panel: hottest groups and hottest files.
- **Blast radius**: ranks files by risk, the combination of finding score and dependents (100 x sqrt(percentile of score x reach), reach being the mean of the percentiles of direct and transitive dependents; the same shape as the aggregator's hotspot score, see implementation-plan.md D5). Selecting a file or group highlights everything that depends on it, directly or transitively, with the share of each group that is affected.
- **Rule spread**: a searchable list of rules and categories, each with the number of groups it affects and the share held by its top group, labelled local, spread or systemic. Picking one recolours the graph by that rule's density.
- **Boundaries**: marks group dependencies that run from a cleaner group into a finding-heavy one and group cycles ranked by the findings they contain. Selecting one lists the hot files that are actually depended on.

Findings filters (severity, backend, category, ruleset; tests through the existing switch) apply to all lenses and recompute the aggregates in the browser.
Repo-ruleset findings are off by default and never scored together with the baseline, as in the aggregator.

## Risks / Trade-offs

- Transitive dependents for all files must be fast in the browser - computed once per filter state on the strongly-connected-component DAG with bitsets; target under one second on Artemis.
- The local/spread/systemic labels and the boundary rule are heuristics - the thresholds are stated in the view and in the README.
- Java is covered by three backends and TypeScript by two, so densities are not comparable across languages - the backend filter and a note in the legend address this; the lint aggregator README states the same limit.
- Viewer data grows by the findings (messages are interned) - acceptable for a local static page.

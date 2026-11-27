# Design

## Context

See proposal.md - Why. The repository has no code yet; this is the first component.
Linters differ in language, install method, configuration and output format, and the judging criteria require reproducible results (Robustness) and findings traceable to lines (Traceability).
The machine has Python 3.9, Node.js 24 and Java 21; none of the linters are installed.

## Goals / Non-Goals

**Goals:**

- One command scans a checkout with all applicable backends and yields one result file.
- Adding a backend is one small module.
- The result file is the only interface to later stages (summary, report, future LLM judge and graph view).

**Non-Goals:**

- Dependency graphs, git-history analysis, LLM judging, the interactive graph visualization.
- Fixing findings or running as a CI gate.

## Approach

Four parts, with the result file as the boundary between collecting and presenting:

1. **Core**: discovers the target's files (tracked files, minus vendored and generated paths), decides which backends apply, runs them concurrently, isolates failures, assigns fingerprints, sorts and writes the result file plus a separate run log holding timings.
2. **Backends**: each adapter knows how to obtain its pinned tool, how to invoke it on a file list with a ruleset, and how to convert its native output to normalised findings and metrics. Adapters never write the result file.
3. **Aggregation**: reads a result file and computes per-file and per-module rollups and scores. Modules are derived from the directory tree.
4. **Presentation**: Markdown summary and a single-file HTML report, both generated from the result file and the aggregation only.

Data flow: checkout → file list → backends (parallel) → normalised findings and metrics → result file → aggregation → summary and report.

## Design Decisions

- **Thin orchestrator instead of forking MegaLinter, Super-Linter or DefectDojo.** Those are large, bring their own runtime (containers, a Django app) and stop at a flat warning list; we need a small data model we control. Agreed with the team in the planning conversation on 2026-11-27.
- **The result file is the contract.** Alternatives: a database, or presentation reading backend output directly. A single file keeps scan and presentation independently testable and lets later stages consume it without importing our code.
- **Volatile data lives outside the result file.** Timings and timestamps go to a run log so the result is byte-identical across runs.
- **Tools are installed by us at pinned versions into a user cache, never into the target.** Alternative: use whatever the target or the machine has installed, which makes results depend on the machine. Containers were considered and deferred: the three tool families install cleanly without them.
- **Two rulesets, labelled per finding.** A baseline makes repositories comparable; the repository's own ruleset shows whether it follows its own rules. Mixing them unlabelled would make counts meaningless.
- **Fingerprint from line content, not line number**, so findings can be matched across commits (needed later for the before/after comparison).

## Risks / Trade-offs

- [Baseline rulesets on a large repository produce a very large number of findings] → presentation ranks and aggregates; the report caps the rows it embeds and says so.
- [Tool downloads fail offline] → the run is recorded as failed with the error; other backends continue.
- [The repository's ESLint config needs the target's installed dependencies] → the `repo` run is skipped with a reason when they are missing.
- [Module detection from directories is a heuristic] → the depth can be overridden on the command line.

## Open Questions

- Whether to move tool execution into containers once more backends are added.

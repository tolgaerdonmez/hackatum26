# Implementation Plan

## Technical Decisions

### D1: Language and runtime

- **Options considered**:
  - Python, standard library only at runtime - works on the machine's Python 3.9 without installing anything; no third-party conveniences.
  - Python with third-party libraries (click, pydantic) - nicer code; needs a virtual environment before first use.
  - TypeScript - one stack with a future web view; weaker for subprocess orchestration and the team chose Python.
- **Choice**: Python 3.9+, standard library only at runtime.
- **Rationale**: Team decision on 2026-11-27 (thin orchestrator in Python); zero-install keeps reruns reproducible on every teammate's machine.

### D2: Result storage

- **Options considered**:
  - One JSON file - trivially consumed by the report and later stages; large for big scans.
  - SQLite - queryable; binary, not diffable, harder to embed in a static report.
- **Choice**: `findings.json` (schema_version 1) plus `run-log.json` for timings.
- **Rationale**: design.md - the result file is the contract; byte-identical reruns are checked with a plain file comparison.

### D3: Backend output parsing

- **Options considered**:
  - SARIF everywhere - one parser; ESLint needs an extra formatter package and lizard has no SARIF.
  - Native format per tool - more parsers to maintain.
  - SARIF where the tool emits it natively, native JSON otherwise.
- **Choice**: Shared SARIF parser for PMD and Checkstyle; ESLint's built-in JSON formatter; lizard through a small JSON-emitting driver.
- **Rationale**: Fewest moving parts per backend while keeping one parser for the tools that share a format.

### D4: Tool installation

- **Options considered**:
  - Per-user cache with pinned versions (`~/.cache/lintagg`, override `LINTAGG_CACHE`) - reproducible, no change to the target.
  - Tools from PATH - fast to build; results vary per machine.
  - Containers - strongest isolation; slower and heavier for a first build.
- **Choice**: Per-user cache. ESLint via `npm ci` from a committed lockfile, PMD and Checkstyle as release archives verified by SHA-256, lizard via `pip` into a venv in the cache.
- **Rationale**: Spec "Pinned backend tools"; design.md decision on tool installation.

### D5: Fingerprint

- **Options considered**:
  - Hash of backend, rule, path and line number - breaks when lines move.
  - Hash of backend, ruleset, rule, path and whitespace-normalised text of the start line, plus an occurrence index among equal hashes in file order.
- **Choice**: The second, SHA-1 truncated to 16 hex characters.
- **Rationale**: Spec "Stable fingerprints".

### D6: Concurrency and failure isolation

- **Options considered**:
  - Backends sequential - simple; slow on large repositories.
  - Backend runs in a thread pool, each a subprocess with a timeout; exceptions caught per run.
- **Choice**: Thread pool; tools use their own internal parallelism where they have it.
- **Rationale**: Spec "Backend failures are isolated"; Artemis has about 11,000 source files.

### D7: Module detection

- **Options considered**:
  - Fixed directory depth - wrong for deep Java package paths.
  - Recursive split: a directory is divided into its children while it holds more than a share of all source files; the undivided directories are the modules; `--module-depth` overrides.
- **Choice**: Recursive split with override.
- **Rationale**: Works for `src/main/java/de/tum/.../<module>` and for flat layouts without per-repository configuration.

### D8: Score

- **Options considered**:
  - Raw finding count - favours large files.
  - Severity-weighted count (error 5, warning 2, note 0.5), reported with density per 1,000 lines; ranking by weighted count, ties by path.
- **Choice**: Severity-weighted count with density shown alongside; test code ranked separately from production code.
- **Rationale**: Spec "Ranked summary"; simple enough to explain in the report.

### D9: Tests

- **Options considered**:
  - pytest - needs an install.
  - `unittest` from the standard library.
- **Choice**: `unittest`; tests that need a real tool are skipped when it cannot be obtained.
- **Rationale**: D1.

### D10: Repository rulesets written for an older tool version

- **Options considered**:
  - Skip the `repo` run when the pinned tool rejects the target's ruleset - loses the comparison for repositories such as Artemis, whose PMD ruleset targets PMD 6.
  - Adapt a copy of the ruleset (drop rules that no longer exist or belong to other languages, fix syntax the pinned version rejects) and log every change.
- **Choice**: Adapt a copy and log the changes; skip only when nothing runnable is left or a custom check is required.
- **Rationale**: Spec "Baseline and repository rulesets"; found while implementing the PMD backend.

## File / Module Layout

All new, under `apps/lint-aggregator/`:

- `README.md` - usage, backends, result schema, scoring
- `pyproject.toml` - package metadata, `lintagg` entry point
- `src/lintagg/cli.py`, `__main__.py` - commands `scan`, `summary`, `report`, `backends`
- `src/lintagg/model.py` - Finding, FileMetric, RunInfo, ScanResult, JSON (de)serialisation
- `src/lintagg/files.py` - file discovery, exclusions, language and test-path classification
- `src/lintagg/fingerprint.py` - fingerprints
- `src/lintagg/sarif.py` - SARIF to findings
- `src/lintagg/toolcache.py` - cache directory, verified downloads, subprocess helper
- `src/lintagg/runner.py` - backend selection, parallel execution, result assembly
- `src/lintagg/backends/base.py`, `__init__.py` - backend interface and registry
- `src/lintagg/backends/eslint.py`, `pmd.py`, `checkstyle.py`, `lizard.py` - adapters
- `src/lintagg/rulesets/` - baseline ESLint config with `package.json` and lockfile, PMD ruleset, Checkstyle config
- `src/lintagg/aggregate.py` - modules, rollups, scores
- `src/lintagg/summary.py` - Markdown summary
- `src/lintagg/report.py`, `report_template.html` - HTML report
- `tests/` - one test module per source module, fixtures in `tests/fixtures/`

Modified: `.gitignore` (ignore `lintagg-out/`), `AGENTS.md` layout table (`apps/` now exists).

## Data & Migrations

New `findings.json`, `schema_version: 1`: `target` (name, commit, remote URL), `runs`, `findings`, `file_metrics`. No migrations - first version.

## Build Steps

1. Core - `model.py`, `files.py`, `fingerprint.py`, `sarif.py`, `toolcache.py`, `runner.py`, `backends/base.py`, `cli.py` - `scan` works end to end with a fake backend in tests.
2. ESLint backend - `backends/eslint.py`, `rulesets/eslint/` - baseline and `repo` runs produce findings on a TypeScript fixture.
3. PMD and Checkstyle backends - `backends/pmd.py`, `backends/checkstyle.py`, `rulesets/` - baseline and `repo` runs produce findings on a Java fixture.
4. lizard backend - `backends/lizard.py` - file metrics and threshold findings on fixtures.
5. Aggregation and presentation - `aggregate.py`, `summary.py`, `report.py` - summary and report generated from a fixture result file.
6. Integration - run on `references/artemis`, README, `.gitignore`, `AGENTS.md`.

## Test Plan

- `tests/test_runner.py` (fake backends): Mixed-language repository, Backend selection, Language not present, One backend fails, Repeated scan, Complete collection.
- `tests/test_fingerprint.py`: Lines inserted above a finding, Identical lines in one file.
- `tests/test_sarif.py`, `tests/test_model.py`: Findings from different backends.
- `tests/test_eslint.py`, `tests/test_pmd.py`, `tests/test_checkstyle.py`: output parsing from recorded tool output (always run); real-tool runs covering Tool not yet installed, Repository ships a configuration, Repository configuration not usable (skipped when the tool cannot be obtained).
- `tests/test_lizard.py`: Complexity backend runs.
- `tests/test_aggregate.py`, `tests/test_summary.py`: Summary of a scan, Stable ranking.
- `tests/test_report.py`: Open the report offline (no external URLs in the output), Trace a finding (links built from remote URL and commit).
- Manual: full scan of `references/artemis` twice and compare result files; open the report in a browser.

## Verification

- `cd apps/lint-aggregator && PYTHONPATH=src python3 -m unittest discover -s tests -t .` - all tests pass.
- `PYTHONPATH=src python3 -m lintagg scan ../../references/artemis --out /tmp/lintagg-a` and again with `--out /tmp/lintagg-b`, then `cmp /tmp/lintagg-a/findings.json /tmp/lintagg-b/findings.json` - no difference.
- Every run entry in the Artemis result has status `ok` or a documented `skipped` reason.
- `npx openspec validate add-lint-aggregator --strict` - valid.

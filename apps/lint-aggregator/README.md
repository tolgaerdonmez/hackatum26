# Lint aggregator (`lintagg`)

Runs existing static-analysis tools on a repository checkout, merges everything they report into one `findings.json`, and shows the result together as a ranked Markdown summary and a self-contained HTML report.
It is the deterministic evidence layer of the CHECK24 pipeline ([challenge brief](../../docs/project/check24-challenge.md)); it uses no LLM.
Planned in the OpenSpec change [add-lint-aggregator](../../openspec/changes/add-lint-aggregator/proposal.md), issue #2.

## Usage

Needs Python 3.9+, Node.js with npm, Java and network access on first use. Nothing has to be installed for `lintagg` itself (standard library only).

```sh
cd apps/lint-aggregator
ARTEMIS=/path/to/artemis   # the Artemis checkout listed in .references, see REFERENCE.md
PYTHONPATH=src python3 -m lintagg scan "$ARTEMIS" --rulesets baseline,repo --out /tmp/lintagg-artemis
PYTHONPATH=src python3 -m lintagg summary /tmp/lintagg-artemis/findings.json
PYTHONPATH=src python3 -m lintagg report /tmp/lintagg-artemis/findings.json
PYTHONPATH=src python3 -m lintagg backends
PYTHONPATH=src python3 -m lintagg detect-ignores "$ARTEMIS" -o /tmp/artemis-ignores.yml
```

`scan` writes `findings.json`, `run-log.json` (timings), `summary.md` and `report.html` into `--out` (default `lintagg-out/<name>/`, git-ignored).
It exits with 1 when a backend failed, and never writes into the scanned checkout.
Useful options: `--backends eslint,pmd`, `--rulesets baseline,repo`, `--exclude GLOB`, `--no-tests`, `--jobs N`, `--module-depth N`, `--ignore FILE`, `--no-ignore`; see `scan --help`.

`scan` leaves out the files the repository's ignore file lists (`analysis/ignore/<name>.yml` of this repository, picked up by default; [format](../../analysis/ignore/README.md)): generated code, documentation, templates, translations, fixtures and the like are never given to a backend, and findings or metrics a backend still reports for them are dropped.
`detect-ignores` proposes such a file for a new checkout from deterministic heuristics; review it before saving it there.

Source files are the tracked files with a known language, minus third-party and generated directories (`node_modules`, `vendor`, `third_party`, `thirdparty`, `3rdparty`, `generated`, `gen`, ...; the third-party names other than `vendor` and `node_modules` do not count inside a JVM source root) and minified or declaration files.
Build output directories (`build`, `dist`, `target`, `out`, ...) are skipped only outside a git checkout: a tracked file in one is source (Artemis has a Java package named `build`).

Tools are downloaded once at pinned versions into `~/.cache/lintagg` (override with `LINTAGG_CACHE`).

## Backends

| Backend | Tool (pinned) | Languages | Baseline ruleset | `repo` ruleset |
| --- | --- | --- | --- | --- |
| `eslint` | ESLint 10.16.0, typescript-eslint 8.74.0 | TypeScript, JavaScript | `recommended` sets plus maintainability rules, not type-aware; three noisy rules off in test files | Target's `eslint.config.*` with its own installed ESLint; skipped when `node_modules` is missing |
| `pmd` | PMD 7.30.0 | Java | errorprone, bestpractices, design, performance, multithreading, security, minus noisy rules and rules that need the classpath | Target's ruleset from Gradle/Maven settings or common locations; PMD 6 rulesets are adapted and the changes logged |
| `checkstyle` | Checkstyle 14.4.0 | Java | Complexity, size, coupling and a few correctness checks; no formatting, naming or Javadoc checks | Target's config per source set, with suppressions |
| `ruff` | ruff 0.17.6, run with `uvx` | Python | `rulesets/ruff/baseline.toml`: pyflakes, pycodestyle errors, bugbear, bandit (no assert or random rules), Pylint errors and warnings, blind excepts, performance; security rules off in tests | Target's `ruff.toml`, `.ruff.toml` or `[tool.ruff]` in `pyproject.toml` |
| `dart` | `dart analyze` of the Dart or Flutter SDK in use | Dart | `rulesets/dart/analysis_options.yaml`: the analyzer's errors, warnings and hints plus a fixed list of correctness lints | The package's own `analysis_options.yaml` |
| `lizard` | lizard 1.26.1 | 15 languages (Dart included) | Per-file metrics; findings for complexity > 15, function length > 80, parameters > 6, file length > 1000 | Not applicable |

The baseline rulesets live in [`src/lintagg/rulesets/`](src/lintagg/rulesets/) and are the same for every repository, so results are comparable.
The `repo` ruleset shows whether a repository follows its own rules; its findings are labelled and never scored.
Java analysis is source-only (no classpath), so type-dependent rules are left out.
ruff needs `uvx` ([uv](https://docs.astral.sh/uv/)) on PATH; uv downloads the pinned ruff once into its own cache.
The `dart` backend needs the Dart or Flutter SDK: `LINTAGG_FLUTTER` (path of `flutter`), `LINTAGG_DART`, or `flutter` / `dart` on PATH (for example `nix shell nixpkgs#flutter`). It copies the tracked files into its scratch directory and runs `pub get` there (never in the checkout, network on first use); when the pinned versions do not solve with the SDK at hand, it retries with `pubspec_overrides.yaml` overrides for the direct dependencies pub names and logs them. A Flutter app needs an SDK whose `bin/cache/pkg/sky_engine` exists: nixpkgs' Flutter on macOS (3.29, 3.47, 2026-11-28) has none, so `pub get` fails there and the run is reported as failed.

## Result file

`findings.json` (`schema_version` 1) is the only interface to later stages. It holds:

- `target`: name, commit, hosting URL.
- `runs`: one entry per backend and ruleset with status (`ok`, `skipped`, `failed`), tool version, reason, files analysed and finding count.
- `findings`: `backend`, `ruleset`, `rule`, `severity` (`error`, `warning`, `note`), `category`, `path`, `start_line`, `end_line`, `start_col`, `message`, `rule_url`, `is_test`, `fingerprint`.
- `file_metrics`: per file `nloc`, `functions`, `max_ccn`, `avg_ccn`, `language`, `is_test`.
- `source_files`: discovered source files per language, after the ignore file.
- `ignored` (only with an ignore file): its name, the number of source files it left out and per category the count and the reasons.

The file contains no timestamps or timings, so two scans of the same commit are byte-identical.
A fingerprint hashes backend, ruleset, rule, path and the text of the flagged line (not its number), so it survives line shifts and can match findings across commits.

## Scoring

- Score = 5 x errors + 2 x warnings + 0.5 x notes, over the baseline ruleset; density = score per 1,000 lines of code.
- Production and test code are ranked separately.
- Modules are detected from the directory tree: a directory holding more than 10% of all files is split into its subdirectories (`--module-depth` overrides).
- Hotspot files combine findings and complexity: 100 x sqrt(percentile of score x percentile of maximum complexity).

Known limits of the score: Java is covered by three backends and TypeScript by two, and several backends report complexity, so the same method can be counted more than once. Compare modules within one language, or filter by backend in the report.

## Pipeline trace

With `PIPELINE_TRACE_FILE` set, `scan` appends its steps to that JSONL event log (the [pipeline trace](../pipeline-replay/README.md#event-log), written by every component of a run): the scan, file discovery, each backend run (tool, languages, files, findings, duration, status), one `file.findings` event per file with findings of each run, the merge and the report.
[`analyze.py --trace`](../pipeline/README.md) sets it for each stage; `PIPELINE_TRACE=0` turns it off. Tracing writes only to the log: `findings.json` stays byte-identical (`tests/test_trace.py`).

## Adding a backend

Create `src/lintagg/backends/<name>.py` with a `Backend` subclass (see [`backends/base.py`](src/lintagg/backends/base.py)), register it in [`backends/__init__.py`](src/lintagg/backends/__init__.py), and add tests with recorded tool output.
A backend installs its pinned tool through `toolcache.install_once`, runs it on the files it is given, and returns findings with repository-relative paths.

## Tests

```sh
PYTHONPATH=src python3 -m unittest discover -s tests -t .
```

Tests that need a real tool install it into the cache and are skipped when that is not possible.

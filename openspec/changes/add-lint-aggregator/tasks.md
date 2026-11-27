# Tasks

## 1. Core

- [x] 1.1 Create `apps/lint-aggregator/` package skeleton with `pyproject.toml`; verify `PYTHONPATH=src python3 -m lintagg --help` prints the commands
- [x] 1.2 Implement `model.py`, `files.py`, `fingerprint.py`, `sarif.py` with `tests/test_model.py`, `tests/test_fingerprint.py`, `tests/test_sarif.py`; verify they pass
- [x] 1.3 Implement `toolcache.py`, `backends/base.py`, registry, `runner.py` and the `scan` command with `tests/test_runner.py` using fake backends; verify selection, skip, failure isolation and repeated-scan tests pass

## 2. ESLint backend

- [ ] 2.1 Add the pinned ESLint install (`rulesets/eslint/package.json`, lockfile, baseline config) and `backends/eslint.py`; verify a baseline run on the TypeScript fixture yields findings
- [ ] 2.2 Add `repo` ruleset detection and `tests/test_eslint.py`; verify parsing tests pass and the skipped-config scenario is covered

## 3. PMD and Checkstyle backends

- [ ] 3.1 Add `backends/pmd.py` with the baseline ruleset and `tests/test_pmd.py`; verify a baseline run on the Java fixture yields findings
- [ ] 3.2 Add `backends/checkstyle.py` with the baseline config and `tests/test_checkstyle.py`; verify a baseline run on the Java fixture yields findings
- [ ] 3.3 Add `repo` ruleset detection for both; verify against `references/artemis/config`

## 4. lizard backend

- [ ] 4.1 Add `backends/lizard.py` and `tests/test_lizard.py`; verify file metrics and threshold findings on fixtures

## 5. Aggregation and presentation

- [ ] 5.1 Implement `aggregate.py` with `tests/test_aggregate.py`; verify module detection and score tests pass
- [ ] 5.2 Implement `summary.py` and the `summary` command with `tests/test_summary.py`; verify stable output
- [ ] 5.3 Implement `report.py`, the template and the `report` command with `tests/test_report.py`; verify the report has no external URLs and links findings to lines

## 6. Integration

- [ ] 6.1 Write `README.md` (usage, backends, schema, scoring), update `.gitignore` and `AGENTS.md`; verify the documented commands run as written
- [ ] 6.2 Scan `references/artemis` twice; verify `cmp` reports identical result files and every run is `ok` or `skipped` with a reason
- [ ] 6.3 Run the full unit test suite and `npx openspec validate add-lint-aggregator --strict`; verify both succeed

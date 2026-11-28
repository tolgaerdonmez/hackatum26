# Spec Delta

## Purpose

Runs existing static-analysis tools on a repository checkout, merges everything they report into one normalised and reproducible findings store, and presents the merged result ranked by module and file.

## ADDED Requirements

### Requirement: Scan a repository with several backends
The system SHALL run every selected backend whose languages occur in the target repository and SHALL write one result file containing the findings and metrics of all of them.

#### Scenario: Mixed-language repository
- **WHEN** a repository containing Java and TypeScript sources is scanned with the default backends
- **THEN** the result file contains one run entry per backend and ruleset, and findings from each backend that reported any

#### Scenario: Backend selection
- **WHEN** the user restricts the scan to a named subset of backends
- **THEN** only those backends run and appear in the result file

#### Scenario: Language not present
- **WHEN** a selected backend's languages do not occur in the target
- **THEN** its run entry has status `skipped` with a reason, and the scan succeeds

### Requirement: One normalised finding schema
Every finding SHALL carry the backend name, ruleset, rule identifier, severity (`error`, `warning` or `note`), category, repository-relative file path, start line, message and a fingerprint, regardless of which backend produced it.

#### Scenario: Findings from different backends
- **WHEN** two backends report problems in the same file
- **THEN** both appear in the result file with the same set of fields and paths relative to the repository root

#### Scenario: Complete collection
- **WHEN** a backend reports N problems for the analysed files
- **THEN** the result file contains N findings for that backend run, with none dropped or truncated

### Requirement: Stable fingerprints
A finding's fingerprint SHALL be derived from the backend, rule, file path and the text of the flagged source line, not from its line number, and SHALL be unique within a result file.

#### Scenario: Lines inserted above a finding
- **WHEN** unrelated lines are inserted above a flagged line and the repository is scanned again
- **THEN** the finding keeps its fingerprint

#### Scenario: Identical lines in one file
- **WHEN** the same rule flags two identical lines in one file
- **THEN** the two findings have different fingerprints

### Requirement: Reproducible results
Scanning the same commit twice with the same tool versions and options SHALL produce byte-identical result files; timings and timestamps SHALL be kept out of the result file.

#### Scenario: Repeated scan
- **WHEN** the same checkout is scanned twice
- **THEN** the two result files are byte-identical

### Requirement: Pinned backend tools
Each backend SHALL use a fixed tool version that the system obtains itself, and SHALL record that version and the ruleset used in its run entry.

#### Scenario: Tool not yet installed
- **WHEN** a backend runs on a machine where its tool is not in the cache
- **THEN** the pinned version is installed into the cache and used, without changing the target repository

### Requirement: Baseline and repository rulesets
The system SHALL support a baseline ruleset shipped with the tool and a `repo` ruleset taken from the target's own configuration, and every finding SHALL state which ruleset produced it.

#### Scenario: Repository ships a configuration
- **WHEN** the `repo` ruleset is requested and the target contains a configuration the backend can use
- **THEN** the backend runs with it and its findings are marked `repo`

#### Scenario: Repository configuration not usable
- **WHEN** the `repo` ruleset is requested and no usable configuration is found
- **THEN** that run has status `skipped` with a reason and the baseline run is unaffected

### Requirement: Backend failures are isolated
A backend that cannot be installed, crashes or times out SHALL be recorded as `failed` with its error, and SHALL NOT prevent other backends from completing.

#### Scenario: One backend fails
- **WHEN** one backend exits with an error during a scan
- **THEN** the result file contains the other backends' findings, the failed run entry carries the error text, and the command exits with a non-zero status

### Requirement: File metrics
The system SHALL record per-file size and complexity metrics (lines of code, function count, maximum and mean cyclomatic complexity) for analysed source files.

#### Scenario: Complexity backend runs
- **WHEN** the complexity backend analyses a source file
- **THEN** the result file contains that file's metrics, and functions above the complexity threshold appear as findings

### Requirement: Ranked summary
The system SHALL derive, from a result file alone, a ranking of modules and files by a documented deterministic score, and SHALL output the top entries with their counts per severity and backend.

#### Scenario: Summary of a scan
- **WHEN** a summary is requested for a result file
- **THEN** it lists the highest-scoring modules and files first, each with finding counts and density, and the most frequent rules

#### Scenario: Stable ranking
- **WHEN** a summary is generated twice from the same result file
- **THEN** the output is identical

### Requirement: Combined report
The system SHALL render a self-contained HTML report that shows the findings of all backends together, filterable by backend, ruleset, severity, category, rule and module, with each finding traceable to its file and line.

#### Scenario: Open the report offline
- **WHEN** the report file is opened in a browser without network access
- **THEN** the overview, module table, file table and findings list are shown

#### Scenario: Trace a finding
- **WHEN** the target has a known hosting URL and commit
- **THEN** each finding links to that file and line at that commit

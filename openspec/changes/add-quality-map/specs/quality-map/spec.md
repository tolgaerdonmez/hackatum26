# Spec Delta

## Purpose

Shows lint findings on the file and feature-group dependency graph of a repository and derives dependency-aware rankings from the two.

## ADDED Requirements

### Requirement: Join findings to the dependency graph
The system SHALL accept a lint aggregator result file when building the viewer and SHALL attach each finding to the graph file with the same repository-relative path.

#### Scenario: Findings file given
- **WHEN** the viewer is built with a findings file for the same repository
- **THEN** the viewer contains the findings layer, and the build output reports how many findings were attached and how many had no matching file

#### Scenario: No findings file
- **WHEN** the viewer is built without a findings file
- **THEN** the viewer shows the structure view only and no findings controls

#### Scenario: Different commit
- **WHEN** the findings file names a different commit than the checkout
- **THEN** the build prints a warning and the viewer shows that the two inputs differ

### Requirement: Show where findings sit
The viewer SHALL colour feature groups, directories and files by finding density and SHALL distinguish code that no backend analysed from code without findings.

#### Scenario: Heat lens
- **WHEN** the user switches to the Heat lens
- **THEN** every node is coloured by its density step and a legend shows the value range of each step

#### Scenario: Unanalysed code
- **WHEN** a file's language is covered by no backend that ran successfully
- **THEN** the file is shown as not analysed and is excluded from density rankings

#### Scenario: Filters
- **WHEN** the user restricts severity, backend, category or ruleset, or hides tests
- **THEN** all colours, counts and rankings are recomputed from the remaining findings

### Requirement: Show what depends on problem code
The viewer SHALL rank files by the combination of their finding score and the number of files that depend on them transitively, and SHALL highlight the dependents of a selected file or group.

#### Scenario: Risk ranking
- **WHEN** the user opens the Blast radius lens
- **THEN** a ranking lists files with their score, their number of direct and transitive dependents and the resulting risk value

#### Scenario: Dependents of a selection
- **WHEN** the user selects a file or group in the Blast radius lens
- **THEN** the graph highlights the groups and files that depend on it and the panel states how many files in how many groups are affected

### Requirement: Show how a rule spreads
The viewer SHALL show for each rule and category how many feature groups it affects and how concentrated it is, and SHALL recolour the graph by a chosen rule or category.

#### Scenario: Rule chosen
- **WHEN** the user picks a rule in the Rule spread lens
- **THEN** the graph is coloured by that rule's density and the panel lists the affected groups and files with counts

#### Scenario: Spread label
- **WHEN** a rule is listed
- **THEN** it carries one of the labels local, spread or systemic, and the view states the thresholds behind the labels

### Requirement: Show problems that cross boundaries
The viewer SHALL mark dependencies from a cleaner feature group into a finding-heavy one and SHALL rank group cycles by the findings they contain.

#### Scenario: Flagged dependency
- **WHEN** the user opens the Boundaries lens
- **THEN** flagged group dependencies are marked in the graph and listed with their file-edge count and the densities of both ends

#### Scenario: Evidence for a flagged dependency
- **WHEN** the user selects a flagged dependency
- **THEN** the panel lists the finding-heavy target files that are depended on, with the importing files

### Requirement: Trace every number to its evidence
The viewer SHALL let the user reach the individual findings behind any score, with rule, severity, backend, file, line and message.

#### Scenario: File findings
- **WHEN** the user selects a file
- **THEN** the panel lists its findings grouped by rule with line numbers, and links to the rule documentation and the hosted source line where the result file provides them

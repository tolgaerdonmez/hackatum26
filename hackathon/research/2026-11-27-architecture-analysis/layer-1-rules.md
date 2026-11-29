# Layer 1 rules: how to measure each with the tools we have

The team's two-layer model:
- **Layer 1, universal:** rules that work on any repository without knowing its architecture style.
- **Layer 2, style-specific:** infer the style per part of the codebase, derive the expected dependency rules, and report violations with a confidence for the inferred style.
- The repo-specific rules in the next section sit beside layer 2. They are the cheapest and most defensible kind: the repo states the rule itself.

Each layer 1 rule below is mapped to the tools already run in this report or available on main.
"Measured on Artemis" is the actual result at `d8fc451`.
"Lint aggregator" means the tool runs as a backend of `apps/lint-aggregator/` on main.

## Structure (dependency graph)

| Rule | Tool we have | Measured on Artemis | Status |
| --- | --- | --- | --- |
| Fan-in | own import scan (source, 0.3 s) or jdeps (bytecode); same graph for TS with our TS scan or dependency-cruiser | top class `core.config.Constants`, fan-in 943; module level: `core` used by 33 modules | measured |
| Fan-out | same graph | module level: `core` 25, `exercise` 24, `course` 23 dependencies; class level, for example `ParticipationService` depends on 61 classes | measured |
| Coupling (CBO) | per class = fan-in + fan-out from the jdeps class graph. The dedicated CK tool fails on Java 25 source (its bundled parser is too old); PMD's `CouplingBetweenObjects` rule is the fallback | per class from the same graph | measured from the graph; CK unusable |
| Cycles (SCCs) | networkx on the module, package and class graphs; cheapest cut via greedy feedback-arc set and mutual-pair ranking; ArchUnit `slices().beFreeOfCycles()` gives `file:line` | all 33 modules in one cycle; 354 packages in one cycle; largest class cycle 424 classes; 127 mutual module pairs; greedy cut 264 module edges | measured |
| Instability I = Ce / (Ca + Ce) | computed from the module graph | from 0.34 (`communication`) to 0.83 (`hyperion`); `demo` 1.00 | measured |
| Abstractness and main-sequence distance D | abstract types from the source declarations (interface, abstract class), combined with I | worst D: `communication` 0.53, `notification` 0.52, `localvc` 0.49. All modules are concrete (A 0.03 to 0.15), so D mostly tracks how stable they are | measured (declaration scan; tree-sitter would make it exact) |
| Hub / god component | min(fan-in, fan-out) per class on the jdeps graph | `ExerciseVersionService` (27 in, 42 out), `Exercise` (444 in, 24 out), `ExerciseService` (23 in, 52 out), `ParticipationService` (20 in, 61 out) | measured |
| Propagation cost (DSM) | transitive closure on the class graph (0.4 s) | **0.109**: a change to an average class can reach about 11% of the 4,235 server classes | measured |

## Inside a class or file

| Rule | Tool we have | Measured on Artemis | Status |
| --- | --- | --- | --- |
| Size (LOC, methods, fields) | lizard (per function, Java and TS; lint aggregator), scc or cloc for files; PMD `ExcessiveClassLength`, `TooManyMethods`, `TooManyFields` | 21,840 functions; the repo's own ratchet allows 17 classes over 1,000 LOC | measured |
| Cyclomatic complexity | lizard (lint aggregator), PMD `CyclomaticComplexity` | 168 functions above 15; maximum CCN 152 (`StagedGenerationRunner.java:343`, 548 lines) | measured |
| Cohesion (LCOM, TCC) | PMD's `GodClass` rule computes TCC (with WMC and ATFD); CK would give LCOM but fails on Java 25 | TCC is reported only for classes PMD flags as God classes | partly measured |
| God class | PMD `GodClass` (Lanza/Marinescu strategy: WMC, ATFD, TCC); lint aggregator | 209 God classes | measured |
| Duplication | PMD CPD (Java, 1.8 s), jscpd (cross-language) | 31 duplicated blocks at 100 tokens; the research on main finds 27 clones in production Java and 1.7% duplication at 100 tokens / 10 lines | measured |

## Evolution (git history)

| Rule | Tool we have | Measured on Artemis | Status |
| --- | --- | --- | --- |
| Churn | `git log --numstat` plus code-maat (`revisions`, `abs-churn`) | 2,408 commits and 122 authors in the analysed window | measured |
| Hotspot (churn × complexity) | own `hotspots.py`: percentile of revisions × percentile of complexity, with a time window and decay | top: `programming-exercise-update.component.ts` (66 changes, complexity 473), `iris-base-chatbot.component.ts`, `ExamService.java`; top 25 is the same on rerun and keeps 72–92% when the window shifts | measured |
| Change coupling | code-maat `coupling` | 359 pairs, but they are dominated by expected pairs (German and English i18n files, a spec with its component). They must be filtered to pairs with no static dependency in different modules; that filter is not built yet | raw output only |
| Ownership | code-maat `entity-ownership` and `main-dev` | in the window, 9,085 of 18,136 changed `src/main` files have a single author and 11,297 have a main author with 80% or more of the changes. Departed owners would need the last commit date per author | partly measured |
| Hotspot × coverage | JaCoCo (server) and LCOV (client) reports, which Artemis's CI produces for Sonar | not measured: running the test suites takes hours, and the CI coverage artifacts were not fetched | not measured |

## Combination rules

| Rule | How |
| --- | --- |
| Normalise | every number above has a repo-relative percentile; per-1k-LOC counts come from scc. Show absolute and normalised side by side, as the drift section does (violations per 1k classes, 508 → 490) |
| Multiply signals | score = activity (churn percentile) × badness (complexity, smells, violations) × reach (fan-in or propagation share). All three inputs are measured above |
| Make each finding an action | a cycle becomes "cut these N imports" (the cheapest direction of a mutual pair); a boundary violation links its `file:line`; a hotspot names the method. Group by root cause (module pair or class) |

What it adds up to: of the 18 layer 1 rules, 14 are fully measured today with tools we already run, most in seconds; only the class-level graph needs the 5-minute build, and the import scan covers the rest without one. Three are partly measured and one is not measured.
The four gaps:
- Change coupling still needs a filter.
- Departed owners need the last commit date per author.
- Coverage needs the CI coverage reports.
- Cohesion is covered only through PMD's God-class rule, unless a Java-25-capable LCOM tool turns up.

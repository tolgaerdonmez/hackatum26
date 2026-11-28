# Arch-agent findings on Artemis and three review rounds (2026-11-28)

What [`apps/arch-agent`](../../apps/arch-agent/README.md) found in ls1intum/Artemis at commit `d8fc451956`, and how the tool changed over three review rounds with Claude Fable 5.2 as reviewer.

## Setup

- **Input:** a fresh [depgraph](../../apps/depgraph/README.md) build of Artemis (12 months of history, no lint findings) and the rule registry [`analysis/rules/artemis.yml`](../../analysis/rules/artemis.yml), which has 31 rules and is not yet reviewed by the team.
- **Rule checks:** run deterministically over the whole server.
- **Reviewers:** Claude Opus 5.5 at thinking level `medium` reviewed the three modules that have [golden sets](../../analysis/goldens/README.md): lecture, plagiarism and quiz. Each run had 5 units and a weighted coverage target of 40%.
- **Endpoint:** the runs used an Anthropic-compatible endpoint (provider `anthropic-env`, added in round 1), not the CHECK24 key.
- **Cost:** costs are pi's estimates from the CHECK24 catalogue prices, at about $7.4 to $8.8 per run (5.8 to 7.2 million tokens, 73 to 85 LLM calls).
- **Run directories:** `apps/arch-agent/out/artemis/` is git-ignored; the final run is `r4-round3`.

## What Artemis should fix first

This is the final run's "Fix first" list. Rule-check entries are deterministic; review entries come from Opus reading the code and are ordered by the structural weight of the file they sit in.

| # | Finding | Source |
| ---: | --- | --- |
| 1 | 255 files in 25 other modules import account's internal `UserRepository` instead of an api | rule check (rubric rule `server-module-public-surface-not-yet-enforced`) |
| 2 | 106 files in 22 modules import course's internal `CourseRepository` | rule check |
| 3 | 73 files in 20 modules import exercise's internal `ExerciseRepository` | rule check |
| 4 | Cutting 1 import (`LearningDataCleanupRepository` in account) breaks the account ↔ quiz module cycle; 26 imports go the other way | rule check (`server-module-cycle-free`) |
| 5 | Cutting 6 imports core → quiz breaks the core ↔ quiz cycle; 240 imports go the other way | rule check |
| 6 | Quiz services and domain classes throw HTTP-layer exceptions (JAX-RS `BadRequestException`, `BadRequestAlertException`) | review |
| 7 | `QuizExerciseService` (1,527 lines, 19 collaborators) mixes re-evaluation, drag-and-drop file storage, search, scheduling and update orchestration | review |
| 8 | The `Attachment` entity builds served HTTP URLs in its getters, so the stored column and the getter disagree | review |
| 9 | `PlagiarismDetectionConfig` lives in `plagiarism.domain`, but its repository is in the exercise module; this confirms rule-check finding `D-fb9dc4a5` | review |
| 10 | Global-search (Weaviate) index synchronisation is hand-coded in five lecture controllers and `LectureService` | review |

Further review findings, in rank order:

- Lecture drives communication's channel lifecycle through `ChannelRepository` and `ChannelService` internals.
- `LectureResource` and `AttachmentVideoUnitResource` orchestrate persistence, channels, indexing and scheduling themselves instead of delegating to services.
- The "has the exam quiz ended" rule is duplicated in three controller spots, with inconsistent boundaries.
- A variant-group timeline guard sits in a controller to dodge a service bean cycle.
- Plagiarism post services subclass communication's `PostingService`.
- Plagiarism JPA entities depend on JPlag library types.
- Lecture ↔ calendar and quiz ↔ calendar module cycles exist through calendar DTOs built in lecture and quiz repositories.

Across the whole server the registry finds 2,499 rule violations, grouped into 785 findings (one per forbidden target file, per cycle pair, per file for content rules):

| Rule | Violations | Findings |
| --- | ---: | ---: |
| `server-module-public-surface-not-yet-enforced` | 2,050 | 347 |
| `server-module-cycle-free` (module pairs) | 151 | 151 |
| `server-package-cycle-free` (package pairs) | 251 | 251 |
| `server-domain-no-outer-layers` | 15 | 12 |
| `server-no-rest-controller-imports` | 15 | 12 |
| `server-service-no-web` | 13 | 8 |
| `server-repository-no-service` | 3 | 3 |
| `server-module-public-surface` (the rule Artemis enforces itself) | 1 | 1 |

48 of these findings consist only of imports that the importing file uses in Javadoc. They include the single `server-module-public-surface` violation and most of the declared-rule ones, so they are listed as likely false positives. ArchUnit, which checks bytecode, does not see these imports.

## Quality of the tool

The [golden sets](../../analysis/goldens/README.md) were made and checked by models. Run 1 is the code before the rounds; runs 2 to 4 follow rounds 1 to 3.

| Run | Recall, all findings | Recall, review findings only | Serious items (7) | Look-alikes reported | Review findings | Est. cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| r1-baseline (before) | 1.0 | 0.74 | 7 | 5 | 29 | $8.84 |
| r2-round1 | 1.0 | 0.68 | 7 | 6 | 31 | $7.91 |
| r3-round2 | 0.89 | 0.58 | 7 | 6 | 38 | $8.23 |
| r4-round3 | 1.0 | 0.63 | 7 | 6 | 26 | $7.39 |

- **Recall:** every run found all 7 serious golden items. The recall differences come from the reviewers: the prompts did not change, and the misses are two non-serious lecture items. Rule-check findings were identical in every run.
- **Robustness, deterministic part:** two `--no-review` runs produce byte-identical `findings.json`.
- **Robustness, with reviewers:** with the final formula, the Fix-first lists of runs 2 and 3 share 10 of 10 entries. That formula was tuned on those two runs. The held-out run 4 shares 8 of 10 with each of them. Before round 3, two runs shared 2 of 10, but those two lists also came from different formulas.
- **Review-finding overlap:** between runs it stays low, at a Jaccard of 0.40 to 0.50 by primary file and kind. Reviewers find different subsets of a large problem space, which is why the report ranks by the file a problem sits in, not by what the model says.

## Three review rounds

Fable 5.2 reviewed the code and the run output against the [judging criteria](../project/check24-challenge.md) after each run; Opus 5.5 implemented the changes.

### Round 1 (commit `c570df9`)

Fable found the report had no ranking, no links and 956 flat findings. Bugs:

- Cycle findings were merged by sample file.
- Cycle findings pointed at the intended direction instead of the one to cut.
- Per-module counts were wrong.
- Failed runs looked clean.
- Evidence validation was weaker than documented.

Changes:

- **Grouping per fix:** forbidden target file, cycle pair located at its cheapest cut, file.
- **Ranking:** a deterministic score from depgraph metrics, in `src/rank.ts`.
- **Report:** a "Fix first" top 10 and a module overview open the report.
- **Links:** every location links to the code at the commit and to depgraph's viewer.
- **Robustness:** stable hash ids, top-10 overlap in `eval`, and validation of numeric options.
- **Evidence validation:** a cited line range must overlap lines the cited evidence showed, and `target_path` must be in scope.
- **Failure reporting:** failed runs are reported, and a missing Phoenix no longer crashes a run.

### Round 2 (commit `4ef388f`)

Fable found:

- The module table mixed server and client files.
- Findings were attributed to the alphabetically first importer.
- Module links did nothing in the standalone viewer.
- Registry counts mixed review and rule findings.
- Javadoc-only imports were reported as violations.
- One rule filled the top 10.

Changes:

- **Attribution:** a finding belongs to its target module, or to both modules of a cycle.
- **Module table:** limited to the analysed part.
- **Module links:** go through the module's most depended-on file.
- **Fix first:** capped at three findings per rule and scoped by `--modules`.
- **Review findings:** a review finding that cites the same import line as a rule-check finding now "confirms" it.
- **Javadoc-only imports:** marked as likely false positives.
- **Other:** `search_code` retries with PCRE2 for look-around patterns, any incomplete run exits with code 1, and a report test was added.

### Round 3 (commit `44cbd2b`)

Fable found:

- Confirming review findings vanished from the report.
- Javadoc-only cycles were still ranked.
- The rank numbers shown had gaps.
- Review findings pushed the stable rule findings out of the top 10, and their score depended on model choices (confidence and first location).

Changes:

- **Fix first:** split into rule-check entries and review entries, with one review entry per primary file.
- **Review scoring:** a review finding's primary file is chosen by structural weight, and confidence is shown but no longer scored.
- **Report:** entries are numbered 1 to 10 and carry their overall rank, and confirmations are shown both ways.
- **Javadoc-only imports:** only imports used in code count in cycle and dependency findings.
- **Eval:** recomputes each run's Fix first with the current formula.

## Open points

- **Unreviewed registry:** the registry is not marked reviewed. The top rule-check findings come from a rubric rule (`server-module-public-surface-not-yet-enforced`) that Artemis does not enforce itself, so the team should confirm that this rule belongs in the registry.
- **Robustness measure:** it rests on three runs of three modules; more runs and modules would make the 8 of 10 more reliable.
- **Rules run over everything:** `--modules` limits the review and the Fix-first list, but the rule checks still run over the whole server, so the report's later sections list whole-server findings.
- **Phoenix:** it was not available on this machine, so no traces were recorded for these runs.

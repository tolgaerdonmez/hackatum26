# 4. Hotspots and ranking

## 4.1 Methods and evidence

| Signal | How | Evidence | Tool |
|---|---|---|---|
| **Hotspot** = churn × complexity | revisions in window × complexity (cyclomatic, or indentation as language-agnostic proxy, [Hindle et al. ICPC'08](https://plg.uwaterloo.ca/~migod/papers/2008/icpc08-abram.pdf)) | relative churn predicts defects with 89% accuracy; absolute churn is poor ([Nagappan & Ball ICSE'05](https://www.st.cs.uni-saarland.de/edu/recommendation-systems/papers/ICSE05Churn.pdf)); Tornhill: hotspots are 2 to 4% of code with 20 to 70% of activity ([SREcon24](https://usenix.org/system/files/srecon24emea_slides-tornhill.pdf), vendor) | code-maat `revisions` + scc/lizard |
| **Change coupling** | files co-changing in commits; code-maat defaults min-revs 5, min-shared 5, min-coupling 30%, max changeset 30 ([code-maat](https://github.com/adamtornhill/code-maat)) | correlates with defects ([D'Ambros WCRE'09](https://inf.usi.ch/lanza/Downloads/DAmb2009e.pdf)); co-change rules predicted 26% of follow-up files ([Zimmermann ICSE'04](https://www.st.uni-trier.de/diehl/pubs/icse04.pdf)) | code-maat `coupling`, `soc` |
| **Change entropy** | Shannon entropy of changes per period | beats prior faults as predictor ([Hassan ICSE'09](https://sailresearch.github.io/sail-website/data/pdfs/ICSE2009_PredictingFaultsUsingTheComplexityOfCodeChanges.pdf)) | own |
| **Ownership / bus factor** | DOA per file, greedy removal until >50% orphaned ([Avelino ICPC'16](https://arxiv.org/abs/1604.06766v1)); CodeScene knowledge island = one author ≥95% ([terms](https://codescene.ta.philips.com/docs/terminology/codescene-terminology.html)) | 65% of 133 projects had truck factor ≤ 2 | code-maat `entity-ownership`, `main-dev` |
| **Code survival** | cohort stack plots, half-life ([git-of-theseus](https://github.com/erikbern/git-of-theseus)) | descriptive | git-of-theseus (slow on big repos, *unverified*) |
| Hercules | burndown, couples | unmaintained since 2023-02 | skip |

## 4.2 Measured on Artemis (window 2025-03-01 to 2026-11-27)

code-maat over that window: 2,408 commits, 18,447 entities, 122 authors. Coupling ran in 1.8 s.

**Raw code-maat output is dominated by noise:**
- Top revisions are `liquibase/master.xml` (179), `core/config/Constants.java` (92) and the i18n `global.json` pair (90 each).
- Top coupling pairs are de/en i18n twins at 100%.
- **So filtering is mandatory:** code files only, no specs, no i18n or migrations, drop commits touching more than 50 files, and drop bots.

Top hotspots, score = pct(revisions) × pct(cyclomatic complexity), code files only:

| Rank | File | Revisions | Complexity | LOC |
|---|---|---|---|---|
| 1 | `src/main/webapp/app/programming/manage/update/programming-exercise-update.component.ts` | 66 | 473 | 1,435 |
| 2 | `src/main/webapp/app/iris/overview/base-chatbot/iris-base-chatbot.component.ts` | 65 | 376 | 1,216 |
| 3 | `src/main/webapp/app/iris/overview/services/iris-chat.service.ts` | 53 | 318 | 1,038 |
| 4 | `src/main/java/de/tum/cit/aet/artemis/exam/service/ExamService.java` | 62 | 303 | 1,258 |
| 5 | `src/main/webapp/app/communication/course-conversations-components/layout/conversation-messages/conversation-messages.component.ts` | 44 | 257 | 868 |
| 6 | `…/programming/manage/code-editor/instructor-and-editor-container/code-editor-instructor-and-editor-container.component.ts` | 41 | 305 | 914 |
| 7 | `src/main/webapp/app/quiz/overview/participation/quiz-participation.component.ts` | 41 | 253 | 919 |
| 8 | `src/main/webapp/app/exam/overview/exam-participation/exam-participation.component.ts` | 43 | 229 | 1,002 |
| 9 | `src/main/webapp/app/quiz/manage/update/quiz-exercise-update.component.ts` | 49 | 215 | 808 |
| 10 | `src/main/java/de/tum/cit/aet/artemis/exercise/service/ParticipationService.java` | 49 | 207 | 815 |

## 4.3 Ranking stability (robustness criterion), measured

| Perturbation | Jaccard@25 | RBO (p=0.9) |
|---|---|---|
| exact re-run, same inputs | 1.00 (deterministic sort with path tie-break) | 1.00 |
| 12-month vs 9-month window | 0.85 | 0.75 |
| 12-month vs 18-month window | 0.72 | 0.85 |
| 12-month vs 20-month window | 0.72 | 0.83 |
| exponential decay, half-life 6 vs 9 months | **0.92** | 0.85 |
| decay hl=6m, end date shifted 14 days | **0.92** | 0.87 |
| hard 12-month window, end shifted 14 days | 0.92 | 0.85 |
| first vs second half of the window (different periods) | 0.39 to 0.43 | — |

Mass-change commits (more than 50 files) were dropped. RBO is from [Webber et al. TOIS'10](https://people.eng.unimelb.edu.au/ammoffat/abstracts/wmz10acmtois.html). The research found no literature on hotspot stability, so this measurement is our own evidence.

**Ranking recipe:**
1. Pin the end commit and its date, not "now".
2. Use exponential-decay revision weights (half-life 6 months) instead of a hard window.
3. Normalize every signal to percentiles.
4. Fuse signals (hotspot, structural smell, coupling, ownership) with Reciprocal Rank Fusion, `Σ 1/(k + rankᵢ)` with k=60 ([Cormack SIGIR'09](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf)).
5. Break ties by path.
6. Group file findings into one finding per module or root cause.
7. Let the LLM *explain* ranked findings, never rank them.
8. Show a "stable in all windows" badge on findings that survive every perturbation above.

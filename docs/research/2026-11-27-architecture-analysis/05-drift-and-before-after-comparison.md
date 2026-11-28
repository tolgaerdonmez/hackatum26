# 5. Drift and before/after comparison

## 5.1 Methods

| Method | Definition | Source | Cost |
|---|---|---|---|
| **a2a** | `(1 − mto(A,B)/(aco(A)+aco(B))) × 100%`; mto = minimum add/remove/move ops on clusters and entities (Hungarian matching) | [Le et al. MSR'15](https://jgarcia.ics.uci.edu//wp-content/uploads/arcade_msr_2015.pdf) | cheap with modules as clusters |
| **c2c / cvg** | c2c = \|ci∩cj\|/max(\|ci\|,\|cj\|); cvg = share of clusters with a match above 67%; asymmetric, so 1−cvg(new,old) = new components | same | cheap |
| **MoJoFM** | move/join distance; assumes identical entity sets, which is why a2a was created | [Wen & Tzerpos](https://www.eecs.yorku.ca/course_archive/2007-08/F/6431/Slides/Lec4OneUp.pdf) | skip |
| **Graph diff** | added/removed module edges, new/broken cycles, Ca/Ce/I deltas, violations per 1k classes | — | trivial once both graphs exist |
| **Erosion framing** | violations and structural decay vs intended evolution ([Li et al. 2021](https://arxiv.org/abs/2112.10934v2); [de Silva & Balasubramaniam 2012](https://research-portal.st-andrews.ac.uk/en/publications/controlling-software-architecture-erosion-a-survey/)) | — | wording |

ARCADE found that package structure hides change that dependency-based views reveal, and that big architectural change also happens between minor versions. Use both the package view and the dependency view.

## 5.2 Artemis trap: mass renames around the boundary

| Date | Commit | Change | Renamed files |
|---|---|---|---|
| 2024-09-12 | `29df59d69` | Restructure server code completely into modules ([#9307](https://github.com/ls1intum/Artemis/pull/9307)) | 2,205 |
| **2025-03-18** | `c8f15b257` | Introduce client module structure (#10492) | 1,793 |
| 2025-04-07 | `c10c96c55` | Co-locate client tests (#10648) | 1,607 |
| 2026-05-25 | `c39c20151` | Extract course and admin modules from core (#12784) | 705 |
| 2026-05-29 | `18592374a` | Split shared client module into foundation, shared-ui, editor (#12814) | 582 |

Found with `git log --diff-filter=R -M --name-only --since=2024-09-01`, listing commits with more than 500 renames.

**Effects:**
- With code-maat's recommended `--no-renames`, the #1 hotspot shows 0 revisions before 2025-03. `git log --follow` shows it was `app/exercises/programming/manage/update/…` until #10492.
- **Fix:** build a rename map from `git log -M --name-status --diff-filter=R`, with a high `diff.renameLimit`, run over these commits. Canonicalize all historical paths to current paths, and exclude these commits from churn and coupling.

## 5.3 Measured drift: snapshot `93eba08f0` (2025-02-28) vs HEAD (2026-11-27)

| Measure | 2025-02-28 | 2026-11-27 | Delta |
|---|---|---|---|
| Server modules | 19 | 33 | +14 (e.g. hyperion +411 files, notification, account, course, admin, localci, localvc, globalsearch) |
| Server Java files (main) | 1,850 | 4,306 | ×2.3 |
| Server Java code LOC (main) | 136,705 | 305,934 | ×2.2 |
| Client TS code LOC (`app/`, specs moved in later) | 134,522 | 567,204 incl. co-located specs | not comparable without the rename map |
| Module edges | 163 | 426 | +275 added, 12 removed |
| Module SCC | all 19 | all 33 | still one tangle |
| Package SCC (largest) | 181 packages | 354 packages | ×2 |
| Boundary violations (non-core) | 940 | 2,109 | ×2.2, but **per 1k classes 508 → 490 (flat)** |
| cvg(before→now), cvg(now→before) | — | 0.11 / 0.06 | low, because modules split (core → course, admin, account); a2a/cvg need the rename map too |
| Files shrinking | programming 333 → 267, modeling 130 → 49, communication 176 → 152 | — | extraction into new modules = **intended drift** |

**Reading:**
- The architecture grew fast and modularized deliberately (new modules, extractions from core and programming), so the drift is mostly intended.
- Coupling density did not fall: violations per class are flat, and the package tangle doubled with size.
- That is a defensible "drift isn't automatically bad, but the tangle scaled with it" judgment.

## 5.4 AI-assistance signals: what is defensible

| Signal | Artemis measurement | Defensible? |
|---|---|---|
| Explicit commit markers (Claude/Copilot/Cursor trailers, "Generated with Claude Code", bot authors) | 0% of commits through 2025Q4; **2.0% (2026Q1), 6.1% (Q2), 5.4% (Q3), 4.0% (Q4 to date)**, almost all Claude | Yes, as a **lower bound**. Artemis squash-merges, so trailers survive only if the squash keeps them, and tool defaults change ([Claude Code attribution setting](https://github.com/anthropics/claude-code/issues/6848)) |
| Agent configuration files in the repo | `AGENTS.md` added 2025-12-12 (`749e6a02dc`, #11811 "to steer GenAI based coding agents"); `CLAUDE.md` 2026-02-11 (`cd63d4822a`); `skills/` 2026-09-05 (`5de2689907`, #13655) | Yes: dated adoption events from the team itself |
| Velocity: net added lines in `src/main` per half-year (non-merge commits, ≤500 files, `-M`) | 2024H2 +25,856; 2025H1 +8,394; 2025H2 +91,214; 2026H1 +193,431; **2026H2 (to Nov 27) +419,417** | Yes as an observation; causal attribution to AI is speculative |
| Commit size | median 63 → 70 → 104 → 191 → 196 lines; p90 595 → 818 → 1,457 → 2,374 → 2,807; median files 4 → 7 | Yes. Larger changes are riskier ([Kamei TSE'13](https://sail.cs.queensu.ca/data/pdfs/TSE_ALarge-ScaleEmpiricalStudyOfJust-in-TimeQualityAssurance.pdf)) |
| Commits per quarter | about 350 to 450 through 2026Q2, then **720 in 2026Q3** | Yes |
| Ecosystem baseline | 4.13% of commits in critical packages disclosed AI in H1 2026 ([nesbitt.io](https://nesbitt.io/2026/08/06/a-year-of-ai-disclosure-in-critical-packages.html)) | Context only |
| Code-level AI detectors | fragile, poor accuracy on code ([Ye et al.](https://arxiv.org/html/2405.16133v3), [DIMVA'25](https://ldklab.github.io/assets/papers/dimva25-aicode.pdf)) | **No: do not use** |
| Vendor studies (GitClear churn/duplication, DORA, Uplevel) | GitClear: copy/paste lines 8.3% → 12.3%, moved lines 25% → under 10% ([GitClear 2025](https://www.gitclear.com/ai_assistant_code_quality_2025_research)); DORA 2025: AI amplifies, more instability ([report](https://services.google.com/fh/files/misc/2025_state_of_ai_assisted_software_development.pdf)) | Motivation for *which* metrics to compute, never as numbers about this repo |

**Recommended before/after metrics:** use equal windows (e.g. 2024-03 to 2025-02 vs 2025-03 to 2026-02), plus "now", with bots and generated files excluded and the rename map applied.

1. Share of AI-marked commits.
2. Two-week churn of new lines (lines rewritten within 14 days).
3. Duplication in changed files (jscpd / PMD CPD).
4. Commit size distribution.
5. Test-to-code ratio of added lines.
6. Complexity distribution of new functions (lizard).
7. Emerging hotspots (rank gain).
8. Architecture deltas: edges, SCCs, violations per 1k classes, a2a/cvg.
9. Marker vs non-marker split within the after window. This is the strongest available comparison, and still not causal.

Present results as "signals worth review", not verdicts.

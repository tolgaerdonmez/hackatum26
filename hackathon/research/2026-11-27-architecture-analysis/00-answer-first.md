# 0. Answer first

| # | Conclusion | Evidence |
|---|---|---|
| 1 | **Build our own thin extractor (tree-sitter + import resolution) instead of adopting a heavyweight analyzer.** Parsing all of Artemis takes about 2 s; the import graph takes 0.3 s (Java) and 0.4 s (TS). | Section 2 benchmarks |
| 2 | **Use Artemis's own declared architecture as the ground truth.** Artemis already defines its modules (33 top-level server packages, mirrored by client folders) and its rule: other modules may use only a module's `api`, `domain` or `dto` subpackage. ArchUnit enforces that rule for only 12 modules. Checking every module against the team's own rule is a finding nobody can call an opinion. | Section 1.3 |
| 3 | **Naive metrics are useless here.** All 33 server modules form one strongly connected component, and 354 packages form one tangle. Rank *cheap cycle breaks* instead: mutual dependencies where one direction has 1 to 3 imports, each shown with file:line. | Section 3.3 |
| 4 | **Hotspots (churn × complexity) are deterministic and reasonably stable.** Top-25 Jaccard stays between 0.72 and 0.92 when the window or end date moves; the 0.39 between two different periods is real change (emerging hotspots), not noise. | Section 4.3 |
| 5 | **The before/after comparison must handle four mass renames first.** Three of them fall in or near the bonus window: client modularization on 2025-03-18, test co-location on 2025-04-07, and two module extractions in May 2026. Without a rename map, "drift" mostly measures moved files. | Section 5.2 |
| 6 | **Artemis's AI-era signal is strong, observable, and needs no detector.** Net added lines in `src/main` per half-year: +26k (2024H2), +8k (2025H1), +91k (2025H2), +193k (2026H1), +419k (2026H2 to date). The median commit grew from 63 to 196 lines. Over the same period the repo added `AGENTS.md` (2025-12), `CLAUDE.md` (2026-02) and agent skills (2026-09), and explicit Claude trailers rose from 0% to 4 to 6% of commits. This is correlation, not proof. | Section 5.3 |
| 7 | **Visualization:** a module map built with Sigma.js/graphology or Cytoscape.js, plus a DSM and a treemap, all driven from one JSON. Every finding gets a stable ID and a deep link to a GitHub blob URL at the pinned SHA, with a `#Lx-Ly` line anchor. | Section 6 |

| 8 | **Hands-on run of 11 Java tools on the Artemis backend** (PMD, CPD, lizard, Emerge, Louvain, Gradle, jdeps, ArchUnit, Spring Modulith, jQAssistant + Spring plugin, plus our own scan). They agree within 2% on module boundary violations. Off-the-shelf rule sets misfire on Artemis conventions, and clustering is unstable. Code metrics point at the new `hyperion` module | "Hands-on" section |

Recommended design: section 8. Open questions for the team: section 9.

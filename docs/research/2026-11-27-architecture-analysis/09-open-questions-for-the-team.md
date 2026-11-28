# 9. Open questions for the team

| # | Question | Options | Recommendation |
|---|---|---|---|
| 1 | Which two other repos? | see section 7 shortlist | one Java/Spring + TS app (like-for-like) and one heavily AI-assisted TS/Python repo (contrast) |
| 2 | Module definition for repos without Artemis-style declared modules | first-level folders / config per repo / clustering | config per repo with a folder default; clustering only as a cross-check |
| 3 | Do we invest in a Gradle build to use ArchUnit/jdeps/scip-java on Artemis? | yes / no | no for day 1; our import + tree-sitter graph is enough at module level |
| 4 | Is `core` a shared kernel (allowed target) or a module like any other? | kernel / module | kernel for ranking, with a separate finding for `core.config.Constants` (fan-in 943) as god-constants |
| 5 | How far back does "before" go for churn metrics? | 12 months / 2 years / full history | 12 months each side with decay, rename map mandatory |
| 6 | How strong may AI-risk claims be in the report? | markers + deltas only / also detectors | markers + deltas only, phrased as signals |
| 7 | Front-end stack for the graph | Sigma.js / Cytoscape.js / both | see section 6 |

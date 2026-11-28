# New on main and how it connects

`origin/main` at `2d7a746` (PR #1, merged 2026-11-27) brought:

| New on main | What it is | How it connects to this report |
| --- | --- | --- |
| `apps/lint-aggregator/` + OpenSpec change `add-lint-aggregator` (issue #2) | Python CLI that runs ESLint, PMD, Checkstyle and lizard, normalises them into one deterministic `findings.json` (fingerprints from line content), ranks files and modules, and writes Markdown and HTML reports; baseline vs repo ruleset labelled per finding | It is the "findings" half of stage 5. The repo-rules tool above fits as one more source in the same schema. Its modules come from the directory tree; the declared modules used here (first package below the base package) would make its module ranking match the map |
| Research `2026-11-27-artemis-static-analysis/` (4 reports) | Audit of what Artemis already runs, about 30 cross-language tools, 20 tools run hands-on, specialist linters | Gives the rule inventory above. Agrees with this report on the hotspots: lizard finds Hyperion's `StagedGenerationRunner::runStages` at CCN 152 |
| Reference candidates note | Recommends **Keycloak** (Java + TS, about 1.03M LOC) and **Zulip** (Python + TS, about 615k LOC); rejects ThingsBoard because its licence is now BSL | Supersedes this report's ThingsBoard recommendation in section 7. Keycloak is a same-stack twin; Zulip adds a Python backend, which needs a second parser and a second way to define modules |
| Issue #6 (open) | A quality map: the depgraph viewer (spike on branch `t3/cloc-dependency-graph-orchestration`) gets a findings layer from `findings.json`, with heat, blast radius, rule spread and "bad dependencies" | Its "bad dependencies" criterion is what the module map's violation edges show. The boundary violations and declared modules computed here can feed that layer directly |

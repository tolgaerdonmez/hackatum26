# 7. Candidate repositories

> **Correction (2026-11-28):** ThingsBoard's `LICENSE` is now the Business Source License (checked in the clone), so it is not FOSS. The team's note on main (`hackathon/research/2026-11-27-reference-repository-candidates.md`) recommends Keycloak (Java + TS) and Zulip (Python + TS) instead; see "New on main and how it connects". The ThingsBoard rows below stay for the record.

**How the numbers were gathered (2026-11-27):**
- Repo facts and languages come from the GitHub API.
- LOC was measured with scc where marked. Otherwise it is estimated from language bytes, calibrated on Artemis at about 50 bytes per line.
- Commits are counts on the default branch: calendar 2025, then the 12 months before and after 2025-03-01.
- AI counts come from GitHub commit search, which covers the default branch only and gives approximate counts.

| # | Repo | Created | Languages | LOC | Commits 2025 / pre / post | AI markers (Claude / Copilot / Cursor) | Why vs Artemis | Size risk |
|---|---|---|---|---|---|---|---|---|
| 1 | [thingsboard/thingsboard](https://github.com/thingsboard/thingsboard) | 2016-12 | Java, TS (Angular `ui-ngx`) | **scc:** Java 646k code, TS 341k code | 4,494 / 4,702 / 4,306 | 78 / 0 / 0 | **Closest twin:** Spring Boot + Angular multi-module Maven monolith. Like-for-like comparison with Artemis | Low (exclude about 448k lines of widget JSON/SVG) |
| 2 | [keycloak/keycloak](https://github.com/keycloak/keycloak) | 2013-07 | Java (Quarkus), TS (React admin UI) | **scc:** Java 890k code, TS 129k lines | 2,744 / 3,355 / 2,704 | 22 / 162 / 3; 16 Copilot-agent PRs | Java, but not Spring; has `CLAUDE.md`, `AGENTS.md`, `skills/` | Low to medium (big testsuite) |
| 3 | [microsoft/vscode](https://github.com/microsoft/vscode) | 2015-09 | TS | about 5M lines (est.) | 16,684 / 11,311 / **19,984** | 79 / 11,322 / 8; **2,226 PRs by `copilot-swe-agent`** | Cleanest *attributable* AI signal (bot-authored PRs); known layered architecture (`base/platform/editor/workbench`) for drift | **High**, so scope to `src/vs`; Copilot trailer default changed in 2026 ([The Register](https://theregister.com/software/2026/05/04/microsoft-fixes-vs-code-after-copilot-credited-human-code/5223936)) |
| 4 | [n8n-io/n8n](https://github.com/n8n-io/n8n) | 2019-06 | TS (Vue + Node) | about 3.6M lines (est., incl. node definitions and fixtures) | 4,332 / 2,932 / **4,860** | **3,955** / 12 / 440 | All-TS pnpm monorepo with clear package modules; strong post-March-2025 AI growth | Medium (treat `packages/nodes-base` as one module) |
| 5 | [PostHog/posthog](https://github.com/PostHog/posthog) | 2020-01 | Python (Django), TS (React), Rust | about 10M lines (est., incl. generated) | 12,231 / 6,162 / **14,375** | **6,589** / 174 / 188 | Heaviest Claude-assisted repo found | **Very high** (9.9 GB repo); subset only |
| 6 | [grafana/grafana](https://github.com/grafana/grafana) | 2013-12 | Go, TS (React) | about 2.3M lines (est.) | 8,653 / 8,253 / 8,977 | 1,261 / 52 / 350 | Go + TS full-stack with plugin architecture; mixed AI tools | Medium to high; Go needs another grammar |

Alternates checked:
- apache/superset (Python + TS, about 1.5M est.).
- mattermost (TS + Go, Cursor-heavy).
- metabase (Clojure, weak tooling).

Rejected: dolphinscheduler, openmrs-core and ofbiz (under the size floor or low activity), kibana (too large), and typescript-go (archived).

**Recommendation:**
- **ThingsBoard** is the like-for-like architecture twin. The same Java+TS extractor works unchanged.
- **n8n** is a manageable, heavily AI-assisted contrast after March 2025, and needs only the TS extractor.
- **vscode `src/vs`** is the alternative if the team wants the strongest attributable AI signal.

Artemis itself shows 84 Claude co-authored commits and 7 Copilot commits per GitHub search. My own trailer regex over the full history found 93 marked commits since 2026Q1, which agrees.

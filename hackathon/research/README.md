# Research

Findings on candidate repositories, analysis methods, tools and visualization. Dated findings use `YYYY-MM-DD-<slug>.md`. Research recommendations are not architecture decisions; agreed decisions belong in [ADRs](../../docs/architecture/decisions/README.md).

## Current pages

- [Reference repository candidates](2026-11-27-reference-repository-candidates.md): Keycloak and Zulip proposed as the two repositories of our choice, with LOC measurements and alternatives (2026-11-27)
- [Linters and static analysis for Artemis (2026-11-27)](2026-11-27-artemis-static-analysis/README.md): four-part study of the static analysis that ls1intum/Artemis runs today, cross-language tools, hands-on runs of 20 tools and single-language specialist linters, with a summary and recommended rollout.
- [Architecture analyzers for the CHECK24 challenge (2026-11-27)](2026-11-27-architecture-analysis/README.md): multi-section research report on architecture recovery, parsing, smells and metrics, hotspots, drift, interactive visualization, candidate repositories, recommended design, Layer 1 and repository-specific rules, and hands-on runs of 11 Java tools on ls1intum/Artemis.
- [Metrics study: which signals find real architecture problems (2026-11-28)](2026-11-28-metrics-study.md): which deterministic metrics point at the golden problems of Artemis (size, outgoing coupling and layer do; fan-in does not), the four combined signals built from that, and an A/B of the arch-agent reviewer with and without a dossier of candidates.
- [Arch-agent findings on Artemis and three review rounds (2026-11-28)](2026-11-28-arch-agent-artemis-findings.md): what apps/arch-agent found in Artemis (fix-first list, rule-check summary), golden-set recall and run-to-run stability, and the three Fable review rounds that changed its ranking and report.

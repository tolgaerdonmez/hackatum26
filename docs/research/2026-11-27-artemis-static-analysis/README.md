# Linters and static analysis for Artemis: summary and recommendations

*Research date: 2026-11-27. Subject: [ls1intum/Artemis](https://github.com/ls1intum/Artemis), `develop` at `d8fc4519`. Focus: cross-language tools that can analyse the whole repository.*

This is the entry point to a four-part study. Each part is a separate report:

| # | Report | Method |
|---|---|---|
| 01 | [What Artemis runs today](01-artemis-current-state.md) | Read-only audit of the clone (configs, workflows, scripts), with file:line citations |
| 02 | [Cross-language tools and platforms](02-cross-language-tools.md) | Desk research on about 30 tools, 62 cited sources, comparison matrix, ranked shortlist |
| 03 | [Hands-on results](03-hands-on-results.md) | 20 free tools run against the repository; real runtimes, finding counts and triaged samples |
| 04 | [Single-language specialist linters](04-specialist-linters.md) | Desk research on per-language tools that complement a cross-language platform; 30-row priority table |

Where the reports disagree, this summary follows the evidence in the repository. One correction applies to report 02: it counts Codacy as active coverage, but Codacy is **disabled** (`documentation/docs/developer/code-quality-analysis.mdx:25`, `.github/workflows/README.md:632`). Everything configured only in `.codacy.yaml` no longer runs.

---

## 1. Key findings

1. **Artemis is already heavily tooled.** The single required check `all-required-ci-passed` (`.github/workflows/ci.yml`) gates on Spotless, Checkstyle, about 171 ArchUnit tests, strict `tsc`, type-aware ESLint with 19 in-house rules, Prettier, knip, Jacoco floors, many in-house ratchets, and the SonarQube Cloud new-code quality gate. CodeQL (Java and JS/TS) runs advisory. A separate security workflow runs Semgrep CE (5 in-house rules), gitleaks, OSV-Scanner and Trivy config, all advisory and visible only as artifacts.
2. **The gaps are about scope, not missing platforms.** The application is Java 25 plus Angular (TS, HTML, SCSS), and that is well covered. The weakly covered parts are infra and tooling files: about 50 GitHub Actions workflows, Dockerfiles and 50 Compose files, Helm/K8s, shell, Python and JS tooling scripts, Groovy, OpenAPI, Liquibase and MDX docs.
3. **The many other languages in the repo are exercise templates.** All Swift, Kotlin, Rust, Go, Dart, C# and similar files (about 5k lines) are starter code under `src/main/resources/templates/`. They contain `${…}` placeholders that break parsers (23 ruff syntax errors, Semgrep parse errors in the hands-on run). They should be excluded from repo-wide linting, or checked by building them, not linted in place.
4. **Disabling Codacy left dead configuration.** The 156-rule `config/pmd/ruleset.xml` now runs nowhere, and 17 of its rule references no longer exist in PMD 7. The same applies to Codacy's Bandit, Pylint, ShellCheck, CodeNarc, Checkov and Stylelint engines. `.bestpractices.json` still cites Codacy as security scanning.
5. **The documentation overstates enforcement.** Modernizer never runs in CI. Stylelint runs in CI only for `packages/tum-aet-ui`, not for the 424 application CSS files. OSV-Scanner checks only `pnpm-lock.yaml`. actionlint runs with its built-in ShellCheck disabled (`-shellcheck=`).
6. **No tool sees the Java dependencies.** There is no Gradle lockfile or `verification-metadata.xml`, so OSV-Scanner and Trivy see only npm and pip. Server SCA is spread across Dependabot, Mend, an OWASP plugin that no workflow runs, and Scorecard. None of them gates PRs.
7. **Nullness annotations are not checked.** About 940 Java files use JSpecify `@Nullable`, but no Error Prone or NullAway runs.
8. **A broad exclusion also hides production code.** The `templates/**` exclusion meant for exercise code also removes the production mail templates and the Iris/Hyperion prompt templates from every tool.

## 2. What the hands-on runs showed

All runs used a `git archive` copy of HEAD on a 12-core, 15 GB machine. Details are in [report 03](03-hands-on-results.md); its raw outputs were kept on the research machine and are not committed to this repository.

| Tool | Time | Result | Verdict |
|---|---|---|---|
| zizmor 1.33.1 (Actions security) | 0.45 s | 124 findings; 1 real permission-scoping issue (`append_feature_proposal.yml`), mostly low-confidence noise | **Add**, with a config that silences the noisy audits |
| ShellCheck 0.11.0, all 65 scripts | 5.2 s | 112 findings; 51 in the shipped admin CLI `deployment/artemis-server-cli` (unquoted `$@`) | **Add**; CI checks about 15 files today |
| ruff 0.17.6 | 0.05 s | 56 findings with the classic rule set, incl. a real `is '…'` literal comparison | **Add**; Python has no blocking lint today |
| kube-linter 0.8.3 on the rendered Helm chart | 0.03 s | 18 hardening gaps (root init containers, no resource requests) | **Add** (low cost) |
| Semgrep CE 1.187, 7 public rulesets | 4–4.5 min, 1.7 GB | 253 findings, 65 % in tests, about 0 clear true positives in production | **Public rulesets add little**; keep the custom-rule job |
| Opengrep 2.1.0, same rules | 3 min 12 s, 0.97 GB | 222 of 224 unique findings identical to Semgrep | Drop-in replacement, faster and lighter |
| ast-grep 0.51.3, 10 custom rules | 2.1 s | Precise rules; the Java convention rules found 0 hits because existing gates already enforce them | Good engine for custom cross-language rules and codemods |
| jscpd / PMD CPD | 4–79 s | 9.7 % duplication with defaults vs 1.7 % with 100 tokens / 10 lines; PMD CPD finds 27 clones in production Java | Settings matter; Sonar's duplication gate already covers this |
| lizard 1.26.1 | 9.4 s | 13 of the top 20 production complexity hotspots are in Hyperion; worst is `StagedGenerationRunner::runStages` (CCN 152) | Useful for one-off refactoring planning |
| Trivy fs / osv-scanner | 16 s / 59 s | Trivy: 0 vulnerabilities in about 2,600 npm/pip packages. OSV: 3, all in a Rust template `Cargo.lock` | Already in CI; neither sees Java |
| gitleaks 8.30.1 | 4.7 s | 4 placeholder or dev secrets; one placeholder JWT secret in `deployment/docker/artemis/config/prod.env` that operators could deploy unchanged | Already in CI |
| MegaLinter 10.2.0 `ci_light` | 5 min 18 s, 3.27 GB image | About 23k mostly-style findings; 6 linters failed offline | Heavy; only worthwhile with a curated config |

Not run: Qodana JVM Community (importing the project would run Gradle on the untrusted clone), Semgrep Pro rules (need an account), and the repo's own ESLint, Checkstyle and PMD (need `pnpm install` or Gradle).

## 3. Cross-language tools: verdicts

| Tool | Verdict for Artemis | Why |
|---|---|---|
| **CodeQL** (in use) | **Widen**: add `actions` (and optionally `python`); test `build-mode: none` for Java | Free on public repos; traces untrusted event data into workflow `run:` steps, deeper than actionlint or Sonar |
| **SonarQube Cloud** (in use, required gate) | **Widen** `sonar.sources` to `.github/`, `deployment/`, Dockerfiles and shell | Its free OSS plan already includes Docker, K8s/Helm, Actions, shell, YAML and JSON rules; puts infra under the existing gate |
| **Semgrep CE → Opengrep 2.x** (in use) | **Switch engine, upload SARIF** to GitHub code scanning | Same rules, free cross-file taint since v2.0.0 (13 Nov 2026), faster. Value is the custom-rule engine, not the public rulesets. v2 is weeks old: pin it and run both in parallel first |
| **zizmor** | **Add** | Dedicated Actions security auditor; about 10 workflows use `pull_request_target`/`workflow_run` and some target self-hosted deploy runners |
| **ast-grep** | **Add** for convention rules and codemods | 2 s over the whole repo, testable YAML rules, SARIF. Overlaps Opengrep: pick one as the CI rule engine. Doesn't understand Angular template syntax |
| **OpenRewrite** | Use on demand for migrations | Spring Boot, Java, Gradle and YAML migrations; not a CI gate |
| **MegaLinter** | Optional, curated, changed files only, advisory | Covers the long tail (yamllint, spelling, Groovy, Helm). Disable everything that duplicates existing tools; for 3–5 linters, call them directly instead |
| **CodeScene Community** | Optional | Free for OSS; history-based hotspot analysis is the one signal Artemis lacks entirely |
| Qodana | Keep Sonar; at most a one-off Qodana JVM Community trial | Spring, TS and taint inspections need paid tiers; duplicates the Sonar gate |
| Semgrep Pro, Snyk Code, DeepSource, Coverity, Checkmarx/Fortify/Veracode | Don't add | Overlap with Sonar + CodeQL; free tiers don't fit; lagging TS support (Snyk documents TS ≤ 4.2, DeepSource ≤ 6.0; Coverity has no TS) |
| Super-Linter | Don't add | No SARIF output; MegaLinter is the better aggregator |
| Biome / Oxlint | Watch, re-evaluate in 2027 | Neither lints Angular templates or can host Artemis' custom ESLint rules |
| Trunk Code Quality, Comby, code-maat, Amazon CodeGuru | Don't add | Unclear status, dormant, or closed to new repos |
| Another AI reviewer | Don't add | CodeRabbit is already free for public repos. Note: `.coderabbit.yaml:93-95` filters out all `*.yml`, `*.yaml` and `*.xml`, so its own linters never see workflows, Helm, Compose or Liquibase |

## 4. Specialist tools worth adding alongside

From report 04 (30-row table there). Compiler-integrated tools and type-aware ESLint can't run correctly under an aggregator, so they stay in Gradle and pnpm.

- **High:** NullAway (JSpecify mode) + Error Prone, enabled one module at a time; migrate the PMD ruleset to PMD 7.30 and run it in Gradle, or delete it; more type-aware typescript-eslint rules; `dependency-review-action` on PRs.
- **Medium:** eslint-plugin-rxjs-x (about 1,760 `.subscribe()` calls); Stylelint for application CSS in CI; dependency-cruiser for client module boundaries; Grype on the existing CycloneDX SBOM or Gradle dependency locking; hadolint; Spectral with OWASP rules on the OpenAPI spec; Squawk on SQL generated from new Liquibase changesets; axe-core in Playwright; i18n unused-key detection; typos.
- **Don't:** switch to google-java-format 2.0 (large reformat), ts-prune (unmaintained), CodeNarc, poutine (overlaps zizmor), a third IaC scanner.
- **Watch:** TypeScript 7. typescript-eslint and rxjs-x support only TS < 6.1; Artemis is on 6.0.3.

## 5. Recommended rollout

**Principles.** Keep SonarQube Cloud as the single quality gate. Send every security tool's SARIF to GitHub code scanning, one category per tool. Run style linters on changed files only. Start every new check as advisory, triage the backlog, then make it required.

**Phase 1: quick wins (about 1–2 days, all free).**
1. Add `actions` to CodeQL languages.
2. Widen `sonar.sources` to infra and config paths.
3. Add zizmor with SARIF upload; re-enable actionlint's ShellCheck with ignores for legacy workflows.
4. Run ShellCheck on all non-template scripts; add ruff for `supporting_scripts/` and `.github/` Python.
5. Run Stylelint for application CSS in CI; lint the tooling `.mjs`/`.cjs` files with ESLint.
6. Upload SARIF from the existing Trivy, OSV and Semgrep jobs; add `dependency-review-action`.
7. Clean up dead config: decide on `.codacy.yaml` and the PMD ruleset, fix `.bestpractices.json` and the docs, and narrow the `templates/**` exclusion so mail and prompt templates are scanned.

**Phase 2: depth (weeks).**
1. Switch the custom-rule job from Semgrep CE to Opengrep after a parallel run.
2. Start the NullAway + Error Prone ratchet, one module per PR.
3. Add the typescript-eslint and rxjs-x rule ratchets; add hadolint and kube-linter.
4. Give OSV/Trivy visibility into Java dependencies (Gradle locking or SBOM scanning with Grype).

**Phase 3: optional.**
1. A curated MegaLinter or prek job for YAML, spelling, Groovy and Helm.
2. CodeScene Community for hotspot analysis; ast-grep for codemods.
3. Exercise templates: extend the nightly offline build to run each template's bundled linter (SwiftLint, detekt, clippy and so on) instead of linting them in place.

## 6. Open questions

- Pricing and OSS licence terms for Qodana; whether Copilot Autofix and GitHub Code Quality stay free on public repos; whether Sonar's OSS plan includes AI CodeFix.
- Infer's Java 25 support; Joern's maturity per language; whether the Qlty CLI emits SARIF.
- SARIF support for several specialist tools (only Biome, Oxlint, zizmor and poutine were checked).
- Opengrep 2.x cross-file taint is weeks old; its precision on Artemis has not been measured.

Each report lists its own unverified items: report 02 §7 and report 04 §12.

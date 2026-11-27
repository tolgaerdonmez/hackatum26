# 02 — Cross-language / polyglot static-analysis tools for Artemis

*Desk research, 2026-11-27. Scope: tools and platforms that analyse many languages or file types, assessed against the Artemis repository (`ls1intum/Artemis`, `develop` as of 2026-11-27). Single-language specialist linters and hands-on runs are covered by other reports.*

---

## 0. TL;DR

1. **Artemis already has strong cross-language coverage.** SonarQube Cloud, Codacy (which wraps Opengrep, PMD, ESLint, Bandit, Checkov, Trivy, CodeNarc, ShellCheck, Pylint, Lizard, jscpd/CPD), CodeQL, a Semgrep CE job with custom rules, Trivy config, OSV-Scanner, gitleaks, actionlint and ShellCheck. The useful additions are mostly about **widening the scope of tools already in place** and **adding cheap deterministic tools for the long tail**. Another big platform adds little.
2. **The polyglot tail is mostly exercise-template code.** All Swift (42), Kotlin (14), Rust (19) and Go (14) files, plus most Python (46 of ~120) and Groovy (23 of 24), sit under `src/main/resources/templates/**`, which Sonar, Codacy and CodeQL deliberately exclude. The application itself is Java + TS/HTML/SCSS. The real cross-language gap is **infra/config files**: GitHub Actions, Dockerfiles, Helm/K8s, shell, Jenkins Groovy, Liquibase XML, i18n JSON. A second gap is a deliberate decision on whether templates should get *any* linting.
3. **Ranked additions (details in §6):**
   1. **Widen the existing CodeQL setup** to `actions` and `python`, and consider `build-mode: none` for Java. It's free on public repos and gives dataflow analysis of workflow injection, which neither Sonar nor Codacy matches in depth.
   2. **Widen SonarQube Cloud's `sonar.sources`** beyond the four application roots to cover `.github/`, `deployment/`, Dockerfiles and shell. Sonar already supports Docker, Kubernetes/Helm, GitHub Actions, Shell, YAML and JSON at no extra cost.
   3. **Move the custom-rule Semgrep CE job to Opengrep 2.x.** Same rule syntax, LGPL engine. Since v2.0.0 (13 Nov 2026) it does *inter-file* taint for free, which Semgrep CE does not. Codacy already runs Opengrep internally.
   4. **Add zizmor**, either standalone or via MegaLinter, for GitHub Actions security, with SARIF output to code scanning. Plus **hadolint** if Sonar's Docker rules prove thin.
   5. **ast-grep** as a fast, syntax-aware rule engine for repo conventions (AGENTS.md non-negotiables) across TS, Java, YAML and shell, and for codemods. **OpenRewrite** for Java/Spring/YAML/Gradle migrations, not linting.
   6. Optional: **MegaLinter, or a curated prek/lefthook set**, for long-tail formatting and linting (YAML, Markdown/MDX spelling, Helm, Groovy), restricted to changed files with SARIF output.
4. **Don't add:** a second commercial SAST platform (Snyk Code, DeepSource, Qodana Ultimate, Coverity, Checkmarx/Fortify/Veracode). They overlap heavily with Sonar + CodeQL + Codacy, multiply triage queues, and several have free tiers that don't fit a ~hundreds-of-contributors OSS project; Semgrep's free AppSec Platform caps out at 10 contributors. **Qodana Community for JVM** is the only one worth a one-off experiment, for IntelliJ-grade Java/Spring inspections. **Trunk Code Quality** looks deprioritised by its vendor. **Comby** and **code-maat** are effectively unmaintained.

---

## 1. Artemis context relevant to cross-language tooling

Verified in the local clone (read-only):

| Area | Current state (from repo) |
|---|---|
| CodeQL | `.github/workflows/ci-codeql.yml` analyses **only `javascript, java`** with a traced `./gradlew compileJava` build, codeql-action v4.39.3. `paths-ignore` drops specs, tests and generated OpenAPI. No `actions`, `python` or other languages. |
| SonarQube Cloud | `gradle/sonar.gradle`: `sonar.sources` = `src/main/java, src/main/resources, src/main/webapp, packages/tum-aet-ui/src`. Excludes templates, tests, stories, `supporting_scripts`. Required PR gate, README badges. JaCoCo + Vitest LCOV coverage imported. |
| Codacy | `.codacy.yaml` enables `opengrep`, `bandit`, `checkov`, `trivy`, `codenarc`, `shellcheck`, `pylintpython3` (plus ESLint, Stylelint, PMD per comments). Excludes the same floor as Sonar. Has no `include_paths`, so it also grades workflows, scripts and so on. |
| Semgrep | `.github/workflows/security-scans.yml` runs **Semgrep CE 1.185.0** with custom rules `supporting_scripts/security/semgrep/artemis-security.yml` (tested via `semgrep --test`) over `src/main/java` and `src/main/webapp/app`. PRs report only new findings via a baseline. SARIF goes out as an **artifact**, not to code scanning. |
| Other scanners | gitleaks (PR commits + weekly full history), OSV-Scanner v2.7.1 (pnpm lock + server SBOM), Trivy config (Dockerfiles + K8s manifests, artifact only), ZAP-like API scans nightly, OpenSSF Scorecard. |
| Workflow/script linting | `ci-workflows.yml`: **actionlint** (with integrated shellcheck *disabled*), strict **ShellCheck** on an explicit list of scripts, bats tests. `ci-helm.yml` lints Helm. |
| Git hooks | Husky + lint-staged: Prettier (json/js/ts/css/html), `eslint --fix` (ts/html), and a Java linting script (Spotless/Checkstyle). |
| SARIF test data | `src/test/resources/test-data/static-code-analysis/reports/*.sarif` (clang-tidy, clippy, detekt, ruff, rubocop, golangci-lint…). Artemis itself *consumes* SARIF for student static code analysis, so the team already knows the format. |

File-type distribution (`git ls-files`, by extension): java 6504, ts 4873, html 1026, json 664, css 480, mdx 225, xml 218, yml/yaml 266, mjs 140, py 119, sh 59, swift 42, gradle 27, groovy 24, rs 19, kt 14, go 14, dart 14. Templates also include C, C++, C#, Haskell, OCaml, Assembler, VHDL, MATLAB, R, Ruby, Dart, JavaScript and TypeScript (`src/main/resources/templates/`).

**Implication:** for application code, the relevant languages are **Java 25 (Spring Boot 4.2), TypeScript (Angular 22 with control-flow templates `@if`/`@for`/`@switch`), HTML, CSS/SCSS**. Everything else is either infrastructure-as-code/CI (YAML, Dockerfile, Helm, shell, Groovy, XML) or exercise templates.

---

## 2. Evaluation criteria

- **Languages relevant to Artemis**: Java 25, TS + Angular templates, HTML/SCSS, then YAML/Actions/Dockerfile/Helm/shell, then Python/Kotlin/Swift/Groovy (mostly templates).
- **Analysis depth**: syntactic/pattern → intra-procedural dataflow → inter-procedural/cross-file taint.
- **Custom rules**: how cheaply Artemis can encode its own conventions (AGENTS.md non-negotiables).
- **Cost for an OSS university project** with many contributors.
- **CI/GitHub integration and SARIF.**
- **Scale**: ~11k source files, ~925k LOC (figure quoted in `gradle/sonar.gradle`).
- **False-positive reputation** and **maintenance status** (checked via GitHub API on 2026-11-27).

---

## 3. Tool profiles

### 3.1 Multi-language SAST / quality platforms

#### SonarQube (Cloud / Server / Community Build / for IDE)
- **What:** Sonar's analyzers (SonarJava, SonarJS, SonarText, IaC, etc.) in hosted (Cloud), self-managed (Server Developer/Enterprise/DC), free self-hosted (**Community Build**, latest `26.11.0` released 2026-11-04 [gh]) and IDE (SonarQube for IDE, formerly SonarLint) forms.
- **Languages:** SonarQube Cloud without Enterprise covers Java, Kotlin, Groovy, JS, TS, HTML, CSS, Python, Go, Rust, Swift, C/C++, C#, Dart, Ruby, PHP, Scala, **Docker, Kubernetes/Helm, GitHub Actions, Shell, YAML, JSON, XML**, Terraform, Ansible, Secrets and more [S1]. **Java: LTS 8, 11, 17, 21, 25 and everything in between are fully supported** [S2]. TypeScript "up to TypeScript 7". Angular is listed as a supported framework, but the docs don't say whether Angular template *syntax* is understood. HTML templates are analysed by the generic HTML/Web rules: Artemis' own suppressions (`Web:MouseEventWithoutKeyboardEquivalentCheck`, `Web:S5256`) show the HTML analyzer already runs on Angular templates [S3].
- **Depth:** Java symbolic execution (path-sensitive dataflow; inter-procedural only for non-overridable methods in the same file) [S2]. **Injection/taint rules** (e.g. S3649 SQL injection) for Java, Kotlin, JS/TS, Python, Go, C#, PHP, VB.NET, **only in Cloud/Server** [S4]. Commercial "Advanced Security" (deeper SAST into dependencies, SCA) is a separate subscription [S5].
- **Custom rules:** Java custom-rule plugins only on Server (Cloud doesn't allow plugins). External issues can be imported (ESLint JSON, SARIF, generic format).
- **Cost:** Free "SonarQube for OSS" plan for public, OSI-licensed repos ("Free forever") [S6]. For public projects there's no LOC limit; the OSS plan includes branch and PR analysis [S5]. AI CodeFix is a Team-plan feature; whether OSS gets it is unclear [S5, unverified].
- **CI/SARIF:** Gradle plugin / scanner. PR decoration and quality gate as a GitHub check. Doesn't natively publish to GitHub code scanning, but SonarQube for IDE connected mode syncs rules.
- **Baselining:** "Clean as You Code": the built-in quality gate applies to *new code* only. New-code definition is previous version, number of days (max 90), specific version or specific date [S7]. On PRs the gate is diff-based.
- **Scale/FP:** Built for monorepos of this size; Artemis already runs it. FP rate is generally considered low to moderate. Web/accessibility rules are noisy on Angular templates, as the repo's suppressions show.
- **Assessment for Artemis:** In place. **Low-hanging fruit:** `sonar.sources` excludes `.github/`, `deployment/`, `docker/`, shell scripts and Jenkins Groovy, so Sonar's Docker/K8s/Actions/Shell analyzers currently see nothing. Adding those roots (and keeping templates excluded) gives free IaC/CI coverage in the existing gate. Watch that the Codacy/Sonar "same scope" contract in `sonar.gradle` is kept consistent.

#### CodeQL / GitHub Advanced Security (code scanning, Copilot Autofix, Code Quality)
- **What:** Semantic code analysis. Code is extracted into a relational database and queried with QL. CLI latest **v2.27.6 (2026-11-24)** [gh].
- **Languages (current matrix):** **Java 7–26**, Kotlin 1.8–2.4.x, **TypeScript 2.6–7.0**, JS, Python 2.7/3.5–3.14, Swift 5.4–6.3 (macOS runner), Rust editions 2021/2024, Go, C/C++, C#, Ruby, **GitHub Actions** (workflow + `action.yml`). Framework list includes **Angular (modern) and AngularJS** under HTML frameworks [S8]. No Dockerfile/Helm/shell.
- **Depth:** The deepest free option: inter-procedural, cross-file taint tracking with framework models (Spring etc.); security-extended and quality suites.
- **Build modes:** Java supports `build-mode: none` (no build; slightly less accurate with unresolvable dependencies or generated code). Kotlin requires a build; with `none` Kotlin files are skipped [S9]. Artemis uses a traced build with `--no-build-cache`. Switching to `none` would cut CI time and remove the "build cache empties the DB" caveat, at some precision cost (worth measuring).
- **Custom rules:** QL queries/packs. Powerful, but a steep learning curve.
- **Cost:** Code scanning is free for public repositories (GitHub docs; long-standing policy, not re-fetched). Private repos need GitHub Code Security/GHAS [S10]. **Copilot Autofix** "does not require a GitHub Copilot subscription" and is enabled for repos using CodeQL; it covers Java/Kotlin, JS/TS, Python, Swift, Go, Ruby, Rust, C#, C/C++ [S11]. *Unverified:* whether Autofix stays free on public repos under 2026 "AI credits" billing.
- **GitHub Code Quality** (newer product): CodeQL quality queries (Java, JS/TS, Python, Go, C#, Ruby) on PRs plus AI findings on the default branch. Billed per active committer + AI credits; the docs don't mention public-repo pricing [S12]. Treat it as a paid add-on until confirmed.
- **SARIF:** Native. Code scanning also ingests third-party SARIF (`upload-sarif`, unique `category` per tool) with limits of **10 MB gzipped per file, 20 runs per file, 25k results per run (only top 5k shown), 1M alerts**. Dedup relies on stable `ruleId`, paths and `partialFingerprints.primaryLocationLineHash` [S13, S14].
- **Assessment:** In place for Java + JS/TS. **Incremental value: add `actions`** (49 workflows; workflow-injection / untrusted-checkout / excessive-permissions queries) **and `python`** (supporting scripts, if the scope rules allow it). Both are extraction-only (no build), so cheap. Swift/Kotlin/Rust/Go are only in templates and can be ignored.

#### Semgrep (CE / AppSec Platform "Code") and the Opengrep fork
- **What:** Pattern-based, multi-language SAST where rules look like code. Engine is LGPL-2.1. Latest Semgrep **v1.187.0 (2026-11-24)**; Artemis pins 1.185.0 [gh].
- **Languages (Semgrep Code):** GA with cross-file dataflow for Java, Kotlin, TypeScript, Python, Go. GA cross-function for Swift, Rust, Terraform. GA for JSON and generic. **HTML, Dockerfile, YAML and Bash are "experimental"**. No Groovy [S15].
- **CE vs Pro:** CE = single-file analysis, taint only within one function. Pro = cross-file, cross-function taint plus Pro rules [S16]. Since **13 Dec 2024**, Semgrep-maintained rules use the **Semgrep Rules License v1.0** (internal, non-competing, non-SaaS use only), some output fields and experimental features moved to the commercial engine, and "Semgrep OSS" was renamed Community Edition [S17].
- **Cost:** Free AppSec Platform tier includes Pro engine and cross-file taint but caps at **10 contributors** and 10 private repos. Teams costs $30/contributor/month for Code. No OSS programme is listed [S18]. **For Artemis (hundreds of contributors) the hosted Pro tier isn't free.**
- **Opengrep:** A fork of Semgrep CE v1.100.0 by a consortium (Aikido, Amplify, Endor Labs, Kodem, Orca Security), LGPL-2.1, ~3.4k stars [S19]. **v2.0.0 (13 Nov 2026)** removed Python from the architecture and added **inter-file taint analysis**. **v2.1.0 (25 Nov 2026)** brought faster inter-file/taint scans, taint through try/catch/finally, and a `set_timeout` wall-clock deadline [S20]. It advertises cross-function and cross-file taint, field sensitivity, OCaml 5 multicore, signed binaries (Linux/macOS/Windows), and SARIF/JSON output [S19]. **Codacy has replaced Semgrep with Opengrep** as its engine [S21], and Artemis' `.codacy.yaml` already configures an `opengrep` engine.
- **Custom rules:** The strongest point. YAML rules with code-like patterns, `semgrep --test` fixtures (Artemis already does this), autofix (`fix:`), and metavariable constraints. Good for encoding AGENTS.md rules like "no `JsonNode` in production", "no `@Transactional` outside repositories", or "no `router.navigate()` in guards" across Java and TS in one rule file.
- **FP reputation:** Low for targeted custom rules. Higher for generic registry rules without taint context.
- **Assessment:** **Incremental value is mainly the custom-rule channel, which Artemis already uses.** Don't add Semgrep's registry/Pro on top of CodeQL + Sonar for generic security. **Recommendation:** switch the CI job from Semgrep CE to Opengrep 2.x. It's rule-compatible, gives inter-file taint for free, and the licence carries no rule-licence ambiguity because Artemis writes its own rules. Then upload the SARIF to code scanning (category `opengrep`) instead of just an artifact. Re-validate after switching: 2.x is three weeks old.

#### JetBrains Qodana
- **What:** IntelliJ inspections in CI (Docker linters) with a Qodana Cloud dashboard.
- **Linters/tiers:** `qodana-jvm-community` (Java, Kotlin, Groovy; free Community licence, any OSS or proprietary project) vs `qodana-jvm` (adds JS/TS; Ultimate). `qodana-js`, `qodana-python`, `qodana-go`, `qodana-rust` etc. are Ultimate/Ultimate Plus [S22, S23]. The JVM linter defaults to **JBR SDK 25** [S24]. **Taint analysis is JVM-only and needs Ultimate Plus** [S24]. Docker/Kubernetes support, code coverage and Quick-Fix are Ultimate; Spring and React framework support and CSS/Sass are Ultimate [S23].
- **Baseline:** Built-in baseline (SARIF baseline file) and quality gates in all tiers [S23].
- **Cost:** Community is free. JetBrains says there's a free licence programme for open source and education [S25], but per-contributor prices and eligibility weren't retrievable (**unverified**).
- **SARIF:** Native (Qodana output is SARIF).
- **Scale/perf:** Heavy, because it imports the Gradle project in a headless IDE (Docker needs >2 GB) [S24]. For a 6.5k-file Spring Boot project, expect long runs; untested here.
- **Assessment:** IntelliJ inspections catch things Sonar doesn't (nullability flow, Spring bean/config inspections, data-flow "constant conditions", redundant code). That needs Ultimate for Spring and TS though, and duplicates Sonar's gate role. **Worth at most a time-boxed experiment** with `qodana-jvm-community` (free), or an OSS licence application if JetBrains grants one. Not a replacement for Sonar.

#### Codacy (already in use)
- Aggregates OSS tools: Java → Checkstyle, PMD, Opengrep, SpotBugs (client-side). TS → **Oxlint, Biome**, ESLint, Opengrep. Kotlin → detekt, Opengrep, PMD. Swift → SwiftLint, Opengrep. Shell → ShellCheck, Opengrep. Dockerfile → Hadolint, Opengrep. Groovy → CodeNarc. Python → Bandit, Prospector, Pylint, Ruff, Opengrep. Duplication via PMD CPD / jscpd. Complexity via Lizard [S21]. Free for open source with the Team feature set (incl. AI Reviewer and merge gates) [S26].
- **Assessment:** Codacy already *is* Artemis' "MegaLinter in the cloud". Before adding an aggregator, check whether enabling Hadolint, Oxlint/Biome or jscpd in Codacy's UI covers the gap. The `.codacy.yaml` floor makes newly enabled engines safe.

#### DeepSource
- Analyzers (all GA): Java 8–25, Kotlin 1.0–2.1, JS (TS up to 6.0), Python ≤3.12, Go, Rust, Swift 5.1–5.9, C/C++, C#, PHP, Ruby, Scala, **Docker, Shell, SQL, Terraform** [S27]. Free for open source (unlimited public repos; 1,000 PR reviews/month); AI Review is metered [S28].
- **Assessment:** Redundant with Sonar + Codacy. TS ≤6.0 lags Artemis' toolchain (TS 7-era Angular 22), which risks parse gaps. Not recommended.

#### Snyk Code
- Java up to SE 25, Kotlin, Swift ≤6.4, **TypeScript "through 4.2"** (sic, per docs), Python ≤3.12, Go; Rust and Groovy only as Early Access on Enterprise. Inter-file analysis supported. Free plan: 100 Snyk Code tests/month, with limits applying to private repos [S29].
- **Assessment:** Overlaps CodeQL/Sonar taint. The odd TS version claim is a red flag for an Angular 22 codebase. Not recommended.

#### Qlty (successor of Code Climate)
- Rust CLI (Fair Source; BSL 1.1 → delayed OSS), "60+ linter plugins / 70+ tools, 40+ languages", `qlty check/fmt/smells/metrics` (duplication, complexity) [S30]. Latest v0.674.0 (2026-11-24) [gh]. Cloud is free for community OSS: unlimited public repos, coverage, maintainability, duplication, 1,000 analysis minutes/month [S31]. SARIF output wasn't confirmed in docs (**unverified**).
- **Assessment:** A Code-Climate-style maintainability layer plus a linter orchestrator with hold-the-line on PRs. Its value overlaps Codacy and Sonar almost entirely. As a *local orchestrator* it competes with MegaLinter/Trunk. Low priority.

#### Coverity (Coverity Scan)
- Black Duck runs it. Free for OSS. Java, C/C++, C#, JavaScript, Ruby, Python; **no TypeScript or Kotlin listed**. Build-submission quotas (>1M LOC: 7/week, 1/day). Tool versions 2024.12.1/2024.6.1 [S32].
- **Assessment:** Not a fit. Weekly batch uploads, no TS, no PR workflow. Skip.

#### Checkmarx One / OpenText Fortify / Veracode (brief)
Enterprise SAST suites with deep taint analysis and broad language lists. They're priced per developer/application with no general OSS programme (Checkmarx and Veracode run occasional OSS initiatives; **not verified for 2026**). For Artemis they duplicate CodeQL + Sonar taint at high cost and add a third triage UI. **Not recommended**, except as a donated licence for a research comparison.

#### Bearer CLI
- Security + **privacy/data-flow** scanner (OWASP Top 10, CWE Top 25, sensitive-data flow reports for DPIA/GDPR). OSS CLI: Go, Java, JS, TS, PHP, Python, Ruby. "Bearer Pro (by Cycode)" adds cross-file analysis and more languages. **Elastic License 2.0** (not OSI). v2.1.3 (2026-10-28), active [S33, gh].
- **Assessment:** The privacy-flow reports are relevant for a university LMS holding student PII (a GDPR angle). As SAST it's redundant. Possible as a one-off privacy audit, not in CI.

#### Facebook/Meta Infer
- v1.3.0 (2026-05-12): new Python and Swift frontends, experimental Rust; biabduction removed; several checkers deprecated [S34]. Java supported (Pulse, RacerD); Java support may require GPL components [S35].
- **Assessment:** Infer's Java frontend tracks javac. Java 25 / Spring Boot 4 compatibility isn't confirmed, and Infer must intercept the Gradle build. Research-grade value (null/resource/concurrency bugs via RacerD). **Not a CI candidate**; possibly interesting for a student thesis.

#### Joern (code property graphs)
- Apache-2.0, daily automated releases (v4.0.694 on 2026-11-27) [gh]. Its README names frontends for C/C++, Java, JS, Python, Kotlin and binaries [S36]. Other frontends (Go, PHP, Ruby, C#, Swift) exist per project knowledge, but **maturity wasn't verified**. Scala DSL queries, `joern-scan`.
- **Assessment:** A research tool for custom vulnerability hunting, not a CI linter. Fits TUM's research context (e.g. analysing student submissions), not repo hygiene.

#### Amazon CodeGuru Reviewer / Amazon Inspector Code Security
- **CodeGuru Reviewer:** No new repository associations since **7 Nov 2025** [S37]. Effectively sunset.
- **Inspector Code Security:** SAST + SCA + IaC for GitHub/GitLab repos with auto-fix PRs. AWS-billed, requires an AWS account [S38]. Not relevant for Artemis.

### 3.2 Linter aggregators / orchestrators

#### MegaLinter (OX Security)
- **v10.2.0 (2026-10-31)**, AGPL-3.0, active. 67 languages, 23 formats, 22 tooling formats [S39, S40]. Relevant bundled linters: checkstyle, PMD, ESLint, **Biome** (new in 10.1), Prettier, htmlhint/djlint, stylelint, **hadolint**, kubeconform, helm, kubescape, **yamllint**, ktlint, detekt, swiftlint, clippy, ShellCheck, shfmt, **actionlint, zizmor** (since 9.5), npm-groovy-lint (v19 in 10.2, default preset now reports likely mistakes only), **jscpd**, cspell/codespell, secretlint, trufflehog, semgrep, trivy, grype, **osv-scanner** [S39, S40]. v10.0 replaced `REPOSITORY_GITLEAKS` with `REPOSITORY_BETTERLEAKS` and added a default 5-minute per-linter timeout. v10.1 added SARIF to 13 more linters [S40].
- **Flavors:** `java`, `javascript`, etc. are smaller images. Custom flavors are possible.
- **Changed-files mode:** `VALIDATE_ALL_CODEBASE=false` lints only changed files. SARIF reporter + GitHub PR comments.
- **Assessment:** Good for the **long tail** (YAML, Markdown/MDX spelling, Helm, Groovy Jenkinsfiles, Dockerfiles, EditorConfig). For Artemis it must be **heavily curated**: disable every linter that duplicates ESLint/Prettier/Checkstyle/PMD/Stylelint/gitleaks/Trivy/OSV/Semgrep, or it'll produce a flood of conflicting findings. Docker images are large (multi-GB for the full image; **size not verified for v10**).

#### GitHub Super-Linter
- **v9.0.0 (2026-10-01)**, MIT, active. Includes checkstyle, google-java-format, ESLint, Biome, HTMLHint, stylelint, Hadolint, Checkov, Trivy, kubeconform, YamlLint, npm-groovy-lint, ktlint, Clippy, rustfmt, ShellCheck, shfmt, **actionlint, zizmor**, jscpd. **No Swift.** `VALIDATE_ALL_CODEBASE=false` limits to changed files, except Biome, Trivy and jscpd, which always scan everything. **No SARIF** documented; outputs are Markdown summary/PR comment and JSON. Fix mode via `FIX_<LANG>` [S41].
- **Assessment:** MegaLinter is the better choice for Artemis because of SARIF, flavors and reporters.

#### Trunk Code Quality (formerly Trunk Check)
- Hold-the-line at line level, `trunk check --all`, plugin definitions in `trunk-io/plugins` (MIT, last release v1.11.0 2026-08-01) [S42, gh]. **Trunk's pricing page no longer lists Code Quality** (only Flaky Tests, Merge Queue, Dynamic CI), and the product docs give no pricing or licensing [S43]. That suggests deprioritisation (**status not confirmed**). Not recommended for new adoption.

#### Qlty CLI
See §3.1. An orchestrator with git-aware "new issues only", Fair Source licence.

#### pre-commit / prek / lefthook
- **pre-commit** v4.7.0 (2026-10-13), MIT [gh].
- **prek:** Rust reimplementation, drop-in compatible with `.pre-commit-config.yaml`, "multiple times faster", built-in workspace/monorepo mode. Adopted by CPython, Airflow, FastAPI, Home Assistant, Ruff and others. v0.5.12 (2026-11-26), MIT [S44].
- **lefthook** v2.2.4 (2026-11-26), MIT. Go binary, parallel hooks, glob-scoped [gh].
- **Assessment:** Artemis uses Husky + lint-staged, which fits a pnpm-centric repo well. Moving to lefthook or prek only makes sense if hooks should run non-Node tools (ShellCheck, yamllint, hadolint, Gradle Spotless) without Node wrappers. **Low priority**; keep Husky unless the hook set grows polyglot.

#### reviewdog
- MIT, v0.21.3 (2026-11-07). Accepts errorformat, rdjson, diff, checkstyle XML and **SARIF**. Reporters: `github-pr-review` (with suggestions), `github-check`, annotations. Filter modes `added` (default), `diff_context`, `file`, `nofilter` [S45].
- **Assessment:** The cheapest way to make *any* long-tail linter "new-code-only" on PRs without needing GitHub code scanning. Complements SARIF upload: use reviewdog for style linters (inline suggestions) and code scanning for security tools.

### 3.3 Structural search and rewrite across languages

#### ast-grep
- MIT, v0.51.3 (2026-11-16), very active, ~16.7k stars [gh]. 28 built-in languages incl. **Java, Kotlin, Swift, TypeScript/TSX, HTML, CSS, Bash, Python, Rust, Go, YAML, JSON, HCL** [S46]. Custom tree-sitter grammars can be loaded as shared libraries; since 0.50.0 this needs `--custom-languages allow` in CI [S47]. `ast-grep scan` outputs `--format github`, `--format sarif`, `--json` [S48]. Rule tests via `ast-grep test`. No built-in baseline.
- **Depth:** Purely syntactic (no dataflow). Very fast (Rust, parallel).
- **Angular caveat:** tree-sitter-html doesn't understand Angular control flow (`@if`/`@for`) or binding semantics. Rules over templates are limited to plain HTML structure. For TS (decorators, `inject()` ordering, banned APIs) it works well.
- **Assessment:** A strong complement to ESLint and ArchUnit for **cross-language convention rules and codemods**: one rule file for TS + Java + YAML + shell, with SARIF output. CodeRabbit can also consume ast-grep rules (per CodeRabbit's config model; **specific mechanism not re-verified**) [S49]. Overlaps with Semgrep/Opengrep. Pick **one** pattern engine for CI gates: Opengrep if you want taint, ast-grep if you want speed and codemods. Using ast-grep for refactoring only is fine.

#### Comby
- Apache-2.0. **Last release 1.8.1 on 2022-06-28**, minimal activity since [gh, S50]. **Not recommended**; ast-grep supersedes it.

#### OpenRewrite
- Core is Apache-2.0, v8.119.0 (2026-11-27) [gh]. Languages: Java, Kotlin, Groovy plus HCL, JSON, Properties, Protobuf, TOML, XML, YAML. Maven/Gradle (Bazel via Moderne CLI) [S51]. The monorepo also contains `rewrite-javascript`, `rewrite-python`, `rewrite-csharp`, `rewrite-go` and `rewrite-docker` modules [gh].
- **Licensing:** Newer language modules (incl. **rewrite-javascript**) and recipe repos such as **rewrite-static-analysis and rewrite-spring use the Moderne Source Available License (MSAL)** (checked in repo LICENSE files). MSAL allows use on your own code, including by OSS projects, but not resale or SaaS [S52, gh].
- **Assessment:** The right tool for **migrations** (Spring Boot 4.x minor bumps, Jakarta, JUnit, Jackson 3 `tools.jackson` moves, Gradle plugin bumps, Liquibase/YAML property renames) and for **auto-fixing** Sonar-style issues (`rewrite-static-analysis`). It's not a linter gate. TS support is MSAL and less mature than Java. Run it on demand rather than in every PR.

#### Semgrep / Opengrep autofix
`fix:` and `fix-regex:` in rules give cross-language autofix for custom rules. Adequate for simple rewrites; use OpenRewrite for type-aware Java refactors.

#### Tree-sitter-based tooling (general)
ast-grep, Semgrep/Opengrep (partly), Biome's CST, GitHub's code navigation, Difftastic, and Codacy/CodeRabbit internals all build on tree-sitter-style parsers. Artemis doesn't need raw tree-sitter; ast-grep is the practical entry point.

### 3.4 Multi-language metrics

| Tool | What | Languages relevant to Artemis | Status |
|---|---|---|---|
| **PMD CPD** | Token-based duplicate detection; `--ignore-identifiers/--ignore-literals` (Java, C++), `--ignore-annotations` (Java, C#) | Java, JS/TS (ecmascript/typescript), Kotlin, Swift, Go, Python and more (full list on CPD languages page) | PMD 7.30.0, 2026-11-27 [gh]. Output text/xml/csv/markdown, **no SARIF** [S53] |
| **jscpd** | Token-based duplicate detection over a very wide format list (project claims 150+ incl. HTML, CSS/SCSS, YAML, Markdown; count not re-verified) | All web and infra files | v5.4.3, 2026-11-08, MIT [gh]. Used by Codacy, MegaLinter and Super-Linter [S21, S39, S41] |
| **lizard** | CCN, NLOC, params, token count; checkstyle-XML/CSV/HTML; clone and cognitive-complexity extensions | Java, TS, JS, Kotlin, Swift, Python, Rust, Go, Groovy, Svelte/Vue | v1.26.0, 2026-11-10 [S54, gh]. Codacy uses it for complexity [S21] |
| **scc** / **tokei** | Fast LOC/complexity counting | All | scc v4.1.0 (2026-09-07), tokei v15.0.0 (2026-09-06) [gh] |
| **code-maat** | Git-log mining (coupling, churn, hotspots) | language-agnostic | v1.0.4 (2023-02-20), little activity [gh] |
| **CodeScene** | Behavioural code analysis: hotspots, Code Health (1–10, 25+ factors), knowledge distribution, PR quality gates, IDE CodeHealth Monitor, CodeHealth **MCP server** | "30+ languages" | **Free Community Edition for open source**; Standard €18 / Pro €27 per author per month [S55] |

**Assessment:** Sonar and Codacy already report duplication and complexity. The only *new* signal is **git-history hotspot analysis** (churn × complexity, temporal coupling across Java ↔ TS ↔ i18n JSON), which no current tool provides. **CodeScene Community (free for OSS)** is the most interesting metrics addition for prioritising refactoring in a 925k-LOC repo with hundreds of contributors. Its MCP server also fits Artemis' heavy AI-agent workflow (AGENTS.md, skills/).

### 3.5 Biome and Oxc (multi-file-type within the web stack)

- **Biome** 2.6.9 (2026-11-24), Apache-2.0 [gh]. Formatter + linter for JS/TS/JSX, JSON/JSONC, CSS, GraphQL. v2.4 (Feb 2026) added HTML a11y rules and better Vue/Svelte/Astro. v2.5 (Jun 2026) crossed 500 rules and added GritQL plugin fixes. **v2.6 (15 Oct 2026) added Markdown, YAML and SCSS formatting + linting** and JS plugins (developer preview) [S56]. HTML must be opted into explicitly; Vue/Svelte/Astro are experimental [S57]. **Angular templates: not supported yet.** Open issues track Angular `@if/@for/@switch/@defer/@let` parsers (#11162–#11166, opened Aug 2026) and an "Angular HTML-ish support" umbrella (#9513) [gh].
- **Oxc** (oxlint v1.95.0, 2026-11-23, MIT) [gh]. 870+ built-in rules, ESLint-compatible JS plugins (alpha), **type-aware linting** via `tsgolint` (TS 7 Go) or `tsrs`, claims 50–100× faster than ESLint. Vue/Svelte/Astro: `<script>` blocks only [S58]. **oxfmt now has a native Angular template formatter** (merged Oct–Nov 2026: #28265, #29726, #29737, #29921) [gh]. Codacy already offers both Oxlint and Biome as TS engines [S21].
- **Assessment for Artemis:** These are *web-stack* consolidators, not whole-repo tools. Artemis depends on ~14 custom ESLint rules (`config/eslint/rules/*`), angular-eslint template rules and Stylelint. Neither Biome nor oxlint can host angular-eslint template rules today, so **full replacement isn't feasible yet**. A realistic option is running **oxlint alongside ESLint** (via `eslint-plugin-oxlint` to disable overlapping rules) to speed up feedback. That's a single-language-specialist decision for the other report. As cross-file-type tools they could replace Prettier for JSON/CSS/SCSS/YAML/Markdown, but Prettier already handles Angular templates, which Biome can't.

### 3.6 AI-assisted reviewers (brief)

| Tool | Static-analysis aspect | OSS terms |
|---|---|---|
| **CodeRabbit** (in use) | Runs "50+" linters/SAST tools in its sandbox (examples in docs: ESLint, Ruff, Betterleaks), configurable per tool in `.coderabbit.yaml` [S49] | Free reviews forever for public repos [S59] |
| **GitHub Copilot code review** | LLM review, not deterministic; CodeQL findings come via the separate **GitHub Code Quality** product; costs AI credits (~$0.25–$10/review by mode) [S60] | Needs Copilot Pro+ or an org Business/Enterprise policy; no free-for-OSS statement found |
| **Qodo** (Merge / PR-Agent) | LLM review | Qodo for Open Source programme on application; otherwise $30/month for 2,000 credits [S61] |
| **Greptile** | Codebase-graph LLM review | Free for qualified non-commercial OSI-licensed projects [S62] |
| **DeepSource AI Review**, **Codacy AI Reviewer**, **Sonar/Gitar**, **CodeScene PR agent** | Bundled with the platforms above | See platform rows |

**Assessment:** CodeRabbit already covers this. A second AI reviewer adds noise rather than signal. The leverage is in making CodeRabbit *consume* Artemis' deterministic rules (its ast-grep/linter configs) and pointing it at AGENTS.md.

---

## 4. Interop: SARIF, code scanning, and baselining a large legacy repo

**One inbox for security findings.** Today Semgrep and Trivy SARIF/text results are uploaded as **workflow artifacts**, which nobody sees unless they download them. Uploading SARIF to GitHub code scanning with a distinct `category` per tool (`opengrep`, `trivy-config`, `zizmor`, `hadolint`, `ast-grep`) gives:
- PR annotations limited to the diff. Code scanning shows alerts introduced by the PR.
- Alert lifecycle (dismiss with reason, auto-close when fixed) keyed on `ruleId` + path + `partialFingerprints` [S14].
- Copilot Autofix only for CodeQL alerts (third-party SARIF autofix isn't documented [S11]).
- Limits to respect: 10 MB gzipped, 20 runs per file, 25k results per run (5k shown) [S14]. **Run long-tail linters in changed-files mode** or with tight rule sets to stay well under these limits.

**New-code-only ("clean as you code") strategies, by tool:**

| Mechanism | Tools |
|---|---|
| Server-side new-code period / PR gate | SonarQube Cloud (new-code definition + quality gate on new code [S7]), Codacy (PR gate), CodeScene (PR gate) |
| Diff-aware alerting in GitHub | Code scanning (alerts introduced by PR), reviewdog `-filter-mode=added` [S45] |
| Baseline files | Semgrep/Opengrep `--baseline-commit` (Artemis already does this for PRs), Qodana SARIF baseline [S23], Trunk/Qlty hold-the-line [S42, S30], PMD/Checkstyle suppression files, detekt/SwiftLint baselines |
| Changed-files execution | MegaLinter/Super-Linter `VALIDATE_ALL_CODEBASE=false` (Super-Linter: Biome, Trivy and jscpd always scan everything [S41]), lint-staged/prek/lefthook at commit time |

**Recommended pattern for Artemis:** keep **SonarQube Cloud as the single quality gate** (it already is). Route **security SARIF into code scanning**. Use **reviewdog or MegaLinter PR comments for style-level long-tail linters**, with their findings non-blocking at first, as `security-scans.yml` already does for non-ERROR Semgrep findings. Every new tool should start as an advisory check scoped to changed files and only become required once its backlog is triaged. Keep the Sonar/Codacy scope contract (`sonar.gradle` ↔ `.codacy.yaml`) as the single source of exclusions, and reuse it for any new tool's ignore file.

---

## 5. Comparison matrix

Legend: ✅ good / GA · ◐ partial/experimental · ✗ none · — n/a. "Depth": P = pattern/syntactic, D = intra-procedural dataflow, T = inter-procedural/cross-file taint.

| Tool | Java 25 | TS + Angular tmpl | HTML/SCSS | Kotlin/Swift/Py | Shell/Docker/YAML/Actions | Depth | Custom rules | Cost for Artemis (public OSS) | SARIF / GitHub | Maintenance (2026-11) | Status in Artemis |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SonarQube Cloud | ✅ [S2] | ✅ TS7 / ◐ tmpl via HTML rules | ✅ | ✅/✅/✅ | ✅/✅/✅/✅ [S1] | D + T (Cloud) | ◐ (no plugins in Cloud) | Free OSS plan | PR gate; no native SARIF out | Active | **In use** (narrow scope) |
| CodeQL | ✅ 7–26 [S8] | ✅ TS≤7, Angular listed | ◐ | ✅/✅(macOS)/✅ | ✗/✗/✗/✅ | T | ✅ QL (steep) | Free on public repos | Native | v2.27.6 active | **In use** (Java + JS only) |
| Semgrep CE | ✅ | ✅ / ◐ HTML exp. | ◐ | ✅/✅/✅ | ◐/◐/◐/◐ | P + D (single-function) | ✅ easiest | Free (CE); Pro free ≤10 contributors [S18] | ✅ | v1.187 active | **In use** (custom rules) |
| Opengrep | ✅ | as Semgrep | ◐ | ✅/✅/✅ | ◐ | P + **T (inter-file, v2.0)** [S20] | ✅ (Semgrep syntax) | Free, LGPL | ✅ | v2.1.0 very active | Via Codacy engine |
| Qodana | ✅ JBR 25 [S24] | Ultimate only | Ultimate (CSS) | ✅(K)/✗/✅ | Ultimate (Docker/K8s) | D; T needs Ult. Plus | ✅ (inspections, FlexInspect Ult.) | Community free; OSS licence unverified | Native SARIF | Active | No |
| Codacy | via PMD/Checkstyle/Opengrep | ESLint/Oxlint/Biome | Stylelint | detekt/SwiftLint/Ruff… | ShellCheck/Hadolint/Checkov | P (+Opengrep) | via tool configs | Free OSS [S26] | PR gate | Active | **In use** |
| DeepSource | ✅ 8–25 | ◐ TS ≤6.0 | ? | ✅/◐ 5.9/✅ | ✅/✅/?/? | D | ◐ | Free OSS [S28] | ✓ | Active | No |
| Snyk Code | ✅ ≤25 | ◐ ("TS ≤4.2") | ◐ | ✅/✅/◐ | ✗ (IaC is separate product) | T | ◐ | Free 100 tests/mo (private) | ✅ | Active | No (Mend in use) |
| Qlty | via plugins | via plugins | via plugins | via plugins | via plugins | P | via plugins | Free OSS cloud [S31] | ? | Active | No |
| Coverity Scan | ✅? | ✗ TS | ✗ | ✗/✗/✅ | ✗ | T | ✗ | Free, quota-limited [S32] | ✗ | Maintained, slow cadence | No |
| Bearer CLI | ✅ | ✅ (JS/TS) | ✗ | ✗/✗/✅ | ✗ | D (privacy flows) | ✅ | Free (ELv2) | ✅ | Active | No |
| Infer | ◐ (Java 25 unverified) | ✗ | ✗ | ✗/◐/◐ | ✗ | T (Pulse, RacerD) | ✗ | Free MIT | ✗ (JSON) | Active, v1.3.0 | No |
| Joern | ✅? | ◐ JS | ✗ | ◐ | ✗ | CPG queries | ✅ Scala DSL | Free Apache | ◐ | Very active | No |
| MegaLinter | checkstyle/PMD | ESLint/Biome | htmlhint/stylelint | detekt/swiftlint/ruff… | ✅ shellcheck/hadolint/yamllint/actionlint/zizmor | P (orchestrator) | per linter | Free (AGPL) | ✅ SARIF | v10.2 active | No |
| Super-Linter | checkstyle | ESLint/Biome | htmlhint/stylelint | ktlint/✗/ruff… | ✅ (incl. zizmor) | P | per linter | Free MIT | ✗ (Markdown/JSON) | v9.0 active | No |
| Trunk Code Quality | via plugins | via plugins | via plugins | via plugins | via plugins | P | per linter | Unclear (not on pricing page) | ✓ | Unclear | No |
| reviewdog | — (adapter) | — | — | — | — | — | — | Free MIT | in: SARIF/checkstyle/rdjson | Active | No |
| prek / lefthook | — (hook runners) | — | — | — | — | — | — | Free MIT | — | Very active | Husky in use |
| ast-grep | ✅ | ✅ TS / ◐ tmpl (no Angular syntax) | ✅/✅ CSS | ✅/✅/✅ | ✅/✗/✅/✅ (YAML) | P | ✅ YAML rules + tests | Free MIT | ✅ SARIF [S48] | Very active | No |
| Comby | ◐ | ◐ | ◐ | ◐ | ◐ | P | ✅ | Free | ✗ | **Dormant (2022)** | No |
| OpenRewrite | ✅ (recipes) | ◐ (MSAL module) | ✗ | ✅ Kotlin/✗/◐ | ◐ YAML/Docker module | Type-attributed LST | ✅ recipes (Java/YAML DSL) | Free for own code (Apache/MSAL) | ✗ (patches) | Very active | No |
| PMD CPD / jscpd | ✅ | ✅ (jscpd incl. HTML) | jscpd ✅ | ✅ | jscpd ✅ | Tokens | ✗ | Free | ✗ / ◐ | Active | Inside Codacy |
| lizard / scc | ✅ | ✅ | ✗ | ✅ | ✗ | Metrics | ✗ | Free | ✗ | Active | Lizard inside Codacy |
| CodeScene | ✅ | ✅ | ? | ✅ | ? | Behavioural + Code Health | ◐ | Free Community for OSS [S55] | PR gate | Active | No |
| Biome | — | ✅ / ✗ Angular tmpl (WIP) | ◐ HTML opt-in / ✅ SCSS (2.6) | — | ✗/✗/✅ YAML (2.6)/✗ | P | ◐ GritQL + JS plugins | Free | ◐ (reporters) | Very active | No |
| Oxc (oxlint/oxfmt) | — | ✅ type-aware / fmt-only Angular tmpl | ✗ | — | ✗ | P + type-aware | ◐ JS plugins (alpha) | Free | ◐ | Very active | No |

---

## 6. Ranked shortlist for Artemis

Ranked by incremental value ÷ (cost + noise), given what's already in place.

### 1. Widen CodeQL: add `actions` (+ `python`), evaluate Java `build-mode: none`
- **Why:** 49 workflows plus composite actions are a real supply-chain surface (`pull_request_target`, untrusted checkout, script injection via `${{ github.event.* }}`). actionlint is a correctness linter, and Sonar/Checkov/Trivy rules for Actions are shallower. CodeQL's Actions pack does taint tracking from event context into `run:` [S8]. It's free on public repos, extraction-only, and posts to the existing code scanning inbox.
- **Python:** Only if `supporting_scripts/` and `.github/` Python should be scanned. The AGENTS.md policy says new tooling scripts are JS/TS, so the Python surface is shrinking. Low but non-zero value.
- **`build-mode: none` for Java:** Would decouple CodeQL from the Gradle build and the `--no-build-cache` constraint [S9]. Compare alert sets on one run before switching.
- **Effort:** A few lines in `ci-codeql.yml` (`languages: javascript, java, actions`) plus a path filter update in `ci.yml`.

### 2. Widen SonarQube Cloud to infra/config files
- **Why:** Sonar supports Docker, Kubernetes/Helm, GitHub Actions, Shell, YAML and JSON in the free OSS plan [S1], but `sonar.sources` lists only four application roots. Adding `.github`, `deployment` (minus `deployment/docker/oidc-test`), Dockerfiles and `supporting_scripts/*.sh` (if policy allows) puts IaC/CI findings under the **existing required PR gate and new-code policy** with no new tool or dashboard.
- **Caveat:** Keep the Codacy/Sonar scope contract consistent. Codacy already grades these paths, so this actually *aligns* the two scopes better.

### 3. Replace Semgrep CE with Opengrep 2.x for the custom-rule job, and upload SARIF to code scanning
- **Why:** Artemis' Semgrep usage is a *custom-rules* channel (security checklist), not the registry. Opengrep runs the same YAML rules, adds **inter-file taint** (v2.0.0) that Semgrep CE lacks [S16, S20], is LGPL with no login or telemetry, and is the engine Codacy already uses [S21]. Moving SARIF from artifact to code scanning (`category: opengrep`) makes findings visible on PRs.
- **Does Semgrep/Opengrep add value given CodeQL + Sonar?** For *generic* security rules, little. For **project-specific invariants spanning Java and TS** (AGENTS.md non-negotiables, security checklist), yes: it's far cheaper to write and test than QL or Sonar custom plugins. That's the niche to keep.
- **Risk:** v2.x is weeks old. Pin it, run both engines in parallel for a couple of weeks, and compare `--test` results and findings.

### 4. zizmor (+ hadolint) for GitHub Actions and Dockerfiles, via SARIF
- **zizmor** v1.33.1 (2026-11-22), MIT [gh]. A dedicated GitHub Actions security auditor (template injection, excessive permissions, unpinned actions, cache poisoning, credential persistence), bundled in MegaLinter ≥9.5 and Super-Linter [S40, S41]. Artemis already pins actions by SHA and uses `permissions: {}`, so zizmor would mostly guard against regressions. It complements CodeQL `actions` with config-level checks, not dataflow.
- **hadolint:** Codacy already offers it [S21]. Enabling it there may be enough. Sonar's Docker rules (rank 2) may also suffice.
- **Effort:** One job, or one Codacy toggle.

### 5. ast-grep for cross-language convention rules and codemods (and OpenRewrite for Java migrations)
- **ast-grep:** Fast, SARIF-capable, testable YAML rules across TS, Java, YAML, shell and Kotlin [S46, S48]. Good for rules that ESLint/ArchUnit can't express *across languages* (e.g. i18n key usage between TS and JSON via two rules, or forbidden Spring annotations alongside forbidden Angular APIs) and for large mechanical refactors. **Overlaps Opengrep**, so choose one CI gate engine and use the other for codemods only. Angular template syntax isn't understood.
- **OpenRewrite:** On-demand migrations (Spring Boot, Jackson 3, JUnit, Gradle, YAML properties). `rewrite-static-analysis` can auto-fix Sonar-style issues in bulk. MSAL is fine for Artemis' own code [S52].

### 6. Long-tail linting: curated MegaLinter (or prek/lefthook) in changed-files mode
- **Gaps it would cover** that nothing in Artemis covers today: YAML style (yamllint) across 266 YAML files, Markdown/MDX spelling (cspell/codespell) across 225 MDX docs (`ci-terminology.yml` partly covers terminology), Jenkins Groovy (npm-groovy-lint), EditorConfig compliance, Helm (kubeconform/kubescape) beyond `ci-helm.yml`, and the exercise templates (detekt, swiftlint, clippy, ruff, golangci-lint) *if* the team decides templates deserve hygiene.
- **Configuration:** Use the `MegaLinter` custom flavor or `ENABLE_LINTERS` allow-list, `VALIDATE_ALL_CODEBASE=false`, SARIF reporter → code scanning or reviewdog, advisory only. **Disable** everything that duplicates ESLint, Prettier, Stylelint, Checkstyle, PMD, gitleaks, Trivy, OSV and Semgrep.
- **Alternative:** If only 3–5 extra linters are wanted, call them directly (or via prek/lefthook) instead of pulling a multi-GB image.

### 7. CodeScene Community (free for OSS): hotspot / behavioural analysis
- **Why:** The only signal Artemis doesn't have at all is history-based prioritisation (churn × Code Health, change coupling between server modules and client, knowledge-loss risk with rotating student contributors). Free for OSS [S55]. The MCP server fits the AI-agent workflow. Not a gate, a planning tool.

### Considered and not recommended (or only as experiments)

| Tool | Verdict | Reason |
|---|---|---|
| Qodana | Experiment only (`qodana-jvm-community`) | IntelliJ-grade Java inspections are nice-to-have, but Spring/TS/taint need paid tiers [S23, S24]. It duplicates the Sonar gate, and running a headless IDE on 6.5k Java files is heavy. **Qodana vs Sonar: keep Sonar** (already the required gate, free OSS plan, broader language coverage) |
| Semgrep AppSec Platform (Pro) | No | Free tier capped at 10 contributors [S18]. Opengrep gives inter-file taint for free |
| Snyk Code, DeepSource, Qlty Cloud, Coverity, Checkmarx/Fortify/Veracode | No | Heavy overlap with Sonar + CodeQL + Codacy. Version lag (Snyk "TS ≤4.2", DeepSource TS ≤6.0) [S27, S29]. Coverity has no TS [S32] |
| Super-Linter | No (prefer MegaLinter) | No SARIF; some linters always scan everything [S41] |
| Trunk Code Quality | No | Product absent from pricing page, status unclear [S43] |
| Comby, code-maat | No | Dormant since 2022/2023 [gh] |
| Infer, Joern, Bearer | Research/one-off only | Not PR-workflow tools. Bearer's privacy-flow report could support a GDPR review; Joern/Infer suit thesis-style research |
| CodeGuru / Inspector | No | CodeGuru closed to new repos (Nov 2025) [S37]; Inspector needs AWS [S38] |
| Biome / Oxc as repo-wide tools | Not yet | No Angular template linting (Biome parser WIP; oxfmt formats Angular but oxlint doesn't lint templates) [gh]. Artemis relies on custom ESLint rules + angular-eslint. Revisit in 2027 |
| Another AI reviewer | No | CodeRabbit already free for public repos [S59]; adding Copilot/Qodo/Greptile multiplies noise |

---

## 7. Open questions / items I couldn't verify

- Qodana per-contributor prices and **OSS licence eligibility** (pages 404/empty).
- Whether **Copilot Autofix** remains free for public repos under the 2026 AI-credit model, and GitHub Code Quality pricing for public repos.
- Whether SonarQube Cloud's **OSS plan includes AI CodeFix**.
- Sonar's handling of Angular **control-flow syntax** in HTML templates (it does run Web rules on them, per Artemis' suppressions).
- Joern frontend maturity per language. Infer compatibility with Java 25 / Spring Boot 4.
- Qlty CLI **SARIF** support. MegaLinter v10 image sizes.
- CodeRabbit's exact tool catalogue and ast-grep custom-rule mechanism (docs list "50+ tools" without the full list).
- Trunk Code Quality's current commercial status.
- Checkmarx/Veracode/Fortify OSS programmes in 2026 (not researched in depth).

---

## 8. Sources

`[gh]` = GitHub REST API queried 2026-11-27 (`gh api repos/<owner>/<repo>/releases/latest` and repo metadata; issue searches in `biomejs/biome` and `oxc-project/oxc`; LICENSE files of `openrewrite/rewrite-static-analysis`, `openrewrite/rewrite-spring`, `openrewrite/rewrite/rewrite-javascript`).

- [S1] SonarQube Cloud languages overview — https://docs.sonarsource.com/sonarqube-cloud/advanced-setup/languages/overview/
- [S2] SonarQube Cloud Java — https://docs.sonarsource.com/sonarqube-cloud/advanced-setup/languages/java/
- [S3] SonarQube Cloud JS/TS/CSS — https://docs.sonarsource.com/sonarqube-cloud/advanced-setup/languages/javascript-typescript-css/ ; Artemis `gradle/sonar.gradle`
- [S4] Sonar security-related rules (taint languages) — https://docs.sonarsource.com/sonarqube-cloud/digging-deeper/security-related-rules/
- [S5] SonarQube Cloud subscription plans — https://docs.sonarsource.com/sonarqube-cloud/administering-sonarcloud/managing-subscription/subscription-plans.md
- [S6] Sonar plans & pricing — https://www.sonarsource.com/plans-and-pricing/
- [S7] SonarQube Cloud Clean as You Code / new code — https://docs.sonarsource.com/sonarqube-cloud/improving/clean-as-you-code/
- [S8] CodeQL supported languages and frameworks — https://codeql.github.com/docs/codeql-overview/supported-languages-and-frameworks/
- [S9] CodeQL build modes for compiled languages — https://docs.github.com/en/code-security/code-scanning/creating-an-advanced-setup-for-code-scanning/codeql-code-scanning-for-compiled-languages
- [S10] Uploading SARIF to GitHub — https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/uploading-a-sarif-file-to-github
- [S11] Copilot Autofix responsible use — https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/responsible-use-autofix-code-scanning
- [S12] GitHub Code Quality — https://docs.github.com/en/code-security/code-quality
- [S13] = [S10]
- [S14] SARIF support for code scanning (limits, fingerprints) — https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning
- [S15] Semgrep supported languages — https://docs.semgrep.dev/supported-languages
- [S16] Semgrep CE vs Pro — https://docs.semgrep.dev/semgrep-pro-vs-oss
- [S17] Semgrep "Important updates to Semgrep OSS" (13 Dec 2024) — https://semgrep.dev/blog/2024/important-updates-to-semgrep-oss/
- [S18] Semgrep pricing — https://semgrep.dev/pricing
- [S19] Opengrep repo — https://github.com/opengrep/opengrep
- [S20] Opengrep releases — https://github.com/opengrep/opengrep/releases
- [S21] Codacy supported languages and tools — https://docs.codacy.com/getting-started/supported-languages-and-tools/
- [S22] Qodana supported technologies — https://www.jetbrains.com/help/qodana/supported-technologies.html
- [S23] Qodana licences/pricing doc — https://www.jetbrains.com/help/qodana/pricing.html
- [S24] Qodana for JVM — https://www.jetbrains.com/help/qodana/jvm.html
- [S25] Qodana product page — https://www.jetbrains.com/qodana/
- [S26] Codacy pricing — https://www.codacy.com/pricing
- [S27] DeepSource analyzers — https://docs.deepsource.com/docs/analyzers
- [S28] DeepSource pricing — https://deepsource.com/pricing
- [S29] Snyk supported languages — https://docs.snyk.io/supported-languages/supported-languages-list
- [S30] Qlty CLI repo — https://github.com/qltysh/qlty ; docs https://docs.qlty.sh/
- [S31] Qlty pricing — https://qlty.sh/pricing
- [S32] Coverity Scan — https://scan.coverity.com/
- [S33] Bearer CLI — https://github.com/Bearer/bearer
- [S34] Infer releases — https://github.com/facebook/infer/releases
- [S35] Infer repo — https://github.com/facebook/infer
- [S36] Joern repo — https://github.com/joernio/joern
- [S37] Amazon CodeGuru Reviewer — https://docs.aws.amazon.com/codeguru/latest/reviewer-ug/welcome.html
- [S38] Amazon Inspector Code Security — https://docs.aws.amazon.com/inspector/latest/user/code-security-assessments.html
- [S39] MegaLinter docs — https://megalinter.io/latest/
- [S40] MegaLinter releases — https://github.com/oxsecurity/megalinter/releases
- [S41] Super-Linter — https://github.com/super-linter/super-linter
- [S42] Trunk Code Quality docs — https://docs.trunk.io/code-quality ; https://docs.trunk.io/code-quality/overview
- [S43] Trunk pricing — https://trunk.io/pricing
- [S44] prek — https://github.com/j178/prek
- [S45] reviewdog — https://github.com/reviewdog/reviewdog
- [S46] ast-grep languages — https://ast-grep.github.io/reference/languages.html
- [S47] ast-grep custom languages — https://ast-grep.github.io/advanced/custom-language.html
- [S48] ast-grep scan CLI — https://ast-grep.github.io/reference/cli/scan.html
- [S49] CodeRabbit tools — https://docs.coderabbit.ai/tools/
- [S50] Comby — https://github.com/comby-tools/comby
- [S51] OpenRewrite supported languages — https://docs.openrewrite.org/reference/supported-languages
- [S52] OpenRewrite licensing — https://docs.openrewrite.org/licensing/openrewrite-licensing
- [S53] PMD CPD — https://pmd.github.io/pmd/pmd_userdocs_cpd.html
- [S54] lizard — https://github.com/terryyin/lizard
- [S55] CodeScene pricing — https://codescene.com/pricing
- [S56] Biome blog — https://biomejs.dev/blog/
- [S57] Biome language support — https://biomejs.dev/internals/language-support/
- [S58] Oxlint docs — https://oxc.rs/docs/guide/usage/linter.html
- [S59] CodeRabbit pricing — https://www.coderabbit.ai/pricing
- [S60] Copilot code review — https://docs.github.com/en/copilot/concepts/agents/code-review
- [S61] Qodo pricing — https://www.qodo.ai/pricing/
- [S62] Greptile pricing — https://www.greptile.com/pricing

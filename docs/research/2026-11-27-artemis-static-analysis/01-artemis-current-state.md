# Artemis: audit of the static analysis that runs today

**Scope:** a read-only shallow clone of `ls1intum/Artemis`, HEAD `d8fc4519563de28366e80edd77d2020a2c7a5157` (2026-11-27 14:07 +0100).
**Method:** read the config files, workflows and scripts, and counted with `git ls-files` + `wc -l`. Nothing was built or run.
All paths below are relative to the repository root. `file:N` means line N.

> **TL;DR**
> - Artemis has **one** required status check, `all-required-ci-passed` (`.github/workflows/ci.yml:1116-1141`). Everything listed in its `needs:` blocks a merge. That includes the **SonarQube Cloud new-code quality gate**, which waits for the server's verdict (`.github/scripts/run-sonar.sh:7`), and Sonar's **zero newly duplicated lines** rule.
> - Java and Angular/TS have thorough coverage. Spotless, Checkstyle (a small but very targeted rule set), ~170 ArchUnit tests, a strict `tsc` config, type-aware ESLint with 19 in-house rules, Prettier, knip, Sonar and CodeQL all run on them. Beyond those, a long tail of in-house Python and Node checkers covers dead code, query over-fetch, large classes, terminology, docs drift, Liquibase, dependency families and action pinning.
> - **Codacy is disabled** (`documentation/docs/developer/code-quality-analysis.mdx:25`). Its engine list in `.codacy.yaml` is therefore dead config: PMD with the 156-rule `config/pmd/ruleset.xml`, OpenGrep, Bandit, Checkov, Trivy, CodeNarc, ShellCheck, Pylint and Stylelint. **PMD is no longer run anywhere** on the Artemis code itself.
> - **Weak or missing:** Python (~22k LOC, no blocking linter), the ~160 tooling `.mjs`/`.cjs`/`.js` files (no ESLint or Prettier in CI), shell (only 10 of 56 non-template scripts get ShellCheck), Dockerfiles and compose files (Trivy runs advisory-only, plus CodeRabbit's hadolint), Groovy/Jenkins (nothing), YAML outside the workflows and Helm (nothing), MDX prose (custom checks only, no markdownlint or Vale), and production assets under `src/main/resources/templates/{mail,hyperion,iris}`, which every tool excludes by accident.
> - **The docs overstate enforcement:** Modernizer is never invoked in CI and is non-failing. Stylelint runs in CI only for `packages/tum-aet-ui`, not for the 424 application CSS files. The OSV job does not scan the server SBOM, although its header says it does.

---

## 1. Language and file-type inventory

16,239 tracked files. The counts come from `git ls-files -- '<glob>' | xargs cat | wc -l`, so they are physical lines, comments and blank lines included.

### 1.1 Per language

| Language / type | Files | LOC | Where it lives (major areas) |
|---|---:|---:|---|
| **Java** | 6,504 | 1,019,786 | `src/main/java` 4,306 files / 502,603 LOC (Spring Boot 4.2, Java 25); `src/test/java` 2,154 / 514,818; 35 files in exercise templates |
| **TypeScript** | 4,873 | 805,958 | `src/main/webapp` 4,194 / 725,370 (Angular 22). Of that, 1,528 co-located `*.spec.ts` files are 409,913 LOC and the generated OpenAPI client is 441 / 15,687. Also `src/test/playwright` 259 / 45,129, `packages/tum-aet-ui` 258 / 25,326, `src/test/javascript` 123 / 7,011 and 15 template files |
| TSX | 20 | – | `documentation/src` (Docusaurus site) |
| HTML | 1,026 | 86,760 | Angular templates 937 / 82,533; `src/main/resources/templates` 47 (mostly **production Thymeleaf mail templates**, `templates/mail` 45 files / 2,560 LOC) |
| CSS | 480 | ~33.5k | app 424 / 31,157 (Tailwind); `packages/tum-aet-ui` 46 / 2,286. SCSS is effectively gone (1 file, 41 LOC) |
| JSON | 664 | 99,341 | i18n `src/main/webapp/i18n` 370 / 37,398; test data; template configs |
| JS / MJS / CJS | 30 / 140 / 12 | 1,812 / 23,729 / 2,635 | `supporting_scripts/**/*.mjs` 72 / 14,691; `config/eslint/rules` 49 files (custom ESLint rules and their specs); `.github/scripts` 26 / 3,713; templates |
| **Python** | 119 | 22,112 | `supporting_scripts` 71 / 18,305; exercise templates 46 / 3,141; 2 Playwright LLM mocks |
| Shell (`.sh`) | 59 | 7,207 | `supporting_scripts` 43 / 5,416; `.github/actions`, `.github/scripts`, `deployment/kubernetes`, `skills/`; 3 in templates. Plus 3 `.bats` test files |
| Groovy | 24 | 1,817 | 23 Jenkins pipeline templates (`src/main/resources/templates/jenkins`), 1 Jenkins init script (`deployment/docker/jenkins/jenkins-disable-csrf.groovy`) |
| Gradle (Groovy DSL) | 27 | 3,958 | `build.gradle`, `gradle/*.gradle`; 11 inside templates |
| YAML (`.yml` + `.yaml`) | 266 | 59,787 | `.github/workflows` 49 / 8,750; Helm `deployment/helm/artemis` 42 / 2,363; Docker Compose `deployment/docker/*.yml` 50 / 2,409; Spring config `src/main/resources/config` 17 / 2,003; OpenAPI spec `config/openapi/openapi.yaml` 9,902; templates 74; the rest is the pnpm lockfiles |
| XML | 218 | 24,217 | Liquibase changelogs `src/main/resources/config/liquibase` 147 / 19,687; Checkstyle/PMD/Spotless configs; template SCA configs |
| Markdown / MDX | 94 / 225 | 9,519 / 46,833 | `documentation/docs` 224 MDX / 46,820 (Docusaurus); READMEs; `skills/*/SKILL.md` |
| Dockerfile | 8 | – | `deployment/docker/{artemis,hyperion,jenkins,localci-kubernetes-helper}/Dockerfile`, `.oss-scanner/Dockerfile`, 2 under `src/test/playwright` |
| StringTemplate prompts (`.st`) | 69 | – | `src/main/resources/prompts/{hyperion,atlas,deimos,course}`: production LLM prompts |
| Handlebars (`.hbs`) | 7 | – | `src/main/resources/templates/{hyperion,iris}`: production prompt templates |
| Properties | 12 | 1,628 | `gradle.properties`, i18n server messages |
| Swift 42 / Rust 19 / Kotlin 14 / Go 14 / Dart 14 / C# 12 / Ruby 12 / C 5 / C++ 5 / OCaml 5 / Haskell 4 / R 4 / MATLAB 8 / VHDL 4 / Assembler | small | ~5k total | **All** are programming-exercise starter code under `src/main/resources/templates/<lang>/` (see 1.2) |

### 1.2 What the "exotic" languages are

`src/main/resources/templates/` (783 files, 51,330 LOC) holds the **programming-exercise templates**: exercise, solution and test scaffolding plus build files for each supported language. The subdirectories are java 115, swift 92, phases 53, mail 45, c 39, rust 38, c_plus_plus 35, typescript 33, ruby 33, kotlin 31, ocaml 27, javascript 27, dart 27, jenkins 25, python 21, haskell 19, go 19, c_sharp 19, matlab 15, hyperion 13, vhdl 12, r 11, assembler 11, iris 8 and bash 8.

These templates also ship the configs of **student-facing** static analysis. That is an Artemis product feature, not quality assurance on the repository. The supported tools are the `StaticCodeAnalysisTool` enum values CHECKSTYLE, CLANG_TIDY, CLIPPY, DART_ANALYZE, ESLINT, GCC, LINTR, PMD, PMD_CPD, RUBOCOP, RUFF, SPOTBUGS, SWIFTLINT, DETEKT, GOLANGCI_LINT and ROSLYN. Examples of the shipped configs:
- `templates/swift/test/.swiftlint.yml`
- `templates/kotlin/test/staticCodeAnalysisConfig/detekt-student.yml`
- `templates/go/staticCodeAnalysis/test/.golangci.yml`
- `templates/c_plus_plus/staticCodeAnalysis/test/.clang-tidy`
- `templates/ruby/staticCodeAnalysis/*/.rubocop.yml`
- `templates/java/test/gradle/projectTemplate/build.gradle:9,227` (PMD for students)

**Caveat:** `templates/` also contains production assets that are not starter code: `mail/` (Thymeleaf mail HTML), `hyperion/` and `iris/` (LLM prompt templates), `error.html`, `account`, `dataexport`, `codeofconduct` and `localci`. Section 5 covers why this matters.

---

## 2. Every check in place today

**Blocking key:**
- **REQ**: a job in `needs:` of the single required gate `all-required-ci-passed` (`.github/workflows/ci.yml:1116-1141`). Its required jobs are detect-changes, build, test, quality, gradle-wrapper, translation, docs, workflows, version-consistency, bean-instantiations, skills, exercise-images, helm, terminology, docs-checks, dead-code, liquibase, e2e and sonar. Path-skipped jobs count as passed.
- **FAIL-SEP**: fails its own separate workflow run, which is not part of the gate. Whether branch protection requires it cannot be seen from the repo.
- **ADV**: advisory or report-only.
- **LOCAL**: manual or pre-commit only.

### 2.1 Formatting

| Tool | Version | Covers | Configured | Runs | Blocking | Notable config |
|---|---|---|---|---|---|---|
| **Spotless** (Eclipse JDT formatter 4.34) | plugin `spotless_plugin_version=8.11.0` (`gradle.properties:73`) | Java in `src/{main,test}/java` | `gradle/spotless.gradle:1-91`; `config/spotless/artemis-spotless-style.xml`, `artemis-spotless.importorder` | `ci-quality.yml:59-60` (`spotlessCheck`); pre-commit runs `spotlessApply -PratchetFrom=develop` via `config/lint-staged.config.cjs:4` → `supporting_scripts/quality/linting.sh` | REQ | Custom steps reject wildcard imports, strip commented-out imports and empty or trivial Javadoc, and sort modifiers (`spotless.gradle:30-86`). Excludes templates, `supporting_scripts`, `deployment/docker` (`:10-22`) |
| **Prettier** | 3.10.1 (`package.json` devDeps) | TS, JS, JSON, CSS and HTML under `src/{main/webapp,test}` and `packages/tum-aet-ui` | `.prettierrc` (printWidth 180, 4 spaces, single quotes), `.prettierignore` (excludes `src/main/resources`, `src/test/resources`, the OpenAPI output) | `ci-quality.yml:119-120` (`prettier:check`); pre-commit `lint-staged.config.cjs:2`; also *inside* ESLint as `prettier/prettier` (`eslint.config.mjs:238,704`) | REQ | The glob in `package.json` (`prettier:check`) **does not** include `supporting_scripts/**`, `.github/scripts/**`, `config/eslint/rules/**`, `documentation/**` or any YAML or MD |
| EditorConfig | – | all | `.editorconfig` | IDE only | LOCAL | LF, UTF-8, 4 spaces; 2 spaces for YAML and MDX |
| clang-format etc. | – | template C++ | `templates/c_plus_plus/*/.clang-format` | for students | n/a | product feature |

### 2.2 Linting, bug finding and types

| Tool | Version | Covers | Configured | Runs | Blocking | Notable config |
|---|---|---|---|---|---|---|
| **Checkstyle** | 14.4.0 (`gradle.properties:18`) | Java main + test | `build.gradle:980-991`; `config/checkstyle/checkstyle.xml`, `checkstyle-test.xml` | `ci-quality.yml:61-64` (`checkstyleMain`, `checkstyleTest`) | REQ (`maxErrors = 0`) | **Deliberately tiny rule set.** Main has `JavadocMethod`, `MissingJavadocMethod` (public, more than 4 lines), `ModifierOrder` and `NeedBraces`, plus two source-level regex bans that ArchUnit cannot express on bytecode: `Objects.requireNonNull` is banned in favour of JSpecify, and string literals are banned in `isLoaded`/`isPropertyInitialized` (`checkstyle.xml:18-57`). The test config carries only the two regex rules. `fileExtensions` lists `xml, properties` (`checkstyle.xml:6`), but the Gradle task feeds it only the Java source sets, so XML and properties files are never checked |
| **Modernizer** | plugin 1.15.0 (`gradle.properties:71`) | Java bytecode (main + test) | `build.gradle:90,180-215` | **No workflow runs it.** Grepping `.github/` finds no `modernizer` or `gradlew check`/`build` | LOCAL; `failOnViolations = false` (`build.gradle:181`) | Long, documented exclusion list. `code-quality-analysis.mdx:14-16` claims CI enforces it, which is inaccurate |
| **PMD** | – (no Gradle plugin) | Java | `config/pmd/ruleset.xml` (156 rule refs: 131 Java — errorprone 49, codestyle 29, design 20, bestpractices 17, performance 9, multithreading 3, security 2, documentation 2 — plus 25 legacy refs for ecmascript, jsp, plsql, vm, xml, xsl, pom and vf) | **Only Codacy read it, and Codacy is disabled** (`code-quality-analysis.mdx:25`) | **None today** | `.bestpractices.json:109` still cites it, together with Codacy OpenGrep, as SAST evidence. That entry is stale |
| **ESLint** (flat config) | eslint 10.14.0 (catalog in `pnpm-workspace.yaml:49`, patched by `config/pnpm/patches/eslint+10.14.0.patch`); typescript-eslint 8.72.2; angular-eslint 22.8.0 | `src/main/webapp/**/*.ts,html`, `src/test/javascript`, `packages/tum-aet-ui` | `eslint.config.mjs` (877 lines) | `ci-quality.yml:121-122` (`pnpm run lint`); pre-commit `eslint --fix` (`lint-staged.config.cjs:3`) | REQ | **Type-aware** (`parserOptions.project` lists 8 tsconfigs, `eslint.config.mjs:186-200`). Uses `eslint:recommended`, `tseslint recommended` and `angular tsRecommended`, plus `templateRecommended` and `templateAccessibility` for HTML (`:698`). Prod-only errors: `no-floating-promises`, `restrict-template-expressions`, `restrict-plus-operands`, `no-base-to-string`, `no-explicit-any`, `no-console`, `consistent-type-assertions` (`:360-446`). Turned off: the `no-unsafe-*` family, `no-non-null-assertion` (`:244-249`). **19 custom rules** (see §3). Ignores `supporting_scripts/`, `documentation/`, `src/test/playwright/`, root `*.js`/`*.mjs` and `src/main/resources/` (`:125-170`) |
| ESLint (Playwright) | same | `src/test/playwright` | `src/test/playwright/package.json:44` | `ci-quality.yml:131-132` | REQ | |
| ESLint (docs site) | – | `documentation/src` (TSX), `documentation/tests` | `documentation/eslint.config.mjs` | `ci-docs.yml:50,54`; `docs:integration:check` | REQ (`docs` job) | MDX content is not linted |
| **TypeScript compiler** | typescript 6.0.3 (`pnpm-workspace.yaml:65`) | app, specs, Playwright, TUM AET UI, Storybook | `tsconfig.json:15-20,39-53` (`strict`, `noImplicitReturns`, `noImplicitOverride`, `noUnusedLocals`, `noFallthroughCasesInSwitch`, Angular `strictTemplates`, etc.); `packages/tum-aet-ui/tsconfig.base.json:11-29` | `ci-quality.yml:161-166` (`compile`, `tsc -p config/client/tsconfig.spec.json`), `:135-136` (Playwright), `:176-177` (Storybook) | REQ | `noUncheckedIndexedAccess` is deliberately off (`tsconfig.json:57-59`) |
| **Stylelint** | 18.0.0 (catalog `pnpm-workspace.yaml:62`); `stylelint-config-standard` 41, `stylelint-config-html` | CSS | `config/stylelint/stylelint.config.json` (26 rules), wrapper `.js`; `package.json:192` | CI: **only** `tum-aet-ui:stylelint`, and only when `has_tum_aet_ui` (`ci-quality.yml:124-126`); `release-tum-aet-ui.yml:57` | REQ for TUM AET UI CSS only | The app's 424 CSS files (`pnpm run stylelint`, `package.json:190`) are linted **only by hand**. Pre-commit runs Prettier on CSS but not Stylelint |
| **nebula.lint** | 21.4.1 (`build.gradle:96`) | `build.gradle` | `build.gradle:993-995` (only `dependency-parentheses`) | not in CI | LOCAL | |
| **actionlint** | 1.7.12, installer pinned by SHA-256 | `.github/workflows/*.yml` | `.github/actionlint.yaml` | `ci-workflows.yml:108-131` | REQ (`workflows` job, runs when workflows change) | **Integrated shellcheck disabled** (`-shellcheck=`, `:131`), so the shell in `run:` blocks is not linted |
| **ShellCheck** | Ubuntu runner default (unpinned) | 10 named scripts | inline in `ci-workflows.yml:29-38,100-105` | `workflows` job | REQ when workflow paths change | 10 of 56 non-template `.sh`. Plus `bash -n` on 3 scripts and bats tests for 2 actions |
| **Helm lint + render contract + kubeconform** | kubeconform pinned via `KUBECONFORM_VERSION` | `deployment/helm/artemis` | `supporting_scripts/check_helm_chart.sh`, `deployment/helm/artemis/ci/*` | `ci-helm.yml:35-48` | REQ (`helm`) | Renders several value variants and asserts refusals and KEDA objects |
| Gradle wrapper validation | `gradle/actions/wrapper-validation` v6.4.1 | `gradle-wrapper.jar` | – | `ci-gradle-wrapper.yml:25` | REQ | |

### 2.3 Security: SAST, secrets, IaC, DAST

| Tool | Version | Covers | Configured | Runs | Blocking | Notable config |
|---|---|---|---|---|---|---|
| **SonarQube Cloud** | Gradle plugin 7.6.0.18749 (`gradle.properties:72`) | Java, TS, HTML, CSS (and whatever else Sonar indexes) in `src/main/java`, `src/main/resources`, `src/main/webapp`, `packages/tum-aet-ui/src` | `gradle/sonar.gradle:73-145` | `ci-sonar.yml` called from `ci.yml:890-912` on ready PRs, develop pushes and the merge queue | **REQ.** `-Dsonar.qualitygate.wait=true` (`.github/scripts/run-sonar.sh:7`). `.github/scripts/sonar-duplication.js` also fails on any new duplicated line (`.github/workflows/README.md:636-640`) | Excludes templates, `src/test/**`, specs, stories, `supporting_scripts`, the OIDC test IdP (`sonar.gradle:29-45`). `sonar.tests` is emptied (`:114`). Imports JaCoCo and LCOV coverage. Two per-file issue ignores for Web a11y rules (`:47-71`). Sonar is the only tool here that also covers maintainability, complexity and duplication |
| **CodeQL** | `github/codeql-action` v4.39.3 | `java`, `javascript` (JS and TS, whole repo minus ignores) | `ci-codeql.yml:58-61`; `.github/codeql/codeql-config.yml` (ignores specs, `src/test/**`, the OpenAPI output) | PR and push via `ci.yml:1081-1095` (non-fork, non-draft); weekly cron `codeql-analysis.yml:9` (Sun 16:00) | **ADV.** Deliberately left out of the gate (`.github/workflows/README.md:52,127`) | Default query suite; no custom queries or packs. The `actions` and `python` CodeQL languages are not enabled |
| **Semgrep** (custom rules only) | 1.185.0 (`security-scans.yml:35`) | Java and TS in `src/main/java`, `src/main/webapp/app` | `supporting_scripts/security/semgrep/artemis-security.yml` with 5 rules: `artemis-request-value-in-file-path` (W), `artemis-request-value-in-process` (**E**), `artemis-forwarded-header-read-directly` (W), `artemis-public-request-matcher` (W), `artemis-bypass-security-trust` (TS, W). Fixtures in `artemis-security.{java,ts}` | `security-scans.yml:31-78`: `semgrep --test` first, then a diff-aware scan (`--baseline-commit`) on PRs, develop pushes and Tuesdays 04:17 | FAIL-SEP on ERROR severity only (`:61-70`); the rest goes to a SARIF artifact | No registry rulesets (`p/java` and the like) are used |
| **Gitleaks** | v8.30.1, image pinned by digest (`security-scans.yml:87`) | git history | `.gitleaks.toml` (default rules + 2 allowlists: placeholder tokens in docs, test fixtures) | `security-scans.yml:80-114` | FAIL-SEP on new commits of a PR or push; the weekly full-history scan is report-only (`:108-112`) | |
| **Trivy config** | `aquasecurity/trivy-action` v0.36.0 | Dockerfiles and K8s/Helm under `.` (skips `node_modules`, `build`, `documentation`) | `security-scans.yml:143-171` | PR, push, weekly | **ADV** (`exit-code: '0'`, HIGH and CRITICAL only, artifact) | No image or filesystem vulnerability scanning |
| **OWASP ZAP baseline + Schemathesis** (DAST) | – | the running app and OpenAPI | `supporting_scripts/security/run-api-scans.sh` | `nightly-security-scans.yml`, cron `30 2 * * 3`, so **weekly** despite the name | ADV. A failure opens a tracking issue | Dynamic, not static; listed for completeness |
| **OpenSSF Scorecard** | `ossf/scorecard-action` v2.5.0 | repo posture (pinning, branch protection, SAST presence, vulnerabilities via osv) | `scorecard.yml:64-70` (`publish_results: true`) | weekly cron (`:24`) + after wrapper validation on develop | ADV | `documentation/osv-scanner.toml` exists for Scorecard's osv run |
| `check-container-isolation.sh`, `check-network-exposure.sh` | – | runtime | `supporting_scripts/security/` | developer and E2E use | ADV | |
| Codacy engines (OpenGrep, Bandit, Checkov, Trivy, CodeNarc, ShellCheck, Pylint, ESLint, Stylelint, PMD) | – | – | `.codacy.yaml:47-136` | **Disabled** (`code-quality-analysis.mdx:25`, `.github/workflows/README.md:632`) | none | Retained "in case it is re-enabled" |
| **CodeRabbit** (AI review + tools) | SaaS | PR diffs | `.coderabbit.yaml`. Tools at `:177-214`: shellcheck, ruff, markdownlint, languagetool, biome, hadolint, swiftlint, phpstan, golangci-lint, ast-grep (essential rules), github-checks | every non-draft PR (`:170-176`) | ADV (comments; `request_changes_workflow: true`, `:13`) | **`path_filters` exclude all `*.yaml`, `*.yml`, `*.xml`, `*.toml`, `*.ini` and `*.lock`** (`:93-99`), so CodeRabbit never sees workflows, Helm, compose files or Liquibase. Per-path natural-language instructions for Java, TS, HTML, specs and i18n (`:129-170`) |

### 2.4 Architecture, structure and complexity

| Tool | Covers | Configured | Runs | Blocking | Notes |
|---|---|---|---|---|---|
| **ArchUnit** 1.5.1 (`build.gradle:862`) | server Java bytecode | 203 files under `src/test/java/**/architecture/` (41 import ArchUnit directly); ~171 `@Test` methods; shared bases in `src/test/java/de/tum/cit/aet/artemis/shared/architecture/` (`ArchitectureTest.java`, the `module/Abstract*ArchitectureTest.java` family, about 6.8k LOC) | `ci-quality.yml:82-83` (`test -DincludeTags='ArchitectureTest'`) | REQ | Encodes the AGENTS.md "non-negotiables": module API boundaries, no entities in REST, `@Transactional` only in repositories, no `EntityManager`, no EAGER fetching, no `@Lob`/2nd-level cache, locale-aware case conversion, JSpecify nullness, kebab-case REST, `DistributedDataProvider`, websocket topics, the LLM client, unused repository methods, unused methods (`UnusedMethodArchitectureTest`) and more. Per-module subclasses for about 30 modules |
| **ESLint layering rules** | client imports | `no-restricted-imports` builders and blocks (`eslint.config.mjs:14-60,312-330,521-578,630-690`) | `pnpm run lint` | REQ | Blocks imports between sibling client layers; `foundation/` and `shared-ui/` restrictions; TUM AET UI must not import the app; bans Bootstrap, PrimeNG and ng-bootstrap |
| `analyze_java_files.py` | Java LOC per class, constructor-injected dependencies per bean | `supporting_scripts/analyze_java_files.py` | `ci-quality.yml:228-252` (`max_large_classes=17`, `max_complex_beans=20`) | REQ | A ratchet: the thresholds are technical debt to be lowered |
| `find_slow_queries.py` | `@EntityGraph`/`@Query` JOIN FETCH count (over-fetch) | `supporting_scripts/find_slow_queries.py` (41 lines of regex) | `ci-quality.yml:254-311` (`max_entitygraph=11`, `max_query=29`) | REQ | Ratchet |
| Bean instantiation tracer | Spring startup and deferred dependency-chain length | `ci-bean-instantiations.yml` (starts the app) | REQ (`bean-instantiations`) | Runtime check; thresholds cross-checked against `BeanInstantiationTracer` |
| Sonar cognitive complexity and duplication | Java, TS | Sonar quality gate | `ci-sonar.yml` | REQ (new code only) | The only general complexity and duplication tooling |
| Chunk eager-loading report | client bundle | `supporting_scripts/chunk-eager-loading/*.mjs` | `ci-build.yml:198-206` | ADV (`continue-on-error`) | |
| `generate_architecture_diagrams.py --check` | docs diagrams vs code | – | `ci-docs-checks.yml:69` | REQ | |
| `analyze_module_complexity.py`, `find-change-detection-churn.mjs`, `dto_coverage/` | metrics | `supporting_scripts/` | not in any workflow | LOCAL | |

### 2.5 Dead code

| Tool | Covers | Runs | Blocking | Notes |
|---|---|---|---|---|
| `check_dead_code.py` | top-level Java classes in `src/main/java` referenced by no other file | `ci-dead-code.yml:50-53` (`--self-test`, then the scan) | REQ | Its docstring explains that no other cross-file Java dead-code detection exists (`check_dead_code.py:1-10`) |
| `UnusedMethodArchitectureTest`, `testNoUnusedRepositoryMethods` (ArchUnit) | unused Java methods and repository methods | ArchitectureTest job | REQ | |
| **knip** 6.44.1 | client: **unused files only** (`knip --include files`) | `ci-dead-code.yml:77-84`; `knip.json` | REQ | Full report (exports, types, enum members) via `knip.report.json` → `dead-code:client:report`, run by hand only. `knip.json:30-37` excludes the dependency categories |
| tsc `noUnusedLocals`, ESLint `no-unused-private-class-members` | TS locals and private members | compile and lint | REQ | |
| *(Python, `.mjs` tooling, Playwright, CSS)* | – | – | none | no dead-code analysis |

### 2.6 Dependencies, supply chain and SCA

| Tool | Covers | Configured | Runs | Blocking | Notes |
|---|---|---|---|---|---|
| `verifyDependencyFamilies`, `verifyBuildscriptClasspathPins` | Java: lock-step families (httpclient5/httpcore5, Bouncy Castle, …) | `gradle/dependency-families.gradle:201,295` | `ci-quality.yml:69-80` | REQ | Written after real LinkageError incidents (`:1-25`) |
| `verifyRuntimeClasspathHygiene` | Java: forbidden runtime jars, duplicate classes across jars | `gradle/dependency-hygiene.gradle:130` | `ci-quality.yml:74-75` | REQ | |
| `check_duplicate_dependencies.mjs` | client: one version per package in the production closure | `supporting_scripts/client/` | `ci-quality.yml:116-117` | REQ | |
| `sync-client-versions.mjs --check` | client: version consistency across workspaces | | `ci-quality.yml:114-115` | REQ | |
| `check-vite-override.mjs` | client: vite matches `@angular/build` | also runs in `prebuild.mjs` | every build | REQ (build) | |
| `check_exercise_image_sync.py` | template build files vs exercise Docker images (11 languages) | | `ci-exercise-images.yml:36-39` | REQ | The only dependency check that covers templates |
| `check_action_pinning.py` (+ unit test) | GitHub Actions pinned to a 40-hex SHA with a `# vX.Y.Z` comment | | `ci-workflows.yml:152-159` | REQ | |
| Node/Java version pin drift | workflow `env:` pins | inline | `ci-workflows.yml:133-150` | REQ | |
| `update_version.sh --check` | version in `build.gradle`, `openapi.yaml`, README | | `ci-version-consistency.yml:25` | REQ | |
| **OSV-Scanner** v2.7.1 (digest-pinned) | `pnpm-lock.yaml` only | | `security-scans.yml:116-141` | ADV (`\|\| true`) | The header (`security-scans.yml:6`) says it also scans "the sbom of the server". **It does not** |
| GitHub dependency graph + Dependabot alerts | Java (via submission), npm (lockfile) | `dependency-submission.yml` (weekly + develop) | repository settings | ADV (alerts) | No `.github/dependabot.yml`, so no version-update PRs; Renovate does those |
| **Renovate** | all managers; pins action and Docker digests | `renovate.json` (`config:recommended`, `helpers:pinGitHubActionDigests`, `docker:pinDigests`; **ignores `src/main/resources/templates/**`**; pip-compile for `requirements.txt`) | Renovate app | n/a | |
| **Mend (WhiteSource)** | dependencies | `.whitesource` (`vulnerableCheckRunConclusionLevel: failure`, diff mode, MEDIUM+ issues) | Mend GitHub app, if installed | possibly a failing check run; installation cannot be verified from the repo | |
| OWASP dependency-check | Java | `build.gradle:98` (plugin 13.0.0) | **no workflow runs `dependencyCheckAnalyze`** | LOCAL | The plugin mostly shows up in `build.gradle:15-38` as a source of build-classpath CVE pins |
| `gradle-versions` (`dependencyUpdates`) | Java | `build.gradle:91,1008-1014` | manual | LOCAL | |
| CycloneDX SBOM | Java and client | `build.gradle:115,160`, `gradle/sbom.gradle`, `normalize-sbom.mjs` | release builds (`ci-build.yml:166`, `-Psbom`) | n/a | The SBOM is produced but **no scanner consumes it** |
| `check_client_override_version_updates.sh` | pnpm overrides with newer majors and minors | | manual | LOCAL | |

### 2.7 Domain, documentation and repo-hygiene checks (all in-house; see §3)

| Check | Runs | Blocking |
|---|---|---|
| `translation_file_checker.py` (i18n en/de key parity) | `ci-translation.yml:21-22` | REQ |
| `check_terminology.py` ("frontend"/"backend" ban, repo-wide) | `ci-terminology.yml:42-44` | REQ |
| `check_docs_references.py`, `check_docs_consistency.py`, `check_docs_freshness.py`, `check_docs_screenshots.py` | `ci-docs-checks.yml:50-96` | REQ |
| `check_skill_references.py` (agent skills) | `ci-skills.yml:33-36` | REQ |
| `liquibase/verify_schema.py` (layout, unbounded-text guard, replay, converge, fresh-vs-upgrade on PostgreSQL and MySQL) + migration tests | `ci-liquibase.yml:45-97` | REQ |
| `test_template_test_requirements.py` (C/C++ template test harness) | `ci-workflows.yml:44-53` | REQ (only on workflow changes) |
| `validate-pr-title.yml`, `validate-pr-description.yml` | PR events | separate |
| JaCoCo 0.8.16 per-module floors (`gradle/jacoco.gradle:1-35`), Vitest floors (`vitest.config.ts:78-84`), client module coverage | `ci-test.yml:406-423,548-552` | REQ (coverage, not static analysis) |

---

## 3. In-house checkers: what each enforces and what need it signals

| Script | Enforces | Signals a need generic tools don't meet |
|---|---|---|
| `supporting_scripts/check_dead_code.py` (383 LOC) | A Java class nobody references fails, with an allowlist for annotation-wired beans | No whole-program Java dead-code tool is in use. Sonar and Codacy only see file-local unused code (its own docstring). Candidates: a reachability analysis that understands Spring and annotations |
| `UnusedMethodArchitectureTest.java` | Java methods with no callers, excluding framework entry points | Same need at method level |
| `analyze_java_files.py` (382) | Class LOC above 1000 and beans with more than 10 injected dependencies, as ratcheted counts | A cheap, ratcheted size and coupling metric. Sonar has rules for this but grades only new code; a ratchet over the whole codebase is missing |
| `find_slow_queries.py` (41) | JOIN FETCH count in `@Query`/`@EntityGraph` | JPA-aware query analysis. No generic linter understands JPQL fetch plans |
| `check_terminology.py` (275) | No "frontend"/"backend" anywhere, CamelCase forms included, with an allowlist | A repo-wide prose and identifier word policy, across all file types (a Vale-style or cspell-style need) |
| `check_docs_references.py` (734), `check_docs_consistency.py` (776), `check_docs_freshness.py` (245), `check_docs_screenshots.py` (660) | Docs ↔ code drift: sidebar registration, repo paths, class names, config keys, UI labels, versions, property defaults, `pnpm`/`gradlew` commands, routes, image alt text and size, JSON/shell/YAML examples (`bash -n`), `REMOVE_IN_ARTEMIS_<n>` markers, `last_reviewed` front matter, screenshot freshness | Cross-artefact consistency checking that spans MDX, Java, TS, YAML and `package.json`. No off-the-shelf linter does this; markdownlint and Vale would cover only the prose and syntax part |
| `check_skill_references.py` (473) | Agent-skill front matter, routing links, path citations | Same (Markdown ↔ repo) |
| `check_action_pinning.py` (198) | SHA-pinned `uses:` | Overlaps with zizmor's `unpinned-uses` audit, Scorecard's Pinned-Dependencies check and Renovate digest pinning; kept in-house as a hard gate |
| `ci-workflows.yml` inline version-drift check | node/java pins consistent across workflows | Workflow semantic linting beyond actionlint |
| `gradle/dependency-families.gradle`, `gradle/dependency-hygiene.gradle` | Lock-step versions; no duplicate classes or forbidden jars | JVM classpath conflict detection (cf. `maven-enforcer` banDuplicateClasses). Nothing comparable exists for Gradle out of the box |
| `client/check_duplicate_dependencies.mjs`, `sync-client-versions.mjs`, `check-vite-override.mjs` | npm duplicate and version consistency | Something like `pnpm dedupe --check` or syncpack |
| `check_exercise_image_sync.py`, `test_template_test_requirements.py` | Templates stay consistent with their Docker images and test harness | The **only** checks on the multi-language templates |
| `liquibase/verify_schema.py` + migration tests | Changelog layout, a guard against unbounded text columns, schema convergence on 2 DBMSs | DB-migration linting (a Liquibase linter, or sqlfluff for raw SQL, would cover only part of it) |
| `ci/translation-file-checker/translation_file_checker.py` | i18n key parity | i18n linting (i18n-tasks-like) |
| `check_helm_chart.sh` | Helm render variants and refusal contracts, plus kubeconform | Goes beyond `helm lint`: chart contract tests |
| **19 custom ESLint rules** in `config/eslint/rules/` (with specs, run by `pnpm run test:rules`): `enforce-signal-apis`, `prefer-signal-reactivity-over-ngonchanges`, `prefer-signal-template-state`, `prefer-deep-clone`, `no-navigation-in-guard-or-resolver`, `no-navigation-in-effect`, `no-component-ref-set-input`, `no-as-any-cast`, `no-as-unknown-cast`, `no-bind-in-template-binding`, `no-bootstrap-classes(-in-code)`, `no-primeng-component-classes`, `no-raw-tailwind-color-palette`, `require-chart-accessible-name`, `enforce-button-intent`, `button-inline-templates`, `enforce-cleanup-on-destroy` (warn), `require-signal-reference-ngb-modal-input` | Angular-signal migration, design-system and a11y conventions | Framework-migration and design-system rules. This is a strong ESLint investment; ast-grep or Semgrep could express some of these across languages |
| Checkstyle regex rules (`checkstyle.xml:18-57`) | No `requireNonNull`; no string literals in `isLoaded` | Source-level pattern bans in Java, done in Checkstyle because ArchUnit sees only bytecode. Semgrep or ast-grep would be natural homes |
| 5 Semgrep rules (`artemis-security.yml`) | Request values reaching file paths or processes, forwarded headers, public request matchers, Angular `bypassSecurityTrust` | Project-specific taint and pattern rules, already in a cross-language engine |
| `find-change-detection-churn.mjs`, `chunk-eager-loading/*`, `analyze_module_complexity.py`, `dto_coverage/dto_coverage.py` | Angular CD churn, eager chunks, module metrics, DTO coverage | Advisory or manual only |

**Pattern:** the project writes a bespoke checker whenever a convention spans files or artefact types (docs ↔ code, templates ↔ images, Gradle graph, i18n). Many of these checkers carry a `--self-test` mode. `AGENTS.md` ("Everywhere") now requires new tooling to be `.mjs` with tests, and existing Python is ported when it changes substantially. The Python checker estate is therefore on its way out.

---

## 4. Coverage matrix

Legend: ● covered and blocking · ◐ partial (advisory, narrow rule set, subset of files, or manual only) · ○ none · n/a not applicable.

| File type ↓ / concern → | Format | Lint / bugs | Types | SAST | Secrets¹ | IaC / container | Architecture | Duplication | Complexity / size | Dead code | Deps / SCA |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Java server** (`src/main/java`) | ● Spotless | ● Checkstyle (tiny rule set); ◐ Sonar (new code); ○ PMD (dormant); ◐ Modernizer (manual) | ● javac (`-Xlint:deprecation` only, no NullAway or Error Prone) | ● Sonar gate; ◐ CodeQL (adv.); ◐ Semgrep (4 rules, ERROR blocks) | ● | n/a | ● ArchUnit (~171 tests) | ● Sonar (0 new dup lines) | ● `analyze_java_files.py` ratchet; ◐ Sonar | ● `check_dead_code.py` + ArchUnit unused methods | ● families/hygiene; ◐ Dependabot/Mend; ○ OSV/OWASP in CI |
| **Java tests** (`src/test/java`) | ● Spotless | ◐ Checkstyle (2 regex rules) | ● javac | ○ (excluded everywhere) | ◐ (allowlisted) | n/a | ● `*TestArchitectureTest` | ○ (Sonar excludes tests) | ○ | ○ | n/a |
| **Angular TS** (`src/main/webapp`) | ● Prettier | ● ESLint type-aware + 19 custom rules | ● tsc strict + strictTemplates | ● Sonar; ◐ CodeQL; ◐ Semgrep (1 TS rule) | ● | n/a | ● ESLint layer import rules | ● Sonar | ◐ Sonar only | ◐ knip (files only) + tsc unused locals | ● dup/sync checks; ◐ OSV/Mend/Dependabot |
| Angular HTML templates | ● Prettier | ● angular-eslint template + a11y + custom | ● strictTemplates | ◐ Sonar | ● | n/a | ◐ (custom rules) | ◐ Sonar | ○ | ○ | n/a |
| App CSS (424 files) | ● Prettier | ◐ Stylelint **manual only**; ◐ Sonar CSS | n/a | n/a | ● | n/a | ◐ `no-raw-tailwind-color-palette` (templates) | ◐ Sonar | ○ | ○ (unused CSS not detected) | n/a |
| `packages/tum-aet-ui` (TS/HTML/CSS) | ● | ● ESLint + Stylelint | ● | ● Sonar; ◐ CodeQL | ● | n/a | ● no app imports | ● Sonar | ◐ | ◐ knip files | ● pack/consumer checks |
| Specs (`*.spec.ts`, `src/test/javascript`) | ● | ● ESLint (relaxed) | ● tsc spec project | ○ | ◐ | n/a | ○ | ○ | ○ | ○ | n/a |
| Playwright E2E TS | ● Prettier (in the `src/test/**` glob)² | ● ESLint | ● tsc | ○ (CodeQL ignores `src/test/**`) | ● | n/a | ○ | ○ | ○ | ○ | ◐ (separate lockfile, not OSV-scanned) |
| Tooling JS/MJS/CJS (`supporting_scripts`, `.github/scripts`, `config/eslint/rules`) ~160 files | ○ | ○ (ignored by root ESLint) | ○ | ◐ CodeQL JS (adv.) | ● | n/a | ○ | ○ | ○ | ○ | n/a |
| Docs site TSX (`documentation/src`) | ○ | ● ESLint (`ci-docs.yml:50`) | ● tsc | ◐ CodeQL | ● | n/a | ○ | ○ | ○ | ○ | ◐ Scorecard osv |
| **Python** (`supporting_scripts` 18k, templates 3k) | ○ | ◐ CodeRabbit ruff (PR comments); ○ Pylint (Codacy off) | ○ (no mypy or pyright) | ○ (Bandit off with Codacy; CodeQL python not enabled; Sonar excludes it) | ● | n/a | ○ | ○ | ○ | ○ | ◐ pip-compile locks + Renovate; ○ vuln scan |
| **Shell** (56 non-template `.sh`) | ○ | ◐ ShellCheck on 10 named files; ◐ CodeRabbit shellcheck | n/a | ○ | ● | n/a | n/a | ○ | ○ | ○ | n/a |
| Shell in workflow `run:` blocks | ○ | ○ (`actionlint -shellcheck=` disables it) | n/a | ○ | ● | n/a | n/a | n/a | n/a | n/a | n/a |
| **GitHub Actions YAML** | ○ | ● actionlint + pin + version drift | ◐ actionlint expression types | ◐ Scorecard (adv.); ○ zizmor; ○ CodeQL `actions` | ● | n/a | ○ | ○ | ○ | ○ | ● SHA pinning |
| **Dockerfiles** (8) | ○ | ◐ CodeRabbit hadolint | n/a | n/a | ● | ◐ Trivy config (adv., HIGH+) | n/a | n/a | n/a | n/a | ◐ Renovate digest pins; ○ image CVE scan |
| **Docker Compose** (50 yml) | ○ | ○ (CodeRabbit filters `*.yml`) | n/a | n/a | ● | ○ | n/a | n/a | n/a | n/a | ◐ Renovate |
| **Helm / K8s** | ○ | ● `helm lint` + contract tests | ● kubeconform schemas | n/a | ● | ◐ Trivy config (adv.) | n/a | n/a | n/a | n/a | ◐ Renovate |
| Spring config YAML (`src/main/resources/config`) | ○ | ○ (◐ docs consistency checks some property defaults) | ○ | ◐ Sonar (in `sonar.sources`) | ● | n/a | n/a | n/a | n/a | ○ | n/a |
| **Groovy** (Jenkins templates, init script) | ○ | ○ (CodeNarc off with Codacy) | ○ | ○ | ● | n/a | n/a | ○ | ○ | ○ | n/a |
| Gradle build scripts | ○ | ◐ nebula.lint (manual, 1 rule) | n/a | ○ | ● | n/a | n/a | n/a | n/a | n/a | ● families/hygiene |
| **Liquibase XML** | ○ | ● `verify_schema.py` (custom) | n/a | n/a | ● | n/a | ● layout rules | n/a | n/a | n/a | n/a |
| i18n JSON | ● Prettier | ● key-parity checker | n/a | n/a | ● | n/a | n/a | n/a | n/a | ○ (unused keys not detected) | n/a |
| OpenAPI spec | ○ | ○ (no spectral or drift check; only the version check) | n/a | ◐ DAST weekly | ● | n/a | n/a | n/a | n/a | n/a | n/a |
| **Docs MDX/MD** | ○ | ● custom docs checks; ◐ CodeRabbit markdownlint/languagetool; ● terminology | n/a | n/a | ● (docs allowlist) | n/a | n/a | n/a | n/a | ● orphan images (consistency check) | n/a |
| Production prompt and mail templates (`templates/{mail,hyperion,iris}`, `prompts/*.st`, `.hbs`) | ○ | ○ | n/a | ○ (excluded from Sonar along with exercise templates) | ● | n/a | n/a | ○ | n/a | ○ | n/a |
| Exercise templates (Swift, Kotlin, Rust, Go, …, ~5k LOC) | ○ | ◐ CodeRabbit swiftlint/golangci (PR diffs) | ○ | ○ | ● | n/a | n/a | n/a | n/a | n/a | ● image-sync check; ○ Renovate (ignored) |

¹ Gitleaks scans the whole git history, so every tracked file type is covered. It fails only on new commits, and only in the separate `security-scans` workflow.
² Prettier's `src/{main/webapp,test}/**` glob includes `src/test/playwright/**/*.ts`, and `.prettierignore` does not exclude it. The tooling paths in the next row are outside the glob.

---

## 5. Gaps and overlaps

### 5.1 Languages and file types with no or weak analysis

1. **Python: about 22k LOC with no blocking linter, formatter, type checker or security scan.**
   - What exists: CI runs unit tests and `--self-test` for several scripts (e.g. `ci-workflows.yml:99`, `ci-dead-code.yml:51`), and CodeRabbit comments with `ruff` (`.coderabbit.yaml:180-181`).
   - What is missing: Bandit and Pylint were Codacy engines (`.codacy.yaml:90-100,133-136`) and are inactive. Codacy also excluded `supporting_scripts/**` from Bandit anyway. Sonar excludes `supporting_scripts/**` (`gradle/sonar.gradle:42`), and CodeQL runs `java, javascript` only (`ci-codeql.yml:60`).
   - The repo has no `pyproject.toml`, `ruff.toml`, `mypy.ini` or `.flake8`.
   - The policy in `AGENTS.md` ("Everywhere") freezes Python in place, but the 71 supporting scripts include required gates: `check_dead_code.py`, the docs checkers and `verify_schema.py`.

2. **Tooling JavaScript (~160 `.mjs`/`.cjs`/`.js` files, ~28k LOC) is not linted or format-checked.**
   - Root ESLint ignores `supporting_scripts/`, root `*.js`/`*.mjs` and `.github/` (`eslint.config.mjs:129,149,168-169`). `pnpm run lint` targets only `src/main/webapp src/test/javascript` + TUM AET UI (`package.json` `lint`).
   - So `config/eslint/rules/*.mjs` (the custom rules themselves), `supporting_scripts/**/*.mjs` and `.github/scripts/*.{js,cjs}` are covered only by their `node --test` suites and by advisory CodeQL. Nor does `prettier:check` include them.
   - This matters more now that AGENTS.md makes `.mjs` the mandated language for new tooling.

3. **Shell is checked selectively.**
   - ShellCheck runs on 10 hand-listed files (`ci-workflows.yml:32-33,38,102`) out of 56 non-template `.sh`, and only when the `workflows` area changes.
   - actionlint's shellcheck integration, which would lint every `run:` block in the 49 workflows (8,750 LOC), is explicitly disabled (`ci-workflows.yml:119-131`).
   - E2E and deployment scripts (`supporting_scripts/e2e/*.sh`, `supporting_scripts/playwright/*.sh`, `supporting_scripts/security/*.sh`, `skills/browser-qa/*.sh`) get no static check. No `shfmt` either.

4. **Containers and compose files.**
   - The 8 Dockerfiles get only an advisory Trivy config scan (`security-scans.yml:155-163`, `exit-code: '0'`) and CodeRabbit hadolint comments.
   - The 50 Docker Compose files under `deployment/docker/` get no lint or misconfiguration scan. CodeRabbit filters out all `*.yml` (`.coderabbit.yaml:93-94`), and Sonar's sources exclude `deployment/`.
   - No built image is scanned for CVEs (no `trivy image` or `grype`).

5. **Groovy and Jenkins have no analysis at all.** That means 23 Jenkins pipeline templates plus `deployment/docker/jenkins/*.groovy`. CodeNarc was a Codacy engine and even there excluded both locations (`.codacy.yaml:121-128`). Jenkins is slated for removal (`REMOVE_IN_ARTEMIS_11` markers, `gradle/jacoco.gradle` comment), which may justify this.

6. **YAML in general.**
   - Only the workflows (actionlint) and Helm (helm lint and kubeconform) are validated.
   - Spring `application*.yml` (17 files), compose files, `renovate.json`, `.coderabbit.yaml` and `.codacy.yaml` get no schema or lint check. No `yamllint` runs on this repo; `yamllint` and `ansible-lint` in `.github/python-dependencies/requirements.in` are for the Artemis-Ansible environment.
   - `config/openapi/openapi.yaml` (9.9k LOC) has no Spectral-style lint and no regeneration-drift check in CI. Only its version string is checked (`ci-version-consistency.yml:24`).

7. **MDX documentation (224 pages, 47k LOC).** The custom docs checkers (§3) are strong on drift. There is no markdownlint, Vale, cspell or link-check in CI, only CodeRabbit's advisory markdownlint and LanguageTool (`.coderabbit.yaml:183-198`). `check_terminology.py` is a single-rule, Vale-like policy.

8. **Production assets hidden by the blanket template exclusion.**
   - `src/main/resources/templates/**` is excluded from Sonar (`gradle/sonar.gradle:31`), from Codacy (`.codacy.yaml:49-50`), from Prettier (`.prettierignore`: `src/main/resources`), from ESLint (`eslint.config.mjs:156`) and from Renovate (`renovate.json`).
   - The intent is "exercise starter code". But the directory also holds **production** Thymeleaf mail templates (`templates/mail/`, 45 files), Iris and Hyperion Handlebars and Markdown prompt templates, `error.html` and the account and data-export templates.
   - The 69 `.st` prompt files in `src/main/resources/prompts/` are inside Sonar's sources, but Sonar has no analyser for them.
   - Net effect: production HTML email templates have **zero** analysis (no HTML lint, no a11y, no XSS-oriented check).

9. **Exercise templates in 15+ languages** get no repo-level analysis beyond `check_exercise_image_sync.py`, `test_template_test_requirements.py` and CodeRabbit's swiftlint and golangci-lint comments. This is deliberate (`.codacy.yaml:8-22`). They are shipped to students, though, so broken or insecure scaffolding (e.g. template `build.gradle`, Jenkinsfiles, `run.sh`) reaches users. Renovate ignores them too.

10. **CSS in the application.** 424 files and 31k LOC get Prettier only in CI. `pnpm run stylelint` covers them (`package.json:190`), but CI runs only `tum-aet-ui:stylelint` (`ci-quality.yml:124-126`). Pre-commit does not run Stylelint either (`config/lint-staged.config.cjs:2`).

11. **Java depth.**
    - Rules: Checkstyle runs only 4 TreeWalker rules plus 2 regexes. PMD (131 curated Java rules in `config/pmd/ruleset.xml`) is dormant. Modernizer is non-failing and not run in CI. On whole-codebase bug-pattern analysis, Java therefore relies entirely on Sonar (new code only) and advisory CodeQL.
    - Nullness: there is **no Error Prone, NullAway, SpotBugs or Checker Framework**, although the project standardised on JSpecify `@NonNull`/`@Nullable`. ArchUnit `testNullnessAnnotations` (`ArchitectureTest.java:739`) enforces *which* annotation is used, not null safety. `checkstyle.xml:38-46` even justifies the `requireNonNull` ban with "where a reader and a static analyser both see it", but no nullness analyser runs.

12. **Dependency vulnerability scanning of the server.**
    - OSV scans only `pnpm-lock.yaml` and is advisory (`security-scans.yml:131-133`), contrary to its header (`:6`).
    - `src/test/playwright/pnpm-lock.yaml` and `documentation/pnpm-lock.yaml` are not OSV-scanned in CI. Scorecard covers some of this weekly.
    - The CycloneDX SBOM is built on releases but not scanned.
    - The OWASP dependency-check plugin is configured but never run in CI.
    - Java CVE detection therefore rests on GitHub Dependabot alerts (fed by `dependency-submission.yml`) and possibly Mend (`.whitesource`). Neither gates PRs in a way visible from the repo.

13. **Dead code outside Java classes and TS files.** knip runs in `--include files` mode only (`ci-dead-code.yml:77-84`): no unused exports, no unused dependencies (`knip.json:30-37` excludes them), no unused i18n keys, no unused CSS. Python and `.mjs` tooling have no dead-code checks.

14. **Complexity and duplication** are measured only by Sonar, on new code, in `sonar.sources`. Tests, Playwright, tooling and Python have no duplication or complexity signal. The custom ratchets (`analyze_java_files.py`, `find_slow_queries.py`) are Java-only.

### 5.2 Overlaps and redundancy

| Overlap | Where | Assessment |
|---|---|---|
| **SonarQube Cloud vs CodeQL vs Semgrep** (Java and TS SAST) | `ci-sonar.yml` (REQ), `ci-codeql.yml` (ADV), `security-scans.yml` (FAIL-SEP, 5 custom rules) | Complementary in practice. Sonar is the gate, CodeQL is the deeper advisory taint analysis, and Semgrep holds project-specific rules. CodeQL compiles Java a second time (`ci-codeql.yml:71-72`) after `ci-build`, which costs about 45 minutes of runner time, and gates nothing |
| **Sonar vs Codacy** | `gradle/sonar.gradle:1-23` vs `.codacy.yaml:28-46` | Codacy is disabled, and its file is kept "in sync" with Sonar's exclusions by convention. That is maintenance cost with no runtime value. `.bestpractices.json:109` still cites Codacy OpenGrep and PMD as SAST evidence |
| **PMD ruleset vs Sonar Java rules** | `config/pmd/ruleset.xml` | Sonar subsumes most PMD errorprone, design and codestyle rules. The PMD file is effectively an orphan |
| **Prettier run twice on TS/HTML** | `prettier:check` (`ci-quality.yml:119`) and the `prettier/prettier` ESLint rule (`eslint.config.mjs:238,704`) | Redundant work. The ESLint-embedded Prettier is the slow path that typescript-eslint docs advise against |
| **Modifier order enforced twice** | Spotless custom step (`spotless.gradle:60-86`) and Checkstyle `ModifierOrder` (`checkstyle.xml:37`) | Harmless duplication |
| **Wildcard imports** | Spotless "Refuse wildcard imports" (`spotless.gradle:34-41`), the CodeRabbit instruction `java:avoid_star_imports` (`.coderabbit.yaml:143`), `.editorconfig` IntelliJ settings | Fine |
| **CodeRabbit biome vs ESLint + Prettier** | `.coderabbit.yaml:199-200` | Biome's defaults (formatter and lint) differ from the repo's ESLint and Prettier config (printWidth 180, 4 spaces), so it can produce contradictory review comments. CodeRabbit's phpstan (`:205-207`) targets a language that does not exist in the repo |
| **Action pinning** enforced three ways | `check_action_pinning.py` (REQ), Renovate `helpers:pinGitHubActionDigests`, Scorecard Pinned-Dependencies | Intentional defence in depth |
| **Dependency vulnerability sources** | Dependabot alerts, Mend (`.whitesource`), OSV (client only), OWASP dependency-check (unused), Scorecard osv | Fragmented, and none is the PR gate for Java CVEs. Consolidation candidate |
| **Coverage** | JaCoCo per-module floors (REQ), Vitest floors (REQ), client module coverage (REQ), Sonar new-code coverage (REQ), PR coverage table | Several overlapping coverage gates. Out of scope for linting, but it adds to CI weight |
| **Duplicated exclusion lists** | `.codacy.yaml`, `gradle/sonar.gradle:29-45`, `.github/codeql/codeql-config.yml`, `ci.yml` path filters, `.prettierignore`, `eslint.config.mjs` ignores | Each has comments saying "keep in sync with X". This is a maintenance hazard that also produced the over-broad `templates/**` exclusion (5.1 #8) |

### 5.3 Places where the documentation and the configuration disagree

- `documentation/docs/developer/code-quality-analysis.mdx:13-19` says `ci-quality.yml` runs Modernizer and Stylelint.
  - **Modernizer:** no workflow invokes it, and `failOnViolations = false` (`build.gradle:181`).
  - **Stylelint:** CI runs it only for TUM AET UI, and only when that area changes (`ci-quality.yml:124-126`).
- `.github/workflows/security-scans.yml:6` says OSV scans "the sbom of the server". The job (`:116-141`) scans `pnpm-lock.yaml` only.
- `.bestpractices.json:109` claims OpenGrep SAST via Codacy. Codacy is disabled.
- `nightly-security-scans.yml` runs weekly (`cron: '30 2 * * 3'`), not nightly.
- `config/checkstyle/checkstyle.xml:6` declares `fileExtensions="java, properties, xml"`, but the Gradle Checkstyle tasks only receive Java sources.

---

## 6. Implications for cross-language tooling (input for the other research slices)

These are observations, not recommendations.

- The gaps cluster in the **long tail**: Python, tooling JS, shell, Docker/compose, Groovy, YAML, MDX and production templates. Single-language tools cover each poorly, and collectively they are small (about 100k LOC). That is the profile a multi-language aggregator or meta-linter targets: something that runs ShellCheck, hadolint, ruff, yamllint, markdownlint and similar from one config, plus a SAST engine with many languages.
- Artemis **already uses two cross-language engines** with custom rules: Semgrep (5 rules, Java and TS only, `src/main` only) and CodeRabbit's ast-grep with essential rules only. The Checkstyle regex bans and some custom ESLint and Python checks are pattern rules that could move to one of these engines.
- Sonar is the de facto cross-language quality gate, but its `sonar.sources` (`gradle/sonar.gradle:90-95`) leave out `deployment/`, `.github/`, `supporting_scripts/`, `documentation/` and `src/test/playwright`. Widening the scope, or adding a second gate for those roots, is the lever with the fewest moving parts.
- Exclusion lists live in at least six places (5.2, last row). Any new whole-repo tool should get one shared ignore source, or it will repeat the `templates/**` mistake.
- CodeRabbit's `path_filters` (`.coderabbit.yaml:93-99`) currently stop its own hadolint, shellcheck and yamllint-style tooling from seeing any YAML or XML. That one-line fix is the cheapest option of all.

# 04: Single-language linters to add alongside a cross-language platform in Artemis

*Research date: 2026-11-27. Repository snapshot: `ls1intum/Artemis` @ `d8fc4519` (2026-11-27), read-only clone.*
*Scope: tools that cover one language or one file type. Cross-language platforms (Sonar, Semgrep, CodeQL, Qodana, MegaLinter, ast-grep) are covered in another report. They come up here only where a specialist plugs into them.*

---

## 0. TL;DR

1. **Artemis already writes JSpecify nullness annotations but nothing checks them.** About 940 main-source files import `org.jspecify.annotations.Nullable`, about 300 import `NonNull`, and exactly one uses `@NullMarked`. There is no Error Prone or NullAway. **NullAway in JSpecify mode** is the best-value Java addition. It is what Spring Framework 7 and Spring Boot 4 themselves recommend, and Artemis already compiles with a JDK 25 toolchain, which is the JDK NullAway's JSpecify mode wants.
2. **The PMD ruleset is not run in Artemis' own CI and has partly stopped working.** `config/pmd/ruleset.xml` has no Gradle `pmd` task. Only Codacy consumes it. Checked against the PMD 7.30 rule catalogue, **17 of its rule references no longer exist in PMD 7** (the `Empty*Stmt` family, `DuplicateImports`, `DontImportJavaLang`, `BooleanInstantiation`, `MissingBreakInSwitch`, `ExcessiveMethodLength`, …) and 4 more are deprecated. Despite this, `.bestpractices.json` cites the ruleset as evidence of static analysis. Either migrate it to PMD 7 and run it in Gradle with SARIF, or drop it.
3. **About 50 workflows, ~10 of them on `pull_request_target`/`workflow_run`, plus self-hosted deploy runners, are checked by actionlint only, with its ShellCheck integration turned off.** **zizmor** (with SARIF upload) is the clearest gap. It costs little and the repository is public, so code scanning is free.
4. **Some code is linted by nobody.** Codacy's repository-wide exclusion floor removes `supporting_scripts/**`. That directory holds about 70 Python files and about 45 shell scripts that run in CI. CI shellchecks about 10 of the shell scripts and lints none of the Python. **Ruff** (lint + format) and **ShellCheck on every script** are both quick to add.
5. **On the TypeScript side, add type-aware rules, not new linters.** ESLint 10 already runs typed linting (`parserOptions.project`) and has 24 custom local rules. The gaps are rule choices: `no-misused-promises`, `await-thenable`, `switch-exhaustiveness-check`, `prefer-nullish-coalescing`, and so on. The other gap is RxJS: about 1,760 `.subscribe(` calls in production code are linted only by Artemis' own `enforce-cleanup-on-destroy` rule. **eslint-plugin-rxjs-x** covers this. **Biome and Oxlint cannot replace angular-eslint for Angular templates** in late 2026 and are not worth adopting yet.
6. **Several scans already run but are easy to miss.** The Trivy config scan, OSV-Scanner (client lockfile only) and gitleaks history scans write table output to artifacts with `exit-code: 0`. Uploading SARIF to GitHub code scanning would make them visible at almost no cost.
7. **Java dependencies are invisible to OSV-Scanner** because there are no Gradle lockfiles or `verification-metadata.xml`. Close the gap with **dependency-review-action**, which can already use the submitted Gradle dependency graph, and/or **Grype on the CycloneDX SBOM** that `gradle/sbom.gradle` already produces.

The prioritized table is in §11.

---

## 1. What Artemis already has (verified in the clone)

| Area | Present today | How it is enforced | Gaps noticed |
|---|---|---|---|
| Java format | Spotless 8.x with the **Eclipse 4.34** formatter + custom regex steps (wildcard imports, modifier order, javadoc stubs) | `spotlessCheck` in `ci-quality.yml`. Pre-commit runs `spotlessApply -PratchetFrom=develop` | none |
| Java style | Checkstyle **14.4.0**, minimal config (`JavadocMethod`, `MissingJavadocMethod`, `ModifierOrder`, `NeedBraces`, regex rules), separate test config | `checkstyleMain`/`checkstyleTest` in CI, `maxErrors = 0` | Mostly documentation rules. No SARIF |
| Java bug patterns | **PMD ruleset (157 `<rule>` entries)** in `config/pmd/ruleset.xml` | **Not in Gradle or CI.** Only Codacy reads it | 17 rules removed in PMD 7, 4 deprecated (see §2.4) |
| Java nullness | `org.jspecify:jspecify:1.0.1` dependency. About 940 files use `@Nullable` | **None** | No NullAway/Error Prone, a single `@NullMarked` |
| Java architecture | ArchUnit 1.5.1, 41 test classes (module boundaries, security, Jackson, websocket topics, unused methods, …) | `test -DincludeTags=ArchitectureTest` in CI | none (strong) |
| Legacy-API detection | Modernizer Gradle plugin **1.15.0**, `failOnViolations = false` | **Not run in CI** | The plugin is at 2.0.0 with a new plugin id |
| Gradle hygiene | `nebula.lint` (only `dependency-parentheses`), ben-manes versions, custom `verifyDependencyFamilies`, `verifyRuntimeClasspathHygiene`, `verifyBuildscriptClasspathPins`, OWASP dependency-check plugin, CycloneDX | The custom tasks run in CI. dependency-check and lintGradle do not | No unused/undeclared-dependency analysis |
| TS/Angular | ESLint **10.14** flat config, typescript-eslint **8.72**, angular-eslint **22.8** (TS + template + template a11y), storybook plugin, **24 custom local rules**, typed linting via `project:` | `pnpm run lint` in CI | `no-unsafe-*` off, only a handful of type-aware rules on, no RxJS plugin |
| TS compiler | `strict`, `noImplicitReturns`, `noImplicitOverride`, `noUnusedLocals`, `noFallthroughCasesInSwitch`, Angular `strictTemplates`, `strictUnknownElements`, … | `tsc`, `ng build` | Missing `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature` (all optional) |
| CSS | Stylelint **18** (`stylelint-config-standard`, `-html`) | CI runs only `tum-aet-ui:stylelint`. **Main-app CSS (about 480 files) is linted only by Codacy** | `pnpm run stylelint` is not in CI |
| Dead code | knip 6.44 (`--include files`), custom Python dead-code checker, ArchUnit unused-method test | `ci-dead-code.yml` | none |
| i18n | Custom `translation_file_checker.py` (en/de key parity) | `ci-translation.yml` | Does not check for unused keys or keys used in code but missing from the JSON |
| Python | Nothing in CI. Codacy has Bandit/Pylint engines but excludes `supporting_scripts/**` and templates | none | About 70 non-template `.py` files are not linted at all |
| Shell | ShellCheck on about 10 named scripts (`ci-workflows.yml`). Codacy ShellCheck excludes `supporting_scripts` | partial | About 45 scripts not checked. actionlint runs with `-shellcheck=` |
| GH Actions | actionlint 1.7.12, a custom SHA-pinning checker, Scorecard | CI | No zizmor/poutine (security-specific) |
| IaC | Helm `helm lint` + render + **kubeconform**. Trivy `config` (HIGH/CRITICAL, **exit-code 0, table artifact**). Codacy Checkov/Trivy | partial | No hadolint, no SARIF |
| Secrets/SCA | gitleaks (PR range), OSV-Scanner (`pnpm-lock.yaml` only, advisory), OWASP dep-check (local), Renovate, Gradle dependency submission, Mend, CodeQL, Sonar, Codacy (Opengrep/Semgrep), custom Semgrep rules | mixed | No dependency-review-action. Java deps not in OSV |
| Liquibase | Custom `verify_schema.py` (layout, unbounded text, migrations with data on Postgres/MySQL) | `ci-liquibase.yml` | Strong custom checks. No generic SQL migration-safety linter |
| Docs | Docusaurus (about 225 MDX files), ESLint for docs TS, several custom Python doc-consistency checkers, `check_terminology.py` | CI | No markdown/MDX lint, no spell checker |

Codacy's `.codacy.yaml` states that the floor excludes **`supporting_scripts/**`, `src/test/**`, templates and stories for every engine**. This is the main reason for the Python and shell gaps above.

---

## 2. Java (6.5k files, Java 25 toolchain, Gradle 9.9.2, Spring Boot 4.2)

### 2.1 Error Prone + NullAway + JSpecify: **High**

| | |
|---|---|
| Latest | Error Prone **2.53.0** (2026-11-18), NullAway **0.14.4** (2026-11-16), JSpecify **1.0.1**, `net.ltgt.errorprone` Gradle plugin **5.2.0** (2026-10-30), `net.ltgt.nullaway` plugin |
| Java 25 | Error Prone has required **JDK 21+ to run** since 2.43.0 ([release notes](https://github.com/google/error-prone/releases/tag/v2.43.0)). On JDK 21, 2.46.0+ needs `-XDaddTypeAnnotationsToSymbol=true`. On JDK 25 it is not needed. NullAway now tests on JDK 27 and has workarounds for pre-JDK-25 limitations ([NullAway releases](https://github.com/uber/NullAway/releases)). The Spring team's guidance is that NullAway's JSpecify mode needs a recent javac and **Java 25 is recommended** ([Spring blog, "Null-safe applications with Spring Boot 4"](https://spring.io/blog/2025/11/12/null-safe-applications-with-spring-boot-4)). |
| Speed | Runs inside `javac`. The usual overhead is about 10–30% of compile time (my estimate from experience, not measured on Artemis). There is no separate analysis pass. |
| SARIF | No native SARIF. Findings are compiler errors or warnings, so they fail `compileJava`, which is the strongest possible gate. |
| Aggregators | Not in MegaLinter, Trunk or Qlty. It is a compiler plugin and belongs in Gradle. |

**What it adds:** Artemis already pays for annotating about 940 files with `@Nullable`, but nothing checks the annotations. NullAway turns them into compile errors on unchecked dereferences, a `@Nullable` value returned from a non-null method, and nullable values passed to Spring 7 APIs (Spring Framework 7 is fully JSpecify-annotated). Error Prone's default ERROR-level checks, such as `MissingCasesInEnumSwitch`, `ReturnValueIgnored`, `StreamResourceLeak`, `MustBeClosedChecker`, `FormatString` and `ComparisonOutOfRange`, overlap little with PMD, Checkstyle and Sonar.

**Adoption recipe** (modeled on [sdeleuze/jspecify-nullaway-demo](https://github.com/sdeleuze/jspecify-nullaway-demo)):
```groovy
plugins { id "net.ltgt.errorprone" version "5.2.0"; id "net.ltgt.nullaway" version "<latest>" }
dependencies {
    errorprone "com.google.errorprone:error_prone_core:2.53.0"
    errorprone "com.uber.nullaway:nullaway:0.14.4"
}
nullaway { onlyNullMarked = true; jspecifyMode = true }
tasks.withType(JavaCompile).configureEach {
    options.errorprone {
        disableWarningsInGeneratedCode = true
        excludedPaths = ".*/build/generated/.*"
        nullaway { error() }
        // phase 1: keep EP's default ERROR checks, demote/disable noisy WARNINGs
    }
}
```
- **Ratchet by module.** Add `@NullMarked` in `package-info.java` one Artemis module at a time (`de.tum.cit.aet.artemis.<module>`). With `onlyNullMarked = true`, code that is not yet marked is ignored, so the build stays green. Start with leaf modules such as `atlas` or `iris`. Optionally, later add an ArchUnit test, or EP's `RequireExplicitNullMarking`, that requires every package to be marked.
- Tests: keep `compileTestJava` without NullAway at first. Mockito and AssertJ produce noise.
- **Risk:** low for build stability while code is unmarked. Effort is moderate to high per module, because existing annotations are probably inconsistent. Hibernate entity fields and JPA lazy loading need `@Nullable` or `@SuppressWarnings("NullAway.Init")` decisions.
- New in 2026: NullAway 0.14.x adds the `JSpecifyUnrecognizedAnnotationLocation` checker (0.14.2), JSpecify JDK models (`jspecify-jdk.astubx`), and much better generics inference. Error Prone 2.5x adds `ValueClassEquals` (Valhalla) and `RequireNonNullRefactoring`.

### 2.2 SpotBugs + Find Security Bugs: **Medium**

| | |
|---|---|
| Latest | SpotBugs **4.10.5** (2026-10-12), Gradle plugin **6.5.15** (2026-11-26), Find Security Bugs **1.14.0** (**2025-06-17**, no release in 17 months) |
| Java 25 | SpotBugs CI builds on JDK 25, with fixes for Java 25 fat-jar initialization and Java 26 `java.applet` removal ([SpotBugs releases](https://github.com/spotbugs/spotbugs/releases)). Compatibility of FindSecBugs 1.14 with SpotBugs 4.10: **not verified** (it is a detector plugin and usually keeps working across 4.x). |
| Speed | Bytecode analysis of about 6.5k classes. Expect several minutes and 2–4 GB heap. Run it as a separate CI job, not in pre-commit. |
| SARIF | The Gradle plugin has native `reports { sarif { required = true } }` (from my knowledge of the plugin; not re-verified this session). |
| Aggregators | **Not** in MegaLinter, Trunk or Qlty (it needs compiled classes). |

**What it adds:** bytecode-level bug patterns that source analyzers miss or overlap with, such as inconsistent synchronization, `equals`/`hashCode` contracts, serialization, ignored return values and some resource leaks. FindSecBugs overlaps heavily with **CodeQL Java + Sonar + Opengrep**, which Artemis already runs. Its unique value is small in this stack.
**Recommendation:** Medium, run on demand or nightly with an exclude-filter baseline (`spotbugs-exclude.xml`) and SARIF upload. Expect high initial noise with Spring/JPA (`EI_EXPOSE_REP*`, `SE_BAD_FIELD`), so suppress those categories from day one. Skip FindSecBugs unless CodeQL coverage turns out to be inadequate. Note that SpotBugs' `@Nullable` checks do not understand JSpecify generics. If NullAway is adopted, disable the `NP_*` detectors to avoid conflicting signals.

### 2.3 PMD 7: **High (migrate and run, or drop it)**

| | |
|---|---|
| Latest | **PMD 7.30.0, released 2026-11-27 (today)**, adds Java 27 support. Earlier 7.x releases added Java 26, and Java 25 has been supported for a while ([PMD releases](https://github.com/pmd/pmd/releases)). |
| Speed | Source-based, about 1–3 min for 6.5k files with incremental cache. |
| SARIF | `pmd check -f sarif`. Gradle's `pmd` plugin produces XML/HTML; for SARIF, use the CLI or a `pmd` Gradle task with `ruleSetFiles` plus a SARIF renderer (not verified whether Gradle 9.9 exposes a SARIF report for PMD). |
| Aggregators | MegaLinter (`JAVA_PMD`), Trunk (`pmd`), Qlty (`pmd`), Codacy, Sonar (via import). |

**Finding (verified):** I compared Artemis' `config/pmd/ruleset.xml` against PMD 7.30's `category/java/*.xml`:
- **No longer present in PMD 7 (17):** `performance/BooleanInstantiation`, `codestyle/DontImportJavaLang`, `codestyle/DuplicateImports`, `errorprone/ImportFromSamePackage` (all replaced by `UnnecessaryImport` / `PrimitiveWrapperInstantiation`), `errorprone/EmptyFinallyBlock`, `EmptyIfStmt`, `EmptyInitializer`, `EmptyStatementBlock`, `EmptyStatementNotInLoop`, `EmptySwitchStatements`, `EmptySynchronizedBlock`, `EmptyTryBlock`, `EmptyWhileStmt` (replaced by `EmptyControlStatement` / `UnnecessarySemicolon`), `errorprone/MissingBreakInSwitch` (replaced by `ImplicitSwitchFallThrough`), `design/ExcessiveClassLength`, `design/ExcessiveMethodLength` (replaced by `NcssCount`), `design/SimplifyBooleanAssertion` (replaced by `SimplifiableTestAssertion`).
- **Deprecated (4):** `AvoidCatchingGenericException`, `DefaultLabelNotLastInSwitchStmt`, `NonCaseLabelInSwitchStatement`, `UseArrayListInsteadOfVector`.
- The file's comments reference PMD 6.40 docs. Depending on Codacy's PMD engine version (not verified), these rules either error out or are silently ignored.

**Recommendation:** run PMD 7 in Gradle (`id "pmd"`, `toolVersion = "7.30.0"`, `ruleSetFiles = files("config/pmd/ruleset.xml")`, `ruleSets = []`). Migrate the removed rules using the [PMD 7 migration guide](https://docs.pmd-code.org/latest/pmd_userdocs_migrating_to_pmd7.html), and start with `ignoreFailures = true` plus SARIF upload. Then turn on failure for new findings. Effort is small. Noise is moderate, since the ruleset was evidently tuned against Codacy results already.

### 2.4 Checkstyle: **already present, keep it**
Checkstyle 14.4.0 (2026-10-31) is current. It handles Javadoc and brace rules, which Spotless's Eclipse formatter does not. Optional: enable the Gradle Checkstyle SARIF report (Gradle 8+ supports `reports { sarif }`; I believe this needs Checkstyle ≥ 10.3.3, not re-verified) and upload it. Don't expand Checkstyle into style rules that the formatter already enforces. Included in MegaLinter and Qlty, but not in Trunk's linters directory.

### 2.5 Formatters: google-java-format 2.0 / Palantir: **Low (do not switch)**
- **google-java-format 2.0.0 (2026-10-30)** is new this year. It has a new layout engine, keeps a trailing lambda argument on the call line (issue #19), adds a `--cleanup` pass on by default, `--max-line-length`, and value-class support (JEP 401) ([release](https://github.com/google/google-java-format/releases/tag/v2.0.0)). The release notes themselves warn that it "reformats more existing code than a typical release". Palantir Java Format is at 2.102.0.
- Artemis' Eclipse profile plus custom Spotless steps works and is enforced. Switching would rewrite most of 6.5k files and break `git blame` (mitigated with `.git-blame-ignore-revs`) for little linting value. **Not recommended** unless the team wants opinionated, no-config formatting. GJF is in Trunk and Qlty, not MegaLinter.

### 2.6 OpenRewrite: **Medium (use it as a migration tool, not a CI gate)**
- Latest `rewrite` **8.119.0**, `rewrite-spring` **6.68.0**, Gradle plugin **7.44.1**. `rewrite-spring` ships `spring-boot-40.yml`, `spring-boot-40-modular-starters.yml` and `spring-boot-41-properties.yml` recipes (seen in the repo tree). Check for a 4.2 recipe when upgrading.
- **Licensing:** several recipe modules (`rewrite-spring`, `rewrite-static-analysis`, `rewrite-migrate-java` report a non-SPDX "Other" license) are under the Moderne Source Available License. Per the [licensing FAQ](https://docs.openrewrite.org/licensing/openrewrite-licensing), "Open-source projects can run the Apache-licensed recipes and the Moderne Source Available recipes on their own code." That is fine for Artemis.
- Use it for Boot 4.x minor upgrades, `UpgradeToJava25` idioms (pattern matching, `SequencedCollection`, …), JUnit/AssertJ best practices, and one-off `rewrite-static-analysis` fixes ahead of turning on PMD/EP rules. Run it on demand (`./gradlew rewriteDryRun`) and do not make it a gate. Not in any aggregator.

### 2.7 ArchUnit / Spring Modulith / jMolecules: **Low (already strong)**
- ArchUnit 1.5.1 (2026-09-25) is current, and Artemis has 41 bespoke architecture test classes. That is far more tailored than Modulith's generic verification.
- **Spring Modulith 2.2.0** (2026-11-19) `ApplicationModules.of(ArtemisApp.class).verify()` would infer modules from the `de.tum.cit.aet.artemis.<module>` top-level packages, which matches Artemis' layout. It would mainly add **generated module documentation** (C4/PlantUML canvases) and named-interface declarations. That overlaps with `supporting_scripts/generate_architecture_diagrams.py`. Low priority.
- jMolecules 2.0.1 (Nov 2025): DDD annotations plus ArchUnit rules. Low value without a DDD vocabulary in the codebase.
- Suggestion: use `FreezingArchRule` (ArchUnit's baseline store) to ratchet new rules instead of allow-lists.

### 2.8 Modernizer: **Low (fix or remove)**
- The Gradle plugin is **2.0.0** (2026-08-16). It has a new id `io.github.andygoossens.modernizer`, supports the configuration cache, and shows a warning for the old `com.github...` id. Underlying modernizer-maven-plugin **3.5.0** (2026-07-22) adds Java 25/26 violations, Commons-IO/Lang 3 and Guava `Files` rules, and suppression in `@Generated` code ([release](https://github.com/gaul/modernizer-maven-plugin/releases)).
- Artemis runs 1.15.0 with `failOnViolations = false`, and it is **not in CI**. Either upgrade to 2.0.0 and gate it, or remove it. OpenRewrite's migrate-java recipes and Error Prone cover much of the same ground.

### 2.9 Gradle Dependency Analysis plugin (DAGP): **Medium**
- **3.20.4** (2026-11-16), tested against Gradle 9.9.1 ([releases](https://github.com/autonomousapps/dependency-analysis-gradle-plugin/releases)).
- `./gradlew buildHealth` reports unused dependencies, used-but-transitive dependencies, wrong configuration (`implementation` vs `runtimeOnly` vs `compileOnly`) and unused annotation processors. This replaces the stale `lintGradle` comment ("Find unused dependencies"); nebula.lint is configured only for `dependency-parentheses`. It fits the dependency-hygiene work in `gradle/dependency-hygiene.gradle`.
- Noise: Spring Boot starters are flagged as "unused" because they are aggregators. Configure `structure { bundle(...) }` or ignore `*-starter-*`. Run it on demand or weekly, not on every PR.

### 2.10 Java summary

| Tool | Version (2026-11) | Java 25 | SARIF | MegaLinter / Trunk / Qlty | Priority |
|---|---|---|---|---|---|
| NullAway (JSpecify mode) | 0.14.4 | ✅ (recommended JDK) | ✗ (compiler) | ✗/✗/✗ | **High** |
| Error Prone | 2.53.0 | ✅ (needs JDK ≥ 21) | ✗ | ✗/✗/✗ | **High** (with NullAway) |
| PMD 7 (migrated ruleset) | 7.30.0 | ✅ 25/26/27 | ✅ | ✅/✅/✅ | **High** (cheap fix) |
| SpotBugs (+FindSecBugs) | 4.10.5 (+1.14.0) | ✅ (FSB unverified) | ✅ | ✗/✗/✗ | Medium/Low |
| DAGP | 3.20.4 | ✅ | ✗ (text/JSON) | ✗ | Medium |
| OpenRewrite | 8.119 / spring 6.68 | ✅ | ✗ | ✗ | Medium (migration tool) |
| Modernizer | 2.0.0 / core 3.5.0 | ✅ | ✗ | ✗ | Low |
| Spring Modulith verify | 2.2.0 | ✅ | ✗ (test) | ✗ | Low |
| GJF 2.0 / Palantir | 2.0.0 / 2.102.0 | ✅ | n/a | ✗/✅/✅ | Low (don't switch) |

---

## 3. TypeScript / Angular (4.9k TS, 1k templates, Angular 22.3, TS 6.0.3, ESLint 10.14)

### 3.1 typescript-eslint type-aware rules: **High**
- Version **8.74.0** (2026-11-23). Artemis is on 8.72.2. **Supported TypeScript range: `>=4.8.4 <6.1.0`.** ESLint `^8.57 || ^9 || ^10` ([dependency versions](https://typescript-eslint.io/users/dependency-versions/)). Artemis' TS 6.0.3 is at the top of that range. **TypeScript 7 (the Go-native compiler) is not supported** by typescript-eslint, and `eslint-plugin-rxjs-x` has the same `<6.1.0` peer range. **This will block upgrading to TS 7**, so watch the typescript-eslint roadmap. (Late-2026 context: Oxlint's type-aware mode already runs on TS 7.0/7.1 internals; see §3.4.)
- Artemis uses `parserOptions.project: [...8 tsconfigs]`. The docs now call **`projectService: true`** "our recommended option" ([typed linting](https://typescript-eslint.io/getting-started/typed-linting/)). It usually lowers memory use and fixes "file not included in project" errors. That matters because Artemis runs ESLint with `--max-old-space-size=8192`.
- Artemis extends `tsPlugin.configs.recommended` (not `recommendedTypeChecked`) and opts into `restrict-template-expressions`, `restrict-plus-operands`, `no-base-to-string`, `no-unnecessary-type-assertion`, `no-deprecated` (warn) and `no-floating-promises` (production only).
- **Suggested ratchet** (production code first, then specs). These rules find real bugs and have low noise:
  - `no-misused-promises` (async handlers in `subscribe`, `addEventListener`, Angular outputs), `await-thenable`, `require-await` / `return-await`
  - `switch-exhaustiveness-check` (pairs with angular-eslint `require-switch-default` already on), `no-unnecessary-condition` (**noisy** without `noUncheckedIndexedAccess`; do it later)
  - `prefer-nullish-coalescing`, `prefer-optional-chain`, `no-unnecessary-boolean-literal-compare`, `no-redundant-type-constituents`, `no-duplicate-type-constituents`
  - `no-unsafe-*` (5 rules, currently off): turn them on per folder, since `no-explicit-any` is already an error in production code.
- Effort: medium (autofix covers most stylistic rules). Use per-folder `files` blocks as the ratchet, which the config already does.

### 3.2 angular-eslint: **already present, a few additions**
- 22.8.0 (2026-11-18) is current. Template a11y (`templateAccessibility`) and signals rules (`no-uncalled-signals`, `reactive-context-must-read-signal`, `computed-must-return`, `prefer-service-decorator`, …) are already on.
- Possible additions: `@angular-eslint/template/no-call-expression` (performance; noisy with signals, so allow signal reads), `template/use-track-by-function` (now `@for` requires `track`, so it mostly doesn't apply), `template/no-inline-styles`, `template/prefer-ngsrc` (NgOptimizedImage), `template/no-any` and `prefer-signals`/`prefer-output-readonly` from the TS rule set. `label-has-associated-control` and `elements-content` are **off**. Turning them on (with config for custom form components) would strengthen a11y.
- Artemis maintains a pnpm patch for `@angular-eslint/eslint-plugin@22.5.0` (`config/pnpm/patches`). Check whether 22.8 includes the upstream fix so the patch can be dropped.

### 3.3 RxJS: eslint-plugin-rxjs-x: **High/Medium**
- `eslint-plugin-rxjs-x` **1.0.7** (2026-11-23) is the maintained fork of cartant's `eslint-plugin-rxjs`. It supports flat config, has peer `eslint ^10.0.1`, `typescript <6.1.0` and `rxjs ^7.2` ([repo](https://github.com/JasonWeinzierl/eslint-plugin-rxjs-x)). `cartant/eslint-plugin-rxjs-angular` has had no commits since 2024-04. No maintained "rxjs-angular-x" fork found; Angular-specific checks are now mostly covered by angular-eslint (`no-implicit-take-until-destroyed`) and Artemis' own `enforce-cleanup-on-destroy` rule.
- Artemis has **about 1,760 `.subscribe(` calls in production client code**. The highest-value rules here are `no-unsafe-takeuntil`, `no-nested-subscribe`, `no-async-subscribe`, `no-ignored-error`, `no-floating-observables`, `no-misused-observables`, `no-exposed-subjects`, `no-unsafe-switchmap`, `no-sharereplay-before-takeuntil`, `no-subject-value`, `throw-error` and `no-implicit-any-catch`. Most need type information, which already exists.
- Noise: `no-ignored-error` will fire a lot. Start with the `recommended` set minus that rule, and ratchet.

### 3.4 Biome and Oxlint: **Low (watch; don't replace ESLint)**

| | Biome 2.6.9 (2026-11-24) | Oxlint 1.95.0 (2026-11-23) |
|---|---|---|
| Rules | Several hundred lint rules plus a formatter | **873 built-in rules** ([docs](https://oxc.rs/docs/guide/usage/linter.html)) |
| Type-aware | Limited, through its own inference | Yes, through `tsgolint` (TS 7.0 Go) or `tsrs` (Rust port of TS 7.1) |
| ESLint plugin API | No (GritQL plugins) | **JS plugins, alpha.** "Language plugins" (non-JS files) are only an open plan |
| Angular templates | HTML support is **opt-in**. Angular control-flow parsing landed (issue closed 2025-12), but there are **no angular-eslint-equivalent template rules**. Angular isn't even in the language-support table ([language support](https://biomejs.dev/internals/language-support/)) | Lints only `<script>` blocks of Vue/Svelte/Astro. **No Angular template linting**. `oxfmt` got a native Angular formatter in Nov 2026 |
| Output | `--reporter` incl. **sarif**, github, gitlab, junit, checkstyle, rdjson ([reporters](https://biomejs.dev/reference/reporters/)) | `--format` incl. **sarif**, github, gitlab, junit, checkstyle ([output formats](https://oxc.rs/docs/guide/usage/linter/output-formats.html)) |
| Aggregators | MegaLinter ✅, Trunk ✅, Qlty ✅ | MegaLinter ✗, Trunk ✅, Qlty ✅ (`oxc`) |

**Assessment:** Artemis' lint value comes from typed rules, angular-eslint template rules and **24 custom local rules** (signals, zoneless, Bootstrap/PrimeNG/Tailwind bans, navigation in guards, …). Neither Biome nor Oxlint can host those today, apart from Oxlint's alpha JS plugins. The only realistic speed play is **Oxlint as a fast pre-pass** with `eslint-plugin-oxlint`, which turns off overlapping ESLint rules. It saves some of the ESLint run time, but the type-aware ESLint program dominates. Re-evaluate when (a) Oxlint JS plugins are stable and can load `@angular-eslint/template-parser`, or (b) typescript-eslint's lack of TS 7 support forces a choice. Do **not** replace Prettier with Biome or oxfmt now. Prettier 3.10 works and the churn has no value.

### 3.5 Compiler flags: **Medium**
Candidates beyond `strict`: `noUncheckedIndexedAccess` (finds real `arr[i]`/`record[key]` undefined bugs but needs many `!`/`?.` edits; do it per project via a separate tsconfig), `exactOptionalPropertyTypes` (high churn with DTOs generated from OpenAPI, so **skip** that), `noPropertyAccessFromIndexSignature` (low value) and `noImplicitAny` (already on). If `noUncheckedIndexedAccess` lands, `@typescript-eslint/no-unnecessary-condition` becomes accurate.

### 3.6 Client architecture boundaries: **Medium**
- Today boundaries are enforced with `no-restricted-imports` blocks (foundation → shared-ui → editor layering, tum-aet-ui self-imports). The client folders mirror the server modules (`atlas`, `exam`, `quiz`, `iris`, `lecture`, …), but there is **no module-boundary check equivalent to the server's ArchUnit module tests**.
- Options:
  - **dependency-cruiser 18.9.0** (2026-11-22): rule file with `forbidden`/`allowed` path regexes, cycle detection, orphans and `--output-type err-html|dot|mermaid`. It can generate the architecture graphs Artemis already draws. It needs no ESLint integration, runs in about 30–90 s on 4.9k files (estimate), and is not in any aggregator. **Recommended.**
  - **eslint-plugin-boundaries 7.4.5**: element types plus rules inside ESLint, so violations appear in the editor. A good fit if the team prefers to keep everything in ESLint.
  - **Sheriff**: the `@softarc/sheriff-core` package is **deprecated, "Renamed to @sheriff-arch/sheriff-core"** (0.21.1, 2026-11-21). It is Angular-community-oriented and tag-based, but still 0.x, and the rename is a churn risk.
- **knip** (6.49.0) is current and well configured. **ts-prune is unmaintained** (last release 2021-12, and its own README points to knip). Do not adopt it. One improvement: knip currently excludes `dependencies`, `devDependencies`, `unlisted` and `unresolved`. Re-enabling `dependencies`/`unlisted` in report mode would catch package.json drift.

### 3.7 CSS/SCSS: Stylelint: **Medium (cheap CI fix)**
Stylelint **18.1.0** (2026-11-20). Artemis has 18.0. **Main-app CSS (about 480 `.css` files; there is effectively no SCSS left, just 1 file) is linted only by Codacy.** CI runs only `tum-aet-ui:stylelint`. Add `pnpm run stylelint` to the "Client Code Style" job. Consider `stylelint-config-standard` plus a Tailwind-aware config (`stylelint-config-tailwindcss` or similar) given Tailwind 4.3, and `stylelint-no-unsupported-browser-features` against `.browserslistrc`. Stylelint has no native SARIF; use the GitHub formatter or reviewdog. It is in MegaLinter, Trunk and Qlty.

### 3.8 HTML templates and a11y
- **html-validate 11.23.0** + `html-validate-angular` 9.0.0: validates content models, nesting, duplicate IDs and ARIA. Its overlap with `strictTemplates` + angular-eslint `templateAccessibility` is large, and Angular control flow (`@if`/`@for`) support in html-validate-angular is **not verified**. **Low.**
- **axe-core 4.14.1 / `@axe-core/playwright` 4.14.1**: a **runtime** a11y check inside the existing Playwright E2E suite. It finds what static template rules can't (contrast, computed names, focus order). No axe usage was found in the Playwright tests. A Lighthouse script exists but runs manually. **Medium:** add `new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()` to a few smoke specs with a baseline of known violations. That fits a university LMS with accessibility obligations (EU Accessibility Act/BITV). Not lint in the strict sense; aggregators don't apply.

### 3.9 i18n consistency (ngx-translate, 185 JSON files × en/de): **Medium**
- What exists: en/de key parity (`translation_file_checker.py`). What's missing: **unused keys** and **keys referenced in code or templates but missing from both languages**.
- Options:
  - `@vendure/ngx-translate-extract` **10.3.2** (2026-11-16). This is the maintained fork that extracts keys from `| translate` pipes, the directive, `translate.instant()` and `marker()`. Compare its output with the JSON keys to find keys that are missing or unused. Dynamic keys (`'artemisApp.' + type + '.title'`) need a marker or allow-list.
  - `i18n-unused` 0.21.0: a simpler unused or missing key finder with regex-based extraction.
  - Also useful: an ICU/placeholder consistency check (en and de contain the same `{{ param }}` names). A few lines added to the existing Python checker would do it.

---

## 4. Python (about 70 non-template files, mostly `supporting_scripts/`): **High (Ruff)**

| Tool | Version | Notes | SARIF | MegaLinter / Trunk / Qlty |
|---|---|---|---|---|
| **Ruff** | 0.17.6 (2026-11-19) | Lint + format in one binary. Its `S` (flake8-bandit), `B`, `UP`, `PL`, `PTH`, `SIM` and `TRY` rule families cover most of what Pylint and Bandit would add | `--output-format sarif` ✅ | ✅ / ✅ / ✅ |
| **ty** (Astral) | 0.0.112 (2026-11-26) | README: "currently in **beta**". 10–100× faster than mypy/pyright | ✗ (unverified) | ✅ (`ty`) / ✅ / ✗ |
| mypy | 2.4.x (tags v2.4.1) | Mature. Major version 2 in 2026 (details not checked) | ✗ | ✅ / ✅ / ✅ |
| pyright | 1.1.414 (2026-09-09) | Mature, fast, strict mode | ✗ | ✅ / ✅ / ✗ |
| Bandit | 1.9.4 (2026-02-25) | Codacy already runs it but excludes `supporting_scripts` | ✅ (`-f sarif`) | ✅ / ✅ / ✅ |

**Recommendation:** add `ruff check` + `ruff format --check` with a `pyproject.toml`/`ruff.toml` at the root (`select = ["E","F","W","I","B","UP","S","PTH","SIM","PL"]`, `exclude = ["src/main/resources/templates"]`), and upload SARIF. These scripts run in CI with tokens: `subprocess`, `requests`, tarfile/zip handling and Liquibase DB access. `S` rules such as `S602`/`S603`/`S202` are worth having. Effort is small, and it costs seconds. Add a type checker later: pyright or mypy in basic mode for `supporting_scripts/liquibase` and `ci/`. Keep **ty** on a watch list until it leaves beta, but try it in the editor. Skip standalone Bandit, since Ruff `S` covers it.
Note: `.github/python-dependencies/requirements.in` pins `black`, `yamllint` and `ansible-lint` for the Ansible environment. Those belong to Artemis-Ansible and are not repo lint.

---

## 5. Shell, Groovy

### 5.1 ShellCheck + shfmt: **High/Medium**
- ShellCheck **0.11.0** (2025-08-04; still the latest), shfmt (mvdan/sh) **3.14.1** (2026-09-06).
- Today only about 10 of about 56 non-template scripts are checked, and actionlint runs with `-shellcheck=` (integration disabled "for pre-existing style issues in the legacy deploy workflows").
- **Recommendation:** (1) ShellCheck **all** tracked `*.sh` outside templates (`git ls-files '*.sh' ':!src/main/resources/templates/**' | xargs shellcheck`). Use `.shellcheckrc` for repo-wide disables and per-line `# shellcheck disable=` for the rest. (2) Re-enable actionlint's ShellCheck with `-shellcheck=shellcheck` plus an actionlint `paths: ... ignore:` list for the legacy deploy workflows, so `run:` blocks in about 50 workflows are covered. (3) shfmt `-d -i 4 -ci` is optional and formatting-only (Medium/Low).
- SARIF: ShellCheck has no native SARIF (json/checkstyle/gcc). Use `--format=gcc` + a problem matcher, or a converter. In MegaLinter, Trunk and Qlty.

### 5.2 Groovy: CodeNarc / npm-groovy-lint: **Low**
- CodeNarc **4.0.0** (2026-07-18). npm-groovy-lint **19.0.1** (2026-11-08) wraps CodeNarc and is in MegaLinter. Codacy already runs CodeNarc.
- Tracked Groovy in Artemis: 1 Jenkins init script and about 24 template Jenkinsfiles, plus the large Gradle Groovy DSL (`build.gradle` about 1,000 lines and `gradle/*.gradle`). CodeNarc on Gradle scripts is noisy (dynamic typing) and low value. Template Jenkinsfiles contain placeholders. **Skip**, or run npm-groovy-lint against `deployment/` only.

---

## 6. Infrastructure: Dockerfiles, K8s/Helm, GitHub Actions

### 6.1 Dockerfiles (8 tracked): hadolint + Docker build checks: **Medium**
- **hadolint 2.15.1** (2026-07-31). It runs ShellCheck inside `RUN` and has rules for pinning (`DL3007`/`DL3008`), `USER`, `HEALTHCHECK` and `apt` hygiene. It supports `--format sarif`. In MegaLinter, Trunk and Qlty.
- **Docker build checks** (`docker build --check`, Dockerfile frontend 1.8+, Buildx ≥ 0.15, `docker/build-push-action` ≥ 6.6) appear as PR annotations when built through the action. Violations are warnings unless `# check=error=true` ([docs](https://docs.docker.com/build/checks/)). They are free if Artemis builds images with `build-push-action`. Add `# check=error=true` to `deployment/docker/artemis/Dockerfile`.
- Trivy `config` already covers misconfiguration rules (root user, missing HEALTHCHECK). hadolint adds the shell-in-RUN and package-pinning best practices. Use both; each takes seconds.

### 6.2 Kubernetes / Helm: **Low/Medium**
- Present: `helm lint` (two value sets), render variants, **kubeconform** strict (0.8.0) with CRD schemas, and Trivy config.
- Adds:
  - **kube-linter 0.8.3** (2026-03-10). Best-practice checks on rendered manifests: no resource limits, `latest` tags, privileged containers, missing probes, writable rootfs, anti-affinity. `--format sarif` ✅. In Trunk and Qlty, not MegaLinter (which has `kubescape` instead). **Medium**, because it runs on the `helm template` output the script already produces.
  - **Polaris 10.2.7** (2026-11-25): similar checks plus an admission controller and dashboard. Pick one; kube-linter is lighter for CI.
  - **chart-testing (`ct lint`)**: version bump and maintainer checks and `values.schema.json` validation. Artemis' chart has **no `values.schema.json`**. Adding one (written by hand or generated with `helm-values-schema-json`) gives `helm lint` schema validation for free. Medium/Low.
  - Checkov 3.4.11 / KICS 2.2.1: Codacy already runs Checkov, and Trivy config overlaps. **Don't add a third IaC scanner**.
- **Supply-chain note:** the Trivy ecosystem (trivy binary and `trivy-action`/`setup-trivy` tags) was briefly compromised in March 2026 ([GHSA-69fq-xp46-6x23](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23)). Artemis pins `trivy-action` by SHA. Keep doing that, and pin the Trivy DB/binary version.

### 6.3 GitHub Actions: zizmor (+ poutine): **High**
- About 50 workflows, ~10 using `pull_request_target` or `workflow_run` (`pullrequest-*`, `validate-pr-description`, `cancel-closed-pr-ci`, `prod-like-deployment`, `ci.yml`), and self-hosted deploy runners (`artemis-prod-deployment`, `artemis-test-deployment`). This is exactly the attack surface zizmor targets.
- **zizmor 1.33.1** (2026-11-22). It audits template injection, `pull_request_target` checkouts of untrusted code, excessive `permissions`, credential persistence (`persist-credentials`), cache poisoning, unpinned actions, impostor commits, known-vulnerable actions, obfuscation, dangerous `workflow_run` patterns and secrets inheritance. Official [zizmor-action](https://github.com/zizmorcore/zizmor-action) (v0.8.1), **SARIF upload to code scanning** and a pre-commit hook ([integrations](https://docs.zizmor.sh/integrations/)). Online audits use `GH_TOKEN`. Caveat from the docs: in SARIF mode "zizmor does not use its exit codes to signal the presence of findings", so block merges with code-scanning rulesets. Included in MegaLinter (`ACTION_ZIZMOR`), Trunk and Qlty.
- Overlap: Artemis' custom SHA-pinning checker equals zizmor's `unpinned-uses`. Keep the custom one (it enforces the `# vX.Y.Z` comment) or replace it.
- **poutine 1.1.6** (2026-05-22, BoostSecurity): build-pipeline supply-chain scanner (GitHub, GitLab, Azure, Tekton) with Rego custom rules and SARIF. It overlaps heavily with zizmor. **Low**, and useful only as a second opinion. Not in any aggregator.
- **actionlint 1.7.12** is current (released 2026-03-30; no release since). It is the only one of these that type-checks expressions and `needs`/`matrix` shapes, so keep it. It doesn't know `concurrency.queue` (Artemis already ignores that).

---

## 7. Data, schemas and documentation

### 7.1 Liquibase changelogs (147 XML files): **Medium**
- **Liquibase 5.0** moved Community to the **Functional Source License (FSL)** and requires a CLA for contributions ([v5.0.0 notes](https://github.com/liquibase/liquibase/releases/tag/v5.0.0)). Artemis is on 5.0.4. **Policy Checks** (formerly Quality Checks: changelog, changeset and SQL pattern rules plus DB checks) are documented only for **Liquibase Secure (paid)** ([docs](https://docs.liquibase.com/liquibase-pro/policy-checks/home.html)), so they are not an option for an OSS project without a license.
- Artemis' custom `verify_schema.py` (layout, unbounded text, migration-with-data tests on Postgres and MySQL) already does more than generic linters would. The one missing piece is **lock and downtime safety**:
  - **Squawk 2.74.0** (2026-11-23): a Postgres migration-safety linter (`adding-field-with-default`, `require-concurrent-index-creation`, `ban-drop-column`, `constraint-missing-not-valid`, `renaming-column`, `prefer-timestamptz`, …) ([docs](https://squawkhq.com/docs/)). It reads **SQL, not Liquibase XML**. Pipeline: in `ci-liquibase.yml`, run `liquibase update-sql` (or `futureRollbackSQL`-style generation) for **only the new changesets** against the Postgres service, then pipe the SQL to `squawk`. In Trunk, not MegaLinter or Qlty. Effort is medium. Noise is high on the historic baseline, so lint only changesets added in the PR.
  - sqlfluff 4.5.0 is a SQL style linter. It is a poor fit, since the SQL is generated.
- MySQL support is being removed ("REMOVE_IN_ARTEMIS_11"), so Postgres-only Squawk becomes sufficient.

### 7.2 OpenAPI (`config/openapi/openapi.yaml`, generated by springdoc): **Medium**
- **Spectral 6.17.1** (2026-11-06): `spectral:oas` plus the **OWASP API Security ruleset** (`@stoplight/spectral-owasp-ruleset`) and custom rules (e.g. "every operation has an `operationId` and tag", "no `additionalProperties: true` on DTOs", naming conventions). `-f sarif` ✅. In MegaLinter (`API_SPECTRAL`) and Qlty.
- **Redocly CLI 2.84.0** (2026-11-26): `redocly lint` with a configurable ruleset, plus bundling, docs and **`redocly` breaking-change detection** (diff against `develop`'s spec). Native SARIF is not verified. In Qlty.
- **Recommendation:** Spectral with OWASP rules on the committed spec, at `warn` and only for new problems. Optionally add **oasdiff** for breaking-change detection between base and head, since the spec is regenerated and committed. That is valuable because external clients (the iOS/Android apps, Athena, Iris) use the API.

### 7.3 YAML / JSON / schemas: **Low/Medium**
- **yamllint 1.38.0**. Low value: workflows are covered by actionlint, Helm templates aren't valid YAML before rendering, and Prettier formatting could cover the rest.
- **check-jsonschema** (python-jsonschema) or **v8r** (in MegaLinter): validate `renovate.json`, workflows, `docker-compose*.yml`, `.codacy.yaml` and the Helm `values.yaml` against SchemaStore. One cheap pre-commit hook catches typos in config files. **Medium/Low.**
- i18n JSON: syntax is covered by Prettier (`*.json`) and the parity checker. See §3.9 for content.

### 7.4 Markdown/MDX (about 225 MDX + about 95 MD): **Low/Medium**
- **markdownlint-cli2 0.24.2** (2026-11-20): good for `.md`. **MDX is not parsed natively**, so JSX blocks produce false positives. For Docusaurus MDX, prefer **remark-lint via `eslint-plugin-mdx` 3.10.1** (the docs package already uses ESLint) or **`rumdl`**, a new Rust markdown linter that MegaLinter and Trunk now include (MDX support not verified).
- **lychee** (link checker; in MegaLinter) or Docusaurus' own `onBrokenLinks: 'throw'`. Check whether the docs build already sets it. Artemis' `check_docs_references.py` covers internal references.

### 7.5 Prose and spelling: **Medium (typos) / Low (Vale)**
- **typos 1.52.2** (2026-11-11): fast Rust tool with very low false-positive rates on code identifiers. It checks code, docs and **English i18n** (exclude `i18n/de/**`, or add a German dictionary via `extend-words`). It has no SARIF but provides a GitHub Action and pre-commit hook. In MegaLinter (`SPELL_TYPOS`) and Trunk. **Recommended over cspell** (noisier; it needs large word lists for Java and Angular identifiers) and codespell 2.4.3 (fine, slightly less precise on identifiers).
- **Vale 3.29.0** (2026-11-26): a style-guide linter for docs (Microsoft/Google styles, custom vocabularies). Artemis already enforces terminology with `check_terminology.py` and runs a "terminology" CI workflow. Vale could replace that script with declarative `Vocab`/`substitution` rules, but it is a refactor, not new coverage. **Low.** In MegaLinter, Trunk and Qlty.

---

## 8. Supply chain / SCA

| Tool | Status in Artemis | Recommendation |
|---|---|---|
| **Renovate** (45.3.2) | `renovate.json` with digest pinning for Actions and Docker. Templates are ignored | Keep. Renovate covers Gradle, gradle-wrapper, npm/pnpm (catalogs via the npm manager; I believe it is supported, but it isn't in the manager list I fetched), Dockerfile, compose, helm-values, GitHub Actions and pip-compile ([managers](https://docs.renovatebot.com/modules/manager/)). It is better than Dependabot here because of the grouping, the `packageRules` already in use, and support for templates if ever needed. Use Dependabot only for **alerts and security updates** (the dependency graph). |
| **dependency-review-action** (v5.0.1, 2026-11-17) | **Not used** | **High/Medium.** Gradle dependencies are already submitted (`dependency-submission.yml`), so this action can **block PRs that add a vulnerable or disallowed-license dependency** in both Gradle and pnpm, with a PR comment. Free for public repos. Effort is small. |
| **OSV-Scanner** (2.7.1) | Only `pnpm-lock.yaml`, advisory, table artifact | Gradle is supported only via `gradle.lockfile`, `buildscript-gradle.lockfile`, `gradle/verification-metadata.xml` or `pom.xml` ([supported files](https://google.github.io/osv-scanner/supported-languages-and-lockfiles/)). **Artemis has none**, so Java dependencies are invisible to OSV. Either enable **Gradle dependency locking** (`dependencyLocking { lockAllConfigurations() }`, which also improves reproducibility) or **dependency verification** (`verification-metadata.xml`, which also hardens against tampered artifacts). Also scan the **built image** with `osv-scanner scan image`. Output SARIF (`--format sarif`, from memory; the page didn't list output formats) to code scanning. |
| **Syft / Grype** (1.57.2 / 0.122.1) | CycloneDX is already generated by `org.cyclonedx.bom` (`gradle/sbom.gradle`) plus `normalize-sbom.mjs` | **Medium.** Run `grype sbom:build/reports/bom.json -o sarif` in the release or nightly pipeline. It scans exactly what ships, without lockfiles. Syft is only needed for container-image SBOMs. Both are in MegaLinter. |
| **Trivy** (0.76.2) | `config` scan (advisory) and Codacy | Add `--format sarif` + `upload-sarif` and a `fs`/`image` vulnerability scan of the release image. Keep the SHA pin (see §6.2 incident). |
| OWASP dependency-check (Gradle 13.0.0) | Plugin applied, not in CI | Slow (NVD API key, about 10 min) and duplicates OSV, Grype, Mend and Dependabot. **Consider removing it.** It drags vulnerable libraries onto the buildscript classpath, which Artemis already works around with forced versions. |

---

## 9. Programming-exercise templates (783 files, 25+ languages)

**What exists:** the templates contain placeholders (`${packageNameFolder}` in paths, `${packageName}` in 133 files), so most files are **not compilable or lintable as-is**. Artemis already:
- ships **student-facing SCA configs** inside the templates: SwiftLint (`.swiftlint.yml`), detekt (`detekt-student.yml`), clang-tidy (`.clang-tidy`), Ruff (`ruff-student.toml`), Checkstyle/PMD/SpotBugs (Java), ESLint (JavaScript) and lintr (R). These are executed in the exercise build to give students feedback.
- runs `ci-exercise-images.yml` (version sync) and **`nightly-exercise-images.yml`**, which builds every language's templates offline inside their Docker images.
- excludes templates from Codacy, Sonar, Spotless, Renovate and the Ruff/CodeNarc/ShellCheck engines.

**Current tools if needed:**

| Language | Tool | Latest | SARIF | Note |
|---|---|---|---|---|
| Swift | SwiftLint | 0.65.1 (2026-08-21) | ✅ | Already used for students |
| Kotlin | detekt | 1.23.8 stable (2025-02). **2.0.0-alpha.6** (2026-08) | ✅ | 2.0 still alpha after about 2 years. Pin 1.23.x |
| Kotlin | ktlint | 1.8.0 (2025-11) | ✅ | |
| Rust | clippy | toolchain | via clippy-sarif | |
| C/C++ | clang-tidy / cppcheck 2.22.0 (2026-09) | | cppcheck ✅ | |
| Haskell | hlint | 3.10 (2025-02) | ✅ (`--sarif`, from memory) | |
| OCaml | (ocamlformat only) | | | |

**Recommendation: do not lint templates in place in the main CI (Low).** Reasons: (1) the placeholders break parsers. (2) Template code is deliberately incomplete; exercise stubs contain `TODO`s, unused parameters and intentionally "bad" code for SCA demos. (3) Template quality is better guarded **behaviorally**: solution passes the tests, template fails them, SCA config parses. The nightly offline build already checks the first part. The worthwhile extension: in the nightly job, after instantiating each template, **also run its own bundled SCA tool against the solution repo** and assert zero errors. That validates that the SCA config Artemis ships to students is still valid with the image's linter version (e.g. a SwiftLint 0.65 rule rename or a detekt config key removal). It is a small addition to `verify_exercise_images_offline.py`. If anything gets static linting, lint the **template scaffolding** that Artemis maintains: the `build_script.sh`-style shell (ShellCheck with placeholder-aware excludes) and the Jenkinsfiles. Expect low payoff.

---

## 10. Integrating with aggregators and SARIF

### 10.1 Aggregator coverage (checked against the tools' repos on 2026-11-27)
Sources: MegaLinter descriptors on the default branch ([megalinter/descriptors](https://github.com/oxsecurity/megalinter/tree/main/megalinter/descriptors); may include post-v10.2.0 changes), [Trunk plugins/linters](https://github.com/trunk-io/plugins/tree/main/linters), [Qlty plugins/linters](https://github.com/qltysh/qlty/tree/main/qlty-plugins/plugins/linters).

| Tool | MegaLinter v10 | Trunk | Qlty |
|---|---|---|---|
| Checkstyle | ✅ | ✗ | ✅ |
| PMD | ✅ | ✅ | ✅ |
| Error Prone / NullAway / SpotBugs | ✗ | ✗ | ✗ (Qlty has `radarlint-java` = Sonar rules) |
| google-java-format | ✗ | ✅ | ✅ |
| ESLint | ✅ | ✅ | ✅ |
| Biome | ✅ | ✅ | ✅ |
| Oxlint | ✗ | ✅ | ✅ (`oxc`) |
| knip | ✗ | ✗ | ✅ |
| Stylelint | ✅ | ✅ | ✅ |
| htmlhint / djlint | ✅ | djlint | ✗ |
| Ruff | ✅ (+ruff-format) | ✅ | ✅ |
| ty | ✅ | ✅ | ✗ |
| mypy / pyright | ✅ / ✅ | ✅ / ✅ | ✅ / ✗ |
| Bandit | ✅ | ✅ | ✅ |
| ShellCheck / shfmt | ✅ / ✅ | ✅ / ✅ | ✅ / ✅ |
| npm-groovy-lint | ✅ | ✗ | ✗ |
| hadolint | ✅ | ✅ | ✅ |
| kubeconform / helm / kubescape | ✅ / ✅ / ✅ | ✗ | ✗ |
| kube-linter | ✗ | ✅ | ✅ |
| Checkov / Trivy | ✅ / ✅ | ✅ / ✅ | ✅ / ✅ |
| actionlint / zizmor | ✅ / ✅ | ✅ / ✅ | ✅ / ✅ |
| poutine | ✗ | ✗ | ✗ |
| Spectral / Redocly | ✅ / ✗ | ✗ / ✗ | ✅ / ✅ |
| sqlfluff / Squawk | ✅ / ✗ | ✅ / ✅ | ✅ / ✗ |
| yamllint / v8r | ✅ / ✅ | ✅ / ✗ | ✅ / ✗ |
| markdownlint / rumdl / remark-lint | ✅ / ✅ / ✗ | ✅ / ✅ / ✅ | ✅ / ✗ / ✗ |
| Vale | ✅ | ✅ | ✅ |
| typos / codespell / cspell / lychee | ✅ / ✅ / ✅ / ✅ | ✗ / ✅ / ✅ / ✗ (markdown-link-check) | ✗ |
| OSV-Scanner / Grype / Syft | ✅ / ✅ / ✅ | ✅ / ✅ / ✗ | ✅ / ✗ / ✗ |
| Secrets | betterleaks, secretlint, trufflehog, kingfisher (**gitleaks replaced by betterleaks** in MegaLinter's descriptor) | gitleaks, trufflehog | gitleaks, trufflehog |
| SwiftLint / detekt / ktlint / clippy / cppcheck / clang-tidy | ✅ / ✅ / ✅ / ✅ / ✅ / ✗ (clang-format) | ✅ / ✅ / ✅ / ✅ / ✗ / ✅ | ✅ / ✗ / ✅ / ✅ / ✗ / ✗ |
| hlint | ✗ | ✗ | ✗ |

**What this means for Artemis:**
- **The Java compiler-integrated tools (NullAway, Error Prone, SpotBugs, DAGP, Modernizer) and the type-aware ESLint/angular-eslint setup must stay in Gradle and pnpm.** No aggregator can run them correctly, because they need the compiled classpath or the full TS program and the custom local rules. An aggregator would run a weaker, untyped ESLint.
- **Aggregators fit the "long tail" of file types:** shell, Dockerfile, Python scripts, YAML/JSON schema, Markdown, spelling, GH Actions security, OpenAPI. A single **Trunk Check** or **MegaLinter** job (flavor `ci_light` or a custom `ENABLE_LINTERS` list) could host ShellCheck, shfmt, hadolint, Ruff, zizmor, Spectral, typos, markdownlint and kube-linter (Trunk), with hold-the-line (Trunk) or `APPLY_FIXES`/SARIF reporters (MegaLinter). Comparing the platforms is the other report's job. The specialist set above works under either.
- **pre-commit / prek:** Artemis uses husky + lint-staged (Node). Adding the Python `pre-commit` framework would be a second hook system. Prefer extending `lint-staged` (`*.sh → shellcheck`, `*.py → ruff check --fix && ruff format`, `.github/workflows/*.yml → zizmor`, `*.md → typos`), or use Trunk's own hooks if Trunk is adopted. Every tool above ships an official pre-commit hook if the team prefers that framework.

### 10.2 SARIF to GitHub code scanning
- Artemis is public, so SARIF upload (`github/codeql-action/upload-sarif`) is free. Use a distinct `category` per tool so alerts don't overwrite each other ([GitHub docs](https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/uploading-a-sarif-file-to-github)). Code scanning gives PR annotations limited to the diff, dismissal with reason, and rulesets that can block merges on new alerts above a severity. That is effectively a free "hold-the-line" mechanism for advisory tools.
- **Native SARIF** (verified this session: Biome, Oxlint, zizmor, poutine. From tool docs and memory, not re-verified: PMD, SpotBugs, Checkstyle, Ruff, Bandit, hadolint, kube-linter, Checkov, Trivy, KICS, Spectral, SwiftLint, detekt, ktlint, cppcheck, OSV-Scanner, Grype).
- **No native SARIF** (use annotations, reviewdog or converters): Error Prone/NullAway (compiler errors already fail the build), Stylelint, ShellCheck, sqlfluff, Squawk, Vale, typos, markdownlint, knip, dependency-cruiser.
- **Quick win:** switch the existing Trivy config, OSV-Scanner and (optionally) gitleaks jobs from `table` artifacts to SARIF uploads. Today they run with `exit-code: 0`, so nobody sees their findings.
- Avoid duplicating Sonar and Codacy. SARIF in code scanning and Sonar/Codacy dashboards are separate places to look. Pick one destination per tool. Suggested split: security-relevant output (zizmor, Trivy, OSV, Grype, PMD security rules, SpotBugs) goes to code scanning, and quality metrics stay in Sonar.

---

## 11. Prioritized recommendations for Artemis

| # | Recommendation | Area | Priority | Effort | Noise risk | Notes |
|---|---|---|---|---|---|---|
| 1 | **NullAway (JSpecify mode, `onlyNullMarked`) + Error Prone (default ERROR checks)** via `net.ltgt.errorprone` 5.2 / NullAway 0.14.4, ratcheted per module with `@NullMarked` | Java | **High** | M–L (spread over modules) | Low (opt-in by package) | Uses the ~940 files already annotated. Spring 7 recommends it. JDK 25 toolchain already in place |
| 2 | **zizmor** in CI with SARIF upload + code-scanning ruleset. Re-enable actionlint's ShellCheck with ignores for legacy workflows | GH Actions | **High** | S | Low–Med (first run finds historic issues) | `pull_request_target`/`workflow_run` + self-hosted deploy runners |
| 3 | **Migrate `config/pmd/ruleset.xml` to PMD 7.30 and run it in Gradle** (SARIF, fail only on new findings), or delete it and fix `.bestpractices.json` | Java | **High** | S | Med | 17 rule references no longer exist in PMD 7. Not currently enforced by Artemis CI |
| 4 | **Ruff** lint + format for `supporting_scripts/**` and `.github/**` Python (`S`, `B`, `UP`, `PTH`…) | Python | **High** | S | Low | That code is linted by nobody today (Codacy excludes it) |
| 5 | **ShellCheck all non-template `*.sh`** (+ `.shellcheckrc`). shfmt optional | Shell | **High** | S | Low–Med | About 45 of 56 scripts are unchecked today |
| 6 | **typescript-eslint type-aware ratchet** (`no-misused-promises`, `await-thenable`, `switch-exhaustiveness-check`, `prefer-nullish-coalescing`, later `no-unsafe-*`). Move to `projectService` | TS | **High** | M | Med (autofix helps) | Plan for TS 7: typescript-eslint supports only `<6.1.0` |
| 7 | **SARIF upload for the existing Trivy-config / OSV jobs** (+ distinct categories) | Cross-cutting | **High** | S | Low | Makes current scans visible |
| 8 | **dependency-review-action** on PRs (vulnerable or disallowed-license dependencies, Gradle + pnpm) | SCA | **High/Med** | S | Low | Gradle dependency graph is already submitted |
| 9 | **eslint-plugin-rxjs-x** (recommended minus `no-ignored-error`, plus `no-unsafe-takeuntil`, `no-nested-subscribe`, `no-floating-observables`) | TS | Med | S–M | Med | About 1,760 `subscribe` calls |
| 10 | **Stylelint for main-app CSS in CI** (`pnpm run stylelint`) | CSS | Med | S | Low | Today only Codacy lints the 480 CSS files |
| 11 | **Client module boundaries** with dependency-cruiser (or eslint-plugin-boundaries), mirroring server ArchUnit module rules | TS | Med | M | Low (rules start permissive) | Avoid Sheriff until the package rename settles |
| 12 | **Grype on the CycloneDX SBOM** and/or **Gradle dependency locking or verification** so OSV/Trivy see Java dependencies | SCA | Med | S–M | Low | Consider removing the OWASP dependency-check plugin |
| 13 | **hadolint** + `docker build --check` (`# check=error=true`) | Docker | Med | S | Low | 8 Dockerfiles |
| 14 | **i18n key extraction** (`@vendure/ngx-translate-extract` or `i18n-unused`) for unused or missing keys. Placeholder parity in the existing checker | i18n | Med | M | Med (dynamic keys) | |
| 15 | **Spectral + OWASP ruleset** on `config/openapi/openapi.yaml`, plus **oasdiff** breaking-change check | OpenAPI | Med | S | Low–Med | Mobile apps and other services consume the API |
| 16 | **Squawk** on SQL generated (`update-sql`) for new Liquibase changesets on Postgres | DB | Med | M | Med (lint only new changesets) | Liquibase Policy Checks are paid (Secure) and FSL licensed |
| 17 | **axe-core in Playwright** smoke specs with a baseline | a11y | Med | M | Med | Runtime complement to angular-eslint a11y |
| 18 | **typos** (exclude `i18n/de`) | Docs/code | Med | S | Low | Prefer it over cspell |
| 19 | **Dependency Analysis Gradle Plugin** (`buildHealth`), weekly/on-demand | Gradle | Med | S | Med (starters) | Replaces `lintGradle` comment |
| 20 | **OpenRewrite** as an on-demand migration and cleanup tool (Boot 4.x, Java 25, static-analysis fixes) | Java | Med | S | n/a (not a gate) | MSAL recipes are allowed for OSS |
| 21 | **SpotBugs** nightly with exclusion baseline (skip FindSecBugs unless CodeQL gaps appear) | Java | Med/Low | M | **High** initially | Disable `NP_*` if NullAway is adopted |
| 22 | **kube-linter** on rendered Helm output, plus a `values.schema.json` | K8s | Low/Med | S | Low–Med | Don't add Checkov or KICS as a third IaC scanner |
| 23 | JSON-schema validation (check-jsonschema/v8r) for renovate, compose, values, codacy configs | Config | Low/Med | S | Low | |
| 24 | Markdown/MDX lint (eslint-plugin-mdx or remark, or markdownlint-cli2 for `.md`), lychee | Docs | Low | S–M | Med (MDX) | |
| 25 | Modernizer: upgrade to 2.0.0 (`io.github…` id) and gate it, or remove it | Java | Low | S | Low | Not in CI today |
| 26 | Vale (only as a replacement for `check_terminology.py`) | Docs | Low | M | Med | |
| 27 | Oxlint pre-pass / Biome | TS | Low (watch) | S | Low | No Angular template rules, no host for custom rules. Re-evaluate in 2027 |
| 28 | Exercise templates: no in-place linting. **Extend the nightly offline build to run each template's bundled SCA tool** | Templates | Low | S–M | Low | Validates shipped SwiftLint/detekt/ruff/clang-tidy configs |
| 29 | ty / pyright / mypy for supporting scripts | Python | Low | S | Med | ty is still beta |
| 30 | Spring Modulith `verify()`, jMolecules, CodeNarc, poutine, GJF 2.0/Palantir switch, ts-prune, html-validate | various | Low / don't | n/a | n/a | Already covered by existing tools, unmaintained, or too much churn |

**Suggested sequencing:**
- **Sprint 1 (quick wins, about 1–2 days):** #2, #4, #5, #7, #8, #10, #13 and #18. Most of these could be a single "repo hygiene" job, or one Trunk/MegaLinter job if the platform report recommends one.
- **Sprint 2:** #3 (PMD 7), the #6 ratchet and #9.
- **Ongoing:** #1 (NullAway, one module per PR), then #11, #12, #14–#17 as capacity allows.

---

## 12. Not verified / caveats
- **Codacy's PMD engine version**, and whether it errors on or silently ignores the 17 removed rules: not verified.
- **FindSecBugs 1.14.0 compatibility with SpotBugs 4.10.x:** not verified.
- **SARIF support** for PMD/Checkstyle via Gradle report blocks, Ruff, Bandit, hadolint, kube-linter, OSV-Scanner, Grype, hlint and Redocly: stated from tool documentation and memory, not re-checked this session. Biome, Oxlint, zizmor and poutine SARIF were verified.
- **Renovate pnpm `catalog:` support:** believed supported via the npm manager, but not shown on the managers page fetched.
- **The MegaLinter linter list** comes from the default-branch descriptors (2026-11-27). Some entries (e.g. `betterleaks` replacing gitleaks, `rumdl`, `ty`, `kingfisher`) may postdate the v10.2.0 release (2026-10-31).
- **Performance figures** (Error Prone overhead, SpotBugs or dependency-cruiser run times) are estimates, not measurements on Artemis. Nothing was built or run from the clone, per instructions.
- **mypy 2.x changes, html-validate-angular support for Angular control flow, and rumdl MDX support** were not examined.
- **Release dates and versions** come from the GitHub Releases/Tags API and the npm registry on 2026-11-27.

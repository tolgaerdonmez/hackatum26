# 03: Hands-on results. Cross-language linters and static analysis run on Artemis

**Scope.** I ran 20 free tools locally against Artemis at HEAD `d8fc4519` (2026-11-27, shallow clone). Every number below comes from a real run on this machine.

**Setup.**
- Machine: 12 cores, 15 GB RAM, Linux.
- The tools scanned a `git archive HEAD` copy: 16,240 tracked files, about 1.9 M code lines. The original clone was never modified. No repo build, no dependency install, no repo scripts were run.
- Wall times are from `/usr/bin/time`. Some heavy runs overlapped with other scans, so treat them as rough figures (±30 %).

**Where things are.** Raw outputs, configs and rules, summary scripts and the area classifier were kept in a local working directory on the research machine and are not committed to this repository. Paths starting with `work/` in this report refer to that local directory:
- Raw outputs: `work/results/`
- Configs and rules: `work/rules/`
- Summary scripts: `work/scripts/`
- Area classifier: `work/scripts/classify.py`

**Area split.** "Templates" means `src/main/resources/templates/**`, the student exercise templates. "Tests" means `src/test/**`, plus `*.spec.ts`, `*Test.java` and `*/test(s)/*`. "Prod" means `src/main/java` and `src/main/webapp` without specs. Everything else is listed by top-level directory.

## Summary table

| # | Tool (version) | Scope run | Wall time | Peak RSS | Findings (raw) | Prod / tests / templates / other | Signal quality | SARIF | Baseline / suppression | CI adoption effort |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Semgrep CE 1.187.0** with p/default, java, typescript, python, dockerfile, github-actions, secrets (935 rules run) | whole repo, 15,534 files | **4 m 06 s – 4 m 26 s** (-j4/6) | 1.7 GB | **253** (54 ERROR) | 18 prod (6 Java, 12 web), 164 tests, 8 templates, 63 other | low–medium: about 0 clear TPs in prod, mostly audit-style or test fixtures | yes | `--baseline-commit`, `nosemgrep` | low; already used in Artemis with a custom ruleset |
| 2 | **Opengrep 2.1.0** with the same rules as local YAML | whole repo | **3 m 12 s** (-j4) | 0.97 GB | **263** | 24 prod, 170 tests, 6 templates | same as Semgrep; 222/224 unique hits are identical | yes | `--baseline-commit` | low; drop-in replacement for Semgrep CE |
| 3 | **ast-grep 0.51.3**, 10 custom Artemis rules (Java, TS, YAML, Python) | whole repo | **2.1 s** | 110 MB | 3,909 | 0 hits on 8 of 10 rules; 2,781 explicit `any` (99 % tests); 1,128 "subscribe w/o teardown" | rules are precise; the subscribe heuristic is noisy | yes | none built in (inline `ast-grep-ignore`) | very low; one binary plus YAML rules |
| 4a | **jscpd 5.4.3** (Rust rewrite), defaults (50 tok / 5 lines) | Java, TS, JS, Py, sh, Swift, Kt | **7.2 s** | 3.7 GB | 20,711 clones, **9.7 %** dup lines | prod-Java 13.1 %, prod-web 2.2 %, tests 11–18 % | inflated by Java import blocks | yes | `--threshold`; `--compare` exists | low |
| 4b | jscpd, 100 tok / 10 lines | Java, TS, Py | **3.8 s** | 3.4 GB | 1,854 clones, **1.7 %** | prod-Java 2.9 %, prod-web 0.1 %, tests 2.6–3.6 % | useful | yes | same | low |
| 4c | **PMD CPD 7.30.0**, 100 tokens, `--ignore-annotations` | src/main/java, src/test/java, src/main/webapp | 3.2 s / 4.0 s / **79 s** | 0.5–1.6 GB | 27 / 662 / 597 duplications | prod-Java only 623 dup lines | good: ignores imports | no (XML, CSV) | none | low; Artemis already runs PMD |
| 5 | **scc 4.1.0** | whole repo | **0.12 s** | – | 1.9 M code lines, 60+ languages | see the language section below | n/a | no | n/a | trivial |
| 6 | **lizard 1.26.1** (Java, TS, Py, Swift) | whole repo | **9.4 s** (-t10) | 130 MB | 126,990 functions; 216 with CCN > 15 in prod | CCN > 25: 47 Java and 24 TS functions in prod | good hotspot list | no (CSV, XML, Checkstyle) | thresholds only | low |
| 7 | **hadolint 2.15.1** | 7 Dockerfiles | 0.15 s | – | 17 (0 err, 8 warn, 9 info) | 10 deployment, 5 tests, 2 .oss-scanner | medium; images already pinned by digest | yes | inline `# hadolint ignore` (already used in the repo) | very low |
| 8 | **ShellCheck 0.11.0** | 65 shell files (incl. bats, artemis-server-cli) | 5.2 s | – | 112 (10 err, 26 warn, 75 info) | 53 deployment, 25 templates, 21 supp-scripts, 12 tests | medium–high | no (checkstyle, json, diff) | `--severity`, inline disables | low; today only about 15 files are checked in CI |
| 9 | **actionlint 1.7.12** with the repo config | 49 workflows | 0.46 s | – | **0** with the repo config; 4 info/style when ShellCheck is enabled | – | – | no (template output) | repo config | already in CI |
| 10 | **zizmor 1.33.1** (`--offline`) | .github (workflows and composite actions) | **0.45 s** | – | **124** (13 High, 62 Med, 47 Low, 2 Info) | all CI | medium: 1 real hardening item, the rest is "artipacked" noise | **yes** | `zizmor.yml` ignores, inline `# zizmor: ignore[...]` | very low; not used today |
| 11 | **ruff 0.17.6** | 119 Python files | **0.05 s** | – | classic set (E4, E7, E9, F): **56**; 0.17 default set: 566; broad set: 4,061 | classic: 27 supp-scripts, 29 templates | classic set: high | yes | `--add-noqa`, per-file ignores | very low; no Python lint in CI today |
| 12 | **yamllint 1.38.0** | 241 YAML files | 10.4 s | – | default: 9,038 (7,434 line-length); relaxed: 495 | – | low: style only, **0 syntax or duplicate-key errors** | no (parsable, GitHub) | config file | low, but needs tuning |
| 13 | **helm 4.3.2 lint --strict** | deployment/helm/artemis | 0.7 s | – | 0 failures with `ci/base-values.yaml`; 4 "missing required values" warnings without it | – | – | no | – | already in CI (`check_helm_chart.sh`) |
| 14 | **kube-linter 0.8.3** | rendered chart, 22 objects | 0.03 s | – | **18** | – | medium: real hardening gaps | **yes** | `.kube-linter.yaml` and annotations | very low |
| 15 | **checkov 3.4.11**: dockerfile, GHA, k8s, helm | whole repo | 27.7 s | 260 MB | 13 failed (10 Docker, 3 GHA); helm chart **failed to render** | – | low–medium | yes | `--baseline`, skip-check | low |
| 15b | checkov on the rendered chart (k8s) | 27 resources | 1.4 s | – | **88** failed / 384 passed | – | low: CIS-style, noisy | yes | `--baseline` | low |
| 16 | **Trivy 0.76.2 fs** (vuln, misconfig, secret) | whole repo | **15.8 s** cold (138 MB DB download), 1.1 s warm | – | **0 vulns** (2,606 npm and pip packages, incl. dev), 11 misconfigs, 0 secrets | – | high (nothing to fix) | yes | `.trivyignore` | already in CI (config scan) |
| 17 | **osv-scanner 2.7.1** | all lockfiles and manifests (recursive) | 58.9 s | – | **3** (RUSTSEC-2026-0543, chrono) | all in templates (rust Cargo.lock) | high | yes | `osv-scanner.toml` (already used) | already in CI |
| 18 | **gitleaks 8.30.1** `dir` mode with the repo's `.gitleaks.toml` | working tree | 4.7 s | – | 4 | 2 prod-resources, 1 deployment, 1 supp-scripts | placeholder or dev secrets only | yes | config allowlists (already used) | already in CI (git mode) |
| 19 | markdownlint-cli2 0.24.2 | 94 `*.md` (MDX not supported) | 0.8 s | – | 3,701 (3,132 line-length) | – | low | no (SARIF via formatter pkg) | config | optional |
| 20 | **MegaLinter 10.2.0 `ci_light`** (podman, `--network none`, 3.27 GB image) | whole repo, 22 linters auto-enabled | **5 m 18 s** | – | about 23 k raw (21,459 jscpd, 1,184 yamllint, …); 6 linters failed offline | – | low unless configured | yes (aggregated) | `.mega-linter.yml` | medium |
| – | Qodana Community for JVM | – | **not run** | – | – | – | – | – | – | see "Not run" |

**Headline takeaways**

1. **The cheapest net-new wins are outside Java and TypeScript:**
   - zizmor for GitHub Actions: 0.45 s, SARIF output, not used today.
   - Repo-wide ShellCheck: today only about 15 of 65 shell files are checked; `deployment/artemis-server-cli` alone has 51 findings.
   - ruff for Python: 0.05 s; 56 classic findings, incl. a real `is`-literal bug pattern.
   - kube-linter on the rendered Helm chart: 18 hardening gaps. Helm checks today are functional (helm lint, kubeconform), not security posture.
2. **Generic Semgrep/Opengrep registry rules add little for Artemis's application code.**
   - 18 prod findings in 600 k lines, about 0 clear true positives after triage.
   - 65 % of all hits are in tests.
   - Artemis's own 5-rule custom Semgrep config already produces 18 targeted hits in 16 s.
   - The value of Semgrep/Opengrep here is the engine for custom rules, not the public rulesets.
   - Opengrep was about 25 % faster with about 45 % less memory, and gave near-identical results on the same rules.
3. **Custom AST rules are cheap and fast.**
   - ast-grep checked 10 Artemis-specific rules over the whole repo in 2.1 s.
   - The repo's existing ArchUnit/ESLint gates already enforce the Java conventions I encoded, so those rules returned 0 hits in Artemis. That is a useful cross-check, not a waste.
4. **Duplication % depends heavily on the configuration.**
   - The same tool reports 9.7 % or 1.7 % depending on the token and line thresholds.
   - Java `import` blocks dominate jscpd's default output.
   - PMD CPD (which ignores imports) finds only 27 clones in prod Java.
   - Any duplication gate must fix its parameters, and exclude imports and tests.
5. **Exercise templates must be excluded or linted separately.**
   - They contain placeholders like `${studentParentWorkingDirectoryName}` that break parsers: 23 ruff syntax errors and several Semgrep parse errors.
   - They carry their own ecosystems (Cargo, Gemfile, pubspec). The only known vulnerabilities found in the whole repo are in a template `Cargo.lock`.

---

## 1. Repository shape (scc 4.1.0)

`scc --format json .` took 0.12 s. The table is the largest languages by code lines.

| Language | Files | Code lines | Notes |
|---|---|---|---|
| Java | 6,504 | 696,949 | prod 305,934 (4,306 files); tests 389,820 (2,161 files) |
| TypeScript | 4,889 | 630,495 | prod webapp 232,565; tests and specs 383,249; `packages/tum-aet-ui` about 15 k |
| HTML | 1,026 | 83,908 | Angular templates |
| JSON | 657 | 91,130 | i18n, fixtures |
| CSS | 480 | 28,878 | |
| YAML | 262 | 27,879 | config, CI, Helm, compose |
| MDX | 225 | 34,639 | docs (Docusaurus) |
| JavaScript | 182 | 23,269 | config/eslint rules, scripts |
| Python | 119 | 15,453 | supporting_scripts 11.7 k, templates 1.8 k |
| Shell | 65 | 5,617 | deployment, CI, templates |
| Swift / Kotlin / Rust / Go / … | each < 60 files | < 1 k each | almost all in exercise templates |

Implications:
- Java and TS make up about 90 % of the code, and tests are larger than production in both.
- The long tail of over 40 languages comes almost entirely from the exercise templates.
- Raw output: `results/scc.json`, `scc-byfile.json`, `scc-areas.txt`.

---

## 2. Semgrep CE vs Opengrep (public rulesets)

**Install**
- Semgrep: `uv pip install semgrep` into a py3.12 venv.
- Opengrep: release binary `opengrep_linux_x86` v2.1.0. I checked its sha256 against the GitHub release asset digest.

**Commands**

```bash
semgrep scan --metrics=off --config p/default --config p/java --config p/typescript --config p/python \
  --config p/dockerfile --config p/github-actions --config p/secrets -j 4 --json -o semgrep.json --sarif-output=semgrep.sarif .
# the same 7 rulesets downloaded as YAML from https://semgrep.dev/c/p/<name>, then:
opengrep scan --config p-default.yml ... -j 4 --json -o opengrep.json --sarif-output=opengrep.sarif .
```

A minimal `.semgrepignore` in the scan copy (`node_modules/`, `*.min.js`) made tests and templates part of the scan, so they could be counted separately afterwards. Semgrep's built-in default ignore would otherwise skip `test/` and `tests/` directories.

**Results**

| | Semgrep CE 1.187.0 | Opengrep 2.1.0 |
|---|---|---|
| Rules loaded | 1,110 code rules (935 applicable) | same YAML |
| Wall time / CPU | 4:26 (333 % CPU), 875 s user | **3:12** (344 % CPU) |
| Peak RSS | 1.73 GB | **0.97 GB** |
| Findings | 253 | 263 |
| Parse/timeout errors | 146 (75 partial parses, 35 syntax, mostly YAML, Java and HTML templates) | 222 |
| Overlap (rule, file, line) | 222 of 224 unique keys are identical | +12 extra `detect-non-literal-regexp` |

**Registry caveat.** Anonymous access to `p/default` returns 1,074 rules. The JSON also has `"missed": 1887`: rules (Pro/login-only) that are withheld without an account. For Opengrep I had to strip that key, or the config was rejected as invalid YAML.

**Findings by area (Semgrep)**

| Area | Count |
|---|---|
| tests | 164 |
| supporting_scripts | 35 |
| prod-webapp | 12 |
| ci (.github) | 9 |
| other (root config) | 9 |
| prod-resources | 8 |
| templates | 8 |
| prod-java | 6 |
| deployment | 2 |

**Top rules**

| Rule | Count | Where |
|---|---|---|
| detect-non-literal-regexp | 88 | 71 tests, 9 prod-web |
| path-join-resolve-traversal | 34 | tests and scripts |
| detected-generic-secret | 12 | 10 tests |
| unencrypted-socket | 12 | 11 tests |
| unsafe-reflection | 10 | |
| use-defused-xml-parse | 8 | |
| detected-bcrypt-hash | 7 | all in `liquibase/e2e/users.csv` |
| cookie-issecure-false | 6 | tests |
| command-injection-process-builder | 5 | |
| detect-insecure-websocket | 4 | |

**Representative findings**
- `src/main/java/.../core/config/websocket/WebsocketConfiguration.java:316`, `detect-insecure-websocket` (ERROR): **false positive**. The match is the string `ws://` inside a comment.
- `.github/workflows/ci-build.yml:165`, `run-shell-injection` (ERROR): **false positive**. The expression is `${{ inputs.is_release_build && '-Psbom' || '' }}`, which can only become a constant.
- `src/main/java/.../notification/service/CourseNotificationRegistryService.java:51`, `unsafe-reflection`: **false positive**. The class name passed to `Class.forName` comes from Spring's classpath scanner, not from user input.
- `src/main/webapp/app/foundation/util/regex.util.ts:18`, `detect-non-literal-regexp`: **plausible, low impact**. The regex is a course registration pattern configured by an admin, compiled in the browser, so ReDoS only affects the user's own tab. `highlight-match.pipe.ts:23` is a **false positive**, because the input is regex-escaped first; the developers already annotated it with `// nosemgrep`.
- `src/main/webapp/app/editor/markdown-editor/monaco/markdown-editor-parsing.helper.ts:15`, `incomplete-sanitization`: **technically true**. `.replace('[', '')` only replaces the first occurrence. This is harmless for these identifiers.
- `pnpm-workspace.yaml:6`, `pnpm-minimum-release-age` / `pnpm-trust-policy`, and `renovate.json:18`, `renovate-missing-minimum-release-age` (supply-chain rules): **true positives** as hardening suggestions, and worth a look.
- Tests hold deliberately insecure fixtures (`jjwt-none-alg`, `cookie-issecure-false`, `detected-private-key`). This is **noise** unless tests are excluded.

**Comparison: Artemis's own ruleset.** `supporting_scripts/security/semgrep/artemis-security.yml` (5 rules), run the way CI runs it, took 16 s and gave 18 hits, all `artemis-public-request-matcher`. The targeted custom rules are clearly more useful than the 1,000+ generic rules.

**CI adoption**
- Both tools emit SARIF and support `--baseline-commit`.
- Opengrep is a drop-in CLI replacement. It needs local rule files, because it cannot use `p/…` registry shortcuts.

**Verdict.** Keep Semgrep/Opengrep as the custom-rule engine. Adding public rulesets wholesale would add about 250 findings to triage for about 0 real bugs. If anything, cherry-pick the supply-chain (`package_managers.*`) and GitHub-Actions rules.

Raw output: `results/semgrep.{json,sarif,log}`, `opengrep.{json,sarif,log}`, `semgrep-summary.txt`, `opengrep-summary.txt`, `semgrep-artemis-own.json`.

---

## 3. ast-grep: custom cross-language rules

**Install and command**
- Install: `npm install @ast-grep/cli` (0.51.3) into `work/npm`.
- Rules: `work/rules/ast-grep/rules/*.yml`.
- Command: `ast-grep scan -c sgconfig.yml --no-ignore hidden --json=stream .`, plus a separate `--format sarif` run.
- Time: 2.1 s for the whole repo, all 10 rules, 110 MB RSS.

**Validation.** Every rule was checked against hand-written positive and negative samples in `work/rules/ast-grep-samples/`. All 10 rules fire on the positive samples and stay quiet on the negative ones.

**Gotchas found while testing**
- `files:` globs are relative to the `sgconfig.yml` project root.
- Hidden directories such as `.github` are skipped unless you pass `--no-ignore hidden`.
- Python keyword arguments can't be matched inside a `$$$` pattern. Use a `has: {kind: keyword_argument}` rule instead.

| Rule (language) | Encodes | Hits in Artemis | Notes |
|---|---|---|---|
| `java-transactional-outside-repository` (Java) | AGENTS.md: "@Transactional belongs in repositories" | **0** | already enforced (ArchUnit). Proves the rule set agrees with existing gates |
| `java-transactional-private-method` (Java) | Spring AOP pitfall | 0 | |
| `java-field-injection` (Java) | `@Autowired` on fields | 0 | |
| `java-case-conversion-without-locale` (Java) | AGENTS.md: "Specify a locale for case conversion" | 0 | |
| `java-jackson-tree-model` (Java) | AGENTS.md: no `readTree` / `createObjectNode` in prod | 0 | |
| `ts-object-copy-in-prod` (TS) | AGENTS.md: no `Object.assign` / `structuredClone` in prod client | 0 | |
| `gha-unpinned-action` (YAML) | GitHub Actions `uses:` must be SHA-pinned | 0 | all workflows already pin to SHAs |
| `py-subprocess-shell-true` (Python) | `subprocess.*(shell=True)` | 0 | |
| `ts-explicit-any` (TS) | explicit `any` | **2,781** | 2,763 tests, 10 prod (e.g. `websocket.service.ts:265` `Observable<any>`, generated `openapi/model/*`), 8 templates |
| `ts-subscribe-without-teardown` (TS) | `.subscribe()` in a component without `takeUntilDestroyed`/`takeUntil`/`take`/`first` in the preceding `pipe()` | **1,128** | **mostly noise**. In a random sample of 6, 4 were one-shot HTTP calls that complete on their own, 1 kept the subscription in a field that is unsubscribed elsewhere (`course-management-statistics.component.ts:86` `paramSub`), and 1 was a dialog `onClose`. A syntax-only rule can't tell which observables complete; this needs type-aware ESLint (e.g. `rxjs-x`) |

**Takeaway.** ast-grep is a very fast, dependency-free way to express Artemis's written conventions across Java, TS, YAML and Python in one config, with SARIF output.

Its limits for CI:
- No dataflow or type information. Semgrep/Opengrep are better for taint rules, and ESLint for type-aware rules.
- No baseline mechanism.

Raw output: `results/ast-grep.jsonl`, `ast-grep.sarif`, `ast-grep-summary.txt`.

---

## 4. Duplication: jscpd and PMD CPD

**jscpd 5.4.3** (npm, now a native Rust binary)
- Command: `jscpd -f java,typescript,javascript,python,bash,swift,kotlin -r json,sarif,console -o … --exit-code 0 .`
- Time: 7.2 s, 3.7 GB RSS. The memory is notable.

| Setting | Clones | Dup lines (overall) | prod-Java | prod-web TS | tests Java | tests TS | supp-scripts Py |
|---|---|---|---|---|---|---|---|
| default (min 50 tokens, 5 lines) | 20,711 | **9.69 %** | 13.1 % | 2.2 % | 17.7 % | 11.5 % | 3.1 % |
| `-k 100 -l 10` (Java, TS, Py only) | 1,854 | **1.70 %** | 2.9 % | 0.1 % | 3.6 % | 2.6 % | 1.4 % |

**Why the default is inflated.**
- The most common clone sizes are 6–8 lines, and most of those are Java `import` blocks. For example, `AdminCourseRequestResource.java` has 83 clone pairs, mostly shared import lists with sibling `Admin*Resource` classes.
- Clone pairs by area (default run): 12,069 test↔test, 7,361 prodJava↔prodJava, 721 prodJava↔test, 349 web↔web.

**Real duplication** (examples from the stricter run):
- `exercise/repository/StudentParticipationRepository.java:1314` ↔ `:1539`: a 59-line JPQL text block (the same "latest submission" subquery) repeated in one file. **True positive**, though sharing JPQL fragments is awkward.
- `plagiarism/repository/PlagiarismCaseRepository.java:80` ↔ `:134`: 53 lines, same pattern.
- `core/dto/UserDTO.java:151` ↔ `UserPublicInfoDTO.java:77`: 37 lines. A **true positive** refactor candidate.
- `notification/domain/setting_presets/*Preset.java`: 36-line near-identical presets. Intentional boilerplate.

**PMD CPD 7.30.0** (release zip, sha256 checked against the GitHub release digest)
- Command: `pmd cpd --minimum-tokens 100 --language <java|typescript> --dir <dir> --format xml --ignore-annotations --skip-lexical-errors`
- `src/main/java`: 27 duplications, 623 duplicated lines, 3.2 s. CPD skips imports and package declarations, and with `--ignore-annotations` it also skips annotations.
- `src/test/java`: 662 duplications, 14,885 lines, 4.0 s.
- `src/main/webapp` (TS, specs included because CPD has no easy per-file glob): 597 duplications, 14,157 lines, **79 s**. TS lexing is slow.

**CI notes**
- jscpd: SARIF output, `--threshold` gate, and `--compare` / `isNew` fields for PR-only reporting. It is fast but memory-hungry.
- CPD: no SARIF, but it is already part of the repo's PMD toolchain.
- Sonar, which Artemis already runs (`ci-sonar.yml`), reports duplication too. A second gate would be redundant unless it is cross-language or runs on PRs without Sonar.

Raw output: `results/jscpd/`, `results/jscpd-strict/`, `results/cpd/`.

---

## 5. Complexity hotspots (lizard 1.26.1)

**Install and command**
- Install: `uv pip install lizard`.
- Command: `lizard -l java -l typescript -l python -l swift -t 10 --csv .`
- Time: 9.4 s, 130 MB, 126,990 functions.

| Area | Language | Functions | Avg CCN | CCN > 15 | CCN > 25 | NLOC > 100 |
|---|---|---|---|---|---|---|
| prod-java | Java | 21,840 | 2.43 | 169 | 47 | 22 |
| prod-webapp | TS | 26,378 | 2.07 | 103 | 24 | 11 |
| tests | TS | 46,867 | 1.11 | 9 | 3 | 47 |
| tests | Java | 29,418 | 1.25 | 13 | 2 | 15 |
| supporting_scripts | Py | 726 | **4.85** | 33 | 11 | 7 |
| templates | Py / Swift / Java | 207 / 129 / 102 | 1.5–2.0 | 0 | 0 | 0 |

**Top 20 production hotspots** (CCN, NLOC, function, location). Paths are under `src/main/java/de/tum/cit/aet/artemis/` unless they start with `webapp/`.

| CCN | NLOC | Function | Location |
|---|---|---|---|
| **152** | 490 | `StagedGenerationRunner::runStages` | `hyperion/service/worker/toolchain/javagradle/orchestration/StagedGenerationRunner.java:343` (also takes about 20 parameters) |
| 79 | 177 | `CriticVerdictParser::parseCritique` | `hyperion/.../critic/CriticVerdictParser.java:165` |
| 76 | 288 | `AgentLoopRunner::runSessionWithCallbacks` | `hyperion/runtime/agent/AgentLoopRunner.java:292` |
| 75 | 338 | `GenerationTaskService::runObserved` | `hyperion/service/exercisegeneration/orchestration/GenerationTaskService.java:215` |
| 61 | 111 | `keydown` | `webapp/app/communication/message-editor/message-editor.component.ts:364` |
| 60 | 158 | `GenerationAttemptLoop::run` | `hyperion/.../orchestration/GenerationAttemptLoop.java:306` |
| 58 | 180 | `CourseStudentDataExportService::exportExamScores…` | `admin/service/export/CourseStudentDataExportService.java:717` |
| 53 | 160 | `DifferentialVerifier::runDifferential` | `hyperion/.../verification/DifferentialVerifier.java:440` |
| 52 | 99 | `StatisticsRepository::getNumberOfEntriesPerTimeSlot` | `admin/repository/StatisticsRepository.java:571` |
| 50 | 130 | `SpecificationReviewCritic::parseSpecification…` | `hyperion/.../critic/SpecificationReviewCritic.java:400` |
| 47 | 105 | `formatMessageBlocks` | `webapp/app/communication/message-editor/message-editor-blocks.ts:67` |
| 46 | 142 | `SearchableEntityAccessFilterService::buildSearch…` | `globalsearch/service/SearchableEntityAccessFilterService.java:155` |
| 46 | 77 | `JavaSourceText::stripJavaTrivia` | `hyperion/runtime/verification/JavaSourceText.java:29` |
| 45 | 92 | `SpecFidelityCritic::reviewArtifacts` | `hyperion/.../critic/SpecFidelityCritic.java:534` |
| 45 | 54 | `SpecificationReviewCritic::groundedFindingHyp…` | `hyperion/.../critic/SpecificationReviewCritic.java:324` |
| 44 | 107 | `next` | `webapp/app/hyperion/exercise-generation/hyperion-generation-activity.facade.ts:347` |
| 42 | 92 | `JavaSourceInspector::junitTestBodies` | `hyperion/.../verification/JavaSourceInspector.java:125` |
| 42 | 76 | `checkAspectRatio` | `webapp/app/shared-ui/image-cropper/services/cropper-position.service.ts:153` |
| 41 | 205 | `StageChecks::checkSpec` | `hyperion/.../verification/StageChecks.java:195` |
| 41 | 104 | `clipboardToEditorFragment` | `webapp/app/communication/message-editor/message-editor-clipboard.ts:48` |

**Python and Swift**
- Python hotspots, all in `supporting_scripts`: `check_docs_screenshots.py:74 validate` (CCN 98), `select_server_test_modules.py:210 dependency_graph` (69), `liquibase/cut_baseline.py:298 partition` (42).
- Swift appears only in templates; the maximum CCN is low.

**Observation.** 13 of the 20 production hotspots are in the new **Hyperion** exercise-generation module, plus three in the communication message editor. lizard (or PMD's `CognitiveComplexity` / Sonar) would make a good "new code only" gate for that module.

Raw output: `results/lizard.csv`, `lizard-summary.txt`.

---

## 6. Long-tail linters for non-Java, non-TS files

### hadolint 2.15.1 (Dockerfiles)

- Install: release binary, sha256 checked against `checksums.sha256`.
- Command: `hadolint -f json <7 Dockerfiles>`. Time: 0.15 s.
- Findings: 17 (8 warning, 9 info). DL4006 pipefail ×4, DL3066 non-numeric user ×4, DL3018 unpinned apk ×3, SC2016 ×2, DL3019 ×2, DL3025 ×1, DL3059 ×1.
- By area: 10 deployment, 5 tests (playwright helper images), 2 `.oss-scanner`.
- The main Dockerfile already uses digest-pinned base images, checksum-verified downloads and `# hadolint ignore=` comments, so someone runs hadolint, but I found no hadolint step in `.github/workflows`.

Examples:
- `deployment/docker/artemis/Dockerfile:146`, DL4006: **true positive (low)**. `echo … | sha256sum -c -` runs under `/bin/sh` without pipefail. A failing `echo` is unrealistic, though.
- `deployment/docker/artemis/Dockerfile:255`, DL3025: **true positive (style)**. `CMD` in the HEALTHCHECK uses shell form on purpose (pipe to grep). Noise.
- `deployment/docker/localci-kubernetes-helper/Dockerfile:5`, DL3018 (unpinned `apk add`): **true positive**. This is a reproducibility gap.

### ShellCheck 0.11.0 (via `shellcheck-py`)

- Files: 65, meaning every `*.sh` / `*.bash` file plus extension-less bash scripts (`deployment/artemis-server-cli`, bats files). I excluded `gradlew` wrappers and the `.mdx` and `.spec.ts` files that embed shebangs.
- Time: 5.2 s.
- Findings: 112 (10 error, 26 warning, 75 info). Top codes: SC2086 ×50, SC2068 ×10, SC2046 ×10, SC2059 ×7, SC1083 ×6, SC2154 ×6.
- By area: **51 in `deployment/artemis-server-cli` alone**, 25 templates (`ocaml/test/run.sh` 12, `haskell/test/run.sh` 7), 21 supporting_scripts, 12 tests.
- CI today runs ShellCheck on only about 15 named scripts (`ci-workflows.yml`), and actionlint runs with `-shellcheck=` disabled.

Examples:
- `deployment/artemis-server-cli:219` (and 8 more), SC2068 `extract_help_flag backup_help $@`: **true positive**. Arguments containing spaces get re-split. This CLI is shipped to admins.
- `supporting_scripts/ci/migration-check/cleanup.sh:4`, SC2155 + SC2046: **true positive (minor)**.
- `src/test/playwright/certs/generate-certs.sh:1`, SC2187 (ash script): **noise**.

### actionlint 1.7.12

- Command: `actionlint -config-file .github/actionlint.yaml .github/workflows/*.yml`. Time: 0.46 s.
- **0 findings** with the repo config. 4 info/style findings when ShellCheck is enabled (SC2016 ×2, SC2001, SC2012).
- Already in CI.
- Gotcha: actionlint needs a `.git` directory to auto-discover workflows. In a plain export, pass the files explicitly.

### zizmor 1.33.1 (GitHub Actions security; not used in Artemis today)

- Command: `zizmor --offline --format json .` (the SARIF run is separate). Time: **0.45 s**.
- Findings: 124.

| Audit | Severity | Confidence | Count |
|---|---|---|---|
| artipacked | Medium | Low | 62 |
| self-repository | Low | High | 44 |
| dangerous-triggers | High | Medium | 7 |
| cache-poisoning | High | Low | 3 |
| adhoc-packages | Low | High | 3 |
| template-injection | High | High | 1 |
| template-injection | Info | Low | 2 |
| github-env | High | Low | 1 |
| excessive-permissions | High | High | 1 |

Examples:
- `.github/workflows/append_feature_proposal.yml:9`, `excessive-permissions`: `issues: write` at workflow level. **True positive (hardening)**: scope the permission to the job.
- `.github/workflows/test-mysql.yml:56`, `template-injection` (High): `"${{ github.event.repository.default_branch }}"` inside `run:`. **Mostly noise**: the value is controlled by the repo owner, not an attacker. Moving it to `env:` would still be a cheap best-practice fix.
- `pullrequest-readyforreview.yml:3`, plus 4 other `pull_request_target` workflows and 2 `workflow_run` workflows, `dangerous-triggers`: **false positive in practice**. The jobs only label PRs through `github-script` and never check out PR code. They still need a deliberate `# zizmor: ignore` with a justification.
- `artipacked` ×62: `actions/checkout` without `persist-credentials: false`. Only 14 of 81 checkouts set it. **Low-severity hardening**.

**CI adoption.** zizmor has SARIF output, `zizmor.yml` per-rule ignores and inline ignores. It is the best value-per-second tool in this evaluation.

### ruff 0.17.6 (Python; Artemis has no Python linter in CI)

**Behaviour change.** In 0.17, `--isolated` uses an **expanded default rule set** (UP, I, RUF, BLE, LOG, …): 566 findings. The classic `--select E4,E7,E9,F` set gives **56**. Time: 0.05 s.

- Classic set by area: 29 templates (23 of them `invalid-syntax` from `${…}` placeholders in `templates/python/test/*`), 27 supporting_scripts.
- Broad set (`E,F,W,B,S,UP,PL,SIM`): 4,061, of which E501 accounts for 3,234.

Examples:
- `src/main/resources/templates/python/test/structural/structural_helpers.py:24`, F632: `c[0] is '__abstractmethods__'`. **True positive**: identity comparison with a string literal, which raises a SyntaxWarning since Python 3.8. It ships to students.
- `supporting_scripts/code-coverage/per_module_cov_report/parse_module_coverage.py:39`, E711: `== None` on ElementTree elements. **True positive**: `is None` is required here, because Element truthiness is misleading.
- `templates/python/test/behavior/behavior_test.py:2`, invalid-syntax: **noise** (template placeholder). Templates need `extend-exclude` or per-file ignores.

### yamllint 1.38.0

- Files: 241 (Helm `templates/` excluded). Time: 10.4 s.
- Default config: 9,038 findings, of which line-length is 7,434.
- Relaxed config (no line-length or document-start, `truthy` keys allowed; `work/rules/yamllint-relaxed.yml`): 495, mostly comment indentation, 296 of them in templates.
- **0 syntax errors and 0 duplicate keys**, which are the only checks with real value here. Low priority.

### Helm and Kubernetes

**`helm lint --strict`**
- With `-f ci/base-values.yaml`: 0 failures. Already in CI (`supporting_scripts/check_helm_chart.sh` with kubeconform).
- With the chart's default values, it fails on required values. As a result, **Trivy's and checkov's built-in Helm scanners skip the chart** ("gateway.hostname is required"). To scan it, render it first with `helm template … -f ci/base-values.yaml`.

**kube-linter 0.8.3** on the rendered chart (22 objects)
- Time: 0.03 s. Findings: **18**.
- Checks hit: no-read-only-root-fs ×7, run-as-non-root ×5, unset-cpu-requirements ×2, unset-memory-requirements ×2, no-anti-affinity ×1, non-existent-service-account ×1.
- `StatefulSet artemis-build-agent`, `non-existent-service-account "artemis-localci-controller"`: **worth checking**. The ServiceAccount may be created outside the chart, as cluster setup. If so, this is a false positive that needs an annotation.
- The `init-chown` / `init-wait-deps` init containers have no resource requests and run as root. **True positive (hardening)**.

**checkov on the rendered chart:** 88 failed, 384 passed in 1.4 s. Top checks: CKV_K8S_21 default namespace ×17, plus 5 each of NET_RAW, image digest, `imagePullPolicy` Always, seccomp, and others. This is CIS-style and noisier than kube-linter.

**Trivy config on the rendered chart:** 94 misconfigurations (14 HIGH, 24 MEDIUM, 56 LOW).

### markdownlint-cli2 0.24.2 (optional)

- 94 `*.md` files. Time: 0.8 s.
- 3,701 findings, of which 3,132 are MD013 line-length.
- It does not cover the 225 `.mdx` docs, the bulk of the documentation. Low value.

---

## 7. Security and IaC multi-scanners

### Trivy 0.76.2 (`trivy fs --scanners vuln,misconfig,secret .`)

**Timing.** 15.8 s cold, including a 138 MB vulnerability DB download from `mirror.gcr.io` (no token) and a checks bundle. 1.1 s warm.

**Vulnerabilities: 0.**
- By default it reads 139 packages from the root `pnpm-lock.yaml` (prod dependencies only).
- With `--include-dev-deps`: 1,052 root, 1,304 docs and 250 playwright packages, plus pip requirements, template Cargo, Gemfile, pubspec and npm lockfiles. Still 0 vulnerabilities.
- **No Java coverage.** There is no `gradle.lockfile`, so neither Trivy nor osv-scanner can see the server's Maven dependencies from source. That needs Gradle dependency locking, the existing `dependency-submission.yml`, or an SBOM (`-Psbom` exists in the build).

**Misconfigurations: 11** (5 HIGH, 6 LOW).
- DS-0026 no HEALTHCHECK ×6.
- DS-0002 root user ×3: `.oss-scanner`, `localci-kubernetes-helper`, and the playwright certs image.
- DS-0025 `apk add` without `--no-cache` ×2.
- The localci helper running as root is a **true positive** worth reviewing. The rest are low value.

**Secrets: 0.**

**CI.** SARIF output and `.trivyignore`. It is already used in `security-scans.yml` for config scanning.

### osv-scanner 2.7.1 (`osv-scanner scan source -r .`)

- Time: 58.9 s (online API).
- Scanned all lockfiles and manifests, including 41 in templates. It honoured `documentation/osv-scanner.toml`.
- **3 vulnerabilities**, all RUSTSEC-2026-0543 in `chrono` 0.4.38/0.4.44, in `src/main/resources/templates/rust/{exercise,solution,test}/Cargo.lock`.
- Trivy's DB did **not** report this advisory, which shows why it helps to cross-check the two databases.
- Parse errors on `templates/go/test/go.mod`, again because of template placeholders.
- Already in CI (`security-scans.yml`). Check whether the CI invocation covers `src/main/resources/templates/**`.

### checkov 3.4.11 (`--framework dockerfile github_actions kubernetes helm`)

- Time: 27.7 s.
- Dockerfile: 508 passed, 10 failed. HEALTHCHECK ×5, `latest` tag ×2, USER ×2, ADD ×1.
- GitHub Actions: 2,331 passed, 3 failed. CKV_GHA_7: `workflow_dispatch` inputs influence the build in `nightly-iris-e2e.yml`, `testserver-deployment.yml` and `prod-like-deployment.yml`. **Noise**: these are deployment workflows where the inputs are intended.
- Helm: the chart failed to render, as described above.
- Overall: less precise than zizmor for GitHub Actions, and largely the same as hadolint/Trivy for Dockerfiles.

### gitleaks 8.30.1 (`gitleaks dir .`)

- Time: 4.7 s.
- **Gotcha:** gitleaks automatically picks up the repo's `.gitleaks.toml` even without `--config`, so the "default" and "repo config" runs were identical.
- 4 findings, all placeholders, dev defaults or test material:
  - `deployment/docker/artemis/config/prod.env:34`: a JWT base64 secret whose value decodes to a "my-secret…" placeholder. **Not leaked, but a real operational risk** if operators deploy the sample unchanged.
  - `src/main/resources/config/application-dev.yml:84`: dev JWT secret. **Intentional.**
  - `src/main/resources/config/tls/keystore.p12`: dev keystore. **Intentional.**
  - `supporting_scripts/e2e/run-e2e-tests-local-multinode-fast.sh:629`: local Eureka `curl -u`. **Test.**
- Already in CI (git mode on PR commits).

---

## 8. MegaLinter (optional)

**Image**
- `ghcr.io/oxsecurity/megalinter-ci_light:v10.2.0`. It is 3.27 GB unpacked.
- The Docker Hub copy only goes up to v9.4.0. The v10 images are on GHCR.

**Command**

```bash
podman run --rm --network none -e VALIDATE_ALL_CODEBASE=true -e REPORT_OUTPUT_FOLDER=/reports \
  -e SARIF_REPORTER=true -v work/src:/tmp/lint:ro,Z -v work/results/megalinter:/reports:Z \
  ghcr.io/oxsecurity/megalinter-ci_light:v10.2.0
```

The scan copy was mounted read-only, and the container had no network, because MegaLinter runs linters that read repo configs.

**Run**
- Wall time: **5 m 18 s** (318 s).
- 22 linters ran automatically: ShellCheck, shfmt, jscpd, hadolint, dotenv-linter, npm-groovy-lint, jsonlint, prettier (JSON and YAML), v8r, yamllint, xmllint, betterleaks, secretlint, trufflehog, grype, osv-scanner, Trivy, syft, trivy-sbom, git_diff.

| Linter | Files | Errors | Warnings | Assessment |
|---|---|---|---|---|
| shellcheck | 62 | 1 | 48 | matches my standalone run (default severity differs) |
| shfmt | 62 | 44 | – | formatting only |
| jscpd | project | 21,459 | – | same inflated default as section 4 |
| hadolint | 7 | 1 | 14 | matches the standalone run |
| dotenv-linter | 23 | 1 | – | for example, `dev-local-vc-local-ci.env:3` has a `_JAVA_OPTIONS: …` key with the wrong delimiter. Plausible true positive |
| npm-groovy-lint | 52 | 8 | 13 | Jenkins/Groovy build-plan templates |
| yamllint | 266 | 1,184 | – | default config, style only |
| prettier YAML / JSON | 266 / 664 | 156 / 1 | 133 | formatting only |
| secretlint | project | 17 | – | basic-auth URLs, GitHub-token-like strings, private keys, mostly test fixtures |
| betterleaks | project | 1 | 4 | similar to gitleaks |
| trufflehog, syft, trivy-sbom | project | 0 | 0 | ✅ |
| **failed (environment)** | | | | **v8r** (JSON and YAML): needs schemastore over the network. **grype, osv-scanner, Trivy**: vulnerability DBs need network. **git_diff**: no `.git` in the export. **jsonlint**: rejects JSONC such as `tsconfig.json` comments (false error). **xmllint**: chokes on an IntelliJ run-configuration XML |

**Setup friction**
1. The image is large.
2. Offline runs break every DB-backed scanner.
3. With no config it turns on many style linters (prettier, shfmt, yamllint). That produces thousands of findings, and nobody would act on most of them.
4. MegaLinter itself recommends a custom flavor for this repo.

**What it does well**
- One container gives you SARIF for every linter, and a single `.mega-linter.yml` controls everything (`ENABLE_LINTERS`, `FILTER_REGEX_EXCLUDE` for `templates/`, `DISABLE_ERRORS_LINTERS`).

**Verdict.** It is convenient as an aggregator. For Artemis, though, a handful of native steps (zizmor, ShellCheck, ruff, kube-linter) is lighter, faster to start and easier to tune than adopting MegaLinter. Raw output: `results/megalinter/` (`megalinter-report.sarif`, `sarif/`, `linters_logs/`, `console.log`).

---

## 9. Not run, and why

- **Qodana Community for JVM (`jetbrains/qodana-jvm-community`)**: not run on purpose.
  - Qodana imports the project through Gradle, which **executes `build.gradle` and `settings.gradle`** and resolves dependencies. That violates the "do not run the repo build" constraint for this untrusted clone.
  - It would also take far longer than 30 min for a project of this size on a cold cache.
  - Image size (about 2–3 GB) and the need for a project import are the main adoption costs. Artemis already runs Sonar, which overlaps heavily.
- **Semgrep Pro rules and `--config auto`**: these need a login or metrics. Out of scope (offline and no-account only). 1,887 Pro rules in `p/default` were withheld.
- **Trivy and osv-scanner on Java dependencies**: impossible without a lockfile or SBOM. See section 7.
- **ESLint, Checkstyle, PMD, SpotBugs, ArchUnit and other in-repo tools**: these need `pnpm install` or Gradle, which is outside the brief. The audit agent covers them.
- **jscpd `--semantic`**: needs a 548 MB model download plus embeddings. Skipped as out of scope.

---

## 10. Recommendations from the hands-on data

| Priority | Tool | Why (from the measured data) | Effort |
|---|---|---|---|
| 1 | **zizmor** on `.github/**` | 0.45 s, SARIF, 1 real permission-scoping issue plus about 60 cheap hardening items. Fills a gap: actionlint checks correctness, not security | 1 job; add `zizmor.yml` ignores for the label-only `pull_request_target` workflows |
| 2 | **ShellCheck on all shell scripts** (glob instead of named list) | 112 findings, 51 in the shipped admin CLI `artemis-server-cli` (SC2068 argument re-splitting) | baseline existing files or fix; about 1 day |
| 3 | **ruff** (classic rules plus a few B and S rules) for `supporting_scripts/**` and templates (placeholders excluded) | 0.05 s; finds real issues (`is` with a literal in a student template, `== None`) | trivial |
| 4 | **kube-linter** on the `helm template` output in `ci-helm.yml` | 18 findings; adds security posture to the existing functional Helm checks | 1 step in an existing job |
| 5 | **Custom-rule engine**: keep Semgrep, or switch to Opengrep (25 % faster, 45 % less RAM, same results). Use **ast-grep** for quick structural convention rules | Public rulesets gave about 0 TPs in prod code; custom rules gave 18 targeted hits in 16 s | already in place |
| 6 | **Duplication / complexity gates**: only on new code, with explicit parameters (≥ 100 tokens, ≥ 10 lines, imports excluded, tests separate) | Default jscpd reports 9.7 %, strict reports 1.7 %. The Hyperion module dominates the complexity hotspots | Sonar already covers this; add jscpd or lizard only if a Sonar-independent PR gate is wanted |
| 7 | **osv-scanner / Trivy for templates**: make sure the template lockfiles stay in scope | The only known vulnerabilities in the repo are in a template `Cargo.lock` | config check |
| – | Skip | yamllint (style only, 0 real errors), markdownlint (no MDX), checkov (overlaps; noisier) | – |

**Common rules across all tools**
- Exclude or separately configure `src/main/resources/templates/**`, because of placeholder syntax and student-facing code.
- Decide explicitly whether tests are in scope: 65 % of Semgrep hits and 99 % of `any` hits are in tests.

## Appendix: install and reproduction

- **Python tools**: Semgrep, lizard, ruff, yamllint, checkov, zizmor and shellcheck-py are in `work/venv` (Python 3.12, installed with `uv` 0.13.10). uv was a release tarball; I checked its sha256.
- **npm tools**: jscpd, @ast-grep/cli and markdownlint-cli2 are in `work/npm/node_modules`.
- **Binaries in `work/bin`**:
  - checked against published checksum files: hadolint, actionlint, Trivy, scc, gitleaks, helm.
  - checked against GitHub release asset sha256 digests: osv-scanner, kube-linter, Opengrep, PMD.
- **Copy scanned**: `work/src` is a `git archive HEAD` of the clone, so tools could not modify the original and a test-including `.semgrepignore` could be added.
- **Exact commands**: in this report's sections. Summary scripts are `work/scripts/sum_*.py`, run with `python -I`.

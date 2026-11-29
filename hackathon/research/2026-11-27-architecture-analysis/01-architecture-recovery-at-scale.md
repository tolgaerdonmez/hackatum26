# 1. Architecture recovery at scale

## 1.1 Tools

| Tool | Open? | Languages | What it extracts | Scale / runtime | Setup for Artemis | Verdict |
|---|---|---|---|---|---|---|
| **ArchUnit** | Apache-2.0 ([guide](https://archunit.org/userguide/html/000_Index.html)) | JVM bytecode | class/package deps, annotations, layer/slice/cycle rules as JUnit | Artemis already runs it on its full server in CI | needs compiled classes, so a Gradle build (minutes, and must succeed) | **Reference, not engine.** Re-use its rule semantics; read its ignore lists as acknowledged debt |
| **Spring Modulith** | Apache-2.0 ([docs](https://docs.spring.io/spring-modulith/reference/fundamentals.html)) | Spring Boot | modules = direct subpackages of the main package; `verify()` checks cycles and allowed dependencies; documenter writes C4 PlantUML | built on ArchUnit; not verified at 1M LOC | test dependency plus a build | Same model as Artemis's; useful vocabulary, too costly to wire in |
| **jQAssistant** | GPL-3.0 ([docs](https://jqassistant.github.io/jqassistant/current)) | Java bytecode/source, Maven, XML | everything into Neo4j; rules in Cypher | not verified | medium (bundles Neo4j) | Strong for ad-hoc queries; Neo4j adds cost |
| **jdeps** | ships with the JDK ([man](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jdeps.html)) | bytecode | package/class deps, `--dot-output` | fast | needs `.class` files | Fallback if a build is cheap |
| **Structurizr** | Apache-2.0; `structurizr/java` archived | Java | component finder with matching rules ([docs](https://docs.structurizr.com/java/component)) | not verified | medium | Use C4 *vocabulary* only |
| **Sonargraph** | commercial; free Explorer has no architecture checks ([README](https://github.com/sonargraph/sonar-sonargraph-integration)) | Java and others | cycle groups, DSM, metrics | — | GUI | Skip (license) |
| **Arcan** | research tool; current license *unverified* ([wiki](https://essere.disco.unimib.it/wiki/arcan/)) | Java | cyclic, hub-like, unstable dependency, god component | 31 Java systems studied ([Sas et al.](https://boa.unimib.it/handle/10281/332145)) | unclear | Re-implement its 4 smell definitions (section 3) |
| **DesigniteJava** | Apache-2.0 ([fork](https://github.com/yijiangtian/DesigniteJava)) | Java | design/architecture smells (cyclic-dependent, hub-like modularization) | not verified | jar; no releases, last push 2025-03 | Optional cross-check |
| **ARCADE** (ACDC, LIMBO, WCA, ARC, Bunch) | `usc-softarch/arcade_core` (2022); MIT port [`lemduc/arcade-agent`](https://github.com/lemduc/arcade-agent) | any dependency graph | clustering-based recovery, a2a/cvg, smells | ACDC on Chromium (9.7M SLOC) took 70 to 120 min; LIMBO took 4 days ([Lutellier ICSE'15](https://www.cs.purdue.edu/homes/lintan/publications/archrec-icse15.pdf)) | medium to high | Use its *metrics* (a2a, cvg); skip its clustering |
| **dependency-cruiser** | MIT ([cli](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md)) | JS/TS | module graph, forbidden-rule checks, `--metrics` (Ca/Ce/I per folder), many output formats | **measured: 11.6 s on the Artemis client** | `npx`, `--ts-config`, no `node_modules` needed | **Good TS cross-check** for our own extractor |
| **madge** | MIT ([README](https://github.com/pahen/madge)) | JS/TS | graph, cycles | — | low; last commit 2024-08 | Skip (stale) |
| **Emerge** | MIT ([README](https://github.com/glato/emerge)) | Java, TS, Kotlin, Go… | file/entity graphs, fan-in/out, Louvain modularity, d3 HTML | not verified | pip | Visual inspiration; last release 2024-07 |
| **Moose/Famix** | MIT | Java (VerveineJ), TS (ts-morph importer) | rich meta-model | old evidence only | high (Pharo) | Skip |
| **CodeQL** | free for OSI-licensed code and research ([license](https://github.com/github/codeql-cli-binaries/blob/main/LICENSE.md)) | Java, TS | full semantic DB; Java package metrics incl. distance from main sequence | not verified | Java needs a build or `--build-mode none` | Only for targeted deep queries |
| **DV8 / Lattix / JArchitect** | commercial | — | DSM, Decoupling Level, anti-patterns | industrial | — | Skip; borrow DV8's definitions |

## 1.2 What the literature says about recovery accuracy

- Lutellier et al. (ICSE'15, [PDF](https://www.cs.purdue.edu/homes/lintan/publications/archrec-icse15.pdf)) found:
  - Every recovery technique scored low against ground truth.
  - Symbol-level dependencies beat include/import-level dependencies by about 12% (a2a) and 7% (MoJoFM).
  - A Chromium developer said most ACDC clusters "did not make sense" and pointed to the directory/module organization instead.
- **Consequence:** use the declared package/module structure as the components. If clustering is used at all, it is only a cross-check, and Bunch-style clustering is non-deterministic, which hurts robustness.

## 1.3 Artemis already declares its architecture

| Fact | Evidence |
|---|---|
| 33 server modules directly under `de.tum.cit.aet.artemis` | `src/main/java/de/tum/cit/aet/artemis/{account,admin,aiworker,assessment,athena,atlas,buildagent,calendar,communication,config,core,course,deimos,demo,exam,exercise,fileupload,globalsearch,hyperion,iris,jenkins,lecture,localci,localvc,lti,modeling,notification,plagiarism,programming,quiz,text,tutorialgroup,videosource}` |
| Each module uses the same layer subpackages | e.g. `account/{api,config,domain,dto,exception,repository,security,service,web}` |
| Module access rule | `src/test/java/de/tum/cit/aet/artemis/shared/architecture/module/AbstractModuleAccessArchitectureTest.java`: classes outside a module may depend only on its `.api..`, `.domain..`, `.dto..` packages plus an explicit `getIgnoredClasses()` set. Repositories may never be ignored. API classes must extend `AbstractApi` |
| The rule runs for only 12 modules | `grep -rl "extends AbstractModuleAccessArchitectureTest"` finds 12 subclasses: lecture, fileupload, plagiarism, hyperion, iris, tutorialgroup, modeling, lti, text, exam, atlas, athena. **core, exercise, programming, assessment, quiz, communication, course, account, admin and the rest have no access test** |
| Allow-lists (acknowledged debt) | 0 to 3 ignored classes per tested module (e.g. `IrisApiArchitectureTest` references 3) |
| 41 ArchUnit test classes in total | `grep -rl com.tngtech.archunit src/test/java \| wc -l`; ArchUnit 1.5.1 at `build.gradle:862` |
| Client mirrors the server modules | `src/main/webapp/app/{account,admin,assessment,atlas,…,programming,quiz,…,foundation,shared-ui,editor,openapi}`; ESLint `no-restricted-imports` layer blocks at `eslint.config.mjs:312,524,557,633,863` |
| REST is matchable by path prefix | server `@RequestMapping("api/<module>/…")` (e.g. 23 in programming, 14 in assessment); 286 hand-written client literals `'api/<module>/…'` hit 25 server module prefixes; plus 58 generated OpenAPI clients in `app/openapi/api` |
| Spring stereotypes (tree-sitter/regex) | 679 `@Service`, 255 `@Repository`, 240 `@RestController`, 108 `@Controller`, 120 `@Component`, 67 `@Configuration` |

**Consequence:** for Artemis, recovery is mostly *reading* the declared architecture. The analysis value is in checking it: we apply the team's own rule to all 33 modules and add the client and REST layers, which no existing test covers.

## 1.4 Client-to-server edges

- **Recommended method (cheap and deterministic):** map each client string literal `api/<seg>/…` to the server module whose `@RequestMapping` starts with `api/<seg>/`.
  - Measured on Artemis: 107 cross-module REST edges in 45 pairs.
  - Top pairs: `presentation → api/assessment` (11), `core → api/account` (8), `admin → api/lti` (6).
  - For the 58 generated OpenAPI clients, take the path constants from the generated files; that is exact.

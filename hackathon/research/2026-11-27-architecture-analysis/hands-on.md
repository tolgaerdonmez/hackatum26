# Hands-on: Java static analyzers on the Artemis backend

Added after board review on 2026-11-27, at the team's request: run the Java tools on the Artemis server, see what each one gives, and visualize it.

**Setup:**
- All runs are on the server source and bytecode at the pinned SHA.
- JDK 25 came from nix (`nix build nixpkgs#jdk25`), because the Gradle toolchain asks for 25.
- Tools ran via nix, uvx, coursier, or as JARs from Maven Central.
- Timings are wall clock on an Apple Silicon laptop.
- The interactive views below are on the HTML page; this file holds the numbers.

## What each tool needs and gives

| Tool (version) | Needs | Wall time | What it produced on Artemis | Verdict |
|---|---|---|---|---|
| Import scan (own script) | source | 0.3 s | 20,560 class edges, 426 module edges | Enough for the module map |
| tree-sitter (py bindings) | source | 1.0 s | classes, methods, annotations, constructor-injection types | Primary extractor for code facts |
| **PMD 7.28.0** design rules (10 rules) | source | 3.3 s | 2,961 violations: CyclomaticComplexity 771, TooManyMethods 444, ExcessiveImports 427, CognitiveComplexity 324, CouplingBetweenObjects 288, ExcessiveParameterList 230, DataClass 211, **GodClass 209**, NcssCount 38, TooManyFields 19 | Good class-level evidence; noisy without per-module normalization |
| **PMD CPD** (≥100 tokens) | source | 1.8 s | 31 duplicate blocks, 325 duplicated lines | Duplication is low; useful as a before/after metric |
| **lizard 1.26.1** | source | 4.6 s | 21,840 functions; 168 above CCN 15; max CCN 152 | Function-level complexity for hotspots |
| **Emerge 2.0.7** | source | 41 s (needs `setuptools<70` and `pip` shims on Python 3.11) | 4,306 files, 2,142 entities, Louvain modularity 0.42, 28 MB d3 web app | Nice explorer, but its file graph leaves edges on dotted names (top fan-in is `java.util.List`, 796), so its clustering runs on a mixed graph |
| Louvain (networkx) on the resolved Emerge graph | graph | 1.3 s | 20 communities; NMI 0.50–0.53 against the declared modules; **seed-to-seed ARI 0.50–0.60** | Clustering does not recover the modules and is not stable, so keep it as a cross-check only |
| **Gradle** `compileJava` | JDK 25 | **5 m 04 s** cold, including dependency download | 5,812 class files (43 MB) | One-time cost that unlocks the bytecode tools |
| **jdeps** (JDK 25) | bytecode | 0.6 s | 21,075 class edges inside Artemis | Precise and fast; hides same-package edges by default (`-filter:package`) |
| **ArchUnit 1.5.1** (own probe, not Artemis's tests) | bytecode | 2.9 s | 123,026 dependency instances; the team's access rule applied to **all** modules gives 7,889 instances in 248 pairs; web→service→repository rule gives 207; slice cycles ≥500 (capped) | **Best rule engine**: every violation comes with `File.java:line` |
| **Spring Modulith 2.2.0** | bytecode + runtime classpath | 11 s | 33 modules detected; **47,259 violation messages**, of which 47,159 are "non-exposed type" and 100 are cycles (capped); C4 PlantUML with 33 components and 405 relations, rendered as a 9,085 × 3,989 px SVG (PlantUML took 275 s, including the nix download) | Default conventions (only a module's root package is its API) clash with Artemis's `api/domain/dto` convention. It needs `@NamedInterface` or a custom detection strategy before its output means anything |
| **jQAssistant 2.9.1** + Spring plugin 2.9.0 | bytecode | scan 12 s, analyze 115 s | 19 built-in Spring constraints, for example: service dependencies 303, controller dependencies 87, injectables instantiated with `new` 114, injectables held by non-injectables 52, transactional self-invocation 25. Custom Cypher boundary rule: **2,145** | Strongest for ad-hoc graph queries. The Spring rules partly misfire, because Artemis's `*Api` facades are `@Controller`-annotated |
| Not run | — | — | DesigniteJava (no release JAR; Maven build from source), Arcan (no open download), Sonargraph (commercial), CodeQL (large bundle), scip-java | Possible follow-ups |

## Do the extractors agree?

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

| Comparison | Value |
|---|---|
| Class edges: jdeps / import scan / both | 21,075 / 20,560 / 18,279 |
| Only in jdeps | 2,796 (types used through signatures or fully-qualified names, with no import) |
| Only in the import scan | 2,281: `core.config.Constants` 823 (compile-time constants that javac inlines), `UserFeature` 238, `IrisEnabled` 76, `ExamEnabled` 61, `LectureEnabled` 59, `AtlasEnabled` 59 (class literals inside `@Conditional` annotations) |
| Boundary violations, non-core targets | import scan 2,110, jdeps 2,128, jQAssistant 2,145 (within 2%); ArchUnit 7,889 *instances* |

**Conclusions:**
- At module level, the cheap source scan matches the bytecode tools.
- At class level, the bytecode adds signature and fully-qualified-name edges. It also *loses* inlined constants and annotation-only references; for Artemis, those are the feature-toggle `@Conditional` wiring, which is architecturally relevant.

## Module dependency structure (jdeps)

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

## Interactive module map with click-through

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

### How the map counts a violation

The rule is Artemis's own, taken from `AbstractModuleAccessArchitectureTest`: a class in one module may use another module only through that module's `api`, `domain` or `dto` subpackage.
A module is the first package below `de.tum.cit.aet.artemis` (for example `quiz`, `exercise`); the subpackage is the next segment (`exercise.service`, `exercise.domain`).
A dependency from class A in module X to class B in module Y (X ≠ Y) is a violation when B's subpackage is anything else: `service`, `repository`, `web`, `config` and so on.
`core` is treated as a shared kernel and never counted (open question 4 in section 9); without that exemption the import-scan total rises from 2,106 to 6,244.
Artemis's per-module `getIgnoredClasses()` exemptions are not applied, so the 12 modules that have an access test can still show violations their test tolerates.

The edge panel shows three numbers, each counting a different unit:

| Number | Counts | Source |
| --- | --- | --- |
| class deps | every class → class dependency between the two modules, allowed or not | jdeps on the compiled bytecode |
| boundary violations | the subset of class → class pairs that break the rule, each pair counted once | our import scan of the source |
| ArchUnit instances | every single use that breaks the rule (each call, field, parameter or return type), each with its own source line | ArchUnit on the bytecode |

Example: `quiz → exercise` has 118 class deps, 32 of them break the rule, and those 32 pairs contain 95 individual uses.
The first one is `QuizExerciseService` calling `ExerciseService` at [`QuizExerciseService.java:1225`](https://github.com/ls1intum/Artemis/blob/d8fc4519563de28366e80edd77d2020a2c7a5157/src/main/java/de/tum/cit/aet/artemis/quiz/service/QuizExerciseService.java#L1225): `ExerciseService` lives in `exercise.service`, not in `exercise.api`.
Importing `exercise.domain.Exercise` from `quiz` is allowed and is not counted.
A node's "top violated targets" list ranks the modules it depends on by that boundary-violation count.

## Recovered clustering vs declared modules (Emerge graph + Louvain)

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

### What the clustering figure shows, in plain terms

The question is: if we ignore Artemis's package names and look only at which files use which, do the declared modules show up on their own?
If they do, the modules are real units of the design. If not, the package names say one thing and the code does another.

- **Community:** a group of files that use each other much more than they use files outside the group. Louvain is a standard algorithm that finds such groups from the dependency graph alone; it never sees the package names.
- **Each bar** is one community. Its label gives the number of files; the coloured segments show which declared modules those files come from (the top three, then the rest in grey).
  A bar that is one colour means a module that stands on its own (`iris`, `quiz`, `hyperion`). A mixed bar means several modules are so intertwined that the algorithm sees them as one unit: `core` + `account` + `admin`, and `assessment` + `exercise` + `programming`.
- **Modularity Q** scores a grouping from 0 to 1: how much more the files talk inside their groups than random wiring would predict. Louvain's grouping scores 0.56 and the declared modules score 0.40, so the code has a tighter grouping than the one its package names draw.
- **NMI** (normalized mutual information) measures how closely two groupings match: 1 is identical, 0 is unrelated. Louvain vs the declared modules scores 0.50 to 0.53, so they match about halfway.
- **ARI** (adjusted Rand index) is another match score from 0 to 1. Running Louvain again with a different random seed gives a grouping that agrees with the first only at 0.50 to 0.60, so the algorithm's own answer is not stable.

What we take from it: the mixed bars are a useful design observation (these modules do not stand alone), but clustering is too unstable to rank or score anything with.
The declared modules plus the repo's own access rule are the better ground truth.

## Spring Modulith's own C4 diagram

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

## Code-level design debt per module (PMD, lizard)

PMD design-rule violations per module, ranked by violations per 100 files (modules with at least 20 files):

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

Most complex functions (lizard, by cyclomatic complexity); each link opens the function's line range at the pinned SHA:

*(Figure: interactive view in the HTML version of this report, not included in Markdown.)*

**The `hyperion` module stands out:**
- It was created on 2025-09-11 (`06c544c392`, #11284, "Initialize Hyperion module using Spring AI") and has grown to 411 files in 96 commits.
- It has 143 PMD design violations per 100 files, second only to `buildagent` (145).
- It holds 6 of the 8 most complex functions in the server, topped by `StagedGenerationRunner.java:343`: CCN 152 in one 548-line method.
- This is a concrete, checkable "emerging hotspot after March 2025" for the bonus.

## What this changes in the recommended design

| Lesson | Consequence |
|---|---|
| All extractors agree at module level | Keep the source import scan plus tree-sitter for the module map. Add jdeps or ArchUnit only when we want class-level precision and line numbers from bytecode (5-minute build) |
| ArchUnit gives `file:line` for every rule hit in under 3 s | If the build works, run our module and layer rules with an ArchUnit probe. It is the cheapest source of traceable evidence |
| Off-the-shelf rule sets misfire (Modulith: 47k messages; jQAssistant Spring rules flag `*Api` facades) | Encode each repo's *own* conventions as rules, as section 1.3 proposes, rather than generic defaults |
| Clustering disagrees with the declared modules and with itself | Do not use Louvain, Bunch or ACDC for ranking. At most, show "modules that cluster together" (for example core + account + admin) as a design observation |
| Raw tool diagrams are unreadable (9,085 px C4, Emerge hairball) | Aggregate, order (DSM), and filter (only violating edges, minimum weight), as in the views above |
| Code metrics single out a new module | Combine the structural findings with PMD/lizard per module, and date modules by their first commit for the before/after story |

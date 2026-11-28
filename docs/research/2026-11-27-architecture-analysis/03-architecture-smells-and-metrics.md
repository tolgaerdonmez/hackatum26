# 3. Architecture smells and metrics

## 3.1 Definitions, evidence, tools

| Metric / smell | Definition | Evidence strength | Who computes it |
|---|---|---|---|
| **Cyclic dependency** | two or more components that reach each other; find with SCCs (Tarjan) | well-founded: DV8 anti-patterns (clique, package cycle) correlate with bug/change-proneness ([TSE'19](https://www.cs.drexel.edu/~yc349/papers/2019/tse2019.pdf)); Arcan smells → more change ([Sas et al.](https://boa.unimib.it/handle/10281/332145)) | ArchUnit slices, Modulith, dependency-cruiser, Arcan, networkx |
| **Boundary / layering violation** | edge into another module's internal package (Artemis: not `api/domain/dto`) | rule-based, so it is only as good as the rule; here the rule is the team's own | ArchUnit, Modulith, dependency-cruiser `forbidden` |
| **Hub-like dependency** | component with many incoming **and** outgoing deps ([Arcan](https://essere.disco.unimib.it/wiki/arcan/)); DV8 "Crossing" adds co-change | Arcan precision 70 to 100% reported ([EMSE'22](https://link.springer.com/content/pdf/10.1007/s10664-022-10132-7.pdf)); thresholds *unverified* | Arcan, DesigniteJava |
| **God component** | component far larger (LOC) than its peers | weaker | trivial from LOC |
| **Unstable dependency** | component depends on one less stable (higher I) than itself; Arcan uses a 30% threshold ([ICSA](https://boa.unimib.it/bitstream/10281/215588/1/08498240.pdf)) | studied in Arcan papers | Arcan |
| **Martin metrics** | Ca = afferent, Ce = efferent; **I = Ce/(Ca+Ce)**; **A = abstract/total types**; **D = \|A + I − 1\|** ([Martin 1994](https://bccdev.ime.usp.br/tccs/2010/lucianna-joao/arquivos/referencias/oodmetrics.pdf)) | folklore-leaning: no strong outcome validation found for D | dependency-cruiser (I), CodeQL (D) |
| **Propagation cost** | PC = non-zero cells of the transitive closure of the file DSM / n² ([MacCormack 2006](https://pubsonline.informs.org/doi/10.1287/mnsc.1060.0552)) | correlates with maintenance (r 0.53 to 0.68) but is size-sensitive and varies 12% across releases ([DL paper](https://www.cs.drexel.edu/~yc349/papers/2016/icse2016-DL.pdf)) | DV8; easy bitset closure ourselves |
| **Core-periphery** | core = largest cyclic group; classify files by visibility fan-in/out ([Baldwin et al.](https://dash.harvard.edu/bitstream/handle/1/10646422/baldwin%2cmaccormack%2crusnak_hidden-structure.pdf?sequence=3)) | 70 to 80% of 1,286 releases have it | ourselves |
| **Decoupling Level (DL)** | DRH-layered modularity score ([Mo et al. ICSE'16](https://www.cs.drexel.edu/~yc349/papers/2016/icse2016-DL.pdf)) | **best-founded**: 129 projects, 2% variation across releases, r −0.61 to −0.77 with maintenance measures | DV8/Titan only; DRH clustering is non-trivial, so skip for 1 day |
| **Architecture debt hotspots** | groups of architecturally connected files whose maintenance cost grows; 51 to 85% of effort spent on "interest" in 7 Apache projects ([Xiao ICSE'16](https://personal.stevens.edu/~lxiao6/papers/ICSE-16-Debt.pdf)) | well-founded; needs history | DV8; approximable as co-change + structural edge |
| **Newman modularity Q** | Q = (1/2m) Σᵢⱼ [Aᵢⱼ − kᵢkⱼ/2m] δ(cᵢ,cⱼ) ([Newman 2006](https://arxiv.org/abs/physics/0602124)) | generic network science | networkx, Emerge |
| **MoJoFM / TurboMQ** | clustering-comparison scores | biased; can be gamed ([Lutellier](https://www.cs.purdue.edu/homes/lintan/publications/archrec-icse15.pdf)) | ARCADE |

**Pick for robustness:**
- Lead with SCCs, boundary violations, Ca/Ce/I, and hub-like/god components. All are deterministic and stable.
- Add co-change "modularity violations" (structurally independent files that change together) from git.
- Treat PC as a secondary, size-normalized number.
- Skip clustering-based smells as primary signals.

## 3.2 Measured on Artemis (server, import graph)

| Measure | Value |
|---|---|
| Module SCC | **one SCC of all 33 modules** (plus `(root)`) |
| Package-level SCCs | 5 SCCs; the largest has **354 packages** |
| Module edges | 426 directed module pairs; 367 when `core` (shared kernel) is excluded, and those still form one 30-module SCC |
| Heaviest dependencies | `programming → core` 579 class imports, `assessment → core` 388, `exercise → core` 358 |
| Boundary violations (team rule, all modules) | 6,244 class imports in 282 module pairs; **2,106 in 247 pairs when `core` is treated as an allowed shared kernel** |
| Top non-core violations | `programming → exercise` 89, `programming → localvc` 67, `localvc → programming` 63, `text → exercise` 51, `hyperion → programming` 49 |
| Top fan-in classes | `core.config.Constants` 943, `account.domain.User` 491, `course.domain.Course` 371, `exercise.domain.Exercise` 285, `account.repository.UserRepository` 284 |
| Martin I extremes | `hyperion` I=0.83 (Ca 4, Ce 19), `demo` 1.00, `calendar` 0.71; `communication` 0.34, `account` 0.37, `lecture` 0.37 |

Client (TS import graph): 390 module edges, **119 mutual module pairs**. Top fan-in files: `foundation/language/translate.directive.ts` 703, `foundation/pipes/artemis-translate.pipe.ts` 654, `exercise/shared/entities/exercise/exercise.model.ts` 322.

## 3.3 Turning the tangle into actionable findings

Saying "everything is in one cycle" is true but gives no one anything to do. Ranking the **mutual pairs by the weight of their lighter direction** turns the tangle into concrete edits:

| Finding (example) | Weight (heavy / light) | Evidence | Why it is actionable |
|---|---|---|---|
| `hyperion ↔ programming` | 141 / **3** | `programming/service/ProgrammingExerciseImportService.java:25-26`, `programming/service/ProgrammingExerciseMutationGuardService.java:13` import `hyperion.api.*` | Removing 3 imports breaks a 2-cycle. They do go through `api`, so this is legal under the team's rule but still a cycle: "rule-compliant but cyclic" |
| client `foundation ↔ course` | 333 / **2** | `foundation/util/course.util.ts:1`, `foundation/util/utils.ts:4` import `course/shared/entities/course.model` | `foundation` is meant to be the lowest client layer, so this is a layering inversion with a 2-line fix |
| client `foundation ↔ admin` | 216 / **1** | `foundation/service/base-api-http.service.ts:1` imports `HttpMethod` from `app/admin/metrics/metrics.model` | A base HTTP service depends on an admin page model; the fix is moving one enum |
| client `foundation ↔ exam`, `↔ communication` | 295 / 1, 177 / 1 | `foundation/types/sidebar.ts:6-7` | Same pattern |
| `exercise ↔ programming` | 212 / 134 | heavy both ways | Not a quick fix: the base module knows its specializations. This is a design finding for the LLM judge to explain |

A greedy feedback-arc set (repeatedly cutting the lightest intra-SCC edge) needs 264 edges and 2,243 imports to make the non-core module graph acyclic. That figure supports the summary sentence "Artemis's modules are not layered", while the mutual-pair table gives the top-N fixes.

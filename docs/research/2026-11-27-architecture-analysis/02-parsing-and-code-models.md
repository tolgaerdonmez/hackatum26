# 2. Parsing and code models

## 2.1 Comparison

| Approach | Precision | Measured / cited speed | Setup cost | Graph yielded | Fit for us |
|---|---|---|---|---|---|
| **Regex import scan** | lexical; misses same-package Java deps and FQN uses, over-counts unused/wildcard imports ([Lutellier](https://www.cs.purdue.edu/homes/lintan/publications/archrec-icse15.pdf)) | **measured 0.3 s Java, 0.4 s TS** | none | file/class import edges | Baseline for the module graph (module-level errors are small) |
| **tree-sitter** | syntactic, error-tolerant ([site](https://tree-sitter.github.io/tree-sitter/)) | **measured 25.6 MB/s Java, 20 MB/s TS**; whole Artemis about 1.7 s | pip/npm wheels, no build | concrete syntax tree; queries for classes, methods, annotations, constructor params, calls | **Primary extractor**: declarations, stereotypes, constructor injection (8,358 ctor param types captured), Angular `inject()` (3,516) and decorators (1,564), method spans for line ranges |
| **ast-grep** | syntactic (tree-sitter patterns) | "ten thousand files in sub seconds" ([guide](https://ast-grep.github.io/guide/introduction.html)) | single binary | matches | Handy for rule-style findings (YAML rules) |
| **Semgrep CE** | syntactic + intraprocedural; cross-file only in Pro ([docs](https://semgrep.dev/docs/semgrep-code/semgrep-pro-engine-intro)) | fast | low | matches, no graph | Security-ish findings only; not architecture |
| **dependency-cruiser** | resolves TS paths via the compiler | measured 11.6 s | `npx` | module graph + rules + metrics | TS cross-check / validation of our scanner |
| **scip-java** | semantic, type-resolved | no benchmark found | **needs a successful Gradle build** as a javac plugin ([docs](https://github.com/sourcegraph/scip-java/blob/main/docs/getting-started.md)) | SCIP defs/refs/occurrences | Too risky for 1 day unless the build is trivial |
| **scip-typescript** | semantic (TS checker) | about tsc speed: 1k to 5k LOC/s, about 2M SLOC in 20 min on M1 ([blog](https://sourcegraph.com/blog/announcing-scip-typescript)) | tsconfig + `node_modules`; OOM risk | SCIP | Possible for precise TS refs, but ~5 min for Artemis plus install |
| **LSIF** | — | superseded by SCIP ([announcement](https://sourcegraph.com/blog/announcing-scip)) | — | — | Skip |
| **Joern (CPG)** | semi-semantic, AST+CFG+data-flow ([docs](https://docs.joern.io/code-property-graph/)) | not verified at 1M LOC; docs tell you to raise `-Xmx` | medium (JVM) | code property graph | Overkill for architecture |
| **CodeQL** | fully semantic | not verified | build or `none` mode | relational DB | Overkill; license fine for OSS |
| **JavaParser + SymbolSolver / Spoon** | type-resolved with classpath | no benchmarks; JavaParser solver not thread-safe ([#2671](https://github.com/javaparser/javaparser/issues/2671)) | low to medium | AST + types | Only if call-level precision becomes necessary |
| **ts-morph** | semantic (TS API) | tsc speed | tsconfig | AST + types | Same as scip-typescript, more control |

## 2.2 Resolution strategy without a build

1. Index every declared type with tree-sitter, keyed by FQN = package + class name.
2. Resolve each simple type name used in a file: explicit import first, then same package, then wildcard import.
3. Drop anything unresolved; those are JDK and library types, which do not matter at the architecture level.
4. On Artemis this covers imports exactly, and same-package edges never cross a module boundary. So the module-level graph is correct for boundary and cycle analysis even though class-level coupling is undercounted.

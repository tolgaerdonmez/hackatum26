# Repository-specific rules: discover, classify, check

The module access rule above is Artemis's own, so the map only works for repositories that state such a rule.
The proposal from the board review: build a tool that finds each codebase's own rules and sorts them into two kinds.

- **Deterministic rules** can be decided by a machine: a banned annotation, a banned import, an allowed dependency direction, a size threshold. For these, the system finds the tool the repo already uses to enforce them, or writes a check of its own.
- **Guideline rules** are written as prose and need judgment: "keep `inject()` fields first" is mechanical, but "do not document cosmetic layout details" is not. These go into our own rule catalog, each with its source quote and line, and our own checks (heuristics or an LLM judge, labelled as judgment) analyze the code against them.

## Where Artemis keeps its rules

| Source | What it holds | Size | Kind | Enforced by |
| --- | --- | --- | --- | --- |
| `src/test/java/**/architecture/` (ArchUnit) | module boundaries, layer rules, banned annotations, naming | 203 files, about 171 tests | deterministic | itself, required CI check |
| `eslint.config.mjs` + `config/eslint/rules/` | client layer imports (`no-restricted-imports`), 19 custom rules (signals, design system, a11y) | 877-line config | deterministic | itself, required CI check |
| `config/checkstyle/checkstyle.xml` | 4 rules plus 2 regex bans (`Objects.requireNonNull`, string literals in `isLoaded`) | 6 rules | deterministic | itself |
| `supporting_scripts/security/semgrep/artemis-security.yml` | request values into file paths or processes, forwarded headers | 5 rules | deterministic | itself, blocking on ERROR only |
| Ratchet scripts (`analyze_java_files.py`, `find_slow_queries.py`) | class size, injected dependencies, fetch joins | 4 thresholds | deterministic | themselves |
| `AGENTS.md` "Non-negotiables" | server, client and everywhere rules | 22 bullets (11 server, 8 client, 3 everywhere) | mostly deterministic, written as prose | partly by the tools above |
| `skills/*/SKILL.md`, `documentation/docs/developer/guidelines/*.mdx` | procedures, reasons, exceptions | 8 skills, 22 guideline pages | guideline | nothing |
| `.coderabbit.yaml` path instructions | per-path review instructions | 6 path blocks | guideline | the AI reviewer, advisory |

Inventory from the pinned clone; the tool and rule counts come from the team's static-analysis research on main (`hackathon/research/2026-11-27-artemis-static-analysis/01-artemis-current-state.md`).

## Prototype: are the stated rules enforced, and are they followed?

A text search for 14 of the 22 non-negotiables over production code, plus a search of the ArchUnit and ESLint sources for an enforcer of each:

| Non-negotiable | Raw text hits | After reading the hits | Enforcer found |
| --- | --- | --- | --- |
| no `@Transactional` outside repositories | 3 files | all 3 are in comments that explain why there is no transaction | ArchUnit `ArchitectureTest.java:390-397` |
| no Jackson tree model in production | 0 | clean | ArchUnit |
| no `EntityManager` fields outside `core.config` | 1 file | not read yet | ArchUnit |
| no `FetchType.EAGER` on `@OneTo*`/`@ManyToMany` | 8 annotations | the rule allows a named list (`FIELDS_ALLOWED_TO_FETCH_EAGERLY`); not checked against it yet | ArchUnit |
| locale for case conversion | 1 | a comment | ArchUnit |
| no direct Hazelcast or Redis | 3 files | health indicators and auto-config, which the rule likely exempts; not verified | ArchUnit |
| no `ngOnChanges` | 44 | all 44 are in comments | ESLint custom rule |
| `@Service()` instead of `providedIn: 'root'` | 57 | generated OpenAPI clients and justified line-level disables (the config documents the pipe case) | ESLint |
| no structural directives, no `[ngStyle]`, no `setInput`, no navigation in guards | 0 each | clean | ESLint |

What the prototype shows:

1. **Artemis follows the stated rules it enforces.** Every rule with an enforcer came back clean once the hits were read; the existing gates work.
2. **Text search is not good enough.** Almost every raw hit was a comment, generated code, or an exemption the repo grants on purpose. The checks have to be syntax-aware (tree-sitter or ast-grep, which skip comments) and have to honour the repo's own exemption mechanisms: allowlists, `getIgnoredClasses()`, justified `eslint-disable` lines, generated folders.
3. **The real findings are in the gap between "stated" and "enforced".** The module access rule is stated for every module but checked for 12 of 33; applied to all, it gives the 2,106 boundary violations above. The value of the tool is to find such gaps and the rules nobody checks, not to re-run the repo's own gates.

## How it fits the pipeline

1. **Discover:** look for rule-carrying files by name and content: architecture test folders and ArchUnit imports, lint configs and local rule folders, Semgrep/ast-grep/Checkstyle/PMD/dependency-cruiser configs, ratchet scripts in CI, and `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, guideline docs and AI-reviewer configs.
2. **Extract into one catalog:** one entry per rule with an id, the source file and line, the quoted text, its scope (paths, modules), its kind (deterministic or guideline), its enforcer (tool and file, or none), and its exemptions. Config rules are parsed; prose rules are extracted by an LLM, which only proposes entries, each tied to its quote and line, cached by file hash so reruns are identical.
3. **Compile the deterministic ones:** a prose rule that is mechanically checkable becomes a check in our own engine (an import-graph rule, a tree-sitter query, or an ArchUnit probe when the repo builds), run over the whole scope the rule states, not only where the repo's own enforcer looks.
4. **Report per rule:** enforced and clean; enforced but narrower than stated (gap); stated and unenforced (with how often it is broken); guideline (judgment, sampled on hotspots). Every violation carries `file:line` at the pinned commit.

This adds a third kind of ruleset to the lint aggregator on main, which already labels each finding as coming from our uniform baseline or from the repo's own config: **the repo's stated rules, checked by us.**

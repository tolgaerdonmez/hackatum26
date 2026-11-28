# Architecture analysis agent (`arch-agent`)

Architecture analysis of a repository on top of our own static analysis, in three steps:

1. **`rules`, once per repository:** an LLM session chooses the architecture style(s) from a fixed [rubric](rubric/styles.md) and writes the repository's rule registry: every rule the repository states itself (its architecture tests, with their exemptions), the rubric rules of its style and observed conventions, each precise enough to check mechanically. A person reviews it; it is stored as `analysis/rules/<repo>.yml`.
2. **`analyze`, every run:** every stored rule is checked deterministically over the whole scope (no LLM), then reviewer sessions, one per module or slice of a large module, read the code each module is built around until a weighted coverage target and record the architecture problems they confirm. The report then ranks every finding deterministically ([Ranking](#ranking-and-report)): no model ranks anything.
3. **`eval`:** scores runs against the [golden sets](../../analysis/goldens/README.md) (recall, recall of the serious items, look-alikes reported, overlap between runs).

It runs [pi](https://github.com/earendil-works/pi) programmatically through its SDK (`@earendil-works/pi-coding-agent`), not the pi TUI, and traces every model call and tool call to a local [Arize Phoenix](https://github.com/Arize-ai/phoenix).

## How it works

```text
depgraph out dir (graph.json, architecture.json) ─┐
checkout (read-only) + analysis/ignore/<repo>.yml ┴─> Analysis (src/analysis.ts): agent scope = production code,
lint aggregator findings.json (optional) ─────────────> lint_findings tool          tests hidden except rule sources

rules    rule-deriver session (prompts/rules.md + rubric/styles.md)
           orient, list_rule_sources + read_file on the architecture tests, check_rule on every draft rule
           record_registry (validated, every rule run once) ─> registry.yml (--write: analysis/rules/<repo>.yml)

analyze  analysis/rules/<repo>.yml ─> checkRule for every dependency / content / cycle rule (src/registry.ts, no LLM)
           ─> one finding per forbidden target file, cycle pair or file (origin rule-check)
         planUnits: modules, large ones split by layer (≤ --unit-lines) ─> reviewer sessions, --concurrency at a time
           (prompts/reviewer.md): structure, read_file the weighted core, grep / ast-grep, record_finding (origin review)
           coverage below target ─> asked again with the next files (twice at most)
         rank every finding (src/rank.ts, no LLM) ─> findings.json, findings.md, rules.json, coverage.json, cost.json,
           evidence.json, rejected.json, run.json

eval     findings.json of one or more runs + analysis/goldens/<repo>/ ─> eval-<runs>.json
every LLM and tool call ─> src/tracing-extension.ts ─> OpenInference spans ─> Phoenix (http://localhost:6006)
```

- **Scope**: every tool hides what `analysis/ignore/<repo>.yml` ignores (generated code, docs, exercise templates, migrations, translations, ...) and what its `agent` section hides from agents: by default test code, plus content the file lists (for Artemis the problem-statement assets). The `rule_sources` globs (for Artemis the ArchUnit architecture tests) stay readable so the `rules` step can read the rules they state. depgraph's graph is used without the hidden files and every edge touching them.
- **Tools** (`src/extension.ts`): `repo_overview`, `list_dir`, `list_modules`, `module_summary`, `module_dependencies`, `layer_matrix`, `file_info` (Layer 1 metrics, god-class data), `rule_violations` (depgraph's declared rules), `clusters`, `hotspots` (depgraph's Fix-first list), `read_file`, `search_code` (ripgrep), `ast_search` ([ast-grep](https://ast-grep.github.io), pinned in `package.json`; Java, TypeScript, HTML, Kotlin, Python and Dart) and `lint_findings` (PMD, Checkstyle, ESLint, lizard via the [lint aggregator](../lint-aggregator/README.md)). The `rules` step adds `list_rule_sources`, `check_rule` and `record_registry`; reviewers add `rule_hits`, `coverage_status` and `record_finding`.
  A layer is the package or folder directly below a module root (`api`, `service`, `web`, `repository`, ...), taken from depgraph's declared modules file (`apps/depgraph/modules/<repo>.yml`).
- **Read-only**: pi's built-in `read`, `bash`, `edit` and `write` tools are not enabled. The only writes are `record_registry` and `record_finding`, which validate their input and write fixed files in the run's output directory.
- **Evidence and validation**: each analysis tool result gets an id (`E<n>`) and remembers the paths and `file:line` locations it showed. `record_finding` rejects a finding (and tells the model what to fix) when an evidence id does not exist, a cited path is missing or outside the scope or not shown by the cited evidence, a line range is outside the file or overlaps no line the cited evidence showed, a `target_path` is not a file in the scope, an `import_line` is not a real dependency to `target_path`, or `rule_id` is not a registry rule. `record_registry` rejects an invalid registry, a declared rule without a `path:line` source, and a dependency, content or cycle rule that checks nothing.
- **Cost and budget**: every assistant message's token usage and pi's catalog cost go into the LLM span, `cost.json` (per call, per agent, reviewers together) and the run summary. When `--budget-usd` or `--budget-tokens` is reached, running sessions are aborted, further tool calls are blocked, waiting units are skipped and the report is written with what was recorded. Phoenix's trace total equals `cost.json` (LLM spans report prompt tokens as input + cache reads + cache writes; roll-ups on agent and run spans use `arch.*` names).
- **Jev compaction** (`--compact-at N`): every session the agent starts (the rule deriver and each reviewer) compacts its context once it passes N tokens, keeping the newest `--keep-recent` tokens untouched.
  The compaction runs through [fast-jev-compaction-pi](https://github.com/zaycruz/fast-jev-compaction-pi), pinned in `package.json` and reviewed before it was added. TypeSafe's Jev decides which old tool calls and results to drop or truncate, and everything kept stays verbatim. Settings are in `.pi/fast-jev-compaction.json`.
  It needs `TYPESAFE_API_KEY` in the environment. When the key is missing, or Jev declines or fails, pi's built-in summary runs on the session's own model, so every model call stays on the CHECK24 endpoint.
  Each compaction goes into `cost.json` (`compactions`: engine, tokens before and after, Jev's keep/drop counts) and `run.json`. Jev's tokens are priced at its catalogue price ($0.042 per 1M input).
  Evidence ids stay valid after a compaction, because the evidence registry lives in the run state, not in the model's context.
  Measured on the three golden modules (2026-11-28), compacting at 40,000 tokens:

  | Setting | Tokens | Cost | Time | Review findings | Review-only recall |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | Off (4 runs) | 3.7M | $0.113 | 107 s | 12.8 | 46% |
  | On, 11 compactions per run (2 runs) | 1.1M | $0.086 | 76 s | 8 | 26% |

  Jev truncates nearly every file the reviewer read, so it records fewer problems. A looser keep threshold (0.25) gave no saving ($0.114) and no better recall (16%, 1 run). Compaction is therefore off by default.

## Rule registry

`analysis/rules/<repo>.yml`, written by `rules --write` and reviewed by a person (set `reviewed: true`). Every later run checks exactly these rules, so the same commit gives the same rule violations.

```yaml
version: 1
repo: artemis
commit: d8fc451956
reviewed: false
styles:
  - { id: server-modular-layered, part: server, name: Modular monolith, description: ..., sources: [...] }
rules:
  - id: repository-no-service
    style: server-modular-layered
    origin: declared                  # declared (the repository states it) | rubric | inferred
    source: src/test/java/.../ArchitectureTest.java:120
    statement: Repositories must not depend on services
    kind: dependency                  # dependency | content | cycle | manual
    from: { annotations: [Repository] }
    to: { annotations: [Service] }
    except_from: ["**/DistributedSomething.java"]   # the repository's own exemptions
  - id: module-access
    kind: dependency
    from: { parts: [server] }
    to: { parts: [server] }
    relation: cross_module            # any | cross_module | same_module
    allow: [{ layers: [api, domain, dto] }, { modules: [core] }]
  - id: no-transactional-in-resources
    kind: content
    files: { annotations: [RestController] }
    forbid: '^\s*@Transactional'      # or require: <regex>
  - id: no-module-cycles
    kind: cycle
    level: module                     # module | package: no two depend on each other
    files: { parts: [server] }
  - id: thin-controllers
    kind: manual
    review: business rules belong in services; controllers validate, delegate and map
```

A selector's fields (`paths` globs, `parts`, `modules`, `layers`, `annotations` on the main type or Angular decorators, `name` regex on the class name) must all match; the values inside one field are alternatives.

## Ranking and report

Registry violations become one finding per thing to fix: a dependency rule's violations are grouped by the forbidden target file (one fix: expose it through the module's api or move it), a cycle rule's per pair of modules or packages (located at the weaker direction, the cheapest cut), a content rule's per file. Every finding, reviewer findings included, then gets a deterministic impact (dependents, modules spanned, hotspot, LOC, effort), a score and a rank (`src/rank.ts`):

```text
dependency  w x log2(1 + importing files) x (1 + hotspot(target))
cycle       w x level x log2(1 + imports kept) x (1 + 1 / imports to cut)        level: module 1, package 0.5
content     w x log2(1 + matching lines) x (1 + hotspot(file))
review      log2(2 + fan-in + fan-out(primary)) x (1 + hotspot(primary)) x (1 + 0.25 x min(4, modules depending on primary - 1))
w           rule origin: declared 1, rubric 0.6, inferred 0.4
```

A review finding's primary file is the cited file of the reviewed module with the highest structural weight, not the model's first location, and the model's confidence is shown but not scored: what a reviewer reports varies between runs, how a file ranks does not. A review finding that cites the same import line (or a short range containing it) or forbidden target as a rule-check finding confirms it; both keep their own score and the report shows each under the other. An import the importer uses only in comments (Javadoc `{@link}`) is marked `comment_only` and does not count; a dependency or cycle finding made only of such imports scores 0 and is listed as a likely false positive (bytecode-based tests such as ArchUnit do not see these imports). Ties are broken by id; rule-check ids are hashes of the rule and the target, pair or file, so they stay the same across runs, and review ids hash the kind and primary location.

`findings.md` opens with ten findings to fix first: the highest-ranked rule-check findings (at most three per rule), then the highest-ranked review findings (one per primary file, at most half the list); with `--modules`, only findings involving those modules. Entries are numbered 1 to 10 and carry their overall rank. After that come the modules in scope (size and imports within the analysed part, cycles, findings, each finding counted for its target module, both modules of a cycle, else its primary location's module), the ranked review findings, the five highest-ranked findings of each rule, the likely false positives, the registry, coverage and styles. `run.json` lists the Fix-first entries as `top10` (rule-check ids, `review|<primary file>` for review entries); `eval` recomputes each run's Fix first with the current formula and reports how many entries two runs share. Every location links to the code at the analysed commit (`code_url`, from depgraph's `sourceBase`) and to the file in depgraph's viewer (`graph_url`, relative to the run directory); both are stored per location in `findings.json`. A failed or stopped run, or a unit that was not reviewed completely, says so at the top of the report, and the CLI exits with 1.

## Review coverage

Reviewers do not read every file. A unit's coverage is weighted by structural importance:

```text
weight(file)      = sqrt(LOC) x (1 + log2(1 + fan-in)) x (1 + hotspot)
weighted coverage = sum(weight x share of the file's lines read) / sum(weight)
```

so reading the files a module is built around (its central services, APIs, entities) reaches the target first; the default target is 40% per unit (`--coverage`). `coverage.json` reports per unit and module the weighted and the plain line coverage and the files read. Which target is enough is measured with `eval`: recall against the golden sets at different targets.

## Setup

Needs Node.js with npm, [uv](https://docs.astral.sh/uv/) for Phoenix (nothing is installed globally; without a running Phoenix the run still writes all its files and only loses the trace) and the CHECK24 key through cylinder (below). Other pi providers work with the user's pi credentials in `~/.pi/agent/auth.json`, read in place and never copied. Any Anthropic-compatible endpoint works as provider `anthropic-env` (models `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, priced like the CHECK24 catalogue) when `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` (or `ANTHROPIC_API_KEY`) are set, e.g. `--model anthropic-env/claude-opus-5-5`.

```sh
cd apps/arch-agent
npm ci
scripts/phoenix.sh start                # http://localhost:6006, keeps running in the background
```

### CHECK24 hackaTUM LLM endpoint (default)

`src/providers.ts` adds the [CHECK24 hackaTUM endpoint](https://hackatum.check24.de/llm) (OpenAI and Anthropic pass-through, one key per team, a daily spending cap per team) as two pi providers: `hackatum` (OpenAI Responses API: `gpt-6-luna`, `gpt-6-sol`, `gpt-6.1-sol`, `gpt-5.6-luna`) and `hackatum-anthropic` (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`), priced from the endpoint's catalogue. The default model is `hackatum/gpt-6-luna`.
The key is read from `CHECK24_LLM_API_KEY` at request time and never written anywhere. It comes from the repository's [cylinder store](../../.cylinder/README.md): with the `hackatum26-llm` profile set up as described there, start a grant and run the agent under it, which hands the key to the agent's process only:

```sh
G=$(cy grant arch-agent-run --profile hackatum26-llm --max-ttl 8h --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["grant"])')
cy run --grant "$G" --end-on-exit -- npm run arch-agent -- analyze --graph ../depgraph/out/artemis --lint /tmp/lintagg-artemis/findings.json
```

The app keeps pi's agent directory in `.pi-agent/` (git-ignored, set through `PI_CODING_AGENT_DIR`), so the user's global pi packages, extensions and settings do not load into the agent.

`scripts/phoenix.sh start|stop|status|logs` runs Phoenix with `uvx` as a background process that survives the shell; `PHOENIX_DIR` sets its data directory (default `~/.local/share/arch-agent-phoenix`), `PHOENIX_PORT` the port (default 6006).
### OpenRouter

For repositories whose code must not go to the CHECK24 endpoint, `openrouter-env` (`src/providers.ts`) sends every request to [OpenRouter](https://openrouter.ai) instead: it is registered when `OPENROUTER_API_KEY` is set, and the cylinder profile `hackatum26-openrouter` provides it the same way as the CHECK24 key. Models: `openrouter-env/openai/gpt-6-luna` (the default model's equivalent, $0.10 / $0.50 per 1M tokens), `openrouter-env/anthropic/claude-haiku-5.5` and `openrouter-env/openai/gpt-6-sol`, priced from OpenRouter's model list. Pass `--model` on every command: the default stays `hackatum/gpt-6-luna`. Compaction is off by default, and its fallback runs on the session's model, so nothing else leaves for another endpoint.

## Usage

Build the analysis first, then derive the registry once, review it, and analyse:

```sh
ARTEMIS=/path/to/artemis   # the Artemis checkout listed in .references, see REFERENCE.md
cd apps/lint-aggregator && PYTHONPATH=src python3 -m lintagg scan "$ARTEMIS" --rulesets baseline,repo --out /tmp/lintagg-artemis
cd ../depgraph && npm run depgraph -- "$ARTEMIS" --findings /tmp/lintagg-artemis/findings.json --out out/artemis
cd ../arch-agent
npm run arch-agent -- rules --graph ../depgraph/out/artemis --scope server --write          # under cy run, see above
npm run arch-agent -- analyze --graph ../depgraph/out/artemis --lint /tmp/lintagg-artemis/findings.json
npm run arch-agent -- analyze --graph ../depgraph/out/artemis --no-review                    # rule checks only, no LLM
npm run arch-agent -- eval --run out/artemis/<run 1> --run out/artemis/<run 2>
```

| Option | Meaning |
| --- | --- |
| `--graph <dir>` | depgraph output directory (`rules`, `analyze`) |
| `--repo <dir>`, `--ignore <file>`, `--registry <file>` | Checkout (default `repo.root` in `graph.json`), ignore file (default `analysis/ignore/<repo>.yml`), registry (default `analysis/rules/<repo>.yml`) |
| `--lint <file>` | Lint aggregator `findings.json` for the `lint_findings` tool |
| `--scope <part>`, `--modules <a,b>` | Part to analyse (`server` or `client`, default `server`) and optionally only some modules |
| `--coverage <x>`, `--unit-lines <n>`, `--concurrency <n>` | Weighted coverage target per unit (default 0.4), largest unit before a module is split (default 12,000 lines), reviewers at a time (default 6) |
| `--no-review` | `analyze` without reviewers: deterministic rule checks only |
| `--compact-at <n>`, `--keep-recent <n>` | Compact a session's context with Jev once it passes n tokens (default 0, off), keeping the newest n tokens (default 12,000) |
| `--write` | `rules`: also store the registry as `analysis/rules/<repo>.yml` |
| `--model <provider/id>`, `--thinking <level>` | Model (default `hackatum/gpt-6-luna`) and thinking level (default `high` for `rules`, `medium` for reviewers) |
| `--budget-usd <n>`, `--budget-tokens <n>` | Stop when the run's LLM cost or tokens reach the cap (defaults 2 and 40,000,000) |
| `--out <dir>`, `--run-id <id>` | Output directory (default `out/<repo>/<run id>/`, git-ignored) |
| `--run <dir>` (repeatable), `--goldens <dir>` | `eval`: runs to score and the golden directory (default `analysis/goldens/<repo>`) |
| `--phoenix <url>` | Phoenix collector (default `http://localhost:6006`) |

The console prints the Phoenix trace id; open Phoenix, project `arch-agent`, to see a run as one trace: the run span, the rule-deriver or the review phase with one agent span per reviewer, and every LLM and tool call under it.

## Known limits

- Layers and modules come from depgraph's declared modules file; a repository without one has no layers, and rules then select by path globs and annotations only.
- Dependencies are depgraph's: static imports, Angular templates and matched HTTP calls; dependency injection by type and reflection are not seen. An import used only in Javadoc counts as a dependency, which ArchUnit (bytecode) does not count.
- Annotations are read from the lines above a Java file's first type declaration, Angular decorators anywhere in the file, decorators above a Python file's first top-level class and annotations above a Dart file's first class, mixin or enum (for example `injectable`, `LazySingleton`, `freezed`); meta-annotations are not resolved.
- Modules and layers come from the modules file depgraph used (`graph.json` `modules.file`, else `apps/depgraph/modules/<repo>.yml`); `--scope` takes any entry name of that file. In a layer-first layout (Clean architecture with `domain/`, `infrastructure/`, `presentation/` at the top) the modules are the layers and the "layers" below them are feature folders, so the rubric's layer rules are written with `modules` selectors.
- Golden sets are made and checked by models, not by the repository's maintainers.
- Cost is pi's catalog price for the model (for the CHECK24 endpoint: its listed input and output prices, with estimated cache prices), not the provider's bill.

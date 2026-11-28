# Architecture analysis agent (`arch-agent`)

An LLM agent that infers a repository's architecture style, derives the rules that style implies and checks them over the whole code base with our own static analysis as its tools.
It runs [pi](https://github.com/earendil-works/pi) programmatically through its SDK (`@earendil-works/pi-coding-agent`), not the pi TUI, delegates rule checks to subagents ([pi-subagents](https://github.com/nicobailon/pi-subagents), installed for this app only) and traces every model call, tool call and subagent run to a local [Arize Phoenix](https://github.com/Arize-ai/phoenix).

First working version (basic end-to-end test); the plan for the detailed version is still open.

## How it works

```text
depgraph out dir (graph.json, architecture.json) ─┐
checkout (read-only) + analysis/ignore/<repo>.yml ┴─> Analysis (src/analysis.ts)
                                                        │ queries (src/tools.ts), each result = evidence E<n>
orchestrator session (pi SDK, prompts/orchestrator.md) ─┤
  1 orient    repo_overview, list_modules, layer_matrix, rule_violations, search_code
  2 styles    record_styles  ─> styles.json
  3 rules     record_rules   ─> rules.json
  4 check     check_dependency_rule ... or subagent("rule-checker", one rule each, in parallel)
  5 findings  record_finding (validated) ─> findings.json
  6 report    finalize_report ─> findings.md, cost.json, evidence.json, run.json
every event ─> src/tracing-extension.ts ─> OpenInference spans ─> Phoenix (http://localhost:6006)
```

- **Tools** (`src/extension.ts`, a pi extension): `repo_overview`, `list_dir`, `list_modules`, `module_summary`, `module_dependencies`, `layer_matrix`, `file_info`, `rule_violations`, `clusters`, `grouping_compare`, `hotspots`, `read_source`, `search_code` and `check_dependency_rule`.
  They are deterministic queries over a prebuilt [depgraph](../depgraph/README.md) run and the checkout; the model decides which rule to check, the tool does the checking over every dependency in the graph.
  A layer is the package or folder directly below a module root (`api`, `service`, `web`, `repository`, ...), taken from depgraph's declared modules file (`apps/depgraph/modules/<repo>.yml`).
- **Read-only**: pi's built-in `read`, `bash`, `edit` and `write` tools are not enabled. The only writes are four validating tools that write fixed files in the run's output directory: `record_styles`, `record_rules`, `record_finding` and `finalize_report`.
- **Ignore file**: every tool hides the paths that `analysis/ignore/<repo>.yml` leaves out (generated code, docs, templates, migrations, translations, ...), loaded with depgraph's own loader (`apps/depgraph/src/ignore.ts`). depgraph already drops them from the graph; `read_source` and `search_code` filter them as well.
- **Evidence and validation**: each analysis tool result gets an id (`E<n>`) and remembers the paths and `file:line` locations it showed. `record_finding` rejects a finding (and tells the model what to fix) when its rule is not recorded, an evidence id does not exist, a cited path is missing, ignored or not shown by the cited evidence, a line range is outside the file, or an `import_line` is not a real dependency to `target_path` in the graph.
  Accepted findings are enriched with each location's module, layer, feature group, Louvain cluster and Layer 1 metrics (fan-in/out, cycle size, revisions, complexity, hotspot, Fix-first rank).
- **Subagents**: `.pi/agents/rule-checker.md` defines a `rule-checker` that checks one rule with the same tools (loaded through its `extensions:` list) and records its own findings. The orchestrator fans out with one call to pi-subagents' `parallel` workflow (pi-subagents allows one `subagent` call at a time). Children are forced to run in the foreground, inside the same process, so they share the run state (evidence, rules, findings, cost); a background child would run in a separate process without it. Subagents resolve credentials through the app's private agent directory, which holds none, so the CLI puts the user's existing key for the model's provider into its own process environment (from `pi auth print-api-key`); it is never written to disk.
- **Cost and budget**: every assistant message's token usage and pi's catalog cost go into the LLM span, `cost.json` (per call and per session/subagent) and the run summary. When `--budget-usd` or `--budget-tokens` is reached, the running session is aborted, further tool calls are blocked and the report is written with what was recorded.
  Phoenix computes a trace's cost itself from the LLM spans' token counts and its own price table, so each LLM span reports prompt tokens as input + cache reads + cache writes, with the cache details; Phoenix's trace total then equals `cost.json`. Agent and run spans carry their roll-ups as `arch.cost_total` and `arch.tokens_total`, which Phoenix does not add up again.

## Setup

Needs Node.js with npm, [uv](https://docs.astral.sh/uv/) for Phoenix (nothing is installed globally) and pi credentials for the model's provider in `~/.pi/agent/auth.json` (for the default model, `pi auth login` for `opencode-go`). Credentials are read in place and never copied.

```sh
cd apps/arch-agent
npm ci
pi install npm:pi-subagents@0.90.0 -l   # project-local: writes .pi/settings.json (committed) and .pi/npm/ (ignored)
scripts/phoenix.sh start                # http://localhost:6006, keeps running in the background
```

### CHECK24 hackaTUM LLM endpoint

`src/providers.ts` adds the [CHECK24 hackaTUM endpoint](https://hackatum.check24.de/llm) (OpenAI and Anthropic pass-through, one key per team, a daily spending cap per team) as two pi providers: `hackatum` (OpenAI Responses API: `gpt-6-luna`, `gpt-6-sol`, `gpt-6.1-sol`, `gpt-5.6-luna`) and `hackatum-anthropic` (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`), priced from the endpoint's catalogue.
The key is read from `CHECK24_LLM_API_KEY` at request time and never written anywhere. It comes from the repository's [cylinder store](../../.cylinder/README.md): with the `hackatum26-llm` profile set up as described there, start a grant and run the agent under it, which hands the key to the agent's process only:

```sh
G=$(cy grant arch-agent-run --profile hackatum26-llm --max-ttl 8h --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["grant"])')
cy run --grant "$G" --end-on-exit -- npm run arch-agent -- --graph ../depgraph/out/artemis --model hackatum/gpt-6-luna
```

Subagents inherit the orchestrator's model. Other catalogue models are one line each in `src/providers.ts`.

The app keeps pi's agent directory in `.pi-agent/` (git-ignored, set through `PI_CODING_AGENT_DIR`), so the user's global pi packages, agents and settings do not load into the agent; only the project-local packages in `.pi/settings.json` do.

`scripts/phoenix.sh start|stop|status|logs` runs Phoenix with `uvx` as a background process that survives the shell; `PHOENIX_DIR` sets its data directory (default `~/.local/share/arch-agent-phoenix`), `PHOENIX_PORT` the port (default 6006).

## Usage

Build the analysis first, then run the agent on it:

```sh
cd apps/depgraph
ARTEMIS=/path/to/artemis   # the Artemis checkout listed in .references, see REFERENCE.md
npm run depgraph -- "$ARTEMIS" --findings /tmp/lintagg-artemis/findings.json --out out/artemis
cd ../arch-agent
npm run arch-agent -- --graph ../depgraph/out/artemis --scope server --budget-usd 1
```

| Option | Meaning |
| --- | --- |
| `--graph <dir>` | depgraph output directory (required) |
| `--repo <dir>` | Checkout depgraph analysed (default: `repo.root` in `graph.json`) |
| `--ignore <file>` | Ignore file (default `analysis/ignore/<repo>.yml`) |
| `--scope <text>` | What to analyse, in words, e.g. `server` or `server, only the modules exam and lecture` (default `server`) |
| `--out <dir>` | Output directory (default `out/<repo>/<run id>/`, git-ignored) |
| `--budget-usd <n>`, `--budget-tokens <n>` | Stop when the run's LLM cost or tokens reach the cap (defaults 1 and 4,000,000) |
| `--model <provider/id>`, `--thinking <level>` | Model and thinking level of the orchestrator and its subagents (default `opencode-go/gpt-6-luna`, `max`; `hackatum/...` for the CHECK24 endpoint) |
| `--phoenix <url>` | Phoenix collector (default `http://localhost:6006`) |
| `--no-subagents` | Check every rule in the orchestrator session |

The output directory gets `styles.json`, `rules.json`, `findings.json`, `findings.md`, `cost.json`, `evidence.json` (which tool produced each evidence id), `rejected.json` (findings the validation refused, with the reasons) and `run.json`.
The console prints the Phoenix trace id; open Phoenix, project `arch-agent`, to see the run as one trace: the run span, the orchestrator's agent span with every LLM call and tool call, and each rule-checker under the `subagent` tool call that started it.

## Prompts

| File | Used as |
| --- | --- |
| [prompts/orchestrator.md](prompts/orchestrator.md) | System prompt of the orchestrator (method, evidence rules, budget) |
| [prompts/task.md](prompts/task.md) | The run's user prompt (repository, commit, scope) |
| [prompts/delegation.md](prompts/delegation.md) | How to delegate rule checks (left out with `--no-subagents`) |
| [.pi/agents/rule-checker.md](.pi/agents/rule-checker.md) | The rule-checker subagent: tools, model, prompt |

## Known limits

- Layers and modules come from depgraph's declared modules file; a repository without one has no layers, and `check_dependency_rule` then works on path regexes only.
- Dependencies are depgraph's: static imports, Angular templates and matched HTTP calls; dependency injection by type and reflection are not seen.
- Cost is pi's catalog price for the model (for the CHECK24 endpoint: its listed input and output prices, with estimated cache prices), not the provider's bill.
- Children are matched to the `subagent` call that started them by their task text; with several identical tasks in flight a child span can hang under the wrong call.

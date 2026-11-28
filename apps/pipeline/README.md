# One-command analysis (`pipeline`)

Analyses a repository checkout with one command: it detects the languages, picks the matching linters and the repository's configuration, builds the dependency graph and viewer, checks the architecture rules and lists everything it did **not** analyse.
It uses no LLM unless `--review` adds arch-agent's reviewers, and with `--trace` it records every step of the run for the [pipeline replay](../pipeline-replay/README.md).

## Usage

Needs what the stages need: Python 3.9+ **with SSL**, Node.js with npm, and Java for repositories with Java code.

```sh
(cd apps/depgraph && npm ci)
(cd apps/arch-agent && npm ci)        # only for repositories with a rule registry
python3 apps/pipeline/analyze.py /path/to/checkout
```

| Option | Meaning |
| --- | --- |
| `<repo>` | Git checkout to analyse |
| `--out <dir>` | Output directory (default `apps/pipeline/out/<name>/`, git-ignored). It must be new, empty or from an earlier run, whose results are replaced |
| `--name <name>` | Repository name that picks the configuration (default: from the `origin` remote, else the directory name) |
| `--strict` | Stop when a linter of a detected language cannot run (for example `uvx` is missing for Python) |
| `--allow-partial` | Continue when a linter fails (by default the run stops, so an incomplete result is never taken for a full one) |
| `--review` | Also run arch-agent's reviewers (LLM) in stage 4: the CHECK24 key comes from a new cylinder grant (`cy grant … --profile hackatum26-llm`, then `cy run --grant <id> --end-on-exit -- …`) and reaches the reviewers' process only. With `--modules a,b` (default: every module of the server part), `--budget-usd N` (default 1), `--concurrency N`, `--model P/ID`, `--grant ID` (an existing grant) |
| `--reference` | After arch-agent, run the [reference architecture swarm](../arch-reference-agent/README.md) (map subagents, Jev filter, reduce, compare with arch-agent's findings) into `reference/`, under its own cylinder grant; `--reference-budget-usd N` (default 0.5). A run that does not finish is reported in `coverage.md` |
| `--trace` | Write the [pipeline trace](../pipeline-replay/README.md#event-log) `trace.jsonl` (every stage and every step of the lint aggregator, depgraph and arch-agent, under one run id), send its spans to Phoenix (`--phoenix URL`, default `http://localhost:6006`; `--no-phoenix`; `--project NAME`, default `hackatum26-pipeline`) and pack the replay page `replay/index.html`. Needs `npm ci` in `apps/pipeline-replay` for the export and the page |

Clone with enough history for churn and hotspots (see [REFERENCE.md](../../REFERENCE.md)); `coverage.md` says when the clone is shallow.

## Stages

1. **Profile.** The repository's name comes from its `origin` remote, so the folder it was cloned into does not change the result.
   With no curated [ignore file](../../analysis/ignore/README.md), one is generated with `lintagg detect-ignores` into `profile/ignore.yml`, without the `tooling` category (it can hold product code).
   Review it and copy it to `analysis/ignore/<name>.yml`.
   The languages of the remaining files select the linters.
2. **Linters** ([lint aggregator](../lint-aggregator/README.md), rulesets `baseline` and `repo`).
3. **Dependency graph** ([depgraph](../depgraph/README.md)) with the findings and the declared modules, rules and feature groups, where they exist.
4. **Rule checks** ([arch-agent](../arch-agent/README.md) `analyze --no-review`), only with a rule registry `analysis/rules/<name>.yml`; with `--review` also the reviewers (`analyze` with an LLM). The viewer is then rebuilt with their findings. A review that stopped at its budget or left a unit unreviewed is reported in `coverage.md` and does not stop the run.

## Output

| Path | Holds |
| --- | --- |
| `coverage.md` | What was not analysed, per language and as a list, and which configuration was used |
| `manifest.json` | Commit, configuration files with their hashes, tool versions and status: what a run depends on |
| `profile/` | Detected languages, selected linters and the generated ignore file |
| `lint/` | `findings.json`, `summary.md`, `report.html` |
| `graph/index.html` | The viewer |
| `agent/` | Rule-check findings and reviewer dossiers |
| `logs/` | Output of every stage |
| `trace.jsonl`, `replay/` | With `--trace`: the event log and the replay page ([pipeline-replay](../pipeline-replay/README.md)) |

## Language support

| Language | Dependencies | Linters |
| --- | --- | --- |
| Java | yes | PMD, Checkstyle, lizard |
| TypeScript, JavaScript | yes | ESLint, lizard |
| Python | yes | ruff (needs `uvx`), lizard |
| Dart | yes | dart analyze (needs the Dart SDK), lizard |
| C, C++ | yes ([include resolution](../depgraph/README.md)) | lizard (complexity and size only) |
| Objective-C++, Vue, Svelte, Astro | yes | none |
| Kotlin, C#, Go, Rust, Swift, PHP, Ruby, Scala | no | lizard |

## Known limits

- The AI review runs only with `--review`: it costs budget.
- A rule registry has to be derived once per repository (`arch-agent rules`, which calls an LLM) and reviewed; arch-agent checks the part `server` of the declared modules.
- A generated ignore file comes from heuristics; it can leave out too much or too little until someone reviews it.

## Tests

```sh
cd apps/pipeline && python3 -m unittest discover -s tests -t .
```

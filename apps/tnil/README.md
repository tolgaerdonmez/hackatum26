# One command over the analysis tools (`tnil`)

`tnil check` analyses a git checkout and prints what to fix first, with the file and line, then serves the graph view so each finding opens on its place in the dependency graph.
It runs the team's [one-command analysis](../pipeline/README.md) (`apps/pipeline/analyze.py`) as a child process and prints the head of depgraph's "Fix first" list, which already ranks the findings of all the tools with a 0 to 1 score per item.
The pipeline picks the configuration files and an ignore file for the repository, builds the graph with [depgraph](../depgraph/README.md) and runs [arch-agent](../arch-agent/README.md)'s deterministic rule checks when the repository has a rule registry.
The default run uses no LLM, no key and no network; `--lint` adds the linters of the detected languages ([lint aggregator](../lint-aggregator/README.md)), `--llm` adds arch-agent's reviewers, and `--reference` (with `--llm`) adds the [arch-reference-agent](../arch-reference-agent/README.md) swarm, whose ranked fixes then make up Fix first's agent findings.
`tnil agent-skill` prints or installs a `SKILL.md` that teaches a coding agent to use `tnil`.
Designed in the working note [tnil-cli-spec.md](../../hackathon/notes/tnil-cli-spec.md).

## Install

Needs Node.js 20.11 or newer with npm and Python 3.9 or newer (`python3`, or the interpreter in `TNIL_PYTHON`), which runs the pipeline.

From a release: every push to `main` publishes one with the package `tnil.tgz` (workflow [release.yml](../../.github/workflows/release.yml), packed by [pack.mjs](../../.github/release/pack.mjs)), and its notes carry the install command.

```sh
# while the repository is private, download with your GitHub login
gh release download --repo tolgaerdonmez/hackatum26 --pattern tnil.tgz --dir /tmp --clobber && npm install -g /tmp/tnil.tgz
# once it is public
npm install -g https://github.com/tolgaerdonmez/hackatum26/releases/latest/download/tnil.tgz
```

The package holds the tools tnil runs in the repository's layout; its postinstall runs `npm ci` for depgraph, arch-agent and arch-reference-agent from their lockfiles, so npm must be allowed to run install scripts.

From a checkout:

```sh
cd apps/depgraph && npm ci          # the engine the pipeline calls
cd ../arch-agent && npm ci          # optional: rule checks for repositories with a rule registry, and --llm
cd ../tnil && npm ci && npm link    # puts tnil on PATH
```

`npm link` creates `<npm prefix>/bin/tnil`, a symlink to [bin/tnil.mjs](bin/tnil.mjs), which loads the TypeScript sources through tsx; there is no build step.
Without linking, run it as `npm run tnil -- <command>` in `apps/tnil`.
`--lint` additionally needs Python with SSL and the programs of the linters (see the [pipeline's language table](../pipeline/README.md)), `--llm` needs `npm ci` in `apps/arch-agent`, a rule registry (`analysis/rules/<name>.yml` or `registry.yml` in the `.tnil` directory) and a model key (`CHECK24_LLM_API_KEY` for the default model).
`--reference` also needs `npm ci` in `apps/arch-reference-agent` and the Jev access of its filter phase (`TYPESAFE_API_KEY`).

## Usage

```sh
tnil check                         # the current checkout: the top finding, then the graph view until Ctrl-C
tnil check path/to/repo --top 5    # the top five
tnil check --json --no-preview     # machine-readable, returns at once
tnil check src/server              # the whole checkout, findings inside src/server only
tnil check --config ~/cfg/shop     # use that .tnil directory instead of <checkout>/.tnil
tnil agent-skill --install         # writes .agents/skills/tnil/SKILL.md
tnil help check                    # every option
```

| Command | Meaning |
| --- | --- |
| `check [directory]` | Analyse the git checkout holding the directory (default `.`) and print what to fix first |
| `agent-skill` | Print the skill text, or install it with `--install [--dir <path>] [--target agents\|claude\|both] [--force]` |
| `help [command]` | Usage of tnil or of a command; `-h`/`--help` after a command does the same |
| `-V`, `--version` | Version from `package.json` |

Options of `check`:

| Option | Default | Meaning |
| --- | --- | --- |
| `-n, --top <n>` | `1` | Recommendations to print: a positive integer or `all` |
| `--min-score <x>` | `0.5` | Leave out findings scoring below `x` (0 to 1) |
| `--no-preview` | off | Start no server and write no viewer; print and exit |
| `--preview` | off | Start the preview even when stdout is not a terminal or `CI` is set |
| `--port <n>` | `7317` | Preview port; `0` takes any free port. The default falls back to a free port when taken; an explicit port that is taken is an error |
| `--host <addr>` | `127.0.0.1` | Address the preview binds to |
| `--json` | off | Print the report as JSON; implies `--no-preview` unless `--preview` is given |
| `--lint` | off | Run the linters of the detected languages and feed their findings into the ranking |
| `--lint-findings <file>` | none | Use an existing lint `findings.json` instead of running the aggregator |
| `--llm` | off | Run arch-agent's reviewers |
| `--reference` | off | With `--llm`: run the arch-reference-agent swarm after the review; its ranked list (the reviewers' findings merged with the gaps to the reference architecture) feeds Fix first |
| `--model <provider/id>` | `hackatum/gpt-6-luna` | Model for `--llm` and `--reference` |
| `--scope <part>` | `server` | Part of the modules file to review with `--llm` and `--reference` |
| `--budget-usd <n>` | `2` | Cost cap of each LLM stage (the review and the swarm each get it) |
| `--history-months <n>` | `12` | Git history window; `0` turns history off |
| `--name <name>` | from the `origin` remote | Name used to find the repository's configuration files |
| `--config <dir>` | `<checkout>/.tnil` when it exists | [`.tnil` configuration directory](../depgraph/README.md) for every tool; its files win over the ones chosen by `--name` (see below) |
| `--no-config` | off | Use no `.tnil` directory, only the files chosen by `--name` |
| `--out <dir>` | `${XDG_CACHE_HOME:-~/.cache}/tnil/<name>-<hash>` | Working directory for the analysis files; tnil never writes into the analysed checkout |
| `-v, --verbose` | off | Forward the output of the tools to stderr |
| `-q, --quiet` | off | No progress lines on stderr |
| `--no-color` | colour on a terminal | Plain text; `NO_COLOR` and a non-terminal stdout do the same |

**Preview.** `--preview` forces it on; `--no-preview` and `--json` turn it off; it is off when `CI` is set to anything other than an empty string, `0` or `false`; otherwise it runs exactly when stdout is a terminal.
So a pipe, a redirect, a git hook or a coding agent's shell gets a report that returns, never a blocking server; `check` says on stderr why the preview is off.
The preview serves only the viewer's HTML, JavaScript and CSS (on `127.0.0.1` unless `--host` says otherwise), without the "Full report" page, and stops on Ctrl-C (exit code 0).

**Configuration.** One `.tnil` directory applies to every tool of the run: `--config <dir>`, else `<checkout>/.tnil` when it exists, none with `--no-config`.
Its `config.yml` sets the knobs of the lint aggregator, depgraph and arch-agent, and per kind its `ignore.yml`, `modules.yml`, `rules.yml`, `features.yml` and `registry.yml` win over this repository's file chosen by name (`analysis/ignore/<name>.yml`, `apps/depgraph/{modules,rules,features}/<name>.yml`, `analysis/rules/<name>.yml`); so `--llm` also works with a `registry.yml` in the directory.
The group loader does not run. The [pipeline README](../pipeline/README.md) has the table; `coverage.md` in the working directory lists the files a run used.

**Score.** A finding's score is depgraph's `activity x badness`, two percentiles within the repository, unchanged; the rank is its position in depgraph's Fix-first list, the same number the viewer's `#lens=arch&fix=<rank>` link opens.
0.5 needs both percentiles at about 0.71, roughly the top 30% of the repository on both axes.
The formulas per kind are in the [depgraph README](../depgraph/README.md).

**Output streams.** stdout carries only the result (report, skill text, usage, version); progress, warnings, errors and the preview URL go to stderr.
The JSON report has no timestamps, timings or temporary paths, so two runs on the same commit print identical bytes.

| Exit code | Meaning |
| --- | --- |
| 0 | The analysis ran, also when no finding reaches the threshold and after Ctrl-C ended the preview |
| 1 | The analysis or the preview failed: a tool crashed or is not installed, an explicit port is taken, `--llm` could not run |
| 2 | Usage error: unknown command or option, invalid value, conflicting options, directory not found or not in a git checkout, `--llm` without a registry or key, `--reference` without `--llm` |
| 130 | Interrupted with Ctrl-C while the analysis was running (143 for SIGTERM) |

`check` never fails because of findings: the score is relative to the repository, so every repository of some size has findings above 0.5.

## How it works

```text
tnil check ─> src/cli.ts (dispatch, help, version)
           ─> src/commands/check.ts (options, preview decision, signals, exit codes)
                ├─ runAnalysis   src/analysis/pipeline.ts   apps/pipeline/analyze.py: profile ─> lint (--lint) ─> depgraph
                │                                           ─> arch-agent (rule checks; reviewers with --llm)
                │                                           ─> arch-reference-agent (--reference) ─> depgraph again
                ├─ select        src/analysis/recommend.ts  FixItem ─> Recommendation, ids, actions, threshold, scope
                ├─ startPreview  src/preview.ts             static node:http server over depgraph's viewer
                └─ buildReport, renderText / renderJson     src/analysis/render.ts
```

- `src/contract.ts` holds the shared types (`Analysis`, `Recommendation`, `CheckReport`, `Io`) and `TnilError`, an error carrying its exit code.
- tnil maps its options onto the pipeline's (`pipelineArgs`) and reads its `manifest.json` (stages, gaps, output paths); the pipeline writes into `<--out>/pipeline/`, and `coverage.md` there lists everything the run did not analyse.
- `check` gets its collaborators through `CheckDeps`; only `src/cli.ts` imports the analysis and preview modules, lazily, so `help` and `--version` load none of them.
- Order with a preview: analysis, then the server binds, then the report is printed (it carries the graph URLs), then one stderr line with the URL of the first printed finding.
- During the analysis Ctrl-C aborts the pipeline and the tool it is running (the pipeline runs in its own process group) through an `AbortSignal`; while the preview serves it closes the server. A second Ctrl-C exits at once.

## Tests

```sh
cd apps/tnil
npm run typecheck
npm test
```

Tests use `node:test`. `tests/check.test.ts` drives `check` with fake `CheckDeps` (the preview decision for every flag, `CI` and terminal combination, option validation, ordering, signals); `tests/cli.test.ts` covers dispatch, help and version.
`tests/e2e.test.ts` spawns `bin/tnil.mjs` on a temporary git repository: two JSON runs must print identical bytes, and a `--preview --port 0` run must serve the page and exit 0 on SIGINT. It is skipped when `apps/depgraph/node_modules` is missing.

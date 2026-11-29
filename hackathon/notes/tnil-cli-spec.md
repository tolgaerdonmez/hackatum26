# `tnil` CLI: discovery and build spec

Working note, 2026-11-28. Discovery and product design for one command, `tnil`, over the three existing tools ([depgraph](../../apps/depgraph/README.md), [lint aggregator](../../apps/lint-aggregator/README.md), [arch-agent](../../apps/arch-agent/README.md)).
Nothing is implemented yet; this note is the input for the builders.
Judging criteria referred to below are those of the [challenge brief](../project/check24-challenge.md).

Statements are marked **[run]** when I verified them by running the tool on this machine (Node 24.12.0, npm 11.6.2, Python 3.9.25, Java 21, Linux) and **[read]** when they come from reading code or docs only.
Scratch output of the runs is in `/tmp/tnil-research/` (not part of the repository).

## Design in short

- `tnil` is a new TypeScript app in `apps/tnil`, run with tsx like the two other TypeScript apps, put on PATH with `npm link` through a `bin` entry.
- `tnil check` runs depgraph as a child process and prints the head of depgraph's existing "Fix first" list. That list is already the unified ranking of all three tools, with a 0 to 1 score per item, and it is byte-identical between runs.
- The default run uses no LLM, no key and no network. `--lint` adds the lint aggregator, `--llm` adds arch-agent's reviewers.
- The preview is depgraph's static viewer behind a 30-line `node:http` server; a finding links to it with `#lens=arch&fix=<rank>`.
- One small change to an existing tool is needed: a `--no-viewer` flag for depgraph.

## What exists today

### depgraph (`apps/depgraph`, TypeScript)

- Entry point: `apps/depgraph/src/cli.ts`, started with `npm run depgraph -- <repo> [options]` (`tsx src/cli.ts`). **[run]**
- `cli.ts` is a top-level script: importing it runs the analysis and it calls `process.exit`. It exports nothing, so it can only be called as a child process unless it is refactored. **[read]**
- Setup: `npm ci` in `apps/depgraph` (33 packages, under 1 s with a warm npm cache). **[run]**
- Input: a git checkout. It lists files with `git ls-files`. On a directory that is not a git checkout it crashes with a stack trace and exit code 1. **[run]**
- A missing path gives `depgraph: repository not found: ...` and exit code 2. **[run]**
- Output directory (`--out`): `graph.json`, `architecture.json`, `signals.json`, `drift.json`, `features.suggested.yml` and the viewer (`index.html`, nine `.js` files, `styles.css`, `cytoscape.min.js`, `graph-data.js`). **[run]**
- stdout carries summary lines (`console.log`), stderr carries stage timings and warnings. **[run]**
- Runtime: 1.2 s on this repository (174 files), 35 s on Artemis `d8fc451` (12,237 files; imports 19.9 s, history 7.3 s). **[run]**
- Determinism: two runs on the same checkout with the same lint file gave identical SHA-256 sums for `architecture.json`, `graph.json`, `signals.json` and `graph-data.js`. **[run]**
- The repository name is the base name of the checkout directory (`path.basename`). The defaults `features/<name>.yml`, `modules/<name>.yml` and `rules/<name>.yml` are relative to the current working directory, so they are found only when depgraph runs with `apps/depgraph` as its working directory. Started from `/tmp`, the Artemis run lost its modules and its `module-access` rule without any message. **[run]**
- The default ignore file `analysis/ignore/<name>.yml` is resolved relative to the source file, so it is found from any working directory. **[run]**
- Without git history (`--history-months 0`, or a clone without commits in the window) the Fix-first list shrinks to drift items only: this repository went from 94 items to 3, best score 0.22. Hotspot, boundary, cycle and coupling items all multiply by a change percentile that is then 0. **[run]**
- Given a subdirectory of a checkout (`apps/depgraph`), it analyses the files but loses every history-based item (2 drift items left), because `git log` paths are relative to the repository root. No warning is printed. **[run]**

The fields `tnil` needs, from `apps/depgraph/src/arch/types.ts` and `apps/depgraph/src/types.ts` **[read, shapes confirmed in the run output]**:

```ts
// architecture.json
interface ArchResult {
    sourceBase: string | null;          // "https://github.com/<owner>/<repo>/blob/<commit>/" or null
    history: { months: number; commits: number; truncated: boolean; since: string; until: string /* ... */ } | null;
    complexitySource: 'lizard' | 'loc'; // lizard only when a lint findings file was given
    fixFirst: FixItem[];                // at most 100, already ranked
    // ...
}
interface FixItem {
    kind: 'hotspot' | 'boundary' | 'cycle' | 'coupling' | 'drift' | 'agent';
    score: number;      // activity x badness, 0..1, 4 decimals
    activity: number;   // 0..1
    badness: number;    // 0..1
    reach: number;      // 0..1, impact; shown, not part of the score
    title: string;
    why: string;
    file?: number;                    // index into graph.files
    group?: number;                   // index into graph.groups
    pair?: [number, number];          // indices into graph.groups
    at: { from: number; to: number; line: number }[];   // up to 5 code locations, file indices
    drift?: { type: 'misplaced' | 'split' | 'fused'; index: number };
    agent?: { id: string; origin: 'rule-check' | 'review' | 'agent-discovered'; kind: string; ruleId?: string;
              rank: number; confidence?: number; explanation: string; suggestedFix: string /* ... */ };
}
// graph.json
interface Graph {
    repo: { name: string; root: string; commit: string | null };
    files: { id: string /* repo-relative posix path */; lang: string; test: boolean /* ... */ }[];
    groups: { id: string; name: string /* ... */ }[];
    largestCycle: { groups: number; of: number };
    totals: { files: number; loc: { code: number; comment: number; blank: number } };
}
```

`graph.json` of Artemis is 37 MB and `architecture.json` 2.1 MB. **[run]**

### Lint aggregator (`apps/lint-aggregator`, Python)

- Entry point: `PYTHONPATH=src python3 -m lintagg scan <repo> --out <dir>` (`lintagg/cli.py`, `main`). It also works from any working directory with an absolute `PYTHONPATH`. **[run]**
- Python 3.9 or newer, standard library only. The backends need Node with npm (ESLint), Java (PMD, Checkstyle), `uvx` (ruff) and a Dart SDK (dart). **[read]** On this machine `uvx` and Dart are missing, so ruff was reported as skipped. **[run]**
- Tools are downloaded once into `~/.cache/lintagg`. With an empty cache and no network every backend that needs a download is reported as `failed`, the exit code is 1 and `findings.json` is still written. **[run]**
- `--no-report --quiet` writes only `findings.json` and `run-log.json`, no `summary.md` and no `report.html`. **[run]**
- Exit codes: 0, 1 when a backend failed, 2 for a usage error. **[read]**
- Runtime with a warm cache: 4.7 s on this repository (671 findings). **[run]** On Artemis about 148 s for `--rulesets baseline,repo`, taken from the `run-log.json` of an earlier run in `/tmp/lintagg-a`; I did not repeat that run.
- `findings.json` (`schema_version` 1) **[run]**: `target` (`name`, `commit`, `remote_url`), `runs[]` (`backend`, `ruleset`, `status` `ok|skipped|failed`, `tool`, `tool_version`, `reason`, `files_analyzed`, `finding_count`), `file_metrics[]` (`path`, `language`, `nloc`, `functions`, `max_ccn`, `avg_ccn`, `is_test`), `findings[]` (`backend`, `ruleset`, `rule`, `severity` `error|warning|note`, `category`, `path`, `start_line`, `end_line`, `start_col`, `message`, `rule_url`, `is_test`, `fingerprint`), `source_files`.
- The target name comes from the `origin` remote, not from the directory: this worktree is `hackatum26` for lintagg and `t3-dd40b0b4-...` for depgraph. **[run]**

### arch-agent (`apps/arch-agent`, TypeScript)

- Entry point: `apps/arch-agent/src/cli.ts`, `npm run arch-agent -- <rules|analyze|eval> [options]`. Also a top-level script. **[run]**
- Setup: `npm ci` in `apps/arch-agent` (145 packages, 2 s). **[run]**
- `analyze` needs a depgraph output directory (`--graph`) and a rule registry `analysis/rules/<repo>.yml`. Without a registry it stops with `no rule registry at ...` and exit code 1. Only Artemis has one. **[run]**
- `analyze --no-review` uses no LLM: 785 rule-check findings on Artemis, 2 s of work. The process took 12.5 s in total, because it waits for the trace export to a Phoenix that is not running. **[run]**
- `analyze` with reviewers needs a model key. The default model `hackatum/gpt-6-luna` needs `CHECK24_LLM_API_KEY` and fails early without it (`modelRuntime` in `src/session.ts`). The default part is `--scope server`, an entry of the repository's modules file. **[read]** I did not run a review: the CHECK24 key is not set here.
- Output directory: `findings.json` (a JSON array), `findings.md`, `run.json`, `rules.json`, `verdicts.json`, `dossiers.md`, `cost.json`, `coverage.json`, `evidence.json`, `rejected.json`. **[run]**
- `findings.json` item **[run]**: `id`, `origin` (`rule-check|review|agent-discovered`), `kind`, `rule_id`, `rule_origin`, `title`, `explanation`, `suggested_fix`, `confidence`, `score`, `rank`, `impact`, `locations[]` (`path`, `start_line`, `end_line`, `target_path`, `import_line`, `code_url`, `graph_url`).
- Its score is not 0 to 1: 0 to 9.59 on Artemis. **[run]**
- `depgraph --agent-findings <file>` joins these findings into Fix first as kind `agent` with a 0 to 1 score. On Artemis: 737 attached, and the top seven were cycle, hotspot, agent, boundary, drift, coupling, hotspot. **[run]**

### Viewer and traceability

- The viewer is a static directory that opens from `file://` without a server. **[read]**
- Served over HTTP by a 30-line `node:http` prototype, the page loads and `http://127.0.0.1:<port>/#lens=arch&fix=1` opens the trace banner of item 1 (`<div class="fixtrace" data-fix="0">`) with the title "Cut 1 import core → hyperion" and a code link to `.../navbar.component.ts#L64` on GitHub at the analysed commit. Checked with headless Chromium. **[run]**
- `fix=<n>` is the 1-based index into `arch.fixFirst` and works in the `arch` lens. `sel=f:<path>` selects a file. **[read, `fix` run]**
- Code links use `arch.sourceBase` when the remote is an https forge, otherwise `vscode://file/<root>/<path>:<line>`. **[read]**
- The viewer contains a "Full report" page (`metrics.js`). When `metrics.js` is answered with an empty script, `window.DepgraphMetrics` is undefined and the menu entry stays hidden (`id="metricsBtn" ... hidden`). **[run]**
- The Fix-first panel still renders the button "All metrics in the full report →" (`arch.js`, `data-act="areport"`), which then does nothing. **[read]**

### Tests today

| Tool | Command | Result here |
| --- | --- | --- |
| depgraph | `cd apps/depgraph && npm run typecheck && npm test` (`tsx --test tests/*.test.ts`, `node:test`) | 153 passed, 1.4 s **[run]** |
| arch-agent | `cd apps/arch-agent && npm run typecheck && npm test` | 22 passed, 1.6 s **[run]** |
| lint aggregator | `cd apps/lint-aggregator && PYTHONPATH=src python3 -m unittest discover -s tests -t .` | 143 passed, 1 skipped, 15 s **[run]** |

There is no CI workflow in `.github/`. **[run]**
depgraph tests build graphs by hand with `tests/fixtures/build.ts` (`makeGraph`, `makeFindings`); lintagg tests create temporary repositories with `tests/helpers.py` (`make_repo`).

## Command reference

```text
tnil <command> [options]

  check [directory]   analyse a repository and print what to fix first
  agent-skill         print or install the SKILL.md that teaches a coding agent to use tnil
  help [command]      show usage

  -h, --help          usage of tnil, or of the command it follows
  -V, --version       version from apps/tnil/package.json
```

`tnil` without a command prints the usage to stderr and exits with 2.
`tnil help`, `tnil --help`, `tnil -h`, `tnil help check` and `tnil check --help` print to stdout and exit with 0.
An unknown command or option is a usage error (exit 2), with the usage of the command on stderr.
Options are parsed with `parseArgs` from `node:util` in strict mode, as arch-agent does.

### `tnil check [directory]`

| Option | Default | Meaning |
| --- | --- | --- |
| `[directory]` | `.` | Directory to analyse. Must be inside a git checkout |
| `-n, --top <n>` | `1` | Number of recommendations to print: a positive integer or `all` |
| `--min-score <x>` | `0.5` | Leave out findings scoring below `x` (0 to 1) |
| `--no-preview` | off | Start no server and write no viewer; print and exit |
| `--preview` | off | Start the preview even when stdout is not a terminal or `CI` is set |
| `--port <n>` | `7317` | Preview port. `0` takes any free port. The default falls back to a free port when taken; an explicit port that is taken is an error |
| `--host <addr>` | `127.0.0.1` | Address the preview binds to |
| `--json` | off | Print the report as JSON. Implies `--no-preview` unless `--preview` is given |
| `--lint` | off | Run the lint aggregator first and feed its findings into the ranking |
| `--lint-findings <file>` | none | Use an existing lint `findings.json` instead of running the aggregator |
| `--llm` | off | Run arch-agent's reviewers (needs a rule registry and a model key) |
| `--model <provider/id>` | `hackatum/gpt-6-luna` | Model for `--llm` |
| `--scope <part>` | `server` | Part of the modules file to review with `--llm` |
| `--budget-usd <n>` | `2` | Cost cap for `--llm` |
| `--history-months <n>` | `12` | Git history window passed to depgraph; `0` turns history off |
| `--name <name>` | from the remote | Name used to find the repository's configuration files |
| `--out <dir>` | cache directory | Working directory for the analysis files |
| `-v, --verbose` | off | Forward the output of the tools to stderr |
| `-q, --quiet` | off | No progress lines on stderr |
| `--no-color` | colour on a terminal | Plain text. `NO_COLOR` and a non-terminal stdout do the same |
| `-h, --help` | | Usage of `check` |

`--preview` together with `--no-preview` is a usage error.

**When the preview runs.** In this order: `--preview` forces it on; `--no-preview` and `--json` turn it off; it is off when `CI` is set to anything other than an empty string, `0` or `false`; otherwise it is on exactly when stdout is a terminal.
Reason: `CI=true` is what GitHub Actions, GitLab CI and most other runners set, but a blocking server is just as wrong in a pipe, a redirect, a git hook or a coding agent's shell, where `CI` is not set. Agents are the audience of `agent-skill`, and a `check` that never returns would hang them. The terminal test covers all of these; the `CI` test covers a runner that allocates a terminal.
When the preview is off for one of the implicit reasons, `check` says so in one stderr line (not with `--quiet`).

### `tnil agent-skill`

| Option | Default | Meaning |
| --- | --- | --- |
| (none) | | Print the SKILL.md to stdout |
| `--install` | off | Write the skill into a repository instead of printing it |
| `--dir <path>` | `.` | Repository to install into |
| `--target <agents\|claude\|both>` | `agents` | `agents` writes `<dir>/.agents/skills/tnil/SKILL.md`, `claude` writes `<dir>/.claude/skills/tnil/SKILL.md` |
| `--force` | off | Overwrite an existing SKILL.md that differs |
| `-h, --help` | | Usage |

This confirms the reading in the request, with three additions.
The default target is `.agents/skills/`, the convention of this repository ([AGENTS.md](../../AGENTS.md)): `.claude/skills` is a symlink to it here.
When both targets resolve to the same directory, the file is written once.
An existing identical file counts as installed (exit 0); a differing one is an error (exit 1) unless `--force` is given.
`--install` prints the written paths to stdout, one per line.

The skill text lives in `apps/tnil/skill/SKILL.md` and is read at run time, so it can be reviewed like any other file. Proposed content:

````markdown
---
name: tnil
description: Find the most important code-quality problem of this repository to fix first, with its file and line. Use when asked what to fix or refactor first, to judge the code quality or architecture of the repository, or to check a change with tnil.
---

# Fix first with tnil

`tnil check` analyses the repository's dependency graph and git history and ranks what to fix first. It uses no LLM by default.

## Run it

```sh
tnil check --json --no-preview            # the top finding
tnil check --json --no-preview --top 5    # the top five
```

Always pass `--no-preview`: without it `tnil check` keeps a preview server running and never returns.
If `tnil` is not on PATH, tell the user; do not install it yourself.

## Read the result

Each entry of `findings` has:

- `title`, `why`: what is wrong and the numbers behind it.
- `action`: what to do about it.
- `locations[]`: `path` (relative to `target.root`) and `line`. Start at `locations[0]`.
- `score`: 0 to 1. Findings below 0.5 are left out unless `--min-score` lowers the bar.
- `id`: stays the same between runs while the finding exists.

`findings` can be empty: then nothing scores at or above the bar; read `warnings` for the reason.

## Act on it

1. Take `findings[0]` only, unless the user asked for more.
2. Open `locations[0].path` at `line` and confirm the problem in the code before changing anything.
3. Make the smallest change that follows `action`. Do not fix unrelated findings on the way.
4. Run `tnil check --json --no-preview --top all --min-score 0` again: the finding's `id` should be gone or its `score` lower. Only tracked files are analysed, so `git add` new files first.
5. Report the finding, what you changed and the score before and after.

Exit codes: 0 analysis done (also with no findings), 1 analysis failed, 2 wrong usage.
````

### Output streams and exit codes

- stdout carries only the result: the report of `check` (text or JSON), the skill text, the usage of `help`, the version.
- stderr carries progress lines, warnings, errors and the preview line. Captured tool output goes to stderr with `--verbose`; when a tool fails, its last 20 lines are printed.
- The JSON report has no timestamps, timings or temporary paths, so two runs print identical bytes.

| Exit code | Meaning |
| --- | --- |
| 0 | The analysis ran. Also when no finding reaches the threshold, and after Ctrl-C ended the preview |
| 1 | The analysis or the preview failed: a tool crashed, its dependencies are not installed, an explicit port is taken, `--llm` could not run |
| 2 | Usage error: unknown command or option, invalid value, directory not found or not in a git checkout, conflicting options, `--llm` without a registry or key |
| 130 | Interrupted with Ctrl-C while the analysis was still running |

`check` does not exit with a non-zero code because of findings: the score is a percentile within the repository, so every repository of some size has findings above 0.5 (open question 3).

### Preview behaviour

1. The analysis finishes, then the server binds its port, then the report is printed (so the report can carry the graph URLs), then one stderr line: `tnil: graph view at http://127.0.0.1:7317/#lens=arch&fix=1 (Ctrl-C to stop)`. The URL opens the first printed finding.
2. The server serves the viewer directory only: `GET` and `HEAD` of `/` (as `index.html`) and of the `.html`, `.js` and `.css` files directly in it. Everything else is 404, including `graph.json`, `architecture.json` and any path with a slash or `..`. Responses carry `Cache-Control: no-store`.
3. "The graph view only": `metrics.js` is answered with an empty script, which hides the viewer's Full report page, and the `styles.css` response gets one appended rule, `[data-act="areport"]{display:none}`, for the link to that page (open question 1).
4. SIGINT or SIGTERM closes the server (`server.close()` and `server.closeAllConnections()`) and the process exits with 0. A second signal exits at once.
5. With `--no-preview` depgraph is called with `--no-viewer`, so no HTML, JavaScript or CSS file is written.

## Output of `check`

Text output, built from the real top finding of Artemis `d8fc451` (default options, preview on):

```text
Artemis @ d8fc4519 · 12,237 files, 1,413,288 lines of code · 41 modules, 38 of them in one dependency cycle
73 findings score 0.50 or more (100 ranked). Fix first:

1. Cut 1 import core → hyperion                                            cycle · score 1.00
   Why:    core and hyperion depend on each other (1 vs 212 imports); the weaker direction is the cheapest cut
   Do:     Remove the import of hyperion from core listed below, or invert it, so that core no longer depends on hyperion.
   Where:  src/main/webapp/app/core/navbar/navbar.component.ts:64
           imports src/main/webapp/app/hyperion/activity-tray/hyperion-activity-tray.component.ts
   Graph:  http://127.0.0.1:7317/#lens=arch&fix=1

72 more: tnil check --top 10
```

- The first line helps a newcomer (understandability); it comes from `graph.totals`, `graph.groups.length` and `graph.largestCycle`.
- `Where` paths are printed relative to the current directory, so a terminal or editor can open them. At most three locations per finding, then `(+n more)`.
- The number before the title is the rank in the viewer's Fix-first list, so it can jump (1, 2, 4) when findings below the threshold are skipped.
- Without a preview the `Graph` line is left out.
- The score is printed with two decimals (0.9995 prints as 1.00); JSON keeps depgraph's four.

When nothing reaches the threshold (real numbers of this repository with `--history-months 0`):

```text
hackatum26 @ 4f467fdd · 174 files, 26,735 lines of code · 5 modules, 3 of them in one dependency cycle
No finding scores 0.50 or more (3 ranked, best 0.22). Show them with: tnil check --min-score 0
note: no git history in the window, so hotspots, rule breaks, cycles and change coupling cannot be ranked
```

JSON output (`--json`) for the same Artemis run:

```json
{
  "schemaVersion": 1,
  "target": {
    "name": "artemis",
    "root": "/home/me/src/artemis",
    "scope": "",
    "commit": "d8fc4519563de28366e80edd77d2020a2c7a5157",
    "sourceBase": "https://github.com/ls1intum/Artemis/blob/d8fc4519563de28366e80edd77d2020a2c7a5157/"
  },
  "options": { "top": 1, "minScore": 0.5, "lint": false, "llm": false, "historyMonths": 12 },
  "totals": { "files": 12237, "loc": 1413288, "modules": 41, "largestCycle": { "groups": 38, "of": 41 } },
  "history": { "months": 12, "commits": 2189, "truncated": false },
  "stages": [{ "name": "depgraph", "status": "ok", "detail": "" }],
  "warnings": [],
  "summary": { "ranked": 100, "eligible": 73, "shown": 1, "best": 0.9995 },
  "findings": [
    {
      "id": "cycle-f1827a4e",
      "rank": 1,
      "kind": "cycle",
      "source": "static",
      "score": 0.9995,
      "activity": 0.9995,
      "badness": 1,
      "impact": 0.6463,
      "title": "Cut 1 import core → hyperion",
      "why": "core and hyperion depend on each other (1 vs 212 imports); the weaker direction is the cheapest cut",
      "action": "Remove the import of hyperion from core listed below, or invert it, so that core no longer depends on hyperion.",
      "locations": [
        {
          "path": "src/main/webapp/app/core/navbar/navbar.component.ts",
          "line": 64,
          "targetPath": "src/main/webapp/app/hyperion/activity-tray/hyperion-activity-tray.component.ts",
          "codeUrl": "https://github.com/ls1intum/Artemis/blob/d8fc4519563de28366e80edd77d2020a2c7a5157/src/main/webapp/app/core/navbar/navbar.component.ts#L64"
        }
      ],
      "target": { "modules": ["core", "hyperion"] },
      "graphHash": "#lens=arch&fix=1",
      "graphUrl": null
    }
  ],
  "preview": null
}
```

All values except `id` and `root` are from the run; `id` is the hash defined below, computed for this item.

## Scoring and ranking

**What exists.** Three different measures:

| Tool | Per finding | Range |
| --- | --- | --- |
| Lint aggregator | `severity`: error, warning, note. No number per finding; per file and module a score 5 x errors + 2 x warnings + 0.5 x notes | unbounded |
| arch-agent | `score` from `src/rank.ts`, for example `w x log2(1 + importing files) x (1 + hotspot)` | 0 to 9.59 on Artemis |
| depgraph | `FixItem.score` = activity x badness | 0 to 1 |

depgraph's Fix first already folds the other two in: lint findings and lizard complexity feed the hotspot badness (`--findings`), and arch-agent findings become items of kind `agent` whose badness is the percentile of the arch-agent score (`--agent-findings`).
So `tnil` needs no new scoring formula.

**Score.** The score of a recommendation is `FixItem.score` from `architecture.json`, unchanged.
It is the product of two percentiles within the repository: activity (how much the code changes) and badness (how bad the structural problem is). The formulas per kind are in the [depgraph README](../../apps/depgraph/README.md) and in `apps/depgraph/src/arch/fixfirst.ts`.

**What "below 0.5" means.** A score of 0.5 needs both percentiles at about 0.71 or more (0.71 x 0.71 = 0.5), or one near 1 and the other at 0.5. The default therefore keeps problems that sit in roughly the top 30% of the repository on both axes.
Measured: 22 of 94 ranked items reach 0.5 on this repository, 73 of 100 on Artemis (all 20 cycle, hotspot and boundary items, 12 of 20 drift, 1 of 20 coupling). **[run]**
The comment in `fixfirst.ts` says scores of different kinds are not on one scale. One threshold over all kinds is a simplification the user asked for; it is documented in `tnil help check`.

**Rank.** The rank of a recommendation is its 1-based position in `arch.fixFirst`. `tnil` does not sort again.
depgraph orders the list like this (`fixFirst` in `apps/depgraph/src/arch/fixfirst.ts`): the kinds are interleaved in rounds (the best item of each kind, then the second best of each, and so on); inside a round and inside a kind the order is score descending, then kind ascending, then title ascending. The first item is always the highest score overall.
Keeping this order means rank `n` in the terminal is item `n` in the viewer, which is what the `fix=<n>` link needs.

**Selection.**

1. `eligible` = recommendations with `score >= minScore`, compared on the stored 4-decimal value, and inside the scope (see "Directory handling"), in rank order.
2. `shown` = the first `top` of `eligible`.

**Stability.** The ranking is deterministic given the commit, the options and the configuration files, with no clock or random input: the history window ends at the HEAD commit, and the clustering seeds are fixed. **[run: identical hashes]**
Two things change it and are therefore printed in the report (`options`, `stages`, `warnings`): running with or without `--lint` (the complexity source switches from lines of code to lizard; on this repository the top item changed from `lenses.js` to `app.js`) **[run]**, and a lint backend that failed.
With `--llm`, reviewer findings differ between runs (arch-agent measured 33 of 39 candidates with the same verdict in three runs), but their score and rank are still computed without a model.

**Stable id.** `id = <kind>-<first 8 hex digits of sha1(key)>`, where `key` joins with a NUL character: `kind`, the file path of `FixItem.file` or `''`, the id of `FixItem.group` or `''`, the two group ids of `FixItem.pair` joined with `>` or `''`, `FixItem.drift.type` or `''`, `FixItem.agent.id` or `''`.
A second item with the same id in rank order gets the suffix `-2`, a third `-3` (as `uniqueIds` in `apps/arch-agent/src/rank.ts`).
Counts are not part of the key, so the id survives "35 imports" becoming "34 imports".

**Source.** `source` is `static` for every kind except `agent`, where it is `agent.origin` (`rule-check`, `review`, `agent-discovered`). It shows where AI was involved (efficiency).

**Action.** depgraph items carry no fix text except for agent items, so `tnil` adds one deterministic sentence per kind:

| Kind | `action` |
| --- | --- |
| `hotspot` | `Split <title> or move responsibilities out of it, starting at line <line>.` (`starting at ...` only when `at[0].line > 1`) |
| `boundary` | `Use the public API of <to module> for these imports, or move the code they need there.` (modules from `pair`, else `Stop these imports from breaking the rule.`) |
| `cycle` | `Remove the <import\|n imports> of <to> from <from> listed below, or invert <it\|them>, so that <from> no longer depends on <to>.` (groups from `pair`, n from `at.length` capped as in the title) |
| `coupling` | `These files change together without importing each other: move the shared logic into one place, or make the dependency explicit.` |
| `drift` | `misplaced`: `Move the file to the module it depends on, or give that module an API for it.` `split`: `Split the module along its parts, or tie them together through one API.` `fused`: `Merge the two modules, or cut the dependencies between them.` |
| `agent` | `agent.suggestedFix` |

## Architecture

### Location, language, installation

- `apps/tnil`, as the layout table of [AGENTS.md](../../AGENTS.md) asks for runnable components. A root-level `bin` would turn the root `package.json`, which today only pins the OpenSpec CLI, into an application package.
- TypeScript run by tsx, like depgraph and arch-agent. No build step, `noEmit` type check, tests with `node:test`.
- One runtime dependency, `tsx` (already used by both TypeScript apps; here it must be a dependency, not a dev dependency, because the linked command needs it at run time). Dev dependencies `typescript` and `@types/node`. Versions as pinned in `apps/arch-agent/package.json`: tsx 4.23.15, typescript 7.0.2, @types/node 26.6.11. No argument-parsing, HTTP or colour library: `node:util`, `node:http` and ANSI codes are enough.
- `package.json`: `"name": "tnil"`, `"private": true`, `"type": "module"`, `"bin": { "tnil": "bin/tnil.mjs" }`, scripts `tnil` (`tsx src/cli.ts`), `typecheck` (`tsc -p .`), `test` (`tsx --test tests/*.test.ts`). `tsconfig.json` as in arch-agent (`allowImportingTsExtensions`, imports written with `.ts`).
- `bin/tnil.mjs`:

  ```js
  #!/usr/bin/env node
  import { tsImport } from 'tsx/esm/api';
  const { main } = await tsImport('../src/cli.ts', import.meta.url);
  process.exitCode = await main(process.argv.slice(2));
  ```

  A copy of this shim in a scratch package, linked with `npm link` into a scratch prefix, ran from another directory in 0.09 s, passed its arguments and exit code through, and `import.meta.dirname` in the TypeScript file was the real package directory, so the sibling apps can be found from it. **[run]** A shebang with `node --import tsx` does not work for a linked command, because `tsx` would be resolved from the user's current directory. **[read]**
- Installation:

  ```sh
  cd apps/depgraph && npm ci          # the engine tnil calls
  cd ../tnil && npm ci && npm link    # puts tnil on PATH
  ```

  `npm link` creates `<npm prefix>/bin/tnil` as a symlink to `bin/tnil.mjs`. No name clash: no `tnil` on PATH here and no `tnil` package on the npm registry. **[run]**
  `--lint` additionally needs Python 3.9+, `--llm` needs `npm ci` in `apps/arch-agent`.
- `tnil` finds the repository root as `path.resolve(import.meta.dirname, '..', '..', '..')` from `apps/tnil/src/`, the same way `REPO_ROOT` is found in `apps/arch-agent/src/registry.ts`.
- When `apps/depgraph/node_modules` is missing, `check` stops with exit code 1 and the two install lines above.

### Files to create

```text
apps/tnil/
  package.json, package-lock.json, tsconfig.json, README.md
  bin/tnil.mjs
  skill/SKILL.md
  src/contract.ts               shared types, verbatim from this note
  src/cli.ts                    main(argv, io): command dispatch, help, version, exit codes
  src/commands/check.ts         option parsing, preview decision, orchestration
  src/commands/help.ts          usage texts
  src/commands/agent-skill.ts   print or install the skill
  src/analysis/pipeline.ts      runAnalysis: child processes, working directory
  src/analysis/recommend.ts     FixItem -> Recommendation, ids, actions, select
  src/analysis/render.ts        buildReport, renderText, renderJson
  src/preview.ts                startPreview
  tests/*.test.ts
```

Changed files outside `apps/tnil`: `apps/depgraph/src/cli.ts` and `apps/depgraph/README.md` (the `--no-viewer` option), [AGENTS.md](../../AGENTS.md) (add `apps/tnil` to the `apps/` row of the layout table).

### How `check` calls the tools

All tools run as child processes with `spawn` (not `spawnSync`, so Ctrl-C can stop them), `stdio: ['ignore', 'pipe', 'pipe']`, both output streams captured.
This prototype call worked from `/tmp`: `spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', repo, '--out', out], { cwd: '<repo root>/apps/depgraph' })`, exit code 0 in 1.3 s. **[run]**

1. **Resolve.**
   - `dir` = the absolute directory; it must exist.
   - `root` = `git -C dir rev-parse --show-toplevel`; when that fails: exit 2, "not inside a git checkout".
   - `scope` = `dir` relative to `root`, posix, `''` when equal.
   - `name` = `--name`, else the last path segment of `git -C root remote get-url origin` without `.git`, lower-cased, else the lower-cased base name of `root`.
   - Configuration files, each used only when it exists: `apps/depgraph/features/<name>.yml`, `apps/depgraph/modules/<name>.yml`, `apps/depgraph/rules/<name>.yml`, `analysis/ignore/<name>.yml`, `analysis/rules/<name>.yml` (the arch-agent registry).
   - `workDir` = `--out`, else `${XDG_CACHE_HOME:-~/.cache}/tnil/<name>-<first 8 hex digits of sha1(root)>`. `tnil` never writes into the analysed checkout.
2. **Lint, only with `--lint`.** `python3 -m lintagg scan <root> --out <workDir>/lint --no-report --quiet --name <name>` plus `--ignore <file>` or `--no-ignore`, with `PYTHONPATH=<repo root>/apps/lint-aggregator/src`. The interpreter is `$TNIL_PYTHON` or `python3`.
   Exit 0, or exit 1 with a `findings.json` present, continues; the failed backends (`runs[].status == "failed"`) become a warning and the stage status `partial`. Anything else fails the run.
   With `--lint-findings <file>` nothing is run and that file is used.
3. **depgraph.** Remove `<workDir>/depgraph`, then, with `apps/depgraph` as working directory: `node --import tsx src/cli.ts <root> --out <workDir>/depgraph --history-months <n>`, plus `--features`, `--modules`, `--rules` for the files found, `--ignore <file>` or `--no-ignore`, `--findings <lint findings>` when there is one, and `--no-viewer` when the preview is off.
   Passing the files explicitly makes the configuration lookup independent of the directory name, which matters for worktrees and renamed clones.
4. **arch-agent, only with `--llm`.** Preconditions, checked before step 2 and reported as usage errors: `analysis/rules/<name>.yml` exists, and for a `hackatum` model `CHECK24_LLM_API_KEY` is set.
   Step 3 runs first with `--no-viewer`. Then, with `apps/arch-agent` as working directory: `node --import tsx src/cli.ts analyze --graph <workDir>/depgraph --repo <root> --registry <file> --out <workDir>/agent --scope <part> --model <m> --budget-usd <n>`, plus `--ignore` and `--lint` when available.
   Exit 0, or exit 1 with a `findings.json` present (a stopped or partial review), continues with a warning. Then step 3 runs again with `--agent-findings <workDir>/agent/findings.json`.
5. **Read.** `JSON.parse` of `<workDir>/depgraph/architecture.json` and `graph.json`, then `recommend.ts` maps `arch.fixFirst` to `Recommendation[]`: paths from `graph.files[i].id`, module names from `graph.groups[i].name`, `codeUrl` = `sourceBase + encoded path + '#L' + line` when `sourceBase` is set (line 1 without the anchor).

Types are imported from depgraph with `import type { ArchResult, FixItem } from '../../../depgraph/src/arch/types.ts'`, so a change of depgraph's shapes fails the type check of `tnil`. arch-agent already imports depgraph source this way (`apps/arch-agent/src/analysis.ts` imports `../../depgraph/src/ignore.ts`). **[run: the edge is in the graph]**

Warnings `runAnalysis` produces: no history or zero commits in the window; `history.truncated` (shallow clone); failed lint backends; a partial review; `scope` not empty (see below).

### Directory handling

`tnil check <subdirectory>` analyses the whole checkout and shows only the findings with at least one location path (or target path) inside the subdirectory. The graph links still work, because the viewer holds the whole repository.
This avoids depgraph's silent loss of history on a subdirectory (see "What exists today").

### Change to depgraph: `--no-viewer`

In `apps/depgraph/src/cli.ts`: a boolean option next to `--no-clustering`, a guard around `emitViewer(graph, outDir, joined?.block, arch)` and around the final `viewer: ...` line, one line in `USAGE` and one row in the README's option table.
Everything else, `architecture.json` included, is written as before.

## Shared contract

`apps/tnil/src/contract.ts` holds only types and one error class. Every work package adds this file with exactly this content, so the three branches merge without a conflict.

```ts
export type Kind = 'hotspot' | 'boundary' | 'cycle' | 'coupling' | 'drift' | 'agent';
export type Source = 'static' | 'rule-check' | 'review' | 'agent-discovered';

export interface Location {
    /** Repository-relative posix path. */
    path: string;
    line: number;
    /** The imported or coupled file, when the location is a dependency. */
    targetPath?: string;
    codeUrl: string | null;
}

export interface Recommendation {
    id: string;
    /** 1-based position in depgraph's arch.fixFirst; the viewer's fix=<rank>. */
    rank: number;
    kind: Kind;
    source: Source;
    /** FixItem.score, activity, badness and reach, each 0..1. */
    score: number;
    activity: number;
    badness: number;
    impact: number;
    title: string;
    why: string;
    action: string;
    locations: Location[];
    target: { file?: string; module?: string; modules?: [string, string] };
    /** '#lens=arch&fix=<rank>' */
    graphHash: string;
}

export interface Target { name: string; root: string; scope: string; commit: string | null; sourceBase: string | null }
export interface StageInfo { name: 'lint' | 'depgraph' | 'agent'; status: 'ok' | 'partial'; detail: string }

export interface Analysis {
    target: Target;
    totals: { files: number; loc: number; modules: number; largestCycle: { groups: number; of: number } };
    history: { months: number; commits: number; truncated: boolean } | null;
    stages: StageInfo[];
    warnings: string[];
    /** Every ranked item in rank order, not filtered. */
    recommendations: Recommendation[];
    /** Directory with index.html, or null when built without the viewer. */
    viewerDir: string | null;
}

export interface AnalysisOptions {
    directory: string;
    name?: string;
    workDir?: string;
    viewer: boolean;
    lint: boolean;
    lintFindings?: string;
    llm: boolean;
    model: string;
    scope: string;
    budgetUsd: number;
    historyMonths: number;
    verbose: boolean;
    /** Progress and forwarded tool output; the caller sends it to stderr. */
    log(line: string): void;
    /** Aborting it stops the running child process. */
    signal?: AbortSignal;
}

export interface Selection { shown: Recommendation[]; eligible: number; ranked: number; best: number | null }

export interface CheckReport {
    schemaVersion: 1;
    target: Target;
    options: { top: number | 'all'; minScore: number; lint: boolean; llm: boolean; historyMonths: number };
    totals: Analysis['totals'];
    history: Analysis['history'];
    stages: StageInfo[];
    warnings: string[];
    summary: { ranked: number; eligible: number; shown: number; best: number | null };
    findings: (Recommendation & { graphUrl: string | null })[];
    preview: { url: string } | null;
}

export interface PreviewOptions { dir: string; host: string; /** null: 7317, falling back to a free port. */ port: number | null }
export interface Preview { url: string; host: string; port: number; close(): Promise<void> }

export interface Io {
    stdout: { write(s: string): unknown; isTTY?: boolean };
    stderr: { write(s: string): unknown };
    env: Record<string, string | undefined>;
    cwd: string;
}

/** An error with the exit code it should end the process with: 1 failure, 2 usage. */
export class TnilError extends Error {
    constructor(message: string, readonly exitCode: 1 | 2 = 1) { super(message); }
}
```

Functions between the packages:

```ts
// src/analysis/pipeline.ts (B)
export function runAnalysis(o: AnalysisOptions): Promise<Analysis>;      // rejects with TnilError
// src/analysis/recommend.ts (B)
export function select(all: Recommendation[], o: { top: number | 'all'; minScore: number; scope: string }): Selection;
// src/analysis/render.ts (B)
export function buildReport(a: Analysis, s: Selection, options: CheckReport['options'], previewUrl: string | null): CheckReport;
export function renderText(r: CheckReport, o: { color: boolean; cwd: string }): string;
export function renderJson(r: CheckReport): string;                      // JSON.stringify(r, null, 2) + '\n'
// src/preview.ts (C)
export function startPreview(o: PreviewOptions): Promise<Preview>;       // rejects with TnilError(…, 1) when the port is taken
// src/commands/agent-skill.ts (C)
export function agentSkill(argv: string[], io: Io): Promise<number>;
// src/commands/check.ts (A)
export interface CheckDeps { runAnalysis: typeof runAnalysis; select: typeof select; buildReport: typeof buildReport;
    renderText: typeof renderText; renderJson: typeof renderJson; startPreview: typeof startPreview }
export function check(argv: string[], io: Io, deps: CheckDeps): Promise<number>;
// src/cli.ts (A)
export function main(argv: string[], io?: Io): Promise<number>;
```

`buildReport` sets `graphUrl` to `previewUrl + graphHash` (the preview URL ends with `/`), or to null.

## Work packages

Three packages that can be built in parallel. Merge B and C first, then A, which wires them together.

| | A: command shell | B: analysis and report | C: preview and agent skill |
| --- | --- | --- | --- |
| Owns | `apps/tnil/package.json`, `package-lock.json`, `tsconfig.json`, `README.md`, `bin/tnil.mjs`, `src/cli.ts`, `src/commands/check.ts`, `src/commands/help.ts`, `tests/cli.test.ts`, `tests/check.test.ts`, `tests/e2e.test.ts`, the AGENTS.md layout row | `src/analysis/pipeline.ts`, `src/analysis/recommend.ts`, `src/analysis/render.ts`, `tests/recommend.test.ts`, `tests/render.test.ts`, `tests/pipeline.test.ts`, `tests/fixtures/`, and in depgraph `src/cli.ts`, `README.md` | `src/preview.ts`, `src/commands/agent-skill.ts`, `skill/SKILL.md`, `tests/preview.test.ts`, `tests/agent-skill.test.ts` |
| Builds | Command dispatch, help texts, `--version`, option parsing and validation for `check`, the preview decision, stream discipline, exit codes, signal handling, orchestration through `CheckDeps` | The four pipeline steps, name and configuration lookup, working directory, `FixItem` to `Recommendation`, ids, actions, `select`, text and JSON rendering, depgraph `--no-viewer` | The static server with its allow-list, the `metrics.js` and `styles.css` handling, port fallback, `close()`; printing and installing the skill |
| Needs from others | The signatures above. Unit tests inject fakes for `CheckDeps`; only `src/cli.ts` imports B and C, so the type check passes after the merge | Nothing | Nothing |

All three add `src/contract.ts` unchanged.
B and C have no `package.json` of their own until A is merged; they run their tests with the tsx of a sibling app, for example `apps/depgraph/node_modules/.bin/tsx --test apps/tnil/tests/preview.test.ts`, or copy A's three configuration files from this note's description.
`--llm` is the last part of B and can be left behind a clear "not implemented" usage error if time runs out; nothing else depends on it.

## Test plan

Tests use `node:test` and `node:assert/strict` in `apps/tnil/tests/*.test.ts`, run with `npm test`, as in depgraph and arch-agent.

Unit tests:

- `recommend.test.ts`: a hand-made `ArchResult` and `Graph` (same style as `apps/depgraph/tests/fixtures/build.ts`) with one item of every kind maps to the expected recommendations; ranks are positions; ids are stable under a changed count in the title and unique; `select` with `minScore` 0.5 keeps an item of exactly 0.5 and drops 0.4999; `top` 1, 3 and `all`; the scope filter.
- `render.test.ts`: the text of a fixed report equals a stored expected string, with and without a preview URL and for an empty selection; `renderJson` of the same report twice is identical and parses back to the report.
- `check.test.ts` with fake `CheckDeps`: the preview decision for every combination of `--preview`, `--no-preview`, `--json`, `CI` (unset, `true`, `false`, empty) and terminal or not; the defaults (`top` 1, `minScore` 0.5); invalid values and conflicting options give exit 2 and write nothing to stdout; a `TnilError` from `runAnalysis` gives its exit code; with a preview the report is written after `startPreview` resolved and contains its URL.
- `cli.test.ts`: `help`, `--help`, `-h`, `help check`, `check --help`, `--version`, no command, unknown command.
- `preview.test.ts`: start on port 0 over a temporary directory holding `index.html`, `app.js`, `styles.css`, `metrics.js`, `graph.json`; `/` and `/app.js` give 200 with the right content type; `/graph.json`, `/nope.js`, `/%2e%2e/graph.json` and `/sub/app.js` give 404; `/metrics.js` gives the empty script; `/styles.css` ends with the appended rule; a `POST` gives 405; a second server on the same explicit port rejects; `close()` resolves and the port is free again.
- `agent-skill.test.ts`: printing equals the file; `--install --dir <tmp>` writes `.agents/skills/tnil/SKILL.md`; a second run reports it as present; a changed file is refused without `--force`; `--target both` with `.claude/skills` linked to `.agents/skills` writes once.

Integration tests (skipped when `apps/depgraph/node_modules` is missing, as lintagg tests skip without their tool):

- `pipeline.test.ts`: create a temporary git repository with a few TypeScript files that import each other in a cycle and at least three commits; `runAnalysis` with `viewer: false` returns recommendations and leaves no `.html`, `.js` or `.css` file in the working directory; with `viewer: true` `viewerDir/index.html` exists; a directory outside any checkout rejects with exit code 2.
- `e2e.test.ts`: spawn `bin/tnil.mjs check <tmp repo> --json --no-preview` twice and compare stdout byte for byte (robustness); spawn it with `--preview --port 0`, read the URL from stderr, fetch it, send SIGINT and expect exit code 0.
- depgraph: one test or a manual check that `--no-viewer` writes `architecture.json` and no `index.html`.

Commands that prove it works, from a clean checkout:

```sh
cd apps/depgraph && npm ci && npm run typecheck && npm test      # still 153 passing, plus the --no-viewer test
cd ../tnil && npm ci && npm run typecheck && npm test
npm link
tnil help && tnil check --help && tnil agent-skill | head -5

ARTEMIS=/path/to/artemis                    # from .references, see REFERENCE.md
tnil check "$ARTEMIS" --no-preview          # prints 1 recommendation, exits 0, about 35 s
tnil check "$ARTEMIS" --no-preview --json > /tmp/a.json
tnil check "$ARTEMIS" --no-preview --json > /tmp/b.json && cmp /tmp/a.json /tmp/b.json
tnil check "$ARTEMIS" --no-preview --top 5 --min-score 0.9
CI=true tnil check "$ARTEMIS"               # no server, exits
tnil check "$ARTEMIS" | cat                 # no server, exits
tnil check "$ARTEMIS"                       # in a terminal: prints, serves; open the Graph URL; Ctrl-C exits 0
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:7317/graph.json    # 404 while it serves
tnil check /tmp; echo $?                    # 2
tnil agent-skill --install --dir /tmp/some-repo
```

At Artemis `d8fc451` with the history as cloned on this machine and without `--lint`, the first recommendation is "Cut 1 import core → hyperion" at `navbar.component.ts:64`. **[run, through depgraph]**

## Open questions

Each with the default I recommend; the spec above assumes these defaults.

1. **What "the graph view only (not the whole report)" covers.** The viewer is one page that also contains the Full report tables. Default: serve only the viewer's HTML, JavaScript and CSS, and hide the Full report page by not serving `metrics.js`. If the team reads it as "do not serve lintagg's `report.html` or arch-agent's `findings.md`", the `metrics.js` and `styles.css` special cases can be dropped.
2. **Lint on by default?** Default: off. It needs network on first use, Java, and about two and a half minutes on Artemis, and it changes the top finding. A team that always wants it can wrap `tnil check --lint`.
3. **Exit code for findings.** Default: always 0. A gate would need an absolute measure; the score is relative to the repository. A later `--fail-on <kind>` or a comparison against a baseline would fit CI better.
4. **Subdirectories.** Default: analyse the whole checkout and filter the findings to the directory. The alternative is a usage error that names the checkout root.
5. **Directories that are not git checkouts.** Default: usage error, because depgraph lists files with `git ls-files` and crashes otherwise.
6. **Deterministic arch-agent rule checks without `--llm`.** They need no key, but a registry exists only for Artemis, they cost a second depgraph pass (35 s on Artemis) and about 10 s waiting for the trace export. Default: not in the plain run; they come with `--llm`. A separate `--rules` flag is possible later.
7. **Working directory.** Default: `~/.cache/tnil/<name>-<hash>`, overwritten on each run. Alternative: a temporary directory removed on exit, which would lose the files a user may want to look at.
8. **Default port.** 7317 is arbitrary; any free fixed number works.
9. **Opening the browser.** Default: no; the URL is printed. An `--open` flag is easy to add.
10. **Distribution.** Default: `npm link` from the checkout. The repository is private and the tools are not published, so there is no `npx tnil`.
11. **Name of the installed skill.** Default: `tnil`, in `.agents/skills/tnil/`.

## Not verified

- An LLM review (`--llm` end to end): `CHECK24_LLM_API_KEY` is not set here and `cy` is not installed. Only the deterministic part (`analyze --no-review`, then `depgraph --agent-findings`) was run.
- A full lint scan of Artemis: the 148 s are from an earlier run log, not from my run.
- The ruff and dart backends: `uvx` and Dart are not installed here.
- `--no-viewer`: it does not exist yet.
- The appended CSS rule that hides the "full report" link: a standard rule, not checked in a browser. The hidden menu entry was checked.
- Port fallback, Ctrl-C during a running analysis, and colour output: designed, not prototyped. Ctrl-C on the prototype server was run (exit 0).
- webpack and Godot: only this repository and Artemis were analysed.
- macOS and Windows: everything ran on Linux.
- `tnil` itself: no code of it exists; the bin shim, the child-process call and the server were prototyped outside the repository.

## Noticed on the way

Not part of this work; worth a mention in the PR.

- depgraph crashes with a stack trace on a directory that is not a git checkout, and silently drops all history-based findings for a subdirectory of a checkout.
- depgraph names a repository after its directory, lintagg after its remote; in a worktree the two disagree and depgraph misses the configuration files.
- arch-agent waits about 10 s at exit when no Phoenix is running, and has no option to turn tracing off.
- Tie-breaks in `fixFirst` and `rank` use `localeCompare`, whose order depends on the process locale; a byte-wise comparison would make the order identical on every machine.

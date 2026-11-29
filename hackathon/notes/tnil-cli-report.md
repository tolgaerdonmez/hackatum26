# `tnil` CLI: build report

Working note, 2026-11-28. What was built for the `tnil` command, how it was built and what was checked.
The design is in the [spec](tnil-cli-spec.md); usage is in the [tnil README](../../apps/tnil/README.md).

## What exists now

`tnil` is a new app in `apps/tnil` (TypeScript, run with tsx, one runtime dependency).

| Command | Does |
| --- | --- |
| `tnil help [command]` | Usage; also `-h`, `--help`, `tnil check --help` |
| `tnil agent-skill` | Prints a SKILL.md that teaches a coding agent to run `tnil check` and act on it; `--install` writes it to `.agents/skills/tnil/` (or `.claude/skills/` with `--target`) |
| `tnil check [directory]` | Analyses the checkout and prints what to fix first |

Defaults of `check`, as requested:

- 1 recommendation (`--top <n>` or `--top all` for more).
- Findings scoring below 0.5 are left out (`--min-score <x>`).
- Afterwards an HTTP server keeps serving the graph view only, on `http://127.0.0.1:7317`, until Ctrl-C.
- With `--no-preview`, with `CI` set, or when stdout is not a terminal, no server starts and no HTML is written; it prints and exits.

Install:

```sh
cd apps/depgraph && npm ci
cd ../tnil && npm ci && npm link
```

## How it was built

1. Discovery and product spec: one Claude Fable 5.2 agent ran all three existing tools and wrote the spec.
2. Scaffold by the lead agent: `package.json`, `tsconfig.json`, `bin/tnil.mjs`, the shared types in `src/contract.ts`.
3. Three builders in parallel on Claude Opus 5.5 (high effort), each owning separate files:
   - A, command shell: `src/cli.ts`, `src/commands/check.ts`, `src/commands/help.ts`, README.
   - B, analysis and report: `src/analysis/pipeline.ts`, `recommend.ts`, `render.ts`, and depgraph's new `--no-viewer` flag.
   - C, preview and skill: `src/preview.ts`, `src/commands/agent-skill.ts`, `skill/SKILL.md`.
4. Integration check by the lead agent (results below).

## Design decisions

- **The score is depgraph's existing one.** Its Fix-first list already carries a 0 to 1 score per item (activity x badness, both percentiles within the repository) and already folds in lint and arch-agent findings. `tnil` adds no formula and does not re-sort, so rank `n` in the terminal is item `n` in the viewer.
- **No LLM by default.** The plain run needs no key and no network. `--lint` adds the lint aggregator, `--llm` adds arch-agent's reviewers.
- **Graph only.** The server answers the viewer's HTML, JS and CSS and nothing else (`graph.json` and `architecture.json` are 404), and hides the viewer's built-in Full report page.
- **Traceability.** Each finding prints `file:line` and a `Graph:` URL (`#lens=arch&fix=<rank>`) that opens its trace in the viewer.
- **A subdirectory analyses the whole checkout** and filters the findings to that directory, because depgraph loses its git history otherwise.
- **Exit codes:** 0 done (also with no findings), 1 failed, 2 usage error, 130 interrupted.

One addition to the request: the preview is also off when stdout is not a terminal, so pipes and coding agents do not hang. `--preview` forces it on.

## Verified

Run by the lead agent after the builders finished:

- `apps/tnil`: type check clean, 157 tests pass, 0 fail.
- `apps/depgraph`: type check clean, 154 tests pass (153 before, plus the `--no-viewer` test).
- `tnil check .` on this repository in a pseudo-terminal: printed one finding (the `lenses.js` hotspot, score 1.00) with its `Graph:` URL and kept serving. `/` and `/graph-data.js` answered 200, `/graph.json` and `/architecture.json` 404, `/metrics.js` an empty script. The server stopped on SIGINT.
- With `CI=true` in a pseudo-terminal, and with stdout piped: no server, exit after printing, and the working directory holds no HTML, JS or CSS.
- `tnil check . --json` twice: identical bytes.
- `tnil check /tmp` exits 2; an unknown option exits 2.

Reported by the builders, not repeated by the lead agent:

- On Artemis `d8fc451` the first finding is "Cut 1 import core → hyperion" at `navbar.component.ts:64`, in 35 s, with identical JSON on two runs.
- In headless Chromium the preview loads at `#lens=arch&fix=1` with all 12 requests answered 200, and both entry points to the Full report page are hidden.
- `--lint` on this repository takes 5.5 s and moves the top finding from `lenses.js` to `app.js`.

## Not verified

- `--llm` end to end: no model key on this machine. The arch-agent call was run with the same arguments plus `--no-review`.
- Colour output in a real terminal, and a second Ctrl-C forcing an exit.
- Repositories other than this one and Artemis; platforms other than Linux.

## Open points

- The preview server does not check the `Host` header, so a malicious web page could read the graph data of a running preview through DNS rebinding. A host allow-list would close it.
- `tnil help agent-skill` and `tnil agent-skill --help` print two separately maintained texts.
- Lint is off by default because it downloads tools on first use and changes the top finding. If the team wants it on, that is a one-line default.
- Nothing is committed yet.

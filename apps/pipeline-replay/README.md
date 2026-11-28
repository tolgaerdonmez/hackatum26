# Pipeline trace and replay (`pipeline-replay`)

Traces every step of the pipeline (static analysis, dependency graph, the architecture agent and its subagents) into one event log under one run id, sends the same steps to Phoenix as one OpenTelemetry trace, and replays the run as an animation on the module graph: files lighting up as tools scan them, dependencies forming, feature groups and clusters coalescing, rule violations flashing, reviewers moving through the code and their verdicts appearing, with counters of tool calls, tokens, cost and time per component.
It is a demo and debugging aid for the [CHECK24 challenge](../../docs/project/check24-challenge.md): it shows, start to end, what every component does and where the AI is used (only in arch-agent's reviewers).

## Usage

Needs Node.js with npm, Python 3, Java (as for the [lint aggregator](../lint-aggregator/README.md)), `npm ci` in `apps/depgraph`, `apps/arch-agent` and here, cylinder with the `hackatum26-llm` profile for the reviewers ([arch-agent setup](../arch-agent/README.md#setup)) and optionally Phoenix (`apps/arch-agent/scripts/phoenix.sh start`).

```sh
cd apps/pipeline-replay
npm ci
ARTEMIS=/path/to/artemis   # the Artemis checkout listed in .references, see REFERENCE.md
npm run pipeline -- run "$ARTEMIS"                                        # whole server part, LLM budget $1
npm run pipeline -- run "$ARTEMIS" --modules quiz,lecture,plagiarism      # the three golden modules only
npm run pipeline -- run "$ARTEMIS" --no-review                            # no LLM: rule checks and dossiers only
open out/artemis/<run id>/replay/index.html
```

`run` executes, under one run id and one trace:

1. `lint-aggregator scan` (baseline and repo rulesets) into `lint/`;
2. `depgraph` with the lint findings into `depgraph/`;
3. `arch-agent analyze` into `arch-agent/`, under a new cylinder grant (`cy grant … --profile hackatum26-llm`, then `cy run --grant <id> --end-on-exit -- …`): the CHECK24 key goes to that process only, the runner never reads or prints it;
4. `depgraph --agent-findings` again, so Fix first and the viewer carry the agent's findings;
5. the schema check of the log, the export to Phoenix and the replay page.

The output directory (default `out/<repo>/<run id>/`, git-ignored) holds `trace.jsonl`, each stage's output and log, `run.json` (stages, exit codes, durations, schema check, Phoenix trace id) and `replay/index.html`, which opens from disk.

| Option | Meaning |
| --- | --- |
| `--modules a,b`, `--scope PART` | What arch-agent reviews (default: every module of the server part) |
| `--budget-usd N`, `--model P/ID`, `--concurrency N` | arch-agent's LLM budget (default 1), model and reviewers at a time |
| `--no-review`, `--no-agent`, `--no-join` | arch-agent without reviewers (no LLM, no grant); stop after depgraph; skip the final depgraph build |
| `--backends`, `--rulesets` | Passed to the lint aggregator |
| `--grant ID` | Run arch-agent under an existing grant instead of a new one |
| `--phoenix URL`, `--no-phoenix`, `--project NAME` | Phoenix collector (default `http://localhost:6006`), no export, project (default `hackatum26-pipeline`) |
| `--out DIR`, `--run-id ID` | Output directory and run id |

Other commands: `pack --trace F --graph DIR` makes a replay page for any log (`--graph` is depgraph's output directory or its `graph.json`), `export --trace F` sends a log's spans to Phoenix, `validate --trace F` checks a log against the schema.
Each component also traces when it runs on its own: set `PIPELINE_TRACE_FILE` (and optionally `PIPELINE_RUN_ID`) for `lintagg scan`, `depgraph` or `arch-agent`.

## Event log

`trace.jsonl`: one JSON object per line, appended by every component while it runs, in the order things happen.
A component traces only when `PIPELINE_TRACE_FILE` is set; `PIPELINE_TRACE=0` turns it off. The runner sets `PIPELINE_TRACE_FILE`, `PIPELINE_RUN_ID`, `PIPELINE_TRACE_ID` and, per stage, `PIPELINE_PARENT_SPAN_ID` (the stage's span), so each component's root span hangs below its stage.
The writers: [lint-aggregator](../lint-aggregator/src/lintagg/trace.py), [depgraph](../depgraph/src/trace.ts), [arch-agent](../arch-agent/src/pipeline-trace.ts), the runner ([src/events.ts](src/events.ts), which also validates).

| Field | On | Meaning |
| --- | --- | --- |
| `v` | every event | Schema version, `1` |
| `ts` | every event | ISO 8601 UTC time with milliseconds |
| `run_id` | every event | The run; one per log |
| `kind` | every event | `start` and `end` of a span, or `point` (an instant inside a span) |
| `component` | every event | `pipeline`, `lint-aggregator`, `depgraph`, `arch-agent`, `arch-reference` |
| `phase` | every event | Step of the component (`backend`, `scan`, `imports`, `clustering`, `architecture`, `review`, ...) |
| `action` | every event | What happens (tables below); a span's start and end have the same action |
| `span_id`, `parent_id` | start, end; `parent_id` on points | 16 hex digits (OpenTelemetry span ids); a point's parent is the span it happened in |
| `trace_id` | root start of the run and of each component | 32 hex digits, the OpenTelemetry trace id |
| `target`, `target_kind` | most events | What it is about: a repository-relative `file`, a `tool` (`pmd/baseline`), `rule`, `group`, `module-pair` (`a|b`), `unit`, `candidate`, `model`, `language`, ... |
| `args` | start, points | Summary of the inputs (counts and short strings, never file contents or secrets) |
| `result` | end, points | Summary of the outcome |
| `status`, `duration_ms` | end | `ok`, `error`, `skipped` or `rejected` (a write the agent's validation refused); wall time |
| `agent` | arch-agent, arch-reference | The session: `reviewer:quiz/1`, `rule-deriver`, `map:exam`, ... |
| `llm` | end of `llm.call` | `model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, `total_tokens`, `cost_usd` |

Actions per component:

| Component | Spans | Points |
| --- | --- | --- |
| `pipeline` | `pipeline.run`, `stage.run` per stage (exit code, seconds, log) | |
| `lint-aggregator` | `lintagg.scan`, `files.discover`, `backend.run` per backend and ruleset (tool, languages, files, findings, version, reason), `findings.merge`, `report.render` | `file.findings` per file with findings of a run (by severity), `findings.write` |
| `depgraph` | `depgraph.build`, `files.scan`, `imports.resolve` with `imports.java.parse`, `imports.java.resolve`, `imports.typescript`, `imports.http`, `imports.python`, `imports.dart` (edges added), `groups.build`, `clustering.run` with `cluster.seed` per algorithm and seed, `findings.join`, `history.read`, `arch.build` with `arch.declarations`, `arch.metrics`, `arch.rules` (`rule.check` per rule), `arch.history`, `arch.classlevel`, `drift.compute`, `agent-findings.join`, `fixfirst.rank`; `signals.compute`, `viewer.emit` | `scan.file` per file, `group.formed`, `files.ignored`, `cluster.run` (modularity, NMI, ARI per run), `cluster.reference`, `rule.violation` per violating import, `agent.finding` per joined finding, `fixfirst.item` (top 25), `signal.file` (strongest 150), `signal.pair` (40), `output.write` |
| `arch-agent` | `arch-agent.run`, `rules.check`, `dossier.build`, `review.run`, `report.write`; `agent.session` per session prompt, `llm.call` per model request, `tool.call` per tool call | `rule.check` per registry rule, `rule.violation` (first 3,000), `finding` per rule-check finding and per reviewer finding, `unit.plan`, `dossier` per unit (its candidates), `verdict` per recorded verdict (candidate, confirmed or rejected, title or reason, signals), `unit.done`, `registry.recorded` |
| `arch-reference` (reserved) | `arch-reference.run`; `agent.session` with `agent` `map:<group>` per map subagent, `reduce` and `compare`; `llm.call` and `tool.call` as in arch-agent | `filter.decision` per candidate finding (`target` the finding, `result` `keep`, `p`, `engine: jev`, reason), `finding` per reduced finding, `compare.rank` (`target` the file, `result` rank and the arch-agent finding it matches) |

The reference agent (map subagents per module group, Jev filter, reduce, compare) is being built on its own branch; its events are specified above and covered by the tests' fixture (`tests/fixture.ts`), and its instrumentation follows once it is merged.

Overhead and outputs: the writers append one line per event with one `write` call and keep nothing in memory; nothing reads the log back during a run. Outputs do not change: on Artemis the depgraph outputs of the traced pipeline build and an untraced build with the same inputs are byte-identical (all 17 files, 2026-11-28), and the depgraph and lint aggregator tests build both ways and compare.

## Phoenix

arch-agent exports its own spans (run, phases, agents, LLM and tool calls) to Phoenix while it runs; with the runner's `PIPELINE_TRACE_ID` and `PIPELINE_PARENT_SPAN_ID` its root span is a child of the pipeline's arch-agent stage.
After the run, [src/otel.ts](src/otel.ts) turns the spans of the other components (pipeline, lint-aggregator, depgraph) into OTLP spans with the log's own trace and span ids, start and end times and `args` / `result` as input and output; points become span events (64 per span at most, the span counts all of them).
So Phoenix (project `hackatum26-pipeline`) shows the whole run as one trace, the deterministic steps next to the LLM calls. On the golden-modules run of Artemis that trace holds 310 spans: 5 of the pipeline, 15 of the lint aggregator, 89 of depgraph and 201 of arch-agent (run, 4 phases, 10 agent sessions, 45 LLM calls, 141 tool calls).

## Replay viewer

[viewer/](viewer/) is a static page (Canvas 2D, no libraries, no network): `model.js` computes, `replay.js` draws. `pack` copies it next to `replay-data.js` (the log and a compact graph); without that file the page asks for a `trace.jsonl` and depgraph's `graph.json` (drag and drop or "Load trace…"; without `graph.json` files are grouped by folder).

- **Graph**: every file of depgraph's graph is a dot. Until the feature groups exist the files sit in one disc in path order; when `groups.build` ends they move into one disc per feature group (non-feature buckets included), during the clustering cross-check into one disc per Louvain cluster of the reference run and back. Group-to-group dependency bundles grow with each import resolver step, and sampled file edges flicker while a step runs.
- **What lights up**: a lint backend's languages pulse while it runs, and files glow amber with their findings when it reports; depgraph's scan turns grey dots into language colours; rule violations flash as red lines from the importing file to the forbidden target; the strongest signal files get a violet ring; Fix-first items get numbered gold pins and the Fix-first panel.
- **Agents**: each reviewer session is a moving marker that goes to the file each tool call is about (a candidate resolves to its file), with a trail through what it read and a pulse while the model thinks; verdicts stay as red (confirmed problem) or green (rejected) badges, boundary verdicts as a dashed line between the two modules, findings as orange diamonds.
- **Side panel**: per component the time spent so far, tool runs or calls, LLM calls, tokens, cost, findings, verdicts and its own counts; below, the action log (bulk events such as 14,000 scanned files are one line); click a line to jump there.
- **Timeline**: a lane per component with its stages and steps, a row per agent session, ticks for points; click or drag to scrub. Play/pause (space), ±5 s (arrows), speed 0.5× to 64× (`[` `]`), fit (`F`), zoom and pan with wheel and drag, hover a dot for the file, its findings and verdicts.
- **Clock**: "skip idle time" (on by default) compresses gaps without events (beyond 1.2 s, 2% of the gap remains), so a tool that runs for a minute takes a second or two, and stretches short key steps (the clustering, the groups, each resolver step) to a minimum on-screen time; the clock shows real and replay time. `#t=SECONDS`, `#at=0.5` (share of the replay), `&speed=N` and `&play=1` in the URL start there.

Scale: per frame the page applies only the events since the last frame (scrubbing back replays from the start, a few milliseconds), draws dots in colour batches and the log at about 8 fps. A packed Artemis run (about 45,000 events, 12,237 files, 75,000 edges) loads in under a second and plays at 60 fps in headless Chromium on an M-series Mac.

## Measured

ARTEMIS_RESULTS

## Known limits

- The lint backends run as whole-repository batch tools, so their per-file events arrive when the backend finishes; the replay shows the backend's languages pulsing while it runs and the files with findings lighting up at its end.
- depgraph's import resolution reports per language step, not per file: the replay grows the dependency bundles over each step's duration and samples file edges for the flicker.
- Points are not OpenTelemetry spans; Phoenix shows at most 64 per span as events.
- The runner rebuilds depgraph with the agent's findings (step 4), which repeats the whole build; the replay shows it as a second, faster pass.
- Verdicts on module-pair candidates have no single file; they are drawn between the two modules' centres.
- The final stage's depgraph output replaces the first build's in `depgraph/`, which is what the packed replay draws.

## Tests

```sh
npm run typecheck
npm test
```

`tests/events.test.ts` covers the schema check (errors, an unended span, a component root under an outside span) and the runner's writer; `tests/replay.test.ts` the compact graph, the replay clock (monotonic, idle gaps compressed, short steps stretched), the replay state at the end and after seeking back, the merged action log, the OpenTelemetry spans (ids kept, arch-agent left out, points as events, an unended span as an error), the OTLP export to a local server and the packed page. Both use `tests/fixture.ts`, a run with every component and the reserved arch-reference phases.
The components' own tests cover their writers: `apps/lint-aggregator/tests/test_trace.py` and `apps/depgraph/tests/trace.test.ts` (both check that outputs are byte-identical with tracing on).

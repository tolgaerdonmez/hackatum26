# Metrics study: which signals find real architecture problems, and what the reviewer starts from

Date: 2026-11-28. Repository studied: Artemis at `d8fc451956` (server part, 4,304 production files).
Sources: depgraph's `graph.json` and `architecture.json`, the lint aggregator's `findings.json`, the rule registry `analysis/rules/artemis.yml`, the golden sets in `analysis/goldens/artemis/` (19 problems in the modules quiz, lecture and plagiarism) and six arch-agent runs made for this study. The full report with every table and the run data are kept with the study's data outside this repository; ask Tolga for them.

The study asked two questions: which of our deterministic metrics point at real architecture problems, and what the arch-agent reviewer should be given so that it spends its calls on what static analysis cannot do. It led to [`signals.json`](../../apps/depgraph/README.md) in depgraph, a changed Fix first score and the [reviewer dossier](../../apps/arch-agent/README.md) in arch-agent.

## What the metrics say

Measured against the 22 files the golden problems cite, among the 435 production files of the three golden modules (AUC: 0.5 is chance, 1 is a perfect ranking):

- **Most file metrics measure size.** Lines of code alone separate the golden files with AUC 0.90. Complexity, churn and the churn × complexity hotspot add little once size is taken out.
- **What adds information is what a file reaches for, and its layer.** The rule violations a file commits, the repositories it imports and the other modules it imports each keep an AUC of about 0.8 after size. REST resources are 6% of the files of the three modules and 45% of the golden files.
- **Fan-in does not locate problems.** It ranks golden files below average (AUC 0.34). Fix first and the reviewer's reading order both multiplied by it.
- **Four combined signals name the right file or module pair for 17 of the 19 golden problems** with 20 files and 10 pairs. The reviewer's earlier reading order (size, fan-in, hotspot) reached 6 problems in its first 20 files.
- **The signals do not replace the reviewer.** They get the right lines for 5 to 8 problems; the rule checks get 10, the reviewer 16 to 18.
- **The reviewer barely used its metric tools**: 22 of 2,010 tool calls in a full-server run went to the six tools that expose the architecture metrics.

A second check on a label nobody wrote for us (bug-fix commits in the six months after a snapshot) gives the same order: size first, the outgoing side next, fan-in near chance.

## What was built from it

| Change | Where |
| --- | --- |
| Four signals per build: architectural hotspot, god class and fat controller per file, boundary erosion per pair of modules; percentiles within the part, no tuned weight | `apps/depgraph/src/arch/signals.ts`, written as `signals.json` |
| Fix first: priority = activity × badness; the impact (fan-in, Ca, size) is shown next to it, not multiplied in; a hotspot's badness is fan-out × rule-breaking imports made or received | `apps/depgraph/src/arch/fixfirst.ts` |
| Reviewer dossier: each reviewer starts from its unit's candidates with their evidence, gives every candidate a verdict with lines or a reason, then reads a sample of files no signal named; 7 tools in place of 17 | `apps/arch-agent/src/dossier.ts`, `prompts/reviewer-dossier.md` |
| Verdicts carry their candidate and signals into `depgraph --agent-findings`; findings no signal and no rule violation pointed at get origin `agent-discovered` | `apps/arch-agent/src/extension.ts`, `apps/depgraph/src/arch/agent.ts` |

## A/B: the earlier interface against the dossier

Three runs each on the same depgraph build and the same code, alternating, on the three golden modules (5 review units); model `hackatum/gpt-6-luna`, concurrency 4; the earlier interface with its coverage target of 40%. Scored with `arch-agent eval`.

| Per run | Tools (earlier) | Dossier |
| --- | --- | --- |
| Tool calls | 182 / 172 / 167 | 97 / 113 / 93 |
| Model calls | 53 / 54 / 49 | 48 / 49 / 50 |
| Tokens | 2.57M / 2.34M / 2.12M | 1.95M / 2.21M / 1.89M |
| Cost (catalog price) | $0.094 / 0.087 / 0.085 | $0.081 / 0.094 / 0.080 |
| Time | 75 / 99 / 89 s | 111 / 106 / 125 s |
| Files read (lines) | 94 / 89 / 90 (about 20,800) | 54 / 52 / 49 (about 13,100) |
| Golden recall, all findings | 16 / 16 / 17 of 19 | 19 / 19 / 19 of 19 |
| Golden recall, reviewer findings only | 8 / 9 / 9 of 19 | 16 / 16 / 15 of 19 |
| Serious golden items | 7 of 7 | 7 of 7 |
| Golden non-problems flagged | 5 / 5 / 5 | 5 / 6 / 5 |
| Reviewer findings | 12 / 13 / 12 | 29 / 32 / 28 |
| Verdicts on the 39 candidates | - | 28 / 28 / 27 confirmed, 11 / 11 / 12 rejected, none open |
| Fix-first entries shared between two runs | 9, 9, 8 of 10 | 10, 8, 8 of 10 |
| Findings beyond the metrics (`agent-discovered`) | - | 0 / 0 / 0 |
| Rejected writes | 0 / 0 / 0 | 5 / 1 / 7 |

What the numbers support:

- **Fewer calls, less reading, more findings, same cost.** Tool calls fall by 42% (174 to 101 on average), files read by 43%, tokens by 14%; reviewers record 2.4 times as many findings. Cost per run is about the same ($0.089 against $0.085), and a run takes 26 s longer because the reviewers write twice as much.
- **Verdicts are stable.** 33 of the 39 candidates got the same verdict in all three runs (24 always confirmed, 9 always rejected).
- **A verdict measures a signal.** Fat controller: 10 of 10 confirmed in every run. Boundary erosion: 9 of 9. Architectural hotspot: 16 of 23. God class: 18 or 19 of 30; the reviewers rejected the others as one cohesive responsibility.

What they do not support:

- **The recall gain is optimistic.** The signals were designed after reading the golden set, and the default of 6 candidates per unit was chosen on these modules (16 of 19 golden items have a cited file among the candidates before any model call). Matching is by location (same file, lines within 10) for both interfaces. Of the three items the dossier gained, two findings describe the golden problem (quiz-G02, lecture-G03) and one only cites the same lines for another reason (lecture-G06). The reviewer prompt asks for comments in which the authors admit a workaround; quiz-G02 sits on such a comment and the study had seen it, so count that item as helped by hindsight.
- **No finding was beyond the metrics in the strict sense.** A finding counts as `agent-discovered` only when no cited file reaches the threshold of any signal and it does not land on a recorded rule violation. The exploration rounds read 18, 15 and 15 such files and recorded nothing there. Reviewers recorded 4 findings outside their candidates, all in files a signal names below the dossier's cut (scores 0.45 to 1.00): a controller that owns batch eligibility and lifecycle (`QuizExerciseBatchResource.java:102-119`, `157-182`), an entity that converts a third-party result type (`PlagiarismResult.java:150-169`), a JSON-column type without the unknown-property tolerance the registry's manual rule asks for (`SubmittedAnswerSelection.java:23`), and a repeat of a god-class verdict from another unit. The first three were checked against the code for this note. In these modules 272 of the 435 files are below every threshold, and only 19 of those have 60 lines or more, so there is little unflagged code to find problems in.
- **What the reviewer adds is inside the candidates**: which lines, what is wrong, which rule, what to change. That is what the signals cannot say, and it is where the recall of reviewer findings doubled.
- **Agreeing too easily is not ruled out.** Two signals were confirmed every time. Nobody has checked the confirmed verdicts for false positives.
- The 13 rejected writes of the dossier runs were mostly import targets given by class name; arch-agent resolves those since, after the runs.

## Limits

- One repository, three modules, 19 golden problems written and checked by models. Every number against the golden set has a wide interval.
- Server part only; the client has no golden items and no rule registry.
- Layer roles, module pairs and the fat-controller signal need declared modules with layers. Nothing here was checked on a repository without them.
- Unstable dependency and test coupling could not be validated: the golden set has no item of either type.

## Reproduction

```sh
ARTEMIS=/path/to/artemis            # d8fc451956, see REFERENCE.md
LINT=/path/to/lint/findings.json    # lint aggregator result for that commit
cd apps/depgraph && npm ci && npm run depgraph -- "$ARTEMIS" --findings "$LINT" --out out/artemis
cd ../arch-agent && npm ci          # the runs below need the CHECK24 key through cylinder, see the arch-agent README
npm run arch-agent -- analyze --graph ../depgraph/out/artemis --lint "$LINT" --modules quiz,lecture,plagiarism --no-review          # dossiers only, no model
npm run arch-agent -- analyze --graph ../depgraph/out/artemis --lint "$LINT" --modules quiz,lecture,plagiarism --concurrency 4
npm run arch-agent -- analyze --graph ../depgraph/out/artemis --lint "$LINT" --modules quiz,lecture,plagiarism --concurrency 4 --interface tools
npm run arch-agent -- eval --run out/artemis/<run 1> --run out/artemis/<run 2>
npm run depgraph -- "$ARTEMIS" --findings "$LINT" --agent-findings ../arch-agent/out/artemis/<run>/findings.json --out out/artemis   # from apps/depgraph
```

The eight model runs of the study (two pilots, six A/B runs) cost $0.70 in total.

# Golden sets

Hand-checked architecture problems of a few modules per repository, used to evaluate [arch-agent](../../apps/arch-agent/README.md) runs (`npm run arch-agent -- eval`).
A golden set is not exhaustive: it says which real problems a run should find (recall) and which look-alikes it must not report (`non_problems`), not everything that is wrong in a module.

| Repository | Modules | Items | Non-problems |
| --- | --- | ---: | ---: |
| [artemis](artemis/) at `d8fc4519` | quiz, lecture, plagiarism | 19 | 14 |

## How the Artemis sets were made (2026-11-28)

1. One Claude Sonnet agent per module read the module's production code and Artemis's ArchUnit architecture tests (including their `getIgnoredClasses()` exemptions) and wrote 6 to 12 problems with exact locations, plus up to 5 things that look like violations but are allowed. It did not see any arch-agent output.
2. A second Sonnet agent checked every item against the code and the tests and kept, fixed or dropped it (`review` on each item, `dropped` per file): 26 items became 19, 15 non-problems 14.
3. `checkGolden` (apps/arch-agent/src/goldens.ts) checks every location against the checkout: the file exists, the lines are in range and the snippet is on those lines.

The items are a model's judgement checked by a second model, not an expert's: spot-check them before treating a score as truth.

## Format

```yaml
module: quiz
repo: artemis
commit: d8fc4519
items:
  - id: quiz-G01
    kind: forbidden_dependency | cycle | misplaced_responsibility | god_class | leaky_boundary | other
    summary: one sentence
    rule: the rule broken
    rule_source: "artemis:<TestFile.java>:<line>" or "general:<principle>"
    locations:
      - path: src/main/java/...      # repository-relative
        lines: [start, end]
        snippet: the key line(s), verbatim
    rationale: why it is a problem here
    fix: one sentence
    confidence: high | medium
    review: { verdict: keep | fix, reason: what the second agent checked }
non_problems:
  - summary: looks like a violation but is allowed
    path: src/main/java/...
    allowed_by: "<TestFile.java>:<line> or reasoning"
dropped:                               # items the review removed, with the reason
  - { id: quiz-G10, reason: ... }
```

A run finds an item when one of its findings cites one of the item's locations (same file, lines within 10 of the cited range).

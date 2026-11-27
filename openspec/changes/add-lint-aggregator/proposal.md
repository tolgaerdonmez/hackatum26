# Proposal

## Why

The CHECK24 challenge asks for judgments built on deterministic facts, and the cheapest broad source of such facts is the output of existing linters and metric tools.
Each tool has its own invocation, configuration and output format, so today there is no way to see their results for one repository together or to feed them to later pipeline stages (issue #2).

## What Changes

- Add a Python command-line tool, the lint aggregator, under `apps/lint-aggregator/`.
- It runs a set of static-analysis backends against a repository checkout: ESLint (TypeScript/JavaScript), PMD (Java), Checkstyle (Java) and lizard (complexity, multi-language).
- It normalises every result into one findings schema and writes a single deterministic result file.
- It ranks modules and files from that file and renders a Markdown summary and a self-contained HTML report that show all backends together.
- Each backend can run with our uniform baseline ruleset (comparable across repositories) and, where the target ships its own configuration, with the repository's ruleset.

## Capabilities

### New Capabilities

- `lint-aggregation`: running static-analysis backends on a repository, normalising and storing their findings and metrics, and presenting them together.

### Modified Capabilities

None.

## Impact

- New code in `apps/lint-aggregator/` (first component under `apps/`).
- External tools are downloaded at pinned versions into a per-user cache on first use: ESLint (npm), PMD and Checkstyle (GitHub releases), lizard (PyPI). They need Node.js, Java and Python on the machine.
- `.gitignore` gains the tool's output directory.
- No LLM use, no change to existing docs structure beyond linking the new component.

# AGENTS.md

Instructions for every AI agent working in this repository (Claude Code, Codex, Cursor, Copilot, Gemini CLI and others).
`CLAUDE.md` only imports this file; keep all agent instructions here.

## Project

This is a HackaTUM 2026 team repository for the CHECK24 challenge: analyze and judge the code quality of three large repositories, and deliver an interactive visualization plus a quality report for each.
Read [hackathon/project/check24-challenge.md](hackathon/project/check24-challenge.md) before doing project work; it is the source of truth for the task and the judging criteria.
The repositories we analyze are listed in [REFERENCE.md](REFERENCE.md). Their local paths are in the git-ignored `.references` file of the main checkout (one directory per line); the clones live outside this repository and every worktree shares them. Before working with a reference repository, follow REFERENCE.md to set up any that are missing; never clone one inside a worktree.

## How we'll be judged

From [hackathon/project/check24-challenge.md](hackathon/project/check24-challenge.md):

- **Actionability:** Your report opens with the most important findings to fix first, not a list of 500 warnings.
- **Traceability:** Click any finding and land on the part of the graph and the lines of code behind it.
- **Understandability:** Someone new to the codebase sees its main modules and how they connect within minutes.
- **Robustness:** Run it twice on the same repo, and the top findings stay (nearly) the same.
- **Efficiency:** AI used wisely: only where a deterministic approach can't do the job.

Check every design and PR against these five criteria.

## Layout

| Path | Holds | Put new things here when |
| --- | --- | --- |
| `docs/` | Documentation and wiki; index at [docs/README.md](docs/README.md) | The content is reviewed, shared team knowledge |
| `hackathon/project/` | Challenge brief, plan, requirements | It describes what we build and by when |
| `docs/architecture/` | System design; ADRs in `decisions/` | It describes how the system works or records a decision |
| `hackathon/research/` | Research findings and source notes | It summarizes sources, tools or experiments |
| `hackathon/meetings/` | Meeting notes | It records a meeting |
| `docs/glossary.md` | Shared terms | A term needs a shared definition |
| `hackathon/presentations/` | Slide generators and design references; generated output stays ignored | It supports a reusable team presentation |
| `hackathon/notes/` | Free-form working notes | It is a draft, scratch or personal note |
| `references/` | Git-ignored and unused: reference clones live outside the repository so worktrees share them; see [REFERENCE.md](REFERENCE.md) | Never: reference checkouts are not committed |
| `apps/` | Runnable components, one folder each with its own README; currently [`apps/lint-aggregator`](apps/lint-aggregator/README.md), [`apps/depgraph`](apps/depgraph/README.md), [`apps/arch-agent`](apps/arch-agent/README.md), [`apps/arch-reference-agent`](apps/arch-reference-agent/README.md), [`apps/pipeline`](apps/pipeline/README.md), which runs the lint aggregator, depgraph and arch-agent with one command, [`apps/pipeline-replay`](apps/pipeline-replay/README.md), which traces and replays such a run, and [`apps/tnil`](apps/tnil/README.md), the `tnil` command that prints what to fix first | It is a runnable tool or service |
| `hackathon/openspec/` | OpenSpec specs (`specs/`), change proposals (`changes/`) and the project schema (`schemas/`) | A developer explicitly asked for OpenSpec for a code change (see "Spec-driven development with OpenSpec" below) |
| `.agents/skills/` | Shared agent skills | It is a reusable agent workflow |
| `.github/` | Issue and PR templates, workflows (`workflows/release.yml` releases the `tnil` package on every push to `main`) and the release packer in `release/` | It configures GitHub |

`docs/` is the team's agreed source of truth and is kept tidy and indexed; `hackathon/notes/` is a low-ceremony scratch space whose content may be incomplete or outdated.
When a note becomes shared knowledge, move its substance into `docs/`.

Reserved, not created yet:

- Shared libraries under `packages/`, each with its own README. Code changes start directly; OpenSpec is opt-in (see "Spec-driven development with OpenSpec" below).

## How we work

1. Start directly from the request. Open a GitHub issue only when someone asks for one or the work needs tracking across people (use the task template: goal, acceptance criteria, relevant files).
2. Work on a branch named `<short-slug>`, prefixed `<issue-number>-` only when an issue exists. Never push to `main`; never force-push a shared branch.
3. Make small, focused commits with imperative subject lines (`Add meeting note for 2026-11-27`).
4. Open a PR using the template (link the issue with `Closes #12` if one exists), and let a human review and merge it.
5. When you add, move, rename or delete a doc, update the section index and every link to it in the same PR.
6. Ask the human before deciding anything product- or scope-level (what to build, which repositories to analyze, tools or services, cost). Record agreed decisions as ADRs.
7. Stay inside the task's scope. Mention unrelated problems you notice in the PR (open a new issue only if one is worth tracking) instead of fixing them.

## Spec-driven development with OpenSpec

OpenSpec is opt-in. The default during the hackathon is prototyping: code work starts directly, without an OpenSpec change, to keep prototyping fast. Use OpenSpec only when a developer explicitly asks for it, or when you can clearly infer from their request that they want spec-driven work. When OpenSpec is requested, code work is planned as an OpenSpec change before code is written; specs live in `hackathon/openspec/specs/`, changes in `hackathon/openspec/changes/`.

- Run the CLI through the pinned dev dependency: `npm install`, then `npx openspec ...` from `hackathon/` (never a global install). Where the OpenSpec skills or CLI hints say `openspec ...`, run `npx openspec ...`.
- The project schema is `hackathon/openspec/schemas/spec-driven-impl-plan` (set in `hackathon/openspec/config.yaml`): proposal → specs → design → implementation-plan → tasks. `design.md` and `implementation-plan.md` are required for every change.
- Technical decisions (language, libraries, storage, interfaces) are made by the team and recorded in the change's `implementation-plan.md`, each with the options considered, the choice and the rationale. Agents propose options; they do not settle a decision the team has not agreed. Decisions that outlive one change also become an ADR.
- `tasks.md` is derived from the implementation plan, and apply stays blocked until every artifact exists.
- Check a change with `npx openspec status --change <change>` and `npx openspec validate <change> --strict`.
- The `openspec-*` skills in `.agents/skills/` are generated by OpenSpec; do not hand-edit them. After `npx openspec update`, check its output and `git status`, because it may set up other tools it detects.

## Documentation conventions

- Plain Markdown (GitHub-flavored). No Obsidian-only syntax: no `[[wikilinks]]`, embeds, callouts or plugin blocks.
- Links are relative paths including the `.md` extension, for example `[ADR 0001](../architecture/decisions/0001-parser-choice.md)`, so they work on GitHub and in Obsidian. Link to files, not to headings.
- One topic per file, starting with a single `# Title`.
- File and folder names: lowercase kebab-case, no spaces, `.md` extension.
- Dates are `YYYY-MM-DD`. Dated content starts its file name with the date: meeting notes `hackathon/meetings/YYYY-MM-DD-<slug>.md`, dated research `hackathon/research/YYYY-MM-DD-<slug>.md`.
- Decisions are ADRs in `docs/architecture/decisions/NNNN-<slug>.md`, numbered in sequence, never renumbered or deleted; a new ADR supersedes an old one.
- Every `docs/` folder has a `README.md` index listing its pages; [docs/README.md](docs/README.md) lists the sections.
- State sources for facts: link the source, or name the meeting or document and its date.
- Write in English.

## Secrets and sharing

- The repository is private. Do not make it or its contents public without the team's agreement.
- Never commit secrets, credentials, API keys, tokens or `.env` files, including the access to the challenge's LLM budget. Use environment variables or a local untracked file instead.
- Do not paste secrets or private team material into third-party services (websites, chat tools, AI services) the team has not agreed on.

## Skills

Shared skills live in `.agents/skills/<name>/SKILL.md`; `.claude/skills` is a symlink to the same folder, so Claude Code and Codex discover them automatically.
If your tool does not load skills, read the matching `SKILL.md` and follow it when the task fits.

| Skill | Use when |
| --- | --- |
| [meeting-notes](.agents/skills/meeting-notes/SKILL.md) | Writing up a meeting from notes, a transcript or a recording summary |
| [record-decision](.agents/skills/record-decision/SKILL.md) | Recording an agreed decision as an ADR |
| [manage-docs](.agents/skills/manage-docs/SKILL.md) | Adding, moving, renaming or deleting a doc |
| [presentations](.agents/skills/presentations/SKILL.md) | Creating or modifying a team deck or generating slides |
| `openspec-*` (generated: [propose](.agents/skills/openspec-propose/SKILL.md), [explore](.agents/skills/openspec-explore/SKILL.md), [apply](.agents/skills/openspec-apply-change/SKILL.md), [update](.agents/skills/openspec-update-change/SKILL.md), [sync](.agents/skills/openspec-sync-specs/SKILL.md), [archive](.agents/skills/openspec-archive-change/SKILL.md)) | Exploring, proposing, implementing, revising or archiving an OpenSpec change |

To add a skill, create `.agents/skills/<name>/SKILL.md` with `name` and `description` frontmatter (the description says exactly when to use it) and add it to this table.

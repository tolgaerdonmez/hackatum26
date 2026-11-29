# hackatum26

Team repository for HackaTUM 2026, working on the CHECK24 challenge: judging the code quality of large repositories.
We analyze three of them and deliver an interactive visualization and a quality report for each.
The [challenge brief](hackathon/project/check24-challenge.md) is the source of truth for the task and the judging criteria.
This repository holds everything for the project: documentation, team notes, and later the code.

## How we'll be judged

From the [challenge brief](hackathon/project/check24-challenge.md):

- **Actionability:** Your report opens with the most important findings to fix first, not a list of 500 warnings.
- **Traceability:** Click any finding and land on the part of the graph and the lines of code behind it.
- **Understandability:** Someone new to the codebase sees its main modules and how they connect within minutes.
- **Robustness:** Run it twice on the same repo, and the top findings stay (nearly) the same.
- **Efficiency:** AI used wisely: only where a deterministic approach can't do the job.

## Where things live

| Path | What |
| --- | --- |
| [docs/](docs/README.md) | Documentation and wiki: challenge brief, architecture, decisions, research, meetings |
| [presentations/](hackathon/presentations/README.md) | Slide generators and design references |
| [notes/](hackathon/notes/README.md) | Free-form team notes |
| [openspec/](hackathon/openspec/config.yaml) | Specs and change proposals, used for code work only when a developer asks for it |
| [AGENTS.md](AGENTS.md) | Instructions for AI coding agents and how we work |

## Getting started

1. Clone the repository, using the clone URL shown on its GitHub page.
2. Read the [challenge brief](hackathon/project/check24-challenge.md), then [docs/README.md](docs/README.md).
3. Code work starts directly while we prototype; OpenSpec is opt-in. If a developer asks for an OpenSpec change, run `npm install` to get the pinned OpenSpec CLI, then use it as `npx openspec ...`.
4. Optional: open the repository folder as an Obsidian vault. In Obsidian's settings, turn off `Use [[Wikilinks]]` and set `New link format` to `Relative path to file` so links also work on GitHub.

Using an AI agent? It should read [AGENTS.md](AGENTS.md) first; most tools do this on their own.

The repository is private. Do not share it outside the team without agreement.
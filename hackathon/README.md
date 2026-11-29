# Hackathon material

How tnil came to be: the team's material from HackaTUM 2026 and the CHECK24 challenge, kept for the record.
The product documentation is in [docs/](../docs/README.md); the [challenge brief](project/check24-challenge.md) is the source of truth for the task and the judging criteria.

| Section | Contents |
| --- | --- |
| [Project](project/README.md) | The CHECK24 challenge brief: the task, what to deliver, judging criteria and bonus challenge |
| [Research](research/README.md) | Findings on repositories, analysis methods and tools |
| [Meetings](meetings/README.md) | Notes from team meetings |
| [Notes](notes/README.md) | Free-form working notes, such as the [tnil design note](notes/tnil-cli-spec.md) |
| [Presentations](presentations/README.md) | Slide generators and design references |
| [OpenSpec](openspec/config.yaml) | Specs and change proposals, used for code work only when a developer asks for it |

## How we'll be judged

From the [challenge brief](project/check24-challenge.md):

- **Actionability:** Your report opens with the most important findings to fix first, not a list of 500 warnings.
- **Traceability:** Click any finding and land on the part of the graph and the lines of code behind it.
- **Understandability:** Someone new to the codebase sees its main modules and how they connect within minutes.
- **Robustness:** Run it twice on the same repo, and the top findings stay (nearly) the same.
- **Efficiency:** AI used wisely: only where a deterministic approach can't do the job.

## OpenSpec

Code work starts directly; OpenSpec is opt-in. If a developer asks for an OpenSpec change, run `npm install` in the repository root to get the pinned OpenSpec CLI, then use it as `npx openspec ...` from this folder (`hackathon/`), where its `openspec/` directory now lives.

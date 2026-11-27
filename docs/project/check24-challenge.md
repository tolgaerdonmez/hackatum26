# CHECK24 Challenge: Judging Code Quality of Large Repositories

Source: CHECK24 challenge slides presented at the HackaTUM 2026 kickoff (2026-11-27), transcribed from photos and a short video.
The "How we'll judge" slide was only visible in a blurry video frame, so its wording is a best-effort reconstruction.

## The task

- **3 repositories** must be analyzed and judged:
  - **1 shared repo:** [`ls1intum/Artemis`](https://github.com/ls1intum/Artemis), which every team analyzes.
  - **2 more of your choice:** each must be **2+ years old** and have **300k+ lines of code** (assets don't count).
- **Deliver:** an **interactive visualization** and a **quality report** for each repo.

## What CHECK24 provides

- **LLM budget:** 150 EUR per day per team.
- **Get access:** <https://hackatum.check24.de>

## How we'll judge

| Criterion | What it means |
|---|---|
| **Actionability** | The report opens with the most important findings to fix first, not a list of 500 warnings. |
| **Traceability** | Click any finding and land on the part of the graph and the lines of code behind it. |
| **Understandability** | Someone new to the codebase sees its main modules and how they connect within minutes. |
| **Robustness** | Run it again on the same repo and the top findings stay (nearly) the same. |
| **Efficiency** | Use the LLM wisely: only where a deterministic approach can't do the job. |

## What a good judgement looks like

**An opinion (bad):** "PaymentService is badly designed."
It gives no reasons and no evidence, so a reviewer has nothing to check.

**Facts from static analysis (4 facts):**

```text
PaymentService
→ 17 incoming dependencies
→ high coupling
→ circular dependency through OrderService
→ architecture violation detected
```

**A judgment from the LLM, built on those facts (1 judgment):**
"PaymentService has 17 incoming dependencies and a cycle through OrderService, so every change ripples.
It appears to mix payment orchestration and persistence (`payment/service.py`, lines 120-188)."

The lesson: deterministic analysis produces the evidence, and the LLM turns it into a checkable judgment that cites concrete files and lines.

## Reasonable solution (suggested pipeline)

```mermaid
flowchart LR
  R[1 Repository<br/>How much history?] --> P[2 Parse<br/>Broad or precise?]
  P --> M[3 Model<br/>Which level of detail?]
  M --> V[4 Visualize<br/>How to visualize?]
  V --> A[5 Analyze<br/>Which metrics matter?]
  A --> J[6 LLM Judge<br/>What do you send?]
  J --> E[7 Explain<br/>How do you rank?]
```

- **Stages 1-5:** deterministic engineering.
- **Stages 6-7:** the LLM on top.

## Bonus challenge: better or worse after AI?

- Compare snapshots of each repo **before and after March 2025**.
- Look at **architectural drift**, **emerging hotspots**, and **AI-generated risk**.
- **Drift isn't automatically bad.**
- **Tiebreaker:** the bonus challenge decides the winner if first and second place are tied.

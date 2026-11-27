---
name: record-decision
description: Record an agreed team decision (architecture, data model, tools, repository choice, scope or process) as a numbered ADR in docs/architecture/decisions/ and add it to the ADR index. Use when the user asks to record, document or log a decision or ADR, or to supersede an earlier one. Not for decisions that are still open; those belong in an issue.
---

# Record a decision

1. Confirm the decision is agreed and who decided it. If it is still open, suggest a GitHub issue with the decision template instead and stop.
2. Find the next number: the highest `NNNN` in `docs/architecture/decisions/` plus one, four digits, starting at `0001`.
3. Create `docs/architecture/decisions/NNNN-<slug>.md` from [the template](../../../docs/architecture/decisions/template.md), with a short kebab-case slug such as `0003-graph-library`.
4. Fill Context, Options, Decision and Consequences from what the user and the sources say. Do not invent options or reasons; ask if they are missing. Set Status to `accepted` (or `proposed` if the user says so) and Date to the decision date.
5. Add a row to the table in `docs/architecture/decisions/README.md`: `| [NNNN](NNNN-slug.md) | Title | accepted | YYYY-MM-DD |`.
6. If this decision replaces an earlier ADR, do not edit or delete the old one's content: set its Status to `superseded by NNNN` with a link to the new ADR, update its row in the index, and link back to it from the new ADR's Context.
7. If the decision came from a meeting, link the meeting note from the ADR, and the ADR from the meeting note's Decisions section.
8. Check that every relative link you added resolves.

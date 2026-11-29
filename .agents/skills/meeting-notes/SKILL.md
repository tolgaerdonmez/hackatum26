---
name: meeting-notes
description: Write up a team meeting, or a conversation with the challenge hosts or mentors, as a note in hackathon/meetings/ from raw notes, a transcript, slides or a recording summary, and index it. Use when the user asks to write, add, clean up or file meeting notes or minutes. Not for free-form personal notes, which go in notes/.
---

# Meeting notes

1. Collect the inputs: date, start and end time, meeting type (team, host, mentor), attendees, and the raw material. Ask the user for anything missing; never guess dates or attendees.
2. Create `hackathon/meetings/YYYY-MM-DD-<slug>.md` from [the template](../../../hackathon/meetings/template.md). The slug is short kebab-case, for example `team-kickoff`. If two meetings share a date and slug, add `-2`.
3. Fill the sections from the material only:
   - Notes: what was said, grouped by topic, in neutral English. Keep stated facts and requirements; mark anything you infer as an interpretation.
   - Decisions: only decisions actually made. If one is an architecture or product decision that should be recorded, offer to run the `record-decision` skill.
   - Action items: `- [ ] task (owner, due YYYY-MM-DD)`; leave owner or due date out if not stated.
   - Open questions: questions left unanswered, with who will answer them if stated.
   Delete template sections that stay empty.
4. Leave out secrets, material that the team has not agreed to store, and anything off-topic or personal.
5. Add a row to the table in `hackathon/meetings/README.md`, newest first: `| YYYY-MM-DD | [Title](YYYY-MM-DD-slug.md) |`.
6. If the meeting changed requirements or the plan, tell the user which pages in `hackathon/project/` may need an update; do not change them without asking. Never rewrite the challenge brief with team decisions.
7. Check that every relative link you added resolves.

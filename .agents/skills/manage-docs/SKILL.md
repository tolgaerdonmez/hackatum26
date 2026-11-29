---
name: manage-docs
description: Add, move, rename, split or delete a page or folder under docs/ in this repo while keeping the section indexes and all relative links valid. Use for any change to where a doc lives or which docs exist, including promoting a note from hackathon/notes/ into docs/. For meeting notes use meeting-notes; for decisions use record-decision.
---

# Add or move a doc

## Add a doc

1. Pick the section by content (see the layout table in `AGENTS.md`). If none fits, ask the user before creating a new section.
2. Name the file in lowercase kebab-case with a `.md` extension; prefix dated content with `YYYY-MM-DD-`. Start it with one `# Title`.
3. Add it to the section's `README.md` index with a one-line description. A new section also gets its own `README.md` and a row in `docs/README.md`.

## Move, rename or delete a doc

1. Move or rename with `git mv` so history is kept.
2. Find every link to the old path across the repository, for example `grep -rn "old-name.md" --include=*.md .`, and fix each one. Links are relative, so also fix the links inside the moved file itself.
3. Update the old and new section indexes.
4. Before deleting a doc, check nothing still links to it and confirm with the user. Never delete ADRs or meeting notes.

## Check

Every relative link in changed files must resolve to an existing file. Use relative paths with the `.md` extension, no `[[wikilinks]]`, and no links to headings.

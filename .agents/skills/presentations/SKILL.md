---
name: presentations
description: Create or modify a team presentation with an AI agent, including generating PowerPoint slides, updating a shared online deck and checking the result. Use whenever the task involves a team deck, slides, demo or pitch presentation, or a .pptx file.
---

# Team presentations

Build slides with code when that makes the work reproducible, but edit a shared deck conservatively: teammates also edit it by hand. Once a deck is shared online, **the live file is the source of truth**, not a generator or an uploaded `.pptx`.

## 1. Read before changing

1. Identify the deck and the requested slide or text change. Check [presentations](../../../hackathon/presentations/README.md) for existing generators and deck links.
2. Read the live slides first. A generator can be stale after manual edits.
3. Preserve unrelated slides, manual edits, speaker notes and the existing sharing link.
4. Do not paste secrets or private team material into a third-party design or AI service the team has not agreed on.

## 2. Generate slides

Keep each deck in its own folder under `hackathon/presentations/`, with the generator, a short design reference (canvas, fonts, colours, layout rules) and a `README.md` saying how to run it. With **python-pptx**, run from that folder:

```bash
uv run --with python-pptx python -I build_deck.py out/deck.pptx
```

The `out/` directory is ignored by git. Do not commit generated `.pptx` or PDF files unless the team asks for a fixed snapshot.

When adding one slide to an existing deck, generate a one-slide `.pptx` and reuse the generator's helpers and design values, instead of rebuilding and replacing the whole deck.

## 3. Update a shared deck

Do not upload a replacement for an already shared deck, because that creates another link. Import the new slides into it (in Google Slides: **File > Import slides**, with **Keep original theme** checked), and delete a replaced slide only after confirming the import is correct. Make small text edits directly in the live deck.

## 4. Verify

Export the deck as PDF from the tool the team presents with, and inspect every changed slide and its neighbours for overflow, wrapping, font substitution, cropping, alignment and page numbers.

## 5. Repository updates

When deck structure, design, generator usage or the live link changes, update the deck folder's `README.md` and [presentations](../../../hackathon/presentations/README.md) in the same change.

---
description: "Review, validate, improve or finish an existing game made outside Game Forge (by hand or by another AI) with the studio agents. Optional argument: validate, improve or finish, plus any wishes."
argument-hint: "[validate|improve|finish] [wishes]"
---

Review the game in this folder with the Game Forge studio. Follow the `game-review` skill exactly: you are the producer, the specialist agents review and fix their areas, and nothing is called done without evidence (screenshots, tests, audit).

User wishes (may be empty): $ARGUMENTS

Before anything else:
1. Call `studio_status`. If it already shows the review pipeline (review_mode), resume from the phase it names.
2. Otherwise call `project_adopt` with the mode from the wishes: "validar"/"validate"/"revisar" → validate (default), "mejorar"/"improve"/"pulir" → improve, "terminar"/"finish"/"acabar" → finish. Read docs/00_inventory.md and tell the user at once about any engine version warning or uncommitted changes.
3. Call `brief_get`. If there is no brief, interview the owner (section 0 of the `game-review` skill), save it with `brief_save`, then start the baseline. If the wishes already answer some questions, do not ask those again.

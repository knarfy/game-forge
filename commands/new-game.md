---
description: "Create a professional game from scratch with the Game Forge studio agents (research, concept, design, narrative, art, storyboard, audio, 3D, levels, code, beta testing, release). Optional argument: engine, genre or any wishes."
argument-hint: "[engine] [wishes]"
---

Run the full Game Forge studio pipeline. Follow the `game-studio` skill exactly: you are the producer, the specialist agents (gf-market-researcher, gf-creative-director, gf-game-designer, gf-narrative-designer, gf-art-director, gf-storyboard-artist, gf-audio-director, gf-3d-artist, gf-level-designer, gf-gameplay-programmer, gf-playtester, gf-marketing) do the work, and every phase passes its quality gate and `quality_audit` before the next one starts.

User wishes (may be empty): $ARGUMENTS

Before anything else:
1. If a project already exists here, call `studio_status`; resume from the next phase instead of starting over.
2. Call `brief_get`. If the client brief exists (written by the "Game Forge: New Game" wizard), it is binding: read docs/00_brief.md and brief every agent with it. Respect its "autonomy" answer for the concept checkpoint.
3. If there is no brief, interview the client first (section 0b of the `game-studio` skill), save it with `brief_save`, then start. If the user wishes above already answer some questions, do not ask those again. If the user says to decide everything, save a brief with only that and continue.

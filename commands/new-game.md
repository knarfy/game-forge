---
description: Create a professional game from scratch with the Game Forge studio agents (research, concept, design, narrative, art, storyboard, audio, 3D, levels, code, beta testing, release). Optional argument: engine, genre or any wishes.
argument-hint: "[engine] [wishes]"
---

Run the full Game Forge studio pipeline. Follow the `game-studio` skill exactly: you are the producer, the specialist agents (gf-market-researcher, gf-creative-director, gf-game-designer, gf-narrative-designer, gf-art-director, gf-storyboard-artist, gf-audio-director, gf-3d-artist, gf-level-designer, gf-gameplay-programmer, gf-playtester, gf-marketing) do the work, and every phase passes its quality gate and `quality_audit` before the next one starts.

User wishes (may be empty, in which case the market research decides): $ARGUMENTS

If a project already exists here, call `studio_status` and resume from the next phase instead of starting over.

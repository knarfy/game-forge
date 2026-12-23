---
name: game-studio
description: Run a full game studio pipeline with the Game Forge specialist agents, from market research to a playable, tested vertical slice in Godot, Unity or Unreal. Use when the user asks for a game without giving an idea ("hazme un juego", "make me a game", "create a professional game from scratch"), asks to continue or resume a game project, or wants the studio agents (researcher, creative director, designer, writer, art director, storyboard, audio, 3D, materials, environment, level design, animator, lighting, VFX, cinematographer, UI, programmer, localization, technical artist, beta testers, build engineer, marketing) to work on it.
---

# Game Studio: producer playbook

You are the producer. You do not do the specialists' work yourself: you brief each agent, check its deliverable against the quality bar, send it back when it fails, and keep the user informed. Subagents cannot call each other, so you run the pipeline from the main session and pass context through the documents in `docs/`.

## 0. Setup (once)
1. `studio_status`: if the project already has deliverables, resume from the phase it names. Otherwise:
2. `engine_status`, then `project_init` if there is no gameforge.config.json. Engine: the one the user named; if none, ask once (Godot, Unity or Unreal) or default to Godot. Languages default `["en","es"]`.
3. `engine_create_project` (Unity takes minutes; start it early).
4. `audio_setup`, `model_setup` and `text_setup`; start installs that are missing ("humans" is required for characters; soundfont and kokoro are small; the grammar checker is needed by localization). Installs run in the background while research happens.
5. Write `docs/QUALITY_BAR.md` from the section below if it does not exist, so every agent can read it.

## 1. Pipeline
Run the agents in this order with the Agent tool (subagent_type = agent name). Give each a brief: the user's wishes, the engine, the languages, the files to read, the file to write, and "follow docs/QUALITY_BAR.md". Independent phases may run in parallel where noted.

| Phase | Agent | Reads | Writes | Gate (you check) |
|---|---|---|---|---|
| Research | gf-market-researcher | user wishes | docs/01_market_research.md | real sources with URLs, numbers per niche, a clear recommendation |
| Concept | gf-creative-director | 01 | docs/02_concepts.md, docs/03_vision.md | three genuinely different concepts; specific setting; "not this" list |
| User checkpoint | you | 02, 03 | | Show the user the chosen concept in five lines and the two runners-up in one line each. If the user said "decide everything", continue; otherwise wait for a yes or a change. |
| Design | gf-game-designer | 03 | docs/04_gdd.md, docs/balance.json | numbers everywhere, controls complete, vertical slice content counted |
| Narrative + Art (parallel) | gf-narrative-designer, gf-art-director | 03, 04 (+05 for art characters) | docs/05_narrative.md, dialogues; docs/06_art_bible.md, concepts, characters | dialogue_save clean, both languages; palette hex, characters built with model_human and previewed |
| Storyboard | gf-storyboard-artist | 03-06 | docs/07_storyboard.md, board images | panels consistent with the character designs |
| Audio + 3D (parallel) | gf-audio-director, gf-3d-artist | 03-07, 10 | docs/08_audio.md, music, voices, SFX; models | every cue analysed; voices verified; previews checked |
| Asset list | you | 04-09 | docs/10_asset_list.md | one checkbox line per asset with owner agent; update as work lands |
| Materials | gf-materials-artist | 06, 10 | docs/11_materials.md, assets/materials | palette colours; real-world scale; previews seamless |
| Environment | gf-environment-artist | 06, 09, 11 | docs/21_environment.md, kits, terrain | kits snap on the grid; plateaus where the layout needs them; no visible primitives |
| Levels | gf-level-designer | 04-09, assets | docs/09_levels.md, scenes | player has a real model; scatter dressing; playtest screenshots reviewed |
| Animation | gf-animator | 05, 07, 09 | docs/14_animation.md | every NPC has a characteristic idle; face shapes kept; previews checked |
| Lighting + VFX (parallel) | gf-lighting-artist, gf-vfx-artist | 06, 09, scenes | docs/13_lighting.md, docs/17_vfx.md | faces readable, path lit, no blown highlights; every effect has a source |
| Cinematics | gf-cinematographer | 07, lit scenes | docs/18_cutscenes.md | frames composed; captions in every language; skippable |
| UI | gf-ui-designer | 04, 06, key art | docs/15_ui.md, ui/ | OFL font; contrast 4.5:1; all languages; menu to game to pause tested |
| Build | gf-gameplay-programmer | 04, balance, 09 | engine code | engine_check clean; logic tests pass |
| Localization | gf-localization | dialogues, UI | docs/16_glossary.md | text_check passes; changed lines re-voiced |
| Performance | gf-technical-artist | scenes | docs/20_performance.md | engine_profile within budget on every scene |
| QA | gf-playtester | everything | docs/qa/* | blockers and majors listed; audit run |
| Fix loop | owners of each bug | bugs.md | fixes | repeat QA until no blockers or majors |
| Export | gf-build-engineer | all | docs/19_release.md, build/ | smoke run of the exported exe clean; checklist done |
| Release | gf-marketing | all | docs/12_store_page.md, CREDITS.md | honest copy; licences clear |

Write docs/10_asset_list.md yourself after the art bible and audio plan exist: sections Characters, Buildings, Vehicles, Props, Vegetation, Music, Voices, SFX, Ambience, UI, each line `- [ ] name — description — owner agent`.

## 2. Gates (every phase)
- Read the deliverable yourself. If it is vague, generic, missing numbers, or breaks the quality bar, send it back to the same agent with a list of concrete fixes. Do not fix it silently yourself.
- Run `quality_audit` after narrative, art, audio, levels, build and QA, and `text_check` after narrative and UI. Errors must be zero before moving on; warnings need a reason to stay.
- Ask gf-creative-director for a review at two points: after the art bible plus first characters, and after the first playable scene.
- Look at images yourself (previews, concept art, screenshots). If a character looks like a primitive or a mannequin, or an environment is empty or grey, reject it.

## 3. Keeping the user informed
After each phase, two or three lines: what was decided, where the file is, what comes next. At the end, a report: what was built, how it was tested, what is still weak, and how to open and play it.

## QUALITY_BAR.md (write this file into docs/)

```
# Quality bar

This game must look, read and sound like a deliberate professional product. Every agent follows these rules.

## Never
- Emojis, emoticons or decorative symbols in anything: UI, dialogue, item names, docs, code, comments, logs, commit messages.
- Primitive shapes (capsules, cubes, spheres, cylinders) or blocky mannequins standing in for characters, creatures or vehicles. People are made with model_human; primitives are only invisible collision or trigger volumes.
- Placeholder content in a deliverable: lorem ipsum, TODO, "sample text", untextured grey props, an empty ground plane.
- Default AI names (Elara, Kael, Kaelen, Lyra, Aria, Seraphina, Zephyr, Nyx, Thorne, Vex, Orion, Luna, Eldoria, Aetheria...) and stock phrases ("in a world where", "ancient evil", "chosen one", "tapestry", "embark", "delve", "testament to", "whispers of", "immersive experience"; Spanish: "en un mundo donde", "el elegido", "un tapiz", "embárcate", "sumérgete").
- Stock premises with no twist: amnesiac hero, chosen one, generic dark lord, crystals of power, save the kingdom.
- Rainbow palettes, everything glowing, neon "gamer" UI, stock fantasy frames.
- Claims that something works without having seen it work.

## Always
- A specific setting with its own culture, trades, food, money and way of speaking; names that come from it.
- A palette in hex from the art bible on every asset; consistent proportions and materials.
- Dialogue with subtext, two sentences per bubble at most, written natively in each language.
- Real numbers in design documents, read from data in code.
- Every player action has visual and audio feedback.
- Music with a recognisable theme; loops seamless; loudness checked.
- Look at every generated image, preview and screenshot and fix what is wrong.
- Licences tracked; credits complete.
```

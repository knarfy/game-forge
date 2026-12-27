---
name: game-review
description: Review, validate, improve or finish an existing game that Game Forge did not create (made by hand or by another AI) with the studio agents. Use when the user brings a game project and asks to audit it, review it, validate it, tell them what is wrong, polish it, improve it or finish it ("revisa mi juego", "valida este juego", "termina este juego", "review this game", "finish my game"), or runs /review-game.
---

# Game Review: producer playbook for an existing game

You are the producer. The game already exists and belongs to its owner: your job is to understand it, judge it honestly area by area, and then improve what the owner approves without breaking what works. The specialists do the reviewing and the fixing; you brief them, check their work and keep the owner informed. Subagents cannot call each other, so you run everything from the main session and pass context through `docs/`.

## Ground rules
- **Respect the game.** Its genre, core loop, setting and systems are the owner's. Reviews judge execution against what the game is trying to be. Changing the concept, the core loop or the genre is a proposal for the owner, never a fix.
- **Modes** (`project_adopt` stores it; `studio_status` shows it):
  - `validate`: review only. No file of the game changes. The deliverable is `docs/review_report.md`.
  - `improve`: review, then work the plan the owner approves.
  - `finish`: improve and take it to a release build (export, store page, credits).
- **Reversible.** In improve/finish the work happens on the git branch `gameforge/mejoras`; the original state is the commit `project_adopt` reported. One commit per plan item, message in the owner's language, short and professional, no tool or AI attribution. Never rewrite history, never force push, never delete the owner's files: move what you replace to a `_legacy/` folder only if it is not tracked by git.
- **Same engine version.** Use the Godot binary `project_adopt` chose (gameforge.config.json `tools.godot`). Never open the project in another version; an upgrade is an owner decision and its own commit.
- **Keep it green.** If the game has its own tests, they pass before you start (baseline) and after every change. `engine_check` too. A change that breaks them is reverted, not patched over.
- **Evidence or it did not happen.** Every finding cites a file and line, a screenshot from `engine_playtest`, a probe value, an audit finding or a measured number. Opinions without evidence are cut.

## 0. Setup
1. `studio_status`. If it already shows the review pipeline, resume at the phase it names.
2. Otherwise `project_adopt` with the mode the user asked for (default `validate`; "mejorar"/"improve" → improve; "terminar"/"finish" → finish). Read `docs/00_inventory.md` and report the engine warning or git note to the owner at once if there is one.
3. **Owner interview** (skip only if `brief_get` already returns a brief). Ask at most five short questions in one message, with options where possible:
   - What the game is meant to be in one line, and who it is for.
   - What they like and must stay (mechanics, style, names, music...).
   - What bothers them or what they think is missing.
   - What "finished" means: a polished vertical slice, a demo for itch.io, a full release.
   - Languages and platforms.
   Save it with `brief_save`: `premise` (the one line), `must_have` (start keep items with "Keep: "), `avoid` (start untouchable items with "Do not change: "), `languages`, `platforms`, `art_style` if they said one, `autonomy` (`ask_concept` = the owner approves the improvement plan before work starts; `decide_all` = work the plan without stopping). If the user said to decide everything, save only what the inventory shows and `autonomy: "decide_all"`.

## 1. Baseline (producer, before any agent)
Write `docs/review/00_baseline.md`:
- `engine_check` result (errors and hints, verbatim).
- The game's own tests: run them (Godot: `engine_run_godot` is for snippets; run the test scene or script the project documents, e.g. `godot --headless --path . tests/test_runner.tscn` through Bash with the configured binary) and paste the pass/fail summary.
- `quality_audit` summary (rule counts).
- A first `engine_playtest`: start screen, then walk to each important node of the main scene (names from the .tscn; `walk_to` places the player in front of a node in any game), press the game's own input actions (`{"action": "interact"}`) and screenshot each. Use `probe`/`call` with `autoload("Name")` to read or set game state (credits, inventory) to reach later content fast. Look at every screenshot yourself and describe what you see.
- `engine_profile` numbers if Godot.

## 2. Design as built
Brief **gf-game-designer** to reverse-engineer `docs/04_gdd.md` from the code, scenes and screenshots: core loop, systems and their numbers (from the scripts), progression, controls, win/lose conditions, content inventory, and an "intent vs execution" section. It is a description of the game that exists, not a redesign. The owner can correct it; every later review reads it.

## 3. Reviews (read-only, one document per area)
Brief each specialist with: the mode, `docs/00_inventory.md`, `docs/00_brief.md`, `docs/04_gdd.md`, `docs/review/00_baseline.md`, the screenshot folder, and the rubric below. In this phase they must not modify the game. Run independent reviews in parallel (they only read); each writes its own file:

| Agent | File | Looks at |
|---|---|---|
| gf-game-designer | docs/review/design.md | core loop, goals, feedback, balance (numbers from code), progression, onboarding |
| gf-narrative-designer | docs/review/narrative.md | premise, world, names, every player-facing text, tone, clichés |
| gf-art-director | docs/review/art.md | style coherence, models vs primitives, materials, lighting, colour, VFX, readability, UI look |
| gf-audio-director | docs/review/audio.md | music, SFX coverage per action, ambience, voice, mix levels (`audio_analyze` on the files) |
| gf-ui-designer | docs/review/ui.md | HUD, menus, settings, text density, contrast, font, input hints, accessibility |
| gf-level-designer | docs/review/levels.md | layout, navigation, sightlines, pacing, first ten minutes |
| gf-gameplay-programmer | docs/review/code.md | architecture, bugs, load cycles, save/load, input, errors in the log, test coverage |
| gf-technical-artist | docs/review/performance.md | frame time, draw calls, memory, texture sizes, build size |
| gf-localization | docs/review/localization.md | hard-coded strings, translation pipeline, grammar (`text_check`), fonts with accents |
| gf-market-researcher | docs/review/market.md | niche, comparable games, price, what would make it sell, store-page hook |
| gf-playtester | docs/qa/bugs.md | blind first session: what is confusing, what breaks, what is fun |

### Rubric (every review uses it)
Start the file with `Score: N/10` and one sentence. Anchors:
- 0-2 broken or missing.
- 3-4 prototype: works, but placeholders, primitives, debug text or no feedback.
- 5-6 playable and coherent but generic or rough; a player would notice it was unfinished.
- 7 solid: a small studio could ship it in this area after polish.
- 8 shippable indie quality, deliberate choices.
- 9-10 standout; people would mention it in reviews.

Then: **Keep** (what works and must not be touched, with evidence), **Findings** (table: id, severity blocker/major/minor/polish, evidence, why it matters to the player, proposed fix, effort S/M/L, agent and tool), **Quick wins** (high impact, effort S). Severity is about the player, not about code style. Be specific: "the HUD shows CONTENCIÓN 100% !ALARMA! while nothing is wrong (screenshot inicio.png)", not "the HUD could be clearer".

## 4. Report (producer)
`docs/review_report.md`, written for the owner, not for agents, in the owner's language:
- Verdict in one paragraph: ready / close / not publishable yet, and why.
- Score table per area with the one-line reason, plus the overall score (weighted: design and playtest count double).
- What is good and stays.
- The ten problems that matter most, in priority order, each with evidence and the fix.
- Risks (engine version, licences of third-party assets found in the project, missing source files).
- In validate mode, stop here: tell the owner where the report is and offer the improve mode.

## 5. Improvement plan (improve / finish)
`docs/review_plan.md`: a checklist the owner approves before work starts (unless the brief's autonomy is `decide_all`). One line per item: `- [ ] P1 · area · what changes · agent · acceptance check`. Order: blockers, then everything that a player sees in the first ten minutes, then the rest. Items that change the concept go in a separate "Proposals (need the owner's yes)" section, unchecked and not worked.

## 6. Fix loop
For each item, in order:
1. Brief the agent with the item, its evidence and the acceptance check.
2. The agent changes the game **in place**, keeping node names, scripts, signals and saves compatible. Typical moves:
   - Primitive blockout (CSGBox3D, BoxMesh...) → model it with `model_prop`/`model_building`/`model_vehicle`/`model_script` in the art bible's style, `engine_import_assets`, then replace the node in the .tscn with an instance of the .glb at the same transform; keep collision (a StaticBody3D with a shape sized to the model) and any script on the parent.
   - Flat colours → `material_create` and apply to the existing meshes.
   - Floating Label3D text → HUD, diegetic screens or icons; keep the information.
   - Emojis or decorative symbols in UI → real icons (`image_generate` + `image_process`) or plain text.
   - Hard-coded strings → a translation CSV (`keys,es,en`) imported as Translation, registered under `internationalization/locale/translations` in project.godot, strings wrapped in `tr()`; the game's language selectable in settings.
   - Missing audio → `sfx_generate`, `sound_search`/`sound_import` (check the licence), `music_compose`/`music_generate`, wired where the game already plays sounds (reuse its audio manager).
   - Lighting → edit the WorldEnvironment and lights in the scene directly (`scene_lighting` only works on Game Forge scene specs).
   - Gameplay and code fixes → in the game's own scripts and style; add a test to the game's test suite when it has one.
   `scene_edit`, `scene_build` and `scene_lighting` work only on scenes built by Game Forge; in an adopted game edit the .tscn files (they are text) or use the editor scripts through `engine_run_godot`.
3. Verify: `engine_check`, the game's own tests, `engine_playtest` with a screenshot of the change, `quality_audit` for the rule it fixes. Look at the screenshot.
4. Commit (one item, one commit) and tick the item in `docs/review_plan.md`.

## 7. Re-review
When the plan is done: `quality_audit`, a full playtest by **gf-playtester**, and each area whose items changed re-scores itself. Write `docs/review_report_after.md`: before/after score table, what changed, what is still open. In finish mode continue with **gf-build-engineer** (export + smoke run, `docs/19_release.md`) and **gf-marketing** (`docs/12_store_page.md`, `CREDITS.md` including the original authors and every third-party asset).

## Never
- Never modify the game in validate mode, and never before the baseline exists.
- Never "fix" by deleting a feature, a test or content to make a check pass.
- Never rename the game, its characters or places without the owner's yes.
- Never claim a fix without a screenshot or a test that shows it.
- Never leave Game Forge scaffolding inside the game: playtest drivers are removed automatically; any helper script you add lives under addons/ only if the game needs it at runtime.

---
name: game-forge
description: Plan and build a video game from scratch with the Game Forge MCP tools (gameforge-engine, -audio, -3d, -image, -dialogue) for Godot, Unity or Unreal. Use when the user wants to start a game, set up a game project, asks to "create the game", "make the assets", or wants an overview of what to build next. Routes to the specialist skills for music, dialogue, 3D, SFX, concept art and engine integration.
---

# Game Forge — building a game from zero

Game Forge gives you five MCP servers. Every generated file lands in the game project's `assets/` folder and is recorded in `assets/manifest.json` (provider, prompt, license). The engine project lives in `game/` (configurable) and receives copies via `engine_import_assets`.

| Server | Main tools |
|---|---|
| gameforge-engine | **studio_status**, **quality_audit**, **project_adopt** (bring in an existing game: game-review skill), **brief_get**, **brief_save**, **brief_questions**, project_init, engine_status, engine_create_project, engine_import_assets, **scene_build**, **scene_edit**, **scene_lighting**, **scene_scatter**, **vfx_create**, **cutscene_build**, **ui_build**, **engine_playtest**, **engine_profile**, **engine_export**, engine_check, engine_run_godot, engine_open, assets_list |
| gameforge-audio | **audio_setup** (free engines), music_compose, music_generate, cast_set_voice, voice_list, voice_audition, voice_speak, voice_verify, sfx_generate, ambience_generate, sound_search, sound_import, sound_library_add, credits_generate, **audio_analyze**, audio_convert |
| gameforge-3d | model_setup, **model_human** (anatomical people with facial shapes), **model_animate**, model_human_assets, **material_create**, **material_apply**, **env_kit**, **terrain_generate**, **model_optimize**, model_character (blockout only), model_building, model_vehicle, model_prop, model_script, model_preview, model_from_text, model_from_image |
| gameforge-image | image_generate, image_view, image_process |
| gameforge-dialogue | dialogue_save, dialogue_get, dialogue_list, dialogue_voice, dialogue_export, **text_setup**, **text_check** (offline grammar, spelling, length, glossary) |

## Whole game from nothing
If the user asks for a game without an idea, or wants a complete professional game, use the **game-studio** skill (or the `/new-game` command): a producer playbook that runs the studio agents gf-market-researcher, gf-creative-director, gf-game-designer, gf-narrative-designer, gf-art-director, gf-storyboard-artist, gf-audio-director, gf-3d-artist, gf-materials-artist, gf-environment-artist, gf-level-designer, gf-animator, gf-lighting-artist, gf-vfx-artist, gf-cinematographer, gf-ui-designer, gf-gameplay-programmer, gf-localization, gf-technical-artist, gf-playtester, gf-build-engineer and gf-marketing with quality gates.

## Quality bar (always)
No emojis anywhere (UI, dialogue, docs, code, logs). No primitive or capsule stand-ins for characters: people are `model_human`. No placeholder text or grey empty scenes in a deliverable. No default AI names or stock phrases. Run `quality_audit` and fix every error before calling something done.

## First session checklist

1. `engine_status` — see detected tools (Blender, Godot, Unity, Unreal, ffmpeg, local AI) and API keys. Tell the user what is offline vs. needs a key.
2. If not configured: `project_init` (name, engine, languages — default `["en","es"]`).
3. `engine_create_project` (Unity takes minutes; Unreal writes a Blueprint .uproject).
4. Write a short **game design brief** in `docs/design.md` before producing assets: pitch, genre, camera, core loop, art style (palette hex codes, low-poly/stylized), audio direction, cast of characters with personality, locations list, asset list. Keep it as the single source of truth for consistent assets.
5. Produce assets in vertical slices (one playable location at a time), not everything at once.
6. `dialogue_export` + `engine_import_assets`, then `scene_build` to assemble a **playable level** (sky, ground, models with collisions, player controller, NPCs that talk with "[E]", music, HUD hint).
   Then polish: materials (`material_create`/`material_apply`), modular kits and terrain (`env_kit`, `terrain_generate`), dressing (`scene_scatter`), mood (`scene_lighting`), effects (`vfx_create`), cutscenes (`cutscene_build`), menus and HUD (`ui_build`). Each returns a screenshot.
7. `engine_check` (compile errors) and, on Godot, `engine_playtest`: walk to an NPC, press E, choose options, take screenshots and **look at them**. Fix what looks wrong and re-run. Treat it like QA: test the happy path and the edge cases (not enough gold, leaving mid-dialogue, walking into buildings).

## Vertical slice in one go (example)

```
scene_build {"name":"village","environment":{"sky":"day"},"music":"shop_theme","language":"es",
  "player":{"model":"hero","position":[0,0,9],"camera":"third_person"},
  "objects":[{"model":"general_store","position":[0,0,-7]},{"model":"delivery_van","position":[7,0,-2],"rotation_y":-20}],
  "npcs":[{"model":"marta","position":[0,0,-2.5],"dialogue":"shopkeeper_intro","display_name":"Marta"}],
  "hud_hint":"WASD mover · E hablar"}
engine_playtest {"steps":[{"set":{"gold":25}},{"walk_to":"Marta"},{"tap":"E","after":60},{"screenshot":"talk"},{"probe":"dialogue_text()"}]}
```
Coordinates are meters, Y up, the camera starts behind the player looking toward -Z; models face +Z (toward the player) at rotation 0. Leave ~2 m between the player's path and buildings; NPCs need 1.5 m of free space in front.

## Which skill for what

- Music (themes, loops, jingles) → **game-music-composer**
- NPC conversations, bilingual text, voice acting → **game-dialogue-writer**
- Characters, buildings, vehicles, props → **game-3d-designer**
- Sound effects → **game-sfx-designer**
- Concept art, sprites, textures, icons, portraits → **game-concept-art**
- Putting it in the engine → **godot-integration**, **unity-integration**, **unreal-integration**

## Rules of thumb

- Before shipping: `text_check` (all languages), `engine_profile` (60 FPS budget), `engine_export` (the exported exe is smoke-run).
- Always look at what you generate: 3D, image, audio_analyze, scene_build (Unity preview) and engine_playtest return pictures; describe what you see and fix problems before moving on.
- Check audio with `audio_analyze` (LUFS, clipping, loop seam clicks, silence) before importing — music around -16 LUFS, voices around -18, no clipping.
- Keep a consistent style: reuse the brief's palette hex codes in every model/image prompt.
- Every player-facing string exists in all configured languages.
- Report licenses honestly: procedural/Blender/SoundFont assets are the user's; ACE-Step, Kokoro and Chatterbox output is commercial-OK; Piper depends on the voice; MusicGen is non-commercial; Windows SAPI voices are for prototyping; library sounds carry their own license; cloud providers depend on the user's plan (see manifest `license`). Run `credits_generate` before a release.
- Prefer free local tools first: call `audio_setup` once per session and offer to install missing engines (soundfont + kokoro are small; chatterbox and acestep want an NVIDIA GPU). Use cloud APIs when the user has keys and asks for them.
- Name assets in snake_case; dialogue ids like `<character>_<situation>`.
- Scenes are generated from a spec: change a built scene with `scene_edit` (and scene_lighting, scene_scatter, vfx_create, cutscene_build). Godot: the generated base is scenes/generated/<name>.gen.tscn (never edit it); scenes/<name>.tscn inherits it and keeps hand edits across rebuilds.

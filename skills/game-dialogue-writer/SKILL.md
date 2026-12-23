---
name: game-dialogue-writer
description: Write, voice and ship branching NPC dialogue in several languages (e.g. a shopkeeper in English and Spanish) with Game Forge — dialogue_save, cast_set_voice, dialogue_voice, dialogue_export — for Godot, Unity or Unreal. Use when the user asks for dialogues, conversations, NPC lines, quest text, barks, localization or voice acting.
---

# Multilingual game dialogue

## 1. Understand the speaker
From the game brief (or sensible defaults): name, age, personality, how they talk, what the player can do with them (buy/sell, quest, rumor), and game events the lines should trigger (`open_shop`, `give_quest`, `close`).

## 2. Write it — natively in every language
- Write each language as a native writer would, not a literal translation. Keep meaning, intent and branching identical; adapt idioms, jokes and politeness.
- Spanish: decide **tú/usted** per relationship (a friendly shopkeeper uses tú; nobility uses usted) and **Spain vs. Latin America** (default Spain: "vale", "vosotros"; ask only if the user's audience is clearly LatAm). Use ¡! ¿?, correct accents and gendered agreement (if the player's gender is unknown, use neutral phrasing: "Te doy la bienvenida" instead of "Bienvenido/a").
- English: contractions, short sentences, personality in word choice.
- Lines ≤ 2 sentences (fits a dialogue box, easier to voice). Choices ≤ 6 words, start with a verb or question.
- Put `emotion` on lines with clear feeling (happy, excited, sad, angry, scared, calm, tired, whisper) — it steers voice acting.

## 3. Structure (dialogue_save)
```json
{
  "id": "shopkeeper_intro", "title": "Marta greets the player", "languages": ["en","es"],
  "characters": { "shopkeeper": {"name": {"en":"Marta","es":"Marta"}, "description": "warm, chatty, 50s"},
                  "player": {"name": {"en":"You","es":"Tú"}} },
  "start": "greet",
  "nodes": [
    {"id":"greet","speaker":"shopkeeper","emotion":"happy","text":{"en":"Hello, traveler!","es":"¡Hola, forastero!"},"next":"menu"},
    {"id":"menu","speaker":"shopkeeper","text":{"en":"What'll it be?","es":"¿Qué va a ser?"},
     "choices":[{"text":{"en":"Let me see your wares.","es":"Enséñame tus cosas."},"next":"shop","event":"open_shop"},
                {"text":{"en":"Goodbye.","es":"Adiós."},"next":"bye"}]},
    {"id":"shop","speaker":"shopkeeper","text":{"en":"Take your time!","es":"¡Tómate tu tiempo!"},"end":true},
    {"id":"bye","speaker":"shopkeeper","text":{"en":"Safe travels!","es":"¡Buen viaje!"},"end":true}
  ]
}
```
Patterns: **shop** (greet → menu with buy/sell/talk/leave), **quest giver** (hook → details → accept/decline branches → reminder variant), **barks** (one node per line, each `end: true`, ids like `bark_01`). `event` fires when the line/choice is reached (the game reacts: open a shop UI, give an item).

**Variables & conditions (run inside the Godot and Unity runtimes, no game code needed):**
- `condition` on a choice — shown only when true: `gold >= 10 and not has_rope`, `visits > 1`, `quest == "done"`. Operators: `== != > >= < <= and or not && || ! + - * / %`, numbers, `"strings"`, `true/false`. Unknown variables are 0/false.
- `set` on a node (when the line starts) or a choice (when picked): `gold -= 10; has_rope = true; visits += 1`.
- Variables live in `GFDialogue.state` (Godot) / `GFState.Vars` (Unity), shared by all dialogues — the game sets `gold`, the dialogue reads it.
- Always keep one unconditional choice (e.g. "Maybe later") so the player can never get stuck; dialogue_save warns otherwise.
- Shop pattern: `{"text":..,"next":"bought","condition":"gold >= 10 and not has_rope","set":"gold -= 10; has_rope = true","event":"buy_rope"}` + a `"condition":"gold < 10"` "I can't afford it" branch. dialogue_save validates links, missing translations and unreachable nodes and returns a readable script per language — show it to the user for review.

## 4. Cast voices (once per character × language)
Call `audio_setup` to see which free voice engines are installed (offer `install:"kokoro"` if none). Then `voice_list {provider, language}` and **audition**: `voice_audition {character, text: a typical line, language, candidates: 3-6 options}` renders them side by side with a Whisper accuracy score; let the user pick (or pick the most fitting and say why), then `cast_set_voice`.
Free & local (commercial OK):
- `kokoro` — natural, fast, Apache 2.0. es: ef_dora (f), em_alex, em_santa (m); en-US: af_heart, af_bella (f, best), am_michael, am_fenrir, am_puck (m); en-GB: bf_emma, bm_george. Blend ids for a unique character voice: `"am_fenrir,am_michael"`.
- `chatterbox` — the most expressive (emotion intensity via the line's `emotion` or `exaggeration`), 23 languages. `voice` = a 5-15 s reference WAV **in the same language** to clone, so a character keeps its timbre: e.g. record a reference line with kokoro (`voice_speak` → assets/voice/es/marta_ref_es.wav) and cast chatterbox with that path. Only clone voices the user owns or generated.
- `piper` — very fast, 100+ voices/accents (es_ES, es_MX, en_GB...), license per voice (shown; avoid ones marked non-commercial).
- `sapi` — Windows voices, prototyping only.
Cloud: `openai` (with `instructions` for acting) or `elevenlabs` (same voice for both languages).
Differentiate characters with `pitch` (semitones) and `effect` (deep, high, radio, robot, cave, monster, giant, whisper).
Player lines are not voiced by default.

## 5. Record, export, test
1. `dialogue_voice {id, verify:true}` — records every line (local engines in one batch), transcribes each with Whisper and automatically re-records lines that do not match (cut words, wrong names, invented words) keeping the best take; report any line still flagged. Skips lines already recorded unless `overwrite`.
2. `dialogue_export` → engine data + runtime (Godot `GFDialogue` + `gf_dialogue_box.gd`; Unity `GFDialogue` + `GFDialogueBox`; Unreal `UGFDialogueSubsystem`).
3. `engine_import_assets` with `types: ["voice"]` to copy the audio.
4. Godot: verify with `engine_run_godot` walking the tree in each language (see godot-integration).
Editing text later: dialogue_save again; voice files for unchanged lines are kept, changed lines need `dialogue_voice` again.

---
name: game-sfx-designer
description: "Create game sound effects and ambiences — UI clicks, coins, jumps, hits, explosions, doors, footsteps, magic, rain, wind, fire, forest — with Game Forge: sfx_generate (offline synth presets), ambience_generate (procedural seamless beds), sound_search/sound_import (real recordings from free libraries with license tracking: local packs like Kenney/Sonniss, Freesound, Wikimedia Commons) or ElevenLabs text-to-SFX. Use when the user asks for sounds, SFX, ambience, audio feedback or a sound list for their game."
---

# Sound effects with Game Forge

## Offline synth (instant, free, yours)
`sfx_generate {name, preset, params?, variations, seed}`
Presets: coin, jump, laser, explosion, hit, powerup, blip, ui_click, ui_confirm, ui_cancel, footstep, door, magic, heal, pickup, error, whoosh, engine, alarm, thunder, splash, bounce.
Override any param: `wave` (square/saw/sine/triangle/noise/metal), `freq`→`freqEnd` (pitch slide, Hz), `attack/sustain/decay` (s), `punch`, `duty`, `vibratoDepth/Rate`, `arpeggio` (+`arpeggioTime`), `lowpass`→`lowpassEnd`, `highpass`, `repeat` (retrigger period), `bitcrush` (retro), `noiseMix`, `echo`, `volume`.
Use `variations: 3–5` for anything repeated (footsteps, hits, coins) and randomize between them in the engine.

Recipes:
- Heavier hit: preset hit + `{"lowpass": 1800, "punch": 0.8}`
- Retro jump: preset jump + `{"bitcrush": 0.6}`
- Shop bell: `{"wave":"sine","freq":1320,"attack":0,"sustain":0.05,"decay":0.9,"echo":0.4}`
- Low rumble: preset thunder + `{"lowpass": 400}`

## Real recordings from free libraries
1. `sound_search {query, license:"cc0"}` — searches the user's registered packs, Freesound (free key via "Game Forge: Set API Key" → freesound) and Wikimedia Commons (no key; its search is sometimes "too busy": retry later or rely on the other sources). Query in English with source + material + action: "wooden door creak", "footsteps gravel", "sword unsheathe metal".
2. `sound_import {id, name, seconds?, start?, fade_out?, mono:true}` — converts to WAV, trims leading silence, normalizes loudness and records license/author/attribution.
3. Before shipping: `credits_generate` writes CREDITS.md and lists anything that needs credit or is not cleared commercially.
- Default to CC0. Use `license:"attribution"` only if the user accepts credits; never ship non-commercial sounds.
- Suggest the user download free packs once and register them with `sound_library_add {name, path (folder or zip), license}`: Kenney audio packs (kenney.nl/assets, category Audio — CC0: RPG Audio, Impact Sounds, Interface Sounds, UI Audio, Foley Sounds, Sci-fi Sounds…) and the yearly Sonniss GDC Game Audio Bundle (royalty-free, commercial, no attribution). After that, `sound_search` finds them offline and instantly.

## Ambience beds (procedural, seamless, yours)
`ambience_generate {name, kind, seconds:30, intensity, seed}` — kinds: rain, storm (rain + wind + distant thunder), wind, fire, ocean, stream, forest (birds + breeze), night (crickets), cave (drips with echoes), room_tone. Normalized to -24 LUFS for layering; marked as loops for the engines. Layer them: forest + stream outdoors, rain + room_tone inside a shop while it rains.

## Realistic (ElevenLabs key)
`sfx_generate {name, prompt, seconds}` — describe source, material, action, space, duration: "heavy wooden shop door creaks open, small brass bell rings twice, indoor".

## Typical list for a vertical slice
UI: click, confirm, cancel, error, open/close menu. Player: footsteps ×4 per surface, jump, land, hurt, death. World: door, pickup, coin, chest open. Combat: swing, hit ×3, block, explosion. Ambience: `ambience_generate` per location (+ `sound_search` for specific beds such as tavern murmur).

Keep SFX short, trimmed and mono; the engine handles 3D panning.

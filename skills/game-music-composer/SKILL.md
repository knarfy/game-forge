---
name: game-music-composer
description: Compose and produce game music (title themes, town/shop loops, exploration, battle, boss, victory/defeat jingles, songs with lyrics) with Game Forge — music_compose (score you write, rendered with real sampled instruments via SoundFont → WAV+MIDI+stems) or music_generate (ACE-Step 1.5 local AI, free & commercial-OK; also MusicGen, ElevenLabs, Stable Audio). Use whenever the user asks for music, a soundtrack, a theme, a loop, a song or a jingle for their game.
---

# Game music with Game Forge

## Choose the tool

First call `audio_setup` (no args) to see which free engines are installed. If `soundfont` or `acestep` are missing and would help, offer to install them (`audio_setup install:"soundfont"` is 35 MB; `acestep` is ~10 GB and wants an NVIDIA GPU).

| Need | Tool | License |
|---|---|---|
| Themes/loops you control note by note, MIDI for a DAW, adaptive stems | `music_compose` — real sampled instruments when `soundfont` is installed (128 GM instruments), synth otherwise (`renderer:"synth"` for chiptune/retro) | Yours, commercial OK |
| Realistic production from a text brief: instrumental loops or **songs with lyrics** (50+ languages), 10 s–10 min | `music_generate` provider `acestep` (local, ~10 s per track on an RTX GPU; `quality:"best"` lets its language model plan the song) | MIT, commercial OK |
| Short realistic clip, prototype only | `music_generate` provider `musicgen` | **Non-commercial** |
| Cloud | `music_generate` provider `elevenlabs` / `stability` | Depends on plan |

Ask nothing you can infer from the game brief; pick sensible defaults and tell the user what you chose. A good pairing: compose the signature theme with `music_compose` (exact melody, reusable as leitmotif) and use `acestep` for rich background variations and songs (tavern bard, credits).

## Designing a score for music_compose

1. **Mood → mode & tempo**

| Mood | mode | bpm | drums |
|---|---|---|---|
| Cozy town / shop | major or mixolydian | 85–105 | bossa, basic (low intensity) or none |
| Adventure / overworld | major, lydian | 100–130 | rock, march |
| Mystery / dungeon | dorian, phrygian, minor | 60–90 | ambient, none |
| Battle | harmonic_minor, minor | 140–170 | epic, rock, electronic |
| Boss | phrygian, harmonic_minor | 150–180 | epic (intensity 1) |
| Sad / loss | minor | 60–75 | none |
| Victory jingle | major | 120–140 | march, 2–4 bars, loop=false |
| Waltz / fantasy court | major/minor, beatsPerBar 3 | 90–120 | waltz |
| Retro arcade | major/minor | 120–160 | chiptune, instruments square/chiptune/triangle |

2. **Progressions** (roman numerals follow the mode): pop `I V vi IV`; heroic `I bVII IV I`; melancholy `i VI III VII`; epic minor `i VI iv V`; jazzy shop `ii7 V7 Imaj7 vi7`; mystery `i bII i bVII`; circle `vi ii V I`. One entry = one bar; `"Am F"` splits a bar.

3. **Form**: 2–3 sections with contrast — A (intensity 0.4–0.6), B (0.7–0.9), optional intro (0.2). Arrangement like `["intro","A","B","A"]`. Loops: `loop: true` and end on a chord that leads back to the first (V or IV → I).

4. **Instruments** (parts: melody, chords, bass, arp, drums):
   - Fantasy town: flute / harp or pluck / acoustic_bass / marimba / bossa
   - Epic: brass / strings / synth_bass / none / epic
   - Spooky: bell / pad / sub_bass / none / ambient
   - Sci-fi: saw / pad / synth_bass / square / electronic
   - Chiptune: chiptune / square / triangle / chiptune / chiptune
   - Medieval/folk: recorder or flute / lute / acoustic_bass / harp / bossa or none; fiddle, bagpipe, accordion, dulcimer for colour
   - Orchestral: violin or french_horn / strings or slow_strings / contrabass or cello / pizzicato / epic (+ timpani in a section)
   - Asian: shakuhachi or koto / koto / fretless_bass / kalimba; sitar, shamisen, pan_flute
   Built-in synth voices: square saw triangle sine chiptune pluck harp bell epiano piano marimba flute strings pad brass organ choir synth_bass sub_bass pluck_bass acoustic_bass none.
   Sampled GM instruments (SoundFont; approximated by the synth otherwise): nylon_guitar lute steel_guitar jazz_guitar clean_guitar muted_guitar overdrive_guitar distortion_guitar bright_piano honky_tonk harpsichord clavinet celesta glockenspiel music_box vibraphone xylophone tubular_bells dulcimer rock_organ church_organ accordion harmonica bandoneon fretless_bass slap_bass electric_bass violin viola cello contrabass tremolo_strings pizzicato timpani slow_strings synth_strings voice_oohs orchestra_hit trumpet trombone tuba muted_trumpet french_horn synth_brass sax oboe bassoon clarinet piccolo recorder pan_flute shakuhachi whistle ocarina synth_lead warm_pad fantasy_pad choir_pad halo_pad sweep_pad atmosphere sitar banjo shamisen koto kalimba bagpipe fiddle steel_drums.

5. **Melody**: leave empty to auto-compose a motif per section (same section name = same melody, so A returns recognisably). For a signature theme write it: `"melody": "C5:1 E5:0.5 G5:0.5 A5:1 G5:1 | ..."` — tokens `note:beats`, `R` for rest; sums should match `bars × beatsPerBar`.

6. Use `stems: true` when the user wants to mix adaptively (e.g. add drums in combat).

## Iterate
Render, tell the user the file path and length, invite them to listen in VS Code. Adjust one thing at a time (tempo, mode, instruments, intensity, seed for a new melody). Keep the composition JSON in your reply so it can be tweaked.

## Prompts for music_generate (acestep)
Write like a music supervisor: genre, mood, instrumentation, use, "instrumental" or vocal type. E.g. `"cozy medieval tavern, lute, recorder and frame drum, warm and cheerful, video game background, instrumental"`. Give `bpm` and `key` ("D Major") when the track must match other music, and `loop:true` for background music (silence trimmed, cut on whole bars, crossfaded). For songs pass `lyrics` with `[Verse]` / `[Chorus]` tags and `language`. Different `seed` = different take; keep the seed of the take the user likes.
Then `voice_verify` on a song checks that the lyrics are really sung (Whisper), and `audio_analyze` checks loudness and the loop seam.

## Game-ready checklist
- Background music: `loop: true`, -14 to -18 LUFS feel (tools normalize), seamless start.
- Jingles: 2–6 s, `loop: false`.
- After importing to Godot, music is set to loop automatically; in Unity set `AudioSource.loop = true`; in Unreal set the SoundWave `Looping` flag.

import path from "node:path";
import fs from "node:fs";
import { z } from "zod";
import { withBusyGpuAllowed } from "../core/gpu.js";
import { createServer, start, safe, textResult } from "../core/mcp.js";
import { projectRoot, loadConfig, updateConfig, assetDir, registerAsset, slug, LICENSES, readManifest } from "../core/project.js";
import { renderComposition, MODES, DRUM_STYLES, type Composition } from "../core/music.js";
import { INSTRUMENTS } from "../core/synth.js";
import { SFX_PRESETS, presetParams, writeSfx, type SfxParams } from "../core/sfx.js";
import { speakVerified, speakBatch, listVoices, musicFromPrompt, sfxFromPrompt, convertAudio, analyzeAudio, makeSeamlessLoop, normalizeLoudness, stopAceStep, VOICE_EFFECTS } from "../core/providers.js";
import { detectTools } from "../core/system.js";
import { durationOfWav } from "../core/wav.js";
import { renderCompositionSoundfont, soundfontReady, listSoundfonts } from "../core/soundfont.js";
import { addonStatus, startInstall, isInstalled, ADDONS } from "../core/addons.js";
import { verifySpeech } from "../core/localtts.js";
import { searchSounds, fetchSound, prepareSound, addLibrary, listLibraries, removeLibrary } from "../core/soundlib.js";
import { loadDialogue } from "../core/dialogue.js";
import { AMBIENCES, writeAmbience, type Ambience } from "../core/ambience.js";

const server = createServer(
  "gameforge-audio",
  `Game Forge audio studio: music, character voices, sound effects and ambiences for games. Files are written into the game project's assets folder and recorded in assets/manifest.json with their license.
FREE & LOCAL FIRST. Call audio_setup (no args) once to see which free engines are installed; install missing ones with audio_setup install:<id> (runs in the background).
- Music: music_compose = you write the score (key, chords, sections, 128 GM instruments); rendered with real sampled instruments when the "soundfont" engine is installed (else built-in synth). Royalty-free, yours. music_generate provider "acestep" = local AI (ACE-Step 1.5, MIT, commercial OK) for realistic tracks/songs from a prompt (+ lyrics). loop:true makes a seamless bar-aligned loop. musicgen = non-commercial only; elevenlabs/stability = paid cloud.
- Voices: cast each character per language with cast_set_voice, then voice_speak / dialogue_voice. Best free engines: kokoro (natural, Apache 2.0), chatterbox (most expressive, emotion intensity, clones a reference clip so a character keeps the same voice in every language, MIT), piper (fast, 100+ voices, license per voice). Use voice_audition to compare voices for a character, and voice_verify to transcribe lines with Whisper and catch mispronunciations.
- SFX: sfx_generate (procedural presets, instant), ambience_generate (rain, storm, wind, fire, ocean, stream, forest, night, cave, room tone: seamless loops), sound_search + sound_import for real recordings from free libraries (your local packs like Kenney/Sonniss, Freesound with a free key, Wikimedia Commons). Default license filter is CC0; credits_generate writes CREDITS.md for anything that needs attribution.
All tools accept project_dir; default is GAMEFORGE_PROJECT or the current directory.`,
);

const projectDir = z.string().optional().describe("Game project root (folder with gameforge.config.json). Defaults to the current project.");
const inst = z.enum(INSTRUMENTS);

const partsSchema = z.object({
  melody: inst.describe("Lead instrument"),
  chords: inst.describe("Harmony instrument (pad/strings/organ/choir are sustained; piano/epiano/pluck are rhythmic)"),
  bass: inst,
  arp: inst.describe("Arpeggio layer, plays when section intensity >= 0.45. Use 'none' to disable."),
  drums: z.enum(DRUM_STYLES),
});

const compositionSchema = z.object({
  title: z.string(),
  bpm: z.number().min(30).max(240),
  key: z.string().describe("Tonic, e.g. C, F#, Bb"),
  mode: z.string().describe(`Scale: ${Object.keys(MODES).join(", ")}`),
  beatsPerBar: z.number().int().min(2).max(7).optional().describe("4 (default) or 3 for waltz"),
  parts: partsSchema,
  sections: z.array(z.object({
    name: z.string(),
    bars: z.number().int().min(1).max(64),
    chords: z.array(z.string()).min(1).describe('One entry per bar, cycled. Roman numerals relative to key/mode (i, iv, V7, bVII, ii°) or names (Am, Fmaj7, G/B). Two chords in one bar: "Am F".'),
    intensity: z.number().min(0).max(1).optional().describe("0 = sparse/ambient, 1 = full energy. Controls drums, rhythm density, arp."),
    melody: z.string().optional().describe('Explicit melody "E5:1 D5:0.5 C5:0.5 R:1" (note:beats, R=rest). Omit to auto-compose a motif-based melody.'),
    parts: partsSchema.partial().optional().describe("Override instruments for this section"),
  })).min(1),
  arrangement: z.array(z.string()).optional().describe('Order of section names, e.g. ["intro","A","B","A"]. Defaults to sections order.'),
  seed: z.number().int().optional(),
  loop: z.boolean().optional().describe("Seamless loop (tails wrap to the start). Use for background music."),
  reverb: z.number().min(0).max(1).optional(),
  swing: z.number().min(0).max(1).optional(),
  melodyOctave: z.number().int().min(3).max(6).optional(),
});

server.registerTool(
  "music_compose",
  {
    title: "Compose music (procedural score)",
    description:
      "Render a piece of music from a score you design (key, mode, chord progression per section, instruments, drum style, optional melody). Outputs WAV + MIDI (+ stems) into assets/music. Instant, offline and royalty-free. Design it like a composer: pick mode/tempo for the mood, write 2-4 sections with contrasting intensity, and an arrangement.",
    inputSchema: {
      name: z.string().describe("Asset name, e.g. 'shop_theme'"), composition: compositionSchema, stems: z.boolean().optional().describe("Also export per-part stems"),
      renderer: z.enum(["auto", "soundfont", "synth"]).default("auto").describe("soundfont = real sampled instruments (FluidSynth), synth = built-in synthesizer (chiptune/retro character). auto = soundfont when installed."),
      soundfont: z.string().optional().describe("SoundFont name from audio_setup (default GeneralUser-GS). Drop any .sf2/.sf3 into ~/.gameforge/tools/soundfonts to add more."),
      project_dir: projectDir,
    },
  },
  safe(async ({ name, composition, stems, renderer, soundfont, project_dir }) => {
    const root = projectRoot(project_dir);
    const dir = assetDir(root, "music");
    const base = path.join(dir, slug(name));
    const useSf = renderer === "soundfont" || (renderer === "auto" && soundfontReady());
    const res = useSf
      ? await renderCompositionSoundfont(composition as Composition, `${base}.wav`, `${base}.mid`, stems ? `${base}_stem` : undefined, { soundfont })
      : renderComposition(composition as Composition, `${base}.wav`, `${base}.mid`, stems ? `${base}_stem` : undefined);
    const prov = useSf ? "soundfont" : "procedural";
    const loud = await normalizeLoudness(`${base}.wav`, -16, Object.values(res.stems || {}));
    registerAsset(root, { absPath: `${base}.wav`, type: "music", name, provider: prov, params: composition, license: LICENSES[prov], commercial: true, loop: !!composition.loop, extra: { midi: `${slug(name)}.mid`, seconds: res.seconds, ...("soundfont" in res ? { soundfont: res.soundfont } : {}) } });
    return textResult({
      ok: true, renderer: useSf ? `soundfont (${(res as { soundfont?: string }).soundfont})` : "synth", wav: `${base}.wav`, midi: `${base}.mid`, stems: res.stems, seconds: +res.seconds.toFixed(2), bars: res.bars, arrangement: res.sectionsPlayed, lufs: loud.lufs,
      tip: (useSf ? "" : renderer === "auto" ? 'Install real instruments with audio_setup install:"soundfont" (35 MB). ' : "") + "Check it with audio_analyze; adjust bpm/mode/chords/intensity/instruments and re-render to iterate; the MIDI opens in any DAW.",
    });
  }),
);

server.registerTool(
  "music_generate",
  {
    title: "Generate music from a text prompt (AI audio model)",
    description:
      "Generate realistic music from a descriptive prompt. Providers: acestep (LOCAL & FREE, ACE-Step 1.5, MIT license = commercial OK, 10 s-10 min, instrumental or songs with lyrics in 50+ languages, ~10 s per track on an RTX GPU), musicgen (local, max 30 s, NON-commercial), elevenlabs / stability (paid cloud). loop:true trims silence and makes a seamless loop cut on whole bars (give bpm for exact bars).",
    inputSchema: {
      name: z.string(),
      prompt: z.string().describe("Genre, mood, instruments, use. e.g. 'cozy medieval village shop, lute and recorder, light hand percussion, warm, video game background, instrumental'"),
      seconds: z.number().min(3).max(600).default(30),
      provider: z.enum(["acestep", "musicgen", "elevenlabs", "stability"]).optional().describe("Default: acestep when installed, else config providers.music / musicgen"),
      lyrics: z.string().optional().describe('acestep only: song lyrics with [Verse]/[Chorus] tags. Omit for instrumental.'),
      language: z.string().optional().describe("acestep: vocal language of the lyrics (en, es, ...)"),
      bpm: z.number().min(30).max(300).optional(),
      key: z.string().optional().describe('acestep: e.g. "D Major", "A minor"'),
      time_signature: z.enum(["2", "3", "4", "6"]).optional(),
      quality: z.enum(["fast", "best"]).default("fast").describe("acestep: best = more diffusion steps + the language model plans the song (slower, richer)"),
      model: z.enum(["small", "medium", "large"]).optional().describe("MusicGen model size"),
      seed: z.number().int().optional(),
      loop: z.boolean().optional(),
      allow_busy_gpu: z.boolean().default(false).describe("Local acestep/musicgen only: run even when other programs keep the GPU busy. Only when the user has accepted the wait"),
      project_dir: projectDir,
    },
  },
  safe(async ({ allow_busy_gpu, ...a }) => withBusyGpuAllowed(allow_busy_gpu, async () => { const { name, prompt, seconds, provider, lyrics, language, bpm, key, time_signature, quality, model, seed, loop, project_dir } = a;
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const known = ["acestep", "musicgen", "elevenlabs", "stability"];
    const prov = provider || (known.includes(cfg.providers.music) ? cfg.providers.music : isInstalled("acestep") ? "acestep" : "musicgen");
    const out = path.join(assetDir(root, "music"), `${slug(name)}.wav`);
    const want = prov === "musicgen" ? Math.min(seconds, 30) : seconds + (loop ? 4 : 0);
    const info = await musicFromPrompt(prov, prompt, want, out, { model, seed, lyrics, language, bpm, key, timeSignature: time_signature, steps: quality === "best" ? 20 : 8, thinking: quality === "best" });
    const meta = (info || {}) as Record<string, unknown>;
    const realBpm = bpm || (typeof meta.bpm === "number" ? meta.bpm : undefined);
    let loopInfo: { seconds: number; bars?: number } | undefined;
    if (loop) loopInfo = makeSeamlessLoop(out, { bpm: realBpm, beatsPerBar: time_signature ? +time_signature : 4 });
    const loud = await normalizeLoudness(out, -16);
    registerAsset(root, { absPath: out, type: "music", name, provider: prov, prompt, params: { seconds, lyrics, bpm: realBpm, key, model, seed, quality }, license: LICENSES[prov] ?? "", commercial: prov === "musicgen" ? false : prov === "acestep" ? true : "check", loop: !!loop, extra: meta });
    const capped = prov === "musicgen" && seconds > 30;
    return textResult({
      ok: true, file: out, seconds: +durationOfWav(out).toFixed(2), provider: prov, license: LICENSES[prov], lufs: loud.lufs, ...(Object.keys(meta).length ? { generated: meta } : {}),
      ...(loopInfo ? { loop: loopInfo } : {}),
      ...(capped ? { note: `MusicGen is limited to 30 s per clip (asked ${seconds}s). Use acestep for long tracks.` } : {}),
      tip: "Check the result with audio_analyze (loudness, loop seam, spectrogram). Change seed for a different take.",
    });
  })),
);

server.registerTool(
  "voice_list",
  {
    title: "List available voices",
    description: "List voices for a provider: kokoro (local, 50+ natural voices), piper (local, 100+ voices, downloaded on first use, license per voice), chatterbox (clones a reference clip), sapi (Windows voices), elevenlabs (account voices), openai.",
    inputSchema: { provider: z.enum(["kokoro", "piper", "chatterbox", "sapi", "elevenlabs", "openai"]).optional().describe("Omit to list every local provider that is installed (kokoro, piper, chatterbox, sapi) plus cloud ones with a key"), language: z.string().optional().describe("Filter, e.g. es, en, es_MX, en-GB") },
  },
  safe(async ({ provider, language }) => {
    if (provider) return textResult(await listVoices(provider, language));
    const out: Record<string, unknown> = {};
    for (const p of ["kokoro", "piper", "chatterbox", "sapi", "elevenlabs", "openai"] as const) {
      try { out[p] = await listVoices(p, language); } catch (e) { out[p] = { unavailable: String((e as Error).message || e).slice(0, 160) }; }
    }
    return textResult(out);
  }),
);

const castSchema = {
  provider: z.enum(["kokoro", "chatterbox", "piper", "sapi", "elevenlabs", "openai"]),
  voice: z.string().describe("Voice id from voice_list. kokoro: blend ids for a unique voice ('am_fenrir,am_michael'). piper: 'es_ES-davefx-medium' or 'voice#speaker'. chatterbox: path to a 5-15 s reference WAV in the SAME language (e.g. a line made with kokoro, or a recording you own); empty = default voice."),
  exaggeration: z.number().min(0).max(1.5).optional().describe("chatterbox: emotion intensity (0.3 calm, 0.5 neutral, 0.8+ dramatic). Default derives from the line's emotion."),
  rate: z.number().min(-10).max(10).optional().describe("Speed: SAPI -10..10; for cloud mapped to ~0.7-1.2x"),
  pitch: z.number().min(-12).max(12).optional().describe("Pitch shift in semitones (post-processing)"),
  effect: z.enum(VOICE_EFFECTS).optional().describe("Character effect"),
  instructions: z.string().optional().describe("OpenAI only: acting direction, e.g. 'warm, gruff old shopkeeper, slight rasp'"),
};

server.registerTool(
  "cast_set_voice",
  {
    title: "Cast a character's voice",
    description: "Assign the voice used for a character in one language (stored in gameforge.config.json under cast). Do this once per character and language before voicing dialogue.",
    inputSchema: { character: z.string(), language: z.string().describe("ISO code, e.g. en, es"), ...castSchema, project_dir: projectDir },
  },
  safe(async ({ character, language, project_dir, ...v }) => {
    const root = projectRoot(project_dir);
    const cfg = updateConfig(root, (c) => {
      c.cast[character] = { ...(c.cast[character] || {}), [language]: v };
    });
    return textResult({ ok: true, cast: cfg.cast });
  }),
);

server.registerTool(
  "voice_speak",
  {
    title: "Speak a line (TTS)",
    description: "Generate one spoken line as WAV into assets/voice/<language>/. Use `character` to apply the cast voice, or pass provider/voice directly.",
    inputSchema: {
      name: z.string().describe("File name, e.g. 'shopkeeper_greeting'"),
      text: z.string(),
      language: z.string().default("en"),
      character: z.string().optional(),
      emotion: z.string().optional().describe("happy, sad, angry, excited, scared, calm, tired, whisper..."),
      provider: castSchema.provider.optional(),
      voice: z.string().optional(),
      rate: castSchema.rate,
      pitch: castSchema.pitch,
      effect: castSchema.effect,
      instructions: castSchema.instructions,
      exaggeration: castSchema.exaggeration,
      verify: z.boolean().default(false).describe("Transcribe with Whisper; if words don't match, re-record with new seeds and keep the best take (needs a local voice engine installed)"),
      project_dir: projectDir,
    },
  },
  safe(async ({ name, text, language, character, emotion, verify, project_dir, ...o }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const cast = character ? cfg.cast[character]?.[language] : undefined;
    if (character && !cast && !o.provider) throw new Error(`No voice cast for "${character}" in "${language}". Call cast_set_voice first.`);
    const fallback = cfg.providers.voice === "sapi" && isInstalled("kokoro") ? "kokoro" : cfg.providers.voice;
    const opts = {
      provider: (o.provider || cast?.provider || fallback) as "sapi" | "elevenlabs" | "openai" | "kokoro" | "piper" | "chatterbox",
      exaggeration: o.exaggeration ?? cast?.exaggeration,
      voice: o.voice || cast?.voice || "",
      rate: o.rate ?? cast?.rate,
      pitch: o.pitch ?? cast?.pitch,
      effect: o.effect ?? cast?.effect,
      instructions: o.instructions ?? cast?.instructions,
    };
    if (opts.provider === "chatterbox" && opts.voice && !path.isAbsolute(opts.voice)) opts.voice = path.join(root, opts.voice);
    const out = path.join(assetDir(root, "voice", language), `${slug(name)}.wav`);
    const [r] = await speakVerified([{ o: { ...opts, text, emotion, language }, out }], { verify, retries: 2 });
    if (!r.ok) throw new Error(r.error || "TTS failed");
    registerAsset(root, { absPath: out, type: "voice", name, provider: opts.provider, prompt: text, params: { ...opts, language, character, emotion }, license: r.license ?? LICENSES[opts.provider] ?? "", commercial: r.commercial ?? (["kokoro", "chatterbox"].includes(opts.provider) ? true : "check"), attribution: r.attribution });
    const check = r.check;
    return textResult({ ok: true, file: out, seconds: +durationOfWav(out).toFixed(2), voice: opts, ...(r.license ? { license: r.license } : {}), ...(check ? { check } : {}) });
  }),
);

const sfxParamsSchema = z.object({
  wave: z.enum(["square", "saw", "sine", "triangle", "noise", "metal"]),
  freq: z.number(), freqEnd: z.number().optional(),
  attack: z.number(), sustain: z.number(), decay: z.number(),
  punch: z.number().optional(), duty: z.number().optional(),
  vibratoDepth: z.number().optional(), vibratoRate: z.number().optional(),
  arpeggio: z.number().optional(), arpeggioTime: z.number().optional(),
  lowpass: z.number().optional(), lowpassEnd: z.number().optional(), highpass: z.number().optional(),
  repeat: z.number().optional(), bitcrush: z.number().optional(), noiseMix: z.number().optional(),
  echo: z.number().optional(), volume: z.number().optional(),
}).partial();

server.registerTool(
  "sfx_generate",
  {
    title: "Generate sound effects",
    description: `Create sound effects into assets/sfx. Offline synth: give a preset (${SFX_PRESETS.join(", ")}) and optionally override params (wave, freq, freqEnd, attack/sustain/decay in seconds, lowpass, echo, bitcrush, ...). Cloud: give prompt (ElevenLabs sound generation) for realistic sounds (e.g. 'wooden shop door creaks open with a small bell').`,
    inputSchema: {
      name: z.string(),
      preset: z.enum(SFX_PRESETS).optional(),
      params: sfxParamsSchema.optional(),
      prompt: z.string().optional(),
      seconds: z.number().min(0.03).max(22).optional().describe("Target length. Synth: rescales the envelope (attack+sustain+decay) to this length; short UI ticks and taps can be 0.05-0.2 s. Cloud: 0.5-22 s"),
      variations: z.number().int().min(1).max(10).default(1).describe("Number of variants (_01, _02...) — great for footsteps/hits"),
      seed: z.number().int().default(1),
      project_dir: projectDir,
    },
  },
  safe(async ({ name, preset, params, prompt, seconds, variations, seed, project_dir }) => {
    const root = projectRoot(project_dir);
    const dir = assetDir(root, "sfx");
    const files: string[] = [];
    for (let v = 0; v < variations; v++) {
      const suffix = variations > 1 ? `_${String(v + 1).padStart(2, "0")}` : "";
      const out = path.join(dir, `${slug(name)}${suffix}.wav`);
      if (prompt) {
        await sfxFromPrompt(prompt, seconds === undefined ? undefined : Math.max(0.5, seconds), out);
        registerAsset(root, { absPath: out, type: "sfx", name: name + suffix, provider: "elevenlabs", prompt, license: LICENSES.elevenlabs });
      } else {
        if (!preset && !params?.wave) throw new Error("Give a preset, full params (with wave/freq/attack/sustain/decay), or a prompt.");
        const base = preset ? presetParams(preset, seed + v * 101) : ({} as SfxParams);
        const p = { ...base, ...(params || {}) } as SfxParams;
        if (seconds) {
          const env = (p.attack || 0) + (p.sustain || 0) + (p.decay || 0);
          if (env > 0) { const k = seconds / env; p.attack = (p.attack || 0) * k; p.sustain = (p.sustain || 0) * k; p.decay = (p.decay || 0) * k; }
        }
        writeSfx(out, p, seed + v);
        registerAsset(root, { absPath: out, type: "sfx", name: name + suffix, provider: "procedural", params: p, license: LICENSES.procedural });
      }
      files.push(out);
    }
    return textResult({ ok: true, files });
  }),
);

server.registerTool(
  "audio_convert",
  {
    title: "Convert audio",
    description: "Convert an audio file to wav/ogg/mp3 with ffmpeg (Godot/Unity prefer .ogg for music, Unreal uses .wav). Output goes next to the input.",
    inputSchema: { file: z.string(), format: z.enum(["wav", "ogg", "mp3"]) },
  },
  safe(async ({ file, format }) => {
    const out = file.replace(/\.[^.]+$/, `.${format}`);
    if (path.resolve(out) === path.resolve(file)) return textResult({ ok: true, file });
    if (!fs.existsSync(file)) throw new Error(`Not found: ${file}`);
    await convertAudio(detectTools(), file, out);
    return textResult({ ok: true, file: out });
  }),
);

server.registerTool(
  "audio_analyze",
  {
    title: "Analyze audio (loudness, peaks, silence, loop seam)",
    description: "Measure a sound like a mixing engineer: EBU R128 loudness (LUFS), true peak, RMS, clipping, leading/trailing silence, loop seam jump, and a waveform + spectrogram image you can look at. Flags issues for the asset type (music/voice/sfx). Pass a file path or an asset name.",
    inputSchema: {
      file: z.string().optional().describe("Absolute path or path relative to the project"),
      name: z.string().optional().describe("Asset name from the manifest (alternative to file)"),
      type: z.enum(["music", "voice", "sfx"]).optional(),
      image: z.boolean().default(true).describe("Return the waveform + spectrogram picture"),
      project_dir: projectDir,
    },
  },
  safe(async ({ file, name, type, image, project_dir }) => {
    const root = projectRoot(project_dir);
    let f = file ? (path.isAbsolute(file) ? file : path.join(root, file)) : undefined;
    let t = type;
    if (!f && name) {
      const e = readManifest(root).filter((x) => x.name === name && ["music", "voice", "sfx"].includes(x.type));
      if (!e.length) throw new Error(`No audio asset named "${name}"`);
      f = path.join(root, e[e.length - 1].path);
      t = t || (e[e.length - 1].type as "music" | "voice" | "sfx");
    }
    if (!f || !fs.existsSync(f)) throw new Error(`Audio file not found: ${f || "(give file or name)"}`);
    const img = image ? path.join(root, ".gameforge", "analysis", `${path.basename(f, path.extname(f))}.png`) : undefined;
    if (img) fs.mkdirSync(path.dirname(img), { recursive: true });
    const a = await analyzeAudio(detectTools(loadConfig(root)), f, { type: t, image: img });
    return textResult(a, a.image ? [a.image] : []);
  }),
);

server.registerTool(
  "audio_setup",
  {
    title: "Free audio engines: status and install",
    description: `Show which free/local audio engines are installed (license, size, GPU needs, quality) and install missing ones in the background. Engines: ${ADDONS.map((a) => `${a.id} (${a.kind})`).join(", ")}. Installs take minutes (PyTorch/models are GBs): call again without install to follow progress. Recommended: soundfont + kokoro first (small/fast), then chatterbox and acestep if there is an NVIDIA GPU.`,
    inputSchema: {
      install: z.enum(ADDONS.map((a) => a.id) as [string, ...string[]]).optional(),
      stop: z.boolean().optional().describe("Stop the background ACE-Step music server (it stays up between music_generate calls for speed; stop it to free GPU memory)"),
    },
  },
  safe(async ({ install, stop }) => {
    if (stop) return textResult({ ok: true, acestep_server_stopped: await stopAceStep() });
    let started: unknown;
    if (install) {
      if (isInstalled(install)) started = { id: install, note: "already installed" };
      else { const r = startInstall(install); started = { id: install, ...r, note: r.alreadyRunning ? "install already running" : "install started in the background — call audio_setup again in a few minutes to check" }; }
    }
    return textResult({ ...(started ? { started } : {}), engines: addonStatus(), soundfonts: listSoundfonts(), libraries: listLibraries().map((l) => ({ name: l.name, files: l.files, license: l.license })) });
  }),
);

server.registerTool(
  "voice_audition",
  {
    title: "Audition voices for a character",
    description: "Render the same line with several voices so you (or the user) can pick a cast. Files go to .gameforge/auditions/<character>/ (not registered as assets). Typical: 3-6 candidates from voice_list, then cast_set_voice with the winner.",
    inputSchema: {
      character: z.string(), text: z.string(), language: z.string().default("en"),
      candidates: z.array(z.union([
        z.object({ provider: castSchema.provider, voice: z.string(), pitch: castSchema.pitch, effect: castSchema.effect, rate: castSchema.rate, exaggeration: castSchema.exaggeration }),
        z.string().describe('Shorthand: "kokoro:ef_dora", or a bare voice id (provider taken from `provider` or guessed from the id)'),
      ])).min(1).max(12),
      provider: castSchema.provider.optional().describe("Provider for candidates given as bare voice ids"),
      emotion: z.string().optional(),
      verify: z.boolean().default(true).describe("Whisper word accuracy per candidate"),
      project_dir: projectDir,
    },
  },
  safe(async ({ character, text, language, candidates: raw, provider: defProvider, emotion, verify, project_dir }) => {
    const root = projectRoot(project_dir);
    const PROVIDERS = ["kokoro", "chatterbox", "piper", "sapi", "elevenlabs", "openai"] as const;
    type P = (typeof PROVIDERS)[number];
    const guess = (v: string): P => /^Microsoft /i.test(v) ? "sapi" : /^[a-z]{2}_[A-Z]{2}-/.test(v) ? "piper" : /^[a-z]{2}_[a-z]+(,|$)/.test(v) ? "kokoro" : /\.wav$/i.test(v) ? "chatterbox" : "kokoro";
    const candidates = raw.map((c) => {
      if (typeof c !== "string") return c;
      const m = c.match(/^(kokoro|chatterbox|piper|sapi|elevenlabs|openai):(.*)$/);
      return m ? { provider: m[1] as P, voice: m[2] } : { provider: defProvider || guess(c), voice: c };
    });
    const dir = path.join(root, ".gameforge", "auditions", slug(character));
    fs.mkdirSync(dir, { recursive: true });
    const jobs = candidates.map((c, i) => ({
      o: { ...c, voice: c.provider === "chatterbox" && c.voice && !path.isAbsolute(c.voice) ? path.join(root, c.voice) : c.voice, text, language, emotion },
      out: path.join(dir, `${String(i + 1).padStart(2, "0")}_${c.provider}_${slug(c.voice || "default").slice(0, 40)}.wav`),
    }));
    const res = await speakBatch(jobs);
    const ok = res.filter((r) => r.ok);
    const checks = verify && ok.length ? await verifySpeech(ok.map((r) => ({ file: r.out, text, language }))).catch((e) => ({ error: String(e) })) : undefined;
    return textResult({
      ok: true, folder: dir,
      takes: res.map((r, i) => ({ ...candidates[i], file: r.out, ok: r.ok, ...(r.error ? { error: r.error } : {}), ...(r.ok ? { seconds: +durationOfWav(r.out).toFixed(2) } : {}), ...(Array.isArray(checks) ? { accuracy: checks.find((c) => c.file === r.out)?.accuracy, heard: checks.find((c) => c.file === r.out)?.heard } : {}) })),
      tip: "Agents cannot hear audio and must not Read WAV files. Choose on evidence: accuracy and heard text (Whisper), duration (pace), and audio_analyze on the best takes (waveform and spectrogram image, loudness, pitch range). Then cast_set_voice with the winner and tell the user where the takes are so they can listen and overrule.",
    });
  }),
);

server.registerTool(
  "voice_verify",
  {
    title: "Verify voice lines (speech-to-text)",
    description: "Transcribe voice files with Whisper (local) and compare with the intended text: catches cut words, mispronounced names, wrong language and TTS hallucinations. Pass files+texts, or a dialogue id to check every recorded line of it.",
    inputSchema: {
      items: z.array(z.object({ file: z.string(), text: z.string(), language: z.string().optional() })).optional(),
      dialogue: z.string().optional().describe("Dialogue id: checks all its recorded lines"),
      threshold: z.number().min(0).max(1).default(0.8),
      project_dir: projectDir,
    },
  },
  safe(async ({ items, dialogue, threshold, project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const list = (items || []).map((i) => ({ ...i, file: path.isAbsolute(i.file) ? i.file : path.join(root, i.file) }));
    if (dialogue) {
      const d = loadDialogue(root, dialogue);
      for (const n of d.nodes) for (const [l, v] of Object.entries(n.voice || {})) list.push({ file: path.join(root, cfg.assetsDir, v), text: n.text[l], language: l });
    }
    if (!list.length) throw new Error("Nothing to verify: give items or a dialogue with recorded lines");
    const res = await verifySpeech(list.filter((i) => fs.existsSync(i.file)));
    const bad = res.filter((r) => r.accuracy < threshold);
    return textResult({ ok: !bad.length, checked: res.length, flagged: bad.length, results: res.map((r) => ({ ...r, ok: r.accuracy >= threshold, expected: list.find((i) => i.file === r.file)?.text })), tip: bad.length ? "Re-record flagged lines (another seed/voice, spell names phonetically, or split long sentences)." : undefined });
  }),
);

server.registerTool(
  "ambience_generate",
  {
    title: "Generate an ambience loop",
    description: `Procedural, royalty-free ambience beds as seamless stereo loops into assets/sfx/ambience: ${AMBIENCES.join(", ")}. Layer several in the engine (e.g. forest + stream, rain + room_tone for an interior during rain).`,
    inputSchema: {
      name: z.string(), kind: z.enum(AMBIENCES), seconds: z.number().min(5).max(120).default(30),
      intensity: z.number().min(0).max(1).default(0.5), seed: z.number().int().default(1), project_dir: projectDir,
    },
  },
  safe(async ({ name, kind, seconds, intensity, seed, project_dir }) => {
    const root = projectRoot(project_dir);
    const out = path.join(assetDir(root, "sfx", "ambience"), `${slug(name)}.wav`);
    const secs = writeAmbience(out, kind as Ambience, seconds, intensity, seed);
    await normalizeLoudness(out, -24);
    registerAsset(root, { absPath: out, type: "sfx", name, provider: "procedural", params: { ambience: kind, seconds, intensity, seed }, license: LICENSES.procedural, commercial: true, loop: true });
    return textResult({ ok: true, file: out, seconds: +secs.toFixed(2), loop: true });
  }),
);

const sourceEnum = z.enum(["library", "freesound", "wikimedia"]);

server.registerTool(
  "sound_search",
  {
    title: "Search free sound libraries",
    description: "Search real recorded sounds: your local libraries (packs registered with sound_library_add, e.g. Kenney CC0 packs, Sonniss GDC bundles), Freesound (needs a free API key) and Wikimedia Commons (no key). Every hit shows its license and whether credit is required. Then sound_import the best id. Search in English for best results.",
    inputSchema: {
      query: z.string().describe("e.g. 'wooden door creak', 'shop bell', 'footsteps gravel', 'sword unsheathe'"),
      sources: z.array(sourceEnum).default(["library", "freesound", "wikimedia"]),
      license: z.enum(["cc0", "attribution", "any"]).default("cc0").describe("cc0 = no credit needed (default); attribution = also CC BY (credit in CREDITS.md); any = include non-commercial (prototype only)"),
      max_seconds: z.number().optional(), limit: z.number().int().min(1).max(30).default(10),
    },
  },
  safe(async ({ query, sources, license, max_seconds, limit }) => {
    const r = await searchSounds(query, sources, license, limit, max_seconds);
    return textResult({ count: r.results.length, results: r.results, ...(Object.keys(r.errors).length ? { errors: r.errors } : {}) });
  }),
);

server.registerTool(
  "sound_import",
  {
    title: "Import a sound into the project",
    description: "Download/copy a sound found with sound_search into assets (sfx, or music), converted to WAV 44.1 kHz, leading silence trimmed, loudness normalized, optionally cut. Records license, author, source and attribution in the manifest (credits_generate collects them).",
    inputSchema: {
      id: z.string().describe("Result id from sound_search (lib:..., freesound:..., wikimedia:...)"),
      name: z.string(), type: z.enum(["sfx", "music", "ambience"]).default("sfx"),
      start: z.number().optional(), seconds: z.number().optional().describe("Cut length"), fade_out: z.number().optional(),
      loudness: z.number().min(-36).max(-8).optional().describe("Target LUFS (default -18 sfx, -16 music, -24 ambience)"),
      mono: z.boolean().optional().describe("Mono is best for positional 3D sounds"),
      loop: z.boolean().optional(),
      project_dir: projectDir,
    },
  },
  safe(async ({ id, name, type, start: st, seconds, fade_out, loudness, mono, loop, project_dir }) => {
    const root = projectRoot(project_dir);
    const got = await fetchSound(id);
    const out = path.join(type === "music" ? assetDir(root, "music") : type === "ambience" ? assetDir(root, "sfx", "ambience") : assetDir(root, "sfx"), `${slug(name)}.wav`);
    try {
      await prepareSound(got.file, out, { start: st, seconds, fadeOut: fade_out, mono, loudness: loudness ?? (type === "music" ? -16 : type === "ambience" ? -24 : -18) });
    } finally { if (got.temp) fs.rmSync(got.file, { force: true }); }
    const h = got.hit;
    if (loop) makeSeamlessLoop(out, { crossfade: 1 });
    registerAsset(root, {
      absPath: out, type: type === "music" ? "music" : "sfx", name, provider: h.source || "library", prompt: h.title, params: { id, start: st, seconds },
      license: h.license || "unknown", commercial: h.commercial ?? "check", attribution: h.attribution, source: h.url || id, loop: !!loop || type === "ambience",
      extra: h.author ? { author: h.author } : undefined,
    });
    return textResult({ ok: true, file: out, seconds: +durationOfWav(out).toFixed(2), license: h.license, ...(h.attribution ? { attribution: h.attribution, note: "Credit required: run credits_generate before shipping." } : {}), ...(h.commercial === false ? { warning: "NON-COMMERCIAL license: replace before shipping." } : {}) });
  }),
);

server.registerTool(
  "sound_library_add",
  {
    title: "Register a local sound library",
    description: "Make a folder or .zip of sounds searchable with sound_search (e.g. Kenney audio packs from kenney.nl — CC0; the Sonniss GDC Game Audio Bundle — royalty-free; OpenGameArt packs). Zips are extracted to ~/.gameforge/libraries. Give the pack's license so imports carry it. remove:true unregisters.",
    inputSchema: {
      name: z.string(), path: z.string().optional(), license: z.string().default("CC0").describe('e.g. "CC0", "Sonniss GDC license (royalty-free, no attribution)", "CC BY 4.0"'),
      attribution: z.string().optional().describe("Credit line if the license requires one"), remove: z.boolean().optional(),
    },
  },
  safe(async ({ name, path: p, license, attribution, remove }) => {
    if (remove) return textResult({ ok: removeLibrary(name), libraries: listLibraries() });
    if (!p) throw new Error("Give path (folder or .zip)");
    const lib = await addLibrary(p, name, license, attribution);
    return textResult({ ok: true, library: lib });
  }),
);

server.registerTool(
  "credits_generate",
  {
    title: "Write CREDITS.md and a license report",
    description: "Collect every asset's provider/license from assets/manifest.json into CREDITS.md: required attributions (CC BY sounds, voices...), AI tools used, and a warning list of assets NOT cleared for commercial use (MusicGen, non-commercial sounds, voices to check). Run before shipping.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const all = readManifest(root);
    const credit = all.filter((e) => e.attribution);
    const notCleared = all.filter((e) => e.commercial === false || (e.commercial === undefined && /NON-?COMMERCIAL|non-commercial|prototyp/i.test(e.license)));
    const check = all.filter((e) => e.commercial === "check" || (e.commercial === undefined && /check|depends|varies/i.test(e.license)));
    const byProv = new Map<string, { n: number; license: string }>();
    for (const e of all) { const k = e.provider; const v = byProv.get(k) || { n: 0, license: e.license }; v.n++; byProv.set(k, v); }
    const lines = [
      `# Credits — ${cfg.name}`, "",
      ...(credit.length ? ["## Attributions", "", ...[...new Set(credit.map((e) => e.attribution!))].map((a) => `- ${a}`), ""] : []),
      "## Tools and generators", "",
      ...[...byProv.entries()].map(([p, v]) => `- **${p}** (${v.n} asset${v.n > 1 ? "s" : ""}): ${v.license}`), "",
      "Made with Game Forge.", "",
    ];
    fs.writeFileSync(path.join(root, "CREDITS.md"), lines.join("\n"), "utf8");
    return textResult({
      ok: !notCleared.length, file: path.join(root, "CREDITS.md"), assets: all.length, attributions: credit.length,
      not_cleared_for_commercial: notCleared.map((e) => ({ name: e.name, path: e.path, provider: e.provider, license: e.license })),
      verify_license: check.map((e) => ({ name: e.name, path: e.path, provider: e.provider, license: e.license })),
    });
  }),
);

await start(server);

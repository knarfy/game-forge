import { requireVram } from "./gpu.js";
import fs from "node:fs";
import path from "node:path";
import { run, detectTools, requireTool, tmpFile, pythonScriptsDir, pyError, type ToolPaths } from "./system.js";
import { spawn } from "node:child_process";
import { ACESTEP_DIR, gfToolsDir, isInstalled } from "./addons.js";
import { readWav, writeWav } from "./wav.js";
import { requireKey, type VoiceCast } from "./project.js";
import { speakLocal, listPiperVoices, verifySpeech, KOKORO_VOICES, LOCAL_VOICE_PROVIDERS, type LocalVoiceProvider } from "./localtts.js";

// ------------------------------------------------------------------ ffmpeg helpers

export async function ffmpeg(tools: ToolPaths, args: string[]): Promise<void> {
  const ff = requireTool(tools, "ffmpeg", "Install ffmpeg and add it to PATH (needed for audio conversion/effects).");
  const r = await run(ff, ["-y", "-hide_banner", "-loglevel", "error", ...args], { timeoutMs: 300_000 });
  if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-1500)}`);
}

export const VOICE_EFFECTS = ["none", "deep", "high", "radio", "phone", "robot", "cave", "monster", "whisper", "giant"] as const;

/** Builds an ffmpeg -af chain for pitch (semitones) + character effect + loudness normalization. */
export function voiceFilter(pitch = 0, effect = "none", normalizeLoudness = true): string {
  const chain: string[] = [];
  const presetPitch: Record<string, number> = { deep: -4, high: 5, monster: -8, giant: -6 };
  const st = pitch + (presetPitch[effect] ?? 0);
  if (st !== 0) {
    const ratio = Math.pow(2, st / 12);
    chain.push(`asetrate=44100*${ratio.toFixed(5)}`, "aresample=44100");
    let tempo = 1 / ratio;
    while (tempo < 0.5) { chain.push("atempo=0.5"); tempo /= 0.5; }
    while (tempo > 2) { chain.push("atempo=2"); tempo /= 2; }
    chain.push(`atempo=${tempo.toFixed(5)}`);
  }
  switch (effect) {
    case "radio": chain.push("highpass=f=300", "lowpass=f=3200", "acompressor=threshold=0.1:ratio=6", "volume=1.5"); break;
    case "phone": chain.push("highpass=f=400", "lowpass=f=3400"); break;
    case "robot": chain.push("afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75"); break;
    case "cave": chain.push("aecho=0.8:0.85:280|560:0.35|0.22"); break;
    case "monster": chain.push("lowpass=f=2500", "aecho=0.8:0.6:40:0.4"); break;
    case "giant": chain.push("aecho=0.8:0.7:120:0.3", "lowpass=f=4000"); break;
    case "whisper": chain.push("highpass=f=500", "volume=0.8"); break;
  }
  // pitch math below assumes 44.1 kHz input (TTS engines output 22.05/24 kHz); trim leading silence so lines feel responsive
  chain.unshift("aresample=44100", "silenceremove=start_periods=1:start_threshold=-55dB:start_silence=0.04");
  if (normalizeLoudness) chain.push("loudnorm=I=-18:TP=-1.5:LRA=11", "aresample=44100");
  return chain.join(",");
}

export async function postProcessVoice(tools: ToolPaths, inFile: string, outWav: string, pitch?: number, effect?: string): Promise<void> {
  await ffmpeg(tools, ["-i", inFile, "-af", voiceFilter(pitch || 0, effect || "none"), "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", outWav]);
}

export async function convertAudio(tools: ToolPaths, inFile: string, outFile: string): Promise<void> {
  const ext = path.extname(outFile).toLowerCase();
  const codec = ext === ".ogg" ? ["-c:a", "libvorbis", "-q:a", "6"] : ext === ".mp3" ? ["-c:a", "libmp3lame", "-q:a", "2"] : ["-c:a", "pcm_s16le"];
  await ffmpeg(tools, ["-i", inFile, ...codec, outFile]);
}

// ------------------------------------------------------------------ HTTP

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}: ${(await res.text()).slice(0, 800)}`);
  return res;
}

async function saveResponse(res: Response, file: string): Promise<void> {
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

// ------------------------------------------------------------------ Voices

export interface SpeakOptions extends VoiceCast {
  text: string;
  seed?: number;
  emotion?: string;
  language?: string;
}

const SAPI_PS1 = `param([string]$TextFile,[string]$Out,[string]$Voice,[int]$Rate)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($Voice) { $s.SelectVoice($Voice) }
$s.Rate = $Rate
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile($Out, $fmt)
$t = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
$s.Speak($t)
$s.Dispose()
`;

const EMOTION_RATE: Record<string, number> = { excited: 2, angry: 1, happy: 1, scared: 2, sad: -2, tired: -2, calm: -1, whisper: -1 };

export async function listVoices(provider: string, language?: string): Promise<{ id: string; name: string; language?: string; info?: string }[]> {
  const tools = detectTools();
  if (provider === "kokoro") {
    const l = language?.toLowerCase();
    return KOKORO_VOICES.filter((v) => !l || v.lang.toLowerCase().startsWith(l)).map((v) => ({ id: v.id, name: v.id, language: v.lang, info: `${v.gender}${v.note ? ", " + v.note : ""}. Blend voices for a unique character: "af_heart,af_bella"` }));
  }
  if (provider === "piper") return listPiperVoices(language);
  if (provider === "chatterbox") return [{ id: "", name: "default", info: "Default voice. For a character voice, pass a 5-15 s reference WAV (any clean recording, or a line made with another provider) as voice: it is cloned in every language." }];
  if (provider === "sapi") {
    const ps = requireTool(tools, "powershell", "Windows PowerShell is required for SAPI voices.");
    const r = await run(ps, ["-NoProfile", "-Command", "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | % { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture + '|' + $_.VoiceInfo.Gender + '|' + $_.VoiceInfo.Age }"]);
    return r.stdout.split(/\r?\n/).filter(Boolean).map((l) => {
      const [name, lang, gender, age] = l.split("|");
      return { id: name, name, language: lang, info: `${gender}, ${age}` };
    });
  }
  if (provider === "elevenlabs") {
    const key = requireKey("elevenlabs");
    const res = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key } });
    if (!res.ok) throw new Error(`ElevenLabs voices HTTP ${res.status}`);
    const j = (await res.json()) as { voices: { voice_id: string; name: string; labels?: Record<string, string> }[] };
    return j.voices.map((v) => ({ id: v.voice_id, name: v.name, info: Object.values(v.labels || {}).join(", ") }));
  }
  if (provider === "openai") {
    return ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"].map((v) => ({ id: v, name: v, info: "multilingual; steer with instructions" }));
  }
  throw new Error(`Unknown voice provider ${provider}`);
}

async function elevenVoiceId(key: string, voice: string): Promise<string> {
  if (/^[A-Za-z0-9]{20}$/.test(voice)) return voice;
  const res = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key } });
  const j = (await res.json()) as { voices: { voice_id: string; name: string }[] };
  const v = j.voices.find((x) => x.name.toLowerCase() === voice.toLowerCase()) || j.voices.find((x) => x.name.toLowerCase().includes(voice.toLowerCase()));
  if (!v) throw new Error(`ElevenLabs voice "${voice}" not found. Use voice_list to see available voices.`);
  return v.voice_id;
}

/** Speak text to a normalized mono 44.1k WAV at outWav. */
export async function speak(o: SpeakOptions, outWav: string): Promise<{ license?: string; commercial?: boolean | "check"; attribution?: string }> {
  if (LOCAL_VOICE_PROVIDERS.includes(o.provider as LocalVoiceProvider)) {
    const [r] = await speakBatch([{ o, out: outWav }]);
    if (!r.ok) throw new Error(r.error || "TTS failed");
    return r;
  }
  const tools = detectTools();
  const raw = tmpFile(o.provider === "sapi" ? ".wav" : o.provider === "openai" ? ".wav" : ".mp3");
  if (o.provider === "sapi") {
    const ps = requireTool(tools, "powershell", "Windows PowerShell is required for SAPI voices.");
    const script = tmpFile(".ps1");
    const txt = tmpFile(".txt");
    fs.writeFileSync(script, SAPI_PS1, "utf8");
    fs.writeFileSync(txt, o.text, "utf8");
    let voice = o.voice || "";
    if (!voice && o.language) {
      const match = (await listVoices("sapi")).find((v) => v.language?.toLowerCase().startsWith(o.language!.toLowerCase()));
      if (match) voice = match.id;
    }
    const rate = Math.max(-10, Math.min(10, Math.round((o.rate ?? 0) + (EMOTION_RATE[o.emotion || ""] ?? 0))));
    const r = await run(ps, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-TextFile", txt, "-Out", raw, "-Voice", voice, "-Rate", String(rate)], { timeoutMs: 120_000 });
    fs.rmSync(script, { force: true });
    fs.rmSync(txt, { force: true });
    if (r.code !== 0 || !fs.existsSync(raw)) throw new Error(`SAPI failed: ${r.stderr || r.stdout}`);
  } else if (o.provider === "elevenlabs") {
    const key = requireKey("elevenlabs");
    const id = await elevenVoiceId(key, o.voice);
    const strong = ["angry", "excited", "scared", "sad"].includes(o.emotion || "");
    const res = await postJson(`https://api.elevenlabs.io/v1/text-to-speech/${id}?output_format=mp3_44100_128`, { "xi-api-key": key }, {
      text: o.text,
      model_id: "eleven_multilingual_v2", // detects the language from the text (language_code is only for turbo/flash models)
      voice_settings: { stability: strong ? 0.35 : 0.5, similarity_boost: 0.75, style: strong ? 0.45 : 0.15, speed: Math.max(0.7, Math.min(1.2, 1 + (o.rate ?? 0) / 20)) },
    });
    await saveResponse(res, raw);
  } else if (o.provider === "openai") {
    const key = requireKey("openai");
    const instr = [o.instructions, o.emotion ? `Emotion: ${o.emotion}.` : "", o.language ? `Speak in ${o.language === "es" ? "Spanish (Spain)" : o.language === "en" ? "English" : o.language}.` : ""].filter(Boolean).join(" ");
    const res = await postJson("https://api.openai.com/v1/audio/speech", { Authorization: `Bearer ${key}` }, {
      model: "gpt-4o-mini-tts", voice: o.voice || "alloy", input: o.text, response_format: "wav", ...(instr ? { instructions: instr } : {}),
    });
    await saveResponse(res, raw);
  } else throw new Error(`Unknown voice provider "${o.provider}"`);
  try {
    await postProcessVoice(tools, raw, outWav, o.pitch, o.effect);
  } finally {
    fs.rmSync(raw, { force: true });
  }
  return {};
}

/** Speak many lines. Local neural engines run as one batch per provider (model loaded once); others one by one. */
export async function speakBatch(jobs: { o: SpeakOptions; out: string }[]): Promise<{ out: string; ok: boolean; error?: string; license?: string; commercial?: boolean | "check"; attribution?: string }[]> {
  const tools = detectTools();
  const results = new Map<string, { out: string; ok: boolean; error?: string; license?: string; commercial?: boolean | "check"; attribution?: string }>();
  for (const prov of LOCAL_VOICE_PROVIDERS) {
    const mine = jobs.filter((j) => j.o.provider === prov);
    if (!mine.length) continue;
    const raws = mine.map(() => tmpFile(".wav"));
    try {
      const res = await speakLocal(mine.map((j, i) => ({
        provider: prov, text: j.o.text, out: raws[i], voice: j.o.voice, language: j.o.language, emotion: j.o.emotion, rate: j.o.rate, exaggeration: j.o.exaggeration, seed: j.o.seed,
      })));
      for (let i = 0; i < mine.length; i++) {
        const r = res[i];
        if (r.ok) {
          try { await postProcessVoice(tools, raws[i], mine[i].out, mine[i].o.pitch, mine[i].o.effect); }
          catch (e) { results.set(mine[i].out, { out: mine[i].out, ok: false, error: String(e) }); continue; }
        }
        results.set(mine[i].out, { ...r, out: mine[i].out });
      }
    } finally {
      for (const r of raws) fs.rmSync(r, { force: true });
    }
  }
  for (const j of jobs) {
    if (results.has(j.out)) continue;
    try { await speak(j.o, j.out); results.set(j.out, { out: j.out, ok: true }); }
    catch (e) { results.set(j.out, { out: j.out, ok: false, error: e instanceof Error ? e.message : String(e) }); }
  }
  return jobs.map((j) => results.get(j.out)!);
}

export interface VerifiedResult { out: string; ok: boolean; error?: string; license?: string; commercial?: boolean | "check"; attribution?: string; check?: { heard: string; accuracy: number; ok: boolean; takes: number } }

/** speakBatch + Whisper check; lines that do not match are re-recorded with new seeds (stochastic engines) and the best take is kept. */
export async function speakVerified(jobs: { o: SpeakOptions; out: string }[], opts: { verify: boolean; retries?: number; threshold?: number }): Promise<VerifiedResult[]> {
  const res: VerifiedResult[] = await speakBatch(jobs);
  if (!opts.verify) return res;
  const thr = opts.threshold ?? 0.8;
  const okIdx = res.map((r, i) => (r.ok ? i : -1)).filter((i) => i >= 0);
  if (!okIdx.length) return res;
  const first = await verifySpeech(okIdx.map((i) => ({ file: jobs[i].out, text: jobs[i].o.text, language: jobs[i].o.language })));
  okIdx.forEach((i, k) => (res[i].check = { heard: first[k].heard, accuracy: first[k].accuracy, ok: first[k].accuracy >= thr, takes: 1 }));
  const stochastic = new Set(["chatterbox", "elevenlabs", "openai", "piper"]);
  for (let attempt = 1; attempt <= (opts.retries ?? 2); attempt++) {
    const redo = okIdx.filter((i) => !res[i].check!.ok && stochastic.has(jobs[i].o.provider));
    if (!redo.length) break;
    const tries = redo.map((i) => ({ o: { ...jobs[i].o, seed: (jobs[i].o.seed ?? 0) + attempt * 7919 + i }, out: tmpFile(".wav") }));
    const rr = await speakBatch(tries);
    const good = tries.filter((_, k) => rr[k].ok);
    const checks = good.length ? await verifySpeech(good.map((t) => ({ file: t.out, text: t.o.text, language: t.o.language }))) : [];
    redo.forEach((i, k) => {
      const c = checks.find((x) => x.file === tries[k].out);
      res[i].check!.takes++;
      if (c && c.accuracy > res[i].check!.accuracy) {
        fs.copyFileSync(tries[k].out, jobs[i].out);
        res[i].check = { heard: c.heard, accuracy: c.accuracy, ok: c.accuracy >= thr, takes: res[i].check!.takes };
      }
      fs.rmSync(tries[k].out, { force: true });
    });
  }
  return res;
}

// ------------------------------------------------------------------ Analysis

/** Loop seam of a PCM/float WAV: the last→first sample jump (dBFS) and whether it stands out from the local
 *  sample-to-sample motion (a real click) — noisy drums at the downbeat are not a click. */
function wavSeam(file: string): { db: number; click: boolean } | undefined {
  if (!/\.wav$/i.test(file)) return undefined;
  try {
    const b = fs.readFileSync(file);
    if (b.toString("ascii", 0, 4) !== "RIFF") return undefined;
    let p = 12, fmt = 1, ch = 2, bits = 16, data = -1, len = 0, sr = 44100;
    while (p + 8 <= b.length) {
      const id = b.toString("ascii", p, p + 4), size = b.readUInt32LE(p + 4);
      if (id === "fmt ") { fmt = b.readUInt16LE(p + 8); ch = b.readUInt16LE(p + 10); sr = b.readUInt32LE(p + 12); bits = b.readUInt16LE(p + 22); if (fmt === 0xfffe) fmt = b.readUInt16LE(p + 32); }
      if (id === "data") { data = p + 8; len = Math.min(size, b.length - data); break; }
      p += 8 + size + (size & 1);
    }
    if (data < 0) return undefined;
    const bps = bits / 8, frame = bps * ch, frames = Math.floor(len / frame);
    const win = Math.min(Math.floor(sr * 0.01), Math.floor(frames / 4));
    if (win < 4) return undefined;
    const rd = (f: number, c: number) => { const o = data + f * frame + c * bps; return fmt === 3 ? b.readFloatLE(o) : bits === 16 ? b.readInt16LE(o) / 32768 : bits === 24 ? b.readIntLE(o, 3) / 8388608 : bits === 32 ? b.readInt32LE(o) / 2147483648 : (b[o] - 128) / 128; };
    let worst = 0, click = false;
    for (let c = 0; c < ch; c++) {
      const jump = Math.abs(rd(frames - 1, c) - rd(0, c));
      let local = 0;
      for (let i = 1; i < win; i++) local = Math.max(local, Math.abs(rd(i, c) - rd(i - 1, c)), Math.abs(rd(frames - i, c) - rd(frames - i - 1, c)));
      worst = Math.max(worst, jump);
      if (jump > 0.02 && jump > 3 * local) click = true;
    }
    return { db: worst > 0 ? +(20 * Math.log10(worst)).toFixed(1) : -120, click };
  } catch { return undefined; }
}

export interface AudioAnalysis {
  file: string; seconds: number; sampleRate?: number; channels?: number;
  integratedLufs?: number; truePeakDb?: number; loudnessRange?: number; peakDb?: number; rmsDb?: number;
  silences: { start: number; end: number }[]; leadingSilence: number; trailingSilence: number;
  loopSeamDb?: number; clipping: boolean; issues: string[]; image?: string;
}

/** Loudness (EBU R128), peaks, silences and loop seam of an audio file, plus a waveform+spectrogram PNG. */
export async function analyzeAudio(tools: ToolPaths, file: string, opts: { type?: string; image?: string } = {}): Promise<AudioAnalysis> {
  const ff = requireTool(tools, "ffmpeg", "ffmpeg is required");
  const probe = await run(ff, ["-hide_banner", "-i", file], { timeoutMs: 30_000 });
  const dur = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe.stderr);
  const seconds = dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : 0;
  const sr = /(\d+) Hz/.exec(probe.stderr);
  const ch = /Hz, (mono|stereo|(\d+) channels)/.exec(probe.stderr);
  const r = await run(ff, ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true,astats=metadata=0:reset=0,silencedetect=noise=-50dB:d=0.25", "-f", "null", "-"], { timeoutMs: 120_000 });
  const t = r.stderr;
  const num = (re: RegExp) => { const m = re.exec(t); return m ? parseFloat(m[1]) : undefined; };
  const summary = t.slice(t.lastIndexOf("Summary:"));
  const integratedLufs = (() => { const m = /I:\s+(-?[\d.]+) LUFS/.exec(summary); return m ? +m[1] : undefined; })();
  const loudnessRange = (() => { const m = /LRA:\s+(-?[\d.]+) LU/.exec(summary); return m ? +m[1] : undefined; })();
  const truePeakDb = (() => { const m = /Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary); return m && m[1] !== "-inf" ? +m[1] : undefined; })();
  const overall = t.slice(t.lastIndexOf("Overall"));
  const peakDb = (() => { const m = /Peak level dB:\s+(-?[\d.]+|-inf)/.exec(overall); return m && m[1] !== "-inf" ? +m[1] : undefined; })();
  const rmsDb = (() => { const m = /RMS level dB:\s+(-?[\d.]+|-inf)/.exec(overall); return m && m[1] !== "-inf" ? +m[1] : undefined; })();
  const silences: { start: number; end: number }[] = [];
  const reS = /silence_start: (-?[\d.]+)/g, reE = /silence_end: (-?[\d.]+)/g;
  let ms: RegExpExecArray | null;
  const starts: number[] = []; const ends: number[] = [];
  while ((ms = reS.exec(t))) starts.push(Math.max(0, +ms[1]));
  while ((ms = reE.exec(t))) ends.push(+ms[1]);
  starts.forEach((s, i) => silences.push({ start: +s.toFixed(3), end: +(ends[i] ?? seconds).toFixed(3) }));
  const leadingSilence = silences.length && silences[0].start <= 0.01 ? silences[0].end : 0;
  const last = silences[silences.length - 1];
  const trailingSilence = last && Math.abs(last.end - seconds) < 0.05 ? +(seconds - last.start).toFixed(3) : 0;
  // loop seam: jump between the last and first sample (a discontinuity clicks when the file loops)
  let loopSeamDb: number | undefined;
  const seam = wavSeam(file);
  if (seam !== undefined) loopSeamDb = seam.db;
  const clipping = (peakDb ?? -99) >= -0.05 || (truePeakDb ?? -99) > 0.5;
  const issues: string[] = [];
  const type = opts.type || "";
  if (clipping) issues.push("Clipping: peak at 0 dBFS — lower the gain / normalize to -1 dBTP.");
  if (integratedLufs !== undefined) {
    const target = type === "music" ? [-20, -12] : type === "voice" ? [-23, -14] : type === "sfx" ? [-24, -8] : [-26, -8];
    if (integratedLufs < target[0]) issues.push(`Quiet: ${integratedLufs} LUFS (typical ${type || "game audio"} ${target[0]}..${target[1]} LUFS).`);
    if (integratedLufs > target[1]) issues.push(`Loud: ${integratedLufs} LUFS (typical ${type || "game audio"} ${target[0]}..${target[1]} LUFS).`);
  }
  if (type === "voice" && leadingSilence > 0.4) issues.push(`Voice starts after ${leadingSilence.toFixed(2)} s of silence — trim it so lines feel responsive.`);
  if (type === "sfx" && leadingSilence > 0.05) issues.push(`SFX has ${leadingSilence.toFixed(2)} s of leading silence — it will feel late.`);
  if (type === "music" && seam?.click) issues.push(`Loop seam discontinuity of ${loopSeamDb} dBFS between the last and first sample — it will click when looping (add a short crossfade).`);
  if (type === "music" && trailingSilence > 0.5) issues.push(`${trailingSilence.toFixed(2)} s of silence at the end — a gap when looping.`);
  let image: string | undefined;
  if (opts.image) {
    await run(ff, ["-y", "-hide_banner", "-i", file, "-filter_complex",
      "[0:a]aformat=channel_layouts=mono,asplit=2[a][b];[a]showwavespic=s=1200x220:colors=0x6fb7ff[w];[b]showspectrumpic=s=1200x300:legend=0:color=intensity:scale=log[s];[w][s]vstack[out]",
      "-map", "[out]", "-frames:v", "1", opts.image], { timeoutMs: 60_000 });
    if (fs.existsSync(opts.image)) image = opts.image;
  }
  return {
    file, seconds: +seconds.toFixed(3), sampleRate: sr ? +sr[1] : undefined, channels: ch ? (ch[1] === "mono" ? 1 : ch[1] === "stereo" ? 2 : +ch[2]) : undefined,
    integratedLufs, truePeakDb, loudnessRange, peakDb, rmsDb, silences: silences.slice(0, 20), leadingSilence, trailingSilence, loopSeamDb, clipping, issues, image,
  };
}

// ------------------------------------------------------------------ Music & SFX (prompt based)

/** Turn a generated track into a seamless game loop: trims leading/trailing silence, cuts to a whole number of bars
 *  when the tempo is known, and crossfades the continuation past the cut into the start (equal power). */
export function makeSeamlessLoop(file: string, o: { bpm?: number; beatsPerBar?: number; crossfade?: number } = {}): { seconds: number; bars?: number } {
  const w = readWav(file);
  const sr = w.sampleRate, ch = w.channels, n = ch[0].length;
  const thr = 0.0056; // -45 dBFS
  const loud = (i: number) => ch.some((c) => Math.abs(c[i]) > thr);
  let start = 0; while (start < n - 1 && !loud(start)) start++;
  let end = n - 1; while (end > start && !loud(end)) end--;
  start = Math.max(0, start - Math.round(0.005 * sr));
  const beat = o.bpm ? 60 / o.bpm : 0;
  const xf = Math.round((o.crossfade ?? (beat ? Math.min(beat, 0.75) : 1.5)) * sr);
  const avail = end - start - xf;
  if (avail < sr * 2) throw new Error("Track too short to loop");
  let len = avail, bars: number | undefined;
  if (beat) {
    const bar = beat * (o.beatsPerBar ?? 4) * sr;
    const nb = Math.floor(avail / bar);
    if (nb >= 2) { bars = nb; len = Math.round(nb * bar); }
  }
  const out = ch.map((c) => {
    const o2 = c.slice(start, start + len);
    for (let i = 0; i < xf; i++) {
      const t = i / xf;
      o2[i] = c[start + i] * Math.sin(t * Math.PI / 2) + c[start + len + i] * Math.cos(t * Math.PI / 2);
    }
    return o2;
  });
  writeWav(file, out, sr);
  return { seconds: len / sr, bars };
}

/** Integrated loudness (EBU R128) and sample peak of a file. */
export async function measureLoudness(file: string): Promise<{ lufs?: number; peak: number }> {
  const ff = requireTool(detectTools(), "ffmpeg", "ffmpeg is required");
  const r = await run(ff, ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128", "-f", "null", "-"], { timeoutMs: 120_000 });
  const m = /I:\s+(-?[\d.]+) LUFS/.exec(r.stderr.slice(r.stderr.lastIndexOf("Summary:")));
  let peak = 0;
  for (const c of readWav(file).channels) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > peak) peak = v; }
  return { lufs: m ? +m[1] : undefined, peak };
}

/** Gain a WAV (and companions such as stems, by the same amount) to a loudness target, never above -1 dBFS peak. */
export async function normalizeLoudness(file: string, targetLufs: number, companions: string[] = []): Promise<{ lufs?: number; gainDb: number }> {
  const { lufs, peak } = await measureLoudness(file);
  if (lufs === undefined || !isFinite(lufs) || peak <= 0) return { lufs, gainDb: 0 };
  let gainDb = targetLufs - lufs;
  const maxGainDb = 20 * Math.log10(0.89 / peak);
  if (gainDb > maxGainDb + 0.5) {
    // peaky material (drums, transients): gain + transparent limiting (at most 6 dB of limiting)
    gainDb = Math.min(gainDb, maxGainDb + 6);
    const tmp = tmpFile(".wav");
    const sr = readWav(file).sampleRate;
    await ffmpeg(detectTools(), ["-i", file, "-af", `volume=${gainDb.toFixed(2)}dB,alimiter=limit=0.89:attack=3:release=60:level=false:asc=true,aresample=${sr}`, "-c:a", "pcm_s16le", tmp]);
    fs.copyFileSync(tmp, file);
    fs.rmSync(tmp, { force: true });
    const g = Math.pow(10, gainDb / 20);
    for (const f of companions) {
      if (!fs.existsSync(f)) continue;
      const w = readWav(f);
      for (const c of w.channels) for (let i = 0; i < c.length; i++) c[i] = Math.max(-0.99, Math.min(0.99, c[i] * g));
      writeWav(f, w.channels, w.sampleRate);
    }
    return { lufs: (await measureLoudness(file)).lufs, gainDb: +gainDb.toFixed(1) };
  }
  gainDb = Math.min(gainDb, maxGainDb);
  if (Math.abs(gainDb) < 0.1) return { lufs, gainDb: 0 };
  const g = Math.pow(10, gainDb / 20);
  for (const f of [file, ...companions]) {
    if (!fs.existsSync(f)) continue;
    const w = readWav(f);
    for (const c of w.channels) for (let i = 0; i < c.length; i++) c[i] *= g;
    writeWav(f, w.channels, w.sampleRate);
  }
  return { lufs: +(lufs + gainDb).toFixed(1), gainDb: +gainDb.toFixed(1) };
}

// ------------------------------------------------------------------ ACE-Step 1.5 (local REST server)

const ACE_PORT = () => +(process.env.GAMEFORGE_ACESTEP_PORT || 8019);
const aceUrl = (p: string) => `http://127.0.0.1:${ACE_PORT()}${p}`;

async function aceHealthy(): Promise<boolean> {
  try { const r = await fetch(aceUrl("/health"), { signal: AbortSignal.timeout(3000) }); return r.ok; } catch { return false; }
}

/** Starts the ACE-Step API server in the background (stays up for later calls; first start downloads models). */
export async function ensureAceStep(): Promise<void> {
  if (await aceHealthy()) return;
  requireVram("ACE-Step music generation", 6000, 4000);
  if (!isInstalled("acestep")) throw new Error('ACE-Step is not installed. Run audio_setup with install:"acestep" (free, MIT, ~10 GB, NVIDIA GPU recommended).');
  const dir = ACESTEP_DIR();
  const py = path.join(dir, ".venv", "Scripts", "python.exe");
  const log = path.join(gfToolsDir(), "logs", "acestep_server.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, "a");
  const child = spawn(py, ["-m", "acestep.api_server"], {
    cwd: dir, detached: true, windowsHide: true, stdio: ["ignore", fd, fd],
    env: {
      ...process.env, PYTHONIOENCODING: "utf-8", ACESTEP_API_PORT: String(ACE_PORT()), ACESTEP_API_HOST: "127.0.0.1",
      ACESTEP_CONFIG_PATH: process.env.ACESTEP_CONFIG_PATH || "acestep-v15-turbo",
      ACESTEP_LM_MODEL_PATH: process.env.ACESTEP_LM_MODEL_PATH || "acestep-5Hz-lm-0.6B",
      ACESTEP_LM_BACKEND: process.env.ACESTEP_LM_BACKEND || "pt",
      ACESTEP_OFFLOAD_TO_CPU: process.env.ACESTEP_OFFLOAD_TO_CPU || "true",
    },
  });
  child.unref();
  fs.closeSync(fd);
  if (child.pid) fs.writeFileSync(path.join(gfToolsDir(), "logs", "acestep_server.pid"), String(child.pid), "utf8");
  const t0 = Date.now();
  while (Date.now() - t0 < 240_000) {
    await new Promise((r) => setTimeout(r, 3000));
    if (await aceHealthy()) return;
    if (child.exitCode !== null) break;
  }
  throw new Error(`ACE-Step server did not start. See ${log}`);
}

/** Stop the background ACE-Step server (frees GPU/RAM). Returns true if one was running. */
export async function stopAceStep(): Promise<boolean> {
  const pidFile = path.join(gfToolsDir(), "logs", "acestep_server.pid");
  let stopped = false;
  if (fs.existsSync(pidFile)) {
    const pid = +fs.readFileSync(pidFile, "utf8");
    if (process.platform === "win32") stopped = (await run("taskkill", ["/PID", String(pid), "/T", "/F"], { timeoutMs: 20_000 })).code === 0;
    else { try { process.kill(pid); stopped = true; } catch { /* gone */ } }
    fs.rmSync(pidFile, { force: true });
  }
  // fallback: a server started some other way — only if the port really answers as ACE-Step
  if (!stopped && process.platform === "win32") {
    try {
      const h = (await (await fetch(aceUrl("/health"), { signal: AbortSignal.timeout(3000) })).json()) as { data?: { service?: string } };
      if (/ACE-Step/i.test(h.data?.service || "")) {
        const ns = await run("netstat", ["-ano", "-p", "TCP"], { timeoutMs: 20_000 });
        const line = ns.stdout.split(/\r?\n/).find((l) => l.includes(`127.0.0.1:${ACE_PORT()} `) && /LISTENING/.test(l));
        const pid = line?.trim().split(/\s+/).pop();
        if (pid && /^\d+$/.test(pid)) stopped = (await run("taskkill", ["/PID", pid, "/T", "/F"], { timeoutMs: 20_000 })).code === 0;
      }
    } catch { /* not running */ }
  }
  return stopped;
}

export interface AceOptions { lyrics?: string; bpm?: number; key?: string; timeSignature?: string; seed?: number; steps?: number; thinking?: boolean; language?: string }

async function aceGenerate(prompt: string, seconds: number, raw: string, o: AceOptions): Promise<Record<string, unknown>> {
  await ensureAceStep();
  const body: Record<string, unknown> = {
    prompt, lyrics: o.lyrics?.trim() ? o.lyrics : "[Instrumental]", audio_duration: Math.max(10, Math.min(600, seconds)),
    batch_size: 1, audio_format: "wav", inference_steps: o.steps ?? 8, thinking: !!o.thinking,
    use_cot_caption: !!o.thinking, use_cot_language: !!o.thinking,
    ...(o.bpm ? { bpm: Math.round(o.bpm) } : {}), ...(o.key ? { key_scale: o.key } : {}), ...(o.timeSignature ? { time_signature: o.timeSignature } : {}),
    ...(o.language ? { vocal_language: o.language } : {}),
    ...(o.seed ? { use_random_seed: false, seed: o.seed } : {}),
  };
  const sub = (await (await postJson(aceUrl("/release_task"), {}, body)).json()) as { data?: { task_id?: string }; error?: string };
  const id = sub.data?.task_id;
  if (!id) throw new Error(`ACE-Step rejected the task: ${sub.error || JSON.stringify(sub).slice(0, 400)}`);
  const t0 = Date.now();
  while (Date.now() - t0 < 1_800_000) {
    await new Promise((r) => setTimeout(r, 2500));
    const q = (await (await postJson(aceUrl("/query_result"), {}, { task_id_list: [id] })).json()) as { data?: { status: number; result?: string }[] };
    const st = q.data?.[0];
    if (!st || st.status === 0) continue;
    if (st.status === 2) throw new Error(`ACE-Step generation failed: ${(st.result || "").slice(0, 600)}`);
    const res = (JSON.parse(st.result || "[]") as { file: string; metas?: Record<string, unknown>; seed_value?: string }[])[0];
    if (!res?.file) throw new Error("ACE-Step returned no file");
    const audio = await fetch(aceUrl(res.file));
    if (!audio.ok) throw new Error(`ACE-Step download HTTP ${audio.status}`);
    fs.writeFileSync(raw, Buffer.from(await audio.arrayBuffer()));
    return { ...(res.metas || {}), seed: res.seed_value };
  }
  throw new Error("ACE-Step timed out (30 min)");
}

export async function musicFromPrompt(provider: string, prompt: string, seconds: number, outWav: string, opts: { model?: string; seed?: number } & AceOptions = {}): Promise<Record<string, unknown> | void> {
  const tools = detectTools();
  if (provider === "acestep") {
    const raw = tmpFile(".wav");
    try {
      const info = await aceGenerate(prompt, seconds, raw, opts);
      await ffmpeg(tools, ["-i", raw, "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", outWav]);
      return info;
    } finally { fs.rmSync(raw, { force: true }); }
  }
  if (provider === "musicgen") {
    requireVram("MusicGen", 5000, 3000);
    const py = requireTool(tools, "python", 'Local MusicGen not installed. Run "Game Forge: Install Local MusicGen (GPU)" or set GAMEFORGE_PYTHON.');
    const script = path.join(pythonScriptsDir(), "musicgen", "musicgen.py");
    const r = await run(py, [script, "--prompt", prompt, "--seconds", String(seconds), "--out", outWav, "--model", opts.model || "small", "--seed", String(opts.seed ?? 0)], { timeoutMs: 1_200_000 });
    if (r.code !== 0 || !fs.existsSync(outWav)) throw new Error(`MusicGen failed: ${pyError(r.stderr, r.stdout)}`);
    return;
  }
  const raw = tmpFile(".mp3");
  if (provider === "elevenlabs") {
    const key = requireKey("elevenlabs");
    const res = await postJson("https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128", { "xi-api-key": key }, { prompt, music_length_ms: Math.round(seconds * 1000) });
    await saveResponse(res, raw);
  } else if (provider === "stability") {
    const key = requireKey("stability");
    const fd = new FormData();
    fd.append("prompt", prompt);
    fd.append("duration", String(Math.min(190, Math.max(1, Math.round(seconds)))));
    fd.append("output_format", "mp3");
    if (opts.seed) fd.append("seed", String(opts.seed));
    const res = await fetch("https://api.stability.ai/v2beta/audio/stable-audio-2/text-to-audio", { method: "POST", headers: { Authorization: `Bearer ${key}`, Accept: "audio/*" }, body: fd });
    if (!res.ok) throw new Error(`Stability audio HTTP ${res.status}: ${(await res.text()).slice(0, 800)}`);
    await saveResponse(res, raw);
  } else throw new Error(`Unknown music provider "${provider}" (use procedural via music_compose, or musicgen|elevenlabs|stability)`);
  await convertAudio(tools, raw, outWav);
  fs.rmSync(raw, { force: true });
}

export async function sfxFromPrompt(prompt: string, seconds: number | undefined, outWav: string): Promise<void> {
  const tools = detectTools();
  const key = requireKey("elevenlabs");
  const raw = tmpFile(".mp3");
  const res = await postJson("https://api.elevenlabs.io/v1/sound-generation", { "xi-api-key": key }, { text: prompt, ...(seconds ? { duration_seconds: seconds } : {}), prompt_influence: 0.4 });
  await saveResponse(res, raw);
  await convertAudio(tools, raw, outWav);
  fs.rmSync(raw, { force: true });
}

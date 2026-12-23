import fs from "node:fs";
import path from "node:path";
import { run, tmpFile, pythonScriptsDir, pyError } from "./system.js";
import { gfToolsDir, venvPython, isInstalled } from "./addons.js";

export type LocalVoiceProvider = "kokoro" | "piper" | "chatterbox";
export const LOCAL_VOICE_PROVIDERS: LocalVoiceProvider[] = ["kokoro", "piper", "chatterbox"];

// ------------------------------------------------------------------ Kokoro voices (hexgrad/Kokoro-82M VOICES.md)
const K = (lang: string, ids: string, note = "") => ids.split(" ").map((id) => ({ id, lang, gender: id[1] === "f" ? "female" : "male", note }));
export const KOKORO_VOICES = [
  ...K("en-US", "af_heart af_bella", "best quality"),
  ...K("en-US", "af_nicole af_aoede af_kore af_sarah af_nova af_sky af_alloy af_jessica af_river am_fenrir am_michael am_puck am_echo am_eric am_liam am_onyx am_adam am_santa"),
  ...K("en-GB", "bf_emma bf_isabella bf_alice bf_lily bm_george bm_fable bm_lewis bm_daniel"),
  ...K("es", "ef_dora em_alex em_santa"),
  ...K("fr", "ff_siwis"),
  ...K("it", "if_sara im_nicola"),
  ...K("pt-BR", "pf_dora pm_alex pm_santa"),
  ...K("ja", "jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo"),
  ...K("zh", "zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang"),
  ...K("hi", "hf_alpha hf_beta hm_omega hm_psi"),
];

// ------------------------------------------------------------------ Piper voices (rhasspy/piper-voices on Hugging Face)
const PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main";
const piperDir = () => path.join(gfToolsDir(), "piper-voices");

interface PiperIndexEntry {
  key: string; name: string; quality: string; num_speakers: number;
  language: { code: string; family: string; name_english: string; country_english: string };
  speaker_id_map?: Record<string, number>;
  files: Record<string, { size_bytes: number }>;
}

async function piperIndex(): Promise<Record<string, PiperIndexEntry>> {
  const f = path.join(piperDir(), "voices.json");
  const fresh = fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 7 * 86400_000;
  if (!fresh) {
    try {
      const res = await fetch(`${PIPER_BASE}/voices.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.mkdirSync(piperDir(), { recursive: true });
      fs.writeFileSync(f, await res.text(), "utf8");
    } catch (e) {
      if (!fs.existsSync(f)) throw new Error(`Cannot download the Piper voice list: ${e}`);
    }
  }
  return JSON.parse(fs.readFileSync(f, "utf8"));
}

/** Commercial-friendly if the dataset license is clearly permissive. */
export function licenseVerdict(lic: string): { commercial: boolean | "check"; license: string } {
  const l = lic.toLowerCase();
  const cc = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)/.exec(l);
  const n = cc ? (cc[1] === "publicdomain" ? "cc0" : `cc-${cc[2]}`) : l;
  if (/(^|[^a-z])nc([^a-z]|$)|by-nc|noncommercial|non-commercial|not licensed for commercial|all rights reserved|research only/.test(n)) return { commercial: false, license: lic };
  if (/cc0|public domain|(^|[^a-z])cc[- ]?by|^cc-by|(^|[^a-z])mit([^a-z]|$)|apache|bsd/.test(n)) return { commercial: true, license: lic };
  return { commercial: "check", license: lic };
}

async function piperLicense(e: PiperIndexEntry): Promise<{ commercial: boolean | "check"; license: string }> {
  const card = Object.keys(e.files).find((p) => p.endsWith("MODEL_CARD"));
  if (!card) return { commercial: "check", license: "unknown" };
  const local = path.join(piperDir(), `${e.key}.MODEL_CARD`);
  let txt = fs.existsSync(local) ? fs.readFileSync(local, "utf8") : "";
  if (!txt) {
    try {
      const res = await fetch(`${PIPER_BASE}/${card}`);
      txt = res.ok ? await res.text() : "";
      if (txt) { fs.mkdirSync(piperDir(), { recursive: true }); fs.writeFileSync(local, txt, "utf8"); }
    } catch { /* offline */ }
  }
  const m = /License:\s*(.+)/i.exec(txt);
  return licenseVerdict(m ? m[1].trim() : "unknown");
}

export async function listPiperVoices(language?: string): Promise<{ id: string; name: string; language: string; info: string }[]> {
  const idx = await piperIndex();
  const lang = language?.toLowerCase().replace("-", "_");
  return Object.values(idx)
    .filter((e) => !lang || e.language.code.toLowerCase().startsWith(lang) || e.language.family === lang)
    .map((e) => ({
      id: e.key, name: e.name, language: e.language.code,
      info: `${e.language.name_english} (${e.language.country_english}), quality ${e.quality}${e.num_speakers > 1 ? `, ${e.num_speakers} speakers (use voice "${e.key}#<n>")` : ""}`,
    }));
}

/** Downloads (once) a Piper voice and returns its .onnx path and license. voice = "es_ES-davefx-medium" or "en_US-libritts-high#12". */
export async function ensurePiperVoice(voice: string): Promise<{ onnx: string; speaker?: number; license: string; commercial: boolean | "check" }> {
  const [key, spk] = voice.split("#");
  const idx = await piperIndex();
  const e = idx[key];
  if (!e) throw new Error(`Unknown Piper voice "${key}". Use voice_list provider:"piper" (optionally with language) to see voices.`);
  const files = Object.keys(e.files).filter((p) => /\.onnx(\.json)?$/.test(p));
  for (const rel of files) {
    const dst = path.join(piperDir(), path.basename(rel));
    if (fs.existsSync(dst) && fs.statSync(dst).size === e.files[rel].size_bytes) continue;
    const res = await fetch(`${PIPER_BASE}/${rel}`);
    if (!res.ok) throw new Error(`Downloading ${rel}: HTTP ${res.status}`);
    fs.mkdirSync(piperDir(), { recursive: true });
    fs.writeFileSync(dst + ".part", Buffer.from(await res.arrayBuffer()));
    fs.renameSync(dst + ".part", dst);
  }
  const onnx = path.join(piperDir(), path.basename(files.find((f) => f.endsWith(".onnx"))!));
  let speaker: number | undefined;
  if (spk !== undefined) speaker = /^\d+$/.test(spk) ? +spk : e.speaker_id_map?.[spk];
  const lic = await piperLicense(e);
  return { onnx, speaker, ...lic };
}

// ------------------------------------------------------------------ Emotion -> engine parameters

const SPEED: Record<string, number> = { excited: 1.1, angry: 1.06, happy: 1.04, scared: 1.12, sad: 0.9, tired: 0.86, calm: 0.95, whisper: 0.92 };
const EXAGGERATION: Record<string, number> = { angry: 0.95, excited: 0.85, scared: 0.8, happy: 0.65, sad: 0.6, tired: 0.35, calm: 0.35, whisper: 0.3 };

export interface LocalJob {
  provider: LocalVoiceProvider;
  text: string;
  out: string;
  voice?: string;
  language?: string;
  emotion?: string;
  rate?: number; // -10..10 -> speed
  exaggeration?: number;
  seed?: number;
}

export function localLicense(provider: LocalVoiceProvider, voiceLicense?: string): string {
  if (provider === "kokoro") return "Kokoro-82M (Apache 2.0): free for commercial use.";
  if (provider === "chatterbox") return "Chatterbox (Resemble AI, MIT): free for commercial use; output carries an inaudible Perth watermark. Only clone voices you have the rights to.";
  return `Piper voice — dataset license: ${voiceLicense || "see the voice MODEL_CARD"}.`;
}

/** Run local neural TTS for many lines in one Python process (the model loads once). */
export async function speakLocal(jobs: LocalJob[]): Promise<{ out: string; ok: boolean; error?: string; license: string; commercial?: boolean | "check"; attribution?: string }[]> {
  if (!jobs.length) return [];
  const provider = jobs[0].provider;
  if (!isInstalled(provider)) throw new Error(`Voice engine "${provider}" is not installed. Run audio_setup with install:"${provider}" (free, local).`);
  const py = venvPython("tts");
  if (!py) throw new Error("Game Forge TTS environment missing. Run audio_setup install:" + provider);
  const lic: Record<string, { license: string; commercial: boolean | "check"; attribution?: string }> = {};
  const items = [];
  for (const j of jobs) {
    const speed = Math.max(0.5, Math.min(2, (SPEED[j.emotion || ""] ?? 1) * (1 + (j.rate ?? 0) / 20)));
    const it: Record<string, unknown> = { text: j.text, out: j.out, language: j.language || "en", speed, seed: j.seed };
    if (provider === "piper") {
      const v = await ensurePiperVoice(j.voice || defaultPiperVoice(j.language));
      it.voice = v.onnx; it.speaker = v.speaker;
      const needsCredit = v.commercial === true && !/cc0|public ?domain|publicdomain/i.test(v.license);
      lic[j.out] = { license: localLicense("piper", v.license), commercial: v.commercial, attribution: needsCredit ? `Voice: Piper "${(j.voice || defaultPiperVoice(j.language)).split("#")[0]}" (rhasspy/piper-voices), dataset license ${v.license}` : undefined };
    } else if (provider === "chatterbox") {
      // a trailing ellipsis makes Chatterbox ramble on (hallucinated words): end on a period, pause inside with a comma
      it.text = j.text.replace(/(\.{3}|…)\s*$/u, ".").replace(/(\.{3}|…)/gu, ",");
      it.voice = j.voice || "";
      if (j.voice && !fs.existsSync(j.voice)) throw new Error(`Chatterbox reference clip not found: ${j.voice}. Give a 5-15 s WAV of the target voice (same language as the line), or leave voice empty for the default voice.`);
      const ex = j.exaggeration ?? EXAGGERATION[j.emotion || ""] ?? 0.5;
      it.exaggeration = ex;
      it.cfg_weight = ex >= 0.7 ? 0.3 : 0.5;
    } else {
      it.voice = j.voice || (j.language?.startsWith("es") ? "ef_dora" : "af_heart");
    }
    items.push(it);
  }
  const jobFile = tmpFile(".json");
  fs.writeFileSync(jobFile, JSON.stringify({ provider, items }), "utf8");
  try {
    const r = await run(py, [path.join(pythonScriptsDir(), "tts", "gf_tts.py"), jobFile], {
      timeoutMs: 600_000 + items.length * 60_000, env: { PYTHONIOENCODING: "utf-8", HF_HUB_DISABLE_SYMLINKS_WARNING: "1" },
    });
    const res = jobs.map((j) => {
      const okLine = r.stdout.split(/\r?\n/).find((l) => l.startsWith("GF_OK ") && l.slice(6).trim() === j.out);
      const errLine = r.stdout.split(/\r?\n/).find((l) => l.startsWith("GF_ERR ") && l.slice(7).startsWith(j.out));
      const ok = !!okLine && fs.existsSync(j.out);
      return { out: j.out, ok, error: ok ? undefined : errLine ? errLine.slice(8 + j.out.length) : pyError(r.stderr, r.stdout), license: lic[j.out]?.license ?? localLicense(provider), commercial: lic[j.out]?.commercial ?? true, attribution: lic[j.out]?.attribution };
    });
    return res;
  } finally {
    fs.rmSync(jobFile, { force: true });
  }
}

export function defaultPiperVoice(language?: string): string {
  const l = (language || "en").toLowerCase();
  if (l.startsWith("es-mx")) return "es_MX-claude-high";
  if (l.startsWith("es")) return "es_ES-davefx-medium";
  if (l.startsWith("en-gb")) return "en_GB-cori-high";
  if (l.startsWith("fr")) return "fr_FR-siwis-medium";
  if (l.startsWith("de")) return "de_DE-thorsten-high";
  if (l.startsWith("it")) return "it_IT-paola-medium";
  return "en_US-joe-medium"; // CC0 (several popular en_US voices are non-commercial)
}

// ------------------------------------------------------------------ Whisper verification

const NUM: Record<string, string> = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", twenty: "20", hundred: "100",
  cero: "0", uno: "1", una: "1", un: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6", siete: "7", ocho: "8", nueve: "9", diez: "10", once: "11", doce: "12", veinte: "20", cien: "100",
};
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean).map((w) => NUM[w] ?? w);

/** Phrases Whisper is known to invent on music/silence (training-data subtitles credits). */
const WHISPER_HALLUCINATIONS = /(subt[ií]tulos (realizados|creados) por la comunidad de amara\.org|subt[ií]tulos por la comunidad de amara\.org|amara\.org|thank(s| you) for watching[.!]?|gracias por ver( el v[ií]deo)?[.!]?|subtitles by [^.]+\.?|¡?suscr[ií]bete[^.!]*[.!]?)/giu;
export const cleanTranscript = (t: string) => t.replace(WHISPER_HALLUCINATIONS, " ").replace(/\s+/g, " ").trim();

/** Word accuracy 0..1 between the intended line and what Whisper heard (1 - word edit distance / words). */
export function wordAccuracy(expected: string, heard: string): number {
  const a = norm(expected), b = norm(heard);
  if (!a.length) return b.length ? 0 : 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const sub = a[i - 1] === b[j - 1] ? 0 : (a[i - 1].length > 3 && b[j - 1].length > 3 && (a[i - 1].startsWith(b[j - 1].slice(0, 4)) || b[j - 1].startsWith(a[i - 1].slice(0, 4))) ? 0.5 : 1);
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + sub);
    }
  return Math.max(0, +(1 - d[a.length][b.length] / a.length).toFixed(3));
}

/** Transcribe WAVs with Whisper (local, in the TTS environment) and score them against the intended text. */
export async function verifySpeech(items: { file: string; text: string; language?: string }[]): Promise<{ file: string; heard: string; accuracy: number; ok: boolean }[]> {
  const py = venvPython("tts");
  if (!py) throw new Error('Speech check needs the local TTS environment: run audio_setup install:"kokoro" (or piper/chatterbox).');
  const jobFile = tmpFile(".json");
  fs.writeFileSync(jobFile, JSON.stringify({ provider: "transcribe", items: items.map((i) => ({ file: i.file, language: i.language })) }), "utf8");
  try {
    const r = await run(py, [path.join(pythonScriptsDir(), "tts", "gf_tts.py"), jobFile], { timeoutMs: 600_000 + items.length * 30_000, env: { PYTHONIOENCODING: "utf-8" } });
    const heard = new Map<string, string>();
    for (const l of r.stdout.split(/\r?\n/)) if (l.startsWith("GF_TEXT ")) { const j = JSON.parse(l.slice(8)); heard.set(j.file, j.text); }
    const errs = r.stdout.split(/\r?\n/).filter((l) => l.startsWith("GF_ERR "));
    if (!heard.size) throw new Error(`Whisper failed: ${errs.length ? errs.join("\n").slice(0, 1500) : pyError(r.stderr, r.stdout)}`);
    return items.map((i) => {
      const h = cleanTranscript(heard.get(i.file) ?? "");
      const accuracy = wordAccuracy(i.text, h);
      return { file: i.file, heard: h, accuracy, ok: accuracy >= 0.8 };
    });
  } finally {
    fs.rmSync(jobFile, { force: true });
  }
}

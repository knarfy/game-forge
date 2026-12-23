import { SR, writeWav, writeMidi, normalize, softClip, type MidiNote } from "./wav.js";
import {
  rng, mtof, renderNote, renderDrum, reverb, mixInto, Biquad, GM_PROGRAM, GM_DRUM, synthVoice,
  type Instrument, type DrumHit,
} from "./synth.js";

export const MODES: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic_major: [0, 2, 4, 7, 9],
  pentatonic_minor: [0, 3, 5, 7, 10],
};

export const DRUM_STYLES = ["none", "basic", "rock", "electronic", "march", "waltz", "ambient", "epic", "bossa", "chiptune"] as const;
export type DrumStyle = (typeof DRUM_STYLES)[number];

export interface Parts {
  melody: Instrument;
  chords: Instrument;
  bass: Instrument;
  arp: Instrument;
  drums: DrumStyle;
}

export interface Section {
  name: string;
  bars: number;
  /** One entry per bar (cycled). An entry may hold several chords split evenly, e.g. "Am F". Roman numerals (i, VI, bVII, V7) or names (Am, Fmaj7, G/B). */
  chords: string[];
  intensity?: number; // 0..1
  /** Optional explicit melody: "E5:1 D5:0.5 C5:0.5 R:1" (note:beats, R = rest). Cycled/truncated to section length. */
  melody?: string;
  parts?: Partial<Parts>;
}

export interface Composition {
  title: string;
  bpm: number;
  key: string;
  mode: keyof typeof MODES | string;
  beatsPerBar?: number;
  parts: Parts;
  sections: Section[];
  arrangement?: string[];
  seed?: number;
  loop?: boolean;
  reverb?: number; // 0..1
  swing?: number; // 0..1
  melodyOctave?: number; // default 5
}

const NOTE_INDEX: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function pc(name: string): number {
  const m = /^([A-Ga-g])([#b]?)$/.exec(name.trim());
  if (!m) throw new Error(`Bad note name "${name}"`);
  return (NOTE_INDEX[m[1].toUpperCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + 12) % 12;
}

export function noteToMidi(n: string): number {
  const m = /^([A-Ga-g][#b]?)(-?\d)$/.exec(n.trim());
  if (!m) throw new Error(`Bad note "${n}" (use e.g. C#5)`);
  return pc(m[1]) + 12 * (parseInt(m[2]) + 1);
}

const QUALITIES: Record<string, number[]> = {
  "": [0, 4, 7], m: [0, 3, 7], min: [0, 3, 7], dim: [0, 3, 6], "°": [0, 3, 6], aug: [0, 4, 8], "+": [0, 4, 8],
  "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10], dim7: [0, 3, 6, 9],
  sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 4, 7, 14], "9": [0, 4, 7, 10, 14], m9: [0, 3, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14], "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], "5": [0, 7],
};

interface Chord { root: number; tones: number[]; bass: number }

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];

export function parseChord(sym: string, keyPc: number, scale: number[]): Chord {
  const s = sym.trim();
  const rm = /^([b#]?)(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)(.*)$/.exec(s);
  if (rm) {
    const deg = ROMAN.indexOf(rm[2].toUpperCase());
    const sc = scale.length === 7 ? scale : MODES.major;
    const root = (keyPc + sc[deg] + (rm[1] === "b" ? -1 : rm[1] === "#" ? 1 : 0) + 12) % 12;
    const upper = rm[2] === rm[2].toUpperCase();
    let suffix = rm[3];
    let base: number[];
    if (/^(°|dim)/.test(suffix)) { base = suffix.includes("7") ? QUALITIES.dim7 : QUALITIES.dim; suffix = ""; }
    else if (/^(\+|aug)/.test(suffix)) { base = QUALITIES.aug; suffix = ""; }
    else base = upper ? QUALITIES[""] : QUALITIES.m;
    let tones = base;
    if (suffix === "7") tones = upper ? QUALITIES["7"] : QUALITIES.m7;
    else if (suffix === "maj7") tones = QUALITIES.maj7;
    else if (suffix === "9") tones = upper ? QUALITIES["9"] : QUALITIES.m9;
    else if (suffix && QUALITIES[suffix]) tones = QUALITIES[suffix];
    return { root, tones, bass: root };
  }
  const am = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(s);
  if (!am) throw new Error(`Cannot parse chord "${sym}"`);
  const root = pc(am[1]);
  const q = QUALITIES[am[2]] ?? (am[2].startsWith("m") ? QUALITIES.m : null);
  if (!q) throw new Error(`Unknown chord quality "${am[2]}" in "${sym}"`);
  return { root, tones: q, bass: am[3] ? pc(am[3]) : root };
}

interface Ev { part: "melody" | "chords" | "bass" | "arp"; inst: Instrument; start: number; dur: number; midi: number; vel: number }
interface DrumEv { hit: DrumHit; start: number; vel: number }

const RHYTHMS4: Record<string, number[][]> = {
  low: [[4], [2, 2], [3, 1], [2, 1, 1], [1, 1, 2]],
  mid: [[1, 1, 1, 1], [1.5, 0.5, 2], [2, 1, 1], [1, 0.5, 0.5, 2], [1.5, 0.5, 1, 1]],
  high: [[0.5, 0.5, 0.5, 0.5, 1, 1], [1, 0.5, 0.5, 1, 1], [0.75, 0.25, 1, 0.5, 0.5, 1], [0.5, 0.5, 1, 0.5, 0.5, 1]],
};
const RHYTHMS3: Record<string, number[][]> = {
  low: [[3], [2, 1]],
  mid: [[1, 1, 1], [2, 1], [1.5, 0.5, 1]],
  high: [[1, 0.5, 0.5, 1], [0.5, 0.5, 1, 1], [0.5, 0.5, 0.5, 0.5, 1]],
};

function pickRhythm(r: () => number, bpb: number, intensity: number): number[] {
  const lib = bpb === 3 ? RHYTHMS3 : RHYTHMS4;
  const lvl = intensity < 0.35 ? "low" : intensity < 0.7 ? "mid" : "high";
  const set = lib[lvl];
  const pat = set[Math.floor(r() * set.length)];
  const sum = pat.reduce((a, b) => a + b, 0);
  return pat.map((x) => (x * bpb) / sum);
}

function scaleNotes(keyPc: number, scale: number[], lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let m = lo; m <= hi; m++) if (scale.includes((m - keyPc + 120) % 12)) out.push(m);
  return out;
}

function nearest(arr: number[], target: number): number {
  return arr.reduce((b, x) => (Math.abs(x - target) < Math.abs(b - target) ? x : b), arr[0]);
}

function generateMelody(
  sec: Section, chordsPerBar: Chord[][], bpb: number, keyPc: number, scale: number[], octave: number, seed: number,
): { start: number; dur: number; midi: number; vel: number }[] {
  const r = rng(seed);
  const intensity = sec.intensity ?? 0.5;
  const pool = scaleNotes(keyPc, scale, 12 * (octave + 1) - 5, 12 * (octave + 1) + 16);
  const notes: { start: number; dur: number; midi: number; vel: number }[] = [];
  let prev = nearest(pool, 12 * (octave + 1) + keyPc + 4);
  const motifs = [pickRhythm(r, bpb, intensity), pickRhythm(r, bpb, intensity)];
  for (let bar = 0; bar < sec.bars; bar++) {
    const phrasePos = bar % 4;
    const isCadence = phrasePos === 3 || bar === sec.bars - 1;
    const cadences = bpb === 3 ? [[2, 1], [1, 2], [3]] : [[1, 3], [2, 2], [1, 1, 2], [4]];
    const rhythm = isCadence ? cadences[Math.floor(r() * cadences.length)] : motifs[phrasePos === 2 ? 1 : 0];
    let t = 0;
    for (let k = 0; k < rhythm.length; k++) {
      const d = rhythm[k];
      const beatInBar = t;
      const chordList = chordsPerBar[bar];
      const ch = chordList[Math.min(chordList.length - 1, Math.floor((beatInBar / bpb) * chordList.length))];
      const strong = beatInBar % 2 === 0;
      let target: number;
      if (isCadence && k === rhythm.length - 1) {
        const tones = pool.filter((m) => (m - ch.root + 120) % 12 === 0 || (m - (ch.root + ch.tones[1]) + 120) % 12 === 0);
        target = nearest(tones.length ? tones : pool, prev);
      } else if (strong) {
        const tones = pool.filter((m) => ch.tones.some((iv) => (m - ch.root - iv + 120) % 12 === 0));
        const cands = tones.filter((m) => Math.abs(m - prev) <= 7);
        const list = cands.length ? cands : tones;
        target = list[Math.floor(r() * list.length)];
      } else {
        const i = pool.indexOf(nearest(pool, prev));
        const step = r() < 0.7 ? (r() < 0.5 ? -1 : 1) : r() < 0.5 ? -2 : 2;
        target = pool[Math.max(0, Math.min(pool.length - 1, i + step))];
      }
      const rest = !strong && !isCadence && r() < 0.12;
      if (!rest) notes.push({ start: bar * bpb + t, dur: d * 0.95, midi: target, vel: strong ? 0.9 : 0.75 });
      prev = target;
      t += d;
    }
  }
  return notes;
}

function parseMelody(text: string, totalBeats: number): { start: number; dur: number; midi: number; vel: number }[] {
  // "|" (bar lines) and "," are allowed as visual separators.
  const toks = text.replace(/[|,]/g, " ").trim().split(/\s+/).filter(Boolean).map((tok) => {
    const [n, d] = tok.split(":");
    const dur = parseFloat(d || "1");
    if (!(dur > 0)) throw new Error(`Bad duration in melody token "${tok}" (use note:beats, e.g. E5:0.5)`);
    if (!/^r$/i.test(n)) noteToMidi(n); // validate early with a clear error
    return { n, d: dur };
  });
  if (!toks.length) return [];
  const out: { start: number; dur: number; midi: number; vel: number }[] = [];
  let t = 0, i = 0;
  while (t < totalBeats - 1e-6) {
    const { n, d } = toks[i % toks.length];
    const dur = Math.min(d, totalBeats - t);
    if (!/^r$/i.test(n)) out.push({ start: t, dur: dur * 0.95, midi: noteToMidi(n), vel: 0.85 });
    t += d;
    i++;
  }
  return out;
}

function drumPattern(style: DrumStyle, bpb: number, intensity: number, isFill: boolean, isFirst: boolean): DrumEv[] {
  const steps = bpb * 4;
  const ev: DrumEv[] = [];
  const add = (hit: DrumHit, step: number, vel: number) => ev.push({ hit, start: step / 4, vel: vel * (0.6 + 0.4 * intensity) });
  const hatEvery = intensity < 0.35 ? 4 : intensity < 0.75 ? 2 : 1;
  switch (style) {
    case "basic":
    case "chiptune":
      add("kick", 0, 1); if (bpb === 4) add("kick", 8, 0.9);
      add("snare", 4, 0.9); if (bpb === 4) add("snare", 12, 0.9);
      for (let s = 0; s < steps; s += hatEvery) add("hat", s, s % 4 === 0 ? 0.7 : 0.5);
      break;
    case "rock":
      add("kick", 0, 1); add("kick", 6, 0.8); if (bpb === 4) add("kick", 8, 1);
      add("snare", 4, 1); if (bpb === 4) add("snare", 12, 1);
      for (let s = 0; s < steps; s += Math.min(hatEvery, 2)) add("hat", s, 0.6);
      break;
    case "electronic":
      for (let s = 0; s < steps; s += 4) add("kick", s, 1);
      add("clap", 4, 0.9); if (bpb === 4) add("clap", 12, 0.9);
      for (let s = 2; s < steps; s += 4) add("openhat", s, 0.5);
      if (intensity > 0.6) for (let s = 0; s < steps; s++) if (s % 2 === 1) add("hat", s, 0.3);
      break;
    case "march":
      add("kick", 0, 1); if (bpb === 4) add("kick", 8, 0.9);
      for (const s of [0, 2, 3, 4, 6, 8, 10, 11, 12, 14]) if (s < steps) add("snare", s, s % 4 === 0 ? 0.9 : 0.5);
      break;
    case "waltz":
      add("kick", 0, 1);
      for (let b = 1; b < bpb; b++) add("hat", b * 4, 0.6);
      if (intensity > 0.5) add("rim", 4, 0.4);
      break;
    case "ambient":
      add("kick", 0, 0.5);
      for (let s = 0; s < steps; s += 2) add("shaker", s, s % 4 === 0 ? 0.4 : 0.25);
      break;
    case "epic":
      add("kick", 0, 1);
      for (const s of [0, 3, 6, 8, 10, 13]) if (s < steps) add("tom", s, s === 0 || s === 8 ? 1 : 0.7);
      if (intensity > 0.6) { add("snare", 4, 0.8); if (bpb === 4) add("snare", 12, 0.8); }
      break;
    case "bossa":
      for (const s of [0, 6, 8, 14]) if (s < steps) add("kick", s, 0.8);
      for (const s of [0, 3, 6, 10, 12]) if (s < steps) add("rim", s, 0.6);
      for (let s = 0; s < steps; s += 2) add("shaker", s, 0.35);
      break;
    default:
      break;
  }
  if (isFirst && intensity > 0.55 && style !== "ambient" && style !== "none") add("crash", 0, 0.7);
  if (isFill && intensity > 0.45 && style !== "ambient" && style !== "none" && style !== "waltz") {
    const fillHit: DrumHit = style === "epic" ? "tom" : "snare";
    for (let s = steps - 4; s < steps; s++) add(fillHit, s, 0.5 + 0.15 * (s - steps + 4));
  }
  return ev;
}

function bassLine(style: DrumStyle, chord: Chord, bar: number, bpb: number, startBeat: number, len: number, inst: Instrument, intensity: number): Ev[] {
  const root = 36 + ((chord.bass + 12) % 12) + (((chord.bass + 12) % 12) > 7 ? -12 : 0);
  const fifth = root + 7;
  const ev: Ev[] = [];
  const add = (b: number, d: number, m: number, v = 0.85) => ev.push({ part: "bass", inst, start: startBeat + b, dur: d, midi: m, vel: v * (0.7 + 0.3 * intensity) });
  if (style === "ambient" || style === "none" || intensity < 0.2) add(0, len * 0.98, root, 0.7);
  else if (style === "electronic") for (let b = 0.5; b < len; b += 1) add(b, 0.45, root + (b % 2 > 1 ? 12 : 0));
  else if (style === "rock" || style === "chiptune") for (let b = 0; b < len; b += 0.5) add(b, 0.45, b % 2 === 1.5 ? root + 12 : root, b % 1 === 0 ? 0.9 : 0.7);
  else if (style === "march" || style === "waltz") for (let b = 0; b < len; b += 1) add(b, 0.8, b % 2 === 0 ? root : fifth);
  else if (style === "bossa") { add(0, 1.4, root); if (len > 1.5) add(1.5, 0.45, fifth); if (len > 2) add(2, 1.4, fifth); if (len > 3.5) add(3.5, 0.45, root); }
  else if (style === "epic") { add(0, Math.min(1.5, len), root); if (len > 1.5) add(1.5, len - 1.6, root); }
  else { add(0, Math.min(len, 1.5) * 0.95, root); if (len > 2) add(2, (len - 2) * 0.95, len > 3 ? fifth : root); }
  return ev.filter((e) => e.start < startBeat + len);
}

function chordVoicing(ch: Chord, center = 60): number[] {
  return ch.tones.map((iv) => {
    let m = ch.root + iv + 48;
    while (m < center - 6) m += 12;
    while (m > center + 8) m -= 12;
    return m;
  }).sort((a, b) => a - b);
}

const SUSTAINED = new Set<string>(["pad", "strings", "organ", "choir", "brass", "flute"]);
const isSustained = (i: string) => SUSTAINED.has(synthVoice(i));

export interface RenderResult {
  seconds: number;
  bars: number;
  sectionsPlayed: string[];
  stems?: Record<string, string>;
}

export interface Arrangement {
  events: Ev[]; drums: DrumEv[]; totalBeats: number; bpb: number; beatSec: number; order: string[];
  /** Instrument changes per part: [beat, instrument]. */
  programs: Record<"melody" | "chords" | "bass" | "arp", [number, string][]>;
}

/** Turns a score into timed note events (shared by the synth and SoundFont renderers). */
export function arrange(comp: Composition): Arrangement {
  const bpb = comp.beatsPerBar ?? 4;
  const keyPc = pc(comp.key.replace(/m$/, ""));
  const scale = MODES[comp.mode] ?? MODES.major;
  const seed = comp.seed ?? 1;
  const beatSec = 60 / comp.bpm;
  const order = comp.arrangement?.length ? comp.arrangement : comp.sections.map((s) => s.name);
  const byName = new Map(comp.sections.map((s) => [s.name, s]));
  const events: Ev[] = [];
  const drums: DrumEv[] = [];
  const melodyCache = new Map<string, { start: number; dur: number; midi: number; vel: number }[]>();
  const programs: Arrangement["programs"] = { melody: [], chords: [], bass: [], arp: [] };
  let beat = 0;
  for (const [si, name] of order.entries()) {
    const sec = byName.get(name);
    if (!sec) throw new Error(`Arrangement references unknown section "${name}"`);
    const parts: Parts = { ...comp.parts, ...(sec.parts || {}) };
    for (const p of ["melody", "chords", "bass", "arp"] as const) {
      const list = programs[p];
      if (parts[p] !== "none" && (!list.length || list[list.length - 1][1] !== parts[p])) list.push([beat, parts[p]]);
    }
    const intensity = sec.intensity ?? 0.5;
    const chordsPerBar: Chord[][] = [];
    for (let b = 0; b < sec.bars; b++) {
      const entry = sec.chords[b % sec.chords.length];
      chordsPerBar.push(entry.split(/\s+/).filter(Boolean).map((c) => parseChord(c, keyPc, scale)));
    }
    // melody (same section name => same melody)
    if (parts.melody !== "none") {
      let mel = melodyCache.get(name);
      if (!mel) {
        mel = sec.melody
          ? parseMelody(sec.melody, sec.bars * bpb)
          : generateMelody(sec, chordsPerBar, bpb, keyPc, scale, comp.melodyOctave ?? 5, seed * 7919 + hash(name));
        melodyCache.set(name, mel);
      }
      for (const n of mel) events.push({ part: "melody", inst: parts.melody, start: beat + n.start, dur: n.dur, midi: n.midi, vel: n.vel * (0.75 + 0.25 * intensity) });
    }
    for (let b = 0; b < sec.bars; b++) {
      const barStart = beat + b * bpb;
      const list = chordsPerBar[b];
      const seg = bpb / list.length;
      list.forEach((ch, ci) => {
        const st = barStart + ci * seg;
        const voicing = chordVoicing(ch);
        if (parts.chords !== "none") {
          const sustained = isSustained(parts.chords) || parts.drums === "ambient" || parts.drums === "none";
          if (sustained) for (const m of voicing) events.push({ part: "chords", inst: parts.chords, start: st, dur: seg * 0.98, midi: m, vel: 0.55 + 0.25 * intensity });
          else {
            const hits = parts.drums === "waltz" ? [1, 2] : parts.drums === "electronic" ? [0.5, 1.5, 2.5, 3.5] : parts.drums === "rock" ? [0, 1, 2, 3] : [0, 2];
            for (const h of hits) if (h < seg) for (const m of voicing) events.push({ part: "chords", inst: parts.chords, start: st + h, dur: parts.drums === "electronic" ? 0.4 : Math.min(seg - h, 2) * 0.9, midi: m, vel: 0.5 + 0.25 * intensity });
          }
        }
        if (parts.bass !== "none") events.push(...bassLine(parts.drums, ch, b, bpb, st, seg, parts.bass, intensity));
        if (parts.arp !== "none" && intensity >= 0.45) {
          const tones = [...voicing.map((m) => m + 12), ...voicing.map((m) => m + 24)];
          const stepLen = intensity > 0.75 ? 0.25 : 0.5;
          let k = 0;
          for (let t = 0; t < seg - 1e-6; t += stepLen, k++) events.push({ part: "arp", inst: parts.arp, start: st + t, dur: stepLen * 0.9, midi: tones[k % tones.length], vel: 0.5 + 0.2 * intensity });
        }
      });
      if (parts.drums !== "none" && intensity >= 0.15)
        for (const d of drumPattern(parts.drums, bpb, intensity, b === sec.bars - 1 && si < order.length - 1, b === 0))
          drums.push({ ...d, start: barStart + d.start });
    }
    beat += sec.bars * bpb;
  }

  return { events, drums, totalBeats: beat, bpb, beatSec, order, programs };
}

export function renderComposition(comp: Composition, wavPath: string, midiPath?: string, stemsBase?: string): RenderResult {
  const { events, drums, totalBeats, bpb, beatSec, order } = arrange(comp);
  const totalSec = totalBeats * beatSec;
  const tail = comp.loop ? 0 : 2.5;
  const pad = 4; // render headroom for tails
  const len = Math.ceil((totalSec + tail + pad) * SR);
  const partNames = ["melody", "chords", "bass", "arp", "drums"] as const;
  const bufs: Record<string, [Float32Array, Float32Array]> = {};
  for (const p of partNames) bufs[p] = [new Float32Array(len), new Float32Array(len)];
  const PAN: Record<string, number> = { melody: 0.1, chords: -0.25, bass: 0, arp: 0.35, drums: 0 };
  const GAIN: Record<string, number> = { melody: 0.85, chords: 0.5, bass: 0.75, arp: 0.3, drums: 0.7 };
  const swing = (comp.swing ?? 0) * beatSec / 6;
  const toSamples = (b: number) => {
    const isOffEighth = Math.abs((b % 1) - 0.5) < 1e-6;
    return Math.round((b * beatSec + (isOffEighth ? swing : 0)) * SR);
  };
  const cache = new Map<string, Float32Array>();
  for (const e of events) {
    const key = `${e.inst}|${e.midi}|${e.dur.toFixed(3)}|${Math.round(e.vel * 10)}`;
    let buf = cache.get(key);
    if (!buf) {
      buf = renderNote(synthVoice(e.inst), mtof(e.midi), e.dur * beatSec, Math.round(e.vel * 10) / 10, e.midi * 31 + 7);
      cache.set(key, buf);
    }
    const pan = PAN[e.part];
    const g = GAIN[e.part];
    mixInto(bufs[e.part][0], buf, toSamples(e.start), g * Math.cos((pan + 1) * Math.PI / 4) * 1.41);
    mixInto(bufs[e.part][1], buf, toSamples(e.start), g * Math.sin((pan + 1) * Math.PI / 4) * 1.41);
  }
  for (const d of drums) {
    const key = `${d.hit}|${Math.round(d.vel * 10)}`;
    let buf = cache.get(key);
    if (!buf) { buf = renderDrum(d.hit, Math.round(d.vel * 10) / 10, 17); cache.set(key, buf); }
    const pan = d.hit === "hat" || d.hit === "shaker" ? 0.25 : d.hit === "tom" ? -0.2 : 0;
    mixInto(bufs.drums[0], buf, toSamples(d.start), GAIN.drums * Math.cos((pan + 1) * Math.PI / 4) * 1.41);
    mixInto(bufs.drums[1], buf, toSamples(d.start), GAIN.drums * Math.sin((pan + 1) * Math.PI / 4) * 1.41);
  }

  const L = new Float32Array(len), R = new Float32Array(len);
  for (const p of partNames) for (let i = 0; i < len; i++) { L[i] += bufs[p][0][i]; R[i] += bufs[p][1][i]; }
  const rv = comp.reverb ?? 0.35;
  if (rv > 0) {
    const sendL = new Float32Array(len), sendR = new Float32Array(len);
    for (const p of partNames) {
      const s = p === "drums" ? 0.3 : p === "bass" ? 0.1 : 1;
      for (let i = 0; i < len; i++) { sendL[i] += bufs[p][0][i] * s; sendR[i] += bufs[p][1][i] * s; }
    }
    const [wl, wr] = reverb(sendL, sendR, 0.5 + rv * 0.45, 0.35);
    for (let i = 0; i < len; i++) { L[i] += wl[i] * rv * 1.2; R[i] += wr[i] * rv * 1.2; }
  }
  const hpL = new Biquad("hp", 28), hpR = new Biquad("hp", 28);
  for (let i = 0; i < len; i++) { L[i] = hpL.process(L[i]); R[i] = hpR.process(R[i]); }

  const outLen = Math.round((totalSec + tail) * SR);
  const finalize = (a: Float32Array, b: Float32Array): [Float32Array, Float32Array] => {
    const oa = a.slice(0, outLen), ob = b.slice(0, outLen);
    if (comp.loop) {
      // wrap tails into the start so the loop is seamless
      for (let i = outLen; i < len; i++) { oa[(i - outLen) % outLen] += a[i]; ob[(i - outLen) % outLen] += b[i]; }
    } else {
      const fade = Math.round(1.5 * SR);
      for (let i = 0; i < fade; i++) { const g = 1 - i / fade; oa[outLen - fade + i] *= g; ob[outLen - fade + i] *= g; }
    }
    return [oa, ob];
  };
  const master = finalize(L, R);
  softClip(master, 1.1);
  normalize(master, 0.89);
  writeWav(wavPath, master);

  let stems: Record<string, string> | undefined;
  if (stemsBase) {
    stems = {};
    for (const p of partNames) {
      if (!events.some((e) => e.part === p) && !(p === "drums" && drums.length)) continue;
      const s = finalize(bufs[p][0], bufs[p][1]);
      normalize(s, 0.7);
      const f = `${stemsBase}_${p}.wav`;
      writeWav(f, s);
      stems[p] = f;
    }
  }

  if (midiPath) {
    const trackIdx: Record<string, number> = { melody: 0, chords: 1, bass: 2, arp: 3 };
    const notes: MidiNote[] = events.map((e) => ({ track: trackIdx[e.part], channel: trackIdx[e.part], start: e.start, dur: e.dur, pitch: e.midi, vel: Math.round(e.vel * 110) }));
    for (const d of drums) notes.push({ track: 4, channel: 9, start: d.start, dur: 0.1, pitch: GM_DRUM[d.hit], vel: Math.round(d.vel * 110) });
    const insts = [comp.parts.melody, comp.parts.chords, comp.parts.bass, comp.parts.arp];
    writeMidi(midiPath, notes, comp.bpm, ["Melody", "Chords", "Bass", "Arp", "Drums"], [...insts.map((i) => GM_PROGRAM[i] ?? 0), 0], bpb);
  }
  return { seconds: outLen / SR, bars: totalBeats / bpb, sectionsPlayed: order, stems };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

import { SR } from "./wav.js";

export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  constructor(type: "lp" | "hp" | "bp", freq: number, q = 0.707) {
    this.set(type, freq, q);
  }
  set(type: "lp" | "hp" | "bp", freq: number, q = 0.707): void {
    const f = Math.min(Math.max(freq, 10), SR * 0.45);
    const w = (2 * Math.PI * f) / SR;
    const cw = Math.cos(w), sw = Math.sin(w), alpha = sw / (2 * q);
    let b0, b1, b2;
    if (type === "lp") { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; }
    else if (type === "hp") { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; }
    else { b0 = alpha; b1 = 0; b2 = -alpha; }
    const a0 = 1 + alpha;
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = (-2 * cw) / a0; this.a2 = (1 - alpha) / a0;
  }
  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

function polyblep(t: number, dt: number): number {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

function env(t: number, dur: number, a: number, d: number, s: number, r: number): number {
  if (t < a) return t / a;
  if (t < a + d) return 1 - (1 - s) * ((t - a) / d);
  if (t < dur) return s;
  const rt = t - dur;
  return rt < r ? s * (1 - rt / r) : 0;
}

/** Instruments with a dedicated built-in synth voice. */
export const SYNTH_INSTRUMENTS = [
  "square", "saw", "triangle", "sine", "chiptune", "pluck", "harp", "bell", "epiano", "piano",
  "marimba", "flute", "strings", "pad", "brass", "organ", "choir", "synth_bass", "sub_bass",
  "pluck_bass", "acoustic_bass", "none",
] as const;
export type SynthInstrument = (typeof SYNTH_INSTRUMENTS)[number];

/** Extra General MIDI instruments: sampled with the SoundFont renderer, approximated by the nearest synth voice otherwise. */
export const GM_EXTRA: Record<string, { program: number; synth: SynthInstrument }> = {
  nylon_guitar: { program: 24, synth: "pluck" }, lute: { program: 24, synth: "pluck" }, steel_guitar: { program: 25, synth: "pluck" },
  jazz_guitar: { program: 26, synth: "pluck" }, clean_guitar: { program: 27, synth: "pluck" }, muted_guitar: { program: 28, synth: "pluck" },
  overdrive_guitar: { program: 29, synth: "saw" }, distortion_guitar: { program: 30, synth: "saw" },
  bright_piano: { program: 1, synth: "piano" }, honky_tonk: { program: 3, synth: "piano" }, harpsichord: { program: 6, synth: "pluck" },
  clavinet: { program: 7, synth: "pluck" }, celesta: { program: 8, synth: "bell" }, glockenspiel: { program: 9, synth: "bell" },
  music_box: { program: 10, synth: "bell" }, vibraphone: { program: 11, synth: "bell" }, xylophone: { program: 13, synth: "marimba" },
  tubular_bells: { program: 14, synth: "bell" }, dulcimer: { program: 15, synth: "harp" },
  rock_organ: { program: 18, synth: "organ" }, church_organ: { program: 19, synth: "organ" }, accordion: { program: 21, synth: "organ" },
  harmonica: { program: 22, synth: "flute" }, bandoneon: { program: 23, synth: "organ" },
  fretless_bass: { program: 35, synth: "acoustic_bass" }, slap_bass: { program: 36, synth: "pluck_bass" }, electric_bass: { program: 33, synth: "pluck_bass" },
  violin: { program: 40, synth: "strings" }, viola: { program: 41, synth: "strings" }, cello: { program: 42, synth: "strings" },
  contrabass: { program: 43, synth: "acoustic_bass" }, tremolo_strings: { program: 44, synth: "strings" }, pizzicato: { program: 45, synth: "pluck" },
  timpani: { program: 47, synth: "sub_bass" }, slow_strings: { program: 49, synth: "strings" }, synth_strings: { program: 50, synth: "strings" },
  voice_oohs: { program: 53, synth: "choir" }, orchestra_hit: { program: 55, synth: "brass" },
  trumpet: { program: 56, synth: "brass" }, trombone: { program: 57, synth: "brass" }, tuba: { program: 58, synth: "brass" },
  muted_trumpet: { program: 59, synth: "brass" }, french_horn: { program: 60, synth: "brass" }, synth_brass: { program: 62, synth: "brass" },
  sax: { program: 65, synth: "brass" }, oboe: { program: 68, synth: "flute" }, bassoon: { program: 70, synth: "flute" },
  clarinet: { program: 71, synth: "flute" }, piccolo: { program: 72, synth: "flute" }, recorder: { program: 74, synth: "flute" },
  pan_flute: { program: 75, synth: "flute" }, shakuhachi: { program: 77, synth: "flute" }, whistle: { program: 78, synth: "sine" },
  ocarina: { program: 79, synth: "sine" }, synth_lead: { program: 81, synth: "saw" }, warm_pad: { program: 89, synth: "pad" },
  fantasy_pad: { program: 88, synth: "pad" }, choir_pad: { program: 91, synth: "choir" }, halo_pad: { program: 94, synth: "pad" },
  sweep_pad: { program: 95, synth: "pad" }, atmosphere: { program: 99, synth: "pad" }, sitar: { program: 104, synth: "pluck" },
  banjo: { program: 105, synth: "pluck" }, shamisen: { program: 106, synth: "pluck" }, koto: { program: 107, synth: "harp" },
  kalimba: { program: 108, synth: "marimba" }, bagpipe: { program: 109, synth: "organ" }, fiddle: { program: 110, synth: "strings" },
  steel_drums: { program: 114, synth: "marimba" },
};

export const INSTRUMENTS = [...SYNTH_INSTRUMENTS, ...Object.keys(GM_EXTRA)] as [SynthInstrument, ...string[]];
export type Instrument = SynthInstrument | keyof typeof GM_EXTRA;

/** Built-in synth voice used to render an instrument. */
export const synthVoice = (i: string): SynthInstrument => (GM_EXTRA[i]?.synth ?? i) as SynthInstrument;

/** General MIDI program for MIDI export. */
export const GM_PROGRAM: Record<string, number> = {
  square: 80, saw: 81, triangle: 79, sine: 79, chiptune: 80, pluck: 25, harp: 46, bell: 14, epiano: 4, piano: 0,
  marimba: 12, flute: 73, strings: 48, pad: 89, brass: 61, organ: 16, choir: 52, synth_bass: 38, sub_bass: 38,
  pluck_bass: 33, acoustic_bass: 32, none: 0,
  ...Object.fromEntries(Object.entries(GM_EXTRA).map(([k, v]) => [k, v.program])),
};

/** Render one note to a mono buffer (includes release tail). */
export function renderNote(inst: SynthInstrument, freq: number, dur: number, vel: number, seed = 1): Float32Array {
  const r = rng(seed);
  const tails: Record<string, number> = {
    pluck: 1.2, harp: 1.8, bell: 2.5, epiano: 1.2, piano: 1.6, marimba: 0.6, strings: 0.6, pad: 1.5,
    choir: 0.8, flute: 0.15, brass: 0.15, organ: 0.08, pluck_bass: 0.4, acoustic_bass: 0.5,
  };
  const tail = tails[inst] ?? 0.08;
  const n = Math.max(1, Math.floor((dur + tail) * SR));
  const out = new Float32Array(n);
  const amp = 0.25 * vel;
  const dt = freq / SR;

  switch (inst) {
    case "pluck":
    case "harp":
    case "pluck_bass":
    case "acoustic_bass": {
      // Karplus-Strong
      const period = Math.max(2, Math.round(SR / freq));
      const buf = new Float32Array(period);
      for (let i = 0; i < period; i++) buf[i] = r() * 2 - 1;
      const bright = inst === "harp" ? 0.5 : inst === "pluck" ? 0.45 : 0.3;
      let decay = inst === "harp" ? 0.998 : inst.includes("bass") ? 0.996 : 0.995;
      const lp = new Biquad("lp", inst.includes("bass") ? freq * 6 : freq * 12);
      let idx = 0, prev = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        if (t > dur) decay = 0.98;
        const cur = buf[idx];
        const nx = decay * (bright * cur + (1 - bright) * prev);
        prev = cur;
        buf[idx] = nx;
        idx = (idx + 1) % period;
        out[i] = lp.process(cur) * amp * 1.4;
      }
      break;
    }
    case "bell":
    case "epiano": {
      const ratio = inst === "bell" ? 3.5 : 1.0;
      const idx0 = inst === "bell" ? 4 : 2.2;
      const dec = inst === "bell" ? 1.4 : 1.8;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const e = Math.exp(-t * dec) * (t > dur ? Math.max(0, 1 - (t - dur) / tail) : 1) * Math.min(1, t * 400);
        const mi = idx0 * Math.exp(-t * (inst === "bell" ? 3 : 5));
        const mod = Math.sin(2 * Math.PI * freq * ratio * t) * mi;
        out[i] = Math.sin(2 * Math.PI * freq * t + mod) * e * amp;
      }
      break;
    }
    case "piano":
    case "marimba": {
      const partials = inst === "piano"
        ? [[1, 1, 1.2], [2, 0.5, 1.8], [3, 0.3, 2.5], [4, 0.18, 3.2], [5, 0.1, 4], [6, 0.06, 5]]
        : [[1, 1, 3.5], [4, 0.35, 12], [9.2, 0.08, 25]];
      const B = inst === "piano" ? 0.0004 : 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const rel = t > dur ? Math.max(0, 1 - (t - dur) / tail) : 1;
        let s = 0;
        for (const [h, a, d] of partials) {
          const f = freq * h * Math.sqrt(1 + B * h * h);
          if (f > SR / 2) continue;
          s += Math.sin(2 * Math.PI * f * t) * a * Math.exp(-t * d);
        }
        out[i] = s * rel * Math.min(1, t * 600) * amp * 0.8;
      }
      break;
    }
    case "flute": {
      const lp = new Biquad("bp", freq * 2, 2);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const vib = 1 + 0.006 * Math.sin(2 * Math.PI * 5 * t) * Math.min(1, t / 0.4);
        const e = env(t, dur, 0.06, 0.1, 0.85, tail);
        const s = Math.sin(2 * Math.PI * freq * vib * t) + 0.15 * Math.sin(4 * Math.PI * freq * vib * t);
        out[i] = (s + lp.process(r() * 2 - 1) * 0.15) * e * amp;
      }
      break;
    }
    case "strings":
    case "pad":
    case "choir":
    case "brass": {
      const voices = inst === "brass" ? 2 : inst === "choir" ? 3 : 5;
      const det = inst === "pad" ? 0.012 : inst === "choir" ? 0.008 : 0.006;
      const ph = Array.from({ length: voices }, () => r());
      const fs = Array.from({ length: voices }, (_, k) => freq * (1 + det * (k - (voices - 1) / 2)));
      const lp = new Biquad("lp", inst === "pad" ? freq * 3 : freq * 6, 0.9);
      const f1 = new Biquad("bp", 700, 4), f2 = new Biquad("bp", 1150, 5); // "ah"
      const [a, d, s] = inst === "brass" ? [0.05, 0.2, 0.75] : inst === "pad" ? [0.6, 0.5, 0.8] : inst === "choir" ? [0.35, 0.3, 0.85] : [0.25, 0.3, 0.85];
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const e = env(t, dur, Math.min(a, dur * 0.8 + 0.01), d, s, tail);
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, t);
        let x = 0;
        for (let k = 0; k < voices; k++) {
          const dtk = (fs[k] * vib) / SR;
          ph[k] = (ph[k] + dtk) % 1;
          x += 2 * ph[k] - 1 - polyblep(ph[k], dtk);
        }
        x /= voices;
        if (inst === "brass") lp.set("lp", freq * (2 + 6 * Math.min(1, t / 0.08) * Math.exp(-t * 2)), 1.2);
        let y = lp.process(x);
        if (inst === "choir") y = f1.process(x) * 2.5 + f2.process(x) * 1.5;
        out[i] = y * e * amp * (inst === "pad" ? 1.3 : 1.1);
      }
      break;
    }
    case "organ": {
      const bars = [[0.5, 0.5], [1, 1], [2, 0.6], [3, 0.3], [4, 0.25], [6, 0.1]];
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const e = env(t, dur, 0.01, 0.01, 1, tail);
        let s = 0;
        for (const [h, a] of bars) s += Math.sin(2 * Math.PI * freq * h * t) * a;
        out[i] = s * e * amp * 0.4;
      }
      break;
    }
    case "synth_bass":
    case "sub_bass": {
      let p = 0;
      const lp = new Biquad("lp", 400, 1.4);
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        p = (p + dt) % 1;
        const e = env(t, dur, 0.005, 0.15, 0.7, tail);
        if (inst === "sub_bass") {
          out[i] = (Math.sin(2 * Math.PI * p) + 0.2 * Math.sin(4 * Math.PI * p)) * e * amp * 1.4;
        } else {
          lp.set("lp", freq * (1.5 + 8 * Math.exp(-t * 12)), 1.6);
          const saw = 2 * p - 1 - polyblep(p, dt);
          out[i] = lp.process(saw) * e * amp * 1.3;
        }
      }
      break;
    }
    case "none":
      break;
    default: {
      // basic oscillators: square, saw, triangle, sine, chiptune
      let p = r();
      const duty = inst === "chiptune" ? 0.25 : 0.5;
      const a = inst === "chiptune" ? 0.002 : 0.01;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        p = (p + dt) % 1;
        const e = env(t, dur, a, 0.08, 0.7, tail);
        let x: number;
        if (inst === "saw") x = 2 * p - 1 - polyblep(p, dt);
        else if (inst === "square" || inst === "chiptune") {
          x = (p < duty ? 1 : -1) + polyblep(p, dt) - polyblep((p + 1 - duty) % 1, dt);
        } else if (inst === "triangle") x = 1 - 4 * Math.abs(p - 0.5);
        else x = Math.sin(2 * Math.PI * p);
        out[i] = x * e * amp * (inst === "sine" || inst === "triangle" ? 1.2 : 0.7);
      }
    }
  }
  return out;
}

export type DrumHit = "kick" | "snare" | "hat" | "openhat" | "clap" | "tom" | "crash" | "shaker" | "rim";
export const GM_DRUM: Record<DrumHit, number> = { kick: 36, snare: 38, hat: 42, openhat: 46, clap: 39, tom: 45, crash: 49, shaker: 70, rim: 37 };

export function renderDrum(hit: DrumHit, vel: number, seed = 1): Float32Array {
  const r = rng(seed);
  const lens: Record<DrumHit, number> = { kick: 0.45, snare: 0.3, hat: 0.06, openhat: 0.35, clap: 0.3, tom: 0.4, crash: 1.6, shaker: 0.08, rim: 0.05 };
  const n = Math.floor(lens[hit] * SR);
  const out = new Float32Array(n);
  const amp = 0.5 * vel;
  const hp = new Biquad("hp", hit === "hat" || hit === "openhat" || hit === "crash" || hit === "shaker" ? 7000 : 1200, 0.8);
  const bp = new Biquad("bp", 1500, 1.5);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = 0;
    switch (hit) {
      case "kick": {
        const f = 45 + 110 * Math.exp(-t * 35);
        ph += f / SR;
        s = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 7) + (r() * 2 - 1) * Math.exp(-t * 300) * 0.3;
        s *= 1.6;
        break;
      }
      case "tom": {
        const f = 110 + 60 * Math.exp(-t * 20);
        ph += f / SR;
        s = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 9);
        break;
      }
      case "snare": {
        ph += 190 / SR;
        s = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 25) * 0.6 + hp.process(r() * 2 - 1) * Math.exp(-t * 16);
        break;
      }
      case "clap": {
        const burst = t < 0.03 ? (Math.floor(t / 0.01) % 2 === 0 ? 1 : 0.3) : Math.exp(-(t - 0.03) * 18);
        s = bp.process(r() * 2 - 1) * burst * 2;
        break;
      }
      case "rim":
        ph += 1700 / SR;
        s = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 80);
        break;
      default: {
        const d = hit === "hat" ? 60 : hit === "shaker" ? 45 : hit === "openhat" ? 9 : 2.5;
        const att = hit === "shaker" ? Math.min(1, t / 0.02) : 1;
        s = hp.process(r() * 2 - 1) * Math.exp(-t * d) * att * (hit === "crash" ? 0.6 : 0.5);
      }
    }
    out[i] = s * amp;
  }
  return out;
}

/** Simple stereo Schroeder/Freeverb-style reverb, wet signal only. */
export function reverb(L: Float32Array, R: Float32Array, size = 0.8, damp = 0.4): [Float32Array, Float32Array] {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const aps = [556, 441, 341, 225];
  const proc = (inp: Float32Array, spread: number): Float32Array => {
    const out = new Float32Array(inp.length);
    const cb = combs.map((c) => ({ buf: new Float32Array(c + spread), i: 0, f: 0 }));
    const ab = aps.map((a) => ({ buf: new Float32Array(a + spread), i: 0 }));
    const fb = 0.7 + 0.28 * size;
    for (let n = 0; n < inp.length; n++) {
      const x = inp[n] * 0.015;
      let s = 0;
      for (const c of cb) {
        const y = c.buf[c.i];
        c.f = y * (1 - damp) + c.f * damp;
        c.buf[c.i] = x + c.f * fb;
        c.i = (c.i + 1) % c.buf.length;
        s += y;
      }
      for (const a of ab) {
        const b = a.buf[a.i];
        const y = -s + b;
        a.buf[a.i] = s + b * 0.5;
        a.i = (a.i + 1) % a.buf.length;
        s = y;
      }
      out[n] = s;
    }
    return out;
  };
  return [proc(L, 0), proc(R, 23)];
}

export function mixInto(dst: Float32Array, src: Float32Array, at: number, gain: number): void {
  const end = Math.min(dst.length, at + src.length);
  for (let i = Math.max(0, at); i < end; i++) dst[i] += src[i - at] * gain;
}

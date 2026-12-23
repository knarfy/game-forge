import { SR, writeWav, normalize } from "./wav.js";
import { rng, Biquad } from "./synth.js";

/** Procedural ambience beds (seamless loops, stereo): physically-inspired noise synthesis, free for commercial use. */
export const AMBIENCES = ["rain", "storm", "wind", "fire", "ocean", "stream", "forest", "night", "cave", "room_tone"] as const;
export type Ambience = (typeof AMBIENCES)[number];

class Pink {
  private b = [0, 0, 0, 0, 0, 0, 0];
  constructor(private r: () => number) {}
  next(): number {
    const w = this.r() * 2 - 1, b = this.b;
    b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.969 * b[2] + w * 0.153852;
    b[3] = 0.8665 * b[3] + w * 0.3104856; b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898;
    const o = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362; b[6] = w * 0.115926;
    return o * 0.11;
  }
}
class Brown {
  private v = 0;
  constructor(private r: () => number) {}
  next(): number { this.v = (this.v + (this.r() * 2 - 1) * 0.02) * 0.998; return this.v * 3.5; }
}
/** Slow random modulation 0..1 (smoothed random walk). */
class Drift {
  private v: number; private target: number; private t = 0;
  constructor(private r: () => number, private period: number, private lo = 0, private hi = 1) { this.v = this.target = lo + (hi - lo) * r(); }
  next(): number {
    if (--this.t <= 0) { this.target = this.lo + (this.hi - this.lo) * this.r(); this.t = Math.round(this.period * SR * (0.5 + this.r())); }
    this.v += (this.target - this.v) * (1 / (this.period * SR * 0.35));
    return this.v;
  }
}

function addEvent(L: Float32Array, R: Float32Array, at: number, buf: Float32Array, gain: number, pan: number): void {
  const gl = gain * Math.cos((pan + 1) * Math.PI / 4) * 1.41, gr = gain * Math.sin((pan + 1) * Math.PI / 4) * 1.41;
  for (let i = 0; i < buf.length; i++) { const j = (at + i) % L.length; L[j] += buf[i] * gl; R[j] += buf[i] * gr; } // wraps: loop-safe
}

function drop(r: () => number, freq: number, dur = 0.012): Float32Array {
  const n = Math.round(dur * SR), out = new Float32Array(n), bp = new Biquad("bp", freq, 4);
  for (let i = 0; i < n; i++) out[i] = bp.process((r() * 2 - 1) * Math.exp(-i / (n * 0.18)));
  return out;
}

function chirp(r: () => number, f0: number, f1: number, dur: number, vib = 0): Float32Array {
  const n = Math.round(dur * SR), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n, f = f0 * Math.pow(f1 / f0, t) * (1 + vib * Math.sin(2 * Math.PI * 28 * i / SR));
    ph += 2 * Math.PI * f / SR;
    out[i] = Math.sin(ph) * Math.sin(Math.PI * t) ** 1.5;
  }
  return out;
}

function bubble(r: () => number, f: number): Float32Array {
  const dur = 0.03 + r() * 0.05, n = Math.round(dur * SR), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; ph += 2 * Math.PI * f * (1 + 4 * t / dur * 0.3) / SR; out[i] = Math.sin(ph) * Math.exp(-t / (dur * 0.3)); }
  return out;
}

/** Render an ambience loop. intensity 0..1 scales density/strength. */
export function renderAmbience(kind: Ambience, seconds: number, intensity = 0.5, seed = 1): [Float32Array, Float32Array] {
  const r = rng(seed * 7919 + kind.length);
  const n = Math.round(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const pinkL = new Pink(r), pinkR = new Pink(r), brownL = new Brown(r), brownR = new Brown(r);
  const k = Math.max(0, Math.min(1, intensity));
  const bed = (fn: (i: number, l: number, rr: number) => [number, number]) => {
    for (let i = 0; i < n; i++) { const [a, b] = fn(i, pinkL.next(), pinkR.next()); L[i] += a; R[i] += b; }
  };
  const scatter = (perSec: number, make: () => Float32Array, gain: () => number, pan = () => r() * 1.6 - 0.8) => {
    const count = Math.round(perSec * seconds);
    for (let c = 0; c < count; c++) addEvent(L, R, Math.floor(r() * n), make(), gain(), pan());
  };

  switch (kind) {
    case "rain":
    case "storm": {
      const hpL = new Biquad("hp", 400), hpR = new Biquad("hp", 400), lpL = new Biquad("lp", 7000), lpR = new Biquad("lp", 7000);
      const swell = new Drift(r, 4, 0.75, 1);
      const amt = kind === "storm" ? 0.9 : 0.35 + 0.55 * k;
      bed((_, a, b) => { const g = swell.next() * amt; return [lpL.process(hpL.process(a)) * g, lpR.process(hpR.process(b)) * g]; });
      scatter((kind === "storm" ? 90 : 25 + 70 * k), () => drop(r, 1800 + r() * 4500, 0.006 + r() * 0.012), () => (0.15 + r() * 0.35) * amt);
      // roof/leaf heavier drops
      scatter(4 + 8 * k, () => drop(r, 500 + r() * 900, 0.03), () => 0.3 * amt);
      if (kind === "storm") {
        const wl = new Biquad("bp", 400, 0.7), wr = new Biquad("bp", 450, 0.7), wind = new Drift(r, 3, 0.2, 1);
        for (let i = 0; i < n; i++) { const g = wind.next() * 0.9; L[i] += wl.process(brownL.next()) * g; R[i] += wr.process(brownR.next()) * g; }
        const thunders = Math.max(1, Math.round(seconds / 18));
        for (let t = 0; t < thunders; t++) {
          const dur = 3 + r() * 3, m = Math.round(dur * SR), buf = new Float32Array(m), lp = new Biquad("lp", 180 + r() * 200), b = new Brown(r);
          for (let i = 0; i < m; i++) { const tt = i / SR; const env = Math.min(1, tt / 0.15) * Math.exp(-tt / (dur * 0.35)) * (1 + 0.6 * Math.sin(tt * 9) * Math.exp(-tt)); buf[i] = lp.process(b.next()) * env * 2.5; }
          addEvent(L, R, Math.floor(r() * n), buf, 0.9, r() * 1.2 - 0.6);
        }
      }
      break;
    }
    case "wind": {
      const bl = new Biquad("bp", 500, 0.9), br = new Biquad("bp", 520, 0.9), gust = new Drift(r, 3.5, 0.15, 1), pitch = new Drift(r, 5, 250, 900);
      const wl = new Biquad("bp", 1800, 8), wr = new Biquad("bp", 2100, 8);
      for (let i = 0; i < n; i++) {
        const g = gust.next() ** 1.6 * (0.5 + k);
        if (i % 64 === 0) { const f = pitch.next(); bl.set("bp", f, 0.9); br.set("bp", f * 1.05, 0.9); }
        const a = pinkL.next(), b = pinkR.next();
        L[i] += bl.process(a) * g * 1.4 + wl.process(a) * g * g * 0.25 + brownL.next() * 0.08 * g;
        R[i] += br.process(b) * g * 1.4 + wr.process(b) * g * g * 0.25 + brownR.next() * 0.08 * g;
      }
      break;
    }
    case "fire": {
      const lpL = new Biquad("lp", 300), lpR = new Biquad("lp", 320), flick = new Drift(r, 0.6, 0.5, 1);
      for (let i = 0; i < n; i++) { const g = flick.next() * (0.5 + 0.5 * k); L[i] += lpL.process(brownL.next()) * g * 0.9; R[i] += lpR.process(brownR.next()) * g * 0.9; }
      const hsL = new Biquad("bp", 3000, 0.6), hsR = new Biquad("bp", 3200, 0.6);
      bed((_, a, b) => [hsL.process(a) * 0.05, hsR.process(b) * 0.05]); // hiss
      scatter(10 + 25 * k, () => drop(r, 2500 + r() * 5000, 0.003 + r() * 0.006), () => 0.2 + r() * 0.5, () => r() * 0.8 - 0.4); // crackles
      scatter(0.5 + 1.5 * k, () => drop(r, 900 + r() * 900, 0.02 + r() * 0.03), () => 0.8, () => r() * 0.6 - 0.3); // pops
      break;
    }
    case "ocean": {
      const lpL = new Biquad("lp", 800), lpR = new Biquad("lp", 800);
      const period = 7 + r() * 3;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const wave = (ph: number) => { const x = ((t / period + ph) % 1); return x < 0.35 ? (x / 0.35) ** 2 : Math.exp(-(x - 0.35) * 4); };
        const wl = wave(0), wr = wave(0.07);
        if (i % 32 === 0) { lpL.set("lp", 300 + 3500 * wl, 0.7); lpR.set("lp", 300 + 3500 * wr, 0.7); }
        L[i] += lpL.process(pinkL.next()) * (0.25 + wl * (0.8 + 0.6 * k)) + brownL.next() * 0.05;
        R[i] += lpR.process(pinkR.next()) * (0.25 + wr * (0.8 + 0.6 * k)) + brownR.next() * 0.05;
      }
      break;
    }
    case "stream": {
      const bL = new Biquad("bp", 1200, 0.5), bR = new Biquad("bp", 1300, 0.5), mod = new Drift(r, 0.4, 0.6, 1);
      bed((_, a, b) => { const g = mod.next() * (0.35 + 0.4 * k); return [bL.process(a) * g, bR.process(b) * g]; });
      scatter(30 + 60 * k, () => bubble(r, 500 + r() * 1400), () => 0.08 + r() * 0.12);
      break;
    }
    case "forest":
    case "night": {
      const wl = new Biquad("bp", 600, 0.7), wr = new Biquad("bp", 650, 0.7), gust = new Drift(r, 4, 0.1, 0.6);
      bed((_, a, b) => { const g = gust.next() * 0.35; return [wl.process(a) * g, wr.process(b) * g]; });
      if (kind === "forest") {
        const species = Array.from({ length: 4 }, () => ({ f: 2200 + r() * 3000, dur: 0.05 + r() * 0.12, down: r() < 0.5, notes: 2 + Math.floor(r() * 5), vib: r() * 0.05 }));
        const songs = Math.round((3 + 8 * k) * seconds / 10);
        for (let s = 0; s < songs; s++) {
          const sp = species[Math.floor(r() * species.length)], at = Math.floor(r() * n), pan = r() * 1.6 - 0.8, g = 0.05 + r() * 0.12;
          for (let j = 0; j < sp.notes; j++) {
            const f0 = sp.f * (1 + (r() - 0.5) * 0.15);
            addEvent(L, R, at + Math.round(j * (sp.dur + 0.04 + r() * 0.05) * SR), chirp(r, f0, sp.down ? f0 * 0.7 : f0 * 1.35, sp.dur, sp.vib), g, pan);
          }
        }
      } else {
        const crickets = 2 + Math.round(3 * k);
        for (let c = 0; c < crickets; c++) {
          const f = 4200 + r() * 1200, rate = 2.5 + r() * 2, pan = r() * 1.6 - 0.8, g = 0.03 + r() * 0.04, off = r();
          const gl = g * Math.cos((pan + 1) * Math.PI / 4) * 1.41, gr = g * Math.sin((pan + 1) * Math.PI / 4) * 1.41;
          const cyc = Math.max(1, Math.round(seconds * rate)), rateL = cyc / seconds; // integer cycles per loop
          for (let i = 0; i < n; i++) {
            const t = i / SR, chirpPh = (t * rateL + off) % 1;
            const env = chirpPh < 0.35 ? Math.max(0, Math.sin(2 * Math.PI * 45 * t)) * Math.sin(Math.PI * chirpPh / 0.35) : 0;
            const v = Math.sin(2 * Math.PI * f * t) * env;
            L[i] += v * gl; R[i] += v * gr;
          }
        }
        scatter(0.15 + 0.2 * k, () => chirp(r, 420, 380, 0.35), () => 0.05); // distant owl-ish hoots
      }
      break;
    }
    case "cave": {
      const lpL = new Biquad("lp", 140), lpR = new Biquad("lp", 150);
      for (let i = 0; i < n; i++) { L[i] += lpL.process(brownL.next()) * 0.6; R[i] += lpR.process(brownR.next()) * 0.6; }
      const drips = Math.round((0.4 + 1.2 * k) * seconds);
      for (let d = 0; d < drips; d++) {
        const f = 900 + r() * 1800, m = Math.round(0.9 * SR), buf = new Float32Array(m);
        let ph = 0;
        for (let i = 0; i < m; i++) { const t = i / SR; ph += 2 * Math.PI * f * (1 + 0.9 * Math.exp(-t * 60)) / SR; buf[i] = Math.sin(ph) * Math.exp(-t * 28); }
        const at = Math.floor(r() * n), pan = r() * 1.6 - 0.8, g = 0.15 + r() * 0.2;
        for (const [delay, a] of [[0, 1], [0.11, 0.45], [0.23, 0.3], [0.37, 0.18], [0.55, 0.1]]) addEvent(L, R, at + Math.round(delay * SR), buf, g * a, -pan * (delay ? 0.6 : 1));
      }
      break;
    }
    case "room_tone": {
      const lpL = new Biquad("lp", 900), lpR = new Biquad("lp", 900);
      for (let i = 0; i < n; i++) {
        const hum = Math.sin(2 * Math.PI * 50 * i / SR) * 0.02 + Math.sin(2 * Math.PI * 100 * i / SR) * 0.008;
        L[i] += lpL.process(pinkL.next()) * 0.12 + hum; R[i] += lpR.process(pinkR.next()) * 0.12 + hum;
      }
      break;
    }
  }
  const hpL = new Biquad("hp", 25), hpR = new Biquad("hp", 25);
  for (let i = 0; i < n; i++) { L[i] = hpL.process(L[i]); R[i] = hpR.process(R[i]); }
  // seamless loop: crossfade the first 2 s with a continuation rendered past the end is not available for beds,
  // so blend the head with the tail (equal power) — beds are stationary noise, the seam is inaudible.
  const xf = Math.min(Math.round(2 * SR), Math.floor(n / 4));
  const outLen = n - xf;
  const out = [L, R].map((c) => {
    const o = c.slice(0, outLen);
    for (let i = 0; i < xf; i++) { const t = i / xf; o[i] = c[i] * Math.sin(t * Math.PI / 2) + c[outLen + i] * Math.cos(t * Math.PI / 2); }
    return o;
  }) as [Float32Array, Float32Array];
  return out;
}

export function writeAmbience(file: string, kind: Ambience, seconds: number, intensity: number, seed: number): number {
  const ch = renderAmbience(kind, seconds + 2, intensity, seed);
  normalize(ch, 0.7);
  writeWav(file, ch);
  return ch[0].length / SR;
}

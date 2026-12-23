import { SR, writeWav, normalize } from "./wav.js";
import { rng, Biquad } from "./synth.js";

export interface SfxParams {
  wave: "square" | "saw" | "sine" | "triangle" | "noise" | "metal";
  freq: number; // start Hz
  freqEnd?: number; // end Hz (exponential slide)
  attack: number; // s
  sustain: number; // s
  decay: number; // s
  punch?: number; // 0..1 sustain boost
  duty?: number; // square duty 0.05..0.5
  vibratoDepth?: number; // 0..1 (fraction of freq)
  vibratoRate?: number; // Hz
  arpeggio?: number; // freq multiplier applied at arpeggioTime
  arpeggioTime?: number; // s
  lowpass?: number; // Hz
  lowpassEnd?: number;
  highpass?: number; // Hz
  repeat?: number; // retrigger period in s (0 = none)
  bitcrush?: number; // 0..1
  noiseMix?: number; // 0..1 noise blended into tonal waves
  echo?: number; // 0..1 feedback slapback
  volume?: number; // 0..1
}

export const SFX_PRESETS = [
  "coin", "jump", "laser", "explosion", "hit", "powerup", "blip", "ui_click", "ui_confirm", "ui_cancel",
  "footstep", "door", "magic", "heal", "pickup", "error", "whoosh", "engine", "alarm", "thunder", "splash", "bounce",
] as const;
export type SfxPreset = (typeof SFX_PRESETS)[number];

export function presetParams(p: SfxPreset, seed: number): SfxParams {
  const r = rng(seed);
  const v = (a: number, b: number) => a + (b - a) * r();
  switch (p) {
    case "coin": return { wave: "square", freq: v(900, 1300), attack: 0, sustain: v(0.03, 0.07), decay: v(0.15, 0.3), punch: 0.4, duty: 0.35, arpeggio: v(1.3, 1.6), arpeggioTime: v(0.04, 0.08) };
    case "jump": return { wave: "square", freq: v(250, 400), freqEnd: v(600, 900), attack: 0, sustain: 0.08, decay: v(0.12, 0.22), duty: v(0.2, 0.5), lowpass: 6000 };
    case "laser": return { wave: r() < 0.5 ? "saw" : "square", freq: v(1200, 2200), freqEnd: v(150, 350), attack: 0, sustain: v(0.05, 0.1), decay: v(0.1, 0.2), duty: v(0.1, 0.4) };
    case "explosion": return { wave: "noise", freq: v(80, 200), freqEnd: 30, attack: 0, sustain: v(0.15, 0.3), decay: v(0.6, 1.2), punch: 0.6, lowpass: v(1500, 3000), lowpassEnd: 200, echo: 0.25, volume: 1 };
    case "hit": return { wave: "noise", freq: v(200, 500), freqEnd: 80, attack: 0, sustain: 0.02, decay: v(0.08, 0.16), punch: 0.5, lowpass: v(2500, 5000), noiseMix: 0.6 };
    case "powerup": return { wave: "square", freq: v(300, 500), freqEnd: v(900, 1400), attack: 0, sustain: v(0.2, 0.3), decay: 0.25, duty: 0.4, vibratoDepth: 0.05, vibratoRate: v(12, 20), repeat: v(0.08, 0.12) };
    case "blip": return { wave: "square", freq: v(500, 1100), attack: 0, sustain: 0.04, decay: 0.05, duty: 0.5 };
    case "ui_click": return { wave: "sine", freq: v(1800, 2600), freqEnd: v(900, 1400), attack: 0, sustain: 0.005, decay: 0.03, noiseMix: 0.15, volume: 0.7 };
    case "ui_confirm": return { wave: "triangle", freq: v(600, 800), attack: 0.005, sustain: 0.06, decay: 0.15, arpeggio: 1.5, arpeggioTime: 0.07 };
    case "ui_cancel": return { wave: "triangle", freq: v(500, 650), attack: 0.005, sustain: 0.06, decay: 0.15, arpeggio: 0.75, arpeggioTime: 0.07 };
    case "footstep": return { wave: "noise", freq: 300, attack: 0.002, sustain: 0.01, decay: v(0.05, 0.1), lowpass: v(700, 1400), highpass: 80, volume: 0.8 };
    case "door": return { wave: "noise", freq: 150, attack: 0.01, sustain: 0.1, decay: 0.35, lowpass: 600, lowpassEnd: 200, noiseMix: 1, echo: 0.3, punch: 0.4 };
    case "magic": return { wave: "sine", freq: v(600, 900), freqEnd: v(1500, 2500), attack: 0.05, sustain: 0.3, decay: 0.6, vibratoDepth: 0.08, vibratoRate: v(6, 10), echo: 0.45, noiseMix: 0.1 };
    case "heal": return { wave: "triangle", freq: v(500, 700), freqEnd: v(900, 1200), attack: 0.05, sustain: 0.25, decay: 0.4, vibratoDepth: 0.03, vibratoRate: 8, echo: 0.35, repeat: 0.1 };
    case "pickup": return { wave: "square", freq: v(600, 900), attack: 0, sustain: 0.05, decay: 0.12, duty: 0.25, arpeggio: 2, arpeggioTime: 0.05 };
    case "error": return { wave: "square", freq: v(120, 180), attack: 0, sustain: 0.2, decay: 0.1, duty: 0.5, repeat: 0.12, lowpass: 2000 };
    case "whoosh": return { wave: "noise", freq: 400, attack: v(0.08, 0.15), sustain: 0.05, decay: v(0.2, 0.35), lowpass: 400, lowpassEnd: v(2500, 4500), highpass: 200 };
    case "engine": return { wave: "saw", freq: v(45, 70), attack: 0.05, sustain: 1.2, decay: 0.3, lowpass: 500, vibratoDepth: 0.06, vibratoRate: v(18, 28), noiseMix: 0.25 };
    case "alarm": return { wave: "square", freq: v(700, 900), attack: 0, sustain: 0.9, decay: 0.05, duty: 0.5, vibratoDepth: 0.25, vibratoRate: v(3, 5), lowpass: 4000 };
    case "thunder": return { wave: "noise", freq: 60, attack: 0.02, sustain: 0.5, decay: 2.2, lowpass: 900, lowpassEnd: 120, punch: 0.7, echo: 0.5, volume: 1 };
    case "splash": return { wave: "noise", freq: 500, attack: 0.005, sustain: 0.08, decay: 0.45, lowpass: 5000, lowpassEnd: 800, highpass: 300 };
    case "bounce": return { wave: "sine", freq: v(150, 250), freqEnd: v(400, 600), attack: 0, sustain: 0.03, decay: 0.12 };
  }
}

export function renderSfx(p: SfxParams, seed: number): Float32Array {
  const r = rng(seed);
  const total = p.attack + p.sustain + p.decay;
  const echoTail = p.echo ? 0.6 : 0;
  const n = Math.max(1, Math.floor((total + echoTail) * SR));
  const out = new Float32Array(n);
  const lp = p.lowpass ? new Biquad("lp", p.lowpass, 0.9) : null;
  const hp = p.highpass ? new Biquad("hp", p.highpass, 0.7) : null;
  const nb = new Biquad("lp", Math.min(p.freq * 8, 16000), 0.7);
  let phase = 0;
  let noiseHold = 0, noiseCounter = 0;
  const metalPartials = [1, 1.47, 2.09, 2.56, 3.14];
  for (let i = 0; i < Math.floor(total * SR); i++) {
    let t = i / SR;
    if (p.repeat && p.repeat > 0) t = t % p.repeat; // retrigger
    const tt = i / SR;
    const prog = Math.min(1, tt / total);
    let f = p.freqEnd ? p.freq * Math.pow(p.freqEnd / p.freq, p.repeat ? (t / p.repeat) : prog) : p.freq;
    if (p.arpeggio && p.arpeggioTime && tt >= p.arpeggioTime) f *= p.arpeggio;
    if (p.vibratoDepth) f *= 1 + p.vibratoDepth * Math.sin(2 * Math.PI * (p.vibratoRate || 6) * tt);
    phase = (phase + f / SR) % 1;
    let s: number;
    switch (p.wave) {
      case "square": s = phase < (p.duty ?? 0.5) ? 1 : -1; break;
      case "saw": s = 2 * phase - 1; break;
      case "triangle": s = 1 - 4 * Math.abs(phase - 0.5); break;
      case "sine": s = Math.sin(2 * Math.PI * phase); break;
      case "metal": s = metalPartials.reduce((a, m) => a + Math.sin(2 * Math.PI * phase * m * 3.7), 0) / metalPartials.length; break;
      case "noise": {
        noiseCounter += f / SR * 8;
        if (noiseCounter >= 1) { noiseCounter -= Math.floor(noiseCounter); noiseHold = r() * 2 - 1; }
        s = nb.process(noiseHold) * 1.5 + (r() * 2 - 1) * 0.3;
        break;
      }
    }
    if (p.noiseMix && p.wave !== "noise") s = s * (1 - p.noiseMix) + (r() * 2 - 1) * p.noiseMix;
    // envelope
    let e: number;
    const et = p.repeat ? t : tt;
    if (et < p.attack) e = et / Math.max(p.attack, 1e-4);
    else if (et < p.attack + p.sustain) e = 1 + (p.punch || 0) * (1 - (et - p.attack) / Math.max(p.sustain, 1e-4));
    else e = Math.max(0, 1 - (et - p.attack - p.sustain) / Math.max(p.decay, 1e-4));
    if (p.repeat) e *= Math.max(0, 1 - tt / total);
    if (lp) {
      if (p.lowpassEnd) lp.set("lp", p.lowpass! * Math.pow(p.lowpassEnd / p.lowpass!, prog), 0.9);
      s = lp.process(s);
    }
    if (hp) s = hp.process(s);
    if (p.bitcrush) {
      const steps = Math.max(2, Math.round(2 + (1 - p.bitcrush) * 64));
      s = Math.round(s * steps) / steps;
    }
    out[i] = s * e * 0.5 * (p.volume ?? 0.85);
  }
  if (p.echo) {
    const d = Math.floor(0.11 * SR);
    for (let i = d; i < n; i++) out[i] += out[i - d] * p.echo * 0.6;
  }
  // tiny fades to avoid clicks
  const fade = Math.min(64, n);
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade;
  return out;
}

export function writeSfx(file: string, p: SfxParams, seed: number): number {
  const buf = renderSfx(p, seed);
  const ch = [buf];
  normalize(ch, 0.85 * (p.volume ?? 1));
  writeWav(file, ch);
  return buf.length / SR;
}

import fs from "node:fs";
import path from "node:path";
import { run, tmpFile } from "./system.js";
import { arrange, type Composition, type RenderResult } from "./music.js";
import { GM_PROGRAM, GM_DRUM, rng } from "./synth.js";
import { readWav, writeWav, writeMidiRaw, softClip, type MidiEvent } from "./wav.js";
import { gfToolsDir } from "./addons.js";

const PARTS = ["melody", "chords", "bass", "arp", "drums"] as const;
type Part = (typeof PARTS)[number];
const CHANNEL: Record<Part, number> = { melody: 0, chords: 1, bass: 2, arp: 3, drums: 9 };
const VOLUME: Record<Part, number> = { melody: 108, chords: 82, bass: 100, arp: 66, drums: 96 };
const PAN: Record<Part, number> = { melody: 70, chords: 44, bass: 64, arp: 92, drums: 64 };
const REVERB_SEND: Record<Part, number> = { melody: 1, chords: 1, bass: 0.25, arp: 0.9, drums: 0.45 };

export function findFluidsynth(): string | undefined {
  const cands = [process.env.GAMEFORGE_FLUIDSYNTH, path.join(gfToolsDir(), "fluidsynth", "bin", "fluidsynth.exe"), path.join(gfToolsDir(), "fluidsynth", "bin", "fluidsynth")];
  return cands.find((c) => c && fs.existsSync(c));
}

/** SoundFonts available to the renderer: ~/.gameforge/tools/soundfonts/*.sf2|.sf3 (drop your own there). */
export function listSoundfonts(): { name: string; file: string; mb: number }[] {
  const dir = path.join(gfToolsDir(), "soundfonts");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /\.sf[23]$/i.test(f)).map((f) => {
    const file = path.join(dir, f);
    return { name: f.replace(/\.sf[23]$/i, ""), file, mb: +(fs.statSync(file).size / 1048576).toFixed(1) };
  });
}

export function resolveSoundfont(name?: string): string | undefined {
  if (name && fs.existsSync(name)) return name;
  const all = listSoundfonts();
  if (name) return all.find((s) => s.name.toLowerCase() === name.toLowerCase().replace(/\.sf[23]$/i, ""))?.file;
  return (all.find((s) => /generaluser/i.test(s.name)) || all[0])?.file;
}

export function soundfontReady(): boolean {
  return !!findFluidsynth() && !!resolveSoundfont();
}

/** Expressive MIDI of an arrangement: per-part channel, program changes per section, volume/pan/reverb CCs,
 *  swing and light humanization (timing + velocity), plus an end marker so reverb tails get rendered. */
function buildMidi(comp: Composition, only?: Part, humanize = true, tailSec = 4): { tracks: MidiEvent[][]; totalBeats: number; beatSec: number } {
  const a = arrange(comp);
  const ppq = 480;
  const tickPerSec = ppq / a.beatSec;
  const r = rng((comp.seed ?? 1) * 31 + 5);
  const swing = (comp.swing ?? 0) / 6; // in beats
  const rv = comp.reverb ?? 0.35;
  const toTick = (beat: number, jitterMs = 0) => {
    const off = Math.abs((beat % 1) - 0.5) < 1e-6 ? swing : 0;
    return Math.max(0, Math.round((beat + off) * ppq + (humanize ? (r() * 2 - 1) * jitterMs * tickPerSec / 1000 : 0)));
  };
  const us = Math.round(a.beatSec * 1_000_000);
  const endTick = Math.round(a.totalBeats * ppq + tailSec * tickPerSec);
  const meta: MidiEvent[] = [
    { tick: 0, data: [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff] },
    { tick: 0, data: [0xff, 0x58, 0x04, a.bpb, 2, 24, 8] },
    { tick: endTick, data: [0xff, 0x06, 0x03, 0x45, 0x4e, 0x44] }, // marker "END"
  ];
  const tracks: MidiEvent[][] = [meta];
  for (const part of PARTS) {
    if (only && only !== part) continue;
    const ch = CHANNEL[part];
    const ev: MidiEvent[] = [];
    const name = [...Buffer.from(part[0].toUpperCase() + part.slice(1))];
    ev.push({ tick: 0, data: [0xff, 0x03, name.length, ...name] });
    ev.push({ tick: 0, data: [0xb0 | ch, 7, VOLUME[part]] }, { tick: 0, data: [0xb0 | ch, 10, PAN[part]] });
    ev.push({ tick: 0, data: [0xb0 | ch, 91, Math.round(Math.min(1, rv * 1.3) * 127 * REVERB_SEND[part])] });
    ev.push({ tick: 0, data: [0xb0 | ch, 93, part === "chords" || part === "arp" ? 30 : 8] });
    if (part === "drums") {
      for (const d of a.drums) {
        const t = toTick(d.start, 4);
        const v = Math.max(1, Math.min(127, Math.round(d.vel * 112 + (humanize ? (r() * 2 - 1) * 6 : 0))));
        ev.push({ tick: t, data: [0x99, GM_DRUM[d.hit], v] }, { tick: t + ppq / 4, data: [0x89, GM_DRUM[d.hit], 0] });
      }
    } else {
      for (const [beat, inst] of a.programs[part]) ev.push({ tick: Math.round(beat * ppq), data: [0xc0 | ch, GM_PROGRAM[inst] ?? 0] });
      const jitter = part === "chords" ? 10 : part === "bass" ? 4 : 7;
      for (const e of a.events) {
        if (e.part !== part) continue;
        const t = toTick(e.start, jitter);
        const off = Math.max(t + 10, Math.round((e.start + e.dur) * ppq));
        const v = Math.max(1, Math.min(127, Math.round(e.vel * 112 + (humanize ? (r() * 2 - 1) * 7 : 0))));
        ev.push({ tick: t, data: [0x90 | ch, e.midi, v] }, { tick: off, data: [0x80 | ch, e.midi, 0] });
      }
    }
    if (ev.length > 5) tracks.push(ev);
  }
  return { tracks, totalBeats: a.totalBeats, beatSec: a.beatSec };
}

async function fluidRender(fluid: string, sf2: string, mid: string, out: string): Promise<void> {
  const r = await run(fluid, [
    "-ni", "-q", "-g", "0.45", "-r", "44100", "-R", "1", "-C", "1",
    "-o", "synth.polyphony=512", "-o", "synth.reverb.room-size=0.62", "-o", "synth.reverb.damp=0.35", "-o", "synth.reverb.width=0.9",
    "-o", "synth.reverb.level=0.75", "-o", "audio.file.format=float", "-F", out, "-T", "wav", sf2, mid,
  ], { timeoutMs: 600_000 });
  if (!fs.existsSync(out) || fs.statSync(out).size < 100) throw new Error(`FluidSynth render failed: ${(r.stderr || r.stdout).slice(-1500)}`);
}

/** Render a composition with real sampled instruments (FluidSynth + SoundFont). Same score format as the synth renderer. */
export async function renderCompositionSoundfont(
  comp: Composition, wavPath: string, midiPath?: string, stemsBase?: string, opts: { soundfont?: string } = {},
): Promise<RenderResult & { soundfont: string }> {
  const fluid = findFluidsynth();
  const sf2 = resolveSoundfont(opts.soundfont);
  if (!fluid || !sf2) throw new Error('SoundFont renderer not installed. Run audio_setup with install:"soundfont" (FluidSynth + GeneralUser GS, ~35 MB).');
  const tail = comp.loop ? 0 : 2.5;
  const full = buildMidi(comp);
  const totalSec = full.totalBeats * full.beatSec;
  const outLen = Math.round((totalSec + tail) * 44100);
  if (midiPath) writeMidiRaw(midiPath, buildMidi(comp, undefined, false, 0).tracks);

  const renderTracks = async (tracks: MidiEvent[][]): Promise<[Float32Array, Float32Array]> => {
    const mid = tmpFile(".mid"), raw = tmpFile(".wav");
    try {
      writeMidiRaw(mid, tracks);
      await fluidRender(fluid, sf2, mid, raw);
      const w = readWav(raw);
      const L = w.channels[0], R = w.channels[1] ?? w.channels[0];
      const oa = new Float32Array(outLen), ob = new Float32Array(outLen);
      oa.set(L.subarray(0, outLen)); ob.set(R.subarray(0, outLen));
      if (comp.loop) {
        for (let i = outLen; i < L.length; i++) { oa[(i - outLen) % outLen] += L[i]; ob[(i - outLen) % outLen] += R[i]; }
      } else {
        const fade = Math.min(outLen, Math.round(1.5 * 44100));
        for (let i = 0; i < fade; i++) { const g = 1 - i / fade; oa[outLen - fade + i] *= g; ob[outLen - fade + i] *= g; }
      }
      return [oa, ob];
    } finally {
      fs.rmSync(mid, { force: true });
      fs.rmSync(raw, { force: true });
    }
  };

  const master = await renderTracks(full.tracks);
  let peak = 0;
  for (const c of master) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  const gain = peak > 1e-9 ? 0.89 / peak : 1;
  for (const c of master) for (let i = 0; i < c.length; i++) c[i] *= gain;
  softClip(master, 1.02);
  writeWav(wavPath, master);

  let stems: Record<string, string> | undefined;
  if (stemsBase) {
    stems = {};
    for (const p of PARTS) {
      const one = buildMidi(comp, p);
      if (one.tracks.length < 2) continue;
      const s = await renderTracks(one.tracks);
      for (const c of s) for (let i = 0; i < c.length; i++) c[i] *= gain; // same gain as the master: stems sum back to the mix
      const f = `${stemsBase}_${p}.wav`;
      writeWav(f, s);
      stems[p] = f;
    }
  }
  const a = arrange(comp);
  return { seconds: outLen / 44100, bars: a.totalBeats / a.bpb, sectionsPlayed: a.order, stems, soundfont: path.basename(sf2) };
}

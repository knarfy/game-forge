import fs from "node:fs";

export const SR = 44100;

/** Write interleaved-or-mono float buffers (-1..1) as 16-bit PCM WAV. */
export function writeWav(file: string, channels: Float32Array[], sampleRate = SR): void {
  const n = channels[0].length;
  const ch = channels.length;
  const buf = Buffer.alloc(44 + n * ch * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * ch * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * ch * 2, 28);
  buf.writeUInt16LE(ch * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * ch * 2, 40);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      buf.writeInt16LE(Math.round(v * 32767), o);
      o += 2;
    }
  fs.writeFileSync(file, buf);
}

/** Peak-normalize a set of channels to the target peak (default -1 dBFS). */
export function normalize(channels: Float32Array[], peak = 0.89): void {
  let m = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  if (m < 1e-9) return;
  const g = peak / m;
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= g;
}

/** Soft clip (tanh-ish) for glue. */
export function softClip(channels: Float32Array[], drive = 1.2): void {
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] = Math.tanh(c[i] * drive) / Math.tanh(drive);
}

export function durationOfWav(file: string): number {
  const b = fs.readFileSync(file);
  const ch = b.readUInt16LE(22);
  const sr = b.readUInt32LE(24);
  const bits = b.readUInt16LE(34);
  // find data chunk
  let off = 12;
  while (off < b.length - 8) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === "data") return size / (sr * ch * (bits / 8));
    off += 8 + size;
  }
  return 0;
}

// ---------------------------------------------------------------- MIDI

export interface MidiNote {
  track: number;
  channel: number;
  start: number; // beats
  dur: number; // beats
  pitch: number;
  vel: number;
}

function vlq(n: number): number[] {
  const bytes = [n & 0x7f];
  n >>= 7;
  while (n > 0) {
    bytes.unshift((n & 0x7f) | 0x80);
    n >>= 7;
  }
  return bytes;
}

export function writeMidi(
  file: string,
  notes: MidiNote[],
  bpm: number,
  trackNames: string[],
  programs: number[],
  beatsPerBar = 4,
): void {
  const tpq = 480;
  const tracks: number[][] = [];
  // tempo track
  const us = Math.round(60_000_000 / bpm);
  tracks.push([
    0, 0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff,
    0, 0xff, 0x58, 0x04, beatsPerBar, 2, 24, 8,
    0, 0xff, 0x2f, 0x00,
  ]);
  trackNames.forEach((name, ti) => {
    const evs: { t: number; d: number[] }[] = [];
    const mine = notes.filter((n) => n.track === ti);
    const ch = mine[0]?.channel ?? ti;
    for (const n of mine) {
      evs.push({ t: Math.round(n.start * tpq), d: [0x90 | n.channel, n.pitch, Math.max(1, Math.min(127, n.vel))] });
      evs.push({ t: Math.round((n.start + n.dur) * tpq), d: [0x80 | n.channel, n.pitch, 0] });
    }
    evs.sort((a, b) => a.t - b.t || (a.d[0] & 0xf0) - (b.d[0] & 0xf0));
    const data: number[] = [];
    const nameBytes = [...Buffer.from(name, "utf8")];
    data.push(0, 0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes);
    if (ch !== 9) data.push(0, 0xc0 | ch, programs[ti] ?? 0);
    let last = 0;
    for (const e of evs) {
      data.push(...vlq(e.t - last), ...e.d);
      last = e.t;
    }
    data.push(0, 0xff, 0x2f, 0x00);
    tracks.push(data);
  });
  const header = Buffer.alloc(14);
  header.write("MThd", 0);
  header.writeUInt32LE(0, 4);
  header.writeUInt32BE(6, 4);
  header.writeUInt16BE(1, 8);
  header.writeUInt16BE(tracks.length, 10);
  header.writeUInt16BE(tpq, 12);
  const chunks = tracks.map((t) => {
    const h = Buffer.alloc(8);
    h.write("MTrk", 0);
    h.writeUInt32BE(t.length, 4);
    return Buffer.concat([h, Buffer.from(t)]);
  });
  fs.writeFileSync(file, Buffer.concat([header, ...chunks]));
}

/** Read a PCM (8/16/24/32-bit) or float WAV into per-channel float buffers. */
export function readWav(file: string): { sampleRate: number; channels: Float32Array[] } {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error(`Not a WAV file: ${file}`);
  let p = 12, fmt = 1, ch = 1, sr = SR, bits = 16, data = -1, len = 0;
  while (p + 8 <= b.length) {
    const id = b.toString("ascii", p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === "fmt ") { fmt = b.readUInt16LE(p + 8); ch = b.readUInt16LE(p + 10); sr = b.readUInt32LE(p + 12); bits = b.readUInt16LE(p + 22); if (fmt === 0xfffe) fmt = b.readUInt16LE(p + 32); }
    if (id === "data") { data = p + 8; len = Math.min(size, b.length - data); break; }
    p += 8 + size + (size & 1);
  }
  if (data < 0) throw new Error(`WAV without data chunk: ${file}`);
  const bps = bits / 8, frames = Math.floor(len / (bps * ch));
  const out = Array.from({ length: ch }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++)
    for (let c = 0; c < ch; c++) {
      const o = data + (f * ch + c) * bps;
      out[c][f] = fmt === 3 ? (bits === 64 ? b.readDoubleLE(o) : b.readFloatLE(o)) : bits === 16 ? b.readInt16LE(o) / 32768 : bits === 24 ? b.readIntLE(o, 3) / 8388608 : bits === 32 ? b.readInt32LE(o) / 2147483648 : (b[o] - 128) / 128;
    }
  return { sampleRate: sr, channels: out };
}

export interface MidiEvent { tick: number; data: number[] }

/** Write a type-1 MIDI from raw per-track events (ticks at 480 ppq). Track 0 should hold tempo/meta. */
export function writeMidiRaw(file: string, tracks: MidiEvent[][]): void {
  const chunks = tracks.map((evs) => {
    const sorted = [...evs].sort((a, b) => a.tick - b.tick || order(a) - order(b));
    const data: number[] = [];
    let last = 0;
    for (const e of sorted) { data.push(...vlq(Math.max(0, e.tick - last)), ...e.data); last = Math.max(last, e.tick); }
    data.push(0, 0xff, 0x2f, 0x00);
    const h = Buffer.alloc(8);
    h.write("MTrk", 0);
    h.writeUInt32BE(data.length, 4);
    return Buffer.concat([h, Buffer.from(data)]);
  });
  const header = Buffer.alloc(14);
  header.write("MThd", 0);
  header.writeUInt32BE(6, 4);
  header.writeUInt16BE(1, 8);
  header.writeUInt16BE(tracks.length, 10);
  header.writeUInt16BE(480, 12);
  fs.writeFileSync(file, Buffer.concat([header, ...chunks]));
  // meta/program/controller first, then note-offs, then note-ons at the same tick
  function order(e: MidiEvent): number { const s = e.data[0] & 0xf0; return e.data[0] === 0xff || s === 0xc0 || s === 0xb0 ? 0 : s === 0x80 ? 1 : 2; }
}

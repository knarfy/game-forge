import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { run, detectTools, requireTool, tmpFile } from "./system.js";
import { getKey } from "./project.js";

/** Free sound sources: your local libraries (Kenney, Sonniss GDC bundles, OpenGameArt packs...), Freesound (free API key)
 *  and Wikimedia Commons (no key). Every result carries its license and the attribution text it needs. */

export type LicenseFilter = "cc0" | "attribution" | "any";
export interface SoundHit {
  id: string; source: "library" | "freesound" | "wikimedia"; title: string; seconds?: number;
  license: string; commercial: boolean; attribution?: string; author?: string; url?: string; preview?: string; tags?: string[];
}

const UA = "GameForge-VSCode/0.3 (game asset tool)";
const AUDIO_EXT = /\.(wav|ogg|mp3|flac|aif|aiff|m4a|opus)$/i;

// ------------------------------------------------------------------ local libraries

interface Library { name: string; path: string; license: string; attribution?: string; files?: number }
const libsFile = () => path.join(os.homedir(), ".gameforge", "libraries.json");

export function listLibraries(): Library[] {
  try { return JSON.parse(fs.readFileSync(libsFile(), "utf8")); } catch { return []; }
}

function saveLibraries(l: Library[]): void {
  fs.mkdirSync(path.dirname(libsFile()), { recursive: true });
  fs.writeFileSync(libsFile(), JSON.stringify(l, null, 2), "utf8");
}

function walkAudio(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkAudio(p, out, depth + 1);
    else if (AUDIO_EXT.test(e.name)) out.push(p);
  }
  return out;
}

/** Register a folder or .zip of sounds as a searchable library. Zips are extracted into ~/.gameforge/libraries/<name>. */
export async function addLibrary(src: string, name: string, license: string, attribution?: string): Promise<Library> {
  if (!fs.existsSync(src)) throw new Error(`Not found: ${src}`);
  let dir = src;
  if (/\.zip$/i.test(src)) {
    dir = path.join(os.homedir(), ".gameforge", "libraries", name.replace(/[^\w.-]+/g, "_"));
    fs.mkdirSync(dir, { recursive: true });
    // Windows' own bsdtar reads zips; a GNU tar earlier on PATH (Git Bash) would treat "C:" as a remote host
    const sysTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    const r = await run(process.platform === "win32" && fs.existsSync(sysTar) ? sysTar : "tar", ["-xf", src, "-C", dir], { timeoutMs: 600_000 });
    if (r.code !== 0) throw new Error(`Could not extract ${src}: ${r.stderr.slice(-400)}`);
  }
  const files = walkAudio(dir).length;
  if (!files) throw new Error(`No audio files found in ${dir}`);
  const lib: Library = { name, path: dir, license, attribution, files };
  saveLibraries([...listLibraries().filter((l) => l.name !== name), lib]);
  return lib;
}

export function removeLibrary(name: string): boolean {
  const all = listLibraries();
  const lib = all.find((l) => l.name === name);
  saveLibraries(all.filter((l) => l.name !== name));
  // extracted zips live in our own folder: delete them; user folders are never touched
  const own = path.join(os.homedir(), ".gameforge", "libraries");
  if (lib && path.resolve(lib.path).startsWith(path.resolve(own) + path.sep)) fs.rmSync(lib.path, { recursive: true, force: true });
  return !!lib;
}

const tokens = (s: string) => s.toLowerCase().replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^a-z0-9áéíóúñü]+/i).filter((t) => t.length > 1);

function searchLibraries(query: string, limit: number): SoundHit[] {
  const q = tokens(query);
  const hits: (SoundHit & { score: number })[] = [];
  for (const lib of listLibraries()) {
    if (!fs.existsSync(lib.path)) continue;
    for (const f of walkAudio(lib.path)) {
      const rel = path.relative(lib.path, f);
      const t = tokens(rel.replace(AUDIO_EXT, ""));
      let score = 0;
      for (const w of q) {
        if (t.includes(w)) score += 3;
        else if (t.some((x) => x.startsWith(w) || w.startsWith(x) && x.length > 3)) score += 1;
      }
      if (score > 0) hits.push({
        score, id: `lib:${lib.name}:${rel.split(path.sep).join("/")}`, source: "library", title: rel.split(path.sep).join("/"), license: lib.license,
        commercial: !/NC|non[- ]?commercial/i.test(lib.license), attribution: lib.attribution, preview: f,
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...h }) => h);
}

// ------------------------------------------------------------------ Freesound (https://freesound.org/apiv2, free key)

function licenseInfo(name: string): { license: string; commercial: boolean; needsCredit: boolean } {
  const n = name.toLowerCase();
  if (n.includes("noncommercial") || /\bnc\b/.test(n) || n.includes("sampling+")) return { license: name, commercial: false, needsCredit: true };
  if (n.includes("creative commons 0") || n.includes("cc0") || n.includes("public domain") || n === "pd") return { license: "CC0 / public domain", commercial: true, needsCredit: false };
  return { license: name, commercial: true, needsCredit: true };
}

async function searchFreesound(query: string, filter: LicenseFilter, limit: number, maxSeconds?: number): Promise<SoundHit[]> {
  const key = getKey("freesound");
  if (!key) throw new Error('Freesound needs a free API key: create one at https://freesound.org/apiv2/apply and save it with "Game Forge: Set API Key" (freesound) or env FREESOUND_API_KEY.');
  const f: string[] = [];
  if (filter === "cc0") f.push('license:"Creative Commons 0"');
  if (filter === "attribution") f.push('license:("Creative Commons 0" OR "Attribution")');
  if (maxSeconds) f.push(`duration:[0 TO ${maxSeconds}]`);
  const u = new URL("https://freesound.org/apiv2/search/text/");
  u.searchParams.set("query", query);
  if (f.length) u.searchParams.set("filter", f.join(" "));
  u.searchParams.set("fields", "id,name,duration,license,username,previews,url,tags,avg_rating,num_downloads");
  u.searchParams.set("page_size", String(Math.min(50, limit)));
  u.searchParams.set("sort", "score");
  u.searchParams.set("token", key);
  const res = await fetch(u, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Freesound HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = (await res.json()) as { results: { id: number; name: string; duration: number; license: string; username: string; previews: Record<string, string>; url: string; tags: string[] }[] };
  return j.results.map((r) => {
    const licUrl = r.license;
    const lic = licenseInfo(/zero|\/0\//.test(licUrl) ? "Creative Commons 0" : /nc/.test(licUrl) ? "Attribution NonCommercial" : /by\//.test(licUrl) ? "Attribution (CC BY)" : licUrl);
    return {
      id: `freesound:${r.id}`, source: "freesound" as const, title: r.name, seconds: +r.duration.toFixed(2), license: lic.license, commercial: lic.commercial,
      author: r.username, url: r.url, preview: r.previews["preview-hq-ogg"] || r.previews["preview-hq-mp3"], tags: r.tags?.slice(0, 8),
      attribution: lic.needsCredit ? `"${r.name}" by ${r.username} (${r.url}), ${lic.license}` : undefined,
    };
  }).filter((h) => filter === "any" || h.commercial);
}

// ------------------------------------------------------------------ Wikimedia Commons (no key)

const stripHtml = (s?: string) => (s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

async function searchWikimedia(query: string, filter: LicenseFilter, limit: number): Promise<SoundHit[]> {
  const u = new URL("https://commons.wikimedia.org/w/api.php");
  const p = { action: "query", format: "json", generator: "search", gsrnamespace: "6", gsrsearch: `${query} filetype:audio -intitle:"LL-Q" -intitle:pronunciation`, gsrlimit: String(Math.min(50, limit * 3)), prop: "imageinfo", iiprop: "url|size|mime|metadata|extmetadata", iiextmetadatafilter: "LicenseShortName|Artist|LicenseUrl|ObjectName" };
  for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
  type WM = { error?: { code: string; info: string }; query?: { pages: Record<string, { title: string; index: number; imageinfo?: { url: string; descriptionurl: string; size: number; mime: string; metadata?: { name: string; value: unknown }[]; extmetadata?: Record<string, { value: string }> }[] }> } };
  let j: WM = {};
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(u, { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error(`Wikimedia HTTP ${res.status}`);
    j = (await res.json()) as WM;
    if (!j.error || !/busy|ratelimit|maxlag/i.test(j.error.code)) break;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  if (j.error) throw new Error(`Wikimedia: ${j.error.info}`);
  const pages = Object.values(j.query?.pages || {}).sort((a, b) => a.index - b.index);
  const out: SoundHit[] = [];
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    if (!ii || !/^audio\/|ogg|application\/ogg/.test(ii.mime)) continue;
    if (/^File:(LL-Q|.*pronunciation)/i.test(pg.title)) continue; // spoken-word pronunciations, not sound effects
    const len = ii.metadata?.find((m) => m.name === "length" || m.name === "playtime_seconds")?.value;
    const md = ii.extmetadata || {};
    const licName = stripHtml(md.LicenseShortName?.value) || "unknown";
    const l = licName.toLowerCase();
    const pd = /cc0|public domain|pd/.test(l);
    const by = /cc[ -]by(?!.*nc)/.test(l);
    const sa = /sa/.test(l);
    if (filter === "cc0" && !pd) continue;
    if (filter === "attribution" && !(pd || (by && !sa))) continue;
    if (!pd && !by) continue; // GFDL/fair use etc. are not usable in games
    const author = stripHtml(md.Artist?.value).slice(0, 120) || "unknown";
    out.push({
      id: `wikimedia:${pg.title}`, source: "wikimedia", title: pg.title.replace(/^File:/, ""), ...(typeof len === "number" || typeof len === "string" ? { seconds: +(+len).toFixed(2) } : {}), license: pd ? "CC0 / public domain" : licName,
      commercial: true, author, url: ii.descriptionurl, preview: ii.url,
      attribution: pd ? undefined : `"${pg.title.replace(/^File:/, "")}" by ${author} (${ii.descriptionurl}), ${licName}${sa ? " — share-alike: modified versions of this sound must keep the same license" : ""}`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchSounds(query: string, sources: ("library" | "freesound" | "wikimedia")[], filter: LicenseFilter, limit = 12, maxSeconds?: number): Promise<{ results: SoundHit[]; errors: Record<string, string> }> {
  const results: SoundHit[] = [];
  const errors: Record<string, string> = {};
  await Promise.all(sources.map(async (s) => {
    try {
      if (s === "library") results.push(...searchLibraries(query, limit));
      if (s === "freesound") results.push(...await searchFreesound(query, filter, limit, maxSeconds));
      if (s === "wikimedia") results.push(...await searchWikimedia(query, filter, limit));
    } catch (e) { errors[s] = e instanceof Error ? e.message : String(e); }
  }));
  const order = { library: 0, freesound: 1, wikimedia: 2 };
  return { results: results.sort((a, b) => order[a.source] - order[b.source]), errors };
}

/** Fetch a search hit to a local temp file (original for libraries, HQ preview for Freesound, original for Wikimedia). */
export async function fetchSound(id: string): Promise<{ file: string; temp: boolean; hit: Partial<SoundHit> }> {
  if (id.startsWith("lib:")) {
    const [, name, ...rest] = id.split(":");
    const lib = listLibraries().find((l) => l.name === name);
    if (!lib) throw new Error(`Library "${name}" not registered`);
    const file = path.join(lib.path, rest.join(":"));
    if (!fs.existsSync(file)) throw new Error(`Not found: ${file}`);
    return { file, temp: false, hit: { source: "library", license: lib.license, commercial: !/NC/i.test(lib.license), attribution: lib.attribution, title: rest.join(":") } };
  }
  let url: string, hit: Partial<SoundHit>;
  if (id.startsWith("freesound:")) {
    const key = getKey("freesound");
    if (!key) throw new Error("Freesound API key missing");
    const r = await fetch(`https://freesound.org/apiv2/sounds/${id.slice(10)}/?fields=id,name,license,username,previews,url&token=${key}`, { headers: { "User-Agent": UA } });
    if (!r.ok) throw new Error(`Freesound HTTP ${r.status}`);
    const s = (await r.json()) as { name: string; license: string; username: string; previews: Record<string, string>; url: string };
    const lic = licenseInfo(/zero|\/0\//.test(s.license) ? "Creative Commons 0" : /nc/.test(s.license) ? "Attribution NonCommercial" : "Attribution (CC BY)");
    url = s.previews["preview-hq-ogg"] || s.previews["preview-hq-mp3"];
    hit = { source: "freesound", title: s.name, license: lic.license, commercial: lic.commercial, author: s.username, url: s.url, attribution: lic.needsCredit ? `"${s.name}" by ${s.username} (${s.url}), ${lic.license}` : undefined };
  } else if (id.startsWith("wikimedia:")) {
    const title = id.slice(10);
    const u = new URL("https://commons.wikimedia.org/w/api.php");
    for (const [k, v] of Object.entries({ action: "query", format: "json", titles: title, prop: "imageinfo", iiprop: "url|mime|extmetadata", iiextmetadatafilter: "LicenseShortName|Artist" })) u.searchParams.set(k, v);
    const r = await fetch(u, { headers: { "User-Agent": UA } });
    if (!r.ok) throw new Error(`Wikimedia HTTP ${r.status}`);
    const j = (await r.json()) as { query?: { pages: Record<string, { title: string; imageinfo?: { url: string; descriptionurl: string; extmetadata?: Record<string, { value: string }> }[] }> } };
    const pg = Object.values(j.query?.pages || {})[0];
    const ii = pg?.imageinfo?.[0];
    if (!ii) throw new Error(`Wikimedia file not found: ${title}`);
    const licName = stripHtml(ii.extmetadata?.LicenseShortName?.value) || "unknown";
    const l = licName.toLowerCase();
    const pd = /cc0|public domain|pd/.test(l), by = /cc[ -]by(?!.*nc)/.test(l);
    if (!pd && !by) throw new Error(`"${title}" is licensed ${licName}: not usable in a game`);
    const author = stripHtml(ii.extmetadata?.Artist?.value).slice(0, 120) || "unknown";
    url = ii.url;
    hit = { source: "wikimedia", title: title.replace(/^File:/, ""), license: pd ? "CC0 / public domain" : licName, commercial: true, author, url: ii.descriptionurl,
      attribution: pd ? undefined : `"${title.replace(/^File:/, "")}" by ${author} (${ii.descriptionurl}), ${licName}` };
  } else throw new Error(`Unknown sound id "${id}" (expected lib:, freesound: or wikimedia:)`);
  const ext = path.extname(new URL(url).pathname) || ".ogg";
  const file = tmpFile(ext);
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Download HTTP ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return { file, temp: true, hit };
}

/** Convert/trim/normalize an external sound into a game-ready WAV. */
export async function prepareSound(src: string, out: string, o: { start?: number; seconds?: number; loudness?: number; mono?: boolean; fadeOut?: number } = {}): Promise<void> {
  const ff = requireTool(detectTools(), "ffmpeg", "ffmpeg is required");
  const af = ["silenceremove=start_periods=1:start_threshold=-60dB:start_silence=0.01"];
  if (o.fadeOut) af.push(`areverse,afade=t=in:d=${o.fadeOut},areverse`);
  af.push(`loudnorm=I=${o.loudness ?? -18}:TP=-1.5:LRA=11`, "aresample=44100");
  const args = ["-y", "-hide_banner", "-loglevel", "error", ...(o.start ? ["-ss", String(o.start)] : []), "-i", src, ...(o.seconds ? ["-t", String(o.seconds)] : []), "-af", af.join(","), ...(o.mono ? ["-ac", "1"] : []), "-c:a", "pcm_s16le", out];
  const r = await run(ff, args, { timeoutMs: 300_000 });
  if (r.code !== 0) throw new Error(`ffmpeg: ${r.stderr.slice(-600)}`);
}

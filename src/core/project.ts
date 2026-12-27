import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export type Engine = "godot" | "unity" | "unreal";
export type AssetType = "music" | "voice" | "sfx" | "image" | "model" | "dialogue" | "material" | "font";

export interface VoiceCast {
  provider: "sapi" | "elevenlabs" | "openai" | "kokoro" | "piper" | "chatterbox";
  /** Voice id; for chatterbox a reference WAV (5-15 s) to clone, relative to the project or absolute. */
  voice: string;
  exaggeration?: number; // chatterbox emotion intensity 0..1.5
  rate?: number; // SAPI -10..10, OpenAI/ElevenLabs speed 0.5..2 (mapped)
  pitch?: number; // semitones applied in post (ffmpeg)
  effect?: string; // none|deep|high|radio|robot|cave|monster
  instructions?: string; // OpenAI style instructions
}

export interface GameForgeConfig {
  name: string;
  engine: Engine;
  engineProjectDir: string; // relative to project root
  assetsDir: string; // relative to project root
  languages: string[];
  providers: {
    music: string;
    voice: string;
    sfx: string;
    image: string;
    model3d: string;
  };
  imageModel?: string;
  cast: Record<string, Record<string, VoiceCast>>;
  tools?: Partial<Record<"blender" | "godot" | "unity" | "unreal" | "ffmpeg" | "python", string>>;
  /** Set when an existing game was brought in with project_adopt (review / validate / finish it). */
  adopted?: { date: string; mode: "validate" | "improve" | "finish"; engine_version?: string; original_commit?: string; branch?: string };
}

export const DEFAULT_CONFIG: GameForgeConfig = {
  name: "My Game",
  engine: "godot",
  engineProjectDir: "game",
  assetsDir: "assets",
  languages: ["en", "es"],
  providers: { music: "procedural", voice: "sapi", sfx: "procedural", image: "openai", model3d: "blender" },
  imageModel: "gpt-image-1",
  cast: {},
};

export const ASSET_DIRS: Record<AssetType, string> = {
  music: "music",
  voice: "voice",
  sfx: "sfx",
  image: "images",
  model: "models",
  dialogue: "dialogue",
  material: "materials",
  font: "fonts",
};

export function projectRoot(explicit?: string): string {
  return path.resolve(explicit || process.env.GAMEFORGE_PROJECT || process.cwd());
}

export function configPath(root: string): string {
  return path.join(root, "gameforge.config.json");
}

export function loadConfig(root: string): GameForgeConfig {
  const p = configPath(root);
  if (!fs.existsSync(p)) return structuredClone(DEFAULT_CONFIG);
  const raw = JSON.parse(fs.readFileSync(p, "utf8"));
  return {
    ...structuredClone(DEFAULT_CONFIG),
    ...raw,
    providers: { ...DEFAULT_CONFIG.providers, ...(raw.providers || {}) },
    cast: raw.cast || {},
  };
}

/** Cross-process lock (several MCP servers write the same files). Stale locks expire after 15 s. */
export function withLock<T>(target: string, fn: () => T): T {
  const lock = target + ".lock";
  const t0 = Date.now();
  const sab = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 15_000) fs.rmSync(lock, { recursive: true, force: true });
      } catch { /* lock vanished */ }
      if (Date.now() - t0 > 30_000) throw new Error(`Timed out waiting for lock ${lock}`);
      Atomics.wait(sab, 0, 0, 15 + Math.random() * 25);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/** Write via temp file + rename so readers never see a half-written JSON. */
export function writeFileAtomic(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i > 20) { fs.rmSync(tmp, { force: true }); throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // Windows: target briefly open by a reader
    }
  }
}

export function saveConfig(root: string, cfg: GameForgeConfig): void {
  withLock(configPath(root), () => writeFileAtomic(configPath(root), JSON.stringify(cfg, null, 2) + "\n"));
}

/** Read-modify-write the config under the lock (safe with concurrent servers). */
export function updateConfig(root: string, fn: (cfg: GameForgeConfig) => void): GameForgeConfig {
  return withLock(configPath(root), () => {
    const cfg = loadConfig(root);
    fn(cfg);
    writeFileAtomic(configPath(root), JSON.stringify(cfg, null, 2) + "\n");
    return cfg;
  });
}

export function slug(name: string): string {
  const s = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s || "asset";
}

export function assetDir(root: string, type: AssetType, sub?: string): string {
  const cfg = loadConfig(root);
  const d = path.join(root, cfg.assetsDir, ASSET_DIRS[type], ...(sub ? [sub] : []));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export interface ManifestEntry {
  path: string; // relative to project root, forward slashes
  type: AssetType;
  name: string;
  provider: string;
  prompt?: string;
  params?: unknown;
  license: string;
  created: string;
  loop?: boolean;
  /** Credit line required by the license (CC BY...), collected by credits_generate. */
  attribution?: string;
  /** Where an external asset came from (URL or library). */
  source?: string;
  /** false = not cleared for commercial use; "check" = verify the license yourself. */
  commercial?: boolean | "check";
  extra?: Record<string, unknown>;
}

function manifestPath(root: string): string {
  const cfg = loadConfig(root);
  const dir = path.join(root, cfg.assetsDir);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "manifest.json");
}

export function readManifest(root: string): ManifestEntry[] {
  const p = manifestPath(root);
  if (!fs.existsSync(p)) return [];
  const raw = fs.readFileSync(p, "utf8");
  try {
    // entries whose file was deleted (scratch models, replaced takes) are dropped here; the next registerAsset writes the pruned list
    return ((JSON.parse(raw).assets || []) as ManifestEntry[]).filter((e) => !e.path || fs.existsSync(path.join(root, e.path)));
  } catch (e) {
    // Never silently treat a corrupt manifest as empty (the next write would wipe it): keep a copy and fail loudly.
    fs.copyFileSync(p, p + ".corrupt");
    throw new Error(`assets/manifest.json is not valid JSON (copy saved as manifest.json.corrupt): ${(e as Error).message}`);
  }
}

export function registerAsset(root: string, entry: Omit<ManifestEntry, "created" | "path"> & { absPath: string }): ManifestEntry {
  const rel = path.relative(root, entry.absPath).split(path.sep).join("/");
  const { absPath: _abs, ...rest } = entry;
  const e: ManifestEntry = { ...rest, path: rel, created: new Date().toISOString() };
  const mp = manifestPath(root);
  withLock(mp, () => {
    const list = readManifest(root).filter((x) => x.path !== rel);
    list.push(e);
    writeFileAtomic(mp, JSON.stringify({ assets: list }, null, 2) + "\n");
  });
  return e;
}

export const LICENSES: Record<string, string> = {
  procedural: "Generated locally by Game Forge: you own it, free for commercial use.",
  blender: "Generated locally with Blender: you own it, free for commercial use.",
  mpfb: "MPFB/MakeHuman: body, skins, hair and clothes are CC0. You own the character, free for commercial use.",
  sapi: "Windows built-in voice: fine for prototyping; check Microsoft's terms before shipping commercially.",
  elevenlabs: "ElevenLabs: commercial rights depend on your ElevenLabs plan (paid plans include them).",
  openai: "OpenAI: you own the output per OpenAI terms; disclose AI voices to players where required.",
  stability: "Stability AI: commercial use per your Stability AI license/plan.",
  soundfont: "Composed by Game Forge and rendered with the GeneralUser GS SoundFont (free for commercial music): you own it.",
  acestep: "ACE-Step 1.5 (MIT): free for commercial use. Listen for unintended similarity to existing songs before shipping.",
  kokoro: "Kokoro-82M (Apache 2.0): free for commercial use.",
  piper: "Piper voice: license depends on the voice dataset (see params.voiceLicense).",
  chatterbox: "Chatterbox (Resemble AI, MIT): free for commercial use; inaudible Perth watermark. Only clone voices you have rights to.",
  musicgen: "MusicGen weights are CC-BY-NC 4.0: treat output as NON-COMMERCIAL (prototype/placeholder only).",
  sdxl: "SDXL 1.0 (CreativeML Open RAIL++-M): commercial use allowed, subject to the license use restrictions.",
  materials: "Procedural PBR material generated locally by Game Forge: you own it, free for commercial use.",
  ofl: "SIL Open Font License 1.1: free to use, embed and ship in commercial games; keep the OFL.txt next to the font.",
  meshy: "Meshy: commercial rights depend on your Meshy plan (free tier is CC BY 4.0).",
};

export function keysFile(): string {
  return path.join(os.homedir(), ".gameforge", "keys.json");
}

const ENV_NAMES: Record<string, string> = {
  elevenlabs: "ELEVENLABS_API_KEY",
  openai: "OPENAI_API_KEY",
  stability: "STABILITY_API_KEY",
  meshy: "MESHY_API_KEY",
  freesound: "FREESOUND_API_KEY",
};

export function getKey(provider: string): string | undefined {
  const env = ENV_NAMES[provider];
  if (env && process.env[env]) return process.env[env];
  try {
    const k = JSON.parse(fs.readFileSync(keysFile(), "utf8"));
    return k[provider] || undefined;
  } catch {
    return undefined;
  }
}

export function requireKey(provider: string): string {
  const k = getKey(provider);
  if (!k)
    throw new Error(
      `No API key for "${provider}". Set env ${ENV_NAMES[provider]} or run "Game Forge: Set API Key" in VS Code (stored in ${keysFile()}).`,
    );
  return k;
}

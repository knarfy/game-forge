/** Studio tools that edit saved scene specs (lighting, scatter, VFX, cutscenes), build UI screens and export builds. */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, registerAsset, assetDir, LICENSES, slug, withLock } from "./project.js";
import { detectTools, requireTool, run } from "./system.js";
import { engineDir, engineProjectExists, findUProject, installRuntime, godotImport } from "./engine.js";
import { buildScene, playtestGodot, godotErrors, guardManualEdits, type SceneSpec } from "./scene.js";

type V3 = [number, number, number];
type Obj = Record<string, unknown>;

const UA = "GameForge-VSCode/0.4 (game asset tool)";

// ------------------------------------------------------------------ saved specs

export function specFile(root: string, name: string): string {
  return path.join(root, ".gameforge", "scenes", `${name}.spec.json`);
}

export function saveSpec(root: string, spec: SceneSpec): void {
  const f = specFile(root, spec.name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(spec, null, 1));
}

export function listScenes(root: string): string[] {
  const d = path.join(root, ".gameforge", "scenes");
  return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith(".spec.json")).map((f) => f.slice(0, -10)) : [];
}

export function loadSpec(root: string, name: string): SceneSpec {
  const f = specFile(root, name);
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  // scenes built before specs were stored centrally (Godot keeps a copy next to the .tscn)
  const cfg = loadConfig(root);
  const g = path.join(engineDir(root, cfg), "scenes", `${name}.scene.json`);
  if (fs.existsSync(g)) return JSON.parse(fs.readFileSync(g, "utf8"));
  throw new Error(`Scene "${name}" has no saved spec. Build it first with scene_build. Known scenes: ${listScenes(root).join(", ") || "none"}`);
}

/** Apply a change to a saved scene spec, rebuild it and (Godot) return a screenshot from the player or camera. */
export async function patchScene(root: string, name: string, fn: (s: SceneSpec & Obj) => void, o: { rebuild?: boolean; screenshot?: boolean; steps?: Obj[]; overwriteManualEdits?: boolean } = {}) {
  const cfg0 = loadConfig(root);
  if (o.rebuild !== false && cfg0.engine === "godot") guardManualEdits(root, engineDir(root, cfg0), name, !!o.overwriteManualEdits);
  // read-modify-write under a cross-process lock so two agents' scene tools never drop each other's change
  fs.mkdirSync(path.dirname(specFile(root, name)), { recursive: true });
  const spec = withLock(specFile(root, name), () => {
    const sp = loadSpec(root, name) as SceneSpec & Obj;
    fn(sp);
    saveSpec(root, sp);
    return sp;
  });
  if (o.rebuild === false) return { saved: specFile(root, name), rebuilt: false, images: [] as string[] };
  const built = (await buildScene(root, { ...spec, main: false }, { overwriteManualEdits: o.overwriteManualEdits })) as Obj & { images?: string[] };
  const images: string[] = [...(built.images || [])];
  let playtest: Obj | undefined;
  const cfg = loadConfig(root);
  if (o.screenshot !== false && cfg.engine === "godot" && built.ok) {
    const scene = built.scene as string;
    const r = await playtestGodot(root, { scene, steps: o.steps || [{ wait: 45 }, { screenshot: `${name}_view` }], resolution: "1280x720", timeoutS: 180 });
    images.push(...r.screenshots);
    playtest = { ok: r.report.ok, errors: r.report.errors, failures: r.report.failures, cutscenes: r.report.cutscenes, profile: r.report.profile };
  }
  const { images: _i, ...rest } = built;
  return { ...rest, playtest, images };
}

// ------------------------------------------------------------------ lighting presets

export const LIGHTING_PRESETS: Record<string, Obj> = {
  golden_hour: { tonemap: "agx", exposure: 1.0, sky: { top: "#3b5a8c", horizon: "#f0a868", ground: "#4a3a30" }, sun: { color: "#ffb36b", energy: 1.6, pitch: -14, softness: 1.5 }, ambient: { energy: 0.5 }, glow: { intensity: 0.6, bloom: 0.05 }, ssao: true, adjustments: { contrast: 1.05, saturation: 1.08 } },
  overcast_soft: { tonemap: "agx", exposure: 1.1, sky: { top: "#7f8a96", horizon: "#c3c9cf" }, sun: { color: "#e8ecf2", energy: 0.5, pitch: -65, softness: 4.0 }, ambient: { energy: 0.9 }, ssao: { intensity: 1.5 }, fog: { density: 0.004, color: "#b8c0c8" } },
  noon_clear: { tonemap: "agx", exposure: 1.0, sun: { color: "#fff4e0", energy: 1.4, pitch: -60 }, ambient: { energy: 0.6 }, ssao: true, glow: { intensity: 0.3 } },
  night_moon: { tonemap: "agx", exposure: 1.3, sky: { top: "#03050d", horizon: "#121a30", ground: "#05070c", energy: 0.6 }, sun: { color: "#9db3ff", energy: 0.25, pitch: -40, softness: 0.8 }, ambient: { color: "#1a2238", energy: 0.35 }, glow: { intensity: 1.0, bloom: 0.08, threshold: 0.9 }, ssao: true, volumetric_fog: { density: 0.012, albedo: "#8090b0" } },
  night_lamps: { tonemap: "agx", exposure: 1.4, sky: { top: "#04060e", horizon: "#1b1f33", energy: 0.5 }, sun: { color: "#7f95d8", energy: 0.12, pitch: -35 }, ambient: { color: "#151a2a", energy: 0.3 }, glow: { intensity: 1.1, bloom: 0.1, threshold: 0.85 }, ssao: true, volumetric_fog: { density: 0.02, albedo: "#d8c8b0", anisotropy: 0.5 } },
  interior_warm: { tonemap: "agx", exposure: 1.2, background_color: "#120e0b", sun: { enabled: false }, ambient: { color: "#3a2a1e", energy: 0.35 }, glow: { intensity: 0.8, bloom: 0.06 }, ssao: { radius: 0.8, intensity: 2.5 }, ssil: true, adjustments: { saturation: 1.05 } },
  foggy_morning: { tonemap: "agx", exposure: 1.1, sky: { top: "#9aa8b5", horizon: "#d9dde0" }, sun: { color: "#ffe2c0", energy: 0.8, pitch: -12, softness: 3 }, ambient: { energy: 0.7 }, volumetric_fog: { density: 0.035, albedo: "#e8ecef", anisotropy: 0.6 }, ssao: true },
  horror: { tonemap: "agx", exposure: 0.9, sky: { top: "#050606", horizon: "#141816", energy: 0.4 }, sun: { color: "#8fa39a", energy: 0.08, pitch: -30 }, ambient: { color: "#0d1210", energy: 0.2 }, volumetric_fog: { density: 0.03, albedo: "#9aa59f" }, ssao: { intensity: 3 }, adjustments: { saturation: 0.6, contrast: 1.15 } },
};

// ------------------------------------------------------------------ scatter

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ScatterOpts {
  group: string;
  models: string[];
  count: number;
  center?: V3;
  size?: [number, number];
  radius?: number;
  min_spacing?: number;
  scale?: [number, number];
  rotate?: boolean;
  avoid?: { center: V3; radius: number }[];
  keep_clear_of_spec?: number;
  collision?: "box" | "mesh" | false;
  y?: number;
  seed?: number;
}

export function scatterObjects(spec: SceneSpec & Obj, o: ScatterOpts): { placed: number; requested: number } {
  const r = rng(o.seed ?? 1);
  const c = o.center || [0, 0, 0];
  const minD = o.min_spacing ?? 1.5;
  const keep = o.keep_clear_of_spec ?? 1.8;
  const blockers: { x: number; z: number; r: number }[] = [];
  for (const a of o.avoid || []) blockers.push({ x: a.center[0], z: a.center[2], r: a.radius });
  const others = [...(spec.objects || []).filter((x) => (x as Obj).group !== o.group), ...(spec.npcs || []), ...(spec.player ? [spec.player] : [])] as Obj[];
  for (const x of others) if (Array.isArray(x.position)) blockers.push({ x: (x.position as number[])[0], z: (x.position as number[])[2], r: keep });
  const pts: { x: number; z: number }[] = [];
  let tries = 0;
  while (pts.length < o.count && tries < o.count * 60) {
    tries++;
    let x: number, z: number;
    if (o.radius) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * o.radius;
      x = c[0] + Math.cos(a) * d; z = c[2] + Math.sin(a) * d;
    } else {
      const s = o.size || [20, 20];
      x = c[0] + (r() - 0.5) * s[0]; z = c[2] + (r() - 0.5) * s[1];
    }
    if (blockers.some((b) => Math.hypot(b.x - x, b.z - z) < b.r)) continue;
    if (pts.some((p) => Math.hypot(p.x - x, p.z - z) < minD)) continue;
    pts.push({ x, z });
  }
  const objs = (spec.objects || []).filter((x) => (x as Obj).group !== o.group) as Obj[];
  const sc = o.scale || [0.85, 1.15];
  pts.forEach((p, i) => {
    objs.push({
      name: `${o.group}_${String(i + 1).padStart(3, "0")}`,
      group: o.group,
      model: o.models[Math.floor(r() * o.models.length)],
      position: [+p.x.toFixed(3), o.y ?? c[1], +p.z.toFixed(3)],
      rotation_y: o.rotate === false ? 0 : Math.round(r() * 360),
      scale: +(sc[0] + r() * (sc[1] - sc[0])).toFixed(3),
      collision: o.collision === "mesh" ? true : o.collision === false ? false : "box",
    });
  });
  spec.objects = objs as SceneSpec["objects"];
  return { placed: pts.length, requested: o.count };
}

// ------------------------------------------------------------------ UI

export interface UiSpec {
  languages?: string[];
  font?: string; // Google Fonts family (OFL), e.g. "Cormorant Garamond"
  font_size?: number;
  colors?: Record<string, string>;
  corner_radius?: number;
  start_scene?: string;
  screens: Record<string, Obj>;
  hud?: Obj[];
  settings_labels?: Record<string, Obj>;
}

async function fetchJson(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/vnd.github+json" } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

/** Download an OFL family from github.com/google/fonts into dir. Returns the font file and license paths. */
export async function downloadGoogleFont(family: string, dir: string): Promise<{ font: string; license: string; files: string[] }> {
  const key = family.toLowerCase().replace(/[^a-z0-9]/g, "");
  let list: { name: string; download_url: string }[];
  try {
    list = (await fetchJson(`https://api.github.com/repos/google/fonts/contents/ofl/${key}`)) as typeof list;
  } catch (e) {
    throw new Error(`Font "${family}" not found in Google Fonts' OFL collection (${(e as Error).message}). Use the exact family name from fonts.google.com, e.g. "Cormorant Garamond", "Inter", "Lora", "Cinzel", "Merriweather", "IM Fell English", "Noto Serif JP".`);
  }
  const ttfs = list.filter((f) => /\.(ttf|otf)$/i.test(f.name));
  if (!ttfs.length) throw new Error(`No font files for ${family}`);
  const pick = ttfs.find((f) => !/italic/i.test(f.name) && /\[.*wght.*\]/.test(f.name)) || ttfs.find((f) => /-Regular\./.test(f.name)) || ttfs.find((f) => !/italic/i.test(f.name)) || ttfs[0];
  const bold = ttfs.find((f) => /-Bold\./.test(f.name));
  fs.mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  for (const f of [pick, ...(bold && bold !== pick ? [bold] : [])]) {
    const r = await fetch(f.download_url, { headers: { "User-Agent": UA } });
    if (!r.ok) throw new Error(`download ${f.name}: HTTP ${r.status}`);
    const out = path.join(dir, f.name.replace(/[\[\],]/g, "_"));
    fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
    files.push(out);
  }
  const lic = list.find((f) => /^OFL\.txt$/i.test(f.name));
  const licPath = path.join(dir, `${key}_OFL.txt`);
  if (lic) {
    const r = await fetch(lic.download_url, { headers: { "User-Agent": UA } });
    if (r.ok) fs.writeFileSync(licPath, Buffer.from(await r.arrayBuffer()));
  }
  return { font: files[0], license: licPath, files };
}

const MENU_TSCN = (screen: string, name: string) => `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://addons/gameforge/gf_ui.gd" id="1_gfui"]

[node name="${name}" type="Control"]
layout_mode = 3
anchors_preset = 15
anchor_right = 1.0
anchor_bottom = 1.0
grow_horizontal = 2
grow_vertical = 2
script = ExtResource("1_gfui")
screen = "${screen}"
`;

function godotMainScene(edir: string): string {
  const f = path.join(edir, "project.godot");
  const m = fs.existsSync(f) ? /run\/main_scene="([^"]+)"/.exec(fs.readFileSync(f, "utf8")) : null;
  return m ? m[1] : "";
}

function setGodotMainScene(edir: string, scene: string): void {
  const f = path.join(edir, "project.godot");
  let t = fs.readFileSync(f, "utf8");
  if (/run\/main_scene=/.test(t)) t = t.replace(/run\/main_scene="[^"]*"/, `run/main_scene="${scene}"`);
  else if (/\[application\]/.test(t)) t = t.replace(/\[application\]\r?\n/, (m) => `${m}\nrun/main_scene="${scene}"\n`);
  else t += `\n[application]\n\nrun/main_scene="${scene}"\n`;
  fs.writeFileSync(f, t);
}

export async function buildUi(root: string, ui: UiSpec, o: { make_main?: boolean; screenshot?: boolean }) {
  const cfg = loadConfig(root);
  if (cfg.engine !== "godot") throw new Error(`ui_build generates runtime UI for Godot. For ${cfg.engine}, write the UI spec to docs (ui_spec) and build it with the engine's UI tools (Unity UI Toolkit / UMG); the JSON format and theme still apply.`);
  const edir = engineDir(root, cfg);
  if (!engineProjectExists("godot", edir)) throw new Error("No Godot project yet: run engine_create_project first.");
  installRuntime(root, cfg);
  const uiDir = path.join(edir, "ui");
  fs.mkdirSync(uiDir, { recursive: true });
  const notes: string[] = [];
  const out: Obj = { ...ui, languages: ui.languages || cfg.languages };
  // errors that would ship broken UI
  const langs = out.languages as string[];
  const missing: string[] = [];
  const checkText = (where: string, t: unknown) => {
    if (t && typeof t === "object") for (const l of langs) if (!(t as Obj)[l]) missing.push(`${where} [${l}]`);
  };
  for (const [sn, sc] of Object.entries(ui.screens)) {
    checkText(`${sn}.title`, sc.title); checkText(`${sn}.subtitle`, sc.subtitle);
    for (const b of (sc.buttons as Obj[]) || []) checkText(`${sn}.button ${b.action}`, b.label);
    const bg = sc.background as string | undefined;
    if (bg && !bg.startsWith("res://")) {
      // project image -> copy into the engine project
      const src = path.isAbsolute(bg) ? bg : path.join(root, bg);
      if (!fs.existsSync(src)) throw new Error(`Background image not found: ${bg}`);
      const dst = path.join(uiDir, "backgrounds", path.basename(src));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      sc.background = `res://ui/backgrounds/${path.basename(src)}`;
    }
  }
  for (const h of ui.hud || []) checkText(`hud`, h.text);
  if (missing.length) throw new Error(`Missing translations: ${missing.join(", ")}. Every player-facing string needs all languages (${langs.join(", ")}).`);
  if (!ui.screens.main_menu) notes.push("No main_menu screen: the game will start straight into the level.");
  if (ui.font) {
    const fdir = assetDir(root, "font", slug(ui.font));
    const f = await downloadGoogleFont(ui.font, fdir);
    const edst = path.join(edir, "assets", "fonts", slug(ui.font));
    fs.mkdirSync(edst, { recursive: true });
    for (const x of [...f.files, f.license]) {
      if (!fs.existsSync(x)) continue;
      fs.copyFileSync(x, path.join(edst, path.basename(x)));
      registerAsset(root, { absPath: x, type: "font", name: slug(ui.font), provider: "google-fonts", license: LICENSES.ofl, commercial: true, source: `https://fonts.google.com/specimen/${ui.font.replace(/ /g, "+")}`, attribution: `${ui.font} (SIL Open Font License 1.1)` });
    }
    out.font = `res://assets/fonts/${slug(ui.font)}/${path.basename(f.font)}`;
    notes.push(`Font ${ui.font} (OFL) installed with its license file.`);
  }
  const prevMain = godotMainScene(edir);
  if (!out.start_scene) out.start_scene = prevMain && !prevMain.includes("main_menu") ? prevMain : "";
  if (!out.start_scene) notes.push("start_scene is empty: 'start' will do nothing. Build the first level with scene_build (main:false) and pass start_scene.");
  fs.writeFileSync(path.join(uiDir, "ui.json"), JSON.stringify(out, null, 1));
  const written = [path.join(uiDir, "ui.json")];
  for (const sn of Object.keys(ui.screens)) {
    if (sn === "pause") continue;
    const f = path.join(uiDir, `${sn}.tscn`);
    fs.writeFileSync(f, MENU_TSCN(sn, sn.replace(/(^|_)(\w)/g, (_m, _a, c) => c.toUpperCase())));
    written.push(f);
  }
  if (ui.screens.main_menu && o.make_main !== false) setGodotMainScene(edir, "res://ui/main_menu.tscn");
  const g = requireTool(detectTools(cfg), "godot", "Godot not found");
  await godotImport(g, edir);
  const images: string[] = [];
  let check: Obj | undefined;
  if (o.screenshot !== false) {
    const shots: Obj[] = [];
    for (const sn of Object.keys(ui.screens).filter((s) => s !== "pause")) {
      const r = await playtestGodot(root, { scene: `res://ui/${sn}.tscn`, steps: [{ wait: 30 }, { screenshot: `ui_${sn}` }], resolution: "1280x720", timeoutS: 120 });
      images.push(...r.screenshots);
      shots.push({ screen: sn, ok: r.report.ok, errors: r.report.errors });
    }
    check = { screens: shots };
  }
  return { ok: true, written, start_scene: out.start_scene, main_scene: ui.screens.main_menu && o.make_main !== false ? "res://ui/main_menu.tscn" : prevMain, notes, check, images };
}

// ------------------------------------------------------------------ export

const GODOT_PRESET = (name: string, exe: string, platform: "windows" | "linux") => platform === "windows" ? `[preset.0]

name="Windows Desktop"
platform="Windows Desktop"
runnable=true
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter="dialogue/*.json, ui/*.json, assets/fonts/*"
exclude_filter="scenes/*.scene.json"
export_path="${exe}"
patches=PackedStringArray()
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false
script_export_mode=2

[preset.0.options]

custom_template/debug=""
custom_template/release=""
debug/export_console_wrapper=1
binary_format/embed_pck=true
texture_format/s3tc_bptc=true
texture_format/etc2_astc=false
binary_format/architecture="x86_64"
codesign/enable=false
application/modify_resources=false
application/icon=""
application/file_version=""
application/product_version=""
application/company_name=""
application/product_name="${name}"
application/file_description="${name}"
application/copyright=""
application/trademarks=""
application/export_angle=0
application/export_d3d12=0
` : `[preset.0]

name="Linux"
platform="Linux"
runnable=true
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter="dialogue/*.json, ui/*.json, assets/fonts/*"
exclude_filter="scenes/*.scene.json"
export_path="${exe}"
patches=PackedStringArray()
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false
script_export_mode=2

[preset.0.options]

custom_template/debug=""
custom_template/release=""
debug/export_console_wrapper=1
binary_format/embed_pck=true
texture_format/s3tc_bptc=true
texture_format/etc2_astc=false
binary_format/architecture="x86_64"
`;

const UNITY_BUILD_CS = `using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;
using System.Linq;
namespace GameForge.EditorTools {
  public static class GFBuild {
    public static void Windows() {
      string outPath = null;
      var args = System.Environment.GetCommandLineArgs();
      for (int i = 0; i < args.Length - 1; i++) if (args[i] == "-gfOut") outPath = args[i + 1];
      var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
      if (scenes.Length == 0) scenes = AssetDatabase.FindAssets("t:Scene", new[] { "Assets/GameForge/Scenes" }).Select(AssetDatabase.GUIDToAssetPath).ToArray();
      var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions { scenes = scenes, locationPathName = outPath, target = BuildTarget.StandaloneWindows64, options = BuildOptions.None });
      Debug.Log("GF_EXPORT " + report.summary.result + " size=" + report.summary.totalSize + " errors=" + report.summary.totalErrors);
      EditorApplication.Exit(report.summary.result == BuildResult.Succeeded ? 0 : 1);
    }
  }
}
`;

export async function exportGame(root: string, o: { platform: "windows" | "linux"; smoke_run: boolean; out_dir?: string }) {
  const cfg = loadConfig(root);
  const edir = engineDir(root, cfg);
  if (!engineProjectExists(cfg.engine, edir)) throw new Error(`No ${cfg.engine} project at ${edir}.`);
  const tools = detectTools(cfg);
  // the title the studio chose lives in the engine project (Godot config/name, Unity productName); the config name may still be the folder name
  const engineTitle = (() => {
    try {
      if (cfg.engine === "godot") return /^config\/name="([^"]+)"/m.exec(fs.readFileSync(path.join(edir, "project.godot"), "utf8"))?.[1];
      if (cfg.engine === "unity") return /productName:\s*(.+)/.exec(fs.readFileSync(path.join(edir, "ProjectSettings", "ProjectSettings.asset"), "utf8"))?.[1]?.trim();
    } catch { /* fall back */ }
    return undefined;
  })();
  const gameName = engineTitle || cfg.name || "Game";
  const fileBase = gameName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/\s+/g, "_") || "Game";
  const outDir = path.resolve(root, o.out_dir || path.join("build", o.platform));
  fs.mkdirSync(outDir, { recursive: true });
  if (cfg.engine === "godot") {
    const g = requireTool(tools, "godot", "Godot not found");
    const exe = path.join(outDir, fileBase + (o.platform === "windows" ? ".exe" : ".x86_64"));
    const presetFile = path.join(edir, "export_presets.cfg");
    const presetName = o.platform === "windows" ? "Windows Desktop" : "Linux";
    let presetNote = "export_presets.cfg kept (it already had the preset)";
    if (!fs.existsSync(presetFile) || !fs.readFileSync(presetFile, "utf8").includes(`name="${presetName}"`)) {
      if (fs.existsSync(presetFile)) fs.copyFileSync(presetFile, presetFile + ".bak");
      fs.writeFileSync(presetFile, GODOT_PRESET(gameName, exe.replace(/\\/g, "/"), o.platform));
      presetNote = "export_presets.cfg written";
    }
    const ver = (await run(g, ["--version"], { timeoutMs: 30_000 })).stdout.trim();
    const vm = /^(\d+\.\d+(?:\.\d+)?)\.(\w+)/.exec(ver);
    const tplDir = path.join(process.env.APPDATA || "", "Godot", "export_templates", vm ? `${vm[1]}.${vm[2]}` : "");
    if (vm && !fs.existsSync(tplDir)) throw new Error(`Godot export templates for ${vm[1]}.${vm[2]} are not installed (${tplDir}). Install them once from the Godot editor: Editor > Manage Export Templates > Download and Install, then retry.`);
    await godotImport(g, edir);
    const t0 = Date.now();
    const r = await run(g, ["--headless", "--path", edir, "--export-release", presetName, exe], { timeoutMs: 1_200_000 });
    const all = r.stdout + "\n" + r.stderr;
    if (!fs.existsSync(exe)) return { ok: false, engine: "godot", errors: godotErrors(all).slice(0, 30), tail: all.slice(-2500) };
    const size = fs.statSync(exe).size;
    let smoke: Obj | undefined;
    if (o.smoke_run && o.platform === "windows") {
      // headless run of the shipped exe for ~5 s: catches missing resources and script errors in the export
      const s = await run(exe, ["--headless", "--quit-after", "300", "--audio-driver", "Dummy"], { timeoutMs: 120_000 });
      const sAll = s.stdout + "\n" + s.stderr;
      const errs = godotErrors(sAll);
      smoke = { ok: !s.timedOut && errs.length === 0, exit: s.code, errors: errs.slice(0, 30) };
    }
    return { ok: !smoke || smoke.ok === true, engine: "godot", exe, size_mb: +(size / 1048576).toFixed(1), seconds: Math.round((Date.now() - t0) / 1000), preset: presetNote, smoke_run: smoke,
      next: "Zip the build folder for itch.io (butler push) or upload it as a Steam depot. Test on a second PC without Godot installed." };
  }
  if (cfg.engine === "unity") {
    const u = requireTool(tools, "unity", "Unity not found");
    const cs = path.join(edir, "Assets", "GameForge", "Editor", "GFBuild.cs");
    fs.mkdirSync(path.dirname(cs), { recursive: true });
    fs.writeFileSync(cs, UNITY_BUILD_CS);
    if (o.platform !== "windows") throw new Error("Unity export is implemented for Windows (StandaloneWindows64).");
    const exe = path.join(outDir, fileBase + ".exe");
    const log = path.join(root, ".gameforge", "unity_build.log");
    const r = await run(u, ["-batchmode", "-quit", "-projectPath", edir, "-executeMethod", "GameForge.EditorTools.GFBuild.Windows", "-gfOut", exe, "-logFile", log], { timeoutMs: 3_600_000 });
    const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : r.stderr;
    const m = /GF_EXPORT (\w+) size=(\d+) errors=(\d+)/.exec(text);
    return { ok: !!m && m[1] === "Succeeded" && fs.existsSync(exe), engine: "unity", exe: fs.existsSync(exe) ? exe : undefined, result: m?.[1], errors: [...new Set(text.split(/\r?\n/).filter((l) => /error CS\d+|Build Failed|GF_EXPORT Failed/.test(l)))].slice(0, 30), log,
      note: /another Unity instance is running/i.test(text) ? "Close the Unity editor for this project and retry." : undefined };
  }
  // Unreal: BuildCookRun through RunUAT (C++ toolchain only needed if the project has C++ modules)
  const ue = requireTool(tools, "unreal", "Unreal not found");
  const up = findUProject(edir);
  if (!up) throw new Error(`No .uproject in ${edir}`);
  const engineRoot = path.resolve(path.dirname(ue), "..", "..", "..");
  const uat = path.join(engineRoot, "Build", "BatchFiles", "RunUAT.bat");
  if (!fs.existsSync(uat)) throw new Error(`RunUAT.bat not found at ${uat}`);
  const log = path.join(root, ".gameforge", "unreal_build.log");
  const r = await run("cmd.exe", ["/c", uat, "BuildCookRun", `-project=${up}`, "-noP4", "-platform=Win64", "-clientconfig=Shipping", "-cook", "-allmaps", "-build", "-stage", "-pak", "-archive", `-archivedirectory=${outDir}`, "-unattended", "-utf8output"], { timeoutMs: 7_200_000 });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, r.stdout + "\n" + r.stderr);
  const ok = /BUILD SUCCESSFUL|AutomationTool exiting with ExitCode=0/.test(r.stdout);
  return { ok, engine: "unreal", out_dir: outDir, exit: r.code, log, errors: r.stdout.split(/\r?\n/).filter((l) => /error/i.test(l) && !/0 error/i.test(l)).slice(0, 30) };
}

// Unity side of the studio tools: lighting/VFX/cutscene/ambience data for the editor builder,
// playtests and profiling through a development player, and the UI Toolkit menus.
import fs from "node:fs";
import path from "node:path";
import { loadConfig, registerAsset, assetDir, LICENSES, slug, type GameForgeConfig } from "./project.js";
import { detectTools, requireTool, run } from "./system.js";
import { engineDir, engineProjectExists, installRuntime } from "./engine.js";

type Obj = Record<string, unknown>;
type V3 = [number, number, number];

/** Scene specs use Godot's convention (-Z forward); Unity mirrors Z. */
export const toUnityPos = (p?: V3 | number[], d: V3 = [0, 0, 0]): V3 => { const v = (p as V3) || d; return [v[0], v[1], -v[2]]; };
const toUnityRot = (r?: number[]) => (r && r.length === 3 ? [-r[0], -r[1], r[2]] : undefined);
const i18n = (t: unknown) => (t && typeof t === "object" ? Object.entries(t as Record<string, string>).map(([lang, text]) => ({ lang, text })) : typeof t === "string" ? [{ lang: "en", text: t }] : undefined);
const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) ? v : d);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

/** What the built-in render pipeline cannot do from a lighting spec. */
export function unityLightingWarnings(lighting?: Obj): string[] {
  if (!lighting) return [];
  const skipped = ["ssao", "ssil", "ssr", "sdfgi"].filter((k) => lighting[k]);
  const w: string[] = [];
  if (skipped.length) w.push(`Unity (built-in pipeline): ${skipped.join(", ")} not available, skipped; contact shadows come from the sun's soft shadows and the ambient trilight.`);
  if (obj(lighting.adjustments).lut) w.push("Unity: lighting.adjustments.lut is not applied (use contrast/saturation).");
  if (lighting.volumetric_fog) w.push("Unity: volumetric_fog becomes regular distance fog (no light shafts).");
  return w;
}

export function unityLighting(l: Obj | undefined, env: Obj = {}): Obj {
  if (!l || !Object.keys(l).length) return { set: false };
  const sky = obj(l.sky), sun = obj(l.sun), amb = obj(l.ambient), adj = obj(l.adjustments);
  const glow = l.glow === true ? { intensity: 0.5 } : obj(l.glow);
  const fog = l.fog === true ? {} : l.fog ? obj(l.fog) : undefined;
  const vfog = l.volumetric_fog === true ? {} : l.volumetric_fog ? obj(l.volumetric_fog) : undefined;
  return {
    set: true,
    tonemap: (l.tonemap as string) || "agx",
    exposure: num(l.exposure, 1),
    background_color: (l.background_color as string) || "",
    sky_top: (sky.top as string) || "#3b5a8c", sky_horizon: (sky.horizon as string) || "#c9d3dc", sky_ground: (sky.ground as string) || "#4a4038", sky_energy: num(sky.energy, 1),
    sun_enabled: sun.enabled !== false, sun_color: (sun.color as string) || "#fff4e0", sun_energy: num(sun.energy, 1.2), sun_pitch: num(sun.pitch, -50), sun_yaw: num(sun.yaw, num(env.sun_yaw, 35)), sun_shadows: sun.shadows !== false,
    ambient_color: (amb.color as string) || "", ambient_energy: num(amb.energy, 1),
    glow_intensity: l.glow ? num(glow.intensity, 0.5) : 0, glow_bloom: num(glow.bloom, 0.05), glow_threshold: num(glow.threshold, 1),
    fog: !!(fog || vfog), fog_color: ((fog?.color || vfog?.albedo) as string) || "#c0c8d0", fog_density: fog ? num(fog.density, 0.01) : vfog ? num(vfog.density, 0.02) * 0.6 : 0.01,
    brightness: num(adj.brightness, 1), contrast: num(adj.contrast, 1), saturation: num(adj.saturation, 1), vignette: 0.2,
  };
}

/** The studio part of a scene spec, in Unity coordinates, for GFStudioBuilder. */
export function unityStudioSpec(spec: Obj): Obj {
  const env = obj(spec.environment);
  return {
    lighting: unityLighting(spec.lighting as Obj | undefined, env),
    vfx: ((spec.vfx as Obj[]) || []).map((v) => ({
      name: v.name, preset: v.preset, position: toUnityPos(v.position as V3), rotation: toUnityRot(v.rotation as number[]),
      intensity: num(v.intensity, 1), size_scale: num(v.size_scale, 1), color: v.color || "", amount: num(v.amount, 0), lifetime: num(v.lifetime, 0),
      box: v.box, light: v.light !== false, light_energy: num(v.light_energy, -1),
    })),
    cutscenes: ((spec.cutscenes as Obj[]) || []).map((c) => ({
      id: c.id, trigger: c.trigger || "manual", position: toUnityPos(c.position as V3), area_radius: num(c.area_radius, 3), event_name: c.event || "", once: c.once !== false, letterbox: c.letterbox !== false,
      shots: ((c.shots as Obj[]) || []).map((s) => {
        const from = obj(s.from), to = s.to ? obj(s.to) : undefined, an = obj(s.animate);
        return {
          from_pos: toUnityPos(from.position as V3), from_look: toUnityPos(from.look_at as V3), to_pos: to ? toUnityPos(to.position as V3) : undefined, to_look: to ? toUnityPos(to.look_at as V3) : undefined, has_to: !!to,
          duration: num(s.duration, 3), fov: num(s.fov, 0), linear: s.ease === "linear", caption: i18n(s.caption), dialogue: s.dialogue || "", wait_dialogue: !!s.wait_dialogue,
          sound: s.sound || "", fade_in: num(s.fade_in, 0), fade_out: num(s.fade_out, 0), anim_node: an.node || "", anim_name: an.animation || "",
        };
      }),
    })),
    ambience: ((spec.ambience as Obj[]) || []).map((a) => ({ sound: a.sound, position: toUnityPos(a.position as V3), has_position: !!a.position, volume_db: num(a.volume_db, -6), unit_size: num(a.unit_size, 4), max_distance: num(a.max_distance, 40) })),
    colliders: ((spec.colliders as Obj[]) || []).map((c) => ({ name: c.name || "Collider", position: toUnityPos(c.position as V3), size: c.size, rotation_y: -num(c.rotation_y, 0) })),
  };
}

// ------------------------------------------------------------------ playtest through a development player

const KEYS: Record<string, string> = { Space: "Space", Shift: "LeftShift", Esc: "Escape", Escape: "Escape", Enter: "Return" };

/** Godot-style playtest steps (the same the agents use everywhere) to the Unity driver's uniform format. */
export function unitySteps(steps: Obj[]): { steps: Obj[]; notes: string[] } {
  const out: Obj[] = [];
  const notes: string[] = [];
  const target = (v: unknown): Obj => (Array.isArray(v) ? { pos: toUnityPos(v as V3) } : { target: String(v) });
  for (const s of steps) {
    if ("wait" in s) out.push({ op: "wait", frames: num(s.wait, 30) });
    else if ("hold" in s) out.push({ op: "hold", key: KEYS[s.hold as string] || s.hold, frames: num(s.frames, 60) });
    else if ("tap" in s) out.push({ op: "tap", key: KEYS[s.tap as string] || s.tap });
    else if ("action" in s) out.push({ op: "action", key: s.action, frames: num(s.frames, 2) });
    else if ("walk_to" in s) out.push({ op: "walk_to", ...target(s.walk_to), stop_distance: num(s.stop_distance, 1.2), max_frames: num(s.max_frames, 900) });
    else if ("teleport" in s) out.push({ op: "teleport", ...target(s.teleport) });
    else if ("look_at" in s) out.push({ op: "look_at", ...target(s.look_at) });
    else if ("choose" in s) out.push({ op: "choose", n: num(s.choose, 1) });
    else if ("advance" in s) out.push({ op: "advance" });
    else if ("set" in s) out.push({ op: "set", vars: Object.entries(obj(s.set)).map(([key, v]) => ({ key, type: typeof v === "boolean" ? "b" : typeof v === "number" ? "n" : "s", value: String(v) })) });
    else if ("screenshot" in s) out.push({ op: "screenshot", name: String(s.screenshot) });
    else if ("probe" in s) out.push({ op: "probe", expr: String(s.probe) });
    else if ("cutscene" in s) out.push({ op: "cutscene", name: String(s.cutscene), after: num(s.after, 1) });
    else if ("profile" in s) out.push({ op: "profile", frames: num(s.profile, 300), name: (s.label as string) || "" });
    else if ("ui" in s) out.push({ op: "ui", name: String(s.ui) });
    else if ("ui_action" in s) out.push({ op: "ui_action", name: String(s.ui_action), frames: num(s.frames, 20) });
    else if ("call" in s) notes.push(`call is Godot-only; skipped in Unity: ${s.call} (use set, probe "var:<name>" or ui_action)`);
    else notes.push(`unknown step skipped: ${JSON.stringify(s)}`);
  }
  return { steps: out, notes };
}

function newestMtime(dir: string, skip = new Set(["Library", "Logs", "Temp", "obj", "UserSettings"])): number {
  let t = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else t = Math.max(t, fs.statSync(p).mtimeMs);
    }
  };
  for (const sub of ["Assets", "ProjectSettings", "Packages"]) if (fs.existsSync(path.join(dir, sub))) walk(path.join(dir, sub));
  return t;
}

const unityErrors = (text: string) => [...new Set(text.split(/\r?\n/).filter((l) => /error CS\d+|GF_BUILD_FAIL|Build Failed|GF_EXPORT Failed/.test(l)))].slice(0, 30);

/** Build (or reuse) a development player for playtests. Rebuilt only when Assets/ProjectSettings/Packages changed. */
export async function unityDevPlayer(root: string, cfg: GameForgeConfig): Promise<{ exe: string; rebuilt: boolean; seconds: number }> {
  const edir = engineDir(root, cfg);
  const u = requireTool(detectTools(cfg), "unity", "Unity not found");
  const outDir = path.join(root, ".gameforge", "unity_playtest");
  const exe = path.join(outDir, "Playtest.exe");
  const stamp = path.join(outDir, "built.txt");
  installRuntime(root, cfg); // first, so an updated extension runtime invalidates the cached build
  const changed = newestMtime(edir);
  if (fs.existsSync(exe) && fs.existsSync(stamp) && +fs.readFileSync(stamp, "utf8") >= changed) return { exe, rebuilt: false, seconds: 0 };
  fs.mkdirSync(outDir, { recursive: true });
  const log = path.join(root, ".gameforge", "unity_playtest_build.log");
  const t0 = Date.now();
  const r = await run(u, ["-batchmode", "-quit", "-projectPath", edir, "-executeMethod", "GameForge.EditorTools.GFBuild.Windows", "-gfOut", exe, "-gfDevelopment", "-logFile", log], { timeoutMs: 3_600_000 });
  const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : r.stderr;
  if (!/GF_EXPORT Succeeded/.test(text) || !fs.existsSync(exe)) {
    const locked = /another Unity instance is running/i.test(text);
    throw new Error(locked ? "Close the Unity editor for this project and retry (the playtest build needs the project)." : `Unity playtest build failed. ${unityErrors(text).join(" | ") || "Log: " + log}`);
  }
  fs.writeFileSync(stamp, String(newestMtime(edir)));
  return { exe, rebuilt: true, seconds: Math.round((Date.now() - t0) / 1000) };
}

export async function playtestUnity(root: string, o: { scene?: string; steps: Obj[]; resolution: string; timeoutS: number }): Promise<{ report: Obj; screenshots: string[] }> {
  const cfg = loadConfig(root);
  const edir = engineDir(root, cfg);
  if (!engineProjectExists("unity", edir)) throw new Error("No Unity project yet: run engine_create_project first.");
  const player = await unityDevPlayer(root, cfg);
  const { steps, notes } = unitySteps(o.steps);
  const outDir = path.join(root, ".gameforge", "playtest", new Date().toISOString().replace(/[:.]/g, "-"));
  fs.mkdirSync(outDir, { recursive: true });
  const scene = o.scene ? path.basename(o.scene).replace(/\.(unity|tscn)$/, "") : "";
  const plan = path.join(outDir, "plan.json");
  fs.writeFileSync(plan, JSON.stringify({ scene, outDir, timeout_s: Math.max(20, o.timeoutS - 20), steps }, null, 1));
  const [w, h] = (o.resolution || "1280x720").split("x").map(Number);
  const log = path.join(outDir, "player.log");
  const r = await run(player.exe, ["-gfPlaytest", plan, "-screen-width", String(w || 1280), "-screen-height", String(h || 720), "-screen-fullscreen", "0", "-force-d3d11", "-logFile", log], { timeoutMs: o.timeoutS * 1000, showWindow: true });
  const rep = path.join(outDir, "report.json");
  const report: Obj = fs.existsSync(rep) ? JSON.parse(fs.readFileSync(rep, "utf8")) : { ok: false, errors: [r.timedOut ? `playtest timed out after ${o.timeoutS} s` : `player exited ${r.code} without a report`], failures: [], screenshots: [] };
  if (notes.length) report.notes = [...((report.notes as string[]) || []), ...notes];
  report.player = { rebuilt: player.rebuilt, build_seconds: player.seconds, log };
  const shots = ((report.screenshots as string[]) || []).filter((f) => fs.existsSync(f));
  return { report, screenshots: shots };
}

// ------------------------------------------------------------------ UI Toolkit menus

export async function buildUiUnity(root: string, ui: Obj & { screens: Record<string, Obj>; hud?: Obj[] }, o: { make_main?: boolean; screenshot?: boolean }) {
  const cfg = loadConfig(root);
  const edir = engineDir(root, cfg);
  if (!engineProjectExists("unity", edir)) throw new Error("No Unity project yet: run engine_create_project first.");
  installRuntime(root, cfg);
  const res = path.join(edir, "Assets", "GameForge", "Resources", "GameForge");
  const langs = (ui.languages as string[]) || cfg.languages;
  const missing: string[] = [];
  const check = (where: string, t: unknown) => { if (t && typeof t === "object") for (const l of langs) if (!(t as Obj)[l]) missing.push(`${where} [${l}]`); };
  const notes: string[] = [];
  const screens = Object.entries(ui.screens).map(([name, sc]) => {
    check(`${name}.title`, sc.title); check(`${name}.subtitle`, sc.subtitle);
    for (const b of (sc.buttons as Obj[]) || []) check(`${name}.button ${b.action}`, b.label);
    let background = "";
    const bg = sc.background as string | undefined;
    if (bg) {
      const src = path.isAbsolute(bg) ? bg : path.join(root, bg);
      if (!fs.existsSync(src)) throw new Error(`Background image not found: ${bg}`);
      const dst = path.join(res, "UI", path.basename(src));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      background = `GameForge/UI/${path.basename(src).replace(/\.[^.]+$/, "")}`;
    }
    return { name, title: i18n(sc.title), subtitle: i18n(sc.subtitle), title_size: num(sc.title_size, 0), background, dim: sc.dim || "", layout: sc.layout || "center", settings: !!sc.settings, buttons: ((sc.buttons as Obj[]) || []).map((b) => ({ label: i18n(b.label), action: b.action })) };
  });
  for (const h of ui.hud || []) check("hud", h.text);
  if (missing.length) throw new Error(`Missing translations: ${missing.join(", ")}. Every player-facing string needs all languages (${langs.join(", ")}).`);
  if (!ui.screens.main_menu) notes.push("No main_menu screen: the game starts straight into the first level; pause and HUD still work.");
  let font = "";
  if (ui.font) {
    const fam = ui.font as string;
    const f = await (await import("./studio.js")).downloadGoogleFont(fam, assetDir(root, "font", slug(fam)));
    const fdir = path.join(res, "Fonts");
    fs.mkdirSync(fdir, { recursive: true });
    for (const x of [...f.files, f.license]) {
      if (!fs.existsSync(x)) continue;
      fs.copyFileSync(x, path.join(fdir, path.basename(x)));
      registerAsset(root, { absPath: x, type: "font", name: slug(fam), provider: "google-fonts", license: LICENSES.ofl, commercial: true, source: `https://fonts.google.com/specimen/${fam.replace(/ /g, "+")}`, attribution: `${fam} (SIL Open Font License 1.1)` });
    }
    font = `GameForge/Fonts/${path.basename(f.font).replace(/\.[^.]+$/, "")}`;
    notes.push(`Font ${fam} (OFL) installed with its license file.`);
  }
  const colors = obj(ui.colors);
  const start = ui.start_scene ? path.basename(String(ui.start_scene)).replace(/\.(unity|tscn)$/, "") : "";
  const data = {
    languages: langs, font, font_size: num(ui.font_size, 28),
    text: colors.text || "#f2efe8", title: colors.title || "#ffffff", accent: colors.accent || "#e0b060", panel: colors.panel || "#101318d9", button: colors.button || "#232831e6",
    corner_radius: num(ui.corner_radius, 6), start_scene: start, menu_scene: "main_menu",
    screens, hud: (ui.hud || []).map((h) => ({ text: i18n(h.text), corner: h.corner || "top_left", size: num(h.size, 0), visible_if: h.visible_if || "" })),
    settings_labels: Object.entries(obj(ui.settings_labels)).map(([key, t]) => ({ key, text: i18n(t) })),
  };
  fs.mkdirSync(res, { recursive: true });
  const json = path.join(res, "ui.json");
  fs.writeFileSync(json, JSON.stringify(data, null, 1));
  const u = requireTool(detectTools(cfg), "unity", "Unity not found");
  const log = path.join(root, ".gameforge", "unity_ui.log");
  const args = ["-batchmode", "-quit", "-projectPath", edir, "-executeMethod", "GameForge.EditorTools.GFStudioBuilder.BuildUi", "-gfMenuScene", "main_menu", "-logFile", log];
  if (ui.screens.main_menu && o.make_main !== false) args.push("-gfMakeMain");
  if (ui.music) args.push("-gfMenuMusic", String(ui.music));
  const r = await run(u, args, { timeoutMs: 1_800_000 });
  const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : r.stderr;
  const ok = /GF_UI_OK/.test(text);
  const errors = unityErrors(text);
  if (!ok) return { ok: false, errors: errors.length ? errors : [`Log: ${log}`], note: /another Unity instance is running/i.test(text) ? "Close the Unity editor for this project and retry." : undefined, images: [] as string[] };
  if (!start) notes.push("start_scene is empty: 'start' loads the first other scene in Build Settings.");
  const images: string[] = [];
  let shots: Obj | undefined;
  if (o.screenshot !== false && ui.screens.main_menu) {
    const steps: Obj[] = [{ wait: 20 }];
    for (const s of screens.filter((x) => x.name !== "pause")) steps.push({ ui: s.name }, { wait: 6 }, { screenshot: `ui_${s.name}` });
    const p = await playtestUnity(root, { scene: "main_menu", steps, resolution: "1280x720", timeoutS: 600 });
    images.push(...p.screenshots);
    shots = { ok: p.report.ok, errors: p.report.errors, failures: p.report.failures, player: p.report.player };
  }
  return { ok: true, written: [json, path.join(edir, "Assets", "GameForge", "Scenes", "main_menu.unity")], menu_scene: "main_menu", start_scene: start, warnings: [...new Set(text.split(/\r?\n/).filter((l) => l.startsWith("GF_WARN")))], notes, check: shots, images };
}

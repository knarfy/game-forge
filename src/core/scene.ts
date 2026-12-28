import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { loadConfig, type GameForgeConfig } from "./project.js";
import { detectTools, requireTool, run } from "./system.js";
import { engineDir, engineProjectExists, findUProject, installRuntime, godotImport } from "./engine.js";
import { GODOT_PLAYTEST } from "./templates_godot.js";
import { unityStudioSpec, unityLightingWarnings, playtestUnity } from "./unity_studio.js";

type V3 = [number, number, number];
interface Placed { position?: V3; rotation_y?: number; rotation?: V3; scale?: number | V3 }

export interface SceneSpec {
  name: string;
  environment?: { sky?: "day" | "sunset" | "night" | "overcast"; fog?: boolean; fog_density?: number; sun_yaw?: number };
  ground?: { size?: number; color?: string; material?: string; uv_scale?: number } | null;
  music?: string;
  music_volume_db?: number;
  language?: string;
  player?: (Placed & { model?: string; camera?: string; camera_distance?: number; speed?: number }) | null;
  camera?: { position: V3; look_at: V3 };
  objects?: (Placed & { name?: string; group?: string; model?: string; primitive?: string; size?: V3; color?: string; material?: string; uv_scale?: number; collision?: boolean | "box" })[];
  npcs?: (Placed & { name?: string; model: string; dialogue: string; display_name?: string; interact_radius?: number; idle_animation?: string; talk_animation?: string })[];
  colliders?: (Placed & { name?: string; size: V3 })[];
  lights?: { name?: string; type?: string; position: V3; rotation?: V3; color?: string; energy?: number; range?: number; angle?: number; shadows?: boolean; size?: number; flicker?: number; fog_energy?: number }[];
  hud_hint?: string;
  main?: boolean;
  lighting?: Record<string, unknown>;
  vfx?: Record<string, unknown>[];
  cutscenes?: Record<string, unknown>[];
  ambience?: { sound: string; position?: V3; volume_db?: number; unit_size?: number; max_distance?: number }[];
}

/** Godot's shutdown noise in headless runs — not project errors. */
export const GODOT_BENIGN = /leaked at exit|still in use at exit|ObjectDB instances leaked|resources still in use|Pages in use exist at exit|RID allocations of type|was freed while still in use|were never freed/i;

export function godotErrors(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).filter((l) => /SCRIPT ERROR|Parse Error|^ERROR:|USER ERROR|GF_FAIL|GF_BUILD_FAIL/i.test(l.trim()) && !GODOT_BENIGN.test(l)))];
}

const sceneName = (n: string) => n.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "level";

function modelExists(engine: string, edir: string, model: string): boolean {
  if (model.startsWith("res://") || model.startsWith("Assets/") || model.startsWith("/Game/")) return true;
  if (engine === "godot") return fs.existsSync(path.join(edir, "assets", "models", model, `${model}.glb`));
  if (engine === "unity") return [".fbx", ".glb", ".prefab"].some((e) => fs.existsSync(path.join(edir, "Assets", "GameForge", "Models", model, model + e)));
  return fs.existsSync(path.join(edir, "RawAssets", "GameForge", "Models", model, `${model}.fbx`));
}

function availableModels(engine: string, edir: string): string[] {
  const d = engine === "godot" ? path.join(edir, "assets", "models") : engine === "unity" ? path.join(edir, "Assets", "GameForge", "Models") : path.join(edir, "RawAssets", "GameForge", "Models");
  return fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
}

function preflight(cfg: GameForgeConfig, edir: string, spec: SceneSpec): string[] {
  const warn: string[] = [];
  const models = [
    ...(spec.objects || []).filter((o) => o.model).map((o) => o.model!),
    ...(spec.npcs || []).map((n) => n.model),
    ...(spec.player?.model ? [spec.player.model] : []),
  ];
  const missing = [...new Set(models.filter((m) => !modelExists(cfg.engine, edir, m)))];
  if (missing.length) warn.push(`Models not in the engine project (skipped): ${missing.join(", ")}. Available: ${availableModels(cfg.engine, edir).join(", ") || "none"} — run engine_import_assets after generating them.`);
  for (const n of spec.npcs || []) {
    const f = cfg.engine === "godot" ? path.join(edir, "dialogue", `${n.dialogue}.json`)
      : cfg.engine === "unity" ? path.join(edir, "Assets", "GameForge", "Resources", "GameForge", "Dialogue", `${n.dialogue}.json`)
      : path.join(edir, "Content", "GameForge", "Dialogue", `${n.dialogue}.json`);
    if (!fs.existsSync(f)) warn.push(`Dialogue "${n.dialogue}" is not exported to the engine yet — run dialogue_export.`);
  }
  return warn;
}

const sha1 = (f: string) => crypto.createHash("sha1").update(fs.readFileSync(f)).digest("hex");
const builtHashFile = (root: string, name: string) => path.join(root, ".gameforge", "scenes", `${name}.built.sha1`);

/** Godot scene layout: scene_build regenerates scenes/generated/<name>.gen.tscn from the spec; scenes/<name>.tscn
 *  is an inherited scene of it that keeps every hand edit (moved nodes, added nodes, disabled shapes) across rebuilds. */
export const godotScenePaths = (edir: string, name: string) => ({
  main: path.join(edir, "scenes", `${name}.tscn`),
  gen: path.join(edir, "scenes", "generated", `${name}.gen.tscn`),
  genRes: `res://scenes/generated/${name}.gen.tscn`,
});

const isOverlay = (file: string, genRes: string) => fs.existsSync(file) && fs.readFileSync(file, "utf8").slice(0, 2000).includes(`path="${genRes}"`);

/** Is the generated file (or a pre-overlay scene) changed since Game Forge wrote it? */
function editedSinceBuild(root: string, edir: string, name: string, file: string): boolean {
  if (!fs.existsSync(file)) return false;
  const hf = builtHashFile(root, name);
  if (fs.existsSync(hf)) return sha1(file) !== fs.readFileSync(hf, "utf8").trim();
  // built before hashes were recorded: the builder writes <name>.scene.json seconds before the scene
  const sj = path.join(edir, "scenes", `${name}.scene.json`);
  return fs.existsSync(sj) && fs.statSync(file).mtimeMs - fs.statSync(sj).mtimeMs > 10 * 60_000;
}

/** Refuse to rebuild over work that would be lost: hand edits to the generated base, or a pre-overlay scene edited by hand. */
export function guardManualEdits(root: string, edir: string, name: string, overwrite: boolean): void {
  if (overwrite) return;
  const p = godotScenePaths(edir, name);
  const legacy = fs.existsSync(p.main) && !isOverlay(p.main, p.genRes);
  const file = legacy ? p.main : p.gen;
  if (!editedSinceBuild(root, edir, name, file)) return;
  if (legacy) throw new Error(`scenes/${name}.tscn was edited by hand after scene_build generated it (an older Game Forge wrote the whole scene there). Rebuilding replaces it. ` +
    `Either move the changes into the spec with scene_edit (objects/npcs by name, colliders, arrays, lights), or rebuild with overwrite_manual_edits:true: the old file is kept as scenes/${name}.manual_backup.tscn, ` +
    `and from then on scenes/${name}.tscn is an inherited scene that keeps hand edits across rebuilds, so you can copy what the spec cannot express (custom nodes, tweaks) from the backup into it.`);
  throw new Error(`scenes/generated/${name}.gen.tscn was edited by hand. It is regenerated from the spec on every rebuild. ` +
    `Put changes in the spec with scene_edit, or in scenes/${name}.tscn (the inherited scene, which keeps edits). Rebuild with overwrite_manual_edits:true to discard the edits to the generated file.`);
}

/** After a Godot build: back up a replaced pre-overlay scene (always: its edits cannot be detected reliably after the rebuild), write the inherited scene if missing, record the hash of the generated base. */
function finishGodotBuild(root: string, edir: string, name: string): void {
  const p = godotScenePaths(edir, name);
  if (fs.existsSync(p.main) && !isOverlay(p.main, p.genRes)) {
    fs.copyFileSync(p.main, path.join(edir, "scenes", `${name}.manual_backup.tscn`));
    fs.rmSync(p.main);
    try { fs.rmSync(p.main + ".uid"); } catch { /* none */ }
  }
  if (!fs.existsSync(p.main)) {
    const root_ = name.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
    fs.writeFileSync(p.main, `[gd_scene load_steps=2 format=3]\n\n[ext_resource type="PackedScene" path="${p.genRes}" id="1_gen"]\n\n[node name="${root_}" instance=ExtResource("1_gen")]\n`);
  }
  if (fs.existsSync(p.gen)) fs.writeFileSync(builtHashFile(root, name), sha1(p.gen));
}

export async function buildScene(root: string, spec: SceneSpec, opts: { overwriteManualEdits?: boolean } = {}): Promise<Record<string, unknown>> {
  const cfg = loadConfig(root);
  const edir = engineDir(root, cfg);
  if (!engineProjectExists(cfg.engine, edir)) throw new Error(`No ${cfg.engine} project at ${edir}. Run engine_create_project first.`);
  spec = { ...spec, name: sceneName(spec.name) };
  if (cfg.engine === "godot") guardManualEdits(root, edir, spec.name, !!opts.overwriteManualEdits);
  installRuntime(root, cfg);
  const sf = path.join(root, ".gameforge", "scenes", `${spec.name}.spec.json`);
  fs.mkdirSync(path.dirname(sf), { recursive: true });
  fs.writeFileSync(sf, JSON.stringify(spec, null, 1));
  const warnings = preflight(cfg, edir, spec);
  if (cfg.engine === "unreal" && (spec.vfx?.length || spec.cutscenes?.length || spec.ambience?.length)) warnings.push("vfx, cutscenes and ambience are built for Godot and Unity; Unreal ignores them (the spec keeps them).");
  if (cfg.engine === "unity") warnings.push(...unityLightingWarnings(spec.lighting as Record<string, unknown> | undefined));
  if (cfg.engine === "godot") {
    const r = await buildGodot(cfg, edir, spec);
    // GF_BUILD_OK means the builder saved the scene, even when Godot also logged errors: record it, or the next rebuild looks like a hand edit
    if (r.scene) finishGodotBuild(root, edir, spec.name);
    return { ...r, warnings };
  }
  if (cfg.engine === "unity") return { ...(await buildUnity(root, cfg, edir, spec)), warnings };
  return { ...(await buildUnreal(cfg, edir, spec)), warnings };
}

// ------------------------------------------------------------------ Godot

async function buildGodot(cfg: GameForgeConfig, edir: string, spec: SceneSpec) {
  const g = requireTool(detectTools(cfg), "godot", "Godot not found");
  const specRes = `res://scenes/${spec.name}.scene.json`;
  fs.mkdirSync(path.join(edir, "scenes"), { recursive: true });
  fs.writeFileSync(path.join(edir, "scenes", `${spec.name}.scene.json`), JSON.stringify(spec, null, 1));
  // register class_names of freshly installed runtime scripts
  await godotImport(g, edir);
  const r = await run(g, ["--headless", "--path", edir, "--script", "res://addons/gameforge/gf_scene_builder.gd", "--", specRes], { timeoutMs: 600_000 });
  const all = r.stdout + "\n" + r.stderr;
  const ok = /GF_BUILD_OK (\S+) nodes=(\d+)/.exec(r.stdout);
  return {
    ok: !!ok && !godotErrors(all).length,
    scene: ok?.[1],
    nodes: ok ? +ok[2] : undefined,
    main: spec.main !== false,
    engineWarnings: all.split(/\r?\n/).filter((l) => /^WARN /.test(l)),
    errors: godotErrors(all).slice(0, 40),
    next: ok ? "Verify with engine_playtest (e.g. walk_to an NPC, tap E, screenshot), or engine_open to play it." : undefined,
  };
}

export interface PlaytestResult { report: Record<string, unknown>; screenshots: string[] }

export async function playtestGodot(root: string, o: { scene?: string; steps: Record<string, unknown>[]; resolution: string; timeoutS: number }): Promise<PlaytestResult> {
  const cfg = loadConfig(root);
  if (cfg.engine === "unity") return playtestUnity(root, o);
  if (cfg.engine !== "godot") throw new Error("engine_playtest drives Godot and Unity projects. For Unreal open the level with engine_open.");
  const edir = engineDir(root, cfg);
  const g = requireTool(detectTools(cfg), "godot", "Godot not found");
  // An adopted game gets only the playtest driver, removed afterwards: reviewing must not leave files in it.
  const driver = path.join(edir, "addons", "gameforge", "gf_playtest.gd");
  const foreign = !!cfg.adopted && !fs.existsSync(path.join(edir, "addons", "gameforge", "gf_dialogue.gd"));
  // a driver left by an interrupted run (only gf_playtest.gd in addons/gameforge) is ours too: remove it afterwards
  const gfDir = path.dirname(driver);
  const hadDriver = fs.existsSync(driver) && !(foreign && fs.readdirSync(gfDir).every((f) => /^gf_playtest\.gd(\.uid)?$/.test(f)));
  if (foreign) { fs.mkdirSync(path.dirname(driver), { recursive: true }); fs.writeFileSync(driver, GODOT_PLAYTEST); }
  else installRuntime(root, cfg);
  // a project never opened in the editor (fresh clone, copy without .godot) has no class cache or imported files yet
  if (!fs.existsSync(path.join(edir, ".godot", "global_script_class_cache.cfg")) || !fs.existsSync(path.join(edir, ".godot", "imported"))) await godotImport(g, edir);
  try {
    return await runPlaytest(root, g, edir, o);
  } finally {
    if (foreign && !hadDriver) {
      for (const f of [driver, driver + ".uid"]) fs.rmSync(f, { force: true });
      for (const d of [path.dirname(driver), path.dirname(path.dirname(driver))]) { try { fs.rmdirSync(d); } catch { /* not empty */ } }
    }
  }
}

async function runPlaytest(root: string, g: string, edir: string, o: { scene?: string; steps: Record<string, unknown>[]; resolution: string; timeoutS: number }): Promise<PlaytestResult> {
  const outDir = path.join(root, ".gameforge", "playtest", new Date().toISOString().replace(/[:.]/g, "-"));
  fs.mkdirSync(outDir, { recursive: true });
  const stepsFile = path.join(outDir, "steps.json");
  fs.writeFileSync(stepsFile, JSON.stringify({ scene: o.scene, steps: o.steps, out_dir: outDir.replace(/\\/g, "/") }, null, 1));
  const r = await run(g, ["--path", edir, "--resolution", o.resolution, "--audio-driver", "Dummy", "--script", "res://addons/gameforge/gf_playtest.gd", "--", stepsFile.replace(/\\/g, "/")], { timeoutMs: o.timeoutS * 1000 });
  const all = r.stdout + "\n" + r.stderr;
  const lines = r.stdout.split(/\r?\n/);
  const shots = lines.filter((l) => l.startsWith("GF_SHOT ")).map((l) => l.slice(8).trim()).filter((f) => fs.existsSync(f));
  fs.writeFileSync(path.join(outDir, "log.txt"), all);
  return {
    report: {
      ok: lines.some((l) => l.startsWith("GF_PLAYTEST_DONE")) && !godotErrors(all).length && !r.timedOut,
      completed: lines.some((l) => l.startsWith("GF_PLAYTEST_DONE")),
      timedOut: r.timedOut,
      probes: lines.filter((l) => l.startsWith("GF_PROBE ")).map((l) => l.slice(9)),
      walks: lines.filter((l) => l.startsWith("GF_WALK ")).map((l) => l.slice(8)),
      profile: lines.filter((l) => l.startsWith("GF_PROFILE ")).map((l) => { try { return JSON.parse(l.slice(11)); } catch { return l.slice(11); } }),
      cutscenes: lines.filter((l) => l.startsWith("GF_CUTSCENE ")).map((l) => l.slice(12)),
      failures: lines.filter((l) => l.startsWith("GF_FAIL")),
      errors: godotErrors(all).slice(0, 40),
      screenshots: shots,
      log: path.join(outDir, "log.txt"),
    },
    screenshots: shots,
  };
}

// ------------------------------------------------------------------ Unity

const toUnityPos = (p?: V3, d: V3 = [0, 0, 0]): V3 => { const v = p || d; return [v[0], v[1], -v[2]]; };
// Godot rotation θ (model faces +Z) → Unity yaw with mirrored Z (FBX from Blender also faces +Z in Unity).
const toUnityYaw = (r?: number) => 180 - (r || 0);
const scaleArr = (s?: number | V3) => s === undefined ? undefined : typeof s === "number" ? [s] : s;

async function buildUnity(root: string, cfg: GameForgeConfig, edir: string, spec: SceneSpec) {
  const u = requireTool(detectTools(cfg), "unity", "Unity not found");
  const outDir = path.join(root, ".gameforge", "scenes");
  fs.mkdirSync(outDir, { recursive: true });
  const preview = path.join(outDir, `${spec.name}_unity.png`).replace(/\\/g, "/");
  const env = spec.environment || {};
  const uspec = {
    name: spec.name, sky: env.sky || "day", fog: !!env.fog, fog_density: env.fog_density ?? 0.01, sun_yaw: env.sun_yaw ?? 35,
    has_ground: spec.ground !== null, ground_size: spec.ground?.size ?? 60, ground_color: spec.ground?.color ?? "#6f9a4f",
    music: spec.music || "", music_volume_db: spec.music_volume_db ?? -6, language: spec.language || "", hud_hint: spec.hud_hint || "", main: spec.main !== false,
    player: spec.player ? {
      enabled: true, model: spec.player.model || "", position: toUnityPos(spec.player.position, [0, 0, 6]), rotation_y: -(spec.player.rotation_y || 0), // camera yaw: Godot looks down -Z, Unity down +Z
      camera: spec.player.camera || "third_person", camera_distance: spec.player.camera_distance ?? 6, speed: spec.player.speed ?? 4.5,
    } : { enabled: false },
    camera_position: spec.camera ? toUnityPos(spec.camera.position) : undefined,
    camera_look_at: spec.camera ? toUnityPos(spec.camera.look_at) : undefined,
    objects: (spec.objects || []).map((o) => ({ name: o.name || "", model: o.model || "", primitive: o.primitive || "", position: toUnityPos(o.position), rotation_y: o.primitive ? -(o.rotation_y || 0) : toUnityYaw(o.rotation_y), scale: scaleArr(o.scale), size: o.size, color: o.color || "", collision: o.collision !== false })),
    npcs: (spec.npcs || []).map((n) => ({ name: n.name || n.model, model: n.model, dialogue: n.dialogue, display_name: n.display_name || "", position: toUnityPos(n.position), rotation_y: toUnityYaw(n.rotation_y), scale: scaleArr(n.scale), interact_radius: n.interact_radius ?? 2.6 })),
    lights: (spec.lights || []).map((l) => ({ name: l.name || "", type: l.type || "omni", position: toUnityPos(l.position), rotation: l.rotation ? [-l.rotation[0], -l.rotation[1], l.rotation[2]] : undefined, color: l.color || "", energy: l.energy ?? 2, range: l.range ?? 8, angle: l.angle ?? 0, shadows: !!l.shadows, flicker: l.flicker ?? 0 })),
    preview,
  };
  const specFile = path.join(outDir, `${spec.name}.unity.json`);
  fs.writeFileSync(specFile, JSON.stringify(uspec, null, 1));
  const studioFile = path.join(outDir, `${spec.name}.unity.studio.json`);
  fs.writeFileSync(studioFile, JSON.stringify(unityStudioSpec(spec as unknown as Record<string, unknown>), null, 1));
  const log = path.join(outDir, `${spec.name}_unity.log`);
  const r = await run(u, ["-batchmode", "-projectPath", edir, "-executeMethod", "GameForge.EditorTools.GFSceneBuilder.Build", "-gfSpec", specFile, "-gfStudio", studioFile, "-logFile", log], { timeoutMs: 1_800_000 });
  const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : r.stderr;
  const ok = /GF_BUILD_OK (\S+)/.exec(text);
  const errors = [...new Set(text.split(/\r?\n/).filter((l) => /error CS\d+|GF_BUILD_FAIL/.test(l)))];
  const locked = /another Unity instance is running/i.test(text);
  return {
    ok: !!ok && !errors.length,
    scene: ok?.[1],
    exit: r.code,
    engineWarnings: [...new Set(text.split(/\r?\n/).filter((l) => l.startsWith("GF_WARN")))],
    errors: errors.slice(0, 40),
    preview: fs.existsSync(preview) ? preview : undefined,
    note: locked ? "Close the Unity editor for this project and retry." : ok ? "Open the project in Unity and press Play (scene added first in Build Settings)." : `Log: ${log}`,
    images: fs.existsSync(preview) ? [preview] : [],
  };
}

// ------------------------------------------------------------------ Unreal (static layout)

const UNREAL_LEVEL_PY = `import json, sys, unreal
spec = json.load(open(sys.argv[-1] if sys.argv[-1].endswith('.json') else r"__SPEC__", encoding="utf-8"))
eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
les = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
path = "/Game/GameForge/Maps/" + spec["name"]
if unreal.EditorAssetLibrary.does_asset_exist(path):
    # rebuild in place: load the level and clear it
    if not les.load_level(path):
        raise RuntimeError("cannot load existing level " + path)
    eas.destroy_actors(eas.get_all_level_actors())
elif not les.new_level(path):
    raise RuntimeError("cannot create level " + path)
def loc(p):
    p = p or [0, 0, 0]
    return unreal.Vector(-p[2] * 100.0, p[0] * 100.0, p[1] * 100.0)
def rot(y, native=90.0):
    return unreal.Rotator(0.0, 0.0, native - (y or 0.0))
def spawn(cls, p, r=None):
    return eas.spawn_actor_from_class(cls, loc(p), r or unreal.Rotator(0, 0, 0))
def scl(s):
    if s is None: return unreal.Vector(1, 1, 1)
    if isinstance(s, (int, float)): return unreal.Vector(s, s, s)
    return unreal.Vector(s[2], s[0], s[1])
env = spec.get("environment") or {}
sky = env.get("sky", "day")
pitch = {"day": -50, "sunset": -10, "night": -40, "overcast": -60}.get(sky, -50)
sun = spawn(unreal.DirectionalLight, [0, 10, 0], unreal.Rotator(0, pitch, env.get("sun_yaw", 35)))
sun.light_component.set_intensity({"night": 0.5, "overcast": 3.0}.get(sky, 8.0))
sun.light_component.set_atmosphere_sun_light(True)
spawn(unreal.SkyAtmosphere, [0, 0, 0])
sl = spawn(unreal.SkyLight, [0, 5, 0]); sl.light_component.set_real_time_capture(True)
L = spec.get("lighting") or {}
so = L.get("sun") or {}
def col(h):
    h = h.lstrip("#"); return unreal.LinearColor(int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0, 1.0)
if so.get("enabled", True) is False:
    sun.light_component.set_intensity(0.0)
else:
    if so.get("color"): sun.light_component.set_light_color(col(so["color"]))
    if "energy" in so: sun.light_component.set_intensity(float(so["energy"]) * 6.0)
    if "pitch" in so or "yaw" in so: sun.set_actor_rotation(unreal.Rotator(0, so.get("pitch", pitch), so.get("yaw", env.get("sun_yaw", 35))), False)
if env.get("fog") or L.get("fog") or L.get("volumetric_fog"):
    fog = spawn(unreal.ExponentialHeightFog, [0, 0, 0])
    vf = L.get("volumetric_fog")
    if vf:
        fog.component.set_editor_property("volumetric_fog", True)
        if isinstance(vf, dict) and vf.get("density"): fog.component.set_fog_density(float(vf["density"]) * 2.0)
if L:
    ppv = spawn(unreal.PostProcessVolume, [0, 0, 0]); ppv.set_editor_property("unbound", True)
    st = ppv.settings
    if "exposure" in L:
        st.set_editor_property("override_auto_exposure_bias", True); st.set_editor_property("auto_exposure_bias", (float(L["exposure"]) - 1.0) * 2.0)
    adj = L.get("adjustments") or {}
    if "saturation" in adj:
        s_ = float(adj["saturation"]); st.set_editor_property("override_color_saturation", True); st.set_editor_property("color_saturation", unreal.Vector4(s_, s_, s_, 1.0))
    if "contrast" in adj:
        c_ = float(adj["contrast"]); st.set_editor_property("override_color_contrast", True); st.set_editor_property("color_contrast", unreal.Vector4(c_, c_, c_, 1.0))
    if L.get("glow"):
        g_ = L["glow"] if isinstance(L["glow"], dict) else {}
        st.set_editor_property("override_bloom_intensity", True); st.set_editor_property("bloom_intensity", float(g_.get("intensity", 0.8)))
    ppv.settings = st
missing = []
ground = spec.get("ground", {"size": 60})
if ground is not None:
    plane = unreal.EditorAssetLibrary.load_asset("/Engine/BasicShapes/Plane")
    a = spawn(unreal.StaticMeshActor, [0, 0, 0]); a.static_mesh_component.set_static_mesh(plane)
    s = (ground.get("size") or 60)
    a.set_actor_scale3d(unreal.Vector(s, s, 1)); a.set_actor_label("Ground")
def place_model(name, p, ry, s, label):
    base = "/Game/GameForge/Models/%s/%s" % (name, name)
    asset = unreal.EditorAssetLibrary.load_asset(base) if unreal.EditorAssetLibrary.does_asset_exist(base) else None
    if asset is None:
        missing.append(name); return None
    if isinstance(asset, unreal.SkeletalMesh):
        a = spawn(unreal.SkeletalMeshActor, p, rot(ry)); a.skeletal_mesh_component.set_skeletal_mesh_asset(asset)
    else:
        a = spawn(unreal.StaticMeshActor, p, rot(ry)); a.static_mesh_component.set_static_mesh(asset)
    a.set_actor_scale3d(scl(s)); a.set_actor_label(label or name)
    return a
shapes = {"box": "/Engine/BasicShapes/Cube", "cylinder": "/Engine/BasicShapes/Cylinder", "sphere": "/Engine/BasicShapes/Sphere"}
for o in spec.get("objects", []):
    if o.get("primitive"):
        sz = o.get("size") or [1, 1, 1]
        p = list(o.get("position") or [0, 0, 0]); p[1] += sz[1] / 2.0
        a = spawn(unreal.StaticMeshActor, p, rot(o.get("rotation_y"), 0))
        a.static_mesh_component.set_static_mesh(unreal.EditorAssetLibrary.load_asset(shapes.get(o["primitive"], shapes["box"])))
        a.set_actor_scale3d(unreal.Vector(sz[2], sz[0], sz[1])); a.set_actor_label(o.get("name") or o["primitive"])
    elif o.get("model"):
        place_model(o["model"], o.get("position"), o.get("rotation_y"), o.get("scale"), o.get("name"))
for n in spec.get("npcs", []):
    a = place_model(n["model"], n.get("position"), n.get("rotation_y"), n.get("scale"), n.get("name"))
    if a: a.tags = [unreal.Name("gf_npc"), unreal.Name("dialogue:" + n["dialogue"])]
for l in spec.get("lights", []):
    a = spawn(unreal.SpotLight if l.get("type") == "spot" else unreal.PointLight, l.get("position"))
    a.light_component.set_intensity((l.get("energy") or 2.0) * 1500.0)
pl = spec.get("player") or {}
spawn(unreal.PlayerStart, [(pl.get("position") or [0, 0, 6])[0], (pl.get("position") or [0, 0, 6])[1] + 1.0, (pl.get("position") or [0, 0, 6])[2]], rot(pl.get("rotation_y"), 0.0))  # Godot camera looks down -Z = Unreal +X
if not les.save_current_level():
    raise RuntimeError("cannot save level " + path)
print("GF_BUILD_OK %s missing=%s" % (path, ",".join(missing)))
`;

async function buildUnreal(cfg: GameForgeConfig, edir: string, spec: SceneSpec) {
  const tools = detectTools(cfg);
  const ue = requireTool(tools, "unreal", "Unreal not found");
  const up = findUProject(edir);
  if (!up) throw new Error("No .uproject found");
  const dir = path.join(edir, "RawAssets", "GameForgeScenes");
  fs.mkdirSync(dir, { recursive: true });
  const specFile = path.join(dir, `${spec.name}.json`);
  fs.writeFileSync(specFile, JSON.stringify(spec, null, 1));
  const script = path.join(dir, "gf_build_level.py");
  fs.writeFileSync(script, UNREAL_LEVEL_PY.replace("__SPEC__", specFile.replace(/\\/g, "/")));
  const r = await run(ue, [up, "-run=pythonscript", `-script=${script}`, "-unattended", "-nop4", "-nosplash", "-NullRHI", "-stdout", "-FullStdOutLogOutput"], { timeoutMs: 1_800_000 });
  const ok = /GF_BUILD_OK (\S+) missing=(\S*)/.exec(r.stdout);
  const errors = [...new Set(r.stdout.split(/\r?\n/).filter((l) => /LevelEditorSubsystem: Error|LogPython: Error|Traceback/i.test(l) && !/LogInit: Display/.test(l)).map((l) => l.replace(/^\[[^\]]*\]\[[^\]]*\]/, "")))].slice(0, 30);
  return {
    ok: !!ok && !errors.length,
    level: ok?.[1],
    missingModels: ok?.[2] ? ok[2].split(",").filter(Boolean) : [],
    errors,
    note: "Unreal: static layout (sky, sun, ground, models, PlayerStart). NPC actors are tagged 'gf_npc' + 'dialogue:<id>'; drive them with the GFDialogueSubsystem from Blueprint.",
  };
}

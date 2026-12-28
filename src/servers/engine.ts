import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createServer, start, safe, textResult } from "../core/mcp.js";
import { projectRoot, loadConfig, saveConfig, readManifest, configPath, DEFAULT_CONFIG, ASSET_DIRS, keysFile, getKey, type Engine, type AssetType } from "../core/project.js";
import { detectTools, run, requireTool, spawnDetached, tmpFile } from "../core/system.js";
import { buildScene, playtestGodot, type SceneSpec } from "../core/scene.js";
import { auditProject, studioStatus } from "../core/audit.js";
import { QUESTIONS, STEPS, DECIDE, normalizeBrief, saveBrief, loadBrief, briefMarkdown, briefSummary } from "../core/brief.js";
import { patchScene, scatterObjects, buildUi, exportGame, LIGHTING_PRESETS, listScenes, loadSpec } from "../core/studio.js";
import { createEngineProject, importAssets, engineDir, engineProjectExists, findUProject, installRuntime, manifestSummary } from "../core/engine.js";
import { adoptProject } from "../core/adopt.js";

const GODOT_CHECKER = `extends SceneTree
func _scan(dir: String, out: Array) -> void:
	var d := DirAccess.open(dir)
	if d == null:
		return
	for f in d.get_files():
		if f.ends_with(".gd") and not f.begins_with(".gameforge"):
			out.append(dir.path_join(f))
	for sub in d.get_directories():
		if not sub.begins_with("."):
			_scan(dir.path_join(sub), out)
func _initialize() -> void:
	var files := []
	_scan("res://", files)
	for f in files:
		var s = load(f)
		if s == null or (s is GDScript and not s.can_instantiate() and not s.is_abstract()):
			print("GF_FAIL ", f)
	print("GF_CHECKED ", files.size())
	quit()
`;

/** Shutdown noise Godot prints in headless runs that is not a project error. */
const BENIGN = /leaked at exit|still in use at exit|ObjectDB instances leaked|resources still in use|Pages in use exist at exit|RID allocations of type|was freed while still in use/i;

const server = createServer(
  "gameforge-engine",
  `Game Forge project & engine bridge for Godot 4, Unity 6 and Unreal Engine 5.
Start with project_init (creates gameforge.config.json: engine, languages, providers), then engine_create_project. Generated assets live in assets/ (see assets_list) and are copied/converted into the engine project with engine_import_assets (Godot: res://assets, glb + ogg; Unity: Assets/GameForge, fbx + ogg; Unreal: imported into /Game/GameForge via editor Python, fbx + wav).
Use engine_check to compile/validate scripts and engine_run_godot to execute GDScript headless (great for testing logic).
Build playable levels with scene_build (sky, ground, models with collisions, a player controller, talking NPCs, music) and verify them with engine_playtest (Godot: plays the game, sends keys, walks the player and returns screenshots you can look at).`,
);

const projectDir = z.string().optional().describe("Game project root. Defaults to the current project.");
const v3 = z.tuple([z.number(), z.number(), z.number()]);
const i18n = z.union([z.string(), z.record(z.string(), z.string())]);
const lightSchema = z.object({
  name: z.string().optional(),
  type: z.enum(["omni", "spot"]).default("omni"),
  position: v3,
  rotation: v3.optional().describe("Spot direction in degrees (default [-90,0,0] = pointing down)"),
  color: z.string().optional().describe("Hex; warm tungsten #ffb46b, candle #ff9a4a, sodium #ffb347, moon #9db3ff, neon..."),
  energy: z.number().optional(),
  range: z.number().optional(),
  angle: z.number().optional().describe("Spot cone angle"),
  shadows: z.boolean().optional(),
  size: z.number().optional().describe("Light source size in m (soft shadows)"),
  flicker: z.number().min(0).max(1).optional().describe("Fire/candle flicker amount 0..1"),
  fog_energy: z.number().optional().describe("How much it lights volumetric fog (light shafts)"),
});
const lightingSchema = z.object({
  preset: z.enum(Object.keys(LIGHTING_PRESETS) as [string, ...string[]]).optional().describe("Starting point, overridden by the other fields"),
  tonemap: z.enum(["linear", "reinhard", "filmic", "aces", "agx"]).optional(),
  exposure: z.number().optional(),
  white: z.number().optional(),
  background_color: z.string().optional().describe("Solid background instead of sky (interiors)"),
  sky: z.object({ top: z.string().optional(), horizon: z.string().optional(), ground: z.string().optional(), energy: z.number().optional() }).optional(),
  sun: z.object({ enabled: z.boolean().optional(), color: z.string().optional(), energy: z.number().optional(), pitch: z.number().optional().describe("-90 = noon overhead, -10 = low sunset"), yaw: z.number().optional(), softness: z.number().optional().describe("angular size in degrees: 0.5 sharp, 3+ soft overcast"), shadows: z.boolean().optional(), shadow_distance: z.number().optional(), fog_energy: z.number().optional() }).optional(),
  ambient: z.object({ color: z.string().optional(), energy: z.number().optional(), sky_contribution: z.number().optional() }).optional(),
  glow: z.union([z.boolean(), z.object({ intensity: z.number().optional(), strength: z.number().optional(), bloom: z.number().optional(), threshold: z.number().optional() })]).optional(),
  ssao: z.union([z.boolean(), z.object({ radius: z.number().optional(), intensity: z.number().optional() })]).optional(),
  ssil: z.boolean().optional(),
  ssr: z.boolean().optional(),
  sdfgi: z.boolean().optional().describe("Real-time global illumination (bounce light). Costly: test with engine_profile"),
  fog: z.union([z.boolean(), z.object({ color: z.string().optional(), density: z.number().optional(), sky_affect: z.number().optional(), height: z.number().optional(), height_density: z.number().optional() })]).optional(),
  volumetric_fog: z.union([z.boolean(), z.object({ density: z.number().optional(), albedo: z.string().optional(), emission: z.string().optional(), anisotropy: z.number().optional(), length: z.number().optional() })]).optional(),
  adjustments: z.object({ brightness: z.number().optional(), contrast: z.number().optional(), saturation: z.number().optional(), lut: z.string().optional().describe("res:// path to a colour-correction LUT texture") }).optional(),
});
const VFX_PRESETS = ["steam", "smoke", "fire", "embers", "sparks", "rain", "snow", "dust", "fireflies", "mist", "splash", "magic", "drips", "leaves"] as const;
const vfxSchema = z.object({
  name: z.string(),
  preset: z.enum(VFX_PRESETS),
  position: v3,
  rotation: v3.optional(),
  intensity: z.number().optional().describe("Particle amount multiplier (1 = default)"),
  size_scale: z.number().optional(),
  color: z.string().optional().describe("Tint"),
  amount: z.number().int().optional(),
  lifetime: z.number().optional(),
  box: v3.optional().describe("Emission box half-extents"),
  light: z.boolean().optional().describe("fire/magic add a light; false to disable"),
  light_energy: z.number().optional(),
});
const shotSchema = z.object({
  from: z.object({ position: v3, look_at: v3 }),
  to: z.object({ position: v3, look_at: v3 }).optional().describe("End of a dolly/pan; omit for a static shot"),
  duration: z.number().default(3),
  fov: z.number().optional(),
  ease: z.enum(["smooth", "linear"]).optional(),
  caption: i18n.optional().describe("On-screen text per language"),
  dialogue: z.string().optional().describe("Dialogue id to play during the shot"),
  wait_dialogue: z.boolean().optional(),
  sound: z.string().optional().describe("SFX asset name"),
  fade_in: z.number().optional(),
  fade_out: z.number().optional(),
  animate: z.object({ node: z.string(), animation: z.string() }).optional(),
});
const cutsceneSchema = z.object({
  id: z.string(),
  trigger: z.enum(["start", "area", "event", "manual"]).default("manual"),
  position: v3.optional().describe("Area trigger centre"),
  area_radius: z.number().optional(),
  event: z.string().optional().describe("Dialogue event name that starts it (trigger:event)"),
  once: z.boolean().optional(),
  letterbox: z.boolean().optional(),
  shots: z.array(shotSchema).min(1),
});
const ambienceSchema = z.object({ sound: z.string(), position: v3.optional(), volume_db: z.number().optional(), unit_size: z.number().optional(), max_distance: z.number().optional() });
const sceneName = z.string().describe("Scene name used in scene_build");
const colliderSchema = z.object({ name: z.string(), position: v3, size: v3.describe("Box size [x, y, z] in meters"), rotation_y: z.number().optional() });
const merge = (a: Record<string, unknown> = {}, b: Record<string, unknown> = {}): Record<string, unknown> => {
  const o: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" ? merge(a[k] as Record<string, unknown>, v as Record<string, unknown>) : v;
  return o;
};
const upsert = <T extends Record<string, unknown>>(list: T[] | undefined, items: T[], key: string, replace: boolean): T[] => {
  const base = replace ? [] : [...(list || [])];
  for (const it of items) { const i = base.findIndex((x) => x[key] === it[key]); if (i >= 0) base[i] = it; else base.push(it); }
  return base;
};
const engineEnum = z.enum(["godot", "unity", "unreal"]);

server.registerTool(
  "project_init",
  {
    title: "Initialize a Game Forge project",
    description: "Create/update gameforge.config.json and the assets/ folders in the game project root.",
    inputSchema: {
      name: z.string(),
      engine: engineEnum,
      languages: z.array(z.string()).default(["en", "es"]),
      engine_project_dir: z.string().default("game").describe("Engine project folder, relative to the root"),
      providers: z.object({
        music: z.enum(["procedural", "musicgen", "elevenlabs", "stability"]).optional(),
        voice: z.enum(["sapi", "elevenlabs", "openai"]).optional(),
        sfx: z.enum(["procedural", "elevenlabs"]).optional(),
        image: z.enum(["sdxl", "openai", "stability"]).optional(),
        model3d: z.enum(["blender", "meshy"]).optional(),
      }).optional(),
      project_dir: projectDir,
    },
  },
  safe(async ({ name, engine, languages, engine_project_dir, providers, project_dir }) => {
    const root = projectRoot(project_dir);
    fs.mkdirSync(root, { recursive: true });
    const cfg = fs.existsSync(configPath(root)) ? loadConfig(root) : structuredClone(DEFAULT_CONFIG);
    cfg.name = name;
    cfg.engine = engine as Engine;
    cfg.languages = languages;
    cfg.engineProjectDir = engine_project_dir;
    cfg.providers = { ...cfg.providers, ...(providers || {}) };
    if (!providers?.image && !getKey("openai")) cfg.providers.image = "sdxl";
    saveConfig(root, cfg);
    for (const d of Object.values(ASSET_DIRS)) fs.mkdirSync(path.join(root, cfg.assetsDir, d), { recursive: true });
    return textResult({ ok: true, config: configPath(root), cfg });
  }),
);

server.registerTool(
  "project_adopt",
  {
    title: "Adopt an existing game (review, validate or finish it)",
    description: `Bring a game that Game Forge did not create (made by hand or by another AI) under the studio, without changing the game itself:
detects Godot / Unity / Unreal and the engine version (Godot: picks the matching Godot binary so the project is not silently upgraded), takes an inventory (scenes, scripts, assets, languages, localization, primitive meshes vs models, floating labels, tests, TODOs), snapshots it in git (new repo with the original state, or checks the existing one) and in improve/finish mode works on the branch gameforge/mejoras.
Writes gameforge.config.json, docs/00_inventory.md and .gameforge/inventory.json. studio_status then follows the review pipeline (game-review skill).
mode: validate = review only, the game is not modified; improve = review, then fix what the owner approves; finish = improve and take it to a release build.`,
    inputSchema: {
      mode: z.enum(["validate", "improve", "finish"]).default("validate"),
      name: z.string().optional().describe("Title; default: the one in the engine project"),
      languages: z.array(z.string()).optional().describe("Languages the game must ship in; default: the ones detected in its texts"),
      project_dir: projectDir,
    },
  },
  safe(async ({ mode, name, languages, project_dir }) => textResult(adoptProject(projectRoot(project_dir), { mode, name, languages }))),
);

server.registerTool(
  "engine_status",
  {
    title: "Project & tools status",
    description: "Show the project config, detected tools (Blender, Godot, Unity, Unreal, ffmpeg, local AI Python), API keys present, engine project state and asset counts.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => {
    const root = projectRoot(project_dir);
    const hasCfg = fs.existsSync(configPath(root));
    const cfg = loadConfig(root);
    const edir = engineDir(root, cfg);
    return textResult({
      root,
      configured: hasCfg,
      config: hasCfg ? cfg : "(none — call project_init)",
      tools: detectTools(cfg),
      apiKeys: Object.fromEntries(["elevenlabs", "openai", "stability", "meshy"].map((k) => [k, !!getKey(k)])),
      keysFile: keysFile(),
      engineProject: { dir: edir, exists: engineProjectExists(cfg.engine, edir) },
      assets: manifestSummary(readManifest(root)),
    });
  }),
);

server.registerTool(
  "engine_create_project",
  {
    title: "Create the engine project",
    description: "Create a new Godot / Unity / Unreal project in the configured engine_project_dir (Unity takes a few minutes). Also installs the Game Forge runtime scripts.",
    inputSchema: { engine: engineEnum.optional().describe("Defaults to the configured engine"), project_dir: projectDir },
  },
  safe(async ({ engine, project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    if (engine && engine !== cfg.engine) { cfg.engine = engine as Engine; saveConfig(root, cfg); }
    const dir = engineDir(root, cfg);
    const log = await createEngineProject(root, cfg.engine, cfg.name, dir);
    const runtime = installRuntime(root, cfg);
    return textResult({ ok: true, engine: cfg.engine, dir, log, runtime });
  }),
);

server.registerTool(
  "engine_import_assets",
  {
    title: "Import assets into the engine",
    description: "Copy + convert generated assets into the engine project and trigger the engine import (Godot reimport with looping music, Unreal Python import).",
    inputSchema: {
      types: z.array(z.enum(["music", "voice", "sfx", "image", "model", "material"])).optional(),
      names: z.array(z.string()).optional().describe("Only these asset names"),
      run_engine_import: z.boolean().default(true),
      project_dir: projectDir,
    },
  },
  safe(async ({ types, names, run_engine_import, project_dir }) =>
    textResult(await importAssets(projectRoot(project_dir), { types: types as AssetType[] | undefined, names, runEngineImport: run_engine_import }))),
);

server.registerTool(
  "assets_list",
  {
    title: "List generated assets",
    description: "List assets from assets/manifest.json (path, type, provider, prompt, license).",
    inputSchema: { type: z.enum(["music", "voice", "sfx", "image", "model", "dialogue", "material"]).optional(), project_dir: projectDir },
  },
  safe(async ({ type, project_dir }) => {
    const list = readManifest(projectRoot(project_dir)).filter((e) => !type || e.type === type);
    return textResult(list.map(({ params: _p, extra, ...e }) => ({ ...e, stats: extra?.stats, seconds: extra?.seconds })));
  }),
);

server.registerTool(
  "engine_open",
  {
    title: "Open the engine editor",
    description: "Launch the editor (Godot, Unity or Unreal) on the game project.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const tools = detectTools(cfg);
    const dir = engineDir(root, cfg);
    if (cfg.engine === "godot") spawnDetached(requireTool(tools, "godot", "Godot not found").replace(/_console\.exe$/i, ".exe"), ["--editor", "--path", dir]);
    else if (cfg.engine === "unity") spawnDetached(requireTool(tools, "unity", "Unity not found"), ["-projectPath", dir]);
    else spawnDetached(requireTool(tools, "unrealEditor", "Unreal not found"), [findUProject(dir) || dir]);
    return textResult({ ok: true, launched: cfg.engine, dir });
  }),
);

server.registerTool(
  "engine_check",
  {
    title: "Validate / compile the game project",
    description: "Godot: load the project headless and report script/parse errors. Unity: batch-mode compile and report C# errors (closes nothing, but Unity must not have the project open). Unreal: compile Blueprints via commandlet.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const tools = detectTools(cfg);
    const dir = engineDir(root, cfg);
    if (cfg.engine === "godot") {
      const g = requireTool(tools, "godot", "Godot not found");
      if (fs.existsSync(path.join(dir, "addons", "gameforge"))) installRuntime(root, cfg); // check the current runtime, not a stale copy
      const r = await run(g, ["--headless", "--path", dir, "--editor", "--quit"], { timeoutMs: 300_000 });
      // Parse every script explicitly (the editor pass does not report scripts nobody references).
      const checker = path.join(dir, ".gameforge_check.gd");
      fs.writeFileSync(checker, GODOT_CHECKER, "utf8");
      const c = await run(g, ["--headless", "--path", dir, "--script", "res://.gameforge_check.gd"], { timeoutMs: 300_000 });
      fs.rmSync(checker, { force: true });
      fs.rmSync(checker + ".uid", { force: true });
      const out = (r.stdout + "\n" + r.stderr + "\n" + c.stdout + "\n" + c.stderr).split(/\r?\n/);
      const errors = [...new Set(out.filter((l) => /SCRIPT ERROR|Parse Error|ERROR:|GF_FAIL/i.test(l) && !/gameforge_check/.test(l) && !BENIGN.test(l)))];
      const checked = /GF_CHECKED (\d+)/.exec(c.stdout)?.[1];
      // "referenced non-existent resource" for a file that exists = a load cycle (a script preloading the scene that uses it)
      const hints: string[] = [];
      for (const e of errors) {
        const m = /res:\/\/(\S+?) - Parse Error: \[ext_resource\] referenced non-existent resource at: res:\/\/(\S+)/.exec(e) || /(\S+\.tscn):\d+ - Parse Error: \[ext_resource\] referenced non-existent resource at: res:\/\/(\S+)/.exec(e);
        if (!m) continue;
        const scene = m[1].replace(/^res:\/\//, "").replace(/:\d+$/, "");
        const target = m[2];
        if (!fs.existsSync(path.join(dir, target))) continue;
        const src = target.endsWith(".gd") ? fs.readFileSync(path.join(dir, target), "utf8") : "";
        hints.push(src.includes(scene) ? `Load cycle: ${target} preloads ${scene}, which uses ${target}. It works only while the scene is loaded first; replace preload() with load() at runtime or move the shared data to its own resource.` : `${target} exists: ${scene} hit it during a load cycle (two resources preloading each other). Break the cycle with load() at runtime.`);
      }
      return textResult({ ok: errors.length === 0, scriptsChecked: checked ? +checked : undefined, errors: errors.slice(0, 60), hints: hints.length ? hints : undefined });
    }
    if (cfg.engine === "unity") {
      const u = requireTool(tools, "unity", "Unity not found");
      const log = tmpFile(".log");
      const r = await run(u, ["-batchmode", "-quit", "-nographics", "-projectPath", dir, "-logFile", log], { timeoutMs: 1_800_000 });
      const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : r.stderr;
      const errors = [...new Set(text.split(/\r?\n/).filter((l) => /error CS\d+/.test(l)))];
      const locked = /another Unity instance is running/i.test(text);
      return textResult({ ok: errors.length === 0 && !locked && r.code === 0, exit: r.code, errors: errors.slice(0, 60), note: locked ? "Close the Unity editor for this project first." : undefined });
    }
    const ue = requireTool(tools, "unreal", "Unreal not found");
    const up = findUProject(dir);
    if (!up) throw new Error("No .uproject found");
    const r = await run(ue, [up, "-run=CompileAllBlueprints", "-unattended", "-nop4", "-nosplash", "-NullRHI", "-stdout"], { timeoutMs: 1_800_000 });
    const errors = r.stdout.split(/\r?\n/).filter((l) => /Error:/i.test(l));
    return textResult({ ok: r.code === 0 && errors.length === 0, exit: r.code, errors: errors.slice(0, 60) });
  }),
);

server.registerTool(
  "engine_run_godot",
  {
    title: "Run GDScript headless (Godot)",
    description: "Execute a GDScript (extends SceneTree, code in _init or _initialize, call quit() at the end) inside the Godot project, headless, and return its output. Use it to test gameplay logic, dialogue flow, scene loading.",
    inputSchema: {
      code: z.string().describe("Full GDScript source, e.g. 'extends SceneTree\\nfunc _initialize():\\n\\tprint(\"hi\")\\n\\tquit()'"),
      timeout_s: z.number().min(5).max(1800).default(120),
      project_dir: projectDir,
    },
  },
  safe(async ({ code, timeout_s, project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const g = requireTool(detectTools(cfg), "godot", "Godot not found");
    const dir = engineDir(root, cfg);
    const f = path.join(dir, ".gameforge_tmp_test.gd");
    fs.writeFileSync(f, code, "utf8");
    try {
      const r = await run(g, ["--headless", "--path", dir, "--script", "res://.gameforge_tmp_test.gd"], { timeoutMs: timeout_s * 1000 });
      return textResult({ exit: r.code, timedOut: r.timedOut, stdout: r.stdout.slice(-8000), stderr: r.stderr.slice(-4000) });
    } finally {
      fs.rmSync(f, { force: true });
      fs.rmSync(f + ".uid", { force: true });
    }
  }),
);

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const placed = {
  position: vec3.optional().describe("[x, y, z] in meters, Y up, -Z is 'north/forward'"),
  rotation_y: z.number().optional().describe("Degrees around Y"),
  scale: z.union([z.number(), vec3]).optional(),
};

server.registerTool(
  "scene_build",
  {
    title: "Build a playable level/scene",
    description: `Assemble a level from generated assets for the configured engine and save it as a scene:
sky preset + sun, ground, 3D models (assets/models/<name>) with collisions, primitives, lights, a third-person/top-down/first-person player controller (WASD, Shift, Space, right-drag camera), NPCs that show "[E] Talk" and play a dialogue with voice, background music, HUD hint.
Coordinates: meters, Y up (Godot convention); Unity/Unreal are converted. Models face +Z unless rotated. Run engine_import_assets first so models/music/dialogue are in the engine project.
Godot: writes the generated base res://scenes/generated/<name>.gen.tscn and, once, res://scenes/<name>.tscn, an inherited scene that keeps hand edits across rebuilds (play and edit that one). Unity: Assets/GameForge/Scenes/<name>.unity via an editor script (needs the editor closed). Unreal: a level via editor Python (static layout only).`,
    inputSchema: {
      name: z.string().describe("Scene name, e.g. 'village'"),
      environment: z.object({
        sky: z.enum(["day", "sunset", "night", "overcast"]).default("day"),
        fog: z.boolean().optional(),
        fog_density: z.number().optional(),
        sun_yaw: z.number().optional(),
      }).optional(),
      ground: z.object({ size: z.number().default(60), color: z.string().default("#6f9a4f"), material: z.string().optional().describe("PBR material from material_create (assets/materials/<name>) instead of a flat colour"), uv_scale: z.number().optional() }).nullable().optional().describe("null = no ground"),
      music: z.string().optional().describe("Music asset name (assets/music/<name>), loops"),
      music_volume_db: z.number().optional(),
      language: z.string().optional().describe("Dialogue language (default: OS locale)"),
      player: z.object({
        ...placed,
        model: z.string().optional().describe("Character model for the player (make one with model_human). Required unless allow_placeholder is true"),
        allow_placeholder: z.boolean().optional().describe("Greybox only: accept the capsule stand-in body. Never for a deliverable"),
        camera: z.enum(["third_person", "top_down", "first_person"]).default("third_person"),
        camera_distance: z.number().optional(),
        speed: z.number().optional(),
      }).nullable().optional(),
      camera: z.object({ position: vec3, look_at: vec3 }).optional().describe("Static camera when there is no player"),
      objects: z.array(z.object({
        ...placed,
        name: z.string().optional(),
        model: z.string().optional().describe("Model asset name or res:// path"),
        group: z.string().optional().describe("Tag set by scene_scatter so a scattered group can be replaced"),
        rotation: vec3.optional().describe("Full rotation in degrees [x,y,z] (overrides rotation_y)"),
        primitive: z.enum(["box", "cylinder", "sphere"]).optional(),
        size: vec3.optional().describe("Primitive size [x, y, z] (sphere/cylinder use x as diameter)"),
        color: z.string().optional(),
        material: z.string().optional().describe("Override every surface with a material_create material"),
        uv_scale: z.number().optional(),
        collision: z.union([z.boolean(), z.literal("box")]).default(true).describe("true = exact mesh collision, 'box' = cheap bounding box (props, scattered items), false = none"),
      })).default([]),
      npcs: z.array(z.object({
        ...placed,
        name: z.string().optional(),
        model: z.string(),
        dialogue: z.string().describe("Dialogue id played when the player presses E"),
        display_name: z.string().optional().describe("Label shown over the NPC, e.g. 'Marta'"),
        interact_radius: z.number().optional(),
        idle_animation: z.string().optional().describe("Animation while waiting, e.g. idle, lean_counter, wipe, cross_arms, sit (add with model_animate)"),
        talk_animation: z.string().optional(),
      })).default([]),
      colliders: z.array(colliderSchema).optional().describe("Invisible box colliders: extra walkable floors, ramps, blockers the meshes lack"),
      lights: z.array(lightSchema).default([]),
      lighting: lightingSchema.optional().describe("Mood/post-processing: see scene_lighting"),
      vfx: z.array(vfxSchema).optional().describe("Particle effects: see vfx_create"),
      cutscenes: z.array(cutsceneSchema).optional().describe("Camera sequences: see cutscene_build"),
      ambience: z.array(ambienceSchema).optional().describe("Looping ambience beds (global) or positional emitters (with position) on the Ambience bus"),
      hud_hint: z.string().optional().describe("Text shown top-left, e.g. controls"),
      main: z.boolean().default(true).describe("Make it the scene that runs on Play"),
      overwrite_manual_edits: z.boolean().default(false).describe("Rebuild even if the generated .tscn was edited by hand (those edits are lost)"),
      project_dir: projectDir,
    },
  },
  safe(async ({ project_dir, overwrite_manual_edits, ...spec }) => {
    const pl = spec.player as { model?: string; allow_placeholder?: boolean } | null | undefined;
    if (pl && !pl.model && !pl.allow_placeholder) throw new Error("The player needs a character model: create one with model_human (gameforge-3d), import it with engine_import_assets and pass player.model. Primitive stand-in bodies are not acceptable in a deliverable (set allow_placeholder:true only for a throwaway greybox).");
    const { images, ...r } = await buildScene(projectRoot(project_dir), spec as SceneSpec, { overwriteManualEdits: overwrite_manual_edits }) as Record<string, unknown> & { images?: string[] };
    return textResult(r, images || []);
  }),
);

server.registerTool(
  "scene_edit",
  {
    title: "Edit a built scene through its spec",
    description: `Change a scene made by scene_build without resending the whole spec, then rebuild it (Godot: with a screenshot).
Every scene tool (scene_lighting, scene_scatter, vfx_create, cutscene_build...) rebuilds the scene from its spec, so put changes here. Godot: the rebuild writes scenes/generated/<name>.gen.tscn (never edit it); scenes/<name>.tscn is an inherited scene of it where hand edits the spec cannot express survive rebuilds (custom nodes, MultiMesh, per-shape tweaks).
- objects / npcs: upsert by name; the fields you pass are merged into the existing entry (e.g. {"name":"office","position":[-9,0,-21]} only moves it). Give every object a name so it can be edited later.
- remove_objects / remove_npcs: names, or "group:<tag>" to drop a scattered group.
- colliders: invisible boxes (upsert by name) for walkable floors, ramps and blockers the meshes lack; remove_colliders by name.
- arrays: rows and grids of one model (seats, shelves, posts) as a named group, with skipped cells for aisles.
- player / camera / environment / ground: merged; null removes. music, music_volume_db, hud_hint, language: replaced.
- show: return the current spec (objects, npcs, colliders, player) without changing anything.`,
    inputSchema: {
      scene: sceneName,
      show: z.boolean().default(false),
      objects: z.array(z.record(z.string(), z.unknown())).optional().describe("Objects to add or change, matched by name (same fields as scene_build objects)"),
      remove_objects: z.array(z.string()).optional(),
      npcs: z.array(z.record(z.string(), z.unknown())).optional().describe("NPCs to add or change, matched by name"),
      remove_npcs: z.array(z.string()).optional(),
      colliders: z.array(colliderSchema).optional(),
      remove_colliders: z.array(z.string()).optional(),
      arrays: z.array(z.object({
        group: z.string().min(1).describe("Group tag; re-running with the same group replaces it"),
        model: z.string().min(1).describe("Model asset name (assets/models/<name>), imported into the engine"),
        origin: v3.describe("Position of the first item"),
        count: z.tuple([z.number().int().min(1), z.number().int().min(1)]).describe("[columns along X, rows along Z] before rotation"),
        spacing: z.tuple([z.number(), z.number()]).describe("Meters between items [x, z]"),
        rotation_y: z.number().default(0).describe("Rotates the whole grid around origin, and each item"),
        item_rotation_y: z.number().default(0).describe("Extra yaw for each item"),
        skip: z.array(z.tuple([z.number().int(), z.number().int()])).optional().describe("[column, row] cells to leave empty, e.g. an aisle"),
        row_offset: z.number().optional().describe("Shift every other row along X (staggered)"),
        collision: z.union([z.boolean(), z.literal("box")]).default("box"),
        scale: z.number().optional(),
      })).optional().describe("Regular grids of one model: cinema or church seats, shelves, fence posts, parked cars, market stalls"),
      player: z.record(z.string(), z.unknown()).nullable().optional(),
      camera: z.object({ position: vec3, look_at: vec3 }).nullable().optional(),
      environment: z.record(z.string(), z.unknown()).optional(),
      ground: z.record(z.string(), z.unknown()).nullable().optional(),
      music: z.string().optional(),
      music_volume_db: z.number().optional(),
      hud_hint: z.string().optional(),
      language: z.string().optional(),
      rebuild: z.boolean().default(true),
      screenshot: z.boolean().default(true),
      steps: z.array(z.record(z.string(), z.unknown())).optional().describe("engine_playtest steps for the check (default: wait, screenshot from the player)"),
      overwrite_manual_edits: z.boolean().default(false).describe("Rebuild over hand edits to the generated scene once you have moved them into the spec"),
      project_dir: projectDir,
    },
  },
  safe(async (a) => {
    const root = projectRoot(a.project_dir);
    if (a.show) {
      const s = loadSpec(root, a.scene) as SceneSpec & Record<string, unknown>;
      return textResult({ scene: a.scene, player: s.player, camera: s.camera, environment: s.environment, ground: s.ground, music: s.music,
        objects: (s.objects || []).map((o) => ({ name: o.name, model: o.model || o.primitive, group: o.group, position: o.position, rotation_y: o.rotation_y, collision: o.collision })),
        npcs: (s.npcs || []).map((n) => ({ name: n.name, model: n.model, dialogue: n.dialogue, position: n.position })),
        colliders: s.colliders || [], lights: (s.lights || []).map((l) => l.name), unnamed_objects: (s.objects || []).filter((o) => !o.name).length });
    }
    type Item = Record<string, unknown>;
    const mergeByName = (list: Item[] = [], items: Item[] = [], what: string): Item[] => {
      const out = [...list];
      for (const it of items) {
        if (!it.name) throw new Error(`Every ${what} passed to scene_edit needs a name`);
        const i = out.findIndex((x) => x.name === it.name);
        if (i >= 0) out[i] = { ...out[i], ...it };
        else if (what === "object" && !it.model && !it.primitive) throw new Error(`"${it.name}" is not in the scene; a new object needs a model (or primitive). Use show:true to list names.`);
        else if (what === "npc" && (!it.model || !it.dialogue)) throw new Error(`"${it.name}" is not in the scene; a new NPC needs model and dialogue.`);
        else out.push(it);
      }
      return out;
    };
    const drop = (list: Item[] = [], names: string[] = []) => {
      const missing = names.filter((n) => !list.some((x) => (n.startsWith("group:") ? x.group === n.slice(6) : x.name === n)));
      if (missing.length) throw new Error(`Not in the scene: ${missing.join(", ")}. Use show:true to list names.`);
      return list.filter((x) => !names.some((n) => (n.startsWith("group:") ? x.group === n.slice(6) : x.name === n)));
    };
    const r = await patchScene(root, a.scene, (s) => {
      const S = s as unknown as Record<string, unknown>;
      S.objects = mergeByName(drop(S.objects as Item[], a.remove_objects), a.objects, "object");
      S.npcs = mergeByName(drop(S.npcs as Item[], a.remove_npcs), a.npcs, "npc");
      S.colliders = mergeByName(drop(S.colliders as Item[], a.remove_colliders), a.colliders as Item[], "collider");
      for (const g of a.arrays || []) {
        const r = (g.rotation_y * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
        const items: Item[] = [];
        for (let row = 0; row < g.count[1]; row++) for (let col = 0; col < g.count[0]; col++) {
          if (g.skip?.some(([c, w]) => c === col && w === row)) continue;
          const lx = col * g.spacing[0] + (g.row_offset && row % 2 ? g.row_offset : 0), lz = row * g.spacing[1];
          const pos = [+(g.origin[0] + lx * cos + lz * sin).toFixed(3), g.origin[1], +(g.origin[2] - lx * sin + lz * cos).toFixed(3)];
          items.push({ name: `${g.group}_${row}_${col}`, group: g.group, model: g.model, position: pos, rotation_y: g.rotation_y + g.item_rotation_y, collision: g.collision, ...(g.scale ? { scale: g.scale } : {}) });
        }
        S.objects = [...(S.objects as Item[]).filter((o) => o.group !== g.group), ...items];
      }
      for (const k of ["player", "environment", "ground", "camera"] as const) {
        const v = a[k];
        if (v === null) delete S[k];
        else if (v !== undefined) S[k] = merge((S[k] as Item) || {}, v as Item);
      }
      for (const k of ["music", "music_volume_db", "hud_hint", "language"] as const) if (a[k] !== undefined) S[k] = a[k];
    }, { rebuild: a.rebuild, screenshot: a.screenshot, steps: a.steps, overwriteManualEdits: a.overwrite_manual_edits });
    const { images, ...rest } = r;
    return textResult(rest, images);
  }),
);

server.registerTool(
  "engine_playtest",
  {
    title: "Playtest the game (Godot, Unity) with screenshots",
    description: `Run the game in a real window, replay inputs and return screenshots you can inspect, plus probe values. Steps (in order):
{"wait": frames} · {"hold": "W", "frames": 60} (key names: W, A, S, D, E, Space, Shift, Up...) · {"tap": "E"} · {"action": "interact", "frames": 30} (press one of the game's own input actions) · {"walk_to": "Marta", "stop_distance": 1.2} (node name, stops that far from its edge; or [x,y,z]) · {"teleport": [x,y,z]} · {"look_at": "Centrifuge"} · {"choose": 1} (dialogue choice number) · {"set": {"gold": 25}} (Game Forge dialogue variables) · {"call": "autoload('GameState').set('credits', 500.0)"} (run an expression for its effect) · {"screenshot": "name"} · {"probe": "dialogue_text()"} (expression; helpers: player(), node("Name"), autoload("Name"), dialogue_box(), dialogue_text()).
Unity: runs a development build of the project (rebuilt only when Assets change; the first build takes minutes) with the same steps; positions use the scene spec's convention; call is Godot-only (use set, probe "var:<name>", ui and ui_action steps instead); probes: dialogue_text(), dialogue_active, scene, player_position, ui_screen, cutscene_playing, fps, save_exists, var:<name>, exists:<node>, or a dialogue condition.
Works on any Godot game, also ones Game Forge did not make: the player is the gf_player/player group or the first CharacterBody; walk_to places a non-Game-Forge player in front of the node and turns it to face it.
Example: walk to the shopkeeper, press E, screenshot, choose option 1, screenshot.`,
    inputSchema: {
      scene: z.string().optional().describe("res://scenes/x.tscn (default: main scene)"),
      steps: z.array(z.record(z.string(), z.any())).min(1).default([{ wait: 30 }, { screenshot: "view" }]).describe("Default: wait 30 frames, then a screenshot from the player"),
      resolution: z.string().default("1280x720"),
      timeout_s: z.number().min(10).max(900).default(180),
      project_dir: projectDir,
    },
  },
  safe(async ({ scene, steps, resolution, timeout_s, project_dir }) => {
    const r = await playtestGodot(projectRoot(project_dir), { scene, steps, resolution, timeoutS: timeout_s });
    return textResult(r.report, r.screenshots.slice(0, 6));
  }),
);

server.registerTool(
  "scene_lighting",
  {
    title: "Light a scene (mood, post-processing, practical lights)",
    description: `Lighting artist tool: set the scene's mood and rebuild it, returning a screenshot to judge.
Presets: ${Object.keys(LIGHTING_PRESETS).join(", ")}; every field overrides the preset (tonemap, exposure, sky colours, sun colour/angle/softness, ambient, glow/bloom, SSAO, SSIL, SDFGI bounce light, distance and volumetric fog, contrast/saturation, LUT).
lights adds or replaces practical lights by name (lamps, candles with flicker, neon, windows, light shafts with fog_energy).
Rules of thumb: one dominant key light and a contrasting fill; warm practicals against a cool ambient at night; keep faces readable; check the image for blown highlights (pure white areas) and crushed blacks.
Godot: full. Unity (built-in pipeline): gradient sky, sun, trilight or flat ambient, fog, tonemapping, exposure, bloom, contrast/saturation, vignette and practical lights with flicker; SSAO/SSIL/SDFGI/SSR/LUT are skipped (warned). Unreal: sun, fog, exposure, contrast/saturation, bloom.`,
    inputSchema: {
      scene: sceneName,
      lighting: lightingSchema.default({}),
      lights: z.array(lightSchema).optional().describe("Upsert practical lights by name"),
      remove_lights: z.array(z.string()).optional(),
      replace: z.boolean().default(false).describe("true = discard the previous lighting settings instead of merging"),
      screenshot: z.boolean().default(true),
      project_dir: projectDir,
    },
  },
  safe(async ({ scene, lighting, lights, remove_lights, replace, screenshot, project_dir }) => {
    const root = projectRoot(project_dir);
    const { preset, ...over } = lighting as Record<string, unknown> & { preset?: string };
    const r = await patchScene(root, scene, (s) => {
      const base = replace ? {} : (s.lighting || {});
      s.lighting = merge(merge(base, preset ? LIGHTING_PRESETS[preset] : {}), over);
      let ls = (s.lights || []).map((l, i) => ({ name: `Light${i + 1}`, ...l }));
      if (remove_lights?.length) ls = ls.filter((l) => !remove_lights.includes(l.name as string));
      if (lights?.length) ls = upsert(ls as Record<string, unknown>[], lights.map((l, i) => ({ name: l.name || `Light${ls.length + i + 1}`, ...l })), "name", false) as typeof ls;
      s.lights = ls as typeof s.lights;
    }, { screenshot });
    const { images, ...rest } = r;
    return textResult({ ...rest, lighting: loadSpec(root, scene).lighting }, images);
  }),
);

server.registerTool(
  "scene_scatter",
  {
    title: "Scatter set dressing in a scene",
    description: `Environment artist tool: place many instances of one or more models (trees, rocks, crates, bottles, lamp posts, grass clumps...) in an area of a scene with minimum spacing, random rotation and scale, keeping clear of NPCs, the player, existing objects and avoid zones. Deterministic (seed). Re-running with the same group replaces that group. Scattered items get cheap box collisions (collision:false for grass/debris). Rebuilds the scene and returns a screenshot.`,
    inputSchema: {
      scene: sceneName,
      group: z.string().describe("Group tag, e.g. 'pines' (replaced on re-run)"),
      models: z.array(z.string()).min(1).describe("Model asset names; mixed at random"),
      count: z.number().int().min(1).max(2000),
      center: v3.optional(),
      size: z.tuple([z.number(), z.number()]).optional().describe("Rectangle [x, z] in m (default 20x20)"),
      radius: z.number().optional().describe("Circle instead of rectangle"),
      min_spacing: z.number().default(1.5),
      scale: z.tuple([z.number(), z.number()]).optional().describe("Random uniform scale range (default 0.85-1.15)"),
      rotate: z.boolean().default(true),
      avoid: z.array(z.object({ center: v3, radius: z.number() })).optional().describe("Paths, doors and plazas to keep clear"),
      keep_clear_of_spec: z.number().default(1.8).describe("Clearance around existing objects, NPCs and the player"),
      collision: z.union([z.literal("box"), z.literal("mesh"), z.literal(false)]).default("box"),
      seed: z.number().int().default(1),
      remove: z.boolean().default(false).describe("Delete the group instead"),
      screenshot: z.boolean().default(true),
      project_dir: projectDir,
    },
  },
  safe(async ({ scene, remove, screenshot, project_dir, ...o }) => {
    let res: Record<string, unknown> = {};
    const r = await patchScene(projectRoot(project_dir), scene, (s) => {
      if (remove) { s.objects = (s.objects || []).filter((x) => (x as Record<string, unknown>).group !== o.group); res = { removed: o.group }; }
      else res = scatterObjects(s, o as Parameters<typeof scatterObjects>[1]);
    }, { screenshot });
    const { images, ...rest } = r;
    return textResult({ ...res, ...rest, tip: (res.placed as number) < o.count ? "Fewer placed than requested: the area is too crowded for min_spacing; enlarge it or lower spacing." : undefined }, images);
  }),
);

server.registerTool(
  "vfx_create",
  {
    title: "Add particle effects to a scene",
    description: `VFX artist tool: add or replace (by name) particle effects in a scene and rebuild it. Presets: ${VFX_PRESETS.join(", ")} (fire and magic also add a flickering light). Tune intensity, size_scale, color, lifetime and the emission box; rain/snow/leaves/dust/fireflies/mist cover an area around their position. Use steam on kettles and pots, embers over fires, dust motes in sunbeams, drips under gutters. Godot and Unity (ParticleSystem); in Unity the frames come from a development build, the first one takes a few minutes.`,
    inputSchema: {
      scene: sceneName,
      effects: z.array(vfxSchema).default([]),
      remove: z.array(z.string()).optional(),
      screenshot: z.boolean().default(true),
      project_dir: projectDir,
    },
  },
  safe(async ({ scene, effects, remove, screenshot, project_dir }) => {
    const r = await patchScene(projectRoot(project_dir), scene, (s) => {
      let v = upsert(s.vfx as Record<string, unknown>[] | undefined, effects as Record<string, unknown>[], "name", false);
      if (remove?.length) v = v.filter((x) => !remove.includes(x.name as string));
      s.vfx = v;
    }, { screenshot, steps: [{ wait: 90 }, { screenshot: `${scene}_vfx` }] });
    const { images, ...rest } = r;
    return textResult(rest, images);
  }),
);

server.registerTool(
  "cutscene_build",
  {
    title: "Build a cutscene (camera shots, captions, dialogue)",
    description: `Cinematographer tool: add or replace (by id) a cutscene in a scene. A cutscene is a list of shots: camera from -> to (dolly, pan, crane), duration, field of view, captions per language, a dialogue to play, a sound, fades and an animation on a character. Triggers: start (on level load: intros), area (player enters a radius), event (a dialogue event), manual. Player control is frozen while it plays; Esc skips. Letterbox bars by default. The tool rebuilds the scene and plays the cutscene in a playtest, returning frames from it.
Shot grammar: establish (wide, high) -> approach (slow dolly) -> close-up on the speaker at eye height (fov 30-40); 2-5 s per shot; no camera inside walls.`,
    inputSchema: {
      scene: z.string().describe("The level the cutscene plays in (a scene_build name, e.g. 'village'), not the cutscene id: the id goes in cutscene.id"),
      cutscene: cutsceneSchema,
      remove: z.boolean().default(false),
      preview: z.boolean().default(true).describe("Play it and capture frames"),
      project_dir: projectDir,
    },
  },
  safe(async ({ scene, cutscene, remove, preview, project_dir }) => {
    const root = projectRoot(project_dir);
    const total = cutscene.shots.reduce((a, s) => a + (s.duration || 3), 0);
    const steps: Record<string, unknown>[] = [{ wait: 20 }, { cutscene: cutscene.id, after: 20 }];
    let t = 0;
    cutscene.shots.forEach((s, i) => { steps.push({ wait: Math.max(1, Math.round(((s.duration || 3) * 0.5) * 60)) }, { screenshot: `${cutscene.id}_shot${i + 1}` }); steps.push({ wait: Math.max(1, Math.round(((s.duration || 3) * 0.5) * 60)) }); t += s.duration || 3; });
    const r = await patchScene(root, scene, (s) => {
      s.cutscenes = remove ? (s.cutscenes || []).filter((c) => c.id !== cutscene.id) : upsert(s.cutscenes as Record<string, unknown>[] | undefined, [cutscene as unknown as Record<string, unknown>], "id", false);
    }, { screenshot: preview && !remove, steps });
    const { images, ...rest } = r;
    return textResult({ ...rest, duration_s: total }, images);
  }),
);

server.registerTool(
  "ui_build",
  {
    title: "Build the game UI (menus, settings, pause, HUD)",
    description: `UI designer tool (Godot; Unity with UI Toolkit, no packages needed): write the UI spec and generate playable screens that share one theme. Unity: Resources/GameForge/ui.json, a main_menu scene first in Build Settings, and pause/HUD added to every Game Forge scene; screenshots come from a development build.
Screens: any name; main_menu becomes the scene that runs first; pause opens with Esc during play; settings (or settings:true on a screen) shows volume sliders per bus (master, music, effects, voices, ambience), language, text size, subtitles and fullscreen, saved to user://settings.cfg.
Button actions: start (new game -> start_scene), continue (load save; hidden when there is none), save, resume, main_menu, quit, back, screen:<name>.
hud: labels bound to game variables, e.g. {"text": {"en": "Coins: {gold}", "es": "Monedas: {gold}"}, "corner": "top_right", "visible_if": "has_map"}.
font: a Google Fonts family (OFL, downloaded with its licence), chosen from the art bible. colors: text, title, accent, panel (#rrggbbaa), button. background: an image from image_generate (key art) per screen.
Every string needs all project languages. Returns a screenshot of each screen.`,
    inputSchema: {
      screens: z.record(z.string(), z.object({
        title: i18n.optional(), subtitle: i18n.optional(), title_size: z.number().optional(),
        background: z.string().optional().describe("Image path (project-relative) or res:// path"),
        dim: z.string().optional().describe("Overlay colour #rrggbbaa over the background"),
        layout: z.enum(["center", "left"]).optional(),
        settings: z.boolean().optional(),
        buttons: z.array(z.object({ label: i18n, action: z.string() })).optional(),
      }).passthrough()),
      hud: z.array(z.object({ text: i18n, corner: z.enum(["top_left", "top_right", "bottom_left", "bottom_right", "top", "bottom"]).optional(), size: z.number().optional(), visible_if: z.string().optional() })).optional(),
      font: z.string().optional(),
      font_size: z.number().optional(),
      colors: z.record(z.string(), z.string()).optional(),
      corner_radius: z.number().optional(),
      start_scene: z.string().optional().describe("res://scenes/<level>.tscn started by 'start' (default: the current main scene)"),
      languages: z.array(z.string()).optional(),
      settings_labels: z.record(z.string(), i18n).optional(),
      make_main: z.boolean().default(true),
      screenshot: z.boolean().default(true),
      project_dir: projectDir,
    },
  },
  safe(async ({ make_main, screenshot, project_dir, ...ui }) => {
    const { images, ...r } = await buildUi(projectRoot(project_dir), ui as never, { make_main, screenshot });
    return textResult(r, images);
  }),
);

server.registerTool(
  "engine_profile",
  {
    title: "Profile a scene (FPS, draw calls, memory)",
    description: "Technical artist tool (Godot, Unity development build): run the scene in a real window, optionally walk the player through it, and measure average and worst frame time, FPS, draw calls, primitives (triangles), objects, video/texture memory and node count. Budgets for a quality indie game on a mid-range PC at 1080p: 60 FPS (16.6 ms avg, worst under 33 ms), under 2000 draw calls, under 2 M primitives on screen, texture memory under 1.5 GB. If over budget: model_optimize (decimate, LODs), fewer lights with shadows, box collisions for props, smaller textures, disable SDFGI/SSIL.",
    inputSchema: {
      scene: z.string().optional().describe("res://scenes/x.tscn (default: main scene)"),
      frames: z.number().int().min(30).max(3000).default(300),
      walk: z.array(z.union([z.string(), v3])).optional().describe("Points or node names to walk through, profiling at each"),
      resolution: z.string().default("1920x1080"),
      project_dir: projectDir,
    },
  },
  safe(async ({ scene, frames, walk, resolution, project_dir }) => {
    const steps: Record<string, unknown>[] = [{ wait: 60 }, { profile: frames }, { screenshot: "profile_start" }];
    for (const [i, w] of (walk || []).entries()) steps.push({ walk_to: w, max_frames: 900 }, { profile: Math.max(60, Math.round(frames / 2)) }, { screenshot: `profile_${i + 1}` });
    const r = await playtestGodot(projectRoot(project_dir), { scene, steps, resolution, timeoutS: 600 });
    const prof = (r.report.profile as Record<string, number>[]) || [];
    const worst = prof.reduce((a, p) => (typeof p === "object" && p.avg_ms > (a?.avg_ms ?? -1) ? p : a), undefined as Record<string, number> | undefined);
    const over: string[] = [];
    if (worst) {
      if (worst.avg_ms > 16.7) over.push(`avg frame ${worst.avg_ms} ms (> 16.7 ms = under 60 FPS)`);
      if (worst.worst_ms > 33.4) over.push(`frame spikes up to ${worst.worst_ms} ms (hitches)`);
      if (worst.draw_calls > 2000) over.push(`${worst.draw_calls} draw calls (> 2000)`);
      if (worst.primitives > 2_000_000) over.push(`${worst.primitives} primitives (> 2 M)`);
      if (worst.texture_mem_mb > 1536) over.push(`${worst.texture_mem_mb} MB textures (> 1.5 GB)`);
    }
    return textResult({ ok: r.report.ok, samples: prof, within_budget: over.length === 0, over_budget: over, errors: r.report.errors, notes: r.report.notes, note: "Measured on this PC with vsync possibly capping FPS; compare scenes against each other and against the budget." }, r.screenshots.slice(0, 4));
  }),
);

server.registerTool(
  "engine_export",
  {
    title: "Export a playable build",
    description: "Build engineer tool: export a standalone build of the game into build/<platform>. Godot: writes export_presets.cfg (dialogue/UI JSON included, PCK embedded), exports a release .exe and smoke-runs it headless to catch missing resources or script errors in the shipped build. Needs Godot's export templates (installed once from the editor). Unity: BuildPipeline via an editor script (Windows 64-bit, editor closed). Unreal: RunUAT BuildCookRun (Shipping, pak) - slow, first run compiles shaders.",
    inputSchema: {
      platform: z.enum(["windows", "linux"]).default("windows"),
      smoke_run: z.boolean().default(true),
      out_dir: z.string().optional().describe("Default build/<platform> under the project root"),
      project_dir: projectDir,
    },
  },
  safe(async ({ platform, smoke_run, out_dir, project_dir }) => textResult(await exportGame(projectRoot(project_dir), { platform, smoke_run, out_dir }))),
);

server.registerTool(
  "brief_questions",
  {
    title: "Client brief questions",
    description: `The questions of the New Game wizard (engine, type of game, theme and tone, lore, must-haves, exclusions, languages and audience, studio checkpoints) with the valid choice ids. Use them when there is no docs/00_brief.json: ask the client in chat (a few grouped questions, offering "${DECIDE}" for anything they do not care about), then save the answers with brief_save.`,
    inputSchema: { language: z.enum(["en", "es"]).default("en") },
  },
  safe(async ({ language }) => textResult({
    decide: DECIDE,
    steps: STEPS.map((st) => ({ step: st.label[language], questions: QUESTIONS.filter((q) => q.step === st.id).map((q) => ({ id: q.id, kind: q.kind, question: q.label[language], help: q.help?.[language], max: q.max, choices: q.choices?.map((x) => ({ id: x.id, label: x.label[language] })) })) })),
  })),
);

server.registerTool(
  "brief_save",
  {
    title: "Save the client brief",
    description: `Save what the client decided into docs/00_brief.json and docs/00_brief.md (the binding brief every studio agent reads) and carry engine, title and languages into gameforge.config.json. Fields use the ids from brief_questions; omit a field or pass "${DECIDE}" to leave it to the studio. merge:true keeps the fields already saved and only changes the ones given.`,
    inputSchema: {
      answers: z.record(z.string(), z.unknown()).describe("e.g. {engine:'godot', genre:['adventure','cozy'], setting:'...', must_have:['...'], avoid:['zombies'], languages:['en','es'], autonomy:'ask_concept'}"),
      merge: z.boolean().default(true),
      project_dir: projectDir,
    },
  },
  safe(async ({ answers, merge, project_dir }) => {
    const root = projectRoot(project_dir);
    const prev = merge ? loadBrief(root) : null;
    const { brief, errors } = normalizeBrief({ ...(prev || {}), ...answers }, prev?.source === "wizard" ? "wizard" : "chat");
    if (errors.length) throw new Error(`Brief not saved, fix these answers: ${errors.join("; ")}`);
    const r = saveBrief(root, brief);
    return textResult({ saved: r, ...briefSummary(brief) });
  }),
);

server.registerTool(
  "brief_get",
  {
    title: "Read the client brief",
    description: "Return the client brief (docs/00_brief.json) as binding decisions plus the questions left to the studio, in the markdown every agent reads. exists:false means there is no brief yet: interview the client (brief_questions) before research starts.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => {
    const b = loadBrief(projectRoot(project_dir));
    return textResult(b ? { ...briefSummary(b), brief: b, markdown: briefMarkdown(b) } : { exists: false });
  }),
);

server.registerTool(
  "quality_audit",
  {
    title: "Quality gate (anti AI-slop)",
    description: `Scan the whole project for objective quality problems and return findings with file:line:
errors: emojis anywhere (docs, dialogue, UI, code), primitive or capsule stand-ins used as characters (scene specs, Godot scenes, model_character assets), placeholder text in player-facing strings (TODO, lorem ipsum...), missing translations, invalid dialogue JSON, manifest entries whose file is missing;
warnings: cliché AI names (Elara, Kael, Lyra...) and phrases ("in a world where", "tapestry", "embark", "en un mundo donde"...), walls of text, greybox/empty scenes, assets not cleared for commercial use.
Run it after every production phase and before calling anything done; fix every error.`,
    inputSchema: { max_findings: z.number().int().min(10).max(1000).default(200), project_dir: projectDir },
  },
  safe(async ({ max_findings, project_dir }) => {
    const r = auditProject(projectRoot(project_dir));
    const sorted = [...r.findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
    return textResult({ passed: r.summary.errors === 0, summary: r.summary, checked: r.checked, findings: sorted.slice(0, max_findings), truncated: sorted.length > max_findings ? sorted.length - max_findings : 0 });
  }),
);

server.registerTool(
  "studio_status",
  {
    title: "Studio pipeline status",
    description: "Where the game is in the studio pipeline (research, concept, design, narrative, art, storyboard, audio, levels, production, build, QA, release): which deliverables exist in docs/, asset-list progress (checkbox lines in docs/10_asset_list.md), generated assets by type, and the next phase with the agent that owns it. Use it to resume work in a new session.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => textResult(studioStatus(projectRoot(project_dir)))),
);

await start(server);

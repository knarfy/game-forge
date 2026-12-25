import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createServer, start, safe, textResult } from "../core/mcp.js";
import { projectRoot, loadConfig, assetDir, registerAsset, slug, LICENSES, requireKey, readManifest } from "../core/project.js";

const readManifestSafe = (root: string) => { try { return readManifest(root); } catch { return []; } };
import { run, detectTools, requireTool, tmpFile, pythonScriptsDir } from "../core/system.js";
import { ADDONS, addonStatus, isInstalled, startInstall, BLENDER_PROFILE } from "../core/addons.js";

const server = createServer(
  "gameforge-3d",
  `Game Forge 3D studio (Blender, headless). Creates game-ready low-poly models into assets/models/<name>/ as .glb (Godot), .fbx (Unity/Unreal) and .blend, and returns a rendered preview sheet (3/4, front, side, back) so you can SEE the result.
CHARACTERS: use model_human for people (anatomical body, skin, eyes, hair, clothes, game-engine or Mixamo skeleton, idle/walk/talk/wave; CC0). Never ship primitive/blocky stand-ins as characters; model_character is only a stylised blockout. Check model_setup once: the "humans" engine must be installed.
Workflow: start with a generator (model_building / model_vehicle / model_character / model_prop) or write Blender Python with model_script, look at the preview, then refine by calling model_script with base=<name> to edit the existing model. Conventions: meters, Z-up in Blender, front faces -Y, origin at ground level. Characters come rigged (rigid skinning) with idle/walk/wave/talk actions.
Cloud option: model_from_text / model_from_image use Meshy (needs MESHY_API_KEY) for detailed/organic models.`,
);

const projectDir = z.string().optional().describe("Game project root. Defaults to the current project.");
const formatsSchema = z.array(z.enum(["glb", "fbx", "blend", "obj"])).optional().describe("Default: glb, fbx, blend");
const viewsSchema = z.array(z.enum(["three_quarter", "front", "side", "back", "top", "back_quarter"])).max(4).optional();

interface BlenderJob {
  mode: string;
  params?: Record<string, unknown>;
  script?: string;
  blend?: string;
  file?: string;
  formats?: string[];
  preview?: { views?: string[]; size?: number } | null;
}

async function runBlender(root: string, name: string, job: BlenderJob & { material_preview?: string }, outBase?: string): Promise<{ dir: string; base: string; result: any }> {
  const cfg = loadConfig(root);
  const tools = detectTools(cfg);
  const blender = requireTool(tools, "blender", "Install Blender 4.2+ or set tools.blender in gameforge.config.json / GAMEFORGE_BLENDER.");
  const dir = outBase ? path.dirname(outBase) : assetDir(root, "model", slug(name));
  const base = outBase || path.join(dir, slug(name));
  const resultFile = tmpFile(".json");
  const jobFile = tmpFile(".json");
  fs.writeFileSync(jobFile, JSON.stringify({ ...job, out_base: base, result: resultFile, formats: job.formats ?? ["glb", "fbx", "blend"], preview: job.preview === null ? undefined : { size: 512, ...(job.preview || {}) } }), "utf8");
  const runner = path.join(pythonScriptsDir(), "blender", "runner.py");
  // isolated Blender profile: extensions (MPFB) live there, the user's own Blender config is never touched
  const r = await run(blender, ["-b", "--factory-startup", "--python", runner, "--", jobFile], { timeoutMs: 600_000, env: { BLENDER_USER_RESOURCES: BLENDER_PROFILE() } });
  if (!fs.existsSync(resultFile)) throw new Error(`Blender did not produce a result.\n${(r.stderr || r.stdout).slice(-3000)}`);
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  fs.rmSync(jobFile, { force: true });
  fs.rmSync(resultFile, { force: true });
  if (!result.ok) throw new Error(`Blender error:\n${result.error}`);
  return { dir, base, result };
}

async function generate(root: string, name: string, job: BlenderJob, provider: string, description: string) {
  const { base, result } = await runBlender(root, name, job);
  const main = result.files?.glb || result.files?.fbx || result.files?.blend;
  // names starting with "_" are scratch (inspection, experiments): not registered, so never imported or credited
  if (main && !name.startsWith("_")) registerAsset(root, { absPath: main, type: "model", name, provider, prompt: description, params: job.params ?? { script: job.script?.slice(0, 4000) }, license: LICENSES[provider] ?? LICENSES.blender, extra: { files: result.files, stats: result.stats } });
  return textResult({ ok: true, files: result.files, stats: result.stats, preview: result.preview, next: "Look at the preview. To refine, call model_script with base set to this name and Python that edits the scene (objects are joined; use bpy.data.objects[...])." }, result.preview ? [result.preview] : []);
}

const common = { formats: formatsSchema, views: viewsSchema, project_dir: projectDir };
const ANIMS = ["idle", "walk", "talk", "wave", "run", "nod", "shake_head", "shrug", "point", "bow", "cross_arms", "lean_counter", "wipe", "pour", "stir", "sit"] as const;
const MAT_KINDS = ["bricks", "stone_blocks", "tiles", "roof_tiles", "planks", "wood", "cobblestone", "rock", "cliff", "plaster", "concrete", "stucco",
  "dirt", "mud", "sand", "gravel", "grass", "snow", "forest_floor", "metal", "metal_painted", "rusty_metal", "brushed_metal", "fabric", "leather", "marble", "asphalt"] as const;
const KIT_PIECES = ["wall", "wall_window", "wall_window_double", "wall_door", "wall_arch", "wall_half", "corner", "floor", "ceiling", "roof", "roof_slope", "stairs", "column", "railing", "fence", "doorframe_door"] as const;
const materialsRoot = (root: string) => path.join(root, loadConfig(root).assetsDir, "materials");
const v3 = z.tuple([z.number(), z.number(), z.number()]);

function existingBlend(root: string, name: string): string {
  const blend = path.join(assetDir(root, "model", slug(name)), `${slug(name)}.blend`);
  if (!fs.existsSync(blend)) throw new Error(`No .blend for model "${name}" (assets/models/${slug(name)}/). Models made by Game Forge keep one.`);
  // open in place: a temp copy would break the relative texture paths stored in older .blend files
  return blend;
}

function reRegister(root: string, name: string, result: any, provider: string, note: string, extra: Record<string, unknown> = {}) {
  const prev = (readManifestSafe(root).find((e) => e.type === "model" && e.name === name) || {}) as Record<string, any>;
  const main = result.files?.glb || result.files?.fbx || result.files?.blend;
  if (main) registerAsset(root, { absPath: main, type: "model", name, provider: prev.provider || provider, prompt: [prev.prompt, note].filter(Boolean).join(" | "), params: prev.params, license: prev.license || LICENSES.blender, commercial: prev.commercial, extra: { ...(prev.extra || {}), files: result.files, stats: result.stats, ...extra } });
}

server.registerTool(
  "model_building",
  {
    title: "Generate a building",
    description: "Parametric low-poly building (house, shop with awning + sign, tower, warehouse, medieval, tavern). Returns files + preview image.",
    inputSchema: {
      name: z.string(),
      style: z.enum(["house", "shop", "tower", "warehouse", "medieval", "tavern"]).default("house"),
      floors: z.number().int().min(1).max(40).default(2),
      width: z.number().min(2).max(80).default(8),
      depth: z.number().min(2).max(80).default(6),
      floor_height: z.number().min(2).max(8).default(3),
      roof: z.enum(["flat", "gable", "hip"]).default("gable"),
      wall_color: z.string().optional(), roof_color: z.string().optional(), trim_color: z.string().optional(),
      window_color: z.string().optional(), door_color: z.string().optional(), accent_color: z.string().optional().describe("Awning colour for shops"),
      sign_text: z.string().optional().describe("Text on the shop sign"),
      chimney: z.boolean().optional(), windows_lit: z.boolean().optional().describe("Emissive warm windows (night scenes)"),
      seed: z.number().int().optional(),
      ...common,
    },
  },
  safe(async ({ name, formats, views, project_dir, ...p }) =>
    generate(projectRoot(project_dir), name, { mode: "building", params: { name: slug(name), ...p }, formats, preview: { views } }, "blender", `${p.style} building`)),
);

server.registerTool(
  "model_vehicle",
  {
    title: "Generate a vehicle",
    description: "Parametric low-poly vehicle. Wheels are separate child objects (wheel_FL/FR/RL/RR[/R2L/R2R]) with origins at their centres so the engine can spin/steer them.",
    inputSchema: {
      name: z.string(),
      kind: z.enum(["sedan", "hatchback", "suv", "pickup", "van", "truck", "bus", "sports", "taxi", "police"]).default("sedan"),
      body_color: z.string().optional(), glass_color: z.string().optional(), trim_color: z.string().optional(), rim_color: z.string().optional(),
      length: z.number().optional(), width: z.number().optional(), lights: z.boolean().optional(),
      ...common,
    },
  },
  safe(async ({ name, formats, views, project_dir, ...p }) =>
    generate(projectRoot(project_dir), name, { mode: "vehicle", params: { name: slug(name), ...p }, formats, preview: { views } }, "blender", `${p.kind} vehicle`)),
);

server.registerTool(
  "model_character",
  {
    title: "Generate a rigged character",
    description: "STYLISED BLOCKOUT ONLY: humanoid assembled from simple shapes (rigid skinning). Use it for greyboxing or a deliberately toy-like art style the art bible asks for. For real characters use model_human.",
    inputSchema: {
      name: z.string(),
      height: z.number().min(0.5).max(3).default(1.75),
      build: z.enum(["average", "slim", "heavy", "child", "muscular"]).default("average"),
      style: z.enum(["lowpoly", "chibi"]).default("lowpoly"),
      skin_color: z.string().optional(), shirt_color: z.string().optional(), pants_color: z.string().optional(),
      shoes_color: z.string().optional(), hair_color: z.string().optional(), eye_color: z.string().optional(),
      hair_style: z.enum(["short", "long", "bald", "bun", "ponytail", "mohawk", "curly"]).default("short"),
      beard: z.boolean().optional(),
      accessories: z.array(z.enum(["apron", "hat", "glasses", "cape", "backpack", "scarf", "belt", "crown", "hood"])).optional(),
      accessory_color: z.string().optional(),
      rig: z.boolean().default(true),
      animations: z.array(z.enum(["idle", "walk", "wave", "talk"])).optional(),
      ...common,
    },
  },
  safe(async ({ name, formats, views, project_dir, ...p }) =>
    generate(projectRoot(project_dir), name, { mode: "character", params: { name: slug(name), ...p }, formats, preview: { views } }, "blender", `character ${p.build} ${p.style}`)),
);

// ------------------------------------------------------------------ anatomical humans (MPFB, CC0)

let assetCache: any;
async function humanAssets(root: string): Promise<any> {
  if (assetCache) return assetCache;
  if (!isInstalled("humans")) throw new Error('The "humans" engine is not installed. Call model_setup {"install":"humans"} (about 330 MB, no GPU needed) and retry when it reports installed.');
  const { dir, result } = await runBlender(root, "_mpfb_assets", { mode: "human_assets", formats: [], preview: null });
  fs.rmSync(dir, { recursive: true, force: true }); // listing only: leave no folder in assets/models
  assetCache = result.assets;
  return assetCache;
}

server.registerTool(
  "model_setup",
  {
    title: "3D engines: status and install",
    description: "Status of optional 3D engines and background install. 'humans' = MPFB 2 + MakeHuman CC0 assets for model_human (anatomical, clothed, rigged people). Call again without install to follow progress.",
    inputSchema: { install: z.enum(ADDONS.filter((a) => a.kind === "3d").map((a) => a.id) as [string, ...string[]]).optional() },
  },
  safe(async ({ install }) => {
    let started: unknown;
    if (install) {
      if (isInstalled(install)) started = { id: install, note: "already installed" };
      else { const r = startInstall(install); started = { id: install, ...r, note: r.alreadyRunning ? "install already running" : "install started in the background; call model_setup again in a few minutes" }; }
    }
    return textResult({ ...(started ? { started } : {}), engines: addonStatus().filter((a) => a.kind === "3d") });
  }),
);

server.registerTool(
  "model_human_assets",
  {
    title: "List human assets",
    description: "Clothes, hair styles, eyebrows, eyelashes, skins, body proxies and eye colours installed for model_human (with tags). Add more by dropping MakeHuman asset packs (CC0/CC-BY from the MakeHuman asset repository) into the MPFB data folder.",
    inputSchema: { project_dir: projectDir },
  },
  safe(async ({ project_dir }) => textResult(await humanAssets(projectRoot(project_dir)))),
);

server.registerTool(
  "model_human",
  {
    title: "Create an anatomical character (MPFB)",
    description: `Game-ready human with real anatomy: textured skin (age/ethnicity aware), eyes, eyebrows, eyelashes, hair, layered clothes and shoes, a full skeleton with fingers ("game_engine" = Unreal-style names, "mixamo" = drop-in for Mixamo animations / Unity Humanoid) and idle, walk, talk, wave animations. glb (Godot), fbx (Unity/Unreal), blend. Assets are CC0.
Design from the art bible / character sheet: body (sex 0 female..1 male, age in years, muscle, weight, height_m, proportions), ethnicity mix, hair + hair_color, clothes (list from model_human_assets) + clothes_colors to recolour each garment to the palette. Look at the preview and iterate. Takes 20-60 s.`,
    inputSchema: {
      name: z.string(),
      sex: z.number().min(0).max(1).describe("0 = female, 1 = male, values in between blend"),
      age: z.number().min(1).max(90).default(30).describe("Years"),
      muscle: z.number().min(0).max(1).default(0.5),
      weight: z.number().min(0).max(1).default(0.5),
      height_m: z.number().min(0.6).max(2.4).optional().describe("Exact standing height in metres"),
      proportions: z.number().min(0).max(1).default(0.5).describe("0 = ordinary, 1 = idealised/heroic proportions"),
      ethnicity: z.object({ caucasian: z.number().min(0).max(1).optional(), african: z.number().min(0).max(1).optional(), asian: z.number().min(0).max(1).optional() }).optional(),
      skin: z.string().optional().describe("Skin material (model_human_assets skins). Default: chosen from age, sex and ethnicity. 'toon01' for a stylised look"),
      eye_color: z.string().default("brown"),
      hair: z.string().default("short02").describe("Hair asset or 'none'"),
      hair_color: z.string().optional().describe("#hex, also tints eyebrows"),
      eyebrows: z.string().optional(),
      clothes: z.array(z.string()).default(["male_casualsuit01", "shoes01"]).describe("Clothes assets, layered in order (outfit + shoes + hat)"),
      clothes_colors: z.record(z.string(), z.string()).optional().describe('Recolour garments: {"female_casualsuit01":"#5d7f5a"} (texture detail is kept)'),
      detail: z.enum(["game", "high", "low"]).default("game").describe("game: ~25k tris (heroes, NPCs); low: crowds/background; high: cinematics"),
      rig: z.enum(["game_engine", "mixamo", "none"]).default("game_engine"),
      animations: z.array(z.enum(ANIMS)).optional().describe("Default idle, walk, talk, wave. More: run, nod, shake_head, shrug, point, bow, cross_arms, lean_counter, wipe, pour, stir, sit (or add later with model_animate)"),
      face: z.boolean().default(true).describe("Facial blend shapes mouth_open, blink, smile, frown, brows_up, brows_down, lips_round: engines blink and lip-sync them from the voice (detail game/low)"),
      mouth: z.boolean().optional().describe("Add teeth and tongue (close-up cinematics)"),
      ...common,
    },
  },
  safe(async ({ name, formats, views, project_dir, rig, animations, ...p }) => {
    const root = projectRoot(project_dir);
    if (!isInstalled("humans")) throw new Error('The "humans" engine is not installed. Call model_setup {"install":"humans"} (about 330 MB, no GPU needed) and retry when it reports installed.');
    const params = { name: slug(name), ...p, rig: rig === "none" ? "" : rig, animations: rig === "none" ? [] : animations ?? ["idle", "walk", "talk", "wave"] };
    const { base, result } = await runBlender(root, name, { mode: "human", params, formats, preview: { views: views ?? ["three_quarter", "front", "side", "back"] } });
    const main = result.files?.glb || result.files?.fbx;
    if (main) registerAsset(root, { absPath: main, type: "model", name, provider: "mpfb", prompt: `human sex=${p.sex} age=${p.age}`, params, license: LICENSES.mpfb, commercial: true, extra: { files: result.files, stats: result.stats, kind: "character", rig: params.rig, animations: result.human?.animations } });
    return textResult({ ok: true, files: result.files, stats: result.stats, human: result.human, preview: result.preview, base,
      next: "Look at the preview: silhouette, colours against the art bible palette, clothes fit. Iterate with different clothes/colours/body values. Engines: glb animations idle/walk/talk/wave; with rig mixamo you can add any Mixamo animation." }, result.preview ? [result.preview] : []);
  }),
);

server.registerTool(
  "model_prop",
  {
    title: "Generate a prop or tree",
    description: "Quick props: crate, barrel, table, chair, counter, shelf, lamp_post, fence, chest, potion, sign; nature: tree_round, tree_pine, tree_palm, bush.",
    inputSchema: {
      name: z.string(),
      kind: z.enum(["crate", "barrel", "table", "chair", "counter", "shelf", "lamp_post", "fence", "chest", "potion", "sign", "tree_round", "tree_pine", "tree_palm", "bush"]),
      size: z.number().optional().describe("Scale (props) or height in m (trees)"),
      color_a: z.string().optional(), color_b: z.string().optional(),
      seed: z.number().int().optional(),
      ...common,
    },
  },
  safe(async ({ name, kind, size, color_a, color_b, seed, formats, views, project_dir }) => {
    const isTree = kind.startsWith("tree_") || kind === "bush";
    const params = isTree
      ? { name: slug(name), kind: kind.replace("tree_", ""), ...(size ? { height: size } : {}), ...(color_a ? { leaf_color: color_a } : {}), ...(color_b ? { trunk_color: color_b } : {}), ...(seed ? { seed } : {}) }
      : { name: slug(name), kind, ...(size ? { size } : {}), ...(color_a ? { color_a } : {}), ...(color_b ? { color_b } : {}), ...(seed ? { seed } : {}) };
    return generate(projectRoot(project_dir), name, { mode: isTree ? "tree" : "prop", params, formats, preview: { views } }, "blender", kind);
  }),
);

server.registerTool(
  "model_script",
  {
    title: "Model anything with Blender Python",
    description: `Run Blender Python (bpy) to build or edit a model, then export + render a preview. The Game Forge library is pre-imported:
SHAPED MODELLING (use these, not stacks of primitives): lathe(name,[(radius,z),...],loc,material,segments=32,thickness=0) surfaces of revolution (kettles, cups, bowls, bottles, lamps, vases, barrels, columns); pipe(name,[(x,y,z),...],radius,loc,material,radii=[per point]) smooth tubes (handles, spouts, cables, rails, hoses, branches); rounded_box(name,size,loc,material,radius) real rounded edges; extrude_outline(name,[(x,z),...],depth,loc,material) shaped cut-outs (signs, brackets, gates, ornaments); wear(obj,amount,scale) breaks perfect CG surfaces; scatter(fn,count,area,center) clutter.
Basics: mat(name, '#hex', metallic, roughness, emission='#hex'), box(name,(sx,sy,sz),(x,y,z),material,bevel,rot=(rx,ry,rz deg)), cylinder(name,radius,depth,loc,material,verts,rot,radius_top), cone, sphere(name,r,loc,material,scale=(..)), hemisphere, wedge (gable roof), pyramid_roof, tapered_box(name,bottom=(w,d),top=(w,d),height,loc), mesh_from(name,verts,faces,loc,material), text_mesh, join(objs,name), parent_all(children,parent), mirror_x(obj), array_x(fn,count,spacing), smooth/flat(obj), vgroup(obj,bone),
generators make_building/make_vehicle/make_character/make_tree/make_prop(**params) you can call then modify. Also bpy, math, Vector, Matrix, Euler.
BLENDER 5 API: Action.fcurves no longer exists (layered actions). Use action_fcurves(act), action_keyframes(act), bone_fcurves(act,'hand.R') and set_action(obj,act) instead of act.fcurves / animation_data.action. Prefer mesh.color_attributes over the old vertex_colors.
Rules: meters, Z up, front = -Y, ground at z=0; parts must touch or interlock (nothing floating); a handle is one pipe, not a ring of spheres; food, cloth and organic shapes are lathe/pipe/wear, not balls; use distinct materials; join parts that move together. With base=<existing model name> the saved .blend is opened first so you can edit it (e.g. bpy.data.objects['shop']). A name starting with _ (e.g. _inspect_office) is scratch: use it for inspection or experiments; it is not added to the asset manifest, imported or credited. Delete scratch folders when done.`,
    inputSchema: {
      name: z.string().describe("Output model name (can equal base to overwrite)"),
      script: z.string().describe("Python code"),
      base: z.string().optional().describe("Existing model name to open before running the script"),
      ...common,
    },
  },
  safe(async ({ name, script, base, formats, views, project_dir }) => {
    const root = projectRoot(project_dir);
    let job: BlenderJob = { mode: "script", script, formats, preview: { views } };
    if (base) {
      const blend = path.join(assetDir(root, "model", slug(base)), `${slug(base)}.blend`);
      if (!fs.existsSync(blend)) throw new Error(`No .blend for base "${base}" at ${blend}`);
      job = { ...job, mode: "open", blend }; // in place: relative texture paths stay valid
    }
    return generate(root, name, job, "blender", base ? `edit of ${base}` : "scripted model");
  }),
);

server.registerTool(
  "model_preview",
  {
    title: "Render a model preview",
    description: "Re-render the preview sheet of an existing model (choose up to 4 views) without changing it.",
    inputSchema: { name: z.string(), views: viewsSchema, size: z.number().int().min(128).max(1024).optional(), project_dir: projectDir },
  },
  safe(async ({ name, views, size, project_dir }) => {
    const root = projectRoot(project_dir);
    const blend = path.join(assetDir(root, "model", slug(name)), `${slug(name)}.blend`);
    if (!fs.existsSync(blend)) throw new Error(`No .blend for "${name}"`);
    const { result } = await runBlender(root, name, { mode: "open", blend, formats: [], preview: { views, size } });
    return textResult({ ok: true, stats: result.stats, preview: result.preview }, [result.preview]);
  }),
);

// ------------------------------------------------------------------ studio tools: materials, kits, terrain, optimisation, animation

server.registerTool(
  "material_create",
  {
    title: "Create a PBR material (tileable textures)",
    description: `Materials artist tool: generate a seamless PBR texture set (albedo, normal [OpenGL], roughness, ambient occlusion, height, metallic when needed) into assets/materials/<name>/ and render a preview sphere + tile.
Procedural recipes (local, instant, yours): ${MAT_KINDS.join(", ")}. Tune colors (base, dark, light, mortar, vein, dry), scale (pattern density), wear (grime in cavities, chipped paint, rust) and seed.
from_image: turn any image (e.g. a photo-like texture made with image_generate: "seamless top-down texture of mossy flagstones, flat lighting") into a tileable set.
Use the art bible palette; every surface the player sees up close should have a real material, not a flat colour. Apply with material_apply, env_kit materials, terrain_generate or scene ground/material.`,
    inputSchema: {
      name: z.string(),
      kind: z.enum(MAT_KINDS).optional(),
      from_image: z.string().optional().describe("Image path (project-relative or absolute) to convert instead of a recipe"),
      colors: z.record(z.string(), z.string()).optional(),
      scale: z.number().min(0.2).max(5).default(1),
      wear: z.number().min(0).max(1).default(0.3),
      seed: z.number().int().default(1),
      size: z.union([z.literal(512), z.literal(1024), z.literal(2048)]).default(1024),
      normal_strength: z.number().min(0.5).max(12).default(4),
      project_dir: projectDir,
    },
  },
  safe(async ({ name, kind, from_image, colors, scale, wear, seed, size, normal_strength, project_dir }) => {
    const root = projectRoot(project_dir);
    if (!kind && !from_image) throw new Error("Pass kind (a recipe) or from_image.");
    const dir = assetDir(root, "material", slug(name));
    const img = from_image ? (path.isAbsolute(from_image) ? from_image : path.join(root, from_image)) : undefined;
    if (img && !fs.existsSync(img)) throw new Error(`Image not found: ${from_image}`);
    const preview = path.join(dir, "preview.png");
    const { result } = await runBlender(root, name, { mode: "material_create", params: { out_dir: dir, name: slug(name), kind: kind || "plaster", size, seed, colors, scale, wear, normal_strength, from_image: img }, material_preview: preview, formats: [], preview: null }, path.join(dir, slug(name)));
    for (const [k, f] of Object.entries(result.material.files as Record<string, string>)) registerAsset(root, { absPath: f, type: "material", name: slug(name), provider: img ? "image" : "materials", prompt: img ? `from ${path.basename(img)}` : kind, params: { kind, colors, scale, wear, seed, map: k }, license: img ? "Derived from the source image: same license as that image (see its manifest entry)." : LICENSES.materials, commercial: img ? "check" : true });
    return textResult({ ok: true, material: slug(name), dir, files: result.material.files, preview: result.preview, next: "Look at the preview: tiling seams, scale against a 1 m tile, colour against the palette. Apply it with material_apply / env_kit / terrain_generate / scene ground.material, then engine_import_assets (types: material)." }, result.preview ? [result.preview] : []);
  }),
);

server.registerTool(
  "material_apply",
  {
    title: "Apply PBR materials to a model",
    description: "Replace material slots of an existing model with material_create materials and re-project UVs at world scale (box projection, tile_m metres per repeat, so bricks are the same size on every wall). mapping keys match slot or object names (substring, case-insensitive) or '*' for everything. Call with an empty mapping to list the model's slots. Re-exports glb/fbx/blend and renders a preview.",
    inputSchema: {
      name: z.string().describe("Model asset name"),
      mapping: z.record(z.string(), z.string()).default({}).describe('e.g. {"wall": "plaster_warm", "roof": "clay_tiles", "trim": "oak_planks"}'),
      tile_m: z.number().min(0.1).max(20).default(2),
      reuv: z.boolean().default(true),
      ...common,
    },
  },
  safe(async ({ name, mapping, tile_m, reuv, formats, views, project_dir }) => {
    const root = projectRoot(project_dir);
    const blend = existingBlend(root, name);
    if (!Object.keys(mapping).length) {
      const { result } = await runBlender(root, name, { mode: "open", blend, formats: [], preview: null, script: "import json\nRESULT_SLOTS = sorted({s.material.name for o in bpy.data.objects if o.type=='MESH' for s in o.material_slots if s.material})\nprint('GF_SLOTS', json.dumps(RESULT_SLOTS))" });
      return textResult({ ok: true, stats: result.stats, note: "Slots are listed in stats.materials. Pass mapping to replace them." });
    }
    const { result } = await runBlender(root, name, { mode: "material_apply", blend, params: { mapping, materials_root: materialsRoot(root), tile_m, reuv }, formats: formats ?? ["glb", "fbx", "blend"], preview: { views } });
    reRegister(root, name, result, "blender", `materials ${JSON.stringify(mapping)}`);
    return textResult({ ok: true, applied: result.applied, files: result.files, stats: result.stats, preview: result.preview, next: "engine_import_assets (types: model) to update the engine copy." }, result.preview ? [result.preview] : []);
  }),
);

server.registerTool(
  "env_kit",
  {
    title: "Build a modular environment kit",
    description: `Environment artist tool: generate a coherent set of modular, grid-snapping pieces as separate models named <kit>_<piece> (assets/models/<kit>_<piece>/): ${KIT_PIECES.join(", ")}.
Grid: walls are width (default 4 m) along X, centred on the origin, thickness centred, bottom at y=0 and face +Z (Godot) / -Y (Blender), so in scene_build two walls snap at x = ±width/2; rotate 90 degrees for side walls. Floors/ceilings/roofs cover width x width centred. Doors are 1.1 x 2.2 m, windows sill at 0.95 m.
Each piece has material slots wall, trim, floor, roof, glass, wood, metal: pass materials (slot -> material_create name) for textured pieces, or style colours (wall_color, trim_color...). Use one kit per architectural style and build whole streets and interiors from it instead of one-off buildings. Returns a contact sheet.`,
    inputSchema: {
      kit: z.string().describe("Kit name, e.g. 'harbour'"),
      pieces: z.array(z.enum(KIT_PIECES)).optional(),
      width: z.number().min(1).max(12).default(4),
      height: z.number().min(2).max(8).default(3),
      thickness: z.number().min(0.05).max(1).default(0.25),
      style: z.record(z.string(), z.union([z.string(), z.boolean()])).optional().describe('Colours per slot (wall_color, trim_color, floor_color, roof_color, wood_color, metal_color) and base_trim/cornice on/off'),
      materials: z.record(z.string(), z.string()).optional().describe('Slot -> material, e.g. {"wall": "harbour_plaster", "trim": "dark_oak", "roof": "slate_tiles", "floor": "worn_planks"}'),
      tile_m: z.number().default(2),
      formats: z.array(z.enum(["glb", "fbx"])).optional(),
      project_dir: projectDir,
    },
  },
  safe(async ({ kit, pieces, width, height, thickness, style, materials, tile_m, formats, project_dir }) => {
    const root = projectRoot(project_dir);
    const modelsRoot = path.join(root, loadConfig(root).assetsDir, "models");
    const sheet = path.join(modelsRoot, `${slug(kit)}_kit_preview.png`);
    const { result } = await runBlender(root, kit, { mode: "kit", params: { out_root: modelsRoot, kit: slug(kit), pieces, width, height, thickness, style, materials, materials_root: materialsRoot(root), tile_m, formats: formats ?? ["glb", "fbx"], preview: sheet }, formats: [], preview: null }, path.join(modelsRoot, slug(kit)));
    const made: string[] = [];
    for (const [pname, f] of Object.entries(result.kit.pieces as Record<string, Record<string, string>>)) {
      registerAsset(root, { absPath: f.glb || f.fbx, type: "model", name: pname, provider: "blender", prompt: `env_kit ${kit}`, params: { kit, width, height, thickness, style, materials }, license: LICENSES.blender, commercial: true, extra: { files: f, kind: "kit_piece", kit: slug(kit), grid_m: width } });
      made.push(pname);
    }
    return textResult({ ok: true, pieces: made, grid_m: width, height_m: height, preview: result.kit.preview, next: `engine_import_assets (types: model), then place pieces with scene_build objects (e.g. ${made[0]} at [0,0,0] and [${width},0,0]; side walls rotation_y 90 at x=±${width / 2}).` }, result.kit.preview ? [result.kit.preview] : []);
  }),
);

server.registerTool(
  "terrain_generate",
  {
    title: "Generate a terrain",
    description: "Environment artist tool: a heightmap terrain model (assets/models/<name>/) centred on the origin: fractal hills and ridges, flattened plateaus where gameplay happens (towns, roads, arenas), and a baked texture that blends material_create materials by slope (flat ground vs rock) and height (snow line, shore). Place it in scene_build as an object with collision true and ground: null. Returns a preview and the height range.",
    inputSchema: {
      name: z.string(),
      size_m: z.number().min(10).max(2000).default(120),
      height_m: z.number().min(0).max(300).default(10),
      resolution: z.number().int().min(32).max(512).default(200).describe("Vertices per side (200 = 79k triangles)"),
      features: z.number().min(1).max(20).default(4).describe("Number of large hills across the terrain"),
      roughness: z.number().min(1).max(3).default(2.3).describe("Spectrum slope: 2.6 = smooth rolling hills, 1.6 = rugged"),
      seed: z.number().int().default(1),
      flatten: z.array(z.object({ center: v3, radius: z.number(), height: z.number().default(0), falloff: z.number().optional() })).optional().describe("Plateaus in scene coordinates (x, _, z)"),
      materials: z.object({ flat: z.string().optional(), slope: z.string().optional(), high: z.string().optional(), low: z.string().optional() }).optional(),
      tile_m: z.number().default(6),
      slope_deg: z.tuple([z.number(), z.number()]).default([30, 45]),
      snow_height: z.number().optional(),
      water_level: z.number().optional(),
      texture_size: z.union([z.literal(1024), z.literal(2048), z.literal(4096)]).default(2048),
      formats: z.array(z.enum(["glb", "fbx", "blend"])).optional(),
      project_dir: projectDir,
    },
  },
  safe(async ({ name, formats, project_dir, ...p }) => {
    const root = projectRoot(project_dir);
    const dir = assetDir(root, "model", slug(name));
    const pv = path.join(dir, `${slug(name)}_preview.png`);
    const { result } = await runBlender(root, name, { mode: "terrain", params: { out_dir: dir, name: slug(name), ...p, materials_root: materialsRoot(root), formats: formats ?? ["glb", "fbx", "blend"], preview: pv }, formats: [], preview: null });
    const t = result.terrain;
    registerAsset(root, { absPath: t.files.glb || t.files.fbx, type: "model", name, provider: "blender", prompt: "terrain_generate", params: p, license: LICENSES.blender, commercial: true, extra: { files: t.files, kind: "terrain", tris: t.tris } });
    return textResult({ ok: true, ...t, next: "engine_import_assets (types: model), then scene_build with ground: null and an object {model: name, position: [0,0,0], collision: true}. Use scene_scatter on the plateaus." }, t.preview ? [t.preview] : []);
  }),
);

server.registerTool(
  "model_optimize",
  {
    title: "Optimise a model (polycount, textures, LODs)",
    description: "Technical artist tool: clean an existing model (merge duplicate vertices, drop loose geometry), decimate it to target_tris or by ratio (meshes with facial shape keys are left intact), shrink textures to max_texture, and optionally write LOD files (<name>_lod1, _lod2...) for engines without automatic LODs (Unity). Godot and Unreal generate LODs on import, so there decimation and texture size are what matter. Budgets: props 300-3k tris, buildings 2-15k, hero characters 15-40k, textures 1024 for props, 2048 for heroes.",
    inputSchema: {
      name: z.string(),
      target_tris: z.number().int().min(50).optional(),
      ratio: z.number().min(0.02).max(1).optional(),
      max_texture: z.union([z.literal(256), z.literal(512), z.literal(1024), z.literal(2048)]).optional(),
      lods: z.array(z.number().min(0.02).max(1)).max(3).optional().describe("e.g. [0.5, 0.2]"),
      formats: formatsSchema,
      project_dir: projectDir,
    },
  },
  safe(async ({ name, target_tris, ratio, max_texture, lods, formats, project_dir }) => {
    const root = projectRoot(project_dir);
    const blend = existingBlend(root, name);
    const { result } = await runBlender(root, name, { mode: "optimize", blend, params: { target_tris, ratio, max_texture, lods, formats: formats ?? ["glb", "fbx", "blend"] }, formats: [], preview: null });
    const o = result.optimize;
    reRegister(root, name, { files: o.files }, "blender", `optimised to ${o.tris_after} tris`, { tris: o.tris_after, lods: o.lods });
    return textResult({ ok: true, ...o, next: "model_preview to check the silhouette survived; engine_import_assets to update the engine." });
  }),
);

server.registerTool(
  "model_animate",
  {
    title: "Add animations to a character",
    description: `Animator tool: add animations to a rigged character (model_human) and re-export.
Presets: ${ANIMS.join(", ")}.
Custom: {name, fps, keys: [{time (s) or frame, pose: {bone: ["dir", [x, y, z]] | ["rot", [ax, ay, az], degrees]}, pelvis_dz}]}. Bones: pelvis, spine1-3, neck, head, clav_l/r, arm_l/r (upper arm), fore_l/r, hand_l/r, thigh_l/r, calf_l/r, foot_l/r. Directions are world vectors written for the character's LEFT side (x mirrored for _r bones): front is -Y, up +Z, the character's left +X. "rot" turns a bone around a world axis: +X bends forward (nod, bow), Z turns (look left/right), Y tilts. Keys start from arms-down rest unless base:false. Loop by repeating the first key at the end.
Names matching idle/walk/run/talk/sit/cross_arms/lean_counter/wipe/stir loop in Godot.`,
    inputSchema: {
      name: z.string(),
      presets: z.array(z.enum(ANIMS)).optional(),
      custom: z.array(z.object({
        name: z.string(),
        fps: z.number().default(30),
        keys: z.array(z.object({ time: z.number().optional(), frame: z.number().int().optional(), pose: z.record(z.string(), z.array(z.any())), pelvis_dz: z.number().optional(), base: z.boolean().optional() })).min(2),
      })).optional(),
      replace: z.boolean().default(true),
      ...common,
    },
  },
  safe(async ({ name, presets, custom, replace, formats, views, project_dir }) => {
    const root = projectRoot(project_dir);
    if (!presets?.length && !custom?.length) throw new Error("Pass presets and/or custom animations.");
    const blend = existingBlend(root, name);
    const { result } = await runBlender(root, name, { mode: "animate", blend, params: { presets, custom, replace }, formats: formats ?? ["glb", "fbx", "blend"], preview: { views: views ?? ["three_quarter", "front"] } });
    reRegister(root, name, result, "mpfb", `animations +${[...(presets || []), ...(custom || []).map((c) => c.name)].join(",")}`, { animations: result.animate.all });
    return textResult({ ok: true, ...result.animate, files: result.files, preview: result.preview, next: "engine_import_assets (types: model); in Godot play them with the AnimationPlayer (NPCs: set idle_animation in the scene spec or call play)." }, result.preview ? [result.preview] : []);
  }),
);

// ------------------------------------------------------------------ Meshy (cloud text/image to 3D)

async function meshyTask(kind: "text-to-3d" | "image-to-3d", body: unknown, version = "v2"): Promise<any> {
  const key = requireKey("meshy");
  const base = `https://api.meshy.ai/openapi/${version}/${kind}`;
  const res = await fetch(base, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Meshy ${kind} HTTP ${res.status}: ${(await res.text()).slice(0, 600)}`);
  const { result: id } = (await res.json()) as { result: string };
  const t0 = Date.now();
  while (Date.now() - t0 < 15 * 60_000) {
    await new Promise((r) => setTimeout(r, 6000));
    const s = await fetch(`${base}/${id}`, { headers: { Authorization: `Bearer ${key}` } });
    const j: any = await s.json();
    if (j.status === "SUCCEEDED") return j;
    if (j.status === "FAILED" || j.status === "CANCELED") throw new Error(`Meshy task ${j.status}: ${JSON.stringify(j.task_error || j).slice(0, 500)}`);
  }
  throw new Error("Meshy task timed out");
}

async function importExternal(root: string, name: string, glbUrl: string, prompt: string, views?: string[]) {
  const tmp = tmpFile(".glb");
  const res = await fetch(glbUrl);
  if (!res.ok) throw new Error(`Download failed HTTP ${res.status}`);
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const { base, result } = await runBlender(root, name, { mode: "import", file: tmp, preview: { views } });
  const main = result.files?.glb;
  registerAsset(root, { absPath: main, type: "model", name, provider: "meshy", prompt, license: LICENSES.meshy, extra: { files: result.files, stats: result.stats } });
  return textResult({ ok: true, files: result.files, stats: result.stats, preview: result.preview, base }, result.preview ? [result.preview] : []);
}

server.registerTool(
  "model_from_text",
  {
    title: "Text to 3D (Meshy cloud)",
    description: "Generate a detailed textured model from a text prompt with Meshy (preview + refine for textures). Takes a few minutes. Needs MESHY_API_KEY. Result is converted to glb/fbx/blend and previewed.",
    inputSchema: {
      name: z.string(),
      prompt: z.string(),
      art_style: z.enum(["realistic", "sculpture"]).default("realistic"),
      texture_prompt: z.string().optional(),
      target_polycount: z.number().int().min(1000).max(300000).optional(),
      refine: z.boolean().default(true).describe("Second pass that adds PBR textures"),
      views: viewsSchema,
      project_dir: projectDir,
    },
  },
  safe(async ({ name, prompt, art_style, texture_prompt, target_polycount, refine, views, project_dir }) => {
    const root = projectRoot(project_dir);
    const preview = await meshyTask("text-to-3d", { mode: "preview", prompt, art_style, should_remesh: true, ...(target_polycount ? { target_polycount } : {}) });
    let task = preview;
    if (refine) task = await meshyTask("text-to-3d", { mode: "refine", preview_task_id: preview.id, enable_pbr: true, ...(texture_prompt ? { texture_prompt } : {}) });
    return importExternal(root, name, task.model_urls.glb, prompt, views);
  }),
);

server.registerTool(
  "model_from_image",
  {
    title: "Image to 3D (Meshy cloud)",
    description: "Turn a concept image (e.g. one made with image_generate) into a textured 3D model with Meshy. Needs MESHY_API_KEY.",
    inputSchema: { name: z.string(), image: z.string().describe("Path to a PNG/JPG"), target_polycount: z.number().int().optional(), views: viewsSchema, project_dir: projectDir },
  },
  safe(async ({ name, image, target_polycount, views, project_dir }) => {
    const root = projectRoot(project_dir);
    const ext = path.extname(image).toLowerCase() === ".jpg" || path.extname(image).toLowerCase() === ".jpeg" ? "jpeg" : "png";
    const dataUri = `data:image/${ext};base64,${fs.readFileSync(image).toString("base64")}`;
    const task = await meshyTask("image-to-3d", { image_url: dataUri, enable_pbr: true, should_remesh: true, ...(target_polycount ? { target_polycount } : {}) }, "v1");
    return importExternal(root, name, task.model_urls.glb, `image: ${path.basename(image)}`, views);
  }),
);

await start(server);

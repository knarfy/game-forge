// Studio tools test: run after test/smoke.mjs on the same project (needs its Godot project, Marta, Hero, music, dialogue).
// Usage: node test/studio.mjs <projectDir> [--from-scene] [--skip-export] [--skip-grammar]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const project = path.resolve(args.find((a) => !a.startsWith("--")));
const dist = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..", "dist", "servers");
const shotsDir = path.join(project, ".gameforge", "studio_test");
fs.mkdirSync(shotsDir, { recursive: true });

const clients = {};
async function client(name) {
  if (clients[name]) return clients[name];
  const c = new Client({ name: "studio-test", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(dist, `${name}.mjs`)], env: { ...process.env, GAMEFORGE_PROJECT: project }, stderr: "inherit" }));
  clients[name] = c;
  return c;
}

let failures = 0;
const fail = (m) => { failures++; console.log("FAIL " + m); };
async function call(server, tool, a = {}, opts = {}) {
  const t0 = Date.now();
  const c = await client(server);
  const r = await c.callTool({ name: tool, arguments: a }, undefined, { timeout: 3_600_000 });
  const text = r.content.filter((x) => x.type === "text").map((x) => x.text).join("\n");
  const imgs = r.content.filter((x) => x.type === "image");
  imgs.forEach((im, i) => fs.writeFileSync(path.join(shotsDir, `${tool}_${Date.now()}_${i}.${im.mimeType.split("/")[1]}`), Buffer.from(im.data, "base64")));
  if (opts.expectError) { console.log(`${r.isError ? "PASS" : "FAIL"} ${server}.${tool} refused as expected`); if (!r.isError) failures++; return text; }
  const ok = !r.isError && !/"ok": false/.test(text) && !/"timedOut": true/.test(text) && !/SCRIPT ERROR/.test(text) && !(opts.allowErrors ? false : /"errors": \[\s*"/.test(text));
  if (!ok && !opts.soft) failures++;
  console.log(`${ok ? "PASS" : opts.soft ? "WARN" : "FAIL"} ${server}.${tool} (${((Date.now() - t0) / 1000).toFixed(1)}s)${imgs.length ? ` [${imgs.length} image]` : ""}`);
  if (!ok || process.env.VERBOSE) console.log(text.slice(0, 4000));
  return text.replace(/\\"/g, '"');
}

console.log(`Project: ${project}`);

// --- materials, kit, terrain, animation, optimisation
if (!flag("--from-scene")) {
await call("model3d", "material_create", { name: "harbour_plaster", kind: "plaster", colors: { base: "#d8c9ab", dark: "#b3a283" }, size: 1024 });
await call("model3d", "material_create", { name: "worn_planks", kind: "planks", size: 1024, wear: 0.4 });
await call("model3d", "material_create", { name: "clay_tiles", kind: "roof_tiles", size: 1024 });
await call("model3d", "material_create", { name: "cobbles", kind: "cobblestone", size: 1024 });
await call("model3d", "material_create", { name: "meadow", kind: "grass", size: 1024 });
await call("model3d", "material_create", { name: "granite", kind: "rock", size: 1024 });
await call("model3d", "env_kit", { kit: "harbour", pieces: ["wall", "wall_window", "wall_door", "corner", "floor", "roof", "column"], materials: { wall: "harbour_plaster", trim: "worn_planks", roof: "clay_tiles", floor: "cobbles", wood: "worn_planks" } });
await call("model3d", "material_apply", { name: "barrel", mapping: { "*": "worn_planks" }, tile_m: 1, views: ["three_quarter"] });
await call("model3d", "terrain_generate", { name: "hills", size_m: 140, height_m: 12, flatten: [{ center: [0, 0, 0], radius: 22, height: 0 }], materials: { flat: "meadow", slope: "granite" }, texture_size: 2048 });
// Marta again with facial shapes, then extra animations
await call("model3d", "model_human", { name: "Marta", sex: 0, age: 46, weight: 0.6, height_m: 1.66, ethnicity: { caucasian: 0.85, asian: 0.1, african: 0.05 }, hair: "bob02", hair_color: "#3b2416", clothes: ["female_casualsuit01", "shoes02"], clothes_colors: { female_casualsuit01: "#5d7f5a" }, views: ["front"] });
const anim = await call("model3d", "model_animate", { name: "Marta", presets: ["lean_counter", "wipe", "nod"], views: ["three_quarter"] });
if (!/lean_counter/.test(anim)) fail("model_animate did not add lean_counter");
const opt = await call("model3d", "model_optimize", { name: "general_store", ratio: 0.6, formats: ["glb", "fbx", "blend"] });
if (!/tris_after/.test(opt)) fail("model_optimize gave no report");
await call("engine", "engine_import_assets", {});
}

// --- level: kit house + terrain, Marta leaning on her counter
const kitHouse = [
  { model: "harbour_wall_door", position: [0, 0, -4] }, { model: "harbour_wall_window", position: [-4, 0, -4] }, { model: "harbour_wall", position: [4, 0, -4] },
  { model: "harbour_wall", position: [-6, 0, -6], rotation_y: 90 }, { model: "harbour_wall", position: [6, 0, -6], rotation_y: 90 },
  { model: "harbour_corner", position: [-6, 0, -4] }, { model: "harbour_corner", position: [6, 0, -4] },
];
const level = {
  name: "harbour", ground: null, music: "shop_theme", language: "es",
  player: { model: "hero", position: [0, 0.2, 8] },
  objects: [{ model: "hills", position: [0, 0, 0] }, ...kitHouse, { model: "barrel", position: [2.5, 0, -2.6], collision: "box" }],
  npcs: [{ model: "marta", position: [0, 0, -1.5], dialogue: "shopkeeper_intro", display_name: "Marta", idle_animation: "lean_counter" }],
  ambience: [{ sound: "amb_forest", volume_db: -14 }, { sound: "amb_fire", position: [3, 0.5, -2.5], volume_db: -6 }],
  main: true,
};
await call("engine", "scene_build", level);
const lit = await call("engine", "scene_lighting", { scene: "harbour", lighting: { preset: "golden_hour" }, lights: [{ name: "Lantern", position: [1.5, 2.4, -2.2], color: "#ffb46b", energy: 2.5, range: 6, shadows: true, flicker: 0.15 }] });
if (!/golden|agx/.test(lit)) fail("scene_lighting did not store the preset");
await call("engine", "scene_scatter", { scene: "harbour", group: "barrels", models: ["barrel"], count: 12, center: [0, 0, 6], size: [24, 10], min_spacing: 2, avoid: [{ center: [0, 0, 8], radius: 3 }] });
await call("engine", "vfx_create", { scene: "harbour", effects: [{ name: "ChimneySmoke", preset: "smoke", position: [4, 3.2, -6] }, { name: "Fireflies", preset: "fireflies", position: [0, 0, 6] }, { name: "Brazier", preset: "fire", position: [3, 0.4, -2.5], intensity: 0.6 }] });
const cs = await call("engine", "cutscene_build", { scene: "harbour", cutscene: {
  id: "arrival", trigger: "start", shots: [
    { from: { position: [-14, 9, 16], look_at: [0, 1, -3] }, to: { position: [-6, 4, 10], look_at: [0, 1.4, -2] }, duration: 3, caption: { en: "The harbour, an hour before the last ferry.", es: "El puerto, una hora antes del último transbordador." }, fade_in: 0.8 },
    { from: { position: [1.2, 1.6, 0.6], look_at: [0, 1.55, -1.5] }, duration: 2, fov: 35, caption: { en: "Marta keeps the shop open late.", es: "Marta cierra tarde la tienda." }, fade_out: 0.5 },
  ] } });
if (!/playing=true/.test(cs)) fail("cutscene did not play");

// --- UI: menu, settings, pause, HUD
const ui = await call("engine", "ui_build", {
  font: "Cormorant Garamond", font_size: 24,
  colors: { text: "#efe6d2", title: "#f4d58d", accent: "#e0a84f", panel: "#16141add", button: "#2a2630" },
  start_scene: "res://scenes/harbour.tscn",
  screens: {
    main_menu: { title: { en: "Last Light Harbour", es: "Puerto de la Última Luz" }, subtitle: { en: "A shopkeeper's evening", es: "La tarde de una tendera" }, buttons: [
      { label: { en: "New game", es: "Nueva partida" }, action: "start" }, { label: { en: "Continue", es: "Continuar" }, action: "continue" },
      { label: { en: "Settings", es: "Ajustes" }, action: "screen:settings" }, { label: { en: "Quit", es: "Salir" }, action: "quit" }] },
    settings: { title: { en: "Settings", es: "Ajustes" }, settings: true, buttons: [{ label: { en: "Back", es: "Volver" }, action: "back" }] },
    pause: { title: { en: "Paused", es: "Pausa" }, buttons: [{ label: { en: "Resume", es: "Continuar" }, action: "resume" }, { label: { en: "Save", es: "Guardar" }, action: "save" }, { label: { en: "Main menu", es: "Menú principal" }, action: "main_menu" }] },
  },
  hud: [{ text: { en: "Coins: {gold}", es: "Monedas: {gold}" }, corner: "top_right" }],
});
if (!/main_menu\.tscn/.test(ui)) fail("ui_build did not set the main menu");
await call("engine", "ui_build", { screens: { main_menu: { title: { en: "Only English" } } } }, { expectError: true });

// --- play: menu -> start -> lip sync -> pause; profile
const pt = await call("engine", "engine_playtest", { scene: "res://ui/main_menu.tscn", steps: [
  { wait: 30 }, { screenshot: "menu" }, { probe: "current_scene.name" },
  { tap: "Enter", after: 90 }, { probe: "current_scene.name" }, { wait: 420 }, { screenshot: "after_cutscene" },
  { set: { gold: 25 } }, { walk_to: "Marta" }, { tap: "E", after: 50 },
  { probe: 'dialogue_box().is_voice_playing()' }, { probe: 'node("Marta").find_child("Face", true, false) != null' },
  { probe: 'node("Marta").find_child("Face", true, false)._mouth' }, { screenshot: "talking" },
  { tap: "Escape", after: 20 }, { probe: "paused" }, { screenshot: "pause" }, { tap: "Escape", after: 20 }, { probe: "paused" },
] }, { allowErrors: false });
for (const e of [/current_scene\.name => Harbour/, /Face", true, false\) != null => true/, /paused => true/]) if (!e.test(pt)) fail(`playtest expected ${e}`);
const mouth = /_mouth => ([\d.]+)/.exec(pt);
console.log(`  lip sync mouth value while talking: ${mouth ? mouth[1] : "n/a"}`);
const prof = await call("engine", "engine_profile", { scene: "res://scenes/harbour.tscn", frames: 240, walk: ["Marta"] });
if (!/avg_ms/.test(prof)) fail("engine_profile returned no samples");
else console.log("  " + (/"samples": \[[\s\S]*?\]/.exec(prof) || [""])[0].replace(/\s+/g, " ").slice(0, 400));

// --- localisation QA
if (!flag("--skip-grammar")) {
  const tc = await call("dialogue", "text_check", { texts: [{ text: "Bebe de este agua antes de irte.", lang: "es", where: "probe" }, { text: "Are you sure?", lang: "en", where: "probe2" }, { text: "Estas seguro?", lang: "es", source: "Are you sure?", where: "probe3" }] }, { soft: true });
  if (!/este agua|lt:/.test(tc)) fail("text_check missed 'este agua'");
  if (!/es-inverted-question/.test(tc)) fail("text_check missed the missing ¿");
}

// --- build
if (!flag("--skip-export")) {
  const ex = await call("engine", "engine_export", { platform: "windows" });
  if (!/\.exe/.test(ex)) fail("engine_export produced no exe");
}

const aud = await call("engine", "quality_audit");
if (!/"passed": true/.test(aud)) fail("quality_audit errors");

for (const c of Object.values(clients)) await c.close();
console.log(`Screenshots in ${shotsDir}`);
console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

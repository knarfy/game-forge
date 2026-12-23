// End-to-end smoke test: spawns every MCP server and drives a full "shopkeeper" scenario.
// Usage: node test/smoke.mjs [projectDir] [--engine godot|unity|unreal] [--skip-3d] [--skip-voice] [--gpu]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const project = path.resolve(args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--engine"))) || path.join(os.tmpdir(), "gameforge-smoke"));
const engine = opt("--engine", "godot");
const dist = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..", "dist", "servers");

fs.mkdirSync(project, { recursive: true });
const clients = {};
async function client(name) {
  if (clients[name]) return clients[name];
  const c = new Client({ name: "smoke", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(dist, `${name}.mjs`)], env: { ...process.env, GAMEFORGE_PROJECT: project }, stderr: "inherit" }));
  clients[name] = c;
  return c;
}

let failures = 0;
async function call(server, tool, a = {}, opts = {}) {
  const t0 = Date.now();
  const c = await client(server);
  const r = await c.callTool({ name: tool, arguments: a }, undefined, { timeout: 3_600_000 });
  const text = r.content.filter((x) => x.type === "text").map((x) => x.text).join("\n");
  const imgs = r.content.filter((x) => x.type === "image").length;
  const ok = !r.isError && !/"ok": false/.test(text) && !/"timedOut": true/.test(text) && !/SCRIPT ERROR/.test(text);
  if (opts.expectError) { console.log(`${r.isError ? "PASS" : "FAIL"} ${server}.${tool} refused as expected`); if (!r.isError) failures++; return text; }
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${server}.${tool} (${((Date.now() - t0) / 1000).toFixed(1)}s)${imgs ? ` [${imgs} image]` : ""}`);
  if (!ok || process.env.VERBOSE) console.log(text.slice(0, 3000));
  return text;
}

const shop = {
  id: "shopkeeper_intro",
  title: "Marta's General Store",
  languages: ["en", "es"],
  characters: {
    shopkeeper: { name: { en: "Marta", es: "Marta" }, description: "Warm, chatty shopkeeper in her fifties" },
    player: { name: { en: "You", es: "Tú" } },
  },
  start: "greet",
  nodes: [
    { id: "greet", speaker: "shopkeeper", emotion: "happy", set: "visits += 1", text: { en: "Well hello there, traveler! Welcome to Marta's General Store.", es: "¡Hola, forastero! Bienvenido a la tienda de Marta." }, next: "offer" },
    { id: "offer", speaker: "shopkeeper", text: { en: "What can I do for you today?", es: "¿Qué te puedo ofrecer hoy?" }, choices: [
      { text: { en: "Show me what you've got.", es: "Enséñame lo que tienes." }, next: "browse", event: "open_shop" },
      { text: { en: "Any news around town?", es: "¿Alguna novedad en el pueblo?" }, next: "rumor" },
      { text: { en: "Just looking, thanks.", es: "Solo estoy mirando, gracias." }, next: "bye" },
    ] },
    { id: "browse", speaker: "shopkeeper", emotion: "excited", text: { en: "Fresh potions, sturdy rope, and the finest cheese this side of the river!", es: "¡Pociones recién hechas, cuerda resistente y el mejor queso a este lado del río!" }, choices: [
      { text: { en: "I'll take the rope (10 gold).", es: "Me llevo la cuerda (10 monedas)." }, next: "bought", condition: "gold >= 10 and not has_rope", set: "gold -= 10; has_rope = true", event: "buy_rope" },
      { text: { en: "I can't afford anything...", es: "No me llega para nada..." }, next: "poor", condition: "gold < 10" },
      { text: { en: "Maybe later.", es: "Quizá luego." }, next: "bye" },
    ] },
    { id: "bought", speaker: "shopkeeper", emotion: "happy", text: { en: "Here you go! Strong enough to hold a horse.", es: "¡Aquí tienes! Aguanta hasta un caballo." }, next: "bye" },
    { id: "poor", speaker: "shopkeeper", emotion: "sad", text: { en: "Come back when your purse is heavier, dear.", es: "Vuelve cuando tengas la bolsa más llena, cielo." }, next: "bye" },
    { id: "rumor", speaker: "shopkeeper", emotion: "whisper", text: { en: "They say strange lights were seen near the old mill last night...", es: "Dicen que anoche se vieron luces extrañas cerca del viejo molino..." }, next: "bye" },
    { id: "bye", speaker: "shopkeeper", text: { en: "Come back any time, dear!", es: "¡Vuelve cuando quieras, cielo!" }, end: true },
  ],
};

const shopTheme = {
  title: "Marta's Store", bpm: 96, key: "F", mode: "major", loop: true, reverb: 0.3, swing: 0.25,
  parts: { melody: "flute", chords: "pluck", bass: "acoustic_bass", arp: "marimba", drums: "bossa" },
  sections: [
    { name: "A", bars: 8, chords: ["I", "vi", "ii", "V7"], intensity: 0.5 },
    { name: "B", bars: 8, chords: ["IV", "iii", "ii", "V"], intensity: 0.7 },
  ],
  arrangement: ["A", "B", "A"],
};

console.log(`Project: ${project} (engine ${engine})`);
await call("engine", "project_init", { name: "Smoke Town", engine, languages: ["en", "es"] });
await call("engine", "engine_status");
await call("engine", "engine_create_project");

await call("audio", "music_compose", { name: "shop_theme", composition: shopTheme, stems: true });
await call("audio", "music_compose", { name: "battle", composition: { title: "Battle", bpm: 150, key: "D", mode: "harmonic_minor", parts: { melody: "brass", chords: "strings", bass: "synth_bass", arp: "saw", drums: "epic" }, sections: [{ name: "A", bars: 8, chords: ["i", "VI", "iv", "V"], intensity: 0.9 }], loop: true } });
await call("audio", "sfx_generate", { name: "coin", preset: "coin", variations: 3 });
await call("audio", "audio_analyze", { name: "shop_theme" });
await call("audio", "sfx_generate", { name: "door_bell", preset: "ui_confirm", params: { wave: "sine", freq: 1320, echo: 0.4 } });

// free audio engines (each step runs only if that engine is installed: audio_setup reports it)
const setup = JSON.parse(await call("audio", "audio_setup"));
const has = (id) => setup.engines.find((e) => e.id === id)?.installed;
await call("audio", "music_compose", { name: "shop_theme_synth", composition: { ...shopTheme, parts: { ...shopTheme.parts, melody: "recorder", chords: "lute" } }, renderer: "synth" });
if (has("soundfont")) {
  const r = await call("audio", "music_compose", { name: "shop_theme_sampled", composition: { ...shopTheme, parts: { ...shopTheme.parts, melody: "recorder", chords: "lute" } }, stems: true });
  if (!/"renderer": "soundfont/.test(r)) { failures++; console.log("FAIL expected the SoundFont renderer"); }
}
for (const kind of ["rain", "forest", "fire"]) await call("audio", "ambience_generate", { name: `amb_${kind}`, kind, seconds: 12 });
const amb = await call("audio", "audio_analyze", { name: "amb_rain", type: "sfx", image: false });
if (!/"clipping": false/.test(amb)) { failures++; console.log("FAIL ambience clipping"); }
if (has("acestep") && flag("--gpu")) {
  const g = await call("audio", "music_generate", { name: "village_ai", provider: "acestep", prompt: "peaceful medieval village, acoustic guitar and flute, instrumental, video game", seconds: 20, bpm: 90, loop: true, seed: 3 });
  if (!/"bars": \d+/.test(g)) { failures++; console.log("FAIL acestep loop bars"); }
}
if (has("kokoro") && !flag("--skip-voice")) {
  const a = await call("audio", "voice_audition", { character: "shopkeeper", language: "es", text: "¡Hola, forastero! Bienvenido a mi tienda.", candidates: [{ provider: "kokoro", voice: "ef_dora" }, { provider: "kokoro", voice: "ef_dora", pitch: -2 }] });
  const acc = [...a.matchAll(/"accuracy": ([\d.]+)/g)].map((m) => +m[1]);
  const secs = [...a.matchAll(/"seconds": ([\d.]+)/g)].map((m) => +m[1]);
  if (acc.length !== 2 || acc.some((x) => x < 0.8)) { failures++; console.log("FAIL audition accuracy", acc); }
  if (secs.length === 2 && Math.abs(secs[0] - secs[1]) > 0.5) { failures++; console.log("FAIL pitch shift changed duration", secs); }
}

if (!flag("--skip-voice")) {
  await call("audio", "voice_list", { provider: "sapi" });
  await call("audio", "cast_set_voice", { character: "shopkeeper", language: "en", provider: "sapi", voice: "Microsoft Zira Desktop", pitch: -1 });
  await call("audio", "cast_set_voice", { character: "shopkeeper", language: "es", provider: "sapi", voice: "Microsoft Helena Desktop", pitch: -1 });
  await call("audio", "voice_speak", { name: "test_line", text: "Testing, one two three.", language: "en", character: "shopkeeper" });
}

await call("dialogue", "dialogue_save", { dialogue: shop });
if (!flag("--skip-voice")) await call("dialogue", "dialogue_voice", { id: "shopkeeper_intro" });
await call("dialogue", "dialogue_list");
const credits = await call("audio", "credits_generate");
if (!fs.existsSync(path.join(project, "CREDITS.md"))) { failures++; console.log("FAIL CREDITS.md missing"); }
if (/"not_cleared_for_commercial": \[\s*\{/.test(credits)) console.log("note: some assets are not cleared for commercial use (expected only for prototype providers)");

if (!flag("--skip-3d")) {
  const ms = await call("model3d", "model_setup");
  if (!/"id": "humans"[\s\S]*?"installed": true/.test(ms)) { failures++; console.log('FAIL the "humans" engine is not installed (model_setup {"install":"humans"})'); }
  await call("model3d", "model_human", { name: "Marta", sex: 0, age: 46, weight: 0.6, height_m: 1.66, ethnicity: { caucasian: 0.85, asian: 0.1, african: 0.05 }, hair: "bob02", hair_color: "#3b2416", clothes: ["female_casualsuit01", "shoes02"], clothes_colors: { female_casualsuit01: "#5d7f5a" }, views: ["three_quarter", "front"] });
  await call("model3d", "model_human", { name: "Hero", sex: 1, age: 29, muscle: 0.6, height_m: 1.8, ethnicity: { african: 0.7, caucasian: 0.3 }, hair: "short02", hair_color: "#1d1410", clothes: ["male_worksuit01", "shoes01"], clothes_colors: { male_worksuit01: "#6b4f35" }, rig: "mixamo", views: ["three_quarter"] });
  await call("model3d", "model_building", { name: "General Store", style: "shop", sign_text: "MARTA'S", accent_color: "#b23a48", views: ["three_quarter"] });
  await call("model3d", "model_vehicle", { name: "Delivery Van", kind: "van", body_color: "#2f6690", views: ["three_quarter"] });
  await call("model3d", "model_prop", { name: "Barrel", kind: "barrel", views: ["three_quarter"] });
  await call("model3d", "model_script", { name: "Market Stall", views: ["three_quarter"], script: `
wood = mat("stall_wood", "#8a5a33")
cloth = mat("stall_cloth", "#d1495b")
box("counter", (2.4, 0.9, 1.0), (0, 0, 0.5), wood, bevel=0.02)
for x in (-1.1, 1.1):
    for y in (-0.4, 0.4):
        box("post", (0.1, 0.1, 2.4), (x, y, 1.2), wood)
wedge("roof", 2.8, 1.4, 0.5, (0, 0, 2.4), cloth, overhang=0.15)
for i in range(5):
    sphere("apple", 0.08, (-0.8 + i * 0.4, -0.2, 1.08), mat("apple", "#c0392b"))
` });
  await call("model3d", "model_script", { name: "Market Stall", base: "Market Stall", views: ["three_quarter"], script: `box("sign", (1.2, 0.05, 0.3), (0, -0.75, 2.2), mat("sign", "#f2ead3"))` });
}

await call("dialogue", "dialogue_export", {});
await call("engine", "engine_import_assets", {});
await call("engine", "assets_list", { type: "model" });

const village = {
  name: "village", environment: { sky: "day" }, ground: { size: 80, color: "#7a9a52" }, music: "shop_theme", language: "es",
  player: { model: "hero", position: [0, 0, 9], camera: "third_person" },
  objects: [
    { model: "general_store", position: [0, 0, -7] }, { model: "delivery_van", position: [7, 0, -2], rotation_y: -20 },
    { model: "market_stall", position: [-7, 0, -3], rotation_y: 25 }, { model: "barrel", position: [3.2, 0, -3.5] },
    { primitive: "box", name: "Fence", position: [-12, 0, 4], size: [0.2, 1, 10], color: "#8b5a2b" },
  ],
  npcs: [{ model: "marta", position: [0, 0, -2.5], dialogue: "shopkeeper_intro", display_name: "Marta" }],
  hud_hint: "WASD mover · E hablar",
};
if (!flag("--skip-3d")) {
  // a player without a model must be refused (no capsule stand-ins)
  const refused = await call("engine", "scene_build", { ...village, name: "greybox", player: { position: [0, 0, 9] } }, { expectError: true });
  if (!/needs a character model/.test(refused)) { failures++; console.log("FAIL scene_build accepted a player without a model"); }
  await call("engine", "scene_build", village);
}
// quality gate: must catch an emoji, then pass once it is gone
fs.mkdirSync(path.join(project, "docs"), { recursive: true });
fs.writeFileSync(path.join(project, "docs", "zz_audit_probe.md"), "# Probe\n\nThe shop opens at dawn \u{1F680} in a world where everything is fine.\n");
const auditBad = await call("engine", "quality_audit");
if (!/"rule": "no-emoji"/.test(auditBad) || !/cliche-phrase/.test(auditBad)) { failures++; console.log("FAIL quality_audit missed the emoji or the cliche"); }
fs.rmSync(path.join(project, "docs", "zz_audit_probe.md"));
const audit = await call("engine", "quality_audit");
if (!/"passed": true/.test(audit)) { failures++; console.log("FAIL quality_audit reports errors on the smoke project"); }
await call("engine", "studio_status");

if (engine === "godot") {
  await call("engine", "engine_check");
  const out = await call("engine", "engine_run_godot", { code: `extends SceneTree
func _initialize():
	for lang in ["en", "es"]:
		var d := GFDialogue.load_dialogue("shopkeeper_intro")
		d.language = lang
		d.start()
		print("[", lang, "] ", d.speaker_name(), ": ", d.text(), " | voice=", d.voice() != null)
		d.advance()
		print("[", lang, "] ", d.text())
		for c in d.get_choices():
			print("   ", c.index + 1, ") ", c.text)
		d.choose(1)
		print("[", lang, "] (", d.emotion(), ") ", d.text())
		d.advance()
		print("[", lang, "] ", d.text(), " end=", d.current.get("end", false))
		d.advance()
		print("[", lang, "] finished=", d.is_finished())
	var box = load("res://addons/gameforge/gf_dialogue_box.gd").new()
	root.add_child(box)
	box.language = "es"
	box.play("shopkeeper_intro")
	print("dialogue box ok=", box.dlg != null)
	var m = load("res://assets/music/shop_theme.ogg")
	print("music loop=", m.loop if m else "missing")
	var scene = load("res://assets/models/marta/marta.glb")
	print("marta.glb loaded=", scene != null)
	var ap: AnimationPlayer = scene.instantiate().find_child("AnimationPlayer", true, false)
	print("walk loops=", ap.get_animation("walk").loop_mode == Animation.LOOP_LINEAR)
	GFDialogue.state["gold"] = 25
	var s := GFDialogue.load_dialogue("shopkeeper_intro")
	s.start(); s.advance(); s.choose(0)
	print("rope offered=", s.get_choices()[0].index == 0)
	s.choose(0)
	print("gold after=", GFDialogue.state["gold"], " has_rope=", GFDialogue.state["has_rope"])
	quit()
` });
  console.log(out);
  for (const expect of ["walk loops=true", "rope offered=true", "gold after=15", "music loop=true"]) {
    if (!out.includes(expect)) { failures++; console.log(`FAIL expected "${expect}" in Godot output`); }
  }
  if (!flag("--skip-3d")) {
    const pt = await call("engine", "engine_playtest", { steps: [
      { set: { gold: 25 } }, { walk_to: "Marta" }, { probe: 'node("Marta").is_player_near()' },
      { tap: "E", after: 60 }, { probe: "dialogue_text()" }, { screenshot: "talk" },
      { tap: "E", after: 5 }, { tap: "E", after: 60 }, { tap: "E", after: 5 }, { choose: 1, after: 60 }, { tap: "E", after: 5 },
      { choose: 1, after: 30 }, { probe: "dialogue_box().dlg.variables" },
    ] });
    for (const expect of [/is_player_near\(\) => true/, /Hola, forastero/, /has_rope\W+true/]) {
      if (!expect.test(pt)) { failures++; console.log(`FAIL playtest expected ${expect}`); }
    }
  }
}

for (const c of Object.values(clients)) await c.close();
console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASSED");
process.exit(failures ? 1 : 0);

import fs from "node:fs";
import path from "node:path";
import { loadConfig, readManifest } from "./project.js";
import { checkBrief, loadBrief, briefSummary } from "./brief.js";

/** Objective quality gate for a Game Forge project: catches the tell-tale signs of careless AI output
 *  (emojis, primitive stand-in characters, placeholder text, cliché names/phrases, missing translations,
 *  broken asset references) so the studio agents can fix them before anything is called finished. */

export interface Finding {
  severity: "error" | "warning";
  rule: string;
  file?: string;
  line?: number;
  detail: string;
}

// Extended_Pictographic also covers the legal marks (c) (R) TM, which belong in credits and metadata: excluded
const EMOJI = /(?![\u00A9\u00AE\u2122])[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{20E3}]/u;
// Arrows/box drawing/dingbat-like symbols used as decoration in UI text
const DECOR = /[\u2600-\u27BF\u2B50\u2B55\u2B1B\u2B1C\u2705\u274C\u2714\u2716\u2728]/u;

/** Names that language models reach for by default. Fine in a real setting with a reason; flagged so it is a choice, not a reflex. */
export const CLICHE_NAMES = [
  "Elara", "Kael", "Kaelen", "Lyra", "Aria", "Seraphina", "Zephyr", "Eldoria", "Aetheria", "Nyx", "Thorne", "Vex", "Malakar",
  "Shadowfang", "Elowen", "Aurelia", "Caelum", "Lysander", "Isolde", "Valerius", "Aldric", "Ravenna", "Sylas", "Orion",
  "Eldrin", "Thalia", "Kaida", "Zara", "Evelyn Hart", "Aiden", "Elias Thorne", "Ember", "Rowan", "Sable", "Lumina",
  "Aetherfall", "Eldergrove", "Starfall", "Nexus Prime", "Neo-Tokyo", "Silverwind", "Shadowmere",
];

export const CLICHE_PHRASES = [
  "in a world where", "ancient evil", "chosen one", "tapestry", "embark on", "delve", "testament to", "whispers of",
  "unlock your potential", "the fate of the world", "journey of a lifetime", "realm of", "unleash your", "a dance of",
  "beacon of hope", "shrouded in mystery", "symphony of", "vibrant world", "rich tapestry", "immersive experience",
  "en un mundo donde", "el elegido", "la elegida", "un tapiz", "adentrarse en", "embárcate", "embarcate", "un mal ancestral",
  "el destino del mundo", "sumérgete", "desata tu", "testimonio de", "susurros de", "experiencia inmersiva",
];

// Case-sensitive markers (Spanish "todo" means "everything") + case-insensitive filler phrases
const PLACEHOLDER_CS = /\b(TODO|TBD|FIXME|XXX)\b/;
const PLACEHOLDER_CI = /(lorem ipsum|placeholder|sample text|texto de ejemplo|texto de relleno|insert .{1,20} here)/i;
const CHARACTER_WORD = /(player|npc|character|person|villager|enemy|hero|guard|merchant|shopkeeper|personaje|jugador|enemigo|aldeano|tendero|guardia)/i;

function walk(dir: string, exts: string[], out: string[] = [], depth = 0): string[] {
  if (!fs.existsSync(dir) || depth > 8) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "Library" || e.name === "Temp" || e.name === "Intermediate" || e.name === "Saved" || e.name === "addons") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out, depth + 1);
    else if (exts.includes(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");

function scanLines(root: string, file: string, findings: Finding[], opts: { playerFacing: boolean; prose: boolean }) {
  let txt: string;
  try { txt = fs.readFileSync(file, "utf8"); } catch { return; }
  if (txt.length > 2_000_000) return;
  const lines = txt.split(/\r?\n/);
  const nameRe = new RegExp(`\\b(${CLICHE_NAMES.map((n) => n.replace(/[-]/g, "\\-")).join("|")})\\b`);
  lines.forEach((ln, i) => {
    const m = ln.match(EMOJI) || (opts.playerFacing ? ln.match(DECOR) : null);
    if (m) findings.push({ severity: "error", rule: "no-emoji", file: rel(root, file), line: i + 1, detail: `"${m[0]}" in: ${ln.trim().slice(0, 100)}` });
    // lines that forbid clichés ("never: chosen one", "no \"Elara\"", "evitar ...") are rules, not usage
    const forbidding = /\b(no|not|never|avoid|banned|ban|forbidden|don't|do not|nunca|evitar|evita|prohibid[oa]s?|sin|jam[aá]s)\b/i.test(ln) || /QUALITY_BAR/i.test(file);
    if ((opts.playerFacing || opts.prose) && !forbidding) {
      const low = ln.toLowerCase().replace(/["“”'‘’«»`][^"“”'‘’«»`]{1,60}["“”'‘’«»`]/g, " ");
      for (const ph of CLICHE_PHRASES) if (low.includes(ph)) findings.push({ severity: "warning", rule: "cliche-phrase", file: rel(root, file), line: i + 1, detail: `"${ph}" — rewrite it in the game's own voice` });
      const nm = low === ln.toLowerCase() ? ln.match(nameRe) : ln.replace(/["“”'‘’«»`][^"“”'‘’«»`]{1,60}["“”'‘’«»`]/g, " ").match(nameRe);
      if (nm) findings.push({ severity: "warning", rule: "cliche-name", file: rel(root, file), line: i + 1, detail: `"${nm[1]}" is a default AI name; derive names from the setting's culture and history` });
    }
    if (opts.playerFacing && !/placeholder_text|PlaceholderModel/.test(ln) && (PLACEHOLDER_CS.test(ln) || PLACEHOLDER_CI.test(ln))) findings.push({ severity: "error", rule: "placeholder-text", file: rel(root, file), line: i + 1, detail: ln.trim().slice(0, 100) });
  });
}

export function auditProject(root: string): { findings: Finding[]; summary: Record<string, number>; checked: Record<string, number> } {
  const cfg = loadConfig(root);
  const findings: Finding[] = [];
  const assets = path.join(root, cfg.assetsDir);
  const edir = path.join(root, cfg.engineProjectDir);
  const checked: Record<string, number> = {};

  // 1. documents (prose): emojis + clichés
  const docs = [...walk(path.join(root, "docs"), [".md", ".txt"]), ...["README.md", "CREDITS.md"].map((f) => path.join(root, f)).filter((f) => fs.existsSync(f))];
  docs.forEach((f) => scanLines(root, f, findings, { playerFacing: false, prose: true }));
  checked.documents = docs.length;

  // 2. dialogue: player-facing text, translations
  const dlgDir = path.join(assets, "dialogue");
  const dlgs = walk(dlgDir, [".json"]).filter((f) => !f.endsWith(".meta.json"));
  for (const f of dlgs) {
    scanLines(root, f, findings, { playerFacing: true, prose: false });
    try {
      const d = JSON.parse(fs.readFileSync(f, "utf8"));
      const langs: string[] = d.languages?.length ? d.languages : cfg.languages;
      for (const n of d.nodes || []) {
        for (const l of langs) if (!n.text?.[l]?.trim()) findings.push({ severity: "error", rule: "missing-translation", file: rel(root, f), detail: `node "${n.id}" has no ${l} text` });
        for (const c of n.choices || []) for (const l of langs) if (!c.text?.[l]?.trim()) findings.push({ severity: "error", rule: "missing-translation", file: rel(root, f), detail: `choice in "${n.id}" has no ${l} text` });
        const words = (n.text?.[langs[0]] || "").split(/\s+/).length;
        if (words > 45) findings.push({ severity: "warning", rule: "wall-of-text", file: rel(root, f), detail: `node "${n.id}" has ${words} words; split it (players skim long bubbles)` });
      }
    } catch (e) {
      findings.push({ severity: "error", rule: "invalid-json", file: rel(root, f), detail: (e as Error).message });
    }
  }
  checked.dialogues = dlgs.length;

  // 3. engine project: scripts and scenes (UI strings, emojis, placeholders, primitive characters)
  // when the game is the root folder (adopted projects), Game Forge's own docs, assets and builds are not game code
  const notGame = [path.join(root, "docs"), assets, path.join(root, "build"), path.join(root, ".claude")].map((d) => path.resolve(d) + path.sep);
  const code = walk(edir, [".gd", ".cs", ".py", ".cpp", ".h", ".tscn", ".tres", ".json", ".cfg", ".uxml", ".ini"])
    .filter((f) => !f.endsWith(".manual_backup.tscn") && !notGame.some((d) => path.resolve(f).startsWith(d)) && path.basename(f) !== "gameforge.config.json");
  for (const f of code) {
    const isScene = /\.(tscn|json|uxml)$/i.test(f);
    scanLines(root, f, findings, { playerFacing: isScene, prose: false });
    if (f.endsWith(".tscn")) {
      const t = fs.readFileSync(f, "utf8");
      if (/PlaceholderModel/.test(t)) findings.push({ severity: "error", rule: "primitive-character", file: rel(root, f), detail: "player uses the capsule placeholder body; give it a model_human character" });
    }
  }
  checked.engine_files = code.length;

  // 3b. Godot: scripts nothing uses (written but never wired into a scene, autoload or other script)
  if (cfg.engine === "godot") {
    const own = code.filter((f) => f.endsWith(".gd") && !/[\\/]addons[\\/]/.test(f));
    const refFiles = [...code.filter((f) => /\.(tscn|tres|gd)$/.test(f)), path.join(edir, "project.godot")].filter((f) => fs.existsSync(f));
    const texts = new Map(refFiles.map((f) => [f, fs.readFileSync(f, "utf8")]));
    for (const f of own) {
      const res = "res://" + path.relative(edir, f).split(path.sep).join("/");
      if (/^extends\s+(SceneTree|MainLoop|EditorScript)\b/m.test(texts.get(f) || "")) continue; // run with --script / from the editor, not from scenes
      const cls = /^class_name\s+(\w+)/m.exec(texts.get(f) || "")?.[1];
      const used = [...texts].some(([g, t]) => g !== f && (t.includes(res) || (cls ? new RegExp(`\\b${cls}\\b`).test(t) : false)));
      if (!used) findings.push({ severity: "warning", rule: "orphan-script", file: rel(root, f), detail: `no scene, autoload or script uses ${res}: it never runs. Attach it to a node, register it as an autoload, or delete it` });
    }
  }

  // 3c. adopted games (not built by scene_build): blockout geometry, floating labels, localization
  if (cfg.adopted) {
    const texts = code.filter((f) => /\.(tscn|gd|cs|unity|prefab)$/.test(f)).map((f) => [f, fs.readFileSync(f, "utf8")] as const);
    const prim = /type="(BoxMesh|CylinderMesh|SphereMesh|CapsuleMesh|PrismMesh|TorusMesh|CSGBox3D|CSGCylinder3D|CSGSphere3D|CSGTorus3D)"|\b(BoxMesh|CylinderMesh|SphereMesh|CapsuleMesh|PrismMesh|TorusMesh|CSGBox3D|CSGCylinder3D|CSGSphere3D|CSGTorus3D)\.new\(\)|PrimitiveType\.(Cube|Cylinder|Sphere|Capsule)/g;
    const modelRef = /\.(glb|gltf|fbx|obj|blend|dae)"/g;
    let prims = 0, models = 0, labels = 0;
    const perScene: [string, number][] = [];
    for (const [f, t] of texts) {
      const n = (t.match(prim) || []).length;
      prims += n; models += (t.match(modelRef) || []).length;
      labels += (t.match(/type="Label3D"|Label3D\.new\(\)/g) || []).length;
      if (n >= 5) perScene.push([rel(root, f), n]);
    }
    if (prims >= 10 && prims > models * 2) findings.push({ severity: "warning", rule: "greybox-scene", detail: `${prims} primitive meshes (boxes, cylinders, spheres) vs ${models} references to modelled assets: the game is still a blockout. Most primitives: ${perScene.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([f, n]) => `${f} (${n})`).join(", ")}` });
    if (labels >= 8) findings.push({ severity: "warning", rule: "floating-labels", detail: `${labels} Label3D nodes: information floating in the world as text is a prototype tell. Move it to the HUD, diegetic screens, icons or audio cues` });
    const usesTr = texts.some(([, t]) => /\btr\(\s*"|TranslationServer|LocalizationSettings|NSLOCTEXT|LOCTEXT\(/.test(t));
    const trFiles = walk(edir, [".po", ".translation", ".csv"]).filter((f) => !f.endsWith(".csv") || /^keys?,/i.test(fs.readFileSync(f, "utf8").slice(0, 200)));
    if (cfg.languages.length > 1 && !usesTr && !trFiles.length) findings.push({ severity: "error", rule: "no-localization", detail: `the game should ship in ${cfg.languages.join(", ")} but every string is hard-coded (no tr(), no translation files). Move UI and game text to a translation table` });
  }

  // 4. scene specs written by scene_build
  const specs = walk(path.join(edir, "scenes"), [".json"]).filter((f) => f.endsWith(".scene.json"));
  specs.push(...walk(path.join(root, ".gameforge", "scenes"), [".json"]));
  for (const f of specs) {
    try {
      const s = JSON.parse(fs.readFileSync(f, "utf8"));
      if (s.player && s.player.enabled !== false && !s.player.model) findings.push({ severity: "error", rule: "primitive-character", file: rel(root, f), detail: "player has no character model (renders a capsule)" });
      const objs: any[] = s.objects || [];
      const prims = objs.filter((o) => o.primitive);
      for (const o of prims) if (CHARACTER_WORD.test(o.name || "")) findings.push({ severity: "error", rule: "primitive-character", file: rel(root, f), detail: `"${o.name}" is a ${o.primitive} standing in for a character` });
      const models = objs.filter((o) => o.model).length;
      if (prims.length > 0 && prims.length > models) findings.push({ severity: "warning", rule: "greybox-scene", file: rel(root, f), detail: `${prims.length} primitive shapes vs ${models} real models; replace blockout shapes with modelled assets` });
      const cutsceneStage = !s.player && (s.cutscenes || []).length > 0; // a staged camera sequence is sparse on purpose
      if (!cutsceneStage && (s.npcs || []).length === 0 && models < 6) findings.push({ severity: "warning", rule: "empty-scene", file: rel(root, f), detail: `only ${models} models and no NPCs: dress the set (props, vegetation, lights, life)` });
    } catch { /* not a spec */ }
  }
  checked.scenes = specs.length;

  // 5. manifest: missing files, blocky characters, licenses
  const man = readManifest(root);
  for (const a of man) {
    if (!fs.existsSync(path.join(root, a.path))) findings.push({ severity: "error", rule: "missing-asset", file: a.path, detail: `manifest entry "${a.name}" points to a missing file` });
    const p: any = a.params || {};
    if (a.type === "model" && a.provider === "blender" && (p.build || p.hair_style || /^character/.test(a.prompt || ""))) {
      findings.push({ severity: "error", rule: "primitive-character", file: a.path, detail: `"${a.name}" was made with model_character (shapes assembled from boxes/cylinders). Remake it with model_human unless the art bible explicitly asks for a toy-like style` });
    }
    if (a.commercial === false) findings.push({ severity: "warning", rule: "license", file: a.path, detail: `"${a.name}" is not cleared for commercial use (${a.license?.slice(0, 80)})` });
  }
  checked.assets = man.length;

  // 6. the client's brief: engine, languages, excluded things, must-haves
  findings.push(...checkBrief(root));
  checked.brief = loadBrief(root) ? 1 : 0;

  const summary: Record<string, number> = { errors: findings.filter((f) => f.severity === "error").length, warnings: findings.filter((f) => f.severity === "warning").length };
  for (const f of findings) summary[f.rule] = (summary[f.rule] || 0) + 1;
  return { findings, summary, checked };
}

// ------------------------------------------------------------------ studio pipeline status

export const STUDIO_PHASES: { id: string; title: string; agent: string; files: string[] }[] = [
  { id: "brief", title: "Client brief (New Game wizard or producer interview)", agent: "producer (main session)", files: ["docs/00_brief.json"] },
  { id: "research", title: "Market research: niches and trends", agent: "gf-market-researcher", files: ["docs/01_market_research.md"] },
  { id: "concept", title: "Concepts and vision", agent: "gf-creative-director", files: ["docs/02_concepts.md", "docs/03_vision.md"] },
  { id: "design", title: "Game design document", agent: "gf-game-designer", files: ["docs/04_gdd.md"] },
  { id: "narrative", title: "World, characters and dialogue", agent: "gf-narrative-designer", files: ["docs/05_narrative.md"] },
  { id: "art", title: "Art bible and concept art", agent: "gf-art-director", files: ["docs/06_art_bible.md"] },
  { id: "storyboard", title: "Storyboard and first ten minutes", agent: "gf-storyboard-artist", files: ["docs/07_storyboard.md"] },
  { id: "audio", title: "Audio direction: cue sheet, SFX list, casting", agent: "gf-audio-director", files: ["docs/08_audio.md"] },
  { id: "production", title: "Asset list and production", agent: "producer (main session)", files: ["docs/10_asset_list.md"] },
  { id: "materials", title: "Material library (tileable PBR)", agent: "gf-materials-artist", files: ["docs/11_materials.md"] },
  { id: "environment", title: "Modular kits, terrain, set dressing", agent: "gf-environment-artist", files: ["docs/21_environment.md"] },
  { id: "levels", title: "Level design", agent: "gf-level-designer", files: ["docs/09_levels.md"] },
  { id: "animation", title: "Character animation and facial", agent: "gf-animator", files: ["docs/14_animation.md"] },
  { id: "lighting", title: "Lighting and colour grade", agent: "gf-lighting-artist", files: ["docs/13_lighting.md"] },
  { id: "vfx", title: "Particle effects", agent: "gf-vfx-artist", files: ["docs/17_vfx.md"] },
  { id: "cinematics", title: "Cutscenes", agent: "gf-cinematographer", files: ["docs/18_cutscenes.md"] },
  { id: "ui", title: "Menus, settings, HUD", agent: "gf-ui-designer", files: ["docs/15_ui.md"] },
  { id: "build", title: "Engine build: playable vertical slice", agent: "gf-gameplay-programmer", files: [] },
  { id: "localization", title: "Localization QA and glossary", agent: "gf-localization", files: ["docs/16_glossary.md"] },
  { id: "performance", title: "Performance budget and optimisation", agent: "gf-technical-artist", files: ["docs/20_performance.md"] },
  { id: "qa", title: "Playtests and bug reports", agent: "gf-playtester", files: ["docs/qa/bugs.md"] },
  { id: "export", title: "Standalone build and release checklist", agent: "gf-build-engineer", files: ["docs/19_release.md"] },
  { id: "release", title: "Store page, trailer plan, credits", agent: "gf-marketing", files: ["docs/12_store_page.md", "CREDITS.md"] },
];

/** Pipeline for an existing game (project_adopt): understand it, review it area by area, then fix what the owner approves. */
export const REVIEW_PHASES: { id: string; title: string; agent: string; files: string[]; modes?: ("validate" | "improve" | "finish")[] }[] = [
  { id: "adopt", title: "Adopt the project: engine, version, inventory, git snapshot (project_adopt)", agent: "producer (main session)", files: ["docs/00_inventory.md"] },
  { id: "brief", title: "Owner's goals: what to keep, what to change, what 'finished' means", agent: "producer (main session)", files: ["docs/00_brief.json"] },
  { id: "baseline", title: "Baseline: engine_check, the game's own tests, first playtest with screenshots", agent: "producer (main session)", files: ["docs/review/00_baseline.md"] },
  { id: "as_built", title: "Design as built: core loop, systems, progression, controls (reverse-engineered)", agent: "gf-game-designer", files: ["docs/04_gdd.md"] },
  { id: "review_design", title: "Review: game design and balance", agent: "gf-game-designer", files: ["docs/review/design.md"] },
  { id: "review_narrative", title: "Review: story, world, texts", agent: "gf-narrative-designer", files: ["docs/review/narrative.md"] },
  { id: "review_art", title: "Review: art direction, models, materials, lighting, VFX", agent: "gf-art-director", files: ["docs/review/art.md"] },
  { id: "review_audio", title: "Review: music, SFX, voice, mix", agent: "gf-audio-director", files: ["docs/review/audio.md"] },
  { id: "review_ui", title: "Review: menus, HUD, readability, accessibility", agent: "gf-ui-designer", files: ["docs/review/ui.md"] },
  { id: "review_levels", title: "Review: level layout, pacing, onboarding", agent: "gf-level-designer", files: ["docs/review/levels.md"] },
  { id: "review_code", title: "Review: code quality, architecture, bugs, save/load", agent: "gf-gameplay-programmer", files: ["docs/review/code.md"] },
  { id: "review_performance", title: "Review: performance and build size", agent: "gf-technical-artist", files: ["docs/review/performance.md"] },
  { id: "review_localization", title: "Review: languages, grammar, hard-coded strings", agent: "gf-localization", files: ["docs/review/localization.md"] },
  { id: "review_market", title: "Review: niche, comparable games, what would make it sell", agent: "gf-market-researcher", files: ["docs/review/market.md"] },
  { id: "playtest", title: "Blind playtests: first session, bugs, friction", agent: "gf-playtester", files: ["docs/qa/bugs.md"] },
  { id: "report", title: "Review report: scores per area, verdict, top problems (owner reads this)", agent: "producer (main session)", files: ["docs/review_report.md"] },
  { id: "plan", title: "Improvement plan approved by the owner: prioritised checklist", agent: "producer (main session)", files: ["docs/review_plan.md"], modes: ["improve", "finish"] },
  { id: "fixes", title: "Work the plan: every item done, verified with a playtest, committed", agent: "specialists per item", files: [], modes: ["improve", "finish"] },
  { id: "retest", title: "Re-audit and re-review: scores after the changes", agent: "gf-playtester + producer", files: ["docs/review_report_after.md"], modes: ["improve", "finish"] },
  { id: "export", title: "Standalone build and release checklist", agent: "gf-build-engineer", files: ["docs/19_release.md"], modes: ["finish"] },
  { id: "release", title: "Store page, trailer plan, credits", agent: "gf-marketing", files: ["docs/12_store_page.md", "CREDITS.md"], modes: ["finish"] },
];

function checklist(file: string): { done: number; total: number; open: string[] } | undefined {
  if (!fs.existsSync(file)) return undefined;
  const items = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => /^\s*[-*] \[[ xX]\]/.test(l));
  const open = items.filter((l) => /\[ \]/.test(l)).map((l) => l.replace(/^\s*[-*] \[ \]\s*/, "").slice(0, 90));
  return { done: items.length - open.length, total: items.length, open: open.slice(0, 25) };
}

function reviewStatus(root: string, cfg: ReturnType<typeof loadConfig>) {
  const mode = cfg.adopted!.mode;
  const plan = checklist(path.join(root, "docs/review_plan.md"));
  const phases = REVIEW_PHASES.filter((ph) => !ph.modes || ph.modes.includes(mode)).map((ph) => {
    const files = ph.files.map((f) => {
      const p = path.join(root, f);
      const ok = fs.existsSync(p);
      const words = ok ? fs.readFileSync(p, "utf8").split(/\s+/).filter(Boolean).length : 0;
      return { file: f, exists: ok, words };
    });
    let done = files.length > 0 && files.every((f) => f.exists && f.words > (ph.id === "adopt" || ph.id === "brief" ? 0 : 120));
    if (ph.id === "fixes") done = !!plan && plan.total > 0 && plan.done === plan.total;
    return { id: ph.id, title: ph.title, agent: ph.agent, done, files: files.map((f) => `${f.file}${f.exists ? ` (${f.words} words)` : " (missing)"}`) };
  });
  const next = phases.find((p) => !p.done);
  return { project: cfg.name, engine: cfg.engine, languages: cfg.languages, review_mode: mode, original_commit: cfg.adopted!.original_commit, branch: cfg.adopted!.branch, brief: briefSummary(loadBrief(root)), phases, plan,
    next: next ? `${next.id}: ${next.title} -> ${next.agent}` : mode === "validate" ? "review complete: hand docs/review_report.md to the owner" : "all phases done: run quality_audit and a final playtest" };
}

export function studioStatus(root: string) {
  const cfg = loadConfig(root);
  if (cfg.adopted) return reviewStatus(root, cfg);
  const phases = STUDIO_PHASES.map((ph) => {
    const files = ph.files.map((f) => {
      const p = path.join(root, f);
      const ok = fs.existsSync(p);
      const words = ok ? fs.readFileSync(p, "utf8").split(/\s+/).filter(Boolean).length : 0;
      return { file: f, exists: ok, words };
    });
    let done = files.length > 0 && files.every((f) => f.exists && f.words > 150);
    if (ph.id === "brief") return { ...ph, done: files[0].exists, files };
    if (ph.id === "build") {
      const scenes = walk(path.join(root, cfg.engineProjectDir, "scenes"), [".json"]).filter((f) => f.endsWith(".scene.json")).length
        + walk(path.join(root, ".gameforge", "scenes"), [".json"]).length;
      done = scenes > 0;
      return { ...ph, done, files, scenes };
    }
    return { ...ph, done, files };
  });
  // asset list progress: "- [x]" / "- [ ]" lines
  let assetList: { done: number; total: number; open: string[] } | undefined;
  const al = path.join(root, "docs/10_asset_list.md");
  if (fs.existsSync(al)) {
    const lines = fs.readFileSync(al, "utf8").split(/\r?\n/);
    const items = lines.filter((l) => /^\s*[-*] \[[ xX]\]/.test(l));
    const open = items.filter((l) => /\[ \]/.test(l)).map((l) => l.replace(/^\s*[-*] \[ \]\s*/, "").slice(0, 90));
    assetList = { done: items.length - open.length, total: items.length, open: open.slice(0, 25) };
  }
  const man = readManifest(root);
  const byType: Record<string, number> = {};
  for (const a of man) byType[a.type] = (byType[a.type] || 0) + 1;
  const next = phases.find((p) => !p.done);
  return { project: cfg.name, engine: cfg.engine, languages: cfg.languages, brief: briefSummary(loadBrief(root)), phases: phases.map(({ files, ...p }) => ({ ...p, files: files.map((f) => `${f.file}${f.exists ? ` (${f.words} words)` : " (missing)"}`) })), asset_list: assetList, assets: byType, next: next ? `${next.id}: ${next.title} -> ${next.agent}` : "all phases have deliverables; run quality_audit and another playtest round" };
}

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ASSET_DIRS, DEFAULT_CONFIG, configPath, getKey, loadConfig, saveConfig, type Engine, type GameForgeConfig } from "./project.js";
import { detectTools, godotBinaryVersion, godotForVersion } from "./system.js";

/** Bring an existing game (made by hand or by another AI) under Game Forge without changing the game:
 *  detect the engine and version, take an inventory, snapshot it in git and write gameforge.config.json,
 *  so the studio agents can review, validate or finish it. */

export type ReviewMode = "validate" | "improve" | "finish";

export interface Inventory {
  engine: Engine;
  engine_version?: string;
  engine_dir: string; // relative to root ("." when the game is the root)
  name: string;
  description?: string;
  main_scene?: string;
  autoloads?: string[];
  input_actions?: string[];
  scenes: { count: number; list: string[] };
  scripts: { count: number; lines: number; largest: { file: string; lines: number }[] };
  assets: Record<string, number>; // audio, textures, models, fonts, shaders...
  tests: string[];
  docs: string[];
  languages_detected: string[];
  localization: { files: string[]; uses_tr: boolean };
  primitives: { primitive_meshes: number; model_files: number; label3d: number };
  todo_markers: { file: string; line: number; text: string }[];
}

const SKIP_DIRS = new Set([".git", ".godot", ".import", "node_modules", "Library", "Temp", "Obj", "obj", "Logs", "Build", "Builds", "build", "Intermediate", "Saved", "DerivedDataCache", "Binaries", ".vs", ".vscode", ".claude", ".gameforge", "gameforge_assets", "addons"]);

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (!fs.existsSync(dir) || depth > 10) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, depth + 1);
    else out.push(p);
  }
  return out;
}

const relTo = (base: string, f: string) => path.relative(base, f).split(path.sep).join("/") || ".";

/** Where the engine project is: the root itself or a direct subfolder. */
export function detectEngineProject(root: string): { engine: Engine; dir: string } | undefined {
  const cands = [root, ...fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !SKIP_DIRS.has(d.name) && !d.name.startsWith(".")).map((d) => path.join(root, d.name))];
  for (const d of cands) {
    if (fs.existsSync(path.join(d, "project.godot"))) return { engine: "godot", dir: d };
    if (fs.existsSync(path.join(d, "Assets")) && fs.existsSync(path.join(d, "ProjectSettings"))) return { engine: "unity", dir: d };
    if (fs.existsSync(d) && fs.readdirSync(d).some((f) => f.endsWith(".uproject"))) return { engine: "unreal", dir: d };
  }
  return undefined;
}

const EXT_KIND: Record<string, string> = {
  ".wav": "audio", ".ogg": "audio", ".mp3": "audio", ".flac": "audio",
  ".png": "textures", ".jpg": "textures", ".jpeg": "textures", ".webp": "textures", ".tga": "textures", ".exr": "textures", ".hdr": "textures", ".svg": "textures",
  ".glb": "models", ".gltf": "models", ".fbx": "models", ".obj": "models", ".blend": "models", ".dae": "models",
  ".ttf": "fonts", ".otf": "fonts", ".woff2": "fonts",
  ".gdshader": "shaders", ".shader": "shaders", ".hlsl": "shaders", ".usf": "shaders", ".shadergraph": "shaders",
  ".mp4": "video", ".ogv": "video", ".webm": "video",
  ".csv": "data", ".json": "data", ".tres": "resources", ".res": "resources",
};

const ES = /\b(de|la|el|los|las|que|para|con|una|por|pulsa|está|más)\b|[ñáéíóú¿¡]/gi;
const EN = /\b(the|and|you|your|with|press|for|this|that|is|are)\b/gi;

function detectLanguages(texts: string[]): string[] {
  let es = 0, en = 0;
  for (const t of texts) {
    for (const m of t.matchAll(/"([^"\n]{12,})"/g)) {
      const s = m[1];
      if (/res:\/\/|\/|\.(gd|tscn|png|wav|ogg)|^[A-Z_]+$/.test(s)) continue;
      es += (s.match(ES) || []).length;
      en += (s.match(EN) || []).length;
    }
  }
  const out: string[] = [];
  if (es > 20) out.push("es");
  if (en > 20) out.push("en");
  if (!out.length) out.push(es >= en ? "es" : "en");
  return es >= en ? out : out.reverse();
}

export function inventoryProject(root: string, engine: Engine, edir: string): Inventory {
  const files = walk(edir);
  const assets: Record<string, number> = {};
  for (const f of files) {
    const k = EXT_KIND[path.extname(f).toLowerCase()];
    if (k) assets[k] = (assets[k] || 0) + 1;
  }
  const scriptExt = engine === "godot" ? [".gd", ".cs"] : engine === "unity" ? [".cs"] : [".cpp", ".h", ".py"];
  const sceneExt = engine === "godot" ? [".tscn", ".scn"] : engine === "unity" ? [".unity"] : [".umap"];
  const scripts = files.filter((f) => scriptExt.includes(path.extname(f).toLowerCase()));
  const scenes = files.filter((f) => sceneExt.includes(path.extname(f).toLowerCase()));
  const lineCounts = scripts.map((f) => ({ file: relTo(edir, f), lines: fs.readFileSync(f, "utf8").split(/\r?\n/).length }));
  const textFiles = [...scripts, ...files.filter((f) => /\.(tscn|tres|json|csv|uxml|prefab)$/i.test(f))].filter((f) => fs.statSync(f).size < 2_000_000);
  const texts = textFiles.map((f) => fs.readFileSync(f, "utf8"));

  const inv: Inventory = {
    engine,
    engine_dir: relTo(root, edir),
    name: path.basename(root),
    scenes: { count: scenes.length, list: scenes.map((f) => relTo(edir, f)).slice(0, 60) },
    scripts: { count: scripts.length, lines: lineCounts.reduce((a, b) => a + b.lines, 0), largest: lineCounts.sort((a, b) => b.lines - a.lines).slice(0, 8) },
    assets,
    tests: files.filter((f) => /(^|[\\/])(tests?|specs?)[\\/]/i.test(relTo(edir, f)) && scriptExt.includes(path.extname(f))).map((f) => relTo(edir, f)),
    docs: walk(root).filter((f) => /\.(md|txt|pdf|docx)$/i.test(f) && !/[\\/]docs[\\/](review|qa)[\\/]/.test(f)).map((f) => relTo(root, f)).slice(0, 30),
    languages_detected: detectLanguages(texts),
    localization: {
      files: files.filter((f) => /\.(po|pot|translation)$/i.test(f) || (/\.csv$/i.test(f) && /^keys?,/i.test(fs.readFileSync(f, "utf8").slice(0, 200)))).map((f) => relTo(edir, f)),
      uses_tr: texts.some((t) => /\btr\(\s*"|TranslationServer|LocalizationSettings|NSLOCTEXT|LOCTEXT\(/.test(t)),
    },
    primitives: {
      primitive_meshes: texts.reduce((a, t) => a + (t.match(/type="(BoxMesh|CylinderMesh|SphereMesh|CapsuleMesh|PrismMesh|TorusMesh|CSGBox3D|CSGCylinder3D|CSGSphere3D|CSGTorus3D)"|\b(BoxMesh|CylinderMesh|SphereMesh|CapsuleMesh|PrismMesh|TorusMesh|CSGBox3D|CSGCylinder3D|CSGSphere3D|CSGTorus3D)\.new\(\)|PrimitiveType\.(Cube|Cylinder|Sphere|Capsule)/g) || []).length, 0),
      model_files: assets.models || 0,
      label3d: texts.reduce((a, t) => a + (t.match(/type="Label3D"|Label3D\.new\(\)/g) || []).length, 0),
    },
    todo_markers: [],
  };
  for (let i = 0; i < textFiles.length && inv.todo_markers.length < 25; i++) {
    texts[i].split(/\r?\n/).forEach((ln, n) => {
      if (inv.todo_markers.length < 25 && /\b(TODO|FIXME|HACK|XXX)\b/.test(ln)) inv.todo_markers.push({ file: relTo(edir, textFiles[i]), line: n + 1, text: ln.trim().slice(0, 100) });
    });
  }

  if (engine === "godot") {
    const pg = fs.readFileSync(path.join(edir, "project.godot"), "utf8");
    inv.name = /^config\/name="([^"]*)"/m.exec(pg)?.[1] || inv.name;
    inv.description = /^config\/description="([^"]*)"/m.exec(pg)?.[1];
    inv.main_scene = /^run\/main_scene="([^"]*)"/m.exec(pg)?.[1];
    inv.engine_version = /config\/features=PackedStringArray\("(\d+\.\d+)/.exec(pg)?.[1];
    const auto = /\[autoload\]([\s\S]*?)(\n\[|$)/.exec(pg)?.[1] || "";
    inv.autoloads = [...auto.matchAll(/^(\w+)=/gm)].map((m) => m[1]);
    const input = /\[input\]([\s\S]*?)(\n\[|$)/.exec(pg)?.[1] || "";
    inv.input_actions = [...input.matchAll(/^(\w+)=\{/gm)].map((m) => m[1]);
  } else if (engine === "unity") {
    const pv = path.join(edir, "ProjectSettings", "ProjectVersion.txt");
    if (fs.existsSync(pv)) inv.engine_version = /m_EditorVersion:\s*(\S+)/.exec(fs.readFileSync(pv, "utf8"))?.[1];
    const ps = path.join(edir, "ProjectSettings", "ProjectSettings.asset");
    if (fs.existsSync(ps)) inv.name = /productName:\s*(.+)/.exec(fs.readFileSync(ps, "utf8"))?.[1]?.trim() || inv.name;
  } else {
    const up = fs.readdirSync(edir).find((f) => f.endsWith(".uproject"))!;
    inv.name = path.basename(up, ".uproject");
    try { inv.engine_version = JSON.parse(fs.readFileSync(path.join(edir, up), "utf8")).EngineAssociation; } catch { /* keep undefined */ }
  }
  return inv;
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Safety net before any agent touches the game: a git snapshot (new repo, or a commit-free check of an existing one). */
function snapshot(root: string, mode: ReviewMode): { repo: "created" | "existing" | "unavailable"; commit?: string; branch?: string; dirty?: number; note?: string } {
  try { git(root, ["--version"]); } catch { return { repo: "unavailable", note: "git is not installed: copy the folder before letting the agents change anything" }; }
  let isRepo = false;
  try { isRepo = git(root, ["rev-parse", "--show-toplevel"]).length > 0; } catch { /* not a repo */ }
  // the owner's own git identity when configured; a neutral local one otherwise
  let ident: string[] = [];
  try { if (!git(root, ["config", "user.name"])) throw new Error(); } catch { ident = ["-c", "user.name=Game Forge", "-c", "user.email=gameforge@localhost"]; }
  if (!isRepo) {
    git(root, ["init", "-q"]);
    const gi = path.join(root, ".gitignore");
    if (!fs.existsSync(gi)) fs.writeFileSync(gi, ".godot/\n.import/\nLibrary/\nTemp/\nObj/\nLogs/\nIntermediate/\nSaved/\nDerivedDataCache/\nBinaries/\nbuild/\n.gameforge/\n");
    git(root, ["add", "-A"]);
    // the original state is the owner's game: leave Game Forge's own wiring out of that commit
    const ls = (d: string, re: RegExp) => (fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d)).filter((f) => re.test(f)).map((f) => `${d}/${f}`) : []);
    const gfPaths = [...ls(".claude/agents", /^gf-.*\.md$/), ...ls(".claude/skills", /^(game-|godot-integration$|unity-integration$|unreal-integration$)/), ".claude/commands/new-game.md", ".claude/commands/review-game.md"];
    if (fs.existsSync(path.join(root, ".mcp.json")) && fs.readFileSync(path.join(root, ".mcp.json"), "utf8").includes("gameforge-")) gfPaths.push(".mcp.json");
    git(root, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", ...gfPaths]);
    git(root, [...ident, "commit", "-q", "-m", "Estado original antes de Game Forge"]);
    const commit = git(root, ["rev-parse", "--short", "HEAD"]);
    if (mode !== "validate") git(root, ["checkout", "-q", "-b", "gameforge/mejoras"]);
    return { repo: "created", commit, branch: mode !== "validate" ? "gameforge/mejoras" : undefined };
  }
  const dirty = git(root, ["status", "--porcelain"]).split(/\r?\n/).filter(Boolean).length;
  const commit = git(root, ["rev-parse", "--short", "HEAD"]);
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (mode !== "validate" && dirty === 0 && !branch.startsWith("gameforge/")) {
    git(root, ["checkout", "-q", "-b", "gameforge/mejoras"]);
    return { repo: "existing", commit, branch: "gameforge/mejoras" };
  }
  return { repo: "existing", commit, branch, dirty, note: dirty ? `${dirty} uncommitted change(s): ask the owner to commit them before the agents change anything, so every change stays reversible` : undefined };
}

export function inventoryMarkdown(inv: Inventory, extra: { godot?: string; mismatch?: string; git: ReturnType<typeof snapshot>; mode: ReviewMode }): string {
  const list = (a: string[] | undefined, n = 20) => (a && a.length ? a.slice(0, n).map((x) => `- ${x}`).join("\n") + (a.length > n ? `\n- ... (${a.length - n} more)` : "") : "- (none)");
  return `# Inventory: ${inv.name}

Generated by project_adopt. Objective facts about the game as it was found; the studio's review starts from here.

| | |
|---|---|
| Engine | ${inv.engine} ${inv.engine_version || "(version unknown)"} |
| Engine project folder | ${inv.engine_dir} |
| Review mode | ${extra.mode} |
| Main scene | ${inv.main_scene || "-"} |
| Scenes | ${inv.scenes.count} |
| Scripts | ${inv.scripts.count} (${inv.scripts.lines} lines) |
| Assets | ${Object.entries(inv.assets).map(([k, v]) => `${k} ${v}`).join(", ") || "none"} |
| Text language(s) detected | ${inv.languages_detected.join(", ")} |
| Localization | ${inv.localization.files.length ? inv.localization.files.join(", ") : "no translation files"}${inv.localization.uses_tr ? ", uses tr()" : ", hard-coded strings"} |
| Primitive meshes vs model files | ${inv.primitives.primitive_meshes} primitives / ${inv.primitives.model_files} model files |
| Floating 3D labels (Label3D) | ${inv.primitives.label3d} |
| Own tests | ${inv.tests.length ? inv.tests.length + " file(s)" : "none"} |
| Git | ${extra.git.repo}${extra.git.commit ? `, original state at ${extra.git.commit}` : ""}${extra.git.branch ? `, working branch ${extra.git.branch}` : ""} |
${extra.godot ? `| Godot binary used | ${extra.godot} |\n` : ""}${extra.mismatch ? `\n**Engine version warning:** ${extra.mismatch}\n` : ""}${extra.git.note ? `\n**Git:** ${extra.git.note}\n` : ""}
${inv.description ? `## Description in the project\n\n${inv.description}\n` : ""}
## Scenes

${list(inv.scenes.list, 40)}

## Largest scripts

${inv.scripts.largest.map((s) => `- ${s.file} (${s.lines} lines)`).join("\n") || "- (none)"}

${inv.autoloads?.length ? `## Autoloads (global singletons)\n\n${list(inv.autoloads)}\n\n` : ""}${inv.input_actions?.length ? `## Input actions\n\n${list(inv.input_actions, 40)}\n\n` : ""}## Tests

${list(inv.tests)}

## Existing documents

${list(inv.docs)}

## TODO / FIXME markers

${inv.todo_markers.length ? inv.todo_markers.map((t) => `- ${t.file}:${t.line} ${t.text}`).join("\n") : "- (none)"}
`;
}

export function adoptProject(root: string, o: { mode: ReviewMode; name?: string; languages?: string[] }) {
  const found = detectEngineProject(root);
  if (!found) throw new Error(`No Godot (project.godot), Unity (Assets + ProjectSettings) or Unreal (.uproject) project in ${root} or its direct subfolders.`);
  const { engine, dir: edir } = found;
  const inv = inventoryProject(root, engine, edir);

  const cfg: GameForgeConfig = fs.existsSync(configPath(root)) ? loadConfig(root) : structuredClone(DEFAULT_CONFIG);
  cfg.name = o.name || inv.name;
  cfg.engine = engine;
  cfg.engineProjectDir = inv.engine_dir;
  // Game Forge's source assets must not land inside the engine project as importable files.
  cfg.assetsDir = path.resolve(edir) === path.resolve(root) ? "gameforge_assets" : (cfg.assetsDir || "assets");
  cfg.languages = o.languages?.length ? o.languages : inv.languages_detected;

  if (!getKey("openai") && cfg.providers.image === "openai") cfg.providers.image = "sdxl";
  const tools = detectTools(cfg);
  let godot: string | undefined;
  let mismatch: string | undefined;
  if (engine === "godot" && inv.engine_version) {
    godot = godotForVersion(inv.engine_version, tools.godot);
    if (godot) cfg.tools = { ...(cfg.tools || {}), godot };
    else {
      const have = tools.godot ? godotBinaryVersion(tools.godot) : undefined;
      mismatch = `the game targets Godot ${inv.engine_version} but ${have ? `only Godot ${have} was found` : "no Godot was found"}. Opening it in a newer Godot upgrades project.godot and adds .uid files; install Godot ${inv.engine_version} next to the others, or let the owner decide to upgrade (then do it once, as its own commit).`;
    }
  }

  const gitInfo = snapshot(root, o.mode);
  cfg.adopted = { date: new Date().toISOString(), mode: o.mode, engine_version: inv.engine_version, original_commit: gitInfo.commit, branch: gitInfo.branch };
  saveConfig(root, cfg);

  for (const d of Object.values(ASSET_DIRS)) fs.mkdirSync(path.join(root, cfg.assetsDir, d), { recursive: true });
  fs.mkdirSync(path.join(root, "docs", "review"), { recursive: true });
  // Godot imports every folder inside the project: keep Game Forge's documents and source assets out of it.
  if (engine === "godot") for (const d of ["docs", cfg.assetsDir]) {
    const abs = path.join(root, d);
    if (abs.startsWith(path.resolve(edir))) fs.writeFileSync(path.join(abs, ".gdignore"), "");
  }
  const md = inventoryMarkdown(inv, { godot, mismatch, git: gitInfo, mode: o.mode });
  fs.writeFileSync(path.join(root, "docs", "00_inventory.md"), md);
  fs.mkdirSync(path.join(root, ".gameforge"), { recursive: true });
  fs.writeFileSync(path.join(root, ".gameforge", "inventory.json"), JSON.stringify(inv, null, 1));

  return {
    ok: true,
    engine,
    engine_version: inv.engine_version,
    engine_dir: inv.engine_dir,
    name: cfg.name,
    languages: cfg.languages,
    godot_binary: godot,
    warning: mismatch,
    git: gitInfo,
    inventory: "docs/00_inventory.md",
    summary: { scenes: inv.scenes.count, scripts: inv.scripts.count, lines: inv.scripts.lines, assets: inv.assets, primitives: inv.primitives, tests: inv.tests.length, localization: inv.localization },
    next: "Run engine_check (baseline errors) and the game's own tests if it has them, play it with engine_playtest, then follow the game-review skill.",
  };
}

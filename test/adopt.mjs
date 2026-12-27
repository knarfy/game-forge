// Adopting an existing game (no engine needed): node test/adopt.mjs <empty dir>
// Builds a small fake Godot 4.3 project with the usual tells of an AI-made prototype, adopts it and audits it.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = path.resolve(process.argv[2] || "test-adopt");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.join(dir, "scenes"), { recursive: true });
fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
fs.mkdirSync(path.join(dir, ".claude", "agents"), { recursive: true });
fs.writeFileSync(path.join(dir, "project.godot"), `config_version=5\n\n[application]\n\nconfig/name="Fabrica Subterranea"\nconfig/description="Incremental de fabricacion."\nrun/main_scene="res://scenes/main.tscn"\nconfig/features=PackedStringArray("4.3", "Forward Plus")\n\n[autoload]\n\nGameState="*res://scripts/game_state.gd"\n`);
const nodes = Array.from({ length: 12 }, (_, i) => `[node name="Box${i}" type="CSGBox3D" parent="."]\n`).join("\n")
  + Array.from({ length: 9 }, (_, i) => `[node name="Label${i}" type="Label3D" parent="."]\ntext = "Válvula de caudal ${i}"\n`).join("\n");
fs.writeFileSync(path.join(dir, "scenes", "main.tscn"), `[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n\n${nodes}`);
fs.writeFileSync(path.join(dir, "scripts", "game_state.gd"), `extends Node\nvar credits := 0.0\nfunc msg() -> String:\n\treturn "Pulsa la palanca para despachar el lote a la superficie y recibir créditos"\nfunc icon() -> String:\n\treturn "🚀"\n`);
fs.writeFileSync(path.join(dir, "scripts", "unused.gd"), "extends Node\n");
fs.writeFileSync(path.join(dir, ".claude", "agents", "gf-playtester.md"), "---\ndescription: x\n---\n");
fs.writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { "gameforge-engine": {} } }));

const results = [];
const check = (ok, what) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const c = new Client({ name: "adopt-test", version: "1" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/servers/engine.mjs"], env: { ...process.env, GAMEFORGE_PROJECT: dir } }));
const call = async (tool, args) => {
  const r = await c.callTool({ name: tool, arguments: args }, undefined, { timeout: 600000 });
  const t = r.content.find((x) => x.type === "text")?.text || "";
  if (r.isError) throw new Error(`${tool}: ${t}`);
  return JSON.parse(t);
};

const a = await call("project_adopt", { mode: "improve", languages: ["es", "en"] });
check(a.engine === "godot" && a.engine_version === "4.3" && a.engine_dir === ".", `engine detected: ${a.engine} ${a.engine_version} in ${a.engine_dir}`);
check(a.name === "Fabrica Subterranea", `title from project.godot: ${a.name}`);
const inv = JSON.parse(fs.readFileSync(path.join(dir, ".gameforge", "inventory.json"), "utf8"));
check(inv.languages_detected[0] === "es" && a.languages.join(",") === "es,en", `language detected from the texts: ${inv.languages_detected.join(",")}; shipping in ${a.languages.join(",")}`);
check(a.summary.primitives.primitive_meshes === 12 && a.summary.primitives.label3d === 9, `primitives ${a.summary.primitives.primitive_meshes}, Label3D ${a.summary.primitives.label3d}`);
const cfg = JSON.parse(fs.readFileSync(path.join(dir, "gameforge.config.json"), "utf8"));
check(cfg.engineProjectDir === "." && cfg.assetsDir === "gameforge_assets" && cfg.adopted?.mode === "improve", "config: game at the root, source assets outside the import tree, adopted");
check(fs.existsSync(path.join(dir, "docs", ".gdignore")) && fs.existsSync(path.join(dir, "gameforge_assets", ".gdignore")), "docs/ and gameforge_assets/ hidden from Godot's importer");
check(fs.existsSync(path.join(dir, "docs", "00_inventory.md")), "docs/00_inventory.md written");
const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
check(a.git.repo === "created" && git("rev-parse", "--abbrev-ref", "HEAD") === "gameforge/mejoras", `git snapshot ${a.git.commit}, working branch ${a.git.branch}`);
const tracked = git("ls-tree", "-r", "--name-only", a.git.commit).split("\n");
check(tracked.includes("project.godot") && !tracked.includes(".mcp.json") && !tracked.some((f) => f.startsWith(".claude/agents/gf-")), "original-state commit has the game and none of Game Forge's wiring");

const au = await call("quality_audit", { max_findings: 50 });
const rules = au.summary;
check(rules["greybox-scene"] === 1, "audit: greybox-scene");
check(rules["floating-labels"] === 1, "audit: floating-labels");
check(rules["no-localization"] === 1, "audit: no-localization (es+en wanted, strings hard-coded)");
check(rules["no-emoji"] >= 1, "audit: emoji in the game's code");
check((au.findings || []).some((f) => f.rule === "orphan-script" && /unused\.gd/.test(f.file)), "audit: orphan script");
check(!(au.findings || []).some((f) => /^(docs|gameforge_assets)\//.test(f.file || "")), "audit ignores Game Forge's own files");

const st = await call("studio_status", {});
check(st.review_mode === "improve" && st.phases[0].id === "adopt" && st.phases[0].done && /^brief/.test(st.next), `studio_status follows the review pipeline (next: ${st.next.split(":")[0]})`);
const v = await call("project_adopt", { mode: "validate" }).catch((e) => ({ error: e.message }));
check(!v.error, "re-adopting an adopted project works");
await c.close();

const failed = results.filter((r) => !r).length;
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

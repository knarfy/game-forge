// Checks the files generated for other chat clients (Antigravity, GitHub Copilot).
// If the Antigravity CLI (agy) is installed, also validates the plugin with its own loader.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const dist = path.join(root, "dist");
let fails = 0;
const ok = (c, m) => { console.log(`${c ? "PASS" : "FAIL"} ${m}`); if (!c) fails++; };
const fm = (f) => (fs.readFileSync(f, "utf8").match(/^---\n([\s\S]*?)\n---\n/) || [])[1] || "";

const agents = fs.readdirSync(path.join(root, "agents")).filter((f) => f.endsWith(".md"));
const commands = fs.readdirSync(path.join(root, "commands")).filter((f) => f.endsWith(".md")).map((f) => f.replace(/\.md$/, ""));

// Antigravity
const plug = path.join(dist, "agy", "plugin");
ok(fs.readdirSync(path.join(plug, "agents")).length === agents.length, `Antigravity plugin has the ${agents.length} agents`);
ok(fs.existsSync(path.join(plug, "skills", "game-studio", "SKILL.md")), "Antigravity plugin has the skills");
for (const c of commands) {
  const f = path.join(dist, "agy", "skills", c, "SKILL.md");
  ok(fs.existsSync(f) && new RegExp(`^name: ${c}$`, "m").test(fm(f)) && /^description: /m.test(fm(f)), `/${c} is a workspace skill with name and description`);
  ok(!fs.readFileSync(f, "utf8").includes("$ARGUMENTS"), `/${c} has no unexpanded $ARGUMENTS`);
}

// Copilot
for (const c of commands) {
  const f = path.join(dist, "copilot", "prompts", `${c}.prompt.md`);
  ok(fs.existsSync(f) && /^agent: agent$/m.test(fm(f)), `Copilot prompt file /${c}`);
  ok(fs.readFileSync(f, "utf8").includes(".claude/skills/"), `Copilot /${c} points to the skill files`);
}
const cop = fs.readdirSync(path.join(dist, "copilot", "agents"));
ok(cop.length === agents.length && cop.every((f) => f.endsWith(".agent.md")), "Copilot custom agents (.agent.md)");
ok(cop.every((f) => !/^model:/m.test(fm(path.join(dist, "copilot", "agents", f)))), "Copilot agents carry no Claude-only model field");

// Antigravity's own loader, when installed
const agy = path.join(os.homedir(), ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy");
if (fs.existsSync(agy)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gf-agy-"));
  const p = path.join(tmp, "game-forge");
  fs.cpSync(plug, p, { recursive: true });
  fs.writeFileSync(path.join(p, "plugin.json"), JSON.stringify({ name: "game-forge", version: "0.0.0", description: "test" }));
  fs.writeFileSync(path.join(p, "mcp_config.json"), JSON.stringify({ mcpServers: Object.fromEntries(["engine", "audio", "model3d", "image", "dialogue"].map((s) => [s, { command: "node", args: [path.join(dist, "servers", `${s}.mjs`)] }])) }));
  let out = "";
  try { out = execFileSync(agy, ["plugin", "validate", p, "--strict"], { encoding: "utf8" }); } catch (e) { out = String(e.stdout || e); }
  ok(/Validation passed/.test(out) && new RegExp(`agents ${agents.length}`).test(out) && /mcpServers 5/.test(out), "agy plugin validate --strict");
  if (fails) console.log(out);
  fs.rmSync(tmp, { recursive: true, force: true });
} else console.log("SKIP agy plugin validate (Antigravity CLI not installed)");

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);

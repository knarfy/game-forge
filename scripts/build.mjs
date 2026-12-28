// Builds: dist/servers/*.mjs (MCP servers), dist/extension.js (VS Code), dist/webview/viewer.js,
// copies python/ + skills/ into dist/, and assembles plugin/ (Claude Code plugin).
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
const watch = process.argv.includes("--watch");
const servers = ["audio", "model3d", "image", "dialogue", "engine"];

const serverBuild = {
  entryPoints: Object.fromEntries(servers.map((s) => [s, path.join(root, "src/servers", s + ".ts")])),
  outdir: path.join(root, "dist/servers"),
  outExtension: { ".js": ".mjs" },
  bundle: true, platform: "node", format: "esm", target: "node20",
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  logLevel: "info",
};
const extBuild = {
  entryPoints: [path.join(root, "src/extension/extension.ts")],
  outfile: path.join(root, "dist/extension.js"),
  bundle: true, platform: "node", format: "cjs", target: "node20", external: ["vscode"], logLevel: "info",
  define: { "import.meta.url": "__gf_import_meta_url" },
  banner: { js: "const __gf_import_meta_url = require('url').pathToFileURL(__filename).href;" },
};
const webBuild = {
  entryPoints: [path.join(root, "src/webview/viewer.ts")],
  outfile: path.join(root, "dist/webview/viewer.js"),
  bundle: true, platform: "browser", format: "iife", target: "es2022", logLevel: "info",
};

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === "__pycache__") continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    e.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
  }
}

/** Claude Code silently ignores an agent, skill or command whose YAML frontmatter does not parse.
 *  Catch the usual cause (an unquoted value containing ": " or starting with a YAML indicator) at build time. */
function checkFrontmatter() {
  const files = [];
  for (const d of ["agents", "commands"]) for (const f of fs.readdirSync(path.join(root, d))) if (f.endsWith(".md")) files.push(path.join(d, f));
  for (const d of fs.readdirSync(path.join(root, "skills"))) if (fs.existsSync(path.join(root, "skills", d, "SKILL.md"))) files.push(path.join("skills", d, "SKILL.md"));
  const bad = [];
  for (const f of files) {
    const txt = fs.readFileSync(path.join(root, f), "utf8");
    const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) { bad.push(`${f}: no frontmatter`); continue; }
    if (!/^description:/m.test(m[1])) bad.push(`${f}: no description`);
    for (const ln of m[1].split(/\r?\n/)) {
      const kv = ln.match(/^([\w-]+):\s*(.*)$/);
      if (!kv || !kv[2]) continue;
      const v = kv[2];
      if (/^["']/.test(v)) continue;
      if (/: |\s#/.test(v) || /^[&*!|>%@`{[\]]/.test(v)) bad.push(`${f}: "${kv[1]}" must be quoted (contains ": ", " #" or starts with a YAML indicator)`);
    }
  }
  if (bad.length) { console.error("Invalid frontmatter:\n  " + bad.join("\n  ")); process.exit(1); }
}

/** Claude Code commands become skills for clients that have no command files (Antigravity, Copilot prompt files):
 *  same instructions, the arguments are whatever the user wrote after the slash command. */
function commandAsSkill(file, delegation) {
  const txt = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const m = txt.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const name = path.basename(file, ".md");
  const desc = (m[1].match(/^description:\s*(.*)$/m) || [, '""'])[1];
  const body = m[2].replace(/\$ARGUMENTS/g, "whatever the user wrote after /" + name + " (may be empty)");
  return { name, desc, body: body.trimEnd() + "\n\n" + delegation + "\n" };
}

const DELEGATION_AGY = "## Specialist agents in this client\nThe specialists (gf-*) are the agents of the game-forge plugin. Where the playbook says to run an agent with the Agent tool, start it as a subagent with that agent. If a subagent cannot be started, read its instructions in .agents/plugins/game-forge/agents/<name>.md and do that phase yourself, then continue. Ask the user questions as a short numbered list.";
const DELEGATION_COPILOT = "## Specialist agents in this client\nThe playbooks are in .claude/skills/<skill>/SKILL.md and the specialists in .github/agents/<name>.agent.md. Where the playbook says to run an agent with the Agent tool, run it as a subagent (runSubagent) with those instructions if available; otherwise read the agent file and do that phase yourself, then continue. Ask the user questions as a short numbered list.";

function assembleClients() {
  // Antigravity: workspace plugin (.agents/plugins/game-forge: agents, skills; mcp_config.json is written per project) + the commands as workspace skills
  const agy = path.join(root, "dist/agy");
  fs.rmSync(agy, { recursive: true, force: true });
  copyDir(path.join(root, "agents"), path.join(agy, "plugin", "agents"));
  copyDir(path.join(root, "skills"), path.join(agy, "plugin", "skills"));
  // Copilot (VS Code): prompt files for the slash commands + custom agents
  const cop = path.join(root, "dist/copilot");
  fs.rmSync(cop, { recursive: true, force: true });
  fs.mkdirSync(path.join(cop, "prompts"), { recursive: true });
  fs.mkdirSync(path.join(cop, "agents"), { recursive: true });
  for (const f of fs.readdirSync(path.join(root, "commands")).filter((f) => f.endsWith(".md"))) {
    const a = commandAsSkill(path.join(root, "commands", f), DELEGATION_AGY);
    // slash commands: Antigravity expands /<name> only for workspace skills (.agents/skills), not plugin skills
    fs.mkdirSync(path.join(agy, "skills", a.name), { recursive: true });
    fs.writeFileSync(path.join(agy, "skills", a.name, "SKILL.md"), `---\nname: ${a.name}\ndescription: ${a.desc}\n---\n${a.body}`);
    const c = commandAsSkill(path.join(root, "commands", f), DELEGATION_COPILOT);
    fs.writeFileSync(path.join(cop, "prompts", `${c.name}.prompt.md`), `---\ndescription: ${c.desc}\nagent: agent\n---\n${c.body.replace(/the `([\w-]+)` skill/g, "the $1 skill (.claude/skills/$1/SKILL.md)")}`);
  }
  for (const f of fs.readdirSync(path.join(root, "agents")).filter((f) => f.endsWith(".md"))) {
    const txt = fs.readFileSync(path.join(root, "agents", f), "utf8").replace(/\r\n/g, "\n").replace(/^(---\n[\s\S]*?)\nmodel:[^\n]*/, "$1").replace(/^(---\n[\s\S]*?)\ntools:[^\n]*/, "$1");
    fs.writeFileSync(path.join(cop, "agents", f.replace(/\.md$/, ".agent.md")), txt);
  }
}

function assemble() {
  checkFrontmatter();
  copyDir(path.join(root, "python"), path.join(root, "dist/python"));
  copyDir(path.join(root, "skills"), path.join(root, "dist/skills"));
  for (const d of ["agents", "commands"]) {
    fs.rmSync(path.join(root, "dist", d), { recursive: true, force: true });
    copyDir(path.join(root, d), path.join(root, "dist", d));
  }
  // Claude Code plugin
  const plug = path.join(root, "plugin");
  for (const d of ["servers", "python", "skills", "agents", "commands"]) fs.rmSync(path.join(plug, d), { recursive: true, force: true });
  copyDir(path.join(root, "dist/servers"), path.join(plug, "servers"));
  copyDir(path.join(root, "python"), path.join(plug, "python"));
  copyDir(path.join(root, "skills"), path.join(plug, "skills"));
  copyDir(path.join(root, "agents"), path.join(plug, "agents"));
  copyDir(path.join(root, "commands"), path.join(plug, "commands"));
  assembleClients();
  console.log("assembled dist/, plugin/ and client integrations");
}

if (watch) {
  for (const cfg of [serverBuild, extBuild, webBuild]) (await esbuild.context(cfg)).watch();
} else {
  await Promise.all([esbuild.build(serverBuild), esbuild.build(extBuild), esbuild.build(webBuild)]);
  assemble();
}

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
  console.log("assembled dist/ and plugin/");
}

if (watch) {
  for (const cfg of [serverBuild, extBuild, webBuild]) (await esbuild.context(cfg)).watch();
} else {
  await Promise.all([esbuild.build(serverBuild), esbuild.build(extBuild), esbuild.build(webBuild)]);
  assemble();
}

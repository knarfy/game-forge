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

function assemble() {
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

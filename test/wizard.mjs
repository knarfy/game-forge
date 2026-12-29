// New Game wizard test: renders the real webview HTML in headless Edge/Chrome, fills it in like a user,
// captures the message it posts, then runs it through normalizeBrief + saveBrief + checkBrief.
// Usage: node test/wizard.mjs <outDir> [--lang es|en]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), "gf_wizard_test"));
const lang = process.argv.includes("--lang") ? process.argv[process.argv.indexOf("--lang") + 1] : "es";
try { fs.rmSync(out, { recursive: true, force: true }); } catch { /* a previous browser still holds files */ }
fs.mkdirSync(out, { recursive: true });
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failures++; };

// 1. bundle wizard.ts + brief.ts with a stub "vscode" module
const entry = path.join(out, "entry.ts");
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
fs.writeFileSync(entry, `export { html, wizardState } from ${JSON.stringify(path.join(root, "src/extension/wizard.ts"))};\nexport { normalizeBrief, saveBrief, checkBrief, briefMarkdown } from ${JSON.stringify(path.join(root, "src/core/brief.ts"))};\n`);
const bundle = path.join(out, "bundle.mjs");
await esbuild.build({
  entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: bundle, logLevel: "error",
  plugins: [{ name: "vscode-stub", setup(b) { b.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "stub" })); b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const window={}, commands={}, env={language:'es'}, ViewColumn={One:1}, Uri={file:(p)=>({fsPath:p})};", loader: "js" })); } }],
});
const W = await import(pathToFileURL(bundle).href);

// 2. page with a fake acquireVsCodeApi that records messages
const game = path.join(out, "game");
const state = W.wizardState(lang, game, { godot: true, unity: true, unreal: false }, null, false);
const nonce = "testnonce";
let page = W.html({}, nonce, state);
page = page.replace("<script nonce", `<script nonce="${nonce}">window.__msgs=[];window.acquireVsCodeApi=()=>({postMessage:(m)=>window.__msgs.push(m)});</script><script nonce`);
// minimal VS Code dark theme variables so the screenshot looks like the editor
page = page.replace("<style>", `<style>:root{--vscode-font-family:Segoe UI,sans-serif;--vscode-foreground:#cccccc;--vscode-editor-background:#1f1f1f;--vscode-panel-border:#3c3c3c;--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-focusBorder:#0078d4;--vscode-list-activeSelectionBackground:#04395e;--vscode-list-activeSelectionForeground:#ffffff;--vscode-button-background:#0078d4;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:#313131;--vscode-button-secondaryForeground:#ccc;--vscode-textBlockQuote-background:#2b2b2b;--vscode-editorWarning-foreground:#cca700;--vscode-errorForeground:#f85149}</style><style>`);
const pageFile = path.join(out, "wizard.html");
fs.writeFileSync(pageFile, page);

// 3. headless browser over CDP
const browsers = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"];
const exe = browsers.find((b) => fs.existsSync(b));
if (!exe) { console.log("SKIP  no Edge/Chrome found"); process.exit(0); }
const port = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "gf_wizard_profile_"));
const killBrowser = () => { if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(br.pid), "/T", "/F"], { stdio: "ignore" }); else br.kill(); setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* still closing */ } }, 500); };
const br = spawn(exe, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, "--window-size=1280,900", "--no-first-run", "--disable-gpu", pathToFileURL(pageFile).href], { stdio: "ignore" });
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  await new Promise((r) => setTimeout(r, 200));
  try { const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const t = tabs.find((x) => x.type === "page"); if (t) ws = t.webSocketDebuggerUrl; } catch { /* not up yet */ }
}
if (!ws) { killBrowser(); throw new Error("browser did not start"); }
const sock = new WebSocket(ws);
await new Promise((r) => sock.addEventListener("open", r));
let id = 0; const pending = new Map();
sock.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); sock.send(JSON.stringify({ id: i, method, params })); });
const js = async (expr) => { const r = await cdp("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
const shot = async (name) => { const r = await cdp("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(out, name), Buffer.from(r.result.data, "base64")); };
await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await new Promise((r) => setTimeout(r, 500));

// helpers inside the page
await js(`window.T=(sel,txt)=>[...document.querySelectorAll(sel)].find(e=>e.textContent.trim().startsWith(txt));
window.clickOpt=(txt)=>{const e=T('.opt',txt);if(!e)throw new Error('no option '+txt);e.click()};
window.fill=(label,val)=>{const q=[...document.querySelectorAll('.q')].find(q=>q.querySelector('label').textContent.startsWith(label));if(!q)throw new Error('no question '+label);const i=q.querySelector('input,textarea');i.value=val;i.dispatchEvent(new Event('input'))};
window.next=()=>document.getElementById('next').click();`);

const es = lang === "es";
ok((await js("document.querySelectorAll('nav button').length")) === 9, "9 steps in the sidebar (8 + summary)");
ok((await js("T('.opt','Unreal').textContent")).includes(es ? "no detectado" : "not detected"), "engine not installed is marked");
await shot("01_engine.png");
await js(`fill('${es ? "Título provisional" : "Working title"}','La Conservera'); clickOpt('Godot'); next()`);
await js(`clickOpt('${es ? "Aventura" : "Adventure"}'); clickOpt('${es ? "Cozy" : "Cozy"}'); clickOpt('Incremental'); fill('${es ? "Otro género" : "Another genre"}','con toques de gestión'); clickOpt('3D'); clickOpt('${es ? "Tercera persona" : "Third person"}')`);
await shot("02_game.png");
await js("next()");
await js(`fill('${es ? "Ambientación" : "Setting"}','Un pueblo pesquero de la costa gallega en los años 50'); clickOpt('${es ? "Melancólico" : "Melancholic"}'); clickOpt('${es ? "Esperanzador" : "Hopeful"}'); clickOpt('${es ? "Estilizado" : "Stylized"}'); next()`);
await js(`fill('${es ? "La idea" : "Premise"}','La conservera cierra y Rosa hereda la furgoneta de reparto de su padre.'); fill('${es ? "Protagonista" : "Protagonist"}','Rosa, 34 años, repartidora'); next()`);
await js(`fill('${es ? "Cosas que tienen" : "Things that must"}','Una tienda donde comprar y vender\\nUna furgoneta de reparto que se pueda conducir\\n\\n'); next()`);
await js(`fill('${es ? "Cosas que el juego" : "Things the game"}','zombis\\nmicropagos'); next()`);
await shot("06_avoid_done.png");
// languages: defaults to es,en; add French, then remove it again
await js(`clickOpt('${es ? "Francés" : "French"}')`);
ok((await js("document.querySelectorAll('.opt.on').length")) >= 3, "multi choice toggles on");
await js(`clickOpt('${es ? "Francés" : "French"}'); clickOpt('${es ? "Solo frases clave" : "Key lines only"}'); next(); next()`);
const summary = await js("document.querySelector('main').innerText");
await shot("09_summary.png");
ok(summary.includes("La Conservera") && summary.includes("Godot"), "summary shows fixed answers");
ok(summary.includes(es ? "Duración" : "Length"), "summary lists questions left to the studio");
await js("document.getElementById('finish').click()");
const msgs = await js("window.__msgs");
sock.close();
killBrowser();
const fin = msgs.find((m) => m.type === "finish");
ok(!!fin && fin.launch === true && fin.folder === game, "finish posts answers, folder and launch:true");

// 4. the extension side: normalize, save, audit
const { brief, errors } = W.normalizeBrief(fin.answers, "wizard");
ok(errors.length === 0, `answers validate (${errors.join("; ") || "no errors"})`);
ok(brief.engine === "godot" && brief.genre?.join() === "adventure,cozy,incremental" && brief.genre_other === "con toques de gestión" && brief.camera === "third_person", "single and multi choices kept");
ok(brief.must_have?.length === 2 && brief.avoid?.join() === "zombis,micropagos", "lists split per line, blank lines dropped");
ok(JSON.stringify(brief.languages) === JSON.stringify(es ? ["es", "en"] : ["en", "es"]), "default languages kept after toggling French on and off");
ok(!brief.length && !brief.audience, "unanswered questions stay open");
fs.mkdirSync(game, { recursive: true });
const saved = W.saveBrief(game, brief);
const md = fs.readFileSync(path.join(game, "docs", "00_brief.md"), "utf8");
ok(saved.config.engine === "godot" && saved.config.name === "La Conservera", "config gets engine and title");
ok(md.includes("## Binding decisions") && md.includes("Una furgoneta de reparto que se pueda conducir") && md.includes("## Left to the studio"), "00_brief.md written with binding and open sections");
fs.mkdirSync(path.join(game, "assets", "dialogue"), { recursive: true });
fs.writeFileSync(path.join(game, "assets", "dialogue", "a.json"), JSON.stringify({ id: "a", nodes: [{ id: "n", text: { es: "Compra el pack de micropagos.", en: "Buy the pack." } }] }));
const f = W.checkBrief(game);
ok(f.some((x) => x.rule === "brief-excluded" && x.severity === "error"), "excluded term in dialogue is an error");
// documents: rule lines (also wrapped negative prompts) are not uses; a use under another heading is
fs.mkdirSync(path.join(game, "docs"), { recursive: true });
fs.writeFileSync(path.join(game, "docs", "07_storyboard.md"), ["# Board", "- Shared negative prompt for every panel: \"neon, rainbow,", "  glow, cartoon, anime,", "  plastic surfaces, zombis, gore\".", "", "## Not this", "- Nada de micropagos.", "## Shop", "La tienda vende micropagos de monedas."].join("\n"));
const d = W.checkBrief(game).filter((x) => x.file === "docs/07_storyboard.md");
ok(d.length === 1 && d[0].line === 9, `wrapped negative prompt and "not this" list ignored, real use flagged (${d.map((x) => x.line).join(",") || "none"})`);

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASSED");
console.log(`screenshots: ${out}`);
setTimeout(() => process.exit(failures ? 1 : 0), 800);

import * as vscode from "vscode";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { QUESTIONS, STEPS, DECIDE, normalizeBrief, saveBrief, loadBrief, type GameBrief } from "../core/brief.js";

/** New Game wizard: a webview that asks the client what they want (engine, type of game, theme, lore, must-haves,
 *  exclusions, languages, checkpoints), writes docs/00_brief.json, sets the folder up for Claude Code and starts /new-game. */

const PENDING = "gameforge.pendingNewGame";
export type SetupFn = (root: string, opts: { name: string; engine: string; languages: string[] }) => void;
export type DetectFn = () => Record<"godot" | "unity" | "unreal", boolean>;

const T = {
  en: {
    title: "New game", intro: "Answer what matters to you and leave the rest to the studio. Every question can be left as \"Studio decides\".",
    decide: "Studio decides", installed: "installed", missing: "not detected", back: "Back", next: "Next", summary: "Summary",
    folder: "Game folder", folderHint: "The studio writes the engine project, assets and documents here.", choose: "Choose folder...", newFolder: "New folder name",
    finish: "Create game", saveOnly: "Save brief only", fixed: "You decided", open: "Left to the studio", none: "Nothing yet",
    launchNote: "Next you choose the chat that runs the studio (Claude Code, Copilot or Antigravity); /new-game works in all of them.", existing: "This folder already has a brief: your previous answers are loaded.",
    errors: "Fix these answers", needFolder: "Choose a folder for the game first.", nonEmpty: "This folder is not empty. The studio will add its files next to the existing ones.",
    engineMissing: "This engine was not detected on this computer; set its path in Settings > Game Forge before building.", eg: "e.g.",
  },
  es: {
    title: "Nuevo juego", intro: "Responde a lo que te importe y deja el resto al estudio. Cualquier pregunta se puede dejar en \"Decide el estudio\".",
    decide: "Decide el estudio", installed: "instalado", missing: "no detectado", back: "Atrás", next: "Siguiente", summary: "Resumen",
    folder: "Carpeta del juego", folderHint: "Aquí el estudio guardará el proyecto del motor, los assets y los documentos.", choose: "Elegir carpeta...", newFolder: "Nombre de la carpeta nueva",
    finish: "Crear juego", saveOnly: "Solo guardar el brief", fixed: "Lo que has decidido", open: "Lo que decide el estudio", none: "Nada todavía",
    launchNote: "Después eliges el chat que llevará el estudio (Claude Code, Copilot o Antigravity); /new-game funciona en todos.", existing: "Esta carpeta ya tiene un brief: se han cargado tus respuestas anteriores.",
    errors: "Corrige estas respuestas", needFolder: "Elige primero una carpeta para el juego.", nonEmpty: "Esta carpeta no está vacía. El estudio añadirá sus archivos junto a los que ya hay.",
    engineMissing: "Este motor no se ha detectado en el equipo; indica su ruta en Ajustes > Game Forge antes de construir.", eg: "Ej.:",
  },
};

export function registerWizard(ctx: vscode.ExtensionContext, setup: SetupFn, detect: DetectFn): void {
  ctx.subscriptions.push(vscode.commands.registerCommand("gameforge.newGame", () => openWizard(ctx, setup, detect)));
  // the wizard may have opened a new folder (window reload): continue with /new-game there
  const pending = ctx.globalState.get<{ root: string; at: number }>(PENDING);
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (pending && root && samePath(pending.root, root) && Date.now() - pending.at < 10 * 60_000) {
    void ctx.globalState.update(PENDING, undefined);
    setTimeout(() => void launchStudio(root), 1500);
  }
}

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** State the webview starts from (exported for the test harness). */
export function wizardState(lang: "en" | "es", folder: string, engines: Record<string, boolean>, prev: GameBrief | null, nonEmpty: boolean) {
  const defaults: Partial<GameBrief> = prev || { languages: lang === "es" ? ["es", "en"] : ["en", "es"], autonomy: "ask_concept", providers: "free" };
  return { lang, t: T[lang], decide: DECIDE, steps: STEPS, questions: QUESTIONS, engines, folder, hasBrief: !!prev, answers: defaults, nonEmpty };
}

function openWizard(ctx: vscode.ExtensionContext, setup: SetupFn, detect: DetectFn): void {
  const lang: "en" | "es" = vscode.env.language.toLowerCase().startsWith("es") ? "es" : "en";
  const t = T[lang];
  const panel = vscode.window.createWebviewPanel("gameforge.newGame", t.title, vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  let engines = { godot: false, unity: false, unreal: false };
  try { engines = detect(); } catch { /* show all as not detected */ }
  const prev = root ? loadBrief(root) : null;
  const state = wizardState(lang, root || "", engines, prev, root ? isNonEmpty(root) : false);
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  panel.webview.html = html(panel.webview, nonce, state);

  panel.webview.onDidReceiveMessage(async (m: { type: string; answers?: Record<string, unknown>; folder?: string; newName?: string; launch?: boolean }) => {
    if (m.type === "pickFolder") {
      const pick = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: t.choose });
      if (pick?.[0]) {
        const f = pick[0].fsPath;
        void panel.webview.postMessage({ type: "folder", folder: f, nonEmpty: isNonEmpty(f), brief: loadBrief(f) });
      }
      return;
    }
    if (m.type !== "finish") return;
    const { brief, errors } = normalizeBrief(m.answers || {}, "wizard");
    if (errors.length) { void panel.webview.postMessage({ type: "errors", errors }); return; }
    let folder = m.folder || "";
    if (!folder) { void panel.webview.postMessage({ type: "errors", errors: [t.needFolder] }); return; }
    if (m.newName) {
      const safe = m.newName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").trim();
      if (safe) folder = path.join(folder, safe);
    }
    try {
      fs.mkdirSync(folder, { recursive: true });
      const engine = brief.engine || "godot";
      setup(folder, { name: brief.name || path.basename(folder), engine, languages: brief.languages?.length ? brief.languages : ["en", "es"] });
      saveBrief(folder, brief);
    } catch (e) {
      void panel.webview.postMessage({ type: "errors", errors: [String((e as Error).message || e)] });
      return;
    }
    panel.dispose();
    const here = root && samePath(root, folder);
    if (!m.launch) {
      void vscode.window.showInformationMessage(lang === "es" ? `Brief guardado en ${path.join(folder, "docs", "00_brief.md")}. Escribe /new-game en tu chat (Claude Code, Copilot o Antigravity) cuando quieras empezar.` : `Brief saved to ${path.join(folder, "docs", "00_brief.md")}. Type /new-game in your chat (Claude Code, Copilot or Antigravity) when you want to start.`);
      if (!here) await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(folder), { forceNewWindow: false });
      else void vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "docs", "00_brief.md")));
      return;
    }
    if (here) await launchStudio(folder);
    else {
      await ctx.globalState.update(PENDING, { root: folder, at: Date.now() });
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(folder), { forceNewWindow: false });
    }
  });
}

function isNonEmpty(dir: string): boolean {
  try { return fs.readdirSync(dir).some((n) => !n.startsWith(".")); } catch { return false; }
}

type ChatClient = "claude" | "copilot" | "antigravity-cli" | "antigravity" | "claude-cli";

/** Chats that can run the studio here. Antigravity's own IDE cannot be opened from another editor: it gets instructions. */
async function availableChats(): Promise<ChatClient[]> {
  const cmds = await vscode.commands.getCommands(true);
  const list: ChatClient[] = [];
  const inAntigravity = /antigravity/i.test(vscode.env.appName);
  if (cmds.includes("claude-vscode.editor.open")) list.push("claude");
  if (cmds.includes("workbench.action.chat.open") && !inAntigravity && vscode.extensions.getExtension("github.copilot-chat")) list.push("copilot");
  if (fs.existsSync(path.join(os.homedir(), ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy"))) list.push("antigravity-cli");
  list.push("antigravity");
  if (!cmds.includes("claude-vscode.editor.open")) list.push("claude-cli");
  return list;
}

/** Start a studio command (/new-game, /review-game ...) in the chat the user picks (setting gameforge.chat, or asked). */
export async function launchStudio(root: string, command = "/new-game"): Promise<void> {
  const es = vscode.env.language.toLowerCase().startsWith("es");
  const L = (en: string, sp: string) => (es ? sp : en);
  const chats = await availableChats();
  const pref = vscode.workspace.getConfiguration("gameforge").get<string>("chat", "ask") as ChatClient | "ask";
  let pick: ChatClient | undefined = pref !== "ask" && chats.includes(pref) ? pref : undefined;
  if (!pick) {
    const label: Record<ChatClient, [string, string]> = {
      claude: [L("Claude Code", "Claude Code"), L("Opens Claude Code with the command typed in", "Abre Claude Code con el comando ya escrito")],
      copilot: [L("GitHub Copilot", "GitHub Copilot"), L("Opens Copilot Chat in agent mode with the command", "Abre Copilot Chat en modo agente con el comando")],
      "antigravity-cli": [L("Antigravity (terminal)", "Antigravity (terminal)"), L("Starts the Antigravity CLI in this folder with the command", "Arranca el CLI de Antigravity en esta carpeta con el comando")],
      antigravity: [L("Antigravity (IDE) or another chat", "Antigravity (IDE) u otro chat"), L("Only prepare the folder and show what to type", "Solo prepara la carpeta y te dice qué escribir")],
      "claude-cli": [L("Claude Code (terminal)", "Claude Code (terminal)"), L("Runs the claude CLI in a terminal", "Ejecuta el CLI claude en un terminal")],
    };
    const r = await vscode.window.showQuickPick(chats.map((c) => ({ id: c, label: label[c][0], description: label[c][1] })), { title: L(`Which chat runs ${command}?`, `¿Qué chat lleva ${command}?`), placeHolder: L("Set gameforge.chat to skip this question", "Ajusta gameforge.chat para no volver a preguntar"), ignoreFocusOut: true });
    pick = r?.id ?? "antigravity";
  }
  if (pick === "claude") {
    try {
      await vscode.commands.executeCommand("claude-vscode.editor.open", undefined, command);
      void vscode.window.showInformationMessage(L(`Claude Code has ${command} typed in: press Enter to start the studio.`, `Claude Code tiene ${command} escrito: pulsa Enter para que empiece el estudio.`));
      return;
    } catch { pick = "claude-cli"; }
  }
  if (pick === "copilot") {
    try {
      await vscode.commands.executeCommand("workbench.action.chat.open", { query: command, mode: "agent", isPartialQuery: true });
      void vscode.window.showInformationMessage(L(`Copilot Chat has ${command} typed in: press Enter to start the studio.`, `Copilot Chat tiene ${command} escrito: pulsa Enter para que empiece el estudio.`));
      return;
    } catch { pick = "antigravity"; }
  }
  if (pick === "antigravity-cli") {
    // run agy as the terminal's process: no shell quoting differences between PowerShell, cmd and bash
    const agy = path.join(os.homedir(), ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy");
    vscode.window.createTerminal({ name: "Game Forge studio (Antigravity)", cwd: root, shellPath: agy, shellArgs: ["-i", command] }).show();
    return;
  }
  if (pick === "claude-cli") {
    const term = vscode.window.createTerminal({ name: "Game Forge studio", cwd: root });
    term.show();
    term.sendText(`claude "${command}"`);
    return;
  }
  void vscode.window.showInformationMessage(
    L(`The folder is ready. In Antigravity: open ${root}, start a NEW chat (it loads the Game Forge plugin when the chat starts) and type ${command}.`, `La carpeta está lista. En Antigravity: abre ${root}, empieza un chat NUEVO (el plugin de Game Forge se carga al empezar el chat) y escribe ${command}.`),
    { modal: true },
  );
}

export function html(w: { cspSource?: string }, nonce: string, state: unknown): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
:root{--gap:14px}
body{font:13px var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);margin:0}
.wrap{display:grid;grid-template-columns:220px 1fr;min-height:100vh}
nav{border-right:1px solid var(--vscode-panel-border);padding:20px 0}
nav h1{font-size:16px;font-weight:600;margin:0 20px 16px}
nav button{display:block;width:100%;text-align:left;background:none;border:0;color:var(--vscode-foreground);padding:8px 20px;cursor:pointer;font:inherit;opacity:.75}
nav button.on{opacity:1;background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
nav button .n{display:inline-block;width:20px;opacity:.6}
main{padding:24px 32px 90px;max-width:860px}
h2{font-size:18px;font-weight:600;margin:0 0 6px}
.intro{opacity:.8;margin:0 0 22px;line-height:1.5}
.q{margin:0 0 24px}
.q>label{display:block;font-weight:600;margin-bottom:4px}
.help{opacity:.7;margin:0 0 8px;font-size:12px}
.opts{display:flex;flex-wrap:wrap;gap:8px}
.opt{border:1px solid var(--vscode-panel-border);border-radius:4px;padding:7px 11px;cursor:pointer;background:var(--vscode-input-background);user-select:none;max-width:260px}
.opt small{display:block;opacity:.65;font-size:11px;margin-top:2px;line-height:1.35}
.opt.on{border-color:var(--vscode-focusBorder);background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
.opt.decide{font-style:italic}
.opt.off{opacity:.55}
input[type=text],textarea{width:100%;box-sizing:border-box;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,var(--vscode-panel-border));padding:7px 9px;font:inherit;border-radius:3px}
textarea{min-height:90px;resize:vertical}
.bar{position:fixed;left:220px;right:0;bottom:0;display:flex;gap:10px;justify-content:flex-end;padding:12px 32px;border-top:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background)}
button.b{border:0;padding:7px 16px;border-radius:3px;cursor:pointer;font:inherit;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
button.b.p{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
.note{border-left:3px solid var(--vscode-focusBorder);padding:8px 12px;margin:0 0 18px;background:var(--vscode-textBlockQuote-background)}
.warn{border-left-color:var(--vscode-editorWarning-foreground)}
.err{border-left-color:var(--vscode-errorForeground);color:var(--vscode-errorForeground)}
.sum h3{font-size:13px;margin:18px 0 6px}
.sum dl{display:grid;grid-template-columns:200px 1fr;gap:4px 14px;margin:0}
.sum dt{opacity:.7}.sum dd{margin:0;white-space:pre-wrap}
.row{display:flex;gap:8px;align-items:center}
.row input{flex:1}
</style></head><body>
<div class="wrap"><nav id="nav"></nav><main id="main"></main></div>
<div class="bar"><button class="b" id="back"></button><button class="b" id="next"></button><button class="b" id="save" hidden></button><button class="b p" id="finish" hidden></button></div>
<script nonce="${nonce}">
const S=${JSON.stringify(state).replace(/</g, "\\u003c")};
const vscode=acquireVsCodeApi();
const t=S.t, L=S.lang;
const A=Object.assign({},S.answers||{});
let folder=S.folder, nonEmpty=S.nonEmpty, newName="", errors=[], step=0;
const steps=[...S.steps.map(s=>({id:s.id,label:s.label[L]})),{id:"summary",label:t.summary}];
const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const isOpen=v=>v===undefined||v===""||v===S.decide||(Array.isArray(v)&&v.length===0);
function el(tag,attrs,...kids){const e=document.createElement(tag);for(const[k,v]of Object.entries(attrs||{})){if(k==="on")for(const[ev,f]of Object.entries(v))e.addEventListener(ev,f);else if(k==="cls")e.className=v;else e.setAttribute(k,v)}for(const k of kids.flat())if(k!=null)e.append(k.nodeType?k:document.createTextNode(k));return e}
function navRender(){const n=document.getElementById("nav");n.replaceChildren(el("h1",{},t.title),...steps.map((s,i)=>el("button",{cls:i===step?"on":"",on:{click:()=>{step=i;render()}}},el("span",{cls:"n"},String(i+1)),s.label)))}
function choice(q,c,on,toggle){const engMissing=q.id==="engine"&&!S.engines[c.id];return el("div",{cls:"opt"+(on?" on":"")+(engMissing?" off":""),on:{click:toggle},title:engMissing?t.engineMissing:""},c.label[L]+(q.id==="engine"?" ("+(S.engines[c.id]?t.installed:t.missing)+")":""),c.hint?el("small",{},c.hint[L]):null)}
function question(q){
  const box=el("div",{cls:"q"},el("label",{},q.label[L]));
  if(q.help)box.append(el("p",{cls:"help"},q.help[L]));
  if(q.kind==="single"||q.kind==="multi"){
    const opts=el("div",{cls:"opts"});
    const cur=A[q.id];
    opts.append(el("div",{cls:"opt decide"+(isOpen(cur)?" on":""),on:{click:()=>{delete A[q.id];render()}}},t.decide));
    for(const c of q.choices){
      const on=q.kind==="single"?cur===c.id:Array.isArray(cur)&&cur.includes(c.id);
      opts.append(choice(q,c,on,()=>{
        if(q.kind==="single")A[q.id]=c.id;
        else{let a=Array.isArray(cur)?[...cur]:[];a=a.includes(c.id)?a.filter(x=>x!==c.id):[...a,c.id];if(q.max&&a.length>q.max)a=a.slice(a.length-q.max);if(a.length)A[q.id]=a;else delete A[q.id]}
        render()}));
    }
    box.append(opts);
    if(q.id==="engine"&&A.engine&&!S.engines[A.engine])box.append(el("p",{cls:"note warn"},t.engineMissing));
  }else{
    const v=q.kind==="list"?(A[q.id]||[]).join("\\n"):(A[q.id]||"");
    const ph=q.placeholder?(t.eg+(q.kind==="list"?"\\n":" ")+q.placeholder[L]):t.decide;
    const inp=q.kind==="text"?el("input",{type:"text",maxlength:String(q.max||300),placeholder:ph}):el("textarea",{maxlength:String((q.max||40)*(q.kind==="list"?200:1)),placeholder:ph});
    inp.value=v;
    inp.addEventListener("input",()=>{const s=inp.value;if(q.kind==="list"){const a=s.split("\\n").map(x=>x.trim()).filter(Boolean);if(a.length)A[q.id]=a;else delete A[q.id]}else if(s.trim())A[q.id]=s;else delete A[q.id]});
    box.append(inp);
  }
  return box;
}
function display(q,v){if(q.kind==="list")return v.join("\\n");if(q.kind==="multi")return v.map(id=>(q.choices.find(c=>c.id===id)||{label:{[L]:id}}).label[L]).join(", ");if(q.kind==="single")return(q.choices.find(c=>c.id===v)||{label:{[L]:v}}).label[L];return v}
function summary(){
  const m=el("div",{cls:"sum"},el("h2",{},t.summary));
  const fixed=el("dl"),open=[];
  const short=q=>q.label[L].replace(/\s*\((up to \d+|hasta \d+|one per line|una por línea)\)/i,"");
  for(const q of S.questions){const v=A[q.id];if(isOpen(v))open.push(short(q));else fixed.append(el("dt",{},short(q)),el("dd",{},display(q,v)))}
  m.append(el("h3",{},t.fixed),fixed.children.length?fixed:el("p",{},t.none),el("h3",{},t.open),el("p",{},open.length?open.join(" · "):t.none));
  m.append(el("h3",{},t.folder),el("p",{cls:"help"},t.folderHint));
  const fi=el("input",{type:"text",readonly:"readonly"});fi.value=folder;
  m.append(el("div",{cls:"row"},fi,el("button",{cls:"b",on:{click:()=>vscode.postMessage({type:"pickFolder"})}},t.choose)));
  if(folder&&nonEmpty){
    m.append(el("p",{cls:"note warn"},t.nonEmpty));
    const ni=el("input",{type:"text",placeholder:t.newFolder});ni.value=newName;ni.addEventListener("input",()=>{newName=ni.value});
    m.append(el("p",{cls:"help"},t.newFolder),ni);
  }
  m.append(el("p",{cls:"note"},t.launchNote));
  return m;
}
function render(){
  navRender();
  const main=document.getElementById("main");main.replaceChildren();
  if(errors.length)main.append(el("div",{cls:"note err"},el("b",{},t.errors),el("ul",{},errors.map(e=>el("li",{},e)))));
  const s=steps[step];
  if(s.id==="summary")main.append(summary());
  else{
    if(step===0){main.append(el("h2",{},t.title),el("p",{cls:"intro"},t.intro));if(S.hasBrief)main.append(el("p",{cls:"note"},t.existing))}
    else main.append(el("h2",{},s.label));
    for(const q of S.questions.filter(q=>q.step===s.id))main.append(question(q));
  }
  const last=step===steps.length-1;
  const b=document.getElementById("back"),n=document.getElementById("next"),f=document.getElementById("finish"),sv=document.getElementById("save");
  b.textContent=t.back;b.disabled=step===0;n.textContent=t.next;n.hidden=last;f.textContent=t.finish;f.hidden=!last;sv.textContent=t.saveOnly;sv.hidden=!last;
  window.scrollTo(0,0);
}
document.getElementById("back").onclick=()=>{if(step>0){step--;render()}};
document.getElementById("next").onclick=()=>{if(step<steps.length-1){step++;render()}};
const finish=launch=>{errors=[];vscode.postMessage({type:"finish",answers:A,folder,newName:nonEmpty?newName:"",launch})};
document.getElementById("finish").onclick=()=>finish(true);
document.getElementById("save").onclick=()=>finish(false);
window.addEventListener("message",e=>{const m=e.data;
  if(m.type==="folder"){folder=m.folder;nonEmpty=m.nonEmpty;if(m.brief){for(const k of Object.keys(A))delete A[k];Object.assign(A,m.brief);S.hasBrief=true}render()}
  if(m.type==="errors"){errors=m.errors;render()}
});
render();
</script></body></html>`;
}

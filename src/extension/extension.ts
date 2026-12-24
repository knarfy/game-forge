import * as vscode from "vscode";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { loadConfig, saveConfig, configPath, DEFAULT_CONFIG, ASSET_DIRS, keysFile, readManifest, getKey, type ManifestEntry, type Engine } from "../core/project.js";
import { detectTools } from "../core/system.js";
import { ADDONS, addonStatus, installScript, gfToolsDir } from "../core/addons.js";
import { registerWizard } from "./wizard.js";

const SERVERS: { id: string; label: string }[] = [
  { id: "engine", label: "Game Forge · Project & Engines" },
  { id: "audio", label: "Game Forge · Audio (music, voices, SFX)" },
  { id: "model3d", label: "Game Forge · 3D (Blender)" },
  { id: "image", label: "Game Forge · Images" },
  { id: "dialogue", label: "Game Forge · Dialogue" },
];

let output: vscode.OutputChannel;

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function toolEnv(): Record<string, string> {
  const c = vscode.workspace.getConfiguration("gameforge");
  const env: Record<string, string> = {};
  const map: Record<string, string> = { blenderPath: "GAMEFORGE_BLENDER", godotPath: "GAMEFORGE_GODOT", unityPath: "GAMEFORGE_UNITY", unrealPath: "GAMEFORGE_UNREAL", pythonPath: "GAMEFORGE_PYTHON" };
  for (const [k, e] of Object.entries(map)) {
    const v = c.get<string>(k);
    if (v) env[e] = v;
  }
  return env;
}

export function activate(ctx: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("Game Forge");
  const serversDir = path.join(ctx.extensionPath, "dist", "servers");
  const version = (ctx.extension.packageJSON as { version: string }).version;
  try { syncRuntime(ctx, version); } catch (e) { output.appendLine(`Runtime sync failed: ${e}`); }

  // ---------------------------------------------------------------- MCP servers for VS Code agents (Copilot etc.)
  const changed = new vscode.EventEmitter<void>();
  ctx.subscriptions.push(changed);
  if (vscode.lm?.registerMcpServerDefinitionProvider) {
    ctx.subscriptions.push(
      vscode.lm.registerMcpServerDefinitionProvider("gameforge.servers", {
        onDidChangeMcpServerDefinitions: changed.event,
        provideMcpServerDefinitions: () => {
          const root = workspaceRoot();
          return SERVERS.map((s) => {
            const def = new vscode.McpStdioServerDefinition(s.label, process.execPath, [path.join(serversDir, `${s.id}.mjs`)], { ELECTRON_RUN_AS_NODE: "1", ...(root ? { GAMEFORGE_PROJECT: root } : {}), ...toolEnv() }, version);
            if (root) def.cwd = vscode.Uri.file(root);
            return def;
          });
        },
      }),
    );
  }
  ctx.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => changed.fire()));
  ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("gameforge") && changed.fire()));

  // ---------------------------------------------------------------- commands
  ctx.subscriptions.push(
    vscode.commands.registerCommand("gameforge.initProject", () => initProject(ctx)),
    vscode.commands.registerCommand("gameforge.setApiKey", setApiKey),
    vscode.commands.registerCommand("gameforge.checkEnvironment", checkEnvironment),
    vscode.commands.registerCommand("gameforge.installMusicGen", installLocalAI),
    vscode.commands.registerCommand("gameforge.installAudio", installAudioEngines),
  );

  registerWizard(ctx, (root, o) => setupProject(ctx, root, o), () => {
    const prev = { ...process.env };
    Object.assign(process.env, toolEnv());
    try { const t = detectTools(); return { godot: !!t.godot, unity: !!t.unity, unreal: !!t.unreal }; } finally { for (const k of Object.keys(toolEnv())) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  });

  // ---------------------------------------------------------------- assets view
  const tree = new AssetsProvider();
  ctx.subscriptions.push(vscode.window.registerTreeDataProvider("gameforge.assets", tree));
  ctx.subscriptions.push(vscode.commands.registerCommand("gameforge.refreshAssets", () => tree.refresh()));
  const watcher = vscode.workspace.createFileSystemWatcher("**/assets/manifest.json");
  watcher.onDidChange(() => tree.refresh());
  watcher.onDidCreate(() => tree.refresh());
  ctx.subscriptions.push(watcher);

  // ---------------------------------------------------------------- 3D viewer
  ctx.subscriptions.push(vscode.window.registerCustomEditorProvider("gameforge.modelViewer", new ModelViewerProvider(ctx), { supportsMultipleEditorsPerDocument: true, webviewOptions: { retainContextWhenHidden: true } }));
}

export function deactivate(): void {}

// ==================================================================== init

async function initProject(ctx: vscode.ExtensionContext): Promise<void> {
  const root = workspaceRoot();
  if (!root) {
    vscode.window.showErrorMessage("Open a folder for your game first.");
    return;
  }
  const engine = await vscode.window.showQuickPick(
    [
      { label: "godot", description: "Godot 4 — glb models, ogg audio, GDScript runtime" },
      { label: "unity", description: "Unity 6 — fbx models, C# runtime" },
      { label: "unreal", description: "Unreal Engine 5 — fbx/wav, Python import, C++ runtime" },
    ],
    { title: "Game Forge: engine for this game" },
  );
  if (!engine) return;
  const name = await vscode.window.showInputBox({ title: "Game name", value: path.basename(root) });
  if (!name) return;
  const langs = await vscode.window.showInputBox({ title: "Languages (comma separated ISO codes)", value: "en,es" });
  setupProject(ctx, root, { name, engine: engine.label, languages: (langs || "en,es").split(",").map((s) => s.trim()).filter(Boolean) });
  vscode.window.showInformationMessage(`Game Forge ready for "${name}" (${engine.label}). Claude Code: .mcp.json, .claude/skills, .claude/agents and /new-game written. Ask the agent to "create the ${engine.label} project" or run "Game Forge: New Game" to describe your game.`);
}

/** Config, asset folders, .mcp.json, skills, agents, /new-game and CLAUDE.md for a game folder. Used by Initialize and by the New Game wizard. */
function setupProject(ctx: vscode.ExtensionContext, root: string, o: { name: string; engine: string; languages: string[] }): void {
  const name = o.name;
  const cfg = fs.existsSync(configPath(root)) ? loadConfig(root) : structuredClone(DEFAULT_CONFIG);
  cfg.name = name;
  cfg.engine = o.engine as Engine;
  cfg.languages = o.languages.length ? o.languages : ["en", "es"];
  if (!getKey("openai")) cfg.providers.image = "sdxl";
  Object.assign(process.env, toolEnv());
  const tools = detectTools(cfg);
  cfg.tools = Object.fromEntries(Object.entries({ blender: tools.blender, godot: tools.godot, unity: tools.unity, unreal: tools.unreal, ffmpeg: tools.ffmpeg, python: tools.python }).filter(([, v]) => !!v)) as GameForgeTools;
  saveConfig(root, cfg);
  for (const d of Object.values(ASSET_DIRS)) fs.mkdirSync(path.join(root, cfg.assetsDir, d), { recursive: true });

  // Claude Code: project MCP config + skills
  // stable copy in ~/.gameforge/runtime so .mcp.json survives extension updates (the extension dir is versioned)
  const serversDir = path.join(runtimeDir(), "servers");
  const mcpPath = path.join(root, ".mcp.json");
  const mcp = fs.existsSync(mcpPath) ? JSON.parse(fs.readFileSync(mcpPath, "utf8")) : { mcpServers: {} };
  mcp.mcpServers = mcp.mcpServers || {};
  for (const s of SERVERS) mcp.mcpServers[`gameforge-${s.id}`] = { command: "node", args: [path.join(serversDir, `${s.id}.mjs`)], env: { GAMEFORGE_PROJECT: root } };
  fs.writeFileSync(mcpPath, JSON.stringify(mcp, null, 2) + "\n");
  copyDir(path.join(ctx.extensionPath, "dist", "skills"), path.join(root, ".claude", "skills"));
  // studio agents + /new-game command
  copyDir(path.join(ctx.extensionPath, "dist", "agents"), path.join(root, ".claude", "agents"));
  copyDir(path.join(ctx.extensionPath, "dist", "commands"), path.join(root, ".claude", "commands"));
  const claudeMd = path.join(root, "CLAUDE.md");
  if (!fs.existsSync(claudeMd)) {
    fs.writeFileSync(claudeMd, `# ${name}\n\nGame built with Game Forge (engine: ${cfg.engine}, languages: ${cfg.languages.join(", ")}).\n\n- Config: gameforge.config.json — generated assets: ${cfg.assetsDir}/ (manifest.json) — engine project: ${cfg.engineProjectDir}/\n- The client's brief is docs/00_brief.md (binding decisions; brief_get). Never contradict it.\n- Use the gameforge-* MCP tools and the game-forge skills to create music, voices, SFX, art, 3D models and dialogue, then engine_import_assets.\n- Keep every player-facing text in all languages.\n- To make a whole game, run /new-game (studio agents in .claude/agents, playbook in the game-studio skill). Follow docs/QUALITY_BAR.md: no emojis, no primitive stand-in characters (use model_human), no placeholder text, run quality_audit before calling anything done.\n- Godot scenes: change them with scene_edit and the scene tools; never edit scenes/generated/ (put hand edits in the inherited scenes/<name>.tscn).${process.platform === "win32" ? "\n- This is Windows: the Python command is `python` (not python3); prefer the Game Forge tools to ad-hoc scripts." : ""}\n`);
  }
}

type GameForgeTools = NonNullable<ReturnType<typeof loadConfig>["tools"]>;

function runtimeDir(): string {
  return path.join(os.homedir(), ".gameforge", "runtime");
}

/** Mirror dist/servers + dist/python to ~/.gameforge/runtime when the extension version changes. */
function syncRuntime(ctx: vscode.ExtensionContext, version: string): void {
  const dst = runtimeDir();
  const stamp = path.join(dst, "version.txt");
  const dev = ctx.extensionMode === vscode.ExtensionMode.Development;
  if (!dev && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === version) return;
  for (const sub of ["servers", "python"]) {
    const d = path.join(dst, sub);
    fs.rmSync(d, { recursive: true, force: true });
    copyDir(path.join(ctx.extensionPath, "dist", sub), d);
  }
  fs.writeFileSync(stamp, version);
  output.appendLine(`Game Forge runtime ${version} installed in ${dst}`);
}

function copyDir(src: string, dst: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// ==================================================================== keys & env

async function setApiKey(): Promise<void> {
  const p = await vscode.window.showQuickPick(
    [
      { label: "elevenlabs", description: "Voices, music, sound effects" },
      { label: "freesound", description: "Free sound library search (free key: freesound.org/apiv2/apply)" },
      { label: "openai", description: "Voices (gpt-4o-mini-tts), images (gpt-image)" },
      { label: "stability", description: "Stable Audio music, Stable Image" },
      { label: "meshy", description: "Text/Image to 3D" },
    ],
    { title: "Game Forge: provider" },
  );
  if (!p) return;
  const key = await vscode.window.showInputBox({ title: `${p.label} API key`, password: true, ignoreFocusOut: true });
  if (key === undefined) return;
  const f = keysFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const cur = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  if (key) cur[p.label] = key;
  else delete cur[p.label];
  fs.writeFileSync(f, JSON.stringify(cur, null, 2), { mode: 0o600 });
  vscode.window.showInformationMessage(`Game Forge: ${p.label} key ${key ? "saved" : "removed"} (${f}).`);
}

function checkEnvironment(): void {
  const root = workspaceRoot();
  const cfg = root ? loadConfig(root) : DEFAULT_CONFIG;
  const t = detectTools(cfg);
  output.clear();
  output.appendLine("Game Forge environment");
  output.appendLine("======================");
  for (const [k, v] of Object.entries(t)) output.appendLine(`${v ? "✔" : "✘"} ${k.padEnd(13)} ${v ?? "(not found)"}`);
  output.appendLine("");
  for (const k of ["elevenlabs", "openai", "stability", "meshy", "freesound"]) output.appendLine(`${getKey(k) ? "✔" : "·"} API key ${k}`);
  output.appendLine("");
  output.appendLine("Free local audio engines (Game Forge: Install Free Audio Engines):");
  for (const a of addonStatus()) output.appendLine(`${a.installed ? "✔" : a.installing ? "…" : "·"} ${a.id.padEnd(11)} ${a.title} — ${a.license}`);
  output.appendLine("");
  output.appendLine("Offline (no keys needed): procedural music, SFX & ambiences, Blender 3D, Windows voices; plus the free engines above.");
  output.show();
}

async function installAudioEngines(): Promise<void> {
  const st = addonStatus();
  const picks = await vscode.window.showQuickPick(
    ADDONS.map((a) => {
      const s2 = st.find((x) => x.id === a.id)!;
      return { label: `${s2.installed ? "$(check) " : ""}${a.title}`, id: a.id, description: `${a.size} · GPU: ${a.gpu}`, detail: `${a.quality} License: ${a.license}`, picked: !s2.installed && (a.id === "soundfont" || a.id === "kokoro") };
    }),
    { canPickMany: true, title: "Game Forge: free audio engines to install", ignoreFocusOut: true },
  );
  if (!picks?.length) return;
  const dir = path.join(gfToolsDir(), "logs");
  fs.mkdirSync(dir, { recursive: true });
  const term = vscode.window.createTerminal({ name: "Game Forge: audio engines", shellPath: "powershell.exe" });
  term.show();
  for (const p of picks) {
    const f = path.join(dir, `install_${p.id}.ps1`);
    fs.writeFileSync(f, "\ufeff" + installScript(p.id), "utf8");
    term.sendText(`& powershell -NoProfile -ExecutionPolicy Bypass -File "${f}"`);
  }
}

function installLocalAI(): void {
  const term = vscode.window.createTerminal({ name: "Game Forge: Local AI setup", shellPath: "powershell.exe" });
  term.show();
  const venv = "$env:LOCALAPPDATA\\game-forge\\venv";
  term.sendText(`py -3.11 -m venv "${venv}"; if (-not $?) { python -m venv "${venv}" }`);
  term.sendText(`& "${venv}\\Scripts\\python.exe" -m pip install --upgrade pip`);
  term.sendText(`& "${venv}\\Scripts\\python.exe" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124`);
  term.sendText(`& "${venv}\\Scripts\\python.exe" -m pip install "transformers>=4.45" scipy accelerate diffusers safetensors`);
  term.sendText(`& "${venv}\\Scripts\\python.exe" -c "import torch;print('CUDA', torch.cuda.is_available())"`);
}

// ==================================================================== assets tree

class AssetItem extends vscode.TreeItem {
  constructor(public readonly entry: ManifestEntry | null, label: string, collapsible: vscode.TreeItemCollapsibleState, public readonly group?: string) {
    super(label, collapsible);
  }
}

const ICONS: Record<string, string> = { music: "music", voice: "mic", sfx: "unmute", image: "file-media", model: "package", dialogue: "comment-discussion" };

class AssetsProvider implements vscode.TreeDataProvider<AssetItem> {
  private _ev = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._ev.event;
  refresh(): void {
    this._ev.fire();
  }
  getTreeItem(e: AssetItem): vscode.TreeItem {
    return e;
  }
  getChildren(e?: AssetItem): AssetItem[] {
    const root = workspaceRoot();
    if (!root) return [];
    const list = readManifest(root);
    if (!e) {
      const groups = [...new Set(list.map((x) => x.type))];
      if (!groups.length) {
        const w = new AssetItem(null, "New game: describe your game", vscode.TreeItemCollapsibleState.None);
        w.iconPath = new vscode.ThemeIcon("rocket");
        w.command = { command: "gameforge.newGame", title: "New Game" };
        const i = new AssetItem(null, "No assets yet", vscode.TreeItemCollapsibleState.None);
        i.description = "Initialize Game Project";
        i.command = { command: "gameforge.initProject", title: "Init" };
        return [w, i];
      }
      return groups.map((g) => {
        const i = new AssetItem(null, `${g} (${list.filter((x) => x.type === g).length})`, vscode.TreeItemCollapsibleState.Expanded, g);
        i.iconPath = new vscode.ThemeIcon(ICONS[g] || "file");
        return i;
      });
    }
    return list
      .filter((x) => x.type === e.group)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((x) => {
        const i = new AssetItem(x, x.name, vscode.TreeItemCollapsibleState.None);
        const uri = vscode.Uri.file(path.join(root, x.path));
        i.resourceUri = uri;
        i.description = x.provider;
        i.tooltip = new vscode.MarkdownString(`**${x.name}** (${x.type})\n\n${x.prompt ? `_${x.prompt.slice(0, 300)}_\n\n` : ""}Provider: ${x.provider}\n\nLicense: ${x.license}\n\n\`${x.path}\``);
        i.iconPath = new vscode.ThemeIcon(ICONS[x.type] || "file");
        i.command = { command: "vscode.open", title: "Open", arguments: [uri] };
        return i;
      });
  }
}

// ==================================================================== 3D viewer

class ModelViewerProvider implements vscode.CustomReadonlyEditorProvider {
  constructor(private ctx: vscode.ExtensionContext) {}
  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => {} };
  }
  resolveCustomEditor(doc: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
    const w = panel.webview;
    const scriptDir = vscode.Uri.joinPath(this.ctx.extensionUri, "dist", "webview");
    w.options = { enableScripts: true, localResourceRoots: [scriptDir, vscode.Uri.file(path.dirname(doc.uri.fsPath))] };
    const script = w.asWebviewUri(vscode.Uri.joinPath(scriptDir, "viewer.js"));
    const model = w.asWebviewUri(doc.uri);
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    w.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${w.cspSource} blob: data:; connect-src ${w.cspSource} blob: data:; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; worker-src blob:;">
<style>html,body{margin:0;height:100%;overflow:hidden;background:#1e1f22;color:#ddd;font:12px system-ui}#ui{position:absolute;top:8px;left:8px;background:#000a;padding:8px;border-radius:6px}#ui select,#ui button{margin-left:4px}</style>
</head><body><div id="ui"><span id="info">Loading…</span><br><label>Animation<select id="anim"><option value="">(none)</option></select></label><button id="wire">Wireframe</button><button id="rot">Turntable</button></div>
<script nonce="${nonce}">window.GF_MODEL=${JSON.stringify(model.toString())};</script>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
  }
}

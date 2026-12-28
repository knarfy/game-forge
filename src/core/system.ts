import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { GameForgeConfig } from "./project.js";

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv; showWindow?: boolean } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env || {}) },
      windowsHide: !opts.showWindow, // a game player with a hidden window presents no frames (black screenshots)
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      // a venv python.exe is a launcher with the real interpreter as a child: kill the whole tree on Windows
      if (process.platform === "win32" && child.pid) { try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); } catch { child.kill(); } }
      else child.kill();
    }, opts.timeoutMs ?? 300_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: -1, stdout, stderr: stderr + String(e), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

export function spawnDetached(cmd: string, args: string[], cwd?: string): void {
  const child = spawn(cmd, args, { cwd, detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
}

/** Directory holding bundled python scripts (dist/python or plugin/python). */
export function pythonScriptsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.join(here, "..", "python"), path.join(here, "..", "..", "python")];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return candidates[0];
}

function firstExisting(paths: string[]): string | undefined {
  return paths.find((p) => p && fs.existsSync(p));
}

function onPath(exe: string): string | undefined {
  const dirs = (process.env.PATH || "").split(path.delimiter);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const d of dirs)
    for (const e of exts) {
      const p = path.join(d, exe + e);
      if (fs.existsSync(p)) return p;
    }
  return undefined;
}

function globDirs(base: string, re: RegExp): string[] {
  try {
    return fs
      .readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && re.test(d.name))
      .map((d) => path.join(base, d.name))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    return [];
  }
}

function findGodot(): string | undefined {
  return findGodotAll()[0] || onPath("godot");
}

/** Every Godot 4 console binary found in the usual places (plus extra roots), newest first. */
export function findGodotAll(extraRoots: string[] = []): string[] {
  const roots = [
    ...extraRoots,
    process.env.GODOT_HOME,
    "C:/Program Files/Godot",
    "C:/Godot",
    path.join(os.homedir(), "Godot"),
    path.join(os.homedir(), "Downloads"),
    path.join(os.homedir(), "AppData/Local/Godot"),
  ].filter(Boolean) as string[];
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth < 0) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isFile() && /^Godot_v4.*_console\.exe$/i.test(e.name)) found.push(p);
      else if (e.isDirectory() && /godot/i.test(p)) walk(p, depth - 1);
    }
  };
  for (const r of roots) walk(r, 2);
  const uniq = [...new Set(found.map((f) => path.resolve(f)))];
  uniq.sort((a, b) => path.basename(b).localeCompare(path.basename(a), undefined, { numeric: true }));
  return uniq;
}

/** Version "4.3" from a binary name like Godot_v4.3-stable_win64_console.exe. */
export function godotBinaryVersion(bin: string): string | undefined {
  return /Godot_v(\d+\.\d+)/i.exec(path.basename(bin))?.[1];
}

/** The Godot binary matching a project's major.minor version: next to the configured one, in GODOT_HOME or the usual folders.
 *  Opening a project in a newer Godot silently upgrades it (project.godot, .uid files), so adopted games keep their version. */
export function godotForVersion(version: string, current?: string): string | undefined {
  const extra = current ? [path.dirname(path.dirname(current)), path.dirname(current)] : [];
  return findGodotAll(extra).find((b) => godotBinaryVersion(b) === version);
}

export interface ToolPaths {
  blender?: string;
  godot?: string;
  unity?: string;
  unreal?: string;
  unrealEditor?: string;
  ffmpeg?: string;
  python?: string;
  powershell?: string;
}

export function detectTools(cfg?: GameForgeConfig): ToolPaths {
  const o = cfg?.tools || {};
  const env = process.env;
  const blender =
    o.blender ||
    env.GAMEFORGE_BLENDER ||
    firstExisting(globDirs("C:/Program Files/Blender Foundation", /^Blender/).map((d) => path.join(d, "blender.exe"))) ||
    onPath("blender");
  const godot = o.godot || env.GAMEFORGE_GODOT || findGodot();
  const unity =
    o.unity ||
    env.GAMEFORGE_UNITY ||
    firstExisting(globDirs("C:/Program Files/Unity/Hub/Editor", /^\d/).map((d) => path.join(d, "Editor", "Unity.exe")));
  const ueDir = globDirs("C:/Program Files/Epic Games", /^UE_5/)[0];
  const unreal =
    o.unreal || env.GAMEFORGE_UNREAL || (ueDir && firstExisting([path.join(ueDir, "Engine/Binaries/Win64/UnrealEditor-Cmd.exe")]));
  const unrealEditor = unreal ? unreal.replace(/UnrealEditor-Cmd\.exe$/i, "UnrealEditor.exe") : undefined;
  const venvPy = path.join(env.LOCALAPPDATA || path.join(os.homedir(), "AppData/Local"), "game-forge/venv/Scripts/python.exe");
  const python = o.python || env.GAMEFORGE_PYTHON || firstExisting([venvPy]);
  return {
    blender,
    godot,
    unity,
    unreal,
    unrealEditor,
    ffmpeg: o.ffmpeg || env.GAMEFORGE_FFMPEG || onPath("ffmpeg"),
    python,
    powershell: onPath("powershell"),
  };
}

export function requireTool(tools: ToolPaths, name: keyof ToolPaths, hint: string): string {
  const p = tools[name];
  if (!p) throw new Error(`${name} not found. ${hint}`);
  return p;
}

export function tmpFile(ext: string): string {
  const d = path.join(os.tmpdir(), "gameforge");
  fs.mkdirSync(d, { recursive: true });
  return path.join(d, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
}

/** Most useful part of a failed Python run: the traceback if present, else the tail. */
export function pyError(stderr: string, stdout = ""): string {
  const all = stderr || stdout;
  const i = all.lastIndexOf("Traceback (most recent call last)");
  return (i >= 0 ? all.slice(i) : all).slice(-2500);
}

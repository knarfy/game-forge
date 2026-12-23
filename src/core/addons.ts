import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

/** Optional free audio engines Game Forge can install on demand. Everything lives outside the game project:
 *  tools in ~/.gameforge/tools, Python environments in %LOCALAPPDATA%/game-forge/venvs. */
export function gfToolsDir(): string {
  return process.env.GAMEFORGE_TOOLS || path.join(os.homedir(), ".gameforge", "tools");
}

export function venvDir(name: string): string {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "game-forge", "venvs", name);
}

export function venvPython(name: string): string | undefined {
  const p = path.join(venvDir(name), process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  return fs.existsSync(p) ? p : undefined;
}

export const ACESTEP_DIR = () => path.join(gfToolsDir(), "ACE-Step-1.5");

/** Isolated Blender profile (extensions + prefs) so Game Forge never changes the user's own Blender setup. */
export const BLENDER_PROFILE = () => path.join(gfToolsDir(), "blender_user");
export const MPFB_DATA = () => path.join(BLENDER_PROFILE(), "extensions", ".user", "user_default", "mpfb", "data");

export interface Addon {
  id: string;
  kind: "music" | "voice" | "sfx" | "3d" | "text";
  title: string;
  license: string;
  size: string;
  gpu: string;
  quality: string;
  /** Files whose presence means installed. */
  check: () => boolean;
}

const sitePkg = (venv: string, pkg: string) => {
  const d = path.join(venvDir(venv), "Lib", "site-packages");
  return fs.existsSync(d) && fs.readdirSync(d).some((f) => f.toLowerCase().startsWith(pkg.toLowerCase() + "-") && f.endsWith(".dist-info"));
};

/** LanguageTool install folder (the zip unpacks to LanguageTool-<version>). */
export function languageToolDir(): string | undefined {
  const d = path.join(gfToolsDir(), "languagetool");
  if (!fs.existsSync(d)) return undefined;
  const sub = fs.readdirSync(d).find((f) => f.startsWith("LanguageTool") && fs.existsSync(path.join(d, f, "languagetool-server.jar")));
  return sub ? path.join(d, sub) : undefined;
}

export const ADDONS: Addon[] = [
  {
    id: "languagetool", kind: "text", title: "LanguageTool (offline grammar and spelling checker, 30+ languages)",
    license: "LGPL 2.1 (external tool, runs locally; your text never leaves the PC).",
    size: "~260 MB (+ ~50 MB Java runtime if Java is missing)", gpu: "no", quality: "Catches grammar (agreement such as 'este agua'), spelling, punctuation and style problems in dialogue and UI text.",
    check: () => !!languageToolDir(),
  },
  {
    id: "humans", kind: "3d", title: "MPFB 2 + MakeHuman CC0 assets (anatomical humans for model_human)",
    license: "Assets and generated characters: CC0 (yours, commercial OK). MPFB code GPL (runs inside Blender, does not affect your output).",
    size: "~330 MB", gpu: "no", quality: "Realistic or stylised humans with proper anatomy, skin textures, eyes, hair, clothes, a game-engine or Mixamo skeleton (fingers included) and idle/walk/talk/wave animations.",
    check: () => fs.existsSync(path.join(BLENDER_PROFILE(), "extensions", "user_default", "mpfb", "__init__.py")) && fs.existsSync(path.join(MPFB_DATA(), "clothes")),
  },
  {
    id: "soundfont", kind: "music", title: "SoundFont renderer (FluidSynth + GeneralUser GS)",
    license: "FluidSynth LGPL (external tool); GeneralUser GS: free for commercial music. Your compositions stay yours.",
    size: "~35 MB", gpu: "no", quality: "Real sampled instruments for music_compose (orchestra, guitars, piano, ethnic, 128 GM instruments + drum kits).",
    check: () => fs.existsSync(path.join(gfToolsDir(), "fluidsynth", "bin", "fluidsynth.exe")) && fs.existsSync(path.join(gfToolsDir(), "soundfonts")) && fs.readdirSync(path.join(gfToolsDir(), "soundfonts")).some((f) => /\.sf[23]$/i.test(f)),
  },
  {
    id: "acestep", kind: "music", title: "ACE-Step 1.5 (AI music: full songs, instrumentals, vocals)",
    license: "MIT: free for commercial use.",
    size: "~10 GB (code + models)", gpu: "NVIDIA recommended (4-8 GB VRAM); CPU works but is slow", quality: "Near commercial-grade songs/loops from a text prompt (+ optional lyrics in 50+ languages), 10 s to 10 min.",
    check: () => fs.existsSync(path.join(ACESTEP_DIR(), ".venv")),
  },
  {
    id: "kokoro", kind: "voice", title: "Kokoro-82M (neural TTS)",
    license: "Apache 2.0: free for commercial use.",
    size: "~3 GB (PyTorch) + 330 MB model", gpu: "no (fast on CPU)", quality: "Very natural voices. 50+ voices: US/UK English, Spanish, French, Italian, Portuguese, Japanese, Chinese, Hindi.",
    check: () => sitePkg("tts", "kokoro"),
  },
  {
    id: "piper", kind: "voice", title: "Piper (fast neural TTS, 100+ voices)",
    license: "Engine GPL (runs as an external tool). Each voice has its own license (shown per voice; many CC0/CC-BY/MIT, a few non-commercial).",
    size: "~60 MB + 60 MB per voice", gpu: "no (real-time on CPU)", quality: "Good quality, many accents (es_ES, es_MX, en_US, en_GB...) and multi-speaker voices.",
    check: () => sitePkg("tts", "piper_tts"),
  },
  {
    id: "chatterbox", kind: "voice", title: "Chatterbox Multilingual (expressive TTS + voice cloning)",
    license: "MIT: free for commercial use. Adds an inaudible Perth watermark. Clone only voices you have the rights to.",
    size: "~3 GB (PyTorch) + 3 GB models", gpu: "NVIDIA recommended (works on CPU, slower)", quality: "The most expressive: emotion intensity control and zero-shot cloning from a 5-10 s clip; 23 languages incl. Spanish. Same voice in every language.",
    check: () => sitePkg("tts", "chatterbox_tts"),
  },
];

export function addonStatus(): (Omit<Addon, "check"> & { installed: boolean; installing: boolean; log?: string })[] {
  return ADDONS.map(({ check, ...a }) => {
    const st = installState(a.id);
    return { ...a, installed: check(), installing: st.running, ...(st.tail ? { log: st.tail } : {}) };
  });
}

export function isInstalled(id: string): boolean {
  return !!ADDONS.find((a) => a.id === id)?.check();
}

// ------------------------------------------------------------------ installers (PowerShell scripts)

const ps = (s: string) => s.replace(/'/g, "''");

function pythonBootstrap(): string {
  return `
function Get-GFPython {
  foreach ($v in @('3.11','3.12','3.10')) { try { $p = & py -$v -c "import sys;print(sys.executable)" 2>$null; if ($LASTEXITCODE -eq 0 -and $p) { return $p.Trim() } } catch {} }
  $c = Get-Command python -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  throw 'Python 3.10-3.12 not found. Install Python 3.11 from python.org (check "Add to PATH") and retry.'
}
function Get-GFVenv([string]$name) {
  $dir = Join-Path $env:LOCALAPPDATA "game-forge\\venvs\\$name"
  $py = Join-Path $dir 'Scripts\\python.exe'
  if (-not (Test-Path $py)) { & (Get-GFPython) -m venv $dir; if ($LASTEXITCODE) { throw "venv failed" }; & $py -m pip install --upgrade pip }
  return $py
}
function Install-GFTorch([string]$py) {
  & $py -c "import torch" 2>$null
  if ($LASTEXITCODE -eq 0) { return }
  $gpu = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if ($gpu) { & $py -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124 }
  else { & $py -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cpu }
  if ($LASTEXITCODE) { throw "torch install failed" }
}
`;
}

/** PowerShell script that installs an addon. Ends with GF_INSTALL_OK or GF_INSTALL_FAILED. */
export function installScript(id: string): string {
  const tools = gfToolsDir();
  const head = `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12\n$tools = '${ps(tools)}'\nNew-Item -ItemType Directory -Force $tools | Out-Null\n${pythonBootstrap()}\ntry {\n`;
  const tail = `\n  Write-Output 'GF_INSTALL_OK ${id}'\n} catch {\n  Write-Output "GF_INSTALL_FAILED ${id}: $($_.Exception.Message)"\n  exit 1\n}\n`;
  let body = "";
  switch (id) {
    case "soundfont":
      body = `
  $zip = Join-Path $env:TEMP 'gf_fluidsynth.zip'
  Invoke-WebRequest -UseBasicParsing 'https://github.com/FluidSynth/fluidsynth/releases/download/v2.6.4/fluidsynth-v2.6.4-win10-x64-cpp11.zip' -OutFile $zip
  $x = Join-Path $env:TEMP 'gf_fluidsynth'
  if (Test-Path $x) { Remove-Item -Recurse -Force $x }
  Expand-Archive $zip $x -Force
  $inner = Get-ChildItem $x -Directory | Select-Object -First 1
  $dst = Join-Path $tools 'fluidsynth'
  if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
  Move-Item $inner.FullName $dst
  Remove-Item $zip -Force
  $sf = Join-Path $tools 'soundfonts'
  New-Item -ItemType Directory -Force $sf | Out-Null
  Invoke-WebRequest -UseBasicParsing 'https://github.com/mrbumpy409/GeneralUser-GS/raw/main/GeneralUser-GS.sf2' -OutFile (Join-Path $sf 'GeneralUser-GS.sf2')
  Invoke-WebRequest -UseBasicParsing 'https://github.com/mrbumpy409/GeneralUser-GS/raw/main/documentation/LICENSE.txt' -OutFile (Join-Path $sf 'GeneralUser-GS.LICENSE.txt')
  & (Join-Path $dst 'bin\\fluidsynth.exe') --version | Select-Object -First 1`;
      break;
    case "kokoro":
      body = `
  $py = Get-GFVenv 'tts'
  Install-GFTorch $py
  & $py -m pip install "kokoro>=0.9.4" soundfile
  if ($LASTEXITCODE) { throw "pip install kokoro failed" }
  & $py -c "from kokoro import KPipeline; p=KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M'); [x for x in p('Ready.', voice='af_heart')]; print('kokoro model ready')"`;
      break;
    case "piper":
      body = `
  $py = Get-GFVenv 'tts'
  & $py -m pip install piper-tts
  if ($LASTEXITCODE) { throw "pip install piper-tts failed" }
  & $py -c "import piper; print('piper ready')"`;
      break;
    case "chatterbox":
      body = `
  $py = Get-GFVenv 'tts'
  Install-GFTorch $py
  & $py -m pip install chatterbox-tts
  if ($LASTEXITCODE) { throw "pip install chatterbox-tts failed" }
  & $py -c "import torch; from chatterbox.mtl_tts import ChatterboxMultilingualTTS; ChatterboxMultilingualTTS.from_pretrained(device='cuda' if torch.cuda.is_available() else 'cpu'); print('chatterbox model ready')"`;
      break;
    case "acestep":
      body = `
  $git = Get-Command git -ErrorAction SilentlyContinue
  if (-not $git) { throw 'git is required (https://git-scm.com/download/win)' }
  $uv = (Get-Command uv -ErrorAction SilentlyContinue).Source
  if (-not $uv) { & (Get-GFPython) -m pip install --user uv; $uv = & (Get-GFPython) -c "import uv;print(uv.find_uv_bin())" }
  $dir = Join-Path $tools 'ACE-Step-1.5'
  if (-not (Test-Path (Join-Path $dir '.git'))) { git clone --depth 1 https://github.com/ace-step/ACE-Step-1.5.git $dir; if ($LASTEXITCODE) { throw 'git clone failed' } }
  Push-Location $dir
  & $uv sync
  if ($LASTEXITCODE) { Pop-Location; throw 'uv sync failed' }
  & '.venv\\Scripts\\python.exe' -m acestep.model_downloader
  Pop-Location`;
      break;
    case "languagetool":
      body = `
  $dst = Join-Path $tools 'languagetool'
  New-Item -ItemType Directory -Force $dst | Out-Null
  $java = Get-Command java -ErrorAction SilentlyContinue
  if (-not $java) {
    $jre = Join-Path $tools 'jre'
    if (-not (Get-ChildItem $jre -Recurse -Filter java.exe -ErrorAction SilentlyContinue)) {
      $jz = Join-Path $env:TEMP 'gf_jre.zip'
      Invoke-WebRequest -UseBasicParsing -UserAgent 'GameForge-VSCode/0.4 (game asset tool)' 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jre/hotspot/normal/eclipse' -OutFile $jz
      New-Item -ItemType Directory -Force $jre | Out-Null
      & "$env:SystemRoot\\System32\\tar.exe" -xf $jz -C $jre
      Remove-Item $jz -Force
    }
    Write-Output "Java runtime: $((Get-ChildItem $jre -Recurse -Filter java.exe | Select-Object -First 1).FullName)"
  } else { Write-Output "Java: $($java.Source)" }
  $zip = Join-Path $env:TEMP 'gf_languagetool.zip'
  if (-not ((Test-Path $zip) -and (Get-Item $zip).Length -gt 200MB)) { Invoke-WebRequest -UseBasicParsing -UserAgent 'GameForge-VSCode/0.4 (game asset tool)' 'https://languagetool.org/download/LanguageTool-stable.zip' -OutFile $zip }
  & "$env:SystemRoot\\System32\\tar.exe" -xf $zip -C $dst
  if ($LASTEXITCODE) { throw 'could not extract LanguageTool' }
  Remove-Item $zip -Force
  Write-Output "LanguageTool: $((Get-ChildItem $dst -Directory | Select-Object -First 1).Name)"`;
      break;
    case "humans":
      body = `
  $blender = $env:GAMEFORGE_BLENDER
  if (-not $blender) { $blender = Get-ChildItem 'C:\\Program Files\\Blender Foundation' -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'blender.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1 }
  if (-not $blender) { throw 'Blender 4.2+ not found (set GAMEFORGE_BLENDER)' }
  $env:BLENDER_USER_RESOURCES = '${ps(path.join(tools, "blender_user"))}'
  $dl = Join-Path $tools 'mpfb_dl'
  New-Item -ItemType Directory -Force $dl | Out-Null
  $api = Invoke-RestMethod -UseBasicParsing -UserAgent 'GameForge-VSCode/0.4 (game asset tool)' 'https://extensions.blender.org/api/v1/extensions/'
  $ext = $api.data | Where-Object { $_.id -eq 'mpfb' } | Select-Object -First 1
  if (-not $ext) { throw 'MPFB not found on extensions.blender.org' }
  Write-Output "MPFB $($ext.version)"
  $zip = Join-Path $dl 'mpfb.zip'
  Invoke-WebRequest -UseBasicParsing -UserAgent 'GameForge-VSCode/0.4 (game asset tool)' $ext.archive_url -OutFile $zip
  & $blender -b --factory-startup --command extension install-file -r user_default -e $zip
  if ($LASTEXITCODE) { throw 'Blender could not install MPFB' }
  $assets = Join-Path $dl 'makehuman_system_assets_cc0.zip'
  if (-not (Test-Path $assets)) { Invoke-WebRequest -UseBasicParsing -UserAgent 'GameForge-VSCode/0.4 (game asset tool)' 'https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip' -OutFile $assets }
  $data = '${ps(path.join(tools, "blender_user", "extensions", ".user", "user_default", "mpfb", "data"))}'
  New-Item -ItemType Directory -Force $data | Out-Null
  & "$env:SystemRoot\\System32\\tar.exe" -xf $assets -C $data
  if ($LASTEXITCODE) { throw 'could not extract the asset pack' }
  Write-Output "assets: $((Get-ChildItem (Join-Path $data 'clothes') -Directory).Count) clothes, $((Get-ChildItem (Join-Path $data 'hair') -Directory).Count) hair styles"`;
      break;
    default:
      throw new Error(`Unknown addon "${id}". Available: ${ADDONS.map((a) => a.id).join(", ")}`);
  }
  return head + body + tail;
}

function logFile(id: string): string {
  return path.join(gfToolsDir(), "logs", `install_${id}.log`);
}

function installState(id: string): { running: boolean; tail?: string } {
  const f = logFile(id);
  if (!fs.existsSync(f)) return { running: false };
  const txt = fs.readFileSync(f, "utf8").replace(/\0/g, "");
  const done = /GF_INSTALL_(OK|FAILED)/.test(txt);
  let alive = false;
  try { process.kill(+fs.readFileSync(f + ".pid", "utf8"), 0); alive = true; } catch { /* no pid or process gone */ }
  const lines = txt.split(/\r?\n/).filter((l) => l.trim());
  return { running: !done && alive, tail: lines.slice(-4).join("\n") + (!done && !alive ? "\n(installer stopped before finishing — run the install again)" : "") };
}

/** Start an installer in the background (survives the MCP server). Returns the log path. */
export function startInstall(id: string): { log: string; alreadyRunning: boolean } {
  const st = installState(id);
  const log = logFile(id);
  if (st.running) return { log, alreadyRunning: true };
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const script = path.join(gfToolsDir(), "logs", `install_${id}.ps1`);
  fs.writeFileSync(script, "\ufeff" + installScript(id), "utf8");
  fs.writeFileSync(log, `Installing ${id}...\n`, "utf8");
  // PowerShell exits immediately when spawned detached (no console) on Windows, so a detached Node wrapper
  // launches it as a normal child and keeps running after the MCP server exits.
  const inner = `const{spawn}=require("child_process");const fs=require("fs");const fd=fs.openSync(${JSON.stringify(log)},"a");` +
    `const c=spawn("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",${JSON.stringify(script)}],{stdio:["ignore",fd,fd],windowsHide:true});` +
    `c.on("exit",(code)=>{if(code)fs.appendFileSync(${JSON.stringify(log)},"\\nGF_INSTALL_FAILED ${id}: exit "+code+"\\n")});`;
  const child = spawn(process.execPath, ["-e", inner], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
  child.unref();
  if (child.pid) fs.writeFileSync(log + ".pid", String(child.pid), "utf8");
  return { log, alreadyRunning: false };
}

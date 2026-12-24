import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { requireVram, withBusyGpuAllowed } from "../core/gpu.js";
import { createServer, start, safe, textResult } from "../core/mcp.js";
import { projectRoot, loadConfig, assetDir, registerAsset, slug, LICENSES, requireKey } from "../core/project.js";
import { run, detectTools, requireTool, pythonScriptsDir, pyError } from "../core/system.js";
import { ffmpeg } from "../core/providers.js";

const server = createServer(
  "gameforge-image",
  `Game Forge 2D art: concept art, character/building/vehicle design sheets, sprites, tileable textures, UI icons, portraits and backgrounds into assets/images. Providers: sdxl (local GPU, free, first run downloads ~7GB), openai (gpt-image, supports transparent backgrounds), stability (cloud). The generated image is returned so you can review it. Concept images can be turned into 3D with model_from_image (gameforge-3d).`,
);

const projectDir = z.string().optional().describe("Game project root. Defaults to the current project.");

const KIND_HINTS: Record<string, string> = {
  concept: "game concept art, clean readable shapes, cohesive palette",
  character_sheet: "character design turnaround sheet, front view, side view, back view, full body, neutral pose, plain light background, game concept art",
  sprite: "single game sprite, centered, full object visible, clean silhouette, plain flat background",
  pixel_art: "pixel art game sprite, crisp pixels, limited palette, centered, plain background",
  texture: "seamless tileable texture, flat even lighting, top-down orthographic, no shadows, no perspective",
  icon: "game UI icon, centered, bold silhouette, simple shading, plain background",
  portrait: "character portrait bust for dialogue box, expressive face, game art",
  background: "game environment background, wide establishing shot, atmospheric",
  ui: "game UI element, clean vector style, plain background",
};

const SIZES: Record<string, [number, number]> = { square: [1024, 1024], landscape: [1344, 768], portrait: [768, 1344] };
const OPENAI_SIZES: Record<string, string> = { square: "1024x1024", landscape: "1536x1024", portrait: "1024x1536" };
const STAB_AR: Record<string, string> = { square: "1:1", landscape: "16:9", portrait: "9:16" };

server.registerTool(
  "image_generate",
  {
    title: "Generate an image",
    description: "Generate concept art, design sheets, sprites, textures, icons, portraits or backgrounds. Write a vivid, specific prompt (subject, style, palette, mood); the kind adds suitable framing.",
    inputSchema: {
      name: z.string(),
      prompt: z.string(),
      kind: z.enum(Object.keys(KIND_HINTS) as [string, ...string[]]).default("concept"),
      provider: z.enum(["sdxl", "openai", "stability"]).optional().describe("Defaults to config providers.image"),
      aspect: z.enum(["square", "landscape", "portrait"]).default("square"),
      transparent: z.boolean().optional().describe("Transparent background (openai only)"),
      negative: z.string().optional().describe("Things to avoid (sdxl/stability)"),
      seed: z.number().int().optional(),
      steps: z.number().int().min(10).max(60).optional().describe("sdxl steps (default 30)"),
      allow_busy_gpu: z.boolean().default(false).describe("Local SDXL only: run even when other programs keep the GPU busy (can take an hour). Only when the user has accepted that wait"),
      project_dir: projectDir,
    },
  },
  safe(async ({ allow_busy_gpu, ...a }) => withBusyGpuAllowed(allow_busy_gpu, async () => { const { name, prompt, kind, provider, aspect, transparent, negative, seed, steps, project_dir } = a;
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const prov = provider || (["sdxl", "openai", "stability"].includes(cfg.providers.image) ? cfg.providers.image : "sdxl");
    const full = `${prompt}. ${KIND_HINTS[kind] ?? ""}`;
    const out = path.join(assetDir(root, "image", kind), `${slug(name)}.png`);
    if (prov === "sdxl") {
      const tools = detectTools(cfg);
      const py = requireTool(tools, "python", 'Local Python env not found. Run "Game Forge: Install Local AI (GPU)" or set GAMEFORGE_PYTHON.');
      const mode = requireVram("SDXL image generation", 9000, 3500);
      const [w, h] = SIZES[aspect];
      const args = [path.join(pythonScriptsDir(), "sdxl", "sdxl.py"), "--prompt", full, "--out", out, "--width", String(w), "--height", String(h), "--steps", String(steps ?? 30), "--seed", String(seed ?? 0)];
      if (negative) args.push("--negative", negative);
      if (mode === "low") args.push("--lowvram");
      // first run downloads ~7 GB; after that an image takes seconds (full) to a couple of minutes (low-memory mode)
      const r = await run(py, args, { timeoutMs: 1_200_000 });
      if (r.code !== 0 || !fs.existsSync(out)) throw new Error(r.timedOut ? "SDXL took more than 20 minutes and was stopped: the GPU is probably busy with other programs. Check with the user before retrying." : `SDXL failed: ${pyError(r.stderr, r.stdout)}`);
    } else if (prov === "openai") {
      const key = requireKey("openai");
      const res = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: cfg.imageModel || "gpt-image-1", prompt: full, size: OPENAI_SIZES[aspect], n: 1, ...(transparent ? { background: "transparent", output_format: "png" } : {}) }),
      });
      if (!res.ok) throw new Error(`OpenAI images HTTP ${res.status}: ${(await res.text()).slice(0, 800)}`);
      const j: any = await res.json();
      fs.writeFileSync(out, Buffer.from(j.data[0].b64_json, "base64"));
    } else {
      const key = requireKey("stability");
      const fd = new FormData();
      fd.append("prompt", full);
      fd.append("aspect_ratio", STAB_AR[aspect]);
      fd.append("output_format", "png");
      if (negative) fd.append("negative_prompt", negative);
      if (seed) fd.append("seed", String(seed));
      const res = await fetch("https://api.stability.ai/v2beta/stable-image/generate/core", { method: "POST", headers: { Authorization: `Bearer ${key}`, Accept: "image/*" }, body: fd });
      if (!res.ok) throw new Error(`Stability HTTP ${res.status}: ${(await res.text()).slice(0, 800)}`);
      fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
    }
    registerAsset(root, { absPath: out, type: "image", name, provider: prov, prompt: full, params: { kind, aspect, seed }, license: LICENSES[prov] ?? "" });
    return textResult({ ok: true, file: out, provider: prov, license: LICENSES[prov] }, [out]);
  })),
);

server.registerTool(
  "image_view",
  {
    title: "Look at an image",
    description: "Return any image file (PNG/JPG) so you can see it: generated art, model previews, screenshots.",
    inputSchema: { file: z.string().optional().describe("Absolute path or relative to the project root"), path: z.string().optional().describe("Alias of file"), project_dir: z.string().optional() },
  },
  safe(async ({ file: f, path: alias, project_dir }) => {
    const given = f || alias;
    if (!given) throw new Error("Pass file: the image path (absolute or relative to the project root)");
    const file = path.isAbsolute(given) ? given : path.join(projectRoot(project_dir), given);
    if (!fs.existsSync(file)) throw new Error(`Not found: ${file}`);
    return textResult({ file }, [file]);
  }),
);

server.registerTool(
  "image_process",
  {
    title: "Resize / convert / pixelate an image",
    description: "Resize (e.g. power-of-two textures, icons), pixelate for pixel-art, or convert format using ffmpeg. Writes a new file next to the input unless out is given.",
    inputSchema: {
      file: z.string(),
      width: z.number().int().min(1).max(8192).optional(),
      height: z.number().int().min(1).max(8192).optional(),
      pixelate: z.number().int().min(2).max(64).optional().describe("Downscale by this factor with nearest-neighbour then scale back up"),
      out: z.string().optional(),
    },
  },
  safe(async ({ file, width, height, pixelate, out }) => {
    const tools = detectTools();
    const target = out || file.replace(/(\.[^.]+)$/, `_${width ?? "w"}x${height ?? "h"}${pixelate ? "_px" + pixelate : ""}$1`);
    const filters: string[] = [];
    if (pixelate) filters.push(`scale=iw/${pixelate}:ih/${pixelate}:flags=area`, `scale=iw*${pixelate}:ih*${pixelate}:flags=neighbor`);
    if (width || height) filters.push(`scale=${width ?? -1}:${height ?? -1}:flags=${pixelate ? "neighbor" : "lanczos"}`);
    await ffmpeg(tools, ["-i", file, ...(filters.length ? ["-vf", filters.join(",")] : []), target]);
    return textResult({ ok: true, file: target }, [target]);
  }),
);

await start(server);

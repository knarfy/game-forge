import { execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";

const busyOk = new AsyncLocalStorage<boolean>();
/** Run fn with the busy-GPU check off (the user accepted a slow job). Scoped to this call only. */
export const withBusyGpuAllowed = <T>(allow: boolean, fn: () => Promise<T>): Promise<T> => busyOk.run(allow, fn);

/** Local AI models share the GPU with whatever else the user runs. Check free VRAM before starting a job,
 *  so a full GPU gives a clear error the agent can act on instead of a job that crawls for an hour. */

export interface GpuState { name: string; totalMB: number; freeMB: number; util: number }

export function gpuState(): GpuState | null {
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=name,memory.total,memory.free,utilization.gpu", "--format=csv,noheader,nounits"], { encoding: "utf8", timeout: 8000, windowsHide: true });
    const [name, total, free, util] = out.trim().split(/\r?\n/)[0].split(",").map((s) => s.trim());
    return { name, totalMB: +total, freeMB: +free, util: +util };
  } catch { return null; }
}

/** Throw when the GPU has less than `needMB` free. `lowMB` is what the job needs in its low-memory mode (slower, still usable).
 *  Returns "full" or "low" so the caller can pick the mode. No NVIDIA GPU: "none" (the job decides whether CPU is acceptable). */
export function requireVram(what: string, needMB: number, lowMB = needMB): "full" | "low" | "none" {
  if (process.env.GAMEFORGE_SKIP_VRAM_CHECK === "1") return "full";
  const g = gpuState();
  if (!g) return "none";
  // compute: another program keeping the GPU near 100% leaves a diffusion model almost nothing (minutes become hours)
  if (process.env.GAMEFORGE_ALLOW_BUSY_GPU !== "1" && !busyOk.getStore()) {
    const samples = [g.util];
    for (let i = 0; i < 2; i++) { const t = Date.now(); while (Date.now() - t < 700) { /* short busy wait between samples */ } const s = gpuState(); if (s) samples.push(s.util); }
    const util = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    if (util >= 85) throw new Error(
      `${what} would be extremely slow: the ${g.name} is already ${util}% busy with other programs (a job that takes seconds on a free GPU can take over an hour). ` +
      `Ask the user to pause the other GPU programs and retry, or continue with work that does not need the GPU (procedural music, Blender models, Kokoro voices) and come back to this later. ` +
      `Only if the user says they accept the wait, call again with allow_busy_gpu:true. Do not retry in a loop.`);
  }
  if (g.freeMB >= needMB) return "full";
  if (g.freeMB >= lowMB) return "low";
  throw new Error(
    `${what} needs about ${(lowMB / 1024).toFixed(1)} GB of free GPU memory, but the ${g.name} has only ${(g.freeMB / 1024).toFixed(1)} of ${(g.totalMB / 1024).toFixed(1)} GB free ` +
    `because other programs are using it. Ask the user to close or pause the other GPU programs and retry, ` +
    `or continue with work that does not need the GPU (procedural music, Blender models, Kokoro voices) and come back to this later. ` +
    `Do not retry in a loop.`,
  );
}

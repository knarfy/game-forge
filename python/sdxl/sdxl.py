"""Game Forge - local image generation with Stable Diffusion XL 1.0 (diffusers). CreativeML Open RAIL++-M license."""
import argparse, sys, os
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--negative", default="blurry, lowres, watermark, text, signature, jpeg artifacts, deformed")
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, default=1024)
    ap.add_argument("--height", type=int, default=1024)
    ap.add_argument("--steps", type=int, default=30)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--model", default="stabilityai/stable-diffusion-xl-base-1.0")
    ap.add_argument("--lowvram", action="store_true", help="GPU shared with other programs: keep only the active part of the model on the GPU")
    a = ap.parse_args()

    import torch
    from diffusers import StableDiffusionXLPipeline
    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.float16 if device == "cuda" else torch.float32
    kw = {"use_safetensors": True}
    if device == "cuda":
        kw["variant"] = "fp16"
    try:
        pipe = StableDiffusionXLPipeline.from_pretrained(a.model, dtype=dtype, **kw)
    except TypeError:
        pipe = StableDiffusionXLPipeline.from_pretrained(a.model, torch_dtype=dtype, **kw)
    if device == "cuda" and a.lowvram:
        pipe.enable_model_cpu_offload()
    else:
        pipe = pipe.to(device)
    if device == "cuda":
        try:
            pipe.vae.enable_slicing()
        except Exception:
            try:
                pipe.enable_vae_slicing()
            except Exception:
                pass
    g = torch.Generator(device=device).manual_seed(a.seed) if a.seed else None
    pipe.set_progress_bar_config(disable=True)
    img = pipe(prompt=a.prompt, negative_prompt=a.negative, width=a.width, height=a.height,
               num_inference_steps=a.steps, guidance_scale=6.5, generator=g).images[0]
    img.save(a.out)
    print(f"OK {a.out}")

if __name__ == "__main__":
    sys.exit(main())

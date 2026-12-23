"""Game Forge - local MusicGen (Meta, via HF transformers). Weights are CC-BY-NC 4.0 (non-commercial)."""
import argparse, sys, os
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
import numpy as np

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--seconds", type=float, default=15)
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", default="small", choices=["small", "medium", "large"])
    ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args()

    import torch
    from transformers import AutoProcessor, MusicgenForConditionalGeneration
    import scipy.io.wavfile as wav

    device = "cuda" if torch.cuda.is_available() else "cpu"
    if a.seed:
        torch.manual_seed(a.seed)
    name = f"facebook/musicgen-{a.model}"
    processor = AutoProcessor.from_pretrained(name)
    dtype = torch.float16 if device == "cuda" else torch.float32
    model = MusicgenForConditionalGeneration.from_pretrained(name, torch_dtype=dtype).to(device)
    inputs = processor(text=[a.prompt], padding=True, return_tensors="pt").to(device)
    frame_rate = model.config.audio_encoder.frame_rate  # 50 Hz
    tokens = int(min(a.seconds, 30) * frame_rate)
    with torch.no_grad():
        audio = model.generate(**inputs, do_sample=True, guidance_scale=3.0, max_new_tokens=tokens)
    sr = model.config.audio_encoder.sampling_rate
    data = audio[0, 0].float().cpu().numpy()
    peak = float(np.max(np.abs(data))) or 1.0
    data = (data / peak * 0.89 * 32767).astype(np.int16)
    wav.write(a.out, sr, data)
    print(f"OK {a.out} {len(data)/sr:.2f}s on {device}")

if __name__ == "__main__":
    sys.exit(main())

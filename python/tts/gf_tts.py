"""Game Forge - local neural TTS worker (Kokoro, Piper, Chatterbox).

Usage: python gf_tts.py <jobs.json>
jobs.json = {"provider": "kokoro"|"piper"|"chatterbox", "items": [{"text", "out", "voice", "language", "speed",
             "exaggeration", "cfg_weight", "temperature", "seed", "speaker"}]}
Prints one line per item: GF_OK <out> or GF_ERR <out> <message>. Loads each model once for the whole batch.
"""
import json
import os
import sys
import wave

os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

import warnings
warnings.filterwarnings("ignore")

import numpy as np


def write_wav(path, audio, sr):
    a = np.asarray(audio, dtype=np.float32).reshape(-1)
    a = np.clip(a, -1.0, 1.0)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes((a * 32767).astype("<i2").tobytes())


# ------------------------------------------------------------------ Kokoro
KOKORO_LANG = {"en": "a", "en-us": "a", "en-gb": "b", "es": "e", "fr": "f", "hi": "h", "it": "i", "ja": "j", "pt": "p", "pt-br": "p", "zh": "z"}


def run_kokoro(items):
    from kokoro import KPipeline
    pipes = {}
    for it in items:
        try:
            voice = it.get("voice") or ("ef_dora" if (it.get("language") or "en").startswith("es") else "af_heart")
            code = voice[0] if voice[0] in "abefhijpz" and voice[1:2] in ("f", "m") else KOKORO_LANG.get((it.get("language") or "en").lower(), "a")
            if code not in pipes:
                pipes[code] = KPipeline(lang_code=code, repo_id="hexgrad/Kokoro-82M")
            chunks = []
            for res in pipes[code](it["text"], voice=voice, speed=float(it.get("speed") or 1.0), split_pattern=r"\n+"):
                audio = res.audio if hasattr(res, "audio") else res[2]
                if audio is not None:
                    chunks.append(audio.cpu().numpy() if hasattr(audio, "cpu") else np.asarray(audio))
            if not chunks:
                raise RuntimeError("no audio produced")
            write_wav(it["out"], np.concatenate(chunks), 24000)
            print("GF_OK", it["out"], flush=True)
        except Exception as e:  # keep going with the rest of the batch
            print("GF_ERR", it["out"], repr(e).replace("\n", " ")[:600], flush=True)


# ------------------------------------------------------------------ Piper
def run_piper(items):
    from piper import PiperVoice
    try:
        from piper import SynthesisConfig
    except Exception:
        SynthesisConfig = None
    voices = {}
    for it in items:
        try:
            model = it["voice"]  # absolute path to .onnx (downloaded by Game Forge)
            if model not in voices:
                voices[model] = PiperVoice.load(model)
            v = voices[model]
            speed = float(it.get("speed") or 1.0)
            os.makedirs(os.path.dirname(os.path.abspath(it["out"])), exist_ok=True)
            with wave.open(it["out"], "wb") as w:
                if SynthesisConfig is not None:
                    cfg = SynthesisConfig(length_scale=1.0 / max(0.3, speed), speaker_id=it.get("speaker"))
                    v.synthesize_wav(it["text"], w, syn_config=cfg)
                else:
                    v.synthesize(it["text"], w, length_scale=1.0 / max(0.3, speed), speaker_id=it.get("speaker"))
            print("GF_OK", it["out"], flush=True)
        except Exception as e:
            print("GF_ERR", it["out"], repr(e).replace("\n", " ")[:600], flush=True)


# ------------------------------------------------------------------ Chatterbox
def run_chatterbox(items):
    import torch
    device = "cuda" if torch.cuda.is_available() else "cpu"
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    for it in items:
        try:
            if it.get("seed"):
                torch.manual_seed(int(it["seed"]))
            lang = (it.get("language") or "en").split("-")[0].lower()
            kw = dict(language_id=lang,
                      exaggeration=float(it.get("exaggeration") if it.get("exaggeration") is not None else 0.5),
                      cfg_weight=float(it.get("cfg_weight") if it.get("cfg_weight") is not None else 0.5),
                      temperature=float(it.get("temperature") or 0.8))
            ref = it.get("voice")
            if ref and os.path.isfile(ref):
                kw["audio_prompt_path"] = ref
            wav = model.generate(it["text"], **kw)
            write_wav(it["out"], wav.squeeze(0).cpu().numpy(), model.sr)
            print("GF_OK", it["out"], flush=True)
        except Exception as e:
            print("GF_ERR", it["out"], repr(e).replace("\n", " ")[:600], flush=True)


# ------------------------------------------------------------------ Whisper check (speech -> text)
def run_transcribe(items):
    import torch
    from transformers import pipeline
    device = 0 if torch.cuda.is_available() else -1
    asr = pipeline("automatic-speech-recognition", model="openai/whisper-small", device=device,
                   torch_dtype=torch.float16 if device == 0 else torch.float32)
    for it in items:
        try:
            with wave.open(it["file"], "rb") as w:
                sr = w.getframerate(); ch = w.getnchannels(); sw = w.getsampwidth()
                raw = w.readframes(w.getnframes())
            if sw != 2:
                raise RuntimeError("expects 16-bit WAV")
            a = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
            if ch > 1:
                a = a.reshape(-1, ch).mean(axis=1)
            if sr != 16000:
                n = int(len(a) * 16000 / sr)
                a = np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a).astype(np.float32)
            gen = {"task": "transcribe"}
            if it.get("language"):
                gen["language"] = it["language"].split("-")[0]
            long = len(a) > 16000 * 29
            text = asr({"raw": a, "sampling_rate": 16000}, generate_kwargs=gen, chunk_length_s=30 if long else None,
                       return_timestamps=True if long else False)["text"].strip()
            print("GF_TEXT", json.dumps({"file": it["file"], "text": text}, ensure_ascii=False), flush=True)
        except Exception as e:
            print("GF_ERR", it["file"], repr(e).replace("\n", " ")[:600], flush=True)


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    with open(sys.argv[1], encoding="utf-8") as f:
        job = json.load(f)
    prov = job["provider"]
    {"kokoro": run_kokoro, "piper": run_piper, "chatterbox": run_chatterbox, "transcribe": run_transcribe}[prov](job["items"])


if __name__ == "__main__":
    main()

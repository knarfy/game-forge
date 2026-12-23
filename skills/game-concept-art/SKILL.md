---
name: game-concept-art
description: Generate concept art, character/vehicle/building design sheets, sprites, pixel art, tileable textures, UI icons, dialogue portraits and backgrounds with Game Forge image_generate (local SDXL on GPU, OpenAI gpt-image, Stability), and turn concepts into 3D with model_from_image. Use when the user asks for art, a concept, a sprite, an icon, a texture, a portrait or a mood board.
---

# 2D art with Game Forge

`image_generate {name, prompt, kind, provider?, aspect, transparent?, negative?, seed?}` — result image is returned; review it.

Kinds add framing: concept, character_sheet, sprite, pixel_art, texture, icon, portrait, background, ui.
Providers: `sdxl` local (free, RTX GPU, first run downloads ~7 GB, ~20–40 s/image), `openai` (best prompt following, `transparent: true` for sprites/icons), `stability`.

## Prompt formula
`[subject + key details], [art style], [palette from the brief], [lighting/mood], [composition]`
- "plump cheerful shopkeeper woman in her fifties, hair bun, cream apron over sage-green shirt, stylized low-poly game art, warm palette #7a9e7e #f2ead3, soft lighting" + kind `character_sheet`.
- Reuse the same style sentence and palette for every asset (consistency). Fix `seed` to make controlled variations.
- Negative (sdxl): "text, watermark, blurry, extra limbs, cropped".

## Pipelines
- **Concept → 3D**: character_sheet or concept image → `model_from_image` (Meshy) → preview → import.
- **Concept → Blender**: look at the concept and reproduce proportions/colors with `model_character` / `model_script` (offline).
- **Portraits** for the dialogue box: kind portrait, one per character and emotion (`marta_happy`, `marta_sad`), same seed.
- **Textures**: kind texture, then `image_process` to 1024 or 512 (power of two).
- **Pixel art**: kind pixel_art, then `image_process {pixelate: 8}` for crisp pixels.

Mention licensing from the result (`license` field) when the art is meant to ship.

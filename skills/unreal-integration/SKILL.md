---
name: unreal-integration
description: Use Game Forge assets and dialogue in Unreal Engine 5 — automatic Python import of FBX/WAV/PNG into /Game/GameForge, the UGFDialogueSubsystem C++ dialogue runtime for bilingual voiced dialogue, Blueprint usage and compile checks. Use when the engine is Unreal or the user asks to set things up in Unreal.
---

# Unreal Engine 5 integration

## How assets arrive
`engine_import_assets` copies files to `game/RawAssets/GameForge/...` and runs the editor headless with Python (`-run=pythonscript`) to import them:
- `/Game/GameForge/Models/<name>/` — static meshes; characters as skeletal mesh + animations (idle, walk, wave, talk)
- `/Game/GameForge/Music`, `/SFX`, `/Voice/<lang>/<dialogue>/<node>` — SoundWaves (set **Looping** on music)
- `/Game/GameForge/Images/...` — textures
Requires the PythonScriptPlugin + EditorScriptingUtilities (enabled in projects created by engine_create_project). Close the editor before importing, or import from Content Browser manually.

Static props made of several Blender objects are imported as one combined mesh; characters (FBX with bones) as SkeletalMesh + Skeleton + PhysicsAsset + animations.

## scene_build on Unreal (static layout)
Same JSON as Godot (converted: Unreal X = -z·100, Y = x·100, Z = y·100). Creates/rebuilds `/Game/GameForge/Maps/<name>` with sun, SkyAtmosphere, SkyLight, ground, models, primitives, lights and a PlayerStart facing the scene. NPC actors are tagged `gf_npc` and `dialogue:<id>`. Gameplay (character, interaction, dialogue UI) is up to Blueprint/C++: e.g. a Blueprint that on overlap with a `gf_npc` actor reads the dialogue tag and calls the GFDialogueSubsystem.

## Dialogue
`dialogue_export` writes `Content/GameForge/Dialogue/<id>.json` (staged as non-UFS for packaging) and, if the project has C++ (`Source/<Module>/`), installs `UGFDialogueSubsystem` and adds Json/JsonUtilities to the module's Build.cs.
- Blueprint project? Add any C++ class from the editor (Tools → New C++ Class) to create the module, then run `dialogue_export` again and build.
- Blueprint usage (Game Instance Subsystem):
  `Get GameInstance → Get Subsystem (GFDialogueSubsystem)` → `Load Dialogue("shopkeeper_intro")` → set `Language` ("es") → `Start` → `Get Speaker Name` / `Get Text` / `Get Choices` → `Choose(i)` or `Advance` (returns false when finished) → `Get Voice` → Play Sound 2D → `Get Event` to trigger gameplay ("open_shop").
- Build a UMG widget: name TextBlock, body TextBlock, VerticalBox of choice buttons.

## Units & axes
Blender meters → FBX exported with unit scale so 1 m = 100 UU. Characters face -Y in Blender; if a mesh faces sideways in UE, rotate the import (Import Rotation Yaw 90) or the actor.

## Checks
`engine_check` runs the CompileAllBlueprints commandlet. C++ compiles happen through the editor or `Build.bat <Project>Editor Win64 Development <uproject>`.

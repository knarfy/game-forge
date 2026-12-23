---
name: unity-integration
description: Use Game Forge assets and dialogue in a Unity 6 project — FBX models with animation takes, music/SFX/voice clips, bilingual voiced dialogue (GFDialogue, GFDialogueBox), C# gameplay scripts and batch-mode compile checks with engine_check. Use when the engine is Unity or the user asks to set things up in Unity.
---

# Unity integration

## Layout
```
game/Assets/GameForge/
  Models/<name>/<name>.fbx        (characters: takes idle, walk, wave, talk)
  Music/*.ogg   SFX/*.wav   Images/<kind>/*.png
  Resources/GameForge/Voice/<lang>/<dialogue>/<node>.ogg
  Resources/GameForge/Dialogue/<id>.json
  Localization/dialogue_strings.csv
  Scripts/GFDialogueData.cs, GFDialogue.cs, GFDialogueBox.cs, GFExpr.cs (GFState vars), GFGameplay.cs (GFInput, GFPlayer, GFNpc, GFHud)
  Editor/GFSceneBuilder.cs        (used by scene_build)
  Scenes/<name>.unity             (from scene_build, first in Build Settings)
```

## scene_build on Unity
Same JSON as Godot (meters, Y up, Godot axes — converted automatically). Runs the editor in batch mode (close the editor first), sets FBX characters to Legacy animation with looping idle/walk/talk, adds MeshColliders, a CharacterController player with camera, GFNpc ("[E] Name", faces the player), GFDialogueBox, looping music and GFHud. Returns a **preview render** of the main camera — look at it. Then open Unity and press Play.
GFInput works with both the old Input Manager and the new Input System.
Unity imports new files when the editor regains focus. `engine_check` runs a batch-mode compile and lists `error CS` lines (the project must be closed in the editor).

## Snippets
```csharp
using GameForge;
// Drop-in UI: add GFDialogueBox (needs an AudioSource) to a GameObject, set playOnStart or:
GetComponent<GFDialogueBox>().language = "es";
GetComponent<GFDialogueBox>().Play("shopkeeper_intro");
// Programmatic
var d = GFDialogue.Load("shopkeeper_intro");
d.Language = "en"; d.EventTriggered += e => { if (e == "open_shop") OpenShop(); };
d.Start(); Debug.Log(d.SpeakerName() + ": " + d.Text());
foreach (var c in d.Choices()) Debug.Log(c.index + ": " + c.text);   // only choices whose condition passes
d.Choose(c.index); d.Advance(); AudioClip voice = d.Voice();
// Variables read/written by dialogue conditions and "set"
GFState.Vars["gold"] = 25.0; bool hasRope = GFState.Flag("has_rope"); double gold = GFState.Num("gold");
```
Music: AudioSource with clip `Assets/GameForge/Music/shop_theme.ogg`, `loop = true`, `playOnAwake = true`.

Models: scene_build switches character FBX to Legacy animation (clips `marta_rig|idle` etc., looping idle/walk/talk) so GFPlayer/GFNpc can play them by name. For Mecanim instead: Rig Generic/Humanoid + an Animator Controller with those clips.

Vehicles: wheel_FL/FR/RL/RR child transforms → rotate around local X, or align WheelColliders to them.

Editor scripts (Assets/Editor/*.cs) with `[MenuItem]` are a good way to automate scene setup; run them in batch mode with `-executeMethod` when needed.

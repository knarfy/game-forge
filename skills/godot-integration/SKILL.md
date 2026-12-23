---
name: godot-integration
description: Put Game Forge assets and dialogue to work in a Godot 4 project — importing glb models with animations, looping music, SFX, voiced bilingual dialogue (GFDialogue + gf_dialogue_box.gd), writing GDScript gameplay and testing it headless with engine_run_godot / engine_check. Use when the engine is Godot or the user asks to wire assets, scenes or scripts in Godot.
---

# Godot 4 integration

## Layout after engine_import_assets / dialogue_export
```
game/
  project.godot
  assets/models/<name>/<name>.glb      (glTF; characters include AnimationPlayer: idle, walk, wave, talk)
  assets/music/*.ogg                   (loop=true already set for looping tracks)
  assets/sfx/*.wav   assets/voice/<lang>/<dialogue>/<node>.ogg   assets/images/<kind>/*.png
  dialogue/<id>.json                   (data with res:// voice paths)
  addons/gameforge/gf_dialogue.gd      (class_name GFDialogue: conditions, set, events, voice)
  addons/gameforge/gf_dialogue_box.gd  (drop-in UI: CanvasLayer, group "gf_dialogue_box", E/Space/1-9)
  addons/gameforge/gf_player.gd        (CharacterBody3D controller: third_person/top_down/first_person)
  addons/gameforge/gf_npc.gd           (Node3D NPC: "[E] Name" prompt, faces player, idle/talk anims)
  addons/gameforge/gf_anim.gd          (GFAnim.setup_loops)
  addons/gameforge/gf_scene_builder.gd, gf_playtest.gd (used by scene_build / engine_playtest)
  scenes/<name>.tscn + <name>.scene.json (from scene_build; edit the JSON and rebuild, or edit the .tscn)
  localization/dialogue_strings.csv.txt (all strings for translators)
```

## Common snippets
Instance a model and play an animation:
```gdscript
var marta := (load("res://assets/models/marta/marta.glb") as PackedScene).instantiate()
add_child(marta)
var ap: AnimationPlayer = marta.find_child("AnimationPlayer", true, false)
ap.play("idle")
```
Music: `var p := AudioStreamPlayer.new(); p.stream = load("res://assets/music/shop_theme.ogg"); add_child(p); p.play()`
Random SFX variation: `load("res://assets/sfx/coin_%02d.wav" % randi_range(1, 3))`
Dialogue box: add a CanvasLayer node with `gf_dialogue_box.gd`, then
```gdscript
$DialogueBox.language = "es"            # or leave empty to follow the OS locale
$DialogueBox.dialogue_event.connect(func(e): if e == "open_shop": open_shop_ui())
$DialogueBox.play("shopkeeper_intro")
```
Programmatic: `var d := GFDialogue.load_dialogue("shopkeeper_intro"); d.start(); d.text(); d.get_choices(); d.choose(i); d.advance(); d.voice()`.

Talk trigger: use `gf_npc.gd` (what scene_build does): a Node3D with the model as child, `dialogue_id`, `display_name`. React to purchases with `$DialogueBox.dialogue_event` and read/write `GFDialogue.state["gold"]` for conditions.
Player: CharacterBody3D with `gf_player.gd` and the character .glb as a child (no model → blue capsule placeholder). It is frozen while a dialogue is open. `auto_target = Vector3(...)` makes it walk by itself (cutscenes, tests).
Character animations idle/walk/run/talk are imported with loop_mode=1 by engine_import_assets; `GFAnim.setup_loops(ap)` also enforces it at runtime.

Vehicles: wheels are child nodes `wheel_FL`, `wheel_FR`, `wheel_RL`, `wheel_RR` — rotate them on their X axis, or replace with VehicleWheel3D at the same positions.

## Write scenes as text
`.tscn` files are plain text; you can create small scenes directly. Minimal 3D scene:
```
[gd_scene load_steps=2 format=3]
[ext_resource type="PackedScene" path="res://assets/models/general_store/general_store.glb" id="1"]
[node name="Town" type="Node3D"]
[node name="Store" parent="." instance=ExtResource("1")]
[node name="Sun" type="DirectionalLight3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 0.5, 0.866, 0, -0.866, 0.5, 0, 10, 0)
[node name="Camera" type="Camera3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 0.94, 0.34, 0, -0.34, 0.94, 0, 6, 14)
```
Set `run/main_scene` in project.godot `[application]` to make it the start scene.

## Build levels with scene_build
Prefer `scene_build` over hand-writing scenes: it places models with trimesh collisions, the player, NPCs, dialogue box, music, sky and HUD, saves `res://scenes/<name>.tscn` and makes it the main scene. Then add game-specific scripts on top.

## Playtest like QA (engine_playtest)
Runs the real game in a window and returns screenshots. Steps: `wait`, `hold` (key + frames), `tap`, `walk_to` (node name or [x,y,z]), `choose` (n-th visible option), `set` (dialogue variables), `probe` (expression: `player().global_position`, `dialogue_text()`, `dialogue_box().dlg.variables`, `node("Marta").is_player_near()`), `screenshot`.
A walk that reports `reached=false` means something blocks the path (collision) — that is how you test walls/buildings.

## Test without opening the editor
- `engine_check` parses every script and reports errors — run it after each scripting change.
- `engine_run_godot` runs a SceneTree script headless; print state and `quit()`:
```gdscript
extends SceneTree
func _initialize():
	var d := GFDialogue.load_dialogue("shopkeeper_intro")
	for lang in ["en", "es"]:
		d.language = lang
		d.start()
		print(lang, ": ", d.text())
	quit()
```
- `engine_open` launches the editor for the user to play.

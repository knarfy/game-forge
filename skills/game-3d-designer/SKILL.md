---
name: game-3d-designer
description: "Design and produce game-ready 3D models — anatomical characters (model_human: skin, hair, clothes, skeleton, animations), buildings, vehicles, props, trees — with Game Forge's Blender tools (model_human, model_building, model_vehicle, model_prop, model_script) or Meshy cloud (model_from_text, model_from_image), exporting glb/fbx for Godot, Unity and Unreal. Use when the user asks to design or create characters, NPCs, buildings, houses, shops, cars, vehicles, props, environments or any 3D asset."
---

# 3D asset design with Game Forge

Every 3D tool returns a **preview sheet** (3/4, front, side, back). Always look at it, say what works and what doesn't, and iterate. The model lives in `assets/models/<name>/` as `.glb` (Godot), `.fbx` (Unity/Unreal) and `.blend` (editable).

## Design first (30 seconds)
From the game brief: art style (low-poly flat colors fits these tools best), palette hex codes, scale, silhouette idea, what makes it readable from the game camera. State it in one line, then generate.

## Pick the path
| Asset | Start with |
|---|---|
| Any person: NPC, player, crowd | **`model_human`** (anatomical, CC0, rigged + idle/walk/talk/wave). `model_character` is only a toy-like blockout: never ship it unless the art bible asks for that style |
| House, shop, tavern, tower, warehouse | `model_building` (style, floors, width/depth, roof, colors, sign_text, windows_lit) |
| Car, van, truck, bus, taxi, police | `model_vehicle` (kind, body_color...) — wheels are separate (`wheel_FL`...) to spin |
| Crate, barrel, table, chair, counter, shelf, lamp_post, fence, chest, potion, sign, trees, bush | `model_prop` |
| Anything else / unique hero assets | `model_script` (Blender Python with the Game Forge helpers) |
| Organic, detailed, realistic | `model_from_text` or `image_generate` concept → `model_from_image` (Meshy, API key) |

## model_script cheat sheet
Shaped modelling first (these make objects look made, not assembled):
- `lathe(name, [(radius, z), ...], loc, mat, segments=32, thickness=0)`: anything round in plan (kettle, cup, bowl, bottle, lamp shade, vase, barrel, column, wheel). Write the silhouette profile bottom to top.
- `pipe(name, [(x,y,z), ...], radius, loc, mat, radii=[...])`: handles, spouts (taper with radii), cables, rails, hoses, ropes, branches, noodles.
- `rounded_box(name, size, loc, mat, radius)`: furniture, appliances, cushions, stone blocks.
- `extrude_outline(name, [(x,z), ...], depth, loc, mat)`: signs, brackets, gates, ornaments, shaped planks.
- `wear(obj, amount, scale)`: irregularity for old wood, stone and metal. `scatter(fn, count, area, center)`: clutter.
Never: a ring of spheres as a handle, balls as food, floating parts, a single box as a counter (build top, panels, trim, legs).
Example kettle: `lathe('kettle', [(0,0),(0.07,0),(0.1,0.02),(0.115,0.07),(0.11,0.12),(0.085,0.16),(0.05,0.175)], (0,0,0), brass, thickness=0.004)`, `pipe('handle', [(-0.06,0,0.17),(-0.05,0,0.27),(0.05,0,0.27),(0.06,0,0.17)], 0.008, material=wood)`, `pipe('spout', [(0.1,0,0.06),(0.16,0,0.1),(0.19,0,0.16)], 0.018, material=brass, radii=[0.02,0.013,0.009])`.

Basics:
Pre-imported: `mat(name, '#hex', metallic, roughness, emission='#hex')`, `box(name,(sx,sy,sz),(x,y,z),mat,bevel,rot=(deg,deg,deg))`, `cylinder(name,r,depth,loc,mat,verts,rot,radius_top)`, `cone`, `sphere(name,r,loc,mat,scale=(..))`, `hemisphere`, `wedge(name,length,width,height,loc,mat,overhang)` (gable roof along X), `pyramid_roof`, `tapered_box(name,bottom=(w,d),top=(w,d),height,loc,mat)`, `mesh_from(name,verts,faces,loc,mat)`, `text_mesh`, `join(objs,name)`, `parent_all(children,parent)`, `mirror_x(obj)`, `array_x(fn,count,spacing)`, `smooth/flat`, generators `make_building/make_vehicle/make_character/make_tree/make_prop(**params)` (call then modify), plus `bpy, math, Vector, Matrix, Euler`.

Conventions: meters; Z up; **front faces -Y**; ground at z=0; locations are centers (box) — put the bottom at z=0 with `z = height/2`. Build from many simple parts with distinct materials; join parts that move together; keep moving parts (doors, wheels, turrets) separate with origins at the pivot.

Example — fountain:
```python
stone = mat("stone", "#9a9a93", roughness=0.9); water = mat("water", "#4aa3df", roughness=0.05)
cylinder("basin", 1.6, 0.5, (0,0,0.25), stone, verts=24)
cylinder("water", 1.45, 0.05, (0,0,0.48), water, verts=24)
cylinder("pillar", 0.25, 1.2, (0,0,1.0), stone, verts=12)
sphere("top", 0.35, (0,0,1.7), stone)
```
Refine an existing model: `model_script` with `base: "<name>"` opens its .blend; reference objects by name (`bpy.data.objects['general_store']`), add parts, recolor (`bpy.data.materials['x'].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = color('#hex')`).

## Budgets & scale
- Characters 1.5–2 m: model_human about 25k tris (game); use detail "low" for crowds. Buildings 2–10k. Vehicles 1–4k. Props < 1k.
- Door height 2.1 m, floor height 3 m, car length 4–5 m, table 0.75 m.
- Check `stats.size_m` and `stats.triangles` in every result.

## Characters (model_human)
1. `model_setup` once: the "humans" engine (MPFB 2 + MakeHuman CC0 assets, about 330 MB, no GPU) must be installed.
2. `model_human_assets`: see installed clothes, hair, skins, eyebrows, eye colours.
3. Translate the character bible into values:
   - body: `sex` (0 female .. 1 male), `age` in years, `muscle`, `weight`, `proportions` (0 ordinary .. 1 heroic), `height_m`, `ethnicity` {caucasian, african, asian} weights;
   - look: `hair` + `hair_color`, `eye_color`, `skin` (auto from age/sex/ethnicity; `toon01` for a stylised look);
   - wardrobe: `clothes` layered in order (outfit, shoes, hat) and `clothes_colors` {asset: "#hex"} to recolour each garment to the palette (texture detail is kept).
4. Look at all four views: silhouette, palette, believable age and build, clothes fit, and that no two characters read the same. Iterate.
5. Rig: `game_engine` (Unreal-style names) or `mixamo` (any Mixamo animation drops in; Unity Humanoid maps it automatically). Animations idle, walk, talk, wave are included.
6. `detail`: game (~25k tris, default), low (crowds), high (cinematics, add `mouth:true` for close-ups).
Example shopkeeper: `{"name":"marta","sex":0,"age":46,"weight":0.6,"height_m":1.66,"ethnicity":{"caucasian":0.85,"asian":0.1,"african":0.05},"hair":"bob02","hair_color":"#3b2416","clothes":["female_casualsuit01","shoes02"],"clothes_colors":{"female_casualsuit01":"#5d7f5a"}}`.
The stock wardrobe is modern (casual, elegant, work, sport suits, shoes, fedora). For other periods, add MakeHuman community clothes packs to the MPFB data folder, or model garments with model_script and parent them to the armature; never fall back to primitives.

## Engine notes
- Godot: `.glb` imports directly (`res://assets/models/<name>/<name>.glb`), animations in an AnimationPlayer.
- Unity: `.fbx` in `Assets/GameForge/Models`; set Rig → Humanoid or Generic, animations split by take name.
- Unreal: `.fbx` imported to `/Game/GameForge/Models/<name>`; skeletal mesh for characters.

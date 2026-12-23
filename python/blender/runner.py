"""Game Forge Blender job runner: blender -b --factory-startup --python runner.py -- job.json"""
import sys, os, json, traceback

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
job = json.load(open(argv[0], encoding="utf-8"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy, math  # noqa: E402
import gf_lib  # noqa: E402
from gf_lib import *  # noqa: F401,F403,E402

result = {"ok": False}
try:
    mode = job["mode"]
    if mode in ("open", "animate", "material_apply", "optimize"):
        bpy.ops.wm.open_mainfile(filepath=job["blend"])
    else:
        gf_lib.reset_scene()
    p = job.get("params") or {}
    if mode == "building":
        gf_lib.make_building(**p)
    elif mode == "vehicle":
        gf_lib.make_vehicle(**p)
    elif mode == "character":
        gf_lib.make_character(**p)
    elif mode == "tree":
        gf_lib.make_tree(**p)
    elif mode == "prop":
        gf_lib.make_prop(**p)
    elif mode == "human":
        import gf_human
        result["human"] = gf_human.make_human(**p)
    elif mode == "human_assets":
        import gf_human
        result["assets"] = gf_human.list_assets()
    elif mode in ("material_create", "kit", "terrain", "animate", "material_apply", "optimize"):
        import gf_studio3d as S
        if mode == "material_create":
            result["material"] = S.create_material(**p)
            if job.get("material_preview"):
                result["preview"] = S.preview_material(p["out_dir"], job["material_preview"], 512)
        elif mode == "kit":
            result["kit"] = S.make_kit(**p)
        elif mode == "terrain":
            result["terrain"] = S.make_terrain(**p)
        elif mode == "animate":
            result["animate"] = S.animate(**p)
        elif mode == "material_apply":
            result["applied"] = S.apply_materials(**p)
        elif mode == "optimize":
            result["optimize"] = S.optimize(job["out_base"], **p)
        if mode in ("material_create", "kit", "terrain", "optimize"):
            result["ok"] = True
            raise SystemExit
    elif mode == "import":
        f = job["file"]
        ext = os.path.splitext(f)[1].lower()
        if ext in (".glb", ".gltf"):
            bpy.ops.import_scene.gltf(filepath=f)
        elif ext == ".fbx":
            bpy.ops.import_scene.fbx(filepath=f)
        elif ext == ".obj":
            bpy.ops.wm.obj_import(filepath=f)
    if job.get("script"):
        ns = {k: getattr(gf_lib, k) for k in dir(gf_lib) if not k.startswith("__")}
        ns.update({"bpy": bpy, "math": math, "PARAMS": p})
        exec(compile(job["script"], "<model_script>", "exec"), ns)
    bpy.context.view_layer.update()
    if mode == "human_assets":
        result["ok"] = True
        raise SystemExit
    result["stats"] = gf_lib.stats()
    if job.get("formats"):
        result["files"] = gf_lib.export(job["out_base"], job["formats"])
    if job.get("preview"):
        pv = job["preview"]
        result["preview"] = gf_lib.render_preview(job["out_base"] + "_preview.png", pv.get("views") or ("three_quarter", "front", "side", "back"), pv.get("size", 512))
    result["ok"] = True
except SystemExit:
    pass
except Exception as e:
    result["error"] = "".join(traceback.format_exception(type(e), e, e.__traceback__))[-4000:]

with open(job["result"], "w", encoding="utf-8") as fh:
    json.dump(result, fh, indent=2)

"""Game Forge anatomical humans through MPFB (MakeHuman Plugin For Blender).

Output assets (meshes, skins, clothes, hair) are CC0. Requires the MPFB extension and the MakeHuman
system asset pack installed in the Game Forge Blender profile (BLENDER_USER_RESOURCES), see audio/3d setup.
"""
import os, math, re
import bpy
from mathutils import Vector, Quaternion
import gf_lib

_MPFB = None


def enable_mpfb():
    global _MPFB
    if _MPFB:
        return _MPFB
    import addon_utils
    for mod in ("bl_ext.user_default.mpfb", "bl_ext.blender_org.mpfb", "mpfb"):
        try:
            m = addon_utils.enable(mod, default_set=True, persistent=False)
            if m:
                _MPFB = mod
                return mod
        except Exception:
            continue
    raise RuntimeError("MPFB is not installed in the Game Forge Blender profile. Run model_setup {\"install\":[\"humans\"]}.")


def _svc(name):
    mod = enable_mpfb()
    import importlib
    return importlib.import_module(f"{mod}.services.{name}")


# ------------------------------------------------------------------ assets

CATEGORIES = ("clothes", "hair", "eyebrows", "eyelashes", "skins", "proxymeshes", "eyes")


def _asset_roots(sub):
    AssetService = _svc("assetservice").AssetService
    return [r for r in AssetService.get_asset_roots(sub) if os.path.isdir(r)]


def list_assets():
    out = {}
    for cat in CATEGORIES:
        items = {}
        ext = {"skins": ".mhmat", "proxymeshes": ".proxy"}.get(cat, ".mhclo")
        if cat == "eyes":
            for root in _asset_roots("eyes"):
                mats = os.path.join(root, "materials")
                if os.path.isdir(mats):
                    for f in os.listdir(mats):
                        if f.endswith(".mhmat"):
                            items[f[:-6]] = "eye colour"
            out["eye_colors"] = sorted(items)
            continue
        for root in _asset_roots(cat):
            for dirpath, _d, files in os.walk(root):
                for f in files:
                    if f.endswith(ext) and "materials" not in dirpath:
                        key = f[: -len(ext)]
                        tags = []
                        try:
                            with open(os.path.join(dirpath, f), encoding="utf-8", errors="ignore") as fh:
                                for line in fh:
                                    if line.startswith("tag "):
                                        tags.append(line[4:].strip().lower())
                        except Exception:
                            pass
                        items[key] = ", ".join(t for t in tags if t not in ("makehuman", "mpfb"))[:120]
        out[cat] = items
    return out


def _find(cat, key, ext):
    AssetService = _svc("assetservice").AssetService
    if not key:
        return ""
    fn = key if key.endswith(ext) else key + ext
    if AssetService.find_asset_absolute_path(fn, asset_subdir=cat):
        return fn
    names = set()
    for root in _asset_roots(cat):
        for dirpath, _d, files in os.walk(root):
            names.update(f[: -len(ext)] for f in files if f.endswith(ext) and "materials" not in dirpath)
    raise ValueError(f"Unknown {cat} asset '{key}'. Installed: {', '.join(sorted(names)) or 'none'}")


# ------------------------------------------------------------------ phenotype helpers

def age_value(years):
    """MakeHuman age macro: 0 -> 1 y, 0.1875 -> 11 y, 0.5 -> 25 y, 1 -> 90 y."""
    y = max(1.0, min(90.0, float(years)))
    if y <= 11:
        return (y - 1) / 10 * 0.1875
    if y <= 25:
        return 0.1875 + (y - 11) / 14 * 0.3125
    return 0.5 + (y - 25) / 65 * 0.5


def auto_skin(sex, years, ethnicity):
    group = "young" if years < 35 else "middleage" if years < 58 else "old"
    eth = max(ethnicity, key=lambda k: ethnicity[k])
    return f"{group}_{eth}_{'male' if sex >= 0.5 else 'female'}"


def _hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def _srgb_to_lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def tint_object(obj, hex_color, strength=1.0):
    """Recolour an object's base-colour textures (baked into a new image, so glTF/FBX keep it).
    Keeps the texture's detail: luminance is remapped so the average becomes the requested colour."""
    import numpy as np
    target = np.array(_hex_rgb(hex_color), dtype=np.float32)  # image.pixels of 8-bit PNGs are sRGB-encoded
    target_lin = np.array([_srgb_to_lin(c) for c in target], dtype=np.float32)
    done = set()
    for slot in obj.material_slots:
        m = slot.material
        if not m or not m.use_nodes:
            continue
        for node in m.node_tree.nodes:
            if node.type != "TEX_IMAGE" or not node.image:
                continue
            linked_to_color = any(l.to_socket.name in ("Base Color", "Color", "Color1", "A") for l in node.outputs[0].links)
            if not linked_to_color or node.image.name in done:
                continue
            src = node.image
            w, h = src.size
            if w == 0:
                continue
            px = np.empty(w * h * 4, dtype=np.float32)
            src.pixels.foreach_get(px)
            px = px.reshape(-1, 4)
            lum = px[:, 0] * 0.2126 + px[:, 1] * 0.7152 + px[:, 2] * 0.0722
            mask = (px[:, 3] > 0.05) & (lum > 0.03)  # ignore empty UV space
            mean = float(lum[mask].mean()) if mask.any() else 0.5
            rel = (lum / max(mean, 1e-3))[:, None]
            col = np.clip(rel * target[None, :], 0, 1)
            px[:, :3] = px[:, :3] * (1 - strength) + col * strength
            new = bpy.data.images.new(f"{src.name}_tint", w, h, alpha=True)
            new.pixels.foreach_set(px.ravel())
            new.pack()
            node.image = new
            done.add(new.name)
        # untextured materials: set the base colour directly
        bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf and not bsdf.inputs["Base Color"].is_linked:
            bsdf.inputs["Base Color"].default_value = (*target_lin, 1)


def fix_alpha(obj, mode, cutoff=0.4):
    """glTF alpha: OPAQUE (unlink alpha) or MASK (alpha -> 1 - (a < cutoff), the pattern the glTF exporter maps to MASK)."""
    for slot in obj.material_slots:
        m = slot.material
        if not m or not m.use_nodes:
            continue
        nt = m.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        a = bsdf.inputs["Alpha"]
        src = a.links[0].from_socket if a.is_linked else None
        for l in list(a.links):
            nt.links.remove(l)
        a.default_value = 1.0
        try:
            m.surface_render_method = "DITHERED"
        except Exception:
            pass
        if mode == "MASK" and src is not None:
            lt = nt.nodes.new("ShaderNodeMath"); lt.operation = "LESS_THAN"; lt.inputs[1].default_value = cutoff
            sub = nt.nodes.new("ShaderNodeMath"); sub.operation = "SUBTRACT"; sub.inputs[0].default_value = 1.0
            nt.links.new(src, lt.inputs[0]); nt.links.new(lt.outputs[0], sub.inputs[1]); nt.links.new(sub.outputs[0], a)
            try:
                m.blend_method = "CLIP"
                m.alpha_threshold = cutoff
            except Exception:
                pass
        try:
            m.use_backface_culling = mode == "OPAQUE"
        except Exception:
            pass


# ------------------------------------------------------------------ animation

SEMANTIC = {
    "game_engine": dict(pelvis="pelvis", spine1="spine_01", spine2="spine_02", spine3="spine_03", neck="neck_01", head="head",
                        clav_l="clavicle_l", clav_r="clavicle_r", arm_l="upperarm_l", arm_r="upperarm_r",
                        fore_l="lowerarm_l", fore_r="lowerarm_r", hand_l="hand_l", hand_r="hand_r",
                        thigh_l="thigh_l", thigh_r="thigh_r", calf_l="calf_l", calf_r="calf_r", foot_l="foot_l", foot_r="foot_r"),
    "mixamo": dict(pelvis="mixamorig:Hips", spine1="mixamorig:Spine", spine2="mixamorig:Spine1", spine3="mixamorig:Spine2",
                   neck="mixamorig:Neck", head="mixamorig:Head", clav_l="mixamorig:LeftShoulder", clav_r="mixamorig:RightShoulder",
                   arm_l="mixamorig:LeftArm", arm_r="mixamorig:RightArm", fore_l="mixamorig:LeftForeArm", fore_r="mixamorig:RightForeArm",
                   hand_l="mixamorig:LeftHand", hand_r="mixamorig:RightHand", thigh_l="mixamorig:LeftUpLeg", thigh_r="mixamorig:RightUpLeg",
                   calf_l="mixamorig:LeftLeg", calf_r="mixamorig:RightLeg", foot_l="mixamorig:LeftFoot", foot_r="mixamorig:RightFoot"),
}
SEMANTIC["mixamo_unity"] = SEMANTIC["mixamo"]
SEMANTIC["game_engine_with_breast"] = SEMANTIC["game_engine"]

ORDER = ["pelvis", "spine1", "spine2", "spine3", "neck", "head", "clav_l", "clav_r", "arm_l", "arm_r", "fore_l", "fore_r",
         "hand_l", "hand_r", "thigh_l", "thigh_r", "calf_l", "calf_r", "foot_l", "foot_r"]


def _side_sign(arm, names):
    """+1 when the *_l bones sit on +X (character faces -Y), so poses can be written once."""
    b = arm.data.bones.get(names["arm_l"])
    return 1.0 if (b and b.head_local.x > 0) else -1.0


def _mirror(v, sx):
    return Vector((v[0] * sx, v[1], v[2]))


def _apply_pose(arm, names, pose, sx):
    """pose: semantic -> ("dir", (x,y,z)) world direction for the bone, or ("rot", axis, deg) world-space rotation.
    Directions/axes are written for the character's LEFT side; x is mirrored for *_r bones. Front is -Y."""
    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = (1, 0, 0, 0)
    bpy.context.view_layer.update()
    mw = arm.matrix_world.to_quaternion()
    for sem in ORDER:
        if sem not in pose:
            continue
        pb = arm.pose.bones.get(names[sem])
        if not pb:
            continue
        spec = pose[sem]
        right = sem.endswith("_r")
        bpy.context.view_layer.update()
        R = mw @ pb.matrix.to_quaternion()  # bone frame, world space, with parents posed
        if spec[0] == "dir":
            d = Vector(spec[1])
            if right:
                d.x = -d.x
            d = _mirror(d, sx).normalized()
            cur = (R @ Vector((0, 1, 0))).normalized()
            delta = cur.rotation_difference(d)
        else:
            ax = Vector(spec[1])
            if right:
                ax = Vector((ax.x, -ax.y, -ax.z))  # mirror a rotation across the YZ plane
            ax = _mirror(ax, sx) if sx < 0 else ax
            delta = Quaternion(ax.normalized(), math.radians(spec[2]))
        local = R.inverted() @ delta @ R
        pb.rotation_quaternion = local
    bpy.context.view_layer.update()


def _key_all(arm, names, frame):
    for sem in ORDER:
        pb = arm.pose.bones.get(names[sem])
        if pb:
            pb.keyframe_insert("rotation_quaternion", frame=frame)
    root = arm.pose.bones.get(names["pelvis"])
    if root:
        root.keyframe_insert("location", frame=frame)


def _set_pelvis_offset(arm, names, dz):
    pb = arm.pose.bones.get(names["pelvis"])
    if not pb:
        return
    # convert a world-Z offset into the pelvis bone's local space
    m = (arm.matrix_world @ pb.bone.matrix_local).to_3x3().inverted()
    pb.location = m @ Vector((0, 0, dz))


ARMS_DOWN = {"arm_l": ("dir", (0.22, 0.04, -1)), "fore_l": ("dir", (0.12, -0.18, -1))}


def _poses(anim):
    """Keyframes: list of (frame, pose dict, pelvis_dz)."""
    base = dict(ARMS_DOWN)
    base.update({"arm_r": ARMS_DOWN["arm_l"], "fore_r": ARMS_DOWN["fore_l"]})
    if anim == "idle":
        keys = []
        for f, a in ((1, 0.0), (37, 1.0), (73, 0.0)):
            p = dict(base)
            p["spine2"] = ("rot", (1, 0, 0), -1.6 * a)
            p["head"] = ("rot", (1, 0, 0), 1.5 * a)
            p["arm_l"] = ("dir", (0.22 + 0.02 * a, 0.04, -1))
            p["arm_r"] = ("dir", (0.22 + 0.02 * a, 0.04, -1))
            keys.append((f, p, -0.004 * a))
        return keys
    if anim == "walk":
        def stride(s, passing=False):
            p = dict(base)
            if not passing:
                # s=+1: left leg forward, right leg back
                p["thigh_l"] = ("dir", (0.02, -0.42 * s, -1)); p["thigh_r"] = ("dir", (0.02, 0.42 * s, -1))
                p["calf_l"] = ("dir", (0.0, -0.30 * s if s > 0 else 0.55, -1))
                p["calf_r"] = ("dir", (0.0, 0.55 if s > 0 else 0.30, -1))
                p["arm_l"] = ("dir", (0.2, 0.38 * s, -1)); p["arm_r"] = ("dir", (0.2, -0.38 * s, -1))
                p["fore_l"] = ("dir", (0.1, 0.1 * s - 0.35, -1)); p["fore_r"] = ("dir", (0.1, -0.1 * s - 0.35, -1))
                p["pelvis"] = ("rot", (0, 0, 1), 5 * s)
                p["spine2"] = ("rot", (0, 0, 1), -7 * s)
            else:
                # passing pose: s=+1 -> left leg swinging through (bent), right leg supporting
                sw, st = ("thigh_l", "calf_l") if s > 0 else ("thigh_r", "calf_r")
                sp, sc = ("thigh_r", "calf_r") if s > 0 else ("thigh_l", "calf_l")
                p[sw] = ("dir", (0.02, -0.12, -1)); p[st] = ("dir", (0.0, 0.62, -1))
                p[sp] = ("dir", (0.02, 0.02, -1)); p[sc] = ("dir", (0.0, 0.04, -1))
            return p
        return [(1, stride(1), -0.03), (7, stride(-1, True), 0.0), (13, stride(-1), -0.03), (19, stride(1, True), 0.0), (25, stride(1), -0.03)]
    if anim == "wave":
        keys = [(1, dict(base), 0.0)]
        for i, f in enumerate((10, 17, 24, 31, 38)):
            p = dict(base)
            s = 1 if i % 2 == 0 else -1
            p["arm_r"] = ("dir", (0.75, -0.25, 0.55))
            p["fore_r"] = ("dir", (0.18 + 0.32 * s, -0.12, 1))
            p["head"] = ("rot", (0, 0, 1), -6)
            keys.append((f, p, 0.0))
        keys.append((50, dict(base), 0.0))
        return keys
    if anim == "talk":
        keys = []
        for f, a in ((1, 0), (10, 1), (20, -1), (30, 1), (40, 0)):
            p = dict(base)
            p["arm_r"] = ("dir", (0.25, -0.15, -1))
            p["fore_r"] = ("dir", (0.18 + 0.1 * a, -1, -0.15 + 0.12 * a))
            p["arm_l"] = ("dir", (0.24, -0.05, -1))
            p["fore_l"] = ("dir", (0.25, -0.75, -0.6 - 0.1 * a))
            p["head"] = ("rot", (1, 0, 0), 3 * a)
            p["neck"] = ("rot", (0, 0, 1), 4 * a)
            keys.append((f, p, 0.0))
        return keys
    if anim == "run":
        def rs(s, passing=False):
            p = dict(base)
            if not passing:
                p["thigh_l"] = ("dir", (0.02, -0.75 * s if s > 0 else 0.55, -1)); p["thigh_r"] = ("dir", (0.02, 0.55 if s > 0 else -0.75, -1))
                p["calf_l"] = ("dir", (0.0, -0.2 if s > 0 else 1.1, -1 if s > 0 else -0.6))
                p["calf_r"] = ("dir", (0.0, 1.1 if s > 0 else -0.2, -0.6 if s > 0 else -1))
                p["arm_l"] = ("dir", (0.25, 0.55 * s, -1)); p["arm_r"] = ("dir", (0.25, -0.55 * s, -1))
                p["fore_l"] = ("dir", (0.1, -1, -0.1 + 0.3 * s)); p["fore_r"] = ("dir", (0.1, -1, -0.1 - 0.3 * s))
                p["spine1"] = ("rot", (1, 0, 0), 8)
                p["pelvis"] = ("rot", (0, 0, 1), 7 * s)
                p["spine2"] = ("rot", (0, 0, 1), -9 * s)
            else:
                sw, st = ("thigh_l", "calf_l") if s > 0 else ("thigh_r", "calf_r")
                sp, sc = ("thigh_r", "calf_r") if s > 0 else ("thigh_l", "calf_l")
                p[sw] = ("dir", (0.02, -0.3, -1)); p[st] = ("dir", (0.0, 1.2, -0.4))
                p[sp] = ("dir", (0.02, 0.05, -1)); p[sc] = ("dir", (0.0, 0.15, -1))
                p["arm_l"] = ("dir", (0.25, 0.0, -1)); p["arm_r"] = ("dir", (0.25, 0.0, -1))
                p["fore_l"] = ("dir", (0.1, -1, -0.1)); p["fore_r"] = ("dir", (0.1, -1, -0.1))
                p["spine1"] = ("rot", (1, 0, 0), 8)
            return p
        return [(1, rs(1), -0.05), (5, rs(-1, True), 0.02), (9, rs(-1), -0.05), (13, rs(1, True), 0.02), (17, rs(1), -0.05)]
    if anim == "nod":
        return [(f, dict(base, head=("rot", (1, 0, 0), a), neck=("rot", (1, 0, 0), a * 0.4)), 0.0) for f, a in ((1, 0), (8, 14), (15, -2), (22, 11), (30, 0))]
    if anim == "shake_head":
        return [(f, dict(base, head=("rot", (0, 0, 1), a), neck=("rot", (0, 0, 1), a * 0.4)), 0.0) for f, a in ((1, 0), (8, 20), (16, -20), (24, 16), (32, -10), (40, 0))]
    if anim == "shrug":
        up = dict(base, clav_l=("dir", (1, 0.05, 0.45)), clav_r=("dir", (1, 0.05, 0.45)),
                  arm_l=("dir", (0.45, -0.1, -1)), arm_r=("dir", (0.45, -0.1, -1)),
                  fore_l=("dir", (0.6, -1, 0.05)), fore_r=("dir", (0.6, -1, 0.05)), head=("rot", (0, 1, 0), 8))
        return [(1, dict(base), 0.0), (10, up, 0.0), (26, up, 0.0), (38, dict(base), 0.0)]
    if anim == "point":
        pt = dict(base, arm_r=("dir", (0.15, -1, 0.12)), fore_r=("dir", (0.05, -1, 0.15)), head=("rot", (0, 0, 1), -5), spine2=("rot", (0, 0, 1), -6))
        return [(1, dict(base), 0.0), (10, pt, 0.0), (40, pt, 0.0), (52, dict(base), 0.0)]
    if anim == "bow":
        b = dict(base, spine1=("rot", (1, 0, 0), 16), spine2=("rot", (1, 0, 0), 12), spine3=("rot", (1, 0, 0), 8), head=("rot", (1, 0, 0), 10))
        return [(1, dict(base), 0.0), (14, b, 0.0), (30, b, 0.0), (46, dict(base), 0.0)]
    if anim == "cross_arms":
        c = dict(base, arm_l=("dir", (0.35, -0.45, -1)), arm_r=("dir", (0.35, -0.45, -1)),
                 fore_l=("dir", (-1, -0.45, 0.14)), fore_r=("dir", (-1, -0.3, 0.02)), head=("rot", (1, 0, 0), -3))
        return [(1, c, 0.0), (40, dict(c, spine2=("rot", (1, 0, 0), -1.5)), -0.003), (80, c, 0.0)]
    if anim == "lean_counter":
        l = dict(base, spine1=("rot", (1, 0, 0), 12), spine2=("rot", (1, 0, 0), 6), arm_l=("dir", (0.2, -0.65, -0.75)), arm_r=("dir", (0.2, -0.65, -0.75)),
                 fore_l=("dir", (-0.15, -1, -0.15)), fore_r=("dir", (-0.15, -1, -0.15)))
        return [(1, l, 0.0), (45, dict(l, head=("rot", (0, 0, 1), 6)), 0.0), (90, l, 0.0)]
    if anim == "wipe":
        keys = []
        for i, f in enumerate((1, 9, 17, 25, 33)):
            s_ = 1 if i % 2 == 0 else -1
            p = dict(base, spine1=("rot", (1, 0, 0), 10), arm_r=("dir", (0.3, -0.75, -0.65)), fore_r=("dir", (0.45 * s_, -1, -0.35)),
                     arm_l=("dir", (0.25, -0.4, -0.9)), fore_l=("dir", (-0.1, -1, -0.4)))
            keys.append((f, p, 0.0))
        return keys
    if anim == "pour":
        hold = dict(base, arm_r=("dir", (0.25, -0.8, -0.5)), fore_r=("dir", (0.1, -1, 0.1)))
        tilt = dict(hold, hand_r=("rot", (0, 1, 0), -45), spine2=("rot", (0, 0, 1), -4))
        return [(1, dict(base), 0.0), (12, hold, 0.0), (22, tilt, 0.0), (44, tilt, 0.0), (54, hold, 0.0), (64, dict(base), 0.0)]
    if anim == "stir":
        keys = []
        for i in range(5):
            a = i / 4 * 2 * math.pi
            keys.append((1 + i * 8, dict(base, spine1=("rot", (1, 0, 0), 6), arm_r=("dir", (0.2, -0.55, -0.8)),
                                         fore_r=("dir", (0.1 + 0.18 * math.cos(a), -1, -0.45 + 0.18 * math.sin(a)))), 0.0))
        return keys
    if anim == "sit":
        s_ = dict(base, thigh_l=("dir", (0.08, -1, -0.05)), thigh_r=("dir", (0.08, -1, -0.05)), calf_l=("dir", (0.0, -0.05, -1)), calf_r=("dir", (0.0, -0.05, -1)),
                  arm_l=("dir", (0.15, -0.35, -1)), arm_r=("dir", (0.15, -0.35, -1)), fore_l=("dir", (0.05, -1, -0.3)), fore_r=("dir", (0.05, -1, -0.3)), spine1=("rot", (1, 0, 0), 4))
        return [(1, s_, -0.42), (40, dict(s_, spine2=("rot", (1, 0, 0), -1.5)), -0.42), (80, s_, -0.42)]
    raise ValueError(f"unknown animation {anim}")


def add_animations(arm, rig, anims):
    names = SEMANTIC.get(rig)
    if not names or not anims:
        return []
    sx = _side_sign(arm, names)
    arm.animation_data_create()
    made = []
    for anim in anims:
        act = bpy.data.actions.new(anim)
        act.use_fake_user = True
        arm.animation_data.action = act
        for f, pose, dz in _poses(anim):
            _apply_pose(arm, names, pose, sx)
            _set_pelvis_offset(arm, names, dz)
            _key_all(arm, names, f)
        try:
            track = arm.animation_data.nla_tracks.new()
            track.name = anim
            track.strips.new(anim, 1, act)
            track.mute = True
        except Exception:
            pass
        made.append(anim)
    arm.animation_data.action = bpy.data.actions.get(anims[0])
    bpy.context.scene.frame_set(1)
    return made



# ------------------------------------------------------------------ face shapes (lip sync, blinks, expressions)

FACE_SHAPES = {
    "mouth_open": [("mouth-open", 1.0)],
    "blink": [("eye-left-closure", 1.0), ("eye-right-closure", 1.0)],
    "smile": [("mouth-corner-puller", 0.85), ("mouth-upward-retraction", 0.25)],
    "frown": [("mouth-depression", 0.8)],
    "brows_up": [("eyebrows-left-up", 1.0), ("eyebrows-right-up", 1.0)],
    "brows_down": [("eyebrows-left-down", 1.0), ("eyebrows-right-down", 1.0)],
    "lips_round": [("mouth-pursing", 0.7), ("mouth-protusion", 0.4)],
}


def ObjectKind(o):
    try:
        OS = _svc("objectservice").ObjectService
        return str(OS.get_object_type(o) or "").lower()
    except Exception:
        return ""


def apply_masks(obj):
    """Bake MASK modifiers (skin hidden under clothes) into the mesh with bmesh so shape keys survive export."""
    masks = [m for m in obj.modifiers if m.type == "MASK" and m.mode == "VERTEX_GROUP" and m.vertex_group]
    if not masks:
        return 0
    import bmesh as _bm
    me = obj.data
    gi = {obj.vertex_groups[m.vertex_group].index: m for m in masks if m.vertex_group in obj.vertex_groups}
    drop = set()
    for v in me.vertices:
        groups = {g.group: g.weight for g in v.groups}
        for idx, m in gi.items():
            inside = groups.get(idx, 0.0) > m.threshold
            if (m.invert_vertex_group and inside) or (not m.invert_vertex_group and not inside):
                drop.add(v.index)
    bm = _bm.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    _bm.ops.delete(bm, geom=[bm.verts[i] for i in drop], context="VERTS")
    bm.to_mesh(me)
    bm.free()
    for m in masks:
        obj.modifiers.remove(m)
    return len(drop)


def add_face_shapes(basemesh, ethnicity, shapes=None):
    """Bake MakeHuman expression units into shape keys on the fitted meshes (proxy body, eyebrows, eyelashes, hair,
    clothes): for each shape the base mesh takes the targets, every fitted mesh is refitted and its vertices are stored."""
    TS = _svc("targetservice").TargetService
    CS = _svc("clothesservice").ClothesService
    eth = max(ethnicity, key=ethnicity.get) if ethnicity else "caucasian"
    tdir = None
    from importlib import import_module
    roots = [os.path.join(os.path.dirname(import_module(_MPFB).__file__), "data", "targets")]
    try:
        roots += _asset_roots("targets")
    except Exception:
        pass
    for root in roots:
        d = os.path.join(root, "expression", "units", eth)
        if os.path.isdir(d):
            tdir = d
    if not tdir:
        return []
    fitted = []
    for o in bpy.data.objects:
        if o.type != "MESH" or o == basemesh:
            continue
        rest = [v.co.copy() for v in o.data.vertices]
        try:
            CS.fit_clothes_to_human(o, basemesh, set_parent=False)
            fitted.append((o, rest))
        except Exception as e:
            print("GF_WARN face: cannot refit", o.name, e)
    captured = {o.name: {} for o, _ in fitted}
    made = []
    for shape in (shapes or FACE_SHAPES.keys()):
        parts = FACE_SHAPES.get(shape)
        if not parts:
            continue
        names = []
        for t, w in parts:
            f = os.path.join(tdir, t + ".target.gz")
            if not os.path.exists(f):
                continue
            n = "gf_face_" + t
            if basemesh.data.shape_keys and n in basemesh.data.shape_keys.key_blocks:
                basemesh.data.shape_keys.key_blocks[n].value = w
            else:
                TS.load_target(basemesh, f, weight=w, name=n)
            names.append(n)
        if not names:
            continue
        for o, _ in fitted:
            CS.fit_clothes_to_human(o, basemesh, set_parent=False)
            captured[o.name][shape] = [v.co.copy() for v in o.data.vertices]
        for n in names:
            basemesh.data.shape_keys.key_blocks[n].value = 0.0
        made.append(shape)
    for o, rest in fitted:
        for v, c in zip(o.data.vertices, rest):
            v.co = c
        nm = o.name.lower()
        if "eyelash" in nm:
            allowed = {"blink"}
        elif "eyebrow" in nm:
            allowed = {"brows_up", "brows_down", "frown"}
        elif o.get("gf_is_body") or ObjectKind(o) == "proxymeshes":
            allowed = set(FACE_SHAPES)
        else:
            allowed = set()  # hair, clothes, eyes: refitting them to a moving jaw only adds wobble
        moved = {k: co for k, co in captured[o.name].items() if k in allowed and any((a - b).length > 1e-5 for a, b in zip(co, rest))}
        if os.environ.get("GF_DEBUG_FACE"):
            print("GF_FACE", o.name, {k: round(max((a - b).length for a, b in zip(co, rest)), 5) for k, co in captured[o.name].items()})
        if not moved:
            continue
        if not o.data.shape_keys:
            o.shape_key_add(name="Basis", from_mix=False)
        for k, co in moved.items():
            sk = o.shape_key_add(name=k, from_mix=False)
            for i, c in enumerate(co):
                sk.data[i].co = c
            sk.value = 0.0  # rest face; engines drive the weights
    # remove the temporary expression keys from the base mesh
    if basemesh.data.shape_keys:
        for kb in list(basemesh.data.shape_keys.key_blocks):
            if kb.name.startswith("gf_face_") or kb.name.startswith("temporary_fitting_key"):
                basemesh.shape_key_remove(kb)
    return made

# ------------------------------------------------------------------ builder

def make_human(name="human", sex=0.5, age=30, muscle=0.5, weight=0.5, height_m=None, proportions=0.5,
               ethnicity=None, skin=None, eye_color="brown", hair="short02", hair_color=None,
               eyebrows=None, eyelashes="eyelashes02", clothes=("male_casualsuit01", "shoes01"), clothes_colors=None,
               detail="game", rig="game_engine", animations=("idle", "walk", "talk", "wave"), mouth=False, extra_targets=None,
               face=True):
    """Build an anatomical, clothed, rigged human. clothes_colors: {asset_name: "#hex"} recolours textures.
    detail: game (proxy mesh, about 15-25k tris), high (full base mesh), low (very light proxy)."""
    HumanService = _svc("humanservice").HumanService
    ethnicity = ethnicity or {"caucasian": 0.34, "african": 0.33, "asian": 0.33}
    tot = sum(ethnicity.values()) or 1
    ethnicity = {k: float(ethnicity.get(k, 0)) / tot for k in ("caucasian", "african", "asian")}
    female = sex < 0.5
    info = HumanService._create_default_human_info_dict()
    info["name"] = name
    info["phenotype"].update({"gender": float(sex), "age": age_value(age), "muscle": float(muscle), "weight": float(weight),
                              "proportions": float(proportions), "height": 0.5, "race": ethnicity})
    info["rig"] = rig or ""
    info["eyes"] = _find("eyes", "low-poly" if detail != "high" else "high-poly", ".mhclo")
    info["eyebrows"] = _find("eyebrows", eyebrows or ("eyebrow010" if female else "eyebrow001"), ".mhclo")
    info["eyelashes"] = _find("eyelashes", eyelashes, ".mhclo") if eyelashes else ""
    info["hair"] = _find("hair", hair, ".mhclo") if hair and hair != "none" else ""
    if mouth:
        info["teeth"] = _find("teeth", "teeth_base", ".mhclo")
        info["tongue"] = _find("tongue", "tongue01", ".mhclo")
    proxy = {"game": "female_generic" if female else "male_generic", "low": "proxy741", "high": ""}[detail]
    info["proxy"] = _find("proxymeshes", proxy, ".proxy") if proxy else ""
    info["clothes"] = [_find("clothes", c, ".mhclo") for c in (clothes or [])]
    info["skin_mhmat"] = _find("skins", skin or auto_skin(sex, age, ethnicity), ".mhmat")
    info["skin_material_type"] = "GAMEENGINE"
    info["eyes_material_type"] = "GAMEENGINE"
    info["clothes_material_type"] = "GAMEENGINE"
    if eye_color:
        info["eyes_material_settings"] = {}
    if extra_targets:
        info["targets"] = [{"target": t, "value": float(v)} for t, v in extra_targets.items()]
    s = HumanService.get_default_deserialization_settings()
    s["subdiv_levels"] = 0
    s["override_skin_model"] = "GAMEENGINE"
    s["override_clothes_model"] = "GAMEENGINE"
    s["override_eyes_model"] = "GAMEENGINE"
    basemesh = HumanService.deserialize_from_dict(info, s)

    # eye colour
    if eye_color:
        try:
            MaterialService = _svc("materialservice").MaterialService
            eyes = next((o for o in bpy.data.objects if o.type == "MESH" and ("low-poly" in o.name or "high-poly" in o.name)), None)
            path = None
            for root in _asset_roots("eyes"):
                p = os.path.join(root, "materials", eye_color + ".mhmat")
                if os.path.exists(p):
                    path = p
            if eyes and path:
                HumanService.set_character_skin  # noqa (keeps API presence check)
                from importlib import import_module
                MhMaterial = import_module(f"{_MPFB}.entities.material.mhmaterial").MhMaterial
                mhmat = MhMaterial()
                mhmat.populate_from_mhmat(path)
                tex = mhmat.get_value("diffuseTexture")
                if tex and os.path.exists(tex):
                    for slot in eyes.material_slots:
                        for n in slot.material.node_tree.nodes:
                            if n.type == "TEX_IMAGE" and n.image and n.outputs[0].links:
                                n.image = bpy.data.images.load(tex, check_existing=True)
                                break
        except Exception as e:  # eye colour is cosmetic; never fail the character for it
            print("GF_WARN eye colour:", e)

    objs = [o for o in bpy.data.objects if o.type == "MESH"]
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    face_shapes = []
    if face and proxy:
        try:
            face_shapes = add_face_shapes(basemesh, ethnicity)
        except Exception as e:
            print("GF_WARN face shapes:", e)
    # game meshes: when a proxy exists the base mesh is fully masked; drop it
    if proxy:
        bpy.data.objects.remove(basemesh, do_unlink=True)
    else:
        for m in list(basemesh.modifiers):
            if m.type == "MASK" and m.name == "Hide helpers":
                bpy.context.view_layer.objects.active = basemesh
                bpy.ops.object.modifier_apply(modifier=m.name)
        # remove helper geometry left after masking
    # tints
    if hair_color:
        h = next((o for o in bpy.data.objects if o.type == "MESH" and hair and o.name.endswith("." + hair)), None)
        if h:
            tint_object(h, hair_color, 0.9)
        b = next((o for o in bpy.data.objects if o.type == "MESH" and ".eyebrow" in o.name), None)
        if b:
            tint_object(b, hair_color, 0.8)
    for asset, col in (clothes_colors or {}).items():
        o = next((o for o in bpy.data.objects if o.type == "MESH" and o.name.endswith("." + asset)), None)
        if o:
            tint_object(o, col, 1.0)
    # exact height: scale the whole rig, keep feet on the ground
    if height_m:
        mn, mx = gf_lib.bounds()
        cur = mx.z - mn.z
        if cur > 0.1 and arm:
            k = float(height_m) / cur
            arm.scale = (k, k, k)  # kept as an object transform: glTF/FBX carry it, skinning stays intact
            bpy.context.view_layer.update()
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        n = o.name.lower()
        if any(k in n for k in ("eyelash", "eyebrow")) or (hair and n.endswith("." + hair.lower())):
            fix_alpha(o, "MASK", 0.5 if "eyelash" in n else 0.35)
        else:
            fix_alpha(o, "OPAQUE")
    if face_shapes:
        for o in bpy.data.objects:
            if o.type == "MESH" and o.data.shape_keys:
                apply_masks(o)
    made = add_animations(arm, rig, list(animations or [])) if arm else []
    for o in bpy.data.objects:
        if o.type == "MESH":
            o.data.name = o.name
    return {"objects": [o.name for o in bpy.data.objects if o.type == "MESH"], "armature": arm.name if arm else None,
            "animations": made, "skin": info["skin_mhmat"], "face_shapes": face_shapes}

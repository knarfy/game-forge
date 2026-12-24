"""
Game Forge Blender library (bpy). Units: meters. Z is up. Models face -Y (front).
Origins sit at ground level (z=0). Everything here is usable from blender_run_script.

Helpers:   mat, box, rounded_box, cylinder, cone, sphere, lathe, pipe, extrude_outline, wear, scatter, fit_garment, mesh_from, wedge, join, parent_all, smooth, flat,
           text_mesh, array_x, mirror_x, color
Generators: make_building(**p), make_vehicle(**p), make_character(**p), make_tree(**p), make_prop(kind, **p)
"""
import bpy, bmesh, math, random
from mathutils import Vector, Matrix, Euler

# --------------------------------------------------------------------------- basics

def color(c):
    """'#rrggbb' or (r,g,b) in sRGB 0..1 -> linear RGBA tuple."""
    if isinstance(c, str):
        c = c.lstrip("#")
        c = tuple(int(c[i:i + 2], 16) / 255 for i in (0, 2, 4))
    def lin(v):
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = c[:3]
    return (lin(r), lin(g), lin(b), 1.0)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.unit_settings.system = "METRIC"
    sc.unit_settings.scale_length = 1.0


_mats = {}


def mat(name, col="#cccccc", metallic=0.0, roughness=0.6, emission=None, emission_strength=2.0, alpha=None):
    """Create/reuse a Principled material. col/emission: '#hex' or (r,g,b) sRGB."""
    key = name
    if key in _mats and _mats[key].name in bpy.data.materials:
        return _mats[key]
    if name in bpy.data.materials:  # editing an existing .blend
        _mats[key] = bpy.data.materials[name]
        return _mats[key]
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    rgba = color(col)
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None:
        bsdf.inputs["Emission Color"].default_value = color(emission)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha is not None and alpha < 1:
        bsdf.inputs["Alpha"].default_value = alpha
        try:
            m.surface_render_method = "BLENDED"
        except Exception:
            pass
    m.diffuse_color = rgba
    _mats[key] = m
    return m


def _link(obj):
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _finish(obj, material=None, bevel=0.0, rot=None, smooth_shade=False):
    if material is not None:
        if isinstance(material, str):
            material = mat(material, material) if material.startswith("#") else bpy.data.materials.get(material) or mat(material)
        obj.data.materials.append(material)
    if rot:
        obj.rotation_euler = Euler([math.radians(a) for a in rot])
    if bevel and bevel > 0:
        b = obj.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 2
        b.limit_method = "ANGLE"
    if smooth_shade:
        smooth(obj)
    return obj


def mesh_from(name, verts, faces, loc=(0, 0, 0), material=None, bevel=0.0, rot=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.update()
    obj = _link(bpy.data.objects.new(name, me))
    obj.location = loc
    return _finish(obj, material, bevel, rot)


def box(name, size=(1, 1, 1), loc=(0, 0, 0), material=None, bevel=0.0, rot=None):
    """Axis-aligned box centred at loc."""
    sx, sy, sz = (size, size, size) if isinstance(size, (int, float)) else size
    x, y, z = sx / 2, sy / 2, sz / 2
    v = [(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z), (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return mesh_from(name, v, f, loc, material, bevel, rot)


def _bm_obj(name, bm, loc, material, rot, smooth_shade=False, bevel=0.0):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = _link(bpy.data.objects.new(name, me))
    obj.location = loc
    return _finish(obj, material, bevel, rot, smooth_shade)


def cylinder(name, radius=0.5, depth=1.0, loc=(0, 0, 0), material=None, verts=16, rot=None, smooth_shade=True, radius_top=None):
    """Cylinder along local Z centred at loc. radius_top makes a cone/frustum."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts, radius1=radius,
                          radius2=radius if radius_top is None else radius_top, depth=depth)
    return _bm_obj(name, bm, loc, material, rot, smooth_shade)


def cone(name, radius=0.5, depth=1.0, loc=(0, 0, 0), material=None, verts=16, rot=None):
    return cylinder(name, radius, depth, loc, material, verts, rot, smooth_shade=False, radius_top=0.0)


def sphere(name, radius=0.5, loc=(0, 0, 0), material=None, segments=16, rings=10, scale=(1, 1, 1), rot=None, smooth_shade=True):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=radius)
    obj = _bm_obj(name, bm, loc, material, rot, smooth_shade)
    obj.scale = scale
    return obj


# --------------------------------------------------------------------------- shaped modelling (beyond primitives)

def lathe(name, profile, loc=(0, 0, 0), material=None, segments=32, smooth_shade=True, cap_bottom=True, cap_top=False, thickness=0.0, rot=None):
    """Surface of revolution around Z (kettles, cups, bowls, bottles, vases, lamps, barrels, columns, wheels).
    profile: [(radius, z), ...] from bottom to top, e.g. a bowl [(0.0,0),(0.05,0),(0.075,0.02),(0.085,0.06)].
    thickness > 0 gives the wall real thickness (open vessels)."""
    bm = bmesh.new()
    pts = [(max(r, 0.0), z) for r, z in profile]
    rings = []
    for i in range(segments):
        a = 2 * math.pi * i / segments
        ca, sa = math.cos(a), math.sin(a)
        rings.append([bm.verts.new((r * ca, r * sa, z)) for r, z in pts])
    for i in range(segments):
        r0, r1 = rings[i], rings[(i + 1) % segments]
        for j in range(len(pts) - 1):
            q = [r0[j], r1[j], r1[j + 1], r0[j + 1]]
            if len({v.index if v.index >= 0 else id(v) for v in q}) >= 3:
                try:
                    bm.faces.new(q)
                except ValueError:
                    pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    if cap_bottom and pts[0][0] > 1e-4:
        bmesh.ops.contextual_create(bm, geom=[v for v in bm.verts if abs(v.co.z - pts[0][1]) < 1e-6])
    if cap_top and pts[-1][0] > 1e-4:
        bmesh.ops.contextual_create(bm, geom=[v for v in bm.verts if abs(v.co.z - pts[-1][1]) < 1e-6])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    obj = _bm_obj(name, bm, loc, material, rot, smooth_shade)
    if thickness > 0:
        m = obj.modifiers.new("Shell", "SOLIDIFY")
        m.thickness = thickness
        m.offset = -1
    return obj


def pipe(name, points, radius=0.02, loc=(0, 0, 0), material=None, segments=10, closed=False, radii=None, smooth_shade=True, resolution=8):
    """Tube along a smooth curve through points [(x,y,z), ...]: handles, spouts, cables, rails, hoses, chains, branches.
    radii: optional radius per point (taper a spout or a branch)."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.resolution_u = resolution
    cu.bevel_depth = radius
    cu.bevel_resolution = max(1, segments // 4)
    cu.use_fill_caps = not closed
    sp = cu.splines.new("NURBS" if len(points) > 2 else "POLY")
    sp.points.add(len(points) - 1)
    for i, p in enumerate(points):
        sp.points[i].co = (p[0], p[1], p[2], 1.0)
        if radii:
            sp.points[i].radius = radii[i] / radius
    sp.use_cyclic_u = closed
    if len(points) > 2:
        sp.use_endpoint_u = not closed
        sp.order_u = min(4, len(points))
    cobj = _link(bpy.data.objects.new(name + "_curve", cu))
    cobj.location = loc
    bpy.context.view_layer.objects.active = cobj
    for o in bpy.context.view_layer.objects:
        o.select_set(o == cobj)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    return _finish(obj, material, 0, None, smooth_shade)


def rounded_box(name, size=(1, 1, 1), loc=(0, 0, 0), material=None, radius=0.03, segments=3, rot=None):
    """Box with truly rounded edges (applied bevel): furniture, crates, cushions, appliances, stone blocks."""
    o = box(name, size, loc, material, 0.0, rot)
    b = o.modifiers.new("Round", "BEVEL")
    b.width = min(radius, min(size if isinstance(size, (list, tuple)) else (size,)) * 0.45)
    b.segments = segments
    b.limit_method = "NONE"
    apply_modifiers(o)
    smooth(o)
    return o


def extrude_outline(name, outline, depth=0.05, loc=(0, 0, 0), material=None, bevel=0.0, rot=None):
    """Extrude a 2D outline [(x, z), ...] (in the XZ plane, facing -Y) by depth along Y: signs, brackets, ornaments,
    shaped planks, gates, silhouettes cut from wood or metal."""
    bm = bmesh.new()
    front = [bm.verts.new((x, -depth / 2, z)) for x, z in outline]
    face = bm.faces.new(front)
    ext = bmesh.ops.extrude_face_region(bm, geom=[face])
    for v in [e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)]:
        v.co.y += depth
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _bm_obj(name, bm, loc, material, rot, False, bevel)


def wear(obj, amount=0.01, scale=0.15, seed=1):
    """Break perfect CG surfaces: subdivide lightly and displace with noise (worn wood, old stone, dented metal).
    amount in metres. Apply after shaping."""
    if not any(m.type == "SUBSURF" for m in obj.modifiers):
        sd = obj.modifiers.new("WearSubdiv", "SUBSURF")
        sd.levels = 1
        sd.subdivision_type = "SIMPLE"
    tex = bpy.data.textures.new(f"{obj.name}_wear", "CLOUDS")
    tex.noise_scale = scale
    tex.noise_depth = 2
    d = obj.modifiers.new("Wear", "DISPLACE")
    d.texture = tex
    d.strength = amount
    d.mid_level = 0.5
    d.texture_coords = "GLOBAL"
    tex.noise_basis = 'ORIGINAL_PERLIN'
    apply_modifiers(obj)
    return obj


def scatter(fn, count, area=(1.0, 1.0), center=(0, 0, 0), seed=1, rot_jitter=180.0, scale_jitter=0.15):
    """Call fn(i) -> object `count` times and place results randomly inside area (x, y) around center,
    with random Z rotation and scale. For clutter: coins, leaves, pebbles, bottles on a shelf."""
    random.seed(seed)
    out = []
    for i in range(count):
        o = fn(i)
        o.location = (center[0] + random.uniform(-area[0] / 2, area[0] / 2), center[1] + random.uniform(-area[1] / 2, area[1] / 2), center[2] + o.location.z)
        o.rotation_euler.z = math.radians(random.uniform(-rot_jitter, rot_jitter))
        k = 1 + random.uniform(-scale_jitter, scale_jitter)
        o.scale = (o.scale.x * k, o.scale.y * k, o.scale.z * k)
        out.append(o)
    return out


def fit_garment(obj, offset=0.008, body=None, subdivide=2, mode="wrap"):
    """Make a modelled garment or accessory (apron, belt, cape, bag strap, armour plate, scarf) hug a model_human
    character over its clothes and follow its skeleton: subdivides, shrink-wraps onto the outer surface (body plus
    worn clothes) with `offset` metres of clearance, copies skin weights and binds it to the armature.
    mode "wrap": hugs everywhere (belts, straps, bracers, armour plates, scarves, sleeves).
    mode "drape": hugs above the hips and hangs freely below, moving with the pelvis (aprons, capes, tabards, skirts, coats' tails).
    Model the piece roughly in place first (e.g. an extrude_outline apron in front of the torso), then call fit_garment(piece)."""
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    skip = ("eyebrow", "eyelash", "low-poly", "high-poly", "teeth", "tongue")
    meshes = [o for o in bpy.data.objects if o.type == "MESH" and o is not obj and o.vertex_groups and not any(k in o.name.lower() for k in skip)
              and (arm is None or o.parent == arm or o.find_armature() == arm)]
    if body is None:
        cands = [o for o in meshes if any(k in o.name.lower() for k in ("generic", ".body", "proxy"))]
        body = max(cands, key=lambda o: len(o.data.vertices)) if cands else (max(meshes, key=lambda o: len(o.data.vertices)) if meshes else None)
    if body is None:
        raise RuntimeError("fit_garment: no human body found (open a model_human .blend with base=<name>)")
    rest = None
    if arm:
        rest = arm.data.pose_position
        arm.data.pose_position = "REST"
        bpy.context.view_layer.update()
    # outer shell = body + clothes (hair excluded: it is not a surface to wear things on)
    dg = bpy.context.evaluated_depsgraph_get()
    shell_parts = [o for o in meshes if o is body or ("hair" not in o.name.lower() and not any(h in o.name.lower() for h in ("bob", "short0", "long0", "ponytail", "braid", "afro")))]
    import bmesh as _bm
    bm = _bm.new()
    for o in shell_parts:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        me.transform(o.matrix_world)
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    shell_me = bpy.data.meshes.new("_gf_fit_shell")
    bm.to_mesh(shell_me)
    bm.free()
    shell = _link(bpy.data.objects.new("_gf_fit_shell", shell_me))
    if subdivide:
        sd = obj.modifiers.new("FitSubdiv", "SUBSURF")
        sd.levels = subdivide
        sd.subdivision_type = "SIMPLE"
        apply_modifiers(obj)
    hips_z, pelvis_name = None, None
    if arm:
        pb = next((b for b in arm.data.bones if b.name in ("pelvis", "mixamorig:Hips", "hips", "Hips")), None)
        if pb:
            pelvis_name = pb.name
            hips_z = (arm.matrix_world @ pb.head_local).z
    fit_group = None
    if mode == "drape" and hips_z is not None:
        cut, fade = hips_z - 0.02, 0.12
        fit_group = obj.vertex_groups.new(name="_gf_fit")
        for v in obj.data.vertices:
            z = (obj.matrix_world @ v.co).z
            w = 1.0 if z >= cut else max(0.0, 1.0 - (cut - z) / fade)
            fit_group.add([v.index], w, "REPLACE")
    sw = obj.modifiers.new("Fit", "SHRINKWRAP")
    sw.target = shell
    sw.wrap_method = "NEAREST_SURFACEPOINT"
    sw.wrap_mode = "OUTSIDE_SURFACE"
    sw.offset = offset
    if fit_group:
        sw.vertex_group = fit_group.name
    apply_modifiers(obj)
    if fit_group:
        # the hanging part keeps its shape but follows the fitted edge: shift it by the waist line's displacement
        pass
    bpy.data.objects.remove(shell, do_unlink=True)
    bpy.data.meshes.remove(shell_me)
    for g in body.vertex_groups:
        if g.name not in obj.vertex_groups:
            obj.vertex_groups.new(name=g.name)
    dt = obj.modifiers.new("Weights", "DATA_TRANSFER")
    dt.object = body
    dt.use_vert_data = True
    dt.data_types_verts = {"VGROUP_WEIGHTS"}
    dt.vert_mapping = "POLYINTERP_NEAREST"
    dt.layers_vgroup_select_src = "ALL"
    dt.layers_vgroup_select_dst = "NAME"
    apply_modifiers(obj)
    if mode == "drape" and hips_z is not None and pelvis_name:
        # below the hips: bind to the pelvis only (no tearing between the legs when walking)
        pg = obj.vertex_groups.get(pelvis_name) or obj.vertex_groups.new(name=pelvis_name)
        cut, fade = hips_z - 0.02, 0.12
        others = [g for g in obj.vertex_groups if g.name not in (pelvis_name, "_gf_fit")]
        for v in obj.data.vertices:
            z = (obj.matrix_world @ v.co).z
            if z >= cut:
                continue
            t = min(1.0, (cut - z) / fade)
            for g in others:
                try:
                    w = g.weight(v.index)
                except RuntimeError:
                    continue
                g.add([v.index], w * (1 - t), "REPLACE")
            try:
                pw = pg.weight(v.index)
            except RuntimeError:
                pw = 0.0
            pg.add([v.index], pw * (1 - t) + t, "REPLACE")
    if fit_group:
        obj.vertex_groups.remove(obj.vertex_groups["_gf_fit"])
    if arm:
        mw = obj.matrix_world.copy()
        obj.parent = arm
        obj.matrix_world = mw
        am = obj.modifiers.new("Armature", "ARMATURE")
        am.object = arm
        arm.data.pose_position = rest or "POSE"
        bpy.context.view_layer.update()
    smooth(obj)
    return obj


def hemisphere(name, radius=0.5, loc=(0, 0, 0), material=None, segments=16, rings=10, scale=(1, 1, 1), cut=0.0, rot=None):
    """Upper part of a sphere (z >= cut*radius), useful for hair caps, domes."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=radius)
    kill = [v for v in bm.verts if v.co.z < cut * radius - 1e-5]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    obj = _bm_obj(name, bm, loc, material, rot, True)
    obj.scale = scale
    return obj


def wedge(name, length=4, width=4, height=1.5, loc=(0, 0, 0), material=None, overhang=0.0, rot=None):
    """Gable roof prism. Ridge runs along X. loc = centre of the base."""
    L, W, H = length / 2 + overhang, width / 2 + overhang, height
    v = [(-L, -W, 0), (L, -W, 0), (L, W, 0), (-L, W, 0), (-L, 0, H), (L, 0, H)]
    f = [(0, 1, 5, 4), (2, 3, 4, 5), (0, 4, 3), (1, 2, 5), (0, 3, 2, 1)]
    return mesh_from(name, v, f, loc, material, 0, rot)


def pyramid_roof(name, length=4, width=4, height=1.5, loc=(0, 0, 0), material=None, overhang=0.0, ridge=0.0):
    """Hip roof. ridge = length of the top ridge along X (0 = pyramid)."""
    L, W, R = length / 2 + overhang, width / 2 + overhang, ridge / 2
    v = [(-L, -W, 0), (L, -W, 0), (L, W, 0), (-L, W, 0), (-R, 0, height), (R, 0, height)]
    f = [(0, 1, 5, 4), (2, 3, 4, 5), (0, 4, 3), (1, 2, 5), (0, 3, 2, 1)]
    return mesh_from(name, v, f, loc, material)


def tapered_box(name, bottom=(1, 1), top=(0.8, 0.8), height=1.0, loc=(0, 0, 0), material=None, bevel=0.0, offset_top=(0, 0)):
    """Box whose top face is a different size (torso, cabins, bins). loc = centre of bottom face."""
    bx, by = bottom[0] / 2, bottom[1] / 2
    tx, ty = top[0] / 2, top[1] / 2
    ox, oy = offset_top
    v = [(-bx, -by, 0), (bx, -by, 0), (bx, by, 0), (-bx, by, 0),
         (-tx + ox, -ty + oy, height), (tx + ox, -ty + oy, height), (tx + ox, ty + oy, height), (-tx + ox, ty + oy, height)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return mesh_from(name, v, f, loc, material, bevel)


def text_mesh(name, text, size=0.5, loc=(0, 0, 0), material=None, extrude=0.02, rot=(90, 0, 0), align="CENTER"):
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = text
    cu.size = size
    cu.extrude = extrude
    cu.align_x = align
    cu.align_y = "CENTER"
    obj = _link(bpy.data.objects.new(name, cu))
    obj.location = loc
    obj.rotation_euler = Euler([math.radians(a) for a in rot])
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    m_obj = _link(bpy.data.objects.new(name + "_mesh", me))
    m_obj.matrix_world = obj.matrix_world.copy()
    bpy.data.objects.remove(obj)
    return _finish(m_obj, material)


def smooth(obj):
    if obj.type == "MESH":
        for p in obj.data.polygons:
            p.use_smooth = True
    return obj


def flat(obj):
    if obj.type == "MESH":
        for p in obj.data.polygons:
            p.use_smooth = False
    return obj


def apply_transforms(objs):
    for o in objs:
        if o.type != "MESH":
            continue
        mw = o.matrix_world.copy()
        o.data.transform(mw)
        o.matrix_world = Matrix.Identity(4)


def apply_modifiers(obj):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(dg))
    obj.modifiers.clear()
    old = obj.data
    obj.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return obj


def join(objs, name):
    """Join mesh objects into one (keeps materials and vertex groups). Applies modifiers & transforms."""
    objs = [o for o in objs if o and o.type == "MESH"]
    if not objs:
        return None
    for o in objs:
        apply_modifiers(o)
    apply_transforms(objs)
    target = objs[0]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = target
    if len(objs) > 1:
        bpy.ops.object.join()
    target.name = name
    target.data.name = name
    return target


def parent_all(children, parent):
    bpy.context.view_layer.update()
    for c in children:
        mw = c.matrix_world.copy()
        c.parent = parent
        c.matrix_world = mw


def array_x(fn, count, spacing, start=0.0):
    """Call fn(i, x) for count items spaced along X centred on start."""
    out = []
    off = start - spacing * (count - 1) / 2
    for i in range(count):
        out.append(fn(i, off + i * spacing))
    return out


def mirror_x(obj, name=None):
    o = obj.copy()
    o.data = obj.data.copy()
    o.name = name or obj.name + "_R"
    bpy.context.scene.collection.objects.link(o)
    o.location.x = -obj.location.x
    o.rotation_euler.y = -obj.rotation_euler.y
    o.rotation_euler.z = -obj.rotation_euler.z
    o.scale = obj.scale
    o.data.transform(Matrix.Scale(-1, 4, (1, 0, 0)))
    o.data.flip_normals()
    return o


def vgroup(obj, bone, weight=1.0):
    """Assign all vertices of obj to a vertex group (rigid skinning)."""
    g = obj.vertex_groups.get(bone) or obj.vertex_groups.new(name=bone)
    g.add([v.index for v in obj.data.vertices], weight, "REPLACE")
    return obj


def vgroup_by(obj, fn):
    """fn(world_co) -> bone name. Assigns each vertex to the returned bone."""
    mw = obj.matrix_world
    groups = {}
    for v in obj.data.vertices:
        b = fn(mw @ v.co)
        groups.setdefault(b, []).append(v.index)
    for b, idx in groups.items():
        g = obj.vertex_groups.get(b) or obj.vertex_groups.new(name=b)
        g.add(idx, 1.0, "REPLACE")
    return obj


# --------------------------------------------------------------------------- buildings

def make_building(name="building", style="house", floors=2, width=8.0, depth=6.0, floor_height=3.0, roof="gable",
                  wall_color="#e8dcc4", roof_color="#8b3a2e", trim_color="#5b4636", window_color="#9fc7e8",
                  door_color="#6b4226", accent_color="#2e7d32", sign_text=None, chimney=True, windows_lit=False, seed=1):
    """style: house | shop | tower | warehouse | medieval | tavern. roof: flat | gable | hip.
    Returns a single joined mesh object with materials, origin at ground centre, front facing -Y."""
    rnd = random.Random(seed)
    if style == "tower":
        floors = max(floors, 6); roof = "flat"
    if style == "warehouse":
        floors = 1; floor_height = max(floor_height, 6); roof = roof if roof != "hip" else "gable"
    H = floors * floor_height
    m_wall = mat(f"{name}_wall", wall_color, roughness=0.85)
    m_roof = mat(f"{name}_roof", roof_color, roughness=0.7)
    m_trim = mat(f"{name}_trim", trim_color, roughness=0.7)
    m_glass = mat(f"{name}_glass", window_color, metallic=0.1, roughness=0.15, emission=("#ffd98a" if windows_lit else None), emission_strength=1.5)
    m_door = mat(f"{name}_door", door_color, roughness=0.6)
    m_found = mat(f"{name}_foundation", "#7a7a7a", roughness=0.9)
    m_accent = mat(f"{name}_accent", accent_color, roughness=0.6)
    parts = []
    parts.append(box("found", (width + 0.3, depth + 0.3, 0.3), (0, 0, 0.15), m_found))
    parts.append(box("walls", (width, depth, H), (0, 0, H / 2 + 0.3), m_wall, bevel=0.03))
    zb = 0.3
    # floor trims
    for f in range(1, floors):
        parts.append(box(f"trim{f}", (width + 0.12, depth + 0.12, 0.18), (0, 0, zb + f * floor_height), m_trim))
    # medieval timber framing
    if style in ("medieval", "tavern"):
        for side in (-1, 1):
            y = side * (depth / 2 + 0.03)
            n = max(2, int(width / 1.6))
            for i in range(n + 1):
                x = -width / 2 + i * width / n
                parts.append(box(f"beamv{side}_{i}", (0.18, 0.08, H), (x, y, zb + H / 2), m_trim))
            for f in range(floors + 1):
                parts.append(box(f"beamh{side}_{f}", (width, 0.08, 0.16), (0, y, zb + min(f * floor_height, H - 0.08)), m_trim))
    # windows on front/back (and sides)
    win_w, win_h = (1.0, 1.3) if style != "tower" else (1.4, 2.0)
    def add_window(cx, cy, cz, facing):
        # facing: (nx, ny) outward normal
        nx, ny = facing
        along_x = ny != 0
        fs = (win_w + 0.2, 0.12, win_h + 0.2) if along_x else (0.12, win_w + 0.2, win_h + 0.2)
        gs = (win_w, 0.14, win_h) if along_x else (0.14, win_w, win_h)
        parts.append(box("wframe", fs, (cx + nx * 0.04, cy + ny * 0.04, cz), m_trim))
        parts.append(box("wglass", gs, (cx + nx * 0.05, cy + ny * 0.05, cz), m_glass))
        ss = (win_w + 0.3, 0.2, 0.08) if along_x else (0.2, win_w + 0.3, 0.08)
        parts.append(box("wsill", ss, (cx + nx * 0.1, cy + ny * 0.1, cz - win_h / 2 - 0.1), m_trim))
    nfront = max(1, int(width / 2.4))
    nside = max(1, int(depth / 2.6))
    for f in range(floors):
        cz = zb + f * floor_height + floor_height * 0.55
        for side in (-1, 1):
            for i in range(nfront):
                x = -width / 2 + (i + 0.5) * width / nfront
                if f == 0 and side == -1 and (abs(x) < 1.2 or style in ("shop", "warehouse", "tavern")):
                    continue  # leave room for the door / shopfront
                add_window(x, side * depth / 2, cz, (0, side))
            if style != "warehouse":
                for i in range(nside):
                    y = -depth / 2 + (i + 0.5) * depth / nside
                    add_window(side * width / 2, y, cz, (side, 0))
    # door / shopfront
    fy = -depth / 2
    if style == "warehouse":
        dw, dh = min(width * 0.5, 5), min(floor_height * 0.7, 4.5)
        parts.append(box("rolldoor", (dw, 0.1, dh), (0, fy - 0.03, zb + dh / 2), m_trim))
        for i in range(int(dh / 0.25)):
            parts.append(box("rollslat", (dw, 0.12, 0.03), (0, fy - 0.05, zb + 0.15 + i * 0.25), m_found))
    else:
        dw, dh = (1.3, 2.3) if style in ("shop", "tavern") else (1.1, 2.1)
        parts.append(box("doorframe", (dw + 0.25, 0.14, dh + 0.15), (0, fy - 0.03, zb + dh / 2 + 0.05), m_trim))
        parts.append(box("door", (dw, 0.16, dh), (0, fy - 0.04, zb + dh / 2), m_door))
        parts.append(sphere("knob", 0.05, (dw / 2 - 0.15, fy - 0.15, zb + dh / 2), mat("metal_gold", "#c9a227", metallic=1, roughness=0.3)))
        parts.append(box("step", (dw + 0.6, 0.5, 0.15), (0, fy - 0.3, zb - 0.05), m_found))
    if style in ("shop", "tavern"):
        # big display windows either side of the door
        for sx in (-1, 1):
            cx = sx * (width / 4 + 0.4)
            ww = min(width / 2 - 1.6, 3.0)
            parts.append(box("shopframe", (ww + 0.2, 0.14, 1.9), (cx, fy - 0.03, zb + 1.45), m_trim))
            parts.append(box("shopglass", (ww, 0.16, 1.7), (cx, fy - 0.04, zb + 1.45), m_glass))
        # striped awning
        aw_d = 1.2
        stripes = max(4, int(width / 0.6))
        m_a2 = mat(f"{name}_awning2", "#f5f5f0", roughness=0.8)
        for i in range(stripes):
            x = -width / 2 + (i + 0.5) * width / stripes
            v = [(-width / stripes / 2, 0, 0), (width / stripes / 2, 0, 0), (width / stripes / 2, -aw_d, -0.55), (-width / stripes / 2, -aw_d, -0.55)]
            o = mesh_from("awning", v, [(0, 1, 2, 3)], (x, fy, zb + floor_height * 0.92), m_accent if i % 2 == 0 else m_a2)
            sol = o.modifiers.new("Solid", "SOLIDIFY"); sol.thickness = 0.04
            parts.append(o)
        # sign board
        sign_z = zb + floor_height * 0.92 + 0.45
        parts.append(box("signboard", (min(width * 0.7, 5), 0.12, 0.6), (0, fy - 0.08, sign_z), m_trim, bevel=0.02))
        if sign_text:
            parts.append(text_mesh("signtext", sign_text, 0.38, (0, fy - 0.16, sign_z), mat("sign_text", "#f3e2a9", emission="#f3e2a9", emission_strength=0.6), extrude=0.015))
    # roof
    rt = zb + H
    if roof == "flat":
        parts.append(box("roofslab", (width + 0.1, depth + 0.1, 0.25), (0, 0, rt + 0.12), m_roof))
        for (sx, sy, lx, ly) in ((0, -1, width + 0.3, 0.2), (0, 1, width + 0.3, 0.2), (-1, 0, 0.2, depth + 0.3), (1, 0, 0.2, depth + 0.3)):
            parts.append(box("parapet", (lx, ly, 0.6), (sx * (width / 2 + 0.05), sy * (depth / 2 + 0.05), rt + 0.3), m_wall))
        if style == "tower":
            parts.append(cylinder("antenna", 0.05, 3.0, (width * 0.25, depth * 0.2, rt + 1.7), m_trim, verts=8))
            parts.append(box("hvac", (1.6, 1.2, 0.9), (-width * 0.2, 0, rt + 0.7), mat("metal_grey", "#9aa0a6", metallic=0.7, roughness=0.4)))
    elif roof == "hip":
        rh = min(width, depth) * 0.35
        parts.append(pyramid_roof("roof", width, depth, rh, (0, 0, rt), m_roof, overhang=0.35, ridge=max(0, width - depth)))
    else:
        rh = depth * (0.55 if style in ("medieval", "tavern") else 0.38) if style != "warehouse" else depth * 0.15
        parts.append(wedge("roof", width, depth, rh, (0, 0, rt), m_roof, overhang=0.35))
        # gable walls fill
        gv = [(-width / 2, -depth / 2, 0), (-width / 2, depth / 2, 0), (-width / 2, 0, rh)]
        parts.append(mesh_from("gableL", gv, [(0, 1, 2)], (0, 0, rt), m_wall))
        parts.append(mesh_from("gableR", [(-x, y, z) for x, y, z in gv], [(0, 2, 1)], (0, 0, rt), m_wall))
    if chimney and roof != "flat" and style not in ("warehouse",):
        parts.append(box("chimney", (0.6, 0.6, 1.8), (width * 0.28, depth * 0.15, rt + 0.9), mat(f"{name}_brick", "#8d4e3a", roughness=0.9)))
    obj = join(parts, name)
    return obj


# --------------------------------------------------------------------------- vehicles

def make_vehicle(name="car", kind="sedan", body_color="#c62828", length=None, width=None, glass_color="#1c2733",
                 trim_color="#202020", rim_color="#b0b0b0", lights=True, seed=1):
    """kind: sedan | hatchback | suv | pickup | van | truck | bus | sports | taxi | police.
    Returns the body object; wheels (wheel_FL, wheel_FR, wheel_RL, wheel_RR, ...) are separate children so engines can spin them.
    Front faces -Y."""
    presets = {
        "sedan": dict(L=4.5, W=1.8, body_h=0.62, cab_h=0.55, cab_len=0.48, cab_off=0.05, wr=0.33, ground=0.18),
        "hatchback": dict(L=4.0, W=1.75, body_h=0.62, cab_h=0.6, cab_len=0.55, cab_off=0.15, wr=0.31, ground=0.17),
        "suv": dict(L=4.7, W=1.9, body_h=0.8, cab_h=0.7, cab_len=0.62, cab_off=0.12, wr=0.38, ground=0.28),
        "pickup": dict(L=5.3, W=1.95, body_h=0.85, cab_h=0.7, cab_len=0.3, cab_off=-0.12, wr=0.4, ground=0.3),
        "van": dict(L=5.0, W=2.0, body_h=0.9, cab_h=1.1, cab_len=0.82, cab_off=0.07, wr=0.36, ground=0.2),
        "truck": dict(L=7.5, W=2.4, body_h=1.0, cab_h=1.2, cab_len=0.22, cab_off=-0.37, wr=0.5, ground=0.35),
        "bus": dict(L=11.0, W=2.5, body_h=1.2, cab_h=1.6, cab_len=0.96, cab_off=0.0, wr=0.5, ground=0.3),
        "sports": dict(L=4.4, W=1.95, body_h=0.5, cab_h=0.42, cab_len=0.4, cab_off=0.08, wr=0.34, ground=0.12),
    }
    k = kind
    if kind in ("taxi", "police"):
        k = "sedan"
        body_color = "#f2c200" if kind == "taxi" else "#f5f5f5"
    p = dict(presets.get(k, presets["sedan"]))
    if length: p["L"] = length
    if width: p["W"] = width
    L, W, wr, g = p["L"], p["W"], p["wr"], p["ground"]
    m_body = mat(f"{name}_paint", body_color, metallic=0.5, roughness=0.3)
    m_glass = mat(f"{name}_glass", glass_color, metallic=0.2, roughness=0.05)
    m_trim = mat(f"{name}_trim", trim_color, roughness=0.6)
    m_tire = mat("tire_rubber", "#151515", roughness=0.9)
    m_rim = mat("rim_metal", rim_color, metallic=0.9, roughness=0.3)
    m_head = mat("headlight", "#fffbe6", emission="#fff6d5" if lights else None, emission_strength=3)
    m_tail = mat("taillight", "#b00000", emission="#ff2020" if lights else None, emission_strength=2)
    parts = []
    z0 = g + wr * 0.35
    bh = p["body_h"]
    parts.append(box("body", (W, L, bh), (0, 0, z0 + bh / 2), m_body, bevel=0.08))
    # cabin
    cl = L * p["cab_len"]
    cy = L * p["cab_off"]
    ch = p["cab_h"]
    if k in ("van", "bus"):
        parts.append(box("cabin", (W * 0.98, cl, ch), (0, cy, z0 + bh + ch / 2), m_body, bevel=0.06))
        # window band
        nwin = 3 if k == "van" else 7
        for side in (-1, 1):
            for i in range(nwin):
                yy = cy - cl / 2 + (i + 0.5) * cl / nwin
                parts.append(box("sidewin", (0.04, cl / nwin * 0.8, ch * 0.5), (side * W * 0.49, yy, z0 + bh + ch * 0.58), m_glass))
        parts.append(box("windshield", (W * 0.9, 0.05, ch * 0.6), (0, cy - cl / 2 - 0.01, z0 + bh + ch * 0.55), m_glass))
    else:
        top_len = cl * (0.55 if k != "pickup" and k != "truck" else 0.85)
        cab = tapered_box("cabin", (W * 0.92, cl), (W * 0.8, top_len), ch, (0, cy, z0 + bh), m_glass, offset_top=(0, cl * 0.04))
        parts.append(cab)
        parts.append(tapered_box("roof", (W * 0.82, top_len * 1.02), (W * 0.78, top_len * 0.96), 0.06, (0, cy + cl * 0.04, z0 + bh + ch - 0.02), m_body))
        # pillars
        for side in (-1, 1):
            parts.append(box("pillar", (0.06, 0.08, ch), (side * W * 0.42, cy, z0 + bh + ch / 2), m_body))
        if k in ("pickup",):
            bed_len = L * 0.38
            by = L / 2 - bed_len / 2 - 0.05
            for side in (-1, 1):
                parts.append(box("bedwall", (0.08, bed_len, 0.45), (side * (W / 2 - 0.04), by, z0 + bh + 0.22), m_body))
            parts.append(box("bedgate", (W, 0.08, 0.45), (0, L / 2 - 0.09, z0 + bh + 0.22), m_body))
        if k == "truck":
            cargo_len = L * 0.68
            parts.append(box("cargo", (W * 1.02, cargo_len, 2.4), (0, L / 2 - cargo_len / 2 - 0.05, z0 + bh + 1.2), mat(f"{name}_cargo", "#e0e0e0", roughness=0.7), bevel=0.04))
    # bumpers, grille, lights
    parts.append(box("bumperF", (W * 1.01, 0.18, 0.22), (0, -L / 2 - 0.04, z0 + 0.12), m_trim, bevel=0.04))
    parts.append(box("bumperR", (W * 1.01, 0.18, 0.22), (0, L / 2 + 0.04, z0 + 0.12), m_trim, bevel=0.04))
    parts.append(box("grille", (W * 0.45, 0.05, bh * 0.35), (0, -L / 2 - 0.01, z0 + bh * 0.5), m_trim))
    for side in (-1, 1):
        parts.append(box("headlight", (W * 0.2, 0.06, bh * 0.22), (side * W * 0.34, -L / 2 - 0.01, z0 + bh * 0.62), m_head))
        parts.append(box("taillight", (W * 0.2, 0.06, bh * 0.2), (side * W * 0.36, L / 2 + 0.01, z0 + bh * 0.62), m_tail))
        parts.append(box("mirror", (0.18, 0.08, 0.1), (side * (W / 2 + 0.08), cy - cl * 0.42, z0 + bh + 0.1), m_body))
        # wheel arches (dark)
    if kind == "taxi":
        parts.append(box("taxisign", (0.6, 0.25, 0.18), (0, cy, z0 + bh + ch + 0.12), mat("taxi_sign", "#ffffff", emission="#ffe680", emission_strength=1)))
    if kind == "police":
        parts.append(box("lightbar_r", (0.5, 0.25, 0.14), (-0.28, cy, z0 + bh + ch + 0.1), mat("police_red", "#ff0000", emission="#ff0000", emission_strength=3)))
        parts.append(box("lightbar_b", (0.5, 0.25, 0.14), (0.28, cy, z0 + bh + ch + 0.1), mat("police_blue", "#0040ff", emission="#0040ff", emission_strength=3)))
        for side in (-1, 1):
            parts.append(box("stripe", (0.02, L * 0.7, 0.18), (side * (W / 2 + 0.005), 0, z0 + bh * 0.55), mat("police_stripe", "#0b2a6b")))
    body = join(parts, name)
    # wheels
    axles = [-L * 0.33, L * 0.33] if k not in ("truck", "bus") else [-L * 0.36, L * 0.22, L * 0.36]
    names = ["F", "R", "R2"]
    wheels = []
    for ai, ay in enumerate(axles):
        for side, sn in ((-1, "L"), (1, "R")):
            wx = side * (W / 2 - 0.12)
            tire = cylinder(f"wheel_{names[ai]}{sn}", wr, 0.26, (wx, ay, wr), m_tire, verts=20, rot=(0, 90, 0))
            rim = cylinder("rim", wr * 0.6, 0.27, (wx, ay, wr), m_rim, verts=12, rot=(0, 90, 0), smooth_shade=False)
            hub = cylinder("hub", wr * 0.18, 0.29, (wx, ay, wr), m_trim, verts=8, rot=(0, 90, 0))
            w = join([tire, rim, hub], f"wheel_{names[ai]}{sn}")
            # put origin at wheel centre for spinning
            w.data.transform(Matrix.Translation((-wx, -ay, -wr)))
            w.location = (wx, ay, wr)
            wheels.append(w)
    parent_all(wheels, body)
    return body


# --------------------------------------------------------------------------- characters

def _key_pose(arm, frame, poses):
    for bname, rot in poses.items():
        pb = arm.pose.bones.get(bname)
        if not pb:
            continue
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler([math.radians(a) for a in rot])
        pb.keyframe_insert("rotation_euler", frame=frame)


def _add_animations(arm, anims):
    if not anims:
        return []
    arm.animation_data_create()
    made = []
    for anim in anims:
        act = bpy.data.actions.new(anim)
        act.use_fake_user = True
        arm.animation_data.action = act
        for pb in arm.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (0, 0, 0)
        # Bone-local axes (roll 0): arms -> X lowers(-)/raises(+), Y swings a lowered arm back(+ on .L, - on .R).
        # Elbows bend forward with Z (- on .L, + on .R). Legs -> X swings forward(-)/back(+), shin X(+) bends knee.
        DOWN = -72
        if anim == "idle":
            for f, a in ((1, 0), (31, 1), (61, 0)):
                _key_pose(arm, f, {"chest": (2 * a, 0, 0), "head": (-2 * a, 0, 3 * a),
                                   "upper_arm.L": (DOWN - 2 * a, 0, 0), "upper_arm.R": (DOWN - 2 * a, 0, 0),
                                   "forearm.L": (0, 0, -10), "forearm.R": (0, 0, 10)})
        elif anim == "walk":
            for f, s in ((1, 1), (13, -1), (25, 1)):
                _key_pose(arm, f, {
                    "thigh.L": (-28 * s, 0, 0), "thigh.R": (28 * s, 0, 0),
                    "shin.L": (35 if s < 0 else 5, 0, 0), "shin.R": (35 if s > 0 else 5, 0, 0),
                    "upper_arm.L": (DOWN, 25 * s, 0), "upper_arm.R": (DOWN, 25 * s, 0),
                    "forearm.L": (0, 0, -15), "forearm.R": (0, 0, 15),
                    "spine": (0, 0, 4 * s), "hips": (0, 0, -4 * s),
                })
        elif anim == "wave":
            rest = {"upper_arm.L": (DOWN, 0, 0), "upper_arm.R": (DOWN, 0, 0), "forearm.R": (0, 0, 0), "hand.R": (0, 0, 0)}
            _key_pose(arm, 1, rest)
            for f, s in ((10, 1), (18, -1), (26, 1), (34, -1), (42, 1)):
                _key_pose(arm, f, {"upper_arm.L": (DOWN, 0, 0), "upper_arm.R": (45, 0, 0), "forearm.R": (35 + 25 * s, 0, 0), "hand.R": (10 * s, 0, 0)})
            _key_pose(arm, 55, rest)
        elif anim == "talk":
            for f, a in ((1, 0), (8, 1), (16, -1), (24, 1), (32, 0)):
                _key_pose(arm, f, {"head": (3 * a, 0, 4 * a), "upper_arm.L": (DOWN, 0, 0),
                                   "upper_arm.R": (DOWN + 10, -15 + 5 * a, 0), "forearm.R": (0, 0, 55 + 10 * a)})
        try:
            track = arm.animation_data.nla_tracks.new()
            track.name = anim
            strip = track.strips.new(anim, int(act.frame_range[0]), act)
            track.mute = True
        except Exception:
            pass
        made.append(anim)
    # rest pose: arms down-ish via first action
    arm.animation_data.action = bpy.data.actions.get(anims[0])
    return made


def make_character(name="character", height=1.75, build="average", style="lowpoly",
                   skin_color="#e0ac8a", shirt_color="#3f6fb5", pants_color="#3b3b4f", shoes_color="#2b1d14",
                   hair_color="#4a2f1b", hair_style="short", eye_color="#1b1b1b", beard=False,
                   accessories=(), accessory_color="#7b5b3a", rig=True, animations=("idle", "walk", "wave", "talk"), seed=1):
    """Low-poly humanoid in T-pose, front facing -Y, origin at feet.
    build: average | slim | heavy | child | muscular. style: lowpoly | chibi.
    hair_style: short | long | bald | bun | ponytail | mohawk | curly.
    accessories: any of apron, hat, glasses, cape, backpack, scarf, belt, crown, hood.
    rig=True adds an armature (hips/spine/chest/neck/head, shoulder/upper_arm/forearm/hand, thigh/shin/foot .L/.R) with rigid skinning
    and the requested animations (idle, walk, wave, talk) as separate actions."""
    H = height
    W = {"average": 1.0, "slim": 0.85, "heavy": 1.3, "child": 0.95, "muscular": 1.2}.get(build, 1.0)
    chibi = style == "chibi"
    head_r = H * (0.13 if chibi else 0.074)
    # vertical layout (fractions of H)
    if chibi:
        Z = dict(hip=0.32, chest=0.55, neck=0.58, head=0.75, knee=0.17)
    else:
        Z = dict(hip=0.50, chest=0.82, neck=0.86, head=0.93, knee=0.27)
    m_skin = mat(f"{name}_skin", skin_color, roughness=0.7)
    m_shirt = mat(f"{name}_shirt", shirt_color, roughness=0.8)
    m_pants = mat(f"{name}_pants", pants_color, roughness=0.85)
    m_shoes = mat(f"{name}_shoes", shoes_color, roughness=0.6)
    m_hair = mat(f"{name}_hair", hair_color, roughness=0.9)
    m_eye = mat(f"{name}_eye", eye_color, roughness=0.2)
    m_white = mat("eye_white", "#f4f4f4", roughness=0.3)
    m_acc = mat(f"{name}_accessory", accessory_color, roughness=0.7)
    parts = []  # (obj, bone or callable)
    hipZ, chestZ, neckZ = Z["hip"] * H, Z["chest"] * H, Z["neck"] * H
    headZ = Z["head"] * H if not chibi else neckZ + head_r * 0.95
    sh_w = 0.13 * H * W if not chibi else 0.11 * H * W
    hip_w = 0.10 * H * W
    depth = 0.075 * H * W if not chibi else 0.09 * H * W
    # legs
    leg_x = hip_w * 0.55
    leg_r = 0.035 * H * (W ** 0.7) * (1.25 if chibi else 1)
    kneeZ = Z["knee"] * H
    footZ = 0.05 * H if not chibi else 0.04 * H
    for side, sn in ((1, "L"), (-1, "R")):
        x = side * leg_x
        th = cylinder(f"thigh{sn}", leg_r * 1.15, hipZ - kneeZ, (x, 0, (hipZ + kneeZ) / 2), m_pants, verts=8, radius_top=leg_r * 1.25)
        parts.append((th, f"thigh.{sn}"))
        sh = cylinder(f"shin{sn}", leg_r * 0.9, kneeZ - footZ, (x, 0, (kneeZ + footZ) / 2), m_pants, verts=8, radius_top=leg_r * 1.1)
        parts.append((sh, f"shin.{sn}"))
        ft = box(f"foot{sn}", (leg_r * 2.3, leg_r * 4.2, footZ * 1.1), (x, -leg_r * 0.9, footZ * 0.55), m_shoes, bevel=0.012)
        parts.append((ft, f"foot.{sn}"))
    # torso
    torso = tapered_box("torso", (hip_w * 2.1, depth * 2), (sh_w * 2, depth * 2.1), chestZ - hipZ + 0.02 * H, (0, 0, hipZ - 0.02 * H), m_shirt, bevel=0.02 * H)
    front_y = -depth * 1.0  # front surface of the torso
    if build == "heavy":
        br = hip_w * 0.95
        belly = sphere("belly", br, (0, -depth * 0.35, hipZ + (chestZ - hipZ) * 0.38), m_shirt, segments=14, rings=10, scale=(1.0, 0.62, 1.0))
        parts.append((belly, "spine"))
        front_y = min(front_y, -depth * 0.35 - br * 0.62)
    def torso_bone(co):
        f = co.z / H if not chibi else (co.z - 0) / H
        if co.z < hipZ + (chestZ - hipZ) * 0.15:
            return "hips"
        if co.z < hipZ + (chestZ - hipZ) * 0.6:
            return "spine"
        return "chest"
    parts.append((torso, torso_bone))
    pelvis = tapered_box("pelvis", (hip_w * 2.05, depth * 1.95), (hip_w * 2.1, depth * 2), 0.08 * H, (0, 0, hipZ - 0.07 * H), m_pants, bevel=0.01 * H)
    parts.append((pelvis, "hips"))
    # neck + head
    neck = cylinder("neck", 0.022 * H * W ** 0.5 * (1.4 if chibi else 1), neckZ - chestZ + 0.03 * H, (0, 0, (neckZ + chestZ) / 2 + 0.01 * H), m_skin, verts=8)
    parts.append((neck, "neck"))
    head = sphere("head", head_r, (0, 0, headZ), m_skin, segments=14, rings=10, scale=(0.95, 1.0, 1.12))
    parts.append((head, "head"))
    def face_y(dx, dz):  # y of the head surface (head is scaled 0.95, 1.0, 1.12)
        k = 1 - (dx / (0.95 * head_r)) ** 2 - (dz / (1.12 * head_r)) ** 2
        return -head_r * math.sqrt(max(k, 0.05))
    for side in (1, -1):
        ex = side * head_r * 0.36
        ez = headZ + head_r * (0.12 if not chibi else 0.0)
        er = head_r * (0.13 if not chibi else 0.2)
        ey = face_y(ex, ez - headZ) + er * 0.25
        parts.append((sphere("eyewhite", er, (ex, ey, ez), m_white, segments=8, rings=6, scale=(1, 0.5, 1)), "head"))
        parts.append((sphere("pupil", er * 0.6, (ex, ey - er * 0.3, ez), m_eye, segments=8, rings=6, scale=(1, 0.5, 1)), "head"))
        parts.append((box("brow", (er * 2.2, er * 0.5, er * 0.4), (ex, ey + er * 0.4, ez + er * 1.7), m_hair), "head"))
    parts.append((sphere("nose", head_r * 0.14, (0, face_y(0, -head_r * 0.12) - head_r * 0.05, headZ - head_r * 0.12), m_skin, segments=8, rings=6, scale=(0.8, 1, 1.2)), "head"))
    parts.append((box("mouth", (head_r * 0.45, head_r * 0.08, head_r * 0.06), (0, face_y(0, -head_r * 0.42) - head_r * 0.01, headZ - head_r * 0.42), mat("mouth", "#7a3b3b")), "head"))
    for side in (1, -1):
        parts.append((sphere("ear", head_r * 0.2, (side * head_r * 0.93, 0, headZ), m_skin, segments=8, rings=6, scale=(0.5, 1, 1.3)), "head"))
    # hair
    hr = head_r * 1.08
    if hair_style != "bald":
        cap = hemisphere("hair", hr, (0, head_r * 0.12, headZ + head_r * 0.22), m_hair, segments=14, rings=10, scale=(0.97, 1.0, 1.08), cut=-0.1)
        parts.append((cap, "head"))
        if hair_style == "long":
            parts.append((box("hairback", (hr * 1.7, hr * 0.5, hr * 2.0), (0, hr * 0.55, headZ - hr * 0.7), m_hair, bevel=0.02), "head"))
        elif hair_style == "bun":
            parts.append((sphere("bun", hr * 0.4, (0, hr * 0.75, headZ + hr * 1.05), m_hair, segments=10, rings=8), "head"))
        elif hair_style == "ponytail":
            parts.append((cylinder("ponytail", hr * 0.18, hr * 1.4, (0, hr * 1.0, headZ - hr * 0.3), m_hair, verts=8, rot=(-20, 0, 0), radius_top=hr * 0.25), "head"))
        elif hair_style == "mohawk":
            parts.append((box("mohawk", (hr * 0.25, hr * 1.6, hr * 0.5), (0, 0, headZ + hr * 1.05), m_hair), "head"))
        elif hair_style == "curly":
            for i in range(10):
                a = i / 10 * math.tau
                parts.append((sphere("curl", hr * 0.3, (math.cos(a) * hr * 0.75, math.sin(a) * hr * 0.75 + hr * 0.1, headZ + hr * 0.55), m_hair, segments=8, rings=6), "head"))
    if beard:
        parts.append((hemisphere("beard", head_r * 0.75, (0, -head_r * 0.55, headZ - head_r * 0.45), m_hair, segments=12, rings=8, scale=(1, 0.7, 0.9), cut=-1, rot=(180, 0, 0)), "head"))
    # arms (T-pose along X)
    armZ = chestZ - 0.02 * H
    arm_r = 0.028 * H * (W ** 0.7) * (1.3 if chibi else 1)
    sx0 = sh_w
    arm_len = (0.36 if not chibi else 0.25) * H
    elbow = sx0 + arm_len * 0.48
    wrist = sx0 + arm_len * 0.92
    for side, sn in ((1, "L"), (-1, "R")):
        parts.append((sphere(f"shoulder{sn}", arm_r * 1.35, (side * sx0 * 0.95, 0, armZ), m_shirt, segments=10, rings=8), f"upper_arm.{sn}"))
        ua = cylinder(f"uarm{sn}", arm_r * 1.15, elbow - sx0, (side * (sx0 + elbow) / 2, 0, armZ), m_shirt, verts=8, rot=(0, 90, 0))
        parts.append((ua, f"upper_arm.{sn}"))
        fa = cylinder(f"farm{sn}", arm_r * 0.9, wrist - elbow, (side * (elbow + wrist) / 2, 0, armZ), m_skin, verts=8, rot=(0, 90, 0))
        parts.append((fa, f"forearm.{sn}"))
        hd = sphere(f"hand{sn}", arm_r * 1.25, (side * (wrist + arm_r), 0, armZ), m_skin, segments=10, rings=8, scale=(1.3, 0.7, 1))
        parts.append((hd, f"hand.{sn}"))
    # accessories
    acc = set(a.lower() for a in (accessories or ()))
    if "apron" in acc:
        ap_top, ap_bot = chestZ - (chestZ - hipZ) * 0.15, kneeZ + (hipZ - kneeZ) * 0.15
        apron = tapered_box("apron", (hip_w * 2.0, 0.012 * H), (hip_w * 1.25, 0.012 * H), ap_top - ap_bot, (0, front_y - 0.012 * H, ap_bot), m_acc)
        parts.append((apron, lambda co: "spine" if co.z > hipZ + 0.05 * H else "hips"))
        parts.append((box("apronstrap", (hip_w * 2.3, depth * 2.25, 0.02 * H), (0, 0, hipZ + 0.04 * H), m_acc), "hips"))
        parts.append((box("pocket", (hip_w * 0.9, 0.008 * H, 0.08 * H), (0, front_y - 0.02 * H, hipZ - 0.02 * H), mat(f"{name}_accessory_dark", "#4a3520")), "hips"))
    if "belt" in acc:
        parts.append((box("belt", (hip_w * 2.2, depth * 2.15, 0.03 * H), (0, 0, hipZ + 0.01 * H), mat("belt", "#2a1a10")), "hips"))
    if "hat" in acc:
        parts.append((cylinder("hatbrim", hr * 1.6, 0.012 * H, (0, 0, headZ + hr * 0.7), m_acc, verts=16), "head"))
        parts.append((cylinder("hattop", hr * 0.95, hr * 0.9, (0, 0, headZ + hr * 1.15), m_acc, verts=16, radius_top=hr * 0.85), "head"))
    if "crown" in acc:
        gold = mat("gold", "#d4af37", metallic=1, roughness=0.25)
        parts.append((cylinder("crown", hr * 0.85, hr * 0.35, (0, 0, headZ + hr * 1.0), gold, verts=10, radius_top=hr * 0.95), "head"))
    if "glasses" in acc:
        gm = mat("glasses", "#111111", metallic=0.5, roughness=0.3)
        for side in (1, -1):
            parts.append((cylinder("lens", head_r * 0.2, 0.01 * H, (side * head_r * 0.36, -head_r * 1.02, headZ + head_r * 0.12), gm, verts=12, rot=(90, 0, 0)), "head"))
        parts.append((box("bridge", (head_r * 0.3, 0.01 * H, 0.008 * H), (0, -head_r * 1.03, headZ + head_r * 0.14), gm), "head"))
    if "cape" in acc:
        cape = tapered_box("cape", (sh_w * 1.9, 0.01 * H), (sh_w * 2.6, 0.01 * H), chestZ - kneeZ * 0.6, (0, depth * 1.15, kneeZ * 0.6), m_acc)
        parts.append((cape, lambda co: "chest" if co.z > hipZ + 0.15 * H else "spine"))
    if "hood" in acc:
        parts.append((hemisphere("hood", hr * 1.2, (0, hr * 0.15, headZ), m_acc, segments=14, rings=10, scale=(1, 1.1, 1.15), cut=-0.5), "head"))
    if "scarf" in acc:
        parts.append((cylinder("scarf", 0.04 * H * W, 0.05 * H, (0, 0, neckZ - 0.01 * H), m_acc, verts=10), "neck"))
    if "backpack" in acc:
        parts.append((box("backpack", (sh_w * 1.4, depth * 1.4, (chestZ - hipZ) * 0.75), (0, depth * 1.6, hipZ + (chestZ - hipZ) * 0.55), m_acc, bevel=0.02), "chest"))
    # skin groups then join
    objs = []
    for obj, bone in parts:
        apply_modifiers(obj)
        apply_transforms([obj])
        if callable(bone):
            vgroup_by(obj, bone)
        else:
            vgroup(obj, bone)
        objs.append(obj)
    body = join(objs, name)
    if not rig:
        return body
    # armature fitted to this body
    arm_data = bpy.data.armatures.new(name + "_rig")
    arm = _link(bpy.data.objects.new(name + "_rig", arm_data))
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones
    def bone(nm, h, t, parent=None, connect=False):
        b = eb.new(nm); b.head = Vector(h); b.tail = Vector(t); b.roll = 0
        if parent:
            b.parent = eb[parent]; b.use_connect = connect
        return b
    spineZ = hipZ + (chestZ - hipZ) * 0.15
    midZ = hipZ + (chestZ - hipZ) * 0.6
    bone("hips", (0, 0, hipZ - 0.04 * H), (0, 0, spineZ))
    bone("spine", (0, 0, spineZ), (0, 0, midZ), "hips", True)
    bone("chest", (0, 0, midZ), (0, 0, chestZ), "spine", True)
    bone("neck", (0, 0, chestZ), (0, 0, headZ - head_r * 0.8), "chest", True)
    bone("head", (0, 0, headZ - head_r * 0.8), (0, 0, headZ + head_r * 1.2), "neck", True)
    for side, sn in ((1, "L"), (-1, "R")):
        bone(f"shoulder.{sn}", (side * 0.02 * H, 0, armZ), (side * sx0 * 0.9, 0, armZ), "chest")
        bone(f"upper_arm.{sn}", (side * sx0 * 0.9, 0, armZ), (side * elbow, 0, armZ), f"shoulder.{sn}", True)
        bone(f"forearm.{sn}", (side * elbow, 0, armZ), (side * wrist, 0, armZ), f"upper_arm.{sn}", True)
        bone(f"hand.{sn}", (side * wrist, 0, armZ), (side * (wrist + arm_r * 3), 0, armZ), f"forearm.{sn}", True)
        bone(f"thigh.{sn}", (side * leg_x, 0, hipZ), (side * leg_x, 0, kneeZ), "hips")
        bone(f"shin.{sn}", (side * leg_x, 0, kneeZ), (side * leg_x, 0, footZ), f"thigh.{sn}", True)
        bone(f"foot.{sn}", (side * leg_x, 0, footZ), (side * leg_x, -leg_r * 3, footZ * 0.3), f"shin.{sn}", True)
    bpy.ops.object.mode_set(mode="OBJECT")
    body.parent = arm
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    _add_animations(arm, list(animations or ()))
    arm.name = name + "_rig"
    return arm


# --------------------------------------------------------------------------- nature & props

def make_tree(name="tree", kind="round", height=5.0, trunk_color="#6b4a2b", leaf_color="#4f8a3a", seed=1):
    """kind: round | pine | palm | bush"""
    rnd = random.Random(seed)
    m_tr = mat(f"{name}_bark", trunk_color, roughness=0.95)
    m_lf = mat(f"{name}_leaves", leaf_color, roughness=0.8)
    parts = []
    if kind == "bush":
        for i in range(5):
            parts.append(sphere("b", height * 0.25 * rnd.uniform(0.8, 1.2), (rnd.uniform(-0.3, 0.3) * height, rnd.uniform(-0.3, 0.3) * height, height * 0.25), m_lf, segments=8, rings=6, smooth_shade=False))
        return join(parts, name)
    th = height * (0.45 if kind != "palm" else 0.85)
    parts.append(cylinder("trunk", height * 0.05, th, (0, 0, th / 2), m_tr, verts=8, radius_top=height * 0.035))
    if kind == "pine":
        for i in range(4):
            z = th * 0.5 + i * height * 0.17
            parts.append(cone("layer", height * (0.28 - i * 0.05), height * 0.28, (0, 0, z + height * 0.14), m_lf, verts=10))
    elif kind == "palm":
        for i in range(7):
            a = i / 7 * 360
            leaf = box("frond", (height * 0.08, height * 0.4, 0.03), (0, height * 0.2, 0), m_lf)
            leaf.data.transform(Matrix.Translation((0, height * 0.2, 0)))
            leaf.location = (0, 0, th)
            leaf.rotation_euler = Euler((math.radians(-25), 0, math.radians(a)))
            parts.append(leaf)
    else:
        for i in range(4):
            parts.append(sphere("crown", height * rnd.uniform(0.2, 0.28), (rnd.uniform(-0.15, 0.15) * height, rnd.uniform(-0.15, 0.15) * height, th + height * rnd.uniform(0.1, 0.3)), m_lf, segments=10, rings=7, smooth_shade=False))
    return join(parts, name)


def make_prop(kind="crate", name=None, size=1.0, color_a="#8a5a33", color_b="#5a3a20", seed=1):
    """kind: crate | barrel | table | chair | counter | shelf | lamp_post | fence | chest | potion | sign"""
    name = name or kind
    s = size
    a = mat(f"{name}_a", color_a, roughness=0.8)
    b = mat(f"{name}_b", color_b, roughness=0.7)
    metal = mat("metal_dark", "#3a3a3a", metallic=0.8, roughness=0.4)
    P = []
    if kind == "crate":
        P.append(box("c", (s, s, s), (0, 0, s / 2), a, bevel=0.02 * s))
        for z in (0.05, 0.95):
            P.append(box("band", (s * 1.02, s * 1.02, 0.08 * s), (0, 0, z * s), b))
    elif kind == "barrel":
        P.append(cylinder("bar", s * 0.4, s, (0, 0, s / 2), a, verts=14, radius_top=s * 0.36))
        P.append(cylinder("belly", s * 0.44, s * 0.4, (0, 0, s / 2), a, verts=14))
        for z in (0.12, 0.88):
            P.append(cylinder("hoop", s * 0.42, 0.05 * s, (0, 0, z * s), metal, verts=14))
    elif kind == "table":
        P.append(box("top", (1.4 * s, 0.8 * s, 0.06 * s), (0, 0, 0.75 * s), a, bevel=0.01))
        for x in (-1, 1):
            for y in (-1, 1):
                P.append(box("leg", (0.07 * s, 0.07 * s, 0.72 * s), (x * 0.62 * s, y * 0.32 * s, 0.36 * s), b))
    elif kind == "chair":
        P.append(box("seat", (0.45 * s, 0.45 * s, 0.05 * s), (0, 0, 0.45 * s), a))
        P.append(box("back", (0.45 * s, 0.05 * s, 0.5 * s), (0, 0.2 * s, 0.72 * s), a))
        for x in (-1, 1):
            for y in (-1, 1):
                P.append(box("leg", (0.05 * s, 0.05 * s, 0.45 * s), (x * 0.19 * s, y * 0.19 * s, 0.22 * s), b))
    elif kind == "counter":
        P.append(box("body", (2.5 * s, 0.7 * s, 1.0 * s), (0, 0, 0.5 * s), b, bevel=0.01))
        P.append(box("top", (2.6 * s, 0.8 * s, 0.06 * s), (0, 0, 1.03 * s), a, bevel=0.01))
    elif kind == "shelf":
        for z in (0.05, 0.6, 1.15, 1.7):
            P.append(box("board", (1.6 * s, 0.4 * s, 0.04 * s), (0, 0, z * s), a))
        for x in (-1, 1):
            P.append(box("side", (0.04 * s, 0.4 * s, 1.8 * s), (x * 0.8 * s, 0, 0.9 * s), b))
        P.append(box("backp", (1.6 * s, 0.02 * s, 1.8 * s), (0, 0.19 * s, 0.9 * s), b))
    elif kind == "lamp_post":
        P.append(cylinder("pole", 0.06 * s, 3.5 * s, (0, 0, 1.75 * s), metal, verts=8))
        P.append(box("lamp", (0.3 * s, 0.3 * s, 0.4 * s), (0, 0, 3.6 * s), mat("lamp_glow", "#fff2c0", emission="#ffe9a8", emission_strength=4)))
        P.append(cone("cap", 0.28 * s, 0.2 * s, (0, 0, 3.9 * s), metal, verts=4))
    elif kind == "fence":
        for i in range(5):
            P.append(box("post", (0.08 * s, 0.08 * s, 1.0 * s), (-1 * s + i * 0.5 * s, 0, 0.5 * s), a))
        for z in (0.35, 0.8):
            P.append(box("rail", (2.1 * s, 0.05 * s, 0.1 * s), (0, 0, z * s), b))
    elif kind == "chest":
        P.append(box("base", (0.9 * s, 0.55 * s, 0.45 * s), (0, 0, 0.225 * s), a, bevel=0.01))
        lid = cylinder("lid", 0.275 * s, 0.9 * s, (0, 0, 0.45 * s), a, verts=12, rot=(0, 90, 0))
        P.append(lid)
        P.append(box("lock", (0.12 * s, 0.04 * s, 0.14 * s), (0, -0.29 * s, 0.42 * s), mat("gold", "#d4af37", metallic=1, roughness=0.25)))
    elif kind == "potion":
        P.append(sphere("flask", 0.12 * s, (0, 0, 0.12 * s), mat(f"{name}_liquid", color_a, roughness=0.1, emission=color_a, emission_strength=0.8)))
        P.append(cylinder("neck", 0.04 * s, 0.1 * s, (0, 0, 0.27 * s), mat("glass", "#d0e8f0", roughness=0.05), verts=10))
        P.append(cylinder("cork", 0.045 * s, 0.05 * s, (0, 0, 0.34 * s), mat("cork", "#a07850"), verts=10))
    elif kind == "sign":
        P.append(box("post", (0.1 * s, 0.1 * s, 2.0 * s), (0, 0, 1.0 * s), b))
        P.append(box("board", (1.0 * s, 0.06 * s, 0.5 * s), (0, -0.08 * s, 1.7 * s), a, bevel=0.01))
    else:
        raise ValueError(f"Unknown prop kind {kind}")
    return join(P, name)


# --------------------------------------------------------------------------- export & preview

def scene_meshes():
    return [o for o in bpy.context.scene.objects if o.type == "MESH" and not o.name.startswith("_gf_")]


def bounds():
    dg = bpy.context.evaluated_depsgraph_get()
    mn = Vector((1e9, 1e9, 1e9)); mx = Vector((-1e9, -1e9, -1e9))
    for o in scene_meshes():
        oe = o.evaluated_get(dg)
        for c in oe.bound_box:
            w = o.matrix_world @ Vector(c)
            mn = Vector((min(mn.x, w.x), min(mn.y, w.y), min(mn.z, w.z)))
            mx = Vector((max(mx.x, w.x), max(mx.y, w.y), max(mx.z, w.z)))
    if mn.x > mx.x:
        return Vector((0, 0, 0)), Vector((1, 1, 1))
    return mn, mx


def stats():
    dg = bpy.context.evaluated_depsgraph_get()
    tris = 0
    mats = set()
    for o in scene_meshes():
        oe = o.evaluated_get(dg)
        me = oe.to_mesh()
        me.calc_loop_triangles()
        tris += len(me.loop_triangles)
        for m in o.data.materials:
            if m:
                mats.add(m.name)
        oe.to_mesh_clear()
    mn, mx = bounds()
    d = mx - mn
    arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    return {
        "triangles": tris,
        "objects": [o.name for o in scene_meshes()],
        "materials": sorted(mats),
        "size_m": [round(d.x, 3), round(d.y, 3), round(d.z, 3)],
        "armatures": [{"name": a.name, "bones": len(a.data.bones)} for a in arms],
        "actions": [a.name for a in bpy.data.actions],
    }


def export(base, formats=("glb", "fbx", "blend")):
    out = {}
    if "blend" in formats:
        try:
            bpy.context.preferences.filepaths.save_version = 0  # no .blend1 backups
        except Exception:
            pass
        # self-contained .blend: textures packed so it can be reopened from anywhere (and on another PC)
        for img in bpy.data.images:
            if img.source == "FILE" and img.packed_file is None and img.filepath:
                try:
                    img.pack()
                except Exception as e:
                    print("GF_WARN cannot pack", img.name, e)
        bpy.ops.wm.save_as_mainfile(filepath=base + ".blend", check_existing=False, copy=True)
        out["blend"] = base + ".blend"
    if "glb" in formats:
        kw = dict(filepath=base + ".glb", export_format="GLB", export_apply=True)
        try:
            bpy.ops.export_scene.gltf(**kw, export_animation_mode="ACTIONS")
        except TypeError:
            bpy.ops.export_scene.gltf(**kw)
        out["glb"] = base + ".glb"
    if "fbx" in formats:
        bpy.ops.export_scene.fbx(filepath=base + ".fbx", use_selection=False, apply_scale_options="FBX_SCALE_ALL",
                                 use_mesh_modifiers=True, mesh_smooth_type="FACE", add_leaf_bones=False,
                                 bake_anim=True, bake_anim_use_all_actions=True, bake_anim_use_nla_strips=False, path_mode="COPY", embed_textures=True)
        out["fbx"] = base + ".fbx"
    if "obj" in formats:
        bpy.ops.wm.obj_export(filepath=base + ".obj")
        out["obj"] = base + ".obj"
    return out


VIEWS = {
    "three_quarter": Vector((-0.75, -1.0, 0.55)),
    "front": Vector((0.0, -1.0, 0.12)),
    "side": Vector((-1.0, 0.0, 0.12)),
    "back": Vector((0.3, 1.0, 0.35)),
    "top": Vector((0.0, -0.05, 1.0)),
    "back_quarter": Vector((0.75, 1.0, 0.55)),
}


def _setup_render(size):
    sc = bpy.context.scene
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "BLENDER_WORKBENCH"):
        try:
            sc.render.engine = eng
            break
        except Exception:
            continue
    sc.render.resolution_x = size
    sc.render.resolution_y = size
    sc.render.film_transparent = False
    sc.render.image_settings.file_format = "PNG"
    try:
        sc.eevee.taa_render_samples = 16
    except Exception:
        pass
    try:
        sc.view_settings.view_transform = "AgX"
        sc.view_settings.look = "AgX - Punchy"
    except Exception:
        pass
    world = sc.world or bpy.data.worlds.new("_gf_world")
    sc.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.55, 0.6, 0.68, 1)
        bg.inputs[1].default_value = 0.9


def render_preview(path, views=("three_quarter", "front", "side", "back"), size=512):
    """Render a contact sheet (up to 2x2) of the scene to `path` (PNG)."""
    import numpy as np, os, tempfile
    mn, mx = bounds()
    center = (mn + mx) / 2
    radius = max((mx - mn).length / 2, 0.05)
    _setup_render(size)
    added = []
    ground = box("_gf_ground", (radius * 30, radius * 30, 0.01), (center.x, center.y, mn.z - 0.006), mat("_gf_ground_mat", "#b8b4ac", roughness=1))
    added.append(ground)
    sun_data = bpy.data.lights.new("_gf_sun", "SUN")
    sun_data.energy = 3.5
    sun_data.angle = math.radians(8)
    sun = _link(bpy.data.objects.new("_gf_sun", sun_data))
    sun.rotation_euler = Euler((math.radians(50), math.radians(10), math.radians(-35)))
    added.append(sun)
    cam_data = bpy.data.cameras.new("_gf_cam")
    cam_data.lens = 50
    cam_data.clip_end = radius * 100
    cam = _link(bpy.data.objects.new("_gf_cam", cam_data))
    added.append(cam)
    bpy.context.scene.camera = cam
    fov = 2 * math.atan(18 / cam_data.lens)
    dist = radius / math.sin(fov / 2) * 1.08
    tmpdir = tempfile.mkdtemp()
    shots = []
    for v in views:
        d = VIEWS.get(v, VIEWS["three_quarter"]).normalized()
        cam.location = center + d * dist
        cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
        f = os.path.join(tmpdir, f"{v}.png")
        bpy.context.scene.render.filepath = f
        bpy.ops.render.render(write_still=True)
        shots.append(f)
    # contact sheet
    n = len(shots)
    cols = 1 if n == 1 else 2
    rows = (n + cols - 1) // cols
    sheet = np.ones((rows * size, cols * size, 4), dtype=np.float32)
    for i, f in enumerate(shots):
        img = bpy.data.images.load(f)
        px = np.empty(size * size * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        px = px.reshape(size, size, 4)
        r, c = i // cols, i % cols
        # image rows are bottom-up; sheet built bottom-up as well
        rr = rows - 1 - r
        sheet[rr * size:(rr + 1) * size, c * size:(c + 1) * size] = px
        bpy.data.images.remove(img)
    out = bpy.data.images.new("_gf_sheet", cols * size, rows * size, alpha=True)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = path
    out.file_format = "PNG"
    out.save()
    for o in added:
        bpy.data.objects.remove(o, do_unlink=True)
    return path


# ---------------------------------------------------------------- animation data (Blender 4.4+ layered actions)

def action_fcurves(action, slot=None):
    """All F-curves of an action. Blender 5 removed Action.fcurves: curves live in
    action.layers[i].strips[j].channelbag(slot). Works on old and new actions."""
    if hasattr(action, "layers") and len(action.layers):
        out = []
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip, "channelbags", []):
                    if slot is None or bag.slot == slot:
                        out.extend(bag.fcurves)
        return out
    return list(getattr(action, "fcurves", []))


def action_keyframes(action):
    """Sorted frame numbers that have a key in any channel."""
    return sorted({int(round(k.co[0])) for fc in action_fcurves(action) for k in fc.keyframe_points})


def bone_fcurves(action, bone):
    """F-curves that animate one pose bone, e.g. bone_fcurves(act, 'hand.R')."""
    tag = f'pose.bones["{bone}"]'
    return [fc for fc in action_fcurves(action) if fc.data_path.startswith(tag)]


def set_action(obj, action):
    """Assign an action to an object (and its first slot on Blender 4.4+)."""
    if not obj.animation_data:
        obj.animation_data_create()
    obj.animation_data.action = action
    if hasattr(obj.animation_data, "action_slot") and getattr(action, "slots", None) and len(action.slots):
        if obj.animation_data.action_slot is None:
            obj.animation_data.action_slot = action.slots[0]

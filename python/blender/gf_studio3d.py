"""Game Forge studio 3D tools (run inside Blender): procedural PBR materials, material application with box UVs,
modular environment kits, terrain, optimisation and extra character animations."""
import os
import math
import json
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix
import gf_lib

# ------------------------------------------------------------------ noise (tileable by construction: FFT filtered)


def _rng(seed):
    return np.random.default_rng(int(seed) & 0xFFFFFFFF)


def fbm(n, scale=8.0, beta=1.8, seed=1, aniso=(1.0, 1.0)):
    """Tileable fractal noise in 0..1. scale ~ number of large features across the tile; beta = roughness of the spectrum."""
    w = _rng(seed).standard_normal((n, n))
    F = np.fft.fft2(w)
    fy = np.fft.fftfreq(n)[:, None] * n / aniso[1]
    fx = np.fft.fftfreq(n)[None, :] * n / aniso[0]
    f = np.sqrt(fx * fx + fy * fy)
    f[0, 0] = 1.0
    amp = 1.0 / np.power(f, beta)
    amp[f < max(scale * 0.5, 1.0)] *= (f[f < max(scale * 0.5, 1.0)] / max(scale * 0.5, 1.0)) ** 2
    amp[0, 0] = 0
    r = np.real(np.fft.ifft2(F * amp))
    r -= r.min()
    return r / max(r.max(), 1e-9)


def blur(a, r):
    """Tileable box-ish blur via FFT Gaussian."""
    n = a.shape[0]
    fy = np.fft.fftfreq(n)[:, None]
    fx = np.fft.fftfreq(n)[None, :]
    g = np.exp(-2 * (math.pi * r) ** 2 * (fx * fx + fy * fy))
    return np.real(np.fft.ifft2(np.fft.fft2(a) * g))


def voronoi(n, cells, seed=1, jitter=0.9):
    """Tileable Voronoi: returns (F1, F2, cell_id) with distances in cell units."""
    rg = _rng(seed)
    pts = (rg.random((cells, cells, 2)) - 0.5) * jitter + 0.5  # point inside each grid cell
    ids = rg.random((cells, cells))
    u = (np.arange(n) + 0.5) / n * cells
    X, Y = np.meshgrid(u, u)
    cx, cy = np.floor(X).astype(int), np.floor(Y).astype(int)
    f1 = np.full((n, n), 9.0)
    f2 = np.full((n, n), 9.0)
    cid = np.zeros((n, n))
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            gx, gy = cx + dx, cy + dy
            px = gx + pts[gy % cells, gx % cells, 0]
            py = gy + pts[gy % cells, gx % cells, 1]
            d = np.sqrt((X - px) ** 2 + (Y - py) ** 2)
            closer = d < f1
            f2 = np.where(closer, f1, np.minimum(f2, d))
            cid = np.where(closer, ids[gy % cells, gx % cells], cid)
            f1 = np.where(closer, d, f1)
    return f1, f2, cid


def _hex(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])


def colorize(t, stops):
    """Map 0..1 array through colour stops [(pos, '#hex'), ...] -> (n, n, 3)."""
    pos = np.array([p for p, _ in stops])
    cols = np.array([_hex(c) for _, c in stops])
    out = np.zeros(t.shape + (3,))
    for k in range(3):
        out[..., k] = np.interp(t, pos, cols[:, k])
    return out


def normal_from_height(h, strength=4.0):
    n = h.shape[0]
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5 * n / 256.0 * strength
    dy = (np.roll(h, 1, 0) - np.roll(h, -1, 0)) * 0.5 * n / 256.0 * strength  # +V is up in the image (row 0 = top)
    nx, ny, nz = -dx, -dy, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], -1)


def ao_from_height(h, radius=6.0, strength=2.5):
    return np.clip(1.0 - np.clip(blur(h, radius) - h, 0, 1) * strength, 0, 1)


def save_png(arr, path, colorspace="sRGB"):
    """arr: (n, n) or (n, n, 3) in 0..1, row 0 = top of the image."""
    a = np.clip(arr, 0, 1)
    if a.ndim == 2:
        a = np.stack([a, a, a], -1)
    n, m = a.shape[:2]
    rgba = np.concatenate([a, np.ones((n, m, 1))], -1)
    rgba = np.flipud(rgba)  # Blender stores rows bottom-up
    img = bpy.data.images.new(os.path.basename(path), m, n, alpha=False)
    img.colorspace_settings.name = colorspace if colorspace in ("sRGB", "Non-Color") else "sRGB"
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    return path


def load_png(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return np.flipud(px.reshape(h, w, 4))[..., :3]


# ------------------------------------------------------------------ material recipes


def _per_cell(cid, stops, spread=0.25):
    return colorize(np.clip(0.5 + (cid - 0.5) * spread * 2, 0, 1), stops)


def recipe(kind, n, seed, colors, scale, wear):
    """Return albedo (n,n,3), height (n,n), roughness (n,n), metallic (float)."""
    rg = _rng(seed)
    c = colors or {}
    metal = 0.0
    fine = fbm(n, 64 * scale, 1.2, seed + 1)
    mid = fbm(n, 12 * scale, 1.7, seed + 2)
    big = fbm(n, 3 * scale, 2.0, seed + 3)
    if kind in ("bricks", "stone_blocks", "tiles", "roof_tiles"):
        rows = {"bricks": 8, "stone_blocks": 5, "tiles": 6, "roof_tiles": 7}[kind]
        rows = max(2, int(round(rows * scale)))
        cols = rows // 2 if kind in ("bricks", "stone_blocks") else rows
        cols = max(1, cols)
        v = (np.arange(n) + 0.5) / n
        Y, X = np.meshgrid(v, v, indexing="ij")
        ry = Y * rows
        row = np.floor(ry)
        off = (row % 2) * (0.5 if kind != "tiles" else 0.0)
        rx = X * cols + off
        col = np.floor(rx)
        fx, fy = rx - col, ry - row
        mortar = {"bricks": 0.06, "stone_blocks": 0.05, "tiles": 0.035, "roof_tiles": 0.0}[kind]
        cid = (np.sin(row * 12.9898 + (col % cols) * 78.233 + seed) * 43758.5453) % 1.0
        if kind == "roof_tiles":
            # overlapping shingles: height ramps down each row, scalloped lower edge
            scallop = 0.18 * (1 - np.cos((fx) * 2 * math.pi)) * 0.5
            edge = fy < (0.12 + scallop)
            h = 0.25 + 0.75 * fy
            h = np.where(edge, h * 0.3, h)
            h += (mid - 0.5) * 0.15
            alb = _per_cell(cid, [(0, c.get("dark", "#6e2f22")), (1, c.get("base", "#a5503a"))], 0.5)
            alb *= (0.75 + 0.25 * fy)[..., None]
            alb = np.where(edge[..., None], alb * 0.55, alb)
            rough = 0.65 + 0.2 * fine
        else:
            e = np.minimum(np.minimum(fx, 1 - fx) * rows / max(cols, 1), np.minimum(fy, 1 - fy))  # distance to the edge in row heights
            m = e < mortar
            bevel = np.clip((e - mortar) / 0.06, 0, 1)
            h = np.where(m, 0.0, 0.55 + 0.45 * np.sqrt(bevel)) + (mid - 0.5) * (0.25 if kind == "stone_blocks" else 0.1) + (fine - 0.5) * 0.05
            base = {"bricks": ("#7d3b2a", "#a8583f"), "stone_blocks": ("#6f6a61", "#9d978b"), "tiles": ("#c9c3b5", "#e6e0d2")}[kind]
            alb = _per_cell(cid, [(0, c.get("dark", base[0])), (1, c.get("base", base[1]))], 0.6)
            alb *= (0.85 + 0.3 * (mid[..., None] - 0.5))
            alb = np.where(m[..., None], _hex(c.get("mortar", "#8d887d" if kind != "tiles" else "#bdb6a6"))[None, None, :] * (0.85 + 0.2 * fine[..., None]), alb)
            rough = np.where(m, 0.95, (0.75 if kind != "tiles" else 0.25) + 0.15 * fine)
    elif kind in ("planks", "wood"):
        boards = max(2, int(round(6 * scale)))
        v = (np.arange(n) + 0.5) / n
        Y, X = np.meshgrid(v, v, indexing="ij")
        by = Y * boards
        b = np.floor(by)
        fy = by - b
        warp = fbm(n, 4, 1.6, seed + 7, aniso=(6.0, 1.0))
        grain = np.sin((Y * boards * 9 + warp * 6 + b * 3.1) * math.pi * 2) * 0.5 + 0.5
        grain = grain ** 3
        seam = (np.minimum(fy, 1 - fy) < 0.025)
        # board end joints staggered per board
        jx = (X + ((b * 0.37) % 1.0)) % 1.0
        joint = np.abs(jx - 0.5) < 0.004 if kind == "planks" else np.zeros_like(seam)
        cid = (np.sin(b * 91.7 + seed) * 43758.5453) % 1.0
        alb = colorize(np.clip(0.35 * grain + 0.45 * cid + 0.2 * mid, 0, 1), [(0, c.get("dark", "#4a2e1a")), (0.6, c.get("base", "#8a5a36")), (1, c.get("light", "#b07a4a"))])
        h = 0.8 - 0.15 * grain + (fine - 0.5) * 0.05
        h = np.where(seam | joint, 0.0, h)
        alb = np.where((seam | joint)[..., None], alb * 0.35, alb)
        rough = 0.6 + 0.25 * grain
    elif kind == "cobblestone":
        f1, f2, cid = voronoi(n, max(3, int(round(9 * scale))), seed)
        edge = f2 - f1
        h = np.clip(edge / 0.35, 0, 1) ** 0.6 + (mid - 0.5) * 0.2
        gap = edge < 0.06
        alb = _per_cell(cid, [(0, c.get("dark", "#5d5850")), (1, c.get("base", "#8f8a80"))], 0.8)
        alb *= (0.8 + 0.4 * (fine[..., None] - 0.5) + 0.25 * (h[..., None] - 0.5))
        alb = np.where(gap[..., None], _hex(c.get("mortar", "#3d3a33")) * (0.8 + 0.3 * fine[..., None]), alb)
        rough = np.where(gap, 1.0, 0.7 + 0.2 * fine)
    elif kind in ("rock", "cliff"):
        f1, f2, cid = voronoi(n, max(2, int(round(5 * scale))), seed)
        cracks = np.clip((f2 - f1) / 0.1, 0, 1)
        strata = np.sin((np.arange(n)[:, None] / n * 14 * scale + big * 4) * math.pi) * 0.5 + 0.5
        h = 0.5 * big + 0.3 * mid + 0.15 * fine + 0.2 * (strata if kind == "cliff" else 0) - 0.3 * (1 - cracks)
        h = (h - h.min()) / max(np.ptp(h), 1e-6)
        alb = colorize(0.5 * h + 0.3 * mid + 0.2 * cid, [(0, c.get("dark", "#4b4740")), (0.55, c.get("base", "#7b766b")), (1, c.get("light", "#a8a294"))])
        rough = 0.75 + 0.2 * fine
    elif kind in ("plaster", "concrete", "stucco"):
        h = 0.6 * mid + 0.3 * fine + 0.1 * big
        if kind == "concrete":
            pores = fbm(n, 160 * scale, 0.8, seed + 9) > 0.82
            h = np.where(pores, h - 0.25, h)
        stops = {"plaster": ("#b9ad98", "#ded3bd"), "concrete": ("#7c7b77", "#a8a6a0"), "stucco": ("#c8b48f", "#e8d9b8")}[kind]
        alb = colorize(0.55 * big + 0.3 * mid + 0.15 * fine, [(0, c.get("dark", stops[0])), (1, c.get("base", stops[1]))])
        rough = 0.85 + 0.1 * fine
    elif kind in ("dirt", "mud", "sand", "gravel", "grass", "snow", "forest_floor"):
        if kind == "gravel":
            f1, f2, cid = voronoi(n, max(8, int(round(40 * scale))), seed)
            h = np.clip((f2 - f1) / 0.4, 0, 1) ** 0.5 * 0.8 + 0.2 * mid
            alb = _per_cell(cid, [(0, c.get("dark", "#6d665b")), (1, c.get("base", "#a49b8a"))], 0.9) * (0.8 + 0.3 * h[..., None])
            rough = 0.85 + 0.1 * fine
        elif kind == "grass":
            blades = fbm(n, 220 * scale, 0.6, seed + 11, aniso=(1.0, 3.0))
            h = 0.5 * blades + 0.3 * mid + 0.2 * big
            dry = np.clip((big - 0.6) * 3, 0, 1)
            alb = colorize(0.6 * blades + 0.4 * mid, [(0, c.get("dark", "#2f4a1e")), (0.6, c.get("base", "#557a32")), (1, c.get("light", "#7e9e46"))])
            alb = alb * (1 - dry[..., None] * 0.5) + _hex(c.get("dry", "#9c8a4e")) * dry[..., None] * 0.5
            rough = 0.8 + 0.15 * blades
        else:
            stops = {"dirt": ("#4a3727", "#6e5640", "#8a7257"), "mud": ("#2e241b", "#45382a", "#5c4c3a"), "sand": ("#b49a6e", "#d2ba8a", "#e4d1a8"),
                     "snow": ("#c9d2dc", "#e8eef4", "#ffffff"), "forest_floor": ("#2f2418", "#4b3a24", "#6b5a32")}[kind]
            pebbles = fbm(n, 90 * scale, 0.9, seed + 13) > (0.8 if kind in ("dirt", "forest_floor") else 2)
            h = 0.5 * mid + 0.3 * fine + 0.2 * big + np.where(pebbles, 0.25, 0)
            alb = colorize(0.45 * big + 0.35 * mid + 0.2 * fine, [(0, c.get("dark", stops[0])), (0.55, c.get("base", stops[1])), (1, c.get("light", stops[2]))])
            alb = np.where(pebbles[..., None], alb * 1.25, alb)
            rough = {"mud": 0.35, "snow": 0.55}.get(kind, 0.9) + 0.1 * fine
            if kind == "mud":
                wet = big > 0.55
                rough = np.where(wet, 0.12, 0.6)
                alb = np.where(wet[..., None], alb * 0.7, alb)
    elif kind in ("metal", "metal_painted", "rusty_metal", "brushed_metal"):
        brushed = fbm(n, 300 * scale, 0.7, seed + 17, aniso=(12.0, 1.0))
        h = 0.5 + 0.1 * (brushed - 0.5) + 0.05 * (mid - 0.5)
        if kind == "metal_painted":
            chips = (fbm(n, 20 * scale, 1.8, seed + 19) > 1.0 - 0.12 * max(wear, 0.1))
            alb = np.ones((n, n, 3)) * _hex(c.get("base", "#3e5c4a")) * (0.92 + 0.12 * mid[..., None])
            alb = np.where(chips[..., None], _hex("#8a8c8e") * (0.8 + 0.3 * brushed[..., None]), alb)
            h = np.where(chips, h - 0.15, h)
            rough = np.where(chips, 0.35, 0.55 + 0.1 * fine)
            metal = 0.0
        else:
            alb = np.ones((n, n, 3)) * _hex(c.get("base", "#9a9ca0")) * (0.85 + 0.2 * brushed[..., None])
            rough = 0.3 + 0.25 * brushed if kind != "brushed_metal" else 0.25 + 0.15 * brushed
            metal = 1.0
            if kind == "rusty_metal":
                rust = np.clip((big * 0.6 + mid * 0.4 - (0.6 - 0.4 * wear)) * 4, 0, 1)
                ralb = colorize(fine, [(0, "#4a2312"), (0.5, "#8a4320"), (1, "#b8692e")])
                alb = alb * (1 - rust[..., None]) + ralb * rust[..., None]
                rough = rough * (1 - rust) + 0.9 * rust
                h = h - 0.08 * rust + 0.05 * rust * fine
                metal = None  # per-pixel: handled below
                metal_map = 1 - rust
    elif kind == "fabric":
        k = max(16, int(round(160 * scale)))
        v = np.arange(n) / n * k * math.pi * 2
        Y, X = np.meshgrid(v, v, indexing="ij")
        warp_ = np.sin(X) * np.sin(Y * 0.5)
        h = 0.5 + 0.35 * np.abs(warp_) + 0.1 * (fine - 0.5)
        alb = np.ones((n, n, 3)) * _hex(c.get("base", "#6a4a3a")) * (0.85 + 0.25 * h[..., None] + 0.1 * (mid[..., None] - 0.5))
        rough = 0.9 + 0.05 * fine
    elif kind == "leather":
        f1, f2, _ = voronoi(n, max(10, int(round(60 * scale))), seed)
        cr = np.clip((f2 - f1) / 0.15, 0, 1)
        h = 0.4 + 0.5 * cr + 0.1 * mid
        alb = colorize(0.6 * mid + 0.4 * cr, [(0, c.get("dark", "#3b2416")), (1, c.get("base", "#7a4b2c"))])
        rough = 0.55 + 0.25 * (1 - cr)
    elif kind == "marble":
        turb = fbm(n, 6 * scale, 1.9, seed + 21)
        vein = np.abs(np.sin((np.arange(n)[None, :] / n * 4 * scale + turb * 5) * math.pi))
        vein = 1 - np.clip(vein * 6, 0, 1)
        h = 0.5 + 0.02 * fine
        alb = colorize(0.15 * mid, [(0, c.get("base", "#e7e3dc")), (1, c.get("light", "#f5f2ec"))])
        alb = alb * (1 - vein[..., None] * 0.6) + _hex(c.get("vein", "#6b6660")) * vein[..., None] * 0.6
        rough = 0.12 + 0.08 * fine
    elif kind == "asphalt":
        speck = fbm(n, 400 * scale, 0.5, seed + 23)
        h = 0.5 + 0.3 * speck + 0.2 * mid
        alb = colorize(0.6 * speck + 0.4 * big, [(0, c.get("dark", "#1f1f21")), (1, c.get("base", "#4a4a4d"))])
        rough = 0.85 + 0.1 * speck
    else:
        raise ValueError(f"unknown material kind {kind}")
    # global wear: grime in cavities, lighter edges
    if wear > 0 and kind not in ("snow", "marble"):
        cav = np.clip(blur(h, 4) - h, 0, 1)
        grime = np.clip(cav * 6 * wear + (big - 0.7) * wear, 0, 1)
        alb = alb * (1 - 0.45 * grime[..., None])
    mm = locals().get("metal_map")
    return np.clip(alb, 0, 1), np.clip(h, 0, 1), np.clip(rough, 0.02, 1), (mm if metal is None else metal)


KINDS = ["bricks", "stone_blocks", "tiles", "roof_tiles", "planks", "wood", "cobblestone", "rock", "cliff", "plaster", "concrete", "stucco",
         "dirt", "mud", "sand", "gravel", "grass", "snow", "forest_floor", "metal", "metal_painted", "rusty_metal", "brushed_metal",
         "fabric", "leather", "marble", "asphalt"]


def make_tileable(img):
    n = img.shape[0]
    rolled = np.roll(np.roll(img, n // 2, 0), n // 2, 1)
    v = np.abs(np.linspace(-1, 1, n))
    w = np.clip(1 - np.maximum(v[:, None], v[None, :]), 0, 1) ** 0.7  # 1 at centre, 0 at the edges
    w = w[..., None] if img.ndim == 3 else w
    return img * w + rolled * (1 - w)


def create_material(out_dir, name, kind="plaster", size=1024, seed=1, colors=None, scale=1.0, wear=0.3, normal_strength=4.0,
                    from_image=None, tile=True):
    """Write albedo/normal/roughness/ao(/metallic) PNGs to out_dir and a material.json. Returns file paths."""
    os.makedirs(out_dir, exist_ok=True)
    n = int(size)
    metal = 0.0
    if from_image:
        src = load_png(from_image)
        # square crop + resample to n
        h0, w0 = src.shape[:2]
        s = min(h0, w0)
        src = src[(h0 - s) // 2:(h0 - s) // 2 + s, (w0 - s) // 2:(w0 - s) // 2 + s]
        idx = (np.arange(n) * s / n).astype(int)
        src = src[idx][:, idx]
        alb = make_tileable(src) if tile else src
        lum = alb.mean(-1)
        h = lum - blur(lum, n / 24)
        h = (h - h.min()) / max(np.ptp(h), 1e-6)
        rough = np.clip(0.95 - 0.4 * (lum - lum.min()) / max(np.ptp(lum), 1e-6), 0.05, 1)
    else:
        alb, h, rough, metal = recipe(kind, n, seed, colors, scale, wear)
    files = {
        "albedo": save_png(alb, os.path.join(out_dir, "albedo.png")),
        "normal": save_png(normal_from_height(h, normal_strength), os.path.join(out_dir, "normal.png"), "Non-Color"),
        "roughness": save_png(rough, os.path.join(out_dir, "roughness.png"), "Non-Color"),
        "ao": save_png(ao_from_height(h), os.path.join(out_dir, "ao.png"), "Non-Color"),
        "height": save_png(h, os.path.join(out_dir, "height.png"), "Non-Color"),
    }
    if isinstance(metal, np.ndarray):
        files["metallic"] = save_png(metal, os.path.join(out_dir, "metallic.png"), "Non-Color")
        metal_v = None
    else:
        metal_v = float(metal)
    meta = {"name": name, "kind": "image" if from_image else kind, "size": n, "seed": seed, "scale": scale, "wear": wear, "metallic": metal_v, "normal": "OpenGL (Y+)", "files": {k: os.path.basename(v) for k, v in files.items()}}
    json.dump(meta, open(os.path.join(out_dir, "material.json"), "w"), indent=1)
    return {"files": files, "metallic": metal_v}


def preview_material(mat_dir, out_png, size=512):
    """Render a sphere and a tiled plane with the material."""
    gf_lib.reset_scene()
    m = blender_material(os.path.basename(os.path.normpath(mat_dir)), mat_dir)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(-0.6, 0, 0.5), segments=64, ring_count=32)
    sph = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    sph.data.materials.append(m)
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=(0.6, 0, 0.5), rotation=(math.radians(90), 0, 0))
    pl = bpy.context.active_object
    pl.data.materials.append(m)
    for o in (sph, pl):
        box_uv(o, 1.0)
    return gf_lib.render_preview(out_png, ("front",), size)


# ------------------------------------------------------------------ apply materials


def blender_material(name, mat_dir, metallic=None):
    meta_f = os.path.join(mat_dir, "material.json")
    meta = json.load(open(meta_f)) if os.path.exists(meta_f) else {}
    key = "gfmat_" + name
    if key in bpy.data.materials:
        return bpy.data.materials[key]
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")

    def tex(fname, cs):
        p = os.path.join(mat_dir, fname)
        if not os.path.exists(p):
            return None
        n = nt.nodes.new("ShaderNodeTexImage")
        n.image = bpy.data.images.load(p, check_existing=True)
        n.image.colorspace_settings.name = cs
        return n

    a = tex("albedo.png", "sRGB")
    if a:
        nt.links.new(a.outputs["Color"], bsdf.inputs["Base Color"])
    r = tex("roughness.png", "Non-Color")
    if r:
        nt.links.new(r.outputs["Color"], bsdf.inputs["Roughness"])
    nm = tex("normal.png", "Non-Color")
    if nm:
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(nm.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mt = tex("metallic.png", "Non-Color")
    if mt:
        nt.links.new(mt.outputs["Color"], bsdf.inputs["Metallic"])
    else:
        bsdf.inputs["Metallic"].default_value = float(metallic if metallic is not None else (meta.get("metallic") or 0.0))
    return m


def box_uv(obj, tile_m=1.0):
    """World-scale box projection: every face takes its dominant axis; tile_m metres per texture repeat."""
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    uv = bm.loops.layers.uv.verify()
    mw = obj.matrix_world
    nmat = mw.to_3x3().inverted().transposed()
    for f in bm.faces:
        nrm = (nmat @ f.normal).normalized()
        ax = max(range(3), key=lambda i: abs(nrm[i]))
        for l in f.loops:
            p = mw @ l.vert.co
            if ax == 0:
                u, v = (p.y if nrm.x > 0 else -p.y), p.z
            elif ax == 1:
                u, v = (-p.x if nrm.y > 0 else p.x), p.z
            else:
                u, v = p.x, (p.y if nrm.z > 0 else -p.y)
            l[uv].uv = (u / tile_m, v / tile_m)
    bm.to_mesh(me)
    bm.free()


def apply_materials(mapping, materials_root, tile_m=1.0, reuv=True):
    """mapping: {slot/object name substring or '*': material asset name}. Returns what was replaced."""
    done = []
    names = set()
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        touched = False
        for i, slot in enumerate(o.material_slots):
            sname = slot.material.name if slot.material else ""
            names.add(sname)
            for key, matname in mapping.items():
                if key == "*" or key.lower() in sname.lower() or key.lower() in o.name.lower():
                    d = os.path.join(materials_root, matname)
                    if not os.path.isdir(d):
                        raise FileNotFoundError(f"material '{matname}' not found in {materials_root} (create it with material_create)")
                    slot.material = blender_material(matname, d)
                    done.append(f"{o.name}[{sname}] -> {matname}")
                    touched = True
                    break
        if touched and reuv:
            box_uv(o, tile_m)
    if not done:
        raise ValueError(f"No material slot matched {list(mapping)}. Slots in this model: {sorted(n for n in names if n)}")
    return done


# ------------------------------------------------------------------ modular environment kit


def _wall_with_holes(name, w, h, t, holes, material, trim_mat=None):
    """Wall slab (width along X, thickness along Y centred, bottom at z=0) with rectangular holes [(cx, z0, hw, hh)]."""
    wall = gf_lib.box(name, (w, t, h), (0, 0, h / 2), material)
    parts = [wall]
    for i, (cx, z0, hw, hh) in enumerate(holes):
        cutter = gf_lib.box(f"{name}_cut{i}", (hw, t * 3, hh), (cx, 0, z0 + hh / 2))
        mod = wall.modifiers.new("hole", "BOOLEAN")
        mod.operation = "DIFFERENCE"
        mod.object = cutter
        try:
            mod.solver = "EXACT"
        except Exception:
            pass
        gf_lib.apply_modifiers(wall)
        bpy.data.objects.remove(cutter, do_unlink=True)
        if trim_mat:
            ft = 0.08
            fd = t + 0.04
            parts.append(gf_lib.box(f"{name}_ftop{i}", (hw + 2 * ft, fd, ft), (cx, 0, z0 + hh + ft / 2), trim_mat))
            parts.append(gf_lib.box(f"{name}_fl{i}", (ft, fd, hh), (cx - hw / 2 - ft / 2, 0, z0 + hh / 2), trim_mat))
            parts.append(gf_lib.box(f"{name}_fr{i}", (ft, fd, hh), (cx + hw / 2 + ft / 2, 0, z0 + hh / 2), trim_mat))
            if z0 > 0.05:
                parts.append(gf_lib.box(f"{name}_sill{i}", (hw + 2 * ft + 0.06, fd + 0.08, 0.07), (cx, 0, z0 - 0.035), trim_mat))
    return parts


def kit_piece(kind, w=4.0, h=3.0, t=0.25, style=None):
    """Build one modular piece at the origin and return its joined object. Wall pieces span x in [-w/2, w/2], centred
    on y=0 (thickness), bottom at z=0, so walls snap edge to edge on a w-metre grid; floors/roofs span [-w/2, w/2]^2."""
    st = style or {}
    M = {k: gf_lib.mat(k, st.get(f"{k}_color", d)) for k, d in (("wall", "#bcae96"), ("trim", "#6d5a45"), ("floor", "#7a6a55"), ("roof", "#8a4a35"), ("glass", "#7f97a6"), ("wood", "#6b4a2e"), ("metal", "#3c3f42"))}
    M["glass"].diffuse_color = (0.3, 0.4, 0.45, 1)
    parts = []
    base_trim = st.get("base_trim", True)
    if kind in ("wall", "wall_window", "wall_door", "wall_window_double", "wall_arch"):
        holes = []
        if kind == "wall_window":
            holes = [(0, 0.95, min(1.2, w * 0.35), 1.25)]
        elif kind == "wall_window_double":
            holes = [(-w * 0.24, 0.95, min(1.0, w * 0.22), 1.25), (w * 0.24, 0.95, min(1.0, w * 0.22), 1.25)]
        elif kind == "wall_door":
            holes = [(0, 0.0, 1.1, 2.2)]
        elif kind == "wall_arch":
            holes = [(0, 0.0, min(2.0, w * 0.5), 2.4)]
        parts += _wall_with_holes(kind, w, h, t, holes, M["wall"], M["trim"])
        for i, (cx, z0, hw, hh) in enumerate(holes):
            if "window" in kind:
                parts.append(gf_lib.box(f"glass{i}", (hw, 0.02, hh), (cx, 0, z0 + hh / 2), M["glass"]))
                parts.append(gf_lib.box(f"mullion{i}", (0.04, 0.05, hh), (cx, 0, z0 + hh / 2), M["trim"]))
                parts.append(gf_lib.box(f"transom{i}", (hw, 0.05, 0.04), (cx, 0, z0 + hh * 0.6), M["trim"]))
        if base_trim:
            parts.append(gf_lib.box("plinth", (w, t + 0.06, 0.3), (0, 0, 0.15), M["trim"]))
            if kind in ("wall_door", "wall_arch"):
                # keep the opening clear of the plinth
                hw = holes[0][2]
                cut = gf_lib.box("plinth_cut", (hw + 0.16, t * 3, 0.5), (0, 0, 0.2))
                md = parts[-1].modifiers.new("c", "BOOLEAN"); md.operation = "DIFFERENCE"; md.object = cut
                gf_lib.apply_modifiers(parts[-1]); bpy.data.objects.remove(cut, do_unlink=True)
        if st.get("cornice", True):
            parts.append(gf_lib.box("cornice", (w, t + 0.12, 0.14), (0, 0, h - 0.07), M["trim"], bevel=0.02))
    elif kind == "wall_half":
        parts.append(gf_lib.box("wall", (w, t, h * 0.4), (0, 0, h * 0.2), M["wall"]))
        parts.append(gf_lib.box("cap", (w, t + 0.08, 0.08), (0, 0, h * 0.4 + 0.04), M["trim"], bevel=0.015))
    elif kind == "corner":
        parts.append(gf_lib.box("pillar", (t + 0.1, t + 0.1, h), (0, 0, h / 2), M["trim"], bevel=0.02))
    elif kind == "floor":
        parts.append(gf_lib.box("floor", (w, w, 0.2), (0, 0, -0.1), M["floor"]))
    elif kind == "ceiling":
        parts.append(gf_lib.box("ceiling", (w, w, 0.15), (0, 0, h - 0.075), M["floor"]))
        for i in range(3):
            parts.append(gf_lib.box(f"beam{i}", (w, 0.16, 0.2), (0, -w / 2 + w * (i + 0.5) / 3, h - 0.25), M["wood"]))
    elif kind == "roof":
        parts.append(gf_lib.wedge("roof", w, w, w * 0.45, (0, 0, 0), M["roof"], overhang=0.3))
        parts.append(gf_lib.box("ridge", (w + 0.6, 0.18, 0.12), (0, 0, w * 0.45 + 0.02), M["trim"]))
    elif kind == "roof_slope":
        # one sloped panel from the eave (y=-w/2, z=0) up to the ridge line (y=+w/2, z=w*0.5)
        rise = w * 0.5
        L = math.hypot(w, rise)
        ang = math.degrees(math.atan2(rise, w))
        parts.append(gf_lib.box("roof", (w + 0.02, L + 0.3, 0.12), (0, -0.15 * math.cos(math.radians(ang)), rise / 2), M["roof"], rot=(ang, 0, 0)))
    elif kind == "stairs":
        steps = max(3, int(round(h / 0.18)))
        rise = h / steps
        run = w / steps
        for i in range(steps):
            parts.append(gf_lib.box(f"step{i}", (min(w, 1.6), run, rise * (i + 1)), (0, -w / 2 + run * (i + 0.5), rise * (i + 1) / 2), M["floor"]))
            parts.append(gf_lib.box(f"nose{i}", (min(w, 1.6) + 0.02, 0.05, 0.03), (0, -w / 2 + run * i + 0.025, rise * (i + 1) - 0.015), M["trim"]))
    elif kind == "column":
        r = max(0.15, t)
        parts.append(gf_lib.lathe("column", [(r * 1.5, 0), (r * 1.5, 0.12), (r * 1.2, 0.2), (r, 0.3), (r * 0.92, h - 0.35), (r * 1.15, h - 0.22), (r * 1.5, h - 0.12), (r * 1.5, h)], material=M["trim"], segments=24, cap_top=True))
    elif kind == "railing":
        posts = max(2, int(round(w / 1.0)) + 1)
        for i in range(posts):
            x = -w / 2 + w * i / (posts - 1)
            parts.append(gf_lib.box(f"post{i}", (0.07, 0.07, 1.0), (x, 0, 0.5), M["wood"], bevel=0.01))
        parts.append(gf_lib.pipe("rail", [(-w / 2, 0, 1.0), (w / 2, 0, 1.0)], radius=0.04, material=M["wood"]))
        parts.append(gf_lib.pipe("rail_low", [(-w / 2, 0, 0.45), (w / 2, 0, 0.45)], radius=0.025, material=M["wood"]))
        for i in range(int(w / 0.15)):
            x = -w / 2 + 0.075 + i * 0.15
            parts.append(gf_lib.box(f"baluster{i}", (0.025, 0.025, 0.55), (x, 0, 0.725), M["wood"]))
    elif kind == "fence":
        posts = max(2, int(round(w / 2.0)) + 1)
        for i in range(posts):
            x = -w / 2 + w * i / (posts - 1)
            parts.append(gf_lib.box(f"post{i}", (0.1, 0.1, 1.2), (x, 0, 0.6), M["wood"], bevel=0.01))
        for z in (0.35, 0.85):
            parts.append(gf_lib.box(f"plank{z}", (w, 0.04, 0.14), (0, 0.06, z), M["wood"]))
    elif kind == "doorframe_door":
        parts.append(gf_lib.box("door", (1.04, 0.06, 2.18), (0, 0, 1.09), M["wood"], bevel=0.01))
        for i in range(2):
            parts.append(gf_lib.box(f"panel{i}", (0.8, 0.075, 0.8), (0, 0, 0.55 + i * 1.0), M["wood"], bevel=0.02))
        parts.append(gf_lib.sphere("knob", 0.035, (0.42, -0.06, 1.0), M["metal"]))
    else:
        raise ValueError(f"unknown kit piece {kind}")
    for p in parts:
        if p.modifiers:
            gf_lib.apply_modifiers(p)
    return gf_lib.join(parts, kind)


KIT_PIECES = ["wall", "wall_window", "wall_window_double", "wall_door", "wall_arch", "wall_half", "corner", "floor", "ceiling", "roof",
              "roof_slope", "stairs", "column", "railing", "fence", "doorframe_door"]


def _export_obj(obj, base, formats):
    out = {}
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if "glb" in formats:
        bpy.ops.export_scene.gltf(filepath=base + ".glb", export_format="GLB", use_selection=True, export_apply=True)
        out["glb"] = base + ".glb"
    if "fbx" in formats:
        bpy.ops.export_scene.fbx(filepath=base + ".fbx", use_selection=True, apply_scale_options="FBX_SCALE_ALL", mesh_smooth_type="FACE", path_mode="COPY", embed_textures=True)
        out["fbx"] = base + ".fbx"
    return out


def make_kit(out_root, kit, pieces=None, width=4.0, height=3.0, thickness=0.25, style=None, materials=None, materials_root=None,
             tile_m=2.0, formats=("glb", "fbx"), preview=None):
    """Build every piece, apply materials, export each as its own model (<kit>_<piece>) and render one contact sheet."""
    gf_lib.reset_scene()
    pieces = pieces or ["wall", "wall_window", "wall_door", "corner", "floor", "roof", "stairs", "column", "railing"]
    objs = []
    for k in pieces:
        o = kit_piece(k, width, height, thickness, style)
        o.name = f"{kit}_{k}"
        if materials:
            for slot in o.material_slots:
                key = slot.material.name.split(".")[0] if slot.material else ""
                if key in materials:
                    d = os.path.join(materials_root, materials[key])
                    if not os.path.isdir(d):
                        raise FileNotFoundError(f"material '{materials[key]}' not found (material_create first)")
                    slot.material = blender_material(materials[key], d)
            box_uv(o, tile_m)
        objs.append(o)
    files = {}
    for o in objs:
        d = os.path.join(out_root, o.name)
        os.makedirs(d, exist_ok=True)
        files[o.name] = _export_obj(o, os.path.join(d, o.name), formats)
        files[o.name]["tris"] = sum(len(p.vertices) - 2 for p in o.data.polygons)
    # contact sheet: lay pieces out in a grid
    cols = max(1, math.ceil(math.sqrt(len(objs))))
    cell = max(width, height) + 1.5
    for i, o in enumerate(objs):
        o.location.x = (i % cols) * cell
        o.location.y = (i // cols) * cell
    prev = None
    if preview:
        prev = gf_lib.render_preview(preview, ("three_quarter", "front"), 768)
    return {"pieces": files, "preview": prev, "grid_m": width, "height_m": height}


# ------------------------------------------------------------------ terrain


def make_terrain(out_dir, name, size_m=100.0, resolution=256, height_m=8.0, roughness=1.8, features=4.0, seed=1, flatten=None,
                 materials=None, materials_root=None, texture_size=2048, tile_m=6.0, slope_deg=(28, 42), snow_height=None, water_level=None,
                 formats=("glb", "fbx"), preview=None):
    """Heightmap terrain: FFT noise (+ ridges), flattened plateaus for gameplay areas, an albedo/normal texture blended by
    slope and height from material_create materials. Centred on the origin, base at y=0."""
    gf_lib.reset_scene()
    res = int(resolution)
    h = fbm(res, features, roughness, seed)
    ridge = 1 - np.abs(fbm(res, features * 2, roughness, seed + 5) * 2 - 1)
    h = 0.75 * h + 0.25 * ridge ** 2
    h = (h - h.min()) / max(np.ptp(h), 1e-6) * height_m
    # edges fall off a little so the tile does not end in a cliff
    v = np.linspace(-1, 1, res)
    X, Y = np.meshgrid(v, v)
    xs = (X * 0.5 + 0.5) * size_m - size_m / 2
    ys = (Y * 0.5 + 0.5) * size_m - size_m / 2
    for f in flatten or []:
        cx, cz = f["center"][0], f["center"][2] if len(f["center"]) > 2 else f["center"][1]
        r = float(f.get("radius", 10))
        target = float(f.get("height", 0.0))
        d = np.sqrt((xs - cx) ** 2 + (ys - cz) ** 2)
        falloff = float(f.get("falloff", r * 0.6))
        w = np.clip(1 - (d - r) / max(falloff, 0.01), 0, 1)
        w = w * w * (3 - 2 * w)
        h = h * (1 - w) + target * w
    # mesh: Godot +Z (front) = Blender -Y, so image row 0 (top) goes to Blender +Y (far side)
    bm = bmesh.new()
    verts = []
    for j in range(res):
        row = []
        for i in range(res):
            row.append(bm.verts.new((xs[j, i], -ys[j, i], h[j, i])))
        verts.append(row)
    uvl = bm.loops.layers.uv.new()
    for j in range(res - 1):
        for i in range(res - 1):
            f = bm.faces.new((verts[j][i], verts[j + 1][i], verts[j + 1][i + 1], verts[j][i + 1]))
            for l, (a, b) in zip(f.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                l[uvl].uv = (a / (res - 1), 1 - b / (res - 1))
    bm.normal_update()
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    if any(p.normal.z < 0 for p in me.polygons[:10]):
        me.flip_normals()
    # texture: blend materials by slope / height
    T = int(texture_size)
    yy = (np.arange(T) + 0.5) / T * (res - 1)
    ii = np.clip(yy.astype(int), 0, res - 2)
    fr = yy - ii
    hT = (h[ii][:, ii] * (1 - fr)[:, None] * (1 - fr)[None, :] + h[ii + 1][:, ii] * fr[:, None] * (1 - fr)[None, :]
          + h[ii][:, ii + 1] * (1 - fr)[:, None] * fr[None, :] + h[ii + 1][:, ii + 1] * fr[:, None] * fr[None, :])
    cell = size_m / T
    gy, gx = np.gradient(hT, cell)
    slope = np.degrees(np.arctan(np.sqrt(gx * gx + gy * gy)))
    mats = materials or {}

    def tiled(matname, key, default):
        if not matname:
            return default
        p = os.path.join(materials_root, matname, key + ".png")
        if not os.path.exists(p):
            raise FileNotFoundError(f"material '{matname}' not found (material_create first)")
        src = load_png(p)
        reps = size_m / tile_m
        n = src.shape[0]
        idx = (np.arange(T) * reps * n / T).astype(int) % n
        return src[idx][:, idx]

    flat_a = tiled(mats.get("flat"), "albedo", np.ones((T, T, 3)) * _hex("#5d7a3a"))
    slope_a = tiled(mats.get("slope"), "albedo", np.ones((T, T, 3)) * _hex("#6f6a60"))
    s0, s1 = slope_deg
    ws = np.clip((slope - s0) / max(s1 - s0, 1), 0, 1)[..., None]
    noise = fbm(T, 12, 1.6, seed + 9)[..., None]
    ws = np.clip(ws + (noise - 0.5) * 0.3 * (ws > 0.02), 0, 1)
    alb = flat_a * (1 - ws) + slope_a * ws
    if mats.get("high") or snow_height is not None:
        high_a = tiled(mats.get("high"), "albedo", np.ones((T, T, 3)) * _hex("#eef2f5"))
        hh = snow_height if snow_height is not None else height_m * 0.75
        wh = np.clip((hT - hh) / max(height_m * 0.08, 0.1), 0, 1)[..., None] * (1 - ws * 0.7)
        alb = alb * (1 - wh) + high_a * wh
    if mats.get("low") and water_level is not None:
        low_a = tiled(mats.get("low"), "albedo", np.ones((T, T, 3)) * _hex("#b49a6e"))
        wl = np.clip((water_level + 0.6 - hT) / 0.6, 0, 1)[..., None]
        alb = alb * (1 - wl) + low_a * wl
    # macro variation so tiling does not read
    alb = alb * (0.88 + 0.24 * fbm(T, 3, 2.0, seed + 11)[..., None])
    detail_n = tiled(mats.get("flat"), "normal", None) if mats.get("flat") else None
    macro_n = normal_from_height(hT / max(cell, 1e-6) / 256.0 * 2, 1.0)
    nrm = macro_n if detail_n is None else np.clip(macro_n + (detail_n - 0.5) * 0.8, 0, 1)
    os.makedirs(out_dir, exist_ok=True)
    pa = save_png(alb, os.path.join(out_dir, name + "_albedo.png"))
    pn = save_png(nrm, os.path.join(out_dir, name + "_normal.png"), "Non-Color")
    m = bpy.data.materials.new(name + "_terrain")
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = bpy.data.images.load(pa)
    nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])
    tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = bpy.data.images.load(pn); tn.image.colorspace_settings.name = "Non-Color"
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"]); nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    bsdf.inputs["Roughness"].default_value = 0.9
    obj.data.materials.append(m)
    files = gf_lib.export(os.path.join(out_dir, name), formats)
    prev = gf_lib.render_preview(preview, ("three_quarter", "top"), 768) if preview else None
    # sample heights for gameplay placement (Godot coords: x, y=height, z)
    def height_at(x, z):
        i = int(np.clip((x + size_m / 2) / size_m * (res - 1), 0, res - 1))
        j = int(np.clip((z + size_m / 2) / size_m * (res - 1), 0, res - 1))
        return float(h[j, i])
    return {"files": files, "preview": prev, "size_m": size_m, "height_range": [float(h.min()), float(h.max())],
            "tris": (res - 1) * (res - 1) * 2, "height_at_center": height_at(0, 0),
            "flatten": [{"center": f["center"], "height": f.get("height", 0)} for f in (flatten or [])]}


# ------------------------------------------------------------------ optimisation


def _tris(objs):
    dg = bpy.context.evaluated_depsgraph_get()
    t = 0
    for o in objs:
        me = o.evaluated_get(dg).to_mesh()
        t += sum(len(p.vertices) - 2 for p in me.polygons)
        o.evaluated_get(dg).to_mesh_clear()
    return t


def optimize(base, target_tris=None, ratio=None, max_texture=None, lods=None, formats=("glb", "fbx", "blend")):
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    before = _tris(meshes)
    report = {"tris_before": before}
    # remove loose verts / doubles
    for o in meshes:
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
        loose = [v for v in bm.verts if not v.link_faces]
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
        bm.to_mesh(o.data); bm.free()
    r = ratio
    if target_tris and before > target_tris:
        r = target_tris / before
    skipped = []
    if r and r < 1:
        for o in meshes:
            if o.data.shape_keys:
                skipped.append(o.name + " (shape keys: face animation kept)")
                continue
            mod = o.modifiers.new("gf_decimate", "DECIMATE")
            mod.ratio = max(0.02, r)
            mod.use_collapse_triangulate = True
            # keep the decimate above the armature so skinning still works
            while o.modifiers[0] != mod:
                bpy.context.view_layer.objects.active = o
                bpy.ops.object.modifier_move_up(modifier=mod.name)
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod.name)
    report["tris_after"] = _tris(meshes)
    report["skipped"] = skipped
    tex = []
    if max_texture:
        for img in bpy.data.images:
            if img.size[0] > max_texture or img.size[1] > max_texture:
                k = max_texture / max(img.size)
                old = tuple(img.size)
                img.scale(max(1, int(img.size[0] * k)), max(1, int(img.size[1] * k)))
                try:
                    img.pack()
                except Exception:
                    pass
                tex.append(f"{img.name}: {old[0]}x{old[1]} -> {img.size[0]}x{img.size[1]}")
    report["textures"] = tex
    report["files"] = gf_lib.export(base, formats)
    lod_files = []
    for i, lr in enumerate(lods or []):
        for o in meshes:
            if o.data.shape_keys:
                continue
            mod = o.modifiers.new("gf_lod", "DECIMATE")
            mod.ratio = lr / (lods[i - 1] if i > 0 else 1.0)
            bpy.context.view_layer.objects.active = o
            while o.modifiers[0] != mod:
                bpy.ops.object.modifier_move_up(modifier=mod.name)
            bpy.ops.object.modifier_apply(modifier=mod.name)
        f = gf_lib.export(f"{base}_lod{i + 1}", [x for x in formats if x != "blend"])
        lod_files.append({"lod": i + 1, "ratio": lr, "tris": _tris(meshes), **f})
    report["lods"] = lod_files
    return report


# ------------------------------------------------------------------ animation


def _rig_of(arm):
    return "mixamo" if any(b.name.startswith("mixamorig:") for b in arm.data.bones) else "game_engine"


def animate(presets=None, custom=None, replace=True):
    import gf_human
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    if not arm:
        raise ValueError("This model has no skeleton (make characters with model_human)")
    rig = _rig_of(arm)
    names = gf_human.SEMANTIC[rig]
    sx = gf_human._side_sign(arm, names)
    made = []
    todo = [(p, None) for p in (presets or [])] + [(c["name"], c) for c in (custom or [])]
    arm.animation_data_create()
    for nm, c in todo:
        if nm in bpy.data.actions:
            if not replace:
                continue
            bpy.data.actions.remove(bpy.data.actions[nm])
            if arm.animation_data:
                for tr in list(arm.animation_data.nla_tracks):
                    if tr.name == nm:
                        arm.animation_data.nla_tracks.remove(tr)
        if c is None:
            made += gf_human.add_animations(arm, rig, [nm])
            continue
        act = bpy.data.actions.new(nm)
        act.use_fake_user = True
        arm.animation_data.action = act
        fps = float(c.get("fps", 30))
        for k in c["keys"]:
            pose = {}
            for sem, spec in k.get("pose", {}).items():
                if sem not in names:
                    raise ValueError(f"unknown bone '{sem}'. Use: {', '.join(gf_human.ORDER)}")
                if spec[0] == "dir":
                    pose[sem] = ("dir", tuple(spec[1]))
                else:
                    pose[sem] = ("rot", tuple(spec[1]), float(spec[2]))
            if k.get("base", True):
                b = dict(gf_human.ARMS_DOWN)
                b.update({"arm_r": gf_human.ARMS_DOWN["arm_l"], "fore_r": gf_human.ARMS_DOWN["fore_l"]})
                b.update(pose)
                pose = b
            frame = int(round(float(k["time"]) * fps)) + 1 if "time" in k else int(k["frame"])
            gf_human._apply_pose(arm, names, pose, sx)
            gf_human._set_pelvis_offset(arm, names, float(k.get("pelvis_dz", 0.0)))
            gf_human._key_all(arm, names, frame)
        tr = arm.animation_data.nla_tracks.new()
        tr.name = nm
        tr.strips.new(nm, 1, act)
        tr.mute = True
        made.append(nm)
    idle = bpy.data.actions.get("idle")
    arm.animation_data.action = idle or (bpy.data.actions.get(made[0]) if made else None)
    bpy.context.scene.frame_set(1)
    return {"rig": rig, "made": made, "all": [a.name for a in bpy.data.actions]}

"""
Hardwood Heat v2 - ARENA builder: court, arena bowl, crowd, hoop and ball.

Run headless (Blender 4.5):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/arena.py
Extra args after `--`:
  --render            also render preview PNGs into blender/renders/ (or env HH_RENDER=1)
  --render-only       skip building, only render previews from the existing GLBs
  --only a,b          build a subset of: court, arena, crowd, crowdatlas, hoop, ball
                      (+ gamelight: only render blender/renders/arena_gamelight.png)
Env HH_ATLAS_QUICK=1  crowdatlas renders a subset into blender/renders/crowd_atlas_quick.png only

Writes into client/models/: court.glb, arena.glb, crowd.glb, crowd_spots.json, hoop.glb, ball.glb,
crowd_atlas_{hi,lo}.webp, crowd_atlasB_{hi,lo}.webp, crowd_near.webp, crowd_atlas.json
Everything is procedural: numpy-generated textures and generated geometry. Lettering uses the
Inter font bundled with Blender (SIL Open Font License). All names and marks are original
("Hardwood Heat", the "HH" monogram).

Blender coordinates: Z up, X = court length (+-14), Y = court width (+-7.5). The glTF exporter
converts to Y-up (three: x = x, y = z, z = -y).
"""
import bpy, bmesh, math, os, sys, json, random, tempfile, shutil, time
import numpy as np
from mathutils import Vector, Matrix, Quaternion

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "client", "models")
RENDERS = os.path.join(HERE, "renders")
TEXDIR = tempfile.mkdtemp(prefix="hh_arena_tex_")
os.makedirs(OUT, exist_ok=True)


def log(*a):
    print("[arena]", *a, flush=True)


# =============================================================================== basics
def lin(c):
    """sRGB triple -> linear triple (Blender material inputs are scene-linear)."""
    c = np.asarray(c, np.float64)
    return tuple(float(x) for x in np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4))


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def reset_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.curves,
                 bpy.data.cameras, bpy.data.lights, bpy.data.textures):
        for b in list(coll):
            coll.remove(b)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)


def save_tex(name, arr, fmt="JPEG", noncolor=False, quality=90):
    """arr: (H, W, 3|4) float, row 0 = TOP of the image (v = 1). Returns a bpy image loaded from disk."""
    arr = np.asarray(arr, np.float32)
    if arr.ndim == 2:
        arr = np.repeat(arr[..., None], 3, 2)
    h, w = arr.shape[:2]
    if arr.shape[2] == 3:
        arr = np.concatenate([arr, np.ones((h, w, 1), np.float32)], 2)
    tmp = bpy.data.images.new("__tmp_" + name, w, h, alpha=True)
    tmp.pixels.foreach_set(np.ascontiguousarray(np.clip(arr[::-1], 0, 1)).ravel())
    path = os.path.join(TEXDIR, name + (".jpg" if fmt == "JPEG" else ".png"))
    tmp.filepath_raw = path
    tmp.file_format = fmt
    try:
        tmp.save(filepath=path, quality=quality)
    except TypeError:
        tmp.save()
    bpy.data.images.remove(tmp)
    img = bpy.data.images.load(path)
    img.name = name
    if noncolor:
        img.colorspace_settings.name = "Non-Color"
    return img


def sock(coll, ident):
    for s_ in coll:
        if s_.identifier == ident:
            return s_
    raise KeyError(ident)


def make_mat(name, color=(0.8, 0.8, 0.8), rough=0.5, metal=0.0, tex=None, tex_alpha=False,
             rough_tex=None, normal_tex=None, normal_strength=1.0, emit_tex=None, emit_color=None,
             emit_strength=1.0, alpha=1.0, double=False, coat=None, coat_rough=0.08):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    b = N.get("Principled BSDF")
    b.inputs["Base Color"].default_value = (*lin(color), 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    t = None
    if tex is not None:
        t = N.new("ShaderNodeTexImage")
        t.image = tex
        t.location = (-800, 300)
        if not np.allclose(color, 1.0):
            mix = N.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.location = (-450, 300)
            sock(mix.inputs, "Factor_Float").default_value = 1.0
            L.new(t.outputs["Color"], sock(mix.inputs, "A_Color"))
            sock(mix.inputs, "B_Color").default_value = (*lin(color), 1.0)
            L.new(sock(mix.outputs, "Result_Color"), b.inputs["Base Color"])
        else:
            L.new(t.outputs["Color"], b.inputs["Base Color"])
        if tex_alpha:
            L.new(t.outputs["Alpha"], b.inputs["Alpha"])
    if rough_tex is not None:
        rt = N.new("ShaderNodeTexImage")
        rt.image = rough_tex
        rt.location = (-800, 0)
        sep = N.new("ShaderNodeSeparateColor")
        sep.location = (-450, 0)
        L.new(rt.outputs["Color"], sep.inputs["Color"])
        L.new(sep.outputs["Green"], b.inputs["Roughness"])
    if normal_tex is not None:
        nt_ = N.new("ShaderNodeTexImage")
        nt_.image = normal_tex
        nt_.location = (-800, -300)
        nm = N.new("ShaderNodeNormalMap")
        nm.location = (-450, -300)
        nm.inputs["Strength"].default_value = normal_strength
        L.new(nt_.outputs["Color"], nm.inputs["Color"])
        L.new(nm.outputs["Normal"], b.inputs["Normal"])
    if emit_tex is not None:
        if t is not None and t.image == emit_tex:
            et = t
        else:
            et = N.new("ShaderNodeTexImage")
            et.image = emit_tex
            et.location = (-800, -600)
        L.new(et.outputs["Color"], b.inputs["Emission Color"])
        b.inputs["Emission Strength"].default_value = emit_strength
    elif emit_color is not None:
        b.inputs["Emission Color"].default_value = (*lin(emit_color), 1.0)
        b.inputs["Emission Strength"].default_value = emit_strength
    if coat is not None:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = coat_rough
    if alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
    if alpha < 1.0 or tex_alpha:
        try:
            m.surface_render_method = "BLENDED"
        except Exception:
            m.blend_method = "BLEND"
    m.use_backface_culling = not double
    return m


# =============================================================================== mesh builder
def newell(pts):
    n = Vector((0.0, 0.0, 0.0))
    k = len(pts)
    for i in range(k):
        a, b = pts[i], pts[(i + 1) % k]
        n.x += (a.y - b.y) * (a.z + b.z)
        n.y += (a.z - b.z) * (a.x + b.x)
        n.z += (a.x - b.x) * (a.y + b.y)
    return n


BOX_FACES = {
    "+x": [(1, -1, -1), (1, 1, -1), (1, 1, 1), (1, -1, 1)],
    "-x": [(-1, -1, -1), (-1, -1, 1), (-1, 1, 1), (-1, 1, -1)],
    "+y": [(-1, 1, -1), (-1, 1, 1), (1, 1, 1), (1, 1, -1)],
    "-y": [(-1, -1, -1), (1, -1, -1), (1, -1, 1), (-1, -1, 1)],
    "+z": [(-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)],
    "-z": [(-1, -1, -1), (-1, 1, -1), (1, 1, -1), (1, -1, -1)],
}
QUV = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]


class MB:
    """Minimal mesh accumulator: verts, faces, per-loop UVs, per-face material slot."""

    def __init__(s):
        s.V, s.F, s.UV, s.M = [], [], [], []

    def add_v(s, p):
        s.V.append((float(p[0]), float(p[1]), float(p[2])))
        return len(s.V) - 1

    def face(s, idx, uv=None, m=0):
        s.F.append(tuple(idx))
        s.UV.append(list(uv) if uv is not None else [(0.0, 0.0)] * len(idx))
        s.M.append(m)

    def face_auto(s, idx, want, uv=None, m=0):
        """Face on existing (shared) verts, winding chosen so the normal points along `want`."""
        pts = [Vector(s.V[i]) for i in idx]
        if newell(pts).dot(Vector(want)) < 0:
            idx = list(idx)[::-1]
            if uv is not None:
                uv = list(uv)[::-1]
        s.face(idx, uv, m)

    def poly(s, pts, uv=None, m=0, want=None):
        pts = [Vector((p[0], p[1], p[2])) for p in pts]
        if uv is None:
            uv = [(0.0, 0.0)] * len(pts)
        if want is not None and newell(pts).dot(Vector(want)) < 0:
            pts = pts[::-1]
            uv = list(uv)[::-1]
        s.face([s.add_v(p) for p in pts], uv, m)

    def obox(s, c, ax, ay, az, m=0, skip=()):
        c, ax, ay, az = Vector(c), Vector(ax), Vector(ay), Vector(az)
        flip = ax.cross(ay).dot(az) < 0
        for key, corners in BOX_FACES.items():
            if key in skip:
                continue
            pts = [c + ax * i + ay * j + az * k for i, j, k in corners]
            uv = QUV
            if flip:
                pts, uv = pts[::-1], QUV[::-1]
            s.face([s.add_v(p) for p in pts], uv, m)

    def box(s, lo, hi, m=0, skip=()):
        c = [(lo[i] + hi[i]) / 2 for i in range(3)]
        h = [(hi[i] - lo[i]) / 2 for i in range(3)]
        s.obox(c, (h[0], 0, 0), (0, h[1], 0), (0, 0, h[2]), m, skip)

    def beam(s, p0, p1, w, h, m=0, up=(0, 0, 1), ends=False):
        p0, p1 = Vector(p0), Vector(p1)
        d = p1 - p0
        L = d.length
        if L < 1e-6:
            return
        t = d / L
        side = t.cross(Vector(up))
        if side.length < 1e-6:
            side = t.cross(Vector((1, 0, 0)))
        side.normalize()
        up2 = side.cross(t).normalized()
        s.obox((p0 + p1) / 2, t * (L / 2), side * (w / 2), up2 * (h / 2), m,
               skip=() if ends else ("+x", "-x"))

    def tube(s, pts, radii, n=8, m=0, cap0=False, cap1=False, ref=None, uv_v=False):
        pts = [Vector(p) for p in pts]
        K = len(pts)
        rings = []
        for k in range(K):
            if k == 0:
                t = pts[1] - pts[0]
            elif k == K - 1:
                t = pts[-1] - pts[-2]
            else:
                t = pts[k + 1] - pts[k - 1]
            t.normalize()
            r_ = Vector(ref) if ref is not None else (Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0)))
            u = r_ - t * r_.dot(t)
            if u.length < 1e-6:
                u = t.orthogonal()
            u.normalize()
            w = t.cross(u)
            rr = radii[k]
            rx, ry = (rr, rr) if not isinstance(rr, (tuple, list)) else rr
            ring = []
            for i in range(n):
                a = 2 * math.pi * i / n
                ring.append(s.add_v(pts[k] + u * (rx * math.cos(a)) + w * (ry * math.sin(a))))
            rings.append(ring)
        for k in range(K - 1):
            for i in range(n):
                j = (i + 1) % n
                s.face([rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]],
                       [(i / n, k / (K - 1)), ((i + 1) / n, k / (K - 1)),
                        ((i + 1) / n, (k + 1) / (K - 1)), (i / n, (k + 1) / (K - 1))], m)
        if cap0:
            s.face(rings[0][::-1], None, m)
        if cap1:
            s.face(rings[-1], None, m)

    def sphere(s, c, radii, seg=8, rings=6, m=0, lat0=-90.0):
        c = Vector(c)
        rx, ry, rz = radii
        grid = []
        top = s.add_v(c + Vector((0, 0, rz)))
        bot = s.add_v(c + Vector((0, 0, -rz))) if lat0 <= -89.9 else None
        lats = [lat0 + (90.0 - lat0) * k / rings for k in range(rings + 1)]
        for k, la in enumerate(lats):
            if la >= 89.9 or (bot is not None and la <= -89.9):
                grid.append(None)
                continue
            row = []
            for i in range(seg):
                lo = 2 * math.pi * i / seg
                cl = math.cos(math.radians(la))
                row.append(s.add_v(c + Vector((rx * cl * math.cos(lo), ry * cl * math.sin(lo),
                                                rz * math.sin(math.radians(la))))))
            grid.append(row)
        for k in range(len(lats) - 1):
            a, b = grid[k], grid[k + 1]
            for i in range(seg):
                j = (i + 1) % seg
                if a is None and b is not None:
                    idx = [bot, b[j], b[i]] if bot is not None else None
                elif b is None and a is not None:
                    idx = [a[i], a[j], top]
                elif a is not None and b is not None:
                    idx = [a[i], a[j], b[j], b[i]]
                else:
                    idx = None
                if idx is None:
                    continue
                cen = sum((Vector(s.V[q]) for q in idx), Vector()) / len(idx)
                s.face_auto(idx, cen - c, None, m)
        if bot is None and grid[0] is not None:  # open hemisphere: close the bottom
            s.face_auto(grid[0], Vector((0, 0, -1)), None, m)

    def stamp(s, t, M, mat_map=None):
        base = len(s.V)
        for v in t.V:
            s.V.append(tuple(M @ Vector(v)))
        for f, uv, m in zip(t.F, t.UV, t.M):
            s.F.append(tuple(base + i for i in f))
            s.UV.append(list(uv))
            s.M.append(mat_map.get(m, m) if mat_map else m)

    def ntris(s):
        return sum(len(f) - 2 for f in s.F)

    def build(s, name, mats, sharp=None, loc=(0, 0, 0), uv=None, weld=1e-4):
        """uv: create a UV layer (default: only if any material uses an image texture)."""
        me = bpy.data.meshes.new(name)
        me.from_pydata(s.V, [], s.F)
        if uv is None:
            uv = any(n.type == "TEX_IMAGE" for mt in mats for n in mt.node_tree.nodes)
        if uv:
            uvl = me.uv_layers.new(name="UVMap")
            flat = np.array([c for uvs in s.UV for uv_ in uvs for c in uv_], np.float32)
            uvl.data.foreach_set("uv", flat)
        for mt in mats:
            me.materials.append(mt)
        me.polygons.foreach_set("material_index", np.array(s.M, np.int32))
        if weld:
            bm = bmesh.new()
            bm.from_mesh(me)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=weld)
            bm.to_mesh(me)
            bm.free()
        me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), bool))
        if sharp is not None:
            me.set_sharp_from_angle(angle=math.radians(sharp))
        me.update()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.location = loc
        return ob


def bevel_box_tpl(sx, sy, sz, w, seg=1, m=0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
    bmesh.ops.bevel(bm, geom=list(bm.verts) + list(bm.edges), offset=w, segments=seg,
                    affect="EDGES", profile=0.5)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.verts.index_update()
    t = MB()
    t.V = [tuple(v.co) for v in bm.verts]
    for f in bm.faces:
        t.face([v.index for v in f.verts], None, m)
    bm.free()
    return t


def tris_of(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


# =============================================================================== 2D raster
def raster(H, W, tris, ss=3):
    """Coverage (H, W) float of triangles given in pixel coords (x right, y down), supersampled."""
    cov = np.zeros((H, W), np.float32)
    tris = np.asarray(tris, np.float64).reshape(-1, 3, 2)
    if len(tris) == 0:
        return cov
    xmn = max(int(np.floor(tris[..., 0].min())) - 1, 0)
    xmx = min(int(np.ceil(tris[..., 0].max())) + 1, W)
    ymn = max(int(np.floor(tris[..., 1].min())) - 1, 0)
    ymx = min(int(np.ceil(tris[..., 1].max())) + 1, H)
    if xmn >= xmx or ymn >= ymx:
        return cov
    h, w = ymx - ymn, xmx - xmn
    msk = np.zeros((h * ss, w * ss), bool)
    T = (tris - np.array([xmn, ymn])) * ss
    for t in T:
        (ax, ay), (bx, by), (cx, cy) = t
        if abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) < 1e-9:
            continue
        x0 = max(int(math.floor(min(ax, bx, cx))), 0)
        x1 = min(int(math.ceil(max(ax, bx, cx))) + 1, w * ss)
        y0 = max(int(math.floor(min(ay, by, cy))), 0)
        y1 = min(int(math.ceil(max(ay, by, cy))) + 1, h * ss)
        if x0 >= x1 or y0 >= y1:
            continue
        px = np.arange(x0, x1) + 0.5
        py = (np.arange(y0, y1) + 0.5)[:, None]
        e0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
        e1 = (cx - bx) * (py - by) - (cy - by) * (px - bx)
        e2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx)
        msk[y0:y1, x0:x1] |= ((e0 >= 0) & (e1 >= 0) & (e2 >= 0)) | ((e0 <= 0) & (e1 <= 0) & (e2 <= 0))
    cov[ymn:ymx, xmn:xmx] = msk.reshape(h, ss, w, ss).mean(axis=(1, 3))
    return cov


def poly_tris(pts):
    bm = bmesh.new()
    vs = [bm.verts.new((float(x), float(y), 0.0)) for x, y in pts]
    f = bm.faces.new(vs)
    res = bmesh.ops.triangulate(bm, faces=[f])
    out = [[(v.co.x, v.co.y) for v in ff.verts] for ff in res["faces"]]
    bm.free()
    return np.array(out, np.float64).reshape(-1, 3, 2)


_FONT = [None]


def get_font():
    f = _FONT[0]
    if f is not None:
        try:
            f.name
            return f
        except ReferenceError:
            pass
    p = os.path.join(bpy.utils.resource_path("LOCAL"), "datafiles", "fonts", "Inter.woff2")
    f = bpy.data.fonts.load(p, check_existing=True) if os.path.exists(p) else None
    _FONT[0] = f
    return f


_TXT = {}


def text_tris(body, bold=0.0):
    key = (body, round(bold, 4))
    if key in _TXT:
        return _TXT[key]
    cu = bpy.data.curves.new("__txt", "FONT")
    cu.body = body
    f = get_font()
    if f is not None:
        cu.font = f
    cu.size = 1.0
    cu.offset = bold
    cu.align_x = "LEFT"
    cu.align_y = "BOTTOM_BASELINE"
    ob = bpy.data.objects.new("__txt", cu)
    bpy.context.scene.collection.objects.link(ob)
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = ev.to_mesh()
    V = np.array([v.co[:2] for v in me.vertices], np.float64).reshape(-1, 2)
    T = []
    for p in me.polygons:
        vs = list(p.vertices)
        for k in range(1, len(vs) - 1):
            T.append((vs[0], vs[k], vs[k + 1]))
    tris = V[np.array(T, int)] if T else np.zeros((0, 3, 2))
    ev.to_mesh_clear()
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    _TXT[key] = tris
    return tris


def cap_height():
    return float(text_tris("H")[..., 1].max())


def text_layout(body, cap_h, cx=0.0, cy=0.0, bold=0.015, italic=0.0, rot=0.0, sx=1.0, align="center"):
    # glyph outlines are used as-is (curve offsets break counters on some glyphs);
    # weight is added by Canvas.text via coverage dilation instead.
    T = text_tris(body, 0.0)
    if len(T) == 0:
        return T
    T = T.copy()
    ch = cap_height()
    s = cap_h / ch
    xmin, xmax = T[..., 0].min(), T[..., 0].max()
    ref = (xmin + xmax) / 2 if align == "center" else (xmin if align == "left" else xmax)
    X = (T[..., 0] - ref) * s
    Y = (T[..., 1] - ch / 2) * s
    X = (X + italic * Y) * sx
    c, sn = math.cos(rot), math.sin(rot)
    return np.stack([cx + X * c - Y * sn, cy + X * sn + Y * c], -1)


def text_width(body, cap_h, bold=0.015):
    T = text_tris(body, 0.0)
    return float(T[..., 0].max() - T[..., 0].min() + 2 * bold) * cap_h / cap_height()


def resize(img, h, w):
    """Box-prefilter + bilinear resample of (H, W, C) float image."""
    H, W = img.shape[:2]
    f = max(1, min(H // h, W // w))
    if f > 1:
        img = img[: (H // f) * f, : (W // f) * f].reshape(H // f, f, W // f, f, -1).mean(axis=(1, 3))
        H, W = img.shape[:2]
    y = np.clip((np.arange(h) + 0.5) * H / h - 0.5, 0, H - 1)
    x = np.clip((np.arange(w) + 0.5) * W / w - 0.5, 0, W - 1)
    y0 = np.floor(y).astype(int)
    x0 = np.floor(x).astype(int)
    y1 = np.minimum(y0 + 1, H - 1)
    x1 = np.minimum(x0 + 1, W - 1)
    fy = (y - y0)[:, None, None]
    fx = (x - x0)[None, :, None]
    a = img[y0][:, x0]
    b = img[y0][:, x1]
    c = img[y1][:, x0]
    d = img[y1][:, x1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


class Canvas:
    """RGBA float canvas addressed in world units (x right, y up)."""

    def __init__(s, W, H, x0, x1, y0, y1, bg=(0, 0, 0), alpha=1.0, ss=3):
        s.W, s.H, s.ss = W, H, ss
        s.x0, s.x1, s.y0, s.y1 = x0, x1, y0, y1
        s.kx, s.ky = W / (x1 - x0), H / (y1 - y0)
        s.rgb = np.empty((H, W, 3), np.float32)
        s.rgb[:] = bg
        s.a = np.full((H, W), alpha, np.float32)
        s.gx = (x0 + (np.arange(W, dtype=np.float32) + 0.5) / s.kx)[None, :]
        s.gy = (y1 - (np.arange(H, dtype=np.float32) + 0.5) / s.ky)[:, None]

    def px(s, P):
        P = np.asarray(P, np.float64)
        return np.stack([(P[..., 0] - s.x0) * s.kx, (s.y1 - P[..., 1]) * s.ky], -1)

    def cov_tris(s, T):
        return raster(s.H, s.W, s.px(T), s.ss)

    def paint(s, cov, color, alpha=1.0):
        k = (np.asarray(cov, np.float32) * alpha)
        if k.ndim == 0:
            k = np.full((s.H, s.W), float(k), np.float32)
        col = np.asarray(color, np.float32)
        s.rgb += (col - s.rgb) * k[..., None]
        s.a += (1.0 - s.a) * k

    def fill(s, T, color, alpha=1.0):
        s.paint(s.cov_tris(T), color, alpha)

    def poly(s, pts, color, alpha=1.0):
        s.fill(poly_tris(pts), color, alpha)

    def rect(s, x0, y0, x1, y1, color, alpha=1.0):
        s.poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], color, alpha)

    def dist(s, cx, cy):
        return np.sqrt((s.gx - cx) ** 2 + (s.gy - cy) ** 2)

    def disc(s, cx, cy, r, color, alpha=1.0):
        s.paint(np.clip((r - s.dist(cx, cy)) * s.kx + 0.5, 0, 1), color, alpha)

    def ring(s, cx, cy, r0, r1, color, alpha=1.0):
        d = s.dist(cx, cy)
        s.paint(np.clip((r1 - d) * s.kx + 0.5, 0, 1) * np.clip((d - r0) * s.kx + 0.5, 0, 1), color, alpha)

    def text_cov(s, T, rad):
        cov = s.cov_tris(T)
        if rad > 0:
            for k in range(8):
                a = 2 * math.pi * k / 8
                cov = np.maximum(cov, s.cov_tris(T + np.array([rad * math.cos(a), rad * math.sin(a)])))
        return cov

    def text(s, body, cap_h, cx, cy, color, alpha=1.0, bold=0.015, **kw):
        T = text_layout(body, cap_h, cx, cy, **kw)
        s.paint(s.text_cov(T, bold * cap_h / cap_height()), color, alpha)

    def text_fit(s, body, cap_h, cx, cy, maxw, color, alpha=1.0, bold=0.015, **kw):
        w = text_width(body, cap_h, bold)
        sx = min(1.0, maxw / max(w, 1e-6))
        s.text(body, cap_h, cx, cy, color, alpha, bold=bold, sx=sx, **kw)

    def rgba(s):
        return np.concatenate([np.clip(s.rgb, 0, 1), np.clip(s.a, 0, 1)[..., None]], -1)


def lerp3(c0, c1, t):
    t = np.asarray(t, np.float32)[..., None]
    return np.asarray(c0, np.float32) * (1 - t) + np.asarray(c1, np.float32) * t


def chaikin(pts, it=2):
    P = np.asarray(pts, np.float64)
    for _ in range(it):
        Q = np.roll(P, -1, 0)
        P = np.stack([0.75 * P + 0.25 * Q, 0.25 * P + 0.75 * Q], 1).reshape(-1, 2)
    return P


# =============================================================================== palette / brand
NAVY = (0.05, 0.07, 0.17)
ORANGE = (1.0, 0.46, 0.08)
RED = (0.80, 0.11, 0.05)
YELLOW = (1.0, 0.80, 0.26)
WHITE = (0.97, 0.96, 0.93)
BLACK = (0.015, 0.015, 0.02)

FLAME = [(0, -1.0), (0.42, -0.93), (0.74, -0.70), (0.90, -0.32), (0.88, 0.05), (0.74, 0.38),
         (0.80, 0.88), (0.53, 0.52), (0.38, 0.72), (0.20, 1.05), (0.03, 1.45), (-0.22, 1.00),
         (-0.36, 0.68), (-0.50, 0.52), (-0.82, 0.82), (-0.76, 0.36), (-0.90, 0.02), (-0.91, -0.34),
         (-0.74, -0.70), (-0.42, -0.93)]


def h_rects(cx, cy, w, h, stem, bar, g=0.0):
    return [(cx - w / 2 - g, cy - h / 2 - g, cx - w / 2 + stem + g, cy + h / 2 + g),
            (cx + w / 2 - stem - g, cy - h / 2 - g, cx + w / 2 + g, cy + h / 2 + g),
            (cx - w / 2 + stem - g, cy - bar / 2 - g, cx + w / 2 - stem + g, cy + bar / 2 + g)]


def shear_rect(r, k, cy):
    x0, y0, x1, y1 = r
    return [(x0 + k * (y0 - cy), y0), (x1 + k * (y0 - cy), y0), (x1 + k * (y1 - cy), y1), (x0 + k * (y1 - cy), y1)]


def draw_monogram(cv, cx, cy, sc, c1=WHITE, c2=ORANGE, line=NAVY):
    """Original interlocked italic 'HH' mark, centred at (cx, cy), ~1.5*sc wide."""
    k = 0.22
    W_, H_, ST, BAR, G = 0.80 * sc, 1.08 * sc, 0.24 * sc, 0.21 * sc, 0.055 * sc
    A = (cx - 0.25 * sc, cy + 0.07 * sc)
    B = (cx + 0.31 * sc, cy - 0.09 * sc)
    for r in h_rects(*B, W_, H_, ST, BAR, G):
        cv.poly(shear_rect(r, k, B[1]), line)
    for r in h_rects(*B, W_, H_, ST, BAR):
        cv.poly(shear_rect(r, k, B[1]), c2)
    for r in h_rects(*A, W_, H_, ST, BAR, G):
        cv.poly(shear_rect(r, k, A[1]), line)
    for r in h_rects(*A, W_, H_, ST, BAR):
        cv.poly(shear_rect(r, k, A[1]), c1)
    # weave: B's left stem passes back over A's crossbar
    x0, y0, x1, y1 = h_rects(*B, W_, H_, ST, BAR)[0]
    yb0, yb1 = A[1] - BAR / 2 - G * 1.6, A[1] + BAR / 2 + G * 1.6
    cv.poly(shear_rect((x0 - G, yb0, x1 + G, yb1), k, B[1]), line)
    cv.poly(shear_rect((x0, yb0 + G * 0.6, x1, yb1 - G * 0.6), k, B[1]), c2)


def arc_text(cv, body, r, cap_h, color, top=True, bold=0.02, track=0.10):
    s_ = cap_h / cap_height()
    widths = []
    for c in body:
        if c == " ":
            widths.append(0.42 * cap_h)
        else:
            T = text_tris(c, 0.0)
            widths.append(float(T[..., 0].max() - T[..., 0].min()) * s_)
    adv = [w + track * cap_h for w in widths]
    total = sum(adv) - track * cap_h
    pos = -total / 2
    for c, w, a in zip(body, widths, adv):
        mid = pos + w / 2
        if c != " ":
            if top:
                th = math.pi / 2 - mid / r
                rot = th - math.pi / 2
            else:
                th = 3 * math.pi / 2 + mid / r
                rot = th - 3 * math.pi / 2
            cv.text(c, cap_h, r * math.cos(th), r * math.sin(th), color, bold=bold, rot=rot)
        pos += a


def draw_logo(W=2048, R=1.775):
    """Centre-court 'HH' crest on a transparent background (world units = metres, radius R)."""
    cv = Canvas(W, W, -R, R, -R, R, bg=(0, 0, 0), alpha=0.0)
    cv.ring(0, 0, 1.462, 1.738, ORANGE)
    cv.ring(0, 0, 1.495, 1.705, NAVY)
    arc_text(cv, "HARDWOOD HEAT", 1.60, 0.115, WHITE, top=True)
    arc_text(cv, "EST. 2026", 1.60, 0.105, WHITE, top=False)
    for sgn in (-1, 1):
        x = sgn * 1.60
        cv.poly([(x - 0.045, 0), (x, 0.045), (x + 0.045, 0), (x, -0.045)], ORANGE)
    # basketball behind the mark: lightly stained disc + seams
    cv.disc(0, 0, 1.20, ORANGE, 0.30)
    inside = np.clip((1.17 - cv.dist(0, 0)) * cv.kx + 0.5, 0, 1)
    seam = np.zeros_like(inside)
    for (x0, y0, x1, y1) in ((-0.025, -1.2, 0.025, 1.2), (-1.2, -0.025, 1.2, 0.025)):
        seam = np.maximum(seam, cv.cov_tris(poly_tris([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])))
    for sgn in (-1, 1):
        d = cv.dist(sgn * 2.05, 0)
        seam = np.maximum(seam, np.clip((1.475 - d) * cv.kx + 0.5, 0, 1) * np.clip((d - 1.425) * cv.kx + 0.5, 0, 1))
    cv.paint(seam * inside, NAVY, 0.80)
    cv.ring(0, 0, 1.165, 1.235, NAVY)
    # flame
    fl = chaikin(FLAME, 2)
    cv.poly(fl * 0.80 + np.array([0.0, -0.02]), NAVY)
    t = np.clip((cv.gy + 0.80) / 1.9, 0, 1) * np.ones_like(cv.gx)
    grad = np.where((t < 0.5)[..., None], lerp3(YELLOW, ORANGE, t * 2), lerp3(ORANGE, RED, (t - 0.5) * 2))
    cv.paint(cv.cov_tris(poly_tris(fl * 0.74 + np.array([0.0, -0.02]))), grad)
    cv.poly(fl * 0.40 + np.array([0.0, -0.30]), YELLOW, 0.85)
    draw_monogram(cv, 0.0, -0.02, 0.86)
    return cv


# =============================================================================== textures
def pnoise(H, W, gh, gw, rng, smooth=True):
    """Tileable value noise (H, W) in 0..1 from a gh x gw lattice."""
    gh, gw = max(int(gh), 1), max(int(gw), 1)
    g = rng.random((gh, gw)).astype(np.float32)
    y = (np.arange(H, dtype=np.float32) + 0.5) * gh / H - 0.5
    x = (np.arange(W, dtype=np.float32) + 0.5) * gw / W - 0.5
    y0 = np.floor(y).astype(np.int64)
    x0 = np.floor(x).astype(np.int64)
    fy, fx = y - y0, x - x0
    if smooth:
        fy = fy * fy * (3 - 2 * fy)
        fx = fx * fx * (3 - 2 * fx)
    y0m, y1m, x0m, x1m = y0 % gh, (y0 + 1) % gh, x0 % gw, (x0 + 1) % gw
    fx = fx[None, :]
    fy = fy[:, None]
    top = g[y0m][:, x0m] * (1 - fx) + g[y0m][:, x1m] * fx
    bot = g[y1m][:, x0m] * (1 - fx) + g[y1m][:, x1m] * fx
    return (top * (1 - fy) + bot * fy).astype(np.float32)


def gen_wood(W=4096, H=2048, seed=20261205):
    """Maple strip floor. The colour texture covers 14 m (u) x 7.5 m (v) and tiles seamlessly.
    Returns colour (H, W, 3), the WoodLacquer ORM for the whole court (H/2, W/2, 3; R wear,
    G roughness, B grain) and a neutral grain map for the tinted areas."""
    rng = np.random.default_rng(seed)
    NP = 128
    PW = H // NP
    xs = np.arange(W)
    ids = np.zeros((NP, W), np.int32)
    joint = np.zeros((NP, W), bool)
    pid = 0
    for r in range(NP):
        s0 = int(rng.integers(0, W))
        cuts, pos = [], 0
        while pos < W - 160:
            cuts.append(pos)
            pos += int(rng.integers(170, 700))
        cuts = np.array(cuts)
        rel = (xs - s0) % W
        ids[r] = pid + np.searchsorted(cuts, rel, side="right") - 1
        jp = (cuts + s0) % W
        joint[r, jp] = True
        joint[r, (jp + 1) % W] = True
        pid += len(cuts)
    n = pid
    tone = np.clip(rng.normal(1.0, 0.055, n), 0.85, 1.13).astype(np.float32)
    hue = np.clip(rng.normal(0, 1, n), -2.2, 2.2).astype(np.float32)
    gshift = rng.integers(0, H, n)
    gstr = rng.uniform(0.45, 1.35, n).astype(np.float32)
    roff = rng.normal(0, 0.028, n).astype(np.float32)
    streak = rng.random(n) < 0.08
    sy = rng.integers(3, PW - 3, n)
    row = np.arange(H) // PW
    PID = ids[row]
    ly = (np.arange(H) % PW)[:, None]
    G = (0.55 * pnoise(H, W, H // 2, W // 220, rng) + 0.30 * pnoise(H, W, H // 5, W // 90, rng)
         + 0.15 * pnoise(H, W, H, W // 40, rng))
    wav = np.round(1.5 * np.sin(xs * 0.0031 + rng.random() * 6)).astype(np.int64)
    Yi = (np.arange(H)[:, None] + gshift[PID] + wav[None, :]) % H
    Gs = G[Yi, xs[None, :]]
    del Yi
    pores = pnoise(H, W, H, W // 3, rng)
    lf = pnoise(H, W, 5, 9, rng)
    fig = pnoise(H, W, H // 8, W // 8, rng)
    sn = pnoise(H, W, H // 4, W // 60, rng)
    base = np.array([0.89, 0.68, 0.45], np.float32)
    col = base[None, None, :] * tone[PID][..., None]
    col = col + hue[PID][..., None] * np.array([0.016, 0.002, -0.020], np.float32)
    g = (Gs - 0.5) * gstr[PID]
    col *= (1.0 + 0.24 * g)[..., None]
    col *= (1.0 + 0.05 * (pores - 0.5))[..., None]
    col *= (1.0 + 0.07 * (lf - 0.5))[..., None]
    col *= (1.0 + 0.025 * np.sin(xs[None, :] * 0.09 + fig * 9.0))[..., None]
    sm = (streak[PID] & (np.abs(ly - sy[PID]) <= 1) & (sn > 0.5)).astype(np.float32)
    col *= (1.0 - 0.22 * sm)[..., None]
    edge = np.ones((H, 1), np.float32)
    edge[ly[:, 0] == 0] = 0.80
    edge[ly[:, 0] == 1] = 0.95
    edge[ly[:, 0] == PW - 1] = 0.92
    col *= edge[..., None]
    J = joint[row]
    col[J] *= 0.70
    col = np.clip(col, 0, 1)
    # WoodLacquer ORM (Courtgloss). The colour map tiles 2 x 2 over the court (UV0 = COURT_UV);
    # the ORM covers the WHOLE court once (KHR_texture_transform offset (0, .5) scale (.5, .5) on
    # UV0, see build_court) so the wear channel can follow court positions.
    #   G = wood roughness: base 0.50, board offset N(0, 0.03), joints 0.60, clamp 0.40-0.62
    #   B = grain detail: normalised grain field, 0.5 = mean
    #   R = wear 0..1: traffic blobs (keys, arc tops, centre circle) + 200 scuff streaks
    rough = 0.50 + roff[PID]
    rough = np.where(ly == 0, 0.58, rough)
    rough[J] = 0.60
    rough = np.clip(rough, 0.40, 0.62).astype(np.float32)
    gr = (Gs - Gs.mean()) / (4.0 * Gs.std() + 1e-6) * gstr[PID] + 0.5
    gr = np.clip(gr, 0.0, 1.0).astype(np.float32)
    del Gs, PID

    def ds4(a):
        return a.reshape(H // 4, 4, W // 4, 4).mean(axis=(1, 3))

    tile_g, tile_b = ds4(rough), ds4(gr)
    del rough, gr
    og = np.tile(tile_g, (2, 2))
    ob = np.tile(tile_b, (2, 2))
    OH, OW = og.shape
    ox = -14.0 + (np.arange(OW, dtype=np.float32) + 0.5) / OW * 28.0
    oy = 7.5 - (np.arange(OH, dtype=np.float32) + 0.5) / OH * 15.0
    X, Y = ox[None, :], oy[:, None]

    def blob(cx, cy, sig, amp):
        return amp * np.exp(-((X - cx) ** 2 + (Y - cy) ** 2) / (2 * sig * sig))

    wear = np.zeros((OH, OW), np.float32)
    for sgn in (1, -1):
        wear += blob(sgn * (12.425 - 1.5), 0.0, 1.6, 0.85)        # in front of each rim
        wear += blob(sgn * (12.425 - 6.75), 0.0, 2.2, 0.50)       # top of the arc
    wear += blob(0.0, 0.0, 1.2, 0.55)                              # centre circle
    wear *= 0.70 + 0.60 * pnoise(OH, OW, 12, 24, rng)
    wrng = np.random.default_rng(seed + 7)
    px_per_m = OW / 28.0
    streaks = np.zeros_like(wear)
    for _ in range(200):
        if wrng.random() < 0.6:
            sgn = 1 if wrng.random() < 0.5 else -1
            cx = sgn * (12.425 - wrng.uniform(0.5, 7.5))
            cy = wrng.normal(0.0, 2.6)
        else:
            cx, cy = wrng.uniform(-13.5, 13.5), wrng.uniform(-7.0, 7.0)
        L = wrng.uniform(0.3, 1.2)
        wdt = wrng.uniform(0.01, 0.02)
        ang = wrng.uniform(0, math.pi)
        val = wrng.uniform(0.3, 0.6)
        dx, dy = math.cos(ang), math.sin(ang)
        x0i = int(max(0, (cx + 14.0 - L) * px_per_m - 2)); x1i = int(min(OW, (cx + 14.0 + L) * px_per_m + 3))
        y0i = int(max(0, (7.5 - cy - L) * px_per_m - 2)); y1i = int(min(OH, (7.5 - cy + L) * px_per_m + 3))
        if x1i <= x0i or y1i <= y0i:
            continue
        sx, sy = X[:, x0i:x1i] - cx, Y[y0i:y1i, :] - cy
        t = np.clip(sx * dx + sy * dy, -L / 2, L / 2)
        dist = np.sqrt((sx - t * dx) ** 2 + (sy - t * dy) ** 2)
        hw = max(wdt / 2, 0.5 / px_per_m)
        cov = np.clip(1.0 - dist / (hw + 1.0 / px_per_m), 0, 1) * min(1.0, wdt / (2 * hw))
        streaks[y0i:y1i, x0i:x1i] = np.maximum(streaks[y0i:y1i, x0i:x1i], cov * val)
    wear = np.clip(np.maximum(wear, streaks), 0.0, 1.0)
    orm = np.stack([wear, og, ob], -1).astype(np.float32)
    # neutral grain map for the tinted areas (paint, apron)
    ch = col[::2, ::2]
    lum = ch @ np.array([0.30, 0.59, 0.11], np.float32)
    grey = np.clip(0.86 + (lum / lum.mean() - 1.0) * 0.8, 0.4, 1.0)
    return col, orm, grey


def led_cycle(seg_m, h_m, kx, ky, variant=0):
    """4 segments of arena LED graphics laid out horizontally (each seg_m long, h_m tall)."""
    Wc = int(round(4 * seg_m * kx))
    Hc = int(round(h_m * ky))
    cv = Canvas(Wc, Hc, 0, 4 * seg_m, 0, h_m, bg=(0.02, 0.02, 0.04))
    gx = cv.gx * np.ones((Hc, 1), np.float32)
    gy = cv.gy * np.ones((1, Wc), np.float32)
    h = h_m

    def segm(i):
        return ((gx >= i * seg_m) & (gx < (i + 1) * seg_m)).astype(np.float32)

    # 0: orange->red sweep + wordmark
    t = np.abs(((gx % seg_m) / seg_m) - 0.5) * 2
    cv.paint(segm(0), lerp3(RED, ORANGE, t))
    cv.rect(0, h * 0.07, seg_m, h * 0.11, WHITE, 0.9)
    cv.rect(0, h * 0.89, seg_m, h * 0.93, WHITE, 0.9)
    cv.text_fit("HARDWOOD HEAT", 0.50 * h, seg_m * 0.5, h * 0.5, seg_m * 0.9, WHITE, italic=0.18, bold=0.02)
    # 1: chevrons on navy
    cv.paint(segm(1), lerp3(NAVY, (0.02, 0.03, 0.08), np.abs(gy / h - 0.5) * 2))
    nchev = max(int(seg_m / (0.9 * h)), 3)
    for k in range(nchev):
        x = seg_m + (k + 0.5) * seg_m / nchev
        a = 0.35 + 0.65 * (k + 1) / nchev
        cv.poly([(x - 0.24 * h, 0.86 * h), (x - 0.02 * h, 0.86 * h), (x + 0.22 * h, 0.5 * h),
                 (x - 0.02 * h, 0.14 * h), (x - 0.24 * h, 0.14 * h), (x, 0.5 * h)], ORANGE, a)
    # 2: noise prompt
    cv.paint(segm(2), lerp3((0.01, 0.01, 0.02), (0.10, 0.03, 0.02), np.abs(((gx % seg_m) / seg_m) - 0.5) * 2))
    txt = "MAKE SOME NOISE" if variant == 0 else "LET'S GO HEAT"
    cv.text_fit(txt, 0.46 * h, seg_m * 2.5, h * 0.5, seg_m * 0.88, YELLOW, italic=0.15, bold=0.02)
    cv.rect(2 * seg_m + 0.03 * seg_m, h * 0.18, 2 * seg_m + 0.045 * seg_m, h * 0.82, ORANGE)
    cv.rect(3 * seg_m - 0.045 * seg_m, h * 0.18, 3 * seg_m - 0.03 * seg_m, h * 0.82, ORANGE)
    # 3: DEFENSE on deep red with HH marks
    cv.paint(segm(3), lerp3((0.45, 0.03, 0.02), (0.18, 0.01, 0.01), np.abs(gy / h - 0.5) * 2))
    cv.text_fit("DEFENSE", 0.55 * h, seg_m * 3.5, h * 0.5, seg_m * 0.6, WHITE, italic=0.2, bold=0.02)
    for sgn in (-1, 1):
        x = seg_m * 3.5 + sgn * seg_m * 0.38
        cv.text("HH", 0.42 * h, x, h * 0.5, ORANGE, italic=0.22, bold=0.02)
    # subtle LED pixel grid
    grid = 1.0 - 0.10 * (((np.arange(Hc) % 3) == 0)[:, None])
    cv.rgb *= grid[..., None]
    return cv.rgb


# =============================================================================== COURT
COURT_UV = lambda x, y: ((x + 14.0) / 14.0, (y + 7.5) / 7.5)


def line_strip(mb, pts, w, z, m=0):
    for a, b in zip(pts, pts[1:]):
        a = Vector((a[0], a[1], 0.0))
        b = Vector((b[0], b[1], 0.0))
        d = b - a
        L = d.length
        if L < 1e-6:
            continue
        t = d / L
        n = Vector((-t.y, t.x, 0.0)) * (w / 2)
        e = t * (w / 2)
        a2, b2 = a - e, b + e
        P = [a2 + n, a2 - n, b2 - n, b2 + n]
        mb.poly([(p.x, p.y, z) for p in P], None, m, (0, 0, 1))


def arc_pts(cx, cy, r, a0, a1, n=48):
    return [(cx + r * math.cos(a0 + (a1 - a0) * k / n), cy + r * math.sin(a0 + (a1 - a0) * k / n)) for k in range(n + 1)]


def inside_rr(x, y, r):
    dx = max(abs(x) - CA, 0.0)
    dy = max(abs(y) - CB, 0.0)
    return math.hypot(dx, dy) <= r


def text_to_mesh(mb, body, cap_h, cx, cy, rot, z, m=0, bold=0.012, italic=0.12):
    T = text_layout(body, cap_h, cx, cy, italic=italic, rot=rot)
    for t in T:
        mb.poly([(p[0], p[1], z) for p in t], None, m, (0, 0, 1))


def build_court():
    reset_scene()
    t0 = time.time()
    col, orm, grey = gen_wood()
    wood_img = save_tex("WoodColor", col, quality=88)
    # JPEG (4:2:0): the high-frequency grain in B mostly survives in luma, wear/roughness are
    # low-frequency; a PNG of this noise field would cost ~1.8 MB
    orm_img = save_tex("WoodLacquer", orm, noncolor=True, quality=94)
    orm_path = bpy.path.abspath(orm_img.filepath)
    grey_img = save_tex("WoodGrain", grey, quality=82)
    del col, orm
    log("wood textures", round(time.time() - t0, 1), "s")
    logo = draw_logo(1024)
    logo_img = save_tex("CenterLogoTex", logo.rgba(), fmt="PNG")
    log("logo texture", round(time.time() - t0, 1), "s")

    # Courtgloss: matte grainy wood (roughness factor 1.0 x ORM G ~ 0.5) under a thin clear
    # lacquer (coat 1.0, coat roughness 0.08 -> KHR_materials_clearcoat). Every court material
    # carries the lacquer.
    M_wood = make_mat("Wood", (1, 1, 1), 1.0, tex=wood_img, rough_tex=orm_img, coat=1.0)
    M_lines = make_mat("CourtLines", (0.96, 0.95, 0.92), 0.38, coat=1.0)
    M_paint = make_mat("Paint", (0.62, 0.10, 0.07), 0.40, tex=grey_img, coat=1.0)
    M_logo = make_mat("CenterLogo", (1, 1, 1), 0.38, tex=logo_img, tex_alpha=True, coat=1.0)
    M_apron = make_mat("Apron", (0.08, 0.10, 0.24), 0.42, tex=grey_img, coat=1.0)
    M_text = make_mat("CourtText", (0.96, 0.95, 0.92), 0.38, coat=1.0)

    # floor: playing surface, 1 m grid, world-space UVs (texture repeats every 14 x 7.5 m)
    fl = MB()
    for i in range(28):
        for j in range(15):
            x0, x1, y0, y1 = -14 + i, -13 + i, -7.5 + j, -6.5 + j
            P = [(x0, y0, 0), (x1, y0, 0), (x1, y1, 0), (x0, y1, 0)]
            fl.poly(P, [COURT_UV(p[0], p[1]) for p in P], 0, (0, 0, 1))
    fl.build("Floor", [M_wood])

    # apron: everything between the court and the lower-bowl wall (rounded rectangle)
    ap = MB()
    for i in range(-40, 40):
        for j in range(-25, 25):
            x0, x1, y0, y1 = i * 0.5, (i + 1) * 0.5, j * 0.5, (j + 1) * 0.5
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            if abs(cx) < 14 and abs(cy) < 7.5:
                continue
            if not inside_rr(cx, cy, R0 - 0.05):
                continue
            P = [(x0, y0, 0), (x1, y0, 0), (x1, y1, 0), (x0, y1, 0)]
            ap.poly(P, [COURT_UV(p[0], p[1]) for p in P], 0, (0, 0, 1))
    ap.build("Apron", [M_apron])

    # paint (keys)
    pa = MB()
    for s in (1, -1):
        xa, xb = sorted((s * 14.0, s * 8.2))
        for k in range(4):
            xx0 = xa + (xb - xa) * k / 4
            xx1 = xa + (xb - xa) * (k + 1) / 4
            P = [(xx0, -2.45, 0.0015), (xx1, -2.45, 0.0015), (xx1, 2.45, 0.0015), (xx0, 2.45, 0.0015)]
            pa.poly(P, [COURT_UV(p[0], p[1]) for p in P], 0, (0, 0, 1))
    pa.build("Paint", [M_paint])

    # centre logo disc (inside the centre circle)
    lg = MB()
    R = 1.775
    c = lg.add_v((0, 0, 0.002))
    ring = [lg.add_v((R * math.cos(2 * math.pi * k / 96), R * math.sin(2 * math.pi * k / 96), 0.002)) for k in range(96)]
    for k in range(96):
        idx = [c, ring[k], ring[(k + 1) % 96]]
        lg.face_auto(idx, (0, 0, 1), [((lg.V[q][0] / R + 1) / 2, (lg.V[q][1] / R + 1) / 2) for q in idx], 0)
    lg.build("CenterLogo", [M_logo])

    # lines (5 cm wide)
    L = MB()
    W_, Z = 0.05, 0.003
    line_strip(L, [(-14, -7.5), (14, -7.5), (14, 7.5), (-14, 7.5), (-14, -7.5)], W_, Z)
    line_strip(L, [(0, -7.5), (0, 7.5)], W_, Z)
    line_strip(L, arc_pts(0, 0, 1.8, 0, 2 * math.pi, 96), W_, Z)
    for s in (1, -1):
        rx = s * 12.425
        ftx = s * 8.2
        line_strip(L, [(s * 14, -2.45), (ftx, -2.45), (ftx, 2.45), (s * 14, 2.45)], W_, Z)
        # free-throw circle: solid half toward midcourt, dashed half inside the lane
        if s > 0:
            line_strip(L, arc_pts(ftx, 0, 1.8, math.pi / 2, 3 * math.pi / 2, 48), W_, Z)
            base_a = -math.pi / 2
        else:
            line_strip(L, arc_pts(ftx, 0, 1.8, -math.pi / 2, math.pi / 2, 48), W_, Z)
            base_a = math.pi / 2
        for k in range(8):
            a0 = base_a + math.radians(k * 22.5 + 3.5)
            line_strip(L, arc_pts(ftx, 0, 1.8, a0, a0 + math.radians(15.5), 6), W_, Z)
        # three-point line
        dx = math.sqrt(6.75 ** 2 - 6.6 ** 2)
        amax = math.asin(6.6 / 6.75)
        if s > 0:
            pts = [(14, 6.6), (rx - dx, 6.6)] + arc_pts(rx, 0, 6.75, math.pi - amax, math.pi + amax, 120) + [(14, -6.6)]
        else:
            pts = [(-14, 6.6), (rx + dx, 6.6)] + arc_pts(rx, 0, 6.75, amax, -amax, 120) + [(-14, -6.6)]
        line_strip(L, pts, W_, Z)
        # restricted area
        if s > 0:
            line_strip(L, arc_pts(rx, 0, 1.25, math.pi / 2, 3 * math.pi / 2, 36), W_, Z)
        else:
            line_strip(L, arc_pts(rx, 0, 1.25, -math.pi / 2, math.pi / 2, 36), W_, Z)
        # lane hash marks
        for hx in (1.75, 2.85, 3.95):
            for sy in (1, -1):
                line_strip(L, [(s * (14 - hx), sy * 2.45), (s * (14 - hx), sy * 2.65)], W_, Z)
        # sideline hash marks (28 ft from baseline) + coaching box marks on the bench side
        hx = s * (14 - 8.53)
        for sy in (1, -1):
            line_strip(L, [(hx, sy * 7.5), (hx, sy * 6.6)], W_, Z)
        line_strip(L, [(hx, 7.5), (hx, 8.4)], W_, Z)
    L.build("CourtLines", [M_lines])

    # apron lettering
    T = MB()
    for y in (-8.25, 8.25):
        text_to_mesh(T, "HARDWOOD HEAT", 0.50, 0.0, y, 0.0, 0.002)
    text_to_mesh(T, "HARDWOOD HEAT", 0.46, 14.6, 0.0, -math.pi / 2, 0.002)
    text_to_mesh(T, "HARDWOOD HEAT", 0.46, -14.6, 0.0, math.pi / 2, 0.002)
    T.build("CourtText", [M_text])
    export_glb("court.glb")
    patch_court_glb(orm_path)


# =============================================================================== ARENA ring geometry
CA, CB, R0 = 13.5, 6.0, 6.0   # core half-extents and offset radius of the lower-bowl front (d = 0)
SEGS = [
    ("L", (CA, -CB), (CA, CB), (1, 0)),
    ("A", (CA, CB), 0, 90),
    ("L", (CA, CB), (-CA, CB), (0, 1)),
    ("A", (-CA, CB), 90, 180),
    ("L", (-CA, CB), (-CA, -CB), (-1, 0)),
    ("A", (-CA, -CB), 180, 270),
    ("L", (-CA, -CB), (CA, -CB), (0, -1)),
    ("A", (CA, -CB), 270, 360),
]


def seg_len(i, d):
    sg = SEGS[i]
    if sg[0] == "L":
        return math.dist(sg[1], sg[2])
    return (R0 + d) * math.pi / 2


def ring_pt(i, f, d):
    sg = SEGS[i]
    r = R0 + d
    if sg[0] == "L":
        (x0, y0), (x1, y1), (nx, ny) = sg[1], sg[2], sg[3]
        return (x0 + (x1 - x0) * f + nx * r, y0 + (y1 - y0) * f + ny * r), (nx, ny)
    (cx, cy), a0, a1 = sg[1], sg[2], sg[3]
    a = math.radians(a0 + (a1 - a0) * f)
    n = (math.cos(a), math.sin(a))
    return (cx + n[0] * r, cy + n[1] * r), n


def ring_total(d):
    return sum(seg_len(i, d) for i in range(8))


def s_of(i, f, d):
    return sum(seg_len(j, d) for j in range(i)) + f * seg_len(i, d)


def at_s(s, d):
    s %= ring_total(d)
    for i in range(8):
        l = seg_len(i, d)
        if s <= l or i == 7:
            return i, min(s / l, 1.0)
        s -= l


def make_samples(line_step, arc_step, fine_step=None, fine_win=0.0):
    out = []
    for i, sg in enumerate(SEGS):
        if sg[0] == "L":
            n = max(1, int(math.ceil(seg_len(i, 0) / line_step)))
            out += [(i, k / n) for k in range(n)]
        else:
            a = 0.0
            while a < 90 - 1e-6:
                out.append((i, a / 90.0))
                a += fine_step if (fine_step and abs(a - 45) < fine_win) else arc_step
    return out


SAMP = make_samples(1.0, 2.25)
SAMP_F = make_samples(0.75, 2.25, 0.75, 13.0)

TUN_HW, TUN_ROWS = 2.0, 7
CORNERS = [((CA, CB), 45), ((-CA, CB), 135), ((-CA, -CB), 225), ((CA, -CB), 315)]


def in_tunnel(x, y, margin=0.0):
    for (cx, cy), ang in CORNERS:
        ux, uy = math.cos(math.radians(ang)), math.sin(math.radians(ang))
        vx, vy = x - cx, y - cy
        if vx * ux + vy * uy > 0 and abs(vx * uy - vy * ux) < TUN_HW + margin:
            return True
    return False


def tcut(x, y):
    return in_tunnel(x, y)


LOW_N, UP_N = 18, 16


def low_row(i):
    d0 = 0.0 if i == 0 else 0.95 + (i - 1) * 0.85
    return d0, 0.95 + i * 0.85, 1.1 + i * 0.40


def up_row(j):
    d0 = 14.0 + j * 0.80
    return d0, d0 + 0.80, 12.0 + j * 0.55


FASCIA_D = 13.8
AISLES = ([(0, 0.0), (0, 0.5)] + [(1, f) for f in (0.0, 0.25, 0.5, 0.75)] + [(2, 0.0), (2, 1 / 3), (2, 2 / 3)]
          + [(3, f) for f in (0.0, 0.25, 0.5, 0.75)] + [(4, 0.0), (4, 0.5)] + [(5, f) for f in (0.0, 0.25, 0.5, 0.75)]
          + [(6, 0.0), (6, 1 / 3), (6, 2 / 3)] + [(7, f) for f in (0.0, 0.25, 0.5, 0.75)])
AISLE_W, PITCH = 1.1, 0.56


def ring_strip(mb, samples, dA, zA, dB, zB, m, want, uvf=None, cut=None):
    n = len(samples)
    LA = ring_total(dA)
    for k in range(n):
        i0, f0 = samples[k]
        last = k == n - 1
        i1, f1 = samples[0] if last else samples[k + 1]
        a0, n0 = ring_pt(i0, f0, dA)
        a1, n1 = ring_pt(i1, f1, dA)
        b0, _ = ring_pt(i0, f0, dB)
        b1, _ = ring_pt(i1, f1, dB)
        if cut is not None:
            mx = (a0[0] + a1[0] + b0[0] + b1[0]) / 4
            my = (a0[1] + a1[1] + b0[1] + b1[1]) / 4
            if cut(mx, my):
                continue
        P = [(a0[0], a0[1], zA), (a1[0], a1[1], zA), (b1[0], b1[1], zB), (b0[0], b0[1], zB)]
        uv = None
        if uvf is not None:
            s0 = s_of(i0, f0, dA)
            s1 = LA if last else s_of(i1, f1, dA)
            uv = uvf(s0, s1, LA)
        nx, ny = (n0[0] + n1[0]) / 2, (n0[1] + n1[1]) / 2
        wv = {"up": (0, 0, 1), "down": (0, 0, -1), "in": (-nx, -ny, 0), "out": (nx, ny, 0)}[want]
        mb.poly(P, uv, m, wv)


def tile_uv(period):
    # u decreases with s so text reads left-to-right for a viewer inside the bowl
    return lambda s0, s1, L: [(-s0 / period, 0.0), (-s1 / period, 0.0), (-s1 / period, 1.0), (-s0 / period, 1.0)]


# LED ribbon (fascia between the suites and the upper bowl). UV contract for the runtime canvas
# (arena.js RibbonBoard, texture.repeat.x = RIBBON_REPEAT, RepeatWrapping): u runs from
# RIBBON_TILES / RIBBON_REPEAT down to 0 along the ring (decreasing with arc length, so text reads
# left-to-right from inside the bowl), v 0 at the bottom of the LED face to 1 at its top. The ring
# holds exactly RIBBON_TILES canvas copies, so the u wrap at the seam is continuous, and the face
# height is chosen so one copy keeps the 2048 x 96 canvas aspect (no horizontal stretch).
RIBBON_REPEAT = 6
RIBBON_TILES = 9
RIBBON_CANVAS = (2048, 96)
RIBBON_Z0 = 10.62                        # bottom of the LED face; the height comes from the aspect


def ribbon_dims():
    """-> (ring length at the face bottom, tile length m, face height m)."""
    L = ring_total(FASCIA_D - 0.10)
    tile = L / RIBBON_TILES
    return L, tile, tile * RIBBON_CANVAS[1] / RIBBON_CANVAS[0]


def ribbon_uv(s0, s1, L):
    k = RIBBON_TILES / RIBBON_REPEAT
    return [(k * (1 - s0 / L), 0.0), (k * (1 - s1 / L), 0.0), (k * (1 - s1 / L), 1.0), (k * (1 - s0 / L), 1.0)]


def face_dir(x, y):
    """Unit facing (Blender XY) for a spectator at (x, y): toward the court's long axis."""
    tx = max(-8.0, min(8.0, 0.6 * x))
    dx, dy = tx - x, -y
    L = math.hypot(dx, dy)
    return dx / L, dy / L


def yaw_of(fx, fy):
    """Rotation about Z (== three rotation.y) turning a -Y-facing model to face (fx, fy)."""
    return math.atan2(fx, -fy)


def seat_tpl():
    """Low-poly stadium seat (4 tris, 6 verts): seat pan + back. Faces -Y, origin = seat surface. The
    rear of the back faces away from the court and is never seen from a gameplay camera."""
    t = MB()
    w = 0.22
    t.poly([(-w, -0.21, 0), (w, -0.21, 0), (w, 0.17, 0), (-w, 0.17, 0)], None, 0, (0, 0, 1))
    t.poly([(-w, 0.17, 0.0), (w, 0.17, 0.0), (w, 0.26, 0.50), (-w, 0.26, 0.50)], None, 0, (0, -1, 0.15))
    return t


# Courtside chairs (wave 2). Every chair is dark padded leather on an open metal frame. The crowd
# spot (seat point, impostor plane) is the chair origin; the seat runs from just in front of that
# plane to 0.42 m behind it, so a seated impostor's thighs and shins are never hidden behind a
# cushion front or a closed frame box (they were in v2). Colour variety comes from two small
# palette textures (CourtChair leather, ChairFrame metal) addressed per chair through its UVs, so
# the whole ring of chairs stays one draw per material.
CHAIR_SEAT_Z = 0.485                     # seat surface == crowd spot y (keep in sync with court_rec)
CHAIR_LEATHER = [                        # sRGB, all dark: black dominates, a few deep tones
    (0.040, 0.040, 0.045), (0.060, 0.058, 0.062), (0.095, 0.095, 0.105), (0.050, 0.062, 0.120),
    (0.150, 0.045, 0.050), (0.125, 0.085, 0.060), (0.115, 0.122, 0.140), (0.030, 0.032, 0.040)]
CHAIR_LEATHER_W = [5, 4, 3, 2, 1, 1, 2, 4]
CHAIR_METAL = [(0.66, 0.67, 0.70), (0.06, 0.06, 0.065), (0.24, 0.25, 0.27), (0.42, 0.43, 0.46)]
CHAIR_SW = 32                            # palette swatch width (px)


def chair_palette(colors, name, seams=True):
    """1-row palette texture, one CHAIR_SW-wide swatch per colour. The upper half of each swatch
    carries a slightly lighter tone (piping / worn top edge, used by the cushion top faces)."""
    n = len(colors)
    arr = np.zeros((16, n * CHAIR_SW, 3), np.float32)
    for k, c in enumerate(colors):
        c = np.asarray(c, np.float32)
        arr[:, k * CHAIR_SW:(k + 1) * CHAIR_SW] = c
        if seams:
            arr[:8, k * CHAIR_SW:(k + 1) * CHAIR_SW] = np.clip(c * 1.35 + 0.012, 0, 1)
    return save_tex(name, arr, fmt="PNG")


def _palette_uv(k, n, top=False):
    return ((k + 0.5) / n, 0.75 if top else 0.25)


def _chair_base(kind, tilt):
    """-> MB template, faces -Y, origin on the floor at the seat point. Mats: 0 cushion, 1 frame.
    kind: club (sled legs), banquet (4 legs, floating back), lounge (armrests), bench (tall back)."""
    t = MB()
    zs = CHAIR_SEAT_Z
    y0, y1 = -0.03, 0.42                 # seat front / rear (local -Y is the front)
    yc = (y0 + y1) / 2
    if kind == "lounge":
        sw, th = 0.56, 0.11
    elif kind == "banquet":
        sw, th = 0.48, 0.08
    else:
        sw, th = 0.52, 0.10
    t.stamp(bevel_box_tpl(sw, y1 - y0, th, 0.022, 1, 0), Matrix.Translation((0, yc, zs - th / 2)))
    back_h = {"club": 0.52, "banquet": 0.40, "lounge": 0.50, "bench": 0.64}[kind]
    back_z0 = zs + (0.10 if kind == "banquet" else 0.0)
    rot = Matrix.Rotation(math.radians(-tilt), 4, "X")
    hinge = Vector((0, y1 - 0.02, back_z0))
    t.stamp(bevel_box_tpl(sw if kind != "banquet" else 0.44, 0.10, back_h, 0.028, 1, 0),
            Matrix.Translation(hinge) @ rot @ Matrix.Translation((0, 0.05, back_h / 2)))
    lz = zs - th                         # underside of the cushion
    fx = sw / 2 - 0.035
    if kind == "club":
        for sx in (-fx, fx):             # sled: front post, rear post, floor runner
            t.beam((sx, y0 + 0.05, 0.0), (sx, y0 + 0.07, lz), 0.022, 0.022, 1)
            t.beam((sx, y1 - 0.06, 0.0), (sx, y1 - 0.08, lz), 0.022, 0.022, 1)
            t.beam((sx, y0 + 0.03, 0.011), (sx, y1 - 0.04, 0.011), 0.022, 0.022, 1)
    else:
        for sx in (-fx, fx):
            for yy in (y0 + 0.06, y1 - 0.07):
                t.beam((sx * 1.04, yy - 0.01 * (1 if yy < yc else -1), 0.0), (sx, yy, lz), 0.026, 0.026, 1)
    if kind in ("banquet", "bench", "lounge"):
        for sx in (-0.15, 0.15):         # back posts from the seat into the back pad
            p0 = Vector((sx, y1 - 0.03, lz + 0.02))
            p1 = Matrix.Translation(hinge) @ rot @ Vector((sx, 0.08, 0.12))
            t.beam(p0, p1, 0.022, 0.022, 1)
    if kind == "lounge":
        for sx in (-1, 1):               # padded armrests on frame uprights
            ax = sx * (sw / 2 + 0.04)
            t.stamp(bevel_box_tpl(0.075, 0.40, 0.07, 0.02, 1, 0), Matrix.Translation((ax, yc + 0.02, zs + 0.20)))
            for yy in (y0 + 0.08, y1 - 0.08):
                t.beam((ax, yy, lz + 0.02), (ax, yy, zs + 0.165), 0.022, 0.022, 1)
    return t


def chair_variants(n_leather, n_metal):
    """{(kind, tilt_index, leather k, metal k): template with palette UVs}."""
    out = {}
    for kind in ("club", "banquet", "lounge", "bench"):
        for ti, tilt in enumerate((8.0, 13.0)):
            base = _chair_base(kind, tilt)
            # drop the padding's underside (faces pointing down): no gameplay or replay camera sees
            # under a seat, and it saves ~30 tris per chair (Lite triangle budget, VIS B8)
            keep = [i for i, (f, m) in enumerate(zip(base.F, base.M))
                    if not (m == 0 and newell([Vector(base.V[q]) for q in f]).normalized().z < -0.5)]
            base.F = [base.F[i] for i in keep]
            base.M = [base.M[i] for i in keep]
            base.UV = [base.UV[i] for i in keep]
            for kl in range(n_leather):
                for km in range(n_metal):
                    t = MB()
                    t.V = list(base.V)
                    t.F = list(base.F)
                    t.M = list(base.M)
                    t.UV = []
                    for f, m in zip(base.F, base.M):
                        if m == 0:
                            # top-facing cushion faces get the lighter (piping) row of the swatch
                            pts = [Vector(base.V[i]) for i in f]
                            top = newell(pts).normalized().z > 0.7
                            t.UV.append([_palette_uv(kl, n_leather, top)] * len(f))
                        else:
                            t.UV.append([_palette_uv(km, n_metal)] * len(f))
                    out[(kind, ti, kl, km)] = t
    return out


def _box_tpl(sx, sy, sz, m=0):
    t = MB()
    t.box((-sx / 2, -sy / 2, -sz / 2), (sx / 2, sy / 2, sz / 2), m)
    return t


def seat_records_for_row(d_seat, z, cutrow, sec, row=0):
    L = ring_total(d_seat)
    sa = sorted(s_of(i, f, d_seat) for i, f in AISLES)
    out = []
    for k in range(len(sa)):
        a = sa[k]
        b = sa[(k + 1) % len(sa)] + (L if k == len(sa) - 1 else 0.0)
        gap = b - a - AISLE_W
        n = int(gap // PITCH)
        if n <= 0:
            continue
        start = a + AISLE_W / 2 + (gap - n * PITCH) / 2 + PITCH / 2
        for q in range(n):
            s = (start + q * PITCH) % L
            i, f = at_s(s, d_seat)
            (x, y), _ = ring_pt(i, f, d_seat)
            if cutrow and in_tunnel(x, y, 0.3):
                continue
            fx, fy = face_dir(x, y)
            out.append((x, y, z, yaw_of(fx, fy), sec, row))
    return out


def build_aisles(mb, rows_fn, nrows, start_row, cutrows):
    for (i, f) in AISLES:
        rail = []
        rails = [rail]
        for r in range(start_row, nrows):
            d0, d1, h = rows_fn(r)
            rise = h - rows_fn(r - 1)[2]
            dm = (d0 + d1) / 2
            (px, py), n = ring_pt(i, f, dm)
            if r < cutrows and in_tunnel(px, py, 0.2):
                rail = []
                rails.append(rail)
                continue
            nv = Vector((n[0], n[1], 0.0))
            tv = Vector((-n[1], n[0], 0.0))

            def P(d, z):
                (x, y), _ = ring_pt(i, f, d)
                return Vector((x, y, z))

            c = (P(dm, 0) + P(d1, 0)) / 2
            c.z = h + rise / 4
            mb.obox(c, tv * (AISLE_W / 2), nv * ((d1 - dm) / 2), Vector((0, 0, rise / 4)), 0, skip=("-z", "+y"))
            for dd, zz in ((d0, h), (dm, h + rise / 2)):
                a = P(dd + 0.01, zz + 0.004)
                b = P(dd + 0.06, zz + 0.004)
                mb.poly([a - tv * 0.53, a + tv * 0.53, b + tv * 0.53, b - tv * 0.53], None, 1, (0, 0, 1))
            top = P(d0 + 0.12, h + 0.92)
            rail.append(top)
            if r % 3 == 0:
                mb.beam(P(d0 + 0.12, h), top, 0.04, 0.04, 2)
        for rl in rails:
            for a, b in zip(rl, rl[1:]):
                mb.beam(a, b, 0.045, 0.045, 2)


def prism(mb, prof, P3, l0, l1, m):
    """Extrude a (d, z) profile polygon between lateral offsets l0 < l1."""
    area = sum(prof[k][0] * prof[(k + 1) % len(prof)][1] - prof[(k + 1) % len(prof)][0] * prof[k][1]
               for k in range(len(prof)))
    sgn = 1.0 if area > 0 else -1.0
    A = [P3(d, l0, z) for d, z in prof]
    B = [P3(d, l1, z) for d, z in prof]
    lat = (P3(0, l1, 0) - P3(0, l0, 0)).normalized()
    mb.poly(A, None, m, -lat)
    mb.poly(B, None, m, lat)
    du = (P3(1, l0, 0) - P3(0, l0, 0)).normalized()
    for k in range(len(prof)):
        (da, za), (db, zb) = prof[k], prof[(k + 1) % len(prof)]
        ed, ez = db - da, zb - za
        want = du * (ez * sgn) + Vector((0, 0, -ed * sgn))
        k2 = (k + 1) % len(prof)
        mb.poly([A[k], A[k2], B[k2], B[k]], None, m, want)


NSECT = 16


def sector_of(x, y):
    """Sector 0..15 of a Blender (x, y) point: azimuth atan2(three z, x) = atan2(-y, x), measured
    from three +x toward three +z, in 22.5-degree slices (k = floor(az / 22.5 deg))."""
    a = math.atan2(-y, x) % (2.0 * math.pi)
    return min(int(a / (2.0 * math.pi / NSECT)), NSECT - 1)


def split_sectors(mb):
    """Split an MB into NSECT MBs by face-centroid azimuth (vertices re-indexed per part)."""
    parts = [MB() for _ in range(NSECT)]
    maps = [dict() for _ in range(NSECT)]
    for f, uv, m in zip(mb.F, mb.UV, mb.M):
        cx = sum(mb.V[i][0] for i in f) / len(f)
        cy = sum(mb.V[i][1] for i in f) / len(f)
        k = sector_of(cx, cy)
        P, mp = parts[k], maps[k]
        idx = []
        for i in f:
            j = mp.get(i)
            if j is None:
                j = len(P.V)
                P.V.append(mb.V[i])
                mp[i] = j
            idx.append(j)
        P.F.append(tuple(idx))
        P.UV.append(uv)
        P.M.append(m)
    return parts


def build_sectored(mb, name, mats, sharp=None):
    """Build `mb` as sector objects S<k>_<name> (Sightline Clear hides near sectors; frustum
    culling works per sector). Material names are unchanged."""
    obs = []
    for k, P in enumerate(split_sectors(mb)):
        if P.F:
            obs.append(P.build(f"S{k}_{name}", mats, sharp=sharp))
    return obs


def lattice(mb, p0, p1, w=1.0, hgt=1.2, step=1.7, m=0, chord=0.11, brace=0.05):
    """Box truss between p0 and p1 (4 chords + alternating diagonal bracing)."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    Lg = d.length
    t = d / Lg
    side = t.cross(Vector((0, 0, 1))).normalized()
    upv = Vector((0, 0, 1))
    cs4 = [side * (-w / 2) + upv * (-hgt / 2), side * (w / 2) + upv * (-hgt / 2),
           side * (w / 2) + upv * (hgt / 2), side * (-w / 2) + upv * (hgt / 2)]
    for c in cs4:
        mb.beam(p0 + c, p1 + c, chord, chord, m)
    n = max(int(Lg / step), 1)
    for k in range(n):
        a = p0 + t * (k * Lg / n)
        b = p0 + t * ((k + 1) * Lg / n)
        for q in range(4):
            ci, cj = cs4[q], cs4[(q + 1) % 4]
            if k % 2:
                mb.beam(a + ci, b + cj, brace, brace, m)
            else:
                mb.beam(a + cj, b + ci, brace, brace, m)
        if k % 2 == 0:
            for q in range(4):
                mb.beam(a + cs4[q], a + cs4[(q + 1) % 4], brace, brace, m)


def can_light(mb, p, tgt, r=0.24, house=0, lens=1):
    """Cylindrical stage can at p aimed at tgt: housing (mat `house`) + lens disc (mat `lens`)."""
    p, tgt = Vector(p), Vector(tgt)
    dv = (tgt - p).normalized()
    mb.tube([p - dv * 0.22, p + dv * 0.18], [r, r], 8, house, cap0=True)
    cen = p + dv * 0.185
    u = dv.orthogonal().normalized()
    w = dv.cross(u)
    ring = [cen + u * (r * 0.875 * math.cos(2 * math.pi * k / 8)) + w * (r * 0.875 * math.sin(2 * math.pi * k / 8))
            for k in range(8)]
    mb.poly(ring, None, lens, dv)


RIG_TZ = 22.9   # main truss height (bottom chords at RIG_TZ - 0.6)


def build_rig_groups(M):
    """Rig Signature: four original fixture layouts, each an empty `Rig_<Layout>` with one mesh
    child `Fixtures_<Layout>` (mats Truss housing/bars + Fixture lens). The client shows the one
    for layout = TEAMS index % 4 (0 Halo, 1 Rails, 2 Grid, 3 Crown)."""
    TZ = RIG_TZ
    groups = []

    def aim(x, y):
        return (x * 0.55, y * 0.55, 0.0)

    # Rails (the v2 layout): cans along both sideline trusses + the four cross trusses
    mb = MB()
    spots = [(x, y) for x in np.arange(-16, 16.1, 2.5) for y in (-9.0, 9.0)]
    spots += [(x, y) for x in (-22.0, -11.0, 11.0, 22.0) for y in np.arange(-13.5, 13.6, 3.0)]
    for (x, y) in spots:
        zf = TZ - 0.85 if abs(y) == 9.0 else TZ + 0.4
        can_light(mb, (x, y, zf), (x * 0.45, y * 0.45, 0.0))
    groups.append(("Rig_Rails", mb))
    # Halo: 20 cans on an elliptical ring truss (13 x 8.5 m) around the centre-hung board
    mb = MB()
    ring = [(13.0 * math.cos(2 * math.pi * k / 24), 8.5 * math.sin(2 * math.pi * k / 24)) for k in range(24)]
    zr = TZ - 1.1
    for k in range(24):
        a, b = ring[k], ring[(k + 1) % 24]
        lattice(mb, (a[0], a[1], zr), (b[0], b[1], zr), w=0.45, hgt=0.45, step=1.2, m=0, chord=0.07, brace=0.035)
    for k in range(20):
        a = 2 * math.pi * (k + 0.5) / 20
        x, y = 13.0 * math.cos(a), 8.5 * math.sin(a)
        can_light(mb, (x, y, zr - 0.55), aim(x, y), r=0.26)
    for k in range(0, 24, 4):
        x, y = ring[k]
        mb.beam((x, y, zr + 0.25), (x, y, 27.0), 0.03, 0.03, 0)
    groups.append(("Rig_Halo", mb))
    # Grid: 4 x 5 cans hung from four straight pipe bars
    mb = MB()
    zg = TZ - 0.55
    for y in (-6.0, -2.0, 2.0, 6.0):
        mb.beam((-10.2, y, zg), (10.2, y, zg), 0.16, 0.16, 0)
        for x in (-10.0, 0.0, 10.0):
            mb.beam((x, y, zg + 0.08), (x, y, 27.0), 0.03, 0.03, 0)
        for x in (-9.0, -4.5, 0.0, 4.5, 9.0):
            can_light(mb, (x, y, zg - 0.45), aim(x, y), r=0.28)
    groups.append(("Rig_Grid", mb))
    # Crown: an octagon of 8 light bars (4 m each), lens strip on the underside tilted inward
    mb = MB()
    zc = TZ - 0.7
    for k in range(8):
        a = 2 * math.pi * k / 8
        c = Vector((9.0 * math.cos(a), 9.0 * math.sin(a), zc))
        rad = Vector((math.cos(a), math.sin(a), 0.0))
        tan = Vector((-math.sin(a), math.cos(a), 0.0))
        nrm = (Vector((0, 0, -1)) * math.cos(math.radians(28)) - rad * math.sin(math.radians(28))).normalized()
        bit = tan.cross(nrm).normalized()
        mb.obox(c, tan * 2.0, bit * 0.20, nrm * -0.14, 0)
        lc = c + nrm * 0.142
        mb.poly([lc - tan * 1.92 - bit * 0.15, lc + tan * 1.92 - bit * 0.15, lc + tan * 1.92 + bit * 0.15,
                 lc - tan * 1.92 + bit * 0.15], None, 1, nrm)
        for sgn in (-1, 1):
            q = c + tan * (sgn * 1.6)
            mb.beam((q.x, q.y, zc + 0.14), (q.x, q.y, 27.0), 0.03, 0.03, 0)
    groups.append(("Rig_Crown", mb))
    out = []
    for name, mb in groups:
        ob = mb.build("Fixtures_" + name[4:], [M["Truss"], M["Fixture"]], sharp=40)
        g = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(g)
        ob.parent = g
        out.append(g)
    return out


def build_arena():
    reset_scene()
    rng = random.Random(4242)
    # ---------------------------------------------------------------- textures
    # baked ribbon (glb fallback / Blender previews): one canvas tile of led_cycle content per
    # RIBBON_TILES-th of the ring, RIBBON_REPEAT tiles across the image (u 0..1), same UV contract
    # as the runtime canvas
    _, rib_tile, rib_h = ribbon_dims()
    cyc = led_cycle(rib_tile / 4, rib_h, 1024 / rib_tile, 48 / rib_h, 0)
    rib = np.tile(cyc, (1, RIBBON_REPEAT, 1))
    rib_img = save_tex("RibbonBoardTex", rib, quality=90)
    wall = led_cycle(8.0, 0.8, 128, 160, 1)
    wall_img = save_tex("WallLEDTex", wall, quality=88)
    # scorer's table panel
    tcv = Canvas(2048, 152, 0, 8.4, 0, 0.62, bg=NAVY)
    tcv.paint(np.ones((152, 2048)), lerp3((0.06, 0.09, 0.22), (0.01, 0.015, 0.05),
                                          np.abs(tcv.gx / 8.4 - 0.5) * 2 * np.ones((152, 1))))
    tcv.rect(0, 0.04, 8.4, 0.065, ORANGE)
    tcv.rect(0, 0.555, 8.4, 0.58, ORANGE)
    tcv.text("HARDWOOD HEAT", 0.26, 4.2, 0.31, WHITE, italic=0.18, bold=0.02)
    for sgn in (-1, 1):
        for k in range(5):
            x = 4.2 + sgn * (2.35 + k * 0.32)
            dx = 0.09 * sgn
            cv_pts = [(x - dx * 1.1, 0.50), (x - dx * 0.1, 0.50), (x + dx * 1.1, 0.31), (x - dx * 0.1, 0.12),
                      (x - dx * 1.1, 0.12), (x + dx * 0.1, 0.31)]
            tcv.poly(cv_pts if sgn > 0 else cv_pts[::-1], ORANGE, 0.4 + 0.12 * k)
    table_img = save_tex("TableLEDTex", tcv.rgb, quality=90)
    # jumbotron screen
    logo = draw_logo(2048)
    jcv = Canvas(1024, 576, -1.7778, 1.7778, -1, 1, bg=BLACK)
    rr = np.sqrt((jcv.gx / 1.7778) ** 2 + jcv.gy ** 2)
    jcv.paint(np.ones((576, 1024)), lerp3((0.06, 0.10, 0.26), (0.0, 0.0, 0.02), np.clip(rr, 0, 1)))
    lp = resize(logo.rgba(), 330, 330)
    y0, x0 = 288 - 165 - 55, 512 - 165
    a = lp[..., 3:4]
    jcv.rgb[y0:y0 + 330, x0:x0 + 330] = jcv.rgb[y0:y0 + 330, x0:x0 + 330] * (1 - a) + lp[..., :3] * a
    jcv.text("HARDWOOD HEAT", 0.13, 0.0, -0.66, WHITE, italic=0.15, bold=0.02)
    jcv.rect(-1.2, -0.84, 1.2, -0.82, ORANGE)
    jumbo_img = save_tex("JumboScreenTex", jcv.rgb, quality=90)
    # suites glass tile (6 m x 2 m)
    scv = Canvas(512, 176, 0, 6, 0, 2, bg=(0.03, 0.04, 0.06))
    srng = np.random.default_rng(9)
    for k in range(4):
        xa, xb = k * 1.5 + 0.04, (k + 1) * 1.5 - 0.04
        if srng.random() < 0.75:
            tt = np.clip((scv.gy - 0.1) / 1.8, 0, 1) * np.ones((1, 512))
            cov = ((scv.gx >= xa) & (scv.gx <= xb) & (scv.gy > 0.12) & (scv.gy < 1.92)).astype(np.float32)
            scv.paint(cov, lerp3((0.16, 0.11, 0.07), (0.45, 0.34, 0.22), tt), 0.8)
            for q in range(int(srng.integers(0, 3))):
                px = xa + 0.25 + srng.random() * (xb - xa - 0.5)
                scv.disc(px, 1.18, 0.11, (0.05, 0.04, 0.04), 0.9)
                scv.rect(px - 0.19, 0.12, px + 0.19, 1.04, (0.05, 0.04, 0.04), 0.9)
        scv.rect(k * 1.5 - 0.03, 0, k * 1.5 + 0.03, 2, (0.015, 0.015, 0.02))
    scv.rect(0, 0, 6, 0.1, (0.015, 0.015, 0.02))
    scv.rect(0, 1.92, 6, 2, (0.015, 0.015, 0.02))
    suite_img = save_tex("SuiteGlassTex", scv.rgb, quality=85)
    # banners atlas: 8 banners of 1.44 x 5.76 m
    bw, bh = 1.44, 5.76
    bcv = Canvas(2048, 1024, 0, 8 * bw, 0, bh, bg=NAVY)
    years = ["1988", "1996", "2009", "2017"]
    nums = ["7", "21", "33", "44"]
    lsm = resize(logo.rgba(), 150, 150)
    for k in range(8):
        x0b, xc = k * bw, k * bw + bw / 2
        champ = k < 4
        c0, c1 = ((0.07, 0.10, 0.26), (0.02, 0.03, 0.09)) if champ else ((0.55, 0.06, 0.04), (0.20, 0.02, 0.02))
        cov = ((bcv.gx >= x0b) & (bcv.gx < x0b + bw)).astype(np.float32) * np.ones((1024, 1))
        bcv.paint(cov, lerp3(c1, c0, np.clip(bcv.gy / bh, 0, 1) * np.ones((1, 2048))))
        for (ax0, ay0, ax1, ay1) in ((x0b + 0.06, 0.0, x0b + 0.1, bh - 0.06), (x0b + bw - 0.1, 0.0, x0b + bw - 0.06, bh - 0.06),
                                     (x0b + 0.06, bh - 0.1, x0b + bw - 0.06, bh - 0.06)):
            bcv.rect(ax0, ay0, ax1, ay1, ORANGE)
        px0 = int(round((xc - 0.5) * bcv.kx))
        py0 = int(round((bh - 5.25) * bcv.ky))
        al = lsm[..., 3:4]
        bcv.rgb[py0:py0 + 150, px0:px0 + 150] = bcv.rgb[py0:py0 + 150, px0:px0 + 150] * (1 - al) + lsm[..., :3] * al
        if champ:
            bcv.text_fit("HARDWOOD", 0.15, xc, 4.25, 1.15, WHITE, bold=0.02)
            bcv.text_fit("HEAT", 0.22, xc, 3.95, 1.15, WHITE, bold=0.02, italic=0.15)
            bcv.rect(xc - 0.45, 3.70, xc + 0.45, 3.72, ORANGE)
            bcv.text_fit("LEAGUE", 0.12, xc, 3.42, 1.15, YELLOW, bold=0.02)
            bcv.text_fit("CHAMPIONS", 0.13, xc, 3.17, 1.2, YELLOW, bold=0.02)
            bcv.text_fit(years[k], 0.38, xc, 2.45, 1.2, WHITE, bold=0.02)
        else:
            bcv.text_fit(nums[k - 4], 0.95, xc, 3.25, 1.15, WHITE, bold=0.02)
            bcv.rect(xc - 0.45, 2.42, xc + 0.45, 2.44, YELLOW)
            bcv.text_fit("FOREVER", 0.12, xc, 2.18, 1.15, YELLOW, bold=0.02)
            bcv.text_fit("HEAT", 0.16, xc, 1.92, 1.15, WHITE, bold=0.02, italic=0.15)
    banner_img = save_tex("BannerTex", bcv.rgb, quality=88)

    # ---------------------------------------------------------------- materials
    M = {}
    M["Concrete"] = make_mat("Concrete", (0.17, 0.17, 0.18), 0.85)
    M["Wall"] = make_mat("Wall", (0.055, 0.055, 0.065), 0.6)
    M["WallLED"] = make_mat("WallLED", (1, 1, 1), 0.4, tex=wall_img, emit_tex=wall_img, emit_strength=1.6)
    M["StepEdge"] = make_mat("StepEdge", (0.62, 0.60, 0.52), 0.6)
    M["Steel"] = make_mat("Steel", (0.62, 0.63, 0.66), 0.32, metal=1.0)
    M["RailGlass"] = make_mat("RailGlass", (0.70, 0.80, 0.85), 0.05, alpha=0.16, double=True)
    M["Seat"] = make_mat("Seat", (0.10, 0.11, 0.15), 0.55)
    M["RibbonBoard"] = make_mat("RibbonBoard", (1, 1, 1), 0.35, tex=rib_img, emit_tex=rib_img, emit_strength=2.0)
    M["SuiteGlass"] = make_mat("SuiteGlass", (1, 1, 1), 0.08, tex=suite_img, emit_tex=suite_img, emit_strength=0.7)
    M["Ceiling"] = make_mat("Ceiling", (0.018, 0.018, 0.024), 0.9)
    M["Truss"] = make_mat("Truss", (0.16, 0.16, 0.18), 0.5, metal=0.6)
    M["Fixture"] = make_mat("Fixture", (1.0, 0.97, 0.9), 0.3, emit_color=(1.0, 0.96, 0.88), emit_strength=30.0)
    M["JumboFrame"] = make_mat("JumboFrame", (0.03, 0.03, 0.035), 0.45, metal=0.3)
    M["JumboScreen"] = make_mat("JumboScreen", (1, 1, 1), 0.25, tex=jumbo_img, emit_tex=jumbo_img, emit_strength=1.8)
    M["JumboTrim"] = make_mat("JumboTrim", (1.0, 0.5, 0.12), 0.3, emit_color=(1.0, 0.45, 0.08), emit_strength=3.0)
    M["Banner"] = make_mat("Banner", (1, 1, 1), 0.8, tex=banner_img, double=True)
    M["CourtChair"] = make_mat("CourtChair", (1, 1, 1), 0.42, tex=chair_palette(CHAIR_LEATHER, "CourtChairTex"))
    M["ChairFrame"] = make_mat("ChairFrame", (1, 1, 1), 0.30, metal=1.0,
                               tex=chair_palette(CHAIR_METAL, "ChairFrameTex", seams=False))
    M["BenchChair"] = make_mat("BenchChair", (0.16, 0.17, 0.20), 0.45)
    M["TableLED"] = make_mat("TableLED", (1, 1, 1), 0.3, tex=table_img, emit_tex=table_img, emit_strength=1.6)
    M["TableTop"] = make_mat("TableTop", (0.02, 0.02, 0.025), 0.12)
    M["TunnelDark"] = make_mat("TunnelDark", (0.005, 0.005, 0.006), 1.0)
    M["TunnelLight"] = make_mat("TunnelLight", (1.0, 0.9, 0.75), 0.3, emit_color=(1.0, 0.85, 0.65), emit_strength=3.0)
    M["ArenaFloor"] = make_mat("ArenaFloor", (0.05, 0.05, 0.055), 0.7)

    seats_rec = []   # (x, y, z_surface, yaw, sec)
    court_rec = []

    # ---------------------------------------------------------------- lower bowl
    low = MB()   # 0 Concrete, 1 Wall, 2 WallLED
    WD = -0.2
    ring_strip(low, SAMP_F, WD, 0.0, WD, 0.15, 1, "in", cut=tcut)
    ring_strip(low, SAMP_F, WD, 0.15, WD, 0.95, 2, "in", uvf=tile_uv(32.0), cut=tcut)
    ring_strip(low, SAMP_F, WD, 0.95, WD, 1.1, 1, "in", cut=tcut)
    ring_strip(low, SAMP_F, WD, 1.1, 0.0, 1.1, 1, "up", cut=tcut)
    for i in range(LOW_N):
        d0, d1, h = low_row(i)
        S = SAMP_F if i <= TUN_ROWS else SAMP
        cut = tcut if i < TUN_ROWS else None
        ring_strip(low, S, d0, h, d1, h, 0, "up", cut=cut)
        if i > 0:
            ring_strip(low, S, d0, low_row(i - 1)[2], d0, h, 0, "in", cut=cut)
        seats_rec += seat_records_for_row(d0 + 0.50, h + 0.45, i < TUN_ROWS, "lower", i)
    build_sectored(low, "LowerBowl", [M["Concrete"], M["Wall"], M["WallLED"]], sharp=30)

    # ---------------------------------------------------------------- suites level + soffit
    dS, hL = low_row(LOW_N - 1)[1], low_row(LOW_N - 1)[2]
    su = MB()   # 0 SuiteGlass, 1 Wall
    ring_strip(su, SAMP, dS, hL, dS, hL + 0.25, 1, "in")
    ring_strip(su, SAMP, dS, hL + 0.25, dS, 10.15, 0, "in", uvf=tile_uv(6.0))
    ring_strip(su, SAMP, dS, 10.15, dS, 10.4, 1, "in")
    ring_strip(su, SAMP, FASCIA_D, 10.4, dS, 10.4, 1, "down")
    build_sectored(su, "Suites", [M["SuiteGlass"], M["Wall"]], sharp=30)

    # ---------------------------------------------------------------- upper bowl + fascia
    up = MB()   # 0 Concrete, 1 Wall
    ring_strip(up, SAMP, FASCIA_D, 10.4, FASCIA_D, 10.65, 1, "in")
    ring_strip(up, SAMP, FASCIA_D, 11.65, FASCIA_D, 12.0, 1, "in")
    ring_strip(up, SAMP, FASCIA_D, 12.0, up_row(0)[0], 12.0, 1, "up")
    for j in range(UP_N):
        d0, d1, h = up_row(j)
        ring_strip(up, SAMP, d0, h, d1, h, 0, "up")
        if j > 0:
            ring_strip(up, SAMP, d0, up_row(j - 1)[2], d0, h, 0, "in")
        seats_rec += seat_records_for_row(d0 + 0.47, h + 0.45, False, "upper", j)
    dB, hB = up_row(UP_N - 1)[1], up_row(UP_N - 1)[2]
    ring_strip(up, SAMP, dB, hB, dB, 27.0, 1, "in")
    build_sectored(up, "UpperBowl", [M["Concrete"], M["Wall"]], sharp=30)

    # LED ribbon cabinet: the face leans 4-5 deg toward the floor (top 8 cm further out), with dark
    # bezel lips above and below that close it against the fascia wall
    rb = MB()   # 0 RibbonBoard (LED face), 1 JumboFrame (cabinet bezel)
    _, _, rib_h = ribbon_dims()
    zb, zt = RIBBON_Z0, RIBBON_Z0 + rib_h
    dF0, dF1 = FASCIA_D - 0.10, FASCIA_D - 0.02
    ring_strip(rb, SAMP, dF0, zb, dF1, zt, 0, "in", uvf=ribbon_uv)
    ring_strip(rb, SAMP, dF0 - 0.04, zb - 0.06, dF0 - 0.04, zb, 1, "in")
    ring_strip(rb, SAMP, dF0 - 0.04, zb, dF0, zb, 1, "up")
    ring_strip(rb, SAMP, dF0 - 0.04, zb - 0.06, FASCIA_D, zb - 0.06, 1, "down")
    ring_strip(rb, SAMP, dF1 - 0.04, zt, dF1 - 0.04, zt + 0.06, 1, "in")
    ring_strip(rb, SAMP, dF1 - 0.04, zt, dF1, zt, 1, "down")
    ring_strip(rb, SAMP, dF1 - 0.04, zt + 0.06, FASCIA_D, zt + 0.06, 1, "up")
    log(f"ribbon: face {zb:.2f}-{zt:.2f} m, {RIBBON_TILES} canvas tiles of {ribbon_dims()[1]:.2f} m")
    build_sectored(rb, "RibbonBoard", [M["RibbonBoard"], M["JumboFrame"]], sharp=30)

    # ---------------------------------------------------------------- railings
    rl = MB()   # 0 RailGlass, 1 Steel
    ring_strip(rl, SAMP_F, -0.1, 1.1, -0.1, 1.85, 0, "in", cut=tcut)
    ring_strip(rl, SAMP_F, -0.13, 1.85, -0.07, 1.85, 1, "up", cut=tcut)
    ring_strip(rl, SAMP_F, -0.13, 1.81, -0.13, 1.85, 1, "in", cut=tcut)
    ring_strip(rl, SAMP, FASCIA_D + 0.1, 12.0, FASCIA_D + 0.1, 12.85, 0, "in")
    ring_strip(rl, SAMP, FASCIA_D + 0.07, 12.85, FASCIA_D + 0.13, 12.85, 1, "up")
    ring_strip(rl, SAMP, FASCIA_D + 0.07, 12.81, FASCIA_D + 0.07, 12.85, 1, "in")

    # ---------------------------------------------------------------- seats
    st = seat_tpl()
    sm = MB()
    for (x, y, z, yaw, sec, row) in seats_rec:
        sm.stamp(st, Matrix.Translation((x, y, z)) @ Matrix.Rotation(yaw, 4, "Z"))
    build_sectored(sm, "Seats", [M["Seat"]], sharp=None)

    # ---------------------------------------------------------------- aisles
    ai = MB()   # 0 Concrete, 1 StepEdge, 2 Steel
    build_aisles(ai, low_row, LOW_N, 1, TUN_ROWS)
    build_aisles(ai, up_row, UP_N, 1, 0)
    build_sectored(ai, "Aisles", [M["Concrete"], M["StepEdge"], M["Steel"]], sharp=30)

    # ---------------------------------------------------------------- corner tunnels
    tu = MB()   # 0 Wall, 1 TunnelDark, 2 TunnelLight
    d_t = low_row(TUN_ROWS)[0]
    h_in = low_row(TUN_ROWS - 1)[2]
    depth = 3.0
    for (cx, cy), ang in CORNERS:
        u = Vector((math.cos(math.radians(ang)), math.sin(math.radians(ang)), 0))
        v = Vector((-u.y, u.x, 0))
        C = Vector((cx, cy, 0))

        def P3(d, l, z, u=u, v=v, C=C):
            return C + u * (R0 + d) + v * l + Vector((0, 0, z))

        prof = [(WD, 0.0), (d_t + depth, 0.0), (d_t + depth, h_in), (d_t, h_in)]
        for i in range(TUN_ROWS - 1, -1, -1):
            d0, d1, h = low_row(i)
            prof += [(d1, h + 0.12), (d0, h + 0.12)]
        prof.append((WD, low_row(0)[2] + 0.12))
        clean = []
        for p in prof:
            if not clean or (abs(p[0] - clean[-1][0]) > 1e-6 or abs(p[1] - clean[-1][1]) > 1e-6):
                clean.append(p)
        prism(tu, clean, P3, TUN_HW - 0.05, TUN_HW + 0.30, 0)
        prism(tu, clean, P3, -TUN_HW - 0.30, -TUN_HW + 0.05, 0)
        hw = TUN_HW - 0.05
        tu.poly([P3(d_t, -hw, h_in), P3(d_t, hw, h_in), P3(d_t + depth, hw, h_in), P3(d_t + depth, -hw, h_in)], None, 0, (0, 0, -1))
        tu.poly([P3(d_t + depth, -hw, 0), P3(d_t + depth, hw, 0), P3(d_t + depth, hw, h_in), P3(d_t + depth, -hw, h_in)], None, 1, -u)
        tu.poly([P3(d_t - 0.012, -hw, h_in - 0.14), P3(d_t - 0.012, hw, h_in - 0.14), P3(d_t - 0.012, hw, h_in - 0.02),
                 P3(d_t - 0.012, -hw, h_in - 0.02)], None, 2, -u)
        for sgn in (-1, 1):
            l = sgn * (TUN_HW + 0.12)
            z0, z1 = low_row(0)[2] + 0.12, h_in + 0.12
            rl.poly([P3(WD, l, z0), P3(d_t, l, z1), P3(d_t, l, z1 + 0.85), P3(WD, l, z0 + 0.85)], None, 0, v * (-sgn))
            rl.beam(P3(WD, l, z0 + 0.87), P3(d_t, l, z1 + 0.87), 0.05, 0.05, 1)
    tu.build("Tunnels", [M["Wall"], M["TunnelDark"], M["TunnelLight"]], sharp=30)
    build_sectored(rl, "Railings", [M["RailGlass"], M["Steel"]], sharp=30)

    # ---------------------------------------------------------------- courtside seating, benches, table
    nL, nM = len(CHAIR_LEATHER), len(CHAIR_METAL)
    chairs = chair_variants(nL, nM)
    cs = MB()   # 0 CourtChair, 1 ChairFrame, 2 BenchChair, 3 Wall
    crng = random.Random(7310)          # chair styling only (spots do not depend on it)
    leather_pick = [k for k, w in enumerate(CHAIR_LEATHER_W) for _ in range(w)]
    run = {"kind": None, "left": 0, "kl": 0, "km": 0}

    crew_rec = []   # (x, y, z_pivot, yaw, sec, row, side)

    def chair(x, y, z, fx, fy, bench=False, spot=True, row=0, kind=None):
        """Stamp a chair whose seat point is (x, y, z + CHAIR_SEAT_Z), facing (fx, fy). Courtside
        chairs come in short runs of one style and colour (owners buy blocks of seats), with a
        little placement noise so the rows do not read as a printed pattern."""
        yaw = yaw_of(fx, fy)
        if bench:
            k = ("bench", crng.randrange(2), 0, 2)
        else:
            if run["left"] <= 0:
                run["kind"] = crng.choice(("club", "club", "banquet"))
                run["kl"] = crng.choice(leather_pick)
                run["km"] = crng.choice((0, 0, 1, 1, 2, 3))
                run["left"] = crng.randint(3, 8)
            run["left"] -= 1
            k = (kind or run["kind"], crng.randrange(2), run["kl"], run["km"])
        jy = math.radians(crng.uniform(-2.5, 2.5))
        jx, jyy = crng.uniform(-0.015, 0.015), crng.uniform(-0.012, 0.012)
        Mc = Matrix.Translation((x + jx, y + jyy, z)) @ Matrix.Rotation(yaw + jy, 4, "Z")
        cs.stamp(chairs[k], Mc, {0: 2} if bench else None)
        if spot:
            court_rec.append((x, y, z + CHAIR_SEAT_Z, yaw, "court", row))
        return yaw

    xs_side = [-13.0 + k * 0.62 for k in range(43)]
    for r_, (y, z) in enumerate(((-8.95, 0.0), (-9.75, 0.2), (-10.55, 0.4))):
        if z > 0:
            cs.box((-13.6, y - 0.4, 0), (13.6, -11.6 if r_ == 2 else y + 0.4, z), 3, skip=("-z",))
        run["left"] = 0
        for x in xs_side:
            chair(x, y, z, 0, 1, row=r_, kind="lounge" if (r_ == 0 and abs(x) < 4.2) else None)
    for s in (1, -1):
        for r_, (xr, z) in enumerate(((16.95, 0.0), (17.75, 0.2))):
            if z > 0:
                cs.box((min(s * (xr - 0.4), s * 18.6), -7.0, 0), (max(s * (xr - 0.4), s * 18.6), 7.0, z), 3, skip=("-z",))
            for k in range(22):
                y = -6.51 + k * 0.62
                if abs(y) < 1.0:
                    continue
                chair(s * xr, y, z, -s, 0, row=r_)
    # far side: team benches (two rows each side), table crew, a row of fans behind
    for s in (1, -1):
        cs.box((min(s * 4.9, s * 12.9), 10.0, 0), (max(s * 4.9, s * 12.9), 10.75, 0.2), 3, skip=("-z",))
        for k in range(13):
            x = s * (5.25 + k * 0.6)
            yaw = chair(x, 9.55, 0.0, 0, -1, bench=True, spot=False)
            crew_rec.append((x, 9.55, 0.485, yaw, "bench", 0, 0 if x < 0 else 1))
            chair(x, 10.35, 0.2, 0, -1, bench=True, spot=False)
        # head coach standing in the coaching box, facing the play
        fx, fy = -s * 0.25, -1.0
        crew_rec.append((s * 8.5, 8.2, 0.45, yaw_of(fx / math.hypot(fx, fy), fy / math.hypot(fx, fy)), "coach", 0,
                         0 if s < 0 else 1))
        # photographers kneeling along each baseline, both sides of the stanchion
        for k, y in enumerate((-4.0, -2.8, -1.6, 1.6, 2.8, 4.0)):
            x = s * (14.9 + 0.5 * ((k * 7) % 3) / 2.0)
            fx, fy = -x, -y          # face the centre of the court
            L = math.hypot(fx, fy)
            crew_rec.append((x, y, 0.45, yaw_of(fx / L, fy / L), "photo", 0, None))
    cs.box((-13.6, 10.75, 0), (13.6, 11.7, 0.4), 3, skip=("-z",))
    for x in xs_side:
        chair(x, 11.15, 0.4, 0, -1, row=1)
    # scorer's table crew (officials, stats, PA) behind the table
    for k in range(6):
        x = -3.0 + k * 1.2
        yaw = chair(x, 10.05, 0.0, 0, -1, spot=False)
        crew_rec.append((x, 10.05, 0.485, yaw, "table", 0, None))
    build_sectored(cs, "CourtsideSeats", [M["CourtChair"], M["ChairFrame"], M["BenchChair"], M["Wall"]], sharp=50)

    tb = MB()   # 0 TableLED, 1 TableTop, 2 Wall
    tb.box((-4.25, 8.88, 0.0), (4.25, 9.65, 0.76), 2, skip=("-z",))
    tb.box((-4.32, 8.84, 0.76), (4.32, 9.70, 0.80), 1, skip=("-z",))
    yF = 8.874
    P = [(-4.2, yF, 0.08), (4.2, yF, 0.08), (4.2, yF, 0.72), (-4.2, yF, 0.72)]
    tb.poly(P, [((p[0] + 4.2) / 8.4, (p[2] - 0.08) / 0.64) for p in P], 0, (0, -1, 0))
    for k in range(6):
        x = -3.4 + k * 1.36
        tb.obox((x, 9.35, 0.98), (0.26, 0, 0), (0, 0.025, 0.0), (0, 0.03, 0.17), 2)
    tb.build("ScorersTable", [M["TableLED"], M["TableTop"], M["Wall"]], sharp=30)

    # ---------------------------------------------------------------- jumbotron
    jb = MB()   # 0 JumboFrame, 1 JumboScreen, 2 JumboTrim
    Z0, Z1 = 13.0, 19.9
    jb.box((-4.6, -2.9, 13.3), (4.6, 2.9, 19.4), 0, skip=("-z", "+z"))
    jb.box((-4.75, -3.05, Z0), (4.75, 3.05, 13.45), 2, skip=("+z",))
    jb.box((-4.85, -3.15, 19.4), (4.85, 3.15, Z1), 2)
    jb.box((-3.0, -1.8, Z1), (3.0, 1.8, 20.6), 0, skip=("-z",))
    jb.poly([(-4.6, -2.9, 13.45), (4.6, -2.9, 13.45), (4.6, 2.9, 13.45), (-4.6, 2.9, 13.45)], None, 0, (0, 0, -1))
    zs0, zs1 = 13.8, 18.8
    for yy, sgn in ((-2.92, -1), (2.92, 1)):
        P = [(-4.45, yy, zs0), (4.45, yy, zs0), (4.45, yy, zs1), (-4.45, yy, zs1)]
        uv = [(((p[0] + 4.45) / 8.9) if sgn < 0 else ((4.45 - p[0]) / 8.9), (p[2] - zs0) / (zs1 - zs0)) for p in P]
        jb.poly(P, uv, 1, (0, sgn, 0))
    for xx, sgn in ((-4.62, -1), (4.62, 1)):
        P = [(xx, -2.75, zs0), (xx, 2.75, zs0), (xx, 2.75, zs1), (xx, -2.75, zs1)]
        uv = [(((p[1] + 2.75) / 5.5) if sgn > 0 else ((2.75 - p[1]) / 5.5), (p[2] - zs0) / (zs1 - zs0)) for p in P]
        jb.poly(P, uv, 1, (sgn, 0, 0))
    jb.build("Jumbotron", [M["JumboFrame"], M["JumboScreen"], M["JumboTrim"]], sharp=30)

    # ---------------------------------------------------------------- truss, fixtures, ceiling, banners
    tr = MB()   # 0 Truss, 1 Steel

    TZ = RIG_TZ
    for y in (-9.0, -4.2, 4.2, 9.0):
        lattice(tr, (-34, y, TZ), (34, y, TZ), step=2.4)
        for x in (-34, 34):
            tr.beam((x, y, TZ + 0.6), (x, y, 27.0), 0.04, 0.04, 1)
    for x in (-22.0, -11.0, 0.0, 11.0, 22.0):
        lattice(tr, (x, -28, TZ + 1.25), (x, 28, TZ + 1.25), step=2.4)
        for y in (-28, 28):
            tr.beam((x, y, TZ + 1.85), (x, y, 27.0), 0.04, 0.04, 1)
    for x in range(-40, 41, 10):
        tr.beam((x, -44, 26.3), (x, 44, 26.3), 0.6, 1.0, 0)
    for x, y in ((-2.8, -1.6), (2.8, -1.6), (2.8, 1.6), (-2.8, 1.6)):
        tr.beam((x, y, 20.6), (x * 1.1, 4.2 if y > 0 else -4.2, TZ - 0.6), 0.035, 0.035, 1)
    for x in (-6.5, 6.5):
        tr.box((x - 0.6, -0.6, TZ - 1.9), (x + 0.6, 0.6, TZ - 0.6), 0)
        tr.beam((x, 0, TZ - 0.6), (x, -4.2, TZ - 0.6), 0.05, 0.05, 1)
    tr.build("Truss", [M["Truss"], M["Steel"]], sharp=30)

    build_rig_groups(M)

    ce = MB()
    ce.poly([(-52, -46, 27), (52, -46, 27), (52, 46, 27), (-52, 46, 27)], None, 0, (0, 0, -1))
    ce.build("Ceiling", [M["Ceiling"]])

    af = MB()
    af.poly([(-52, -46, -0.01), (52, -46, -0.01), (52, 46, -0.01), (-52, 46, -0.01)], None, 0, (0, 0, 1))
    af.build("ArenaFloor", [M["ArenaFloor"]])

    bn = MB()   # 0 Banner, 1 Steel
    for end in (1, -1):
        for q, yb in enumerate((-5.4, -1.8, 1.8, 5.4)):
            k = q if end > 0 else 4 + q
            xb = end * 40.0
            ys = yb * -end
            top, side_z, tip = 26.3, 21.2, 20.6
            ua, ub = k / 8, (k + 1) / 8
            pts = [(xb, ys - end * 0.72, top), (xb, ys + end * 0.72, top), (xb, ys + end * 0.72, side_z),
                   (xb, ys, tip), (xb, ys - end * 0.72, side_z)]
            uvs = [(ua, 1.0), (ub, 1.0), (ub, (side_z - tip) / (top - tip)), ((ua + ub) / 2, 0.0),
                   (ua, (side_z - tip) / (top - tip))]
            bn.poly(pts, uvs, 0, (-end, 0, 0))
            bn.beam((xb, ys - 0.85, top + 0.05), (xb, ys + 0.85, top + 0.05), 0.05, 0.05, 1, ends=True)
            bn.beam((xb, ys, top + 0.05), (xb, ys, 27.0), 0.02, 0.02, 1)
    bn.build("Banners", [M["Banner"], M["Steel"]], sharp=30)

    # ---------------------------------------------------------------- crowd spots (v3)
    write_crowd_spots(seats_rec, court_rec, crew_rec, rng)
    export_glb("arena.glb")
    quantize_glb(os.path.join(OUT, "arena.glb"))


def write_crowd_spots(seats_rec, court_rec, crew_rec, rng):
    """crowd_spots.json v3. Three-space fields: x, y (seat surface; for standing/kneeling crew the
    floor + 0.45 m, i.e. the same pivot a seated fan's seat has above his row), z, ry (three
    rotation.y so a model facing +z faces the play). Extra fields:
      sec    lower | upper | court | bench | photo | coach | table
      row    row index inside its section (0 = nearest the court)
      tier   A (court, lower rows 0-2, all crew) | B
      pri    thinning priority, 1 = kept longest (court/crew 1.0, lower 0.95 -> 0.6,
             upper 0.5 -> 0.1; the upper bowl on the camera's usual (+z) side lowest)
      sector 0..15, see sector_of()
      side   0 home / 1 away for bench and coach, null otherwise
    Fill: every lower-bowl and courtside seat, 92 % of the upper seats (random skips)."""
    srng = random.Random(9131)
    out = []

    def rec(x, y, z, yaw, sec, row, tier, pri, side=None):
        out.append({"x": round(x, 2), "y": round(z, 2), "z": round(-y, 2), "ry": round(yaw, 3), "sec": sec,
                    "row": int(row), "tier": tier, "pri": round(float(min(1.0, max(0.0, pri))), 3),
                    "sector": sector_of(x, y), "side": side})

    for (x, y, z, yaw, sec, row) in court_rec:
        rec(x, y, z, yaw, "court", row, "A", 1.0)
    for (x, y, z, yaw, sec, row) in seats_rec:
        if sec == "lower":
            pri = 0.95 - 0.35 * row / (LOW_N - 1) + srng.uniform(-0.02, 0.02)
            rec(x, y, z, yaw, "lower", row, "A" if row <= 2 else "B", pri)
        else:
            if srng.random() >= 0.92:
                continue
            pri = 0.5 - 0.4 * row / (UP_N - 1) + srng.uniform(-0.03, 0.03)
            if y < 0:          # three +z: behind / above the usual gameplay camera
                pri *= 0.5
            rec(x, y, z, yaw, "upper", row, "B", pri)
    for (x, y, z, yaw, sec, row, side) in crew_rec:
        rec(x, y, z, yaw, sec, row, "A", 1.0, side)
    with open(os.path.join(OUT, "crowd_spots.json"), "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    cnt = {}
    for o in out:
        cnt[o["sec"]] = cnt.get(o["sec"], 0) + 1
    log(f"crowd spots v3: {len(out)} {cnt} ({os.path.getsize(os.path.join(OUT, 'crowd_spots.json')) / 1e6:.2f} MB)")


# =============================================================================== CROWD
FAN_POSES = {
    # w: width scale, b: belly depth scale, sh: shoulder centre, el/ha: elbow & hand (x for the left arm)
    0: dict(w=1.0, b=1.0, waist=(0, 0.03, 0.30), chest=(0, 0.04, 0.48), sh=(0, 0.05, 0.63),
            el=(0.25, 0.0, 0.36), ha=(0.14, -0.28, 0.21), knee=0.12, cap=False),
    1: dict(w=0.92, b=0.95, waist=(0, 0.04, 0.31), chest=(0, 0.06, 0.50), sh=(0, 0.07, 0.66),
            el=(0.33, 0.04, 0.88), ha=(0.30, -0.03, 1.14), knee=0.13, cap=False),
    2: dict(w=1.16, b=1.30, waist=(0, -0.02, 0.29), chest=(0, -0.08, 0.45), sh=(0, -0.13, 0.58),
            el=(0.17, -0.36, 0.24), ha=(0.035, -0.47, 0.42), knee=0.15, cap=True),
}


def build_fan(var, mats):
    P = FAN_POSES[var]
    mb = MB()   # 0 Shirt, 1 Skin, 2 Pants
    V = lambda x, y, z: Vector((x, y, z))
    w, b = P["w"], P["b"]
    for sx in (-1, 1):
        hip = V(sx * 0.10 * w, 0.03, 0.10)
        knee = V(sx * P["knee"], -0.44, 0.13)
        ankle = V(sx * (P["knee"] + 0.01), -0.50, -0.37)
        mb.tube([hip, knee], [0.088 * w, 0.062], 6, 2)
        mb.tube([knee, ankle], [0.058, 0.045], 6, 2)
        mb.obox((ankle.x, -0.56, -0.41), (0.05, 0, 0), (0, 0.13, 0), (0, 0, 0.04), 2, skip=("-z",))
    pel = V(0, 0.03, 0.08)
    waist, chest, sh = V(*P["waist"]), V(*P["chest"]), V(*P["sh"])
    mb.tube([pel, waist, chest, sh], [(0.17 * w, 0.12 * b), (0.15 * w, 0.115 * b), (0.18 * w, 0.12 * b), (0.16 * w, 0.09)],
            8, 0, cap0=True, cap1=True, ref=(1, 0, 0))
    head = sh + V(0, -0.03 if var != 2 else -0.07, 0.23)
    mb.tube([sh + V(0, 0, -0.02), head + V(0, 0, -0.08)], [0.05, 0.048], 6, 1)
    mb.sphere(head, (0.088, 0.102, 0.118), 8, 6, 1)
    if P["cap"]:
        mb.sphere(head + V(0, 0.004, 0.022), (0.096, 0.108, 0.108), 8, 3, 0, lat0=0.0)
        mb.obox(head + V(0, -0.115, 0.045), (0.07, 0, 0), (0, 0.05, 0), (0, 0, 0.008), 0)
    for sx in (-1, 1):
        S = sh + V(sx * 0.17 * w, 0, -0.03)
        E = V(sx * P["el"][0], P["el"][1], P["el"][2])
        Hd = V(sx * P["ha"][0], P["ha"][1], P["ha"][2])
        mid = S + (E - S) * 0.45
        mb.tube([S, mid], [0.058 * w, 0.054 * w], 6, 0)
        mb.tube([S + (E - S) * 0.40, E], [0.046, 0.040], 6, 1)
        mb.tube([E, Hd], [0.040, 0.031], 6, 1)
        dh = (Hd - E).normalized()
        mb.tube([Hd, Hd + dh * 0.085], [0.034, 0.028], 6, 1, cap1=True)
    ob = mb.build(f"Fan_{var}", mats, sharp=None)
    return ob


def build_crowd():
    reset_scene()
    mats = [make_mat("Shirt", (0.70, 0.12, 0.10), 0.85), make_mat("Skin", (0.62, 0.43, 0.31), 0.6),
            make_mat("Pants", (0.12, 0.14, 0.20), 0.8)]
    for v in range(3):
        ob = build_fan(v, mats)
        log(f"Fan_{v}: {tris_of(ob)} tris")
    export_glb("crowd.glb")


# =============================================================================== CROWD ATLAS
# Living Bowl impostors (VIS 3.6.1). Real people built from the frozen player rig (imported
# read-only): body variety by pose-bone scale, casual clothing as SDF shells skinned from the body,
# 20 identities x 15 poses x 3 view yaws, rendered with Eevee into strips and packed into atlases.
#
# Cell geometry (also written to crowd_atlas.json, the runtime should read it from there):
#   "metres" [1.2, 2.4]: a cell covers 1.2 m x 2.4 m; "pivot" [0.5, 0.21]: the seat point sits at
#   21 % of the cell height (0.504 m), so a seated fan's feet on the row floor (0.45-0.49 m below
#   the seat) and the raised hands of a standing fan both fit.
#   Standing/kneeling poses stand on a floor STAND_DROP = 0.45 m below the pivot (the row tread in
#   front of the seat; crowd_spots.json gives standing crew a pivot 0.45 m above their floor).
# Views: view k is rendered with the camera yawed +ATLAS_VIEWS[k] degrees from the fan's facing
#   toward the fan's LEFT (three +x of a fan facing +z at ry = 0; Blender +x of a fan facing -y).
#   A camera on the fan's right uses the same cell mirrored in u.
# Lighting baked into the luma: soft overhead key from the front (the court side, which is where
# the arena rig is relative to every fan), two rims from above-behind, dim fill; it rotates with
# the fan, so every view sees the same light the fan sees in the bowl.
ATLAS_FRAMES = ["sit_idle_a", "sit_idle_b", "sit_clap_open", "sit_clap_shut", "sit_lean", "sit_slump", "rise",
                "stand_idle", "stand_clap_open", "stand_clap_shut", "stand_arms_up", "stand_jump", "stand_point",
                "wave_a", "wave_b", "sit_cross"]
ATLAS_VIEWS = [0, 35, 70]
ATLAS_PITCH = 8.0
CELL_M = (1.2, 2.4)
CELL_PIVOT = (0.5, 0.21)
CELL_HI = (96, 192)
ATLAS_COLS = 42
ATLAS_SIZE = 4096
ATLAS_SS = 2                       # render cell = 2 x hi cell
NEAR_IDS = [0, 1, 2, 3, 4, 5, 6, 7, 12, 14, 16, 17]
# near page (courtside / first rows, 160 x 320 cells): 7 seated poses (idle a/b, clap pair, lean,
# slump, legs-and-arms crossed) + the 4 standing reactions
NEAR_FRAMES = [0, 1, 2, 3, 4, 5, 15, 7, 8, 10, 13]
NEAR_VIEWS = [0, 1]
NEAR_CELL = (160, 320)
NEAR_COLS = 25
NEAR_SIZE = (4000, 3520)
STAND_DROP = 0.45
WEBP_Q = 92

# identities: body / top / legs / hair (+ hat, beard, prop, crew role)
FAN_IDS = [
    dict(key="m_avg_tee", body="man", top="tee", legs="jeans", hair="short"),
    dict(key="m_heavy_hoodie_cap", body="heavy", top="hoodie", legs="jeans", hair="short", hat="cap"),
    dict(key="m_slim_jersey_fade", body="slim", top="jersey", legs="jeans", hair="fade"),
    dict(key="m_tall_tee_long", body="tall", top="tee", legs="jeans", hair="long_m"),
    dict(key="w_avg_tee_ponytail", body="woman", top="tee_f", legs="jeans", hair="ponytail"),
    dict(key="w_slim_jersey_long", body="woman_slim", top="jersey", legs="jeans", hair="long"),
    dict(key="w_avg_hoodie_bun", body="woman", top="hoodie", legs="jeans", hair="bun"),
    dict(key="w_curly_tee", body="woman", top="tee_f", legs="jeans", hair="curly"),
    dict(key="teen_jersey", body="teen", top="jersey", legs="shorts", hair="fade"),
    dict(key="child_tee_cap", body="child", top="tee", legs="shorts", hair="short", hat="cap"),
    dict(key="elder_m_polo_bald", body="elder", top="polo", legs="slacks", hair="fringe"),
    dict(key="elder_w_cardigan", body="elder_w", top="cardigan", legs="slacks", hair="bob"),
    dict(key="m_beard_jersey", body="man", top="jersey", legs="jeans", hair="short", beard=True),
    dict(key="m_bald_polo", body="heavy", top="polo", legs="jeans", hair="none"),
    dict(key="w_braids_tee", body="woman", top="tee_f", legs="jeans", hair="braids"),
    dict(key="m_locs_hoodie", body="man", top="hoodie", legs="jeans", hair="locs"),
    dict(key="crew_photographer", body="man", top="longsleeve", legs="slacks", hair="short", hat="cap",
         gear="camera", crew="photo"),
    dict(key="crew_bench", body="player", top="warmup", legs="shorts", hair="fade", crew="bench"),
    dict(key="crew_coach", body="man", top="blazer", legs="slacks", hair="short", crew="coach"),
    dict(key="crew_table", body="man", top="polo", legs="slacks", hair="fade", gear="headset", crew="table"),
]

# body variants: object scale (2.00 m rig -> person height) + pose-bone scales (bone-local x, y, z;
# y runs along the bone, z points to the front). Bones do not inherit scale (set on the armature).
_THICK = lambda k: (k, 1.0, k)
BODIES = {
    "man": dict(s=0.885, bones={}),
    "heavy": dict(s=0.88, bones={"pelvis": (1.20, 1.0, 1.22), "spine_01": (1.22, 1.0, 1.32), "spine_02": (1.20, 1.0, 1.25),
                                 "spine_03": (1.10, 1.0, 1.10), "neck": _THICK(1.15), "upperarm_l": _THICK(1.12),
                                 "upperarm_r": _THICK(1.12), "thigh_l": _THICK(1.12), "thigh_r": _THICK(1.12)}),
    "slim": dict(s=0.89, bones={b: _THICK(0.92) for b in ("pelvis", "spine_01", "spine_02", "spine_03",
                                                           "upperarm_l", "upperarm_r", "thigh_l", "thigh_r",
                                                           "lowerarm_l", "lowerarm_r", "calf_l", "calf_r")}),
    "tall": dict(s=0.945, bones={}),
    "woman": dict(s=0.83, bones={"clavicle_l": (1.0, 0.80, 1.0), "clavicle_r": (1.0, 0.80, 1.0), "pelvis": (1.10, 1.0, 1.04),
                                 "spine_02": (0.94, 1.0, 0.96), "spine_03": (0.92, 1.0, 0.98), "neck": _THICK(0.86),
                                 "upperarm_l": _THICK(0.86), "upperarm_r": _THICK(0.86), "lowerarm_l": _THICK(0.86),
                                 "lowerarm_r": _THICK(0.86), "thigh_l": _THICK(1.02), "thigh_r": _THICK(1.02),
                                 "head": (0.96, 0.96, 0.96)}),
    "woman_slim": dict(s=0.835, bones={"clavicle_l": (1.0, 0.80, 1.0), "clavicle_r": (1.0, 0.80, 1.0),
                                       "pelvis": (1.04, 1.0, 1.0), "spine_02": (0.90, 1.0, 0.92), "spine_03": (0.88, 1.0, 0.94),
                                       "neck": _THICK(0.84), "upperarm_l": _THICK(0.82), "upperarm_r": _THICK(0.82),
                                       "lowerarm_l": _THICK(0.84), "lowerarm_r": _THICK(0.84), "thigh_l": _THICK(0.94),
                                       "thigh_r": _THICK(0.94), "head": (0.96, 0.96, 0.96)}),
    "teen": dict(s=0.78, bones={b: _THICK(0.92) for b in ("spine_01", "spine_02", "spine_03", "upperarm_l",
                                                           "upperarm_r", "thigh_l", "thigh_r")}),
    "child": dict(s=0.64, bones={"head": (1.22, 1.22, 1.22), "neck": _THICK(0.9), "clavicle_l": (1.0, 0.86, 1.0),
                                 "clavicle_r": (1.0, 0.86, 1.0)}),
    "elder": dict(s=0.85, bones={"spine_01": (1.08, 1.0, 1.15), "spine_02": (1.06, 1.0, 1.10)}, bend=8.0),
    "elder_w": dict(s=0.80, bones={"clavicle_l": (1.0, 0.82, 1.0), "clavicle_r": (1.0, 0.82, 1.0),
                                   "pelvis": (1.12, 1.0, 1.06), "spine_01": (1.06, 1.0, 1.10), "neck": _THICK(0.86),
                                   "upperarm_l": _THICK(0.9), "upperarm_r": _THICK(0.9), "head": (0.96, 0.96, 0.96)},
                    bend=8.0),
    "player": dict(s=1.0, bones={}),
}

# luma albedo / roughness per category, and the two mask encodings (emission RGB):
#   mask 1 = (pants, shirt+prop, skin)  -> atlas A uses G, B; atlas B uses R
#   mask 2 = (hair+hat+eyes, prop, 0)   -> atlas B uses R as G, G as B
ATLAS_CATS = {
    "skin": (None, 0.48, (0, 0, 1), (0, 0, 0)),
    "shirt": (0.60, 0.85, (0, 1, 0), (0, 0, 0)),
    "trim": (0.86, 0.80, (0, 1, 0), (0, 0, 0)),
    "print": (0.40, 0.75, (0, 1, 0), (0, 0, 0)),
    "pants": (0.60, 0.85, (1, 0, 0), (0, 0, 0)),
    "hair": (0.60, 0.55, (0, 0, 0), (1, 0, 0)),
    "eye": (None, 0.20, (0, 0, 0), (1, 0, 0)),
    "shoe": (0.62, 0.50, (0, 0, 0), (0, 0, 0)),
    "sole": (0.86, 0.60, (0, 0, 0), (0, 0, 0)),
    "prop": (0.80, 0.85, (0, 1, 0), (0, 1, 0)),
    "gear": (0.16, 0.35, (0, 0, 0), (0, 0, 0)),
}


def _atlas_import_rig():
    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    import player_rig as PR
    arm = PR.build_player_rig()
    return PR, arm


def _sdf_mesh(PR, name, node, lo, hi, h, tris, clip=None):
    V, Q = PR.mesh_sdf(node, np.asarray(lo, float), np.asarray(hi, float), h)
    T = PR.quads_to_tris(V, Q)
    if clip is not None:
        V, T = PR.clip_tris(V, T, clip)
    ob = PR.mesh_object(name, V, T)
    PR.decimate(ob, tris)
    PR.orient_object(ob, node)
    ob.data.polygons.foreach_set("use_smooth", np.ones(len(ob.data.polygons), bool))
    return ob


def _store_rest(ob):
    """Rest-pose positions as a colour attribute (prints follow the cloth when it is posed)."""
    me = ob.data
    V = np.zeros(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", V)
    V = V.reshape(-1, 3)
    at = me.color_attributes.new("rest", "FLOAT_COLOR", "POINT")
    col = np.concatenate([V, np.ones((len(V), 1), np.float32)], 1)
    at.data.foreach_set("color", col.ravel())


def build_fan_wardrobe(PR, S, arm):
    """Fan clothing, hair and props as skinned meshes (rest pose). Returns name -> (object, category)."""
    t0 = time.time()
    U = PR
    core, mus, traps = S["core"], S["muscles"], S["traps"]
    hull = U.Union([core[0], core[1], core[2], core[3], core[5], mus[0], mus[2], mus[4], mus[5], traps], 0.07)
    armp, legp = S["armp"], S["legp"]
    SH, EL, WR = np.asarray(U.SHOULDER), np.asarray(U.ELBOW), np.asarray(U.WRIST)
    UA = (EL - SH) / np.linalg.norm(EL - SH)
    FA = (WR - EL) / np.linalg.norm(WR - EL)
    LFA = float(np.linalg.norm(WR - EL))
    body = bpy.data.objects["Body"]
    src = U.WeightSource(body, U.DEFORM)
    out = {}

    def absx(P):
        Q = np.array(P, float)
        Q[:, 0] = np.abs(Q[:, 0])
        return Q

    def neck_cut(P, rx=0.078, ry=0.098, rz=0.090, cz=1.705, cy=-0.006):
        Q = absx(P)
        q = np.sqrt((Q[:, 0] / rx) ** 2 + ((Q[:, 1] - cy) / ry) ** 2 + ((Q[:, 2] - cz) / rz) ** 2)
        return (1.0 - q) * 0.08

    def vneck_cut(P, z0=1.40, k=2.4):
        Q = absx(P)
        return np.minimum.reduce([-Q[:, 1] - 0.01, Q[:, 2] - (z0 + k * Q[:, 0]), 1.80 - Q[:, 2]])

    def short_sleeve(P, s0=0.20):
        Q = absx(P)
        d = Q - SH
        t = d @ UA
        r = np.linalg.norm(d - t[:, None] * UA, axis=1)
        return np.minimum(t - s0, 0.13 - r)

    def long_sleeve(P, back=0.022):
        Q = absx(P)
        d = Q - EL
        t = d @ FA
        r = np.linalg.norm(d - t[:, None] * FA, axis=1)
        return np.minimum(t - (LFA - back), 0.10 - r)

    def hem(P, z):
        return z - P[:, 2]

    folds = U.ScaledNoise(U.SinNoise(6.0, n=10, seed=11, octaves=2), (1.6, 1.6, 0.45))

    def shirt_node(off, sleeves, bust=False, extra=(), loose=0.004, hood=False, pocket=False):
        parts = [U.Offset(hull, off + 0.004), U.Offset(S["torso_l"], off)]
        parts += [U.Offset(p, off) for p in sleeves]
        if bust:
            parts.append(U.Offset(U.Ellipsoid((0.074, -0.066, 1.425), (0.062, 0.050, 0.058)), off))
        if pocket:
            parts.append(U.RoundBox((0.0, -0.118 - off, 1.115), (0.115, 0.016, 0.075), 0.012))
        if hood:
            parts.append(U.Torus((0.0, 0.032, 1.655), 0.100, 0.034, sq=1.05))
            parts.append(U.Ellipsoid((0.0, 0.118, 1.590), (0.125, 0.048, 0.105)))
        parts += list(extra)
        J = U.Union(parts, 0.03)

        def drape(P):
            z = P[:, 2]
            belly = U.sstep(1.30, 1.10, z) * U.sstep(0.92, 1.02, z)
            return -loose * belly - 0.0026 * folds(P) * (0.4 + belly)

        return U.MirrorX(U.Displace(J, drape, 0.012))

    BOX_SHIRT = ((-0.72, -0.32, 0.86), (0.72, 0.32, 1.82))

    def garment(name, node, clip, tris, cat, skin_scale=None, rest=False):
        ob = _sdf_mesh(PR, name, node, BOX_SHIRT[0], BOX_SHIRT[1], 0.0055, tris, clip)
        if rest:
            _store_rest(ob)
        U.skin_from_body(ob, arm, src, U.DEFORM, scale=skin_scale, smooth=2)
        out[name] = (ob, cat)
        return ob

    up, fore = armp["upper"], armp["fore"]
    garment("Tee", shirt_node(0.012, [up]),
            lambda P: np.maximum.reduce([neck_cut(P), short_sleeve(P), hem(P, 0.965)]), 2400, "shirt", rest=True)
    garment("TeeF", shirt_node(0.011, [up], bust=True, loose=0.0),
            lambda P: np.maximum.reduce([neck_cut(P, 0.082, 0.104, 0.095), short_sleeve(P, 0.17), hem(P, 0.985)]),
            2400, "shirt", rest=True)
    garment("Hoodie", shirt_node(0.028, [up, fore], hood=True, pocket=True, loose=0.008),
            lambda P: np.maximum.reduce([neck_cut(P, 0.070, 0.090, 0.10, 1.725), long_sleeve(P, 0.03), hem(P, 0.935)]),
            3000, "shirt")
    garment("LongSleeve", shirt_node(0.016, [up, fore]),
            lambda P: np.maximum.reduce([neck_cut(P), long_sleeve(P), hem(P, 0.955)]), 2600, "shirt")
    garment("Cardigan", shirt_node(0.026, [up, fore], loose=0.006),
            lambda P: np.maximum.reduce([neck_cut(P), vneck_cut(P, 1.36), long_sleeve(P, 0.035), hem(P, 0.93)]),
            2600, "shirt")
    garment("Blazer", shirt_node(0.026, [up, fore], loose=0.002,
                                 extra=[U.RoundBox((0.17, 0.0, 1.63), (0.035, 0.07, 0.02), 0.015)]),
            lambda P: np.maximum.reduce([neck_cut(P), vneck_cut(P, 1.30, 2.0), long_sleeve(P, 0.04), hem(P, 0.90)]),
            2600, "shirt")
    # undershirt (white shirt / tee) visible in the V of the cardigan and blazer
    garment("Undershirt", shirt_node(0.006, [up]),
            lambda P: np.maximum.reduce([neck_cut(P, 0.07, 0.09, 0.085, 1.70), short_sleeve(P, 0.10), hem(P, 1.0)]),
            1600, "trim")
    garment("Polo", shirt_node(0.013, [up], extra=[U.Torus((0.0, 0.006, 1.668), 0.072, 0.014, sq=1.12)]),
            lambda P: np.maximum.reduce([neck_cut(P, 0.07, 0.088, 0.075, 1.712), short_sleeve(P, 0.21), hem(P, 0.955)]),
            2400, "shirt", rest=True)
    garment("Warmup", shirt_node(0.018, [up, fore], loose=0.002),
            lambda P: np.maximum.reduce([neck_cut(P), long_sleeve(P), hem(P, 0.97)]), 2600, "shirt", rest=True)
    # trousers: straight leg from the pelvis to the ankle
    pel = U.Union([core[2], core[3], core[4], mus[6]], 0.06)

    def trousers(name, off, cuff_r):
        legshape = U.Union([U.Offset(pel, off + 0.004), U.Offset(legp["thigh"], off), U.Offset(legp["knee"], off + 0.004),
                            U.RoundCone(np.asarray(U.KNEE) + np.array([0, 0.004, 0.0]),
                                        np.asarray(U.ANKLE) + np.array([0.0, 0.006, 0.035]), 0.064 + off, cuff_r)], 0.03)
        fl = U.ScaledNoise(U.SinNoise(7.0, n=12, seed=5, octaves=2), (1.8, 1.8, 0.35))
        node = U.MirrorX(U.Displace(legshape, lambda P: -0.0028 * fl(P), 0.004))
        waist = lambda P: P[:, 2] - (1.045 + 0.04 * P[:, 1])
        ob = _sdf_mesh(PR, name, node, (-0.30, -0.24, 0.07), (0.30, 0.24, 1.14), 0.0055, 2400,
                       lambda P: np.maximum(waist(P), 0.118 - P[:, 2]))
        U.skin_from_body(ob, arm, src, U.DEFORM, smooth=2)
        out[name] = (ob, "pants")

    trousers("Jeans", 0.012, 0.060)
    trousers("Slacks", 0.010, 0.056)
    log(f"wardrobe garments {time.time() - t0:.1f}s")

    # ------------------------------------------------------------------ hair
    t1 = time.time()
    skull, head = S["skull"], S["head"]
    HB = ((-0.17, -0.15, 1.40), (0.17, 0.22, 2.12))

    def rigid(name, node, box, h, tris, cat="hair", clip=None, bone="head"):
        ob = _sdf_mesh(PR, name, node, *box, h, tris, clip)
        U.skin_rigid(ob, arm, bone)
        out[name] = (ob, cat)
        return ob

    def scalp(th=0.007):
        return U.Displace(skull, lambda P: -(0.0010 + th * U.sstep(0.0, 0.03, P[:, 2] - U.hairline(P))), th + 0.002)

    noface = lambda P: np.minimum(U.hairline(P) - P[:, 2] + 0.004, 0.012 - P[:, 1])     # <0: hair allowed
    curls = U.SinNoise(40.0, n=18, seed=17, octaves=2, gain=0.5)
    # long, straight (women): falls behind the shoulders to the shoulder blades
    long_w = U.Union([scalp(0.009),
                      U.RoundBox((0.0, 0.050, 1.700), (0.098, 0.040, 0.175), 0.045),
                      U.Ellipsoid((0.0, 0.035, 1.83), (0.112, 0.105, 0.10))], 0.03)
    rigid("HairLong", U.Inter(long_w, U.Func(noface), 0.0), HB, 0.0032, 1800)
    long_m = U.Union([scalp(0.008), U.RoundBox((0.0, 0.050, 1.760), (0.092, 0.040, 0.105), 0.04),
                      U.Ellipsoid((0.0, 0.035, 1.84), (0.110, 0.100, 0.09))], 0.03)
    rigid("HairLongM", U.Inter(long_m, U.Func(noface), 0.0), HB, 0.0032, 1500)
    # bob to the jaw line
    bob = U.Union([scalp(0.010), U.Ellipsoid((0.0, 0.025, 1.835), (0.118, 0.112, 0.108))], 0.025)
    rigid("HairBob", U.Inter(bob, U.Func(lambda P: np.maximum(noface(P), 1.765 - P[:, 2])), 0.0), HB, 0.003, 1400)
    # voluminous curls
    curly = U.Displace(U.Ellipsoid((0.0, 0.030, 1.885), (0.135, 0.135, 0.125)), lambda P: -0.010 * curls(P), 0.012)
    curly = U.Union([scalp(0.012), curly, U.Ellipsoid((0.0, 0.07, 1.74), (0.12, 0.07, 0.10))], 0.03)
    rigid("HairCurly", U.Inter(curly, U.Func(lambda P: np.maximum(noface(P), 1.70 - P[:, 2])), 0.0), HB, 0.0032, 2000)
    # ponytail, bun
    pony = U.Union([scalp(0.006), U.Capsule((0.0, 0.105, 1.905), (0.0, 0.142, 1.805), 0.034),
                    U.Capsule((0.0, 0.142, 1.805), (0.0, 0.128, 1.66), 0.026)], 0.02)
    rigid("HairPony", U.Inter(pony, U.Func(noface), 0.0), HB, 0.003, 1300)
    bun = U.Union([scalp(0.006), U.Sphere((0.0, 0.092, 1.965), 0.046)], 0.02)
    rigid("HairBun", U.Inter(bun, U.Func(noface), 0.0), HB, 0.003, 1200)
    # braids and locs: rows of capsule chains
    rng = np.random.default_rng(77)

    def strands(n, r0, r1, z_end, spread, seed):
        rr = np.random.default_rng(seed)
        parts = [scalp(0.006)]
        for k in range(n):
            a = math.radians(-spread + 2 * spread * (k + 0.5) / n)
            top = np.array([0.105 * math.sin(a), 0.020 + 0.090 * math.cos(a), 1.90])
            mid = top + np.array([0.05 * math.sin(a), 0.04 * math.cos(a), -0.10])
            end = np.array([0.13 * math.sin(a) + rr.normal(0, 0.01), 0.05 + 0.07 * math.cos(a) + rr.normal(0, 0.01),
                            z_end + rr.normal(0, 0.02)])
            parts.append(U.Capsule(top, mid, r0))
            parts.append(U.Capsule(mid, end, r1))
        return U.Union(parts, 0.006)

    rigid("HairBraids", U.Inter(strands(10, 0.016, 0.012, 1.55, 95.0, 3), U.Func(noface), 0.0), HB, 0.003, 2200)
    rigid("HairLocs", U.Inter(strands(16, 0.020, 0.017, 1.63, 120.0, 4), U.Func(noface), 0.0), HB, 0.003, 2400)
    # fringe (balding): only the band around the back and sides
    fringe = U.Inter(scalp(0.006), U.Func(lambda P: np.maximum(P[:, 2] - (1.905 - 0.09 * np.clip(P[:, 1], -0.2, 0.2)),
                                                            U.hair_region(P))), 0.0)
    rigid("HairFringe", fringe, HB, 0.0026, 900)
    # cap: crown shell + brim
    cap = U.Union([U.Inter(U.Offset(skull, 0.013), U.Plane((0, 0, 1.875), (0.0, -0.35, -1.0)), 0.004),
                   U.RoundBox((0.0, -0.125, 1.885), (0.078, 0.052, 0.006), 0.005, U.rot_x(-0.18))], 0.008)
    rigid("Cap", cap, ((-0.16, -0.20, 1.78), (0.16, 0.17, 2.10)), 0.003, 1200, "hair")
    log(f"wardrobe hair {time.time() - t1:.1f}s")

    # ------------------------------------------------------------------ props (rigid to the right hand)
    hand = arm.pose.bones["hand_r"]
    hm = arm.matrix_world @ hand.bone.matrix_local
    hp = hm.translation
    hy = (hm.to_3x3() @ Vector((0, 1, 0))).normalized()     # along the hand
    hz = (hm.to_3x3() @ Vector((0, 0, 1))).normalized()     # back of the hand / front
    hx = hy.cross(hz).normalized()
    palm = hp + hy * 0.06

    def prop_obj(name, mb, cat="prop", bone="hand_r"):
        ob = mb.build(name, [bpy.data.materials.new(name + "_m")], sharp=40, uv=False, weld=1e-5)
        U.skin_rigid(ob, arm, bone)
        out[name] = (ob, cat)
        return ob

    tw = MB()   # rally towel: a cloth sheet gripped at one corner, hanging and flaring
    corners = []
    for i in range(7):
        for j in range(5):
            u, v = i / 6, j / 4
            p = palm + hy * (0.04 + 0.40 * u) + hx * (0.24 * (v - 0.15)) + hz * (0.03 * math.sin(u * 5.0 + v * 2.0))
            corners.append(p)
    for i in range(6):
        for j in range(4):
            a, b, c, d = i * 5 + j, (i + 1) * 5 + j, (i + 1) * 5 + j + 1, i * 5 + j + 1
            tw.poly([corners[a], corners[b], corners[c], corners[d]], None, 0)
    prop_obj("PropTowel", tw)
    ff = MB()   # foam finger: hand-sized mitt with a tall index finger
    base = palm + hy * 0.02
    ff.obox(base + hy * 0.08, hy * 0.10, hx * 0.075, hz * 0.035, 0)
    ff.obox(base + hy * 0.33, hy * 0.16, hx * 0.032, hz * 0.030, 0)
    ff.obox(base + hy * 0.13 + hx * 0.085, hy * 0.05, hx * 0.022, hz * 0.025, 0)
    prop_obj("PropFinger", ff)
    cam = MB()  # camera body + long lens, held at the right hand
    cb = palm + hz * 0.05 + hx * 0.02
    cam.obox(cb, hx * 0.075, hy * 0.06, hz * 0.05, 0)
    cam.tube([cb - hz * 0.04, cb - hz * 0.30], [0.045, 0.040], 10, 0, cap0=True, cap1=True)
    prop_obj("GearCamera", cam, "gear")
    hs = MB()   # headset: band over the crown + two ear cups + boom mic
    for sgn in (-1, 1):
        hs.tube([(sgn * 0.083, 0.012, 1.86), (sgn * 0.096, 0.012, 1.86)], [0.034, 0.034], 10, 0, cap0=True, cap1=True)
    arc = [(0.088 * math.cos(a), 0.012, 1.86 + 0.13 * math.sin(a)) for a in np.linspace(0.05, math.pi - 0.05, 12)]
    hs.tube(arc, [0.010] * len(arc), 6, 0)
    hs.tube([(-0.096, 0.0, 1.85), (-0.07, -0.08, 1.80), (-0.025, -0.105, 1.80)], [0.005, 0.005, 0.006], 6, 0)
    prop_obj("GearHeadset", hs, "gear", bone="head")
    log(f"wardrobe total {time.time() - t0:.1f}s")
    return out


def _wardrobe_cache_path(PR):
    """Cache key: the wardrobe builder's source + the frozen rig file + Blender version."""
    import hashlib
    src = open(os.path.abspath(__file__), encoding="utf-8").read()
    a, b = src.index("def build_fan_wardrobe("), src.index("def _wardrobe_cache_path(")
    with open(PR.__file__, "rb") as fh:
        rig = fh.read()
    h = hashlib.sha1(src[a:b].encode() + rig + bpy.app.version_string.encode()).hexdigest()[:16]
    return PR._tmp(f"fan_wardrobe_{h}.blend")


def load_or_build_wardrobe(PR, arm):
    """build_fan_wardrobe() is ~6 min of SDF meshing; its result is cached next to the player-rig
    cache (env HH_WARDROBE_NO_CACHE=1 rebuilds)."""
    path = _wardrobe_cache_path(PR)
    if os.path.exists(path) and not os.environ.get("HH_WARDROBE_NO_CACHE"):
        try:
            with bpy.data.libraries.load(path, link=False) as (src, dst):
                dst.objects = [n for n in src.objects]
            out = {}
            for ob in dst.objects:
                if ob is None:
                    continue
                if ob.type != "MESH":
                    bpy.data.objects.remove(ob, do_unlink=True)
                    continue
                bpy.context.scene.collection.objects.link(ob)
                ob.parent = arm
                ob.matrix_parent_inverse.identity()
                for m in ob.modifiers:
                    if m.type == "ARMATURE":
                        m.object = arm
                out[ob.name] = (ob, ob["hh_cat"])
            log(f"wardrobe: loaded cache {path} ({len(out)} objects)")
            return out
        except Exception as e:
            log("wardrobe cache load failed, rebuilding:", e)
    S = PR.build_sdfs()
    out = build_fan_wardrobe(PR, S, arm)
    ids = set()
    for ob, cat in out.values():
        ob["hh_cat"] = cat
        ids.add(ob)
    try:
        tmp = path + f".{os.getpid()}.tmp"
        bpy.data.libraries.write(tmp, ids, fake_user=False, compress=True)
        os.replace(tmp, path)
    except Exception as e:
        log("wardrobe cache write failed:", e)
    return out


def _atlas_materials(PR):
    """Per-category materials for the three passes: 'luma' (lit neutral albedo), 'm1', 'm2' (emission
    masks). Decal variants use the jersey-number alpha."""
    skin_src = bpy.data.materials.get("Skin")
    eye_src = bpy.data.materials.get("Eye")
    hair_src = bpy.data.materials.get("Hair")

    def node_img(m, name):
        if m is None or not m.use_nodes:
            return None
        n = m.node_tree.nodes.get(name)
        return n.image if n is not None and n.type == "TEX_IMAGE" else None

    skin_alb, skin_nrm = node_img(skin_src, "BaseTex"), node_img(skin_src, "NormalTex")
    eye_img = node_img(eye_src, "BaseTex")
    hair_nrm = node_img(hair_src, "NormalTex")

    def img_mean_lum(img):
        if img is None:
            return 0.3
        px = np.array(img.pixels[:], np.float32).reshape(-1, 4)[::97]
        return float((px[:, :3] @ np.array([0.2126, 0.7152, 0.0722], np.float32)).mean())

    def luma_mat(name, cat, alpha_img=None):
        alb, rough = ATLAS_CATS[cat][0], ATLAS_CATS[cat][1]
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        b = nt.nodes["Principled BSDF"]
        b.inputs["Roughness"].default_value = rough
        try:
            b.inputs["Specular IOR Level"].default_value = 0.35 if cat not in ("skin", "eye", "hair") else 0.5
        except KeyError:
            pass
        src_img = skin_alb if cat == "skin" else (eye_img if cat == "eye" else None)
        if src_img is not None:
            tx = nt.nodes.new("ShaderNodeTexImage")
            tx.image = src_img
            bw = nt.nodes.new("ShaderNodeRGBToBW")
            mul = nt.nodes.new("ShaderNodeMath")
            mul.operation = "MULTIPLY"
            mul.inputs[1].default_value = (0.58 if cat == "skin" else 0.75) / max(img_mean_lum(src_img), 1e-3)
            nt.links.new(tx.outputs["Color"], bw.inputs[0])
            nt.links.new(bw.outputs[0], mul.inputs[0])
            nt.links.new(mul.outputs[0], b.inputs["Base Color"])
        else:
            g = alb if alb is not None else 0.6
            b.inputs["Base Color"].default_value = (g, g, g, 1.0)
        nimg = skin_nrm if cat == "skin" else (hair_nrm if cat == "hair" else None)
        if nimg is not None:
            tn = nt.nodes.new("ShaderNodeTexImage")
            tn.image = nimg
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nm.inputs["Strength"].default_value = 0.7
            nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
        if alpha_img is not None:
            ta = nt.nodes.new("ShaderNodeTexImage")
            ta.image = alpha_img
            nt.links.new(ta.outputs["Alpha"], b.inputs["Alpha"])
            m.surface_render_method = "DITHERED"
        m.use_backface_culling = False
        return m

    def mask_mat(name, rgb, alpha_img=None):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        for n in list(nt.nodes):
            nt.nodes.remove(n)
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (*rgb, 1.0)
        em.inputs["Strength"].default_value = 1.0
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        if alpha_img is not None:
            ta = nt.nodes.new("ShaderNodeTexImage")
            ta.image = alpha_img
            tr = nt.nodes.new("ShaderNodeBsdfTransparent")
            mx = nt.nodes.new("ShaderNodeMixShader")
            nt.links.new(ta.outputs["Alpha"], mx.inputs[0])
            nt.links.new(tr.outputs[0], mx.inputs[1])
            nt.links.new(em.outputs[0], mx.inputs[2])
            nt.links.new(mx.outputs[0], out.inputs["Surface"])
            m.surface_render_method = "DITHERED"
        else:
            nt.links.new(em.outputs[0], out.inputs["Surface"])
        m.use_backface_culling = False
        return m

    mats = {"luma": {}, "m1": {}, "m2": {}, "m2o": {}}
    for cat, (_, _, m1, m2) in ATLAS_CATS.items():
        mats["luma"][cat] = luma_mat("AL_" + cat, cat)
        mats["m1"][cat] = mask_mat("AM1_" + cat, m1)
        mats["m2"][cat] = mask_mat("AM2_" + cat, m2)
        mats["m2o"][cat] = mask_mat("AM2o_" + cat, (m2[0], m2[1], 1.0))
    for dec in ("NumberFront", "NumberBack"):
        src = bpy.data.materials.get(dec)
        img = node_img(src, "DecalTex")
        if img is not None:
            mats["luma"]["decal_" + dec] = luma_mat("AL_decal_" + dec, "print", img)
            mats["m1"]["decal_" + dec] = mask_mat("AM1_decal_" + dec, ATLAS_CATS["print"][2], img)
            mats["m2"]["decal_" + dec] = mask_mat("AM2_decal_" + dec, ATLAS_CATS["print"][3], img)
            mats["m2o"]["decal_" + dec] = mask_mat("AM2o_decal_" + dec, (0.0, 0.0, 1.0), img)
    return mats


def _outfit_objects(fid, wardrobe):
    """List of (wardrobe/player object name, category) for one identity."""
    top = {"tee": [("Tee", "shirt")], "tee_f": [("TeeF", "shirt")], "hoodie": [("Hoodie", "shirt")],
           "longsleeve": [("LongSleeve", "shirt")], "warmup": [("Warmup", "shirt")],
           "polo": [("Polo", "shirt")], "cardigan": [("Cardigan", "shirt"), ("Undershirt", "trim")],
           "blazer": [("Blazer", "shirt"), ("Undershirt", "trim")],
           "jersey": [("Undershirt", "shirt"), ("Jersey", "shirt"), ("JerseyTrim", "trim"),
                      ("NumberFront", "decal_NumberFront"), ("NumberBack", "decal_NumberBack")]}[fid["top"]]
    if fid["top"] == "jersey" and fid["body"] in ("teen", "slim", "player"):
        top = top[1:]            # tank jersey over bare arms
    legs = {"jeans": [("Jeans", "pants")], "slacks": [("Slacks", "pants")],
            "shorts": [("Shorts", "pants"), ("ShortsTrim", "pants"), ("Socks", "sole")]}[fid["legs"]]
    hair = {"short": [("Hair_0", "hair")], "fade": [("Hair_2", "hair")], "long": [("HairLong", "hair")],
            "long_m": [("HairLongM", "hair")], "ponytail": [("HairPony", "hair")], "bun": [("HairBun", "hair")],
            "curly": [("HairCurly", "hair")], "bob": [("HairBob", "hair")], "braids": [("HairBraids", "hair")],
            "locs": [("HairLocs", "hair")], "fringe": [("HairFringe", "hair")], "none": []}[fid["hair"]]
    objs = [("Body", "skin"), ("Eyes", "eye"), ("Brows", "hair"), ("Shoes", "shoe"), ("ShoeSoles", "sole")]
    objs += top + legs + hair
    if fid.get("hat") == "cap":
        objs.append(("Cap", "hair"))
    if fid.get("beard") or fid["key"] in ("m_bald_polo", "m_locs_hoodie"):
        objs.append(("Beard", "hair"))
    if fid.get("gear") == "camera":
        objs.append(("GearCamera", "gear"))
    if fid.get("gear") == "headset":
        objs.append(("GearHeadset", "gear"))
    return objs


def _calibrate_poles(arm, PR):
    """IK pole angle per limb so the elbow / knee points at its pole target."""
    res = {}
    for limb, bone, root_b, tgt, pole in (("hand_l", "lowerarm_l", "upperarm_l", (0.25, -0.35, 1.30), (0.9, 0.6, 1.3)),
                                          ("hand_r", "lowerarm_r", "upperarm_r", (-0.25, -0.35, 1.30), (-0.9, 0.6, 1.3)),
                                          ("foot_l", "calf_l", "thigh_l", (0.12, -0.35, 0.45), (0.15, -1.5, 0.9)),
                                          ("foot_r", "calf_r", "thigh_r", (-0.12, -0.35, 0.45), (-0.15, -1.5, 0.9))):
        t = bpy.data.objects.new("cal_t", None)
        p = bpy.data.objects.new("cal_p", None)
        for o in (t, p):
            bpy.context.scene.collection.objects.link(o)
            o.parent = arm
        t.location, p.location = tgt, pole
        c = arm.pose.bones[bone].constraints.new("IK")
        c.target, c.pole_target, c.chain_count = t, p, 2
        best = None
        for ang in range(-180, 180, 15):
            c.pole_angle = math.radians(ang)
            bpy.context.view_layer.update()
            a = arm.pose.bones[root_b].head
            mid = arm.pose.bones[bone].head
            end = arm.pose.bones[bone].tail
            ax = (end - a).normalized()
            dm = mid - a
            dm = (dm - ax * dm.dot(ax)).normalized()
            dp = Vector(pole) - a
            dp = (dp - ax * dp.dot(ax)).normalized()
            sc_ = dm.dot(dp)
            if best is None or sc_ > best[0]:
                best = (sc_, ang)
        res[limb] = math.radians(best[1])
        arm.pose.bones[bone].constraints.remove(c)
        bpy.data.objects.remove(t, do_unlink=True)
        bpy.data.objects.remove(p, do_unlink=True)
    PR.rest_pose(arm)
    log("IK pole angles", {k: round(math.degrees(v)) for k, v in res.items()})
    return res


# ---------------------------------------------------------------- poses
# Positions are in rig space (metres of the 2.00 m rig, object origin = the cell pivot). `z0` is the
# rig-space floor for standing poses (-STAND_DROP / scale). Seated: hips 0.11 above the pivot.
SEAT_DZ = -0.92


def _sx(v, s):
    return (v[0] * s, v[1], v[2])


def _pose_spec(frame, fid, scale):
    """-> dict(dz, fk{bone: [(axis, deg)]}, ik{limb: (target, pole) | None}, prop)."""
    crew = fid.get("crew")
    z0 = -STAND_DROP / scale                     # rig-space floor when standing
    st = z0 - 0.0                                # rest feet at 0 -> root offset for standing
    hip_s = 1.03 + st
    seat_legs = {"foot_l": ((0.14, -0.56, -0.39), (0.25, -1.6, 0.7)), "foot_r": ((-0.14, -0.56, -0.39), (-0.25, -1.6, 0.7))}
    lap = {"hand_l": ((0.17, -0.30, 0.20), (0.75, 0.30, 0.45)), "hand_r": ((-0.17, -0.30, 0.20), (-0.75, 0.30, 0.45))}
    seat_fk = {"pelvis": [("X", -6)], "spine_01": [("X", 5)], "spine_02": [("X", 3)], "spine_03": [("X", 2)],
               "head": [("X", -3)]}
    side_hand = lambda s: ((0.23 * s, 0.01, 0.90 + st), (0.45 * s, 0.6, 1.25 + st))

    def seated(fk=None, hands=None, legs=None, prop=None):
        f = dict(seat_fk)
        f.update(fk or {})
        ik = dict(seat_legs)
        ik.update(legs or {})
        ik.update(hands or lap)
        return dict(dz=SEAT_DZ, fk=f, ik=ik, prop=prop)

    def standing(fk=None, hands=None, legs=None, prop=None):
        ik = {"foot_l": None, "foot_r": None, "hand_l": side_hand(1), "hand_r": side_hand(-1)}
        ik.update(legs or {})
        ik.update(hands or {})
        return dict(dz=st, fk=fk or {}, ik=ik, prop=prop)

    def H(x, y, z, px, py, pz, stand=True):
        dz = st if stand else 0.0
        return ((x, y, z + dz), (px, py, pz + dz))

    clap_open_s = {"hand_l": ((0.12, -0.35, 0.50), (0.65, 0.05, 0.25)), "hand_r": ((-0.12, -0.35, 0.51), (-0.65, 0.05, 0.25))}
    clap_shut_s = {"hand_l": ((0.025, -0.37, 0.52), (0.65, 0.05, 0.25)), "hand_r": ((-0.025, -0.37, 0.52), (-0.65, 0.05, 0.25))}
    clap_fk = {"hand_l": [("Y", 60)], "hand_r": [("Y", -60)]}
    clap_open = {"hand_l": H(0.13, -0.33, 1.36, 0.7, 0.25, 1.0), "hand_r": H(-0.13, -0.33, 1.37, -0.7, 0.25, 1.0)}
    clap_shut = {"hand_l": H(0.025, -0.36, 1.38, 0.7, 0.25, 1.0), "hand_r": H(-0.025, -0.36, 1.38, -0.7, 0.25, 1.0)}
    arms_up = {"hand_l": H(0.30, -0.05, 2.17, 0.9, 0.3, 1.8), "hand_r": H(-0.30, -0.05, 2.17, -0.9, 0.3, 1.8)}

    def fan_pose(fr):
        if fr == 0:
            return seated()
        if fr == 1:
            return seated(fk={"pelvis": [("X", -6), ("Z", 4)], "spine_02": [("X", 3), ("Y", -6)], "head": [("Y", 15), ("X", -2)]},
                          hands={"hand_l": ((0.15, -0.45, 0.17), (0.7, 0.2, 0.4)), "hand_r": ((-0.05, -0.22, 0.17), (-0.7, 0.3, 0.45))},
                          legs={"foot_r": ((-0.13, -0.64, -0.40), (-0.25, -1.6, 0.7))})
        if fr == 2:
            return seated(fk=clap_fk, hands=clap_open_s)
        if fr == 3:
            return seated(fk=clap_fk, hands=clap_shut_s)
        if fr == 4:   # elbows on knees, leaning in
            return seated(fk={"pelvis": [("X", 4)], "spine_01": [("X", 12)], "spine_02": [("X", 14)], "spine_03": [("X", 10)],
                              "neck": [("X", -14)], "head": [("X", -14)]},
                          hands={"hand_l": ((0.035, -0.55, 0.18), (0.30, -0.35, -0.2)),
                                 "hand_r": ((-0.035, -0.55, 0.18), (-0.30, -0.35, -0.2))})
        if fr == 5:   # hands on head
            return seated(fk={"spine_01": [("X", -2)], "spine_02": [("X", 6)], "spine_03": [("X", 6)], "head": [("X", 16)]},
                          hands={"hand_l": ((0.085, -0.02, 0.97), (0.85, -0.25, 0.95)),
                                 "hand_r": ((-0.085, -0.02, 0.97), (-0.85, -0.25, 0.95))})
        if fr == 6:   # rising: half up, leaning forward, hands pushing on the thighs
            dz = 0.5 * (SEAT_DZ + st)
            fl = z0 + 0.094
            return dict(dz=dz, fk={"pelvis": [("X", 14)], "spine_01": [("X", 12)], "spine_02": [("X", 8)],
                                   "neck": [("X", -10)], "head": [("X", -14)]},
                        ik={"foot_l": ((0.14, -0.30, fl), (0.25, -1.6, 1.0)), "foot_r": ((-0.14, -0.30, fl), (-0.25, -1.6, 1.0)),
                            "hand_l": ((0.17, -0.42, 1.03 + dz - 0.02), (0.8, 0.3, 1.2 + dz)),
                            "hand_r": ((-0.17, -0.42, 1.03 + dz - 0.02), (-0.8, 0.3, 1.2 + dz))}, prop=None)
        if fr == 7:
            return standing(fk={"spine_02": [("Y", 4)], "head": [("Y", -6)]})
        if fr == 8:
            return standing(fk=clap_fk, hands=clap_open)
        if fr == 9:
            return standing(fk=clap_fk, hands=clap_shut)
        if fr == 10:
            return standing(fk={"head": [("X", -10)], "neck": [("X", -6)]}, hands=arms_up)
        if fr == 11:
            return standing(fk={"head": [("X", -12)], "neck": [("X", -6)], "foot_l": [("X", -38)], "foot_r": [("X", -38)],
                                "toe_l": [("X", -10)], "toe_r": [("X", -10)], "spine_03": [("X", -4)]},
                            hands={"hand_l": H(0.36, -0.08, 2.19, 1.0, 0.3, 1.9), "hand_r": H(-0.36, -0.08, 2.19, -1.0, 0.3, 1.9)})
        if fr == 12:
            return standing(fk={"spine_02": [("Y", 8)], "head": [("Y", 6), ("X", -4)]},
                            hands={"hand_r": H(-0.24, -0.64, 1.62, -0.7, 0.35, 1.2)})
        if fr == 15:  # courtside sit: leaning back, right leg crossed over the left knee, arms folded
            return seated(fk={"pelvis": [("X", -10)], "spine_01": [("X", -1)], "spine_02": [("X", -1)],
                              "head": [("X", 2), ("Y", -6)]},
                          hands={"hand_l": ((-0.10, -0.22, 0.38), (0.55, 0.25, 0.25)),
                                 "hand_r": ((0.10, -0.20, 0.35), (-0.55, 0.25, 0.25))},
                          legs={"foot_r": ((0.07, -0.60, -0.20), (-0.10, -1.6, 1.1))})
        if fr in (13, 14):
            wr = H(-0.38, -0.10, 2.13, -1.0, 0.25, 1.8) if fr == 13 else H(-0.06, -0.16, 2.18, -0.9, 0.3, 1.9)
            return standing(fk={"head": [("X", -8)], "spine_02": [("Y", 6 if fr == 13 else -6)]},
                            hands={"hand_r": wr, "hand_l": H(0.20, -0.02, 1.03, 0.7, 0.2, 1.35)}, prop="wave")
        raise ValueError(fr)

    if crew == "photo":
        kz = z0 - 0.505
        fl = z0
        legs = {"foot_l": ((0.15, -0.46, fl + 0.094 - kz), (0.25, -1.6, 1.2)),
                "foot_r": ((-0.13, 0.40, fl + 0.11 - kz), (-0.2, -1.4, -0.4))}
        legs = {k: ((v[0][0], v[0][1], v[0][2] + kz), (v[1][0], v[1][1], v[1][2] + kz)) for k, v in legs.items()}
        hip = 1.03 + kz
        kind = {0: 0, 1: 0, 4: 0, 5: 0, 15: 0, 2: 1, 6: 1, 7: 1, 9: 1, 12: 1}.get(frame, 2)
        if kind == 0:
            hands = {"hand_r": ((-0.10, -0.30, hip + 0.40), (-0.7, 0.2, hip + 0.2)),
                     "hand_l": ((0.09, -0.32, hip + 0.36), (0.7, 0.2, hip + 0.2))}
            fk = {"spine_01": [("X", 6)], "head": [("X", 4)]}
        else:
            hands = {"hand_r": ((-0.09, -0.22, hip + 0.70), (-0.75, 0.0, hip + 0.35)),
                     "hand_l": ((0.08, -0.30, hip + 0.64), (0.75, 0.0, hip + 0.35))}
            fk = {"spine_01": [("X", 8 if kind == 2 else 3)], "spine_02": [("X", 6 if kind == 2 else 0)], "head": [("X", -4)]}
        ik = dict(legs)
        ik.update(hands)
        return dict(dz=kz, fk=fk, ik=ik, prop=None)
    if crew == "coach":
        hips_ = {"hand_l": H(0.21, 0.02, 1.04, 0.7, 0.1, 1.30), "hand_r": H(-0.21, 0.02, 1.04, -0.7, 0.1, 1.30)}
        crossed = {"hand_l": H(-0.11, -0.17, 1.30, 0.55, 0.25, 1.15), "hand_r": H(0.11, -0.15, 1.27, -0.55, 0.25, 1.15)}
        m = {0: ("hips", None), 1: ("hips", None), 6: ("hips", None), 7: ("side", None), 14: ("hips", None),
             2: ("clap", 2), 3: ("clap", 3), 8: ("clap", 8), 9: ("clap", 9), 4: ("cross", None), 13: ("cross", None),
             5: ("head", None), 10: ("fan", 10), 11: ("fan", 10), 12: ("fan", 12), 15: ("cross", None)}[frame]
        if m[0] == "hips":
            return standing(fk={"head": [("Y", 8 if frame in (1, 14) else -5)]}, hands=hips_)
        if m[0] == "side":
            return standing(fk={"head": [("Y", -4)]})
        if m[0] == "cross":
            return standing(fk={"spine_03": [("X", -3)]}, hands=crossed)
        if m[0] == "head":
            return standing(fk={"head": [("X", 12)]}, hands={"hand_l": H(0.085, -0.02, 1.96, 0.85, -0.25, 1.9),
                                                              "hand_r": H(-0.085, -0.02, 1.96, -0.85, -0.25, 1.9)})
        if m[0] == "clap":
            return fan_pose(m[1] if m[1] >= 7 else m[1] + 6)
        return fan_pose(m[1])
    if crew == "table":
        typing = {"hand_l": ((0.16, -0.42, 0.33), (0.7, 0.2, 0.35)), "hand_r": ((-0.16, -0.42, 0.33), (-0.7, 0.2, 0.35))}
        if frame in (2, 3, 8, 9):
            return fan_pose(2 if frame in (2, 8) else 3)
        if frame in (1, 11, 14):
            return seated(fk={"head": [("Y", 18)], "spine_02": [("Y", 4)]}, hands=typing)
        return seated(hands=typing)
    return fan_pose(frame)


class _AtlasFan:
    """One identity: an armature copy (shared bones, own pose) + its outfit objects."""

    def __init__(self, idx, fid, base_arm, wardrobe, poles):
        self.idx, self.fid = idx, fid
        self.body = BODIES[fid["body"]]
        self.s = self.body["s"]
        arm = base_arm.copy()
        arm.name = f"Fan{idx:02d}"
        bpy.context.scene.collection.objects.link(arm)
        arm.animation_data_clear()
        self.arm = arm
        for pb in arm.pose.bones:
            for c in list(pb.constraints):
                pb.constraints.remove(c)
            pb.rotation_mode = "QUATERNION"
        self.ik = {}
        for limb, bone in (("hand_l", "lowerarm_l"), ("hand_r", "lowerarm_r"), ("foot_l", "calf_l"), ("foot_r", "calf_r")):
            t = bpy.data.objects.new(f"{arm.name}_{limb}_t", None)
            p = bpy.data.objects.new(f"{arm.name}_{limb}_p", None)
            for o in (t, p):
                bpy.context.scene.collection.objects.link(o)
                o.parent = arm
            c = arm.pose.bones[bone].constraints.new("IK")
            c.target, c.pole_target, c.chain_count, c.pole_angle = t, p, 2, poles[limb]
            self.ik[limb] = (t, p, c)
        self.objs = []
        for name, cat in _outfit_objects(fid, wardrobe):
            src = bpy.data.objects.get(name)
            if src is None:
                continue
            ob = src.copy()
            ob.name = f"{arm.name}_{name}"
            bpy.context.scene.collection.objects.link(ob)
            ob.parent = arm
            ob.hide_render = False
            for m in ob.modifiers:
                if m.type == "ARMATURE":
                    m.object = arm
            self.objs.append((ob, cat))
        self.props = {}
        for nm in ("PropTowel", "PropFinger"):
            src = bpy.data.objects.get(nm)
            ob = src.copy()
            ob.name = f"{arm.name}_{nm}"
            bpy.context.scene.collection.objects.link(ob)
            ob.parent = arm
            for m in ob.modifiers:
                if m.type == "ARMATURE":
                    m.object = arm
            self.props[nm] = ob
            self.objs.append((ob, "prop"))
        self.prop_kind = "PropTowel" if idx % 2 == 0 else "PropFinger"

    def pose(self, frame):
        spec = _pose_spec(frame, self.fid, self.s)
        arm = self.arm
        for pb in arm.pose.bones:
            pb.location = (0, 0, 0)
            pb.rotation_quaternion = (1, 0, 0, 0)
            sc_ = self.body["bones"].get(pb.name)
            pb.scale = sc_ if sc_ is not None else (1, 1, 1)
        arm.pose.bones["root"].location = (0.0, spec["dz"], 0.0)
        fk = {k: list(v) for k, v in spec["fk"].items()}
        bend = self.body.get("bend", 0.0)
        if bend:
            fk.setdefault("spine_02", []).append(("X", bend * 0.5))
            fk.setdefault("spine_03", []).append(("X", bend * 0.5))
            fk.setdefault("head", []).append(("X", -bend * 0.4))
        for bn, rots in fk.items():
            q = Quaternion()
            for ax, deg in rots:
                q = q @ Quaternion(Vector({"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}[ax]), math.radians(deg))
            arm.pose.bones[bn].rotation_quaternion = q
        for limb, (t, p, c) in self.ik.items():
            v = spec["ik"].get(limb)
            if v is None:
                c.influence = 0.0
            else:
                c.influence = 1.0
                t.location, p.location = v[0], v[1]
        crew = self.fid.get("crew")
        for nm, ob in self.props.items():
            ob.hide_render = not (spec.get("prop") == "wave" and nm == self.prop_kind and crew in (None, "bench"))

    def anchors_world(self):
        a = self.arm
        mw = a.matrix_world
        pb = a.pose.bones
        hd = pb["head"]
        return [mw @ pb["hand_l"].head, mw @ pb["hand_r"].head, mw @ ((hd.head + hd.tail) * 0.5)]


def _atlas_scene(n_ids):
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE_NEXT"
    sc.render.film_transparent = True
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.view_settings.exposure = 0.0
    sc.render.resolution_x = n_ids * CELL_HI[0] * ATLAS_SS
    sc.render.resolution_y = CELL_HI[1] * ATLAS_SS
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.image_settings.color_mode = "RGBA"
    sc.render.image_settings.color_depth = "16"
    for attr, val in (("use_shadows", True), ("shadow_ray_count", 2), ("shadow_step_count", 8),
                      ("fast_gi_method", "AMBIENT_OCCLUSION_ONLY"), ("fast_gi_distance", 0.6)):
        try:
            setattr(sc.eevee, attr, val)
        except Exception:
            pass
    world = bpy.data.worlds.new("AtlasWorld")
    world.use_nodes = True
    sc.world = world
    cd = bpy.data.cameras.new("AtlasCam")
    cd.type = "ORTHO"
    cd.ortho_scale = n_ids * CELL_M[0]
    cd.sensor_fit = "HORIZONTAL"
    cd.clip_start, cd.clip_end = 0.1, 400.0
    cam = bpy.data.objects.new("AtlasCam", cd)
    sc.collection.objects.link(cam)
    pitch = math.radians(ATLAS_PITCH)
    cam.rotation_euler = (math.pi / 2 - pitch, 0.0, 0.0)
    fwd = Vector((0.0, math.cos(pitch), -math.sin(pitch)))
    upv = Vector((0.0, math.sin(pitch), math.cos(pitch)))
    off = CELL_M[1] * (0.5 - CELL_PIVOT[1])
    cam.location = upv * off - fwd * 60.0
    sc.camera = cam
    lights = []
    for name, elev, az, strength, ang in (("Key", 52.0, 0.0, 4.2, 28.0), ("RimL", 38.0, 150.0, 1.6, 20.0),
                                          ("RimR", 38.0, -150.0, 1.3, 20.0), ("Fill", 10.0, 0.0, 0.35, 60.0)):
        ld = bpy.data.lights.new("Atlas" + name, "SUN")
        ld.energy = strength
        ld.angle = math.radians(ang)
        ld.color = (1.0, 0.96, 0.92) if name == "Key" else (0.92, 0.95, 1.0)
        lo = bpy.data.objects.new("Atlas" + name, ld)
        sc.collection.objects.link(lo)
        lights.append((lo, math.radians(elev), math.radians(az)))
    return cam, fwd, upv, lights


def _aim_lights(lights, phi):
    """Light directions are defined around the fan's facing (-y at rest), then turned with the fan
    (phi = the fans' z rotation)."""
    for lo, el, az in lights:
        a = az + phi
        d = Vector((math.sin(a) * math.cos(el), -math.cos(a) * math.cos(el), math.sin(el)))   # toward the light
        lo.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()


def _read_exr(path):
    im = bpy.data.images.load(path)
    w, h = im.size
    px = np.array(im.pixels[:], np.float32).reshape(h, w, 4)[::-1]
    bpy.data.images.remove(im)
    return px


def _box2(a):
    h, w = a.shape[:2]
    return a.reshape(h // 2, 2, w // 2, 2, -1).mean(axis=(1, 3))


def _area_matrix(n_in, n_out):
    """(n_out, n_in) box-filter resampling weights."""
    Wm = np.zeros((n_out, n_in), np.float32)
    sc_ = n_in / n_out
    for o in range(n_out):
        a, b = o * sc_, (o + 1) * sc_
        for i in range(int(math.floor(a)), int(math.ceil(b))):
            ov = min(b, i + 1) - max(a, i)
            if ov > 0:
                Wm[o, i] = ov
        Wm[o] /= Wm[o].sum()
    return Wm


def _area_resize(a, h, w):
    My, Mx = _area_matrix(a.shape[0], h), _area_matrix(a.shape[1], w)
    t = np.tensordot(My, a, axes=(1, 0))                       # (h, x, c)
    return np.tensordot(t, Mx, axes=(1, 1)).transpose(0, 2, 1)  # (h, c, w) -> (h, w, c)


def _premul_down(cell, alpha_idx, fn):
    """Resample a straight-alpha cell (h, w, c) with premultiplied filtering. fn resamples."""
    a = cell[..., alpha_idx:alpha_idx + 1]
    pm = cell.copy()
    pm[..., :alpha_idx] *= a
    pm[..., alpha_idx + 1:] *= a
    r = fn(pm)
    ra = np.maximum(r[..., alpha_idx:alpha_idx + 1], 1e-6)
    r[..., :alpha_idx] /= ra
    r[..., alpha_idx + 1:] /= ra
    return np.clip(r, 0.0, 1.0)


def _dilate(img, alpha, iters=6):
    """Bleed colour into transparent texels so filtering / mips never pull in black fringes."""
    img = img.copy()
    have = alpha > 0.004
    for _ in range(iters):
        acc = np.zeros_like(img)
        cnt = np.zeros(img.shape[:2], np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            sh = np.roll(np.roll(img, dy, 0), dx, 1)
            hv = np.roll(np.roll(have, dy, 0), dx, 1)
            acc += sh * hv[..., None]
            cnt += hv
        new = (~have) & (cnt > 0)
        img[new] = acc[new] / cnt[new][:, None]
        have = have | new
    return img


def _save_webp(path, rgba, quality=WEBP_Q):
    """rgba: (H, W, 4|3) float 0..1, row 0 = top. Saved as data (no colour transform)."""
    h, w = rgba.shape[:2]
    if rgba.shape[2] == 3:
        rgba = np.concatenate([rgba, np.ones((h, w, 1), np.float32)], 2)
    im = bpy.data.images.new("__webp", w, h, alpha=True)
    im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(np.ascontiguousarray(np.clip(rgba[::-1], 0, 1), np.float32).ravel())
    im.filepath_raw = path
    im.file_format = "WEBP"
    im.save(filepath=path, quality=quality)
    bpy.data.images.remove(im)
    return os.path.getsize(path)


LUMA_K = 1.0                       # luminance scale before R = sqrt(.)


def _atlas_cell_index():
    """id -> first flattened cell; fans 3 views, crew 1 view."""
    cell0, k = [], 0
    for fid in FAN_IDS:
        cell0.append(k)
        k += len(ATLAS_FRAMES) * (1 if fid.get("crew") else len(ATLAS_VIEWS))
    return cell0, k


def _u8(a):
    return np.clip(np.rint(a * 255.0), 0, 255).astype(np.uint8)


def _finish_cell(rgb, alpha):
    """Straight RGB + alpha float cell -> dilated uint8 RGBA."""
    rgb = _dilate(rgb, alpha, iters=4)
    return np.concatenate([_u8(rgb), _u8(alpha)[..., None]], 2)


def _preview_sheet(cells, path, cols=10, scale=2, seed=3):
    """Recolour cells with the runtime formula R^2 (G shirt + B skin + (1-G-B) other) and lay them
    out on a seat-coloured background. cells: list of (H, W, 4) float RGBA (atlas A encoding)."""
    rr = random.Random(seed)
    shirts = [(0.85, 0.2, 0.1), (1.0, 0.5, 0.1), (0.95, 0.95, 0.93), (0.08, 0.08, 0.1), (0.1, 0.15, 0.4),
              (0.5, 0.5, 0.52), (0.85, 0.75, 0.2), (0.15, 0.4, 0.25), (0.6, 0.05, 0.08), (0.3, 0.55, 0.85)]
    skins = [(0.93, 0.75, 0.62), (0.80, 0.58, 0.42), (0.62, 0.42, 0.28), (0.42, 0.27, 0.17), (0.27, 0.17, 0.11)]
    # atlas A has one "other" channel for pants + hair + shoes, so it takes dark neutrals (dark denim,
    # black, charcoal, brown) that read as both trousers and hair
    others = [(0.06, 0.06, 0.07), (0.10, 0.12, 0.18), (0.13, 0.11, 0.09), (0.20, 0.19, 0.18), (0.09, 0.08, 0.10),
              (0.16, 0.13, 0.10)]
    h, w = cells[0].shape[:2]
    rows = (len(cells) + cols - 1) // cols
    bg = np.array(lin((0.20, 0.21, 0.24)), np.float32)
    out = np.tile(bg, (rows * h, cols * w, 1)).astype(np.float32)
    for k, c in enumerate(cells):
        R, G, B, A = c[..., 0], c[..., 1], c[..., 2], c[..., 3]
        sh, sk, ot = (np.array(lin(rr.choice(x)), np.float32) for x in (shirts, skins, others))
        col = (R * R * 1.6)[..., None] * (G[..., None] * sh + B[..., None] * sk +
                                          np.clip(1 - G - B, 0, 1)[..., None] * ot)
        a = (A > 0.5).astype(np.float32)[..., None]
        r0, c0 = (k // cols) * h, (k % cols) * w
        out[r0:r0 + h, c0:c0 + w] = out[r0:r0 + h, c0:c0 + w] * (1 - a) + col * a
    out = np.where(out <= 0.0031308, out * 12.92, 1.055 * np.power(np.clip(out, 0, None), 1 / 2.4) - 0.055)
    out = np.repeat(np.repeat(out, scale, 0), scale, 1)
    H, W = out.shape[:2]
    im = bpy.data.images.new("__sheet", W, H, alpha=True)
    im.colorspace_settings.name = "Non-Color"
    rgba = np.concatenate([np.clip(out, 0, 1), np.ones((H, W, 1), np.float32)], 2)
    im.pixels.foreach_set(np.ascontiguousarray(rgba[::-1], np.float32).ravel())
    im.filepath_raw = path
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)
    log("wrote", path)


def build_crowd_atlas():
    """Render the Living Bowl crowd atlases from the player rig (see the CROWD ATLAS notes above).
    Env HH_ATLAS_QUICK=1: a subset of frames/views, preview sheet only (no client files written)."""
    t0 = time.time()
    quick = os.environ.get("HH_ATLAS_QUICK") == "1"
    reset_scene()
    PR, base = _atlas_import_rig()
    for b in base.data.bones:
        b.inherit_scale = "NONE"
    for n in PR.MESH_NAMES:
        ob = bpy.data.objects.get(n)
        if ob is not None:
            ob.hide_render = True
    wardrobe = load_or_build_wardrobe(PR, base)
    for ob, _ in wardrobe.values():
        ob.hide_render = True
    poles = _calibrate_poles(base, PR)
    mats = _atlas_materials(PR)
    dummy = bpy.data.materials.new("AtlasSlot")
    for ob in list(bpy.data.objects):
        if ob.type == "MESH" and len(ob.data.materials) == 0:
            ob.data.materials.append(dummy)

    n = len(FAN_IDS)
    cam, fwd, upv, lights = _atlas_scene(n)
    sc = bpy.context.scene
    fans = []
    for i, fid in enumerate(FAN_IDS):
        f = _AtlasFan(i, fid, base, wardrobe, poles)
        d = (i % 3) * 4.0
        f.arm.location = Vector(((i - (n - 1) / 2) * CELL_M[0], 0.0, 0.0)) + fwd * d
        f.arm.scale = (f.s, f.s, f.s)
        for ob, _ in f.objs:
            for sl in ob.material_slots:
                sl.link = "OBJECT"
        fans.append(f)
    log(f"atlas scene ready {time.time() - t0:.1f}s")

    def set_pass(name):
        for f in fans:
            key = name if not (name == "m2" and f.idx % 2) else "m2o"
            for ob, cat in f.objs:
                m = mats[key].get(cat) or mats[key]["shirt"]
                for sl in ob.material_slots:
                    sl.material = m
        luma = name == "luma"
        for lo, _, _ in lights:
            lo.hide_render = not luma
        bg = sc.world.node_tree.nodes["Background"]
        bg.inputs[0].default_value = (0.05, 0.05, 0.056, 1.0) if luma else (0, 0, 0, 1)
        for attr, val in (("taa_render_samples", 48 if luma else 16), ("use_raytracing", luma),
                          ("use_fast_gi", luma), ("use_shadows", luma)):
            try:
                setattr(sc.eevee, attr, val)
            except Exception:
                pass

    frames = list(range(len(ATLAS_FRAMES)))
    views = list(range(len(ATLAS_VIEWS)))
    if quick:
        frames = [int(x) for x in os.environ.get("HH_ATLAS_FRAMES", "0,2,4,5,7,10,12,13").split(",")]
        views = [int(x) for x in os.environ.get("HH_ATLAS_VIEWS", "0,2").split(",")]
    cell0, ncells = _atlas_cell_index()
    Wc, Hc = CELL_HI[0] * ATLAS_SS, CELL_HI[1] * ATLAS_SS
    hw, hh = CELL_HI
    A_hi = np.zeros((ATLAS_SIZE, ATLAS_SIZE, 4), np.uint8)
    A_lo = np.zeros((ATLAS_SIZE // 2, ATLAS_SIZE // 2, 4), np.uint8)
    B_hi = np.zeros((ATLAS_SIZE // 2, ATLAS_SIZE // 2, 4), np.uint8)
    B_lo = np.zeros((ATLAS_SIZE // 4, ATLAS_SIZE // 4, 4), np.uint8)
    N_img = np.zeros((NEAR_SIZE[1], NEAR_SIZE[0], 4), np.uint8)
    anchors = [None] * ncells
    near_cells, near_anchors = {}, {}
    sheet = {}
    lum_stats = []
    exr = os.path.join(TEXDIR, "strip.exr")
    sc.render.filepath = exr
    half = CELL_M[1] * (0.5 - CELL_PIVOT[1])
    v_bottom = half - CELL_M[1] * 0.5
    nrend = 0
    for vi in views:
        phi = -math.radians(ATLAS_VIEWS[vi])
        for f in fans:
            f.arm.rotation_euler = (0.0, 0.0, phi)
        _aim_lights(lights, phi)
        for fr in frames:
            t1 = time.time()
            for f in fans:
                f.pose(fr)
            bpy.context.view_layer.update()
            anc = []
            for i, f in enumerate(fans):
                row = []
                for p in f.anchors_world():
                    u = (p.x - cam.location.x) / (n * CELL_M[0]) + 0.5
                    row += [float(np.clip(u * n - i, 0.0, 1.0)), float(np.clip((p.dot(upv) - v_bottom) / CELL_M[1], 0.0, 1.0))]
                anc.append(row)
            px = {}
            for pname in ("luma", "m1", "m2"):
                set_pass(pname)
                bpy.ops.render.render(write_still=True)
                px[pname] = _read_exr(exr)
                nrend += 1
            L, M1, M2 = px["luma"], px["m1"], px["m2"]
            for i, f in enumerate(fans):
                crew = f.fid.get("crew")
                if crew and vi != 0:
                    continue
                sl = np.s_[:, i * Wc:(i + 1) * Wc]
                l, m1, m2 = L[sl], M1[sl], M2[sl]
                a_l, a_1, a_2 = l[..., 3], m1[..., 3], m2[..., 3]
                # ownership: m2 blue = odd-fan parity (removes neighbours' limbs crossing the cell edge)
                odd = np.clip(m2[..., 2] / np.maximum(a_2, 1e-6), 0, 1)
                own = odd if i % 2 else 1.0 - odd
                own = np.where(a_2 > 1e-4, own, 1.0)
                alpha = np.clip(a_l * own, 0, 1)
                lum = (l[..., :3] @ np.array([0.2126, 0.7152, 0.0722], np.float32)) / np.maximum(a_l, 1e-6)
                lum = np.clip(lum * LUMA_K, 0, 1)
                s1 = m1[..., :3] / np.maximum(a_1, 1e-6)[..., None]
                s2 = m2[..., :3] / np.maximum(a_2, 1e-6)[..., None]
                # straight channels at render res: R-lum (linear, sqrt applied after filtering), shirt, skin, pants, hair, prop
                ch = np.stack([lum, s1[..., 1], s1[..., 2], s1[..., 0], s2[..., 0], s2[..., 1], alpha], -1).astype(np.float32)
                ch[..., :6] = np.clip(ch[..., :6], 0, 1)
                if alpha.max() > 0.5:
                    m = (alpha > 0.9) & (s1[..., 1] > 0.9)
                    if m.any():
                        lum_stats.append((float(np.median(lum[m])), float(np.percentile(lum[m], 90))))

                def enc_A(c):
                    return np.concatenate([np.sqrt(c[..., 0:1]), c[..., 1:3]], -1), c[..., 6]

                def enc_B(c):
                    return c[..., 3:6], c[..., 6]

                hi = _premul_down(ch, 6, _box2)
                lo = _premul_down(hi, 6, _box2)
                lo2 = _premul_down(lo, 6, _box2)
                k = cell0[i] + fr * (1 if crew else len(ATLAS_VIEWS)) + (0 if crew else vi)
                anchors[k] = anc[i]
                col_, row_ = k % ATLAS_COLS, k // ATLAS_COLS
                rgb, a = enc_A(hi)
                A_hi[row_ * hh:(row_ + 1) * hh, col_ * hw:(col_ + 1) * hw] = _finish_cell(rgb, a)
                rgb, a = enc_A(lo)
                A_lo[row_ * hh // 2:(row_ + 1) * hh // 2, col_ * hw // 2:(col_ + 1) * hw // 2] = _finish_cell(rgb, a)
                rgb, a = enc_B(lo)
                B_hi[row_ * hh // 2:(row_ + 1) * hh // 2, col_ * hw // 2:(col_ + 1) * hw // 2] = _finish_cell(rgb, a)
                rgb, a = enc_B(lo2)
                B_lo[row_ * hh // 4:(row_ + 1) * hh // 4, col_ * hw // 4:(col_ + 1) * hw // 4] = _finish_cell(rgb, a)
                if quick or fr in (0, 2, 7, 10, 12, 13, 15) and vi == 0 or (fr == 4 and vi == 1):
                    rgbA, aA = enc_A(hi)
                    sheet[(i, fr, vi)] = np.concatenate([rgbA, aA[..., None]], -1)
                if i in NEAR_IDS and fr in NEAR_FRAMES and vi in NEAR_VIEWS:
                    nc = _premul_down(ch, 6, lambda a_: _area_resize(a_, NEAR_CELL[1], NEAR_CELL[0]))
                    rgb, a = enc_A(nc)
                    cell_px = _finish_cell(rgb, a)
                    # crew ids are rendered from the front only: their near view slots all hold that render
                    for vj in (range(len(NEAR_VIEWS)) if crew else (NEAR_VIEWS.index(vi),)):
                        nk = (NEAR_IDS.index(i) * len(NEAR_FRAMES) + NEAR_FRAMES.index(fr)) * len(NEAR_VIEWS) + vj
                        ncol, nrow = nk % NEAR_COLS, nk // NEAR_COLS
                        N_img[nrow * NEAR_CELL[1]:(nrow + 1) * NEAR_CELL[1], ncol * NEAR_CELL[0]:(ncol + 1) * NEAR_CELL[0]] = cell_px
                        near_cells[nk] = [ncol, nrow]
                        near_anchors[nk] = anc[i]
            log(f"view {ATLAS_VIEWS[vi]} frame {ATLAS_FRAMES[fr]}: {time.time() - t1:.1f}s")
    luma_ref = float(np.median([a for a, _ in lum_stats])) if lum_stats else 0.45
    if lum_stats:
        p90 = float(np.median([b for _, b in lum_stats]))
        log(f"shirt luminance median {luma_ref:.3f}, p90 {p90:.3f} -> R {math.sqrt(p90):.3f}")
    os.makedirs(RENDERS, exist_ok=True)
    if quick:
        keys = sorted(sheet, key=lambda t: (t[1], t[2], t[0]))[:80]
        _preview_sheet([sheet[k] for k in keys], os.path.join(RENDERS, "crowd_atlas_quick.png"), cols=20,
                       scale=1 if len(keys) > 40 else 2)
    else:
        # 8 x 10 contact sheet: the 16 fans seated idle (front), seated leaning (35 deg), seated crossed
        # (front), standing (front),
        # then the 4 crew ids in 4 role poses
        fans_ = [i for i, d in enumerate(FAN_IDS) if not d.get("crew")]
        crew_ = [i for i, d in enumerate(FAN_IDS) if d.get("crew")]
        keys = [(i, 0, 0) for i in fans_] + [(i, 4, 1) for i in fans_] + [(i, 15, 0) for i in fans_] + \
               [(i, 7, 0) for i in fans_] + \
               [(i, f_, 0) for i in crew_ for f_ in (0, 2, 7, 12)]
        _preview_sheet([sheet[k] for k in keys if k in sheet], os.path.join(RENDERS, "crowd_atlas_preview.png"),
                       cols=8, scale=2)
    log(f"{nrend} renders, {time.time() - t0:.1f}s")
    if quick:
        return

    def save(name, arr, q=WEBP_Q):
        sz = _save_webp(os.path.join(OUT, name), arr.astype(np.float32) / 255.0, q)
        log(f"{name}: {arr.shape[1]}x{arr.shape[0]} {sz / 1e6:.2f} MB")

    save("crowd_atlas_hi.webp", A_hi)
    save("crowd_atlas_lo.webp", A_lo)
    save("crowd_atlasB_hi.webp", B_hi)
    save("crowd_atlasB_lo.webp", B_lo, 80)       # mask-only page: q80 keeps it inside the 0.25 MB budget
    save("crowd_near.webp", N_img)
    nn = len(NEAR_IDS) * len(NEAR_FRAMES) * len(NEAR_VIEWS)
    man = {
        "version": 3, "cols": ATLAS_COLS, "size": [ATLAS_SIZE, ATLAS_SIZE], "cell": list(CELL_HI),
        "metres": list(CELL_M), "pivot": list(CELL_PIVOT), "views": ATLAS_VIEWS, "pitchDeg": ATLAS_PITCH,
        "standDrop": STAND_DROP, "lumaRef": round(luma_ref, 4),
        "frames": ATLAS_FRAMES,
        "ids": [{"key": fid["key"], "crew": fid.get("crew"), "views": 1 if fid.get("crew") else len(ATLAS_VIEWS),
                 "scale": round(BODIES[fid["body"]]["s"] / 0.885, 3), "cell0": cell0[i]} for i, fid in enumerate(FAN_IDS)],
        "cells": [[k % ATLAS_COLS, k // ATLAS_COLS] for k in range(ncells)],
        "anchors": [[round(x, 4) for x in a] for a in anchors],
        "channels": {"A": "R = sqrt(luminance at albedo 0.6), G = shirt/prop weight, B = skin weight, A = alpha",
                     "B": "R = pants weight, G = hair/hat weight, B = towel/foam-finger prop weight, A = alpha"},
        "lo": {"file": "crowd_atlas_lo.webp", "size": [ATLAS_SIZE // 2] * 2, "cell": [hw // 2, hh // 2]},
        "B": {"hi": "crowd_atlasB_hi.webp", "lo": "crowd_atlasB_lo.webp", "size": [ATLAS_SIZE // 2, ATLAS_SIZE // 4],
              "cell": [hw // 2, hh // 2, hw // 4, hh // 4]},
        "index": "cell = ids[id].cell0 + frame * ids[id].views + view; cells[] are [col, row] from the image top-left",
        "viewSign": "view k = camera yawed +views[k] deg toward the fan's left (three +x of a fan facing +z at ry = 0); mirror u for the right side",
        "anchorsSpace": "cell UV, u right, v up from the cell bottom: [wristL u, v, wristR u, v, head u, v]",
        "near": {"file": "crowd_near.webp", "cols": NEAR_COLS, "size": list(NEAR_SIZE), "cell": list(NEAR_CELL),
                 "ids": NEAR_IDS, "frames": NEAR_FRAMES, "views": [ATLAS_VIEWS[v] for v in NEAR_VIEWS],
                 "index": "(idIndex * frames + frameIndex) * views + viewIndex",
                 "cells": [near_cells[k] for k in range(nn)], "anchors": [[round(x, 4) for x in near_anchors[k]] for k in range(nn)]},
    }
    with open(os.path.join(OUT, "crowd_atlas.json"), "w") as fh:
        json.dump(man, fh, separators=(",", ":"))
    log(f"crowd_atlas.json: {ncells} cells, near {nn}")


# =============================================================================== HOOP
def torus(mb, c, R, r, nu, nv, m, axis_z=True):
    c = Vector(c)
    grid = []
    for i in range(nu):
        a = 2 * math.pi * i / nu
        ca, sa = math.cos(a), math.sin(a)
        row = []
        for j in range(nv):
            bb = 2 * math.pi * j / nv
            rr = R + r * math.cos(bb)
            row.append(mb.add_v(c + Vector((rr * ca, rr * sa, r * math.sin(bb)))))
        grid.append(row)
    for i in range(nu):
        a = 2 * math.pi * (i + 0.5) / nu
        for j in range(nv):
            idx = [grid[i][j], grid[(i + 1) % nu][j], grid[(i + 1) % nu][(j + 1) % nv], grid[i][(j + 1) % nv]]
            bb = 2 * math.pi * (j + 0.5) / nv
            want = Vector((math.cos(a) * math.cos(bb), math.sin(a) * math.cos(bb), math.sin(bb)))
            mb.face_auto(idx, want, None, m)


def build_net(mat):
    radii = [0.232, 0.200, 0.173, 0.153, 0.141, 0.135]
    zs = [-0.025, -0.112, -0.197, -0.280, -0.360, -0.438]
    NJ = 12

    def node(k, j):
        th = (j + 0.5 * k) * 2 * math.pi / NJ
        return Vector((radii[k] * math.cos(th), radii[k] * math.sin(th), zs[k]))

    mb = MB()
    RC = 0.0042

    def strand(A, B, sag=0.006, out=0.006):
        mid = (A + B) / 2
        rad = Vector((mid.x, mid.y, 0)).normalized()
        mid = mid + rad * out + Vector((0, 0, -sag))
        mb.tube([A, mid, B], [RC, RC * 1.05, RC], 4, 0)

    for k in range(5):
        for j in range(NJ):
            strand(node(k, j), node(k + 1, j))
            strand(node(k, j), node(k + 1, (j - 1) % NJ))
    for j in range(NJ):
        A, B = node(5, j), node(5, (j + 1) % NJ)
        mid = (A + B) / 2
        rad = Vector((mid.x, mid.y, 0)).normalized()
        mb.tube([A, mid - rad * 0.006 + Vector((0, 0, -0.035)), B], [RC, RC, RC], 4, 0)
    # loops over the rim hooks
    for j in range(NJ):
        n0 = node(0, j)
        rad = Vector((n0.x, n0.y, 0)).normalized()
        hook = rad * 0.2385 + Vector((0, 0, -0.016))
        pts = [n0, hook - rad * 0.010 + Vector((0, 0, 0.004)), hook + Vector((0, 0, 0.014)),
               hook + rad * 0.010 + Vector((0, 0, 0.004)), n0 + rad * 0.004]
        mb.tube(pts, [RC] * 5, 4, 0)
    # knots
    for k in range(1, 6):
        for j in range(NJ):
            p = node(k, j)
            e = 0.0075
            O = [p + Vector((e, 0, 0)), p + Vector((-e, 0, 0)), p + Vector((0, e, 0)), p + Vector((0, -e, 0)),
                 p + Vector((0, 0, e)), p + Vector((0, 0, -e))]
            ids = [mb.add_v(o) for o in O]
            for a_, b_ in ((0, 2), (2, 1), (1, 3), (3, 0)):
                for c_ in (4, 5):
                    tri = [ids[a_], ids[b_], ids[c_]]
                    cen = (O[a_] + O[b_] + O[c_]) / 3 - p
                    mb.face_auto(tri, cen, None, 0)
    ob = mb.build("Net", [mat], sharp=None, loc=(0, 0, 3.05))
    co = np.array([v.co[:] for v in ob.data.vertices], np.float64)
    t = np.clip((-0.025 - co[:, 2]) / 0.455, 0, 1)
    sw = co.copy()
    sc = 1 - 0.32 * t ** 1.2
    sw[:, 0] *= sc
    sw[:, 1] *= sc
    sw[:, 2] -= 0.09 * t ** 1.4
    sy = co.copy()
    sy[:, 0] -= 0.12 * t ** 1.6
    sy[:, 2] += 0.03 * t * t
    ob.shape_key_add(name="Basis")
    for name, arr in (("swish", sw), ("sway", sy)):
        kb = ob.shape_key_add(name=name, from_mix=False)
        kb.data.foreach_set("co", arr.astype(np.float32).ravel())
    return ob


def build_hoop():
    reset_scene()
    # textures
    bcv = Canvas(512, 272, 0, 1.32, 0, 0.70, bg=RED)
    bcv.paint(np.ones((272, 512)), lerp3((0.55, 0.04, 0.02), ORANGE, np.clip(bcv.gy / 0.7, 0, 1) * np.ones((1, 512))))
    bcv.rect(0, 0.05, 1.32, 0.07, WHITE)
    bcv.rect(0, 0.63, 1.32, 0.65, WHITE)
    # monogram in a navy plate on the left, wordmark fitted to the rest (they overlapped before)
    bcv.poly([(0.07, 0.16), (0.42, 0.16), (0.46, 0.54), (0.11, 0.54)], NAVY)
    bcv.text_fit("HH", 0.22, 0.265, 0.35, 0.30, WHITE, italic=0.22, bold=0.02)
    bcv.text_fit("HEAT", 0.30, 0.875, 0.35, 0.78, WHITE, italic=0.2, bold=0.02)
    base_img = save_tex("BaseLEDTex", bcv.rgb, quality=90)
    scv = Canvas(512, 202, 0, 0.62, 0, 0.245, bg=(0.01, 0.01, 0.01))

    def seven(cv, ch, x0, y0, w, h, t, on, off):
        segs = {"a": ((x0, y0 + h), (x0 + w, y0 + h)), "d": ((x0, y0), (x0 + w, y0)),
                "g": ((x0, y0 + h / 2), (x0 + w, y0 + h / 2)), "f": ((x0, y0 + h / 2), (x0, y0 + h)),
                "b": ((x0 + w, y0 + h / 2), (x0 + w, y0 + h)), "e": ((x0, y0), (x0, y0 + h / 2)),
                "c": ((x0 + w, y0), (x0 + w, y0 + h / 2))}
        lit = {"2": "abged", "4": "fgbc", "1": "bc", "0": "abcdef", ":": ""}[ch]
        for name, ((ax, ay), (bx, by)) in segs.items():
            col = on if name in lit else off
            if ay == by:
                pts = [(ax + t * 0.6, ay), (ax + t, ay + t / 2), (bx - t, by + t / 2), (bx - t * 0.6, by),
                       (bx - t, by - t / 2), (ax + t, ay - t / 2)]
            else:
                pts = [(ax, ay + t * 0.6), (ax + t / 2, ay + t), (bx + t / 2, by - t), (bx, by - t * 0.6),
                       (bx - t / 2, by - t), (ax - t / 2, ay + t)]
            cv.poly(pts, col)

    for k, ch in enumerate("24"):
        seven(scv, ch, 0.165 + k * 0.17, 0.035, 0.12, 0.175, 0.022, (1.0, 0.08, 0.04), (0.10, 0.02, 0.02))
    shot_img = save_tex("ShotClockFaceTex", scv.rgb, quality=92)

    M_glass = make_mat("Glass", (0.82, 0.90, 0.94), 0.03, alpha=0.18, double=True)
    M_frame = make_mat("BoardFrame", (0.97, 0.97, 0.96), 0.35)
    M_pad = make_mat("Pad", (0.07, 0.09, 0.22), 0.55)
    M_steel = make_mat("Steel", (0.20, 0.21, 0.23), 0.4, metal=0.85)
    M_rim = make_mat("Rim", (0.96, 0.33, 0.06), 0.32, metal=0.7)
    M_net = make_mat("Net", (0.97, 0.97, 0.96), 0.9)
    M_led = make_mat("BaseLED", (1, 1, 1), 0.35, tex=base_img, emit_tex=base_img, emit_strength=1.6)
    M_hous = make_mat("ShotClockHousing", (0.03, 0.03, 0.035), 0.4)
    # backboard edge light: dark when idle; the runtime raises the emissive on a buzzer
    M_blight = make_mat("BoardLight", (0.07, 0.03, 0.03), 0.35, emit_color=(1.0, 0.10, 0.05), emit_strength=0.0)
    M_face = make_mat("ShotClockFace", (1, 1, 1), 0.2, tex=shot_img, emit_tex=shot_img, emit_strength=2.0)

    BX0, BX1 = 0.375, 0.400
    BY, BZ0, BZ1 = 0.915, 2.90, 3.97
    RIMZ = 3.05
    # backboard glass
    gb = MB()
    gb.box((BX0, -BY, BZ0), (BX1, BY, BZ1), 0)
    gb.build("Backboard", [M_glass], sharp=30)

    # board frame (wave 2): extruded aluminium channel round the glass (front lip, edge band, rear
    # lip), a thin edge-light strip inside the front lip (BoardLight, off by default; the runtime
    # lights it red on a buzzer), the painted border + shooting square inset from the lip, a rear
    # tube frame with corner gussets and glass clamps, the wrap-around bottom pad with side returns
    # and stitched seams, mounting plate and spring housing.
    bf = MB()   # 0 BoardFrame paint, 1 Steel, 2 Pad, 3 BoardLight, 4 seam / rubber (ShotClockHousing)
    LIP, LED_W, EDGE = 0.010, 0.012, 0.014
    xf = BX0 - 0.008                                           # front face of the channel
    # edge band (outer faces of the channel)
    bf.box((xf, -BY - EDGE, BZ1), (BX1 + 0.012, BY + EDGE, BZ1 + EDGE), 1)
    bf.box((xf, -BY - EDGE, BZ0 - EDGE), (BX1 + 0.012, BY + EDGE, BZ0), 1)
    for sgn in (-1, 1):
        y0_, y1_ = sorted((sgn * BY, sgn * (BY + EDGE)))
        bf.box((xf, y0_, BZ0), (BX1 + 0.012, y1_, BZ1), 1)
    # front lip (steel) and the edge-light strip just inside it
    for w0, w1, m in ((0.0, LIP, 1), (LIP, LIP + LED_W, 3)):
        x0_, x1_ = (xf, BX0) if m == 1 else (BX0 - 0.003, BX0)
        bf.box((x0_, -BY, BZ1 - w1), (x1_, BY, BZ1 - w0), m, skip=("+x",))
        bf.box((x0_, -BY, BZ0 + w0), (x1_, BY, BZ0 + w1), m, skip=("+x",))
        for sgn in (-1, 1):
            ya, yb = sorted((sgn * (BY - w0), sgn * (BY - w1)))
            bf.box((x0_, ya, BZ0 + w1), (x1_, yb, BZ1 - w1), m, skip=("+x",))
    # rear lip
    RL = 0.030
    bf.box((BX1, -BY, BZ1 - RL), (BX1 + 0.012, BY, BZ1), 1, skip=("-x",))
    bf.box((BX1, -BY, BZ0), (BX1 + 0.012, BY, BZ0 + RL), 1, skip=("-x",))
    for sgn in (-1, 1):
        ya, yb = sorted((sgn * BY, sgn * (BY - RL)))
        bf.box((BX1, ya, BZ0 + RL), (BX1 + 0.012, yb, BZ1 - RL), 1, skip=("-x",))
    # painted border + shooting square, front and back, inset from the lip
    ins = LIP + LED_W + 0.004
    for xx, want in ((BX0 - 0.0006, (-1, 0, 0)), (BX1 + 0.0006, (1, 0, 0))):
        def rect(y0, z0, y1, z1, xx=xx, want=want):
            bf.poly([(xx, y0, z0), (xx, y1, z0), (xx, y1, z1), (xx, y0, z1)], None, 0, want)
        bw = 0.05
        ey, z0e, z1e = BY - ins, BZ0 + ins, BZ1 - ins
        rect(-ey, z1e - bw, ey, z1e)
        rect(-ey, z0e, ey, z0e + bw)
        rect(-ey, z0e + bw, -ey + bw, z1e - bw)
        rect(ey - bw, z0e + bw, ey, z1e - bw)
        sq_y, sq0, sq1 = 0.295, 3.00, 3.45
        rect(-sq_y, sq0, sq_y, sq0 + bw)
        rect(-sq_y, sq1 - bw, sq_y, sq1)
        rect(-sq_y, sq0 + bw, -sq_y + bw, sq1 - bw)
        rect(sq_y - bw, sq0 + bw, sq_y, sq1 - bw)
    # rear tube frame on the back of the glass: perimeter + centre post, corner gussets, clamps
    xr0, xr1 = BX1 + 0.012, BX1 + 0.050
    ty, tz0, tz1 = BY - 0.06, BZ0 + 0.10, BZ1 - 0.06
    bf.beam((xr0 + 0.019, -ty, tz1), (xr0 + 0.019, ty, tz1), 0.038, 0.038, 1, up=(1, 0, 0), ends=True)
    bf.beam((xr0 + 0.019, -ty, tz0), (xr0 + 0.019, ty, tz0), 0.038, 0.038, 1, up=(1, 0, 0), ends=True)
    for yy in (-ty, 0.0, ty):
        bf.beam((xr0 + 0.019, yy, tz0 + 0.019), (xr0 + 0.019, yy, tz1 - 0.019), 0.038, 0.038, 1, up=(1, 0, 0))
    for sy in (-1, 1):
        for zz, sz in ((tz0, 1), (tz1, -1)):
            bf.poly([(xr1, sy * ty, zz + sz * 0.019), (xr1, sy * (ty - 0.16), zz + sz * 0.019),
                     (xr1, sy * ty, zz + sz * 0.17)], None, 1, (1, 0, 0))
            bf.poly([(xr1, sy * ty, zz + sz * 0.019), (xr1, sy * (ty - 0.16), zz + sz * 0.019),
                     (xr1, sy * ty, zz + sz * 0.17)], None, 1, (-1, 0, 0))
    for yy in (-BY + 0.25, 0.0, BY - 0.25):
        for zz in (BZ1 - 0.004, BZ0 + RL + 0.004):
            bf.box((BX1 + 0.012, yy - 0.04, zz - 0.022), (BX1 + 0.030, yy + 0.04, zz), 1)
    # wrap-around bottom pad (front, underside, back) with side returns up 0.40 m; stitched seams
    pd_x0, pd_x1 = BX0 - 0.052, BX1 + 0.052
    pcx = (pd_x0 + pd_x1) / 2
    bf.stamp(bevel_box_tpl(pd_x1 - pd_x0, 2 * (BY + 0.05), 0.080, 0.026, 3, 2),
             Matrix.Translation((pcx, 0, BZ0 - 0.015)))
    for sgn in (-1, 1):
        bf.stamp(bevel_box_tpl(pd_x1 - pd_x0, 0.070, 0.42, 0.026, 3, 2),
                 Matrix.Translation((pcx, sgn * (BY + 0.012), BZ0 + 0.18)))
        # vertical seam on the front of each side return
        bf.box((pd_x0 - 0.003, sgn * (BY + 0.012) - 0.004, BZ0 + 0.03), (pd_x0 + 0.002, sgn * (BY + 0.012) + 0.004, BZ0 + 0.36), 4)
    # horizontal stitched seams along the front and back faces of the bottom pad
    for xx0, xx1 in ((pd_x0 - 0.003, pd_x0 + 0.002), (pd_x1 - 0.002, pd_x1 + 0.003)):
        bf.box((xx0, -BY - 0.01, BZ0 - 0.019), (xx1, BY + 0.01, BZ0 - 0.011), 4)
    bf.box((BX0 - 0.022, -0.09, 2.935), (BX0, 0.09, 3.13), 1)              # mounting plate
    bf.box((0.29, -0.065, 2.955), (BX0 - 0.022, 0.065, 3.035), 1)            # spring housing
    for sgn in (-1, 1):
        for zz in (2.965, 3.10):
            bf.tube([(BX0 - 0.022, sgn * 0.065, zz), (BX0 - 0.034, sgn * 0.065, zz)], [0.009, 0.009], 6, 1, cap0=True)
    bf.build("BoardFrame", [M_frame, M_steel, M_pad, M_blight, M_hous], sharp=35)

    # rim (origin at the hinge where the flange meets the board mount)
    H = Vector((0.352, 0.0, 3.068))
    rm = MB()
    torus(rm, (0, 0, RIMZ), 0.2385, 0.0088, 48, 8, 0)
    for j in range(12):
        a = (j + 0.5) * 2 * math.pi / 12
        p = Vector((0.2385 * math.cos(a), 0.2385 * math.sin(a), RIMZ - 0.016))
        tdir = Vector((-math.sin(a), math.cos(a), 0))
        rad = Vector((math.cos(a), math.sin(a), 0))
        pts = [p - tdir * 0.012 + Vector((0, 0, 0.012)), p - tdir * 0.010, p - rad * 0.003 + Vector((0, 0, -0.004)),
               p + tdir * 0.010, p + tdir * 0.012 + Vector((0, 0, 0.012))]
        rm.tube(pts, [0.0028] * 5, 5, 0)
    rm.box((0.238, -0.08, 3.040), (0.355, 0.08, 3.066), 0)                     # flange
    for sgn in (-1, 1):
        a = math.radians(sgn * 38)
        p_ring = Vector((0.2385 * math.cos(a), 0.2385 * math.sin(a), RIMZ - 0.007))
        rm.beam(p_ring, (0.262, sgn * 0.055, 3.040), 0.014, 0.012, 0)
    rm.obox((0.30, 0, 3.030), (0.05, 0, 0), (0, 0.006, 0), (0, 0, 0.012), 0)  # gusset
    for q in range(len(rm.V)):
        x, y, z = rm.V[q]
        rm.V[q] = (x - H.x, y - H.y, z - H.z)
    rm.build("Rim", [M_rim], sharp=50, loc=H)

    build_net(M_net)

    # stanchion (wave 2 padding detail): rubber kick strip, quilted base body with panel seams and a
    # bezel round the LED, separate top cushion, padded post with a base collar, stitched bands and a
    # rear closure seam, a padded sleeve over the arm block and the lower boom with strap bands;
    # steel arm truss and board support frame above
    sn = MB()   # 0 Steel, 1 Pad, 2 seam / rubber (ShotClockHousing)
    BX_0, BX_1, BW = 2.55, 4.05, 0.78
    sn.box((BX_0 - 0.012, -BW - 0.012, 0.0), (BX_1 + 0.012, BW + 0.012, 0.07), 2, skip=("-z",))
    sn.stamp(bevel_box_tpl(BX_1 - BX_0, 2 * BW, 0.93, 0.05, 2, 1), Matrix.Translation(((BX_0 + BX_1) / 2, 0, 0.07 + 0.465)))
    sn.stamp(bevel_box_tpl(BX_1 - BX_0 - 0.012, 2 * BW - 0.012, 0.03, 0.012, 1, 2), Matrix.Translation(((BX_0 + BX_1) / 2, 0, 1.005)))
    sn.stamp(bevel_box_tpl(BX_1 - BX_0, 2 * BW, 0.15, 0.065, 3, 1), Matrix.Translation(((BX_0 + BX_1) / 2, 0, 1.075)))
    for sgn in (-1, 1):                 # side panel seams (3 panels per side)
        yy = sgn * BW
        for xx in (3.05, 3.55):
            ya, yb = sorted((yy, yy + sgn * 0.004))
            sn.box((xx - 0.007, ya, 0.11), (xx + 0.007, yb, 0.96), 2, skip=("-y",) if sgn > 0 else ("+y",))
    sn.box((BX_1, -0.008, 0.11), (BX_1 + 0.004, 0.008, 0.96), 2, skip=("-x",))       # rear closure
    for yy in (-0.70, 0.70):            # front panel seams outside the LED
        sn.box((BX_0 - 0.004, yy - 0.007, 0.11), (BX_0, yy + 0.007, 0.96), 2, skip=("+x",))
    # LED bezel
    for (ya, yb, za, zb) in ((-0.69, 0.69, 0.19, 0.22), (-0.69, 0.69, 0.92, 0.95), (-0.69, -0.66, 0.22, 0.92), (0.66, 0.69, 0.22, 0.92)):
        sn.box((BX_0 - 0.012, ya, za), (BX_0, yb, zb), 2, skip=("+x",))
    # post: collar, padded post, stitched bands, rear closure seam
    sn.stamp(bevel_box_tpl(0.62, 0.66, 0.11, 0.045, 2, 1), Matrix.Translation((3.50, 0, 1.20)))
    sn.stamp(bevel_box_tpl(0.46, 0.50, 1.45, 0.05, 2, 1), Matrix.Translation((3.50, 0, 1.15 + 0.70)))
    for zz in (1.68, 2.18):
        sn.stamp(bevel_box_tpl(0.468, 0.508, 0.014, 0.052, 1, 2), Matrix.Translation((3.50, 0, zz)))
    sn.box((3.73, -0.009, 1.27), (3.734, 0.009, 2.55), 2, skip=("-x",))
    # arm block (steel) with a padded sleeve over its lower half
    sn.box((3.35, -0.16, 2.55), (3.65, 0.16, 4.05), 0)
    sn.stamp(bevel_box_tpl(0.40, 0.42, 0.80, 0.05, 2, 1), Matrix.Translation((3.50, 0, 2.95)))
    sn.stamp(bevel_box_tpl(0.408, 0.428, 0.016, 0.052, 1, 2), Matrix.Translation((3.50, 0, 3.30)))
    # padded sleeve along the lower boom (first half from the post), two strap bands
    bp0, bp1 = Vector((3.42, 0, 2.70)), Vector((1.00, 0, 3.72))
    bd = bp1 - bp0
    rotB = Matrix.Rotation(math.atan2(-bd.z, bd.x), 4, "Y")
    t0_, t1_ = 0.10, 0.52
    mid = bp0 + bd * ((t0_ + t1_) / 2)
    sn.stamp(bevel_box_tpl(bd.length * (t1_ - t0_), 0.27, 0.23, 0.05, 2, 1), Matrix.Translation(mid) @ rotB)
    for tt in (0.20, 0.42):
        sn.stamp(bevel_box_tpl(0.035, 0.278, 0.238, 0.052, 1, 2), Matrix.Translation(bp0 + bd * tt) @ rotB)
    sn.beam((3.50, 0, 3.98), (0.50, 0, 3.80), 0.26, 0.16, 0, ends=True)
    sn.beam((3.42, 0, 2.70), (1.00, 0, 3.72), 0.16, 0.12, 0, ends=True)
    for x in (1.7, 2.6):
        z_top = 3.98 + (3.80 - 3.98) * (3.50 - x) / 3.0
        z_bot = 2.70 + (3.72 - 2.70) * (3.42 - x) / 2.42
        sn.beam((x, 0, z_bot), (x, 0, z_top), 0.08, 0.08, 0)
    for zz in (3.20, 3.80):
        sn.beam((0.47, -0.72, zz), (0.47, 0.72, zz), 0.06, 0.06, 0, ends=True)
    for yy in (-0.55, 0.55):
        sn.beam((0.47, yy, 3.08), (0.47, yy, 3.92), 0.06, 0.06, 0, ends=True)
    sn.beam((0.47, 0, 3.80), (0.52, 0, 3.80), 0.2, 0.2, 0, ends=True)
    for yy in (-0.55, 0.55):
        sn.beam((BX1, yy, 3.40), (0.44, yy, 3.40), 0.05, 0.05, 0, ends=True)
    sn.build("Stanchion", [M_steel, M_pad, M_hous], sharp=35)

    le = MB()
    xL = 2.55 - 0.003
    P = [(xL, 0.66, 0.22), (xL, -0.66, 0.22), (xL, -0.66, 0.92), (xL, 0.66, 0.92)]
    le.poly(P, [((0.66 - p[1]) / 1.32, (p[2] - 0.22) / 0.70) for p in P], 0, (-1, 0, 0))
    le.build("BaseLED", [M_led])

    sc = MB()
    sc.box((0.335, -0.34, 3.985), (0.445, 0.34, 4.27), 0, skip=())
    sc.box((0.37, -0.08, BZ1), (0.41, 0.08, 3.99), 0)
    sc.box((0.335, -0.34, 4.27), (0.445, 0.34, 4.285), 0)
    sc.build("ShotClock", [M_hous], sharp=30)
    sf = MB()
    for xx, sgn in ((0.335 - 0.0015, -1), (0.445 + 0.0015, 1)):
        P = [(xx, -0.31, 4.005), (xx, 0.31, 4.005), (xx, 0.31, 4.25), (xx, -0.31, 4.25)]
        uv = [(((0.31 - p[1]) / 0.62) if sgn < 0 else ((p[1] + 0.31) / 0.62), (p[2] - 4.005) / 0.245) for p in P]
        sf.poly(P, uv, 0, (sgn, 0, 0))
    sf.build("ShotClockFace", [M_face])
    export_glb("hoop.glb")


# =============================================================================== BALL
def hash01(a, b, c, k):
    h = (a * 73856093) ^ (b * 19349663) ^ (c * 83492791) ^ (k * 2654435761)
    h = (h & 0xFFFFFFFF).astype(np.uint64)
    h ^= h >> np.uint64(16)
    h = (h * np.uint64(0x7FEB352D)) & np.uint64(0xFFFFFFFF)
    h ^= h >> np.uint64(15)
    h = (h * np.uint64(0x846CA68B)) & np.uint64(0xFFFFFFFF)
    h ^= h >> np.uint64(16)
    return h.astype(np.float64) / 4294967296.0


def voronoi_f1(P, s, chunk=262144):
    N = P.shape[0]
    F1 = np.empty(N, np.float32)
    ID = np.empty(N, np.float32)
    for a in range(0, N, chunk):
        Q = P[a:a + chunk] / s
        B = np.floor(Q).astype(np.int64)
        best = np.full(len(Q), 9.0)
        bid = np.zeros(len(Q))
        for ox in (-1, 0, 1):
            for oy in (-1, 0, 1):
                for oz in (-1, 0, 1):
                    cx, cy, cz = B[:, 0] + ox, B[:, 1] + oy, B[:, 2] + oz
                    jx = 0.15 + 0.7 * hash01(cx, cy, cz, 1)
                    jy = 0.15 + 0.7 * hash01(cx, cy, cz, 2)
                    jz = 0.15 + 0.7 * hash01(cx, cy, cz, 3)
                    d = (Q[:, 0] - cx - jx) ** 2 + (Q[:, 1] - cy - jy) ** 2 + (Q[:, 2] - cz - jz) ** 2
                    msk = d < best
                    best = np.where(msk, d, best)
                    bid = np.where(msk, jx * 7.31 + jy * 3.17, bid)
        F1[a:a + chunk] = np.sqrt(best) * s
        ID[a:a + chunk] = bid % 1.0
    return F1, ID


def gen_ball(W=2048, H=1024):
    R = 0.12
    u = (np.arange(W) + 0.5) / W
    v = 1.0 - (np.arange(H) + 0.5) / H
    lon = u * 2 * math.pi
    lat = (v - 0.5) * math.pi
    cl = np.cos(lat)[:, None]
    Px = cl * np.cos(lon)[None, :]
    Py = cl * np.sin(lon)[None, :]
    Pz = np.sin(lat)[:, None] * np.ones((1, W))
    # channels: equator, meridian x=0, and two C-curves around +-X (closer to the meridian near the poles)
    d = np.minimum(np.abs(np.arcsin(np.clip(Pz, -1, 1))), np.abs(np.arcsin(np.clip(Px, -1, 1))))
    tt = np.arctan2(Pz, Py)
    rho = math.radians(62.5) - math.radians(12.5) * np.cos(2 * tt)
    for sgn in (1, -1):
        al = np.arccos(np.clip(sgn * Px, -1, 1))
        d = np.minimum(d, np.abs(al - rho))
    halfw = 0.027
    ink = 1.0 - smoothstep(halfw - 0.004, halfw + 0.003, d)
    groove = 1.0 - smoothstep(halfw * 0.4, halfw + 0.010, d)
    grime = 1.0 - smoothstep(halfw, halfw + 0.04, d)
    P = np.stack([Px, Py, Pz], -1).reshape(-1, 3)
    F1, ID = voronoi_f1(P, 0.0175)
    F1 = F1.reshape(H, W)
    ID = ID.reshape(H, W)
    peb = np.clip(1.0 - (F1 / (0.56 * 0.0175)) ** 2, 0, 1) ** 0.7
    peb *= (1.0 - groove)
    hgt = peb * 0.00018 - groove * 0.0007
    # printed stamp on one panel (tangent plane at lat 30, lon 0)
    D = np.array([math.cos(math.radians(30)), 0.0, math.sin(math.radians(30))])
    e1 = np.array([0.0, 1.0, 0.0])
    e2 = np.array([-math.sin(math.radians(30)), 0.0, math.cos(math.radians(30))])
    Pf = np.stack([Px, Py, Pz], -1)
    a_mm = (Pf @ e1) * R * 1000
    b_mm = (Pf @ e2) * R * 1000
    front = (Pf @ D) > 0.85
    stc = Canvas(512, 200, -36, 36, -14, 14, bg=(0, 0, 0), alpha=0.0)
    stc.text("HARDWOOD HEAT", 5.6, 0, 4.2, (1, 1, 1), bold=0.02, italic=0.12)
    stc.rect(-24, -0.9, 24, -0.4, (1, 1, 1))
    stc.text("OFFICIAL GAME BALL", 2.8, 0, -4.6, (1, 1, 1), bold=0.02)
    stc.text("HH", 3.4, 0, -10.0, (1, 1, 1), bold=0.02, italic=0.2)
    ix = np.clip(((a_mm + 36) / 72 * 512).astype(int), 0, 511)
    iy = np.clip(((14 - b_mm) / 28 * 200).astype(int), 0, 199)
    stamp = np.where(front & (np.abs(a_mm) < 36) & (np.abs(b_mm) < 14), stc.a[iy, ix], 0.0) * 0.85
    # albedo
    base = np.array([0.70, 0.31, 0.12])
    lf = 1 + 0.05 * np.sin(3.1 * Px + 1.3) * np.sin(2.7 * Py + 0.4) * np.sin(3.3 * Pz + 2.1)
    tone = (1 + 0.04 * (ID - 0.5)) * lf * (0.90 + 0.13 * peb) * (1 - 0.16 * grime * (1 - ink))
    col = base[None, None, :] * tone[..., None]
    col = col * (1 - ink[..., None]) + np.array([0.035, 0.03, 0.028]) * ink[..., None]
    col = col * (1 - stamp[..., None]) + np.array([0.05, 0.03, 0.02]) * stamp[..., None]
    # tangent-space normal map from the height field
    dxm = np.maximum(2 * math.pi * R * np.cos(lat) / W, 2 * math.pi * R * 0.02 / W)[:, None]
    dym = math.pi * R / H
    dhdu = (np.roll(hgt, -1, 1) - np.roll(hgt, 1, 1)) / (2 * dxm)
    dhdv = (np.roll(hgt, 1, 0) - np.roll(hgt, -1, 0)) / (2 * dym)
    dhdv[0] = 0
    dhdv[-1] = 0
    n = np.stack([-dhdu, -dhdv, np.ones_like(hgt)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return np.clip(col, 0, 1), n * 0.5 + 0.5


def build_ball():
    reset_scene()
    t0 = time.time()
    col, nrm = gen_ball()
    log("ball textures", round(time.time() - t0, 1), "s")
    cimg = save_tex("BallColor", col, quality=90)
    nimg = save_tex("BallNormal", nrm, noncolor=True, quality=95)
    M_ball = make_mat("BallLeather", (1, 1, 1), 0.62, tex=cimg, normal_tex=nimg, normal_strength=1.0)
    R = 0.12
    NU, NV = 64, 32
    mb = MB()
    grid = {}
    for k in range(1, NV):
        lat = -math.pi / 2 + math.pi * k / NV
        for i in range(NU + 1):
            lon = 2 * math.pi * i / NU
            grid[(k, i)] = mb.add_v((R * math.cos(lat) * math.cos(lon), R * math.cos(lat) * math.sin(lon), R * math.sin(lat)))

    def uv(k, i):
        return (i / NU, k / NV)

    for i in range(NU):
        sp = mb.add_v((0, 0, -R))
        idx = [sp, grid[(1, i + 1)], grid[(1, i)]]
        mb.face_auto(idx, (0, 0, -1), [((i + 0.5) / NU, 0.0), uv(1, i + 1), uv(1, i)])
        np_ = mb.add_v((0, 0, R))
        idx = [grid[(NV - 1, i)], grid[(NV - 1, i + 1)], np_]
        mb.face_auto(idx, (0, 0, 1), [uv(NV - 1, i), uv(NV - 1, i + 1), ((i + 0.5) / NU, 1.0)])
        for k in range(1, NV - 1):
            idx = [grid[(k, i)], grid[(k, i + 1)], grid[(k + 1, i + 1)], grid[(k + 1, i)]]
            cen = sum((Vector(mb.V[q]) for q in idx), Vector())
            mb.face_auto(idx, cen, [uv(k, i), uv(k, i + 1), uv(k + 1, i + 1), uv(k + 1, i)])
    mb.build("Ball", [M_ball], sharp=None)
    export_glb("ball.glb")


# =============================================================================== export
def export_glb(fname):
    path = os.path.join(OUT, fname)
    for o in bpy.context.scene.objects:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
        export_image_format="AUTO", export_jpeg_quality=90, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials="EXPORT", export_cameras=False, export_lights=False,
        export_animations=False, export_morph=True, export_morph_normal=True, export_skins=False,
        export_extras=False)
    tot = 0
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            tot += tris_of(o)
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            log(f"   {o.name:16s} tris {tris_of(o):7d}  verts {len(o.data.vertices):7d}  mats {[m.name for m in o.data.materials]}")
    log(f"exported {fname}: {len(bpy.context.scene.objects)} objects, {tot} tris, "
        f"{os.path.getsize(path) / 1e6:.2f} MB")


def glb_read(path):
    """-> (json dict, BIN chunk bytes)."""
    import struct
    with open(path, "rb") as fh:
        b = fh.read()
    n = struct.unpack_from("<I", b, 12)[0]
    j = json.loads(b[20:20 + n])
    binb = b""
    off = 20 + n
    if off + 8 <= len(b):
        bl = struct.unpack_from("<I", b, off)[0]
        binb = b[off + 8: off + 8 + bl]
    return j, binb


def glb_write(path, j, binb):
    import struct
    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    binb = binb + b"\0" * ((4 - len(binb) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(binb)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, total))
        fh.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        fh.write(struct.pack("<II", len(binb), 0x004E4942) + binb)


def glb_repack(j, binb, replace):
    """Rebuild the BIN chunk; `replace` maps bufferView index -> new bytes."""
    out = bytearray()
    for i, bv in enumerate(j["bufferViews"]):
        data = replace.get(i)
        if data is None:
            o = bv.get("byteOffset", 0)
            data = binb[o:o + bv["byteLength"]]
        out += b"\0" * ((4 - len(out) % 4) % 4)
        bv["byteOffset"] = len(out)
        bv["byteLength"] = len(data)
        out += data
    j["buffers"][0]["byteLength"] = len(out)
    return bytes(out)


def quantize_glb(path, skip_meshes=()):
    """KHR_mesh_quantization: POSITION -> normalized int16 (dequantised by the node's translation +
    scale), NORMAL -> normalized int8. Halves the vertex payload; three.js' GLTFLoader reads it
    natively (no decoder). Only nodes with identity rotation/scale and an unshared mesh without
    morph targets or skins are converted; UVs stay float."""
    j, binb = glb_read(path)
    acc, bvs = j["accessors"], j["bufferViews"]
    users = {}
    for ni, n in enumerate(j["nodes"]):
        if "mesh" in n:
            users.setdefault(n["mesh"], []).append(ni)
    new_views = {}   # accessor index -> (bytes, stride)

    def read(ai):
        a = acc[ai]
        bv = bvs[a["bufferView"]]
        o = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        n = a["count"] * 3
        return np.frombuffer(binb, np.float32, n, o).reshape(-1, 3)

    done = 0
    for mi, mesh in enumerate(j["meshes"]):
        if mesh.get("name") in skip_meshes or len(users.get(mi, [])) != 1:
            continue
        node = j["nodes"][users[mi][0]]
        if "rotation" in node or "scale" in node or "matrix" in node or "skin" in node:
            continue
        prims = mesh["primitives"]
        if any("targets" in p or p["attributes"].get("POSITION") is None for p in prims):
            continue
        pos_ids = {p["attributes"]["POSITION"] for p in prims}
        if any(acc[a].get("componentType") != 5126 for a in pos_ids):
            continue
        P = np.concatenate([read(a) for a in pos_ids], 0)
        lo, hi = P.min(0), P.max(0)
        c = (lo + hi) / 2
        h = np.maximum((hi - lo) / 2, 1e-4)
        for a in pos_ids:
            q = np.clip(np.round((read(a) - c) / h * 32767.0), -32767, 32767).astype(np.int16)
            q4 = np.zeros((len(q), 4), np.int16)
            q4[:, :3] = q
            new_views[a] = (q4.tobytes(), 8)
            acc[a].update(componentType=5122, normalized=True, min=[int(v) for v in q.min(0)],
                          max=[int(v) for v in q.max(0)])
            acc[a].pop("byteOffset", None)
        for p in prims:
            na = p["attributes"].get("NORMAL")
            if na is None or na in new_views or acc[na].get("componentType") != 5126:
                continue
            N = read(na)
            N = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-8)
            q = np.clip(np.round(N * 127.0), -127, 127).astype(np.int8)
            q4 = np.zeros((len(q), 4), np.int8)
            q4[:, :3] = q
            new_views[na] = (q4.tobytes(), 4)
            acc[na].update(componentType=5120, normalized=True)
            acc[na].pop("byteOffset", None)
            acc[na].pop("min", None)
            acc[na].pop("max", None)
        t = node.get("translation", [0.0, 0.0, 0.0])
        node["translation"] = [float(t[i] + c[i]) for i in range(3)]
        node["scale"] = [float(v) for v in h]
        done += 1
    # every quantised accessor gets its own (strided) bufferView; old views are dropped if unused
    for ai, (data, stride) in new_views.items():
        bvs.append({"buffer": 0, "byteOffset": 0, "byteLength": len(data), "byteStride": stride, "target": 34962})
        acc[ai]["bufferView"] = len(bvs) - 1
    used = {a["bufferView"] for a in acc if "bufferView" in a}
    used |= {im["bufferView"] for im in j.get("images", []) if "bufferView" in im}
    keep = [i for i in range(len(bvs)) if i in used]
    remap = {old: new for new, old in enumerate(keep)}
    out = bytearray()
    nb = []
    for old in keep:
        bv = dict(bvs[old])
        if old >= len(bvs) - len(new_views):
            data = new_views[[ai for ai in new_views if acc[ai]["bufferView"] == old][0]][0]
        else:
            o = bv.get("byteOffset", 0)
            data = binb[o:o + bv["byteLength"]]
        out += b"\0" * ((4 - len(out) % 4) % 4)
        bv["byteOffset"] = len(out)
        bv["byteLength"] = len(data)
        out += data
        nb.append(bv)
    j["bufferViews"] = nb
    for a in acc:
        if "bufferView" in a:
            a["bufferView"] = remap[a["bufferView"]]
    for im in j.get("images", []):
        if "bufferView" in im:
            im["bufferView"] = remap[im["bufferView"]]
    j["buffers"][0]["byteLength"] = len(out)
    for k in ("extensionsUsed", "extensionsRequired"):
        j[k] = sorted(set(j.get(k, [])) | {"KHR_mesh_quantization"})
    before = os.path.getsize(path)
    glb_write(path, j, bytes(out))
    log(f"{os.path.basename(path)} quantized ({done} meshes): {before / 1e6:.2f} -> {os.path.getsize(path) / 1e6:.2f} MB")


def patch_court_glb(orm_path):
    """The glTF exporter re-packs any roughness texture into its own metal/rough image, which
    would drop the wear (R) and grain (B) channels. Put the WoodLacquer ORM back verbatim, map it
    once over the whole court with KHR_texture_transform and make sure every court material
    carries KHR_materials_clearcoat (factor 1, roughness 0.08)."""
    path = os.path.join(OUT, "court.glb")
    j, binb = glb_read(path)
    mat = next(m for m in j["materials"] if m["name"] == "Wood")
    pbr = mat.setdefault("pbrMetallicRoughness", {})
    ti = pbr["metallicRoughnessTexture"]
    img = j["images"][j["textures"][ti["index"]]["source"]]
    with open(orm_path, "rb") as fh:
        data = fh.read()
    binb = glb_repack(j, binb, {img["bufferView"]: data})
    img["mimeType"] = "image/jpeg" if data[:2] == b"\xff\xd8" else "image/png"
    img["name"] = "WoodLacquer"
    ti["texCoord"] = 0
    ti["extensions"] = {"KHR_texture_transform": {"offset": [0.0, 0.5], "scale": [0.5, 0.5]}}
    pbr["metallicFactor"] = 0
    pbr.pop("roughnessFactor", None)
    for m in j["materials"]:
        ext = m.setdefault("extensions", {})
        ext["KHR_materials_clearcoat"] = {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": 0.08}
    used = set(j.get("extensionsUsed", []))
    used |= {"KHR_texture_transform", "KHR_materials_clearcoat"}
    j["extensionsUsed"] = sorted(used)
    glb_write(path, j, binb)
    log(f"court.glb patched: WoodLacquer ORM {len(data) / 1e6:.2f} MB, total {os.path.getsize(path) / 1e6:.2f} MB")


# =============================================================================== previews
def render_previews():
    reset_scene()
    os.makedirs(RENDERS, exist_ok=True)
    sc = bpy.context.scene

    def imp(f):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, f))
        return [o for o in bpy.data.objects if o not in before]

    imp("court.glb")
    imp("arena.glb")
    for k, (x, rot) in enumerate(((12.425, 0.0), (-12.425, math.pi))):
        objs = imp("hoop.glb")
        root = bpy.data.objects.new(f"HoopRoot{k}", None)
        sc.collection.objects.link(root)
        for o in objs:
            if o.parent is None:
                o.parent = root
        root.location = (x, 0, 0)
        root.rotation_euler = (0, 0, rot)
    for o in imp("ball.glb"):
        if o.type == "MESH":
            o.location = (-3.0, -1.2, 1.05)
            o.rotation_euler = (0.4, 0.2, 0.9)
    fans = {o.name: o for o in imp("crowd.glb") if o.type == "MESH"}
    for mname, prop in (("Shirt", "hh_shirt"), ("Skin", "hh_skin"), ("Pants", "hh_pants")):
        m = bpy.data.materials.get(mname)
        if m is None:
            continue
        nt = m.node_tree
        bsdf = [n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"][0]
        at = nt.nodes.new("ShaderNodeAttribute")
        at.attribute_type = "OBJECT"
        at.attribute_name = prop
        nt.links.new(at.outputs["Color"], bsdf.inputs["Base Color"])
    shirts = [(0.85, 0.2, 0.1), (1.0, 0.5, 0.1), (0.95, 0.95, 0.93), (0.08, 0.08, 0.1), (0.1, 0.15, 0.4),
              (0.5, 0.5, 0.52), (0.85, 0.75, 0.2), (0.15, 0.4, 0.25), (0.6, 0.05, 0.08), (0.3, 0.55, 0.85)]
    skins = [(0.93, 0.75, 0.62), (0.80, 0.58, 0.42), (0.62, 0.42, 0.28), (0.42, 0.27, 0.17), (0.27, 0.17, 0.11)]
    pants = [(0.12, 0.17, 0.3), (0.05, 0.05, 0.06), (0.45, 0.4, 0.3), (0.3, 0.3, 0.32), (0.18, 0.25, 0.42)]
    with open(os.path.join(OUT, "crowd_spots.json")) as fh:
        spots = json.load(fh)
    rr = random.Random(5)
    names = sorted(fans)
    coll = bpy.data.collections.new("Crowd")
    sc.collection.children.link(coll)
    for i, s in enumerate(spots):
        src = fans[rr.choices(names, weights=[0.62, 0.10, 0.28])[0]]
        o = bpy.data.objects.new(f"fan{i}", src.data)
        coll.objects.link(o)
        o.location = (s["x"], -s["z"], s["y"])
        o.rotation_euler = (0, 0, s["ry"] + rr.uniform(-0.12, 0.12))
        o["hh_shirt"] = list(lin(rr.choice(shirts)))
        o["hh_skin"] = list(lin(rr.choice(skins)))
        o["hh_pants"] = list(lin(rr.choice(pants)))
    for o in fans.values():
        o.hide_render = True

    world = sc.world or bpy.data.worlds.new("World")
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.003, 0.003, 0.005, 1)
    sun = bpy.data.lights.new("Sun", "SUN")
    sun.energy = 0.5
    sun.angle = 0.6
    so = bpy.data.objects.new("Sun", sun)
    sc.collection.objects.link(so)
    so.rotation_euler = (0.25, 0.15, 0.0)
    for x in (-11.0, 0.0, 11.0):
        for y in (-5.0, 5.0):
            ld = bpy.data.lights.new("Spot", "SPOT")
            ld.energy = 15000
            ld.spot_size = math.radians(75)
            ld.spot_blend = 0.6
            ld.shadow_soft_size = 1.2
            lo = bpy.data.objects.new("Spot", ld)
            sc.collection.objects.link(lo)
            lo.location = (x, y, 22.0)
            d = Vector((x * 0.3, y * 0.3, 0)) - Vector((x, y, 22.0))
            lo.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    for ang in range(0, 360, 45):
        a = math.radians(ang)
        ld = bpy.data.lights.new("Bowl", "AREA")
        ld.energy = 7000
        ld.size = 8
        lo = bpy.data.objects.new("Bowl", ld)
        sc.collection.objects.link(lo)
        lo.location = (math.cos(a) * 12, math.sin(a) * 9, 24.0)
        d = Vector((math.cos(a) * 32, math.sin(a) * 26, 10.0)) - lo.location
        lo.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

    sc.render.engine = "BLENDER_EEVEE_NEXT"
    for attr, val in (("taa_render_samples", 48), ("use_raytracing", True), ("use_shadows", True),
                      ("shadow_pool_size", "1024")):
        try:
            setattr(sc.eevee, attr, val)
        except Exception:
            pass
    try:
        sc.view_settings.view_transform = "AgX"
        sc.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass

    def shoot(name, loc, target, lens, w=1600, h=900):
        cd = bpy.data.cameras.new(name)
        cd.lens = lens
        cd.clip_start = 0.02
        cd.clip_end = 400
        cam = bpy.data.objects.new(name, cd)
        sc.collection.objects.link(cam)
        cam.location = loc
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        sc.camera = cam
        sc.render.resolution_x, sc.render.resolution_y = w, h
        sc.render.filepath = os.path.join(RENDERS, name + ".png")
        t0 = time.time()
        bpy.ops.render.render(write_still=True)
        log("rendered", name, round(time.time() - t0, 1), "s")

    shoot("arena_overview", (0, -18, 10), (0, 0, 0.5), 22)
    shoot("arena_broadcast", (0, -18, 10), (0, 0, 0.5), 32)
    shoot("arena_hoop", (9.7, -2.4, 2.7), (12.43, 0, 3.25), 38, 1200, 900)
    shoot("arena_ball", (-3.0, -1.78, 1.16), (-3.0, -1.2, 1.05), 70, 1000, 1000)
    shoot("arena_crowd", (4.0, -1.0, 2.4), (15.0, 15.0, 6.0), 30)
    shoot("arena_top", (0, -33, 24), (0, 0, 2), 22)


# =============================================================================== gamelight preview
# arena_gamelight.png: the default CourtSight angle (CAM 2.2: D 21 m, pitch 27 deg, yaw 30 deg,
# vertical FOV 36 deg, focus at the top of the key) under the VIS 3.2 Gamelight numbers: key sun
# 5400 K at 80 deg elevation, 8 rig cans (0.45 rad cones aimed at the court quadrants), dim
# hemisphere, Bowl Falloff on the bowl materials, fixtures at emissive 30, Sightline Clear on the
# near sectors and fans, and the Living Bowl impostors drawn from crowd_atlas_hi.webp with the
# runtime recolour formula. Tone mapping = Khronos PBR Neutral (three NeutralToneMapping) in numpy.
GL_BOWL_MATS = ("Concrete", "Wall", "Seat", "StepEdge", "Steel", "RailGlass", "CourtChair", "ChairFrame",
                "BenchChair", "Truss", "Ceiling", "ArenaFloor", "Banner")
GL_SPOTS = [(sx * 10.5, 19.0, sz * 5.0) for sx in (-1, 1) for sz in (-1, 1)] + \
           [(sx * 3.5, 19.0, sz * 5.0) for sx in (-1, 1) for sz in (-1, 1)]
GL_TEAM = dict(primary=(0.78, 0.16, 0.12), secondary=(0.98, 0.72, 0.18))     # an original home palette
GL_AWAY = dict(primary=(0.10, 0.30, 0.72), secondary=(0.85, 0.87, 0.90))


def _kelvin_rgb(k):
    """Approximate blackbody colour (linear, normalised to max 1) for 1000..12000 K."""
    t = k / 100.0
    r = 255.0 if t <= 66 else 329.698727446 * (t - 60) ** -0.1332047592
    g = 99.4708025861 * math.log(t) - 161.1195681661 if t <= 66 else 288.1221695283 * (t - 60) ** -0.0755148492
    b = 255.0 if t >= 66 else (0.0 if t <= 19 else 138.5177312231 * math.log(t - 10) - 305.0447927307)
    c = [lin(tuple(min(max(v, 0.0), 255.0) / 255.0 for v in (r, g, b)))[i] for i in range(3)]
    m = max(c)
    return tuple(v / m for v in c)


def _patch_bowl(m, low=0.30, up=0.40):
    """Multiply the base colour by hhBowl (VIS 3.2) evaluated on the Blender world position."""
    if m is None or not m.use_nodes:
        return False
    nt = m.node_tree
    b = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if b is None:
        return False
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Position"], sep.inputs[0])

    def mth(op, a, c=None):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = op
        for i, v in enumerate((a, c)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            else:
                nt.links.new(v, n.inputs[i])
        return n.outputs[0]

    dx = mth("MAXIMUM", mth("SUBTRACT", mth("ABSOLUTE", sep.outputs[0]), 14.0), 0.0)
    dz = mth("MAXIMUM", mth("SUBTRACT", mth("ABSOLUTE", sep.outputs[1]), 7.5), 0.0)
    d = mth("SQRT", mth("ADD", mth("MULTIPLY", dx, dx), mth("MULTIPLY", dz, dz)))

    def mrange(v, a0, a1, b0, b1):
        n = nt.nodes.new("ShaderNodeMapRange")
        n.interpolation_type = "SMOOTHSTEP"
        n.clamp = True
        nt.links.new(v, n.inputs["Value"])
        n.inputs["From Min"].default_value, n.inputs["From Max"].default_value = a0, a1
        n.inputs["To Min"].default_value, n.inputs["To Max"].default_value = b0, b1
        return n.outputs["Result"]

    f = mth("MULTIPLY", mrange(d, 1.0, 8.0, 1.0, low), mrange(sep.outputs[2], 9.5, 13.0, 1.0, up))
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    src = b.inputs["Base Color"]
    if src.is_linked:
        nt.links.new(src.links[0].from_socket, mix.inputs[6])
    else:
        mix.inputs[6].default_value = src.default_value
    comb = nt.nodes.new("ShaderNodeCombineColor")
    for i in range(3):
        nt.links.new(f, comb.inputs[i])
    nt.links.new(comb.outputs[0], mix.inputs[7])
    nt.links.new(mix.outputs[2], src)
    b.inputs["Specular IOR Level"].default_value = min(b.inputs["Specular IOR Level"].default_value, 0.3)
    return True


def _neutral_tonemap(c):
    """three.js NeutralToneMapping (Khronos PBR Neutral), c: (..., 3) linear -> display-linear."""
    c = c.copy()
    sc_ = 0.8 - 0.04
    x = c.min(-1, keepdims=True)
    off = np.where(x < 0.08, x - 6.25 * x * x, 0.04)
    c -= off
    peak = c.max(-1, keepdims=True)
    d = 1.0 - sc_
    new_peak = 1.0 - d * d / (peak + d - sc_)
    comp = peak >= sc_
    cc = np.where(comp, c * (new_peak / np.maximum(peak, 1e-6)), c)
    g = 1.0 - 1.0 / (0.15 * (peak - new_peak) + 1.0)
    return np.where(comp, cc * (1 - g) + new_peak * g, cc)


def _srgb(c):
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def _ray_box(o, d, lo, hi):
    """Slab test, returns the entry t (or None) of the ray o + t d."""
    t0, t1 = -1e9, 1e9
    for i in range(3):
        if abs(d[i]) < 1e-9:
            if o[i] < lo[i] or o[i] > hi[i]:
                return None
            continue
        a, b = (lo[i] - o[i]) / d[i], (hi[i] - o[i]) / d[i]
        t0, t1 = max(t0, min(a, b)), min(t1, max(a, b))
    return t0 if t1 >= max(t0, 0.0) else None


def _impostor_mesh(name, cam_b, rng, low=0.30, up=0.40):
    """Living Bowl impostors for one fixed camera: one quad per fan (cylindrical billboard, view /
    mirror chosen like the runtime), atlas UVs, per-corner recolour attributes. Returns the object
    or None when the atlas is missing."""
    jp = os.path.join(OUT, "crowd_atlas.json")
    ip = os.path.join(OUT, "crowd_atlas_hi.webp")
    if not (os.path.exists(jp) and os.path.exists(ip)):
        log("gamelight: crowd atlas missing, no impostors")
        return None
    with open(jp) as fh:
        man = json.load(fh)
    with open(os.path.join(OUT, "crowd_spots.json")) as fh:
        spots = json.load(fh)
    W, H = man["size"]
    cw, ch = man["cell"]
    mw, mh = man["metres"]
    px, py = man["pivot"]
    nf = len(man["frames"])
    ids = man["ids"]
    fan_ids = [i for i, d in enumerate(ids) if not d["crew"]]
    crew_of = {d["crew"]: i for i, d in enumerate(ids) if d["crew"]}
    fan_w = [1.0] * len(fan_ids)
    for k, i in enumerate(fan_ids):
        if ids[i]["key"].startswith("child"):
            fan_w[k] = 0.35
        elif ids[i]["key"].startswith("teen"):
            fan_w[k] = 0.6
    fr = {n: k for k, n in enumerate(man["frames"])}
    C3 = Vector((cam_b.x, cam_b.z, -cam_b.y))            # camera in three space
    hs, ht = GL_TEAM, GL_AWAY
    neutral = [(0.08, 0.08, 0.09), (0.55, 0.55, 0.57), (0.92, 0.92, 0.90), (0.20, 0.27, 0.42), (0.35, 0.18, 0.14),
               (0.28, 0.36, 0.24), (0.60, 0.52, 0.40), (0.42, 0.10, 0.22)]
    skins = [(0.93, 0.76, 0.64), (0.86, 0.66, 0.52), (0.76, 0.55, 0.40), (0.62, 0.43, 0.30), (0.48, 0.32, 0.21),
             (0.36, 0.23, 0.15), (0.25, 0.16, 0.11)]
    darks = [(0.06, 0.06, 0.07), (0.10, 0.12, 0.18), (0.13, 0.11, 0.09), (0.20, 0.19, 0.18), (0.09, 0.08, 0.10),
             (0.16, 0.13, 0.10), (0.12, 0.14, 0.20)]

    def pick_shirt(alleg):
        r = rng.random()
        if alleg == 0:
            c = hs["primary"] if r < 0.45 else hs["secondary"] if r < 0.65 else (0.92, 0.92, 0.90) if r < 0.80 \
                else (0.06, 0.06, 0.07) if r < 0.90 else (0.55, 0.55, 0.57)
        elif alleg == 1:
            c = ht["primary"] if r < 0.55 else ht["secondary"] if r < 0.80 else rng.choice(neutral)
        else:
            c = rng.choice(neutral)
        j = rng.uniform(0.85, 1.10)
        return tuple(min(1.0, v * j) for v in c)

    V, F, UVs, cols = [], [], [], {"shirt": [], "skin": [], "other": []}
    bowl = []
    kept = culled = 0
    for s in spots:
        P = Vector((s["x"], s["y"], s["z"]))
        sec = s["sec"]
        head = P + Vector((0, 1.25, 0))
        if head.y < C3.y:
            hit = C3 + (head - C3) * (C3.y / (C3.y - head.y))
            m = max(abs(hit.x) - 16.0, abs(hit.z) - 9.5)
            clear = smoothstep(0.0, 1.5, m)
        else:
            clear = 1.0
        clear *= smoothstep(3.0, 5.0, math.hypot(C3.x - head.x, C3.z - head.z))
        if clear < rng.random() or clear < 0.02:
            culled += 1
            continue
        ry = s["ry"]
        f2 = (math.sin(ry), math.cos(ry))
        l2 = (math.cos(ry), -math.sin(ry))
        tx, tz = C3.x - P.x, C3.z - P.z
        rel = math.degrees(math.atan2(tx * l2[0] + tz * l2[1], tx * f2[0] + tz * f2[1]))
        mirror = rel < 0
        a = abs(rel)
        lum = 1.0
        if sec in ("bench", "coach", "photo", "table"):
            idx = crew_of[{"bench": "bench", "coach": "coach", "photo": "photo", "table": "table"}[sec]]
            view = 0
            frame = {"bench": rng.choice([0, 1, 0, 4]), "coach": rng.choice([7, 4, 12]),
                     "photo": rng.choice([0, 2]), "table": rng.choice([0, 1])}[sec]
            alleg = s["side"] if s["side"] is not None else 2
        else:
            idx = rng.choices(fan_ids, weights=fan_w)[0]
            view = 0 if a < 17.5 else 1 if a < 52.5 else 2
            if a > 110:
                view, lum = 2, 0.7
            u = rng.random()
            frame = fr["sit_idle_a"] if u < 0.36 else fr["sit_idle_b"] if u < 0.66 else \
                fr["sit_clap_open"] if u < 0.72 else fr["sit_clap_shut"] if u < 0.78 else \
                fr["sit_lean"] if u < 0.88 else fr["stand_idle"] if u < 0.93 else \
                fr["stand_clap_open"] if u < 0.965 else fr["stand_arms_up"]
            q = rng.random()
            alleg = 0 if q < 0.62 else 1 if q < 0.80 else 2
        d = ids[idx]
        k = d["cell0"] + frame * d["views"] + min(view, d["views"] - 1)
        col_, row_ = man["cells"][k]
        u0, u1 = col_ * cw / W, (col_ + 1) * cw / W
        v1, v0 = 1.0 - row_ * ch / H, 1.0 - (row_ + 1) * ch / H
        if mirror:
            u0, u1 = u1, u0
        # quad: right axis = (camera -> fan) x up, in Blender space
        Pb = Vector((P.x, -P.z, P.y))
        dv = Vector((Pb.x - cam_b.x, Pb.y - cam_b.y, 0.0)).normalized()
        right = dv.cross(Vector((0, 0, 1))).normalized()
        upv = Vector((0, 0, 1))
        base = len(V)
        for (uu, vv) in ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)):
            V.append(Pb + right * ((uu - px) * mw) + upv * ((vv - py) * mh))
        F.append((base, base + 1, base + 2, base + 3))
        UVs += [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        if sec == "bench":
            shirt = (hs if alleg == 0 else ht)["secondary"]
        elif sec in ("coach",):
            shirt = rng.choice([(0.07, 0.08, 0.10), (0.10, 0.13, 0.24)])
        elif sec in ("photo", "table"):
            shirt = (0.05, 0.05, 0.06)
        else:
            shirt = pick_shirt(alleg)
        skin = rng.choice(skins)
        other = rng.choice(darks)
        for _ in range(4):
            cols["shirt"].append((*lin(shirt), lum))
            cols["skin"].append((*lin(skin), 1.0))
            cols["other"].append((*lin(other), 1.0))
        dd = math.hypot(max(abs(P.x) - 14.0, 0.0), max(abs(P.z) - 7.5, 0.0))
        fb = (1.0 + (low - 1.0) * smoothstep(1.0, 8.0, dd)) * (1.0 + (up - 1.0) * smoothstep(9.5, 13.0, P.y))
        bowl += [fb] * 4
        kept += 1
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in V], [], F)
    uvl = me.uv_layers.new(name="UVMap")
    uvl.data.foreach_set("uv", np.asarray(UVs, np.float32).ravel())
    for nm, arr in cols.items():
        at = me.color_attributes.new(nm, "FLOAT_COLOR", "CORNER")
        at.data.foreach_set("color", np.asarray(arr, np.float32).ravel())
    at = me.attributes.new("bowl", "FLOAT", "CORNER")
    at.data.foreach_set("value", np.asarray(bowl, np.float32))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    log(f"impostors: {kept} fans drawn, {culled} cleared by Sightline Clear")
    return ob, ip, man


def _impostor_material(img_path, k_emit):
    """Runtime recolour: c = R^2 (G shirt + B skin + (1-G-B) other) * bowl * k, alpha-tested at 0.5."""
    m = bpy.data.materials.new("CrowdImpostor")
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    img = bpy.data.images.load(img_path)
    img.colorspace_settings.name = "Non-Color"
    img.alpha_mode = "STRAIGHT"
    tx = nt.nodes.new("ShaderNodeTexImage")
    tx.image = img
    tx.interpolation = "Linear"
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tx.outputs["Color"], sep.inputs[0])

    def attr(nm):
        a = nt.nodes.new("ShaderNodeAttribute")
        a.attribute_name = nm
        return a

    def mth(op, a, c=None):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = op
        for i, v in enumerate((a, c)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            else:
                nt.links.new(v, n.inputs[i])
        return n.outputs[0]

    def vscale(vec, s):
        n = nt.nodes.new("ShaderNodeVectorMath")
        n.operation = "SCALE"
        nt.links.new(vec, n.inputs[0])
        nt.links.new(s, n.inputs["Scale"])
        return n.outputs[0]

    def vadd(a, b):
        n = nt.nodes.new("ShaderNodeVectorMath")
        n.operation = "ADD"
        nt.links.new(a, n.inputs[0])
        nt.links.new(b, n.inputs[1])
        return n.outputs[0]

    R, G, B = sep.outputs[0], sep.outputs[1], sep.outputs[2]
    rest = mth("MAXIMUM", mth("SUBTRACT", mth("SUBTRACT", 1.0, G), B), 0.0)
    sh, sk, ot = attr("shirt"), attr("skin"), attr("other")
    col = vadd(vadd(vscale(sh.outputs["Color"], G), vscale(sk.outputs["Color"], B)), vscale(ot.outputs["Color"], rest))
    gain = mth("MULTIPLY", mth("MULTIPLY", mth("MULTIPLY", R, R), attr("bowl").outputs["Fac"]),
               mth("MULTIPLY", sh.outputs["Alpha"], k_emit))
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(vscale(col, gain), em.inputs["Color"])
    em.inputs["Strength"].default_value = 1.0
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mx = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(mth("GREATER_THAN", tx.outputs["Alpha"], 0.5), mx.inputs[0])
    nt.links.new(tr.outputs[0], mx.inputs[1])
    nt.links.new(em.outputs[0], mx.inputs[2])
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(mx.outputs[0], out.inputs["Surface"])
    m.surface_render_method = "DITHERED"
    m.use_backface_culling = False
    return m


def render_gamelight(w=1600, h=900, focus=(4.9, 1.0, 0.0), yaw=30.0, pitch=27.0, dist=21.0, fov=36.0,
                     layout="Rig_Halo", name="arena_gamelight"):
    reset_scene()
    os.makedirs(RENDERS, exist_ok=True)
    sc = bpy.context.scene
    rng = random.Random(2026)

    def imp(f):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, f))
        return [o for o in bpy.data.objects if o not in before]

    imp("court.glb")
    arena = imp("arena.glb")
    for k, (x, rot) in enumerate(((12.425, 0.0), (-12.425, math.pi))):
        objs = imp("hoop.glb")
        root = bpy.data.objects.new(f"HoopRoot{k}", None)
        sc.collection.objects.link(root)
        for o in objs:
            if o.parent is None:
                o.parent = root
        root.location = (x, 0, 0)
        root.rotation_euler = (0, 0, rot)
    for o in imp("ball.glb"):
        if o.type == "MESH":
            o.location = (focus[0], -focus[2], 0.12)
    # Rig Signature: only one layout visible
    for o in arena:
        if o.name.startswith("Rig_"):
            show = o.name.startswith(layout)
            for c in [o] + list(o.children_recursive):
                c.hide_render = not show
    # Bowl Falloff
    patched = [n for n in GL_BOWL_MATS if _patch_bowl(bpy.data.materials.get(n))]
    sg = bpy.data.materials.get("SuiteGlass")
    log("bowl falloff on", patched)
    # camera (CAM 2.2 pose; three -> Blender: (x, -z, y))
    F3 = Vector(focus)
    ps, th = math.radians(yaw), math.radians(pitch)
    hx, hz = math.sin(ps), -math.cos(ps)
    back, upd = dist * math.cos(th), dist * math.sin(th)
    C3 = Vector((F3.x - back * hx, F3.y + upd, F3.z - back * hz))
    cam_b = Vector((C3.x, -C3.z, C3.y))
    look_b = Vector((F3.x, -F3.z, F3.y))
    cd = bpy.data.cameras.new(name)
    cd.sensor_fit = "VERTICAL"
    cd.angle_y = math.radians(fov)
    cd.clip_start, cd.clip_end = 0.1, 400
    cam = bpy.data.objects.new(name, cd)
    sc.collection.objects.link(cam)
    cam.location = cam_b
    cam.rotation_euler = (look_b - cam_b).to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    # Sightline Clear on the sector objects (VIS 3.7): hide any S<k>_ part whose box blocks a ray
    # from the camera to the court centre / corners at y 0.5
    bpy.context.view_layer.update()
    pts = [Vector((0, 0, 0.5))] + [Vector((sx * 14.0, sy * 7.5, 0.5)) for sx in (-1, 1) for sy in (-1, 1)]
    hidden = []
    for o in arena:
        if not (o.type == "MESH" and o.name[:1] == "S" and "_" in o.name and o.name[1:o.name.index("_")].isdigit()):
            continue
        bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
        lo = Vector((min(v.x for v in bb), min(v.y for v in bb), min(v.z for v in bb)))
        hi = Vector((max(v.x for v in bb), max(v.y for v in bb), max(v.z for v in bb)))
        for p in pts:
            dv = p - cam_b
            t = _ray_box(cam_b, dv, lo, hi)
            if t is not None and 0.0 < t < 1.0:
                o.hide_render = True
                hidden.append(o.name)
                break
    log(f"sightline clear hid {len(hidden)} sector parts", sorted(hidden)[:12])
    # Gamelight rig
    key_c = _kelvin_rgb(5400)
    sun_e = 3.2
    sd = bpy.data.lights.new("Key", "SUN")
    sd.energy = sun_e
    sd.angle = math.radians(8)
    sd.color = key_c
    so = bpy.data.objects.new("Key", sd)
    sc.collection.objects.link(so)
    kd = Vector((5.3, 0.0, 30.0)).normalized()          # three (5.3, 30, 0) -> Blender (5.3, 0, 30)
    so.rotation_euler = (-kd).to_track_quat("-Z", "Y").to_euler()
    spot_w = 2600.0
    E_spot = 0.0
    for (x, y, z) in GL_SPOTS:
        ld = bpy.data.lights.new("Rig", "SPOT")
        ld.energy = spot_w
        ld.spot_size = 2 * 0.45
        ld.spot_blend = 0.45
        ld.shadow_soft_size = 0.35
        ld.color = _kelvin_rgb(5600)
        lo_ = bpy.data.objects.new("Rig", ld)
        sc.collection.objects.link(lo_)
        lo_.location = (x, -z, y)
        tgt = Vector((x, -math.copysign(3.75, z), 0.0))
        lo_.rotation_euler = (tgt - lo_.location).to_track_quat("-Z", "Y").to_euler()
        # irradiance at the quadrant centre (5.25, 3.75) from this can (only cans aimed there count)
        q = Vector((math.copysign(5.25, x), -math.copysign(3.75, z), 0.0))
        dv = q - lo_.location
        cosang = (-dv.normalized()).dot(Vector((0, 0, 1)))
        axis = (tgt - lo_.location).normalized()
        if dv.normalized().dot(axis) > math.cos(0.45):
            E_spot += spot_w / (4 * math.pi) * cosang / dv.length_squared
    world = bpy.data.worlds.new("GL")
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    # hemisphere 0.15 -> a dim warm-floor / cool-sky world (sky term only; the floor bounce is the court itself)
    bg.inputs[0].default_value = (*lin((0.87, 0.90, 0.96)), 1)
    bg.inputs[1].default_value = 0.04
    E_court = sun_e * math.sin(math.radians(80)) + E_spot
    log(f"court irradiance: sun {sun_e * math.sin(math.radians(80)):.2f} + cans {E_spot:.2f} W/m2")
    # crowd impostors: emission sized so an albedo-a fan at bowl factor 1 matches a diffuse surface
    # of albedo a under the court irradiance (atlas R^2 is the luminance of albedo 0.6 under the
    # atlas lights, LUMA_REF)
    lum_ref = 0.45
    if os.path.exists(os.path.join(OUT, "crowd_atlas.json")):
        with open(os.path.join(OUT, "crowd_atlas.json")) as fh:
            lum_ref = json.load(fh).get("lumaRef", lum_ref)
    k_emit = (E_court / math.pi) * 0.6 / max(lum_ref, 1e-3)
    res = _impostor_mesh("CrowdImpostors", cam_b, rng)
    if res is not None:
        ob, ip, man = res
        ob.data.materials.append(_impostor_material(ip, k_emit))
    sc.render.engine = "BLENDER_EEVEE_NEXT"
    for attr, val in (("taa_render_samples", 64), ("use_raytracing", True), ("use_shadows", True),
                      ("shadow_pool_size", "1024"), ("use_fast_gi", True), ("ray_tracing_method", "SCREEN")):
        try:
            setattr(sc.eevee, attr, val)
        except Exception:
            pass
    try:
        sc.eevee.ray_tracing_options.resolution_scale = "1"
    except Exception:
        pass
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.image_settings.color_depth = "32"
    sc.render.film_transparent = False
    exr = os.path.join(TEXDIR, name + ".exr")
    sc.render.filepath = exr
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    log("rendered", name, round(time.time() - t0, 1), "s")
    px = _read_exr(exr)[..., :3]
    # regions: project court samples and fan seats into the frame
    from bpy_extras.object_utils import world_to_camera_view

    def region_lum(points):
        vals = []
        for p in points:
            q = world_to_camera_view(sc, cam, p)
            if 0 < q.x < 1 and 0 < q.y < 1 and q.z > 0:
                xi, yi = int(q.x * (w - 1)), int((1 - q.y) * (h - 1))
                vals.append(float(px[yi, xi] @ np.array([0.2126, 0.7152, 0.0722], np.float32)))
        return float(np.median(vals)) if vals else float("nan"), len(vals)

    court_pts = [Vector((x, y, 0.0)) for x in np.linspace(-12.5, 12.5, 26) for y in np.linspace(-6.5, 6.5, 14)]
    with open(os.path.join(OUT, "crowd_spots.json")) as fh:
        spots = json.load(fh)
    lower = [Vector((s["x"], -s["z"], s["y"] + 0.25)) for s in spots if s["sec"] == "lower"]
    upper = [Vector((s["x"], -s["z"], s["y"] + 0.25)) for s in spots if s["sec"] == "upper"]
    ring = [Vector((s["x"], -s["z"], s["y"] + 0.25)) for s in spots if s["sec"] == "court"]
    Lc, nc = region_lum(court_pts)
    # court display target ~0.6 (VIS B1), like toneMappingExposure; views without court use the
    # value measured at the default CourtSight pose
    exposure = 0.62 / Lc if Lc == Lc and Lc > 1e-6 else 3.95
    stats = {}
    for nm, pts_ in (("courtside", ring), ("lower", lower), ("upper", upper)):
        L, n_ = region_lum(pts_)
        stats[nm] = (round(math.log2(max(Lc, 1e-9) / max(L, 1e-9)), 2), n_)
    log(f"gamelight ladder (EV below court, samples): {stats}; court linear {Lc:.3f}, exposure {exposure:.3f}")
    disp = _srgb(_neutral_tonemap(px * exposure))
    H_, W_ = disp.shape[:2]
    im = bpy.data.images.new("__gl", W_, H_, alpha=True)
    im.colorspace_settings.name = "Non-Color"
    rgba = np.concatenate([disp, np.ones((H_, W_, 1), np.float32)], 2).astype(np.float32)
    im.pixels.foreach_set(np.ascontiguousarray(rgba[::-1]).ravel())
    im.filepath_raw = os.path.join(RENDERS, name + ".png")
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)
    log("wrote", os.path.join(RENDERS, name + ".png"))
    return stats


def render_courtside():
    """Wave 2 courtside review frames (Gamelight rig, impostor crowd, Sightline Clear): the far
    baseline corner from a low on-court camera (chairs, stanchion, bench end) and a hoop close-up
    (backboard frame, edge light, bottom pad, stanchion padding)."""
    render_gamelight(focus=(15.0, 1.0, -5.5), yaw=50.0, pitch=5.0, dist=14.0, fov=42.0, name="arena_courtside_wave2")
    render_gamelight(focus=(13.4, 2.0, 0.0), yaw=62.0, pitch=8.0, dist=6.5, fov=45.0, name="arena_hoop_wave2")


# =============================================================================== main
def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    render = "--render" in argv or os.environ.get("HH_RENDER") == "1"
    render_only = "--render-only" in argv
    only = None
    if "--only" in argv:
        only = set(argv[argv.index("--only") + 1].split(","))
    t0 = time.time()
    try:
        if not render_only:
            steps = (("court", build_court), ("arena", build_arena), ("crowd", build_crowd),
                     ("crowdatlas", build_crowd_atlas), ("hoop", build_hoop), ("ball", build_ball))
            for name, fn in steps:
                if only is None or name in only:
                    t1 = time.time()
                    fn()
                    log(f"{name} done in {time.time() - t1:.1f}s")
            if only is not None and "gamelight" in only:
                render_gamelight()
            if only is not None and "courtside" in only:
                render_courtside()
        if render or render_only:
            render_previews()
            render_gamelight()
            render_courtside()
    finally:
        reset_scene()
        shutil.rmtree(TEXDIR, ignore_errors=True)
    log(f"all done in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()

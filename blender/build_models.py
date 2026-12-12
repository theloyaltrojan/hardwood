"""
Hardwood Heat — procedural model builder.
Run:  npm run models   (Blender 4.x, headless)
Outputs GLB files into client/models/.

Conventions (Blender, Z-up):
  * Court: X = length (±14), Y = width (±7.5). Exporter converts to glTF Y-up.
  * Player faces -Y (→ +Z in three.js). Limb objects have their origin at the joint
    so the client can rotate them procedurally (no skinning needed).
  * Hoop model origin = rim center on the floor plane; backboard sits at +X.
"""
import bpy, bmesh, math, os, random
import numpy as np
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "client", "models")
os.makedirs(OUT, exist_ok=True)
random.seed(11)

# ---------------------------------------------------------------- helpers
def reset():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.curves):
        for b in list(coll):
            coll.remove(b)

MATS = {}
def mat(name, color, rough=0.6, metal=0.0, alpha=1.0, image=None, emit=None):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        m.blend_method = "BLEND"
    if emit:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.0
    if image is not None:
        tex = m.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = image
        m.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    MATS[name] = m
    return m

def active():
    return bpy.context.view_layer.objects.active

def finish(obj, name, material, smooth=False, parent=None, loc=(0, 0, 0)):
    obj.name = name
    obj.data.name = name
    obj.data.materials.clear()
    obj.data.materials.append(material)
    if smooth:
        obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
    obj.location = loc
    if parent is not None:
        obj.parent = parent
    return obj

def box(name, size, offset, material, parent=None, loc=(0, 0, 0), bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = active()
    o.data.transform(Matrix.Diagonal((*size, 1)))
    o.data.transform(Matrix.Translation(offset))
    if bevel > 0:
        mod = o.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 3
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return finish(o, name, material, smooth=bevel > 0, parent=parent, loc=loc)

def cyl(name, r, depth, offset, material, parent=None, loc=(0, 0, 0), verts=16, r2=None, rot=None):
    if r2 is None:
        bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth)
    else:
        bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=r2, depth=depth)
    o = active()
    if rot:
        o.data.transform(rot)
    o.data.transform(Matrix.Translation(offset))
    return finish(o, name, material, smooth=True, parent=parent, loc=loc)

def sphere(name, r, offset, material, parent=None, loc=(0, 0, 0), scale=(1, 1, 1), seg=24):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=r)
    o = active()
    o.data.transform(Matrix.Diagonal((*scale, 1)))
    o.data.transform(Matrix.Translation(offset))
    return finish(o, name, material, smooth=True, parent=parent, loc=loc)

def empty(name, loc=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.parent = parent
    return o

def mesh_from(name, verts, faces, material, loc=(0, 0, 0), parent=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(material)
    o.location = loc
    o.parent = parent
    return o

def export(fname):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT, fname),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
    )
    print("exported", fname)

# ---------------------------------------------------------------- PLAYER
def build_player():
    reset(); MATS.clear()
    skin = mat("Skin", (0.55, 0.36, 0.24), 0.55)
    jersey = mat("Jersey", (0.2, 0.4, 0.9), 0.7)
    shorts = mat("Shorts", (0.15, 0.3, 0.75), 0.7)
    trim = mat("Accent", (0.95, 0.95, 0.95), 0.5)
    hair = mat("Hair", (0.05, 0.04, 0.03), 0.9)
    sock = mat("Sock", (0.95, 0.95, 0.95), 0.8)
    shoe = mat("Shoe", (0.1, 0.1, 0.12), 0.4)
    sole = mat("Sole", (0.95, 0.95, 0.95), 0.6)
    eye = mat("Eye", (0.02, 0.02, 0.02), 0.3)

    root = empty("Player")
    hips = empty("Hips", (0, 0, 1.0), root)
    box("ShortsMesh", (0.40, 0.25, 0.30), (0, 0, -0.06), shorts, hips, bevel=0.03)
    box("ShortsTrim", (0.405, 0.255, 0.035), (0, 0, -0.195), trim, hips)

    torso = empty("Torso", (0, 0, 0.08), hips)
    box("JerseyMesh", (0.46, 0.27, 0.54), (0, 0, 0.27), jersey, torso, bevel=0.05)
    box("JerseyTrim", (0.30, 0.02, 0.03), (0, -0.136, 0.52), trim, torso)
    cyl("Neck", 0.065, 0.12, (0, 0, 0.6), skin, torso)

    head = empty("Head", (0, 0, 0.64), torso)
    sphere("HeadMesh", 0.12, (0, 0, 0.14), skin, head, scale=(0.92, 1.0, 1.1))
    sphere("HairMesh", 0.126, (0, 0.012, 0.165), hair, head, scale=(0.94, 1.0, 1.0))
    bpy.ops.mesh.primitive_torus_add(major_radius=0.118, minor_radius=0.014, major_segments=24, minor_segments=8)
    hb = active(); hb.data.transform(Matrix.Diagonal((0.95, 1.0, 1.0, 1))); hb.data.transform(Matrix.Translation((0, 0, 0.19)))
    finish(hb, "Headband", trim, True, head)
    for sx, nm in ((0.04, "EyeL"), (-0.04, "EyeR")):
        sphere(nm, 0.016, (sx, -0.105, 0.155), eye, head, seg=8)

    for side, sx in (("L", 1), ("R", -1)):
        arm = empty("Arm" + side, (0.29 * sx, 0, 0.47), torso)
        sphere("Shoulder" + side, 0.075, (0, 0, 0), jersey, arm)
        cyl("UpperArm" + side, 0.055, 0.30, (0, 0, -0.15), skin, arm)
        fore = empty("Fore" + side, (0, 0, -0.30), arm)
        cyl("ForeArm" + side, 0.048, 0.27, (0, 0, -0.135), skin, fore)
        cyl("Wristband" + side, 0.053, 0.05, (0, 0, -0.22), trim, fore)
        sphere("Hand" + side, 0.058, (0, 0, -0.30), skin, fore, scale=(0.8, 1.0, 1.15))

        leg = empty("Leg" + side, (0.11 * sx, 0, -0.04), hips)
        cyl("Thigh" + side, 0.078, 0.46, (0, 0, -0.23), skin, leg)
        shin = empty("Shin" + side, (0, 0, -0.47), leg)
        cyl("ShinMesh" + side, 0.062, 0.40, (0, 0, -0.2), skin, shin)
        cyl("SockMesh" + side, 0.064, 0.16, (0, 0, -0.33), sock, shin)
        box("ShoeMesh" + side, (0.12, 0.27, 0.09), (0, -0.05, -0.445), shoe, shin, bevel=0.025)
        box("SoleMesh" + side, (0.125, 0.275, 0.025), (0, -0.05, -0.477), sole, shin)
    export("player.glb")

# ---------------------------------------------------------------- BALL
def build_ball():
    reset(); MATS.clear()
    leather = mat("Leather", (0.85, 0.33, 0.08), 0.75)
    seam = mat("Seam", (0.04, 0.03, 0.02), 0.6)
    root = empty("Ball")
    sphere("BallMesh", 0.12, (0, 0, 0), leather, root, seg=32)
    rots = [Matrix.Identity(4), Matrix.Rotation(math.pi / 2, 4, "X"), Matrix.Rotation(math.pi / 2, 4, "Y")]
    for i, r in enumerate(rots):
        bpy.ops.mesh.primitive_torus_add(major_radius=0.1205, minor_radius=0.0035, major_segments=48, minor_segments=6)
        t = active(); t.data.transform(r)
        finish(t, f"Seam{i}", seam, True, root)
    # the two curved "C" seams
    for sgn in (1, -1):
        bpy.ops.mesh.primitive_torus_add(major_radius=0.085, minor_radius=0.0035, major_segments=40, minor_segments=6)
        t = active()
        t.data.transform(Matrix.Rotation(math.pi / 2, 4, "Y"))
        t.data.transform(Matrix.Translation((sgn * 0.085, 0, 0)))
        finish(t, f"SeamC{sgn}", seam, True, root)
    export("ball.glb")

# ---------------------------------------------------------------- HOOP
def build_hoop():
    reset(); MATS.clear()
    glass = mat("Glass", (0.85, 0.92, 1.0), 0.05, alpha=0.28)
    frame = mat("BoardLines", (0.97, 0.97, 0.97), 0.4)
    rim = mat("Rim", (0.95, 0.32, 0.05), 0.35, metal=0.6)
    steel = mat("Steel", (0.22, 0.23, 0.26), 0.4, metal=0.7)
    pad = mat("Pad", (0.08, 0.1, 0.22), 0.8)
    net = mat("Net", (0.98, 0.98, 0.98), 0.9)
    root = empty("Hoop")
    BX, RIMZ = 0.375, 3.05
    box("Backboard", (0.03, 1.83, 1.07), (BX, 0, 2.9 + 0.535), glass, root)
    # outer frame + shooting square
    for (sz, off) in [((0.035, 1.83, 0.05), (BX - 0.002, 0, 3.945)), ((0.035, 1.83, 0.05), (BX - 0.002, 0, 2.925)),
                      ((0.035, 0.05, 1.07), (BX - 0.002, 0.89, 3.435)), ((0.035, 0.05, 1.07), (BX - 0.002, -0.89, 3.435)),
                      ((0.035, 0.59, 0.045), (BX - 0.004, 0, 3.53)), ((0.035, 0.59, 0.045), (BX - 0.004, 0, 3.1)),
                      ((0.035, 0.045, 0.45), (BX - 0.004, 0.295, 3.315)), ((0.035, 0.045, 0.45), (BX - 0.004, -0.295, 3.315))]:
        box("Frame", sz, off, frame, root)
    bpy.ops.mesh.primitive_torus_add(major_radius=0.23, minor_radius=0.012, major_segments=40, minor_segments=8)
    r = active(); r.data.transform(Matrix.Translation((0, 0, RIMZ)))
    finish(r, "RimMesh", rim, True, root)
    box("RimBracket", (0.16, 0.1, 0.04), (BX - 0.08, 0, RIMZ - 0.01), rim, root)
    # stanchion: arm from board back to a padded base behind the baseline
    box("BoardArm", (1.9, 0.12, 0.14), (BX + 0.95, 0, 3.6), steel, root)
    cyl("Pole", 0.11, 3.0, (BX + 1.95, 0, 2.1), steel, root, verts=20)
    box("BasePad", (1.3, 1.2, 0.95), (BX + 2.3, 0, 0.475), pad, root, bevel=0.06)
    box("PolePad", (0.32, 0.32, 1.6), (BX + 1.95, 0, 1.6), pad, root, bevel=0.04)
    # net: subdivided open cone turned into real strands with a wireframe modifier
    bpy.ops.mesh.primitive_cone_add(vertices=16, radius1=0.15, radius2=0.225, depth=0.44, end_fill_type="NOTHING")
    n = active()
    n.data.transform(Matrix.Translation((0, 0, RIMZ - 0.22)))
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.subdivide(number_cuts=3)
    bpy.ops.object.mode_set(mode="OBJECT")
    w = n.modifiers.new("wire", "WIREFRAME"); w.thickness = 0.008
    bpy.ops.object.modifier_apply(modifier=w.name)
    finish(n, "NetMesh", net, False, root)
    export("hoop.glb")

# ---------------------------------------------------------------- COURT
def wood_image():
    W, H = 2048, 1024
    rng = np.random.default_rng(7)
    img = np.zeros((H, W, 3), np.float32)
    base = np.array([0.86, 0.62, 0.38], np.float32)
    x = np.arange(W)
    ph = 16
    for r in range(H // ph):
        tone = 0.86 + rng.random() * 0.2
        seg = int(rng.integers(260, 720)); off = int(rng.integers(0, seg))
        grain = (np.sin(x * (0.02 + rng.random() * 0.03) + rng.random() * 6) * 0.5 + 0.5) * 0.07
        noise = rng.random(W) * 0.035
        row = base[None, :] * tone * (1 - grain - noise)[:, None]
        joints = ((x + off) % seg) < 2
        row[joints] *= 0.72
        block = np.repeat(row[None], ph, 0)
        block[-1] *= 0.78
        img[r * ph:(r + 1) * ph] = block
    rgba = np.concatenate([img, np.ones((H, W, 1), np.float32)], 2)
    im = bpy.data.images.new("WoodFloor", W, H)
    im.pixels.foreach_set(rgba.ravel())
    path = os.path.join(ROOT, "blender", "wood.png")
    im.filepath_raw = path; im.file_format = "PNG"; im.save()
    return im

class Lines:
    def __init__(self): self.v, self.f = [], []
    def strip(self, pts, w, z):
        for a, b in zip(pts, pts[1:]):
            a, b = Vector((a[0], a[1], 0)), Vector((b[0], b[1], 0))
            d = (b - a);
            if d.length < 1e-6: continue
            n = Vector((-d.y, d.x, 0)).normalized() * (w / 2)
            ext = d.normalized() * (w / 2)  # overlap segments so arcs have no gaps
            a2, b2 = a - ext * 0.3, b + ext * 0.3
            i = len(self.v)
            self.v += [(*(a2 + n).xy, z), (*(a2 - n).xy, z), (*(b2 - n).xy, z), (*(b2 + n).xy, z)]
            self.f.append((i, i + 1, i + 2, i + 3))
    def rect(self, x0, y0, x1, y1, z):
        i = len(self.v)
        self.v += [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)]
        self.f.append((i, i + 1, i + 2, i + 3))
    def disc(self, cx, cy, r, z, n=48):
        c = len(self.v); self.v.append((cx, cy, z))
        for k in range(n):
            a = 2 * math.pi * k / n
            self.v.append((cx + r * math.cos(a), cy + r * math.sin(a), z))
        for k in range(n):
            self.f.append((c, c + 1 + k, c + 1 + (k + 1) % n))

def arc(cx, cy, r, a0, a1, n=40):
    return [(cx + r * math.cos(a0 + (a1 - a0) * k / n), cy + r * math.sin(a0 + (a1 - a0) * k / n)) for k in range(n + 1)]

def build_court():
    reset(); MATS.clear()
    wood = mat("Wood", (1, 1, 1), 0.35, image=wood_image())
    apron = mat("Apron", (0.07, 0.09, 0.2), 0.6)
    white = mat("CourtLines", (0.97, 0.97, 0.95), 0.5)
    paint = mat("Paint", (0.75, 0.2, 0.08), 0.45)
    accent = mat("CenterLogo", (0.07, 0.09, 0.2), 0.45)
    logo_text = mat("LogoText", (1.0, 0.55, 0.1), 0.4)
    seats = mat("Seats", (0.12, 0.13, 0.17), 0.8)
    root = empty("Court")

    bpy.ops.mesh.primitive_plane_add(size=1)
    f = active(); f.data.transform(Matrix.Diagonal((28, 15, 1, 1)))
    finish(f, "Floor", wood, parent=root)
    bpy.ops.mesh.primitive_plane_add(size=1)
    a = active(); a.data.transform(Matrix.Diagonal((36, 22, 1, 1))); a.data.transform(Matrix.Translation((0, 0, -0.01)))
    finish(a, "ApronMesh", apron, parent=root)

    L = Lines(); P = Lines(); C = Lines()
    W = 0.06; Z = 0.006
    L.strip([(-14, -7.5), (14, -7.5), (14, 7.5), (-14, 7.5), (-14, -7.5)], W, Z)
    L.strip([(0, -7.5), (0, 7.5)], W, Z)
    L.strip(arc(0, 0, 1.8, 0, 2 * math.pi, 64), W, Z)
    C.disc(0, 0, 1.77, 0.004, 64)
    for s in (1, -1):
        rx = s * 12.425
        ftx = s * (14 - 5.8)
        P.rect(min(s * 14, ftx), -2.45, max(s * 14, ftx), 2.45, 0.004)
        L.strip([(s * 14, -2.45), (ftx, -2.45), (ftx, 2.45), (s * 14, 2.45)], W, Z)
        L.strip(arc(ftx, 0, 1.8, 0, 2 * math.pi, 64), W, Z)
        # three point line: corner straights + arc
        dx = math.sqrt(6.75 ** 2 - 6.6 ** 2)
        if s > 0:
            pts = [(14, 6.6), (rx - dx, 6.6)] + arc(rx, 0, 6.75, math.pi - math.asin(6.6 / 6.75), math.pi + math.asin(6.6 / 6.75), 80) + [(14, -6.6)]
        else:
            pts = [(-14, 6.6), (rx + dx, 6.6)] + arc(rx, 0, 6.75, math.asin(6.6 / 6.75), -math.asin(6.6 / 6.75), 80) + [(-14, -6.6)]
        L.strip(pts, W, Z)
        # restricted area
        L.strip(arc(rx, 0, 1.25, math.pi / 2 if s > 0 else -math.pi / 2, 3 * math.pi / 2 if s > 0 else math.pi / 2, 30), 0.05, Z)
        # lane hash marks
        for hx in (1.75, 2.85, 3.95):
            for sy in (1, -1):
                L.strip([(s * (14 - hx), sy * 2.45), (s * (14 - hx), sy * 2.65)], 0.05, Z)
    mesh_from("Lines", L.v, L.f, white, parent=root)
    mesh_from("PaintMesh", P.v, P.f, paint, parent=root)
    mesh_from("CenterDisc", C.v, C.f, accent, parent=root)

    def text(body, size, loc, rot_z, material, name):
        bpy.ops.object.text_add()
        t = active(); t.data.body = body; t.data.size = size
        t.data.align_x = "CENTER"; t.data.align_y = "CENTER"; t.data.extrude = 0.0
        t.location = loc; t.rotation_euler = (0, 0, rot_z)
        bpy.ops.object.convert(target="MESH")
        t = active(); t.name = name
        t.data.materials.clear(); t.data.materials.append(material)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        t.parent = root
    text("HH", 1.9, (0, 0, 0.008), 0, logo_text, "LogoHH")
    text("HARDWOOD HEAT", 1.1, (0, -8.6, 0.0), 0, logo_text, "ApronTextS")
    text("HARDWOOD HEAT", 1.1, (0, 8.6, 0.0), 0, logo_text, "ApronTextN")

    # ---- stands + crowd (each shirt colour is one joined mesh)
    shirt_cols = [(0.85, 0.2, 0.15), (0.15, 0.35, 0.85), (0.95, 0.75, 0.15), (0.9, 0.9, 0.9), (0.2, 0.2, 0.22), (0.95, 0.5, 0.1), (0.3, 0.7, 0.4)]
    crowd = [Lines() for _ in shirt_cols]
    heads = Lines()
    S = Lines()
    def cube(Lobj, cx, cy, cz, sx, sy, sz):
        i = len(Lobj.v)
        for dz in (-sz / 2, sz / 2):
            for dx, dy in ((-sx / 2, -sy / 2), (sx / 2, -sy / 2), (sx / 2, sy / 2), (-sx / 2, sy / 2)):
                Lobj.v.append((cx + dx, cy + dy, cz + dz))
        Lobj.f += [(i, i + 3, i + 2, i + 1), (i + 4, i + 5, i + 6, i + 7), (i, i + 1, i + 5, i + 4),
                   (i + 1, i + 2, i + 6, i + 5), (i + 2, i + 3, i + 7, i + 6), (i + 3, i, i + 4, i + 7)]
    TIERS, TD, TH = 9, 0.9, 0.45
    def stand(axis, sign, start, length):
        for t in range(TIERS):
            d0 = start + t * TD
            h = (t + 1) * TH
            if axis == "y":
                cube(S, 0, sign * (d0 + TD / 2), h / 2, length, TD, h)
            else:
                cube(S, sign * (d0 + TD / 2), 0, h / 2, TD, length, h)
            n = int(length / 0.62)
            for k in range(n):
                if random.random() < 0.18: continue
                u = -length / 2 + 0.31 + k * 0.62 + random.uniform(-0.05, 0.05)
                body = crowd[random.randrange(len(shirt_cols))]
                hh = random.uniform(0.62, 0.78)
                if axis == "y":
                    cx, cy = u, sign * (d0 + TD * 0.55)
                else:
                    cx, cy = sign * (d0 + TD * 0.55), u
                cube(body, cx, cy, h + hh / 2, 0.42, 0.32, hh)
                cube(heads, cx, cy, h + hh + 0.12, 0.2, 0.22, 0.24)
    stand("y", 1, 11.0, 36); stand("y", -1, 11.0, 36)
    stand("x", 1, 18.0, 22); stand("x", -1, 18.0, 22)
    mesh_from("Stands", S.v, S.f, seats, parent=root)
    for i, (lob, col) in enumerate(zip(crowd, shirt_cols)):
        mesh_from(f"Crowd{i}", lob.v, lob.f, mat(f"Shirt{i}", col, 0.9), parent=root)
    mesh_from("CrowdHeads", heads.v, heads.f, mat("CrowdSkin", (0.45, 0.3, 0.22), 0.8), parent=root)
    # scorer's table
    box("ScorersTable", (8, 0.8, 0.8), (0, -10.0, 0.4), mat("Table", (0.05, 0.05, 0.08), 0.5), root, bevel=0.03)
    box("TableStrip", (8.02, 0.02, 0.25), (0, -9.59, 0.55), mat("TableLED", (1.0, 0.5, 0.1), 0.3, emit=(1.0, 0.45, 0.05)), root)
    export("court.glb")

build_player()
build_ball()
build_hoop()
build_court()
print("ALL MODELS BUILT")

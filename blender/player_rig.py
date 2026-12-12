"""
Hardwood Heat v2 -- realistic player mesh + armature + skinning (PLAYER MESH agent).

Run directly to (re)build, export the rest-pose GLB and render previews:
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/player_rig.py
  -> client/models/player.glb (rest pose, no animations)
  -> blender/renders/player_{front,side,34,face,variants,pose_test}.png

Importing this module has no side effects. API for the ANIMS agent:
    import player_rig
    arm = player_rig.build_player_rig()      # clears the scene, builds everything, returns the armature
    ... author actions on `arm` ...
    player_rig.export_player_glb(path, animations=True)   # optional helper (sampled ACTIONS export)
    player_rig.rest_pose(arm)                # zero every pose bone
    player_rig.BONE_NAMES / DEFORM / MESH_NAMES / JOINTS / GLTF_EXPORT_SETTINGS

How the model is made (fully procedural, no external assets):
  * Anatomy is sculpted as a signed distance field: ~150 smooth-blended primitives (rib cage, pecs,
    lats, traps, deltoid heads, biceps/triceps, forearm masses, individual fingers and thumb, quads,
    hamstrings, calves, tendons, malleoli) plus a separate detailed head (cranium, brow ridge, eye
    sockets with lids, nose with alae/nostrils, lips, chin, jaw, cheekbones, ears with concha/helix).
  * The field is polygonised with a sparse block surface-nets mesher (Newton-projected vertices),
    decimated with a priority map (face/hands keep detail, regions under clothes are coarse), and a
    tangent-space normal map + albedo (tone variation, lips, palms, nails, AO) are baked from the
    high-res sculpt with Cycles.
  * Clothing/gear are SDF shells derived from the body (jersey drape with folds, loose shorts with
    crotch/side stripes/hem, crew socks with cuff, high-top sneakers with toe cap/mudguard/heel seams,
    laces, padded collar, separate cupsole), cut with implicit clip surfaces for clean edges.
  * Bone-heat automatic weights on the body (then cleaned: rigid head, hand isolation, no cross-leg
    weights, 4 influences); clothing weights are transferred from the body surface (side aware,
    smoothed); hair/brows/beard/headband/eyes are rigid to `head`, decals rigid to `spine_03`.

Conventions: metres, Blender Z up, player faces -Y, player's left = +X, height 2.00 m, root at the
floor between the feet. Rest pose is an A-pose (arms ~47 deg below horizontal, slight elbow bend).
Every bone's roll is set so its local +Z axis points to the player's front (-Y) at rest (feet/toes:
+Z up; thumbs: +Z toward the back of the hand). Bones point along local +Y (Blender convention), so a
POSITIVE rotation about local X swings a bone's tip toward the player's front: spine/neck/head bend
forward, thigh = hip flexion, upperarm = arm forward, lowerarm = elbow flexion, calf: knee flexion
is NEGATIVE X. `ball` (non-deform, child of root) rests at the right hip, ball centre
(-0.345, -0.02, 0.985).
"""
import bpy
import bmesh
import hashlib
import math
import os
import sys
import tempfile
import time

import numpy as np
from mathutils import Matrix, Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT_GLB = os.path.join(ROOT, "client", "models", "player.glb")
RENDER_DIR = os.path.join(HERE, "renders")

# ---------------------------------------------------------------------------------------------
# Signed-distance-field modelling engine (numpy) + sparse block surface-nets mesher.
# ---------------------------------------------------------------------------------------------
import numpy as np

BIG = 1.0e3


def _nrm(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def frame(axis, fwd):
    """3x3 matrix whose columns are (u along axis, f ~fwd orthogonalised, s = u x f)."""
    u = _nrm(axis)
    f = np.asarray(fwd, float)
    f = _nrm(f - u * np.dot(f, u))
    s = np.cross(u, f)
    return np.stack([u, f, s], 1)


def rot_x(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]], float)


def rot_y(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], float)


def rot_z(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], float)


def smin(a, b, k):
    if k <= 0:
        return np.minimum(a, b)
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def smax(a, b, k):
    return -smin(-a, -b, k)


class Node:
    c = np.zeros(3)
    r = BIG

    def ev(self, P, bc, br, band):
        raise NotImplementedError

    def __call__(self, P):
        P = np.asarray(P, float).reshape(-1, 3)
        d = self.ev(P, np.zeros(3), BIG * 10, BIG * 10)
        return np.full(len(P), BIG) if d is None else d


class Prim(Node):
    def ev(self, P, bc, br, band):
        if np.linalg.norm(bc - self.c) - self.r - br > band:
            return None
        return self.d(P)


class Sphere(Prim):
    def __init__(self, c, r):
        self.c = np.asarray(c, float); self.rad = r; self.r = r

    def d(self, P):
        return np.linalg.norm(P - self.c, axis=1) - self.rad


class Ellipsoid(Prim):
    def __init__(self, c, radii, R=None):
        self.c = np.asarray(c, float)
        self.rr = np.asarray(radii, float)
        self.R = np.eye(3) if R is None else np.asarray(R, float)
        self.r = float(self.rr.max())

    def d(self, P):
        q = (P - self.c) @ self.R
        k0 = np.linalg.norm(q / self.rr, axis=1)
        k1 = np.linalg.norm(q / (self.rr * self.rr), axis=1)
        return k0 * (k0 - 1.0) / np.maximum(k1, 1e-9)


class RoundCone(Prim):
    """Round cone between a (radius ra) and b (radius rb). Optional elliptic cross-section:
    sq=(sf, ss) scales the cross-section along fwd / side of frame(b-a, fwd)."""

    def __init__(self, a, b, ra, rb, sq=None, fwd=(0, -1, 0.001)):
        self.a = np.asarray(a, float); self.b = np.asarray(b, float)
        self.ra = float(ra); self.rb = float(rb)
        self.c = (self.a + self.b) * 0.5
        self.sq = sq
        m = max(1.0, *(sq or (1.0, 1.0)))
        self.r = np.linalg.norm(self.b - self.a) * 0.5 + max(ra, rb) * m
        if sq is not None:
            self.F = frame(self.b - self.a, fwd)
            self.S = np.array([1.0, 1.0 / sq[0], 1.0 / sq[1]])
            self.mul = min(1.0, sq[0], sq[1])

    def d(self, P):
        a, b = self.a, self.b
        if self.sq is not None:
            q = ((P - a) @ self.F) * self.S
            pa = q
            ba = np.array([np.linalg.norm(b - a), 0.0, 0.0])
        else:
            pa = P - a
            ba = b - a
        r1, r2 = self.ra, self.rb
        l2 = float(ba @ ba)
        rr = r1 - r2
        a2 = l2 - rr * rr
        il2 = 1.0 / l2
        y = pa @ ba
        z = y - l2
        xv = pa * l2 - np.outer(y, ba)
        x2 = np.einsum("ij,ij->i", xv, xv)
        y2 = y * y * l2
        z2 = z * z * l2
        k = np.sign(rr) * rr * rr * x2
        d1 = np.sqrt(x2 + z2) * il2 - r2
        d2 = np.sqrt(x2 + y2) * il2 - r1
        d3 = (np.sqrt(np.maximum(x2 * a2 * il2, 0)) + y * rr) * il2 - r1
        out = np.where(np.sign(z) * a2 * z2 > k, d1, np.where(np.sign(y) * a2 * y2 < k, d2, d3))
        if self.sq is not None:
            out = out * self.mul
        return out


def Capsule(a, b, r, **kw):
    return RoundCone(a, b, r, r, **kw)


class RoundBox(Prim):
    def __init__(self, c, half, rad, R=None):
        self.c = np.asarray(c, float)
        self.h = np.asarray(half, float)
        self.rad = rad
        self.R = np.eye(3) if R is None else np.asarray(R, float)
        self.r = float(np.linalg.norm(self.h))

    def d(self, P):
        q = np.abs((P - self.c) @ self.R) - self.h + self.rad
        return (np.linalg.norm(np.maximum(q, 0), axis=1)
                + np.minimum(q.max(axis=1), 0) - self.rad)


class Plane(Prim):
    """dot(p - p0, n) : negative on the side opposite to n."""

    def __init__(self, p0, n):
        self.p0 = np.asarray(p0, float); self.n = _nrm(n)
        self.c = self.p0; self.r = BIG * 100

    def ev(self, P, bc, br, band):
        return self.d(P)

    def d(self, P):
        return (P - self.p0) @ self.n


class Torus(Prim):
    """Torus around a vertical axis through c (major radius R, minor r)."""

    def __init__(self, c, R, rr, sq=1.0):
        self.c = np.asarray(c, float); self.R = R; self.rr = rr; self.sq = sq
        self.r = R + rr

    def d(self, P):
        q = P - self.c
        a = np.sqrt(q[:, 0] ** 2 + (q[:, 1] * self.sq) ** 2) - self.R
        return np.sqrt(a * a + q[:, 2] ** 2) - self.rr


class Neg(Node):
    """Complement (inside <-> outside). Never culled."""

    def __init__(self, a):
        self.a = a; self.c = np.zeros(3); self.r = BIG * 100

    def ev(self, P, bc, br, band):
        d = self.a.ev(P, bc, br, BIG * 10)
        return np.full(len(P), -BIG) if d is None else -d


class SphereCloud(Node):
    """Smooth union (log-sum-exp, softness k) of many spheres, evaluated vectorised."""

    def __init__(self, centers, radii, k):
        self.C = np.asarray(centers, float); self.R = np.asarray(radii, float); self.k = k
        lo = (self.C - self.R[:, None]).min(0); hi = (self.C + self.R[:, None]).max(0)
        self.c = (lo + hi) * 0.5; self.r = float(np.linalg.norm(hi - lo) * 0.5)

    def ev(self, P, bc, br, band):
        sel = np.linalg.norm(self.C - bc, axis=1) - self.R - br <= band + 4 * self.k
        if not sel.any():
            return None
        C = self.C[sel]; R = self.R[sel]
        out = np.empty(len(P))
        step = max(128, int(3.0e6 / (3 * len(C))))
        for i in range(0, len(P), step):
            Q = P[i:i + step]
            D = np.sqrt(((Q[:, None, :] - C[None, :, :]) ** 2).sum(-1)) - R[None, :]
            m = D.min(1)
            out[i:i + step] = m - self.k * np.log(np.exp(-(D - m[:, None]) / self.k).sum(1))
        return out


class Engrave(Node):
    """Cut grooves (zero sets of groove_fn, half width w, depth dep) into the surface of a."""

    def __init__(self, a, groove_fn, w, dep, k=0.0008):
        self.a, self.g, self.w, self.dep, self.k = a, groove_fn, w, dep, k
        self.c, self.r = a.c, a.r

    def ev(self, P, bc, br, band):
        d = self.a.ev(P, bc, br, band + self.k)
        if d is None:
            return None
        cut = np.maximum(self.g(P) - self.w, -d - self.dep)
        return smax(d, -cut, self.k)


def sstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


class Func(Node):
    """Arbitrary function node (never culled)."""

    def __init__(self, fn):
        self.fn = fn; self.c = np.zeros(3); self.r = BIG * 100

    def ev(self, P, bc, br, band):
        return self.fn(P)


def _enclose(nodes):
    cs = np.array([n.c for n in nodes]); rs = np.array([n.r for n in nodes])
    if rs.max() >= BIG:
        return np.zeros(3), BIG * 100
    lo = (cs - rs[:, None]).min(0); hi = (cs + rs[:, None]).max(0)
    c = (lo + hi) * 0.5
    r = float(max(np.linalg.norm(cs - c, axis=1) + rs))
    return c, r


class Union(Node):
    def __init__(self, children, k=0.0):
        self.ch = [c for c in children if c is not None]
        self.k = k
        self.c, self.r = _enclose(self.ch)

    def ev(self, P, bc, br, band):
        if np.linalg.norm(bc - self.c) - self.r - br > band:
            return None
        d = None
        for ch in self.ch:
            v = ch.ev(P, bc, br, band + self.k)
            if v is None:
                continue
            d = v if d is None else smin(d, v, self.k)
        return d


class Sub(Node):
    def __init__(self, a, b, k=0.0):
        self.a, self.b, self.k = a, b, k
        self.c, self.r = a.c, a.r

    def ev(self, P, bc, br, band):
        da = self.a.ev(P, bc, br, band + self.k)
        if da is None:
            return None
        db = self.b.ev(P, bc, br, band + self.k)
        if db is None:
            return da
        return smax(da, -db, self.k)


class Inter(Node):
    def __init__(self, a, b, k=0.0):
        self.a, self.b, self.k = a, b, k
        self.c, self.r = (a.c, a.r) if a.r <= b.r else (b.c, b.r)

    def ev(self, P, bc, br, band):
        da = self.a.ev(P, bc, br, band + self.k)
        if da is None:
            return None
        db = self.b.ev(P, bc, br, band + self.k)
        if db is None:
            return None
        return smax(da, db, self.k)


class Offset(Node):
    def __init__(self, a, off):
        self.a, self.off = a, off
        self.c, self.r = a.c, a.r + max(off, 0)

    def ev(self, P, bc, br, band):
        d = self.a.ev(P, bc, br, band + max(self.off, 0))
        return None if d is None else d - self.off


class Displace(Node):
    def __init__(self, a, fn, amp):
        self.a, self.fn, self.amp = a, fn, amp
        self.c, self.r = a.c, a.r + amp

    def ev(self, P, bc, br, band):
        d = self.a.ev(P, bc, br, band + self.amp)
        return None if d is None else d + self.fn(P)


class MirrorX(Node):
    """Evaluates the child at (|x|, y, z): the child is modelled on the +X (player's left) side."""

    def __init__(self, a):
        self.a = a
        self.c = a.c * np.array([0, 1, 1]); self.r = a.r + abs(a.c[0])

    def ev(self, P, bc, br, band):
        Q = P.copy(); Q[:, 0] = np.abs(Q[:, 0])
        bq = bc.copy(); bq[0] = abs(bq[0])
        return self.a.ev(Q, bq, br, band)


class Warp(Node):
    """Evaluate child at fn(P) (fn must be ~distance preserving locally)."""

    def __init__(self, a, fn, slack=0.05):
        self.a, self.fn, self.slack = a, fn, slack
        self.c, self.r = a.c, a.r + slack

    def ev(self, P, bc, br, band):
        return self.a.ev(self.fn(P), bc, br + self.slack, band)


class SinNoise:
    """Cheap smooth isotropic noise: sum of random plane waves. Returns values in about [-1, 1]."""

    def __init__(self, freq, n=10, seed=0, octaves=1, gain=0.5):
        rng = np.random.default_rng(seed)
        W, A, PH = [], [], []
        f, a = freq, 1.0
        for _ in range(octaves):
            dirs = rng.normal(size=(n, 3))
            dirs /= np.linalg.norm(dirs, axis=1)[:, None]
            W.append(dirs * f * 2 * np.pi * rng.uniform(0.8, 1.25, (n, 1)))
            A.append(np.full(n, a))
            PH.append(rng.uniform(0, 2 * np.pi, n))
            f *= 2.03; a *= gain
        self.W = np.concatenate(W); self.A = np.concatenate(A); self.PH = np.concatenate(PH)
        self.norm = 1.0 / np.sqrt((self.A ** 2).sum() * 0.5)

    def __call__(self, P):
        return (np.sin(P @ self.W.T + self.PH) * self.A).sum(1) * self.norm * 0.6


# ---------------------------------------------------------------------------------------------
# Sparse surface nets
# ---------------------------------------------------------------------------------------------
def _cell_vertices(S, org, h):
    """S: samples (n+1)^3 for n^3 cells. Returns (mask cells with surface, positions)."""
    n0, n1, n2 = (s - 1 for s in S.shape)
    inside = S < 0
    acc = np.zeros((n0, n1, n2, 3)); cnt = np.zeros((n0, n1, n2))
    for ax in range(3):
        sl0 = [slice(None)] * 3; sl1 = [slice(None)] * 3
        sl0[ax] = slice(0, -1); sl1[ax] = slice(1, None)
        a = S[tuple(sl0)]; b = S[tuple(sl1)]
        x = inside[tuple(sl0)] != inside[tuple(sl1)]
        t = np.where(x, a / np.where(x, a - b, 1.0), 0.0)
        # edge positions in local grid units
        idx = np.indices(a.shape, dtype=float)
        pos = np.stack([idx[0], idx[1], idx[2]], -1)
        pos[..., ax] += t
        pos *= x[..., None]
        xf = x.astype(float)
        # edge along ax at (i,j,k) touches cells offset in the two other axes by -1/0
        o1, o2 = [d for d in range(3) if d != ax]
        for d1 in (0, 1):
            for d2 in (0, 1):
                src = [slice(None)] * 3
                dst = [slice(None)] * 3
                # cell index c = edge index - d   (cell c touches edges at c and c+1)
                # edge index e in other axis touches cells e-1 and e
                src[o1] = slice(d1, d1 + (n0, n1, n2)[o1])
                src[o2] = slice(d2, d2 + (n0, n1, n2)[o2])
                acc += pos[tuple(src)]
                cnt += xf[tuple(src)]
    m = cnt > 0
    P = acc[m] / cnt[m][:, None]
    return m, P


CH = 4
OFFS = np.indices((CH, CH, CH)).reshape(3, -1).T


def mesh_sdf(node, lo, hi, h, block=30, project=2, verbose=False):
    """Mesh the zero level set of node inside the box [lo, hi] at cell size h.
    Returns (verts (N,3), quads (M,4)) with outward winding."""
    import time
    t0 = time.time()
    lo = np.floor(np.asarray(lo, float) / h) * h
    hi = np.asarray(hi, float)
    dims = np.ceil((hi - lo) / h).astype(int)
    nb = np.ceil(dims / block).astype(int)
    B = block
    # coarse block culling
    bi = np.stack(np.meshgrid(*[np.arange(n) for n in nb], indexing="ij"), -1).reshape(-1, 3)
    centers = lo + (bi + 0.5) * B * h
    dc = node(centers)
    half = B * h * 0.5 * np.sqrt(3)
    keep = np.abs(dc) < half * 1.35 + 2 * h
    bi = bi[keep]
    if verbose:
        print(f"  mesh_sdf: {len(bi)}/{len(keep)} blocks, grid {dims}")
    assert (block + 2) % CH == 0
    KX, KY = int(nb[0] * B) + 4, int(nb[1] * B) + 4
    keys_all, pos_all, quads_all = [], [], []
    band = 3.0 * h
    for b in bi:
        base = b * B  # global sample index of local sample 1
        o = lo + (base - 1) * h
        bc = lo + (base + B * 0.5) * h
        br = (B + 2) * h * 0.5 * np.sqrt(3)
        # hierarchical: chunks of CH^3 samples; only chunks near the surface are evaluated densely
        nc = (B + 2) // CH
        cc = (np.indices((nc, nc, nc)).reshape(3, -1).T * CH + (CH - 1) * 0.5 - 1)
        Pc = cc * h + lo + base * h
        dcen = node.ev(Pc, bc, br, BIG)
        if dcen is None:
            continue
        near = np.abs(dcen) < (CH - 1) * h * 0.5 * np.sqrt(3) * 1.4 + 2.5 * h
        if not near.any():
            continue
        S = np.repeat(np.repeat(np.repeat(dcen.reshape(nc, nc, nc), CH, 0), CH, 1), CH, 2)
        ci = np.argwhere(near.reshape(nc, nc, nc))
        sub = (ci[:, None, :] * CH + OFFS[None, :, :]).reshape(-1, 3)
        Pg = (sub - 1) * h + lo + base * h
        d = node.ev(Pg, bc, br, band)
        if d is None:
            continue
        S[sub[:, 0], sub[:, 1], sub[:, 2]] = d
        if (S < 0).all() or (S >= 0).all():
            continue
        m, Pl = _cell_vertices(S, o, h)
        if len(Pl) == 0:
            continue
        cidx = np.argwhere(m)  # local cell index (0 .. B) ; global cell = base - 1 + c
        P = o + Pl * h
        # Newton projection onto the surface
        for _ in range(project):
            e = h * 0.25
            dd = node.ev(P, bc, br, band)
            if dd is None:
                break
            gr = np.stack([(node.ev(P + np.array(v) * e, bc, br, band) - dd) / e
                           for v in ((1, 0, 0), (0, 1, 0), (0, 0, 1))], 1)
            g2 = np.maximum((gr * gr).sum(1), 1e-6)
            step = -(dd / g2)[:, None] * gr
            ln = np.linalg.norm(step, axis=1)
            step *= (np.minimum(ln, h * 0.6) / np.maximum(ln, 1e-12))[:, None]
            P = P + step
        gcell = cidx + base - 1 + 1  # +1 so index >= 0
        key = gcell[:, 0] + KX * (gcell[:, 1] + KY * gcell[:, 2])
        keys_all.append(key); pos_all.append(P)
        # quads for owned edges: local sample start s in [1, B] along all axes
        inside = S < 0
        for ax in range(3):
            o1, o2 = [dd_ for dd_ in range(3) if dd_ != ax]
            sl0 = [slice(1, B + 1)] * 3
            sl1 = [slice(1, B + 1)] * 3
            sl1[ax] = slice(2, B + 2)
            a_in = inside[tuple(sl0)]; b_in = inside[tuple(sl1)]
            x = a_in != b_in
            if not x.any():
                continue
            e = np.argwhere(x) + 1  # local sample index of edge start
            flip = ~a_in[x]  # inside at the high end -> normal points -ax
            # cells: c[ax]=e[ax]; c[o1]=e[o1]-1 / e[o1]; c[o2]=e[o2]-1 / e[o2]
            cs = []
            for d1, d2 in ((1, 1), (0, 1), (0, 0), (1, 0)):
                c = e.copy()
                c[:, o1] -= d1; c[:, o2] -= d2
                gc = c + base - 1 + 1
                cs.append(gc[:, 0] + KX * (gc[:, 1] + KY * gc[:, 2]))
            q = np.stack(cs, 1)
            # (b-1,c-1),(b,c-1),(b,c),(b-1,c) with (a,b,c) cyclic is CCW seen from +a
            cyc = (ax, o1, o2) in ((0, 1, 2), (1, 2, 0), (2, 0, 1))
            rev = flip if cyc else ~flip
            q[rev] = q[rev][:, ::-1]
            quads_all.append(q)
    if not keys_all:
        return np.zeros((0, 3)), np.zeros((0, 4), int)
    keys = np.concatenate(keys_all); pos = np.concatenate(pos_all)
    uk, first = np.unique(keys, return_index=True)
    verts = pos[first]
    quads = np.concatenate(quads_all)
    qi = np.searchsorted(uk, quads)
    ok = (qi < len(uk)) & (uk[np.minimum(qi, len(uk) - 1)] == quads)
    qi = qi[ok.all(1)]
    if verbose:
        print(f"  mesh_sdf: {len(verts)} verts {len(qi)} quads in {time.time() - t0:.1f}s")
    return verts, qi


def quads_to_tris(V, Q):
    d02 = np.linalg.norm(V[Q[:, 0]] - V[Q[:, 2]], axis=1)
    d13 = np.linalg.norm(V[Q[:, 1]] - V[Q[:, 3]], axis=1)
    a = d02 <= d13
    T1 = np.where(a[:, None], Q[:, [0, 1, 2]], Q[:, [0, 1, 3]])
    T2 = np.where(a[:, None], Q[:, [0, 2, 3]], Q[:, [1, 2, 3]])
    return np.concatenate([T1, T2])


def clip_tris(V, T, C):
    """Keep the part of the triangle mesh where C(p) < 0. Cuts triangles along the zero set
    of C (linear interpolation on edges). Returns (V2, T2)."""
    c = C(V) if callable(C) else C
    neg = c < 0
    nin = neg[T].sum(1)
    keep_full = T[nin == 3]
    part = T[(nin == 1) | (nin == 2)]
    newV = [V]
    edge_map = {}
    nv = len(V)
    out = [keep_full]
    # vectorised edge interpolation
    if len(part):
        ea = np.concatenate([part[:, [0, 1]], part[:, [1, 2]], part[:, [2, 0]]])
        cross = neg[ea[:, 0]] != neg[ea[:, 1]]
        ea = ea[cross]
        ea = np.sort(ea, 1)
        ue = np.unique(ea, axis=0)
        ca = c[ue[:, 0]]; cb = c[ue[:, 1]]
        t = ca / (ca - cb)
        P = V[ue[:, 0]] + (V[ue[:, 1]] - V[ue[:, 0]]) * t[:, None]
        newV.append(P)
        ekey = ue[:, 0].astype(np.int64) * (nv + 1) + ue[:, 1]

        def eid(i, j):
            a = np.minimum(i, j).astype(np.int64); b = np.maximum(i, j)
            return nv + np.searchsorted(ekey, a * (nv + 1) + b)
        # rotate each partial triangle so that vertex 0 is the "odd one out"
        for want in (1, 2):
            tri = part[part_n(neg, part) == want]
            if not len(tri):
                continue
            ng = neg[tri]
            odd = ng if want == 1 else ~ng
            r = np.argmax(odd, 1)
            idx = (np.arange(3)[None, :] + r[:, None]) % 3
            tt = np.take_along_axis(tri, idx, 1)
            a, b, cc = tt[:, 0], tt[:, 1], tt[:, 2]
            eab = eid(a, b); eac = eid(a, cc)
            if want == 1:  # only a is inside
                out.append(np.stack([a, eab, eac], 1))
            else:  # a outside, b and c inside
                out.append(np.stack([eab, b, cc], 1))
                out.append(np.stack([eab, cc, eac], 1))
    V2 = np.concatenate(newV)
    T2 = np.concatenate(out) if out else np.zeros((0, 3), int)
    # compact
    used = np.unique(T2)
    remap = np.full(len(V2), -1); remap[used] = np.arange(len(used))
    return V2[used], remap[T2]


def part_n(neg, part):
    return neg[part].sum(1)
# ---------------------------------------------------------------------------------------------
# Skeleton landmarks (Blender coords: X = player's left, -Y = player's front, Z up, metres)
# ---------------------------------------------------------------------------------------------
def _rotate_towards(u, target, ang):
    u = _nrm(u)
    t = np.asarray(target, float)
    t = _nrm(t - u * np.dot(t, u))
    return _nrm(u * np.cos(ang) + t * np.sin(ang))


FWD = np.array([0.0, -1.0, 0.0])
_A = np.radians(47.0)
SHOULDER = np.array([0.190, 0.020, 1.612])
UA_DIR = _nrm((np.cos(_A), -0.13, -np.sin(_A)))
ELBOW = SHOULDER + 0.365 * UA_DIR
FA_DIR = _rotate_towards(UA_DIR, FWD, np.radians(14.0))
WRIST = ELBOW + 0.292 * FA_DIR
HAND_DIR = _rotate_towards(FA_DIR, np.cross(FA_DIR, _nrm(FWD - FA_DIR * np.dot(FWD, FA_DIR))),
                           np.radians(6.0))
MCP = WRIST + 0.098 * HAND_DIR
HIP = np.array([0.097, 0.000, 1.030])
KNEE = np.array([0.110, -0.010, 0.565])
ANKLE = np.array([0.121, 0.030, 0.094])
HEEL = np.array([0.121, 0.072, 0.034])
BALL = np.array([0.131, -0.122, 0.022])
TOE = np.array([0.137, -0.203, 0.020])

JOINTS = {
    "root": (0.0, 0.0, 0.0),
    "pelvis": (0.0, 0.006, 1.035),
    "spine_01": (0.0, 0.006, 1.140),
    "spine_02": (0.0, 0.010, 1.275),
    "spine_03": (0.0, 0.016, 1.410),
    "neck": (0.0, 0.022, 1.630),
    "head": (0.0, 0.014, 1.770),
    "head_end": (0.0, 0.014, 1.985),
}


class Seg:
    """Limb segment frame. u along a->b, f = player-forward (orthogonalised), s = u x f.
    For the left arm and left leg s points medially (towards the body / palm side)."""

    def __init__(self, a, b, fwd=FWD):
        self.a = np.asarray(a, float); self.b = np.asarray(b, float)
        self.L = float(np.linalg.norm(self.b - self.a))
        self.F = frame(self.b - self.a, fwd)
        self.u, self.f, self.s = self.F[:, 0], self.F[:, 1], self.F[:, 2]

    def at(self, t, f=0.0, s=0.0):
        return self.a + self.u * self.L * t + self.f * f + self.s * s

    def ell(self, t, f, s, ru, rf, rs):
        return Ellipsoid(self.at(t, f, s), (ru, rf, rs), self.F)

    def cone(self, t0, t1, r0, r1, f0=0.0, s0=0.0, f1=0.0, s1=0.0, sq=None):
        return RoundCone(self.at(t0, f0, s0), self.at(t1, f1, s1), r0, r1, sq=sq, fwd=self.f)


UPPER_ARM = Seg(SHOULDER, ELBOW)
FOREARM = Seg(ELBOW, WRIST)
HAND = Seg(WRIST, MCP)
THIGH = Seg(HIP, KNEE)
CALF = Seg(KNEE, ANKLE)


def _finger_chain(base, lens, r0, r1, splay, curl):
    """Returns list of RoundCones for one finger and the tip position."""
    d = _nrm(HAND.u * np.cos(splay) + HAND.f * np.sin(splay))
    parts = []
    p = base
    acc = 0.0
    n = len(lens)
    for i, (L, c) in enumerate(zip(lens, curl)):
        acc += c
        di = _nrm(d * np.cos(acc) + HAND.s * np.sin(acc))
        q = p + di * L
        ra = r0 + (r1 - r0) * (i / n)
        rb = r0 + (r1 - r0) * ((i + 1) / n)
        parts.append(RoundCone(p, q, ra, rb, sq=(1.0, 0.86), fwd=HAND.f))
        p = q
    return parts, p


FINGERS = [  # (f offset at MCP, t at MCP, lengths, r0, r1, splay deg)
    (0.031, 0.975, (0.047, 0.028, 0.024), 0.0102, 0.0083, 5.0),
    (0.010, 1.000, (0.051, 0.032, 0.026), 0.0104, 0.0085, 0.5),
    (-0.011, 0.985, (0.048, 0.030, 0.025), 0.0099, 0.0081, -4.5),
    (-0.030, 0.940, (0.038, 0.023, 0.021), 0.0088, 0.0071, -10.0),
]
FINGER_CURL = np.radians([11.0, 24.0, 18.0])
THUMB_BASE = HAND.at(0.13, 0.026, 0.010)
THUMB_DIR = _nrm(0.78 * HAND.u + 0.50 * HAND.f + 0.38 * HAND.s)


def thumb_chain():
    parts = []
    p = THUMB_BASE
    d = THUMB_DIR
    acc = 0.0
    spec = ((0.050, 0.0150, 0.0118, 0.0), (0.035, 0.0112, 0.0100, 0.20), (0.029, 0.0100, 0.0085, 0.22))
    for L, ra, rb, c in spec:
        acc += c
        di = _nrm(d * np.cos(acc) + HAND.s * np.sin(acc))
        q = p + di * L
        parts.append(RoundCone(p, q, ra, rb, sq=(0.92, 1.0), fwd=HAND.f))
        p = q
    return parts, p


def finger_tips():
    tips = []
    for fo, t, lens, r0, r1, spl in FINGERS:
        _, tip = _finger_chain(HAND.at(t, fo, -0.002), lens, r0, r1, np.radians(spl), FINGER_CURL)
        tips.append(tip)
    return tips


# ---------------------------------------------------------------------------------------------
# Body SDF (modelled on the +X side, mirrored)
# ---------------------------------------------------------------------------------------------
def sdf_torso_parts():
    E = Ellipsoid
    core = [
        E((0, 0.012, 1.445), (0.150, 0.112, 0.200)),            # rib cage
        E((0, 0.008, 1.545), (0.170, 0.100, 0.100)),             # upper chest / shoulder girdle
        E((0, 0.006, 1.245), (0.143, 0.098, 0.150)),             # abdomen
        E((0, 0.016, 1.080), (0.133, 0.102, 0.112)),             # pelvis
        E((0.104, 0.012, 1.010), (0.040, 0.062, 0.070)),         # greater trochanter / hip side
        E((0.172, 0.012, 1.632), (0.044, 0.048, 0.032)),         # acromion / shoulder cap
    ]
    muscles = [
        E((0.080, -0.083, 1.490), (0.092, 0.034, 0.066), rot_y(0.15)),   # pec major
        RoundCone((0.120, -0.070, 1.490), (0.185, -0.032, 1.550), 0.032, 0.022),  # pec -> humerus
        E((0.118, 0.040, 1.420), (0.042, 0.080, 0.140), rot_y(0.32)),    # lats
        E((0.112, -0.004, 1.200), (0.022, 0.060, 0.100)),                 # obliques / flank
        E((0.066, 0.068, 1.575), (0.078, 0.040, 0.100)),                  # upper trapezius back
        E((0.094, 0.090, 1.490), (0.066, 0.028, 0.086), rot_y(-0.2)),    # scapula / infraspinatus
        E((0.066, 0.072, 1.005), (0.072, 0.066, 0.096), rot_x(0.22)),    # glutes
        E((0.040, 0.108, 1.300), (0.030, 0.020, 0.150)),                  # spinal erectors
    ]
    traps = RoundCone((0.0, 0.040, 1.695), (0.152, 0.024, 1.650), 0.050, 0.028)
    clav = Capsule((0.026, -0.058, 1.630), (0.150, -0.016, 1.648), 0.0075)
    return core, muscles, traps, clav


def sdf_abs(torso):
    parts = []
    for z, hz in ((1.372, 0.027), (1.305, 0.027), (1.238, 0.029), (1.168, 0.034)):
        x = 0.034
        ys = np.linspace(-0.2, 0.0, 400)
        P = np.stack([np.full_like(ys, x), ys, np.full_like(ys, z)], 1)
        d = torso(P)
        yf = ys[np.argmax(d < 0)]
        parts.append(Ellipsoid((x, yf + 0.006, z), (0.028, 0.010, hz)))
    return parts


def sdf_neck():
    E = Ellipsoid
    return Union([
        RoundCone((0, 0.024, 1.600), (0, 0.016, 1.775), 0.066, 0.054),
        Capsule((0.050, 0.018, 1.800), (0.016, -0.056, 1.636), 0.0165),   # sternocleidomastoid
        E((0, -0.041, 1.712), (0.0120, 0.011, 0.017)),                    # larynx
    ], 0.018)


def sdf_arm():
    A, F, Hd = UPPER_ARM, FOREARM, HAND
    up = Union([
        A.cone(0.0, 1.0, 0.055, 0.041),
        # deltoid (lateral, anterior, posterior heads)
        A.ell(0.10, 0.0, -0.031, 0.105, 0.050, 0.049),
        A.ell(0.12, 0.032, -0.012, 0.100, 0.040, 0.042),
        A.ell(0.12, -0.034, -0.010, 0.100, 0.040, 0.042),
        A.cone(0.18, 0.46, 0.022, 0.012, 0.0, -0.032, 0.0, -0.022),
        A.ell(0.56, 0.030, 0.002, 0.135, 0.042, 0.040),     # biceps
        A.ell(0.42, -0.032, 0.008, 0.150, 0.042, 0.038),    # triceps long head
        A.ell(0.40, -0.021, -0.025, 0.120, 0.032, 0.031),   # triceps lateral head
        A.ell(0.74, 0.006, -0.026, 0.085, 0.022, 0.020),    # brachialis
        A.ell(0.99, -0.028, 0.0, 0.022, 0.016, 0.018),      # olecranon
        A.ell(0.97, 0.0, 0.030, 0.016, 0.013, 0.012),       # medial epicondyle
    ], 0.016)
    fore = Union([
        F.cone(0.0, 1.0, 0.039, 0.026, sq=(1.15, 0.78)),
        F.ell(0.24, 0.016, -0.020, 0.115, 0.033, 0.032),    # brachioradialis / extensors
        F.ell(0.27, -0.004, 0.022, 0.125, 0.032, 0.030),    # flexors
        F.ell(0.30, -0.018, -0.016, 0.120, 0.027, 0.025),   # extensor carpi ulnaris
        F.ell(0.97, -0.026, -0.006, 0.010, 0.008, 0.008),   # ulnar styloid
    ], 0.014)
    palm = Union([
        RoundBox(Hd.at(0.50, 0.0, 0.001), (0.050, 0.044, 0.0145), 0.012, Hd.F),
        Hd.ell(0.32, 0.027, 0.011, 0.036, 0.019, 0.016),    # thenar
        Hd.ell(0.45, -0.031, 0.008, 0.042, 0.012, 0.012),   # hypothenar
        Hd.ell(0.08, 0.0, 0.0, 0.026, 0.036, 0.020),        # wrist / carpals
    ], 0.012)
    fingers = []
    for fo, t, lens, r0, r1, spl in FINGERS:
        parts, _ = _finger_chain(Hd.at(t, fo, -0.002), lens, r0, r1, np.radians(spl), FINGER_CURL)
        fingers.append(Union(parts, 0.004))
        fingers.append(Sphere(Hd.at(t - 0.02, fo, -0.010), 0.0105))   # knuckle
    tparts, _ = thumb_chain()
    thumb = Union(tparts, 0.004)
    hand = Union([palm, Union(fingers, 0.0015), thumb], 0.010)
    return Union([up, fore, hand], 0.012), dict(upper=up, fore=fore, hand=hand)


def sdf_leg():
    T, C = THIGH, CALF
    thigh = Union([
        RoundCone(HIP + np.array([-0.002, 0.0, -0.02]), KNEE + np.array([0, 0.002, 0.015]), 0.096, 0.058),
        T.ell(0.42, 0.049, 0.0, 0.210, 0.047, 0.050),       # rectus femoris
        T.ell(0.52, 0.012, -0.048, 0.220, 0.050, 0.050),    # vastus lateralis
        T.ell(0.80, 0.029, 0.038, 0.090, 0.046, 0.040),     # vastus medialis
        T.ell(0.45, -0.050, 0.0, 0.230, 0.048, 0.055),      # hamstrings
        T.ell(0.22, -0.004, 0.050, 0.170, 0.055, 0.050),    # adductors
    ], 0.020)
    knee = Union([
        T.ell(0.975, 0.046, 0.0, 0.030, 0.016, 0.027),      # patella
        Capsule(T.at(1.0, 0.044, 0.0), C.at(0.12, 0.040, 0.0), 0.011),   # patellar tendon
        T.ell(0.99, 0.0, 0.0, 0.048, 0.046, 0.052),
    ], 0.012)
    calf = Union([
        C.cone(0.0, 1.0, 0.052, 0.031),
        C.ell(0.27, -0.038, 0.021, 0.115, 0.041, 0.038),    # gastrocnemius medial
        C.ell(0.24, -0.035, -0.020, 0.100, 0.035, 0.034),   # gastrocnemius lateral
        C.ell(0.50, -0.021, 0.0, 0.150, 0.032, 0.042),      # soleus
        C.ell(0.33, 0.022, -0.015, 0.160, 0.020, 0.022),    # tibialis anterior
        Capsule(C.at(0.70, -0.030, 0.0), HEEL + np.array([0, -0.004, 0.02]), 0.011),  # achilles
        Sphere(C.at(1.0, 0.0, -0.030), 0.011),               # lateral malleolus
        Sphere(C.at(0.98, 0.004, 0.028), 0.011),             # medial malleolus
    ], 0.016)
    foot = Union([
        RoundCone(HEEL, BALL, 0.034, 0.030, sq=(0.78, 1.35), fwd=(0, 0, 1)),
        RoundBox((TOE + BALL) * 0.5 + np.array([0, 0, 0.002]), (0.044, 0.045, 0.016), 0.014),
        Ellipsoid((ANKLE + BALL) * 0.5 + np.array([0, 0, 0.012]), (0.040, 0.075, 0.035)),
    ], 0.02)
    return Union([thigh, knee, calf, foot], 0.014), dict(thigh=thigh, knee=knee, calf=calf, foot=foot)


# ---------------------------------------------------------------------------------------------
# Head (modelled on the +X half; mirrored)
# ---------------------------------------------------------------------------------------------
EYE_C = np.array([0.0318, -0.0712, 1.8665])
EYE_R = 0.0122
EAR_C = np.array([0.0760, 0.014, 1.852])


class AlmondPrism(Node):
    """Eye aperture: almond shape in the x-z plane (around EYE_C), extruded along y, only in front
    of a back plane."""

    def __init__(self, c, half_w, half_h, tilt, back):
        self.cc = np.asarray(c, float); self.hw = half_w; self.hh = half_h; self.tilt = tilt
        self.back = back
        self.c = self.cc; self.r = 0.05

    def ev(self, P, bc, br, band):
        if np.linalg.norm(bc - self.c) - self.r - br > band:
            return None
        x = P[:, 0] - self.cc[0]; z = P[:, 2] - self.cc[2]
        xn = np.clip(x / self.hw, -1.0, 1.0)
        # upper lid arc higher & peaking medially, lower lid flatter
        zc = self.tilt * x + 0.0006
        top = self.hh * (1.0 - xn * xn) ** 0.62 * (1.0 - 0.10 * xn)
        bot = 0.78 * self.hh * (1.0 - xn * xn) ** 0.75
        dz = np.where(z > zc, z - zc - top, zc - z - bot)
        dx = np.abs(x) - self.hw
        d2 = np.maximum(dz, dx)
        dy = P[:, 1] - self.back
        return np.maximum(d2, dy)


def sdf_head():
    E = Ellipsoid
    skull = Union([
        E((0, 0.020, 1.895), (0.0770, 0.098, 0.088)),           # cranium
        E((0, -0.028, 1.902), (0.068, 0.062, 0.062)),           # frontal bone
        E((0, 0.050, 1.858), (0.058, 0.055, 0.058)),            # occiput
        E((0, -0.036, 1.830), (0.056, 0.060, 0.056)),           # mid face
        E((0, -0.070, 1.798), (0.034, 0.029, 0.030)),           # muzzle / maxilla
        E((0.031, -0.068, 1.845), (0.021, 0.016, 0.012)),       # infraorbital / malar
    ], 0.025)
    jaw = Union([
        RoundCone((0.048, 0.010, 1.786), (0.016, -0.069, 1.758), 0.0155, 0.0135),  # mandible body
        Capsule((0.055, 0.020, 1.828), (0.050, 0.012, 1.786), 0.014),              # ramus
        E((0, -0.0730, 1.7575), (0.024, 0.0140, 0.0160)),                           # chin
        E((0.051, -0.010, 1.797), (0.0135, 0.026, 0.028)),                          # masseter
        E((0.039, -0.053, 1.808), (0.017, 0.019, 0.021)),                           # buccal cheek
        E((0.048, -0.053, 1.849), (0.020, 0.016, 0.011), rot_z(0.45)),              # cheekbone
        Capsule((0.054, -0.040, 1.851), (0.066, -0.006, 1.852), 0.0055),           # zygomatic arch
        Capsule((0.012, -0.0830, 1.8895), (0.049, -0.0722, 1.8930), 0.0088),       # brow ridge
    ], 0.016)
    head = Union([skull, jaw], 0.014)
    # eyelid mass around the eyeball, then the socket depression above / around
    head = Union([head, Sphere(EYE_C, EYE_R + 0.0024)], 0.005)
    nose = Union([
        RoundCone((0, -0.0830, 1.876), (0, -0.1040, 1.829), 0.0070, 0.0094),
        E((0, -0.1040, 1.8250), (0.0122, 0.0110, 0.0112)),
        E((0.0145, -0.0925, 1.8190), (0.0092, 0.0090, 0.0082)),
    ], 0.006)
    head = Union([head, nose], 0.008)
    lips = Union([
        E((0, -0.0905, 1.7990), (0.0245, 0.0100, 0.0068)),
        E((0, -0.0885, 1.7865), (0.0215, 0.0105, 0.0068)),
    ], 0.003)
    head = Union([head, lips], 0.006)
    ear = Sub(Sub(E(EAR_C, (0.0100, 0.0200, 0.0310), rot_z(-0.30) @ rot_x(-0.22)),
                  E(EAR_C + np.array([0.0095, 0.002, -0.004]), (0.0068, 0.0105, 0.0135)), 0.003),
              E(EAR_C + np.array([0.0092, 0.003, 0.009]), (0.0042, 0.0125, 0.0175)), 0.0025)
    head = Union([head, ear], 0.005)
    cuts = Union([
        E((0.0083, -0.0985, 1.8138), (0.0034, 0.0052, 0.0025), rot_x(0.35)),      # nostril
        E((0, -0.0985, 1.7928), (0.0230, 0.0110, 0.00155)),                       # mouth slit
        E((0, -0.0905, 1.7752), (0.011, 0.006, 0.0035)),                          # labiomental fold
        E(EAR_C + np.array([0.004, -0.004, -0.006]), (0.004, 0.005, 0.005)),     # ear canal
    ], 0.0)
    head = Sub(head, cuts, 0.0035)
    aperture = AlmondPrism(EYE_C, 0.0137, 0.0053, 0.07, EYE_C[1] - 0.003)
    head = Sub(head, aperture, 0.0012)
    return head, Union([skull, jaw], 0.014)


def build_sdfs():
    """All the signed distance fields used to build the player (left-modelled, mirrored)."""
    core, muscles, traps, clav = sdf_torso_parts()
    torso0 = Union([Union(core, 0.05), Union(muscles, 0.03), traps, clav], 0.02)
    abs_ = sdf_abs(MirrorX(torso0))
    torso = Union([torso0, Union(abs_, 0.004)], 0.012)
    neck = sdf_neck()
    arm, armp = sdf_arm()
    leg, legp = sdf_leg()
    head, skull = sdf_head()
    upper = Union([torso, neck], 0.03)
    body_l = Union([upper, arm, leg], 0.022)
    body = MirrorX(Union([body_l, head], 0.012))
    return dict(body=body, head=MirrorX(head), skull=MirrorX(skull), torso=MirrorX(torso),
                torso_l=torso, arm=arm, leg=leg, armp=armp, legp=legp, neck=neck,
                core=core, muscles=muscles, traps=traps)
# ---------------------------------------------------------------------------------------------
# Blender helpers
# ---------------------------------------------------------------------------------------------
def clear_scene():
    if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.armatures, bpy.data.materials, bpy.data.images,
                 bpy.data.actions, bpy.data.cameras, bpy.data.lights, bpy.data.node_groups,
                 bpy.data.textures, bpy.data.curves):
        for b in list(coll):
            try:
                coll.remove(b)
            except Exception:
                pass


def mesh_object(name, V, F, smooth=True):
    """Fast mesh creation from numpy verts (N,3) and faces (M,3|4)."""
    V = np.asarray(V, np.float32)
    F = np.asarray(F, np.int64)
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(V))
    me.vertices.foreach_set("co", V.ravel())
    n = F.shape[1]
    me.loops.add(F.size)
    me.loops.foreach_set("vertex_index", F.ravel().astype(np.int32))
    me.polygons.add(len(F))
    me.polygons.foreach_set("loop_start", (np.arange(len(F)) * n).astype(np.int32))
    me.update(calc_edges=True)
    me.validate(clean_customdata=False)
    if smooth:
        me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), bool))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def mesh_arrays(ob):
    me = ob.data
    V = np.zeros(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", V)
    me.calc_loop_triangles()
    T = np.zeros(len(me.loop_triangles) * 3, np.int32)
    me.loop_triangles.foreach_get("vertices", T)
    return V.reshape(-1, 3).astype(float), T.reshape(-1, 3)


def select_only(ob):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def apply_modifier(ob, mod):
    select_only(ob)
    bpy.ops.object.modifier_apply(modifier=mod.name)


def make_manifold(ob):
    """Split non-manifold edges (surface-nets pinches) so collapse decimation can proceed."""
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bad = [e for e in bm.edges if not e.is_manifold and not e.is_boundary]
    if bad:
        bmesh.ops.split_edges(bm, edges=bad)
    deg = [f for f in bm.faces if f.calc_area() < 1e-12]
    if deg:
        bmesh.ops.delete(bm, geom=deg, context="FACES")
    bm.to_mesh(ob.data); bm.free(); ob.data.update()


def decimate(ob, target_tris, vgroup=None, vfactor=1.0, symmetric=False):
    make_manifold(ob)
    for _ in range(4):
        cur = tri_count(ob)
        if cur <= target_tris * 1.03:
            return
        m = ob.modifiers.new("dec", "DECIMATE")
        m.decimate_type = "COLLAPSE"
        m.ratio = target_tris / cur
        m.use_collapse_triangulate = True
        if symmetric:
            m.use_symmetry = True
            m.symmetry_axis = "X"
        if vgroup:
            m.vertex_group = vgroup
            m.vertex_group_factor = vfactor
        apply_modifier(ob, m)
        if tri_count(ob) >= cur * 0.98:
            symmetric = False


def tri_count(ob):
    ob.data.calc_loop_triangles()
    return len(ob.data.loop_triangles)


def sdf_object(name, node, lo, hi, h, tris=None, clip=None, block=30, smooth_iters=0,
               keep_vg=None, symmetric=False, verbose=True):
    V, Q = mesh_sdf(node, lo, hi, h, block=block, verbose=verbose)
    T = quads_to_tris(V, Q)
    if clip is not None:
        V, T = clip_tris(V, T, clip)
    ob = mesh_object(name, V, T)
    if smooth_iters:
        m = ob.modifiers.new("sm", "SMOOTH"); m.iterations = smooth_iters; m.factor = 0.5
        apply_modifier(ob, m)
    if keep_vg is not None:
        vg = ob.vertex_groups.new(name="keep")
        w = keep_vg(V)
        for i, wi in enumerate(w):
            if wi > 0:
                vg.add([i], float(wi), "REPLACE")
    if tris:
        decimate(ob, tris, "keep" if keep_vg is not None else None, symmetric=symmetric)
    return ob
# ---------------------------------------------------------------------------------------------
# Clothing / gear signed distance fields
# ---------------------------------------------------------------------------------------------
class ScaledNoise:
    def __init__(self, noise, scale):
        self.n = noise; self.s = np.asarray(scale, float)

    def __call__(self, P):
        return self.n(P * self.s)


def jersey_sdf(S):
    core, mus, traps = S["core"], S["muscles"], S["traps"]
    hull = Union([core[0], core[1], core[2], core[3], core[5], mus[0], mus[2], mus[4], mus[5], traps],
                 0.07)
    J = Union([Offset(hull, 0.010), Offset(S["torso_l"], 0.006)], 0.03)
    folds = ScaledNoise(SinNoise(6.0, n=10, seed=3, octaves=2), (1.6, 1.6, 0.45))

    def drape(P):
        z = P[:, 2]
        loose = sstep(1.38, 1.16, z)
        tuck = sstep(1.08, 1.20, z)
        return (-0.006 * loose - 0.0028 * folds(P) * (0.35 + loose)) * tuck + 0.004 * (1 - tuck)

    return MirrorX(Displace(J, drape, 0.012))


def jersey_neck_arm_cut(P):
    """Negative where the jersey is kept (ignoring the hem)."""
    x = np.abs(P[:, 0]); y = P[:, 1]; z = P[:, 2]
    qn = np.stack([x / 0.090, (y + 0.040) / 0.165, (z - 1.755) / 0.190], 1)
    neck = (1.0 - np.linalg.norm(qn, axis=1)) * 0.09
    q = np.stack([(x - 0.226) / 0.099, (y - 0.010) / 0.170, (z - 1.515) / 0.176], 1)
    k0 = np.linalg.norm(q, axis=1)
    arm = -(k0 - 1.0) * 0.095
    return np.maximum(neck, arm)


def jersey_cut(P):
    return np.maximum(jersey_neck_arm_cut(P), 1.035 - P[:, 2])


def jersey_trim_cut(P, w=0.017):
    c = jersey_neck_arm_cut(P)
    return np.maximum(np.maximum(c, -w - c), 1.035 - P[:, 2])


def shorts_sdf(S):
    core, mus = S["core"], S["muscles"]
    pel = Union([core[2], core[3], core[4], mus[6]], 0.06)
    tube = RoundCone((0.114, 0.014, 0.960), (0.137, -0.002, 0.620), 0.110, 0.105)
    legs = S["legp"]
    inner = Union([Offset(S["torso_l"], 0.0), legs["thigh"]], 0.02)
    Sh = Union([Offset(pel, 0.032), tube], 0.06)
    Sh = Union([Sh, Offset(inner, 0.012)], 0.035)
    folds = ScaledNoise(SinNoise(7.0, n=12, seed=5, octaves=2), (1.8, 1.8, 0.35))

    def drape(P):
        lower = sstep(1.0, 0.75, P[:, 2])
        return -0.0035 * folds(P) * (0.4 + lower) * sstep(1.10, 1.03, P[:, 2])

    return MirrorX(Displace(Sh, drape, 0.005))


def shorts_waist(P):
    return 1.152 + 0.05 * P[:, 1]


SHORTS_HEM = 0.632


def shorts_cut(P):
    return np.maximum(P[:, 2] - shorts_waist(P), SHORTS_HEM - P[:, 2])


def shorts_trim_cut(P):
    z = P[:, 2]; x = np.abs(P[:, 0]); y = P[:, 1]
    top = shorts_waist(P)
    band = np.maximum(z - top, top - 0.040 - z)
    stripe = np.maximum.reduce([np.abs(y - 0.006) - 0.019, 0.12 - x, z - top, SHORTS_HEM + 0.0 - z])
    return np.minimum(band, stripe)


def shorts_hem_cut(P):
    z = P[:, 2]
    return np.maximum(z - (SHORTS_HEM + 0.016), SHORTS_HEM - z)


def sock_sdf(S):
    legs = S["legp"]
    base = Union([legs["calf"], legs["foot"]], 0.02)

    def cuff(P):
        return -0.0016 * sstep(0.262, 0.272, P[:, 2]) * sstep(0.310, 0.300, P[:, 2])

    return MirrorX(Displace(Offset(base, 0.0036), cuff, 0.002))


SOCK_TOP = 0.300


def sock_cut(P):
    return np.maximum(P[:, 2] - SOCK_TOP, 0.105 - P[:, 2])


def shoe_sdf(S):
    """High-top sneaker upper: forefoot/heel volume, toe box, ankle shaft with padded collar,
    tongue, laces, heel counter. Bottom is cut flat; the cupsole is a separate object."""
    legs = S["legp"]
    ank = ANKLE
    shaft = RoundCone(ank + np.array([0, 0.008, -0.030]), ank + np.array([0, 0.012, 0.090]), 0.057, 0.051,
                      sq=(1.08, 0.98), fwd=(0, -1, 0.001))
    shaft = Inter(shaft, Plane((0, 0.0, 0.172), _nrm((0, 0.25, 1.0))), 0.006)
    body = Union([
        RoundCone((0.121, 0.068, 0.056), (0.132, -0.118, 0.049), 0.046, 0.044, sq=(0.80, 1.18), fwd=(0, 0, 1)),
        Ellipsoid((0.136, -0.172, 0.040), (0.050, 0.056, 0.027)),
        shaft,
        Torus(ank + np.array([0, 0.012, 0.074]), 0.047, 0.0105, sq=0.92),
        Capsule(ank + np.array([0.0, -0.060, 0.000]), ank + np.array([0.0, -0.034, 0.096]), 0.018),  # tongue
        RoundBox((0.121, 0.088, 0.070), (0.038, 0.012, 0.045), 0.012),                          # heel counter
    ], 0.022)
    leg_fill = Union([Offset(legs["foot"], 0.007), Offset(legs["calf"], 0.006)], 0.01)
    leg_fill = Inter(leg_fill, Plane((0, 0, ank[2] + 0.06), (0, 0, 1)), 0.0)
    up = Union([body, leg_fill], 0.01)
    laces = []
    for i in range(5):
        t = i / 4.0
        y = -0.108 + t * 0.080
        x = 0.128 - t * 0.004
        zs = np.linspace(0.22, 0.03, 300)
        Pq = np.stack([np.full_like(zs, x), np.full_like(zs, y), zs], 1)
        zt = zs[np.argmax(up(Pq) < 0)]
        laces.append(Capsule((x - 0.016, y, zt + 0.0002), (x + 0.016, y, zt + 0.0002), 0.0036))
    up = Union([up, Union(laces, 0.0)], 0.003)
    up = Inter(up, Plane((0, 0, 0.024), (0, 0, -1)), 0.003)
    return MirrorX(up)


def sole_sdf():
    outline = Union([
        RoundCone((0.121, 0.064, 0.0), (0.132, -0.120, 0.0), 0.057, 0.061),
        Ellipsoid((0.137, -0.174, 0.0), (0.057, 0.060, 1.0)),
    ], 0.03)

    def prism(P):
        Q = P.copy(); Q[:, 2] = 0.0
        d2 = outline(Q)
        y = P[:, 1]
        top = 0.034 + 0.006 * sstep(-0.02, 0.07, y)
        zc = top * 0.5
        rr = 0.007
        qx = d2 + rr
        qz = np.abs(P[:, 2] - zc) - top * 0.5 + rr
        return (np.sqrt(np.maximum(qx, 0) ** 2 + np.maximum(qz, 0) ** 2)
                + np.minimum(np.maximum(qx, qz), 0) - rr)

    return MirrorX(Func(prism))


# ---------------------------------------------------------------------------------------------
# Head-wear: hair, brows, beard, headband
# ---------------------------------------------------------------------------------------------
_HL_T = np.array([0.0, 0.50, 0.90, 1.20, 1.38, 1.52, 1.64, 1.80, 1.98, 2.35, 2.75, np.pi])
_HL_Z = np.array([1.939, 1.934, 1.917, 1.905, 1.868, 1.885, 1.893, 1.889, 1.862, 1.828, 1.796, 1.787])


def hair_theta(P):
    return np.arctan2(np.abs(P[:, 0]), -(P[:, 1] - 0.020))


def hairline(P):
    return np.interp(hair_theta(P), _HL_T, _HL_Z)


def ear_excl(P):
    q = np.stack([(np.abs(P[:, 0]) - EAR_C[0]) / 0.030, (P[:, 1] - EAR_C[1] - 0.002) / 0.027,
                  (P[:, 2] - EAR_C[2] + 0.004) / 0.039], 1)
    return -(np.linalg.norm(q, axis=1) - 1.0) * 0.027


def hair_region(P):
    return np.maximum(hairline(P) - P[:, 2], ear_excl(P))


def hair_sdf(kind, S):
    skull = S["skull"]
    if kind == 0:
        def thick(P):
            a = P[:, 2] - hairline(P)
            return 0.0006 + 0.0040 * sstep(0.0, 0.035, a) + 0.0012 * sstep(1.93, 1.975, P[:, 2])
        grain = SinNoise(180.0, n=10, seed=21)
        shell = Displace(skull, lambda P: -thick(P) - 0.00025 * grain(P), 0.008)
    elif kind == 1:
        curls = SinNoise(32.0, n=22, seed=7, octaves=2, gain=0.45)

        def thick(P):
            a = P[:, 2] - hairline(P)
            th = hair_theta(P)
            base = 0.024 + 0.010 * sstep(1.90, 1.99, P[:, 2]) - 0.006 * sstep(2.0, 3.0, th)
            return 0.0008 + base * sstep(0.0, 0.050, a)

        def fn(P):
            a = P[:, 2] - hairline(P)
            return -thick(P) - 0.0030 * curls(P) * sstep(0.004, 0.03, a)
        shell = Displace(skull, fn, 0.05)
        shell = Inter(shell, Plane((0, 0, 2.052), (0, 0, 1)), 0.018)
    else:
        def thick(P):
            a = P[:, 2] - hairline(P)
            return 0.0008 + 0.0072 * sstep(0.0, 0.030, a)
        base = Displace(skull, lambda P: -thick(P), 0.009)
        cen, rad = [], []
        rng = np.random.default_rng(42)
        n = 380
        i = np.arange(n) + 0.5
        phi = np.arccos(1 - 2 * i / n)
        th = np.pi * (1 + 5 ** 0.5) * i
        dirs = np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], 1)
        c0 = np.array([0.0, 0.020, 1.880])
        for d in dirs:
            # find the scalp point along this ray
            ts = np.linspace(0.14, 0.03, 220)
            Pq = c0 + d[None, :] * ts[:, None]
            dd = skull(Pq)
            if not (dd < 0).any():
                continue
            p = Pq[np.argmax(dd < 0)]
            hl = hairline(p[None])[0]
            a = p[2] - hl
            if a < 0.012:
                continue
            nrm_ = _nrm(p - c0 + np.array([0, 0, 0.03]))
            L = 0.004 + 0.008 * sstep(0.01, 0.06, a)
            jitter = rng.normal(size=3) * 0.15
            dirt = _nrm(0.8 * nrm_ + jitter + np.array([0, 0.10, 0.40]))
            q0 = p + nrm_ * 0.004
            for k, (f, r) in enumerate(((0.0, 0.0078), (0.5, 0.0072), (1.0, 0.0060))):
                cen.append(q0 + dirt * L * f); rad.append(r)
        shell = Union([base, SphereCloud(cen, rad, 0.0016)], 0.004)
    return Inter(shell, Func(hair_region), 0.0)


def brow_region(P):
    x = np.abs(P[:, 0]); z = P[:, 2]
    t = np.clip((x - 0.011) / 0.043, 0.0, 1.0)
    zc = 1.8965 + 0.0045 * np.sin(np.pi * np.clip(t * 1.15, 0, 1)) - 0.002 * t
    hw = 0.0042 * (1 - t) + 0.0016 * t
    dz = np.abs(z - zc) - hw
    dx = np.maximum(0.011 - x, x - 0.054)
    return np.maximum(dz, dx)


def brows_sdf(S):
    return Inter(Offset(S["head"], 0.0018), Inter(Func(brow_region),
                                                    Func(lambda P: P[:, 1] + 0.05), 0.0), 0.0)


def beard_region(P):
    """Short boxed beard with a connected mustache; stops above the Adam's apple."""
    x = np.abs(P[:, 0]); y = P[:, 1]; z = P[:, 2]
    top = np.interp(x, [0.0, 0.020, 0.030, 0.045, 0.058, 0.068, 0.080],
                    [1.8135, 1.8120, 1.8060, 1.811, 1.826, 1.846, 1.866])
    upper = z - top
    lower = 1.740 - z + 0.30 * np.clip(y + 0.02, 0, 1)
    back = y - 0.028
    lips = 1.0 - np.sqrt((x / 0.0265) ** 2 + ((z - 1.7928) / 0.0118) ** 2)
    lips = lips * 0.012
    nose = 1.0 - np.sqrt((x / 0.019) ** 2 + ((z - 1.822) / 0.007) ** 2)
    return np.maximum.reduce([upper, lower, back, lips, nose * 0.01])


def beard_sdf(S):
    def thick(P):
        return 0.0017 + 0.0024 * sstep(1.775, 1.745, P[:, 2])
    grain = SinNoise(150.0, n=10, seed=33)
    return Inter(Displace(S["head"], lambda P: -thick(P) - 0.00022 * grain(P), 0.005),
                 Func(beard_region), 0.0)


# ---- card-style layers (see surface_patch): region(P) < 0 inside, thick(P) tapers to ~0 at the edge
def hair_patch(kind):
    """(region, thick) for the scalp-hugging styles: 0 = buzz cut, 2 = curly top with taper fade."""
    grain = SinNoise(180.0, n=10, seed=21)
    if kind == 0:
        def thick(P):
            a = P[:, 2] - hairline(P)
            e = -hair_region(P)
            return (0.0003 + 0.0040 * sstep(0.0, 0.035, a) + 0.0012 * sstep(1.93, 1.975, P[:, 2])
                    + 0.00025 * grain(P) * sstep(0.0, 0.004, e))
    else:
        curls = SinNoise(90.0, n=24, seed=9, octaves=2, gain=0.5)

        def thick(P):
            a = P[:, 2] - hairline(P)
            e = -hair_region(P)
            th = hair_theta(P)
            top = sstep(1.895, 1.975, P[:, 2]) * (1.0 - 0.35 * sstep(2.1, 3.0, th))
            body = 0.0022 + 0.0140 * top
            bumps = 0.0022 * curls(P) * sstep(0.004, 0.02, a) * (0.4 + 0.6 * top)
            return 0.0003 + (body + bumps) * sstep(0.0, 0.028, a) + 0.0002 * grain(P) * sstep(0.0, 0.004, e)
    return hair_region, thick


def beard_thick(P):
    grain = SinNoise(150.0, n=10, seed=33)
    e = -beard_region(P)
    full = 0.0013 + 0.0016 * sstep(1.775, 1.750, P[:, 2])
    return 0.0003 + full * sstep(0.0, 0.008, e) + 0.0002 * grain(P) * sstep(0.0, 0.004, e)


def brow_patch_region(P):
    return np.maximum(brow_region(P), P[:, 1] + 0.05)


def brow_thick(P):
    e = -brow_region(P)
    return 0.0003 + 0.0016 * sstep(0.0, 0.0022, e)


HB_C = np.array([0.0, 0.012, 1.919])
HB_N = _nrm((0.0, -0.11, 1.0))


def headband_sdf(S):
    skull = S["skull"]
    slab = Func(lambda P: np.abs((P - HB_C) @ HB_N) - 0.0185)
    return Inter(Inter(Offset(skull, 0.0088), Neg(Offset(skull, 0.0012)), 0.0), slab, 0.0015)


# ---------------------------------------------------------------------------------------------
# Limb accessories (arc-length along limb polylines)
# ---------------------------------------------------------------------------------------------
def polyline_param(P, pts):
    pts = [np.asarray(p, float) for p in pts]
    best = np.full(len(P), np.inf); par = np.zeros(len(P)); acc = 0.0
    for a, b in zip(pts[:-1], pts[1:]):
        ab = b - a; L = np.linalg.norm(ab)
        t = np.clip((P - a) @ ab / (L * L), 0, 1)
        d = np.linalg.norm(P - (a + t[:, None] * ab), axis=1)
        m = d < best
        best[m] = d[m]; par[m] = acc + t[m] * L
        acc += L
    return par


ARM_PTS = (SHOULDER, ELBOW, WRIST, MCP)
LEG_PTS = (HIP, KNEE, ANKLE)
S_ELBOW = float(np.linalg.norm(ELBOW - SHOULDER))
S_WRIST = S_ELBOW + float(np.linalg.norm(WRIST - ELBOW))
S_KNEE = float(np.linalg.norm(KNEE - HIP))


def band_cut(pts, s0, s1):
    def C(P):
        s = polyline_param(P, pts)
        return np.maximum(s0 - s, s - s1)
    return C


def arm_sleeve_sdf(S):
    a = S["armp"]
    return Offset(Union([a["upper"], a["fore"]], 0.012), 0.0036)


def wristband_sdf(S):
    f = S["armp"]["fore"]
    return Inter(Inter(Offset(f, 0.0068), Neg(Offset(f, 0.0008)), 0.0),
                 Func(band_cut(ARM_PTS, S_WRIST - 0.078, S_WRIST - 0.012)), 0.0012)


def knee_sleeve_sdf(S):
    l = S["legp"]
    return Offset(Union([l["thigh"], l["knee"], l["calf"]], 0.020), 0.0050)
# ---------------------------------------------------------------------------------------------
# Textures (procedural, numpy) and materials
# ---------------------------------------------------------------------------------------------
_TMPDIR = os.path.join(tempfile.gettempdir(), "hardwood_heat_player")


def _tmp(name):
    os.makedirs(_TMPDIR, exist_ok=True)
    return os.path.join(_TMPDIR, name)


def image_from_array(name, arr, fmt="JPEG", non_color=False, quality=88):
    """arr: (H, W, 3|4) float 0..1, row 0 = bottom (v = 0). Saved to disk and packed."""
    arr = np.clip(np.asarray(arr, np.float32), 0, 1)
    H, W = arr.shape[:2]
    if arr.shape[2] == 3:
        arr = np.concatenate([arr, np.ones((H, W, 1), np.float32)], 2)
    img = bpy.data.images.new(name + "_src", W, H, alpha=(fmt == "PNG"))
    img.pixels.foreach_set(arr.ravel())
    return _save_pack(img, name, fmt, non_color, quality)


def _save_pack(img, name, fmt, non_color, quality=88):
    ext = ".jpg" if fmt == "JPEG" else ".png"
    path = _tmp(name + ext)
    img.filepath_raw = path
    img.file_format = fmt
    try:
        img.save(filepath=path, quality=quality)
    except TypeError:
        img.save()
    bpy.data.images.remove(img)
    im = bpy.data.images.load(path, check_existing=False)
    im.name = name
    if non_color:
        im.colorspace_settings.name = "Non-Color"
    im.pack()
    im.filepath = "//" + name + ext
    return im


def height_to_normal(h, strength):
    gy, gx = np.gradient(h)
    n = np.stack([-gx * strength, -gy * strength, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def tile_noise(res, freq, seed, octaves=3):
    """Seamlessly tiling smooth noise (sum of integer-frequency waves)."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:res, 0:res] / res
    out = np.zeros((res, res))
    amp = 1.0
    for o in range(octaves):
        f = freq * 2 ** o
        for _ in range(8):
            kx, ky = rng.integers(-f, f + 1, 2)
            if kx == 0 and ky == 0:
                kx = 1
            out += amp * np.sin(2 * np.pi * (kx * x + ky * y) + rng.uniform(0, 6.283))
        amp *= 0.5
    return out / np.abs(out).max()


def fabric_normal_tex():
    """Athletic mesh fabric: offset rows of small eyelet holes + fine knit ribs."""
    R = 256
    y, x = np.mgrid[0:R, 0:R] / R
    cells = 8
    u = x * cells; v = y * cells
    row = np.floor(v)
    u2 = u + 0.5 * (row % 2)
    fu = u2 - np.floor(u2) - 0.5; fv = v - np.floor(v) - 0.5
    hole = np.exp(-((fu / 0.20) ** 2 + (fv / 0.17) ** 2) * 2.2)
    knit = 0.25 * np.sin(2 * np.pi * x * cells * 4) * np.sin(2 * np.pi * y * cells * 2)
    h = -hole + knit * 0.4 + 0.15 * tile_noise(R, 3, 9)
    return image_from_array("FabricNormal", height_to_normal(h, 3.5), "JPEG", True, 90)


def hair_normal_tex():
    R = 256
    rng = np.random.default_rng(17)
    h = np.zeros((R, R))
    y, x = np.mgrid[0:R, 0:R] / R
    for _ in range(140):  # little curl coils
        cx, cy = rng.random(2)
        r = rng.uniform(0.025, 0.06)
        dx = (x - cx + 0.5) % 1 - 0.5; dy = (y - cy + 0.5) % 1 - 0.5
        d = np.sqrt(dx * dx + dy * dy)
        h += np.exp(-((d - r) / (r * 0.35)) ** 2) * rng.uniform(0.5, 1.0)
    h += 0.6 * tile_noise(R, 6, 3)
    return image_from_array("HairNormal", height_to_normal(h, 4.0), "JPEG", True, 90)


def eye_tex():
    R = 256
    y, x = (np.mgrid[0:R, 0:R] + 0.5) / R
    dx = x - 0.5; dy = y - 0.5
    r = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)
    rng = np.random.default_rng(5)
    streak = np.zeros_like(r)
    for k in range(40):
        streak += np.sin(ang * rng.integers(20, 70) + rng.uniform(0, 6.28)) * rng.uniform(0.2, 1)
    streak = streak / np.abs(streak).max()
    iris_c = np.array([0.20, 0.105, 0.045])
    iris_c2 = np.array([0.36, 0.22, 0.10])
    t = np.clip((r - 0.08) / 0.13, 0, 1)
    iris = iris_c[None, None] * (1 - t[..., None] * 0.5) + iris_c2[None, None] * (t[..., None] * 0.5)
    iris = iris * (1 + 0.28 * streak[..., None])
    sclera = np.array([0.86, 0.83, 0.79])[None, None] * (1 - 0.18 * np.clip((r - 0.30) / 0.2, 0, 1))[..., None]
    sclera = sclera * (1 - 0.06 * np.clip(streak[..., None], 0, 1) * (r[..., None] > 0.3))
    img = np.where((r < 0.205)[..., None], iris, sclera)
    limbus = np.exp(-((r - 0.205) / 0.012) ** 2)
    img = img * (1 - 0.75 * limbus[..., None])
    pupil = r < 0.075
    img[pupil] = (0.012, 0.010, 0.010)
    return image_from_array("EyeColor", img, "JPEG", False, 92)


def _block_font():
    # 5x7 block glyphs for decal placeholders
    g = {
        "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
        "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
        "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
        "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
        "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
        "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
        "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
        "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
        "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
        "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
        "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
        "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
        "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
        "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
        "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
        "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
        "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    }
    return g


def text_texture(name, text, W, H, color=(0.97, 0.95, 0.9), outline=(0.08, 0.08, 0.1)):
    font = _block_font()
    n = len(text)
    gw = W / (n * 6 + 1)
    gh = H / 9.0
    px = min(gw, gh)
    img = np.zeros((H, W, 4), np.float32)
    total_w = px * (n * 6 - 1)
    x0 = (W - total_w) / 2
    y0 = (H - px * 7) / 2
    mask = np.zeros((H, W), bool)
    for i, ch in enumerate(text):
        rows = font.get(ch)
        if rows is None:
            continue
        for r, line in enumerate(rows):
            for c, b in enumerate(line):
                if b == "1":
                    xa = int(x0 + (i * 6 + c) * px); ya = int(y0 + (6 - r) * px)
                    mask[ya:int(ya + px + 0.999), xa:int(xa + px + 0.999)] = True
    # outline by dilation
    out = mask.copy()
    k = max(1, int(px * 0.22))
    for dy in range(-k, k + 1):
        for dx in range(-k, k + 1):
            out |= np.roll(np.roll(mask, dy, 0), dx, 1)
    img[out, :3] = outline; img[out, 3] = 1
    img[mask, :3] = color; img[mask, 3] = 1
    return image_from_array(name, img, "PNG", False)


def _bsdf(m):
    return m.node_tree.nodes["Principled BSDF"]


def make_material(name, color, rough=0.6, metal=0.0, normal=None, nstrength=1.0, base=None,
                  alpha_img=None, double=False, spec=0.5, uvscale=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = _bsdf(m)
    b.inputs["Base Color"].default_value = (*color, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    try:
        b.inputs["Specular IOR Level"].default_value = spec
    except KeyError:
        pass
    m.use_backface_culling = not double
    if base is not None:
        tx = nt.nodes.new("ShaderNodeTexImage"); tx.image = base; tx.location = (-700, 300)
        mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "MULTIPLY"
        mix.location = (-350, 300)
        mix.inputs["Factor"].default_value = 1.0
        nt.links.new(tx.outputs["Color"], mix.inputs[6])
        mix.inputs[7].default_value = (*color, 1.0)
        nt.links.new(mix.outputs[2], b.inputs["Base Color"])
        tx.name = "BaseTex"
    if normal is not None:
        tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = normal; tn.location = (-700, -200)
        tn.name = "NormalTex"
        nm = nt.nodes.new("ShaderNodeNormalMap"); nm.location = (-350, -200)
        nm.inputs["Strength"].default_value = nstrength
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    if alpha_img is not None:
        ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = alpha_img; ta.location = (-700, 0)
        ta.name = "DecalTex"
        nt.links.new(ta.outputs["Color"], b.inputs["Base Color"])
        nt.links.new(ta.outputs["Alpha"], b.inputs["Alpha"])
        try:
            m.surface_render_method = "BLENDED"
        except Exception:
            pass
        try:
            m.blend_method = "BLEND"
        except Exception:
            pass
        m.use_backface_culling = True
    return m


def set_mat(ob, m):
    ob.data.materials.clear()
    ob.data.materials.append(m)


# ---------------------------------------------------------------------------------------------
# UV helpers
# ---------------------------------------------------------------------------------------------
def smart_uv(ob, angle=60.0, margin=0.003):
    select_only(ob)
    if not ob.data.uv_layers:
        ob.data.uv_layers.new(name="UVMap")
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin,
                             area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")


def uv_world_scale(ob, tile):
    """Rescale the UVs so 1 UV unit == `tile` metres (for tiling detail textures)."""
    me = ob.data
    V, T = mesh_arrays(ob)
    uv = np.zeros(len(me.loops) * 2); me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    me.calc_loop_triangles()
    L = np.zeros(len(me.loop_triangles) * 3, np.int32); me.loop_triangles.foreach_get("loops", L)
    L = L.reshape(-1, 3)
    a3 = np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1).sum()
    e1 = uv[L[:, 1]] - uv[L[:, 0]]; e2 = uv[L[:, 2]] - uv[L[:, 0]]
    a2 = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]).sum()
    f = np.sqrt(a3 / max(a2, 1e-12)) / tile
    me.uv_layers.active.data.foreach_set("uv", (uv * f).ravel())


def body_uv(ob, head_scale=2.4):
    """Smart-project the body, give the head / face extra texel density, pack into 0..1."""
    select_only(ob)
    me = ob.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    ts = bpy.context.scene.tool_settings
    ts.use_uv_select_sync = True
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(me)
    head = [f.calc_center_median().z > 1.715 for f in bm.faces]
    hand = [np.linalg.norm(np.array((abs(f.calc_center_median().x), f.calc_center_median().y,
                                     f.calc_center_median().z)) - (WRIST + 0.06 * HAND_DIR)) < 0.13
            for f in bm.faces]
    for grp in (head, [not a for a in head]):
        for f, s in zip(bm.faces, grp):
            f.select = s
        bmesh.update_edit_mesh(me)
        bpy.ops.uv.smart_project(angle_limit=math.radians(62), island_margin=0.0, area_weight=0.0,
                                 correct_aspect=True, scale_to_bounds=False)
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bm = bmesh.from_edit_mesh(me)
    uvl = bm.loops.layers.uv.active
    for f, hd, hn in zip(bm.faces, head, hand):
        s = head_scale if hd else (1.5 if hn else 1.0)
        if s != 1.0:
            for l in f.loops:
                l[uvl].uv = l[uvl].uv * s
    bmesh.update_edit_mesh(me)
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin=0.004)
    bpy.ops.object.mode_set(mode="OBJECT")


# ---------------------------------------------------------------------------------------------
# Geometry builders
# ---------------------------------------------------------------------------------------------
def _limit(t, quality):
    return int(t * quality)


def recalc_normals(ob, inside=False):
    me = ob.data
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if inside:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free(); me.update()


def shell_object(name, sdf, inner, depth, box, h, tris, symmetric=False):
    """Mesh `sdf` and keep only the part outside `inner` (deeper than `depth` is cut away
    along a smooth implicit boundary, so hairlines / beard edges stay clean)."""
    V, Q = mesh_sdf(sdf, box[0], box[1], h)
    T = quads_to_tris(V, Q)
    V, T = clip_tris(V, T, lambda P: -depth - inner(P))
    ob = mesh_object(name, V, T)
    decimate(ob, tris, symmetric=symmetric)
    return ob


def sdf_normals(sdf, V, eps=0.0004):
    """Unit gradient of an SDF at points V (central differences)."""
    G = np.zeros_like(V)
    for k in range(3):
        d = np.zeros(3); d[k] = eps
        G[:, k] = sdf(V + d) - sdf(V - d)
    return G / np.maximum(np.linalg.norm(G, axis=1, keepdims=True), 1e-12)


def surface_patch(name, base, region, thick, box, h, tris, symmetric=False):
    """Card-style layer (beard, buzz cut, brows): mesh the `base` surface, cut out the part where
    region(P) < 0 along a smooth implicit boundary, then push it out along the surface normal by
    thick(P). thick() is expected to taper to ~0 at the boundary so the edge sits flush with the
    skin instead of ending in a visible wall."""
    V, Q = mesh_sdf(base, box[0], box[1], h)
    T = quads_to_tris(V, Q)
    V, T = clip_tris(V, T, region)
    used = np.unique(T)
    remap = np.full(len(V), -1, np.int64); remap[used] = np.arange(len(used))
    V = V[used]; T = remap[T]
    V = V + sdf_normals(base, V) * thick(V)[:, None]
    ob = mesh_object(name, V, T)
    make_manifold(ob)
    decimate(ob, tris, symmetric=symmetric)
    return ob


def orient_to_sdf(V, T, sdf):
    """Re-wind triangles whose normal opposes the SDF gradient. Collapse decimation of thin
    strips can fold a few triangles over; with back-face culling those read as holes."""
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    bad = (np.cross(b - a, c - a) * sdf_normals(sdf, (a + b + c) / 3.0)).sum(1) < 0
    T = T.copy()
    T[bad] = T[bad][:, ::-1]
    return T


def orient_object(ob, sdf):
    """orient_to_sdf for an existing object (reverses the offending faces in place)."""
    me = ob.data
    bm = bmesh.new(); bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    C = np.array([f.calc_center_median() for f in bm.faces])
    N = np.array([f.normal for f in bm.faces])
    bad = (N * sdf_normals(sdf, C)).sum(1) < 0
    if bad.any():
        bmesh.ops.reverse_faces(bm, faces=[f for f, k in zip(bm.faces, bad) if k])
        bm.to_mesh(me)
    bm.free(); me.update()
    return int(bad.sum())


def strip_shell(name, V, T, sdf, off, thick):
    """Thicken an open surface strip into a closed band, offsetting along the smooth SDF normal
    (not the mesh normal, which is unreliable on long decimated slivers). Outer layer at
    off + thick/2, inner at off - thick/2, plus rim quads on every boundary edge."""
    n = sdf_normals(sdf, V)
    nv = len(V)
    Vo = V + n * (off + 0.5 * thick)
    Vi = V + n * (off - 0.5 * thick)
    E = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    key = np.minimum(E[:, 0], E[:, 1]).astype(np.int64) * nv + np.maximum(E[:, 0], E[:, 1])
    uk, inv, cnt = np.unique(key, return_inverse=True, return_counts=True)
    B = E[cnt[inv] == 1]
    a, b = B[:, 0], B[:, 1]
    # rim vertices are separate copies so the rim does not bend the smooth normals of the faces
    # (a shared vertex would tilt them ~45 degrees and shade long slivers dark)
    m = len(B)
    r = 2 * nv + np.arange(m)
    Vr = np.concatenate([Vo[a], Vo[b], Vi[a], Vi[b]])
    ao, bo, ai, bi = r, r + m, r + 2 * m, r + 3 * m
    rim = np.concatenate([np.stack([bo, ao, ai], 1), np.stack([bo, ai, bi], 1)])
    Tall = np.concatenate([T, T[:, ::-1] + nv, rim])
    ob = mesh_object(name, np.concatenate([Vo, Vi, Vr]), Tall)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if v.index >= 2 * nv], dist=1e-7)
    bm.to_mesh(ob.data); bm.free(); ob.data.update()
    return ob


def mirror_object(ob, name):
    me = ob.data.copy()
    me.name = name
    co = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3); co[:, 0] *= -1
    me.vertices.foreach_set("co", co.ravel())
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(me); bm.free(); me.update()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


def join(objs, name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name; o.data.name = name
    return o


def weld(ob, dist=1e-5):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(ob.data); bm.free(); ob.data.update()


def build_eyes():
    objs = []
    for sx in (1, -1):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=9, radius=EYE_R,
                                             location=(0, 0, 0))
        o = bpy.context.active_object
        me = o.data
        # pole along -Y (forward); cornea bulge
        co = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        co = co[:, [0, 2, 1]] * np.array([1, -1, 1])
        rr = np.sqrt(co[:, 0] ** 2 + co[:, 2] ** 2)
        front = co[:, 1] < 0
        bulge = np.where(front, 0.0007 * np.clip(1 - rr / 0.0062, 0, 1) ** 0.5, 0.0)
        co[:, 1] -= bulge
        co += np.array([sx * EYE_C[0], EYE_C[1], EYE_C[2]])
        me.vertices.foreach_set("co", co.ravel())
        me.update()
        recalc_normals(o)
        uvl = me.uv_layers.active
        uv = np.zeros(len(me.loops) * 2)
        vi = np.zeros(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", vi)
        P = co[vi] - np.array([sx * EYE_C[0], EYE_C[1], EYE_C[2]])
        u = 0.5 + P[:, 0] / (2.25 * EYE_R) * sx
        v = 0.5 + P[:, 2] / (2.25 * EYE_R)
        uvl.data.foreach_set("uv", np.stack([u, v], 1).ravel())
        o.data.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), bool))
        objs.append(o)
    return join(objs, "Eyes")


def project_grid(target, x0, x1, z0, z1, nx, nz, side, off, name):
    """Decal grid conforming to `target` surface. side=-1: front (ray toward +Y) ; +1 back."""
    from mathutils.bvhtree import BVHTree
    V, T = mesh_arrays(target)
    bvh = BVHTree.FromPolygons([tuple(v) for v in V], [tuple(t) for t in T])
    verts, uvs = [], []
    for j in range(nz + 1):
        for i in range(nx + 1):
            u = i / nx; v = j / nz
            x = x0 + (x1 - x0) * u; z = z0 + (z1 - z0) * v
            org = Vector((x, side * 0.6, z))
            hit = bvh.ray_cast(org, Vector((0, -side, 0)))
            p = hit[0] if hit[0] is not None else Vector((x, 0, z))
            verts.append(np.array(p) + np.array((0, side * off, 0)))
            uvs.append((u, v))
    faces = []
    for j in range(nz):
        for i in range(nx):
            a = j * (nx + 1) + i
            q = [a, a + 1, a + nx + 2, a + nx + 1]
            faces.append(q if side < 0 else q[::-1])
    ob = mesh_object(name, np.array(verts), np.array(faces))
    me = ob.data
    uvl = me.uv_layers.new(name="UVMap")
    vi = np.zeros(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", vi)
    uvl.data.foreach_set("uv", np.array(uvs)[vi].ravel())
    # make outward-facing: front decal normal should point -Y, back +Y
    me.update()
    nz_ = np.zeros(len(me.polygons) * 3); me.polygons.foreach_get("normal", nz_)
    if np.mean(nz_.reshape(-1, 3)[:, 1]) * side < 0:
        recalc_normals(ob)
    return ob


# ---------------------------------------------------------------------------------------------
# Armature
# ---------------------------------------------------------------------------------------------
def bone_defs():
    """(name, parent, head, tail, roll_up_vector, deform). Left side; right side mirrored."""
    Jp = {k: np.array(v, float) for k, v in JOINTS.items()}
    F = (0.0, -1.0, 0.0)
    tips = finger_tips()
    ftip = (tips[1] + tips[2]) * 0.5
    fbase = HAND.at(0.99, 0.0, -0.002)
    _, ttip = thumb_chain()
    defs = [
        ("root", None, Jp["root"], Jp["root"] + np.array([0, 0, 0.20]), F, False),
        ("pelvis", "root", Jp["pelvis"], Jp["spine_01"], F, True),
        ("spine_01", "pelvis", Jp["spine_01"], Jp["spine_02"], F, True),
        ("spine_02", "spine_01", Jp["spine_02"], Jp["spine_03"], F, True),
        ("spine_03", "spine_02", Jp["spine_03"], Jp["neck"], F, True),
        ("neck", "spine_03", Jp["neck"], Jp["head"], F, True),
        ("head", "neck", Jp["head"], Jp["head_end"], F, True),
        ("ball", "root", np.array([-0.345, -0.020, 0.985]), np.array([-0.345, -0.020, 1.105]), F, False),
    ]
    side = [
        ("clavicle", "spine_03", np.array([0.024, -0.004, 1.598]), SHOULDER, F),
        ("upperarm", "clavicle", SHOULDER, ELBOW, F),
        ("lowerarm", "upperarm", ELBOW, WRIST, F),
        ("hand", "lowerarm", WRIST, fbase, F),
        ("fingers", "hand", fbase, ftip, F),
        ("thumb", "hand", THUMB_BASE, ttip, tuple(-HAND.s)),
        ("thigh", "pelvis", HIP, KNEE, F),
        ("calf", "thigh", KNEE, ANKLE, F),
        ("foot", "calf", ANKLE, BALL + np.array([0, 0, 0.010]), (0, 0, 1)),
        ("toe", "foot", BALL + np.array([0, 0, 0.010]), TOE + np.array([0, 0, 0.012]), (0, 0, 1)),
    ]
    for nm, par, h, t, up in side:
        for sfx, sx in (("_l", 1), ("_r", -1)):
            m = np.array([sx, 1, 1])
            pn = par if par in ("spine_03", "pelvis") else par + sfx
            upv = np.array(up) * (m if abs(up[0]) > 1e-6 else 1)
            defs.append((nm + sfx, pn, np.asarray(h) * m, np.asarray(t) * m, tuple(upv), True))
    return defs


BONE_NAMES = [d[0] for d in [
    ("root",), ("pelvis",), ("spine_01",), ("spine_02",), ("spine_03",), ("neck",), ("head",), ("ball",)]] + [
    n + s for n in ("clavicle", "upperarm", "lowerarm", "hand", "fingers", "thumb", "thigh", "calf", "foot", "toe")
    for s in ("_l", "_r")]


def build_armature():
    arm = bpy.data.armatures.new("PlayerRig")
    ob = bpy.data.objects.new("PlayerRig", arm)
    bpy.context.scene.collection.objects.link(ob)
    select_only(ob)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.edit_bones
    for name, par, h, t, up, deform in bone_defs():
        b = eb.new(name)
        b.head = Vector(h); b.tail = Vector(t)
        b.align_roll(Vector(up))
        b.use_deform = deform
        if par:
            b.parent = eb[par]
            b.use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    arm.display_type = "STICK"
    return ob


# ---------------------------------------------------------------------------------------------
# Skinning
# ---------------------------------------------------------------------------------------------
DEFORM = [n for n in BONE_NAMES if n not in ("root", "ball")]


def get_weights(ob, names):
    W = np.zeros((len(ob.data.vertices), len(names)))
    gi = {g.index: names.index(g.name) for g in ob.vertex_groups if g.name in names}
    for v in ob.data.vertices:
        for g in v.groups:
            j = gi.get(g.group)
            if j is not None:
                W[v.index, j] = g.weight
    return W


def set_weights(ob, W, names, limit=4):
    W = W.copy()
    if limit:
        idx = np.argsort(-W, 1)[:, limit:]
        np.put_along_axis(W, idx, 0.0, 1)
    W[W < 0.015] = 0.0
    s = W.sum(1, keepdims=True)
    W = np.where(s > 0, W / np.maximum(s, 1e-9), 0)
    for g in list(ob.vertex_groups):
        ob.vertex_groups.remove(g)
    groups = [ob.vertex_groups.new(name=n) for n in names]
    for j, g in enumerate(groups):
        nz = np.nonzero(W[:, j])[0]
        for i in nz:
            g.add([int(i)], float(W[i, j]), "REPLACE")
    return W


def bone_segments(armob):
    segs = {}
    for b in armob.data.bones:
        segs[b.name] = (np.array(b.head_local), np.array(b.tail_local))
    return segs


def nearest_bone_weights(P, armob, names):
    segs = bone_segments(armob)
    D = np.zeros((len(P), len(names)))
    for j, n in enumerate(names):
        a, b = segs[n]
        ab = b - a
        t = np.clip((P - a) @ ab / (ab @ ab), 0, 1)
        D[:, j] = np.linalg.norm(P - (a + t[:, None] * ab), axis=1)
    W = np.zeros_like(D)
    W[np.arange(len(P)), D.argmin(1)] = 1.0
    return W


def smooth_weights(ob, W, iters=2, lam=0.5):
    me = ob.data
    E = np.zeros(len(me.edges) * 2, np.int32); me.edges.foreach_get("vertices", E)
    E = E.reshape(-1, 2)
    n = len(me.vertices)
    for _ in range(iters):
        acc = np.zeros_like(W); cnt = np.zeros(n)
        np.add.at(acc, E[:, 0], W[E[:, 1]]); np.add.at(acc, E[:, 1], W[E[:, 0]])
        np.add.at(cnt, E[:, 0], 1); np.add.at(cnt, E[:, 1], 1)
        avg = acc / np.maximum(cnt, 1)[:, None]
        W = np.where((cnt > 0)[:, None], W * (1 - lam) + avg * lam, W)
    return W


class WeightSource:
    def __init__(self, body, names):
        from mathutils.bvhtree import BVHTree
        V, T = mesh_arrays(body)
        self.V, self.T = V, T
        self.W = get_weights(body, names)
        cx = V[T].mean(1)[:, 0]
        self.trees = {}
        for key, sel in (("all", np.ones(len(T), bool)), ("l", cx > -0.004), ("r", cx < 0.004)):
            idx = np.nonzero(sel)[0]
            self.trees[key] = (BVHTree.FromPolygons([tuple(v) for v in V], [tuple(t) for t in T[idx]]), idx)

    def sample(self, P, sided=True):
        out = np.zeros((len(P), self.W.shape[1]))
        for i, p in enumerate(P):
            key = "all"
            if sided and abs(p[0]) > 0.02:
                key = "l" if p[0] > 0 else "r"
            tree, idx = self.trees[key]
            loc, nrm, fi, dist = tree.find_nearest(Vector(p))
            if loc is None:
                continue
            t = self.T[idx[fi]]
            a, b, c = self.V[t]
            v0, v1, v2 = b - a, c - a, np.array(loc) - a
            d00, d01, d11 = v0 @ v0, v0 @ v1, v1 @ v1
            d20, d21 = v2 @ v0, v2 @ v1
            den = d00 * d11 - d01 * d01
            if abs(den) < 1e-18:
                bw = np.array([1 / 3, 1 / 3, 1 / 3])
            else:
                v = (d11 * d20 - d01 * d21) / den; w = (d00 * d21 - d01 * d20) / den
                bw = np.clip(np.array([1 - v - w, v, w]), 0, 1)
                bw /= bw.sum()
            out[i] = bw @ self.W[t]
        return out


def skin_to(ob, armob, W, names):
    set_weights(ob, W, names)
    ob.parent = armob
    ob.matrix_parent_inverse.identity()
    m = ob.modifiers.new("Armature", "ARMATURE")
    m.object = armob
    m.use_vertex_groups = True


def skin_rigid(ob, armob, bone):
    W = np.zeros((len(ob.data.vertices), 1)); W[:, 0] = 1.0
    skin_to(ob, armob, W, [bone])


def skin_body(body, armob):
    """Bone-heat automatic weights with clean-up."""
    bpy.ops.object.select_all(action="DESELECT")
    body.select_set(True); armob.select_set(True)
    bpy.context.view_layer.objects.active = armob
    ok = True
    try:
        bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    except Exception as e:
        print("ARMATURE_AUTO failed:", e)
        ok = False
    V, _ = mesh_arrays(body)
    names = DEFORM
    W = get_weights(body, names) if ok else np.zeros((len(V), len(names)))
    empty = W.sum(1) < 1e-4
    if empty.any():
        W[empty] = nearest_bone_weights(V[empty], armob, names)
    print(f"  heat weights: {empty.sum()} vertices without weights fixed")
    ax = np.abs(V[:, 0])
    # rigid head / face (no jaw bone): above the jaw line everything follows the head
    hd = names.index("head"); nk = names.index("neck")
    t = sstep(1.735, 1.775, V[:, 2] - 0.25 * np.clip(V[:, 1], -0.2, 0.2))
    headish = (V[:, 2] > 1.70) & (ax < 0.12)
    W[headish] *= (1 - t[headish])[:, None]
    W[headish, hd] += t[headish]
    # keep arm/hand weights off the torso side and torso weights off the hand
    hand_d = np.linalg.norm(np.stack([ax, V[:, 1], V[:, 2]], 1) - (WRIST + 0.05 * HAND_DIR), axis=1)
    for side, sx in (("_l", 1), ("_r", -1)):
        sel = (V[:, 0] * sx > 0) & (hand_d < 0.16)
        allowed = [names.index(n + side) for n in ("lowerarm", "hand", "fingers", "thumb")]
        mask = np.zeros(len(names), bool); mask[allowed] = True
        W[np.ix_(sel, ~mask)] = 0.0
    # legs: never weight the other leg
    for side, sx in (("_l", 1), ("_r", -1)):
        other = "_r" if side == "_l" else "_l"
        sel = (V[:, 0] * sx > 0.02) & (V[:, 2] < 0.95)
        oth = [names.index(n + other) for n in ("thigh", "calf", "foot", "toe")]
        W[np.ix_(sel, oth)] = 0.0
    W = smooth_weights(body, W, iters=1, lam=0.35)
    empty = W.sum(1) < 1e-4
    if empty.any():
        W[empty] = nearest_bone_weights(V[empty], armob, names)
    for m in list(body.modifiers):
        if m.type == "ARMATURE":
            body.modifiers.remove(m)
    skin_to(body, armob, W, names)
    return W


def skin_from_body(ob, armob, src, names, scale=None, smooth=2, sided=True):
    V, _ = mesh_arrays(ob)
    W = src.sample(V, sided)
    if scale:
        for n, f in scale.items():
            for sfx in ("", "_l", "_r"):
                if n + sfx in names:
                    W[:, names.index(n + sfx)] *= f
    if smooth:
        W = smooth_weights(ob, W, iters=smooth, lam=0.5)
    empty = W.sum(1) < 1e-4
    if empty.any():
        W[empty] = nearest_bone_weights(V[empty], armob, names)
    skin_to(ob, armob, W, names)
# ---------------------------------------------------------------------------------------------
# Body: high-res sculpt -> decimated game mesh -> baked normal / albedo(+AO)
# ---------------------------------------------------------------------------------------------
def _hand_local(P):
    Q = P.copy(); Q[:, 0] = np.abs(Q[:, 0])
    d = Q - HAND.a
    return d @ HAND.u / HAND.L, d @ HAND.f, d @ HAND.s


def keep_weights(V):
    """Decimate-modifier collapse weights (Blender: higher = collapsed sooner, 0 = locked).
    Face / hands keep detail, regions hidden under clothes are reduced the most."""
    x = np.abs(V[:, 0]); y = V[:, 1]; z = V[:, 2]
    w = np.full(len(V), 0.62)
    face = (z > 1.735) & (y < 0.02)
    w[z > 1.72] = 0.42
    w[face] = 0.24
    t, f, s = _hand_local(V)
    hand = (t > -0.25) & (t < 2.2) & (np.abs(f) < 0.08) & (np.abs(s) < 0.06)
    w[hand] = 0.36
    torso = (z > 1.06) & (z < 1.60) & (x < 0.15)
    w[torso] = 1.0
    thigh = (z > SHORTS_HEM + 0.02) & (z < 1.10) & (x < 0.24)
    w[thigh] = 1.0
    feet = z < 0.20
    w[feet] = 1.0
    return w


def skin_albedo(P):
    """Albedo multiplier (linear) for the skin texture; client tints with the skin palette."""
    n1 = SinNoise(7.0, n=12, seed=101, octaves=2)(P)
    n2 = SinNoise(45.0, n=12, seed=102, octaves=2)(P)
    n3 = SinNoise(260.0, n=14, seed=103)(P)
    tone = 0.90 + 0.030 * n1 + 0.016 * n2 + 0.012 * n3
    rgb = np.stack([tone * (1.0 + 0.018 * SinNoise(12.0, n=8, seed=104)(P)), tone,
                    tone * (1.0 - 0.012 * n1)], 1)
    x = np.abs(P[:, 0]); y = P[:, 1]; z = P[:, 2]

    def blend(mask, col):
        nonlocal rgb
        rgb = rgb * (1 - mask[:, None]) + np.asarray(col)[None, :] * mask[:, None]

    def ell(c, r):
        q = np.stack([(x - c[0]) / r[0], (y - c[1]) / r[1], (z - c[2]) / r[2]], 1)
        return np.linalg.norm(q, axis=1)
    lips = sstep(1.0, 0.75, ell((0, -0.090, 1.7928), (0.025, 0.02, 0.0125)))
    blend(lips * 0.85, (0.70, 0.55, 0.55))
    around_eye = sstep(1.0, 0.4, ell((EYE_C[0], EYE_C[1] - 0.006, EYE_C[2] - 0.001), (0.022, 0.02, 0.016)))
    rgb *= (1 - 0.13 * around_eye)[:, None]
    cheeks = sstep(1.0, 0.3, ell((0.040, -0.070, 1.825), (0.022, 0.03, 0.02)))
    rgb[:, 0] *= 1 + 0.035 * cheeks
    stub = sstep(0.008, -0.006, beard_region(P))
    rgb *= (1 - 0.05 * stub)[:, None]
    scalp = sstep(0.0, 0.04, P[:, 2] - hairline(P)) * sstep(-0.01, 0.01, ear_excl(P) + 0.01)
    rgb *= (1 - 0.04 * scalp)[:, None]
    t, f, s = _hand_local(P)
    palm = sstep(0.000, 0.009, s) * (t > -0.15) * (t < 2.3) * (np.abs(f) < 0.07)
    blend(palm * 0.75, (0.99, 0.93, 0.88))
    tips = finger_tips()
    nails = np.zeros(len(P))
    Q = P.copy(); Q[:, 0] = x
    for tip in tips:
        d = np.linalg.norm(Q - (tip - HAND.u * 0.008 - HAND.s * 0.006), axis=1)
        nails = np.maximum(nails, sstep(0.0085, 0.006, d) * (s < 0.0))
    blend(nails * 0.8, (1.0, 0.93, 0.90))
    for c, r in ((ELBOW + UPPER_ARM.f * -0.028, 0.03), (KNEE + THIGH.f * 0.05, 0.04)):
        d = np.linalg.norm(Q - c, axis=1)
        rgb *= (1 - 0.08 * sstep(r, 0.0, d))[:, None]
    knuck = np.zeros(len(P))
    for fo, tt, lens, r0, r1, spl in FINGERS:
        d = np.linalg.norm(Q - HAND.at(tt - 0.02, fo, -0.012), axis=1)
        knuck = np.maximum(knuck, sstep(0.012, 0.0, d))
    rgb *= (1 - 0.10 * knuck)[:, None]
    return np.clip(rgb, 0, 1)


def high_material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = _bsdf(m)
    attr = nt.nodes.new("ShaderNodeAttribute"); attr.attribute_name = "albedo"
    b.inputs["Emission Strength"].default_value = 1.0
    nt.links.new(attr.outputs["Color"], b.inputs["Emission Color"])
    tc = nt.nodes.new("ShaderNodeTexCoord")
    nz = nt.nodes.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = 900.0
    nz.inputs["Detail"].default_value = 3.0
    nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
    bump = nt.nodes.new("ShaderNodeBump"); bump.inputs["Strength"].default_value = 0.22
    bump.inputs["Distance"].default_value = 0.00025
    nt.links.new(nz.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    return m


def add_albedo_attr(ob):
    V, _ = mesh_arrays(ob)
    col = skin_albedo(V)
    a = ob.data.color_attributes.new("albedo", "FLOAT_COLOR", "POINT")
    a.data.foreach_set("color", np.concatenate([col, np.ones((len(col), 1))], 1).ravel())


def bake_maps(low, highs, res_n, res_c, samples_ao=24):
    sc = bpy.context.scene
    prev_engine = sc.render.engine
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = False
    mat = low.data.materials[0]
    nt = mat.node_tree

    def target(name, res, non_color):
        img = bpy.data.images.new(name + "_bake", res, res, alpha=False)
        if non_color:
            img.colorspace_settings.name = "Non-Color"
        node = nt.nodes.new("ShaderNodeTexImage"); node.image = img
        for n in nt.nodes:
            n.select = False
        node.select = True
        nt.nodes.active = node
        return img, node

    bpy.ops.object.select_all(action="DESELECT")
    for h in highs:
        h.select_set(True)
    low.select_set(True)
    bpy.context.view_layer.objects.active = low
    common = dict(use_selected_to_active=True, cage_extrusion=0.006, max_ray_distance=0.02,
                  margin=8, use_clear=True)
    t0 = time.time()
    sc.cycles.samples = 4
    img_n, nn = target("SkinNormal", res_n, True)
    bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT", **common)
    print(f"  baked normal {time.time() - t0:.1f}s")
    t0 = time.time()
    img_c, nc = target("SkinAlbedo", res_c, False)
    bpy.ops.object.bake(type="EMIT", **common)
    print(f"  baked albedo {time.time() - t0:.1f}s")
    t0 = time.time()
    if sc.world is None:
        sc.world = bpy.data.worlds.new("BakeWorld")
    sc.world.light_settings.distance = 0.12
    sc.cycles.samples = samples_ao
    img_ao, na = target("SkinAO", res_c, True)
    bpy.ops.object.bake(type="AO", **common)
    print(f"  baked AO {time.time() - t0:.1f}s")
    for n in (nn, nc, na):
        nt.nodes.remove(n)
    sc.render.engine = prev_engine
    W = H = res_c
    col = np.zeros(W * H * 4, np.float32); img_c.pixels.foreach_get(col)
    ao = np.zeros(W * H * 4, np.float32); img_ao.pixels.foreach_get(ao)
    col = col.reshape(H, W, 4)[..., :3]; ao = ao.reshape(H, W, 4)[..., :1]
    aof = 1.0 - 0.55 * (1.0 - np.clip(ao, 0, 1)) ** 1.2
    # stored pixels are sRGB-encoded for the albedo image; apply AO in linear
    lin = np.where(col <= 0.04045, col / 12.92, ((col + 0.055) / 1.055) ** 2.4) * aof
    srgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.maximum(lin, 0), 1 / 2.4) - 0.055)
    nrm = np.zeros(res_n * res_n * 4, np.float32); img_n.pixels.foreach_get(nrm)
    nrm = nrm.reshape(res_n, res_n, 4)[..., :3]
    for im in (img_c, img_ao, img_n):
        bpy.data.images.remove(im)
    albedo = image_from_array("SkinAlbedo", srgb, "JPEG", False, 88)
    normal = image_from_array("SkinNormal", nrm, "JPEG", True, 90)
    return albedo, normal


def build_body(S, q):
    t0 = time.time()
    hb = 0.0030 if q >= 1 else 0.005
    hi = sdf_object("BodyHigh", S["body"], (-0.9, -0.33, -0.01), (0.9, 0.33, 2.02), hb, tris=None)
    low = hi.copy(); low.data = hi.data.copy(); low.name = "Body"; low.data.name = "Body"
    bpy.context.scene.collection.objects.link(low)
    V, _ = mesh_arrays(low)
    vg = low.vertex_groups.new(name="keep")
    w = keep_weights(V)
    for val in np.unique(w):
        idx = np.nonzero(w == val)[0].tolist()
        vg.add(idx, float(val), "REPLACE")
    decimate(low, int(TRI_BUDGET["Body"] * (1 if q >= 1 else 0.6)), "keep", 1.0)
    low.vertex_groups.remove(low.vertex_groups["keep"])
    print(f"  body low: {tri_count(low)} tris ({time.time() - t0:.1f}s)")
    if q < 1:
        bpy.data.objects.remove(hi, do_unlink=True)
        return low, None
    # head at finer resolution for the bake; cut the overlapping region from the body high
    hh = sdf_object("HeadHigh", S["body"], (-0.12, -0.14, 1.70), (0.12, 0.15, 2.0), 0.0016, tris=None)
    for ob, keep in ((hi, lambda P: P[:, 2] - 1.716), (hh, lambda P: 1.704 - P[:, 2])):
        Vh, Th = mesh_arrays(ob)
        d = keep(Vh)
        me = ob.data
        bm = bmesh.new(); bm.from_mesh(me); bm.verts.ensure_lookup_table()
        kill = [f for f in bm.faces if all(d[v.index] > 0 for v in f.verts)]
        bmesh.ops.delete(bm, geom=kill, context="FACES")
        bm.to_mesh(me); bm.free(); me.update()
        add_albedo_attr(ob)
        set_mat(ob, high_material("HighMat"))
    return low, [hi, hh]


TRI_BUDGET = {
    "Body": 12000, "Jersey": 1400, "JerseyTrim": 420, "Shorts": 1500, "ShortsTrim": 420,
    "Socks": 500, "Shoes": 1700, "ShoeSoles": 450, "Hair_0": 600, "Hair_1": 1000, "Hair_2": 1100,
    "Brows": 100, "Beard": 380, "Headband": 260, "ArmSleeve_R": 300, "KneeSleeve_L": 260,
    "Wristband_L": 100, "Wristband_R": 100,
}


def build_garment(name, sdf, box, h, cut, tris, trim=None, double=False):
    """Mesh a garment SDF, cut its openings and decimate it. With `trim`, the trim strip is cut
    from the same fine surface, decimated on its own, re-wound against the SDF and thickened into
    a closed band; the cloth underneath the band is removed except for an overlap margin, so the
    two independently decimated layers can never poke through each other."""
    lo, hi_ = box
    V, Q = mesh_sdf(sdf, lo, hi_, h)
    T = quads_to_tris(V, Q)
    if trim is not None:
        tcut0 = trim[1]
        Vk, Tk = clip_tris(V, T, lambda P: np.maximum(cut(P), -0.004 - tcut0(P)))
    else:
        Vk, Tk = clip_tris(V, T, cut)
    ob = mesh_object(name, Vk, Tk)
    decimate(ob, tris)
    nflip = orient_object(ob, sdf)
    if nflip:
        print(f"  {name}: re-wound {nflip} folded faces")
    if trim is None:
        return ob, None
    tname, tcut, ttris, toff, tthick = trim
    Vt, Tt = clip_tris(V, T, tcut)
    tmp = mesh_object(tname + "_tmp", Vt, Tt)
    decimate(tmp, ttris)
    Vd, Td = mesh_arrays(tmp)
    tme = tmp.data
    bpy.data.objects.remove(tmp, do_unlink=True)
    bpy.data.meshes.remove(tme)
    extra = strip_shell(tname, Vd, orient_to_sdf(Vd, Td, sdf), sdf, toff, tthick)
    return ob, extra


def build_player_geometry(S, q=1):
    """Builds every mesh (unskinned). Returns dict name -> object, plus bake sources."""
    objs = {}
    body, highs = build_body(S, q)
    objs["Body"] = body
    t0 = time.time()
    objs["Eyes"] = build_eyes()
    # jersey + trim
    jer, jtrim = build_garment(
        "Jersey", jersey_sdf(S), ((-0.30, -0.22, 1.00), (0.30, 0.22, 1.76)), 0.005, jersey_cut,
        TRI_BUDGET["Jersey"], trim=("JerseyTrim", jersey_trim_cut, TRI_BUDGET["JerseyTrim"] // 2,
                                     0.0003, 0.0042))
    objs["Jersey"], objs["JerseyTrim"] = jer, jtrim
    # shorts + waistband/side stripes + hem band
    sh, shtrim = build_garment(
        "Shorts", shorts_sdf(S), ((-0.40, -0.24, 0.58), (0.40, 0.24, 1.22)), 0.005, shorts_cut,
        TRI_BUDGET["Shorts"] - 200, trim=("ShortsTrim", shorts_trim_cut, TRI_BUDGET["ShortsTrim"] // 2,
                                          0.0003, 0.0040))
    V, Q = mesh_sdf(shorts_sdf(S), (-0.40, -0.24, 0.58), (0.40, 0.24, 0.70), 0.005)
    Vh, Th = clip_tris(V, quads_to_tris(V, Q), shorts_hem_cut)
    hem = mesh_object("ShortsHem_tmp", Vh, Th)
    decimate(hem, 100)
    Vd, Td = mesh_arrays(hem)
    hme = hem.data
    bpy.data.objects.remove(hem, do_unlink=True)
    bpy.data.meshes.remove(hme)
    shs = shorts_sdf(S)
    hem = strip_shell("ShortsHem", Vd, orient_to_sdf(Vd, Td, shs), shs, 0.0024, 0.0028)
    objs["Shorts"] = join([sh, hem], "Shorts")
    objs["Shorts"].data.validate()
    objs["ShortsTrim"] = shtrim
    print(f"  garments {time.time() - t0:.1f}s")
    t0 = time.time()
    # socks
    V, Q = mesh_sdf(sock_sdf(S), (-0.24, -0.25, 0.09), (0.24, 0.16, 0.32), 0.004)
    Vs, Ts = clip_tris(V, quads_to_tris(V, Q), sock_cut)
    objs["Socks"] = mesh_object("Socks", Vs, Ts)
    decimate(objs["Socks"], TRI_BUDGET["Socks"])
    orient_object(objs["Socks"], sock_sdf(S))
    # shoes
    objs["Shoes"] = sdf_object("Shoes", shoe_sdf(S), (-0.25, -0.28, 0.0), (0.25, 0.16, 0.24), 0.0025,
                               tris=TRI_BUDGET["Shoes"])
    objs["ShoeSoles"] = sdf_object("ShoeSoles", sole_sdf(), (-0.24, -0.29, -0.005), (0.24, 0.15, 0.07),
                                   0.0025, tris=TRI_BUDGET["ShoeSoles"])
    print(f"  shoes/socks {time.time() - t0:.1f}s")
    t0 = time.time()
    hbox = ((-0.14, -0.13, 1.74), (0.14, 0.19, 2.08))
    for k in range(3):
        nm = f"Hair_{k}"
        if k == 1:
            objs[nm] = shell_object(nm, hair_sdf(k, S), S["skull"], 0.0008, hbox, 0.0022, TRI_BUDGET[nm])
        else:
            region, thick = hair_patch(k)
            objs[nm] = surface_patch(nm, S["head"], region, thick, hbox, 0.0018, TRI_BUDGET[nm],
                                     symmetric=False)
    objs["Brows"] = surface_patch("Brows", S["head"], brow_patch_region, brow_thick,
                                  ((-0.07, -0.11, 1.875), (0.07, -0.04, 1.915)), 0.0008, TRI_BUDGET["Brows"],
                                  symmetric=False)
    objs["Beard"] = surface_patch("Beard", S["body"], beard_region, beard_thick,
                                  ((-0.11, -0.12, 1.69), (0.11, 0.06, 1.89)), 0.0014, TRI_BUDGET["Beard"],
                                  symmetric=False)
    objs["Headband"] = sdf_object("Headband", headband_sdf(S), (-0.11, -0.13, 1.86), (0.11, 0.15, 1.98),
                                  0.002, tris=TRI_BUDGET["Headband"])
    print(f"  head gear {time.time() - t0:.1f}s")
    t0 = time.time()
    # arm sleeve (built on the left arm, mirrored to the right)
    lo = np.minimum(SHOULDER, WRIST) - 0.08; hi_ = np.maximum(SHOULDER, WRIST) + 0.08
    V, Q = mesh_sdf(arm_sleeve_sdf(S), lo, hi_, 0.003)
    Va, Ta = clip_tris(V, quads_to_tris(V, Q), band_cut(ARM_PTS, 0.205, S_WRIST - 0.012))
    sl = mesh_object("ArmSleeve_L_tmp", Va, Ta)
    decimate(sl, TRI_BUDGET["ArmSleeve_R"], symmetric=False)
    objs["ArmSleeve_R"] = mirror_object(sl, "ArmSleeve_R")
    bpy.data.objects.remove(sl, do_unlink=True)
    wl = sdf_object("Wristband_L", wristband_sdf(S), WRIST - 0.10, WRIST + 0.10, 0.0015,
                    tris=TRI_BUDGET["Wristband_L"], symmetric=False)
    objs["Wristband_L"] = wl
    objs["Wristband_R"] = mirror_object(wl, "Wristband_R")
    lo = np.array([0.0, -0.12, KNEE[2] - 0.20]); hi_ = np.array([0.24, 0.12, KNEE[2] + 0.20])
    V, Q = mesh_sdf(knee_sleeve_sdf(S), lo, hi_, 0.003)
    Vk, Tk = clip_tris(V, quads_to_tris(V, Q), band_cut(LEG_PTS, S_KNEE - 0.115, S_KNEE + 0.120))
    ks = mesh_object("KneeSleeve_L", Vk, Tk)
    decimate(ks, TRI_BUDGET["KneeSleeve_L"], symmetric=False)
    objs["KneeSleeve_L"] = ks
    print(f"  limb gear {time.time() - t0:.1f}s")
    # decals conforming to the jersey
    objs["NumberFront"] = project_grid(jer, -0.078, 0.078, 1.365, 1.515, 8, 8, -1, 0.0030, "NumberFront")
    objs["NumberBack"] = project_grid(jer, 0.095, -0.095, 1.285, 1.475, 8, 8, 1, 0.0030, "NumberBack")
    objs["NameBack"] = project_grid(jer, 0.125, -0.125, 1.490, 1.540, 12, 2, 1, 0.0030, "NameBack")
    for ob in objs.values():
        ob.data.polygons.foreach_set("use_smooth", np.ones(len(ob.data.polygons), bool))
    return objs, highs


def build_materials(objs, highs, q):
    fabric = fabric_normal_tex()
    hairn = hair_normal_tex()
    eye = eye_tex()
    mats = {}
    mats["Skin"] = make_material("Skin", (0.42, 0.25, 0.16), 0.50, spec=0.45)
    set_mat(objs["Body"], mats["Skin"])
    body_uv(objs["Body"])
    if highs:
        # toggled accessories must not leave baked occlusion on the skin
        toggled = [o for n, o in objs.items()
                   if n.startswith("Hair_") or n in ("Beard", "Brows", "Headband", "ArmSleeve_R",
                                                    "KneeSleeve_L", "Wristband_L", "Wristband_R")]
        for o in toggled:
            o.hide_render = True
        albedo, normal = bake_maps(objs["Body"], highs, BAKE_RES_N, BAKE_RES_C)
        for o in toggled:
            o.hide_render = False
        for h in highs:
            bpy.data.objects.remove(h, do_unlink=True)
        bpy.data.materials.remove(bpy.data.materials["HighMat"])
        bpy.data.materials.remove(mats["Skin"])
        mats["Skin"] = make_material("Skin", (0.42, 0.25, 0.16), 0.50, base=albedo, normal=normal,
                                     nstrength=1.0, spec=0.45)
        set_mat(objs["Body"], mats["Skin"])
    mats["Eye"] = make_material("Eye", (1.0, 1.0, 1.0), 0.12, base=eye, spec=0.6)
    mats["Hair"] = make_material("Hair", (0.030, 0.024, 0.020), 0.62, normal=hairn, nstrength=0.55,
                                 spec=0.35)
    mats["Jersey"] = make_material("Jersey", (0.55, 0.045, 0.06), 0.72, normal=fabric, nstrength=0.55,
                                   double=True, spec=0.4)
    mats["JerseyTrim"] = make_material("JerseyTrim", (0.95, 0.80, 0.42), 0.6, normal=fabric,
                                       nstrength=0.3, spec=0.4)
    mats["Shorts"] = make_material("Shorts", (0.55, 0.045, 0.06), 0.62, normal=fabric, nstrength=0.4,
                                   double=True, spec=0.45)
    mats["ShortsTrim"] = make_material("ShortsTrim", (0.95, 0.80, 0.42), 0.58, normal=fabric,
                                       nstrength=0.3, spec=0.45)
    mats["Sock"] = make_material("Sock", (0.92, 0.92, 0.90), 0.85, normal=fabric, nstrength=0.5,
                                 double=True, spec=0.3)
    mats["Shoe"] = make_material("Shoe", (0.08, 0.08, 0.09), 0.42, normal=fabric, nstrength=0.25, spec=0.5)
    mats["ShoeSole"] = make_material("ShoeSole", (0.93, 0.92, 0.89), 0.55, spec=0.4)
    mats["Accent"] = make_material("Accent", (0.95, 0.95, 0.95), 0.75, normal=fabric, nstrength=0.4,
                                   double=True, spec=0.35)
    mats["NumberFront"] = make_material("NumberFront", (1, 1, 1), 0.65,
                                        alpha_img=text_texture("NumberFrontTex", "14", 256, 256))
    mats["NumberBack"] = make_material("NumberBack", (1, 1, 1), 0.65,
                                       alpha_img=text_texture("NumberBackTex", "14", 256, 256))
    mats["NameBack"] = make_material("NameBack", (1, 1, 1), 0.65,
                                     alpha_img=text_texture("NameBackTex", "STONE", 512, 96))
    assign = {
        "Eyes": "Eye", "Brows": "Hair", "Beard": "Hair", "Hair_0": "Hair", "Hair_1": "Hair",
        "Hair_2": "Hair", "Jersey": "Jersey", "JerseyTrim": "JerseyTrim", "Shorts": "Shorts",
        "ShortsTrim": "ShortsTrim", "Socks": "Sock", "Shoes": "Shoe", "ShoeSoles": "ShoeSole",
        "Headband": "Accent", "ArmSleeve_R": "Accent", "KneeSleeve_L": "Accent",
        "Wristband_L": "Accent", "Wristband_R": "Accent", "NumberFront": "NumberFront",
        "NumberBack": "NumberBack", "NameBack": "NameBack",
    }
    tile = {"Jersey": 0.012, "JerseyTrim": 0.008, "Shorts": 0.012, "ShortsTrim": 0.008, "Socks": 0.008,
            "Shoes": 0.010, "ShoeSoles": 0.05, "Headband": 0.008, "ArmSleeve_R": 0.008,
            "KneeSleeve_L": 0.008, "Wristband_L": 0.008, "Wristband_R": 0.008, "Hair_0": 0.012,
            "Hair_1": 0.03, "Hair_2": 0.02, "Brows": 0.01, "Beard": 0.012}
    for name, mname in assign.items():
        ob = objs[name]
        set_mat(ob, mats[mname])
        if name in tile:
            smart_uv(ob, 66.0, 0.002)
            uv_world_scale(ob, tile[name])
    return mats
# ---------------------------------------------------------------------------------------------
# Preview renders
# ---------------------------------------------------------------------------------------------
def _look_at(ob, target):
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def setup_render_scene(res=(900, 1400)):
    sc = bpy.context.scene
    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            continue
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = False
    try:
        sc.eevee.taa_render_samples = 48
        sc.eevee.use_shadows = True
        sc.eevee.use_raytracing = True
        sc.eevee.fast_gi_method = "GLOBAL_ILLUMINATION"
    except Exception:
        pass
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.view_settings.exposure = -0.35
    world = bpy.data.worlds.get("PreviewWorld") or bpy.data.worlds.new("PreviewWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.20, 0.22, 0.26, 1.0)
    bg.inputs["Strength"].default_value = 0.40
    sc.world = world
    if "PreviewKey" not in bpy.data.objects:
        def area(name, loc, energy, size, color=(1, 1, 1)):
            li = bpy.data.lights.new(name, "AREA")
            li.energy = energy; li.size = size; li.color = color
            ob = bpy.data.objects.new(name, li)
            sc.collection.objects.link(ob)
            ob.location = loc
            _look_at(ob, (0, 0, 1.2))
            return ob
        area("PreviewKey", (-2.6, -3.6, 3.6), 1000, 2.2, (1.0, 0.95, 0.88))
        area("PreviewFill", (3.4, -2.6, 1.8), 300, 3.0, (0.85, 0.9, 1.0))
        area("PreviewRim", (0.8, 4.0, 3.2), 900, 1.6, (0.95, 0.97, 1.0))
        area("PreviewRim2", (-3.0, 3.0, 2.2), 400, 1.6)
        # floor
        bpy.ops.mesh.primitive_plane_add(size=12)
        fl = bpy.context.active_object
        fl.name = "PreviewFloor"
        m = bpy.data.materials.new("PreviewFloorMat")
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (0.24, 0.16, 0.10, 1)
        b.inputs["Roughness"].default_value = 0.35
        fl.data.materials.append(m)
    cam = bpy.data.objects.get("PreviewCam")
    if cam is None:
        cd = bpy.data.cameras.new("PreviewCam")
        cam = bpy.data.objects.new("PreviewCam", cd)
        sc.collection.objects.link(cam)
    sc.camera = cam
    return cam


def render_view(path, cam_loc, target, lens=50.0, res=(900, 1400)):
    cam = setup_render_scene(res)
    cam.data.lens = lens
    cam.data.sensor_fit = "VERTICAL" if res[1] >= res[0] else "HORIZONTAL"
    cam.data.sensor_height = 24.0
    cam.data.sensor_width = 36.0
    cam.data.clip_start = 0.05
    cam.location = cam_loc
    _look_at(cam, target)
    sc = bpy.context.scene
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
# ---------------------------------------------------------------------------------------------
# Orchestration, cache, export, previews
# ---------------------------------------------------------------------------------------------
BAKE_RES_N = 2048
BAKE_RES_C = 1024
MESH_NAMES = ["Body", "Eyes", "Brows", "Jersey", "JerseyTrim", "Shorts", "ShortsTrim", "Socks", "Shoes",
              "ShoeSoles", "NumberFront", "NumberBack", "NameBack", "Hair_0", "Hair_1", "Hair_2", "Beard",
              "Headband", "ArmSleeve_R", "KneeSleeve_L", "Wristband_L", "Wristband_R"]
RIG_NAME = "PlayerRig"


def _quality():
    try:
        return int(os.environ.get("HH_PLAYER_QUALITY", "1"))
    except ValueError:
        return 1


def _cache_path(q):
    with open(os.path.abspath(__file__), "rb") as fh:
        h = hashlib.sha1(fh.read() + bpy.app.version_string.encode() + str(q).encode()).hexdigest()[:16]
    return _tmp(f"player_rig_{h}.blend")


def _load_cache(path):
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        dst.objects = list(src.objects)
    arm = None
    for ob in dst.objects:
        if ob is None:
            continue
        bpy.context.scene.collection.objects.link(ob)
        if ob.type == "ARMATURE":
            arm = ob
    for ob in dst.objects:
        if ob is not None and ob.type == "MESH":
            for m in ob.modifiers:
                if m.type == "ARMATURE":
                    m.object = arm
    for im in bpy.data.images:
        if im.packed_file is None and im.source == "FILE":
            try:
                im.pack()
            except RuntimeError:
                pass
    return arm


def _save_cache(path, arm):
    ids = {arm, arm.data}
    for ob in arm.children:
        ids.add(ob)
    tmp = path + f".{os.getpid()}.tmp"
    bpy.data.libraries.write(tmp, ids, fake_user=False, compress=True)
    os.replace(tmp, path)
    # drop caches of older script versions
    d = os.path.dirname(path)
    for fn in os.listdir(d):
        if fn.startswith("player_rig_") and fn.endswith(".blend") and os.path.join(d, fn) != path:
            try:
                os.remove(os.path.join(d, fn))
            except OSError:
                pass


def skin_all(objs, arm):
    t0 = time.time()
    names = DEFORM
    skin_body(objs["Body"], arm)
    src = WeightSource(objs["Body"], names)
    for n in ("Jersey", "JerseyTrim"):
        skin_from_body(objs[n], arm, src, names, scale={"upperarm": 0.35, "lowerarm": 0.0}, smooth=3)
    for n in ("Shorts", "ShortsTrim"):
        skin_from_body(objs[n], arm, src, names, scale={"calf": 0.3}, smooth=3)
    for n in ("Socks", "ArmSleeve_R", "KneeSleeve_L", "Wristband_L", "Wristband_R"):
        skin_from_body(objs[n], arm, src, names, smooth=1)
    for n in ("Shoes", "ShoeSoles"):
        skin_from_body(objs[n], arm, src, names, scale={"thigh": 0.0}, smooth=3)
    for n in ("Eyes", "Brows", "Beard", "Hair_0", "Hair_1", "Hair_2", "Headband"):
        skin_rigid(objs[n], arm, "head")
    for n in ("NumberFront", "NumberBack", "NameBack"):
        skin_rigid(objs[n], arm, "spine_03")
    print(f"  skinning {time.time() - t0:.1f}s")


def rest_pose(arm):
    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.location = (0, 0, 0)
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.scale = (1, 1, 1)
    bpy.context.view_layer.update()


def build_player_rig(use_cache=True):
    """Clear the scene and build the rigged, skinned, textured player. Returns the armature object.
    The result of a full build is cached (keyed by this file's contents) in the system temp dir;
    set HH_PLAYER_NO_CACHE=1 to force a rebuild. HH_PLAYER_QUALITY=0 builds a fast low-detail
    variant without texture bakes (for quick iteration only)."""
    t0 = time.time()
    clear_scene()
    q = _quality()
    path = _cache_path(q)
    if use_cache and not os.environ.get("HH_PLAYER_NO_CACHE") and os.path.exists(path):
        try:
            arm = _load_cache(path)
            if arm is not None and all(n in bpy.data.objects for n in MESH_NAMES):
                rest_pose(arm)
                print(f"player_rig: loaded cached build {path} ({time.time() - t0:.1f}s)")
                return arm
        except Exception as e:  # corrupt / partial cache: rebuild
            print("player_rig: cache load failed, rebuilding:", e)
        clear_scene()
    S = build_sdfs()
    objs, highs = build_player_geometry(S, q)
    build_materials(objs, highs, q)
    arm = build_armature()
    skin_all(objs, arm)
    for n in MESH_NAMES:
        ob = objs[n]
        ob.name = n; ob.data.name = n
    rest_pose(arm)
    bpy.ops.object.select_all(action="DESELECT")
    if use_cache:
        try:
            _save_cache(path, arm)
        except Exception as e:
            print("player_rig: could not write cache:", e)
    print(f"player_rig: built in {time.time() - t0:.1f}s, {total_tris()} triangles")
    return arm


def player_objects(arm=None):
    arm = arm or bpy.data.objects.get(RIG_NAME)
    return arm, [bpy.data.objects[n] for n in MESH_NAMES if n in bpy.data.objects]


def total_tris():
    t = 0
    for n in MESH_NAMES:
        ob = bpy.data.objects.get(n)
        if ob is not None:
            t += tri_count(ob)
    return t


GLTF_EXPORT_SETTINGS = dict(
    export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
    export_skins=True, export_tangents=True, export_normals=True, export_texcoords=True,
    export_materials="EXPORT", export_image_format="AUTO", export_def_bones=False,
    export_cameras=False, export_lights=False, export_extras=False,
)


def export_player_glb(filepath=None, animations=False, **overrides):
    """Export the armature + all player meshes. With animations=True, all actions are exported
    (sampled) as separate clips; extra exporter keyword arguments may be passed in overrides."""
    filepath = filepath or OUT_GLB
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    arm, meshes = player_objects()
    if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    hidden = []
    for ob in meshes:
        if ob.hide_get() or ob.hide_viewport:
            hidden.append((ob, ob.hide_get(), ob.hide_viewport))
            ob.hide_set(False); ob.hide_viewport = False
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    for ob in meshes:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = arm
    kw = dict(GLTF_EXPORT_SETTINGS)
    kw["export_animations"] = animations
    if animations:
        kw.update(export_animation_mode="ACTIONS", export_force_sampling=True)
    kw.update(overrides)
    bpy.ops.export_scene.gltf(filepath=filepath, **kw)
    for ob, h, hv in hidden:
        ob.hide_set(h); ob.hide_viewport = hv
    print(f"player_rig: exported {filepath} ({os.path.getsize(filepath) / 1e6:.2f} MB)")
    return filepath


def _show_only(visible):
    for n in MESH_NAMES:
        ob = bpy.data.objects.get(n)
        if ob is not None:
            ob.hide_render = n not in visible


BASE_VISIBLE = ["Body", "Eyes", "Brows", "Jersey", "JerseyTrim", "Shorts", "ShortsTrim", "Socks", "Shoes",
                "ShoeSoles", "NumberFront", "NumberBack", "NameBack"]


def _pose(arm, spec):
    """spec: bone -> list of (axis 'X'|'Y'|'Z', degrees) in the bone's local frame."""
    rest_pose(arm)
    for bn, rots in spec.items():
        q = Quaternion()
        for ax, deg in rots:
            q = q @ Quaternion(Vector({"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}[ax]), math.radians(deg))
        arm.pose.bones[bn].rotation_quaternion = q
    bpy.context.view_layer.update()


def render_previews(arm, outdir=None):
    outdir = outdir or RENDER_DIR
    os.makedirs(outdir, exist_ok=True)
    rest_pose(arm)
    full = BASE_VISIBLE + ["Hair_2", "Beard", "ArmSleeve_R", "Wristband_L", "KneeSleeve_L"]
    _show_only(full)
    render_view(os.path.join(outdir, "player_front.png"), (0, -6.4, 1.05), (0, 0, 1.0), 50, (900, 1400))
    render_view(os.path.join(outdir, "player_side.png"), (6.4, 0, 1.05), (0, 0, 1.0), 50, (900, 1400))
    render_view(os.path.join(outdir, "player_34.png"), (3.5, -5.0, 1.45), (0, 0, 1.0), 50, (900, 1400))
    _show_only(BASE_VISIBLE + ["Hair_0", "Beard"])
    render_view(os.path.join(outdir, "player_face.png"), (0.32, -0.92, 1.89), (0, -0.01, 1.855), 85,
                (900, 1000))
    # head variants composite
    tiles = []
    variants = [["Hair_0", "Beard"], ["Hair_1", "Headband"], ["Hair_2"], ["Beard"]]
    for i, extra in enumerate(variants):
        _show_only(BASE_VISIBLE + extra)
        p = _tmp(f"variant_{i}.png")
        render_view(p, (0.42, -0.95, 1.90), (0, 0.0, 1.87), 85, (500, 560))
        im = bpy.data.images.load(p)
        px = np.array(im.pixels[:], np.float32).reshape(im.size[1], im.size[0], 4)
        tiles.append(px)
        bpy.data.images.remove(im)
    comp = np.concatenate(tiles, 1)
    out = bpy.data.images.new("variants", comp.shape[1], comp.shape[0])
    out.pixels.foreach_set(comp.ravel())
    out.filepath_raw = os.path.join(outdir, "player_variants.png"); out.file_format = "PNG"
    out.save()
    bpy.data.images.remove(out)
    # deformation test
    _show_only(full)
    _pose(arm, {
        "upperarm_l": [("Z", 100)], "lowerarm_l": [("X", 35)],
        "upperarm_r": [("X", 70), ("Z", -20)], "lowerarm_r": [("X", 100)],
        "fingers_r": [("X", 60)], "thumb_r": [("X", 30)],
        "spine_02": [("Y", 14), ("X", 8)], "neck": [("Y", 10)], "head": [("X", -8)],
        "thigh_l": [("X", 75)], "calf_l": [("X", -105)], "foot_l": [("X", 25)],
        "thigh_r": [("X", -20)], "calf_r": [("X", -35)],
        "pelvis": [("X", 5)],
    })
    render_view(os.path.join(outdir, "player_pose_test.png"), (3.2, -4.6, 1.5), (0, 0, 1.0), 50, (900, 1400))
    rest_pose(arm)
    _show_only(MESH_NAMES)


VERIFY_SCRIPT = r'''
import bpy, sys, os
path = sys.argv[sys.argv.index("--") + 1]
for o in list(bpy.data.objects): bpy.data.objects.remove(o)
bpy.ops.import_scene.gltf(filepath=path)
tris = 0
for o in sorted(bpy.data.objects, key=lambda o: o.name):
    if o.type == "MESH":
        o.data.calc_loop_triangles(); n = len(o.data.loop_triangles); tris += n
        print("VERIFY mesh", o.name, [m.name for m in o.data.materials], n, "tris", len(o.vertex_groups), "groups")
    elif o.type == "ARMATURE":
        print("VERIFY armature", o.name, len(o.data.bones), "bones:", " ".join(b.name for b in o.data.bones))
print("VERIFY total_tris", tris)
print("VERIFY images", [(i.name, i.size[0], i.size[1], i.file_format) for i in bpy.data.images])
print("VERIFY size_MB", round(os.path.getsize(path) / 1e6, 3))
'''


def verify_glb(path):
    import subprocess
    script = _tmp("verify_glb.py")
    with open(script, "w") as fh:
        fh.write(VERIFY_SCRIPT)
    r = subprocess.run([bpy.app.binary_path, "-b", "--factory-startup", "--python", script, "--", path],
                       capture_output=True, text=True, timeout=600)
    lines = [l for l in r.stdout.splitlines() if l.startswith("VERIFY")]
    for l in lines:
        print(l)
    return lines


def main():
    t0 = time.time()
    arm = build_player_rig()
    tris = total_tris()
    print(f"player_rig: total triangles {tris}")
    for n in MESH_NAMES:
        print(f"   {n:14s} {tri_count(bpy.data.objects[n]):6d}")
    export_player_glb(OUT_GLB, animations=False)
    if not os.environ.get("HH_PLAYER_NO_RENDER"):
        render_previews(arm)
    verify_glb(OUT_GLB)
    print(f"player_rig: done in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()

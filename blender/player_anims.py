"""
Hardwood Heat v3 -- player animation clips (package F, clip factory).

Run (headless):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python blender/player_anims.py
  -> builds the frozen rig via player_rig.build_player_rig() and writes
       client/models/player.glb     mesh + skin + the 23 v2 clips the v2 client plays (legacy pack)
       client/models/anims_core.glb  v3 clip pack (bone nodes only, no mesh), loaded with the player
       client/models/anims_ext.glb   v3 clips needed later / rarely (lazy pack)
       client/models/anims.json      clip registry: length, loop, mask, root motion, foot contacts,
                                     sync markers, exit phases, mirror pairs, bake QA
     verifies the files and renders contact sheets to blender/renders/anim_*.png.
Env: HH_ANIM_NO_RENDER=1 skips renders, HH_ANIM_NO_VERIFY=1 skips the external checks,
     HH_ANIM_SKIP_LEGACY=1 keeps the existing player.glb, HH_ANIM_ONLY=a,b bakes only those v3
     clips into a scratch pack, HH_ANIM_OUT_DIR=<dir> redirects the v3 outputs,
     HH_ANIM_RENDER_ONLY=1 only renders the contact sheets.

v3 clip factory (docs/v3/animation.md)
  * CLIP_SPECS is the registry: one ClipSpec per authored clip (name, length, loop, pack, mask,
    category); `mirror=True` also emits the opposite-side clip (_r <-> _l, fr <-> fl ...), built by
    mirror_pose() on the pose description (x negated, l/r swapped), never by re-authoring.
  * Locomotion is authored in world space: a RootPath gives the body's floor path and yaw; planted
    feet are fixed floor points (Plant / Footwork) re-expressed in the in-place body frame each
    frame, so a planted foot cannot skate. Clips stay in place (the root bone never moves); the
    path is exported as `rm` metadata.
  * Root motion for starts, stops, plants and hip turns comes from the server's own movement model
    (shared/movement.js stepMovement at the server tick, RM_SCENARIOS), so clip and server agree
    to the millimetre (R7). Yaw is either the server heading or authored keys.
  * The solver lowers the pelvis just enough to keep both ankle goals reachable (Solver.fit_drop),
    so long strides never drag a planted foot with a straight-leg clamp.
  * Packs carry the same bone nodes as player.glb; rotations are int16-normalised, channels are
    thinned with an error-bounded Douglas-Peucker pass, and upper-body clips carry upper-body
    channels only.

How a pose is made
  * Every clip is a function pose(t) -> pose description: pelvis offset/rotation, spine
    bend/lean/twist, a world-space head target, IK goals for both hands (wrist, elbow pole, palm and
    finger directions, curls) and both feet (planted footprints with heel/ball pivots, or swings).
  * Goals are keyed with eased monotone cubic splines (no overshoot) or Catmull-Rom/Hermite paths.
  * An analytic two-bone IK + hinge-plane solver turns the description into bone rotations (soft
    reach limit), with automatic clavicle lift / protraction and forearm twist sharing.
  * Clips are sampled at 100 fps (every length is a whole number of 1/100 s frames, so loop seams
    and events land on samples) and baked into one Action per clip.
"""
import bpy
import json
import math
import os
import struct
import subprocess
import sys
import tempfile
import time

import numpy as np
from mathutils import Matrix, Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import player_rig  # noqa: E402

OUT_GLB = os.environ.get("HH_ANIM_OUT") or os.path.join(ROOT, "client", "models", "player.glb")
RENDER_DIR = os.path.join(HERE, "renders")
TMP = os.path.join(tempfile.gettempdir(), "hardwood_heat_anims")

FPS = 100
BALL_R = 0.12
D2R = math.pi / 180.0
HAND_OFF = 0.022      # hand bone axis -> palm skin
PALM_FWD = 0.050      # wrist -> palm centre along the hand bone
SX = {"l": 1.0, "r": -1.0}

# name, length (s), loop -- CONTRACT section 2 (order as in the table)
CLIP_TABLE = [
    ("idle", 2.0, True), ("idle_ball", 1.0, True), ("run", 0.72, True), ("sprint", 0.60, True),
    ("run_ball", 0.72, True), ("sprint_ball", 0.60, True), ("defense", 1.2, True),
    ("defense_move", 0.5, True), ("jumpshot", 1.1, False), ("layup", 0.9, False), ("dunk", 1.0, False),
    ("alleyoop", 1.0, False), ("eurostep", 0.7, False), ("crossover", 0.35, False), ("spin", 0.5, False),
    ("stepback", 0.35, False), ("pass", 0.4, False), ("steal", 0.4, False), ("block", 0.9, False),
    ("rebound", 0.9, False), ("freethrow", 1.6, False), ("stumble", 0.8, False), ("celebrate", 2.0, True),
]


# =============================================================================================
# Math helpers
# =============================================================================================
def V(x, f, z):
    """Body-friendly coordinates: x = player's left, f = player's forward, z = up -> Blender."""
    return Vector((float(x), -float(f), float(z)))


def tov(p):
    return p.copy() if isinstance(p, Vector) else V(*p)


def vv(a):
    return Vector((float(a[0]), float(a[1]), float(a[2])))


def qa(axis, deg):
    return Quaternion(Vector(axis), deg * D2R)


def E(p=0.0, r=0.0, y=0.0):
    """pitch (+ = bend forward), lean (+ = toward player's left), yaw (+ = turn left), rest-world axes."""
    return qa((0, 0, 1), y) @ qa((1, 0, 0), p) @ qa((0, 1, 0), r)


def perp(v, axis):
    return v - axis * v.dot(axis)


def smoothstep(a, b, x):
    u = min(max((x - a) / (b - a), 0.0), 1.0)
    return u * u * (3 - 2 * u)


def frame3(a, b):
    a = a.normalized()
    b = perp(b, a)
    if b.length < 1e-9:
        b = perp(Vector((0, 0, 1)) if abs(a.z) < 0.9 else Vector((1, 0, 0)), a)
    b.normalize()
    return Matrix((a, b, a.cross(b))).transposed()


def align(a0, b0, a1, b1):
    """Rotation taking the orthonormal frame (a0, b0) onto (a1, b1)."""
    return (frame3(a1, b1) @ frame3(a0, b0).transposed()).to_quaternion()


def qslerp(a, b, u):
    if a.dot(b) < 0:
        b = -b
    return a.slerp(b, u)


def twist_angle(q, axis):
    v = Vector((q.x, q.y, q.z))
    w = q.w
    p = v.dot(axis)
    ang = 2.0 * math.atan2(p, w)
    if ang > math.pi:
        ang -= 2 * math.pi
    if ang < -math.pi:
        ang += 2 * math.pi
    return ang / D2R


def herm(p0, v0, p1, v1, t0, t1, t):
    h = t1 - t0
    s = (t - t0) / h
    s2, s3 = s * s, s * s * s
    return p0 * (2 * s3 - 3 * s2 + 1) + v0 * (h * (s3 - 2 * s2 + s)) + p1 * (-2 * s3 + 3 * s2) + v1 * (h * (s3 - s2))


def bump(x, a, b):
    """0 outside [a, b], smooth 0->1->0 inside."""
    if x <= a or x >= b:
        return 0.0
    u = (x - a) / (b - a)
    return math.sin(math.pi * u) ** 2


def spine(p=0.0, r=0.0, y=0.0):
    return ((p * 0.36, r * 0.34, y * 0.30), (p * 0.34, r * 0.34, y * 0.35), (p * 0.30, r * 0.32, y * 0.35))


# =============================================================================================
# Keyframe tracks: monotone cubic Hermite (default), Catmull-Rom, optional loop, end velocities
# =============================================================================================
class Track:
    def __init__(self, keys, loop=None, mode="mono", v0=None, v1=None):
        keys = sorted(keys, key=lambda k: k[0])
        first = keys[0][1]
        self.vec = not isinstance(first, (int, float))
        T = [float(k[0]) for k in keys]
        P = [np.atleast_1d(np.asarray(tuple(k[1]) if self.vec else k[1], float)).copy() for k in keys]
        self.loop = loop
        self.t0 = T[0]
        n = len(T)
        if loop and n >= 2:
            T = [T[-2] - loop, T[-1] - loop] + T + [T[0] + loop, T[1] + loop]
            P = [P[-2], P[-1]] + P + [P[0], P[1]]
        elif loop:
            self.loop = None
        m = len(T)
        M = [np.zeros_like(P[0]) for _ in range(m)]
        for i in range(1, m - 1):
            h0, h1 = T[i] - T[i - 1], T[i + 1] - T[i]
            if mode == "cr":
                M[i] = (P[i + 1] - P[i - 1]) / (T[i + 1] - T[i - 1])
            else:
                w1, w2 = 2 * h1 + h0, h1 + 2 * h0
                # a loop key at t = loop coincides with the wrapped t = 0 key (h = 0): its slope is
                # NaN and the where() below falls back to a flat tangent, as for an extremum
                with np.errstate(divide="ignore", invalid="ignore"):
                    d0 = (P[i] - P[i - 1]) / h0
                    d1 = (P[i + 1] - P[i]) / h1
                    hm = (w1 + w2) / (w1 / d0 + w2 / d1)
                M[i] = np.where(d0 * d1 > 0, hm, 0.0)
        if not self.loop:
            if v0 is not None:
                M[0] = np.atleast_1d(np.asarray(tuple(v0) if self.vec else v0, float))
            if v1 is not None:
                M[-1] = np.atleast_1d(np.asarray(tuple(v1) if self.vec else v1, float))
        self.T = np.asarray(T)
        self.P = P
        self.M = M

    def __call__(self, t):
        T = self.T
        if self.loop:
            t = self.t0 + ((t - self.t0) % self.loop)
        if t <= T[0]:
            r = self.P[0]
        elif t >= T[-1]:
            r = self.P[-1]
        else:
            i = int(np.searchsorted(T, t, side="right")) - 1
            h = T[i + 1] - T[i]
            s = (t - T[i]) / h
            s2, s3 = s * s, s * s * s
            r = (self.P[i] * (2 * s3 - 3 * s2 + 1) + self.M[i] * (h * (s3 - 2 * s2 + s))
                 + self.P[i + 1] * (-2 * s3 + 3 * s2) + self.M[i + 1] * (h * (s3 - s2)))
        return r.copy() if self.vec else float(r[0])


def KV(keys, **kw):
    """Track of body-coordinate points/directions (x, f, z) -> evaluates to Blender coordinates."""
    return Track([(t, tuple(tov(p))) for t, p in keys], **kw)


def KS(keys, **kw):
    return Track(keys, **kw)


def KT(keys, **kw):
    return Track([(t, tuple(v)) for t, v in keys], **kw)


def ev(track, t):
    return vv(track(t))


# =============================================================================================
# Solver: pose description -> per-bone world rotation deltas and heads -> local pose basis
# =============================================================================================
FOOT = {}
REST = {}      # bone head rest positions (armature space), filled by Solver


class Solver:
    def __init__(self, arm):
        bones = arm.data.bones
        self.names = [b.name for b in bones]
        self.par = {b.name: (b.parent.name if b.parent else None) for b in bones}
        self.M0 = {b.name: b.matrix_local.copy() for b in bones}
        self.M0i = {n: m.inverted() for n, m in self.M0.items()}
        self.R0 = {n: m.to_quaternion() for n, m in self.M0.items()}
        self.H0 = {b.name: b.head_local.copy() for b in bones}
        REST.update(self.H0)
        self.T0 = {b.name: b.tail_local.copy() for b in bones}
        self.L = {b.name: (b.tail_local - b.head_local).length for b in bones}
        self.Y0 = {n: (self.T0[n] - self.H0[n]).normalized() for n in self.names}
        self.X0 = {n: self.M0[n].col[0].xyz.normalized() for n in self.names}
        kids = {}
        for n, p in self.par.items():
            kids.setdefault(p, []).append(n)
        order, todo = [], ["root"]
        while todo:
            n = todo.pop(0)
            order.append(n)
            todo += kids.get(n, [])
        self.order = order
        self.chain, self.palm0, self.fax, self.tax, self.tab, self.flex_ax = {}, {}, {}, {}, {}, {}
        for s, sx in SX.items():
            self.chain["arm" + s] = self._chain_rest("upperarm_" + s, "lowerarm_" + s, "hand_" + s)
            self.chain["leg" + s] = self._chain_rest("thigh_" + s, "calf_" + s, "foot_" + s)
            hd = "hand_" + s
            palm = self.X0[hd] * sx
            self.palm0[s] = palm
            self.fax[s] = self.Y0["fingers_" + s].cross(palm).normalized()
            ty = self.Y0["thumb_" + s]
            self.tax[s] = ty.cross(palm).normalized()
            ab = palm.copy()
            if palm.cross(ty).dot(self.Y0[hd]) > 0:
                ab = -ab
            self.tab[s] = ab
            self.flex_ax[s] = self.Y0[hd].cross(palm).normalized()
            A0 = self.H0["foot_" + s].copy()
            FOOT[s] = dict(A0=A0, B0=Vector((sx * 0.131, -0.122, 0.0)), He0=Vector((sx * 0.121, 0.105, 0.0)),
                           G0=Vector((A0.x, A0.y, 0.0)), J0=self.H0["toe_" + s].copy(),
                           T0=Vector((sx * 0.137, -0.226, 0.003)))
        # sole probe points (rest, armature space) for floor checks: heel, ball (foot) / toe tip (toe)
        self.sole = {s: [("foot_" + s, Vector((sx * 0.121, 0.112, 0.0))), ("foot_" + s, Vector((sx * 0.131, -0.122, 0.0))),
                         ("toe_" + s, Vector((sx * 0.137, -0.226, 0.003)))] for s, sx in SX.items()}

    def _chain_rest(self, a, b, c):
        S, J, W = self.H0[a], self.H0[b], self.H0[c]
        dn = (W - S).normalized()
        pp = perp(J - S, dn).normalized()
        return dict(a=a, b=b, c=c, L1=self.L[a], L2=self.L[b], n0=dn.cross(pp))

    def _ik(self, ch, root, target, pole, Q):
        L1, L2 = ch["L1"], ch["L2"]
        d = target - root
        dist = max(d.length, 1e-6)
        dn = d / dist
        Lmax = L1 + L2
        lim = 0.982 * Lmax
        k = 0.9995 * Lmax - lim
        if dist > lim:
            dc = lim + k * (1.0 - math.exp(-(dist - lim) / k))
        else:
            dc = max(dist, abs(L1 - L2) + 0.03)
        a = (L1 * L1 + dc * dc - L2 * L2) / (2 * dc)
        h = math.sqrt(max(L1 * L1 - a * a, 0.0))
        pp = perp(pole, dn)
        if pp.length < 1e-6:
            pp = perp(Vector((0, -1, 0)), dn)
        pp.normalize()
        J = root + dn * a + pp * h
        Te = root + dn * dc
        n = dn.cross(pp)
        Q[ch["a"]] = align(self.Y0[ch["a"]], ch["n0"], (J - root).normalized(), n)
        Q[ch["b"]] = align(self.Y0[ch["b"]], ch["n0"], (Te - J).normalized(), n)
        return dist - dc

    def fit_drop(self, P, frac=0.972, k=0.004):
        """Pelvis drop (m) that brings both ankle goals within frac x leg length, so a planted foot
        is never dragged by a straight-leg clamp. Soft max (log-sum-exp) over the legs and zero, so
        the drop is smooth in time."""
        H0 = self.H0
        qp = E(*P["pelr"])
        hp = H0["pelvis"] + P["pel"]
        terms = []
        for s in SX:
            Lg = P["leg"][s]
            if not Lg:
                continue
            hip = hp + qp @ (H0["thigh_" + s] - H0["pelvis"])
            Lm = frac * (self.L["thigh_" + s] + self.L["calf_" + s])
            d = Lg["A"] - hip
            r2 = d.x * d.x + d.y * d.y
            terms.append(-d.z - math.sqrt(max(Lm * Lm - r2, 1e-6)))
        m = max([0.0] + terms)
        return m + k * math.log(math.exp(-m / k) + sum(math.exp((f - m) / k) for f in terms))

    def solve(self, P):
        Q, H = {}, {}
        H0, par = self.H0, self.par
        if P.get("fit"):
            P = dict(P)
            P["pel"] = P["pel"] - Vector((0.0, 0.0, self.fit_drop(P)))

        def head(n):
            p = par[n]
            H[n] = H[p] + Q[p] @ (H0[n] - H0[p])

        Q["root"] = Quaternion()
        H["root"] = H0["root"].copy()
        Q["pelvis"] = E(*P["pelr"])
        H["pelvis"] = H0["pelvis"] + P["pel"]
        for i, n in enumerate(("spine_01", "spine_02", "spine_03")):
            head(n)
            Q[n] = Q[par[n]] @ E(*P["sp"][i])
        head("neck")
        cur = Q["spine_03"] @ E(*P["neck"])
        tgt = E(*P["look"])
        if P["hs"] < 1.0:
            tgt = qslerp(cur, tgt, P["hs"])
        rel = cur.inverted() @ tgt
        Q["neck"] = cur @ qslerp(Quaternion(), rel, 0.45)
        head("head")
        Q["head"] = tgt
        diag = {"over": 0.0, "wrist": 0.0, "wtwist": 0.0, "limb": {}}
        q3, o3, o30 = Q["spine_03"], H["spine_03"], H0["spine_03"]
        for s, sx in SX.items():
            A = P["arm"][s] or arm_hang(s)
            c = "clavicle_" + s
            head(c)
            if A.get("space", "world") == "chest":
                w = o3 + q3 @ (A["w"] - o30)
                rv = lambda v: q3 @ v  # noqa: E731
            else:
                w = A["w"]
                rv = lambda v: v  # noqa: E731
            pole = rv(A["pole"])
            S_nc = H[c] + q3 @ (H0["upperarm_" + s] - H0[c])
            up = q3 @ Vector((0, 0, 1))
            fw = q3 @ Vector((0, -1, 0))
            rl = w - S_nc
            ce, cp = P["clav"][s]
            elev = 20.0 * smoothstep(-0.05, 0.55, rl.dot(up)) + ce
            prot = 9.0 * smoothstep(0.12, 0.5, rl.dot(fw)) - 6.0 * smoothstep(0.0, 0.3, -rl.dot(fw)) + cp
            # reaching: the shoulder girdle follows the hand (extra lift / protraction when the
            # straight-arm distance is nearly used up)
            ch = self.chain["arm" + s]
            exc = max(0.0, rl.length - 0.93 * (ch["L1"] + ch["L2"]))
            if exc > 0.0:
                rn = rl.normalized()
                elev += min(26.0, 260.0 * exc) * max(0.0, rn.dot(up))
                prot += min(20.0, 200.0 * exc) * max(0.0, rn.dot(fw))
            Q[c] = q3 @ qa((0, 1, 0), -sx * elev) @ qa((0, 0, 1), -sx * prot)
            ua, la, hd = "upperarm_" + s, "lowerarm_" + s, "hand_" + s
            head(ua)
            o_arm = self._ik(ch, H[ua], w, pole, Q)
            diag["over"] = max(diag["over"], o_arm)
            head(la)
            head(hd)
            if "d" in A:
                Qh = align(self.Y0[hd], self.palm0[s], rv(A["d"]), rv(A["n"]))
            else:
                fl, dv, tw = A.get("wr", (0.0, 0.0, 0.0))
                Qh = Q[la] @ qa(self.flex_ax[s], fl) @ qa(self.palm0[s], dv) @ qa(self.Y0[la], tw * sx)
            relq = Q[la].inverted() @ Qh
            tw = twist_angle(relq, self.Y0[la])
            share = A.get("ts", 0.5)
            Q[la] = Q[la] @ qa(self.Y0[la], tw * share)
            Q[hd] = Qh
            rem = Q[la].inverted() @ Qh
            wtw = twist_angle(rem, self.Y0[la])
            diag["wtwist"] = max(diag["wtwist"], abs(wtw))
            bend = (Q[hd] @ self.Y0[hd]).angle(Q[la] @ self.Y0[la]) / D2R - self.Y0[hd].angle(self.Y0[la]) / D2R
            # signed wrist flexion (+ = toward the palm) for the debug printout
            fl_s = (Q[hd] @ self.Y0[hd]).dot(Q[la] @ self.palm0[s])
            diag["wrist"] = max(diag["wrist"], bend)
            elbow = 180.0 - (H[la] - H[ua]).angle(H[hd] - H[la]) / D2R
            diag["limb"]["arm" + s] = dict(over=o_arm, bend=bend, flexdir=fl_s, twist=wtw, total_twist=tw, elbow=180 - elbow,
                                           shoulder=tuple(round(c, 3) for c in H[ua]), clav=(round(elev, 1), round(prot, 1)))
            fn, tn = "fingers_" + s, "thumb_" + s
            head(fn)
            Q[fn] = Qh @ qa(self.fax[s], A.get("fc", 20.0))
            head(tn)
            Q[tn] = Qh @ qa(self.tab[s], A.get("ta", 0.0)) @ qa(self.tax[s], A.get("tc", 10.0))
            Lg = P["leg"][s] or foot_plant(s, sx * 0.121, -0.03, 0.0, 0.0)
            th = "thigh_" + s
            head(th)
            o_leg = self._ik(self.chain["leg" + s], H[th], Lg["A"], Lg["pole"], Q)
            diag["over"] = max(diag["over"], o_leg)
            diag["limb"]["leg" + s] = dict(over=o_leg)
            head("calf_" + s)
            head("foot_" + s)
            Q["foot_" + s] = Lg["Q"]
            head("toe_" + s)
            Q["toe_" + s] = Lg["Q"] @ qa((1, 0, 0), Lg["toe"])
        Q["ball"] = Quaternion()
        H["ball"] = P["ball"].copy() if P["ball"] is not None else H0["ball"].copy()
        return Q, H, diag

    def world(self, Q, H):
        return {n: Matrix.Translation(H[n]) @ (Q[n] @ self.R0[n]).to_matrix().to_4x4() for n in self.names}

    def basis(self, Mw):
        out = {}
        for n in self.names:
            p = self.par[n]
            if p is None:
                B = self.M0i[n] @ Mw[n]
            else:
                B = (self.M0i[n] @ self.M0[p]) @ Mw[p].inverted() @ Mw[n]
            loc, rot, _ = B.decompose()
            out[n] = (loc, rot)
        return out

    def palm_centre(self, Mw, s):
        hd = "hand_" + s
        p = self.H0[hd] + self.Y0[hd] * PALM_FWD + self.palm0[s] * HAND_OFF
        return Mw[hd] @ (self.M0i[hd] @ p)

    def mirror_err(self, Mb, Mm):
        """Max angle (deg) between each bone of pose Mb and the reflection of the opposite-side bone
        of pose Mm (Mm = the mirrored pose). 0 for a perfect mirror; root/ball are not mirrored."""
        if not hasattr(self, "_mD"):
            Mr = Matrix.Diagonal((-1.0, 1.0, 1.0))
            self._Mr = Mr
            self._mD = {}
            for n in self.names:
                sw = n[:-2] + {"_l": "_r", "_r": "_l"}[n[-2:]] if n.endswith(("_l", "_r")) else n
                self._mD[n] = (sw, (Mr @ self.M0[sw].to_3x3() @ Mr).transposed() @ self.M0[n].to_3x3())
        Mr, worst = self._Mr, 0.0
        for n, (sw, D) in self._mD.items():
            if n in ("root", "ball"):
                continue
            Rb = Mb[n].to_3x3()
            Re = Mr @ Mm[sw].to_3x3() @ Mr @ D
            R = [[float(v) for v in row] for row in Rb.transposed() @ Re]
            # atan2(|skew|, cos) instead of acos(cos): acos is ill-conditioned near 0 deg and turns
            # float32 round-off into ~0.5 deg of phantom error.
            sk = math.sqrt((R[2][1] - R[1][2]) ** 2 + (R[0][2] - R[2][0]) ** 2 + (R[1][0] - R[0][1]) ** 2) / 2.0
            c = (R[0][0] + R[1][1] + R[2][2] - 1.0) / 2.0
            worst = max(worst, math.atan2(sk, c) / D2R)
        return worst

    def sole_min(self, Mw):
        z = 9.0
        for s in SX:
            for bn, p in self.sole[s]:
                z = min(z, (Mw[bn] @ (self.M0i[bn] @ p)).z)
        return z


# =============================================================================================
# Pose building blocks
# =============================================================================================
def pose(**kw):
    P = dict(pel=Vector((0, 0, 0)), pelr=(0.0, 0.0, 0.0), sp=((0, 0, 0),) * 3, look=(0.0, 0.0, 0.0), hs=1.0,
             neck=(0.0, 0.0, 0.0), clav={"l": (0.0, 0.0), "r": (0.0, 0.0)}, arm={"l": None, "r": None},
             leg={"l": None, "r": None}, ball=None)
    P.update(kw)
    return P


def toe_floor(side, A, Q, toe, ang_floor=None):
    """Toe angle (deg) that keeps the toe tip on or above the floor for a foot at ankle A with world
    rotation Q; ang_floor forces the tip onto the floor (flat-toe push-off) instead of only clamping."""
    g = FOOT[side]
    J = A + Q @ (g["J0"] - g["A0"])
    d = g["T0"] - g["J0"]
    zmin = g["T0"].z

    def tip(a):
        return J.z + (Q @ (qa((1, 0, 0), a) @ d)).z
    if ang_floor is None and tip(toe) >= zmin:
        return toe
    a = toe
    for _ in range(8):
        e = tip(a) - zmin
        de = (tip(a + 0.5) - tip(a - 0.5))
        if abs(de) < 1e-9:
            break
        a -= e / de
        a = max(-80.0, min(60.0, a))
    if ang_floor is None:
        return a if tip(a) >= zmin - 1e-4 else toe
    return a


def foot_plant(side, x, f, yaw=0.0, pitch=0.0, lift=0.0, toeflat=1.0, toe=0.0, kout=6.0):
    """Foot on (or lifted straight up from) the floor. (x, f) = ground point under the ankle at a
    flat foot; pitch > 0 lifts the heel about the ball of the foot, pitch < 0 lifts the toes about
    the heel; yaw turns the foot about the ankle's ground point. toeflat blends the toe between
    relaxed (0) and pressed flat on the floor (1); the tip never goes below the floor."""
    g = FOOT[side]
    sx = SX[side]
    qy = qa((0, 0, 1), yaw)
    qp = qa((1, 0, 0), pitch)
    piv = g["B0"] if pitch >= 0 else g["He0"]
    A = qy @ (qp @ (g["A0"] - piv) + piv - g["G0"]) + V(x, f, lift)
    Qf = qy @ qp
    tz = toe
    if pitch > 0.0 and toeflat > 0.0:
        A0f = qy @ (qp @ (g["A0"] - piv) + piv - g["G0"]) + V(x, f, 0.0)
        flat = toe_floor(side, A0f, Qf, -pitch, ang_floor=True)
        tz = toeflat * flat + toe
    tz = toe_floor(side, A, Qf, tz)
    return dict(A=A, Q=Qf, toe=tz, pole=qa((0, 0, 1), yaw + sx * kout) @ Vector((0, -1, 0)))


def foot_free(side, A, yaw, pitch, toe=0.0, kout=6.0):
    sx = SX[side]
    Qf = qa((0, 0, 1), yaw) @ qa((1, 0, 0), pitch)
    return dict(A=A.copy(), Q=Qf, toe=toe_floor(side, A, Qf, toe),
                pole=qa((0, 0, 1), yaw + sx * kout) @ Vector((0, -1, 0)))


def foot_track(side, keys, kout=6.0, loop=None):
    """keys: (t, (x, f, lift, yaw, pitch, toeflat)) -> function t -> leg goal."""
    tr = KT(keys, loop=loop)

    def fn(t):
        x, f, lift, yaw, pitch, tf = tr(t)
        return foot_plant(side, x, f, yaw, pitch, lift, tf, 0.0, kout)
    return fn


def arm_hang(s, df=0.0, dz=0.0, fc=28.0):
    sx = SX[s]
    return dict(w=V(sx * 0.285, 0.05 + df, 0.985 + dz), pole=V(sx * 0.45, -1.0, -0.2), wr=(6.0, 0.0, 0.0),
                fc=fc, tc=14.0, ta=0.0, space="chest")


def grip(C, nc, hint, side, pole, gap=0.0, fc=10.0, tc=8.0, ta=22.0):
    """Hand with its palm on a ball centred at C, contact direction nc (centre -> palm),
    fingers pointing along hint (projected onto the ball's tangent plane)."""
    nc = tov(nc).normalized() if not isinstance(nc, Vector) else nc.normalized()
    hint = tov(hint) if not isinstance(hint, Vector) else hint
    d = perp(hint, nc)
    if d.length < 1e-6:
        d = perp(Vector((0, 0, 1)), nc)
    d.normalize()
    pc = C + nc * (BALL_R + HAND_OFF + gap)
    return dict(w=pc - d * PALM_FWD, pole=tov(pole) if not isinstance(pole, Vector) else pole, d=d, n=-nc,
                fc=fc, tc=tc, ta=ta, space="world")


class ArmPath:
    """Hand goal over time: grip intervals (hand on the ball, from gripfn) and keyed stretches in
    between. A key may be the string 'G' (= grip state at that time) or a dict with w/d/n/pole
    (tuples in body coords or Vectors) and fc/tc/ta."""

    def __init__(self, side, keys, gripfn=None, grip_iv=(), loop=None, space="world"):
        self.side, self.gripfn, self.iv, self.space = side, gripfn, list(grip_iv), space
        res = []
        for t, k in keys:
            if isinstance(k, str):
                g = gripfn(t)
                k = dict(w=g["w"], d=g["d"], n=g["n"], pole=g["pole"], fc=g["fc"], tc=g["tc"], ta=g["ta"])
            res.append((t, k))
        self.Tw = KV([(t, k["w"]) for t, k in res], loop=loop)
        self.Td = KV([(t, k["d"]) for t, k in res], loop=loop)
        self.Tn = KV([(t, k["n"]) for t, k in res], loop=loop)
        self.Tp = KV([(t, k["pole"]) for t, k in res], loop=loop)
        self.Tf = KT([(t, (k.get("fc", 20.0), k.get("tc", 10.0), k.get("ta", 0.0))) for t, k in res], loop=loop)

    def __call__(self, t):
        for a, b in self.iv:
            if a <= t <= b:
                return self.gripfn(t)
        fc, tc, ta = self.Tf(t)
        return dict(w=ev(self.Tw, t), d=ev(self.Td, t), n=ev(self.Tn, t), pole=ev(self.Tp, t), fc=fc, tc=tc, ta=ta,
                    space=self.space)


def hk(w, d, n, pole, fc=20.0, tc=10.0, ta=0.0):
    return dict(w=tov(w), d=tov(d), n=tov(n), pole=tov(pole), fc=fc, tc=tc, ta=ta)


def gripv(C, nc, hint, side, pole, gap=0.0, fc=10.0, tc=8.0, ta=22.0):
    g = grip(tov(C), tov(nc), tov(hint), side, tov(pole), gap, fc, tc, ta)
    return dict(w=g["w"], d=g["d"], n=g["n"], pole=g["pole"], fc=fc, tc=tc, ta=ta)


class TwoHands:
    """Both hands gripping a ball that follows track C, contact/hint/pole tracks per hand."""

    def __init__(self, C, nc, hint, pole, fc=(10.0, 10.0), gap=None):
        self.C, self.nc, self.hint, self.pole, self.fc, self.gap = C, nc, hint, pole, fc, gap

    def grip(self, s, t, C=None):
        i = 0 if s == "l" else 1
        C = ev(self.C, t) if C is None else C
        gap = self.gap[s](t) if self.gap else 0.0
        return grip(C, ev(self.nc[s], t), ev(self.hint[s], t), s, ev(self.pole[s], t), gap=gap, fc=self.fc[i])


class Dribble:
    """Bouncing ball: in hand at the top at t0 + k*Tb, on the floor half way between. The hand rides
    the ball inside a contact window of +-w around the top and floats on a Hermite arc otherwise."""

    def __init__(self, Tb, top, floor, w, side="r", pole=None, k=0.45, t0=0.0, tilt=0.20,
                 b_keys=None, fc=14.0, hint=None):
        self.Tb, self.top, self.floor, self.w, self.side, self.k, self.t0 = Tb, top, floor, w, side, k, t0
        self.pole = pole if pole is not None else V(SX[side] * 0.75, -0.45, -0.35)
        self.tilt, self.fc = tilt, fc
        self.hint = hint if hint is not None else V(SX[side] * 0.12, 1.0, 0.0)
        bk = b_keys or [(0.0, -8.0), (w, 22.0), (w + 0.35 * (Tb - 2 * w), 2.0), (Tb - w, -18.0)]
        self.b = KS(bk, loop=Tb)

    def tau(self, t):
        return ((t - self.t0 + self.Tb / 2) % self.Tb) - self.Tb / 2

    def ball(self, t):
        s = abs(self.tau(t)) / (self.Tb / 2)
        return self.top.lerp(self.floor, s * s)

    def bvel(self, t, e=1e-4):
        return (self.ball(t + e) - self.ball(t - e)) / (2 * e)

    def held(self, t):
        return abs(self.tau(t)) <= self.w + 1e-9

    def hand_c(self, t):
        tau, w, Tb = self.tau(t), self.w, self.Tb
        if abs(tau) <= w:
            return self.ball(t)
        ta = t - (tau - w) if tau > w else t - (tau + Tb - w)
        tb = ta + (Tb - 2 * w)
        p0, p1 = self.ball(ta), self.ball(tb)
        v0 = self.bvel(ta - 2e-3) * self.k
        v1 = self.bvel(tb + 2e-3) * self.k
        return herm(p0, v0, p1, v1, ta, tb, t)

    def arm(self, t):
        b = self.b(self.tau(t) % self.Tb) * D2R
        sx = SX[self.side]
        nc = Vector((0, 0, 1)) * math.cos(b) + Vector((0, -1, 0)) * math.sin(b) + Vector((sx * self.tilt, 0, 0))
        return grip(self.hand_c(t), nc, self.hint, self.side, self.pole, fc=self.fc, tc=10.0, ta=28.0)


# =============================================================================================
# Locomotion
# =============================================================================================
class Gait:
    """In-place gait: stance feet slide back at exactly v (they are fixed on the moving floor),
    swing feet follow a Hermite path that leaves and arrives with the stance velocity."""

    def __init__(self, T, v, duty, reach, x, yaw, st_keys, sw_keys, kout=4.0, td_l=None, st_v1=None):
        self.T, self.v, self.duty, self.reach, self.x, self.yaw, self.kout = T, v, duty, reach, x, yaw, kout
        tl = 0.25 * T if td_l is None else td_l
        self.td = {"l": tl, "r": (tl + T / 2) % T}
        self.stp = Track(st_keys, v1=st_v1)
        self.sw = {}
        sw = T - duty
        for s, sx in SX.items():
            to, tdn = self._stance(s, duty), self._stance(s, 0.0)
            e = 1e-4
            vto = (self._stance(s, duty)["A"] - self._stance(s, duty - e)["A"]) / e
            vtd = (self._stance(s, e)["A"] - self._stance(s, 0.0)["A"]) / e
            keys = [(0.0, to["A"])] + [(k[0], V(sx * (x - k[4]), k[1], k[2])) for k in sw_keys] + [(1.0, tdn["A"])]
            A_tr = Track([(k, tuple(p)) for k, p in keys], mode="cr", v0=tuple(vto * sw), v1=tuple(vtd * sw))
            p_to, p_td = self.stp(1.0), self.stp(0.0)
            P_tr = Track([(0.0, p_to)] + [(k[0], k[3]) for k in sw_keys] + [(1.0, p_td)], mode="cr")
            toe_tr = Track([(0.0, to["toe"]), (0.3, -4.0), (0.8, 0.0), (1.0, tdn["toe"])])
            self.sw[s] = (A_tr, P_tr, toe_tr)

    def _stance(self, s, u):
        sx = SX[s]
        return foot_plant(s, sx * self.x, self.reach - self.v * u, sx * self.yaw, self.stp(u / self.duty), kout=self.kout)

    def stance_u(self, s, t):
        u = (t - self.td[s]) % self.T
        return u if u <= self.duty else None

    def foot(self, s, t):
        u = (t - self.td[s]) % self.T
        if u <= self.duty:
            return self._stance(s, u)
        A_tr, P_tr, toe_tr = self.sw[s]
        q = (u - self.duty) / (self.T - self.duty)
        return foot_free(s, vv(A_tr(q)), SX[s] * self.yaw, P_tr(q), toe_tr(q), kout=self.kout)

    def pelvis(self, t, base_z, amp, f_off, yaw_amp, lean_amp, x_amp):
        T = self.T
        ml = self.td["l"] + self.duty / 2
        c2 = math.cos(4 * math.pi * (t - ml) / T)
        z = base_z - amp * c2
        yaw = -yaw_amp * math.cos(2 * math.pi * (t - self.td["l"]) / T)
        lean = -lean_amp * math.cos(2 * math.pi * (t - ml) / T)
        x = x_amp * math.cos(2 * math.pi * (t - ml) / T)
        return V(x, f_off, z), yaw, lean


def swing_arm(s, t, T, ph, fwd, back, pole, fc, tc, wr=(8.0, 0.0, 0.0), bulge=0.03):
    a = 2 * math.pi * (t / T - ph)
    u = 0.5 + 0.5 * math.cos(a)
    w = tov(back).lerp(tov(fwd), u) + Vector((0, 0, 1)) * bulge * math.sin(a)
    return dict(w=w, pole=tov(pole), wr=wr, fc=fc, tc=tc, ta=0.0, space="chest")


RUN_ST = [(0.0, -4.0), (0.15, 0.0), (0.55, 0.0), (0.85, 24.0), (1.0, 55.0)]
RUN_SW = [(0.25, -0.40, 0.42, 70.0, 0.01), (0.5, -0.05, 0.48, 45.0, 0.015), (0.76, 0.30, 0.28, 8.0, 0.005)]
SPR_ST = [(0.0, 10.0), (0.4, 3.0), (0.7, 14.0), (1.0, 60.0)]
SPR_SW = [(0.22, -0.32, 0.62, 75.0, 0.01), (0.5, 0.10, 0.62, 40.0, 0.02), (0.78, 0.36, 0.34, 15.0, 0.005)]


# v3 (R19): sprint re-authored at 5.6 m/s -> shorter stance travel, swing path pulled back so the
# foot does not paw back more than ~0.12 m before touchdown.
SPR_SW_V3 = [(0.22, -0.30, 0.56, 75.0, 0.01), (0.5, 0.04, 0.58, 40.0, 0.02), (0.78, 0.25, 0.32, 15.0, 0.005)]


def gait_run(v=4.6, reach=0.28):
    return Gait(0.72, v, 0.18, reach, 0.10, 6.0, RUN_ST, RUN_SW, kout=3.0, st_v1=160.0)


def gait_sprint(v=7.1, reach=0.22, sw=None):
    return Gait(0.60, v, 0.11, reach, 0.09, 4.0, SPR_ST, sw or SPR_SW, kout=2.0, st_v1=170.0)


# =============================================================================================
# Clips
# =============================================================================================
class Clip:
    """fn(t) -> pose description. v3 extras: root (RootPath: the motion the floor makes under the
    in-place body = root motion), planted(side, t) (authored stance intervals, for the skate QA),
    meta (anims.json fields) and mirror (base clip + time shift, for the mirror round-trip QA)."""

    def __init__(self, fn, hold=None, floor=(), top=(), speed=None, gait=None, root=None, planted=None, meta=None):
        self.fn, self.hold, self.floor, self.top, self.speed, self.gait = fn, hold, floor, top, speed, gait
        self.root, self.planted, self.meta, self.mirror = root, planted, dict(meta or {}), None


def clip_idle():
    L = 2.0
    feet = {"l": foot_plant("l", 0.165, 0.035, 9.0, kout=5.0), "r": foot_plant("r", -0.165, -0.02, -10.0, kout=5.0)}

    def fn(t):
        ph = 2 * math.pi * t / L
        br = 0.5 - 0.5 * math.cos(2 * ph)
        P = pose()
        P["pel"] = V(0.014 * math.sin(ph), 0.0, -0.03 + 0.004 * math.sin(2 * ph + 0.3))
        P["pelr"] = (2.0, -1.8 * math.sin(ph), 2.5 * math.sin(ph + 0.6))
        P["sp"] = ((1.0, 0.9 * math.sin(ph), -0.8 * math.sin(ph + 0.6)),
                   (1.5 + 0.6 * br, 0.5 * math.sin(ph), -0.7 * math.sin(ph + 0.6)),
                   (-1.5 - 1.6 * br, 0.3 * math.sin(ph), -0.6 * math.sin(ph + 0.6)))
        P["clav"] = {"l": (1.5 * br, 0.0), "r": (1.5 * br, 0.0)}
        P["look"] = (-0.5 - 0.8 * br, 0.0, 5.0 * math.sin(ph + 1.2))
        P["leg"] = dict(feet)
        sw = 0.012 * math.sin(ph - 0.8)
        P["arm"] = {"l": arm_hang("l", sw, 0.004 * br), "r": arm_hang("r", -sw, 0.004 * br)}
        return P
    return Clip(fn)


def guard_arm(t, lift=0.0):
    return dict(w=V(0.23, 0.31, 1.22 + lift), pole=V(0.9, -0.1, -0.5), d=V(-0.25, 0.35, 1.0), n=V(-0.15, 1.0, -0.25),
                fc=16.0, tc=8.0, ta=10.0, space="chest")


def clip_idle_ball():
    dr = Dribble(0.5, V(-0.40, 0.30, 0.80), V(-0.44, 0.38, 0.12), w=0.07)
    feet = {"l": foot_plant("l", 0.25, 0.14, 12.0, 4.0, kout=8.0), "r": foot_plant("r", -0.25, -0.06, -20.0, 4.0, kout=8.0)}

    def fn(t):
        push = math.cos(4 * math.pi * (t - 0.06))
        P = pose()
        P["pel"] = V(-0.01, 0.02, -0.14 - 0.012 * push)
        P["pelr"] = (9.0, 0.0, -8.0)
        P["sp"] = spine(15.0 + 1.0 * push, -1.5 * push, 3.0)
        P["look"] = (2.0, 0.0, 2.0)
        P["leg"] = dict(feet)
        P["arm"] = {"r": dr.arm(t), "l": guard_arm(t, 0.01 * math.cos(4 * math.pi * t))}
        P["ball"] = dr.ball(t)
        return P
    return Clip(fn, hold=lambda t: "r" if dr.held(t) else "", floor=(0.25, 0.75), top=(0.0, 0.5))


def loco(gait, t, pz, amp, foff, yaw_a, lean_a, x_a, pitch, sp_pitch, extra_yaw=0.0):
    pel, yaw, lean = gait.pelvis(t, pz, amp, foff, yaw_a, lean_a, x_a)
    P = pose()
    P["pel"] = pel
    P["pelr"] = (pitch, lean, yaw + extra_yaw)
    P["sp"] = spine(sp_pitch, -lean * 0.9, -yaw * 1.6)
    P["leg"] = {"l": gait.foot("l", t), "r": gait.foot("r", t)}
    return P


def clip_run(g=None):
    g = g or gait_run()
    T = g.T
    phr = g.td["l"] / T - 0.03

    def fn(t):
        P = loco(g, t, -0.055, 0.022, 0.04, 6.0, 3.0, 0.012, 6.0, 5.0)
        P["look"] = (3.0, 0.0, 0.0)
        P["arm"] = {
            "r": swing_arm("r", t, T, phr, (-0.14, 0.30, 1.22), (-0.27, -0.24, 1.04), (-0.6, -0.8, -0.5), 55.0, 30.0),
            "l": swing_arm("l", t, T, phr + 0.5, (0.14, 0.30, 1.22), (0.27, -0.24, 1.04), (0.6, -0.8, -0.5), 55.0, 30.0)}
        return P
    return Clip(fn, speed=g.v, gait=g)


def clip_sprint(g=None):
    g = g or gait_sprint()
    T = g.T
    phr = g.td["l"] / T - 0.03

    def fn(t):
        P = loco(g, t, -0.07, 0.018, 0.07, 7.0, 3.0, 0.008, 9.0, 9.0)
        P["look"] = (2.0, 0.0, 0.0)
        P["arm"] = {
            "r": swing_arm("r", t, T, phr, (-0.12, 0.36, 1.42), (-0.26, -0.34, 1.08), (-0.55, -0.8, -0.45), 30.0, 20.0,
                           bulge=0.05),
            "l": swing_arm("l", t, T, phr + 0.5, (0.12, 0.36, 1.42), (0.26, -0.34, 1.08), (0.55, -0.8, -0.45), 30.0, 20.0,
                           bulge=0.05)}
        return P
    return Clip(fn, speed=g.v, gait=g)


def clip_run_ball():
    g = gait_run()
    T = g.T
    dr = Dribble(T / 2, V(-0.30, 0.42, 0.95), V(-0.33, 0.62, 0.12), w=0.06, k=0.28)
    phr = g.td["l"] / T - 0.03

    def fn(t):
        P = loco(g, t, -0.06, 0.02, 0.04, 5.0, 3.0, 0.01, 7.0, 6.0, extra_yaw=-3.0)
        P["look"] = (2.0, 0.0, 0.0)
        P["arm"] = {"r": dr.arm(t),
                    "l": swing_arm("l", t, T, phr + 0.5, (0.16, 0.26, 1.18), (0.27, -0.12, 1.06), (0.6, -0.7, -0.5),
                                   40.0, 20.0)}
        P["ball"] = dr.ball(t)
        return P
    return Clip(fn, hold=lambda t: "r" if dr.held(t) else "", floor=(0.18, 0.54), top=(0.0, 0.36), speed=4.6, gait=g)


def clip_sprint_ball():
    g = gait_sprint()
    T = g.T
    dr = Dribble(T / 2, V(-0.28, 0.50, 1.00), V(-0.31, 0.92, 0.12), w=0.05, k=0.28)
    phr = g.td["l"] / T - 0.03

    def fn(t):
        P = loco(g, t, -0.07, 0.018, 0.07, 6.0, 3.0, 0.008, 9.0, 8.0, extra_yaw=-2.0)
        P["look"] = (2.0, 0.0, 0.0)
        P["arm"] = {"r": dr.arm(t),
                    "l": swing_arm("l", t, T, phr + 0.5, (0.13, 0.34, 1.38), (0.26, -0.30, 1.08), (0.55, -0.8, -0.45),
                                   30.0, 20.0, bulge=0.05)}
        P["ball"] = dr.ball(t)
        return P
    return Clip(fn, hold=lambda t: "r" if dr.held(t) else "", floor=(0.15, 0.45), top=(0.0, 0.30), speed=7.1, gait=g)


def defense_feet(pitch=6.0):
    return {"l": foot_plant("l", 0.36, 0.10, 14.0, pitch, kout=16.0),
            "r": foot_plant("r", -0.36, -0.02, -14.0, pitch, kout=16.0)}


def clip_defense():
    L = 1.2
    feet = defense_feet()
    jab = KS([(0.0, 0.0), (0.52, 0.0), (0.62, 1.0), (0.74, 0.0)], loop=L)

    def fn(t):
        a = 2 * math.pi * t / L
        P = pose()
        P["pel"] = V(0.01 * math.sin(a), 0.0, -0.22 + 0.012 * math.cos(2 * a))
        P["pelr"] = (17.0, 0.0, 0.0)
        P["sp"] = spine(12.0 + 1.5 * math.cos(2 * a), 0.0, 2.0 * math.sin(a))
        P["look"] = (0.0, 0.0, 5.0 * math.sin(a + 0.5))
        P["leg"] = dict(feet)
        j = jab(t)
        P["arm"] = {
            "l": dict(w=V(0.38 + 0.02 * math.sin(3 * a), 0.36, 1.36 + 0.04 * math.sin(2 * a + 0.4)),
                      pole=V(0.8, -0.3, -0.6), d=V(0.1, 0.25, 1.0), n=V(-0.1, 1.0, -0.2),
                      fc=12.0 + 6 * math.sin(3 * a), tc=8.0, ta=15.0, space="world"),
            "r": dict(w=V(-0.62 + 0.25 * j, 0.32 + 0.22 * j, 0.86 + 0.04 * math.sin(2 * a + 2.0) - 0.08 * j),
                      pole=V(-0.4, -0.6, -1.0), d=V(-0.55 + 0.4 * j, 0.6, -0.05), n=V(0.0, 0.5, 0.85),
                      fc=14.0 + 6 * math.sin(3 * a + 1.0), tc=8.0, ta=20.0, space="world")}
        return P
    return Clip(fn)


def clip_defense_move():
    L = 0.5

    def fn(t):
        a = 2 * math.pi * t / L
        P = pose()
        P["pel"] = V(0.035 * math.sin(a), 0.0, -0.21 + 0.015 * math.cos(2 * a))
        P["pelr"] = (16.0, -3.0 * math.sin(a), 0.0)
        P["sp"] = spine(12.0, 3.5 * math.sin(a), 0.0)
        P["look"] = (0.0, 0.0, 0.0)
        bl, br = bump(t, 0.02, 0.24), bump(t, 0.27, 0.49)
        P["leg"] = {"l": foot_plant("l", 0.36 + 0.06 * bl, 0.08, 14.0, 6.0 + 14 * bl, 0.045 * bl, 1.0 - bl, kout=16.0),
                    "r": foot_plant("r", -0.36 - 0.06 * br, 0.0, -14.0, 6.0 + 14 * br, 0.045 * br, 1.0 - br, kout=16.0)}
        P["arm"] = {
            "l": dict(w=V(0.70, 0.22, 1.12 + 0.03 * math.sin(a)), pole=V(0.3, -0.6, -1.0), d=V(0.7, 0.4, 0.3),
                      n=V(0.0, 1.0, 0.1), fc=14.0, tc=8.0, ta=25.0, space="world"),
            "r": dict(w=V(-0.70, 0.22, 1.12 - 0.03 * math.sin(a)), pole=V(-0.3, -0.6, -1.0), d=V(-0.7, 0.4, 0.3),
                      n=V(0.0, 1.0, 0.1), fc=14.0, tc=8.0, ta=25.0, space="world")}
        return P
    return Clip(fn)


# ---------------------------------------------------------------------------------- shooting
def shot_tracks(times, C_keys, right_nc, right_hint, right_pole, left_nc, left_hint, left_pole):
    def mk(keys):
        return KV(list(zip(times, keys)))
    return TwoHands(KV(list(zip(times, C_keys))),
                    {"r": mk(right_nc), "l": mk(left_nc)}, {"r": mk(right_hint), "l": mk(left_hint)},
                    {"r": mk(right_pole), "l": mk(left_pole)}, fc=(12.0, 10.0))


def clip_jumpshot():
    rel = 0.55
    th = shot_tracks(
        [0.00, 0.15, 0.30, 0.40, 0.50, 0.55],
        [(-0.10, 0.28, 1.12), (-0.10, 0.30, 1.02), (-0.09, 0.26, 1.58), (-0.09, 0.22, 1.98), (-0.09, 0.22, 2.20),
         (-0.10, 0.33, 2.36)],
        [(-0.30, -0.60, 0.72), (-0.30, -0.60, 0.72), (-0.30, -0.90, -0.10), (-0.20, -0.50, -0.85),
         (-0.15, -0.42, -0.90), (-0.06, -0.85, -0.50)],
        [(0.0, 0.8, 0.6), (0.0, 0.8, 0.6), (0.05, 0.1, 1.0), (0.0, -0.9, 0.5), (0.0, -1.0, 0.35), (0.0, 0.3, 1.0)],
        [(-0.6, -0.5, -0.7), (-0.6, -0.5, -0.7), (-0.3, 0.3, -0.9), (0.0, 0.8, -0.6), (0.05, 1.0, -0.45),
         (0.05, 1.0, -0.2)],
        [(0.95, 0.15, -0.1), (0.95, 0.15, -0.1), (0.97, 0.05, 0.0), (0.98, -0.05, 0.05), (0.98, -0.12, 0.10),
         (0.98, -0.12, 0.10)],
        [(0.0, 0.6, 0.8), (0.0, 0.6, 0.8), (0.0, 0.2, 1.0), (0.0, 0.0, 1.0), (0.0, -0.1, 1.0), (0.0, -0.1, 1.0)],
        [(0.8, -0.2, -0.6), (0.8, -0.2, -0.6), (0.8, 0.1, -0.6), (0.8, 0.3, -0.5), (0.8, 0.3, -0.5), (0.8, 0.3, -0.5)])
    C_after = KV([(rel, ev(th.C, rel)), (0.60, ev(th.C, rel) + V(0.0, 0.18, 0.12))])
    g55 = th.grip("r", rel)
    R = ArmPath("r", [(rel, "G"),
                      (0.58, hk(g55["w"] + V(0.0, 0.05, 0.01), (0.0, 0.97, -0.25), (0.0, -0.25, -0.97), (0.05, 1.0, -0.2), 4.0, 8.0, 10.0)),
                      (0.80, hk(g55["w"] + V(0.0, 0.09, -0.08), (0.0, 0.98, -0.2), (0.0, -0.2, -0.98), (0.03, 0.9, -0.4), 14.0, 10.0, 8.0)),
                      (1.10, hk(V(-0.13, 0.55, 1.93), (0.0, 0.92, -0.38), (0.0, -0.38, -0.92), (0.0, 0.6, -0.8), 22.0, 12.0, 5.0))],
                gripfn=lambda t: th.grip("r", t), grip_iv=[(0.0, rel)])
    g55l = th.grip("l", rel)
    Lh = ArmPath("l", [(rel, "G"),
                       (0.62, hk(g55l["w"] + V(0.04, 0.0, 0.0), g55l["d"], g55l["n"] + V(0.3, 0.2, 0.0), (0.8, 0.3, -0.5), 2.0, 6.0, 30.0)),
                       (0.84, hk(g55l["w"] + V(0.06, 0.02, -0.05), g55l["d"], g55l["n"] + V(0.3, 0.3, 0.0), (0.8, 0.2, -0.5), 8.0, 6.0, 25.0)),
                       (1.10, hk(V(0.30, 0.42, 1.66), (0.1, 0.45, 0.9), (-0.9, 0.3, 0.0), (0.8, -0.1, -0.6), 18.0, 10.0, 12.0))],
                 gripfn=lambda t: th.grip("l", t), grip_iv=[(0.0, rel)])
    pel = KV([(0.0, (0, 0.0, -0.06)), (0.15, (0, 0.02, -0.17)), (0.30, (0, 0.0, -0.03)), (0.37, (0, 0.0, 0.05)),
              (0.50, (0, -0.01, 0.06)), (0.85, (0, 0.0, 0.05)), (0.97, (0, 0.01, -0.11)), (1.10, (0, 0.0, -0.07))])
    pelr = KT([(0.0, (6, 0, -4)), (0.15, (14, 0, -5)), (0.30, (5, 0, -5)), (0.50, (-1, 0, -6)), (0.60, (-2, 0, -6)),
               (0.97, (8, 0, -4)), (1.10, (6, 0, -4))])
    spn = KT([(0.0, (4, 0, 3)), (0.15, (8, 0, 3)), (0.30, (2, 0, 3)), (0.50, (-2, 0, 4)), (0.60, (-4, 0, 4)),
              (0.97, (6, 0, 3)), (1.10, (4, 0, 3))])
    look = KT([(0.0, (2, 0, 0)), (0.30, (-4, 0, 0)), (0.50, (-8, 0, 0)), (1.10, (-6, 0, 0))])
    heel = KS([(0.0, 0.0), (0.20, 2.0), (0.30, 18.0), (0.36, 40.0), (0.45, 42.0), (0.85, 35.0), (0.93, 12.0), (0.97, 0.0)])
    lift = KS([(0.0, 0.0), (0.34, 0.0), (0.42, 0.035), (0.85, 0.03), (0.95, 0.0)])
    tflat = KS([(0.0, 1.0), (0.34, 1.0), (0.42, 0.25), (0.88, 0.25), (0.95, 1.0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        h, lf, tf = heel(t), lift(t), tflat(t)
        P["leg"] = {"l": foot_plant("l", 0.16, 0.0, 8.0, h, lf, tf, kout=6.0),
                    "r": foot_plant("r", -0.15, 0.07, -6.0, h, lf, tf, kout=6.0)}
        if t <= rel:
            P["arm"] = {"r": R(t), "l": Lh(t)}
        else:
            # follow-through rides with the body as it comes down
            dp = ev(pel, t) - ev(pel, rel)
            P["arm"] = {s_: dict(h, w=h["w"] + dp) for s_, h in (("r", R(t)), ("l", Lh(t)))}
        P["ball"] = ev(th.C, t) if t <= rel else ev(C_after, t)
        return P
    return Clip(fn, hold=lambda t: "lr" if t <= rel else "")


def clip_freethrow():
    tr, z_r, tf = 0.12, 0.96, 0.30
    tau = tf - tr
    v_r = (z_r - BALL_R - 4.905 * tau * tau) / tau
    v_up = 0.85 * (v_r + 9.81 * tau)
    tc = 0.54
    C_r = V(-0.05, 0.31, z_r)
    C_f = V(-0.07, 0.40, BALL_R)
    C_c = V(-0.06, 0.31, 0.0)

    def bounce(t):
        if t <= tf:
            u = t - tr
            p = C_r.lerp(C_f, u / tau)
            p.z = z_r - v_r * u - 4.905 * u * u
            return p
        u = t - tf
        p = C_f.lerp(C_c, u / (tc - tf))
        p.z = BALL_R + v_up * u - 4.905 * u * u
        return p
    z_c = bounce(tc).z
    v_c = v_up - 9.81 * (tc - tf)
    pre = Track([(0.0, tuple(V(-0.04, 0.30, 1.06))), (tr, tuple(C_r))], v1=(0.0, 0.0, -v_r))
    post = Track([(tc, tuple(V(-0.06, 0.31, z_c))), (0.61, tuple(V(-0.07, 0.29, 1.08))), (0.72, tuple(V(-0.07, 0.30, 1.01))),
                  (0.90, tuple(V(-0.09, 0.22, 2.10))), (1.00, tuple(V(-0.10, 0.33, 2.30)))], v0=(0.0, 0.0, v_c * 0.5))
    rel = 1.0

    def C(t):
        if t <= tr:
            return vv(pre(t))
        if t < tc:
            return bounce(t)
        if t <= rel:
            return vv(post(t))
        return vv(post(rel)) + V(0.0, 0.9, 0.5) * min(t - rel, 0.05)
    times = [0.0, tc, 0.64, 0.74, 0.82, 0.90, 1.00]
    nc_r = KV(list(zip(times, [(-0.85, -0.35, -0.2), (-0.85, -0.35, -0.2), (-0.3, -0.6, 0.72), (-0.3, -0.6, 0.72),
                               (-0.3, -0.9, -0.1), (-0.15, -0.42, -0.90), (-0.06, -0.85, -0.50)])))
    hi_r = KV(list(zip(times, [(0.0, 0.9, -0.3), (0.0, 0.9, -0.3), (0.0, 0.8, 0.6), (0.0, 0.8, 0.6), (0.05, 0.1, 1.0),
                               (0.0, -1.0, 0.35), (0.0, 0.3, 1.0)])))
    po_r = KV(list(zip(times, [(-0.8, -0.2, -0.5), (-0.8, -0.2, -0.5), (-0.7, -0.4, -0.6), (-0.6, -0.5, -0.7),
                               (-0.1, 0.6, -0.7), (0.05, 1.0, -0.45), (0.05, 1.0, -0.2)])))
    nc_l = KV(list(zip(times, [(0.85, -0.35, -0.2), (0.85, -0.35, -0.2), (0.95, 0.1, -0.15), (0.95, 0.15, -0.1),
                               (0.98, -0.05, 0.05), (0.98, -0.12, 0.10), (0.98, -0.12, 0.10)])))
    hi_l = KV(list(zip(times, [(0.0, 0.9, -0.3), (0.0, 0.9, -0.3), (0.0, 0.7, 0.6), (0.0, 0.6, 0.8), (0.0, 0.0, 1.0),
                               (0.0, -0.1, 1.0), (0.0, -0.1, 1.0)])))
    po_l = KV(list(zip(times, [(0.8, -0.2, -0.5), (0.8, -0.2, -0.5), (0.8, -0.2, -0.6), (0.8, -0.2, -0.6),
                               (0.8, 0.3, -0.5), (0.8, 0.3, -0.5), (0.8, 0.3, -0.5)])))
    nc_r_pre, hi_pre = V(-0.45, -0.35, 0.82), V(0.1, 1.0, 0.0)

    def gr(s, t):
        if s == "r":
            if t <= tr + 1e-6:
                return grip(C(t), nc_r_pre, hi_pre, "r", V(-0.7, -0.4, -0.5), fc=14.0)
            return grip(C(t), ev(nc_r, t), ev(hi_r, t), "r", ev(po_r, t), fc=12.0)
        return grip(C(t), ev(nc_l, t), ev(hi_l, t), "l", ev(po_l, t), fc=10.0)
    g_r = gr("r", rel)
    R = ArmPath("r", [(tr, "G"),
                      (0.22, gripv(V(-0.05, 0.34, 0.80), nc_r_pre, hi_pre, "r", V(-0.7, -0.4, -0.5), 0.02, 16.0)),
                      (tc, "G"), (rel, "G"),
                      (1.03, hk(g_r["w"] + V(0.0, 0.05, 0.01), (0.0, 0.97, -0.25), (0.0, -0.25, -0.97), (0.05, 1.0, -0.2), 4.0, 8.0, 10.0)),
                      (1.30, hk(g_r["w"] + V(0.0, 0.09, -0.08), (0.0, 0.98, -0.2), (0.0, -0.2, -0.98), (0.03, 0.9, -0.4), 14.0, 10.0, 8.0)),
                      (1.60, hk(V(-0.13, 0.55, 1.92), (0.0, 0.92, -0.38), (0.0, -0.38, -0.92), (0.0, 0.6, -0.8), 22.0, 12.0, 5.0))],
                gripfn=lambda t: gr("r", t), grip_iv=[(0.0, tr), (tc, rel)])
    g_l = gr("l", rel)
    g_l0 = gr("l", 0.0)
    Lh = ArmPath("l", [(0.06, "G"),
                       (0.22, hk(g_l0["w"] + V(0.05, 0.0, -0.04), g_l0["d"], g_l0["n"], (0.8, -0.2, -0.6), 16.0, 10.0, 10.0)),
                       (tc, "G"), (rel, "G"),
                       (1.06, hk(g_l["w"] + V(0.04, 0.0, 0.0), g_l["d"], g_l["n"] + V(0.3, 0.2, 0.0), (0.8, 0.3, -0.5), 2.0, 6.0, 30.0)),
                       (1.25, hk(g_l["w"] + V(0.06, 0.02, -0.06), g_l["d"], g_l["n"] + V(0.3, 0.3, 0.0), (0.8, 0.2, -0.5), 8.0, 6.0, 25.0)),
                       (1.60, hk(V(0.30, 0.42, 1.48), (0.1, 0.45, 0.9), (-0.9, 0.3, 0.0), (0.8, -0.1, -0.6), 18.0, 10.0, 12.0))],
                 gripfn=lambda t: gr("l", t), grip_iv=[(0.0, 0.06), (tc, rel)])
    pel = KV([(0.0, (0, 0.0, -0.05)), (0.12, (0, 0.02, -0.08)), (0.40, (0, 0.0, -0.10)), (0.54, (0, 0.01, -0.12)),
              (0.64, (0, 0.0, -0.07)),
              (0.72, (0, 0.02, -0.14)), (0.90, (0, 0.0, -0.01)), (1.00, (0, -0.01, 0.02)), (1.25, (0, 0.0, -0.03)),
              (1.60, (0, 0.0, -0.04))])
    spn = KT([(0.0, (6, 0, 3)), (0.15, (14, 0, 3)), (0.45, (15, 0, 3)), (0.54, (16, 0, 3)), (0.64, (7, 0, 3)), (0.72, (8, 0, 3)),
              (0.90, (0, 0, 4)), (1.00, (-3, 0, 4)), (1.60, (-1, 0, 3))])
    look = KT([(0.0, (4, 0, 0)), (0.20, (14, 0, 0)), (0.45, (12, 0, 0)), (0.60, (-2, 0, 0)), (0.90, (-8, 0, 0)),
               (1.60, (-6, 0, 0))])
    heel = KS([(0.0, 0.0), (0.80, 0.0), (0.95, 12.0), (1.02, 18.0), (1.25, 5.0), (1.40, 0.0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = (4.0, 0.0, -5.0)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        h = heel(t)
        P["leg"] = {"l": foot_plant("l", 0.15, 0.0, 8.0, h, kout=6.0), "r": foot_plant("r", -0.15, 0.06, -6.0, h, kout=6.0)}
        if t <= rel:
            P["arm"] = {"r": R(t), "l": Lh(t)}
        else:
            dp = ev(pel, t) - ev(pel, rel)
            P["arm"] = {s_: dict(h, w=h["w"] + dp) for s_, h in (("r", R(t)), ("l", Lh(t)))}
        P["ball"] = C(t)
        return P

    def hold(t):
        if t <= tr:
            return "lr" if t <= 0.06 else "r"
        if tc <= t <= rel:
            return "lr"
        return ""
    return Clip(fn, hold=hold, floor=(tf,))


# ---------------------------------------------------------------------------------- drives
def clip_layup():
    rel = 0.55
    times = [0.0, 0.12, 0.22, 0.32, 0.45, 0.55]
    th = TwoHands(
        KV(list(zip(times + [0.62], [(-0.16, 0.26, 1.15), (-0.15, 0.27, 1.25), (-0.17, 0.25, 1.62), (-0.16, 0.28, 2.02),
                                      (-0.14, 0.33, 2.28), (-0.13, 0.40, 2.40), (-0.12, 0.52, 2.50)]))),
        {"r": KV(list(zip(times, [(-0.3, -0.6, 0.72), (-0.3, -0.6, 0.72), (-0.3, -0.9, -0.1), (-0.15, -0.75, -0.62),
                                  (-0.1, -0.8, -0.55), (-0.08, -0.85, -0.5)]))),
         "l": KV(list(zip(times, [(0.9, 0.3, -0.1), (0.9, 0.3, -0.1), (0.9, 0.25, 0.0), (0.9, 0.2, 0.1), (0.9, 0.2, 0.1),
                                  (0.9, 0.2, 0.1)])))},
        {"r": KV(list(zip(times, [(0.0, 0.8, 0.6), (0.0, 0.8, 0.6), (0.05, 0.1, 1.0), (0.0, 0.1, 1.0), (0.0, 0.2, 1.0),
                                  (0.0, 0.35, 1.0)]))),
         "l": KV(list(zip(times, [(0.0, 0.6, 0.8), (0.0, 0.6, 0.8), (0.0, 0.3, 1.0), (0.0, 0.2, 1.0), (0.0, 0.2, 1.0),
                                  (0.0, 0.2, 1.0)])))},
        {"r": KV(list(zip(times, [(-0.6, -0.5, -0.7), (-0.6, -0.5, -0.7), (-0.4, 0.4, -0.8), (-0.3, 0.6, -0.6),
                                  (-0.3, 0.6, -0.5), (-0.3, 0.6, -0.5)]))),
         "l": KV(list(zip(times, [(0.8, -0.2, -0.6), (0.8, -0.2, -0.6), (0.8, 0.2, -0.6), (0.8, 0.2, -0.6),
                                  (0.8, 0.2, -0.6), (0.8, 0.2, -0.6)])))},
        fc=(10.0, 12.0))
    g = th.grip("r", rel)
    R = ArmPath("r", [(rel, "G"),
                      (0.60, hk(g["w"] + V(0.0, 0.03, 0.01), (0.0, 0.8, 0.45), (0.0, 0.45, -0.85), (-0.3, 0.6, -0.5), 6.0, 8.0, 10.0)),
                      (0.72, hk(g["w"] + V(-0.02, 0.0, -0.12), (0.0, 0.6, 0.6), (0.0, 0.6, -0.6), (-0.4, 0.3, -0.7), 18.0, 10.0, 8.0)),
                      (0.90, hk(V(-0.30, 0.25, 1.45), (0.0, 0.5, 0.8), (0.3, 0.7, -0.4), (-0.6, -0.2, -0.7), 26.0, 12.0, 5.0))],
                gripfn=lambda t: th.grip("r", t), grip_iv=[(0.0, rel)])
    gl = th.grip("l", 0.30)
    Lh = ArmPath("l", [(0.30, "G"),
                       (0.42, hk(V(0.30, 0.32, 1.62), (0.1, 0.3, 1.0), (-0.2, 1.0, -0.1), (0.8, -0.1, -0.6), 14.0, 8.0, 15.0)),
                       (0.65, hk(V(0.32, 0.30, 1.56), (0.1, 0.3, 1.0), (-0.2, 1.0, -0.1), (0.8, -0.1, -0.6), 16.0, 8.0, 15.0)),
                       (0.90, hk(V(0.32, 0.18, 1.20), (0.0, 0.4, 0.9), (-0.6, 0.8, -0.1), (0.8, -0.3, -0.6), 22.0, 10.0, 8.0))],
                 gripfn=lambda t: th.grip("l", t), grip_iv=[(0.0, 0.30)])
    lf = foot_track("l", [(0.0, (0.13, 0.22, 0.06, 4, -15, 0.0)), (0.10, (0.13, 0.22, 0.0, 4, -8, 1)),
                          (0.14, (0.13, 0.22, 0.0, 4, 0, 1)), (0.19, (0.13, 0.22, 0.0, 4, 35, 1)),
                          (0.24, (0.13, 0.22, 0.03, 4, 55, 0.5)), (0.40, (0.13, 0.12, 0.10, 4, 50, 0.2)),
                          (0.70, (0.15, 0.08, 0.06, 6, 30, 0.3)), (0.78, (0.16, 0.06, 0.0, 6, 12, 1)),
                          (0.84, (0.16, 0.06, 0.0, 6, 0, 1)), (0.90, (0.16, 0.06, 0.0, 6, 0, 1))], kout=5.0)
    rf = foot_track("r", [(0.0, (-0.13, -0.12, 0.0, -6, 20, 1)), (0.08, (-0.13, -0.12, 0.0, -6, 50, 1)),
                          (0.12, (-0.13, -0.10, 0.08, -6, 55, 0.3)), (0.25, (-0.12, 0.16, 0.40, -6, 20, 0.2)),
                          (0.45, (-0.12, 0.18, 0.42, -6, 25, 0.2)), (0.65, (-0.14, 0.08, 0.12, -8, 20, 0.3)),
                          (0.78, (-0.16, 0.0, 0.0, -8, 10, 1)), (0.84, (-0.16, 0.0, 0.0, -8, 0, 1)),
                          (0.90, (-0.16, 0.0, 0.0, -8, 0, 1))], kout=5.0)
    pel = KV([(0.0, (0, 0.02, -0.10)), (0.12, (0.01, 0.0, -0.15)), (0.22, (0, 0.0, 0.03)), (0.30, (0, 0.0, 0.07)),
              (0.60, (0, 0.0, 0.06)), (0.74, (0, 0.0, 0.02)), (0.83, (0, 0.0, -0.13)), (0.90, (0, 0.0, -0.09))])
    pelr = KT([(0.0, (10, 0, -4)), (0.12, (4, 0, -6)), (0.30, (-2, 2, -10)), (0.50, (-3, 2, -10)), (0.75, (2, 0, -6)),
               (0.85, (10, 0, -4)), (0.90, (8, 0, -3))])
    spn = KT([(0.0, (6, 0, 2)), (0.12, (2, 0, 2)), (0.30, (-2, 3, -2)), (0.50, (-4, 4, -2)), (0.85, (6, 0, 0)),
              (0.90, (5, 0, 0))])
    look = KT([(0.0, (2, 0, 0)), (0.30, (-10, 0, 0)), (0.55, (-14, 0, 0)), (0.90, (-4, 0, 0))])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        P["leg"] = {"l": lf(t), "r": rf(t)}
        P["arm"] = {"r": R(t), "l": Lh(t)}
        P["ball"] = ev(th.C, min(t, 0.62))
        return P
    return Clip(fn, hold=lambda t: ("lr" if t <= 0.30 else "r") if t <= rel else "")


def slam_feet(t_land=0.98):
    def keys(sx):
        return [(0.0, (sx * 0.17, 0.12, 0.03, sx * 8, -10, 0.0)), (0.06, (sx * 0.17, 0.12, 0.0, sx * 8, 0, 1)),
                (0.16, (sx * 0.17, 0.12, 0.0, sx * 8, 0, 1)), (0.21, (sx * 0.17, 0.12, 0.0, sx * 8, 40, 1)),
                (0.25, (sx * 0.16, 0.10, 0.05, sx * 6, 55, 0.3)), (0.40, (sx * 0.15, -0.10, 0.25, sx * 4, 60, 0.2)),
                (0.55, (sx * 0.15, 0.0, 0.18, sx * 4, 50, 0.2)), (0.70, (sx * 0.15, 0.12, 0.12, sx * 4, 35, 0.3)),
                (0.85, (sx * 0.17, 0.05, 0.10, sx * 6, 30, 0.3)), (t_land - 0.04, (sx * 0.19, 0.04, 0.02, sx * 8, 15, 0.8)),
                (t_land, (sx * 0.20, 0.04, 0.0, sx * 8, 0, 1)), (1.0, (sx * 0.20, 0.04, 0.0, sx * 8, 0, 1))]
    return {"l": foot_track("l", keys(1.0), kout=8.0), "r": foot_track("r", keys(-1.0), kout=8.0)}


def rim_hang_key(s, t_open=1.0):
    sx = SX[s]
    return hk(V(sx * 0.20, 0.34, 2.30), (0.0, 0.5, 0.85), (0.0, 0.85, -0.5), (sx * 0.5, -0.8, -0.3), 75.0, 40.0, 0.0)


def clip_dunk():
    slam = 0.60
    times = [0.0, 0.13, 0.22, 0.38, 0.52, 0.60]
    C = KV(list(zip(times, [(0, 0.30, 1.25), (0, 0.40, 0.98), (0, 0.32, 1.65), (0, 0.02, 2.24), (0, 0.34, 2.36),
                            (0, 0.52, 2.20)])) + [(0.72, (0, 0.55, 1.50)), (1.0, (0, 0.55, 1.50))])

    def side_keys(sx):
        nc = KV(list(zip(times, [(sx * 0.9, -0.3, 0.1), (sx * 0.9, -0.3, 0.1), (sx * 0.9, -0.3, 0.1),
                                 (sx * 0.85, 0.2, 0.3), (sx * 0.8, -0.3, 0.4), (sx * 0.5, -0.5, 0.7)])))
        hi = KV(list(zip(times, [(0, 0.3, 1.0), (0, 0.5, 0.6), (0, 0.2, 1.0), (0, -1.0, 0.5), (0, 0.3, 1.0),
                                 (0, 1.0, -0.3)])))
        po = KV(list(zip(times, [(sx * 0.7, -0.4, -0.6), (sx * 0.6, -0.5, -0.6), (sx * 0.7, -0.2, -0.6),
                                 (sx * 0.9, 0.1, 0.0), (sx * 0.6, -0.4, -0.4), (sx * 0.6, -0.6, -0.2)])))
        return nc, hi, po
    ncl, hil, pol = side_keys(1.0)
    ncr, hir, por = side_keys(-1.0)
    th = TwoHands(C, {"l": ncl, "r": ncr}, {"l": hil, "r": hir}, {"l": pol, "r": por}, fc=(12.0, 12.0))

    def hands(s):
        sx = SX[s]
        return ArmPath(s, [(slam, "G"), (0.66, rim_hang_key(s)), (0.84, rim_hang_key(s)),
                           (0.92, hk(V(sx * 0.32, 0.26, 1.80), (0.0, 0.3, 1.0), (-sx * 0.2, 1.0, -0.2), (sx * 0.7, -0.5, -0.5), 30.0, 15.0, 5.0)),
                           (1.0, hk(V(sx * 0.42, 0.22, 1.30), (sx * 0.2, 0.3, 1.0), (-sx * 0.4, 0.9, -0.1), (sx * 0.8, -0.4, -0.5), 60.0, 30.0, 0.0))],
                       gripfn=lambda t: th.grip(s, t), grip_iv=[(0.0, slam)])
    Hl, Hr = hands("l"), hands("r")
    feet = slam_feet()
    pel = KV([(0.0, (0, 0.02, -0.08)), (0.13, (0, -0.02, -0.24)), (0.22, (0, 0.0, 0.04)), (0.40, (0, 0.0, 0.06)),
              (0.60, (0, 0.02, 0.05)), (0.70, (0, -0.02, 0.10)), (0.85, (0, 0.0, 0.06)), (0.97, (0, 0.0, -0.16)),
              (1.0, (0, 0.0, -0.17))])
    pelr = KT([(0.0, (8, 0, 0)), (0.13, (24, 0, 0)), (0.22, (4, 0, 0)), (0.40, (-6, 0, 0)), (0.60, (10, 0, 0)),
               (0.70, (-6, 0, 0)), (0.85, (0, 0, 0)), (0.97, (16, 0, 0)), (1.0, (14, 0, 0))])
    spn = KS([(0.0, 6), (0.13, 10), (0.22, 0), (0.40, -12), (0.52, 0), (0.60, 14), (0.70, 2), (0.85, 0), (0.97, 8), (1.0, 6)])
    look = KS([(0.0, 5), (0.13, -5), (0.30, -20), (0.50, -18), (0.60, 5), (0.70, 15), (0.85, 8), (1.0, 0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(spn(t))
        P["look"] = (look(t), 0.0, 0.0)
        P["leg"] = {"l": feet["l"](t), "r": feet["r"](t)}
        P["arm"] = {"l": Hl(t), "r": Hr(t)}
        P["ball"] = ev(C, t)
        return P
    return Clip(fn, hold=lambda t: "lr" if t <= slam else "")


def clip_alleyoop():
    catch, slam = 0.35, 0.60
    times = [catch, 0.48, slam]
    C = KV([(0.0, (0, 0.33, 2.32)), (catch, (0, 0.33, 2.32)), (0.48, (0, 0.15, 2.32)), (slam, (0, 0.52, 2.18)),
            (0.72, (0, 0.55, 1.50)), (1.0, (0, 0.55, 1.50))])

    def side_keys(sx):
        nc = KV(list(zip(times, [(sx * 0.95, 0.0, 0.2), (sx * 0.85, 0.2, 0.3), (sx * 0.5, -0.5, 0.7)])))
        hi = KV(list(zip(times, [(0, 0.1, 1.0), (0, -0.6, 0.8), (0, 1.0, -0.3)])))
        po = KV(list(zip(times, [(sx * 0.7, -0.3, -0.6), (sx * 0.9, 0.1, -0.1), (sx * 0.6, -0.6, -0.2)])))
        return nc, hi, po
    ncl, hil, pol = side_keys(1.0)
    ncr, hir, por = side_keys(-1.0)
    th = TwoHands(C, {"l": ncl, "r": ncr}, {"l": hil, "r": hir}, {"l": pol, "r": por}, fc=(12.0, 12.0))

    def hands(s):
        sx = SX[s]
        return ArmPath(s, [(0.0, hk(V(sx * 0.26, -0.20, 1.02), (0.0, -0.25, -1.0), (-sx, -0.1, 0.0), (sx * 0.4, -1.0, -0.2), 30.0, 15.0, 0.0)),
                           (0.06, hk(V(sx * 0.27, -0.28, 1.00), (0.0, -0.35, -1.0), (-sx, -0.1, 0.0), (sx * 0.4, -1.0, -0.2), 30.0, 15.0, 0.0)),
                           (0.11, hk(V(sx * 0.27, 0.16, 1.24), (0.0, 1.0, -0.1), (-sx, 0.1, 0.0), (sx * 0.6, -0.6, -0.5), 20.0, 10.0, 10.0)),
                           (0.16, hk(V(sx * 0.24, 0.26, 1.72), (0.0, 0.3, 1.0), (-sx, 0.3, 0.0), (sx * 0.7, -0.3, -0.6), 12.0, 8.0, 20.0)),
                           (0.27, gripv(V(0, 0.33, 2.30), (sx * 0.95, 0.0, 0.2), (0, 0.1, 1.0), s, (sx * 0.7, -0.3, -0.6), 0.06, 4.0, 6.0, 30.0)),
                           (catch, "G"), (slam, "G"), (0.66, rim_hang_key(s)), (0.84, rim_hang_key(s)),
                           (0.92, hk(V(sx * 0.32, 0.26, 1.80), (0.0, 0.3, 1.0), (-sx * 0.2, 1.0, -0.2), (sx * 0.7, -0.5, -0.5), 30.0, 15.0, 5.0)),
                           (1.0, hk(V(sx * 0.42, 0.22, 1.30), (sx * 0.2, 0.3, 1.0), (-sx * 0.4, 0.9, -0.1), (sx * 0.8, -0.4, -0.5), 60.0, 30.0, 0.0))],
                       gripfn=lambda t: th.grip(s, t), grip_iv=[(catch, slam)])
    Hl, Hr = hands("l"), hands("r")

    def keys(sx):
        return [(0.0, (sx * 0.17, 0.10, 0.0, sx * 8, 0, 1)), (0.05, (sx * 0.17, 0.10, 0.0, sx * 8, 5, 1)),
                (0.10, (sx * 0.17, 0.10, 0.0, sx * 8, 45, 1)), (0.14, (sx * 0.16, 0.08, 0.06, sx * 6, 55, 0.3)),
                (0.35, (sx * 0.15, -0.10, 0.25, sx * 4, 60, 0.2)), (0.55, (sx * 0.15, 0.0, 0.18, sx * 4, 50, 0.2)),
                (0.70, (sx * 0.15, 0.12, 0.12, sx * 4, 35, 0.3)), (0.85, (sx * 0.17, 0.05, 0.10, sx * 6, 30, 0.3)),
                (0.94, (sx * 0.19, 0.04, 0.02, sx * 8, 15, 0.8)), (0.98, (sx * 0.20, 0.04, 0.0, sx * 8, 0, 1)),
                (1.0, (sx * 0.20, 0.04, 0.0, sx * 8, 0, 1))]
    fl, fr = foot_track("l", keys(1.0), kout=8.0), foot_track("r", keys(-1.0), kout=8.0)
    pel = KV([(0.0, (0, 0.02, -0.12)), (0.06, (0, 0.0, -0.22)), (0.11, (0, 0.0, 0.04)), (0.35, (0, 0.0, 0.08)),
              (0.60, (0, 0.02, 0.05)), (0.70, (0, -0.02, 0.10)), (0.85, (0, 0.0, 0.06)), (0.97, (0, 0.0, -0.16)),
              (1.0, (0, 0.0, -0.17))])
    pelr = KT([(0.0, (14, 0, 0)), (0.06, (22, 0, 0)), (0.11, (2, 0, 0)), (0.35, (-6, 0, 0)), (0.48, (-6, 0, 0)),
               (0.60, (10, 0, 0)), (0.70, (-6, 0, 0)), (0.85, (0, 0, 0)), (0.97, (16, 0, 0)), (1.0, (14, 0, 0))])
    spn = KS([(0.0, 8), (0.06, 10), (0.11, 0), (0.35, -8), (0.48, -12), (0.60, 14), (0.70, 2), (0.85, 0), (0.97, 8), (1.0, 6)])
    look = KS([(0.0, 0), (0.15, -22), (0.35, -20), (0.55, -10), (0.62, 6), (0.72, 15), (0.85, 8), (1.0, 0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(spn(t))
        P["look"] = (look(t), 0.0, 0.0)
        P["leg"] = {"l": fl(t), "r": fr(t)}
        P["arm"] = {"l": Hl(t), "r": Hr(t)}
        P["ball"] = ev(C, t)
        return P
    return Clip(fn, hold=lambda t: "lr" if catch <= t <= slam else "")


def clip_eurostep():
    times = [0.0, 0.22, 0.30, 0.45, 0.60, 0.70]
    C = KV(list(zip(times, [(-0.20, 0.25, 1.10), (0.05, 0.22, 1.08), (0.08, 0.22, 1.10), (-0.18, 0.27, 1.28),
                            (-0.16, 0.36, 1.42), (-0.15, 0.40, 1.48)])))
    th = TwoHands(
        C,
        {"r": KV(list(zip(times, [(-0.3, -0.6, 0.72), (-0.3, -0.6, 0.72), (-0.3, -0.6, 0.72), (-0.3, -0.6, 0.72),
                                  (-0.3, -0.9, -0.1), (-0.3, -0.9, -0.1)]))),
         "l": KV(list(zip(times, [(0.85, 0.3, -0.1), (0.85, 0.35, 0.0), (0.85, 0.35, 0.0), (0.9, 0.3, -0.1),
                                  (0.9, 0.3, 0.0), (0.9, 0.3, 0.0)])))},
        {"r": KV([(0.0, (0.0, 0.8, 0.6)), (0.45, (0.0, 0.8, 0.6)), (0.6, (0.05, 0.1, 1.0)), (0.7, (0.05, 0.1, 1.0))]), "l": KV([(0.0, (0.0, 0.6, 0.8)), (0.7, (0.0, 0.4, 0.9))])},
        {"r": KV([(0.0, (-0.6, -0.4, -0.7)), (0.22, (-0.3, -0.6, -0.7)), (0.45, (-0.7, -0.3, -0.6)), (0.7, (-0.6, -0.2, -0.7))]),
         "l": KV([(0.0, (0.8, -0.2, -0.6)), (0.22, (0.8, -0.3, -0.6)), (0.45, (0.7, -0.1, -0.7)), (0.7, (0.8, -0.2, -0.6))])},
        fc=(12.0, 12.0))
    rf = foot_track("r", [(0.0, (-0.14, 0.05, 0.0, -6, 0, 1)), (0.06, (-0.14, 0.05, 0.0, -6, 30, 1)),
                          (0.12, (-0.14, 0.05, 0.04, -6, 50, 0.4)), (0.22, (-0.10, 0.10, 0.12, -4, 30, 0.3)),
                          (0.32, (-0.30, 0.30, 0.10, -10, 0, 0.5)), (0.40, (-0.40, 0.32, 0.0, -14, -6, 1)),
                          (0.45, (-0.40, 0.32, 0.0, -14, 0, 1)), (0.62, (-0.40, 0.32, 0.0, -14, 0, 1)),
                          (0.70, (-0.40, 0.32, 0.0, -14, 12, 1))], kout=6.0)
    lf = foot_track("l", [(0.0, (0.15, -0.18, 0.0, 6, 40, 1)), (0.05, (0.15, -0.16, 0.06, 6, 50, 0.4)),
                          (0.14, (0.32, 0.15, 0.10, 12, 0, 0.5)), (0.20, (0.42, 0.28, 0.0, 14, -6, 1)),
                          (0.24, (0.42, 0.28, 0.0, 14, 0, 1)), (0.36, (0.42, 0.28, 0.0, 14, 30, 1)),
                          (0.42, (0.40, 0.25, 0.05, 12, 45, 0.4)), (0.55, (0.22, 0.20, 0.15, 6, 20, 0.3)),
                          (0.70, (0.12, 0.25, 0.22, 4, 15, 0.3))], kout=6.0)
    pel = KV([(0.0, (0, 0.0, -0.10)), (0.22, (0.15, 0.06, -0.17)), (0.32, (0.05, 0.06, -0.12)), (0.45, (-0.14, 0.08, -0.17)),
              (0.60, (-0.10, 0.06, -0.10)), (0.70, (-0.08, 0.06, -0.05))])
    pelr = KT([(0.0, (8, 0, 0)), (0.22, (10, -4, 8)), (0.32, (8, 0, 0)), (0.45, (10, 4, -10)), (0.60, (6, 2, -8)),
               (0.70, (4, 0, -6))])
    spn = KT([(0.0, (8, 0, 0)), (0.22, (10, 8, -4)), (0.32, (8, 0, 0)), (0.45, (10, -8, 4)), (0.60, (4, -4, 2)),
              (0.70, (2, -2, 2))])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = (0.0, 0.0, 0.0)
        P["leg"] = {"l": lf(t), "r": rf(t)}
        P["arm"] = {"l": th.grip("l", t), "r": th.grip("r", t)}
        P["ball"] = ev(C, t)
        return P
    return Clip(fn, hold=lambda t: "lr")


# ---------------------------------------------------------------------------------- moves
def clip_crossover():
    # right top 0.00 -> floor 0.09 -> left top 0.17 -> floor 0.26 -> right top 0.35 (all on 1/100 s frames)
    segs = [(0.0, V(-0.38, 0.30, 0.72), 0.09, V(0.0, 0.44, BALL_R), 0.17, V(0.35, 0.30, 0.71)),
            (0.17, V(0.35, 0.30, 0.71), 0.26, V(0.0, 0.44, BALL_R), 0.35, V(-0.38, 0.30, 0.72))]

    def ball(t):
        ta, A, tf, F, tb, B = segs[0] if t <= 0.17 else segs[1]
        if t <= tf:
            s = (t - ta) / (tf - ta)
            return A.lerp(F, s * s)
        s = (tb - t) / (tb - tf)
        return B.lerp(F, s * s)
    ncR, ncL = V(-0.35, -0.15, 0.9), V(0.35, -0.15, 0.9)
    poR, poL = V(-0.75, -0.4, -0.4), V(0.75, -0.4, -0.4)

    def grR(t):
        return grip(ball(t), ncR, V(-0.1, 1.0, 0.0), "r", poR, fc=14.0, ta=28.0)

    def grL(t):
        return grip(ball(t), ncL, V(0.1, 1.0, 0.0), "l", poL, fc=14.0, ta=28.0)
    R = ArmPath("r", [(0.03, "G"), (0.15, gripv(V(-0.36, 0.26, 0.86), ncR, (-0.1, 1.0, 0.0), "r", poR, 0.0, 16.0)),
                      (0.32, "G")], gripfn=grR, grip_iv=[(0.0, 0.03), (0.32, 0.35)])
    Lh = ArmPath("l", [(0.0, gripv(V(0.36, 0.26, 0.82), ncL, (0.1, 1.0, 0.0), "l", poL, 0.0, 16.0)),
                       (0.14, "G"), (0.20, "G"),
                       (0.35, gripv(V(0.32, 0.26, 0.86), ncL, (0.1, 1.0, 0.0), "l", poL, 0.0, 16.0))],
                 gripfn=grL, grip_iv=[(0.14, 0.20)])
    pel = KV([(0.0, (-0.02, 0.02, -0.16)), (0.10, (0.03, 0.03, -0.18)), (0.17, (0.08, 0.02, -0.17)),
              (0.27, (0.0, 0.03, -0.18)), (0.35, (-0.03, 0.02, -0.16))])
    lean = KS([(0.0, -4.0), (0.17, 6.0), (0.35, -4.0)])
    yaw = KS([(0.0, -6.0), (0.17, 4.0), (0.35, -6.0)])
    feet = {"l": foot_plant("l", 0.30, 0.10, 12.0, 6.0, kout=12.0), "r": foot_plant("r", -0.30, 0.04, -12.0, 6.0, kout=12.0)}

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        ln = lean(t)
        P["pelr"] = (12.0, -0.5 * ln, yaw(t))
        P["sp"] = spine(14.0, ln, -0.5 * yaw(t))
        P["look"] = (0.0, 0.0, 0.0)
        P["leg"] = dict(feet)
        P["arm"] = {"r": R(t), "l": Lh(t)}
        P["ball"] = ball(t)
        return P

    def hold(t):
        if t <= 0.03 or t >= 0.32:
            return "r"
        if 0.14 <= t <= 0.20:
            return "l"
        return ""
    return Clip(fn, hold=hold, floor=(0.09, 0.26), top=(0.0, 0.17, 0.35))


def clip_spin():
    Y = KS([(0.0, 0.0), (0.06, 8.0), (0.30, 200.0), (0.44, 345.0), (0.5, 360.0)])
    Bp = KV([(0.0, (-0.38, 0.30, 0.80)), (0.10, (-0.42, 0.10, 0.93)), (0.38, (-0.42, 0.04, 0.93)), (0.5, (-0.38, 0.30, 0.80))])
    ncB = KV([(0.0, (-0.35, -0.2, 0.9)), (0.10, (-0.7, -0.2, 0.6)), (0.38, (-0.7, -0.2, 0.6)), (0.5, (-0.35, -0.2, 0.9))])
    rfk = KT([(0.0, (-0.18, -0.02, 0.0, -10, 0, 1)), (0.06, (-0.18, -0.02, 0.0, -10, 25, 1)),
              (0.12, (-0.22, -0.04, 0.07, -10, 30, 0.3)), (0.26, (-0.30, -0.06, 0.10, -10, 20, 0.3)),
              (0.42, (-0.19, -0.02, 0.03, -10, 10, 0.6)), (0.47, (-0.18, -0.02, 0.0, -10, 0, 1)),
              (0.5, (-0.18, -0.02, 0.0, -10, 0, 1))])
    lfk = KT([(0.0, (0.17, 0.08, 0.0, 10, 0, 1)), (0.08, (0.08, 0.03, 0.0, 10, 25, 1)), (0.40, (0.08, 0.03, 0.0, 10, 25, 1)),
              (0.47, (0.17, 0.08, 0.0, 10, 0, 1)), (0.5, (0.17, 0.08, 0.0, 10, 0, 1))])

    def foot_rot(side, k, y):
        x, f, lift, yw, pitch, tf = k
        g = qa((0, 0, 1), y) @ V(x, f, 0.0)
        return foot_plant(side, g.x, -g.y, yw + y, pitch, lift, tf, kout=8.0)

    def fn(t):
        y = Y(t)
        qz = qa((0, 0, 1), y)
        P = pose()
        P["pel"] = V(0.0, 0.0, -0.14 - 0.02 * bump(t, 0.0, 0.5))
        lead = 18.0 * math.sin(math.pi * t / 0.5)
        P["pelr"] = (8.0, 0.0, y)
        P["sp"] = spine(10.0, 0.0, lead)
        P["look"] = (2.0, 0.0, Y(min(t + 0.05, 0.5)) - y + y)
        P["hs"] = 1.0
        P["leg"] = {"l": foot_rot("l", lfk(t), y), "r": foot_rot("r", rfk(t), y)}
        C = qz @ ev(Bp, t)
        P["arm"] = {"r": grip(C, qz @ ev(ncB, t), qz @ V(-0.1, 1.0, 0.0), "r", qz @ V(-0.8, -0.4, -0.4), fc=16.0, ta=28.0),
                    "l": dict(w=V(0.44, 0.10, 1.14), pole=V(0.6, -0.6, -0.4), d=V(0.6, 0.3, 0.2), n=V(0.0, 0.3, -1.0),
                              fc=20.0, tc=10.0, ta=10.0, space="chest")}
        P["ball"] = C
        return P
    return Clip(fn, hold=lambda t: "r")


def clip_stepback():
    times = [0.0, 0.06, 0.12, 0.25, 0.35]
    C = KV(list(zip(times, [(-0.38, 0.30, 0.80), (-0.30, 0.22, 0.90), (-0.18, 0.20, 1.02), (-0.11, 0.22, 1.10),
                            (-0.10, 0.25, 1.28)])))
    th = TwoHands(
        C,
        {"r": KV(list(zip(times, [(-0.35, -0.2, 0.9), (-0.35, -0.45, 0.82), (-0.3, -0.6, 0.72), (-0.3, -0.6, 0.72),
                                  (-0.3, -0.62, 0.7)]))),
         "l": KV(list(zip(times, [(0.95, 0.15, -0.1)] * 5)))},
        {"r": KV(list(zip(times, [(0.0, 1.0, -0.2), (0.0, 0.95, 0.3), (0.0, 0.8, 0.6), (0.0, 0.8, 0.6), (0.0, 0.8, 0.6)]))),
         "l": KV(list(zip(times, [(0.0, 1.0, 0.0), (0.0, 1.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.8, 0.5), (0.0, 0.6, 0.8)])))},
        {"r": KV(list(zip(times, [(-0.8, -0.4, -0.4), (-0.7, -0.5, -0.5), (-0.6, -0.4, -0.7), (-0.6, -0.3, -0.8),
                                  (-0.5, 0.0, -0.8)]))),
         "l": KV(list(zip(times, [(0.8, -0.2, -0.6)] * 5)))},
        fc=(10.0, 14.0))
    Lh = ArmPath("l", [(0.0, gripv(V(0.18, 0.28, 1.12), (0.95, 0.15, -0.1), (0.0, 1.0, -0.1), "l", (0.8, -0.2, -0.6), 0.10, 16.0)),
                       (0.12, "G")], gripfn=lambda t: th.grip("l", t), grip_iv=[(0.12, 0.35)])
    rf = foot_track("r", [(0.0, (-0.17, 0.22, 0.0, -8, 0, 1)), (0.05, (-0.17, 0.22, 0.0, -8, 25, 1)),
                          (0.09, (-0.17, 0.18, 0.04, -8, 35, 0.3)), (0.18, (-0.17, 0.05, 0.08, -8, 15, 0.3)),
                          (0.26, (-0.17, 0.03, 0.0, -8, 0, 1)), (0.35, (-0.17, 0.03, 0.0, -8, 0, 1))], kout=6.0)
    lf = foot_track("l", [(0.0, (0.18, -0.05, 0.0, 8, 10, 1)), (0.07, (0.18, -0.05, 0.0, 8, 25, 1)),
                          (0.10, (0.18, -0.06, 0.05, 8, 30, 0.3)), (0.20, (0.17, -0.04, 0.06, 8, 15, 0.3)),
                          (0.25, (0.17, -0.03, 0.0, 8, 0, 1)), (0.35, (0.17, -0.03, 0.0, 8, 0, 1))], kout=6.0)
    pel = KV([(0.0, (0, 0.03, -0.14)), (0.08, (0, 0.0, -0.10)), (0.16, (0, -0.02, -0.04)), (0.27, (0, 0.0, -0.17)),
              (0.35, (0, 0.0, -0.13))])
    pelr = KT([(0.0, (12, 0, -6)), (0.10, (4, 0, -4)), (0.20, (2, 0, -4)), (0.27, (8, 0, -4)), (0.35, (5, 0, -4))])
    spn = KS([(0.0, 8.0), (0.10, 2.0), (0.27, 6.0), (0.35, 4.0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(spn(t), 0.0, 4.0)
        P["look"] = (0.0, 0.0, 0.0)
        P["leg"] = {"l": lf(t), "r": rf(t)}
        P["arm"] = {"r": th.grip("r", t), "l": Lh(t)}
        P["ball"] = ev(C, t)
        return P
    return Clip(fn, hold=lambda t: "r" if t < 0.12 else "lr")


def clip_pass():
    rel = 0.20
    times = [0.0, 0.10, rel]
    C = KV([(0.0, (0, 0.28, 1.30)), (0.10, (0, 0.20, 1.29)), (rel, (0, 0.60, 1.32)), (0.25, (0, 0.85, 1.33)),
            (0.4, (0, 0.85, 1.33))])

    def sk(sx):
        return (KV(list(zip(times, [(sx * 0.75, -0.55, 0.1), (sx * 0.75, -0.55, 0.1), (sx * 0.55, -0.83, 0.05)]))),
                KV(list(zip(times, [(0, 0.2, 1.0), (0, 0.2, 1.0), (sx * 0.1, 0.5, 0.85)]))),
                KV(list(zip(times, [(sx * 0.7, -0.4, -0.6), (sx * 0.8, -0.3, -0.5), (sx * 0.6, 0.0, -0.8)]))))
    nl, hl, pl = sk(1.0)
    nr, hr, pr = sk(-1.0)
    th = TwoHands(C, {"l": nl, "r": nr}, {"l": hl, "r": hr}, {"l": pl, "r": pr}, fc=(10.0, 10.0))

    def hands(s):
        sx = SX[s]
        return ArmPath(s, [(rel, "G"),
                           (0.25, hk(V(sx * 0.15, 0.57, 1.25), (sx * 0.15, 1.0, -0.25), (sx * 0.8, 0.1, -0.55), (sx * 0.6, 0.0, -0.8), 4.0, 6.0, 25.0)),
                           (0.32, hk(V(sx * 0.16, 0.56, 1.24), (sx * 0.15, 1.0, -0.3), (sx * 0.8, 0.1, -0.55), (sx * 0.6, 0.0, -0.8), 6.0, 6.0, 25.0)),
                           (0.40, hk(V(sx * 0.20, 0.42, 1.16), (sx * 0.1, 1.0, 0.0), (sx * 0.5, 0.3, -0.8), (sx * 0.7, -0.3, -0.7), 20.0, 10.0, 10.0))],
                       gripfn=lambda t: th.grip(s, t), grip_iv=[(0.0, rel)])
    Hl, Hr = hands("l"), hands("r")
    lf = foot_track("l", [(0.0, (0.17, 0.0, 0.0, 8, 0, 1)), (0.04, (0.17, 0.0, 0.0, 8, 8, 1)),
                          (0.09, (0.17, 0.08, 0.04, 8, 0, 0.5)), (0.15, (0.17, 0.20, 0.0, 8, -6, 1)),
                          (0.20, (0.17, 0.20, 0.0, 8, 0, 1)), (0.4, (0.17, 0.20, 0.0, 8, 0, 1))], kout=6.0)
    rf = foot_track("r", [(0.0, (-0.17, -0.02, 0.0, -8, 0, 1)), (0.12, (-0.17, -0.02, 0.0, -8, 8, 1)),
                          (0.22, (-0.17, -0.02, 0.0, -8, 20, 1)), (0.4, (-0.17, -0.02, 0.0, -8, 6, 1))], kout=6.0)
    pel = KV([(0.0, (0, 0.0, -0.08)), (0.10, (0.01, 0.02, -0.10)), (0.20, (0.03, 0.08, -0.11)), (0.4, (0.02, 0.06, -0.09))])
    pelr = KT([(0.0, (6, 0, 0)), (0.10, (6, 0, -2)), (0.20, (10, 1, 2)), (0.4, (8, 0, 0))])
    spn = KS([(0.0, 6.0), (0.10, 4.0), (0.20, 10.0), (0.4, 8.0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(spn(t))
        P["look"] = (2.0, 0.0, 0.0)
        P["leg"] = {"l": lf(t), "r": rf(t)}
        P["arm"] = {"l": Hl(t), "r": Hr(t)}
        P["ball"] = ev(C, t)
        return P
    return Clip(fn, hold=lambda t: "lr" if t <= rel else "")


def clip_steal():
    R = ArmPath("r", [(0.0, hk((-0.50, 0.30, 0.95), (-0.3, 1.0, -0.2), (0.2, 0.1, -1.0), (-0.4, -0.6, -0.8), 14.0, 8.0, 15.0)),
                      (0.10, hk((-0.32, 0.55, 0.80), (-0.2, 1.0, -0.3), (0.2, 0.2, -1.0), (-0.5, -0.5, -0.8), 10.0, 8.0, 15.0)),
                      (0.18, hk((-0.12, 0.72, 0.68), (0.1, 1.0, -0.35), (0.6, 0.1, -0.8), (-0.5, -0.4, -0.8), 8.0, 6.0, 15.0)),
                      (0.26, hk((0.18, 0.62, 0.72), (0.4, 0.9, -0.2), (0.9, -0.3, -0.3), (-0.3, -0.6, -0.8), 12.0, 8.0, 15.0)),
                      (0.40, hk((-0.42, 0.32, 0.96), (-0.3, 1.0, -0.2), (0.2, 0.1, -1.0), (-0.4, -0.6, -0.8), 14.0, 8.0, 15.0))])
    Lh = ArmPath("l", [(0.0, hk((0.50, 0.25, 1.15), (0.5, 0.6, 0.4), (-0.2, 1.0, 0.0), (0.7, -0.4, -0.6), 16.0, 8.0, 10.0)),
                       (0.18, hk((0.45, -0.05, 1.05), (0.4, -0.4, -0.6), (0.6, 0.6, -0.3), (0.6, -0.6, -0.4), 22.0, 10.0, 5.0)),
                       (0.40, hk((0.48, 0.20, 1.12), (0.5, 0.6, 0.4), (-0.2, 1.0, 0.0), (0.7, -0.4, -0.6), 16.0, 8.0, 10.0))])
    lf = foot_track("l", [(0.0, (0.32, 0.02, 0.0, 12, 4, 1)), (0.12, (0.32, 0.02, 0.0, 12, 12, 1)), (0.4, (0.32, 0.02, 0.0, 12, 6, 1))],
                    kout=14.0)
    rf = foot_track("r", [(0.0, (-0.32, 0.08, 0.0, -12, 4, 1)), (0.04, (-0.32, 0.09, 0.03, -12, 10, 0.5)),
                          (0.10, (-0.31, 0.24, 0.04, -14, 0, 0.5)), (0.14, (-0.30, 0.30, 0.0, -14, -4, 1)),
                          (0.18, (-0.30, 0.30, 0.0, -14, 0, 1)), (0.4, (-0.30, 0.30, 0.0, -14, 4, 1))], kout=14.0)
    pel = KV([(0.0, (0, 0.0, -0.18)), (0.15, (-0.04, 0.10, -0.24)), (0.28, (-0.02, 0.08, -0.23)), (0.4, (-0.02, 0.06, -0.20))])
    pelr = KT([(0.0, (15, 0, 0)), (0.15, (20, -3, -6)), (0.26, (20, -2, 6)), (0.4, (17, 0, 0))])
    spn = KT([(0.0, (10, 0, 0)), (0.15, (22, -8, -6)), (0.26, (20, -4, 12)), (0.4, (12, 0, 0))])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = (14.0, 0.0, 0.0)
        P["hs"] = 0.85
        P["leg"] = {"l": lf(t), "r": rf(t)}
        P["arm"] = {"l": Lh(t), "r": R(t)}
        return P
    return Clip(fn)


def jump_feet(land, wide=0.25, wide_land=0.25):
    def keys(sx):
        return [(0.0, (sx * wide, 0.04, 0.0, sx * 10, 0, 1)), (0.05, (sx * wide, 0.04, 0.0, sx * 10, 30, 1)),
                (0.09, (sx * wide, 0.04, 0.03, sx * 10, 50, 0.3)), (0.25, (sx * (wide - 0.03), 0.02, 0.06, sx * 8, 45, 0.25)),
                (land - 0.17, (sx * (wide - 0.02), 0.03, 0.05, sx * 8, 40, 0.3)),
                (land - 0.03, (sx * wide_land, 0.04, 0.0, sx * 12, 15, 1)), (land + 0.03, (sx * wide_land, 0.04, 0.0, sx * 12, 0, 1)),
                (0.9, (sx * wide_land, 0.04, 0.0, sx * 12, 0, 1))]
    return {"l": foot_track("l", keys(1.0), kout=10.0), "r": foot_track("r", keys(-1.0), kout=10.0)}


def clip_block():
    feet = jump_feet(0.82)

    def arm(sx, keys):
        return ArmPath("l" if sx > 0 else "r", [(t, hk(V(sx * x, f, z), (sx * dx, df, dz), (nx * sx, nf, nz), (sx * 0.6, -0.3, -0.7), fc, 8.0, 15.0))
                                                for t, (x, f, z), (dx, df, dz), (nx, nf, nz), fc in keys])
    up_d, up_n = (0.05, 0.2, 1.0), (-0.1, 1.0, -0.2)
    Lh = arm(1.0, [(0.0, (0.40, 0.25, 1.15), (0.3, 0.6, 0.6), (-0.3, 0.8, -0.4), 16.0),
                   (0.20, (0.22, 0.20, 2.00), up_d, up_n, 8.0), (0.40, (0.14, 0.16, 2.33), up_d, up_n, 4.0),
                   (0.60, (0.16, 0.18, 2.25), up_d, up_n, 8.0), (0.80, (0.30, 0.22, 1.55), (0.1, 0.4, 0.9), (-0.2, 1.0, -0.4), 14.0),
                   (0.90, (0.35, 0.22, 1.25), (0.2, 0.5, 0.8), (-0.3, 0.9, -0.5), 18.0)])
    Rh = arm(-1.0, [(0.0, (0.40, 0.25, 1.15), (0.3, 0.6, 0.6), (-0.3, 0.8, -0.4), 16.0),
                    (0.20, (0.22, 0.22, 2.05), up_d, up_n, 8.0), (0.40, (0.12, 0.22, 2.36), up_d, up_n, 4.0),
                    (0.48, (0.12, 0.30, 2.30), (0.0, 0.8, 0.45), (0.0, 0.45, -0.85), 6.0),
                    (0.60, (0.16, 0.22, 2.20), up_d, up_n, 10.0), (0.80, (0.30, 0.22, 1.55), (0.1, 0.4, 0.9), (-0.2, 1.0, -0.4), 14.0),
                    (0.90, (0.35, 0.22, 1.25), (0.2, 0.5, 0.8), (-0.3, 0.9, -0.5), 18.0)])
    pel = KV([(0.0, (0, 0.0, -0.16)), (0.08, (0, 0.0, 0.04)), (0.40, (0, 0.0, 0.06)), (0.70, (0, 0.0, 0.05)),
              (0.85, (0, 0.0, -0.14)), (0.90, (0, 0.0, -0.12))])
    pit = KS([(0.0, 12.0), (0.10, 2.0), (0.40, -4.0), (0.48, 2.0), (0.70, 0.0), (0.85, 12.0), (0.9, 10.0)])
    look = KS([(0.0, 0.0), (0.25, -12.0), (0.40, -14.0), (0.60, -8.0), (0.9, 0.0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        p = pit(t)
        P["pelr"] = (p, 0.0, 0.0)
        P["sp"] = spine(p * 0.8)
        P["look"] = (look(t), 0.0, 0.0)
        P["leg"] = {"l": feet["l"](t), "r": feet["r"](t)}
        P["arm"] = {"l": Lh(t), "r": Rh(t)}
        return P
    return Clip(fn)


def clip_rebound():
    catch = 0.45
    C = KV([(0.0, (0, 0.20, 2.34)), (catch, (0, 0.20, 2.34)), (0.55, (0, 0.26, 2.14)), (0.70, (0, 0.36, 1.52)),
            (0.86, (0, 0.50, 1.36)), (0.90, (0, 0.50, 1.37))])
    times = [catch, 0.55, 0.70, 0.90]

    def sk(sx):
        return (KV(list(zip(times, [(sx * 0.9, -0.1, 0.4), (sx * 0.9, -0.25, 0.3), (sx * 0.85, -0.4, 0.1), (sx * 0.85, -0.4, 0.1)]))),
                KV(list(zip(times, [(0, 0.3, 1.0), (0, 0.4, 0.9), (0, 0.45, 0.9), (0, 0.45, 0.9)]))),
                KV(list(zip(times, [(sx * 0.7, -0.3, -0.6), (sx * 0.9, -0.3, -0.4), (sx * 1.0, -0.3, -0.5), (sx * 1.0, -0.3, -0.5)]))))
    nl, hl, pl = sk(1.0)
    nr, hr, pr = sk(-1.0)
    th = TwoHands(C, {"l": nl, "r": nr}, {"l": hl, "r": hr}, {"l": pl, "r": pr}, fc=(14.0, 14.0))

    def hands(s):
        sx = SX[s]
        return ArmPath(s, [(0.0, hk(V(sx * 0.38, 0.22, 1.10), (sx * 0.2, 0.5, 0.8), (-sx * 0.3, 0.9, -0.3), (sx * 0.7, -0.4, -0.6), 16.0, 8.0, 10.0)),
                           (0.20, gripv(V(0, 0.20, 2.15), (sx * 0.9, -0.1, 0.4), (0, 0.3, 1.0), s, (sx * 0.7, -0.3, -0.6), 0.10, 4.0, 6.0, 30.0)),
                           (0.38, gripv(V(0, 0.20, 2.32), (sx * 0.9, -0.1, 0.4), (0, 0.3, 1.0), s, (sx * 0.7, -0.3, -0.6), 0.05, 6.0, 6.0, 30.0)),
                           (catch, "G")],
                       gripfn=lambda t: th.grip(s, t), grip_iv=[(catch, 0.9)])
    Hl, Hr = hands("l"), hands("r")
    feet = jump_feet(0.82, 0.25, 0.30)
    pel = KV([(0.0, (0, 0.0, -0.16)), (0.08, (0, 0.0, 0.04)), (0.45, (0, 0.0, 0.07)), (0.70, (0, 0.0, 0.05)),
              (0.86, (0, 0.0, -0.18)), (0.90, (0, 0.0, -0.17))])
    pit = KS([(0.0, 12.0), (0.10, 2.0), (0.45, -4.0), (0.70, 6.0), (0.86, 18.0), (0.9, 16.0)])
    look = KS([(0.0, 0.0), (0.25, -16.0), (0.45, -18.0), (0.70, 0.0), (0.9, -2.0)])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        p = pit(t)
        P["pelr"] = (p, 0.0, 0.0)
        P["sp"] = spine(p * 0.8)
        P["look"] = (look(t), 0.0, 0.0)
        P["leg"] = {"l": feet["l"](t), "r": feet["r"](t)}
        P["arm"] = {"l": Hl(t), "r": Hr(t)}
        P["ball"] = ev(C, t)
        return P
    return Clip(fn, hold=lambda t: "lr" if t >= catch else "")


def clip_stumble():
    rf = foot_track("r", [(0.0, (-0.33, 0.02, 0.0, -12, 4, 1)), (0.06, (-0.38, 0.06, 0.02, -18, 0, 1)),
                          (0.14, (-0.52, 0.18, 0.0, -25, -10, 1)), (0.30, (-0.52, 0.18, 0.0, -25, -6, 1)),
                          (0.50, (-0.48, 0.15, 0.03, -20, 10, 0.5)), (0.62, (-0.36, 0.06, 0.0, -14, 0, 1)),
                          (0.8, (-0.34, 0.04, 0.0, -12, 2, 1))], kout=14.0)
    lf_t = KT([(0.0, (0.33, 0.06, 0.0, 12, 4, 1)), (0.10, (0.33, 0.06, 0.0, 12, 20, 1)), (0.30, (0.31, 0.04, 0.0, 18, 25, 1)),
               (0.55, (0.33, 0.06, 0.0, 12, 5, 1)), (0.8, (0.33, 0.06, 0.0, 12, 4, 1))])
    kin = KS([(0.0, 14.0), (0.12, -10.0), (0.35, -12.0), (0.6, 10.0), (0.8, 14.0)])
    # off balance: the right hand shoots down and out to brace (open palm facing the floor), then recovers
    R = ArmPath("r", [(0.0, hk((-0.55, 0.30, 0.90), (-0.5, 0.6, 0.0), (0.0, 0.5, 0.85), (-0.4, -0.6, -1.0), 14.0, 8.0, 20.0)),
                      (0.12, hk((-0.62, 0.34, 0.66), (-0.4, 0.85, -0.3), (0.0, 0.3, -1.0), (-0.5, -0.6, -0.4), 8.0, 6.0, 30.0)),
                      (0.26, hk((-0.62, 0.40, 0.50), (-0.35, 0.85, -0.4), (0.0, 0.35, -1.0), (-0.6, -0.6, -0.2), 0.0, 4.0, 35.0)),
                      (0.42, hk((-0.60, 0.40, 0.52), (-0.35, 0.85, -0.4), (0.0, 0.35, -1.0), (-0.6, -0.6, -0.2), 2.0, 4.0, 35.0)),
                      (0.56, hk((-0.60, 0.34, 0.64), (-0.4, 0.8, -0.4), (0.0, 0.3, -1.0), (-0.5, -0.6, -0.4), 10.0, 6.0, 25.0)),
                      (0.68, hk((-0.55, 0.30, 0.80), (-0.5, 0.6, 0.0), (0.0, 0.5, 0.85), (-0.4, -0.6, -1.0), 14.0, 8.0, 20.0)),
                      (0.80, hk((-0.55, 0.30, 0.88), (-0.5, 0.6, 0.0), (0.0, 0.5, 0.85), (-0.4, -0.6, -1.0), 14.0, 8.0, 20.0))])
    Lh = ArmPath("l", [(0.0, hk((0.40, 0.35, 1.40), (0.1, 0.25, 1.0), (-0.1, 1.0, -0.2), (0.8, -0.3, -0.6), 12.0, 8.0, 15.0)),
                       (0.15, hk((0.58, 0.15, 1.32), (0.8, 0.2, 0.5), (0.0, 1.0, 0.0), (0.4, -0.6, -0.8), 6.0, 6.0, 30.0)),
                       (0.35, hk((0.52, 0.12, 1.08), (0.8, 0.2, 0.0), (0.0, 1.0, 0.1), (0.4, -0.6, -0.8), 10.0, 6.0, 30.0)),
                       (0.80, hk((0.42, 0.30, 1.25), (0.2, 0.4, 0.9), (-0.1, 1.0, -0.3), (0.8, -0.3, -0.6), 14.0, 8.0, 15.0))],
                 space="chest")
    pel = KV([(0.0, (0, 0.0, -0.17)), (0.12, (-0.08, -0.02, -0.25)), (0.30, (-0.12, 0.02, -0.25)), (0.45, (-0.08, 0.0, -0.24)),
              (0.62, (-0.02, 0.0, -0.18)), (0.8, (0.0, 0.0, -0.16))])
    pelr = KT([(0.0, (15, 0, 0)), (0.12, (24, -12, -10)), (0.30, (38, -15, -15)), (0.45, (32, -10, -10)), (0.62, (20, -3, -4)),
               (0.8, (16, 0, 0))])
    spn = KT([(0.0, (8, 0, 0)), (0.12, (16, -10, -5)), (0.30, (30, -20, -10)), (0.45, (24, -12, -6)), (0.62, (12, -4, 0)),
              (0.8, (8, 0, 0))])
    look = KT([(0.0, (0, 0, 0)), (0.20, (14, -6, -12)), (0.45, (12, -4, -8)), (0.8, (0, 0, 0))])

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        P["hs"] = 0.7
        x, f, lift, yw, pitch, tf = lf_t(t)
        P["leg"] = {"l": foot_plant("l", x, f, yw, pitch, lift, tf, kout=kin(t)), "r": rf(t)}
        P["arm"] = {"l": Lh(t), "r": R(t)}
        return P
    return Clip(fn)


def clip_celebrate():
    L = 2.0

    def side(sx, pump):
        def k(t, w, d, n, pole, fc=85.0, tc=55.0):
            return (t, hk((sx * w[0], w[1], w[2]), (sx * d[0], d[1], d[2]), (sx * n[0], n[1], n[2]), (sx * pole[0], pole[1], pole[2]), fc, tc, 0.0))
        down = ((0.30, 0.10, 1.00), (0.0, 0.3, -1.0), (-1.0, 0.0, 0.0), (0.5, -1.0, -0.2))
        flex = ((0.50, 0.04, 1.93), (-0.1, 0.0, 1.0), (-1.0, 0.0, 0.0), (0.3, 0.0, -1.0))
        flex2 = ((0.48, -0.02, 1.90), (-0.1, 0.0, 1.0), (-1.0, 0.1, 0.0), (0.3, -0.3, -1.0))
        crab = ((0.13, 0.36, 1.06), (-0.7, 0.3, -0.6), (0.0, -1.0, 0.0), (1.0, 0.3, 0.2))
        keys = [k(0.0, *down), k(0.30, *flex), k(0.45, *flex2), k(0.56, *flex2)]
        if pump:
            chest_in = ((0.16, 0.22, 1.40), (-1.0, 0.0, 0.2), (0.0, -1.0, 0.0), (0.6, -0.4, -0.7))
            chest_out = ((0.22, 0.38, 1.42), (-1.0, 0.0, 0.2), (0.0, -1.0, 0.0), (0.6, -0.4, -0.7))
            keys += [k(0.66, *chest_in), k(0.74, *chest_out), k(0.82, *chest_in), k(0.92, *chest_out), k(1.10, *crab),
                     k(1.28, (0.30, 0.12, 1.30), (0.0, 0.2, 1.0), (-1.0, 0.0, 0.0), (0.5, -0.4, -0.8)),
                     k(1.40, (0.22, 0.12, 2.18), (0.0, 0.1, 1.0), (-1.0, 0.0, 0.0), (0.6, 0.2, -0.5)),
                     k(1.52, (0.26, 0.15, 1.92), (0.0, 0.1, 1.0), (-1.0, 0.0, 0.0), (0.6, 0.0, -0.7)),
                     k(1.64, (0.22, 0.12, 2.18), (0.0, 0.1, 1.0), (-1.0, 0.0, 0.0), (0.6, 0.2, -0.5)),
                     k(1.76, (0.27, 0.15, 1.90), (0.0, 0.1, 1.0), (-1.0, 0.0, 0.0), (0.6, 0.0, -0.7))]
        else:
            keys += [k(0.68, (0.36, 0.14, 1.12), (0.0, 0.4, -0.9), (-1.0, 0.0, 0.0), (0.8, -0.6, 0.0)),
                     k(0.92, (0.36, 0.14, 1.12), (0.0, 0.4, -0.9), (-1.0, 0.0, 0.0), (0.8, -0.6, 0.0)), k(1.10, *crab),
                     k(1.40, (0.32, 0.10, 1.02), (0.0, 0.3, -1.0), (-1.0, 0.0, 0.0), (0.5, -1.0, -0.2)),
                     k(1.76, (0.33, 0.12, 1.04), (0.0, 0.3, -1.0), (-1.0, 0.0, 0.0), (0.5, -1.0, -0.2))]
        return ArmPath("l" if sx > 0 else "r", keys, loop=L, space="chest")
    Lh, Rh = side(1.0, False), side(-1.0, True)
    spn = KT([(0.0, (2, 0, 0)), (0.30, (-6, 0, 0)), (0.45, (-9, 0, 0)), (0.66, (2, 0, 4)), (0.82, (0, 0, -4)), (1.10, (16, 0, 0)),
              (1.30, (2, 0, 0)), (1.40, (-4, 3, -4)), (1.76, (-2, 2, -4))], loop=L)
    look = KT([(0.0, (0, 0, 0)), (0.45, (-14, 0, 0)), (0.66, (4, 0, 6)), (1.10, (-10, 0, 0)), (1.50, (-12, 0, -8)),
               (1.80, (-6, 0, -4))], loop=L)
    pz = KS([(0.0, -0.06), (0.30, -0.03), (0.45, -0.05), (0.66, -0.06), (0.82, -0.08), (1.10, -0.14), (1.40, -0.04),
             (1.52, -0.07), (1.64, -0.04), (1.76, -0.07)], loop=L)
    feet = {"l": foot_plant("l", 0.24, 0.02, 12.0, kout=8.0), "r": foot_plant("r", -0.24, 0.02, -12.0, kout=8.0)}

    def fn(t):
        P = pose()
        P["pel"] = V(0.0, 0.0, pz(t))
        s = spn(t)
        P["pelr"] = (max(s[0], 0) * 0.5, 0.0, 0.0)
        P["sp"] = spine(*s)
        P["look"] = look(t)
        P["leg"] = dict(feet)
        P["arm"] = {"l": Lh(t), "r": Rh(t)}
        return P
    return Clip(fn)


FACTORIES = {
    "idle": clip_idle, "idle_ball": clip_idle_ball, "run": clip_run, "sprint": clip_sprint, "run_ball": clip_run_ball,
    "sprint_ball": clip_sprint_ball, "defense": clip_defense, "defense_move": clip_defense_move, "jumpshot": clip_jumpshot,
    "layup": clip_layup, "dunk": clip_dunk, "alleyoop": clip_alleyoop, "eurostep": clip_eurostep, "crossover": clip_crossover,
    "spin": clip_spin, "stepback": clip_stepback, "pass": clip_pass, "steal": clip_steal, "block": clip_block,
    "rebound": clip_rebound, "freethrow": clip_freethrow, "stumble": clip_stumble, "celebrate": clip_celebrate,
}


# =============================================================================================
# v3 Clip Factory (ANIM §4, §10; V3_DESIGN R7, R19, R20, WP-F)
#
# World-space footwork. A v3 clip is authored in the floor frame: the body root follows a path
# (translation d(t) on the floor + yaw psi(t)), planted feet are fixed points on the floor and swing
# feet travel between plants. Every frame the feet are re-expressed in the in-place body frame
# (root at the origin, facing forward), so a planted foot slides under the body at exactly the
# inverse root motion. For transitions the path comes from the shared server locomotion step
# (shared/movement.js stepMovement, run in Node), so the feet stick to the server path by
# construction (R7); the visual yaw curve is authored and ends on the server facing.
# =============================================================================================
FWD = Vector((0.0, -1.0, 0.0))           # body forward in Blender coordinates
RM_HZ = 20                                # root-motion export rate (ANIM §4.1)
REF_BODY = {"height": 2.0}


def rz(deg):
    return qa((0, 0, 1), deg)


def fwd_dir(deg):
    """Unit floor vector for a body-relative direction (0 = forward, +90 = the player's left)."""
    return rz(deg) @ FWD


def minjerk(u):
    u = min(max(u, 0.0), 1.0)
    return u * u * u * (10 - 15 * u + 6 * u * u)


def wrap180(a):
    return (a + 180.0) % 360.0 - 180.0


def flat(v):
    return Vector((v.x, v.y, 0.0))


class RootPath:
    """fn(t) -> (d, psi): root translation on the floor (Blender Vector, start frame) and yaw (deg,
    + = turned left). The in-place clip shows the body at the origin; floor points move by the
    inverse of this path."""

    def __init__(self, fn, src=None):
        self.fn, self.src = fn, src

    def to_local(self, pw, t):
        d, psi = self.fn(t)
        return rz(-psi) @ (pw - d)

    def to_world(self, pl, t):
        d, psi = self.fn(t)
        return d + rz(psi) @ pl

    def floor_vel(self, pl, t, h=1e-3):
        """Velocity (body frame) of the floor point that is at pl at time t."""
        w = self.to_world(pl, t)
        return (self.to_local(w, t + h) - self.to_local(w, t - h)) / (2 * h)

    def rm(self, length):
        """Root motion samples [t, dx, dz, dyaw] at RM_HZ in clip space (x = body left, z = forward,
        yaw in radians, + = turn left / CCW from above), cumulative from the clip start."""
        out = []
        n = int(math.floor(length * RM_HZ + 1e-9))
        ts = [i / RM_HZ for i in range(n + 1)]
        if length - ts[-1] > 1e-9:
            ts.append(length)          # the last row is always the clip end (lengths off the 20 Hz grid)
        for t in ts:
            d, psi = self.fn(t)
            out.append([round(t, 3), round(d.x, 4), round(-d.y, 4), round(psi * D2R, 4)])
        return out


STATIC_ROOT = RootPath(lambda t: (Vector((0.0, 0.0, 0.0)), 0.0))


def linear_root(v, dir_deg):
    m = fwd_dir(dir_deg) * v
    return RootPath(lambda t: (m * t, 0.0))


# ---------------------------------------------------------------------------------------------
# Server locomotion profiles (R7): shared/movement.js stepMovement run in Node at the server tick
# ---------------------------------------------------------------------------------------------
RM_SIM_JS = r"""
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
const [root, inFile, outFile] = process.argv.slice(2);
const M = await import(pathToFileURL(path.join(root, 'shared', 'movement.js')).href);
const C = await import(pathToFileURL(path.join(root, 'shared', 'constants.js')).href);
const SC = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const D2R = Math.PI / 180;
const out = {};
// Dribble-move root motion (R7, GP §7.4): velocity(u) = fwdProfile(u) along the start heading +
// latDisp·π/(2·dur)·sin(πu) toward the off hand (+x for a right-hand move). shared/movement.js
// moveVelocity() is used when it exists and agrees with the GP §7.4 signs; tests/anim/bakeqa.test.mjs
// runs the same code.
function gp74(def, dur, v0, u) {
  const f = def.fwd || { k: 'stop' };
  let fwd = 0;
  if (f.k === 'v0') fwd = f.v * v0;
  else if (f.k === 'decel') { const a = Math.min(1, u / 0.45), e = a * a * (3 - 2 * a); fwd = v0 * (1 + (f.v - 1) * e); }
  else if (f.k === 'm') fwd = (f.v * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  const L = def.latDisp || 0;
  const lat = def.latReturn ? (L * Math.PI / dur) * Math.sin(2 * Math.PI * u) : (L * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  return [lat, fwd];
}
function shared(id, def, dur, v0, u) {
  if (typeof M.moveVelocity !== 'function') return null;
  try {
    const o = { vx: NaN, vz: NaN };
    const r = M.moveVelocity({ id, def, dur, v0, hdg0: 0, latSign: 1, t: u * dur, u }, u, o);
    const vx = r && Number.isFinite(r.vx) ? r.vx : Array.isArray(r) ? r[0] : o.vx;
    const vz = r && Number.isFinite(r.vz) ? r.vz : Array.isArray(r) ? r[1] : o.vz;
    return Number.isFinite(vx) && Number.isFinite(vz) ? [vx, vz] : null;
  } catch { return null; }
}
function moveProfile() {
  const d = C.MOVES.cross, a = shared('cross', d, d.dur, 2, 0.5), b = gp74(d, d.dur, 2, 0.5);
  return a && Math.sign(a[0]) === Math.sign(b[0]) && Math.sign(a[1]) === Math.sign(b[1]) ? 'moveVelocity' : 'gp74';
}
const PROFILE = moveProfile();
function simMove(s) {
  const def = C.MOVES[s.move], dur = def.dur, v0 = s.v0 || 0, dt = C.DT;
  const n = Math.ceil(s.dur / dt) + 1, rows = [];
  let x = 0, z = 0;
  for (let i = 0; i < n; i++) {
    rows.push([+(i * dt).toFixed(6), x, z, 0, 0, 'move']);
    const u = Math.min(1, ((i + 1) * dt) / dur);
    const v = (PROFILE === 'moveVelocity' && shared(s.move, def, dur, v0, u)) || gp74(def, dur, v0, u);
    x += v[0] * dt; z += v[1] * dt;
  }
  return { dt, rows, profile: PROFILE, mdur: dur };
}
for (const [name, s] of Object.entries(SC)) {
  if (s.move) { out[name] = simMove(s); continue; }
  const p = { x: 0, z: 0, y: 0, vy: 0, facing: 0, height: s.height || 2.0, r: { ...(s.r || {}) }, hasBall: !!s.ball, gas: 1, tank: 1, burst: 3 };
  const a0 = (s.init && s.init.dir || 0) * D2R, v0 = (s.init && s.init.spd) || 0;
  p.vx = Math.sin(a0) * v0; p.vz = Math.cos(a0) * v0;
  if (s.init && s.init.vel) { p.vx = s.init.vel[0]; p.vz = s.init.vel[1]; }
  M.initLoco(p);
  if (s.init && s.init.mode) p.mode = s.init.mode;
  const dt = C.DT, n = Math.ceil(s.dur / dt) + 1, rows = [];
  for (let i = 0; i < n; i++) {
    rows.push([+(i * dt).toFixed(6), p.x, p.z, p.hdg, p.spd, p.mode]);
    let k = s.stick[0];
    for (const kk of s.stick) if (kk[0] <= i * dt + 1e-9) k = kk;
    const [, ang, mag, sprint, lt] = k;
    const inp = { mx: Math.sin(ang * D2R) * mag, mz: Math.cos(ang * D2R) * mag, sprint: !!sprint, lt: !!lt };
    const ctx = s.target ? { target: { x: s.target[0], z: s.target[1] } } : {};
    M.stepMovement(p, inp, ctx, dt);
  }
  out[name] = { dt, rows };
}
fs.writeFileSync(outFile, JSON.stringify({ loco: C.GP.LOCO, stance: C.GP.STANCE, moves: C.MOVES, shots: C.SHOTS, shot: C.GP.SHOT, ft: C.GP.FT, out }));
"""

# Scenario per transition clip: start at the origin facing +z (heading 0); stick keys
# [t, angle (deg, + = left of the start facing), magnitude, sprint, lt]. r = ratings of the
# reference body (speed 45 -> jog top 4.4 m/s = run_f, so carves/plants enter at run_f speed).
RM_SCENARIOS = {
    "start_f": dict(dur=1.0, r={"speed": 75}, init={}, stick=[[0, 0, 1, 0, 0]]),
    "start_r90": dict(dur=1.0, r={"speed": 75}, init={}, stick=[[0, -90, 1, 0, 0]]),
    "start_r180": dict(dur=1.1, r={"speed": 75}, init={}, stick=[[0, -179.9, 1, 0, 0]]),
    "stop_jog_rf": dict(dur=1.0, r={"speed": 75}, init={"spd": 3.0}, stick=[[0, 0, 0, 0, 0]]),
    "stop_sprint_rf": dict(dur=1.2, r={"speed": 75}, init={"spd": 5.6}, stick=[[0, 0, 0, 0, 0]]),
    "plant_45_r": dict(dur=0.8, r={"speed": 45}, init={"spd": 4.4}, stick=[[0, -45, 1, 0, 0]]),
    "plant_90_r": dict(dur=0.8, r={"speed": 45}, init={"spd": 4.4}, stick=[[0, -90, 1, 0, 0]]),
    "plant_135_r": dict(dur=0.9, r={"speed": 45}, init={"spd": 4.4}, stick=[[0, -135, 1, 0, 0]]),
    "plant_180_r": dict(dur=0.9, r={"speed": 45}, init={"spd": 4.4}, stick=[[0, -179.9, 1, 0, 0]]),
    # Lockstance sliding right at 2.5 m/s, LT released with RT held and the stick back-right:
    # stepMovement enters the hip turn (GP.STANCE.HIPTURN_T), then relaunches toward the stick.
    "df_hipturn_r": dict(dur=0.8, r={"speed": 75}, init={"vel": [-2.5, 0.0], "mode": "stance"}, target=[0.0, 3.0],
                         stick=[[0, -120, 1, 1, 0]]),
}
RM_DATA = {}
GPC = {}       # shared/constants.js tables read by the harness (MOVES, SHOTS, GP.SHOT, GP.FT, GP.LOCO)


def run_rm_sim():
    """Runs every scenario through shared/movement.js; fills RM_DATA."""
    os.makedirs(TMP, exist_ok=True)
    js = os.path.join(TMP, "rm_sim.mjs")
    fin, fout = os.path.join(TMP, "rm_in.json"), os.path.join(TMP, "rm_out.json")
    with open(js, "w") as fh:
        fh.write(RM_SIM_JS)
    with open(fin, "w") as fh:
        json.dump(RM_SCENARIOS, fh)
    node = find_node()
    if not node:
        raise RuntimeError("player_anims: Node is required to sample the server locomotion (shared/movement.js)")
    r = subprocess.run([node, js, ROOT, fin, fout], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("rm sim failed:\n" + r.stdout + r.stderr)
    with open(fout) as fh:
        data = json.load(fh)
    RM_DATA.clear()
    RM_DATA.update(data["out"])
    GPC.clear()
    GPC.update({k: data[k] for k in ("loco", "stance", "moves", "shots", "shot", "ft")})
    print(f"anims v3: sampled {len(RM_DATA)} locomotion profiles from shared/movement.js")


def sim_root(name, yaw_keys=None, yaw_mode="keys"):
    """Root path from a server scenario. Translation = the server body path (linear between ticks,
    extrapolated with the end velocities). Yaw: authored keys (deg) or the server heading."""
    rows = RM_DATA[name]["rows"]
    dt = RM_DATA[name]["dt"]
    T = np.array([r[0] for r in rows])
    X = np.array([r[1] for r in rows])
    Z = np.array([r[2] for r in rows])
    H = np.unwrap(np.array([r[3] for r in rows])) / D2R
    H -= H[0]
    v0 = np.array([X[1] - X[0], Z[1] - Z[0]]) / dt
    v1 = np.array([X[-1] - X[-2], Z[-1] - Z[-2]]) / dt
    yk = KS(yaw_keys) if yaw_keys else None

    def fn(t):
        if t < 0:
            x, z = X[0] + v0[0] * t, Z[0] + v0[1] * t
        elif t > T[-1]:
            x, z = X[-1] + v1[0] * (t - T[-1]), Z[-1] + v1[1] * (t - T[-1])
        else:
            x, z = float(np.interp(t, T, X)), float(np.interp(t, T, Z))
        if yaw_mode == "heading":
            psi = float(np.interp(min(max(t, 0.0), T[-1]), T, H))
        else:
            psi = yk(t) if yk else 0.0
        # server: +x = body left, +z = forward  ->  Blender (x, -z)
        return Vector((x, -z, 0.0)), psi
    return RootPath(fn, src=name)


def sim_heading_end(name, t):
    rows = RM_DATA[name]["rows"]
    T = np.array([r[0] for r in rows])
    H = np.unwrap(np.array([r[3] for r in rows])) / D2R
    return float(np.interp(t, T, H - H[0]))


# ---------------------------------------------------------------------------------------------
# Footwork: plants (fixed on the floor) and swings, re-expressed in the in-place body frame
# ---------------------------------------------------------------------------------------------
def ball_off(side):
    """Ball-of-foot point relative to the ankle ground point of a flat foot at yaw 0 (floor xy)."""
    g = FOOT[side]
    return flat(g["B0"] - g["G0"])


class Plant:
    """One foot on the floor from t0 to t1. pos = floor point of the ankle (anchor 'ankle') or of
    the ball of the foot (anchor 'ball': the foot may pivot on it). yaw(u) world deg; pitch(u) deg
    (+ heel up about the ball, - toes up about the heel); u = 0..1 across the stance."""

    def __init__(self, side, t0, t1, pos, yaw, pitch, anchor="ankle", toeflat=1.0, kout=6.0, swing=None):
        self.side, self.t0, self.t1, self.pos, self.anchor = side, t0, t1, flat(pos), anchor
        # yaw / pitch: constant, f(u), or a list of (clip time s, deg) keys (Wave 2: heel strikes and
        # push-offs keyed in clip time, so a plant that started long before the clip keeps its pose)
        yaw, pitch = (self._timed(v) if isinstance(v, list) else v for v in (yaw, pitch))
        self.yawf = yaw if callable(yaw) else (lambda u, y=yaw: y)
        self.pitchf = pitch if callable(pitch) else (lambda u, p=pitch: p)
        self.toeflat, self.kout = toeflat, kout
        self.swing = swing or {}

    def _timed(self, keys):
        tr = KS(keys)
        t0, t1 = self.t0, self.t1
        return lambda u: tr(t0 + u * (t1 - t0))

    def u(self, t):
        return 0.0 if self.t1 <= self.t0 else min(max((t - self.t0) / (self.t1 - self.t0), 0.0), 1.0)

    def G(self, u):
        if self.anchor == "ball":
            return self.pos - rz(self.yawf(u)) @ ball_off(self.side)
        return self.pos


class Footwork:
    def __init__(self, plants, root):
        self.root = root
        self.ps = {s: sorted([p for p in plants if p.side == s], key=lambda p: p.t0) for s in SX}

    def state(self, s, t):
        ps = self.ps[s]
        for p in ps:
            if p.t0 - 1e-9 <= t <= p.t1 + 1e-9:
                u = p.u(t)
                return p.G(u), p.yawf(u), p.pitchf(u), 0.0, p.toeflat, p.kout, True
        prev = [p for p in ps if p.t1 < t]
        nxt = [p for p in ps if p.t0 > t]
        if not prev:
            p = nxt[0]
            return p.G(0.0), p.yawf(0.0), p.pitchf(0.0), 0.0, p.toeflat, p.kout, True
        if not nxt:
            p = prev[-1]
            return p.G(1.0), p.yawf(1.0), p.pitchf(1.0), 0.0, p.toeflat, p.kout, True
        a, b = prev[-1], nxt[0]
        u = (t - a.t1) / (b.t0 - a.t1)
        sw = b.swing
        s_ = minjerk(u)
        G = a.G(1.0).lerp(b.G(0.0), s_)
        if "bulge" in sw:
            G = G + flat(sw["bulge"]) * math.sin(math.pi * u)
        ya, yb = a.yawf(1.0), b.yawf(0.0)
        yaw = ya + wrap180(yb - ya) * s_
        pa, pb = a.pitchf(1.0), b.pitchf(0.0)
        pk = sw.get("pk", [(0.35, max(pa, 20.0)), (0.8, 4.0)])
        pitch = KS([(0.0, pa)] + list(pk) + [(1.0, pb)])(u)
        h = sw.get("h", 0.08)
        lift = h * (16.0 * u * u * (1 - u) * (1 - u)) ** sw.get("shape", 0.8)
        return G, yaw, pitch, lift, 1.0 - 0.7 * math.sin(math.pi * u), b.kout, False

    def planted(self, s, t):
        return self.state(s, t)[6]

    def leg(self, s, t):
        G, yaw, pitch, lift, tf, kout, _ = self.state(s, t)
        d, psi = self.root.fn(t)
        g = rz(-psi) @ (G - d)
        return foot_plant(s, g.x, -g.y, yaw - psi, pitch, lift, tf, 0.0, kout)


def plan(root, side, t0, t1, lat, fo, at=None, yaw=0.0, follow=0.0, anchor="ankle", pitch=0.0, toeflat=1.0,
         kout=6.0, swing=None, along=None):
    """A plant placed relative to the body at time `at` (default mid-stance): lat = sideways from
    the body centre toward the foot's own side, fo = forward (body frame, m); yaw = foot yaw
    relative to the body at `at` (+ = left). follow = fraction of the body's later yaw the planted
    foot follows (a pivot; use anchor='ball'). along = optional travel unit vector (floor) that
    replaces the body-forward axis for fo (directional gaits)."""
    sx = SX[side]
    at = 0.5 * (t0 + t1) if at is None else at
    d, psi = root.fn(at)
    off = rz(psi) @ Vector((sx * lat, -fo, 0.0)) if along is None else (rz(psi) @ Vector((sx * lat, 0.0, 0.0)) + along * fo)
    G = flat(d + off)
    y0 = psi + yaw
    if follow:
        def yawf(u, y0=y0, at=at):
            return y0 + follow * (root.fn(t0 + u * (t1 - t0))[1] - root.fn(at)[1])
    else:
        yawf = y0
    if anchor == "ball":
        # the ball point of the flat foot at (G, y0); the foot pivots on it
        G = G + rz(yawf(0.0) if callable(yawf) else y0) @ ball_off(side)
    return Plant(side, t0, t1, G, yawf, pitch, anchor=anchor, toeflat=toeflat, kout=kout, swing=swing)


def pitch_keys(keys):
    tr = KS(keys)
    return lambda u: tr(u)


ST_FWD = lambda hs, to: pitch_keys([(0.0, hs), (0.18, 0.0), (0.55, 0.0), (1.0, to)])  # noqa: E731
ST_BACK = pitch_keys([(0.0, 16.0), (0.3, 0.0), (0.7, 0.0), (1.0, 10.0)])
ST_SIDE = lambda to: pitch_keys([(0.0, 8.0), (0.25, 0.0), (0.6, 0.0), (1.0, to)])  # noqa: E731
ST_BALLS = lambda a, b: pitch_keys([(0.0, a), (0.3, 4.0), (0.7, 4.0), (1.0, b)])  # noqa: E731


def pump_arm(s, ph, amp, lift=0.0, fwd=None, back=None, out=0.0, fc=45.0):
    """Running arm swing in chest space; ph = 0 -> this arm fully forward, 0.5 -> back; amp 0..1
    blends from a relaxed hang to the full run swing."""
    sx = SX[s]
    u = 0.5 + 0.5 * math.cos(2 * math.pi * ph)
    f = tov(fwd or (sx * 0.14, 0.30, 1.22))
    b = tov(back or (sx * 0.27, -0.24, 1.04))
    w_run = b.lerp(f, u) + Vector((0, 0, 1)) * 0.03 * math.sin(2 * math.pi * ph) + Vector((sx * out, 0, 0))
    hang = V(sx * 0.285, 0.05, 0.985)
    w = hang.lerp(w_run, amp) + Vector((0, 0, lift))
    pole = V(sx * 0.6, -0.8, -0.5).lerp(V(sx * 0.45, -1.0, -0.2), 1.0 - amp)
    return dict(w=w, pole=pole, wr=(8.0, 0.0, 0.0), fc=28.0 + (fc - 28.0) * amp, tc=14.0 + 14.0 * amp, ta=0.0,
                space="chest")


def guard_arms(t, T, wide=1.0, high=0.0, a=0.03):
    """Lockstance arms: both hands out and active (ANIM §3.7)."""
    ph = 2 * math.pi * t / T
    out = {}
    for s, sx in SX.items():
        out[s] = dict(w=V(sx * (0.48 + 0.22 * wide), 0.22 + 0.12 * high, 1.10 + 0.32 * high + a * math.sin(ph + (0 if s == "l" else 2.0))),
                      pole=V(sx * 0.3, -0.6, -1.0), d=V(sx * 0.7, 0.4 + 0.3 * high, 0.3 + 0.7 * high),
                      n=V(-sx * 0.1, 1.0, 0.1), fc=14.0 + 4 * math.sin(3 * ph), tc=8.0, ta=25.0, space="world")
    return out


def upper(P, pitch, lean, yaw, sp_pitch=None, sp_yaw=None, look=(2.0, 0.0, 0.0)):
    P["pelr"] = (pitch, lean, yaw)
    P["sp"] = spine(pitch * 0.6 if sp_pitch is None else sp_pitch, -lean * 0.9, -yaw if sp_yaw is None else sp_yaw)
    P["look"] = look


# ---------------------------------------------------------------------------------------------
# Directional gaits and stance slides (ANIM §3.2-§3.4, §3.7, §10.4)
# ---------------------------------------------------------------------------------------------
def gait_plants(root, T, v, dir_deg, duty, lat, fo, feet_yaw, toe_out, stance, swing, kout=4.0, cycles=range(-2, 4)):
    """Two alternating steps per cycle: left touches down at 0, right at T/2."""
    m = fwd_dir(dir_deg)
    ul = rz(90) @ m
    if ul.x < -1e-6:
        ul = -ul
    plants = []
    for c in cycles:
        for s, ts in (("l", 0.0), ("r", T / 2)):
            t0 = ts + c * T
            tm = t0 + duty / 2
            G = flat(root.fn(tm)[0] + ul * (SX[s] * lat) + m * fo)
            plants.append(Plant(s, t0, t0 + duty, G, feet_yaw + SX[s] * toe_out, stance, kout=kout, swing=dict(swing)))
    return plants


def hip_yaw_for(dir_deg, k=0.35):
    return k * dir_deg if abs(dir_deg) <= 90 else k * (dir_deg - math.copysign(180.0, dir_deg))


def clip_gait(T, v, dir_deg, duty, lat, fo, style="fwd", lift=0.10, sw_pitch=45.0, toe_off=40.0, heel=-10.0,
              pel=-0.04, amp=0.02, flight=True, pitch=5.0, arm_amp=0.8, hip_k=0.35, feet_k=1.15, toe_out=6.0,
              yaw_amp=5.0, lean_amp=2.5, sway=0.012, kout=4.0, arms=None, look=(2.0, 0.0, 0.0), extra=None):
    root = linear_root(v, dir_deg)
    hip = hip_yaw_for(dir_deg, hip_k)
    if style == "fwd":
        st = ST_FWD(heel, toe_off)
        sw = dict(h=lift, pk=[(0.35, sw_pitch), (0.8, 4.0)])
    elif style == "back":
        st = ST_BACK
        sw = dict(h=lift, pk=[(0.4, 18.0), (0.85, 20.0)])
    else:
        st = ST_SIDE(toe_off)
        sw = dict(h=lift, pk=[(0.4, sw_pitch), (0.85, 10.0)])
    plants = gait_plants(root, T, v, dir_deg, duty, lat, fo, hip * feet_k, toe_out, st, sw, kout=kout)
    fw = Footwork(plants, root)
    ml = duty / 2      # left mid-stance
    m = fwd_dir(dir_deg)
    ul = rz(90) @ m
    if ul.x < -1e-6:
        ul = -ul

    def fn(t):
        c2 = math.cos(4 * math.pi * (t - ml) / T)
        c1 = math.cos(2 * math.pi * (t - ml) / T)
        z = pel - amp * c2 if flight else pel + amp * c2
        P = pose()
        P["pel"] = Vector((0, 0, z)) + ul * (sway * c1)
        yaw = -yaw_amp * math.cos(2 * math.pi * t / T)
        lean = -lean_amp * c1
        P["pelr"] = (pitch, lean, hip + yaw)
        P["sp"] = spine(pitch * 0.8, -lean * 0.9, -hip - 1.6 * yaw)
        P["look"] = look
        P["leg"] = {"l": fw.leg("l", t), "r": fw.leg("r", t)}
        if arms:
            P["arm"] = arms(t)
        else:
            phr = t / T - 0.03
            P["arm"] = {"r": pump_arm("r", phr, arm_amp), "l": pump_arm("l", phr + 0.5, arm_amp)}
        if extra:
            extra(P, t)
        return P
    meta = dict(gait=None, dir=dir_deg, speed=v, sync={"lfd": 0.0, "rfd": round(T / 2, 3)})
    return Clip(fn, root=root, planted=fw.planted, meta=meta)


def clip_slide(T, v, dir_deg, lead, n_sub=2, lat=0.33, f_lead=-0.02, f_trail=0.08, yaw_lead=-14.0, yaw_trail=14.0,
               pel=-0.23, hip=0.0, pitch=16.0, lift=0.05, a=0.28, b=0.78, st=0.44, arms=None, high=0.0):
    """Lockstance push-step slide (stance_slide, ANIM §10.4): the lead foot steps out, the trail foot
    pushes and closes; feet never cross; a short flight between pushes. n_sub push-close pairs per
    loop. Sync anchors = the trail foot's touchdowns (one per half loop)."""
    root = linear_root(v, dir_deg)
    m = fwd_dir(dir_deg)
    Ts = T / n_sub
    trail = "l" if lead == "r" else "r"
    plants = []
    for k in range(-2 * n_sub, 3 * n_sub):
        ts = k * Ts
        for s, off, fo, yw in ((lead, a, f_lead, yaw_lead), (trail, b, f_trail, yaw_trail)):
            t0 = ts + off * Ts
            t1 = t0 + st * Ts
            tm = 0.5 * (t0 + t1)
            sgn = 1.0 if s == lead else -1.0
            G = flat(root.fn(tm)[0] + m * (sgn * lat) + FWD * fo)
            plants.append(Plant(s, t0, t1, G, yw, ST_BALLS(10.0, 24.0), kout=16.0,
                                swing=dict(h=lift, pk=[(0.4, 16.0), (0.85, 10.0)], shape=1.0)))
    fw = Footwork(plants, root)

    def fn(t):
        ph = 2 * math.pi * t / Ts
        P = pose()
        # rise a touch in the flights, sink on the pushes; the hips surge toward the lead foot
        P["pel"] = Vector((0, 0, pel + 0.012 * math.cos(ph - 2 * math.pi * (a + st / 2)))) + m * (0.025 * math.sin(ph))
        P["pelr"] = (pitch, 2.0 * math.sin(ph) * (1 if lead == "l" else -1), hip)
        P["sp"] = spine(12.0, -1.5 * math.sin(ph) * (1 if lead == "l" else -1), -hip)
        P["look"] = (0.0, 0.0, 0.0)
        P["leg"] = {"l": fw.leg("l", t), "r": fw.leg("r", t)}
        P["arm"] = arms(t) if arms else guard_arms(t, Ts, 1.0, high)
        return P
    t_trail = b * Ts
    meta = dict(dir=dir_deg, speed=v, sync={"lfd": round(t_trail, 3), "rfd": round(t_trail + T / 2, 3)},
                syncKind="anchor", steps=n_sub)
    return Clip(fn, root=root, planted=fw.planted, meta=meta)


def clip_walk_f():
    return clip_gait(1.10, 1.5, 0.0, 0.66, 0.095, -0.03, "fwd", lift=0.05, sw_pitch=22.0, toe_off=32.0, heel=-14.0,
                     pel=-0.015, amp=0.012, flight=False, pitch=2.0, arm_amp=0.35, yaw_amp=4.0, lean_amp=2.0,
                     sway=0.018, look=(1.0, 0.0, 0.0))


def clip_walk_r():
    # sideways walk with open hips: the trail (left) foot crosses in front
    return clip_gait(1.10, 1.2, -90.0, 0.66, 0.10, 0.0, "side", lift=0.05, sw_pitch=14.0, toe_off=18.0,
                     pel=-0.03, amp=0.010, flight=False, pitch=3.0, arm_amp=0.18, hip_k=0.35, feet_k=1.3,
                     yaw_amp=2.0, lean_amp=1.5, sway=0.0, look=(1.0, 0.0, 0.0))


def clip_walk_b():
    return clip_gait(1.20, 1.2, 180.0, 0.70, 0.11, 0.02, "back", lift=0.045, pel=-0.03, amp=0.010, flight=False,
                     pitch=-1.0, arm_amp=0.22, yaw_amp=3.0, lean_amp=1.5, sway=0.014, look=(1.0, 0.0, 0.0))


def clip_jog_f():
    return clip_gait(0.84, 3.0, 0.0, 0.28, 0.095, -0.08, "fwd", lift=0.11, sw_pitch=48.0, toe_off=42.0, heel=-8.0,
                     pel=-0.045, amp=0.020, pitch=5.0, arm_amp=0.70)


def clip_jog_fr():
    return clip_gait(0.84, 3.0, -45.0, 0.28, 0.095, -0.07, "fwd", lift=0.11, sw_pitch=45.0, toe_off=38.0, heel=-6.0,
                     pel=-0.05, amp=0.020, pitch=5.0, arm_amp=0.60, hip_k=25.0 / 45.0, feet_k=1.0)


def clip_jog_r():
    # crossover-step strafe: hips open 31.5 deg toward travel, the left foot crosses in front
    return clip_gait(0.80, 2.8, -90.0, 0.26, 0.10, -0.03, "side", lift=0.09, sw_pitch=30.0, toe_off=30.0,
                     pel=-0.06, amp=0.018, pitch=6.0, arm_amp=0.40, hip_k=0.35, feet_k=1.3, yaw_amp=3.0,
                     lean_amp=2.0, sway=0.0)


def clip_jog_br():
    return clip_gait(0.80, 2.6, -135.0, 0.26, 0.11, 0.0, "back", lift=0.08, pel=-0.06, amp=0.016, pitch=4.0,
                     arm_amp=0.35, hip_k=0.35, feet_k=1.0, yaw_amp=3.0, lean_amp=2.0, sway=0.01)


def clip_jog_b():
    return clip_gait(0.80, 2.6, 180.0, 0.26, 0.11, 0.0, "back", lift=0.08, pel=-0.06, amp=0.016, pitch=2.0,
                     arm_amp=0.40, yaw_amp=4.0, lean_amp=2.0, sway=0.012)


def clip_run_f():
    # R19: re-authored at 4.4 m/s (run_f), same 0.72 s cycle; mid-stance kept at -0.134 m
    c = clip_run(gait_run(4.4, 0.262))
    c.root = linear_root(4.4, 0.0)
    g = c.gait
    c.planted = lambda s, t: g.stance_u(s, t) is not None
    c.meta = dict(dir=0.0, speed=4.4, sync={"lfd": round(g.td["l"], 3), "rfd": round(g.td["r"], 3)})
    return c


def clip_sprint_f():
    # R19: re-authored at 5.6 m/s (sprint_f, chosen by the gas flag), same 0.60 s cycle
    c = clip_sprint(gait_sprint(5.6, 0.138, SPR_SW_V3))
    c.root = linear_root(5.6, 0.0)
    g = c.gait
    c.planted = lambda s, t: g.stance_u(s, t) is not None
    c.meta = dict(dir=0.0, speed=5.6, sync={"lfd": round(g.td["l"], 3), "rfd": round(g.td["r"], 3)})
    return c


def clip_df_stance():
    c = clip_defense()
    fn0 = c.fn

    def fn(t):
        # v2 defense pose, with the wide (right) hand pulled 4.5 cm in so the arm keeps a soft elbow
        # once the v3 pelvis fit lowers the hips
        P = fn0(t)
        P["arm"]["r"] = dict(P["arm"]["r"], w=P["arm"]["r"]["w"] + Vector((0.045, 0.0, 0.0)))
        return P
    c.fn = fn
    c.root = STATIC_ROOT
    c.planted = lambda s, t: True
    c.meta = dict(dir=0.0, speed=0.0)
    return c


def clip_df_slide_r():
    return clip_slide(0.50, 3.4, -90.0, "r", n_sub=2, lat=0.30, pel=-0.235)


def clip_df_drop_r():
    # drop-step slide back-right: right hip opened 30 deg, steps along the diagonal
    return clip_slide(0.55, 2.8, -135.0, "r", n_sub=2, lat=0.28, f_lead=0.0, f_trail=0.06, yaw_lead=-40.0,
                      yaw_trail=-6.0, pel=-0.22, hip=-28.0, arms=lambda t: guard_arms(t, 0.275, 0.72, 0.0))


def clip_df_back():
    def arms(t):
        return guard_arms(t, 0.30, 0.8, 0.2)
    return clip_gait(0.60, 2.4, 180.0, 0.17, 0.26, 0.0, "back", lift=0.05, pel=-0.20, amp=0.010, pitch=16.0,
                     arm_amp=0.0, yaw_amp=2.0, lean_amp=1.5, sway=0.0, toe_out=14.0, kout=14.0, arms=arms,
                     look=(0.0, 0.0, 0.0))


def clip_df_press():
    def arms(t):
        return guard_arms(t, 0.5, 0.5, 1.0, a=0.04)
    return clip_gait(1.00, 1.0, 0.0, 0.62, 0.28, 0.0, "fwd", lift=0.04, sw_pitch=12.0, toe_off=16.0, heel=-4.0,
                     pel=-0.18, amp=0.008, flight=False, pitch=14.0, arm_amp=0.0, yaw_amp=2.0, lean_amp=2.0,
                     sway=0.02, toe_out=14.0, kout=14.0, arms=arms, look=(0.0, 0.0, 0.0))


# ---------------------------------------------------------------------------------------------
# Idles, air and landings
# ---------------------------------------------------------------------------------------------
IDLE_FEET = {"l": (0.165, 0.035, 9.0), "r": (-0.165, -0.02, -10.0)}


def idle_plants(root, t0=-9.0, t1=99.0, scale=1.0):
    return [Plant(s, t0, t1, V(x * scale, f, 0), y, 0.0, kout=5.0) for s, (x, f, y) in IDLE_FEET.items()]


def clip_idle_v3():
    c = clip_idle()
    c.root = STATIC_ROOT
    c.planted = lambda s, t: True
    c.meta = dict(speed=0.0)
    return c


def clip_idle_b():
    L = 3.0
    shift = KS([(0.0, 0.0), (0.9, 1.0), (2.2, 1.0), (3.0, 0.0)], loop=L)   # weight onto the left leg and back
    look = KS([(0.0, 0.0), (0.55, 24.0), (1.0, 18.0), (1.35, 0.0), (2.3, -20.0), (2.7, -16.0), (3.0, 0.0)], loop=L)
    tug = KS([(0.0, 0.0), (1.30, 0.0), (1.55, 1.0), (1.85, 1.0), (2.15, 0.0), (3.0, 0.0)])
    pull = KS([(0.0, 0.0), (1.55, 0.0), (1.70, 1.0), (1.85, 0.2), (3.0, 0.0)])
    feet = {"l": foot_plant("l", 0.17, 0.04, 9.0, kout=5.0), "r": foot_plant("r", -0.17, -0.02, -10.0, kout=5.0)}

    def fn(t):
        ph = 2 * math.pi * t / L
        br = 0.5 - 0.5 * math.cos(4 * ph)
        w = shift(t)
        P = pose()
        P["pel"] = V(0.035 * (w - 0.5), 0.0, -0.03 - 0.008 * w + 0.004 * math.sin(4 * ph))
        P["pelr"] = (2.0, -3.0 * (w - 0.5), 4.0 * (w - 0.5))
        P["sp"] = ((1.0, 2.2 * (w - 0.5), -2.0 * (w - 0.5)), (1.4 + 0.6 * br, 1.2 * (w - 0.5), -1.5 * (w - 0.5)),
                   (-1.4 - 1.6 * br, 0.6 * (w - 0.5), -1.0 * (w - 0.5)))
        P["clav"] = {"l": (1.5 * br, 0.0), "r": (1.5 * br, 0.0)}
        P["look"] = (-0.5 - 0.8 * br + 6.0 * tug(t), 0.0, look(t))
        P["leg"] = dict(feet)
        k = tug(t)
        hang = arm_hang("r", -0.01 * math.sin(ph), 0.004 * br)
        grab = V(-0.215, 0.07 - 0.03 * pull(t), 1.075 - 0.03 * pull(t))
        P["arm"] = {"l": arm_hang("l", 0.01 * math.sin(ph), 0.004 * br),
                    "r": dict(w=hang["w"].lerp(grab, k), pole=hang["pole"].lerp(V(-0.9, -0.5, -0.1), k),
                              wr=(6.0 + 30.0 * k, 0.0, 10.0 * k), fc=28.0 + 40.0 * k, tc=14.0 + 20.0 * k, ta=0.0,
                              space="chest")}
        return P
    return Clip(fn, root=STATIC_ROOT, planted=lambda s, t: True, meta=dict(speed=0.0))


def clip_idle_tired():
    L = 2.4
    feet = {"l": foot_plant("l", 0.22, 0.02, 12.0, kout=10.0), "r": foot_plant("r", -0.22, 0.00, -12.0, kout=10.0)}

    def fn(t):
        b = 0.5 - 0.5 * math.cos(4 * math.pi * t / L)     # two deep breaths per loop
        P = pose()
        P["pel"] = V(0.0, -0.02, -0.20 + 0.006 * b)
        P["pelr"] = (36.0, 0.0, 0.0)
        P["sp"] = spine(40.0 - 4.0 * b, 0.0, 0.0)
        P["clav"] = {"l": (3.0 * b, 2.0), "r": (3.0 * b, 2.0)}
        P["look"] = (28.0 - 3.0 * b, 0.0, 3.0 * math.sin(2 * math.pi * t / L))
        P["leg"] = dict(feet)
        arms = {}
        for s, sx in SX.items():
            arms[s] = dict(w=V(sx * 0.17, 0.36, 0.60 + 0.006 * b), pole=V(sx * 0.9, 0.2, 0.3), d=V(-sx * 0.25, 0.35, -1.0),
                           n=V(sx * 0.05, -0.55, -0.85), fc=38.0, tc=16.0, ta=12.0, space="world")
        P["arm"] = arms
        return P
    return Clip(fn, root=STATIC_ROOT, planted=lambda s, t: True, meta=dict(speed=0.0))


def clip_air():
    # sampled by vertical velocity (ANIM §5.4): 0 = rising just after take-off, 0.30 = apex,
    # 0.60 = falling, legs reaching for the floor. The server owns the height.
    L = 0.6
    lift = KS([(0.0, 0.10), (0.30, 0.30), (0.6, 0.14)])
    pitch = KS([(0.0, 40.0), (0.30, 18.0), (0.6, 22.0)])
    fwd = KS([(0.0, -0.06), (0.30, 0.10), (0.6, 0.04)])
    arm_up = KS([(0.0, 0.9), (0.30, 0.55), (0.6, 0.15)])

    def fn(t):
        P = pose()
        P["pel"] = V(0.0, 0.0, -0.02)
        P["pelr"] = (4.0 + 6.0 * smoothstep(0.2, 0.5, t), 0.0, 0.0)
        P["sp"] = spine(3.0, 0.0, 0.0)
        P["look"] = (0.0, 0.0, 0.0)
        a = arm_up(t)
        legs = {}
        for s, sx in SX.items():
            off = 0.03 if s == "l" else -0.03
            legs[s] = foot_plant(s, sx * 0.14, fwd(t) + off, sx * 8.0, pitch(t), lift(t) + (0.03 if s == "l" else 0.0), 0.0,
                                 kout=8.0)
            legs[s]["toe"] = toe_floor(s, legs[s]["A"], legs[s]["Q"], 12.0)
        P["leg"] = legs
        P["arm"] = {s: dict(w=V(sx * (0.36 + 0.10 * (1 - a)), 0.16, 1.08 + 0.34 * a), pole=V(sx * 0.7, -0.4, -0.6),
                            wr=(10.0, 0.0, 0.0), fc=24.0, tc=14.0, ta=0.0, space="chest") for s, sx in SX.items()}
        return P
    return Clip(fn, root=STATIC_ROOT, planted=lambda s, t: False, meta=dict(sampleBy="vy", vyRange=[3.5, -3.5]))


def land_clip(L, dip, t_dip, arms_out, wide, one=None, t_second=0.12):
    """Two-foot (or one-foot first) landing: toes first, heels down, pelvis absorbs."""
    pel = KS([(0.0, -0.02), (t_dip, -dip), (L, -0.035)])
    pit = KS([(0.0, 4.0), (t_dip, 8.0 + 60.0 * dip), (L, 3.0)])
    arm = KS([(0.0, 1.0), (t_dip * 1.2, 0.8), (L, 0.0)])

    def fn(t):
        P = pose()
        P["pel"] = V(0.0, 0.0, pel(t))
        lean = 0.0
        if one:
            lean = (6.0 if one == "l" else -6.0) * (1.0 - smoothstep(0.0, t_second + 0.08, t))
        P["pelr"] = (pit(t), lean, 0.0)
        P["sp"] = spine(pit(t) * 0.7, -lean, 0.0)
        P["look"] = (2.0, 0.0, 0.0)
        legs = {}
        for s, sx in SX.items():
            x, f, y = IDLE_FEET[s]
            t_on = 0.0 if (one is None or s == one) else t_second
            if t < t_on:
                u = t / t_on
                legs[s] = foot_plant(s, x * wide, f, y, 14.0, 0.10 * (1.0 - u * u), 0.0, kout=6.0)
            else:
                k = smoothstep(t_on, t_on + 0.06, t)
                legs[s] = foot_plant(s, x * wide, f, y, 14.0 * (1.0 - k), 0.0, 1.0, kout=6.0)
        P["leg"] = legs
        a = arm(t) * arms_out
        P["arm"] = {s: dict(w=V(sx * (0.30 + 0.25 * a), 0.10 + 0.10 * a, 0.99 + 0.18 * a), pole=V(sx * 0.6, -0.6, -0.4),
                            wr=(8.0, 0.0, 0.0), fc=28.0, tc=14.0, ta=0.0, space="chest") for s, sx in SX.items()}
        return P
    planted = (lambda s, t: True) if one is None else (lambda s, t: s == one or t >= t_second)
    return Clip(fn, root=STATIC_ROOT, planted=planted, meta=dict(speed=0.0))


def clip_land_soft():
    return land_clip(0.30, 0.08, 0.10, 0.3, 1.0)


def clip_land_hard():
    return land_clip(0.40, 0.14, 0.13, 1.0, 1.25)


def clip_land_1f_r():
    return land_clip(0.30, 0.07, 0.10, 0.5, 1.0, one="r", t_second=0.12)


# ---------------------------------------------------------------------------------------------
# Transitions: starts, stops, plants, turns, hip turn (ANIM §3.5, R20). Root motion = server sim.
# ---------------------------------------------------------------------------------------------
def idle_plant(root, s, t1, follow=0.0, anchor="ankle", pitch=0.0, t0=-9.0):
    x, f, y = IDLE_FEET[s]
    if anchor == "ball" or follow:
        return plan(root, s, t0, t1, abs(x), f, at=0.0, yaw=y, follow=follow, anchor="ball", pitch=pitch, kout=5.0)
    return Plant(s, t0, t1, V(x, f, 0.0), y, pitch, kout=5.0)


def run_plants(root, falls, duty=0.18, lat=0.10, fo=-0.134):
    """run_f footfalls [(side, touchdown)] that lead into a transition (same stance as run_f)."""
    return [plan(root, s, t0, t0 + duty, lat, fo, yaw=SX[s] * 6.0, pitch=ST_FWD(-6.0, 55.0), kout=3.0,
                 swing=dict(h=0.16, pk=[(0.35, 70.0), (0.8, 6.0)])) for s, t0 in falls]


def trans_clip(root, plants, body, meta):
    fw = Footwork(plants, root)

    def fn(t):
        P = pose()
        body(P, t)
        P["leg"] = {"l": fw.leg("l", t), "r": fw.leg("r", t)}
        return P
    return Clip(fn, root=root, planted=fw.planted, meta=meta)


def arm_cycle(t, t_ldown, T):
    """Arm phase for a stride with the left foot down at t_ldown: right arm forward at left down."""
    return (t - t_ldown) / T - 0.03


def clip_start_f():
    yaw = [(0.0, 0.0), (0.4, 0.0)]
    root = sim_root("start_f", yaw)
    sw1 = dict(h=0.09, pk=[(0.35, 40.0), (0.8, 4.0)])
    plants = [
        idle_plant(root, "r", 0.13, pitch=pitch_keys([(0.0, 0.0), (0.5, 4.0), (1.0, 42.0)])),
        plan(root, "r", 0.33, 0.50, 0.10, -0.07, yaw=-6.0, pitch=ST_FWD(-6.0, 45.0), swing=dict(h=0.11, pk=[(0.35, 55.0), (0.8, 4.0)])),
        idle_plant(root, "l", 0.02, pitch=pitch_keys([(0.0, 0.0), (1.0, 18.0)])),
        plan(root, "l", 0.16, 0.32, 0.10, -0.05, yaw=6.0, pitch=ST_FWD(-6.0, 40.0), swing=sw1),
        plan(root, "l", 0.52, 0.70, 0.10, -0.08, yaw=6.0, pitch=ST_FWD(-6.0, 45.0), swing=dict(h=0.11, pk=[(0.35, 55.0), (0.8, 4.0)])),
    ]
    pel = KS([(0.0, -0.03), (0.08, -0.075), (0.25, -0.055), (0.40, -0.05)])
    pit = KS([(0.0, 2.0), (0.10, 15.0), (0.25, 11.0), (0.40, 8.0)])
    amp = KS([(0.0, 0.15), (0.15, 0.6), (0.40, 0.8)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), 0.0, -4.0 * math.cos(2 * math.pi * (t - 0.16) / 0.34))
        ph = arm_cycle(t, 0.16, 0.34)
        P["arm"] = {"r": pump_arm("r", ph, amp(t)), "l": pump_arm("l", ph + 0.5, amp(t))}
    return trans_clip(root, plants, body, dict(exit={"gait": "jog_f", "down": ["r", 0.33]}))


def clip_start_r90():
    yaw = [(0.0, 0.0), (0.05, -4.0), (0.30, -90.0), (0.45, -90.0)]
    root = sim_root("start_r90", yaw)
    plants = [
        idle_plant(root, "r", 0.03, pitch=pitch_keys([(0.0, 0.0), (1.0, 6.0)])),
        plan(root, "r", 0.17, 0.36, 0.10, -0.04, at=0.27, yaw=-8.0, pitch=ST_FWD(-4.0, 42.0),
             swing=dict(h=0.08, pk=[(0.35, 25.0), (0.8, 4.0)])),
        idle_plant(root, "l", 0.21, follow=0.75, pitch=pitch_keys([(0.0, 0.0), (0.4, 6.0), (1.0, 38.0)])),
        plan(root, "l", 0.40, 0.56, 0.10, -0.06, at=0.48, yaw=6.0, pitch=ST_FWD(-6.0, 42.0),
             swing=dict(h=0.11, pk=[(0.35, 50.0), (0.8, 4.0)])),
        plan(root, "r", 0.60, 0.76, 0.10, -0.07, yaw=-6.0, pitch=ST_FWD(-6.0, 45.0)),
    ]
    pel = KS([(0.0, -0.03), (0.10, -0.075), (0.30, -0.055), (0.45, -0.05)])
    pit = KS([(0.0, 2.0), (0.12, 12.0), (0.30, 10.0), (0.45, 8.0)])
    lead = KS([(0.0, 0.0), (0.08, -24.0), (0.22, -10.0), (0.32, 0.0), (0.45, 0.0)])
    look = KS([(0.0, 0.0), (0.06, -40.0), (0.20, -30.0), (0.30, 0.0), (0.45, 0.0)])
    amp = KS([(0.0, 0.1), (0.2, 0.5), (0.45, 0.75)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), -6.0 * bump(t, 0.05, 0.35), lead(t), sp_yaw=-0.4 * lead(t), look=(2.0, 0.0, look(t)))
        ph = arm_cycle(t, 0.40, 0.46)
        P["arm"] = {"r": pump_arm("r", ph, amp(t)), "l": pump_arm("l", ph + 0.5, amp(t))}
    return trans_clip(root, plants, body, dict(exit={"gait": "jog_f", "down": ["l", 0.40]}))


def clip_start_r180():
    yaw = [(0.0, 0.0), (0.06, -10.0), (0.38, -180.0), (0.55, -180.0)]
    root = sim_root("start_r180", yaw)
    plants = [
        idle_plant(root, "r", 0.30, follow=0.85, pitch=pitch_keys([(0.0, 0.0), (0.2, 8.0), (0.8, 10.0), (1.0, 36.0)])),
        plan(root, "r", 0.46, 0.62, 0.10, -0.06, yaw=-6.0, pitch=ST_FWD(-6.0, 45.0),
             swing=dict(h=0.10, pk=[(0.35, 45.0), (0.8, 4.0)])),
        idle_plant(root, "l", 0.05, pitch=pitch_keys([(0.0, 0.0), (1.0, 14.0)])),
        plan(root, "l", 0.24, 0.42, 0.11, -0.03, at=0.33, yaw=8.0, pitch=ST_FWD(-4.0, 40.0),
             swing=dict(h=0.08, pk=[(0.35, 22.0), (0.8, 4.0)], bulge=V(0.0, -0.18, 0.0))),
        plan(root, "l", 0.66, 0.82, 0.10, -0.07, yaw=6.0, pitch=ST_FWD(-6.0, 45.0)),
    ]
    pel = KS([(0.0, -0.03), (0.12, -0.085), (0.34, -0.07), (0.55, -0.05)])
    pit = KS([(0.0, 2.0), (0.14, 10.0), (0.36, 12.0), (0.55, 9.0)])
    lead = KS([(0.0, 0.0), (0.10, -30.0), (0.28, -18.0), (0.40, 0.0), (0.55, 0.0)])
    look = KS([(0.0, 0.0), (0.08, -50.0), (0.26, -35.0), (0.40, 0.0), (0.55, 0.0)])
    amp = KS([(0.0, 0.1), (0.25, 0.45), (0.55, 0.75)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), -8.0 * bump(t, 0.05, 0.45), lead(t), sp_yaw=-0.4 * lead(t), look=(2.0, 0.0, look(t)))
        ph = arm_cycle(t, 0.24, 0.44)
        P["arm"] = {"r": pump_arm("r", ph, amp(t)), "l": pump_arm("l", ph + 0.5, amp(t))}
    return trans_clip(root, plants, body, dict(exit={"gait": "jog_f", "down": ["r", 0.46]}))


def clip_stop_jog_rf():
    root = sim_root("stop_jog_rf", [(0.0, 0.0), (0.45, 0.0)])
    jog = dict(h=0.11, pk=[(0.35, 48.0), (0.8, 4.0)])
    plants = [
        plan(root, "r", -0.56, -0.28, 0.095, -0.08, yaw=-6.0, pitch=ST_FWD(-8.0, 42.0), swing=jog),
        plan(root, "l", -0.98, -0.70, 0.095, -0.08, yaw=6.0, pitch=ST_FWD(-8.0, 42.0), swing=jog),
        plan(root, "l", -0.14, 0.06, 0.095, -0.08, yaw=6.0, pitch=ST_FWD(-8.0, 30.0), swing=jog),
        # braking plant: right heel lands ahead, then the left squares up beside it
        plan(root, "r", 0.10, 9.0, 0.13, 0.20, at=0.10, yaw=-8.0, pitch=pitch_keys([(0.0, -12.0), (0.006, -4.0), (0.012, 0.0), (1.0, 0.0)]),
             swing=dict(h=0.08, pk=[(0.35, 30.0), (0.8, 2.0)])),
        plan(root, "l", 0.28, 9.0, 0.17, 0.0, at=0.45, yaw=9.0, pitch=pitch_keys([(0.0, 6.0), (0.01, 0.0), (1.0, 0.0)]),
             swing=dict(h=0.06, pk=[(0.4, 18.0), (0.85, 6.0)])),
    ]
    pel = KS([(0.0, -0.045), (0.16, -0.10), (0.32, -0.05), (0.45, -0.035)])
    pit = KS([(0.0, 5.0), (0.12, -5.0), (0.30, 2.0), (0.45, 2.0)])
    amp = KS([(0.0, 0.7), (0.20, 0.45), (0.45, 0.0)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), 0.0, 3.0 * math.cos(2 * math.pi * (t + 0.08) / 0.84) * (1 - t / 0.45))
        ph = arm_cycle(t, -0.14, 0.84)
        P["arm"] = {"r": pump_arm("r", ph, amp(t)), "l": pump_arm("l", ph + 0.5, amp(t))}
    return trans_clip(root, plants, body, dict(plant={"t": 0.10, "foot": "r"}))


def clip_stop_sprint_rf():
    root = sim_root("stop_sprint_rf", [(0.0, 0.0), (0.60, 0.0)])
    spr = dict(h=0.20, pk=[(0.35, 72.0), (0.8, 6.0)])
    plants = [
        plan(root, "r", -0.36, -0.25, 0.09, -0.17, yaw=-4.0, pitch=ST_FWD(-4.0, 60.0), swing=spr),
        plan(root, "l", -0.66, -0.55, 0.09, -0.17, yaw=4.0, pitch=ST_FWD(-4.0, 60.0), swing=spr),
        plan(root, "l", -0.06, 0.03, 0.09, -0.17, yaw=4.0, pitch=ST_FWD(-4.0, 50.0), swing=spr),
        plan(root, "r", 0.12, 0.38, 0.12, 0.40, at=0.12, yaw=-10.0, pitch=pitch_keys([(0.0, -14.0), (0.08, 0.0), (0.75, 0.0), (1.0, 24.0)]),
             swing=dict(h=0.14, pk=[(0.35, 55.0), (0.8, 2.0)])),
        plan(root, "l", 0.34, 9.0, 0.17, 0.30, at=0.34, yaw=10.0, pitch=pitch_keys([(0.0, -10.0), (0.03, 0.0), (1.0, 0.0)]),
             swing=dict(h=0.12, pk=[(0.35, 45.0), (0.8, 2.0)])),
        plan(root, "r", 0.52, 9.0, 0.17, 0.0, at=0.60, yaw=-10.0, pitch=pitch_keys([(0.0, 6.0), (0.05, 0.0), (1.0, 0.0)]),
             swing=dict(h=0.05, pk=[(0.4, 16.0), (0.85, 4.0)])),
    ]
    pel = KS([(0.0, -0.07), (0.10, -0.10), (0.28, -0.17), (0.44, -0.12), (0.60, -0.07)])
    pit = KS([(0.0, 9.0), (0.12, -6.0), (0.30, -2.0), (0.44, 12.0), (0.60, 5.0)])
    amp = KS([(0.0, 0.9), (0.18, 0.9), (0.40, 0.4), (0.60, 0.05)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), 0.0, 0.0, sp_pitch=pit(t) * 0.5 + 4.0)
        # arms counter-swing forward into the stop, then settle
        ph = arm_cycle(t, -0.06, 0.36) if t < 0.16 else arm_cycle(0.16, -0.06, 0.36)
        a = amp(t)
        P["arm"] = {"r": pump_arm("r", ph, a, lift=0.06 * bump(t, 0.1, 0.5)), "l": pump_arm("l", ph + 0.5, a, lift=0.06 * bump(t, 0.1, 0.5))}
    return trans_clip(root, plants, body, dict(plant={"t": 0.12, "foot": "r"}))


def plant_cut(name, L, yaw_keys, yaw_mode, plants_fn, lean_k, dip, t_plant, exit_meta):
    root = sim_root(name, yaw_keys, yaw_mode)
    plants = plants_fn(root)
    pel = KS([(0.0, -0.055), (t_plant + 0.06, -0.055 - dip), (L, -0.06)])
    lean = KS([(0.0, 0.0), (t_plant + 0.04, -lean_k), (L, -0.3 * lean_k)])
    pit = KS([(0.0, 6.0), (t_plant + 0.04, 6.0 - 1.5 * lean_k * (1.0 if dip > 0.06 else 0.3)), (L, 9.0)])
    lead = KS([(0.0, 0.0), (t_plant + 0.04, -0.6 * lean_k * (1.0 if dip > 0.06 else 0.4)), (L, 0.0)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), lean(t), lead(t), sp_yaw=-0.3 * lead(t), look=(2.0, 0.0, 2.0 * lead(t)))
        ph = arm_cycle(t, t_plant, 0.72)
        P["arm"] = {"r": pump_arm("r", ph, 0.85, out=0.05 * lean_k / 12.0), "l": pump_arm("l", ph + 0.5, 0.85)}
    return trans_clip(root, plants, body, dict(plant={"t": t_plant, "foot": "l"}, exit=exit_meta, rmRef={"v0": 4.4}))


def clip_plant_45_r():
    def plants(root):
        return run_plants(root, [("r", -0.30), ("l", -0.66), ("r", -1.02)]) + [
            plan(root, "l", 0.06, 0.22, 0.13, -0.11, yaw=-14.0, pitch=ST_FWD(-4.0, 50.0), kout=3.0,
                 swing=dict(h=0.16, pk=[(0.35, 70.0), (0.8, 6.0)])),
            plan(root, "r", 0.24, 0.42, 0.10, -0.13, yaw=-6.0, pitch=ST_FWD(-6.0, 55.0), kout=3.0,
                 swing=dict(h=0.16, pk=[(0.35, 70.0), (0.8, 6.0)])),
        ]
    return plant_cut("plant_45_r", 0.22, None, "heading", plants, 9.0, 0.03, 0.06,
                     {"gait": "run_f", "down": ["l", 0.06]})


def clip_plant_90_r():
    def plants(root):
        return run_plants(root, [("r", -0.30), ("l", -0.66), ("r", -1.02)]) + [
            plan(root, "l", 0.06, 0.25, 0.18, -0.08, yaw=-26.0, pitch=ST_FWD(-2.0, 50.0), kout=3.0,
                 swing=dict(h=0.16, pk=[(0.35, 70.0), (0.8, 6.0)])),
            plan(root, "r", 0.27, 0.45, 0.10, -0.13, yaw=-8.0, pitch=ST_FWD(-6.0, 55.0), kout=3.0,
                 swing=dict(h=0.14, pk=[(0.35, 60.0), (0.8, 6.0)])),
        ]
    return plant_cut("plant_90_r", 0.26, None, "heading", plants, 14.0, 0.05, 0.06,
                     {"gait": "run_f", "down": ["l", 0.06]})


def clip_plant_135_r():
    yaw = [(0.0, 0.0), (0.06, -4.0), (0.20, -95.0), (0.28, -135.0), (0.30, -135.0)]

    def plants(root):
        return run_plants(root, [("r", -0.32), ("l", -0.68), ("r", -1.04)]) + [
            plan(root, "l", 0.04, 0.24, 0.16, 0.30, at=0.04, yaw=-25.0, follow=0.55, anchor="ball",
                 pitch=pitch_keys([(0.0, 3.0), (0.1, 1.0), (0.8, 4.0), (1.0, 30.0)]), kout=5.0,
                 swing=dict(h=0.14, pk=[(0.35, 60.0), (0.8, 4.0)])),
            plan(root, "r", 0.16, 0.36, 0.12, -0.02, at=0.26, yaw=-6.0, follow=0.4, anchor="ball",
                 pitch=pitch_keys([(0.0, 6.0), (0.2, 0.0), (0.7, 2.0), (1.0, 34.0)]), kout=5.0,
                 swing=dict(h=0.10, pk=[(0.35, 40.0), (0.8, 6.0)])),
            plan(root, "l", 0.42, 0.58, 0.10, -0.07, yaw=6.0, pitch=ST_FWD(-6.0, 45.0),
                 swing=dict(h=0.10, pk=[(0.35, 45.0), (0.8, 4.0)])),
        ]
    return plant_cut("plant_135_r", 0.30, yaw, "keys", plants, 10.0, 0.08, 0.04,
                     {"gait": "jog_f", "down": ["r", 0.16]})


def clip_plant_180_r():
    yaw = [(0.0, 0.0), (0.08, -5.0), (0.22, -120.0), (0.30, -180.0), (0.34, -180.0)]

    def plants(root):
        return run_plants(root, [("l", -0.12), ("r", -0.48), ("l", -0.84)]) + [
            # jump-stop: the right lands wide and ahead at 0.10, the left hops in beside it at 0.13;
            # the right then pivots on its ball while the left pushes and swings around
            plan(root, "r", 0.10, 0.30, 0.19, 0.24, at=0.10, yaw=-12.0, follow=0.85, anchor="ball",
                 pitch=pitch_keys([(0.0, 4.0), (0.12, 2.0), (0.8, 6.0), (1.0, 32.0)]), kout=6.0,
                 swing=dict(h=0.12, pk=[(0.35, 45.0), (0.8, 2.0)])),
            plan(root, "l", 0.13, 0.22, 0.19, 0.20, at=0.13, yaw=-8.0, pitch=pitch_keys([(0.0, 8.0), (0.2, 0.0), (0.7, 2.0), (1.0, 28.0)]),
                 kout=6.0, swing=dict(h=0.06, pk=[(0.4, 20.0), (0.85, 8.0)])),
            plan(root, "l", 0.34, 0.48, 0.11, -0.04, at=0.40, yaw=6.0, pitch=ST_FWD(-4.0, 42.0),
                 swing=dict(h=0.09, pk=[(0.35, 30.0), (0.8, 4.0)], bulge=V(0.0, -0.12, 0.0))),
            plan(root, "r", 0.50, 0.66, 0.10, -0.07, yaw=-6.0, pitch=ST_FWD(-6.0, 45.0)),
        ]
    return plant_cut("plant_180_r", 0.34, yaw, "keys", plants, 6.0, 0.10, 0.10,
                     {"gait": "jog_f", "down": ["l", 0.34]})


def turn_clip(name, L, deg, steps, lead_k=0.35):
    yaw = [(0.0, 0.0), (0.06, deg * 0.05), (L * 0.72, deg), (L, deg)]
    root = RootPath(lambda t, k=KS(yaw): (Vector((0.0, 0.0, 0.0)), k(t)))
    plants = steps(root)
    lead = KS([(0.0, 0.0), (L * 0.25, deg * lead_k), (L * 0.6, deg * 0.12), (L * 0.8, 0.0), (L, 0.0)])
    look = KS([(0.0, 0.0), (L * 0.18, deg * 0.55), (L * 0.6, deg * 0.15), (L * 0.75, 0.0), (L, 0.0)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, -0.035 - 0.02 * bump(t, 0.0, L * 0.85))
        upper(P, 3.0, 0.0, lead(t) * 0.5, sp_yaw=0.5 * lead(t), look=(1.0, 0.0, look(t)))
        P["arm"] = {s: arm_hang(s, 0.02 * math.sin(2 * math.pi * t / L) * SX[s]) for s in SX}
    c = trans_clip(root, plants, body, dict(turn=deg))
    c.meta["yawWarp"] = [0.6, 1.4]
    return c


def clip_turn_90_r():
    def steps(root):
        return [
            idle_plant(root, "r", 0.05, pitch=pitch_keys([(0.0, 0.0), (1.0, 8.0)])),
            plan(root, "r", 0.20, 9.0, 0.165, -0.02, at=0.45, yaw=-10.0, pitch=pitch_keys([(0.0, 6.0), (0.1, 0.0), (1.0, 0.0)]),
                 swing=dict(h=0.05, pk=[(0.4, 12.0), (0.85, 6.0)])),
            idle_plant(root, "l", 0.22, follow=0.45, pitch=pitch_keys([(0.0, 0.0), (0.5, 8.0), (1.0, 18.0)])),
            plan(root, "l", 0.36, 9.0, 0.165, 0.035, at=0.45, yaw=9.0, pitch=pitch_keys([(0.0, 6.0), (0.1, 0.0), (1.0, 0.0)]),
                 swing=dict(h=0.05, pk=[(0.4, 16.0), (0.85, 6.0)])),
        ]
    return turn_clip("turn_90_r", 0.45, -90.0, steps)


def clip_turn_180_r():
    def steps(root):
        return [
            idle_plant(root, "r", 0.04, pitch=pitch_keys([(0.0, 0.0), (1.0, 8.0)])),
            plan(root, "r", 0.17, 0.42, 0.17, 0.0, at=0.24, yaw=-14.0, follow=0.5, anchor="ball",
                 pitch=pitch_keys([(0.0, 6.0), (0.1, 0.0), (0.8, 4.0), (1.0, 12.0)]),
                 swing=dict(h=0.05, pk=[(0.4, 12.0), (0.85, 6.0)])),
            idle_plant(root, "l", 0.25, follow=0.4, pitch=pitch_keys([(0.0, 0.0), (0.5, 8.0), (1.0, 20.0)])),
            plan(root, "l", 0.40, 9.0, 0.165, 0.035, at=0.60, yaw=9.0, pitch=pitch_keys([(0.0, 6.0), (0.1, 0.0), (1.0, 0.0)]),
                 swing=dict(h=0.06, pk=[(0.4, 16.0), (0.85, 6.0)], bulge=V(0.0, 0.08, 0.0))),
            plan(root, "r", 0.54, 9.0, 0.165, -0.02, at=0.60, yaw=-10.0, pitch=pitch_keys([(0.0, 4.0), (0.1, 0.0), (1.0, 0.0)]),
                 swing=dict(h=0.04, pk=[(0.4, 10.0), (0.85, 4.0)])),
        ]
    return turn_clip("turn_180_r", 0.60, -180.0, steps, lead_k=0.25)


def clip_df_hipturn_r():
    yaw = [(0.0, 0.0), (0.03, -6.0), (0.20, -110.0), (0.25, -120.0)]
    root = sim_root("df_hipturn_r", yaw)
    def plants(root):
        return [
            # right foot opens: pivots on its ball, then drop-steps toward the new line
            plan(root, "r", -9.0, 0.10, 0.36, -0.02, at=0.0, yaw=-14.0, follow=0.6, anchor="ball",
                 pitch=pitch_keys([(0.0, 6.0), (0.95, 10.0), (1.0, 20.0)]), kout=12.0),
            plan(root, "r", 0.19, 0.36, 0.13, -0.03, at=0.25, yaw=-4.0, pitch=ST_FWD(-2.0, 40.0), kout=6.0,
                 swing=dict(h=0.07, pk=[(0.35, 24.0), (0.8, 4.0)])),
            # left foot pushes off, then crosses over
            plan(root, "l", -9.0, 0.12, 0.36, 0.10, at=0.0, yaw=14.0, follow=0.25, anchor="ball",
                 pitch=pitch_keys([(0.0, 6.0), (0.95, 14.0), (1.0, 34.0)]), kout=12.0),
            plan(root, "l", 0.36, 0.52, 0.10, -0.06, at=0.44, yaw=6.0, pitch=ST_FWD(-6.0, 45.0),
                 swing=dict(h=0.10, pk=[(0.35, 50.0), (0.8, 4.0)])),
        ]
    pl = plants(root)
    pel = KS([(0.0, -0.22), (0.12, -0.15), (0.25, -0.07)])
    pit = KS([(0.0, 16.0), (0.12, 12.0), (0.25, 9.0)])
    lead = KS([(0.0, 0.0), (0.06, -22.0), (0.18, -8.0), (0.25, 0.0)])
    blend = KS([(0.0, 0.0), (0.06, 0.15), (0.20, 0.85), (0.25, 1.0)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), -6.0 * bump(t, 0.0, 0.25), lead(t), sp_yaw=-0.3 * lead(t), look=(1.0, 0.0, 1.6 * lead(t)))
        k = blend(t)
        g = guard_arms(t, 0.5, 1.0, 0.0)
        ph = arm_cycle(t, 0.36, 0.40)
        P["arm"] = {}
        for s_ in SX:
            r = chest_to_world(P, pump_arm(s_, ph + (0.0 if s_ == "r" else 0.5), 0.8))
            gw = g[s_]
            P["arm"][s_] = dict(w=gw["w"].lerp(r["w"], k), pole=gw["pole"].lerp(r["pole"], k), wr=(8.0, 0.0, 0.0),
                                fc=gw["fc"] * (1 - k) + r["fc"] * k, tc=10.0 + 4.0 * k, ta=25.0 * (1 - k), space="world")
    return trans_clip(root, pl, body, dict(exit={"gait": "run_f", "down": ["r", 0.19]}))


def chest_to_world(P, A):
    """A chest-space arm goal of pose P re-expressed in armature space (same chain as Solver.solve)."""
    q = E(*P["pelr"])
    h = REST["pelvis"] + P["pel"]
    prev = "pelvis"
    for i, n in enumerate(("spine_01", "spine_02", "spine_03")):
        h = h + q @ (REST[n] - REST[prev])
        q = q @ E(*P["sp"][i])
        prev = n
    B = dict(A)
    B["w"] = h + q @ (A["w"] - REST["spine_03"])
    B["pole"] = q @ A["pole"]
    for k in ("d", "n"):
        if k in A:
            B[k] = q @ A[k]
    B["space"] = "world"
    return B


# ---------------------------------------------------------------------------------------------
# Wave 2 (ANIM §4.3-§4.5, R7, R8): Handle Stream, Probes / Breakaways / Feel-Outs, jumpers, FTs
#
# Authoring model for ball clips:
#   * BallPath: the ball centre in the body frame as a chain of hand knots ('top' = momentarily at
#     rest in a hand, 'carry' = moved by the hands along a track) and floor knots. Between a hand
#     knot and a floor knot the ball accelerates / decelerates with the s^2 profile of Dribble.ball
#     (a pushed, gravity-like dribble), so every bounce hits BALL_R exactly at its floor time.
#   * HandTrack: a hand's palm sits on the ball inside its grip windows; between two close windows
#     the wrist follows a Hermite arc that leaves and arrives with the ball's velocity (the hand
#     rides the ball down and meets it on the way up); in long gaps it blends to a rest pose (guard
#     arm, ready hand, running arm).
#   * Moves use the move root motion from the server profile (RM scenarios with `move`, R7) and
#     world-fixed foot plants (Footwork), so the feet stick while the body cuts.
# ---------------------------------------------------------------------------------------------
MOVE_V0 = {"mv": 1.5, "bk": 2.5, "tuck": 3.0}     # reference entry speeds (m/s) the move clips are authored at


def move_scn(move, v0, length, exit_yaw=0.0):
    """RM scenario for a dribble move: MOVES[move] profile at entry speed v0; the server turns the
    exit heading exit_yaw deg toward the off hand (GP §7.4: cross / btl / btb / spin)."""
    return dict(move=move, v0=v0, dur=length + 0.12, len=length, exitYaw=exit_yaw)


RM_SCENARIOS.update({
    "mv_hesi_r": move_scn("hesi", MOVE_V0["mv"], 0.40),
    "mv_inout_r": move_scn("inout", MOVE_V0["mv"], 0.40),
    "mv_cross_r": move_scn("cross", MOVE_V0["mv"], 0.45, 25.0),
    "mv_btl_r": move_scn("btl", MOVE_V0["mv"], 0.50, 25.0),
    "mv_btb_r": move_scn("btb", MOVE_V0["mv"], 0.55, 25.0),
    "mv_spin_r": move_scn("spin", MOVE_V0["mv"], 0.75, 25.0),
    "mv_halfspin_r": move_scn("halfspin", MOVE_V0["mv"], 0.50),
    "mv_stepback_r": move_scn("stepback", MOVE_V0["mv"], 0.60),
    "mv_snatchback_r": move_scn("snatch", 3.4, 0.45),
    "mv_rock_r": move_scn("sizeup", 0.0, 0.35),
    "mv_rock_x_r": move_scn("sizeup", 0.0, 0.35),
    "bk_cross_r": move_scn("cross_esc", MOVE_V0["bk"], 0.41, 25.0),
    "bk_btl_r": move_scn("btl_esc", MOVE_V0["bk"], 0.45, 25.0),
    "bk_btb_r": move_scn("btb_esc", MOVE_V0["bk"], 0.50, 25.0),
    "bk_hesi_r": move_scn("hesi_esc", MOVE_V0["bk"], 0.36),
    "bk_spin_r": move_scn("spin_esc", MOVE_V0["bk"], 0.68, 25.0),
    "hs_protect_r": move_scn("tuck", MOVE_V0["tuck"], 0.25),
})


def mv_root(name, yaw_keys):
    """Root path of a move clip: translation = the server move profile (exact at the server tick),
    yaw = authored body yaw keys (deg, + = left) ending on the server exit heading."""
    return sim_root(name, yaw_keys)


def mvdef(move):
    return GPC["moves"][move]


# -------------------------------------------------------------------------------- ball + hands
class BallPath:
    """Ball centre (armature space = in-place body frame) from hand and floor knots:
    ('top', t, p) ball at rest in a hand; ('carry', t0, t1, track) carried along a KV track;
    ('floor', t, (x, f)) bounce (centre at BALL_R). Hand -> floor: accelerating s^2 (pushed
    dribble); floor -> hand: decelerating s^2; hand -> hand: smoothstep (a toss / hand-off)."""

    def __init__(self, knots):
        self.segs = []
        tops = []
        for k in knots:
            if k[0] == "top":
                p = tov(k[2])
                self.segs.append(("h", k[1], k[1], (lambda t, p=p: p.copy())))
                tops.append(k[1])
            elif k[0] == "carry":
                tr = k[3]
                self.segs.append(("h", k[1], k[2], (lambda t, tr=tr: ev(tr, t))))
            elif k[0] == "floor":
                p = tov((k[2][0], k[2][1], BALL_R))
                self.segs.append(("f", k[1], k[1], (lambda t, p=p: p.copy())))
        self.floor = tuple(round(s[1], 3) for s in self.segs if s[0] == "f")
        self.top = tuple(round(t, 3) for t in tops)

    def __call__(self, t):
        S = self.segs
        if t <= S[0][1]:
            return S[0][3](S[0][1])
        for i, s in enumerate(S):
            if s[1] <= t <= s[2]:
                return s[3](t)
            if i + 1 < len(S) and s[2] < t < S[i + 1][1]:
                a, b = s, S[i + 1]
                ta, tb = a[2], b[1]
                A, B = a[3](ta), b[3](tb)
                u = (t - ta) / (tb - ta)
                if a[0] == "h" and b[0] == "f":
                    return A.lerp(B, u * u)
                if a[0] == "f" and b[0] == "h":
                    return B.lerp(A, (1.0 - u) ** 2)
                return A.lerp(B, u * u * (3.0 - 2.0 * u))
        last = S[-1]
        return last[3](last[2])

    def vel(self, t, e=2e-3):
        return (self(t + e) - self(t - e)) / (2 * e)


def _val(x, t):
    if callable(x):
        r = x(t)
        return vv(r) if not isinstance(r, Vector) else r
    return tov(x) if not isinstance(x, Vector) else x


def mix_arm(A, B, u):
    """Blend two world-space arm goals (u = 0 -> A, 1 -> B)."""
    if u <= 0.0:
        return A
    if u >= 1.0:
        return B
    out = dict(w=A["w"].lerp(B["w"], u), pole=A["pole"].lerp(B["pole"], u), space="world")
    for k in ("d", "n"):
        v = A[k].lerp(B[k], u)
        out[k] = v.normalized() if v.length > 1e-6 else B[k]
    for k, dflt in (("fc", 20.0), ("tc", 10.0), ("ta", 0.0)):
        out[k] = A.get(k, dflt) * (1 - u) + B.get(k, dflt) * u
    return out


def arm_world(P, A, side="r"):
    """Arm goal in armature space with explicit hand axes (d, n) for blending. Goals keyed with a
    wrist bend (wr: swinging / hanging arms) get the hand of a relaxed arm: fingers down, palm in."""
    if "d" not in A:
        A = dict(A, d=V(0.0, 0.25, -1.0).normalized(), n=V(-SX[side], 0.15, 0.0).normalized())
    if A.get("space", "world") == "chest":
        A = chest_to_world(P, A)
    return A


REACH = 0.60      # free-hand wrist goals stay within this distance of the shoulder (arm 0.657 m)


def shoulder_at(P, s):
    """Shoulder (upper-arm head, clavicle at rest) of pose P in armature space."""
    return chest_to_world(P, dict(w=REST["upperarm_" + s].copy(), pole=Vector((0.0, 0.0, 1.0))))["w"]


def reach_clamp(P, A, s, rmax=REACH):
    """A free hand riding a ball arc can overshoot what the arm reaches; pull its wrist goal in
    (direction kept) so the arm never locks straight."""
    A = arm_world(P, A, s)
    S = shoulder_at(P, s)
    d = A["w"] - S
    if d.length > rmax:
        A = dict(A, w=S + d * (rmax / d.length))
    return A


class HandTrack:
    """One hand: on the ball inside its grip windows, free otherwise (see BallPath)."""

    def __init__(self, side, ball, windows, nc, hint, pole, rest, fc=14.0, ta=28.0, k=0.35, gmax=0.30, blend=0.12):
        self.side, self.ball, self.W = side, ball, sorted(windows)
        self.nc, self.hint, self.pole, self.rest = nc, hint, pole, rest
        self.fc, self.ta, self.k, self.gmax, self.blend = fc, ta, k, gmax, blend

    def held(self, t):
        return any(a - 1e-9 <= t <= b + 1e-9 for a, b in self.W)

    def grip(self, t):
        return grip(self.ball(t), _val(self.nc, t), _val(self.hint, t), self.side, _val(self.pole, t),
                    fc=self.fc, tc=10.0, ta=self.ta)

    def _gv(self, t, e=4e-3):
        return (self.grip(t + e)["w"] - self.grip(t - e)["w"]) / (2 * e)

    def __call__(self, t, P):
        for a, b in self.W:
            if a - 1e-9 <= t <= b + 1e-9:
                return self.grip(t)
        prev = max([b for a, b in self.W if b < t], default=None)
        nxt = min([a for a, b in self.W if a > t], default=None)
        if prev is not None and nxt is not None and nxt - prev <= self.gmax:
            g0, g1 = self.grip(prev), self.grip(nxt)
            w = herm(g0["w"], self._gv(prev - 4e-3) * self.k, g1["w"], self._gv(nxt + 4e-3) * self.k, prev, nxt, t)
            out = mix_arm(g0, g1, smoothstep(prev, nxt, t))
            out["w"] = w
            return reach_clamp(P, out, self.side)
        rest = self.rest(t)
        kp = smoothstep(prev, prev + self.blend, t) if prev is not None else 1.0     # 1 = fully free
        kn = smoothstep(nxt - self.blend, nxt, t) if nxt is not None else 0.0        # 1 = on the ball
        if kp >= 1.0 and kn <= 0.0:
            wv = arm_world(P, rest, self.side)["w"]
            return rest if (wv - shoulder_at(P, self.side)).length <= REACH else reach_clamp(P, rest, self.side)
        out = arm_world(P, rest, self.side)
        if prev is not None:
            out = mix_arm(self.grip(prev), out, kp)
        if nxt is not None:
            out = mix_arm(out, self.grip(nxt), kn)
        return reach_clamp(P, out, self.side)


def guard_off(s, lift=0.0, out=0.0, fwd=0.0):
    """Off arm up and in front of the chest, forearm angled up (shields the ball side)."""
    sx = SX[s]
    return dict(w=V(sx * (0.23 + out), 0.31 + fwd, 1.22 + lift), pole=V(sx * 0.9, -0.1, -0.5), d=V(-sx * 0.25, 0.35, 1.0),
                n=V(-sx * 0.15, 1.0, -0.25), fc=16.0, tc=8.0, ta=10.0, space="chest")


def ready_hand(s, z=1.04, f=0.20, x=0.30):
    """Free ball hand at the hip, palm in, fingers forward-down (ready to receive the ball back)."""
    sx = SX[s]
    return dict(w=V(sx * x, f, z), pole=V(sx * 0.8, -0.4, -0.5), d=V(sx * 0.10, 0.9, -0.42), n=V(-sx * 0.55, 0.25, -0.8),
                fc=22.0, tc=10.0, ta=12.0, space="chest")


def bar_arm(s, lift=0.0):
    """Arm Bar: off forearm out, horizontal at chest height, elbow toward the trailing defender."""
    sx = SX[s]
    return dict(w=V(sx * 0.44, 0.26, 1.44 + lift), pole=V(sx * 0.6, -0.6, 0.5), d=V(-sx * 0.65, 0.70, 0.05),
                n=V(-sx * 0.1, 0.2, -1.0), fc=30.0, tc=12.0, ta=6.0, space="chest")


def nc_top(s, out=0.25, back=0.25):
    """Palm on top of the ball, a touch outside and behind (pushing it forward-down)."""
    return V(SX[s] * out, -back, 0.93)


def nc_side(s, out=0.70, back=0.20, up=0.68):
    """Palm on the outer side of the ball (crossover push / side catch)."""
    return V(SX[s] * out, -back, up)


def pole_dr(s):
    return V(SX[s] * 0.75, -0.45, -0.35)


def hint_fw(s, x=0.12):
    return V(SX[s] * x, 1.0, 0.0)


def body_keys(pel, pelr, spn, look):
    """pel: KV keys (x, f, z); pelr: (pitch, lean, yaw) keys; spn: (pitch, lean, yaw) keys for spine();
    look: absolute head (pitch, roll, yaw) keys. Returns body(P, t)."""
    tp, tr, ts, tl = KV(pel), KT(pelr), KT(spn), KT(look)

    def body(P, t):
        P["pel"] = ev(tp, t)
        P["pelr"] = tuple(tr(t))
        P["sp"] = spine(*ts(t))
        P["look"] = tuple(tl(t))
    return body


def ball_clip(L, root, plants, body, ball, hands, meta, extra=None):
    """Full-body ball clip: Footwork feet (root None = feet keyed by the plants on a static floor)."""
    rt = root if root is not None else STATIC_ROOT
    fw = Footwork(plants, rt) if plants else None

    def fn(t):
        P = pose()
        body(P, t)
        if fw is not None:
            P["leg"] = {"l": fw.leg("l", t), "r": fw.leg("r", t)}
        P["arm"] = {s: hands[s](t, P) for s in SX}
        P["ball"] = ball(t)
        if extra:
            extra(P, t)
        return P

    def hold(t):
        return "".join(s for s in ("l", "r") if hasattr(hands[s], "held") and hands[s].held(t))
    return Clip(fn, hold=hold, floor=ball.floor, top=ball.top, root=rt, planted=fw.planted if fw else None, meta=meta)


def move_meta(move, L, legs="own", close=0.85, ankle=True):
    d = mvdef(move)
    m = dict(legs=legs, win={"branchOpen": round(d["branchOpen"] * L, 3), "branchClose": round(close * L, 3),
                             "shotOpen": round(d["shotOpen"] * L, 3)},
             move=move, exposure=d["exposure"])
    if ankle and d.get("freezeCheck"):
        m["ankleT"] = round(0.4 * L, 3)
    return m


def sw(h, mid, late=4.0, bulge=None, shape=0.8):
    s = dict(h=h, pk=[(0.35, mid), (0.8, late)], shape=shape)
    if bulge is not None:
        s["bulge"] = bulge
    return s


# Stance pitch keys in clip time (Plant accepts [(t, deg)]): + = heel up about the ball of the foot.
def PUSH(t1, to=38.0, base=6.0, tl=0.10):
    """Weight on the ball of the foot (base), heel peels to `to` over the last tl s before lift-off."""
    return [(t1 - tl, base), (t1, to)]


def LAND(t0, hs=-4.0, base=0.0, th=0.06):
    """Touch-down at hs (- = heel strike, + = ball first) rolling to base over th s."""
    return [(t0, hs), (t0 + th, base)]


def LANDP(t0, t1, hs, to, base=0.0, th=0.06, tl=0.10):
    """Touch-down, roll flat, push off again."""
    a, b = t0 + th, t1 - tl
    if b <= a + 1e-3:
        m = 0.5 * (t0 + t1)
        return [(t0, hs), (m, base), (t1, to)]
    return [(t0, hs), (a, base), (b, base), (t1, to)]


def HOLDP(p):
    return [(0.0, p)]


FLAT = [(0.0, 0.0)]


# ---------------------------------------------------------------------------------- Handle Stream
LIVE_STANCE = dict(pel=-0.15, pitch=13.0, yaw=-9.0)   # matches the v2 idle_ball base the Deck plays under hs_*


def stance_feet(wide=0.25, fl=0.13, fr=-0.06, yl=13.0, yr=-18.0, pitch=4.0):
    return {"l": foot_plant("l", wide, fl, yl, pitch, kout=8.0), "r": foot_plant("r", -wide, fr, yr, pitch, kout=8.0)}


def hs_clip(L, Tb, top, floor, w, k, body, off, side_arm=None, legs=None, nc_out=0.25, fc=14.0, tilt=0.20, root=None,
            planted=None, meta=None):
    """HandleCycle (ANIM §10.4): a dribble loop with the ball in hand at normalised phase 0 / 0.5
    (t = 0, Tb) and on the floor at 0.25 / 0.75 (t = Tb/2, 3Tb/2). body(P, t) sets pelvis / spine /
    look (+ legs if legs is None); off(t) = the free arm (chest space)."""
    dr = Dribble(Tb, tov(top), tov(floor), w=w, side="r", k=k, tilt=tilt, fc=fc)

    def fn(t):
        P = pose()
        if legs is not None:
            P.update({k_: v for k_, v in legs(t).items() if k_ in ("pel", "pelr", "sp", "leg")})
        body(P, t)
        a = dr.arm(t)
        P["arm"] = {"r": a if dr.held(t) else reach_clamp(P, a, "r"), "l": off(t, P) if side_arm is None else side_arm(t, P)}
        P["ball"] = dr.ball(t)
        return P
    return Clip(fn, hold=lambda t: "r" if dr.held(t) else "", floor=(round(Tb / 2, 3), round(1.5 * Tb, 3)),
                top=(0.0, round(Tb, 3)), root=root, planted=planted, meta=dict(meta or {}, bounce=Tb))


def _bob(t, Tb, ph=0.06):
    """Dribble push rhythm: -1 right after the top (hand pushes, shoulders drop), +1 half a bounce later."""
    return math.cos(2 * math.pi * (t - ph) / Tb)


def clip_hs_stand_r():
    L, Tb = 0.96, 0.48
    feet = stance_feet(0.25, 0.13, -0.06, 12.0, -20.0)

    def body(P, t):
        b = _bob(t, Tb)
        a = 2 * math.pi * t / L
        P["pel"] = V(-0.012 + 0.006 * math.sin(a), 0.02, -0.13 - 0.010 * b)
        P["pelr"] = (9.0, 0.6 * b, -7.0)
        P["sp"] = spine(13.0 + 1.2 * b, -1.4 * b, 2.0 + 1.5 * math.sin(a))
        P["look"] = (1.5, 0.0, 3.0 * math.sin(a + 0.7))
        P["leg"] = dict(feet)

    def off(t, P):
        return guard_off("l", 0.012 * math.cos(2 * math.pi * t / Tb), fwd=0.02)
    return hs_clip(L, Tb, (-0.38, 0.28, 0.84), (-0.42, 0.36, BALL_R), 0.07, 0.42, body, off)


def clip_hs_live_r():
    # low and quick, lead (off) shoulder turned in toward the defender, ball side away
    L, Tb = 0.56, 0.28
    feet = stance_feet(0.27, 0.15, -0.10, 16.0, -22.0, 6.0)

    def body(P, t):
        b = _bob(t, Tb, 0.04)
        P["pel"] = V(-0.02, 0.02, -0.17 - 0.008 * b)
        P["pelr"] = (13.0, 0.8 * b, -13.0)
        P["sp"] = spine(21.0 + 1.5 * b, -1.6 * b, -6.0)
        P["look"] = (0.0, 0.0, 4.0)
        P["leg"] = dict(feet)

    def off(t, P):
        return guard_off("l", -0.10 + 0.01 * math.cos(2 * math.pi * t / Tb), out=0.08, fwd=0.10)
    return hs_clip(L, Tb, LIVE_TOP["r"], (-0.41, 0.35, BALL_R), 0.05, 0.25, body, off, fc=16.0)


def gait_legs(T, v, **kw):
    c = clip_gait(T, v, 0.0, **kw)
    return c.fn


def clip_hs_walk_r():
    L, Tb = 0.84, 0.42
    legs = gait_legs(0.84, 1.5, duty=0.62, lat=0.095, fo=-0.03, style="fwd", lift=0.05, sw_pitch=22.0, toe_off=32.0,
                     heel=-14.0, pel=-0.04, amp=0.012, flight=False, pitch=4.0, arm_amp=0.35, yaw_amp=4.0, lean_amp=2.0,
                     sway=0.016)

    def body(P, t):
        b = _bob(t, Tb)
        p, ln, yw = P["pelr"]
        P["pelr"] = (p + 3.0, ln, yw - 5.0)
        P["sp"] = spine(10.0 + b, -1.0 * b, 3.0)
        P["look"] = (1.0, 0.0, 0.0)

    def off(t, P):
        return guard_off("l", -0.06 + 0.01 * math.cos(2 * math.pi * t / 0.84), out=0.02)
    return hs_clip(L, Tb, (-0.35, 0.32, 0.88), (-0.37, 0.52, BALL_R), 0.06, 0.38, body, off, legs=legs)


def clip_hs_jog_r():
    L, Tb = 0.72, 0.36
    legs = gait_legs(0.72, 3.0, duty=0.26, lat=0.095, fo=-0.08, style="fwd", lift=0.11, sw_pitch=48.0, toe_off=42.0,
                     heel=-8.0, pel=-0.05, amp=0.020, pitch=6.0, arm_amp=0.70)
    T = 0.72

    def body(P, t):
        b = _bob(t, Tb)
        p, ln, yw = P["pelr"]
        P["pelr"] = (p + 2.0, ln, yw - 4.0)
        P["sp"] = spine(9.0 + b, -ln * 0.8, -yw * 1.2 + 4.0)
        P["look"] = (2.0, 0.0, 0.0)

    def off(t, P):
        return pump_arm("l", t / T - 0.03 + 0.5, 0.55, lift=0.05, out=0.02)
    return hs_clip(L, Tb, (-0.33, 0.38, 0.92), (-0.35, 0.62, BALL_R), 0.06, 0.32, body, off, legs=legs)


def clip_hs_run_r():
    L, Tb = 0.72, 0.36
    g = gait_run(4.4, 0.262)
    T = g.T

    def legs(t):
        return loco(g, t, -0.06, 0.02, 0.04, 5.0, 3.0, 0.01, 7.0, 6.0, extra_yaw=-3.0)

    def body(P, t):
        b = _bob(t, Tb)
        p, ln, yw = P["pelr"]
        P["sp"] = spine(8.0 + b, -ln * 0.9, -yw * 1.4 + 3.0)
        P["look"] = (2.0, 0.0, 0.0)

    def off(t, P):
        return swing_arm("l", t, T, g.td["l"] / T - 0.03 + 0.5, (0.16, 0.26, 1.18), (0.27, -0.12, 1.06), (0.6, -0.7, -0.5),
                         40.0, 20.0)
    return hs_clip(L, Tb, (-0.31, 0.42, 0.95), (-0.34, 0.80, BALL_R), 0.06, 0.28, body, off, legs=legs)


def clip_hs_sprint_r():
    L, Tb = 0.60, 0.30
    g = gait_sprint(5.6, 0.138, SPR_SW_V3)
    T = g.T

    def legs(t):
        return loco(g, t, -0.07, 0.018, 0.07, 6.0, 3.0, 0.008, 9.0, 8.0, extra_yaw=-2.0)

    def body(P, t):
        p, ln, yw = P["pelr"]
        P["sp"] = spine(10.0 + 0.8 * _bob(t, Tb), -ln * 0.9, -yw * 1.4 + 2.0)
        P["look"] = (2.0, 0.0, 0.0)

    def off(t, P):
        return swing_arm("l", t, T, g.td["l"] / T - 0.03 + 0.5, (0.13, 0.34, 1.38), (0.26, -0.30, 1.08), (0.55, -0.8, -0.45),
                         30.0, 20.0, bulge=0.05)
    return hs_clip(L, Tb, (-0.29, 0.50, 1.00), (-0.32, 1.00, BALL_R), 0.05, 0.28, body, off, legs=legs)


def clip_hs_armbar_r():
    # Arm Bar (GP §7.3): defender trailing on the off-hand side; off forearm barred out at chest height,
    # body leaning into it, ball low on the far side
    L, Tb = 1.00, 0.50
    feet = stance_feet(0.28, 0.08, -0.04, 16.0, -18.0, 5.0)

    def body(P, t):
        b = _bob(t, Tb)
        a = 2 * math.pi * t / L
        P["pel"] = V(0.02, 0.0, -0.16 - 0.008 * b)
        P["pelr"] = (11.0, 4.0, 6.0)
        P["sp"] = spine(16.0 + b, 5.0, 7.0 + 2.0 * math.sin(a))
        P["look"] = (2.0, 0.0, -6.0)
        P["leg"] = dict(feet)

    def off(t, P):
        return bar_arm("l", 0.015 * math.sin(2 * math.pi * t / L))
    return hs_clip(L, Tb, (-0.33, 0.20, 0.83), (-0.40, 0.28, BALL_R), 0.06, 0.30, body, off)


def clip_hs_pickup_r():
    # dribble -> two-hand pocket: the right hand rides the ball up off the top, the left closes on it
    L = 0.30
    tp = KV([(0.0, (-0.37, 0.28, 0.72)), (0.12, (-0.30, 0.30, 0.86)), (0.22, (-0.17, 0.30, 1.02)), (0.30, (-0.13, 0.29, 1.06))])
    ball = BallPath([("carry", 0.0, L, tp)])
    ncr = KV([(0.0, nc_top("r")), (0.12, (-0.55, -0.35, 0.75)), (0.22, (-0.80, -0.30, 0.25)), (0.30, (-0.85, -0.30, 0.05))])
    R = HandTrack("r", ball, [(0.0, L)], ncr, hint_fw("r"), KV([(0.0, pole_dr("r")), (0.30, (-0.8, -0.3, -0.6))]),
                  lambda t: ready_hand("r"))
    Lh = HandTrack("l", ball, [(0.18, L)], V(0.85, -0.25, 0.05), V(0.05, 1.0, 0.2), V(0.8, -0.2, -0.6),
                   lambda t: guard_off("l", -0.05), blend=0.16)
    body = body_keys([(0.0, (-0.02, 0.02, -0.16)), (0.30, (-0.01, 0.02, -0.12))], [(0.0, (12, 0, -10)), (0.30, (8, 0, -6))],
                     [(0.0, (19, 0, -4)), (0.30, (9, 0, 2))], [(0.0, (0, 0, 4)), (0.30, (-2, 0, 0))])
    feet = stance_feet(0.26, 0.13, -0.07, 14.0, -20.0, 5.0)
    return ball_clip(L, None, [], lambda P, t: (body(P, t), P.update(leg=dict(feet))), ball, {"r": R, "l": Lh},
                     dict(gait=None))


def clip_hs_switch_r():
    # silent hand switch at a floor contact (Deck reconciliation): a short low pound across the front
    L = 0.28
    ball = BallPath([("top", 0.0, (-0.37, 0.27, 0.68)), ("floor", 0.14, (-0.02, 0.40)), ("top", 0.28, (0.37, 0.27, 0.68))])
    R = HandTrack("r", ball, [(0.0, 0.03)], nc_side("r", 0.55, 0.2, 0.8), hint_fw("r"), pole_dr("r"),
                  lambda t: guard_off("r", -0.10, out=0.08, fwd=0.10), blend=0.14)
    Lh = HandTrack("l", ball, [(0.25, 0.28)], nc_side("l", 0.50, 0.2, 0.85), hint_fw("l"), pole_dr("l"),
                   lambda t: guard_off("l", -0.10, out=0.08, fwd=0.10), blend=0.12)
    body = body_keys([(0.0, (-0.02, 0.02, -0.17)), (0.14, (0.0, 0.02, -0.18)), (0.28, (0.02, 0.02, -0.17))],
                     [(0.0, (13, 0, -13)), (0.14, (13, 0, 0)), (0.28, (13, 0, 13))],
                     [(0.0, (21, 0, -6)), (0.14, (22, 0, 0)), (0.28, (21, 0, 6))], [(0.0, (0, 0, 4)), (0.28, (0, 0, -4))])
    feet = stance_feet(0.27, 0.12, -0.04, 16.0, -18.0, 6.0)
    return ball_clip(L, None, [], lambda P, t: (body(P, t), P.update(leg=dict(feet))), ball, {"r": R, "l": Lh}, {})


def clip_hs_triple():
    # triple threat: ball on the right hip in both hands, weight on the left (pivot) foot, eyes up
    L = 1.20
    a = lambda t: 2 * math.pi * t / L     # noqa: E731
    C = lambda t: V(-0.24 + 0.012 * math.sin(a(t)), 0.20 + 0.01 * math.sin(2 * a(t)), 1.02 + 0.012 * math.cos(a(t)))  # noqa: E731
    ball = BallPath([("carry", 0.0, L, Track([(i * L / 12, tuple(C(i * L / 12))) for i in range(13)], loop=L))])
    R = HandTrack("r", ball, [(0.0, L)], V(-0.55, 0.05, 0.84), V(-0.2, 0.9, -0.3), V(-0.8, -0.2, -0.55), lambda t: ready_hand("r"),
                  fc=16.0)
    Lh = HandTrack("l", ball, [(0.0, L)], V(0.25, 0.55, -0.80), V(-0.9, 0.3, 0.0), V(0.7, -0.4, -0.6), lambda t: guard_off("l"),
                   fc=12.0)
    feet = {"l": foot_plant("l", 0.20, 0.12, 10.0, 0.0, kout=10.0), "r": foot_plant("r", -0.24, -0.10, -24.0, 3.0, kout=10.0)}

    def body(P, t):
        P["pel"] = V(0.03 + 0.008 * math.sin(a(t)), 0.0, -0.15 + 0.006 * math.cos(2 * a(t)))
        P["pelr"] = (14.0, 2.5, -16.0 + 3.0 * math.sin(a(t)))
        P["sp"] = spine(16.0, -2.0, 6.0 - 3.0 * math.sin(a(t)))
        P["look"] = (-1.0, 0.0, 6.0 * math.sin(a(t) + 0.8))
        P["leg"] = dict(feet)
    return ball_clip(L, STATIC_ROOT, [], body, ball, {"r": R, "l": Lh}, dict(speed=0.0))


def clip_hs_protect_r():
    # Hip Tuck (0.25 s, GP §7.3 tuck): off the dribble at speed, the ball is pulled to the right hip,
    # the lead (left) shoulder rotates 35 deg into the defender, running steps continue (rm 0.75 v0)
    L = 0.25
    root = mv_root("hs_protect_r", [(0.0, 0.0), (L, 0.0)])
    tp = KV([(0.0, (-0.31, 0.42, 0.92)), (0.09, (-0.30, 0.24, 1.00)), (0.16, (-0.27, 0.10, 1.03)), (L, (-0.26, 0.09, 1.04))])
    ball = BallPath([("carry", 0.0, L, tp)])
    ncr = KV([(0.0, nc_top("r")), (0.09, (-0.60, -0.10, 0.80)), (0.16, (-0.62, 0.42, 0.72)), (L, (-0.62, 0.44, 0.70))])
    R = HandTrack("r", ball, [(0.0, L)], ncr, V(-0.1, 0.4, -0.9), KV([(0.0, pole_dr("r")), (0.16, (-0.6, 0.7, -0.4))]),
                  lambda t: ready_hand("r"), fc=20.0)
    Lh = HandTrack("l", ball, [], nc_top("l"), hint_fw("l"), pole_dr("l"),
                   lambda t: dict(guard_off("l", -0.10 * smoothstep(0, 0.15, t), out=0.04 * smoothstep(0, 0.15, t), fwd=0.0),
                                  pole=V(0.9, -0.3, -0.6)))
    sw1 = sw(0.12, 55.0)
    plants = [
        plan(root, "l", -0.24, 0.02, 0.10, -0.10, yaw=6.0, pitch=ST_FWD(-6.0, 40.0), swing=sw1),
        plan(root, "r", 0.03, 0.22, 0.12, -0.08, yaw=-10.0, pitch=ST_FWD(-6.0, 38.0), swing=sw1),
        plan(root, "l", 0.24, 0.44, 0.10, -0.08, yaw=6.0, pitch=ST_FWD(-6.0, 40.0), swing=sw1),
    ]
    body = body_keys([(0.0, (0.0, 0.03, -0.07)), (0.12, (0.01, 0.03, -0.12)), (L, (0.0, 0.03, -0.10))],
                     [(0.0, (7, 0, -2)), (0.12, (12, -3, -24)), (L, (12, -3, -26))],
                     [(0.0, (8, 0, 2)), (0.12, (14, -3, -12)), (L, (14, -3, -12))],
                     [(0.0, (2, 0, 0)), (L, (2, 0, 4))])
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta("tuck", L, ankle=False))


# -------------------------------------------------------------------------------- dribble moves
# Live-dribble anchors (= hs_live_r at phase 0; the mirrored left-hand set is hs_live_l)
LIVE_TOP = {"r": (-0.37, 0.28, 0.72), "l": (0.37, 0.28, 0.72)}
LIVE_FEET = {"l": (0.27, 0.15, 16.0), "r": (0.27, -0.10, -22.0)}      # lat, fwd, yaw (body frame) under hs_live_r
LIVE_BODY = dict(pel=(-0.02, 0.02, -0.17), pelr=(13.0, 0.0, -13.0), sp=(21.0, 0.0, -6.0), look=(0.0, 0.0, 4.0))


def mirror_body(b):
    """hs_live_l body values from the right-hand ones."""
    x, f, z = b["pel"]
    p, r, y = b["pelr"]
    sp, sr, sy = b["sp"]
    lp, lr, ly = b["look"]
    return dict(pel=(-x, f, z), pelr=(p, -r, -y), sp=(sp, -sr, -sy), look=(lp, -lr, -ly))


LIVE_BODY_L = mirror_body(LIVE_BODY)


def live_plant(root, s, t1, pitch=None, at=0.0, **kw):
    lat, fo, yw = LIVE_FEET[s]
    return plan(root, s, -9.0, t1, lat, fo, at=at, yaw=yw, pitch=pitch or HOLDP(6.0), kout=10.0, **kw)


def scaler(L, L0):
    k = L / L0
    return lambda x: round(x * k, 3)


def clip_cross_like(name, move, L, L0=0.45, legs="own"):
    """Crossover (right -> left, low under the knees): the left foot steps out wide, the right foot
    pushes and crosses over; weight transfers right -> left, hips and shoulders swing to the new
    ball side, the body turns 25 deg toward the cut (server exit heading)."""
    T = scaler(L, L0)
    root = mv_root(name, [(0.0, 0.0), (T(0.08), 0.0), (T(0.32), 21.0), (L, 25.0)])
    ball = BallPath([("top", 0.0, LIVE_TOP["r"]), ("floor", T(0.15), (-0.01, 0.46)), ("top", T(0.29), (0.38, 0.30, 0.66)),
                     ("carry", T(0.29), L, KV([(T(0.29), (0.38, 0.30, 0.66)), (L, LIVE_TOP["l"])]))])
    R = HandTrack("r", ball, [(0.0, T(0.04))], nc_side("r", 0.72, 0.22, 0.66), V(0.30, 1.0, -0.1), pole_dr("r"),
                  lambda t: guard_off("r", -0.10, out=0.08, fwd=0.10), blend=0.16)
    Lh = HandTrack("l", ball, [(T(0.25), L)], KV([(T(0.25), nc_side("l", 0.62, 0.2, 0.75)), (L, nc_top("l"))]), hint_fw("l"),
                   pole_dr("l"), lambda t: guard_off("l", -0.10, out=0.08, fwd=0.10), blend=0.10)
    B0, B1 = LIVE_BODY, LIVE_BODY_L
    body = body_keys(
        [(0.0, B0["pel"]), (T(0.10), (-0.03, 0.03, -0.20)), (T(0.24), (0.05, 0.03, -0.19)), (L, B1["pel"])],
        [(0.0, B0["pelr"]), (T(0.12), (14.0, 7.0, -4.0)), (T(0.26), (14.0, 4.0, 9.0)), (L, B1["pelr"])],
        [(0.0, B0["sp"]), (T(0.12), (23.0, 6.0, 0.0)), (T(0.28), (22.0, 2.0, 6.0)), (L, B1["sp"])],
        [(0.0, B0["look"]), (T(0.15), (2.0, 0.0, 0.0)), (L, B1["look"])])
    plants = [
        live_plant(root, "r", T(0.14), pitch=PUSH(T(0.14), 42.0, tl=T(0.08))),
        live_plant(root, "l", T(0.03), pitch=PUSH(T(0.03), 14.0, tl=0.04)),
        plan(root, "l", T(0.12), T(0.34), 0.31, 0.12, at=T(0.12), yaw=26.0, pitch=LANDP(T(0.12), T(0.34), -2.0, 34.0), kout=10.0,
             swing=sw(0.06, 18.0)),
        plan(root, "r", T(0.31), 9.0, 0.10, 0.10, at=T(0.40), yaw=-6.0, pitch=LAND(T(0.31), -2.0), kout=10.0,
             swing=sw(0.09, 30.0, bulge=V(0.0, 0.10, 0.0))),
        plan(root, "l", T(0.43), 9.0, 0.27, -0.08, at=L + 0.06, yaw=18.0, pitch=LAND(T(0.43), 4.0), kout=10.0,
             swing=sw(0.05, 14.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta(move, L, legs))


def clip_mv_cross_r():
    return clip_cross_like("mv_cross_r", "cross", 0.45)


def clip_bk_cross_r():
    return clip_cross_like("bk_cross_r", "cross_esc", 0.41, legs="loco")


def clip_btl_like(name, move, L, L0=0.50, legs="own"):
    """Between the legs, front -> back: the left foot lunges forward, the ball is pounded under the
    crotch from front-right to back-left and gathered behind the left hip, then brought forward."""
    T = scaler(L, L0)
    root = mv_root(name, [(0.0, 0.0), (T(0.10), 2.0), (T(0.38), 20.0), (L, 25.0)])
    ball = BallPath([("top", 0.0, LIVE_TOP["r"]), ("floor", T(0.19), (0.02, 0.10)), ("top", T(0.33), (0.36, -0.02, 0.62)),
                     ("carry", T(0.33), L, KV([(T(0.33), (0.36, -0.02, 0.62)), (T(0.42), (0.38, 0.14, 0.66)), (L, LIVE_TOP["l"])]))])
    R = HandTrack("r", ball, [(0.0, T(0.05))], KV([(0.0, nc_top("r")), (T(0.05), (-0.55, -0.55, 0.68))]), V(0.15, 1.0, -0.4),
                  pole_dr("r"), lambda t: guard_off("r", -0.12, out=0.10, fwd=0.08), blend=0.16)
    Lh = HandTrack("l", ball, [(T(0.29), L)], KV([(T(0.29), (0.55, 0.45, 0.70)), (T(0.40), nc_side("l")), (L, nc_top("l"))]),
                   KV([(T(0.29), (0.1, 1.0, -0.3)), (L, hint_fw("l"))]), KV([(T(0.29), (0.8, 0.3, -0.5)), (L, pole_dr("l"))]),
                   lambda t: guard_off("l", -0.08, out=0.10, fwd=0.06), blend=0.12)
    B0, B1 = LIVE_BODY, LIVE_BODY_L
    body = body_keys(
        [(0.0, B0["pel"]), (T(0.14), (0.02, 0.04, -0.23)), (T(0.30), (0.05, 0.0, -0.22)), (L, B1["pel"])],
        [(0.0, B0["pelr"]), (T(0.14), (18.0, 4.0, 2.0)), (T(0.32), (16.0, 3.0, 10.0)), (L, B1["pelr"])],
        [(0.0, B0["sp"]), (T(0.16), (24.0, 3.0, -4.0)), (T(0.32), (23.0, 2.0, 4.0)), (L, B1["sp"])],
        [(0.0, B0["look"]), (T(0.20), (3.0, 0.0, 2.0)), (L, B1["look"])])
    plants = [
        live_plant(root, "l", T(0.04), pitch=PUSH(T(0.04), 14.0, tl=0.04)),
        live_plant(root, "r", T(0.24), pitch=PUSH(T(0.24), 36.0, tl=T(0.10))),
        plan(root, "l", T(0.12), T(0.36), 0.25, 0.30, at=T(0.12), yaw=20.0, pitch=LANDP(T(0.12), T(0.36), -6.0, 26.0), kout=10.0,
             swing=sw(0.07, 22.0)),
        plan(root, "r", T(0.36), 9.0, 0.22, 0.10, at=T(0.46), yaw=-14.0, pitch=LAND(T(0.36), -2.0), kout=10.0,
             swing=sw(0.07, 24.0)),
        plan(root, "l", T(0.46), 9.0, 0.27, -0.08, at=L + 0.04, yaw=18.0, pitch=LAND(T(0.46), 4.0), kout=10.0,
             swing=sw(0.05, 12.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta(move, L, legs))


def clip_mv_btl_r():
    return clip_btl_like("mv_btl_r", "btl", 0.50)


def clip_bk_btl_r():
    return clip_btl_like("bk_btl_r", "btl_esc", 0.45, legs="loco")


def clip_btb_like(name, move, L, L0=0.55, legs="own"):
    """Behind the back: the right hand wraps the ball around the right hip and slings it behind the
    back; it bounces off to the left, hips open toward the cut, the left hand picks it up in stride."""
    T = scaler(L, L0)
    root = mv_root(name, [(0.0, 0.0), (T(0.10), 3.0), (T(0.36), 22.0), (L, 25.0)])
    wrap = KV([(0.0, LIVE_TOP["r"]), (T(0.08), (-0.40, 0.10, 0.78)), (T(0.15), (-0.30, -0.10, 0.86)), (T(0.19), (-0.17, -0.13, 0.87))])
    ball = BallPath([("carry", 0.0, T(0.19), wrap), ("floor", T(0.31), (0.30, 0.12)), ("top", T(0.43), (0.38, 0.30, 0.68)),
                     ("carry", T(0.43), L, KV([(T(0.43), (0.38, 0.30, 0.68)), (L, LIVE_TOP["l"])]))])
    ncr = KV([(0.0, nc_top("r")), (T(0.08), (-0.75, -0.45, 0.45)), (T(0.15), (-0.75, -0.55, 0.30)), (T(0.19), (-0.80, -0.50, 0.30))])
    hr = KV([(0.0, hint_fw("r")), (T(0.10), (0.1, -0.2, -1.0)), (T(0.19), (1.0, 0.0, -0.4))])
    R = HandTrack("r", ball, [(0.0, T(0.19))], ncr, hr, KV([(0.0, pole_dr("r")), (T(0.12), (-0.8, -0.6, 0.0)), (T(0.19), (-0.6, -0.8, 0.1))]),
                  lambda t: guard_off("r", -0.10, out=0.08, fwd=0.08), blend=0.18)
    Lh = HandTrack("l", ball, [(T(0.39), L)], KV([(T(0.39), nc_side("l", 0.6, 0.3, 0.75)), (L, nc_top("l"))]), hint_fw("l"),
                   pole_dr("l"), lambda t: guard_off("l", -0.12, out=0.12, fwd=0.05), blend=0.12)
    B0, B1 = LIVE_BODY, LIVE_BODY_L
    body = body_keys(
        [(0.0, B0["pel"]), (T(0.12), (-0.02, 0.03, -0.19)), (T(0.32), (0.05, 0.02, -0.20)), (L, B1["pel"])],
        [(0.0, B0["pelr"]), (T(0.14), (8.0, 3.0, 10.0)), (T(0.30), (12.0, 4.0, 20.0)), (L, B1["pelr"])],
        [(0.0, B0["sp"]), (T(0.14), (8.0, 1.0, -14.0)), (T(0.30), (18.0, 3.0, -2.0)), (L, B1["sp"])],
        [(0.0, B0["look"]), (T(0.16), (1.0, 0.0, 6.0)), (L, B1["look"])])
    plants = [
        live_plant(root, "l", T(0.05), pitch=PUSH(T(0.05), 12.0, tl=0.04)),
        live_plant(root, "r", T(0.22), pitch=PUSH(T(0.22), 40.0, tl=T(0.10))),
        plan(root, "l", T(0.15), T(0.42), 0.32, 0.16, at=T(0.15), yaw=42.0, pitch=LANDP(T(0.15), T(0.42), -4.0, 30.0), kout=10.0,
             swing=sw(0.06, 18.0)),
        plan(root, "r", T(0.38), 9.0, 0.14, 0.12, at=T(0.48), yaw=-4.0, pitch=LAND(T(0.38), -2.0), kout=10.0,
             swing=sw(0.09, 30.0, bulge=V(0.0, 0.08, 0.0))),
        plan(root, "l", T(0.52), 9.0, 0.27, -0.08, at=L + 0.06, yaw=18.0, pitch=LAND(T(0.52), 4.0), kout=10.0,
             swing=sw(0.05, 14.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta(move, L, legs))


def clip_mv_btb_r():
    return clip_btb_like("mv_btb_r", "btb", 0.55)


def clip_bk_btb_r():
    return clip_btb_like("bk_btb_r", "btb_esc", 0.50, legs="loco")


def clip_mv_inout_r():
    """In-and-out: the hand drags the ball toward the middle with the palm on the outside, rolls
    over it and pushes it back out; head, shoulders and a left jab sell the crossover."""
    L = 0.40
    root = mv_root("mv_inout_r", [(0.0, 0.0), (0.12, 6.0), (0.30, -2.0), (L, 0.0)])
    drag = KV([(0.0, LIVE_TOP["r"]), (0.06, (-0.27, 0.29, 0.68)), (0.11, (-0.20, 0.31, 0.66))])
    ball = BallPath([("carry", 0.0, 0.11, drag), ("floor", 0.23, (-0.42, 0.44)), ("top", 0.36, (-0.38, 0.28, 0.68)),
                     ("carry", 0.36, L, KV([(0.36, (-0.38, 0.28, 0.68)), (L, LIVE_TOP["r"])]))])
    ncr = KV([(0.0, nc_side("r", 0.65, 0.2, 0.72)), (0.06, (-0.2, -0.25, 0.95)), (0.11, (0.62, -0.20, 0.75))])
    R = HandTrack("r", ball, [(0.0, 0.11), (0.33, L)], lambda t: ev(ncr, t) if t < 0.2 else nc_side("r", 0.55, 0.2, 0.8),
                  hint_fw("r"), pole_dr("r"), lambda t: ready_hand("r"), k=0.45)
    Lh = HandTrack("l", ball, [], nc_top("l"), hint_fw("l"), pole_dr("l"),
                   lambda t: guard_off("l", -0.10 + 0.05 * bump(t, 0.0, 0.25), out=0.08 + 0.05 * bump(t, 0.0, 0.25), fwd=0.10))
    B0 = LIVE_BODY
    body = body_keys(
        [(0.0, B0["pel"]), (0.10, (0.05, 0.03, -0.19)), (0.24, (-0.04, 0.03, -0.18)), (L, B0["pel"])],
        [(0.0, B0["pelr"]), (0.10, (14.0, 6.0, 4.0)), (0.26, (13.0, -3.0, -16.0)), (L, B0["pelr"])],
        [(0.0, B0["sp"]), (0.10, (22.0, 6.0, 6.0)), (0.26, (21.0, -2.0, -9.0)), (L, B0["sp"])],
        [(0.0, B0["look"]), (0.10, (1.0, 0.0, 12.0)), (0.26, (0.0, 0.0, 0.0)), (L, B0["look"])])
    plants = [
        live_plant(root, "l", 0.03, pitch=PUSH(0.03, 12.0, tl=0.03)),
        plan(root, "l", 0.09, 0.27, 0.36, 0.18, at=0.09, yaw=24.0, pitch=LANDP(0.09, 0.27, -2.0, 24.0), kout=10.0, swing=sw(0.05, 14.0)),
        live_plant(root, "r", 0.16, pitch=PUSH(0.16, 30.0, tl=0.07)),
        plan(root, "r", 0.27, 9.0, 0.27, -0.08, at=0.38, yaw=-22.0, pitch=LAND(0.27, -2.0, 6.0), kout=10.0, swing=sw(0.06, 20.0)),
        plan(root, "l", 0.36, 9.0, 0.27, 0.15, at=0.46, yaw=16.0, pitch=LAND(0.36, -2.0, 6.0), kout=10.0, swing=sw(0.05, 16.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta("inout", L))


def clip_hesi_like(name, move, L, L0=0.40, legs="own"):
    """Hesitation: brake on a staggered stop step, the dribble comes up to the high hip, the chest
    rises and the eyes go to the rim (sells the pull-up), weight stays loaded on the front foot."""
    T = scaler(L, L0)
    root = mv_root(name, [(0.0, 0.0), (L, 0.0)])
    hi = (-0.34, 0.27, 0.96)
    ball = BallPath([("top", 0.0, LIVE_TOP["r"]), ("floor", T(0.12), (-0.41, 0.42)), ("top", T(0.28), hi),
                     ("carry", T(0.28), L, KV([(T(0.28), hi), (L, (-0.35, 0.28, 0.93))]))])
    R = HandTrack("r", ball, [(0.0, T(0.04)), (T(0.24), L)], nc_top("r", 0.3, 0.28), hint_fw("r"), pole_dr("r"),
                  lambda t: ready_hand("r"), k=0.40)
    Lh = HandTrack("l", ball, [], nc_top("l"), hint_fw("l"), pole_dr("l"),
                   lambda t: guard_off("l", -0.10 + 0.10 * smoothstep(0.0, T(0.28), t), out=0.08, fwd=0.10))
    B0 = LIVE_BODY
    body = body_keys(
        [(0.0, B0["pel"]), (T(0.10), (-0.01, 0.0, -0.19)), (T(0.28), (-0.01, 0.0, -0.08)), (L, (-0.01, 0.0, -0.09))],
        [(0.0, B0["pelr"]), (T(0.10), (10.0, 0.0, -10.0)), (T(0.28), (5.0, 0.0, -6.0)), (L, (6.0, 0.0, -6.0))],
        [(0.0, B0["sp"]), (T(0.10), (16.0, 0.0, -4.0)), (T(0.28), (4.0, 0.0, -2.0)), (L, (5.0, 0.0, -2.0))],
        [(0.0, B0["look"]), (T(0.14), (-2.0, 0.0, 2.0)), (T(0.28), (-9.0, 0.0, 0.0)), (L, (-8.0, 0.0, 0.0))])
    plants = [
        live_plant(root, "l", T(0.00), pitch=PUSH(T(0.00), 14.0, tl=0.04)),
        plan(root, "l", T(0.08), 9.0, 0.26, 0.24, at=T(0.08), yaw=12.0, pitch=LAND(T(0.08), -12.0, th=0.08), kout=10.0, swing=sw(0.06, 20.0)),
        live_plant(root, "r", T(0.10), pitch=PUSH(T(0.10), 30.0, tl=0.06)),
        plan(root, "r", T(0.24), 9.0, 0.25, -0.04, at=T(0.30), yaw=-16.0, pitch=LAND(T(0.24), -4.0, 4.0), kout=10.0, swing=sw(0.06, 22.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta(move, L, legs))


def clip_mv_hesi_r():
    return clip_hesi_like("mv_hesi_r", "hesi", 0.40)


def clip_bk_hesi_r():
    return clip_hesi_like("bk_hesi_r", "hesi_esc", 0.36, legs="loco")


def clip_spin_like(name, move, L, L0=0.75, legs="own"):
    """Twirl (reverse spin): plant the left foot, swing the right leg back around (clockwise from
    above), ball pulled tight to the right hip, head whips around first; coming out the ball is
    bounced to the left hand (GP: hand swaps). Body yaw -335 = one turn ending 25 deg toward the cut."""
    T = scaler(L, L0)
    root = mv_root(name, [(0.0, 0.0), (T(0.06), -4.0), (T(0.20), -80.0), (T(0.36), -195.0), (T(0.52), -300.0),
                          (T(0.66), -333.0), (L, -335.0)])
    hip = (-0.30, 0.04, 0.90)
    pull = KV([(0.0, LIVE_TOP["r"]), (T(0.10), (-0.36, 0.12, 0.84)), (T(0.16), hip), (T(0.40), (-0.28, 0.02, 0.92)),
               (T(0.46), (-0.20, 0.10, 0.86))])
    ball = BallPath([("carry", 0.0, T(0.46), pull), ("floor", T(0.56), (0.18, 0.36)), ("top", T(0.67), (0.38, 0.30, 0.68)),
                     ("carry", T(0.67), L, KV([(T(0.67), (0.38, 0.30, 0.68)), (L, LIVE_TOP["l"])]))])
    ncr = KV([(0.0, nc_top("r")), (T(0.12), (-0.70, -0.55, 0.45)), (T(0.40), (-0.72, -0.50, 0.45)), (T(0.46), (-0.55, -0.35, 0.75))])
    R = HandTrack("r", ball, [(0.0, T(0.46))], ncr, KV([(0.0, hint_fw("r")), (T(0.14), (0.0, 0.55, -0.85)), (T(0.46), (0.3, 0.9, -0.3))]),
                  KV([(0.0, pole_dr("r")), (T(0.14), (-0.6, -0.8, 0.1)), (T(0.46), pole_dr("r"))]),
                  lambda t: guard_off("r", -0.10, out=0.08, fwd=0.08), blend=0.16)
    Lh = HandTrack("l", ball, [(T(0.63), L)], KV([(T(0.63), nc_side("l", 0.6, 0.25, 0.75)), (L, nc_top("l"))]), hint_fw("l"),
                   pole_dr("l"), lambda t: guard_off("l", -0.04, out=0.06, fwd=0.02), blend=0.12)
    B1 = LIVE_BODY_L
    body = body_keys(
        [(0.0, LIVE_BODY["pel"]), (T(0.12), (0.03, 0.0, -0.21)), (T(0.40), (0.0, 0.0, -0.20)), (T(0.60), (0.02, 0.02, -0.20)),
         (L, B1["pel"])],
        [(0.0, LIVE_BODY["pelr"]), (T(0.12), (15.0, 3.0, -6.0)), (T(0.40), (14.0, 0.0, 0.0)), (T(0.62), (14.0, 2.0, 6.0)),
         (L, B1["pelr"])],
        [(0.0, LIVE_BODY["sp"]), (T(0.12), (20.0, 2.0, -24.0)), (T(0.36), (18.0, 0.0, -14.0)), (T(0.56), (19.0, 1.0, 2.0)),
         (L, B1["sp"])],
        [(0.0, LIVE_BODY["look"]), (T(0.12), (2.0, 0.0, -40.0)), (T(0.32), (0.0, 0.0, -30.0)), (T(0.52), (0.0, 0.0, -8.0)),
         (L, B1["look"])])
    plants = [
        # left: pivot on the ball of the foot, turning with the body, then swing around
        plan(root, "l", -9.0, T(0.38), 0.22, 0.10, at=T(0.16), yaw=14.0, follow=0.95, anchor="ball",
             pitch=[(0.0, 6.0), (T(0.10), 10.0), (T(0.32), 12.0), (T(0.38), 30.0)], kout=10.0),
        # right: push, swing back and around (big arc), land, pivot while the left comes around
        live_plant(root, "r", T(0.08), pitch=PUSH(T(0.08), 34.0, tl=0.05)),
        plan(root, "r", T(0.28), T(0.64), 0.22, 0.0, at=T(0.46), yaw=-10.0, follow=0.85, anchor="ball",
             pitch=[(T(0.28), 6.0), (T(0.32), 8.0), (T(0.58), 10.0), (T(0.64), 34.0)], kout=10.0,
             swing=sw(0.10, 26.0, bulge=V(0.0, 0.22, 0.0))),
        plan(root, "l", T(0.56), 9.0, 0.28, 0.12, at=T(0.60), yaw=16.0, pitch=LAND(T(0.56), -2.0, 4.0), kout=10.0,
             swing=sw(0.10, 24.0, bulge=V(0.10, 0.10, 0.0))),
        plan(root, "r", T(0.74), 9.0, 0.27, -0.08, at=L + 0.05, yaw=-20.0, pitch=LAND(T(0.74), 2.0, 6.0), kout=10.0,
             swing=sw(0.06, 16.0)),
    ]
    m = move_meta(move, L, legs)
    m["strip"] = [round(0.10 * L / 0.75, 3), round(0.40 * L / 0.75, 3)]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, m)


def clip_mv_spin_r():
    return clip_spin_like("mv_spin_r", "spin", 0.75)


def clip_bk_spin_r():
    return clip_spin_like("bk_spin_r", "spin_esc", 0.68)


def clip_mv_halfspin_r():
    """Half twirl: start the reverse pivot (back to the defender at ~150 deg), then unwind back the
    way he came, same hand; the ball stays pinned on the right hip."""
    L = 0.50
    root = mv_root("mv_halfspin_r", [(0.0, 0.0), (0.05, -4.0), (0.20, -140.0), (0.26, -150.0), (0.44, -12.0), (L, 0.0)])
    hip = (-0.31, 0.04, 0.90)
    pull = KV([(0.0, LIVE_TOP["r"]), (0.08, (-0.35, 0.12, 0.84)), (0.13, hip), (0.30, (-0.30, 0.06, 0.90)), (0.34, (-0.34, 0.18, 0.82))])
    ball = BallPath([("carry", 0.0, 0.34, pull), ("floor", 0.42, (-0.42, 0.40)), ("top", L, LIVE_TOP["r"])])
    ncr = KV([(0.0, nc_top("r")), (0.10, (-0.70, -0.55, 0.45)), (0.30, (-0.72, -0.50, 0.45)), (0.34, nc_top("r"))])
    R = HandTrack("r", ball, [(0.0, 0.34), (0.47, L)], lambda t: ev(ncr, t) if t <= 0.34 else nc_top("r"),
                  KV([(0.0, hint_fw("r")), (0.12, (0.0, 0.55, -0.85)), (0.34, hint_fw("r"))]),
                  KV([(0.0, pole_dr("r")), (0.12, (-0.6, -0.8, 0.1)), (0.34, pole_dr("r"))]), lambda t: ready_hand("r"), k=0.4)
    Lh = HandTrack("l", ball, [], nc_top("l"), hint_fw("l"), pole_dr("l"), lambda t: guard_off("l", -0.06, out=0.06, fwd=0.04))
    B0 = LIVE_BODY
    body = body_keys(
        [(0.0, B0["pel"]), (0.12, (0.02, 0.0, -0.21)), (0.30, (0.0, 0.0, -0.21)), (L, B0["pel"])],
        [(0.0, B0["pelr"]), (0.12, (15.0, 2.0, -6.0)), (0.30, (14.0, 0.0, 4.0)), (L, B0["pelr"])],
        [(0.0, B0["sp"]), (0.12, (20.0, 2.0, -20.0)), (0.30, (19.0, 0.0, 12.0)), (L, B0["sp"])],
        [(0.0, B0["look"]), (0.12, (2.0, 0.0, -36.0)), (0.24, (0.0, 0.0, -10.0)), (0.36, (0.0, 0.0, 20.0)), (L, B0["look"])])
    plants = [
        plan(root, "l", -9.0, 9.0, 0.25, 0.18, at=0.0, yaw=14.0, follow=0.9, anchor="ball",
             pitch=[(0.0, 6.0), (0.12, 10.0), (0.36, 10.0), (0.48, 6.0)], kout=10.0),
        live_plant(root, "r", 0.07, pitch=PUSH(0.07, 32.0, tl=0.05)),
        plan(root, "r", 0.20, 0.32, 0.26, 0.0, at=0.22, yaw=-12.0, pitch=[(0.20, 4.0), (0.26, 8.0), (0.32, 26.0)], kout=10.0,
             swing=sw(0.09, 24.0, bulge=V(0.0, 0.18, 0.0))),
        plan(root, "r", 0.44, 9.0, 0.27, -0.08, at=L + 0.02, yaw=-22.0, pitch=LAND(0.44, -2.0, 6.0), kout=10.0,
             swing=sw(0.09, 24.0, bulge=V(0.0, 0.16, 0.0))),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta("halfspin", L))


def clip_mv_stepback_r():
    """Rewind Step: the right (front) foot jabs and pushes, the ball is pounded once out front while
    the body hops back (rm -1.10 m), both feet land at the shot-open mark (0.35 s), the ball comes up
    into the pocket in both hands, and a gather slide absorbs the rest of the retreat."""
    L = 0.60
    root = mv_root("mv_stepback_r", [(0.0, 0.0), (L, 0.0)])
    pocket = (-0.18, 0.26, 1.00)
    ball = BallPath([("top", 0.0, LIVE_TOP["r"]), ("floor", 0.15, (-0.30, 0.52)), ("top", 0.31, (-0.31, 0.28, 0.86)),
                     ("carry", 0.31, L, KV([(0.31, (-0.31, 0.28, 0.86)), (0.42, pocket), (L, (-0.17, 0.25, 1.00))]))])
    R = HandTrack("r", ball, [(0.0, 0.04), (0.28, L)],
                  KV([(0.0, nc_top("r")), (0.31, nc_top("r", 0.4, 0.3)), (0.42, (-0.80, -0.35, 0.30)), (L, (-0.82, -0.35, 0.28))]),
                  hint_fw("r"), KV([(0.0, pole_dr("r")), (0.42, (-0.8, -0.3, -0.6))]), lambda t: ready_hand("r", z=1.06, f=0.24), k=0.4)
    Lh = HandTrack("l", ball, [(0.39, L)], V(0.85, -0.25, 0.05), V(0.05, 1.0, 0.2), V(0.8, -0.2, -0.6),
                   lambda t: guard_off("l", -0.08, out=0.04, fwd=0.04), blend=0.10)
    body = body_keys(
        [(0.0, LIVE_BODY["pel"]), (0.08, (0.0, 0.05, -0.21)), (0.22, (0.0, -0.04, -0.07)), (0.37, (0.0, 0.0, -0.21)),
         (L, (0.0, 0.02, -0.15))],
        [(0.0, LIVE_BODY["pelr"]), (0.08, (16.0, 0.0, -10.0)), (0.22, (2.0, 0.0, -8.0)), (0.38, (14.0, 0.0, -6.0)), (L, (9.0, 0.0, -6.0))],
        [(0.0, LIVE_BODY["sp"]), (0.08, (22.0, 0.0, -4.0)), (0.22, (6.0, 0.0, -2.0)), (0.38, (14.0, 0.0, 2.0)), (L, (8.0, 0.0, 3.0))],
        [(0.0, LIVE_BODY["look"]), (0.20, (-3.0, 0.0, 0.0)), (L, (-5.0, 0.0, 0.0))])
    plants = [
        plan(root, "r", -9.0, 0.11, 0.24, 0.20, at=0.0, yaw=-14.0, pitch=[(0.0, 4.0), (0.05, -6.0), (0.08, 2.0), (0.11, 30.0)], kout=10.0),
        plan(root, "l", -9.0, 0.13, 0.26, -0.04, at=0.0, yaw=14.0, pitch=PUSH(0.13, 26.0, 8.0, tl=0.06), kout=10.0),
        plan(root, "l", 0.34, 0.45, 0.26, 0.00, at=0.34, yaw=14.0, pitch=LANDP(0.34, 0.45, 16.0, 18.0, 6.0, th=0.04, tl=0.04), kout=10.0, swing=sw(0.06, 22.0, 14.0)),
        plan(root, "r", 0.36, 0.49, 0.25, 0.16, at=0.36, yaw=-12.0, pitch=LANDP(0.36, 0.49, 14.0, 16.0, 6.0, th=0.04, tl=0.04), kout=10.0, swing=sw(0.06, 20.0, 12.0)),
        plan(root, "l", 0.52, 9.0, 0.26, 0.00, at=0.58, yaw=14.0, pitch=LAND(0.52, 8.0, 4.0), kout=10.0, swing=sw(0.03, 8.0)),
        plan(root, "r", 0.57, 9.0, 0.24, 0.14, at=0.64, yaw=-12.0, pitch=LAND(0.57, 8.0, 4.0), kout=10.0, swing=sw(0.03, 8.0)),
    ]
    m = move_meta("stepback", L)
    m["ev"] = {"land": 0.35}
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, m)


def clip_mv_snatchback_r():
    """Snatchback at speed: the front (left) foot brakes hard, the push dribble out front is snatched
    back to the hip and the body slides back in two hops (rm -0.90 m)."""
    L = 0.45
    root = mv_root("mv_snatchback_r", [(0.0, 0.0), (L, 0.0)])
    ball = BallPath([("top", 0.0, (-0.31, 0.46, 0.92)), ("floor", 0.10, (-0.33, 0.80)), ("top", 0.21, (-0.33, 0.42, 0.84)),
                     ("carry", 0.21, L, KV([(0.21, (-0.33, 0.42, 0.84)), (0.31, (-0.32, 0.12, 0.94)), (L, (-0.33, 0.14, 0.88))]))])
    R = HandTrack("r", ball, [(0.0, 0.03), (0.18, L)],
                  KV([(0.0, nc_top("r")), (0.21, (-0.25, 0.45, 0.85)), (0.31, (-0.60, 0.35, 0.70)), (L, nc_top("r", 0.45, 0.0))]),
                  hint_fw("r"), pole_dr("r"), lambda t: ready_hand("r"), k=0.35)
    Lh = HandTrack("l", ball, [], nc_top("l"), hint_fw("l"), pole_dr("l"),
                   lambda t: guard_off("l", -0.06, out=0.10 + 0.08 * bump(t, 0.0, 0.3), fwd=0.06))
    body = body_keys(
        [(0.0, (0.0, 0.04, -0.09)), (0.08, (0.0, -0.04, -0.17)), (0.22, (0.0, -0.06, -0.12)), (0.36, (0.0, 0.0, -0.19)),
         (L, (-0.01, 0.01, -0.16))],
        [(0.0, (8.0, 0.0, -4.0)), (0.08, (2.0, 0.0, -8.0)), (0.22, (6.0, 0.0, -12.0)), (0.36, (13.0, 0.0, -12.0)), (L, (12.0, 0.0, -12.0))],
        [(0.0, (8.0, 0.0, 2.0)), (0.08, (4.0, 0.0, -2.0)), (0.22, (12.0, 0.0, -4.0)), (L, (18.0, 0.0, -5.0))],
        [(0.0, (2.0, 0.0, 0.0)), (0.2, (0.0, 0.0, 2.0)), (L, (0.0, 0.0, 4.0))])
    plants = [
        plan(root, "l", -9.0, 0.17, 0.20, 0.40, at=0.0, yaw=8.0, pitch=[(0.0, -12.0), (0.05, 0.0), (0.12, 2.0), (0.17, 24.0)],
             kout=10.0),
        plan(root, "r", -9.0, 0.07, 0.14, -0.08, at=0.0, yaw=-8.0, pitch=PUSH(0.07, 30.0, 10.0, tl=0.07), kout=10.0),
        plan(root, "r", 0.27, 9.0, 0.27, -0.10, at=0.32, yaw=-20.0, pitch=LAND(0.27, 10.0, 6.0), kout=10.0, swing=sw(0.07, 24.0, 10.0)),
        plan(root, "l", 0.33, 9.0, 0.27, 0.15, at=0.42, yaw=16.0, pitch=LAND(0.33, 8.0, 6.0), kout=10.0, swing=sw(0.06, 20.0, 8.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta("snatch", L))


def clip_rock_like(name, swap):
    """Feel-Out beat (0.35 s, loopable from / to the hs_live pose): one low dribble, shoulders and
    hips rock toward the off hand and back while the feet shuffle 0.15 m (server sizeup rm). With
    swap the ball goes between the legs to the left hand and the body ends in the left-hand stance."""
    L = 0.35
    root = mv_root(name, [(0.0, 0.0), (L, 0.0)])
    if swap:
        ball = BallPath([("top", 0.0, LIVE_TOP["r"]), ("floor", 0.17, (0.02, 0.12)), ("top", 0.30, (0.37, 0.12, 0.64)),
                         ("carry", 0.30, L, KV([(0.30, (0.37, 0.12, 0.64)), (L, LIVE_TOP["l"])]))])
        R = HandTrack("r", ball, [(0.0, 0.04)], KV([(0.0, nc_top("r")), (0.04, (-0.55, -0.5, 0.71))]), V(0.15, 1.0, -0.4), pole_dr("r"),
                      lambda t: guard_off("r", -0.10, out=0.08, fwd=0.10), blend=0.14)
        Lh = HandTrack("l", ball, [(0.27, L)], KV([(0.27, (0.55, 0.40, 0.72)), (L, nc_top("l"))]), hint_fw("l"), pole_dr("l"),
                       lambda t: guard_off("l", -0.10, out=0.08, fwd=0.10), blend=0.10)
        B1 = LIVE_BODY_L
        mid = dict(pel=(0.03, 0.02, -0.20), pelr=(15.0, 5.0, 2.0), sp=(23.0, 4.0, 0.0), look=(1.0, 0.0, 0.0))
        lfoot = (0.29, 0.26, 18.0)
        rfoot = (0.26, -0.12, -20.0)
    else:
        ball = BallPath([("top", 0.0, LIVE_TOP["r"]), ("floor", 0.17, (-0.27, 0.42)), ("top", 0.32, LIVE_TOP["r"]),
                         ("carry", 0.32, L, KV([(0.32, LIVE_TOP["r"]), (L, LIVE_TOP["r"])]))])
        R = HandTrack("r", ball, [(0.0, 0.05), (0.29, L)], nc_top("r"), hint_fw("r"), pole_dr("r"), lambda t: ready_hand("r"), k=0.42)
        Lh = HandTrack("l", ball, [], nc_top("l"), hint_fw("l"), pole_dr("l"),
                       lambda t: guard_off("l", -0.10 + 0.04 * bump(t, 0.0, L), out=0.08 + 0.06 * bump(t, 0.0, L), fwd=0.10))
        B1 = LIVE_BODY
        mid = dict(pel=(0.05, 0.03, -0.20), pelr=(15.0, 7.0, 4.0), sp=(23.0, 6.0, 4.0), look=(1.0, 0.0, 8.0))
        lfoot = LIVE_FEET["l"]
        rfoot = LIVE_FEET["r"]
    B0 = LIVE_BODY
    body = body_keys([(0.0, B0["pel"]), (0.15, mid["pel"]), (L, B1["pel"])], [(0.0, B0["pelr"]), (0.15, mid["pelr"]), (L, B1["pelr"])],
                     [(0.0, B0["sp"]), (0.15, mid["sp"]), (L, B1["sp"])], [(0.0, B0["look"]), (0.15, mid["look"]), (L, B1["look"])])
    plants = [
        live_plant(root, "l", 0.03, pitch=PUSH(0.03, 10.0, tl=0.03)),
        plan(root, "l", 0.13, 9.0, lfoot[0], lfoot[1], at=0.24, yaw=lfoot[2], pitch=LAND(0.13, 4.0, 6.0), kout=10.0, swing=sw(0.04, 12.0)),
        live_plant(root, "r", 0.18, pitch=PUSH(0.18, 14.0, tl=0.04)),
        plan(root, "r", 0.29, 9.0, rfoot[0], rfoot[1], at=L + 0.04, yaw=rfoot[2], pitch=LAND(0.29, 4.0, 6.0), kout=10.0, swing=sw(0.04, 12.0)),
    ]
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, move_meta("sizeup", L, close=1.0, ankle=False))


def clip_mv_rock_r():
    return clip_rock_like("mv_rock_r", False)


def clip_mv_rock_x_r():
    return clip_rock_like("mv_rock_x_r", True)


TRIPLE_BALL = (-0.24, 0.20, 1.02)
TRIPLE_FEET = {"l": (0.20, 0.12, 10.0), "r": (-0.24, -0.10, -24.0)}


def triple_hands(ball, r_windows, l_windows, r_rest=None, l_rest=None):
    R = HandTrack("r", ball, r_windows, V(-0.55, 0.05, 0.84), V(-0.2, 0.9, -0.3), V(-0.8, -0.2, -0.55),
                  r_rest or (lambda t: ready_hand("r")), fc=16.0)
    Lh = HandTrack("l", ball, l_windows, V(0.25, 0.55, -0.80), V(-0.9, 0.3, 0.0), V(0.7, -0.4, -0.6),
                   l_rest or (lambda t: guard_off("l")), fc=12.0)
    return R, Lh


def clip_mv_jab_r():
    """Triple-threat jab: the right foot jabs 0.35 m at the defender, shoulders and head sell the
    drive, ball swung to the right hip, then the foot recovers; left pivot foot never moves."""
    L = 0.40
    ball = BallPath([("carry", 0.0, L, KV([(0.0, TRIPLE_BALL), (0.14, (-0.27, 0.16, 0.96)), (0.28, (-0.26, 0.18, 0.98)), (L, TRIPLE_BALL)]))])
    R, Lh = triple_hands(ball, [(0.0, L)], [(0.0, L)])
    xl, fl, yl = TRIPLE_FEET["l"]
    xr, fr, yr = TRIPLE_FEET["r"]
    plants = [
        Plant("l", -9.0, 9.0, V(xl, fl, 0.0), yl, FLAT, kout=10.0),
        Plant("r", -9.0, 0.03, V(xr, fr, 0.0), yr, PUSH(0.03, 16.0, 0.0, tl=0.03), kout=10.0),
        Plant("r", 0.13, 0.24, V(-0.25, 0.27, 0.0), -10.0, LANDP(0.13, 0.24, -10.0, 6.0, th=0.04, tl=0.04), kout=10.0,
              swing=sw(0.05, 12.0, -6.0)),
        Plant("r", 0.37, 9.0, V(xr, fr, 0.0), yr, LAND(0.37, 4.0, th=0.03), kout=10.0, swing=sw(0.04, 10.0)),
    ]
    body = body_keys(
        [(0.0, (0.03, 0.0, -0.15)), (0.15, (-0.04, 0.10, -0.20)), (0.26, (-0.03, 0.08, -0.19)), (L, (0.03, 0.0, -0.15))],
        [(0.0, (14.0, 2.5, -16.0)), (0.15, (20.0, -3.0, -10.0)), (0.26, (19.0, -2.0, -10.0)), (L, (14.0, 2.5, -16.0))],
        [(0.0, (16.0, -2.0, 6.0)), (0.15, (20.0, -2.0, 2.0)), (0.26, (19.0, -2.0, 2.0)), (L, (16.0, -2.0, 6.0))],
        [(0.0, (-1.0, 0.0, 0.0)), (0.12, (6.0, 0.0, -4.0)), (0.26, (0.0, 0.0, 0.0)), (L, (-1.0, 0.0, 0.0))])
    return ball_clip(L, STATIC_ROOT, plants, body, ball, {"r": R, "l": Lh}, dict(legs="own", win={"branchOpen": 0.2, "branchClose": 0.34,
                                                                                                    "shotOpen": 0.18}))


def rip_root():
    """Rip-through drive: in place to 0.16 s, then the first step accelerates to 3 m/s by the end."""
    ts = np.linspace(0.0, 1.0, 1001)
    v = np.array([3.0 * smoothstep(0.16, 0.45, t) for t in ts])
    d = np.concatenate([[0.0], np.cumsum((v[1:] + v[:-1]) * 0.5 * np.diff(ts))])

    def fn(t):
        if t <= 0:
            return Vector((0.0, 0.0, 0.0)), 0.0
        if t >= 1.0:
            return FWD * float(d[-1] + 3.0 * (t - 1.0)), 0.0
        return FWD * float(np.interp(t, ts, d)), 0.0
    return RootPath(fn)


def clip_mv_rip_r():
    """Rip-through: from triple threat the ball is ripped low across to the left knee and back, and
    the first dribble is pushed out right as the right foot steps by the defender."""
    L = 0.45
    root = rip_root()
    rip = KV([(0.0, TRIPLE_BALL), (0.09, (0.06, 0.30, 0.66)), (0.20, (-0.30, 0.38, 0.70)), (0.24, (-0.34, 0.42, 0.68))])
    ball = BallPath([("carry", 0.0, 0.24, rip), ("floor", 0.33, (-0.36, 0.70)), ("top", 0.43, (-0.33, 0.40, 0.86)),
                     ("carry", 0.43, L, KV([(0.43, (-0.33, 0.40, 0.86)), (L, (-0.33, 0.40, 0.88))]))])
    R, Lh = triple_hands(ball, [(0.0, 0.24), (0.41, L)], [(0.0, 0.17)],
                         l_rest=lambda t: dict(pump_arm("l", (t - 0.30) / 0.6, 0.6), d=V(0.0, 0.3, -1.0), n=V(-0.9, 0.1, 0.0)))
    R.nc = KV([(0.0, (-0.55, 0.05, 0.84)), (0.09, (0.10, -0.25, 0.95)), (0.20, (-0.40, -0.45, 0.80)), (0.24, nc_top("r", 0.3, 0.45)),
               (0.41, nc_top("r")), (L, nc_top("r"))])
    R.hint = KV([(0.0, (-0.2, 0.9, -0.3)), (0.09, (0.9, 0.3, -0.3)), (0.24, hint_fw("r")), (L, hint_fw("r"))])
    R.pole = KV([(0.0, (-0.8, -0.2, -0.55)), (0.09, (-0.4, -0.7, -0.4)), (0.24, pole_dr("r")), (L, pole_dr("r"))])
    Lh.nc = KV([(0.0, (0.25, 0.55, -0.80)), (0.09, (0.70, 0.10, 0.70)), (0.17, (0.75, -0.20, 0.66))])
    xl, fl, yl = TRIPLE_FEET["l"]
    xr, fr, yr = TRIPLE_FEET["r"]
    plants = [
        plan(root, "l", -9.0, 0.30, abs(xl), fl, at=0.0, yaw=yl, pitch=PUSH(0.30, 34.0, 0.0, tl=0.12), kout=10.0),
        Plant("r", -9.0, 0.10, V(xr, fr, 0.0), yr, PUSH(0.10, 20.0, 0.0, tl=0.06), kout=10.0),
        plan(root, "r", 0.24, 0.50, 0.20, 0.06, at=0.30, yaw=-12.0, pitch=ST_FWD(-6.0, 36.0), kout=8.0,
             swing=sw(0.10, 34.0, bulge=V(-0.08, 0.0, 0.0))),
        plan(root, "l", 0.46, 9.0, 0.10, -0.06, at=0.56, yaw=6.0, pitch=LAND(0.46, -6.0), kout=6.0, swing=sw(0.11, 40.0)),
    ]
    body = body_keys(
        [(0.0, (0.03, 0.0, -0.15)), (0.09, (0.05, 0.02, -0.22)), (0.22, (-0.02, 0.06, -0.20)), (L, (-0.01, 0.04, -0.12))],
        [(0.0, (14.0, 2.5, -16.0)), (0.09, (22.0, 4.0, 8.0)), (0.22, (20.0, -3.0, -14.0)), (L, (13.0, -1.0, -6.0))],
        [(0.0, (16.0, -2.0, 6.0)), (0.09, (26.0, 3.0, 14.0)), (0.22, (22.0, -2.0, -6.0)), (L, (12.0, 0.0, 0.0))],
        [(0.0, (-1.0, 0.0, 0.0)), (0.10, (4.0, 0.0, 4.0)), (L, (2.0, 0.0, 0.0))])
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh},
                     dict(legs="own", win={"branchOpen": 0.25, "branchClose": 0.38, "shotOpen": 0.2}))


# -------------------------------------------------------------------------------------- shots
# R8: the timing window comes from SHOTS[kind].ideal; the Deck maps press -> [0, ideal - SET_BEFORE]
# onto clip [0, ev.set] and plays ev.set -> end at 1.0x on release. Clips are authored 1:1 with the
# ideal (ev.set = (ideal - 60 ms) / 1000, ev.rel - ev.set = FLIGHT_LAG), so the mapping is identity
# and the ball leaves the fingers exactly when the server launches it.
JUMPER_NC = dict(
    r=[(-0.30, -0.60, 0.72), (-0.30, -0.60, 0.72), (-0.30, -0.90, -0.10), (-0.20, -0.50, -0.85), (-0.15, -0.42, -0.90),
       (-0.06, -0.85, -0.50)],
    rh=[(0.0, 0.8, 0.66), (0.0, 0.8, 0.66), (0.05, 0.1, 1.0), (0.0, -0.9, 0.5), (0.0, -1.0, 0.35), (0.0, 0.3, 1.0)],
    rp=[(-0.6, -0.5, -0.7), (-0.6, -0.5, -0.7), (-0.3, 0.3, -0.9), (0.0, 0.8, -0.6), (0.05, 1.0, -0.45), (0.05, 1.0, -0.2)],
    l=[(0.95, 0.15, -0.1), (0.95, 0.15, -0.1), (0.97, 0.05, 0.0), (0.98, -0.05, 0.05), (0.98, -0.12, 0.10), (0.98, -0.12, 0.10)],
    lh=[(0.0, 0.6, 0.8), (0.0, 0.6, 0.8), (0.0, 0.2, 1.0), (0.0, 0.0, 1.0), (0.0, -0.1, 1.0), (0.0, -0.1, 1.0)],
    lp=[(0.8, -0.2, -0.6), (0.8, -0.2, -0.6), (0.8, 0.1, -0.6), (0.8, 0.3, -0.5), (0.8, 0.3, -0.5), (0.8, 0.3, -0.5)])
# ball centre at [pocket, dip, chin, forehead, set, release] per jumper style
JUMPER_STYLE = {
    "a": [(-0.10, 0.28, 1.12), (-0.10, 0.30, 1.02), (-0.09, 0.26, 1.58), (-0.09, 0.22, 1.98), (-0.09, 0.22, 2.20), (-0.10, 0.33, 2.36)],
    # high set, quick push: the ball goes straight up the middle to a set above the forehead
    "b": [(-0.09, 0.27, 1.18), (-0.09, 0.29, 1.10), (-0.08, 0.24, 1.66), (-0.08, 0.19, 2.02), (-0.08, 0.18, 2.20), (-0.09, 0.30, 2.33)],
    # lower set in front of the eyes, wrist-flick release
    "c": [(-0.11, 0.30, 1.10), (-0.11, 0.32, 0.96), (-0.11, 0.31, 1.44), (-0.10, 0.29, 1.76), (-0.10, 0.28, 1.95), (-0.11, 0.43, 2.16)],
}
JUMPER_FEET = {"l": (0.16, 0.0, 8.0), "r": (-0.15, 0.07, -6.0)}


def shot_ideal(kind):
    return GPC["shots"][kind]["ideal"] / 1000.0


def jumper_times(kind, t0=0.0, dip=None, quick=False):
    """Event times of a jumper from SHOTS[kind]: set = ideal - SET_BEFORE, rel = set + FLIGHT_LAG,
    take-off = ideal - takeoffMs, landing ~0.58 s after take-off."""
    sh = GPC["shots"][kind]
    G = GPC["shot"]
    set_ = round((sh["ideal"] - G["SET_BEFORE"]) / 1000.0, 2)
    rel = round(set_ + G["FLIGHT_LAG"] / 1000.0, 2)
    off = round((sh["ideal"] - sh["takeoffMs"]) / 1000.0, 2)
    dip = dip if dip is not None else (0.10 if quick else 0.15)
    return dict(t0=t0, dip=dip, off=off, set=set_, rel=rel, land=round(off + 0.58, 2))


def jumper_clip(L, ev_, style="a", feet=None, pre=None, lean_back=0.0, drift=None, yaw=0.0, legs_fn=None, extra_meta=None,
                rel_reach=1.0, sway=0.0):
    """Two-hand jumper from the pocket (generalised v2 jumpshot). ev_: t0 (pocket), dip, off (take-off),
    set, rel, land. pre: dict(t, ball=BallPath-like fn, hands={'r': HandTrack, 'l': HandTrack}) for
    the gather before t0 (pull-ups / hop). lean_back: deg of fade; drift: RootPath for the fade."""
    t0, dp, off, st, rl, ld = ev_["t0"], ev_["dip"], ev_["off"], ev_["set"], ev_["rel"], ev_["land"]
    r1, r2 = dp + 0.43 * (st - dp), dp + 0.71 * (st - dp)
    times = [t0, dp, r1, r2, st, rl]
    lbk = lean_back / 14.0
    C_keys = [(x, f - 0.26 * lbk * (0.0, 0.0, 0.0, 0.6, 1.0, 1.0)[i] - (0.06 * lbk if i == 5 else 0.0), z - 0.07 * lbk * (i >= 3))
              for i, (x, f, z) in enumerate(JUMPER_STYLE[style])]
    C = KV(list(zip(times, C_keys)))
    mk = lambda keys: KV(list(zip(times, keys)))      # noqa: E731
    th = TwoHands(C, {"r": mk(JUMPER_NC["r"]), "l": mk(JUMPER_NC["l"])}, {"r": mk(JUMPER_NC["rh"]), "l": mk(JUMPER_NC["lh"])},
                  {"r": mk(JUMPER_NC["rp"]), "l": mk(JUMPER_NC["lp"])}, fc=(12.0, 10.0))
    g_rel = th.grip("r", rl)
    C_after = KV([(rl, ev(th.C, rl)), (rl + 0.05, ev(th.C, rl) + V(0.0, 0.18 * rel_reach, 0.12))])
    ft = L - rl
    R = ArmPath("r", [(rl, "G"),
                      (rl + 0.03, hk(g_rel["w"] + V(0.0, 0.05, 0.01), (0.0, 0.97, -0.25), (0.0, -0.25, -0.97), (0.05, 1.0, -0.2), 4.0, 8.0, 10.0)),
                      (rl + 0.45 * ft, hk(g_rel["w"] + V(0.0, 0.09, -0.08), (0.0, 0.98, -0.2), (0.0, -0.2, -0.98), (0.03, 0.9, -0.4), 14.0, 10.0, 8.0)),
                      (L, hk(V(-0.13, 0.55, 1.93), (0.0, 0.92, -0.38), (0.0, -0.38, -0.92), (0.0, 0.6, -0.8), 22.0, 12.0, 5.0))],
                gripfn=lambda t: th.grip("r", t), grip_iv=[(t0, rl)])
    g_rl = th.grip("l", rl)
    Lh = ArmPath("l", [(rl, "G"),
                       (rl + 0.07, hk(g_rl["w"] + V(0.04, 0.0, 0.0), g_rl["d"], g_rl["n"] + V(0.3, 0.2, 0.0), (0.8, 0.3, -0.5), 2.0, 6.0, 30.0)),
                       (rl + 0.5 * ft, hk(g_rl["w"] + V(0.06, 0.02, -0.05), g_rl["d"], g_rl["n"] + V(0.3, 0.3, 0.0), (0.8, 0.2, -0.5), 8.0, 6.0, 25.0)),
                       (L, hk(V(0.30, 0.42, 1.66), (0.1, 0.45, 0.9), (-0.9, 0.3, 0.0), (0.8, -0.1, -0.6), 18.0, 10.0, 12.0))],
                 gripfn=lambda t: th.grip("l", t), grip_iv=[(t0, rl)])
    lb = lean_back
    pel = KV([(t0, (0, 0.0, -0.06)), (dp, (0, 0.02, -0.17)), (off - 0.04, (0, 0.0, -0.03)), (off + 0.03, (0, -0.02 * lb / 14, 0.05)),
              (st, (0, -0.01 - 0.05 * lb / 14, 0.06)), (min(rl + 0.30, ld - 0.08), (0, -0.04 * lb / 14, 0.05)), (ld + 0.02, (0, 0.01, -0.11)),
              (L, (0, 0.0, -0.07))])
    pelr = KT([(t0, (6, 0, -4 + yaw)), (dp, (14, 0, -5 + yaw)), (off, (5 - 0.4 * lb, 0, -5 + yaw)), (st, (-1 - lb, 0, -6 + yaw)),
               (rl + 0.05, (-2 - lb, 0, -6 + yaw)), (ld + 0.02, (8, 0, -4 + yaw)), (L, (6, 0, -4 + yaw))])
    spn = KT([(t0, (4, 0, 3)), (dp, (8, 0, 3)), (off, (2, 0, 3)), (st, (-2 - 0.3 * lb, 0, 4)), (rl + 0.05, (-4 - 0.3 * lb, 0, 4)),
              (ld + 0.02, (6, 0, 3)), (L, (4, 0, 3))])
    look = KT([(t0, (2, 0, 0)), (off, (-4, 0, 0)), (st, (-8 + 0.6 * lb, 0, 0)), (L, (-6, 0, 0))])
    heel = KS([(t0, 0.0), (dp + 0.05, 2.0), (off - 0.04, 18.0), (off + 0.02, 40.0), (off + 0.11, 42.0), (ld - 0.10, 35.0),
               (ld - 0.02, 12.0), (ld + 0.02, 0.0)])
    lift = KS([(t0, 0.0), (off, 0.0), (off + 0.08, 0.035), (ld - 0.10, 0.03), (ld, 0.0)])
    tflat = KS([(t0, 1.0), (off, 1.0), (off + 0.08, 0.25), (ld - 0.07, 0.25), (ld, 1.0)])
    fe = feet or JUMPER_FEET

    def shot_legs(t):
        h, lf, tf = heel(t), lift(t), tflat(t)
        kick = lean_back / 14.0 * 0.10 * bump(t, off, ld)       # fade: feet swing forward under the lean
        return {s: foot_plant(s, fe[s][0], fe[s][1] + kick, fe[s][2], h, lf, tf, kout=6.0) for s in SX}

    def fn(t):
        P = pose()
        if pre is not None and t < t0:
            pre["body"](P, t)
            P["leg"] = pre["legs"](t)
            P["arm"] = {s: pre["hands"][s](t, P) for s in SX}
            P["ball"] = pre["ball"](t)
            return P
        P["pel"] = ev(pel, t) + V(sway * bump(t, off, ld), 0.0, 0.0)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        P["leg"] = legs_fn(t, shot_legs) if legs_fn else shot_legs(t)
        if t <= rl:
            P["arm"] = {"r": R(t), "l": Lh(t)}
        else:
            dpv = ev(pel, t) - ev(pel, rl)        # follow-through rides with the body as it comes down
            P["arm"] = {s_: dict(h, w=h["w"] + dpv) for s_, h in (("r", R(t)), ("l", Lh(t)))}
        P["ball"] = ev(th.C, t) if t <= rl else ev(C_after, t)
        return P

    def hold(t):
        if pre is not None and t < t0:
            return "".join(s for s in ("l", "r") if pre["hands"][s].held(t))
        return "lr" if t <= rl else ""

    def planted(s, t):
        if pre is not None and t < t0:
            return pre["planted"](s, t)
        return t <= off - 0.04 or t >= ld + 0.03
    m = dict(ev={"dipEnd": round(dp, 3), "off": off, "set": st, "rel": rl, "land": ld})
    if extra_meta:
        m.update(extra_meta)
    floor = pre["ball"].floor if pre is not None and hasattr(pre["ball"], "floor") else ()
    top = pre["ball"].top if pre is not None and hasattr(pre["ball"], "top") else ()
    return Clip(fn, hold=hold, floor=floor, top=top, root=drift or STATIC_ROOT, planted=planted, meta=m)


SET_STYLE_SHIFT = {"a": 0.0, "b": -0.04, "c": 0.02}     # ANIM §4.5: b = high quick push (set 0.46), c = low flick (0.52)


def clip_sh_set(style):
    def f():
        e = jumper_times("set")
        k = SET_STYLE_SHIFT[style]
        e = dict(e, off=round(e["off"] + k, 2), set=round(e["set"] + k, 2), rel=round(e["rel"] + k, 2), land=round(e["land"] + k, 2))
        return jumper_clip(1.10, e, style=style, extra_meta={"style": style})
    return f


def clip_sh_quick():
    # catch-and-shoot, no dip: the ball goes straight up from the catch pocket (180 ms faster)
    e = jumper_times("quick", dip=0.08, quick=True)
    return jumper_clip(0.90, e, style="b")


def decel_root(v0, a, t_start=0.0):
    """Straight-line braking at a (m/s^2) from v0 (the server's LOCKED_STOP ground stop)."""
    ts = v0 / a

    def fn(t):
        u = min(max(t - t_start, -1.0), ts)
        d = v0 * u - 0.5 * a * u * u if u >= 0 else v0 * u
        return FWD * d, 0.0
    return RootPath(fn)


def gather_pre(root, t_g, hand, top, stop_feet, plants):
    """Pull-up gather: the ball comes off the top of a jog dribble into the shot pocket over t_g
    (both hands by the end), on a 1-2 stop (plants)."""
    pocket = JUMPER_STYLE["a"][0]
    off_s = "l" if hand == "r" else "r"
    mid = ((top[0] + pocket[0]) * 0.5, (top[1] + pocket[1]) * 0.5 + 0.02, 0.5 * (top[2] + pocket[2]) + 0.05)
    tr = KV([(0.0, top), (t_g * 0.55, mid), (t_g, pocket)])
    ball = BallPath([("carry", 0.0, t_g, tr)])
    sx = SX[hand]
    H = HandTrack(hand, ball, [(0.0, t_g)], KV([(0.0, nc_top(hand)), (t_g * 0.6, (sx * 0.65, -0.55, 0.50)),
                                                (t_g, JUMPER_NC[hand][0] if hand in JUMPER_NC else (sx * 0.95, 0.15, -0.1))]),
                  KV([(0.0, hint_fw(hand)), (t_g, JUMPER_NC["rh"][0] if hand == "r" else JUMPER_NC["lh"][0])]),
                  KV([(0.0, pole_dr(hand)), (t_g, JUMPER_NC["rp"][0] if hand == "r" else JUMPER_NC["lp"][0])]),
                  lambda t: ready_hand(hand))
    joiner_nc = JUMPER_NC["l"][0] if off_s == "l" else JUMPER_NC["r"][0]
    joiner_h = JUMPER_NC["lh"][0] if off_s == "l" else JUMPER_NC["rh"][0]
    joiner_p = JUMPER_NC["lp"][0] if off_s == "l" else JUMPER_NC["rp"][0]
    O = HandTrack(off_s, ball, [(t_g * 0.62, t_g)], joiner_nc, joiner_h, joiner_p,
                  lambda t: pump_arm(off_s, t / 0.72 + 0.5, 0.55) if off_s == "l" else pump_arm(off_s, t / 0.72, 0.55), blend=t_g * 0.5)
    fw = Footwork(plants, root)
    pel = KS([(0.0, -0.06), (t_g * 0.55, -0.12), (t_g, -0.06)])
    pit = KS([(0.0, 8.0), (t_g * 0.5, 12.0), (t_g, 6.0)])

    def body(P, t):
        P["pel"] = V(0.0, 0.0, pel(t))
        upper(P, pit(t), 0.0, -4.0, sp_pitch=0.6 * pit(t), sp_yaw=3.0, look=(2.0, 0.0, 0.0))
    return dict(t=t_g, ball=ball, hands={hand: H, off_s: O}, body=body, legs=lambda t: {s: fw.leg(s, t) for s in SX},
                planted=fw.planted, fw=fw)


def clip_sh_pullup(hand):
    """Pull-up off the dribble: a 1-2 stop (inside foot first) while the ball comes up into the
    pocket, then the jumper. The shooting hand stays the right; _fl gathers from the left hand."""
    def f():
        e = jumper_times("pullup", t0=0.18, dip=0.24)
        a = GPC["loco"].get("LOCKED_STOP", 16.0)
        root = decel_root(3.0, a)
        t_stop = 3.0 / a
        first, second = ("l", "r") if hand == "r" else ("r", "l")
        jf = JUMPER_FEET
        d_end = root.fn(9.0)[0]
        plants = [
            plan(root, second, -9.0, -0.06, 0.10, -0.06, at=-0.15, yaw=SX[second] * 6.0, pitch=ST_FWD(-6.0, 40.0), kout=6.0),
            plan(root, first, -0.30, 0.0, 0.10, -0.06, at=-0.15, yaw=SX[first] * 6.0, pitch=ST_FWD(-6.0, 40.0), kout=6.0,
                 swing=sw(0.10, 40.0)),
            Plant(first, 0.04, 9.0, d_end + V(jf[first][0], jf[first][1], 0.0), jf[first][2], LAND(0.04, -10.0, th=0.05), kout=6.0,
                  swing=sw(0.08, 30.0)),
            Plant(second, 0.15, 9.0, d_end + V(jf[second][0], jf[second][1], 0.0), jf[second][2], LAND(0.15, -6.0, th=0.04), kout=6.0,
                  swing=sw(0.08, 30.0)),
        ]
        top = (-0.33, 0.38, 0.92) if hand == "r" else (0.33, 0.38, 0.92)
        pre = gather_pre(root, e["t0"], hand, top, None, plants)
        fw = pre["fw"]

        def legs_fn(t, shot_legs):
            if t < 0.2:
                return {s: fw.leg(s, t) for s in SX}
            return shot_legs(t)
        c = jumper_clip(1.05, e, pre=pre, drift=root, legs_fn=legs_fn,
                        extra_meta={"gather": {"hand": hand, "t": e["t0"]}, "stop": round(t_stop, 3)})
        return c
    return f


def clip_sh_fade():
    """Lean-away: take-off with the shoulders behind the hips (14 deg), drift 0.5 m back in the air."""
    e = jumper_times("fade")
    off, ld = e["off"], e["land"]
    ts = np.linspace(0.0, 1.5, 1501)
    dd = np.array([-0.5 * minjerk((t - off + 0.04) / (ld - off + 0.06)) for t in ts])
    root = RootPath(lambda t: (FWD * float(np.interp(t, ts, dd)), 0.0))
    return jumper_clip(1.15, e, style="a", lean_back=14.0, drift=root, extra_meta={"drift": -0.5})


def clip_sh_hop():
    """Hop gather (0.45 s): off a jog dribble the ball is gathered in both hands, a two-foot hop
    (feet leave at 0.10, land together at 0.30) into the dip pose of sh_set_* at its 0.15 s mark."""
    L = 0.45
    ts = np.linspace(-0.5, 1.0, 1501)
    v = np.array([3.0 if t < 0.08 else max(0.0, 3.0 * (1.0 - (t - 0.08) / 0.22)) for t in ts])
    d = np.concatenate([[0.0], np.cumsum((v[1:] + v[:-1]) * 0.5 * np.diff(ts))])
    d -= float(np.interp(0.0, ts, d))
    root = RootPath(lambda t: (FWD * float(np.interp(t, ts, d)), 0.0))
    dip = JUMPER_STYLE["a"][1]
    top = (-0.33, 0.38, 0.92)
    tr = KV([(0.0, top), (0.08, (-0.24, 0.36, 1.04)), (0.16, (-0.12, 0.32, 1.10)), (0.30, dip), (L, dip)])
    ball = BallPath([("carry", 0.0, L, tr)])
    R = HandTrack("r", ball, [(0.0, L)], KV([(0.0, nc_top("r")), (0.10, (-0.6, -0.6, 0.5)), (0.20, JUMPER_NC["r"][0]), (L, JUMPER_NC["r"][1])]),
                  KV([(0.0, hint_fw("r")), (0.20, JUMPER_NC["rh"][0]), (L, JUMPER_NC["rh"][1])]),
                  KV([(0.0, pole_dr("r")), (0.20, JUMPER_NC["rp"][0]), (L, JUMPER_NC["rp"][1])]), lambda t: ready_hand("r"))
    Lh = HandTrack("l", ball, [(0.11, L)], KV([(0.11, (0.9, 0.2, 0.3)), (0.24, JUMPER_NC["l"][0]), (L, JUMPER_NC["l"][1])]),
                   KV([(0.11, (0.0, 0.8, 0.5)), (L, JUMPER_NC["lh"][1])]), KV([(0.11, (0.8, -0.3, -0.5)), (L, JUMPER_NC["lp"][1])]),
                   lambda t: pump_arm("l", t / 0.72 + 0.5, 0.55), blend=0.10)
    jf = JUMPER_FEET
    d_end = root.fn(9.0)[0]
    plants = [
        plan(root, "l", -0.12, 0.10, 0.10, -0.06, at=0.0, yaw=6.0, pitch=ST_FWD(-6.0, 50.0), kout=6.0),
        plan(root, "r", -9.0, -0.14, 0.10, -0.06, at=-0.30, yaw=-6.0, pitch=ST_FWD(-6.0, 40.0), kout=6.0),
        Plant("r", 0.29, 9.0, d_end + V(jf["r"][0], jf["r"][1], 0.0), jf["r"][2], LAND(0.29, 14.0, th=0.05), kout=6.0, swing=sw(0.16, 40.0, 16.0)),
        Plant("l", 0.30, 9.0, d_end + V(jf["l"][0], jf["l"][1], 0.0), jf["l"][2], LAND(0.30, 14.0, th=0.05), kout=6.0, swing=sw(0.10, 30.0, 16.0)),
    ]
    body = body_keys([(0.0, (0.0, 0.03, -0.07)), (0.10, (0.0, 0.0, -0.10)), (0.20, (0.0, -0.01, -0.02)), (0.32, (0.0, 0.02, -0.18)),
                      (L, (0.0, 0.02, -0.17))],
                     [(0.0, (8.0, 0.0, -3.0)), (0.10, (6.0, 0.0, -4.0)), (0.20, (2.0, 0.0, -5.0)), (0.32, (15.0, 0.0, -5.0)), (L, (14.0, 0.0, -5.0))],
                     [(0.0, (8.0, 0.0, 2.0)), (0.20, (3.0, 0.0, 3.0)), (0.32, (9.0, 0.0, 3.0)), (L, (8.0, 0.0, 3.0))],
                     [(0.0, (2.0, 0.0, 0.0)), (0.25, (-2.0, 0.0, 0.0)), (L, (-3.0, 0.0, 0.0))])
    return ball_clip(L, root, plants, body, ball, {"r": R, "l": Lh}, dict(ev={"off": 0.10, "land": 0.30, "into": 0.15}))


def clip_sh_pump():
    """Pump fake: from the pocket the ball snaps up to the forehead (top 0.22 s), heels rise, eyes go
    up, then it comes back down to the pocket; the feet never leave (Bailout branch from 0.45 x len)."""
    L = 0.45
    pocket, dip = JUMPER_STYLE["a"][0], JUMPER_STYLE["a"][1]
    hi = (-0.09, 0.22, 1.86)
    tk = [0.0, 0.06, 0.15, 0.22, 0.32, L]
    Ck = [pocket, dip, (-0.09, 0.25, 1.52), hi, (-0.09, 0.27, 1.40), dip]
    sel = [0, 1, 2, 3, 2, 1]
    mk = lambda key: KV([(t, JUMPER_NC[key][i]) for t, i in zip(tk, sel)])     # noqa: E731
    th = TwoHands(KV(list(zip(tk, Ck))), {"r": mk("r"), "l": mk("l")}, {"r": mk("rh"), "l": mk("lh")}, {"r": mk("rp"), "l": mk("lp")},
                  fc=(12.0, 10.0))
    pel = KV([(0.0, (0, 0.0, -0.10)), (0.06, (0, 0.02, -0.15)), (0.22, (0, -0.01, -0.03)), (0.34, (0, 0.01, -0.13)), (L, (0, 0.02, -0.16))])
    pelr = KT([(0.0, (10, 0, -4)), (0.06, (14, 0, -5)), (0.22, (3, 0, -5)), (L, (14, 0, -5))])
    spn = KT([(0.0, (6, 0, 3)), (0.22, (0, 0, 3)), (L, (8, 0, 3))])
    look = KT([(0.0, (2, 0, 0)), (0.20, (-12, 0, 0)), (0.30, (-8, 0, 0)), (L, (0, 0, 0))])
    heel = KS([(0.0, 0.0), (0.10, 6.0), (0.22, 24.0), (0.32, 8.0), (L, 0.0)])
    fe = JUMPER_FEET

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = pelr(t)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        P["leg"] = {s: foot_plant(s, fe[s][0], fe[s][1], fe[s][2], heel(t), 0.0, 1.0, kout=6.0) for s in SX}
        P["arm"] = {s: th.grip(s, t) for s in SX}
        P["ball"] = ev(th.C, t)
        return P
    return Clip(fn, hold=lambda t: "lr", root=STATIC_ROOT, planted=lambda s, t: True,
                meta=dict(ev={"top": 0.22, "cancel": round(GPC["shot"]["FAKE_CANCEL"], 3)},
                          win={"branchOpen": round(0.45 * L, 3), "branchClose": L, "shotOpen": round(0.45 * L, 3)}))


def clip_sh_hook_r():
    """Post hook: left shoulder to the rim, step-through with the left foot, jump off it with the
    right knee driving, the right arm sweeps the ball up and over the head and releases at the top
    while the left forearm shields."""
    e = jumper_times("hook", dip=0.14)
    st, rl, off = e["set"], e["rel"], e["off"]
    L = 1.00
    ld = round(off + 0.52, 2)
    turn = -70.0
    q = rz(turn)

    def tw(p):
        return q @ tov(p)
    Cl = KV([(0.0, (0.02, 0.26, 1.18)), (0.14, (-0.06, 0.24, 1.08)), (off, (-0.34, 0.10, 1.40)), (st - 0.10, (-0.38, 0.10, 1.95)),
             (st, (-0.30, 0.16, 2.30)), (rl, (-0.14, 0.24, 2.48))])
    C = lambda t: q @ ev(Cl, t)         # noqa: E731
    C_after = lambda t: C(rl) + tw(V(0.12, 0.10, 0.08)) * min((t - rl) / 0.05, 1.0)      # noqa: E731
    ball = lambda t: C(t) if t <= rl else C_after(t)       # noqa: E731
    ncr = KV([(0.0, (-0.85, -0.3, 0.2)), (0.14, (-0.70, -0.5, -0.2)), (off, (-0.6, -0.3, -0.7)), (st, (-0.1, 0.1, -1.0)), (rl, (0.4, -0.2, -0.9))])
    hr = KV([(0.0, (0.0, 1.0, -0.2)), (off, (0.3, 0.3, 0.9)), (st, (0.9, 0.2, 0.4)), (rl, (0.9, 0.3, 0.2))])
    pr = KV([(0.0, (-0.8, -0.2, -0.5)), (off, (-0.9, -0.1, -0.3)), (st, (-0.7, 0.0, 0.5)), (rl, (-0.6, 0.3, 0.5))])
    ncl = V(0.85, 0.2, -0.1)

    def R(t, P):
        if t <= rl:
            return grip(C(t), q @ ev(ncr, t), q @ ev(hr, t), "r", q @ ev(pr, t), fc=12.0)
        g = grip(C(rl), q @ ev(ncr, rl), q @ ev(hr, rl), "r", q @ ev(pr, rl), fc=12.0)
        k = smoothstep(rl, L, t)
        A = dict(g, w=g["w"] + tw(V(0.10, 0.06, 0.02)) * smoothstep(rl, rl + 0.08, t), fc=12.0 - 8.0 * smoothstep(rl, rl + 0.05, t))
        return mix_arm(A, arm_world(P, ready_hand("r", z=1.10)), k)

    def Lfn(t, P):
        gl = grip(C(t), q @ ncl, q @ V(0.0, 1.0, 0.2), "l", q @ V(0.8, -0.2, -0.6), fc=10.0)
        shield = arm_world(P, dict(guard_off("l", 0.10, out=0.06, fwd=0.06)))
        return mix_arm(gl, shield, smoothstep(0.18, off, t))
    hands = {"r": R, "l": Lfn}
    feet = {"l": (0.10, 0.16, 20.0), "r": (-0.20, -0.20, -50.0)}
    plants = [
        Plant("r", -9.0, off - 0.02, V(-0.18, -0.20, 0.0), -55.0, PUSH(off - 0.02, 30.0, 0.0, tl=0.12), kout=8.0),
        Plant("l", -9.0, 0.06, V(0.18, -0.05, 0.0), -40.0, PUSH(0.06, 16.0, 0.0, tl=0.05), kout=8.0),
        Plant("l", 0.20, off + 0.02, V(0.06, 0.30, 0.0), -30.0, LANDP(0.20, off + 0.02, -8.0, 40.0, th=0.04, tl=0.05), kout=8.0,
              swing=sw(0.06, 16.0)),
        Plant("l", ld, 9.0, V(0.06, 0.34, 0.0), -30.0, LAND(ld, 20.0, th=0.08), kout=8.0, swing=sw(0.06, 30.0, 30.0)),
        Plant("r", ld + 0.10, 9.0, V(-0.24, 0.12, 0.0), -50.0, LAND(ld + 0.10, 14.0, th=0.06), kout=8.0, swing=sw(0.06, 20.0, 10.0)),
    ]
    fw = Footwork(plants, STATIC_ROOT)
    knee = KS([(0.0, 0.0), (off - 0.02, 0.0), (off + 0.12, 1.0), (ld - 0.12, 0.8), (ld + 0.08, 0.0)])
    lift_l = KS([(0.0, 0.0), (off + 0.02, 0.0), (off + 0.10, 0.04), (ld - 0.06, 0.03), (ld, 0.0)])
    body = body_keys([(0.0, (0.0, 0.0, -0.14)), (0.14, (0.01, 0.04, -0.18)), (off, (0.02, 0.06, -0.06)), (st, (0.0, 0.04, 0.04)),
                      (ld, (0.0, 0.06, -0.12)), (L, (0.0, 0.04, -0.10))],
                     [(0.0, (12, 0, turn + 10)), (0.14, (14, -2, turn + 5)), (off, (6, 4, turn)), (st, (0, 8, turn - 4)),
                      (ld, (8, 2, turn + 6)), (L, (8, 0, turn + 10))],
                     [(0.0, (10, 0, 0)), (off, (4, 6, -4)), (st, (-2, 10, -8)), (ld, (8, 2, 0)), (L, (6, 0, 0))],
                     [(0.0, (2, 0, -20)), (off, (-6, 0, -30)), (st, (-14, 0, -20)), (L, (-4, 0, -10))])

    def fn(t):
        P = pose()
        body(P, t)
        legs = {s: fw.leg(s, t) for s in SX}
        if off - 0.02 < t and not fw.planted("r", t):
            k = knee(t)
            a = legs["r"]
            # right knee drives up and forward toward the rim
            legs["r"] = foot_free("r", a["A"] + tw(V(0.06, 0.30, 0.36)) * k, -50.0 + 30.0 * k, 30.0 * k + 10.0, 10.0)
            ll = legs["l"]
            legs["l"] = dict(ll, A=ll["A"] + V(0.0, 0.0, lift_l(t)))
        P["leg"] = legs
        P["arm"] = {s: hands[s](t, P) for s in SX}
        P["ball"] = ball(t)
        return P

    def hold(t):
        if t <= rl:
            return "lr" if t <= 0.18 else "r"
        return ""

    def planted(s, t):
        if s == "l":
            return fw.planted("l", t) and not (off + 0.02 < t < ld)
        return fw.planted("r", t) and not (off - 0.02 < t < ld + 0.10)
    return Clip(fn, hold=hold, root=STATIC_ROOT, planted=planted,
                meta=dict(ev={"dipEnd": e["dip"], "off": off, "set": st, "rel": rl, "land": ld}, bodyYaw=turn))


def clip_sh_postfade():
    """One-leg post fade: from a post seal (back to the rim) the shooter pivots on the left foot to
    face up, then jumps off it fading back 0.45 m, right knee kicked out to the side for space;
    lands left foot first, then right."""
    L = 1.15
    st, rl, off, ld = 0.54, 0.60, 0.30, 0.92
    t_turn = 0.30
    yaw = KS([(0.0, -120.0), (0.08, -114.0), (t_turn, -12.0), (L, -6.0)])
    ts = np.linspace(-0.5, 1.6, 2101)
    dd = np.array([-0.45 * minjerk((t - 0.26) / (ld - 0.26)) for t in ts])
    root = RootPath(lambda t: (FWD * float(np.interp(t, ts, dd)), 0.0))
    d_ld = root.fn(ld)[0]
    Cbody = KV([(0.0, (0.0, 0.28, 1.12)), (0.14, (-0.04, 0.30, 1.04)), (t_turn, (-0.08, 0.24, 1.50)), (0.44, (-0.09, 0.14, 1.94)),
                (st, (-0.09, 0.09, 2.12)), (rl, (-0.10, 0.18, 2.26))])
    times = [0.0, 0.14, t_turn, 0.44, st, rl]
    mk = lambda key: KV(list(zip(times, JUMPER_NC[key])))     # noqa: E731
    yq = lambda t: rz(yaw(t))       # noqa: E731

    def C(t):
        return yq(min(t, rl)) @ ev(Cbody, min(t, rl))

    def grip_s(s, t):
        q = yq(t)
        return grip(C(t), q @ ev(mk(s), t), q @ ev(mk(s + "h"), t), s, q @ ev(mk(s + "p"), t), fc=12.0 if s == "r" else 10.0)

    g_rel = {s: grip_s(s, rl) for s in SX}

    def arm(s, t, P):
        if t <= rl:
            return grip_s(s, t)
        g = g_rel[s]
        k = smoothstep(rl, L, t)
        A = dict(g, w=g["w"] + V(0.0, 0.06, 0.02) * smoothstep(rl, rl + 0.08, t), fc=g["fc"] - 6.0 * smoothstep(rl, rl + 0.05, t))
        return mix_arm(A, arm_world(P, ready_hand(s, z=1.20 if s == "r" else 1.10), s), k * k)

    yl_keys = [(0.0, -100.0), (0.08, -96.0), (t_turn, 2.0), (off - 0.02, 4.0)]
    plants = [
        # left: pivot on the ball of the foot through the turn, take-off
        Plant("l", 0.0, off - 0.02, rz(-120.0) @ V(0.14, 0.04, 0.0) + rz(-100.0) @ ball_off("l"), yl_keys,
              [(0.0, 6.0), (0.12, 10.0), (off - 0.08, 14.0), (off - 0.02, 40.0)], anchor="ball", kout=8.0),
        # right: drop step behind, lifts as the body opens up, kicks out in the air, lands last
        Plant("r", 0.0, 0.18, rz(-120.0) @ V(-0.16, -0.06, 0.0), -128.0, PUSH(0.18, 30.0, 4.0, tl=0.08), kout=8.0),
        Plant("l", ld, 9.0, d_ld + V(0.15, 0.02, 0.0), 6.0, LAND(ld, 18.0, th=0.08), kout=8.0, swing=sw(0.06, 30.0, 20.0)),
        Plant("r", ld + 0.10, 9.0, d_ld + V(-0.17, 0.06, 0.0), -8.0, LAND(ld + 0.10, 10.0, th=0.06), kout=8.0,
              swing=sw(0.12, 30.0, 10.0, bulge=V(-0.10, 0.0, 0.0))),
    ]
    fw = Footwork(plants, root)
    kick = KS([(0.0, 0.0), (0.22, 0.0), (st, 1.0), (ld - 0.04, 0.85), (ld + 0.10, 0.0)])
    lb = lambda t: 10.0 * smoothstep(0.22, 0.50, t) * (1.0 - smoothstep(ld - 0.05, L, t))     # noqa: E731
    pz = KS([(0.0, -0.15), (0.14, -0.19), (off, -0.05), (st, 0.04), (ld, -0.11), (L, -0.08)])
    pp = KS([(0.0, 14.0), (off, 6.0), (st, -2.0), (ld, 8.0), (L, 6.0)])
    sp_p = KS([(0.0, 10.0), (off, 2.0), (st, -3.0), (ld, 6.0), (L, 4.0)])
    sp_y = KS([(0.0, -8.0), (t_turn, 4.0), (L, 2.0)])
    lk_p = KS([(0.0, 2.0), (t_turn, -6.0), (st, -8.0), (L, -4.0)])
    lk_y = KS([(0.0, -60.0), (0.12, -40.0), (t_turn, 0.0), (L, 0.0)])

    def fn(t):
        P = pose()
        P["pel"] = V(0.0, 0.0, pz(t))
        P["pelr"] = (pp(t) - lb(t), 0.0, yaw(t))
        P["sp"] = spine(sp_p(t), 0.0, sp_y(t))
        P["look"] = (lk_p(t), 0.0, lk_y(t))
        legs = {s: fw.leg(s, t) for s in SX}
        k = kick(t)
        if k > 0.0 and not fw.planted("r", t):
            G, yw, pit, lift, tf, kout, _ = fw.state("r", t)
            legs["r"] = foot_free("r", legs["r"]["A"] + V(-0.14 * k, 0.18 * k, 0.26 * k), yw, pit + 30.0 * k, 0.0, 8.0)
        P["leg"] = legs
        P["arm"] = {s: arm(s, t, P) for s in SX}
        P["ball"] = C(t) if t <= rl else C(rl) + V(0.0, 0.9, 0.5) * min(t - rl, 0.05)
        return P

    return Clip(fn, hold=lambda t: "lr" if t <= rl else "", root=root, planted=fw.planted,
                meta=dict(ev={"dipEnd": 0.14, "off": off, "set": st, "rel": rl, "land": ld}, drift=-0.45))


FT_FEET = {"l": (0.15, 0.0, 8.0), "r": (-0.15, 0.06, -6.0)}
FT_READY = (-0.06, 0.32, 1.10)


def clip_sh_ft():
    """Free throw (Line Routine): from the ready hold the knees dip (0.18), the ball rises to the set
    (ev.set = FT ideal - 60 ms) and is pushed off at rel; the follow-through is held, then lowered."""
    G = GPC["shot"]
    st = round((GPC["ft"]["IDEAL"] - G["SET_BEFORE"]) / 1000.0, 2)
    rl = round(st + G["FLIGHT_LAG"] / 1000.0, 2)
    L, dp = 1.60, 0.18
    r1, r2 = dp + 0.43 * (st - dp), dp + 0.71 * (st - dp)
    times = [0.0, dp, r1, r2, st, rl]
    C = KV(list(zip(times, [FT_READY, (-0.07, 0.30, 0.98), (-0.08, 0.36, 1.46), (-0.09, 0.28, 1.84), (-0.09, 0.22, 2.08),
                            (-0.10, 0.34, 2.24)])))
    mk = lambda k: KV(list(zip(times, JUMPER_NC[k])))       # noqa: E731
    th = TwoHands(C, {"r": mk("r"), "l": mk("l")}, {"r": mk("rh"), "l": mk("lh")}, {"r": mk("rp"), "l": mk("lp")}, fc=(12.0, 10.0))
    g = th.grip("r", rl)
    R = ArmPath("r", [(rl, "G"),
                      (rl + 0.04, hk(g["w"] + V(0.0, 0.06, 0.01), (0.0, 0.97, -0.25), (0.0, -0.25, -0.97), (0.05, 1.0, -0.2), 4.0, 8.0, 10.0)),
                      (1.20, hk(g["w"] + V(0.0, 0.08, -0.04), (0.0, 0.98, -0.2), (0.0, -0.2, -0.98), (0.03, 0.9, -0.4), 8.0, 8.0, 8.0)),
                      (L, hk(V(-0.24, 0.24, 1.08), (0.0, 0.5, -0.86), (-0.8, 0.0, -0.3), (-0.7, -0.4, -0.6), 22.0, 12.0, 5.0))],
                gripfn=lambda t: th.grip("r", t), grip_iv=[(0.0, rl)])
    gl = th.grip("l", rl)
    Lh = ArmPath("l", [(rl, "G"),
                       (rl + 0.07, hk(gl["w"] + V(0.04, 0.0, 0.0), gl["d"], gl["n"] + V(0.3, 0.2, 0.0), (0.8, 0.3, -0.5), 2.0, 6.0, 30.0)),
                       (1.10, hk(gl["w"] + V(0.06, 0.02, -0.10), gl["d"], gl["n"] + V(0.3, 0.3, 0.0), (0.8, 0.2, -0.5), 8.0, 6.0, 25.0)),
                       (L, hk(V(0.26, 0.20, 1.04), (0.0, 0.5, -0.86), (0.8, 0.0, -0.3), (0.7, -0.4, -0.6), 22.0, 12.0, 5.0))],
                 gripfn=lambda t: th.grip("l", t), grip_iv=[(0.0, rl)])
    pel = KV([(0.0, (0, 0.0, -0.06)), (dp, (0, 0.02, -0.14)), (st - 0.06, (0, 0.0, -0.02)), (rl, (0, -0.01, 0.02)), (0.90, (0, 0.0, 0.0)),
              (1.30, (0, 0.0, -0.03)), (L, (0, 0.0, -0.05))])
    spn = KT([(0.0, (6, 0, 3)), (dp, (12, 0, 3)), (st, (0, 0, 4)), (rl, (-3, 0, 4)), (1.20, (-2, 0, 3)), (L, (4, 0, 3))])
    look = KT([(0.0, (-4, 0, 0)), (dp, (-2, 0, 0)), (st, (-8, 0, 0)), (1.30, (-7, 0, 0)), (L, (-2, 0, 0))])
    heel = KS([(0.0, 0.0), (dp + 0.06, 0.0), (st - 0.04, 10.0), (rl + 0.02, 18.0), (0.85, 12.0), (1.05, 0.0), (L, 0.0)])
    C_after = lambda t: ev(C, rl) + V(0.0, 0.9, 0.5) * min(t - rl, 0.05)      # noqa: E731

    def fn(t):
        P = pose()
        P["pel"] = ev(pel, t)
        P["pelr"] = (KS([(0.0, 6.0), (dp, 12.0), (st, 0.0), (L, 4.0)])(t), 0.0, -5.0)
        P["sp"] = spine(*spn(t))
        P["look"] = look(t)
        h = heel(t)
        P["leg"] = {s: foot_plant(s, FT_FEET[s][0], FT_FEET[s][1], FT_FEET[s][2], h, kout=6.0) for s in SX}
        if t <= rl:
            P["arm"] = {"r": R(t), "l": Lh(t)}
        else:
            dpv = ev(pel, t) - ev(pel, rl)
            P["arm"] = {s_: dict(a, w=a["w"] + dpv) for s_, a in (("r", R(t)), ("l", Lh(t)))}
        P["ball"] = ev(C, t) if t <= rl else C_after(t)
        return P
    return Clip(fn, hold=lambda t: "lr" if t <= rl else "", root=STATIC_ROOT, planted=lambda s, t: True,
                meta=dict(ev={"dipEnd": dp, "set": st, "rel": rl}))


def clip_ft_routine():
    """FT pre-shot routine: two right-hand bounces (floor 0.35 / 0.80), a spin of the ball in the
    fingers, then up to the ready hold that sh_ft starts from; eyes drop to the ball and come up to
    the rim."""
    L = 1.40
    hold0 = (-0.05, 0.30, 1.04)
    up = (-0.12, 0.34, 0.84)
    ball = BallPath([("carry", 0.0, 0.18, KV([(0.0, hold0), (0.12, (-0.11, 0.33, 0.98)), (0.18, (-0.12, 0.34, 0.92))])),
                     ("floor", 0.35, (-0.12, 0.42)), ("top", 0.55, up),
                     ("carry", 0.55, 0.62, KV([(0.55, up), (0.62, (-0.12, 0.34, 0.88))])),
                     ("floor", 0.80, (-0.12, 0.42)), ("top", 1.00, up),
                     ("carry", 1.00, L, KV([(1.00, up), (1.12, (-0.08, 0.33, 1.00)), (1.26, (-0.06, 0.32, 1.08)), (L, FT_READY)]))])
    R = HandTrack("r", ball, [(0.0, 0.18), (0.51, 0.62), (0.96, L)],
                  KV([(0.0, (-0.85, -0.35, -0.2)), (0.12, nc_top("r", 0.3, 0.3)), (0.62, nc_top("r", 0.3, 0.3)), (1.00, nc_top("r", 0.3, 0.3)),
                      (1.20, JUMPER_NC["r"][0]), (L, JUMPER_NC["r"][0])]),
                  KV([(0.0, (0.0, 0.9, -0.3)), (0.12, hint_fw("r")), (1.0, hint_fw("r")), (1.20, JUMPER_NC["rh"][0]), (L, JUMPER_NC["rh"][0])]),
                  KV([(0.0, (-0.8, -0.2, -0.5)), (0.12, pole_dr("r")), (1.0, pole_dr("r")), (1.20, JUMPER_NC["rp"][0]), (L, JUMPER_NC["rp"][0])]),
                  lambda t: ready_hand("r"), k=0.40, gmax=0.40)
    Lh = HandTrack("l", ball, [(0.0, 0.06), (1.10, L)], KV([(0.0, (0.85, -0.35, -0.2)), (1.10, (0.9, 0.0, 0.3)), (L, JUMPER_NC["l"][0])]),
                   KV([(0.0, (0.0, 0.9, -0.3)), (L, JUMPER_NC["lh"][0])]), KV([(0.0, (0.8, -0.2, -0.5)), (L, JUMPER_NC["lp"][0])]),
                   lambda t: ready_hand("l", z=1.02, f=0.16), blend=0.14)
    body = body_keys([(0.0, (0.0, 0.0, -0.06)), (0.30, (0.0, 0.02, -0.12)), (0.80, (0.0, 0.02, -0.12)), (1.10, (0.0, 0.01, -0.09)),
                      (L, (0.0, 0.0, -0.06))],
                     [(0.0, (6, 0, -5)), (0.30, (12, 0, -5)), (0.90, (12, 0, -5)), (L, (6, 0, -5))],
                     [(0.0, (6, 0, 3)), (0.30, (14, 0, 3)), (0.90, (14, 0, 3)), (L, (6, 0, 3))],
                     [(0.0, (-4, 0, 0)), (0.20, (16, 0, 0)), (1.00, (14, 0, 0)), (1.25, (-6, 0, 0)), (L, (-4, 0, 0))])

    def bodyl(P, t):
        body(P, t)
        P["leg"] = {s: foot_plant(s, FT_FEET[s][0], FT_FEET[s][1], FT_FEET[s][2], 0.0, kout=6.0) for s in SX}
    c = ball_clip(L, STATIC_ROOT, [], bodyl, ball, {"r": R, "l": Lh}, dict(ev={"bounces": [0.35, 0.80]}))
    c.planted = lambda s, t: True
    return c


# ---------------------------------------------------------------------------------------------
# Mirroring (ANIM §10.2): pose-description mirror, applied before Solver.solve
# ---------------------------------------------------------------------------------------------
def mx(v):
    return Vector((-v.x, v.y, v.z))


def mq(q):
    return Quaternion((q.w, q.x, -q.y, -q.z))


def _mirror_limb(A):
    if A is None:
        return None
    B = dict(A)
    for k in ("w", "pole", "d", "n", "A"):
        if k in B and B[k] is not None:
            B[k] = mx(B[k])
    if "Q" in B:
        B["Q"] = mq(B["Q"])
    return B


def mirror_pose(P):
    Q = dict(P)
    Q["pel"] = mx(P["pel"])
    p, r, y = P["pelr"]
    Q["pelr"] = (p, -r, -y)
    Q["sp"] = tuple((a, -b, -c) for a, b, c in P["sp"])
    Q["look"] = (P["look"][0], -P["look"][1], -P["look"][2])
    Q["neck"] = (P["neck"][0], -P["neck"][1], -P["neck"][2])
    Q["clav"] = {"l": P["clav"]["r"], "r": P["clav"]["l"]}
    Q["arm"] = {"l": _mirror_limb(P["arm"]["r"]), "r": _mirror_limb(P["arm"]["l"])}
    Q["leg"] = {"l": _mirror_limb(P["leg"]["r"]), "r": _mirror_limb(P["leg"]["l"])}
    Q["ball"] = mx(P["ball"]) if P["ball"] is not None else None
    return Q


MIRROR_TOK = {"r": "l", "l": "r", "r90": "l90", "l90": "r90", "r180": "l180", "l180": "r180", "rf": "lf", "lf": "rf",
              "fr": "fl", "fl": "fr", "br": "bl", "bl": "br"}


def mirror_name(n):
    parts = n.split("_")
    return "_".join(MIRROR_TOK.get(p, p) if i > 0 else p for i, p in enumerate(parts))


class MirroredRoot(RootPath):
    def __init__(self, base):
        def fn(t):
            d, psi = base.fn(t)
            return mx(d), -psi
        super().__init__(fn, src=base.src)


def mirror_clip(base, length, loop):
    """Mirrored copy. Loops are shifted so the mirrored left foot lands where the base left foot
    did (the gait family keeps 'clip starts at left foot down')."""
    meta = base.meta
    shift = 0.0
    if loop and "sync" in meta and meta.get("syncKind") != "anchor":
        shift = (meta["sync"]["rfd"] - meta["sync"]["lfd"]) % length

    def tb(t):
        return (t + shift) % length if loop else t

    c = Clip(lambda t: mirror_pose(base.fn(tb(t))),
             hold=(lambda t: base.hold(tb(t)).translate(str.maketrans("lr", "rl"))) if base.hold else None,
             floor=base.floor, top=base.top, speed=base.speed, gait=None,
             root=(base.root if base.root is STATIC_ROOT else MirroredRoot(base.root)) if base.root else None,
             planted=(lambda s, t: base.planted({"l": "r", "r": "l"}[s], tb(t))) if base.planted else None)
    m = json.loads(json.dumps({k: v for k, v in meta.items() if k not in ("exit",)}))
    if "dir" in m:
        m["dir"] = -m["dir"] if m["dir"] not in (0.0, 180.0) else m["dir"]
    if "turn" in m:
        m["turn"] = -m["turn"]
    if "bodyYaw" in m:
        m["bodyYaw"] = -m["bodyYaw"]
    if "plant" in m:
        m["plant"]["foot"] = {"l": "r", "r": "l"}[m["plant"]["foot"]]
    if "exit" in meta:
        e = dict(meta["exit"])
        e["down"] = [{"l": "r", "r": "l"}[e["down"][0]], e["down"][1]]
        m["exit"] = e
    c.meta = m
    c.mirror = (base, shift)
    return c


# ---------------------------------------------------------------------------------------------
# ClipSpec registry (ANIM §4.2 locomotion + §3.7 Lockstance locomotion = Wave 1)
# ---------------------------------------------------------------------------------------------
class ClipSpec:
    def __init__(self, name, length, loop, factory, mask="full", pack="core", mirror=False, cat="loco", meta=None):
        self.name, self.length, self.loop, self.factory = name, length, loop, factory
        self.mask, self.pack, self.mirror, self.cat, self.meta = mask, pack, mirror, cat, dict(meta or {})
        self.mirror_of = None


CLIP_SPECS = [
    ClipSpec("idle", 2.00, True, clip_idle_v3, cat="idle", meta={"gait": "idle"}),
    ClipSpec("idle_b", 3.00, True, clip_idle_b, cat="idle", meta={"gait": "idle"}),
    ClipSpec("idle_tired", 2.40, True, clip_idle_tired, pack="ext", cat="idle", meta={"gait": "idle"}),
    ClipSpec("walk_f", 1.10, True, clip_walk_f, meta={"gait": "walk"}),
    ClipSpec("walk_r", 1.10, True, clip_walk_r, mirror=True, meta={"gait": "walk"}),
    ClipSpec("walk_b", 1.20, True, clip_walk_b, meta={"gait": "walk"}),
    ClipSpec("jog_f", 0.84, True, clip_jog_f, meta={"gait": "jog"}),
    ClipSpec("jog_fr", 0.84, True, clip_jog_fr, mirror=True, meta={"gait": "jog"}),
    ClipSpec("jog_r", 0.80, True, clip_jog_r, mirror=True, meta={"gait": "jog"}),
    ClipSpec("jog_br", 0.80, True, clip_jog_br, mirror=True, meta={"gait": "jog"}),
    ClipSpec("jog_b", 0.80, True, clip_jog_b, meta={"gait": "jog"}),
    ClipSpec("run_f", 0.72, True, clip_run_f, meta={"gait": "run"}),
    ClipSpec("sprint_f", 0.60, True, clip_sprint_f, meta={"gait": "sprint"}),
    ClipSpec("start_f", 0.40, False, clip_start_f, cat="transition", meta={"trans": "start"}),
    ClipSpec("start_r90", 0.45, False, clip_start_r90, mirror=True, cat="transition", meta={"trans": "start"}),
    ClipSpec("start_r180", 0.55, False, clip_start_r180, mirror=True, cat="transition", meta={"trans": "start"}),
    ClipSpec("stop_jog_rf", 0.45, False, clip_stop_jog_rf, mirror=True, cat="transition", meta={"trans": "stop"}),
    ClipSpec("stop_sprint_rf", 0.60, False, clip_stop_sprint_rf, mirror=True, cat="transition", meta={"trans": "stop"}),
    ClipSpec("plant_45_r", 0.22, False, clip_plant_45_r, mirror=True, cat="transition", meta={"trans": "plant", "server": False}),
    ClipSpec("plant_90_r", 0.26, False, clip_plant_90_r, mirror=True, cat="transition", meta={"trans": "plant", "server": False}),
    ClipSpec("plant_135_r", 0.30, False, clip_plant_135_r, mirror=True, cat="transition", meta={"trans": "plant", "server": True}),
    ClipSpec("plant_180_r", 0.34, False, clip_plant_180_r, mirror=True, cat="transition", meta={"trans": "plant", "server": True}),
    ClipSpec("turn_90_r", 0.45, False, clip_turn_90_r, mirror=True, cat="transition", meta={"trans": "turn"}),
    ClipSpec("turn_180_r", 0.60, False, clip_turn_180_r, mirror=True, cat="transition", meta={"trans": "turn"}),
    ClipSpec("air", 0.60, False, clip_air, cat="air"),
    ClipSpec("land_soft", 0.30, False, clip_land_soft, cat="land"),
    ClipSpec("land_hard", 0.40, False, clip_land_hard, cat="land"),
    ClipSpec("land_1f_r", 0.30, False, clip_land_1f_r, mirror=True, cat="land"),
    # Lockstance locomotion (ANIM §3.7) -- stance_slide
    ClipSpec("df_stance", 1.20, True, clip_df_stance, cat="stance", meta={"gait": "stance"}),
    ClipSpec("df_press", 1.00, True, clip_df_press, cat="stance", meta={"gait": "stance"}),
    ClipSpec("df_slide_r", 0.50, True, clip_df_slide_r, mirror=True, cat="stance", meta={"gait": "stance"}),
    ClipSpec("df_drop_r", 0.55, True, clip_df_drop_r, mirror=True, cat="stance", meta={"gait": "stance"}),
    ClipSpec("df_back", 0.60, True, clip_df_back, cat="stance", meta={"gait": "stance"}),
    ClipSpec("df_hipturn_r", 0.25, False, clip_df_hipturn_r, mirror=True, cat="transition", meta={"trans": "hipturn"}),
    # ---- Wave 2 (ANIM §4.3-§4.5): Handle Stream (upper-body dribble loops: ball in hand at t = 0)
    ClipSpec("hs_stand_r", 0.96, True, clip_hs_stand_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_live_r", 0.56, True, clip_hs_live_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_walk_r", 0.84, True, clip_hs_walk_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_jog_r", 0.72, True, clip_hs_jog_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_run_r", 0.72, True, clip_hs_run_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_sprint_r", 0.60, True, clip_hs_sprint_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_armbar_r", 1.00, True, clip_hs_armbar_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_pickup_r", 0.30, False, clip_hs_pickup_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_switch_r", 0.28, False, clip_hs_switch_r, mask="upper", mirror=True, cat="handle"),
    ClipSpec("hs_protect_r", 0.25, False, clip_hs_protect_r, mirror=True, cat="handle"),
    ClipSpec("hs_triple", 1.20, True, clip_hs_triple, cat="handle"),
    # Probes (dribble moves at walk / jog speed), Feel-Outs (rock beats) and triple-threat moves
    ClipSpec("mv_hesi_r", 0.40, False, clip_mv_hesi_r, mirror=True, cat="move"),
    ClipSpec("mv_inout_r", 0.40, False, clip_mv_inout_r, mirror=True, cat="move"),
    ClipSpec("mv_cross_r", 0.45, False, clip_mv_cross_r, mirror=True, cat="move"),
    ClipSpec("mv_btl_r", 0.50, False, clip_mv_btl_r, mirror=True, cat="move"),
    ClipSpec("mv_btb_r", 0.55, False, clip_mv_btb_r, mirror=True, cat="move"),
    ClipSpec("mv_spin_r", 0.75, False, clip_mv_spin_r, mirror=True, cat="move"),
    ClipSpec("mv_halfspin_r", 0.50, False, clip_mv_halfspin_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("mv_stepback_r", 0.60, False, clip_mv_stepback_r, mirror=True, cat="move"),
    ClipSpec("mv_snatchback_r", 0.45, False, clip_mv_snatchback_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("mv_rock_r", 0.35, False, clip_mv_rock_r, mirror=True, cat="move"),
    ClipSpec("mv_rock_x_r", 0.35, False, clip_mv_rock_x_r, mirror=True, cat="move"),
    ClipSpec("mv_jab_r", 0.40, False, clip_mv_jab_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("mv_rip_r", 0.45, False, clip_mv_rip_r, pack="ext", mirror=True, cat="move"),
    # Breakaways (RT moves at speed: dur x0.9, legs 'loco' above 2.5 m/s). In ext with the half twirl and the
    # snatchback: core stays inside its 1.3 MB budget; ext loads before tip-off except on Lite (ANIM §11)
    ClipSpec("bk_cross_r", 0.41, False, clip_bk_cross_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("bk_btl_r", 0.45, False, clip_bk_btl_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("bk_btb_r", 0.50, False, clip_bk_btb_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("bk_hesi_r", 0.36, False, clip_bk_hesi_r, pack="ext", mirror=True, cat="move"),
    ClipSpec("bk_spin_r", 0.68, False, clip_bk_spin_r, pack="ext", mirror=True, cat="move"),
    # Jumpers and free throws (R8: ev.set = (SHOTS.ideal - SET_BEFORE) / 1000, ev.rel = ev.set + FLIGHT_LAG)
    ClipSpec("sh_set_a", 1.10, False, clip_sh_set("a"), cat="shot", meta={"shot": "set"}),
    ClipSpec("sh_set_b", 1.10, False, clip_sh_set("b"), pack="ext", cat="shot", meta={"shot": "set"}),
    ClipSpec("sh_set_c", 1.10, False, clip_sh_set("c"), pack="ext", cat="shot", meta={"shot": "set"}),
    ClipSpec("sh_quick", 0.90, False, clip_sh_quick, cat="shot", meta={"shot": "quick"}),
    ClipSpec("sh_pullup_fr", 1.05, False, clip_sh_pullup("r"), cat="shot", meta={"shot": "pullup"}),
    ClipSpec("sh_pullup_fl", 1.05, False, clip_sh_pullup("l"), cat="shot", meta={"shot": "pullup"}),
    ClipSpec("sh_fade", 1.15, False, clip_sh_fade, cat="shot", meta={"shot": "fade"}),
    ClipSpec("sh_hop", 0.45, False, clip_sh_hop, cat="shot", meta={"shot": "set", "into": "sh_set_a"}),
    ClipSpec("sh_pump", 0.45, False, clip_sh_pump, cat="shot", meta={"shot": "pump"}),
    ClipSpec("sh_hook_r", 1.00, False, clip_sh_hook_r, pack="ext", mirror=True, cat="shot", meta={"shot": "hook"}),
    ClipSpec("sh_postfade", 1.15, False, clip_sh_postfade, pack="ext", cat="shot", meta={"shot": "fade"}),
    ClipSpec("sh_ft", 1.60, False, clip_sh_ft, cat="shot", meta={"shot": "ft"}),
    ClipSpec("ft_routine", 1.40, False, clip_ft_routine, pack="ext", cat="shot", meta={"shot": "ft", "into": "sh_ft"}),
]

# v2 clip -> v3 name (CONTRACT v3 §2 / V3_DESIGN §5.2); the Deck's alias table reads this
V2_ALIASES = {"run": "run_f", "sprint": "sprint_f", "jumpshot": "sh_set_a", "freethrow": "sh_ft", "defense": "df_stance",
              "rebound": "rb_2h", "layup": "fn_layup_r", "dunk": "dk_2h", "alleyoop": "dk_oop_2h", "eurostep": "fn_euro_r",
              "stumble": "cx_drop", "celebrate": "gf_flex", "pass": "ps_chest"}

UPPER_W = {"spine_01": 0.5, "spine_02": 1.0, "spine_03": 1.0, "neck": 1.0, "head": 1.0, "ball": 1.0}
for _s in ("_l", "_r"):
    for _b in ("clavicle", "upperarm", "lowerarm", "hand", "fingers", "thumb"):
        UPPER_W[_b + _s] = 1.0


def expand_specs(only=None):
    """Authored specs + generated mirrored specs (name_r -> name_l), in registry order."""
    out = []
    for sp in CLIP_SPECS:
        out.append(sp)
        if sp.mirror:
            m = ClipSpec(mirror_name(sp.name), sp.length, sp.loop, None, sp.mask, sp.pack, False, sp.cat, sp.meta)
            m.mirror_of = sp
            out.append(m)
    if only:
        keep = set(only)
        for sp in list(out):
            if sp.name in keep and sp.mirror_of is not None:
                keep.add(sp.mirror_of.name)
        out = [s for s in out if s.name in keep]
    return out


V3_CLIPS = {}


def make_clip(spec):
    """Clip object for a spec (cached; mirrored specs wrap their base)."""
    if spec.name in V3_CLIPS:
        return V3_CLIPS[spec.name]
    if spec.mirror_of is not None:
        c = mirror_clip(make_clip(spec.mirror_of), spec.length, spec.loop)
    else:
        c = spec.factory()
        fn0 = c.fn
        c.fn = lambda t, fn0=fn0: dict(fn0(t), fit=True)    # v3 clips: pelvis drops to keep feet reachable
    V3_CLIPS[spec.name] = c
    return c


# =============================================================================================
# Baking
# =============================================================================================
def sample_clip(solver, name, length, loop, clip):
    """Solves every frame of a clip. Returns (data, stats): data = per-frame local rotations /
    translations; stats = bake QA (reach, wrist, sole, ball grip, skate, contacts, mirror error)."""
    N = int(round(length * FPS))
    names = solver.names
    rots = {n: [] for n in names}
    locs = {"pelvis": [], "ball": []}
    st = dict(over=0.0, over_t=0.0, wrist=0.0, wrist_t=0.0, wtwist=0.0, sole=9.0, sole_t=0.0, ballz=9.0, gap=0.0, gap_t=0.0,
              skate=0.0, skate_t=0.0, pel=0.0, floor_err=0.0, mirror=0.0)
    prev_sole = None
    soles = []
    for i in range(N + 1):
        t = (i % N) / FPS if loop else i / FPS
        P = clip.fn(t)
        Q, H, dg = solver.solve(P)
        Mw = solver.world(Q, H)
        B = solver.basis(Mw)
        for n in names:
            loc, q = B[n]
            if rots[n] and rots[n][-1].dot(q) < 0:
                q = -q
            rots[n].append(q)
            if n in locs:
                locs[n].append(loc)
        if dg["over"] > st["over"]:
            st["over"], st["over_t"] = dg["over"], t
        if dg["wrist"] > st["wrist"]:
            st["wrist"], st["wrist_t"] = dg["wrist"], t
        st["wtwist"] = max(st["wtwist"], dg["wtwist"])
        sm = solver.sole_min(Mw)
        if sm < st["sole"]:
            st["sole"], st["sole_t"] = sm, t
        st["pel"] = max(st["pel"], abs(P["pel"].z))
        if P["ball"] is not None:
            st["ballz"] = min(st["ballz"], P["ball"].z)
        if clip.hold:
            for s in clip.hold(t):
                g = (solver.palm_centre(Mw, s) - P["ball"]).length - BALL_R
                if abs(g) > abs(st["gap"]):
                    st["gap"], st["gap_t"] = g, t
        soles.append({s: [Mw[bn] @ (solver.M0i[bn] @ p) for bn, p in solver.sole[s]] for s in SX})
        if clip.mirror is not None:
            base, shift = clip.mirror
            tb = (t + shift) % length if loop else t
            Qb, Hb, _ = solver.solve(base.fn(tb))
            st["mirror"] = max(st["mirror"], solver.mirror_err(solver.world(Qb, Hb), Mw))
        if clip.gait is not None and clip.root is None:
            # v2 clips: ball-of-foot point must move backwards at exactly the run speed
            cur = {}
            for s in SX:
                u = clip.gait.stance_u(s, t)
                if u is not None and 0.0 < u < clip.gait.duty:
                    k = 0 if clip.gait.stp(u / clip.gait.duty) < 0.0 else 1
                    bn, p = solver.sole[s][k]
                    cur[(s, k)] = Mw[bn] @ (solver.M0i[bn] @ p)
            if prev_sole is not None:
                for s, p in cur.items():
                    if s in prev_sole:
                        v = (p - prev_sole[s]) * FPS
                        st["skate"] = max(st["skate"], abs(v.y - clip.speed), abs(v.x), abs(v.z))
            prev_sole = cur
    for t_f in clip.floor:
        P = clip.fn(t_f)
        st["floor_err"] = max(st["floor_err"], abs(P["ball"].z - BALL_R))
    if clip.root is not None:
        foot_qa(clip, soles, N, loop, length, st)
    return dict(N=N, rots=rots, locs=locs), st


CONTACT_Z = 0.035      # sole point height for a floor contact (ANIM §10.8)
CONTACT_V = 0.15       # m/s relative to the moving floor
CONTACT_MIN = 3        # frames


def foot_qa(clip, soles, N, loop, length, st):
    """Stance-foot skate against the clip's root motion (the floor under a planted foot moves at
    -d(rm)/dt; ANIM §10.3) and foot contacts for anims.json."""
    root = clip.root
    frames = N if loop else N + 1
    contact = {s: [False] * frames for s in SX}
    for i in range(frames):
        t = i / FPS
        # world-space central difference: a planted point must not move on the court. Both ends are
        # placed with the root at their own times, so fast yaw / server accel do not alias into skate.
        if loop:
            a, b = (i - 1) % N, (i + 1) % N
            wa, wb = t - 1.0 / FPS, t + 1.0 / FPS
        else:
            a, b = max(i - 1, 0), min(i + 1, N)
            wa, wb = a / FPS, b / FPS
        h = wb - wa
        for s in SX:
            pts = soles[i][s]
            rel = []
            for k in range(3):
                v = (root.to_world(soles[b][s][k], wb) - root.to_world(soles[a][s][k], wa)) / h
                rel.append(math.hypot(v.x, v.y))
            contact[s][i] = any(pts[k].z < CONTACT_Z and rel[k] < CONTACT_V for k in range(3))
            if clip.planted is None:
                continue
            ta, tb = (t - 1.0 / FPS, t + 1.0 / FPS)
            if loop:
                ta, tb = ta % length, tb % length
            ok = clip.planted(s, t) and (i == 0 or clip.planted(s, ta)) and (i == frames - 1 or clip.planted(s, tb))
            if not ok:
                continue
            zmin = min(p.z for p in pts)
            m = min(rel[k] for k in range(3) if pts[k].z < zmin + 0.008)
            if m > st["skate"]:
                st["skate"], st["skate_t"] = m, t
    out = {}
    for s in SX:
        c = contact[s]
        runs, i = [], 0
        while i < frames:
            if c[i]:
                j = i
                while j + 1 < frames and c[j + 1]:
                    j += 1
                runs.append([i, j])
                i = j + 1
            else:
                i += 1
        if loop and len(runs) > 1 and runs[0][0] == 0 and runs[-1][1] == frames - 1:
            last = runs.pop()
            runs[0] = [last[0], runs[0][1] + N]           # wraps through the loop seam
        elif loop and len(runs) == 1 and runs[0] == [0, frames - 1]:
            runs[0] = [0, N]
        out[s] = [[round(a_ / FPS, 3), round(b_ / FPS, 3)] for a_, b_ in sorted(runs) if b_ - a_ + 1 >= CONTACT_MIN]
    st["contacts"] = out


def make_action(arm, name, data):
    N, rots, locs = data["N"], data["rots"], data["locs"]
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    arm.animation_data.action = act
    frames = np.arange(N + 1, dtype=np.float64)
    for n, qs in rots.items():
        dp = f'pose.bones["{n}"].rotation_quaternion'
        arr = np.array([tuple(q) for q in qs])
        for k in range(4):
            fc = act.fcurve_ensure_for_datablock(arm, dp, index=k)
            fc.keyframe_points.add(N + 1)
            co = np.empty(2 * (N + 1))
            co[0::2] = frames
            co[1::2] = arr[:, k]
            fc.keyframe_points.foreach_set("co", co)
            fc.update()
        if n in locs:
            dl = f'pose.bones["{n}"].location'
            arr = np.array([tuple(v) for v in locs[n]])
            for k in range(3):
                fc = act.fcurve_ensure_for_datablock(arm, dl, index=k)
                fc.keyframe_points.add(N + 1)
                co = np.empty(2 * (N + 1))
                co[0::2] = frames
                co[1::2] = arr[:, k]
                fc.keyframe_points.foreach_set("co", co)
                fc.update()
    act.use_frame_range = True
    act.frame_start = 0
    act.frame_end = N
    arm.animation_data.action = None
    return act


def bake_clip(solver, arm, name, length, loop, clip, report):
    data, st = sample_clip(solver, name, length, loop, clip)
    report[name] = st
    return make_action(arm, name, data)


def prep_scene(arm):
    sc = bpy.context.scene
    sc.render.fps = FPS
    sc.render.fps_base = 1.0
    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"
    if arm.animation_data is None:
        arm.animation_data_create()


def clear_actions(arm):
    arm.animation_data.action = None
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)


def build_all(arm):
    prep_scene(arm)
    clear_actions(arm)
    solver = Solver(arm)
    report = {}
    acts = {}
    for name, length, loop in CLIP_TABLE:
        clip = FACTORIES[name]()
        acts[name] = bake_clip(solver, arm, name, length, loop, clip, report)
    arm.animation_data.action = None
    player_rig.rest_pose(arm)
    print("\nclip            over(m)@t     wrist@t       wtwist  sole_min@t     ball_zmin  grip_gap@t      skate(m/s) |pelz| floorerr")
    for name, _, _ in CLIP_TABLE:
        s = report[name]
        print(f"{name:14s} {s['over']:.4f}@{s['over_t']:.2f}  {s['wrist']:6.1f}@{s['wrist_t']:.2f} {s['wtwist']:6.1f}  "
              f"{s['sole']:+.3f}@{s['sole_t']:.2f}  {s['ballz'] if s['ballz'] < 9 else float('nan'):8.3f}  "
              f"{s['gap']:+.4f}@{s['gap_t']:.2f}  {s['skate']:8.4f}  {s['pel']:.3f}  {s['floor_err']:.4f}")
    return acts, report, solver


# ---------------------------------------------------------------------------------------------
# v3 bake: every ClipSpec, QA table, kept as data so each pack exports only its own actions
# ---------------------------------------------------------------------------------------------
V3_DATA = {}


def bake_v3(solver, specs):
    report = {}
    t0 = time.time()
    for sp in specs:
        clip = make_clip(sp)
        data, st = sample_clip(solver, sp.name, sp.length, sp.loop, clip)
        V3_DATA[sp.name] = data
        report[sp.name] = st
    print(f"\nanims v3: baked {len(specs)} clips in {time.time() - t0:.1f}s")
    print("clip              pack len   over(m)@t     sole_min@t     skate(m/s)@t   gap(m)@t       floor   |pelz|  mirror(deg)  contacts l / r")
    for sp in specs:
        s = report[sp.name]
        print(f"{sp.name:17s} {sp.pack:4s} {sp.length:4.2f}  {s['over']:.4f}@{s['over_t']:.2f}  {s['sole']:+.4f}@{s['sole_t']:.2f}  "
              f"{s['skate']:7.4f}@{s['skate_t']:.2f}  {s['gap']:+.4f}@{s['gap_t']:.2f}  {s['floor_err']:.4f}  "
              f"{s['pel']:.3f}  {s['mirror']:8.4f}   {s.get('contacts', {}).get('l')} / {s.get('contacts', {}).get('r')}")
    return report


def export_v3_pack(arm, specs, out_path):
    """Armature-only animation pack: export with the player (identical bone nodes to player.glb),
    then strip meshes/skins/materials, thin the channels, quantise rotations, apply masks."""
    clear_actions(arm)
    for sp in specs:
        make_action(arm, sp.name, V3_DATA[sp.name])
    raw = os.path.join(TMP, "pack_raw.glb")
    os.makedirs(TMP, exist_ok=True)
    export_glb(arm, raw)
    masks = {sp.name: set(n for n, w in UPPER_W.items() if w > 0) for sp in specs if sp.mask == "upper"}
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    optimize_glb(raw, out=out_path, strip_mesh=True, masks=masks)
    clear_actions(arm)


def _exit_phase(meta, length, root, specs_by_name):
    e = meta.get("exit")
    if not e:
        return None
    g = specs_by_name.get(e["gait"])
    gc = make_clip(g) if g else None
    stride = (gc.meta["speed"] * g.length) if gc else None
    d1, _ = root.fn(length)
    d0, _ = root.fn(length - 0.02)
    v = (d1 - d0).length / 0.02
    ph = (0.5 if e["down"][0] == "r" else 0.0) + ((length - e["down"][1]) * v / stride if stride else 0.0)
    return round(ph % 1.0, 3), e["gait"]


def _runs(flags, frames, N, loop):
    """[[t0, t1], ...] (s) of the True runs in a per-frame flag list; loop runs may wrap the seam."""
    runs, i = [], 0
    while i < frames:
        if flags[i]:
            j = i
            while j + 1 < frames and flags[j + 1]:
                j += 1
            runs.append([i, j])
            i = j + 1
        else:
            i += 1
    if loop and len(runs) > 1 and runs[0][0] == 0 and runs[-1][1] == frames - 1:
        last = runs.pop()
        runs[0] = [last[0], runs[0][1] + N]
    elif loop and len(runs) == 1 and runs[0] == [0, frames - 1]:
        runs[0] = [0, N]
    return [[round(a / FPS, 3), round(b / FPS, 3)] for a, b in sorted(runs)]


def ball_events(clip, length, loop):
    """Ball events of a clip from its pose description (no solve needed), or None when the clip never
    carries the ball. held = per-hand grip windows (clip.hold), floor = bounce times (ball centre at
    BALL_R), top = in-hand peaks, out / in = the ball leaves / enters the hands (release, catch),
    yHand = ball height (m, armature space, up) at the first grip frame, period = bounce period of a
    dribble loop, hand = ball hand at the first and last grip frame."""
    if clip.hold is None:
        return None
    N = int(round(length * FPS))
    frames = N if loop else N + 1
    hs = []
    for i in range(frames):
        t = i / FPS
        P = clip.fn(t)
        hs.append(clip.hold(t) if P["ball"] is not None else "")
    if not any(hs):
        return None
    held = {s: _runs([s in h for h in hs], frames, N, loop) for s in SX}
    out, inn = [], []
    for i in range(1, frames):
        if hs[i - 1] and not hs[i]:
            out.append(round(i / FPS, 3))
        elif hs[i] and not hs[i - 1]:
            inn.append(round(i / FPS, 3))
    first = next(i for i, h in enumerate(hs) if h)
    last = max(i for i, h in enumerate(hs) if h)
    P0 = clip.fn(first / FPS)
    # ball hand at the start / end: with both hands on the ball (pocket, gather) it is the hand that
    # last dribbled alone (end) / first dribbles alone (start)
    solo = [h for h in hs if len(h) == 1]
    h_start = hs[first] if len(hs[first]) == 1 else (solo[0] if solo else "r")
    h_end = hs[last] if len(hs[last]) == 1 else (solo[-1] if solo else "r")
    ev = {"held": held, "floor": [round(t, 3) for t in clip.floor], "top": [round(t, 3) for t in clip.top],
          "yHand": round(P0["ball"].z, 4),
          "hand": {"start": h_start, "end": h_end}}
    if out:
        ev["out"] = out
    if inn:
        ev["in"] = inn
    if loop and len(clip.floor) >= 2:
        fl = sorted(clip.floor)
        ev["period"] = round(min(b - a for a, b in zip(fl, fl[1:] + [fl[0] + length])), 3)
    elif loop and len(clip.floor) == 1:
        ev["period"] = round(length, 3)
    return ev


def legacy_ball_events():
    """Ball events of the v2 clips in player.glb (the Deck plays them until the hs_* / move / shot
    packs land), from the same clip factories that baked them."""
    out = {}
    for name, length, loop in CLIP_TABLE:
        ev = ball_events(FACTORIES[name](), length, loop)
        if ev:
            out[name] = ev
    return out


def anims_meta(specs, report):
    """anims.json (ANIM §10.8)."""
    by = {sp.name: sp for sp in specs}
    clips = {}
    for sp in specs:
        c = make_clip(sp)
        st = report[sp.name]
        e = dict(pack=sp.pack, len=round(sp.length, 3), loop=sp.loop, mask=sp.mask, cat=sp.cat)
        m = dict(sp.meta)
        m.update({k: v for k, v in c.meta.items() if k != "exit" and v is not None})
        e.update(m)
        if c.root is not None and c.root is not STATIC_ROOT:
            e["rm"] = c.root.rm(sp.length)
            if c.root.src:
                e["rmSrc"] = {"scenario": c.root.src, "mirror": sp.mirror_of is not None}
                prof = RM_DATA.get(c.root.src, {}).get("profile")
                if prof:
                    e["rmSrc"]["profile"] = prof
        ep = _exit_phase(c.meta, sp.length, c.root, by) if c.root is not None else None
        if ep:
            e["exitPhase"], e["exitGait"] = ep
        if "contacts" in st:
            e["contacts"] = st["contacts"]
        if sp.mirror_of is not None:
            e["mirrorOf"] = sp.mirror_of.name
        be = ball_events(c, sp.length, sp.loop)
        if be:
            e["ball"] = be
            e.setdefault("hand", be["hand"])
        clips[sp.name] = e
    qa_ = {sp.name: {"skate": round(report[sp.name]["skate"], 4), "gap": round(report[sp.name]["gap"], 4),
                     "floorErr": round(report[sp.name]["floor_err"], 4), "soleMin": round(report[sp.name]["sole"], 4),
                     "over": round(report[sp.name]["over"], 4), "pelMax": round(report[sp.name]["pel"], 4),
                     "mirror": round(report[sp.name]["mirror"], 4)} for sp in specs}
    packs = {}
    for sp in specs:
        packs.setdefault(sp.pack, f"anims_{sp.pack}.glb")
    return {
        "version": 3, "fps": FPS, "packs": packs, "bones": list(player_rig.BONE_NAMES), "upper": UPPER_W,
        "rmFormat": "[t s, dx m (+x = body left), dz m (+z = forward), dyaw rad (+ = turn left)], clip space, "
                    "cumulative from the clip start, sampled at 20 Hz; body yaw during the clip = facing at start + dyaw",
        "contactsFormat": "[t0, t1] s per foot; for loops t1 > len means the contact wraps through the seam",
        "syncFormat": "lfd/rfd = left/right foot-down times (phase 0 / 0.5); syncKind 'anchor' = two push anchors half a loop apart",
        "ballFormat": "ball: held {l, r} grip windows [t0, t1] s (loops may wrap), floor = bounce times (ball centre at "
                      "BALL_R), top = in-hand peaks, out / in = ball leaves / enters the hands, yHand = ball height (m, up) "
                      "at the first grip frame, period = bounce period (dribble loops), hand {start, end}; clips without "
                      "the ball have no ball entry; legacyBall = the same for the v2 clips in player.glb",
        "legacyBall": legacy_ball_events() if LEGACY else {},
        "legacy": {"file": "player.glb", "clips": [c[0] for c in CLIP_TABLE] if LEGACY else []},
        "aliases": V2_ALIASES,
        "rmScenarios": RM_SCENARIOS, "dt": RM_DATA[next(iter(RM_DATA))]["dt"] if RM_DATA else None,
        "clips": clips, "qa": qa_,
    }


# =============================================================================================
# Export + GLB animation thinning
# =============================================================================================
def export_glb(arm, path=OUT_GLB, animations=True):
    player_rig.rest_pose(arm)
    arm.animation_data.action = None
    bpy.context.scene.render.fps = FPS
    if animations:
        player_rig.export_player_glb(path, animations=True, export_animation_mode="ACTIONS", export_force_sampling=True,
                                     export_yup=True, export_apply=True, export_skins=True, export_morph=False)
    else:
        player_rig.export_player_glb(path, animations=False, export_yup=True, export_apply=True, export_skins=True,
                                     export_morph=False)


def _read_glb(path):
    with open(path, "rb") as fh:
        data = fh.read()
    off, chunks = 12, []
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        chunks.append((ctype, data[off + 8: off + 8 + clen]))
        off += 8 + clen
    return json.loads(chunks[0][1].decode("utf-8")), chunks[1][1]


def _write_glb(path, J, BIN):
    js = json.dumps(J, separators=(",", ":")).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    BIN += b"\0" * ((4 - len(BIN) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(BIN)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, total))
        fh.write(struct.pack("<II", len(js), 0x4E4F534A))
        fh.write(js)
        fh.write(struct.pack("<II", len(BIN), 0x004E4942))
        fh.write(BIN)


def _dp_keep(t, v, rot, tol, max_span_dot=0.80):
    n = len(t)
    if n <= 2:
        return list(range(n))
    if rot:
        dev = np.abs(np.sum(v * v[0], axis=1)).min()
        if dev > math.cos(tol / 2):
            return [0, n - 1]
    else:
        if np.abs(v - v[0]).max() <= tol:
            return [0, n - 1]
    keep = {0, n - 1}
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        idx = np.arange(a + 1, b)
        u = ((t[idx] - t[a]) / (t[b] - t[a]))[:, None]
        if rot:
            q = v[a] * (1 - u) + v[b] * u
            q /= np.linalg.norm(q, axis=1, keepdims=True)
            d = np.clip(np.abs(np.sum(q * v[idx], axis=1)), -1.0, 1.0)
            err = 2 * np.arccos(d)
            span_bad = abs(float(np.dot(v[a], v[b]))) < max_span_dot
        else:
            err = np.linalg.norm(v[a] * (1 - u) + v[b] * u - v[idx], axis=1)
            span_bad = False
        k = int(np.argmax(err))
        if err[k] > tol or span_bad:
            m = int(idx[k]) if err[k] > tol else (a + b) // 2
            keep.add(m)
            stack += [(a, m), (m, b)]
    return sorted(keep)


ROT_TOL = {"pelvis": 0.08, "spine_01": 0.08, "spine_02": 0.08, "spine_03": 0.08, "thigh": 0.08, "calf": 0.1,
           "foot": 0.12, "clavicle": 0.1, "upperarm": 0.1, "lowerarm": 0.12, "neck": 0.12, "head": 0.15,
           "hand": 0.2, "toe": 0.3, "fingers": 0.35, "thumb": 0.35, "root": 0.05, "ball": 0.05}


def optimize_glb(path, out=None, strip_mesh=False, masks=None):
    """Error-bounded keyframe reduction of every sampled animation channel; rebuilds the buffer.
    strip_mesh: drop meshes/skins/materials/images and mesh nodes (armature-only animation pack).
    masks: {animation name: set of node names} -- channels on other nodes are removed (upper mask)."""
    J, BIN = _read_glb(path)
    masks = masks or {}
    acc, bvs = J["accessors"], J["bufferViews"]

    def read(i):
        a = acc[i]
        bv = bvs[a["bufferView"]]
        nc = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
        assert a["componentType"] == 5126
        start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.frombuffer(BIN, dtype="<f4", count=a["count"] * nc, offset=start).reshape(a["count"], nc).astype(np.float64)

    anim_acc = set()
    for an in J.get("animations", []):
        for s in an["samplers"]:
            anim_acc.add(s["input"])
            anim_acc.add(s["output"])
    nodes = J["nodes"]
    new_channels = {}   # anim index -> list of (node, path, times, values)
    before = after = dropped = 0
    stripped = 0
    for ai, an in enumerate(J.get("animations", [])):
        lst = new_channels.setdefault(ai, [])
        allow = masks.get(an.get("name"))
        for ch in an["channels"]:
            s = an["samplers"][ch["sampler"]]
            path_ = ch["target"]["path"]
            nd = nodes[ch["target"]["node"]]
            nm = nd.get("name", "")
            if allow is not None and nm not in allow:
                stripped += 1
                continue
            t = read(s["input"])[:, 0]
            v = read(s["output"])
            before += len(t)
            if path_ in ("scale", "translation") and nm not in ("pelvis", "ball"):
                rest = np.array(nd.get("scale" if path_ == "scale" else "translation",
                                       [1.0, 1.0, 1.0] if path_ == "scale" else [0.0, 0.0, 0.0]))
                if np.abs(v - rest).max() < 2e-5:
                    dropped += 1          # identical to the bind pose in every frame: no track needed
                    continue
            rot = path_ == "rotation"
            if rot:
                v /= np.linalg.norm(v, axis=1, keepdims=True)
                for i in range(1, len(v)):
                    if np.dot(v[i], v[i - 1]) < 0:
                        v[i] = -v[i]
                base = nm.rsplit("_", 1)[0] if nm.endswith(("_l", "_r")) else nm
                tol = ROT_TOL.get(base, 0.1) * D2R
            elif path_ == "translation":
                tol = 0.0006 if nm != "ball" else 0.0008
            else:
                tol = 1e-4
            keep = _dp_keep(t, v, rot, tol)
            after += len(keep)
            lst.append((ch["target"]["node"], path_, t[keep].astype("<f4"), v[keep]))
    if strip_mesh:
        for k in ("meshes", "skins", "materials", "textures", "images", "samplers", "extensionsUsed", "extensionsRequired"):
            J.pop(k, None)
        old_nodes = J["nodes"]
        keep_n = [i for i, nd in enumerate(old_nodes) if "mesh" not in nd]
        nmap = {o: n for n, o in enumerate(keep_n)}
        J["nodes"] = []
        for o in keep_n:
            nd = dict(old_nodes[o])
            nd.pop("skin", None)
            if "children" in nd:
                nd["children"] = [nmap[c] for c in nd["children"] if c in nmap]
                if not nd["children"]:
                    nd.pop("children")
            J["nodes"].append(nd)
        for sc_ in J.get("scenes", []):
            sc_["nodes"] = [nmap[c] for c in sc_.get("nodes", []) if c in nmap]
        for ai in new_channels:
            new_channels[ai] = [(nmap[nd_], p_, t_, v_) for nd_, p_, t_, v_ in new_channels[ai]]
    # accessors kept (non-animation) -> new indices
    keep_acc = [] if strip_mesh else [i for i in range(len(acc)) if i not in anim_acc]
    amap = {old: new for new, old in enumerate(keep_acc)}
    used_bv = set(acc[i]["bufferView"] for i in keep_acc if "bufferView" in acc[i])
    for im in J.get("images", []):
        if "bufferView" in im and not strip_mesh:
            used_bv.add(im["bufferView"])
    keep_bv = sorted(used_bv)
    bmap = {}
    buf = bytearray()
    new_bvs = []
    for old in keep_bv:
        bv = dict(bvs[old])
        seg = BIN[bv.get("byteOffset", 0): bv.get("byteOffset", 0) + bv["byteLength"]]
        buf += b"\0" * ((4 - len(buf) % 4) % 4)
        bv["byteOffset"] = len(buf)
        bv["buffer"] = 0
        buf += seg
        bmap[old] = len(new_bvs)
        new_bvs.append(bv)
    new_acc = []
    for old in keep_acc:
        a = dict(acc[old])
        if "bufferView" in a:
            a["bufferView"] = bmap[a["bufferView"]]
        new_acc.append(a)
    for im in J.get("images", []):
        if "bufferView" in im:
            im["bufferView"] = bmap[im["bufferView"]]
    for m in J.get("meshes", []):
        for pr in m["primitives"]:
            pr["attributes"] = {k: amap[v] for k, v in pr["attributes"].items()}
            if "indices" in pr:
                pr["indices"] = amap[pr["indices"]]
            if "targets" in pr:
                pr["targets"] = [{k: amap[v] for k, v in tg.items()} for tg in pr["targets"]]
    for sk in J.get("skins", []):
        if "inverseBindMatrices" in sk:
            sk["inverseBindMatrices"] = amap[sk["inverseBindMatrices"]]
    # all animation data in one buffer view; identical key-time arrays shared; rotations stored as
    # normalized int16 (glTF 2.0 core allows SHORT/normalized rotation outputs)
    buf += b"\0" * ((4 - len(buf) % 4) % 4)
    view_start = len(buf)
    anim_bv = len(new_bvs)
    blob = bytearray()
    time_cache = {}

    def add(raw, comp, count, typ, normalized=False, mm=None):
        blob.extend(b"\0" * ((4 - len(blob) % 4) % 4))
        a = {"bufferView": anim_bv, "byteOffset": len(blob), "componentType": comp, "count": count, "type": typ}
        if normalized:
            a["normalized"] = True
        if mm is not None:
            a["min"], a["max"] = mm
        blob.extend(raw)
        new_acc.append(a)
        return len(new_acc) - 1

    for ai, an in enumerate(J.get("animations", [])):
        chans, smps = [], []
        for node, path_, t, v in new_channels[ai]:
            key = t.tobytes()
            if key not in time_cache:
                time_cache[key] = add(key, 5126, len(t), "SCALAR", mm=([float(t.min())], [float(t.max())]))
            ti = time_cache[key]
            if path_ == "rotation":
                q = np.clip(np.round(v * 32767.0), -32767, 32767).astype("<i2")
                oi = add(q.tobytes(), 5122, len(v), "VEC4", normalized=True)
            else:
                oi = add(v.astype("<f4").tobytes(), 5126, len(v), {3: "VEC3", 4: "VEC4"}[v.shape[1]])
            smps.append({"input": ti, "output": oi})     # interpolation defaults to LINEAR (glTF 2.0 §5.25)
            chans.append({"sampler": len(smps) - 1, "target": {"node": node, "path": path_}})
        an["channels"], an["samplers"] = chans, smps
    buf += blob
    new_bvs.append({"buffer": 0, "byteOffset": view_start, "byteLength": len(blob)})
    J["accessors"] = new_acc
    J["bufferViews"] = new_bvs
    J["buffers"] = [{"byteLength": len(buf)}]
    dst = out or path
    _write_glb(dst, J, bytes(buf))
    print(f"anims: {os.path.basename(dst)} keys {before} -> {after} ({dropped} bind-pose channels dropped, "
          f"{stripped} masked); anim data {len(blob) / 1e3:.0f} kB; file {os.path.getsize(dst) / 1e6:.3f} MB")


# =============================================================================================
# Verification
# =============================================================================================
NODE_CHECK = r"""
const fs = require('fs');
const [path, specJson] = process.argv.slice(2);
const spec = JSON.parse(specJson);
const buf = fs.readFileSync(path);
if (buf.readUInt32LE(0) !== 0x46546C67) throw new Error('not a GLB');
const jlen = buf.readUInt32LE(12);
const J = JSON.parse(buf.slice(20, 20 + jlen).toString('utf8'));
const binOff = 20 + jlen + 8;
const bin = buf.slice(binOff);
const read = (i) => {
  const a = J.accessors[i], bv = J.bufferViews[a.bufferView];
  const n = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type];
  const o = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const out = new Float32Array(a.count * n);
  if (a.componentType === 5126) for (let k = 0; k < a.count * n; k++) out[k] = bin.readFloatLE(o + 4 * k);
  else if (a.componentType === 5122 && a.normalized) for (let k = 0; k < a.count * n; k++) out[k] = Math.max(bin.readInt16LE(o + 2 * k) / 32767, -1);
  else throw new Error('unexpected accessor type ' + a.componentType);
  return { n, a: out, count: a.count };
};
const bones = new Set(spec.bones);
const names = J.animations.map((a) => a.name);
let ok = true;
const fail = (m) => { ok = false; console.log('FAIL ' + m); };
if (J.animations.length !== spec.clips.length) fail(`animation count ${J.animations.length} != ${spec.clips.length}`);
// node parents + local matrices
const parent = {};
J.nodes.forEach((nd, i) => (nd.children || []).forEach((c) => (parent[c] = i)));
const mat = (nd) => {
  const t = nd.translation || [0, 0, 0], r = nd.rotation || [0, 0, 0, 1], s = nd.scale || [1, 1, 1];
  const [x, y, z, w] = r;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], (2 * (x * y + z * w)) * s[0], (2 * (x * z - y * w)) * s[0], 0,
    (2 * (x * y - z * w)) * s[1], (1 - 2 * (x * x + z * z)) * s[1], (2 * (y * z + x * w)) * s[1], 0,
    (2 * (x * z + y * w)) * s[2], (2 * (y * z - x * w)) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1];
};
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const worldOf = (i) => { let m = mat(J.nodes[i]); let p = parent[i]; while (p !== undefined) { m = mul(mat(J.nodes[p]), m); p = parent[p]; } return m; };
const ballNode = J.nodes.findIndex((n) => n.name === 'ball');
if (ballNode < 0) fail('no ball node');
const PW = parent[ballNode] !== undefined ? worldOf(parent[ballNode]) : mat({});
const xf = (m, v) => [m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]];
for (const c of spec.clips) {
  const an = J.animations.find((a) => a.name === c.name);
  if (!an) { fail('missing clip ' + c.name); continue; }
  let dur = 0; const targets = new Set(); let ballTr = null;
  for (const ch of an.channels) {
    const nd = J.nodes[ch.target.node];
    if (!bones.has(nd.name)) fail(`${c.name}: channel targets unexpected node ${nd.name}`);
    targets.add(nd.name + '.' + ch.target.path);
    const s = an.samplers[ch.sampler];
    const ti = read(s.input);
    dur = Math.max(dur, ti.a[ti.count - 1]);
    if (nd.name === 'ball' && ch.target.path === 'translation') ballTr = { t: ti.a, v: read(s.output).a };
  }
  if (Math.abs(dur - c.length) > 1e-4) fail(`${c.name}: duration ${dur} != ${c.length}`);
  for (const b of spec.bones) if (!targets.has(b + '.rotation')) fail(`${c.name}: no rotation channel for ${b}`);
  for (const b of ['pelvis', 'ball']) if (!targets.has(b + '.translation')) fail(`${c.name}: no translation channel for ${b}`);
  let ymin = 1e9, info = '';
  if (ballTr) {
    const at = (tt) => { const T = ballTr.t; let i = 0; while (i < T.length - 2 && T[i + 1] < tt) i++; const u = Math.min(1, Math.max(0, (tt - T[i]) / ((T[i + 1] - T[i]) || 1))); const p = [0, 1, 2].map((k) => ballTr.v[3 * i + k] * (1 - u) + ballTr.v[3 * (i + 1) + k] * u); return xf(PW, p); };
    for (let i = 0; i < ballTr.t.length; i++) ymin = Math.min(ymin, xf(PW, [ballTr.v[3 * i], ballTr.v[3 * i + 1], ballTr.v[3 * i + 2]])[1]);
    if (ymin < 0.12 - 1e-4) fail(`${c.name}: ball centre y ${ymin.toFixed(4)} < 0.12`);
    for (const tf of c.floor) { const y = at(tf)[1]; if (Math.abs(y - 0.12) > 2e-3) fail(`${c.name}: ball y at floor time ${tf} = ${y.toFixed(4)}`); info += ` floor@${tf}=${y.toFixed(3)}`; }
    for (const tt of c.top) { const y = at(tt)[1]; if (y < 0.6) fail(`${c.name}: ball not in hand at ${tt} (y ${y.toFixed(3)})`); info += ` top@${tt}=${y.toFixed(3)}`; }
  }
  console.log(`NODE ${c.name.padEnd(13)} dur ${dur.toFixed(3)}s channels ${an.channels.length} ball_ymin ${ymin.toFixed(3)}${info}`);
}
console.log(ok ? 'NODE CHECK OK (' + names.length + ' animations)' : 'NODE CHECK FAILED');
process.exit(ok ? 0 : 1);
"""

REIMPORT = r"""
import bpy, sys
path = sys.argv[sys.argv.index("--") + 1]
for o in list(bpy.data.objects): bpy.data.objects.remove(o)
for a in list(bpy.data.actions): bpy.data.actions.remove(a)
bpy.ops.import_scene.gltf(filepath=path)
fps = bpy.context.scene.render.fps / bpy.context.scene.render.fps_base
arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
print("REIMPORT armatures", [(a.name, len(a.data.bones)) for a in arms])
for a in sorted(bpy.data.actions, key=lambda a: a.name):
    fr = a.frame_range
    print(f"REIMPORT action {a.name:24s} duration {(fr[1] - fr[0]) / fps:.3f}s")
print("REIMPORT n_actions", len(bpy.data.actions))
"""


def find_node():
    for cand in ("node", os.path.expanduser("~/.local/bin/node"), "/usr/local/bin/node", "/opt/homebrew/bin/node"):
        try:
            subprocess.run([cand, "--version"], capture_output=True, check=True)
            return cand
        except (OSError, subprocess.CalledProcessError):
            continue
    return None


def verify(path, report):
    os.makedirs(TMP, exist_ok=True)
    spec = dict(bones=player_rig.BONE_NAMES, clips=[])
    for name, length, loop in CLIP_TABLE:
        c = FACTORIES[name]()
        spec["clips"].append(dict(name=name, length=length, floor=list(c.floor), top=list(c.top)))
    js = os.path.join(TMP, "check_glb.js")
    with open(js, "w") as fh:
        fh.write(NODE_CHECK)
    node = find_node()
    if node:
        r = subprocess.run([node, js, path, json.dumps(spec)], capture_output=True, text=True)
        print(r.stdout.strip())
        if r.returncode != 0:
            print(r.stderr.strip())
    else:
        print("NODE not found - skipped GLB JSON check")
    py = os.path.join(TMP, "reimport.py")
    with open(py, "w") as fh:
        fh.write(REIMPORT)
    r = subprocess.run([bpy.app.binary_path, "-b", "--factory-startup", "--python", py, "--", path],
                       capture_output=True, text=True, timeout=900)
    for line in r.stdout.splitlines():
        if line.startswith("REIMPORT"):
            print(line)


# =============================================================================================
# Preview renders
# =============================================================================================
def _ball_sphere():
    ob = bpy.data.objects.get("PreviewBall")
    if ob is None:
        me = bpy.data.meshes.new("PreviewBall")
        import bmesh
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=BALL_R)
        bm.to_mesh(me)
        bm.free()
        for p in me.polygons:
            p.use_smooth = True
        ob = bpy.data.objects.new("PreviewBall", me)
        bpy.context.scene.collection.objects.link(ob)
        m = bpy.data.materials.new("PreviewBallMat")
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (0.85, 0.32, 0.06, 1)
        b.inputs["Roughness"].default_value = 0.6
        me.materials.append(m)
    return ob


CAMS = {
    "f34": ((3.0, -5.2, 1.55), (0.0, 0.0, 1.10), 50.0),
    "r34": ((-3.4, -5.0, 1.55), (0.0, 0.0, 1.15), 50.0),
    "side": ((6.4, -0.3, 1.25), (0.0, -0.1, 1.05), 50.0),
    "rside": ((-6.4, -0.4, 1.35), (0.0, -0.1, 1.15), 50.0),
    "front": ((0.3, -6.4, 1.30), (0.0, 0.0, 1.10), 50.0),
    "high": ((-3.4, -5.4, 2.2), (0.0, 0.0, 1.35), 46.0),
    "close": ((-1.6, -2.4, 2.0), (-0.05, 0.1, 1.85), 50.0),
}


def _clip_for_render(arm, name):
    if name in V3_DATA:
        sp = next(s for s in expand_specs() if s.name == name)
        if name not in bpy.data.actions:
            make_action(arm, name, V3_DATA[name])
        return make_clip(sp), True
    return FACTORIES[name](), False


def render_sheet(arm, path, items, res=(380, 560), cols=None):
    os.makedirs(TMP, exist_ok=True)
    sc = bpy.context.scene
    ball = _ball_sphere()
    player_rig._show_only(player_rig.BASE_VISIBLE + ["Hair_2"])
    tiles = []
    clips = {}
    mw0 = arm.matrix_world.copy()
    for k, (clip, t, cam) in enumerate(items):
        if clip not in clips:
            clips[clip] = _clip_for_render(arm, clip)
        cobj, v3 = clips[clip]
        act = bpy.data.actions[clip]
        arm.animation_data.action = act
        if len(act.slots):
            arm.animation_data.action_slot = act.slots[0]
        # v3 clips are in place: show them where the root motion puts the body (camera follows d)
        d, psi = (cobj.root.fn(t) if (v3 and cobj.root is not None) else (Vector((0.0, 0.0, 0.0)), 0.0))
        arm.matrix_world = Matrix.Translation(d) @ rz(psi).to_matrix().to_4x4() @ mw0
        sc.frame_set(int(round(t * FPS)))
        bpy.context.view_layer.update()
        bh = arm.matrix_world @ arm.pose.bones["ball"].head
        # show the ball while it is in the hands or bouncing under the player's control
        if v3:
            ball.hide_render = cobj.fn(t)["ball"] is None
        else:
            ball.hide_render = clip in NO_BALL or (cobj.hold is not None and not cobj.hold(t)
                                                   and (not cobj.floor or t > max(cobj.floor) + 0.25))
        ball.location = bh
        mirrored = cam.endswith("m") and cam[:-1] in CAMS
        loc, tgt, lens = CAMS[cam[:-1] if mirrored else cam]
        if mirrored:
            loc, tgt = (-loc[0], loc[1], loc[2]), (-tgt[0], tgt[1], tgt[2])
        loc = tuple(a + b for a, b in zip(loc, d))
        tgt = tuple(a + b for a, b in zip(tgt, d))
        p = os.path.join(TMP, f"tile_{k}.png")
        player_rig.render_view(p, loc, tgt, lens, res)
        im = bpy.data.images.load(p)
        px = np.array(im.pixels[:], np.float32).reshape(im.size[1], im.size[0], 4)
        bpy.data.images.remove(im)
        tiles.append(px)
    cols = cols or len(tiles)
    rows = []
    for r in range(0, len(tiles), cols):
        row = tiles[r:r + cols]
        while len(row) < cols:
            row.append(np.ones_like(tiles[0]) * np.array([0.2, 0.22, 0.26, 1.0], np.float32))
        rows.append(np.concatenate(row, 1))
    comp = np.concatenate(rows[::-1], 0)
    out = bpy.data.images.new("sheet", comp.shape[1], comp.shape[0])
    out.pixels.foreach_set(comp.ravel())
    out.filepath_raw = path
    out.file_format = "PNG"
    out.save()
    bpy.data.images.remove(out)
    arm.animation_data.action = None
    arm.matrix_world = mw0
    player_rig.rest_pose(arm)
    print("rendered", path)


NO_BALL = {"idle", "run", "sprint", "defense", "defense_move", "steal", "block", "stumble", "celebrate"}

SHEETS = {
    "anim_jumpshot.png": [("jumpshot", 0.0, "r34"), ("jumpshot", 0.15, "r34"), ("jumpshot", 0.35, "r34"),
                          ("jumpshot", 0.50, "r34"), ("jumpshot", 0.50, "rside"), ("jumpshot", 0.55, "rside"),
                          ("jumpshot", 0.58, "rside"), ("jumpshot", 1.05, "r34")],
    "anim_jumpshot_close.png": [("jumpshot", 0.50, "close"), ("jumpshot", 0.55, "close"), ("jumpshot", 0.58, "close"),
                                ("freethrow", 0.90, "close")],
    "anim_dunk.png": [("dunk", 0.0, "f34"), ("dunk", 0.13, "f34"), ("dunk", 0.38, "f34"), ("dunk", 0.52, "side"),
                      ("dunk", 0.60, "side"), ("dunk", 0.75, "f34"), ("dunk", 0.98, "f34"), ("alleyoop", 0.35, "f34")],
    "anim_run.png": [("run", i * 0.09, "side") for i in range(8)],
    "anim_sprint.png": [("sprint", i * 0.075, "side") for i in range(8)],
    "anim_dribble.png": [("idle_ball", 0.0, "r34"), ("idle_ball", 0.125, "r34"), ("idle_ball", 0.25, "r34"),
                         ("idle_ball", 0.375, "r34"), ("run_ball", 0.0, "rside"), ("run_ball", 0.18, "rside"),
                         ("sprint_ball", 0.0, "rside"), ("sprint_ball", 0.15, "rside")],
    "anim_defense.png": [("defense", 0.0, "f34"), ("defense", 0.62, "f34"), ("defense", 0.3, "side"),
                         ("defense_move", 0.0, "front"), ("defense_move", 0.13, "front"), ("defense_move", 0.38, "front"),
                         ("idle", 0.0, "f34"), ("idle", 1.0, "side")],
    "anim_moves.png": [("layup", 0.22, "r34"), ("layup", 0.45, "r34"), ("layup", 0.55, "rside"), ("eurostep", 0.22, "front"),
                       ("eurostep", 0.45, "front"), ("crossover", 0.09, "front"), ("crossover", 0.17, "front"),
                       ("spin", 0.25, "f34"), ("stepback", 0.18, "rside"), ("stepback", 0.35, "r34")],
    "anim_misc.png": [("pass", 0.10, "f34"), ("pass", 0.25, "f34"), ("steal", 0.18, "f34"), ("block", 0.40, "f34"),
                      ("block", 0.48, "side"), ("rebound", 0.45, "f34"), ("rebound", 0.72, "f34"), ("stumble", 0.12, "front"),
                      ("stumble", 0.30, "front"), ("stumble", 0.30, "rside")],
    "anim_celebrate_ft.png": [("celebrate", 0.30, "front"), ("celebrate", 0.66, "f34"), ("celebrate", 1.10, "f34"),
                              ("celebrate", 1.40, "front"), ("freethrow", 0.30, "r34"), ("freethrow", 0.72, "r34"),
                              ("freethrow", 0.90, "rside"), ("freethrow", 1.05, "rside")],
}


# v3 contact sheets (T5): one per group, mirrored pairs side by side (mirrored camera = 'm' suffix)
V3_SHEETS = {
    "anim_v3_gaits.png": [("walk_f", 0.0, "side"), ("walk_f", 0.33, "side"), ("walk_b", 0.30, "side"), ("walk_r", 0.27, "front"),
                          ("walk_l", 0.27, "frontm"), ("jog_f", 0.0, "side"), ("jog_f", 0.21, "side"), ("jog_b", 0.20, "side"),
                          ("jog_fr", 0.21, "f34"), ("jog_fl", 0.21, "f34m"), ("jog_r", 0.20, "front"), ("jog_l", 0.20, "frontm"),
                          ("jog_br", 0.20, "f34"), ("jog_bl", 0.20, "f34m"), ("run_f", 0.0, "side"), ("run_f", 0.18, "side"),
                          ("sprint_f", 0.0, "side"), ("sprint_f", 0.15, "side")],
    "anim_v3_stance.png": [("df_stance", 0.0, "f34"), ("df_press", 0.0, "f34"), ("df_press", 0.25, "side"),
                           ("df_slide_r", 0.0, "front"), ("df_slide_r", 0.12, "front"), ("df_slide_l", 0.12, "frontm"),
                           ("df_drop_r", 0.0, "f34"), ("df_drop_r", 0.14, "f34"), ("df_drop_l", 0.14, "f34m"),
                           ("df_back", 0.0, "side"), ("df_back", 0.15, "f34"), ("df_hipturn_r", 0.06, "f34"),
                           ("df_hipturn_r", 0.14, "f34"), ("df_hipturn_r", 0.24, "f34"), ("df_hipturn_l", 0.14, "f34m")],
    "anim_v3_starts.png": [("start_f", 0.08, "side"), ("start_f", 0.20, "side"), ("start_f", 0.36, "side"),
                           ("start_r90", 0.10, "f34"), ("start_r90", 0.25, "f34"), ("start_r90", 0.42, "f34"), ("start_l90", 0.25, "f34m"),
                           ("start_r180", 0.12, "f34"), ("start_r180", 0.28, "f34"), ("start_r180", 0.50, "f34"), ("start_l180", 0.28, "f34m"),
                           ("stop_jog_rf", 0.10, "side"), ("stop_jog_rf", 0.30, "side"), ("stop_jog_lf", 0.10, "rside"),
                           ("stop_sprint_rf", 0.16, "side"), ("stop_sprint_rf", 0.30, "side"), ("stop_sprint_rf", 0.50, "side"),
                           ("stop_sprint_lf", 0.30, "rside")],
    "anim_v3_cuts.png": [("plant_45_r", 0.06, "f34"), ("plant_45_r", 0.15, "f34"), ("plant_45_l", 0.15, "f34m"),
                         ("plant_90_r", 0.10, "f34"), ("plant_90_r", 0.20, "f34"), ("plant_90_l", 0.20, "f34m"),
                         ("plant_135_r", 0.06, "f34"), ("plant_135_r", 0.16, "f34"), ("plant_135_r", 0.27, "f34"), ("plant_135_l", 0.16, "f34m"),
                         ("plant_180_r", 0.12, "f34"), ("plant_180_r", 0.22, "f34"), ("plant_180_r", 0.32, "f34"), ("plant_180_l", 0.22, "f34m"),
                         ("turn_90_r", 0.15, "f34"), ("turn_90_r", 0.30, "f34"), ("turn_90_l", 0.30, "f34m"),
                         ("turn_180_r", 0.20, "f34"), ("turn_180_r", 0.40, "f34"), ("turn_180_l", 0.40, "f34m")],
    "anim_v3_misc.png": [("idle_b", 0.5, "f34"), ("idle_b", 1.7, "f34"), ("idle_b", 2.5, "f34"), ("idle_tired", 0.0, "side"),
                         ("idle_tired", 1.2, "f34"), ("air", 0.0, "side"), ("air", 0.30, "side"), ("air", 0.55, "side"),
                         ("land_soft", 0.10, "f34"), ("land_hard", 0.13, "f34"), ("land_1f_r", 0.05, "f34"), ("land_1f_l", 0.05, "f34m")],
}


V3_SHEETS.update({
    "anim_v3_handle.png": [("hs_stand_r", 0.0, "r34"), ("hs_stand_r", 0.24, "r34"), ("hs_stand_l", 0.0, "r34m"), ("hs_live_r", 0.0, "f34"),
                           ("hs_live_r", 0.14, "f34"), ("hs_live_l", 0.14, "f34m"), ("hs_walk_r", 0.0, "rside"), ("hs_jog_r", 0.18, "rside"),
                           ("hs_run_r", 0.0, "rside"), ("hs_sprint_r", 0.15, "rside"), ("hs_armbar_r", 0.0, "f34"), ("hs_armbar_l", 0.0, "f34m"),
                           ("hs_pickup_r", 0.15, "f34"), ("hs_pickup_r", 0.30, "f34"), ("hs_switch_r", 0.14, "front"), ("hs_protect_r", 0.20, "f34"),
                           ("hs_triple", 0.0, "f34"), ("hs_triple", 0.6, "side")],
    "anim_v3_moves.png": [("mv_hesi_r", 0.10, "f34"), ("mv_hesi_r", 0.30, "f34"), ("mv_inout_r", 0.10, "front"), ("mv_inout_r", 0.30, "front"),
                          ("mv_cross_r", 0.15, "front"), ("mv_cross_r", 0.35, "front"), ("mv_cross_l", 0.35, "frontm"), ("mv_btl_r", 0.19, "front"),
                          ("mv_btl_r", 0.35, "f34"), ("mv_btb_r", 0.15, "r34"), ("mv_btb_r", 0.35, "f34"), ("mv_spin_r", 0.20, "f34"),
                          ("mv_spin_r", 0.40, "f34"), ("mv_spin_r", 0.62, "f34"), ("mv_halfspin_r", 0.22, "f34"), ("mv_stepback_r", 0.15, "rside"),
                          ("mv_stepback_r", 0.25, "rside"), ("mv_stepback_r", 0.45, "rside"), ("mv_snatchback_r", 0.25, "rside"),
                          ("mv_rock_r", 0.15, "front"), ("mv_rock_x_r", 0.17, "front"), ("mv_jab_r", 0.18, "f34"), ("mv_rip_r", 0.09, "f34"),
                          ("mv_rip_r", 0.35, "f34")],
    "anim_v3_break.png": [("bk_cross_r", 0.14, "front"), ("bk_cross_r", 0.30, "front"), ("bk_btl_r", 0.17, "front"), ("bk_btb_r", 0.14, "r34"),
                          ("bk_hesi_r", 0.25, "f34"), ("bk_spin_r", 0.20, "f34"), ("bk_spin_r", 0.40, "f34"), ("bk_spin_l", 0.40, "f34m")],
    "anim_v3_shots.png": [("sh_set_a", 0.15, "r34"), ("sh_set_a", 0.50, "rside"), ("sh_set_a", 0.56, "rside"), ("sh_set_a", 0.95, "r34"),
                          ("sh_set_b", 0.46, "rside"), ("sh_set_c", 0.52, "rside"), ("sh_quick", 0.32, "rside"), ("sh_pullup_fr", 0.10, "rside"),
                          ("sh_pullup_fl", 0.10, "side"), ("sh_pullup_fr", 0.54, "rside"), ("sh_fade", 0.58, "rside"), ("sh_hop", 0.20, "rside"),
                          ("sh_pump", 0.22, "rside"), ("sh_hook_r", 0.30, "f34"), ("sh_hook_r", 0.46, "f34"), ("sh_hook_l", 0.46, "f34m"),
                          ("sh_postfade", 0.10, "f34"), ("sh_postfade", 0.55, "rside"), ("ft_routine", 0.35, "r34"), ("ft_routine", 1.40, "rside"),
                          ("sh_ft", 0.18, "rside"), ("sh_ft", 0.54, "rside"), ("sh_ft", 0.60, "rside"), ("sh_ft", 1.20, "rside")],
})

# Wave 2 summary contact sheet (one key pose per family, for review)
WAVE2_SHEET = os.path.join(ROOT, "screenshots", "v3", "clips-wave2.png")
WAVE2_ITEMS = [("hs_stand_r", 0.0, "r34"), ("hs_live_r", 0.14, "f34"), ("hs_sprint_r", 0.15, "rside"), ("hs_armbar_r", 0.0, "f34"),
               ("hs_protect_r", 0.20, "f34"), ("hs_triple", 0.0, "f34"),
               ("mv_cross_r", 0.15, "front"), ("mv_btl_r", 0.19, "front"), ("mv_btb_r", 0.15, "r34"), ("mv_spin_r", 0.40, "f34"),
               ("mv_hesi_r", 0.30, "f34"), ("mv_stepback_r", 0.25, "rside"),
               ("bk_cross_r", 0.30, "front"), ("mv_rock_x_r", 0.17, "front"), ("sh_set_a", 0.15, "r34"), ("sh_set_a", 0.56, "rside"),
               ("sh_pullup_fr", 0.10, "rside"), ("sh_fade", 0.58, "rside"),
               ("sh_hook_r", 0.46, "f34"), ("sh_postfade", 0.55, "rside"), ("sh_pump", 0.22, "rside"), ("ft_routine", 0.35, "r34"),
               ("sh_ft", 0.54, "rside"), ("sh_ft", 1.20, "rside")]


def render_previews(arm, only=None, legacy=False, v3=True):
    if legacy:
        for fn, items in SHEETS.items():
            if only and not any(o in fn for o in only):
                continue
            cols = 5 if len(items) in (10,) else 4
            render_sheet(arm, os.path.join(RENDER_DIR, fn), items, cols=cols)
    if v3:
        for fn, items in V3_SHEETS.items():
            if only and not any(o in fn for o in only):
                continue
            items = [it for it in items if it[0] in V3_DATA]
            if items:
                render_sheet(arm, os.path.join(RENDER_DIR, fn), items, res=(320, 470), cols=6)
        if not only or "wave2" in only:
            items = [it for it in WAVE2_ITEMS if it[0] in V3_DATA]
            if items:
                os.makedirs(os.path.dirname(WAVE2_SHEET), exist_ok=True)
                render_sheet(arm, WAVE2_SHEET, items, res=(320, 470), cols=6)


# =============================================================================================
def debug_clips(arm, spec):
    """HH_ANIM_DEBUG='jumpshot:0.5,0.55;stumble:0.3' -> per-limb diagnostics."""
    bpy.context.scene.render.fps = FPS
    solver = Solver(arm)
    for part in spec.split(";"):
        name, ts = part.split(":")
        clip = FACTORIES[name]() if name in FACTORIES else make_clip(next(s_ for s_ in expand_specs() if s_.name == name))
        for t in [float(x) for x in ts.split(",")]:
            P = clip.fn(t)
            Q, H, dg = solver.solve(P)
            Mw = solver.world(Q, H)
            print(f"DEBUG {name} t={t:.3f}")
            for k, d in dg["limb"].items():
                print("   ", k, {a: (round(b, 3) if isinstance(b, float) else b) for a, b in d.items()})
            for s_ in SX:
                pts = [round((Mw[bn] @ (solver.M0i[bn] @ p)).z, 4) for bn, p in solver.sole[s_]]
                print("    sole", s_, "heel/ball/toe z", pts)
                if P["ball"] is not None:
                    print("    palm gap", s_, round((solver.palm_centre(Mw, s_) - P["ball"]).length - BALL_R, 4))
            print("    head", tuple(round(c, 3) for c in H["head"]), "ball", None if P["ball"] is None else tuple(round(c, 3) for c in P["ball"]))


LEGACY = os.environ.get("HH_ANIM_LEGACY", "1") != "0"      # player.glb keeps the 23 v2 clips (CONTRACT v3 §2)
OUT_DIR = os.environ.get("HH_ANIM_OUT_DIR") or os.path.join(ROOT, "client", "models")


def main():
    """Env: HH_ANIM_ONLY=a,b (bake a subset into a scratch pack in TMP; outputs untouched),
    HH_ANIM_SKIP_LEGACY=1 (leave player.glb as it is), HH_ANIM_LEGACY=0 (player.glb without clips),
    HH_ANIM_NO_RENDER / HH_ANIM_NO_VERIFY, HH_ANIM_RENDER_ONLY=gaits,cuts, HH_ANIM_RENDER_LEGACY=1,
    HH_ANIM_RENDER_CUSTOM='out.png|clip:t:cam,...', HH_ANIM_DEBUG='clip:t,t;clip:t'."""
    t0 = time.time()
    arm = player_rig.build_player_rig()
    prep_scene(arm)
    if os.environ.get("HH_ANIM_DEBUG"):
        Solver(arm)
        run_rm_sim()
        debug_clips(arm, os.environ["HH_ANIM_DEBUG"])
        return
    only = [s_ for s_ in os.environ.get("HH_ANIM_ONLY", "").split(",") if s_]
    # 1) player.glb: mesh + skin (+ the v2 clips while HH_ANIM_LEGACY=1)
    if not only and not os.environ.get("HH_ANIM_SKIP_LEGACY"):
        if LEGACY:
            build_all(arm)
            export_glb(arm)
            optimize_glb(OUT_GLB)
            if not os.environ.get("HH_ANIM_NO_VERIFY"):
                verify(OUT_GLB, None)
        else:
            clear_actions(arm)
            export_glb(arm, animations=False)
        clear_actions(arm)
    # 2) v3 packs + anims.json
    solver = Solver(arm)
    run_rm_sim()
    specs = expand_specs(only or None)
    report = bake_v3(solver, specs)
    if only:
        export_v3_pack(arm, specs, os.path.join(TMP, "anims_only.glb"))
        with open(os.path.join(TMP, "anims_only.json"), "w") as fh:
            json.dump(anims_meta(specs, report), fh, separators=(",", ":"))
        print("anims v3: scratch pack ->", os.path.join(TMP, "anims_only.glb"))
    else:
        for pack in ("core", "ext"):
            sel = [sp for sp in specs if sp.pack == pack]
            if sel:
                export_v3_pack(arm, sel, os.path.join(OUT_DIR, f"anims_{pack}.glb"))
        meta = anims_meta(specs, report)
        jp = os.path.join(OUT_DIR, "anims.json")
        with open(jp, "w") as fh:
            json.dump(meta, fh, separators=(",", ":"))
        print(f"anims v3: {jp} ({os.path.getsize(jp) / 1e3:.0f} kB, {len(meta['clips'])} clips)")
    custom = os.environ.get("HH_ANIM_RENDER_CUSTOM")
    if custom:
        # "out.png|clip:t:cam,clip:t:cam,..." - ad-hoc review sheet
        path, spec = custom.split("|")
        items = [(c, float(t), cam) for c, t, cam in (x.split(":") for x in spec.split(","))]
        render_sheet(arm, path, items, res=(320, 470), cols=min(6, len(items)))
    elif not os.environ.get("HH_ANIM_NO_RENDER"):
        ronly = [s_ for s_ in os.environ.get("HH_ANIM_RENDER_ONLY", "").split(",") if s_]
        if os.environ.get("HH_ANIM_RENDER_LEGACY"):
            clear_actions(arm)
            build_all(arm)
        render_previews(arm, ronly or None, legacy=bool(os.environ.get("HH_ANIM_RENDER_LEGACY")))
    print(f"player_anims: done in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()

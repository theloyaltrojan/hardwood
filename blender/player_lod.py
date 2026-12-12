"""Low-detail player for weak devices (Chromebooks / the Lite preset).

Builds the same rig as player_rig.py, collapses every large mesh to ~30% of its triangles
(Decimate keeps vertex groups, so skinning survives), shrinks textures to <= 512 px, and exports
client/models/player_lod.glb WITHOUT animations. The client plays the clips from player.glb on it:
both files share identical bone names, and three.js binds animation tracks by node name.

Run:  Blender -b --factory-startup --python blender/player_lod.py
"""
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import player_rig as R  # noqa: E402

OUT = os.path.join(os.path.dirname(HERE), "client", "models", "player_lod.glb")
RATIO = 0.3          # keep ~30% of the triangles on big meshes
MIN_TRIS = 300       # meshes smaller than this (decals, eyes, bands) are left alone
# Thin shells hugging the skin can't be reduced independently of the body under them (the body
# pokes through), so they keep full detail; the body is reduced less to keep the silhouette.
KEEP = {"Beard", "Brows", "ArmSleeve_R", "KneeSleeve_L", "JerseyTrim", "ShortsTrim", "Socks",
        "Wristband_L", "Wristband_R", "Headband"}
PER_MESH = {"Body": 0.4, "Jersey": 0.45, "Shorts": 0.45}
MAX_TEX = 512


def main():
    arm = R.build_player_rig()
    before = R.total_tris()
    for name in R.MESH_NAMES:
        ob = bpy.data.objects.get(name)
        if ob is None:
            continue
        n = R.tri_count(ob)
        if n < MIN_TRIS or name in KEEP:
            continue
        dec = ob.modifiers.new("lod", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = PER_MESH.get(name, RATIO)
        dec.use_collapse_triangulate = True
        # Apply on the base mesh before the armature modifier so the rest pose is what gets reduced.
        R.select_only(ob)
        bpy.ops.object.modifier_move_to_index(modifier=dec.name, index=0)
        bpy.ops.object.modifier_apply(modifier=dec.name)
        print(f"player_lod: {name}: {n} -> {R.tri_count(ob)} tris")
    for img in bpy.data.images:
        w, h = img.size[:]
        if max(w, h) > MAX_TEX:
            s = MAX_TEX / max(w, h)
            img.scale(max(1, int(w * s)), max(1, int(h * s)))
            img.pack()
    after = R.total_tris()
    R.export_player_glb(OUT, animations=False, export_image_format="JPEG")
    if os.environ.get("HH_LOD_RENDER"):  # quality check: broadcast-distance and close views
        R.setup_render_scene()
        R._show_only(R.BASE_VISIBLE + ["Hair_2", "Beard", "ArmSleeve_R", "Wristband_L", "KneeSleeve_L"])
        R.render_view(os.path.join(R.RENDER_DIR, "lod_34.png"), (3.5, -5.0, 1.45), (0, 0, 1.0), 50, (900, 1400))
        R._show_only(R.BASE_VISIBLE + ["Hair_0", "Beard"])
        R.render_view(os.path.join(R.RENDER_DIR, "lod_face.png"), (0.32, -0.92, 1.89), (0, -0.01, 1.855), 85, (900, 1000))
    print(f"player_lod: {before} -> {after} triangles, {os.path.getsize(OUT) / 1e6:.2f} MB -> {OUT}")


if __name__ == "__main__":
    main()

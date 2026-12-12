"""Build every model, in dependency order:

  1. arena.py         court, arena bowl, crowd, crowd atlas (crowdatlas), hoop, ball
  2. player_anims.py  rigged player.glb + the v3 animation packs (anims_core.glb, anims_ext.glb,
                      anims.json; root motion from shared/movement.js through node)
  3. player_lod.py    low-poly player_lod.glb for the Lite/Low presets

Each script runs in its own fresh Blender process (--factory-startup), so no scene state, module
cache or add-on leaks from one builder into the next, and a failure stops the build with that
script's exit code. Single-threaded BLAS (VECLIB_MAXIMUM_THREADS=1) keeps the crowd atlas SDF
meshing fast (see arena.py load_or_build_wardrobe).

Run:  npm run models
      Blender -b --factory-startup --python blender/build_all.py -- [--only arena,anims,lod]
                                                                    [--arena-only court,crowdatlas]
                                                                    [--render] [--dry-run]
  --only          subset of steps: arena, anims, lod (default: all three)
  --arena-only    passed to arena.py as its own --only (court, arena, crowd, crowdatlas, hoop, ball)
  --render        arena.py also renders its preview PNGs (blender/renders/)
  --dry-run       print the commands without running them
"""
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
STEPS = (("arena", "arena.py"), ("anims", "player_anims.py"), ("lod", "player_lod.py"))


def blender_exe():
    # sys.executable inside Blender is its bundled Python; bpy.app.binary_path is Blender itself
    try:
        import bpy  # noqa: F401
        if bpy.app.binary_path:
            return bpy.app.binary_path
    except ImportError:
        pass
    return os.environ.get("BLENDER", "/Applications/Blender.app/Contents/MacOS/Blender")


def parse(argv):
    opts = {"only": None, "arena_only": None, "render": False, "dry": False}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--only" and i + 1 < len(argv):
            opts["only"] = set(argv[i + 1].split(",")); i += 1
        elif a == "--arena-only" and i + 1 < len(argv):
            opts["arena_only"] = argv[i + 1]; i += 1
        elif a == "--render":
            opts["render"] = True
        elif a == "--dry-run":
            opts["dry"] = True
        else:
            raise SystemExit(f"build_all: unknown argument {a!r}")
        i += 1
    unknown = (opts["only"] or set()) - {name for name, _ in STEPS}
    if unknown:
        raise SystemExit(f"build_all: unknown step(s) {sorted(unknown)}; steps are arena, anims, lod")
    return opts


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    opts = parse(argv)
    exe = blender_exe()
    env = dict(os.environ, VECLIB_MAXIMUM_THREADS="1")
    t0 = time.time()
    for name, script in STEPS:
        if opts["only"] is not None and name not in opts["only"]:
            continue
        cmd = [exe, "-b", "--factory-startup", "--python", os.path.join(HERE, script)]
        extra = []
        if name == "arena":
            if opts["arena_only"]:
                extra += ["--only", opts["arena_only"]]
            if opts["render"]:
                extra.append("--render")
        if extra:
            cmd += ["--"] + extra
        print(f"==== {script}: {' '.join(cmd)}", flush=True)
        if opts["dry"]:
            continue
        t1 = time.time()
        rc = subprocess.call(cmd, cwd=ROOT, env=env)
        if rc != 0:
            print(f"==== {script} FAILED (exit {rc})", flush=True)
            sys.exit(rc)
        print(f"==== {script} done in {time.time() - t1:.0f}s", flush=True)
    print(f"ALL MODELS BUILT in {time.time() - t0:.0f}s" if not opts["dry"] else "dry run: nothing built", flush=True)


if __name__ == "__main__":
    main()

# Hardwood Heat v3 — handoff

Original browser 5v5 basketball: three.js r187 client, Node `ws` authoritative server (60 Hz tick, 20 Hz snapshots), Blender-built models. Goal: play and feel like NBA 2K (mechanics, controls, camera, AI, animation) with an original look — no 2K UI art, meter shapes, names, logos, green/mint feedback, real teams or players (see `docs/V3_DESIGN.md` §1, §3, CA-8, CA-9).

## Run
```
npm install
npm start            # http://localhost:8082
npm test             # full suite, ~4-10 min
```
URL flags: `?mute` (always use for automated tests), `?gfx=lite|low|medium|high`, `?chromebook` (simulates a Chromebook → Lite).
Models: `blender -b --factory-startup --python blender/build_all.py` (package.json `models` script has a macOS Blender path; change it on Windows).

## Where things are
- Plan: `docs/V3_DESIGN.md` (waves §7, ownership §6, critic additions §11). Area specs: `docs/v3/*.md`. Research: `docs/research/`.
- Cross-package requests still open: `docs/v3/requests.md`.
- Camera measured from 2K26 frames: `docs/research/2k-camera-measured.md`.
- Orchestration scripts used so far: `tools/workflows/` (paths in them are placeholders: `<repo>`, `<scratch>`).

## Status
- Waves 0 and 1: done, gated green (all exit criteria; npm test 486/487 pass, 1 todo).
- Camera: CourtSight is a measured 2K26-style end view (~4 m up behind the play, 42° vFOV, 14.4° pitch, corner rule: lateral follow ≤ ~1 m, no yaw to ball).
- Wave 2 (shooting/handling): all 10 package builds (A–J) finished; **integration (K) and the gate/fix loop did NOT run** (usage limit). Per-package results: `tools/workflows/wave2-package-reports.json`.

## Next steps (Wave 2 integration, then gate)
Known gaps from the package reports:
1. K wiring in `client/main.js`: construct CourtMarks (replace the yellow v2 ring), `hud ctx.release` from the predictor's ReleaseTimer view, `view.release()` on release events, `kd: 1` on keyboard input, idle-seat takeover (`driveSeat`/`releaseSeat` from D) in `server/game.js`.
2. Shot make-% calibration: bot FG% 0.24 / 3P% 0.18 (tier 2) — tune Clean Release vs Varsity sigma (A constants, C `server/sim/shot.js`); CA-11 row 1 at bottom of band (suggested winHuman[Legend] 0.84).
3. AI rotation tier 5 at 78.7% (needs ≥ 80%); aisim box-score bands.
4. Animation: `tests/anim/deck.test.mjs` T1-h / T2-h failures; v3 clips feed through once A exports `moveVelocity`.
5. Perf: players still ~7 draw calls each on High across reflection/AO/shadow passes — exclude players from reflection/AO in `client/world/gfx.js`.
6. T21(a) defender predictor parity fails during a Rise.
7. Then run the Wave 2 gate (exit criteria at the bottom of `tools/workflows/wave2.js`), then Waves 3–5.

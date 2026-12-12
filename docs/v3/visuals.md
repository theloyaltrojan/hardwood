# Hardwood Heat v3: VISUALS area spec

Covers arena lighting, court material and reflections, crowd, arena dressing, post-processing and colour, player shading (skin, sweat, cloth) without touching the player meshes, and the Lite/Chromebook budget.

Reference subject: NBA 2K the video game only. 2K25 (2024) and 2K26 (2025) are the baselines, and the version notes below say what changed between them. We copy **how it behaves and reads on screen**: rendering techniques, light ratios, crowd behaviour, timing. We do **not** copy its look or identity. No 2K HUD/UI art, logos, music, or trademarked feature names, and no real teams or players. Every feature below has an original name, and all art (badges, wordmarks, rig layouts, crowd people) is our own.

Tags: **SOURCED** (URL given) and **ESTIMATED** (our tuning target). 2K publishes almost no rendering numbers, so nearly every number here is ESTIMATED and gets tuned against the probe tests in §4.

Owned files: `client/world/gfx.js`, `arena.js`, `crowd.js`, `materials.js`, `reflect.js`, `screens.js`, `blender/arena.py`. New visuals-owned files: `client/world/vtest.js` (dev-only test harness, loaded only with `?vtest`) and `tests/v3/visuals/*`. Everything else is under "Cross-area requests" (§3.12).

Research inputs: `docs/research/2k-feel.md` (§0, §3–§8), `docs/research/2k-camera.md` (§1, §7, §8, §10).

---

## 0. Name map (2K concept → our original name)

| 2K concept (do not use the name) | Ours |
|---|---|
| 2K26 floor shaders (view-dependent grain, sheen) | **Courtgloss** |
| Redesigned arena lighting / per-arena spotlight shapes | **Gamelight** rig + **Rig Signature** |
| Team-colour pregame light shows, pyro haze | **House Show** + **Haze Drift** |
| Doubled crowd models / animation instances | **Living Bowl** |
| LED wristband light shows | **Lightband** |
| Arena photo strobe flashes | **Flashbulbs** |
| Rally towels / foam fingers | **Rally Props** |
| Benches, photographers, coaches, table crew | **Floor Crew** |
| Near-side stands never blocking the gameplay view | **Sightline Clear** |
| Skin shader with sweat / muscle after dunks | **Game-Night Skin** + **Glisten** + **Pump** |
| Jersey stitching / swaying jerseys | **Mesh Kit** cloth |
| Colour correction / post | **Arena Finish** |
| Replay filters / matrix-cam look | **Replay Lens** |
| Videoboard showing the game | **Big Board Feed** |
| Per-arena courts | **Home Court Kit** |
| Crowd hype model (from 2k-camera §10) | **Arena Pulse** |
| Dynamic resolution / frame-rate protection | **Frame Keeper** |
| Floor light-rig streaks on low-end | **Rig Glints** |
| Soft multi-source player shadows | **Rig Shadows** |

---

## 1. What 2K does in this area (facts we design against)

- **2K26 lighting.** Lighting was redesigned for higher intensity and better colour correction. Each arena's overhead spotlight shapes match the real venue, some teams run patterned pregame light shows or light the court in team colours, and pyro leaves a thin haze that clears as the game starts. SOURCED: https://nba.2k.com/2k26/courtside-report/presentation/ ; https://newsroom-uk.2k.com/news/latest-presentation-enhancements-bring-lifelike-atmosphere-and-authenticity-to-nbar-2k26
- **2K26 floor.** New floor shaders add sheen, and wood-grain contrast differs between high and low camera views. SOURCED: same courtside report, and https://blog.playstation.com/2025/08/06/nba-2k26-captures-authentic-nba-presentation-with-new-improvements/
- **2K26 crowd.**
  - Twice as many unique fan models (body types, heads, sizes, ages).
  - Fans wear current and historic jerseys.
  - Rally towels, foam fingers and rubber chickens appear at key moments.
  - Every fan has an LED wristband for light shows during intros and after big plays.
  - SOURCED: courtside report.
  - Twice as many crowd animation instances, so fans don't stand in unison. SOURCED: https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements
- **2K26 skin and kit.** New skin shader with sweat in pores, dehydration-cracked lips and stronger muscle definition after dunks; under the new lighting players visibly reflect light. Finer jersey stitching and curved embroidered names. SOURCED: courtside report; https://www.espn.co.uk/gaming/story/_/id/45925459/nba-2k26-graphics-myplayer
- **2K25 baseline.** Swaying jerseys, swaying hair and sweat beads were already in 2K25. SOURCED: https://bleacherreport.com/articles/10134521-nba-2k25-review-gameplay-impressions-videos-and-top-features. 2K25 also brought current-gen visual parity to PC (2k-feel §8).
- **Replays and filters.** 2K26 added a 360° orbit replay camera (NBA Cup) and saveable cinematic filter presets in Instant Replay, Photo Moments and Highlight Builder. SOURCED: courtside report.
- **Settings 2K exposes.**
  - Arena Photo Strobe Flashes On/Off. SOURCED: https://hoopsgamers.com/nba-2k23-general-settings-explained-recommendations
  - 2K26 PC: motion blur, depth of field and bloom are preference toggles; optional ray-traced reflections; a "Spectators In Online Matches" toggle and a half-rate online option. SOURCED via search summaries: https://deltiasgaming.com/?p=342205 , https://www.operationsports.com/nba-2k26-best-settings
- **Performance and clarity.** Consoles ship 60 fps (SOURCED: https://www.xbox.com/en-US/games/nba-2k25). Image clarity is part of perceived quality: reviewers marked down blurry base hardware. SOURCED: https://www.techradar.com/gaming/nba-2k26-review
- **Known 2K weakness we can beat.** Players say the crowd only comes alive in the last two minutes and ignores runs and fast breaks. SOURCED: https://www.osftw.com/news/847285/nba-2k-lets-talk-about-some-nba-2k-audio-issues
- **Observed (ESTIMATED, from play):**
  - In the default side gameplay camera, near-side spectators and stands never cover the court.
  - The bowl sits roughly 1.5–2.5 EV under the court and the upper bowl roughly 3–4 EV under it (2k-feel §4).
  - The videoboard shows game footage and replays rather than a static scoreboard.

---

## 2. GAP AUDIT (ours vs 2K)

Severity: **S1** = a main reason it "looks nothing like 2K", **S2** = clearly visible, **S3** = polish or perf.

### 2.1 Crowd

| # | Ours (file:line) | 2K behaviour (research §) | Sev |
|---|---|---|---|
| C1 | 3 hand-built "peg" fans of ≤ 400 tris each, made from tubes and spheres with no hair, clothing folds or real heads (`blender/arena.py:1670-1724`, `crowd.js:26-28`). Screenshots 3/4/5 read as cartoon toys. | 2K26 doubled unique models across body types, ages and sizes; fans wear jerseys (2k-feel §5; courtside report) | S1 |
| C2 | Crowd is lit like the court: `MeshStandardMaterial` under the same hemi, key, six wide spots and env (`crowd.js:75-80`, `gfx.js:92-119`). Upper bowl is as bright as the floor in screenshot 3. | Bowl falls off into darkness, ~1.5–2.5 EV down, upper bowl 3–4 EV down (2k-feel §4, §5 "Lighting") | S1 |
| C3 | Near-side stands and fans sit between the camera and the court. The broadcast camera is at z≈20.8, y≈8.4 (`cameras.js:75`), inside the near lower bowl (rows z 12–27 m, `arena.py:1096-1099`), and 1,532 crowd spots are near-side. Screenshots 3 and 5 show a wall of fan heads across the bottom 20% of the frame. | The gameplay camera never has spectators covering the floor (observed, ESTIMATED; 2k-camera §1 framing) | S1 |
| C4 | Reactions:<br>• one global `excite` scalar per allegiance (`crowd.js:15, 164-176`)<br>• "standing" is a vertex translate that pops the upper body up 0.36 m (`crowd.js:119-120`)<br>• everyone above a threshold stands at the same instant and decays together (0.28/s)<br>• no reaction delay, no ripple from the play, no hold-then-sit, no away-fan slump, no clutch state | Desynchronised animation instances (Game Informer); stands, sits, props and wristbands keyed to big plays (2k-camera §10 Arena Pulse) | S1 |
| C5 | Sway runs on synchronised sines in the vertex shader (`crowd.js:116-118`), so it's the same motion for all 6,834 fans. | Doubled animation instances specifically to stop unison motion (Game Informer) | S2 |
| C6 | Lower presets thin the crowd by random shuffle (`crowd.js:54-56, 159-162`; `gfx.js:27-28` crowd 0.2/0.45), leaving visible empty seats even courtside (screenshot 4). | Full house is the norm; a spectator toggle exists only for online PC (operationsports summary) | S2 |
| C7 | Missing entirely: Lightband (LED wristbands), Flashbulbs, Rally Props, Floor Crew (bench players, coaches, photographers, table crew). Benches are empty chairs (`arena.py:1513-1525`). | All present in 2K26 (courtside report; hoopsgamers strobe toggle) | S2 |
| C8 | Hype baseline is set ad hoc in `main.js:507-511` (0.05, 0.2 pregame, 0.28 clutch). No run tracker, no impulse table. | Arena Pulse model (2k-camera §10) | S2 |
| C9 | Crowd costs ~2.7 M tris (6,834 × ~400) plus a second full render inside the reflection pass (`reflect.js:93`). | Tiered crowd, impostors far away (2k-feel §5, §8 budget 2 ms) | S3 |

### 2.2 Lighting

| # | Ours | 2K | Sev |
|---|---|---|---|
| L1 | One flat look: hemi 0.35 + key 2.4 + six spots at 650 cd with a 0.62 rad cone from 17.5 m (`gfx.js:92-119`). The cones spill well past the court into the stands. Nothing limits light to the floor. | Court lit hard and neutral (~5000–5600 K), bowl in shadow (2k-feel §4) | S1 |
| L2 | Key elevation ≈ 66° (`gfx.js:95`: position 7, 30, 11) gives long, single, hard-edged shadows. `PCFShadowMap` (`gfx.js:76`) is not soft. | Many overhead sources make soft, multiple, faint shadows plus a strong dark contact pool (2k-feel §4) | S2 |
| L3 | Env PMREM lamps at ×14 (`gfx.js:48`), fixture emissive ≥ 6 (`arena.js:78-83`, `arena.py:1365` strength 8). Too dim to make rig-shaped highlights on skin and floor or bloom streaks. | Rig emissive 20–40 linear (2k-feel §4); players "shine and reflect" (courtside report) | S2 |
| L4 | No per-arena rig layout; every home team gets the same truss and lights. | Per-arena spotlight shapes (2K26, SOURCED) | S2 |
| L5 | No pregame light show, team-colour court lighting, beams or haze. Pregame only changes the crowd base (`main.js:509`). | Team-colour light shows, haze that clears by tip-off (2K26, SOURCED) | S2 |
| L6 | No contact or AO cue on Lite/Low/Medium: GTAO is High only (`gfx.js:27-30`), and there are no blob or contact shadows. | Dark contact pool under every player is the dominant grounding cue (2k-feel §3–§4) | S1 |

### 2.3 Court (floor)

| # | Ours | 2K | Sev |
|---|---|---|---|
| F1 | Planar reflection is *added* on top of the clearcoat env specular (`reflect.js:137` `outgoingLight += …`), so it is double-counted. The mix is `mix(0.35,1,fres)×0.6` and fairly strong straight down, yet the floor still reads matte in screenshots 3/5 because the half-res mirror is blurred by a fixed kernel. | Strong Fresnel: near-mirror at grazing, mostly wood looking down (2k-feel §3) | S1 |
| F2 | Blur kernel is fixed per pixel (`reflect.js:123-132`). It does not grow with the reflected object's height above the floor (no contact hardening) and has no depth texture. Heads are as sharp as feet. | Blur grows with distance from the reflector; vertical streaking (2k-feel §3) | S2 |
| F3 | No reflection at all on Lite/Low (`gfx.js:27-28` `refl: 0`); the floor turns into flat beige. | Reflections are the single strongest floor cue (2k-feel §0.7) | S1 (Lite) |
| F4 | Reflection pass renders the whole scene: 6.8k fans, the whole 9 MB arena, every light (`reflect.js:93`). That is why it had to be cut on Low. | Cull reflection to players, ball, hoops, rigs, first rows (2k-feel §3) | S3 |
| F5 | Roughness: baked base 0.19 (`arena.py:799`) × `roughness 0.55` (`arena.js:52`) gives ≈ 0.10 effective, so the wood base is near-glossy while the lacquer is 0.07. | Matte grainy wood (0.45–0.55) under a thin clear lacquer (0.06–0.12) (2k-feel §3) | S2 |
| F6 | No view-dependent grain contrast and no traffic wear in the key or around the arc. | 2K26 grain contrast changes with camera height (SOURCED); wear (2k-feel §3) | S3 |
| F7 | Every home team gets the same floor; only paint, apron and stanchion pad are tinted (`arena.js:205-211`). The centre logo and wordmarks are fixed "HH"/"HARDWOOD HEAT" (`arena.py:891-1006`). | Every arena has its own court (2K, observed) | S2 |

### 2.4 Arena dressing and screens

| # | Ours | 2K | Sev |
|---|---|---|---|
| D1 | Jumbotron is a static canvas scoreboard, and the "INSTANT REPLAY" card is text only (`screens.js:27-91`). | Videoboard shows the game and its replays (observed, ESTIMATED) | S2 |
| D2 | LED pixel grid at alpha 0.28 every 3–4 px (`screens.js:20-25`) causes moiré on ribbon and table boards at distance. | Clean LED boards (observed) | S3 |
| D3 | Big meshes are monolithic (`Seats`, `LowerBowl`, `UpperBowl`, `Fixtures`: `arena.py:1397, 1443, 1617`). No frustum culling, and near-side sectors can't be hidden. | Needed for Sightline Clear and for budget | S2 |
| D4 | The stanchion LED (`arena.js:137-140`, emissive 2.2 brand orange) and a bright pad dominate the replay frame in screenshot 4. | Stanchion padding reads as dark, matte padding with a modest LED (observed) | S3 |

### 2.5 Post and colour

| # | Ours | 2K | Sev |
|---|---|---|---|
| P1 | ACES at exposure 0.92 (`gfx.js:73-74`) with no grade, vignette or sharpening. ACES pushes team colours toward orange and white. Lite/Low have no post at all. | 2K26 stresses colour correction (SOURCED); clarity matters (TechRadar) | S2 |
| P2 | Bloom 0.26 strength with threshold 1.15 (`gfx.js:131`) never sees HDR rig highlights, because nothing in the scene is bright enough (L3). | Rig hotspots plus floor reflections plus bloom give the arena glow (2k-feel §7) | S2 |
| P3 | Replays use the gameplay look (`replay.js`, `cameras.js:119-128`): no DOF, no replay grade. | Cinematic replay look and filters (2K26, SOURCED) | S3 |
| P4 | The frame-rate watchdog drops a whole preset when fps < 45 over 3 s (`gfx.js:184-195`). There is no dynamic resolution, so quality falls off a cliff. | 60 fps target (SOURCED) with graceful scaling (2k-feel §8) | S3 |

### 2.6 Player shading (meshes unchanged)

| # | Ours | 2K | Sev |
|---|---|---|---|
| S1 | Skin is `MeshPhysical` with constant clearcoat 0.12 and sheen 0.35 (`players.js:155`). There's no wrap/subsurface term, so skin looks plastic and the terminator is hard. | 2K26 new skin shader (SOURCED) | S2 |
| S2 | No sweat progression and no post-dunk definition. | Sweat in pores and running down, muscle definition after dunks (2K26 SOURCED; 2K25 sweat beads SOURCED) | S2 |
| S3 | Jersey is plain sheen (`players.js:156`). No mesh micro-normal and no hem/shorts flutter. | Swaying jerseys (2K25 SOURCED), fine stitching (2K26 SOURCED) | S3 |
| S4 | Lite uses the same `MeshPhysical` (clearcoat + sheen) on players, the most expensive standard material on a Chromebook iGPU. | Budget (2k-feel §8) | S3 |

---

## 3. V3 SPEC

### 3.1 Presets, budgets, Frame Keeper (`gfx.js`)

`PRESET_CFG` is replaced by the table below. All values ESTIMATED. ms = GPU at 1080p-class output on the target device.

| key | lite (Chromebook) | low | medium | high |
|---|---|---|---|---|
| prBand (min..max pixel ratio cap) | 0.55..0.80 | 0.70..1.00 | 0.90..1.40 | 1.20..2.00 |
| composer | none | Finish-only (1 pass) | yes | yes |
| toneMap | Neutral, exp 1.05 | Neutral 1.0 | Neutral 1.0 | Neutral 1.0 |
| ao (GTAO) | off | off | off | on (samples 12) |
| bloom | off | off | 0.28 / r 0.5 / thr 1.0 | 0.32 / r 0.5 / thr 1.0 |
| smaa | off | off | on | on |
| sharpen (CAS) | off | 0.15 | 0.20 | 0.25 |
| vignette | CSS overlay 0.22 | in Finish 0.20 | 0.20 | 0.20 |
| key shadow map | **off** (Rig Shadows only) | 1024 PCFSoft | 1024 PCFSoft | 2048 PCFSoft |
| spot lights | 0 | 4 | 8 | 8 |
| spot shadows | off | off | off | off (Rig Shadows replace them) |
| planar reflection scale | off → **Rig Glints** | 0.25, every 2nd frame | 0.35 | 0.5 |
| crowd atlas | `lo` 2048² A only | `lo` A + B(1024²) | `hi` 4096² A + B(2048²) | `hi` + `near` page |
| crowd fill (priority thinning) | 0.60 + upper "seat sheet" | 0.80 | 1.0 | 1.0 |
| Lightband / Flashbulbs | on / max 8 | on / 12 | on / 16 | on / 24 |
| Big Board Feed | off (graphics) | off | 256×144 every 5th frame | 384×216 every 3rd frame |
| player matTier | `std` (`MeshStandard`) | `std` | `phys` | `phys` + cloth micro-normal |
| bowl material | `MeshLambert` | `MeshStandard` | `MeshStandard` | `MeshStandard` |
| Replay Lens DOF | off | off | on (BokehPass half res) | on |
| GPU target | ≤ 14 ms @ 0.7 | ≤ 13 ms | ≤ 13 ms | ≤ 13 ms |

**Frame Keeper** (dynamic resolution, replaces `trackFps`), ESTIMATED:
```
state: { pr, emaMs, overT, underT, lastChange }
each frame: emaMs = lerp(emaMs, frameMs, 1 - exp(-dt/0.5))   // frameMs from rAF dt, or from the GPU timer when EXT_disjoint_timer_query_webgl2 exists
if emaMs > 17.5 → overT += dt else overT = 0
if emaMs < 13.5 → underT += dt else underT = 0      // with the GPU timer; on rAF-only, require gpu-less headroom proof: see below
if overT > 1.0 and now-lastChange > 2 s: pr = max(band.min, pr - 0.10); resize; lastChange = now
if underT > 4.0 and now-lastChange > 4 s: pr = min(band.max, pr + 0.05); resize
if pr == band.min and overT > 5 s and preset != 'lite': setPreset(next lower, auto=true)   // existing behaviour, now last resort
never raise the preset automatically
```
On rAF-only browsers (no timer query), "under" is `dt < 0.0172` sustained for 4 s at the vsync rate, followed by a trial raise. If `emaMs` rises above 16.9 within 2 s of the raise, revert and lock raises for 30 s. `resize()` is debounced to at most one call per 2 s. Export `frameKeeperStep(state, dtMs, now, band)` as a pure function for node tests.

### 3.2 Gamelight rig (`gfx.js`, `arena.js`, `materials.js`)

**Lights** (three r187 physical units, values ESTIMATED; tune with probe B1):

| Light | Setting |
|---|---|
| Key `DirectionalLight` | colour 5400 K (`#fff1e0`), intensity 3.0; Lite 4.2 (no spots). Elevation **80°**, azimuth along +x: position (5.3, 30, 0) → target (0, 0, 0). Shadow frustum ±16 × ±9.5, near 10, far 45. `shadow.radius` 3, `shadow.intensity` **0.55**, bias −0.0002, normalBias 0.02. |
| Spots ×8 ("rig cans") | `#fff3e4`, intensity 520 cd, angle **0.45 rad**, penumbra 0.45, distance 40, decay 2. Positions (±10.5, 19, ±5.0) and (±3.5, 19, ±5.0). Each aims at its court quadrant (x, 0, ±3.75). The floor cone radius is ≈ 9.2 m, so spill ends ~2–4 m past the lines. Low keeps the 4 with \|x\| = 10.5 at 650 cd. |
| `HemisphereLight` | sky `#dfe6f5`, ground `#5a3d22`, intensity **0.15** (was 0.35); Lite 0.25 |
| `scene.environmentIntensity` | 0.45 for court and players. Bowl materials override `envMapIntensity` 0.12. |

**Bowl Falloff** (the key 2K read: bright court, dark bowl). `materials.js` exports the GLSL chunk `HH_BOWL_GLSL` and `patchBowl(mat, sharedUniforms)`. It adds a world-position varying and multiplies `outgoingLight` just before `#include <opaque_fragment>`:
```glsl
uniform float uBowlLow;   // 0.30  (≈ -1.7 EV at full falloff)
uniform float uBowlUp;    // 0.40  (upper bowl: total 0.12 ≈ -3.1 EV)
uniform float uHouse;     // House Show house-lights multiplier (1.0 live)
float hhBowl(vec3 w) {
  float d = length(max(abs(w.xz) - vec2(14.0, 7.5), 0.0));       // metres outside the court rectangle
  float low = mix(1.0, uBowlLow, smoothstep(1.0, 8.0, d));
  float up  = mix(1.0, uBowlUp, smoothstep(9.5, 13.0, w.y));       // above the ribbon fascia (10.4–12 m)
  return low * up * uHouse;
}
// before <opaque_fragment>: outgoingLight *= hhBowl(vHHWorld);
```
- Applied to the arena materials `Concrete, Wall, Seat, StepEdge, Steel, RailGlass, CourtChair, ChairFrame, BenchChair, Truss, Ceiling, ArenaFloor, Banner`.
- Applied with `uHouse` only (no distance term) to `SuiteGlass`.
- **Not** applied to LED/emissive boards (`RibbonBoard, TableLED, JumboScreen, WallLED, Fixture, TunnelLight, BaseLED, ShotClockFace`), which stay self-lit.
- Crowd impostors use the same function (§3.6).
- Courtside chairs (d ≈ 1.5–3 m) keep ~85% brightness. That matches the bright courtside ring around a dark bowl.

**Bowl Fan Grade** (Wave 1 fix "screenshots-dark-bowl"). The 1.5–2.8 EV ladder below passed while the screenshots still read like the rejected v2. The END view puts the far stands across the whole top of the frame, and the fans there were fully lit and saturated (display luma 0.21–0.23, HSV saturation 0.67–0.70). The dark parts were the bowl walls and gaps. `materials.js` therefore adds `hhFanGrade(seat, c)` to `HH_BOWL_GLSL`. The 3D fans and the impostors both apply it after the falloff and crowd trim:
- `bowl = max(smoothstep(3.5, 5.5, d), smoothstep(1.2, 2.4, seat.y))`. The courtside ring rows are untouched and keep the court-light lift.
- Past the ring, colour is mixed toward its luma by `uFanSat` **0.30** and scaled by `uFanDim` **0.24**.
- Lift toward the court lights near the floor only: rows below 1.5 m keep `min(1, 2·uFanDim)`, fading to `uFanDim` by 5 m up.
- JS mirror `fanGrade()` (node test in `tests/v3/visuals/sightline.test.mjs`). Display check VB11 below.

**Target luminance ladder** (linear, measured by `gfx.probe()`, ESTIMATED; amended with the Bowl Fan Grade):

| Region | Δ vs court mean |
|---|---|
| Court | — (display value after Neutral tone mapping 0.55–0.70) |
| Courtside ring | −0.3 to −0.8 EV |
| Lower bowl seats + fans | −2.5 to −4.5 EV (was −1.5 to −2.8) |
| Lower bowl fans alone | −2.6 to −4.5 EV |
| Upper bowl | −4.0 to −6.0 EV (was −3.0 to −4.5) |

The linear mean is dominated by white shirts and lit faces. The display read is binding (VB11): on the live CourtSight frame, bowl fans in the top 20% band have mean display luma ≤ 0.10 and luma-weighted HSV saturation ≈ 0.4. The top band is ≤ 0.45 × the court's display luma.

**Fixtures and environment.**
- `Fixture` lens emissive is raised to **30** (linear HDR) in `arena.js`, and in `arena.py` (emit_strength 30, `arena.py:1365`).
- `buildArenaEnv(renderer, layout)`:
  - lamp multiplier ×**28** (was 14);
  - stands band 0.35 (was 0.9);
  - floor bounce `#8a5a2e` ×0.6.
- The env is rebuilt when the home team changes, about 20 ms, once per match. Lite keeps the default layout and never rebuilds.

**Rig Signature** (per home team, original layouts; replaces the one truss look):
- `arena.py` exports fixture lenses in 4 named groups. The client shows the one for `layout = TEAMS index % 4`.

  | Layout | Fixtures |
  |---|---|
  | `Rig_Halo` | 20 cans in an ellipse (13 × 8.5 m) around the board |
  | `Rig_Rails` | two rails over the sidelines (today's layout) |
  | `Rig_Grid` | 4 × 5 grid |
  | `Rig_Crown` | octagon of 8 bars, each 4 m long |

- Spot positions per layout live in an `arena.js` table. All layouts keep the 8 spot aim points above, so lighting balance is identical across arenas. Only the shapes in reflections, speculars and bloom change.

### 3.3 House Show + Haze Drift (`arena.js`; pure reducer exported)

Pure reducer: `houseShow(prev, snap, events, t) -> state`. Inputs are only `snap.ph`, `snap.pt`, `snap.q`, `snap.c`, `snap.s` and `ev` messages. No protocol change.

| State | Enter | Lights | Duration / exit |
|---|---|---|---|
| `DARK` (intro) | `ph==='pregame'` | `uHouse` 0.20; key ×0.35; spots tinted in alternating home primary/secondary, aim points circle at r = 5 m at 0.15 Hz; beams visible; Lightband `WAVE`; haze density 1.0 | until `pt ≤ 4 s` |
| `RISE` | from DARK at `pt ≤ 4 s` | everything eases to LIVE over 2.5 s (smoothstep) | 2.5 s |
| `LIVE` | `ph ∈ {play, ft}` | defaults; haze `density = exp(-tLive/9 s)`, hidden below 0.03 (about 32 s) | — |
| `BREAK` | `ph==='break'` | `uHouse` 1.35 (house lights partly up), spots −20% | until `ph` changes |
| `FINAL` | `ph==='final'` | 6 s colour sweep of the winner's primary on spots; Lightband `FINAL`; Flashbulbs burst 24 | stays |

Overlay `PULSE` (any live state, 2.6 s) after `score` with kind `dunk|alleyoop`, a 3 in Q4, or `block` while hype > 0.85:
- LEDs use the existing path (`arena.js:262-273`).
- Lightband `PULSE` in the scoring team's colours.
- Court lights do **not** change. 2K keeps the floor neutral in live play.

**Beams.** One additive cone mesh per spot: open cylinder, radius 0.25 m at the top to the floor cone at the bottom, vertical alpha gradient from 0.10 to 0. Visible only when haze density > 0.05. Opacity is `0.12 × density`. Hidden from the reflection layer.

**Haze sheet.** One full-arena box (60 × 24 × 50 m) drawn with a 2-octave scrolling noise fog shader: additive, alpha `0.05 × density`, depthWrite false. Lite uses the beams only, with no sheet.

All durations are ESTIMATED. Haze clearing as the game starts is SOURCED behaviour (2K26).

### 3.4 Courtgloss floor (`blender/arena.py`, `arena.js`, `reflect.js`)

**Bake (`arena.py gen_wood`/`build_court`):**
- `WoodLacquer` ORM texture at 2048 × 1024 (replaces `WoodRoughness`):
  - **G = wood roughness**: base 0.50, board offset N(0, 0.03), joints 0.60, clamp 0.40–0.62.
  - **R = wear**: 0..1, Gaussian traffic blobs: each key (σ 1.6 m, centred 1.5 m in front of each rim), the arc top (σ 2.2 m) and the centre circle (σ 1.2 m), plus 200 scuff streaks (0.3–1.2 m long, 1–2 cm wide, value 0.3–0.6).
  - **B = grain detail**: normalised `Gs` grain, 0.5 = mean.
- `Wood` material: roughness factor **1.0**, metallic 0. Blender Principled coat weight 1.0, coat roughness 0.08, exported as `KHR_materials_clearcoat`. Keep the material name `Wood`.
- `Paint` roughness 0.40, `Apron` 0.42, `CourtLines`/`CourtText` 0.38, all with coat 1.0.

**Client material (`arena.js` + `materials.js makeCourtgloss(src, tier)`):**
- `MeshPhysicalMaterial`:
  - `roughness 1.0` × map G;
  - `clearcoat 1.0`, `clearcoatRoughness = 0.07 + 0.06 × wear` (via `onBeforeCompile`, reading R of the same map);
  - `envMapIntensity 0.8`, `specularIntensity 0.5`.
- **Grain contrast** (2K26-style view dependence): after `map_fragment`,
  `diffuseColor.rgb = uWoodMean + (diffuseColor.rgb - uWoodMean) * mix(0.6, 1.25, 1.0 - abs(dot(vViewDir, vNormalV)))`, with `uWoodMean = (0.56, 0.38, 0.21)` linear. Grain B channel adds `±0.04 × (B - 0.5) × same factor`.
- **Lite**: `MeshStandardMaterial` roughness 0.32, envMapIntensity 1.0, no clearcoat, grain trick kept, plus Rig Glints.
- **Home Court Kit** (per team, §3.7) sets `color` multiplier (stain), Paint and Apron colours, and decal canvases.

**Planar reflection v3 (`reflect.js`):**
- Target: `WebGLRenderTarget(w·s, h·s, { type: HalfFloatType, depthTexture: new DepthTexture() })`.
  - `texture.generateMipmaps = true`, `minFilter = LinearMipmapLinearFilter`.
  - Falls back to `UnsignedByteType` if `EXT_color_buffer_half_float` is missing.
- **Layer culling**:
  - `export const LAYER_REFLECT = 2`. The reflection camera renders only layer 2.
  - In layer 2: players, ball, hoops (backboard, rim, net, stanchion), `Fixtures`/`Rig_*` lenses, Jumbotron, Floor Crew, Tier-A crowd, courtside chairs, scorer's table, and `ReflectBowl`.
  - `ReflectBowl` is a reflect-only open cylinder (r 30 m, h 25 m) with a vertical gradient from `#0b0a0c` (bottom) to `#030305` (top). It stands in for the dark bowl.
  - Clear colour (0.010, 0.010, 0.013, alpha 0).
  - Every frame, `reflect.js` auto-tags scene-root children whose names start with `player-` (`traverse → layers.enable(2)`) once per object. That is the fallback until the players area tags them itself (§3.12).
- **Floor shader** (replaces the whole `patchMaterial` body):
  1. `ruv` = projected reflection coords (as now).
  2. Reconstruct the reflected point: `z = texture(uReflDepth, ruv).r` → world position via `uReflInvViewProj` → `h = max(0.0, -pw.y)` (height of the real object above the floor). Where depth = 1 (nothing), `h = 30`.
  3. `lod = clamp(log2(1.0 + uBlurK * h * (clearcoatRoughness / 0.08) * (18.0 / viewDist)), 0.0, 6.0)`, with `uBlurK` 2.2 (ESTIMATED; feet ≈ sharp, a 2 m head ≈ 4–6 px blur at half res).
  4. Anisotropic streak: `refl = 0.5·L(ruv) + 0.25·L(ruv + vec2(0, 1.6·2^lod·texel.y)) + 0.25·L(ruv − …)`, each using `textureLod(uReflTex, …, lod)`.
  5. **Integration**: after `#include <lights_fragment_maps>`, `#ifdef USE_CLEARCOAT clearcoatRadiance = mix(clearcoatRadiance, refl * uReflBoost, uReflMix * reflAlpha * edge); #endif`.
     - `uReflBoost` 2.5 lifts lacquer F0 0.04 to an effective ~0.10 looking down; three's own clearcoat Fresnel then gives ~0.4–0.5 at grazing. Matches 2k-feel §3 (0.08–0.15 down, 0.35–0.5 grazing).
     - `uReflMix` 1.0 on high/medium, 0.85 on low.
     - `reflAlpha` is the RT alpha (0 where only cleared), so env takes over.
     - The additive path is deleted.
- **Update rate**: low renders the mirror every 2nd frame and reuses the texture. The camera-delta guard re-renders immediately if the camera moved > 0.5 m or turned > 4° since the last mirror render.

**Rig Glints (Lite, also additive on Low).**
- One `InstancedMesh` of additive quads, one per visible fixture lens (≤ 32).
- Each frame, mirror the lens position across y = 0, intersect camera→mirror with the floor, and place a quad there.
  - Long axis = projected camera→point direction on XZ. Length `0.8 m × (1 + 2.5 × (1 − ndv))`, width 0.28 m.
  - Colour fixture × 0.10 × `schlick(ndv, 0.04) / 0.04` × 0.35. Radial and length-wise soft falloff.
  - Faded out beyond the court rect + 1 m.
- Cost: < 0.2 ms.

### 3.5 Rig Shadows (`arena.js`)

`arena.updateContacts(bodies)` is called each frame with rendered positions (§3.12). One `InstancedMesh` of floor quads (depthWrite false, `polygonOffset −1`, `renderOrder 1`, not on layer 2). Texture: canvas radial gradient (128²) with a Gaussian falloff.

| Blob | Per | Size | Offset | Opacity (ESTIMATED) |
|---|---|---|---|---|
| Contact pool | player | 0.80 × 0.60 m (long axis = facing) | 0 | 0.40 × (1 − smoothstep(0, 1.2, rootY)); size × (1 + 0.4·rootY) |
| Foot spot | foot | r 0.16 m | foot xz | 0.35 × (1 − smoothstep(0, 0.30, footY)) |
| Rig blobs ×4 | player | 0.7 × 1.5 m | 0.45 m toward ±x±z diagonals (away from the 4 rig quadrants) | 0.10 each (Lite 0.12) |
| Ball blob | ball | r 0.18 + 0.05·y | 0 | 0.45 × (1 − smoothstep(0, 3, y)) |

- Lite has **no shadow map**, and these blobs are the only shadows.
- On other presets the soft key map is kept at `shadow.intensity` 0.55, so the blobs read as "one of many sources".
- Fallback while `updateContacts` isn't wired: `arena.update` derives body xz from `snap.p` (minor lag accepted).

### 3.6 Living Bowl crowd (`blender/arena.py`, `crowd.js`)

#### 3.6.1 Assets (`arena.py` new step `crowdatlas`)

**People.**
- `import player_rig` (read-only use, the same way `player_anims.py` does) and call `player_rig.build_player_rig()` once to get the realistic SDF body and armature.
- Delete the basketball kit objects and build fan clothing as new SDF shells with `player_rig`'s SDF nodes (`Offset`, `Union`, `RoundBox`, `Capsule`):

  | Item | Shell |
  |---|---|
  | tee | torso + upper arm, offset 0.012, sleeve cut at mid-bicep |
  | hoodie | offset 0.03, hood torus at the neck, sleeves to the wrist |
  | fan jersey | the existing jersey SDF, offset 0.01 |
  | polo/cardigan | tee + collar box |
  | jeans/slacks | leg offset 0.010 |
  | cap | half-ellipsoid + brim |
  | ponytail and long hair | capsule chains |

- Body variety via pose-bone scale only (no mesh edits):

  | Body | Bone scales |
  |---|---|
  | heavy | spine/pelvis x,z 1.22, upper-arm 1.12 |
  | slim | 0.92 |
  | woman | shoulder bones x 0.86, pelvis x 1.08, overall 0.93 |
  | teen | 0.88 |
  | child | 0.72 |
  | elder | spine curve +8°, overall 0.96 |

**Identities** (20). Index → body / outfit / hair:
- 0 man avg tee short
- 1 man heavy hoodie cap
- 2 man slim fan-jersey fade
- 3 man tall tee long
- 4 woman avg tee ponytail
- 5 woman slim jersey long
- 6 woman avg hoodie bun
- 7 woman curly tee
- 8 teen jersey
- 9 child tee cap
- 10 elder man polo bald
- 11 elder woman cardigan short-grey
- 12 man beard jersey
- 13 man bald polo
- 14 woman braids tee
- 15 man locs hoodie
- crew: 16 photographer (kneeling, camera body), 17 bench player (warm-up shirt), 18 coach (blazer), 19 table crew (headset)

**Frames** (15 poses, keyed on the rig with the `player_anims.py` helper conventions):
- 0 `sit_idle_a`, 1 `sit_idle_b` (weight shift, head turn 15°)
- 2 `sit_clap_open`, 3 `sit_clap_shut`
- 4 `sit_lean` (elbows on knees), 5 `sit_slump` (hands on head)
- 6 `rise` (half up)
- 7 `stand_idle`, 8 `stand_clap_open`, 9 `stand_clap_shut`
- 10 `stand_arms_up`, 11 `stand_jump` (arms up, toes pointed; shader lifts it)
- 12 `stand_point`, 13 `wave_a`, 14 `wave_b` (towel or foam finger prop in the right hand)
- Crew ids re-use the 15 slots with role poses. Photographer: kneel idle / camera up / shoot. Coach: stand / arms crossed / point / clap. Bench: same slots as fans.

**Views.**
- Yaw 0°, 35°, 70° relative to the fan's facing; negative angles are mirrored at runtime.
- Orthographic camera at pitch −8°.
- Crew ids render view 0 only.

**Rendering.**
- Eevee Next, film transparent, view transform **Standard** (the data is encoded by us), 2× supersampled, then box-downsampled in numpy.
- For each (view, frame), pose all 20 identities side by side and render one strip. That is 15 × 3 strips per pass.
- Lights: soft overhead area key (5400 K, from above-front at 50°, 6 m²) plus two rim areas from above-back. AO/raytracing on.

**Pass 1 "luma".**
- All materials are neutral albedo 0.6. Prints (numbers, stripes) are albedo 0.42.
- Output R = `sqrt(luminance)`, A = alpha.

**Pass 2 "mask"** (emission-only materials, AA preserved):
- shirt/prop → G, skin → B. Gives atlas A = (R luma, G shirtW, B skinW, A alpha).

**Pass 3 "mask B"**: pants → R, hair/hat → G, towel/finger/phone prop → B. Gives atlas B (half res).

**Anchors.** For every (id, frame, view), project the wrist bones and the head bone into the cell and write them to the manifest. Lightband and Sightline Clear use these.

**Pack and outputs** (`client/models/`):

| file | layout | size budget (WebP q92, alpha) |
|---|---|---|
| `crowd_atlas_hi.webp` | 4096×4096, cell 96×192, 42 cols; 16 fan ids × 15 × 3 + 4 crew × 15 × 1 = 780 cells | ≤ 3.8 MB |
| `crowd_atlas_lo.webp` | 2048×2048 downsample (cell 48×96) | ≤ 1.1 MB |
| `crowd_atlasB_hi.webp` / `_lo.webp` | 2048² / 1024², same cell grid at half res | ≤ 0.7 / 0.25 MB |
| `crowd_near.webp` | 4000×2880, cell 160×320, 25 cols; 12 ids (0–7, 12, 14, 16, 17) × 9 frames (0, 2, 3, 4, 5, 7, 8, 10, 13) × 2 views (0°, 35°) | ≤ 3.2 MB |
| `crowd_atlas.json` | manifest (below) | small |

`crowd_atlas.json`:
```json
{ "version": 3, "cols": 42, "cell": [96, 192], "metres": [1.0, 2.0], "pivot": [0.5, 0.06],
  "views": [0, 35, 70], "pitchDeg": 8,
  "frames": ["sit_idle_a", "sit_idle_b", "sit_clap_open", "sit_clap_shut", "sit_lean", "sit_slump", "rise",
             "stand_idle", "stand_clap_open", "stand_clap_shut", "stand_arms_up", "stand_jump", "stand_point", "wave_a", "wave_b"],
  "ids": [{ "key": "m_avg_tee", "crew": null, "views": 3, "scale": 1.0 }, ...],
  "cells": [[col, row], ...],
  "anchors": [[wlx, wly, wrx, wry, hx, hy], ...],
  "near": { "cols": 25, "cell": [160, 320], "ids": [...], "frames": [...], "views": [0, 35], "cells": [...], "anchors": [...] } }
```
- `cells[(idSlot*15 + frame)*views + view]` → atlas cell. Anchors are in cell UV.
- The manifest flattening order is fixed and tested (N3).

**Spots** (`crowd_spots.json` v3, same array, extra fields):
```
{ "x","y","z","ry","sec":"lower"|"upper"|"court"|"bench"|"photo"|"coach"|"table",
  "row": int, "tier": "A"|"B", "pri": 0..1, "sector": 0..15, "side": 0|1|null }
```
- Fill 100% of lower-bowl and courtside seats, and 92% of upper seats, randomly skipped.
- `TARGET` (`arena.py:1654`) is replaced by "fill all".
- `tier A` = sec `court` plus lower rows 0–2 plus all crew.
- `pri` = thinning priority (1 = keep longest): court 1.0, lower rows ascending 0.95→0.6, upper rows 0.5→0.1. The upper bowl near the camera's usual side gets the lowest values.
- Floor Crew spots:

  | Group | Placement | Facing | Side |
  |---|---|---|---|
  | bench | 13 per bench (`arena.py:1513-1518` positions) | — | x < 0 → home (0), else away (1) |
  | coach | 1 standing per side at the coaching box, three (±8.5, 0, −8.2) | court | — |
  | photo | 6 per baseline, kneeling at x = ±14.9…15.4, z ∈ [−4, −1.6] ∪ [1.6, 4] | court centre | — |
  | table | 6 at the scorer's table | — | — |

**Sector split** (for culling and Sightline Clear). `LowerBowl`, `UpperBowl`, `Seats`, `Aisles`, `Railings`, `Suites`, `RibbonBoard`, `CourtsideSeats` and `Fixtures` are split by azimuth `atan2(three z, x)` into 16 sectors. Object names become `S<k>_<Part>` (k = 0..15), with material names unchanged.

`crowd.glb` stays as the fallback. If `crowd_atlas.json` fails to load, the v2 instanced fans run unchanged with a warning.

#### 3.6.2 Runtime (`crowd.js`)

**Geometry.**
- Tier B: one `InstancedBufferGeometry` quad, 1 × 2 m, pivot at 6% height.
- Tier A: one more instance set using `crowd_near.webp` (high only; otherwise tier A uses the main atlas).
- Lightband: one `Points`. Flashbulbs: one `Points`.
- About 5 draw calls total (was 9 meshes × ~400 tris each).

**Per-instance attributes:**

| Attribute | Contents |
|---|---|
| `aSeat` vec4 | x, y, z, yaw |
| `aSeed` vec4 | phase 0..1, rate 0.9..1.1, threshold U(0.20, 1.25), delayJ U(0.15, 0.60) |
| `aKind` vec4 | idSlot, allegiance (0 home, 1 away, 2 neutral; mix 62/18/20), holdJ U(1.5, 3.0), flags (bit0 prop owner p = 0.25, bit1 crew, bit2 reflect tier A) |
| `aShirt` vec3, `aSkin` vec3, `aOther` vec3 | Normalized Uint8 attributes, written by `recolor()` |
| `aPants`, `aHair` | B-atlas presets only |

**Colours** (team-aware; 2K26 fans in jerseys):
- Home fans: shirt = home primary 45%, secondary 20%, white 15%, black 10%, heather grey 10%.
- Away fans: away primary 55%, secondary 25%, neutral 20%.
- Neutral fans: neutral palette.
- Brightness jitter ×(0.85–1.10). Skin from 7 tones. Pants from 7 darks. Hair from 6.
- Bench players: team secondary warm-up. Coaches: charcoal/navy. Crew: black.

**Uniforms (shared):**
- `uTime`
- `uCam` (vec3)
- `uEv[4]` (vec4: start time, side, strength, kind) and `uEvPos[4]` (vec3)
- `uPulse` (vec4: hypeHome, hypeAway, clutch 0/1, homeOnDefense 0/1)
- `uShow` (vec4: lightband mode, mode time, colour index, reserved)
- `uBowl*`/`uHouse` (shared with §3.2)
- `uFill` (fraction)
- `uMask` (probe mode)

**Vertex shader.**
1. **Fill**: discard if `pri < 1 − uFill` (pri is stored in `aSeed.z`'s sibling; folded into the attribute layout).
2. **Sightline Clear**, the court must never be covered:
   ```glsl
   vec3 head = aSeat.xyz + vec3(0.0, 1.25, 0.0);
   float clear = 1.0;
   if (head.y < uCam.y) {
     vec3 hit = uCam + (head - uCam) * (uCam.y / (uCam.y - head.y));
     float m = max(abs(hit.x) - 16.0, abs(hit.z) - 9.5);   // court + 2 m margin
     clear = smoothstep(0.0, 1.5, m);
   }
   clear *= smoothstep(3.0, 5.0, distance(uCam.xz, head.xz));
   if (clear < 0.02) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }   // degenerate
   vClear = clear;                                                          // dithered alpha in the fragment shader
   ```
3. **View**:
   - `rel = wrap(atan(camDir) − yaw)`. `|rel| < 17.5° → view 0`, `< 52.5° → 1`, otherwise view 2. Mirror UV x when `rel < 0`.
   - If `|rel| > 110°` (seen from behind), use view 2 mirrored, ×0.7 luma.
   - Cylindrical billboard: the quad turns about Y to face the camera.
4. **Pose** = `hhFanFrame(...)` (below). Then cell → UV. `stand_jump` adds `+0.12·sin(π·u)` m lift.

**Fragment shader.**
```
a = texture(A).a; dither alpha by vClear; discard < 0.5
c = R² · (G·shirt + B·skin + (1−G−B)·other)     // B-atlas presets split "other" into pants, hair, prop
c *= hhBowl(seat) · 1.6                          // crowd exposure trim, ESTIMATED
add rim: 0.08 · (1 − R) · rigColour on the top 30% of the cell
```

**`hhFanFrame` state machine** (GLSL). A JS mirror `resolveFanFrame(fan, uniforms)` is exported for tests and must stay line-for-line equivalent; both are generated from one `CROWD_TUNING` constants object as `#define`s. All numbers ESTIMATED; the 2k-camera §10 values are noted.
```
e = alleg==0 ? hypeHome : alleg==1 ? hypeAway : 0.6*(hypeHome+hypeAway)/2
standing = false; frame = seated idle
for each event i (4 most recent):
  match = (alleg == side_i) ? 1.0 : (alleg == 2 ? 0.5 : 0.0)
  onset = start_i + delayJ + 0.05 * distance(seat, evPos_i) / 5.0      // ripple: +0.05 s per 5 m
  hold  = holdJ * (0.6 + 0.4 * strength_i)
  t = uTime - onset
  if match*strength_i > threshold:
      if 0 <= t < 0.25           → frame = rise
      if 0.25 <= t < hold        → standing = true; bigKind = kind_i
      if hold <= t < hold + 0.6  → frame = rise (sitting back down)
  else if alleg == 1-side_i && strength_i >= 0.75 && hash(seat,i) < 0.5 && 0.3 <= t < 2.5 → frame = sit_slump
sustained: if e - 0.15 > threshold → standing = true      // clutch / big runs: ~30–50% of home stand at hype 0.75
if standing:
  if bigKind ∈ {DUNK, BLOCK, FINAL} && t < 1.2 → arms_up / jump alternating at 2.2 Hz for hash < 0.4, else arms_up
  else if propFlag && (clutch || bigKind == FINAL) → wave_a / wave_b at 1.6·rate Hz
  else if hash < 0.10 → stand_point
  else → stand_clap_open / shut at 2.8·rate Hz, phase-offset by `phase`
else (seated):
  if e > 0.45 && hash < e → sit_clap at 2.4·rate Hz
  else if clutch && homeOnDefense && alleg == 0 → sit_lean
  else → sit_idle_a / b, switching every 2 + 3·hash(phase) s
frame stepping quantised to 12 fps, per-fan phase offset 0..1 s  // anti-sync
```
- Event strengths: make 2 0.55, three 0.75, dunk/alley-oop 1.0, and-one +0.15, block 0.8, steal 0.5, ankle-break 0.9, final 1.2 (winner), intro 0.9 (both sides, kind INTRO).
- Expected standing fraction for matching fans: P(threshold < strength) = (s − 0.20)/1.05. A dunk gives ≈ 76%, which matches the 60–90% in 2k-feel §5.

**Arena Pulse** (`crowd.pulse`, pure `pulseStep(state, dt, snap, events)`; numbers from 2k-camera §10, ESTIMATED there):
- Hype per side decays toward baseline with a 6 s half-life. Baseline 0.35.
- Impulses: made 2 +0.05, made 3 +0.10, dunk +0.15, poster-type dunk (`score` kind dunk with a `block`/`foul` on the same play within 0.5 s) +0.25, block +0.12, steal +0.10 then +0.15 at the finish within 6 s, lead change in Q4 +0.20.
- Run tracker: an unanswered run ≥ 7 points adds +0.10 to that side's baseline until answered.
- Clutch: `q ≥ 4 && c ≤ CLUTCH_WINDOW (60 s default; 120 s if quarters ≥ 8 min) && |diff| ≤ 5` → baseline 0.6 and `uPulse.z = 1`.
- **Fast breaks** (fixes the known 2K complaint): `steal` or defensive `rebound` followed by the ball crossing half court within 3 s → +0.08 rising murmur and seated-lean for the home side.
- Exposes `pulse.level` (0..1) for audio (cross-area).

**Priority thinning.** `uFill` < 1 drops the lowest `pri` first, so seats empty from the upper bowl down. Courtside and the first lower rows are never empty. Lite upper rows ≥ 6 skip impostors entirely and use the **Seat Sheet**: the `Seat` material in upper sectors gets per-seat hashed colour blobs (team-weighted palette, luma 0.35) with a 0.5 Hz flicker on 5% of seats. Reads as distant people for 0 extra draw calls.

**Lightband** (one `Points`, a point per Tier A/B fan).
- Position from the same pose function plus the manifest wrist anchor. Size `max(2.0, 0.05 m projected)` px.
- Additive, `toneMapped false`, HDR intensity 6 so bloom picks it up.
- Modes:

  | Mode | When | Pattern |
  |---|---|---|
  | `OFF` | default | — |
  | `WAVE` | intro | home primary/secondary chase around azimuth at 0.25 rev/s, band width 25° |
  | `PULSE` | 6 s after a qualifying play | scoring team primary flashing at 2 Hz, 70% of that side's fans |
  | `FINAL` | game end | winner colours sparkle, 40% random |

- Lightband during intros and after big plays is SOURCED 2K26 behaviour; the patterns are ours.

**Flashbulbs** (setting On/Off, default On).
- Pool of N (8/12/16/24 by preset).
- On qualifying events, spawn 6–14 flashes at random fans weighted 70% toward the scoring side's allegiance. On FT attempts, 1 flash/s ambient.
- Each flash: white sprite r 0.35 m, HDR 25, life 70 ms (1 frame peak, then exp decay).

**Rally Props.** Fans with the prop flag show `wave_a/b` frames (towel or foam finger, coloured by the B prop channel = team primary) only in clutch or at FINAL. 2K shows props at key moments (SOURCED); our trigger rule is ESTIMATED.

**Floor Crew behaviour** (same state machine, special-cased by the crew flag):
- Bench players' allegiance is their team, threshold U(0.1, 0.5), so they stand on most of their team's big plays and hold for 2–4 s. Hidden when the area has no bench data.
- Coaches: `stand_idle`, switching to `stand_point` at 0.1 Hz during live play.
- Photographers: shoot frame plus a Flashbulb whenever a shot is released within 8 m of their baseline.

### 3.7 Arena dressing (`arena.js`, `screens.js`, `arena.py`)

**Sectors and geometry Sightline Clear.**
- Each frame, for each `S<k>_<Part>` object, cast rays from the camera to 5 court sample points: centre and the 4 corners at y 0.5.
- If any ray hits the object's world `Box3` before reaching the court, set `visible = false` for the main view only. Restore it before the reflection render if it's in layer 2.
- About 150 objects × 5 = 750 ray-box tests, < 0.1 ms.

**Big Board Feed (`screens.js` `BoardFeed`).**
- Secondary `PerspectiveCamera`, FOV 24°. Placed at the opposite sideline, mirrored from the gameplay camera: (−camX × 0.6, 7, −camZ sign × 18). Looks at the gameplay camera's look target, and renders layer 2 plus the floor.
- Output: `WebGLRenderTarget` at 384×216 every 3rd frame (high) or 256×144 every 5th (medium).
- The `JumboScreen` material becomes a small `ShaderMaterial` = feed × 1.4 (emissive) composited with the existing canvas as an alpha overlay.
- Overlay modes:
  - `FEED`: live play; overlay keeps only a slim score strip at the bottom 18%.
  - `GRAPHICS`: dead balls, `ft`, `break`; the current full layout.
  - `REPLAY`: the feed camera follows the replay focus; overlay shows a "REPLAY" corner tag, our own style.
  - `INTRO`: lineup cards.
- Low/Lite: `GRAPHICS` only.

**LED cleanup.** `ledGrid` alpha 0.28 → **0.07**, step ≥ 4 px. Anisotropy 8. Mipmaps on (`generateMipmaps = true`; `minFilter = LinearMipmapLinearFilter`).

**Stanchion.** `BaseLED` idle emissive 2.2 → 0.9. Pad roughness 0.85 with team primary × 0.6 (dark padding). Score flash unchanged.

**Home Court Kit** (per home team, original designs, client-drawn; no new GLB per team):

| field | options |
|---|---|
| stain | natural ×(1, 1, 1), honey ×(1.05, 0.95, 0.82), pale ×(1.08, 1.06, 1.0), smoked ×(0.82, 0.78, 0.74) |
| keyStyle | `solid` (paint = team `court`), `outline` (wood key with 0.6 m inner border in `court`), `twotone` (paint `court`, apron secondary × 0.5) |
| apron | primary × 0.55 (current) or secondary × 0.5 |
| centre badge | `screens.js CourtBadge` canvas 1024²: original geometric badge with team `short` + city in a ring, team colours, applied to `CenterLogo` map |
| wordmarks | `screens.js Wordmark` canvases (city name on the sidelines, team name on the baselines). Shown on 4 decal planes placed where `CourtText` is today; the `CourtText` mesh is hidden. Decals use polygonOffset and the same Courtgloss material path with the canvas as `map` |

Kit table in `arena.js`, indexed by `TEAMS` index. All 8 teams get distinct combinations.

### 3.8 Player look (`materials.js`; applied by players.js, cross-area)

`materials.js` exports:
```js
export function makePlayerMaterial(name, src, tier)   // 'Skin'|'Jersey'|'Shorts'|... ; tier 'std'|'phys'
export class PlayerLook {                             // one per player view; owns uniforms shared by that view's materials
  constructor(mats)                                    // the cloned per-player materials
  update(dt, { onCourt, live, speed, stamina, rootVel, ph })
  pump()                                               // call on this player's dunk
  get sweat()
}
export function glistenStep(s, dt, inp)               // pure, for tests
export function clothSpringStep(s, dt, accel)          // pure, for tests
```

**Game-Night Skin** (`phys`):
- `MeshPhysical` with:
  - roughness 0.52, specularIntensity 0.5;
  - sheen 0.12, sheenColor `#ff9a7a`×0.5, sheenRoughness 0.6;
  - clearcoat driven by sweat, clearcoatRoughness 0.28.
- **Wrap diffuse**: replace `#include <lights_physical_pars_fragment>` with the chunk text, in which `RE_Direct_Physical`'s `dotNL` becomes `saturate((dot(n,l) + uWrap) / (1.0 + uWrap))`, and irradiance is multiplied by `mix(vec3(1), vec3(1.0, 0.80, 0.72), (1.0 − saturate(dot(n,l))) * uWrap)`. `uWrap` 0.35.
- `std` tier: `MeshStandard` roughness 0.55, no wrap.

**Glisten** (sweat; mask from bind-pose object position, meshes untouched, model height 2.0 m):
- `mask = max(face: y>1.70 && z>0 (front), neck/chest/shoulders: 1.32<y<1.62, forearms: |x|>0.32 && 0.85<y<1.25)` with a 0.05 m smooth edge and 30% value noise.
- Computed in the vertex shader from `position` before skinning and passed as a varying.
- **Ramp**: `target = clamp(onCourtLiveSeconds / (0.45 × regulationSeconds), 0, 1)` (default regulation = 4 × 180 s, so full sweat after ≈ 5.4 game minutes on court, mid-Q3), plus `0.25 × (1 − stamina)`.
- Rate: rise toward target at 1/60 per s. On the bench it falls at 1/120 per s. Research reference: full sweat after ~8–10 minutes of a 48-minute game (2k-feel §6), scaled to our quarter length.
- Effect:
  - `roughness = mix(0.52, 0.26, sweat·mask)`
  - `clearcoat = 0.40·sweat·mask`
  - bead normal: a 128² procedural DataTexture of Gaussian droplets, tiled ×40, scrolled down 0.02 UV/s, applied through `perturbNormal2Arb` at strength `0.35·sweat·mask_face`
  - `phys` tier only for beads
- **Pump** (after the player's own dunk): `sweat += 0.15` (temporary) and bead/normal strength ×1.25 for 20 s. Mirrors 2K26's post-dunk definition; our implementation (ESTIMATED).

**Mesh Kit cloth.**
- Jersey/Shorts: roughness 0.78, sheen 0.5, sheenRoughness 0.45, sheenColor = team colour lightened 30%.
- `phys`+high: procedural 64² athletic-mesh normal (original hex-hole pattern), repeat 160, normalScale 0.25.
- **Flutter** (vertex, before skinning):
  - Hem weight from bind-pose y: jersey `smoothstep(1.12, 0.98, y)`, shorts `smoothstep(0.78, 0.60, y)`.
  - Offset = `uClothOff` (spring displacement, model space, clamp 4 cm) × weight + `0.01 m × sin(7 Hz·t + x·9) × speed/7`.
  - Spring: natural frequency 7.5 Hz, damping ratio 0.35, driven by −root acceleration (from `rootVel`). One spring per player on the CPU.
- Std tier: flutter on, no micro-normal.

### 3.9 Arena Finish + Replay Lens (`gfx.js`)

**Chain:** Render → GTAO (high) → Bloom → OutputPass (Neutral tone map + sRGB) → SMAA → **FinishPass**. Low runs Render → Output → Finish, and the composer is used only for Finish.

**FinishPass** (one `ShaderPass`, display space):

| Stage | Value (ESTIMATED) |
|---|---|
| White balance | shadows ×(0.985, 1.0, 1.02) below luma 0.25, highlights neutral |
| Contrast | S-curve `c' = c + 0.06·(c − 0.45)·(1 − |c − 0.45|·2)` (≈ +6%) |
| Saturation | +5% (luma-preserving) |
| Vignette | strength 0.20, inner 0.55, outer 1.15 (aspect-corrected radius) |
| Sharpen | CAS-style 5-tap, amount per preset (0.15/0.20/0.25), clamped to ±0.08 per pixel |
| Grain / CA | off / off |

- Tone mapping is **Neutral** for truer team colours (the research recommends testing Neutral against AgX; Neutral is chosen as default). AgX stays available through `?tonemap=agx`.
- Lite: renderer `NeutralToneMapping`, exposure 1.05, plus a CSS overlay `<div class="hh-vignette">` appended by `gfx.js` to the container: `radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,.22) 100%)`, `pointer-events:none`. No canvas CSS filter (too costly on Chromebook).

**Replay Lens.**
- `gfx.setLook('replay' | 'game', opts)`. `arena.update` calls it when `jumbo.replay` flips, so no cross-area change is required.
- Replay settings:
  - saturation −8%, contrast +4%, vignette 0.30;
  - `BokehPass` (medium/high) with focus = `opts.focusDist` or the fallback **6.4 m** (replay orbit radius, `cameras.js:123`), aperture 0.0025, maxblur 0.008;
  - motion blur off.
- Transition: 0.25 s cross-fade of the uniforms.

### 3.10 Contract and protocol changes

- **Protocol: none.** Everything is driven by existing `s` snapshots and `ev` events. Optional: §3.12 suggests a `timeout` phase for a future huddle look; not required.
- **CONTRACT §3 edits** (integration agent applies them):
  1. `court.glb`: `Wood` uses the `WoodLacquer` ORM texture (R wear, G roughness, B grain; metallic factor 0) and `KHR_materials_clearcoat`. All materials have coat 1.0.
  2. `arena.glb`: big parts split into `S<k>_<Part>` sector objects (k = 0..15, by three-space azimuth). Fixture lenses go into `Rig_Halo`, `Rig_Rails`, `Rig_Grid` and `Rig_Crown` groups. Material names unchanged.
  3. New crowd assets `crowd_atlas_{hi,lo}.webp`, `crowd_atlasB_{hi,lo}.webp`, `crowd_near.webp` and `crowd_atlas.json`. `crowd.glb` remains as the fallback.
  4. `crowd_spots.json` adds `row, tier, pri, sector, side` and crew `sec` values. Count: all seats (expect 8,000–10,000).
  5. The asset budget rises from ≤ 15 MB to **≤ 24 MB on disk**. Lite downloads ≤ 14 MB: `arena.glb`, `court.glb`, `hoop.glb`, `ball.glb`, `crowd_atlas_lo.webp` and the json. The hi/near atlases are fetched only on medium/high.
- `client/world/reflect.js` exports `LAYER_REFLECT = 2` (the convention for other areas).

### 3.11 File-by-file changes (visuals-owned)

**`client/world/gfx.js`**
- New `PRESET_CFG` (§3.1).
- Neutral tone map.
- Gamelight lights and Rig Signature spot table hooks (§3.2).
- `buildArenaEnv(renderer, layout)` at the new strengths.
- PCFSoft shadows with `shadow.intensity`.
- FinishPass, Lite CSS vignette, BokehPass, `setLook()`.
- Frame Keeper replaces `trackFps`; exports `frameKeeperStep`.
- `probe()` debug renderer (B tests).
- `gfx.visuals = { arena, crowd }` registry. Arena and Crowd register themselves.
- Dynamic `import('./vtest.js')` when `?vtest` is present.

**`client/world/reflect.js`**
- v3 target (depth texture, mipmaps).
- Layer-2 camera, `ReflectBowl`, player auto-tagging fallback.
- Contact-hardening + anisotropic shader replacing `clearcoatRadiance`.
- Every-other-frame mode with the camera-delta guard.
- `probeReflection()` helper for B2.

**`client/world/materials.js`**
- `HH_BOWL_GLSL`, `patchBowl`.
- `makeCourtgloss`.
- `makePlayerMaterial`, `PlayerLook`, `glistenStep`, `clothSpringStep`.
- Procedural textures: radial blob, sweat beads, athletic mesh.
- Shared uniform registry (`uHouse`, `uBowl*`).

**`client/world/arena.js`**
- Courtgloss setup.
- Bowl patching and Lite Lambert swap.
- Rig Signature group visibility and fixture emissive 30.
- House Show reducer (exported `houseShow`) plus beams and haze.
- Rig Glints, Rig Shadows (`updateContacts`).
- Sector Sightline Clear.
- Home Court Kit.
- Big Board mode switching. Stanchion tone-down.
- Calls `gfx.setLook` on replay toggle.

**`client/world/crowd.js`**
- Full rewrite to impostors (§3.6.2). Constructor `new Crowd(gfx, assets)`; the old `(scene, gltf, spots)` signature is still accepted and falls back to v2.
- Loads its own atlases with `TextureLoader` according to `gfx.cfg.crowdAtlas`.
- Exports `CROWD_TUNING`, `resolveFanFrame`, `pulseStep`, `buildFanTable`.
- Keeps `cheer()` and `setTeams()` for compatibility.
- Adds `onEvent(e, sideOf)`, `update(dt, snapOrBase, now)` and `stats()`.

**`client/world/screens.js`**
- `BoardFeed`, overlay modes, `CourtBadge`, `Wordmark`.
- `ledGrid` 0.07, mipmaps and anisotropy.

**`blender/arena.py`**
- `gen_wood` ORM `WoodLacquer` with wear and grain; court material coat values.
- Fixture emit 30. `Rig_*` groups. Sector split of the big parts.
- `crowd_spots.json` v3 with crew spots and priorities.
- New `build_crowd_atlas()` step `crowdatlas` (imports `player_rig`; Eevee strips; numpy pack; WebP save via `image.file_format = 'WEBP'`, quality 92).
- Keep `build_crowd()` for the fallback.
- Preview renders: add `crowd_atlas_preview.png` (an 8 × 8 contact sheet) and `arena_gamelight.png` (broadcast angle with the new light ratios) to `blender/renders/`.

**New: `client/world/vtest.js`** (dev-only, `?vtest`). Exposes `window.__hhVisualTest.run(name)` → `Promise<{pass, metrics}>` for B1–B10.

**New: `tests/v3/visuals/`**
- `hooks.mjs`: Node resolve hook mapping `/shared/` → `<root>/shared/` and stubbing `document`/`location` minimally.
- `*.test.mjs`: node tests.
- Run with `node --import ./tests/v3/visuals/hooks.mjs --test tests/v3/visuals/`.

### 3.12 Cross-area requests

1. **`client/main.js`** (client-render integration):
   - (a) Construct with `new Crowd(gfx, assets)`.
   - (b) For every event, call `world.crowd.onEvent(e, sideOf)` and remove the individual `crowd.cheer` calls (`main.js:243-264`).
   - (c) Call `world.crowd.update(dt, liveSnap, now)` in place of the `base` heuristic (`main.js:506-512`).
   - (d) After players update, call `world.arena.updateContacts(bodies)`, where `bodies = [{x, y, z, facing, side, feet:[{x,y,z},{x,y,z}]}]` uses rendered positions and foot-bone world positions.
   - (e) Set `window.__hh.world = world`.
   - (f) Optional: `gfx.setLook('replay', {focusDist})` with the real focus distance.
   - (g) Pass `sfx.crowdAmbience(world.crowd.pulse.level)` each frame.
2. **`client/world/players.js`** (players area):
   - `cloneMat` → `makePlayerMaterial(m.name, m, gfx.cfg.matTier)`.
   - Create `this.look = new PlayerLook(this.mats)`; call `look.update(dt, {...})` each frame and `look.pump()` on this player's dunk.
   - Enable `LAYER_REFLECT` on player meshes.
   - Expose `feet` world positions from the foot bones.
   - Rebuild materials when `gfx.onPresetChange` changes `matTier`.
3. **`client/world/cameras.js`** (camera area):
   - Expose `focusDist` during replays.
   - Keep the gameplay camera below 16 m and outside the suites/fascia band: d > 13.6 m from the court edge **and** 10.2 < y < 12.2 is forbidden. Visuals hides near sectors, but the camera must not sit inside the ribbon fascia.
   - Provide the current look target (`cams.look`) for Big Board Feed (already a public field).
4. **`blender/build_all.py`** (integration): run `arena.py` with steps `court, arena, crowd, crowdatlas, hoop, ball`. `crowdatlas` needs `player_rig.py` importable from `blender/` (it already is). Expect +5–10 min build time.
5. **`docs/CONTRACT.md`** (integration): apply §3.10.
6. **UI / lobby / HUD:**
   - Settings toggles: **Flashbulbs** On/Off (default On), **Big Board Feed** Auto/Off, **Crowd Detail** Auto/Low/High (maps to `uFill` and the atlas).
   - Note for the HUD area: the always-on floating name plates over every player (screenshots 3/5) are the biggest non-3D difference from 2K's clean gameplay frame. 2K shows only the controlled player's marker, with names on demand.
7. **`client/audio.js`**: drive the crowd bed from `crowd.pulse.level`, and the groan layer from away events that trigger `sit_slump`.
8. **Server / `shared/constants.js`**: none required. Optional: export `CLUTCH_WINDOW` and quarter length in a `settings` echo so Glisten and Pulse use the real regulation length (fallbacks exist).

### 3.13 Lite / Chromebook

- **What it keeps** (the cues that matter most per ms):
  - Bowl Falloff (free; one multiply in already-running shaders)
  - Courtgloss grain plus Rig Glints (the floor still "shines")
  - Rig Shadows blobs (contact grounding)
  - Living Bowl impostors from the 2048² `lo` atlas (1.1 MB download) with priority thinning plus Seat Sheet
  - Lightband
  - Flashbulbs ≤ 8
  - House Show and haze beams (no sheet)
  - Neutral tone map plus CSS vignette
- **What it drops**:
  - shadow map (−1 depth pass of all skinned players)
  - all spot lights (−8 lights per fragment)
  - planar reflection
  - composer, bloom, SMAA, GTAO
  - Big Board Feed
  - B and near atlases
  - `MeshPhysical` everywhere (players `std`, bowl `Lambert`, floor `Standard`)
- **Hard limits**, asserted by B8 with `?chromebook&gfx=lite`:

  | Metric | Limit |
  |---|---|
  | draw calls | ≤ 140 |
  | triangles | ≤ 300k |
  | `renderer.info.memory.textures` | ≤ 40 |
  | estimated texture memory | ≤ 110 MB (all atlases + court + arena) |
  | pixel ratio | 0.55–0.80 (Frame Keeper) |
  | lights in the forward loop | 2 (key + hemi) |

- Frame Keeper starts Lite at pr 0.70 and reaches the floor of 0.55 before it ever considers anything else. Lite is the floor preset.
- Crowd cost on Lite ≈ 4,500 quads (9k tris), alpha-tested with no blending: ≈ 0.6–1.0 ms on an Intel UHD 600-class GPU (ESTIMATED), versus ~400k tris for the old 0.2-fraction peg crowd.
- The atlas loads after the court and players (non-blocking). Until it arrives, Seat Sheet covers the whole bowl, so there is never an empty arena.

### 3.14 Acceptance tests

**Node.** Run with `node --import ./tests/v3/visuals/hooks.mjs --test tests/v3/visuals/`.

| ID | Test | Pass condition |
|---|---|---|
| N1 | `crowd-react.test.mjs`: 5,000 synthetic fans (62/18/20 allegiance), `resolveFanFrame` over a home **dunk** at t = 0 | (a) home fans standing at t = 1.0 s: **60–90%**; away standing < 5%; away `sit_slump` 35–65% of away fans at t = 1.0 s. (b) Stand onsets: s.d. ≥ 0.12 s, range 0.15–1.6 s, and onset grows with distance (Pearson r > 0.3 with distance to evPos). (c) Anti-sync: in any 1/60 s step, ≤ 12% of standing fans change frame. (d) By t = 4.6 s, ≥ 97% seated. (e) A made 2 stands 25–45% of home fans. |
| N2 | `pulse.test.mjs`: `pulseStep` | Made 3 → +0.10 then decays to baseline + 0.05 at 6 s ±0.3 s. 8–0 run raises baseline 0.10 and clears on the opponent's score. Clutch (q4, c ≤ 60, diff ≤ 5) gives baseline 0.6 and 30–50% of home fans standing via N1's harness. Steal → fast-break impulse within 3 s. Blowout (diff ≥ 20) never sets clutch. |
| N3 | `assets.test.mjs` | `crowd_atlas.json` cells count = 16·15·3 + 4·15; every cell inside the atlas; anchors inside 0..1; all 15 frame names present; near page consistent. WebP sizes within §3.6.1 budgets. `crowd_spots.json` 8,000–10,000 entries with tiers A/B, `pri` ∈ [0,1], ≥ 26 bench, ≥ 12 photo, 2 coach, ≥ 6 table; every court/lower-row-0 spot has pri ≥ 0.9. `arena.glb` JSON chunk has ≥ 64 `S<k>_` nodes and 4 `Rig_*` nodes. `court.glb` `Wood` has roughnessFactor ≥ 0.95, a metallicRoughness texture and `KHR_materials_clearcoat` with factor 1. Total `client/models` ≤ 24 MB; Lite set ≤ 14 MB. |
| N4 | `presets.test.mjs`: imports `gfx.js` `PRESET_CFG` | lite: no composer, no shadow map, 0 spots, refl off, `lo` atlas, `std` mats. Each prBand min < max. High has GTAO and refl 0.5. |
| N5 | `framekeeper.test.mjs`: `frameKeeperStep` | 30 ms frames for 1.5 s → pr −0.10. 2 s at 12 ms → +0.05 after 4 s, never above band max. Never changes pr twice within 2 s. Preset drop only at band min after 5 s. Never auto-raises a preset. |
| N6 | `houseshow.test.mjs`: `houseShow` reducer over scripted snapshots (pregame pt 20 → 0, play, break, final) | DARK → RISE at pt ≤ 4 → LIVE. Haze density < 0.05 by 30 s of LIVE. BREAK `uHouse` 1.35. FINAL sweep starts within one frame of `ph==='final'`. PULSE fires on dunk events and never alters court key/spot intensity. |
| N7 | `glisten.test.mjs`: `glistenStep` and `clothSpringStep` | Sweat 0 at tip-off. ≥ 0.9 after 324 s on court (regulation 720 s). Bench decay. Pump adds 0.15 for 20 s. Cloth spring step response: overshoot 25–40%, settles (< 5%) within 0.35 s, displacement clamped at 4 cm. |

**Browser** (muted). Start the server (`npm start`). Open `http://localhost:8080/?mute&vtest&gfx=<preset>&room=vt-<id>` in the in-app browser, wait for `__hh.world`, then `await __hhVisualTest.run('<ID>')`. The harness joins as a spectator, freezes the camera at fixed poses (CourtSight-like: target (4, 1.2, 0), yaw 35°, pitch 30°, dist 19 m; plus the broadcast pose from `cameras.js:75-76`), and renders with `gfx.probe()` (320×180 linear HDR + category masks via `userData.probeCat` and crowd `uMask`).

| ID | Check | Pass condition |
|---|---|---|
| B1 | Luminance ladder (high and lite) | ΔEV court→courtside 0.3–0.8; court→lower-bowl (seats + fans) **2.5–4.5**, fans alone **2.6–4.5**; court→upper **4.0–6.0** (amended with the Bowl Fan Grade; was 1.5–2.8 / 3.0–4.5). Court display luma 0.55–0.70 after tone map. |
| B2 | Floor reflection (high) | Emissive test card 0.5 × 0.5 m at heights 0.1 m and 2.0 m above the floor: its floor reflection energy ≥ 3× the floor's local mean at grazing (camera pitch 12°) and ≤ 0.2× at top-down (pitch 80°). Local-contrast (Laplacian variance) ratio of the 0.1 m card's reflection vs the 2.0 m card's ≥ 2.0 (contact hardening). Vertical/horizontal blur extent ratio ≥ 1.8 (streaking). |
| B3 | Sightline Clear (both poses, plus a flip yaw −35°) | Crowd-mask pixels inside the projected court rectangle ≤ 0.3% of court pixels. Bowl-geometry mask inside the court rect ≤ 0.5%. |
| B4 | Crowd draw | `crowd.stats()`: atlas loaded; instances ≥ 0.98 × fill × spots; crowd draw calls ≤ 6; at idle hype 0.35, ≤ 8% of fans standing (GPU mirror check: `stats()` runs `resolveFanFrame` over a sample of 500 instances with the same uniforms). After `crowd.debugEvent({k:'score', team:0, kind:'dunk'})`, the home standing fraction at +1 s is 60–90%. |
| B5 | Lightband / Flashbulbs | In pregame, Lightband mode `WAVE` and ≥ 50% of points lit. After a debug dunk at hype > 0.85: `PULSE` for 6 ±0.2 s. Flashbulb count ≤ preset max. Nothing lit in LIVE idle. |
| B6 | Team colour fidelity | A test card in each team primary, placed centre court under live lighting: hue error vs the sRGB swatch ≤ 8°, saturation ratio 0.85–1.15 (Neutral tone map plus Finish). |
| B7 | House Show | Force `ph='pregame'` via the vtest debug snapshot: court luma falls ≥ 1.5 EV vs LIVE, beams visible. Haze sheet alpha < 0.002 at LIVE + 35 s. |
| B8 | Budgets | Per preset (sampled over 10 s of a bot game): `renderer.info.render.calls` lite ≤ 140, low ≤ 220, med ≤ 320, high ≤ 420; triangles lite ≤ 300k, high ≤ 1.6M; and Lite has 0 shadow maps. With `EXT_disjoint_timer_query_webgl2`, GPU median ≤ preset target (§3.1). Otherwise, record rAF median and p95 for the report. |
| B9 | Home Court Kit / Rig Signature | `setTeams([k, 1])` for k = 0..7: each gives a distinct (stain, keyStyle, apron, layout) tuple. `CenterLogo` map is a canvas texture. Exactly one `Rig_*` group visible. |
| B11 | Dark bowl, display space (high and lite; `tests/v3/visuals/browser-bowl.mjs`) | On the live CourtSight frame (RIG layer, ball in the attacked half), 1280×720 after tone map, bloom and Arena Finish, measured over the top 20% band: band mean luma ≤ **0.45 ×** court mean luma (probe-mask court pixels); bowl-fan pixels mean luma ≤ **0.10** (+0.01 tolerance); bowl-fan luma-weighted HSV saturation ≤ **0.50** (target ≈ 0.4). |
| B10 | Screenshot set (human review, not pass/fail) | Writes `screenshots/v3/{tipoff,halfcourt-courtsight,halfcourt-broadcast,replay,pregame,lite-halfcourt}.png` at 1600×900. Review against screenshots 3/4/5: dark bowl, glossy streaked floor, no fans over the court, desynced crowd. |

**"Plays like 2K" summary.** N1/N2/B4/B5 prove the crowd reacts per fan, with delay, ripple, hold and slump, and is never in unison. B1/B3/B7 prove the bright court, dark bowl and clean sightlines. B2 proves the view-dependent blurred mirror floor. B8/N5 prove 60 fps protection, including Lite.

### 3.15 Build order (most visual win per hour first)

1. Bowl Falloff + Gamelight numbers + Neutral/Finish (gfx, materials, arena). Fixes C2/L1/P1. ~1 day.
2. Sightline Clear for crowd (vertex shader in the existing v2 crowd first) + sector split. Fixes C3. ~1 day.
3. Courtgloss + reflection v3 + Rig Glints + Rig Shadows. Fixes F1–F5/L6. ~2 days.
4. Living Bowl assets (`crowdatlas`) + impostor runtime + state machine + Pulse. Fixes C1/C4–C9. ~4 days.
5. Lightband, Flashbulbs, Floor Crew, House Show/haze. ~2 days.
6. Player look (needs the players-area hookup). ~1.5 days.
7. Big Board Feed, Home Court Kit, Rig Signature, Replay Lens, Frame Keeper. ~2 days.

---

## Sources
- https://nba.2k.com/2k26/courtside-report/presentation/
- https://newsroom-uk.2k.com/news/latest-presentation-enhancements-bring-lifelike-atmosphere-and-authenticity-to-nbar-2k26
- https://blog.playstation.com/2025/08/06/nba-2k26-captures-authentic-nba-presentation-with-new-improvements/
- https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements
- https://www.espn.co.uk/gaming/story/_/id/45925459/nba-2k26-graphics-myplayer
- https://bleacherreport.com/articles/10134521-nba-2k25-review-gameplay-impressions-videos-and-top-features
- https://hoopsgamers.com/nba-2k23-general-settings-explained-recommendations
- https://deltiasgaming.com/?p=342205 (search summary; page refused fetch)
- https://www.operationsports.com/nba-2k26-best-settings (search summary; page refused fetch)
- https://www.techradar.com/gaming/nba-2k26-review
- https://www.xbox.com/en-US/games/nba-2k25
- https://www.osftw.com/news/847285/nba-2k-lets-talk-about-some-nba-2k-audio-issues
- https://www.nba2klab.com/nba2k-best-camera-settings
- Internal: `docs/research/2k-feel.md` §3–§8, `docs/research/2k-camera.md` §1, §7, §8, §10

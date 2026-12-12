# Hardwood Heat v3 — Animation spec ("Motion Deck")

Area: **animation**. This covers locomotion feel, the clip set, the runtime state machine, ball/hand sync, and procedural layers.
Files this area owns: `blender/player_anims.py` (new clips on the existing rig) and `client/world/players.js`. New test files go under `tests/anim/`. Every change needed in another area's files is listed in §12 (Cross-area requests).

Reference: NBA 2K25 / NBA 2K26, the video game only. We copy how it **moves and responds**, not how it looks. No 2K UI, art, names or real players. The original names used here are listed in §0.3.
Number tags: **SOURCED** (URL, usually via a research doc), **ESTIMATED** (our tuning target), **MEASURED** (taken from our own code or assets today).

---

## 0. Summary

### 0.1 Why the current game "plays almost nothing like 2K" (animation side)
Our players are 23 hand-authored, right-hand-only, in-place clips. Everything is cross-faded with one 50 ms exponential filter, and the root is rotated and translated rigidly by the server. The result:
- feet skate on every move, turn and low-speed step;
- defenders moonwalk;
- every dribble move looks identical whatever its direction;
- the game has no plants, starts, stops, slides, contests, box-outs, contact or catches.

2K's feel comes from three things (SOURCED: https://nba.2k.com/2k25/courtside-report/gameplay/ , https://nba.2k.com/2k26/courtside-report/gameplay/ ; research `2k-feel.md` §0, `2k-handling.md` §0):
1. **Continuous, hand-aware ball handling** whose moves branch and cancel.
2. **Feet that stick to the floor**, with weight, plants and momentum.
3. **System-driven contact** instead of canned pairs.

### 0.2 Design in one paragraph
`players.js` becomes the **Motion Deck**. It is a deterministic animation runtime with:
- a **pure logic core** (`MotionDeck`: state machine, gait/direction selection, phase clocks, time warping), which Node can test with only `anims.json`;
- a **pose pipeline**: our own clip sampling with per-layer masks, **inertialized** switches instead of cross-fades, and an upper-body **Handle Stream** layer with its own dribble clock;
- a **procedural overlay stack**: **Truestep** foot lock + two-bone leg IK, **Lean**, **Gaze** (head/neck/chest), **Hand Reach** IK (catches, rim grabs, contests, ball contact), and additive **Flinch**.

`player_anims.py` authors about 115 base clips. It bakes mirrored left-hand/left-side versions automatically (about 190 clips in total) into two animation packs plus an `anims.json` metadata sidecar. The sidecar holds foot contacts, sync markers, ball events, branch windows and root-motion curves.

The server adds three snapshot fields: `animKey`, `animFlags`, `animSeq`. These replace the guesswork the client does today from `pstate`/`action`.

### 0.3 Original names used in this spec
| Ours | What it is | 2K counterpart (identification only) |
|---|---|---|
| **Motion Deck** | the whole animation runtime | footage-driven motion engine (2K26) |
| **Stride Sync** | speed-matched gait playback with sync markers | lower-body pose matching (2K26) |
| **Truestep** | foot-lock IK, pelvis drop | same (research name) |
| **Handle Stream** | continuous upper-body dribble layer with its own clock | 2K25 dribble engine |
| **Bounce Profile** | per-player dribble cadence/height | dribble styles |
| **Probes / Breakaways / Feel-Outs** | standing moves / sprint moves / rhythm size-ups | standard moves / escapes / size-ups |
| **Hip Tuck / Arm Bar** | quick ball protect / hold-off | quick protect / hold off |
| **Bailout** | cancel of a shot or move into another | shot canceling |
| **Finish Families** | layup/dunk family selection | custom layup packages |
| **Bodywork** | contact reactions | system-driven collisions |
| **Lockstance / Wall Step / Lunge Wall** | defensive stance / cutoff / lunging cutoff | stance / cutoffs |
| **Hands High / Wall Up / Rise** | hands-up contest / vertical contest / block jump | same verbs |
| **Seal / Slip** | box-out / swim | box out / swim |
| **Freeze / Drop** | light / heavy ankle-break reaction | stuns |
| **Gaze, Lean, Hand Reach, Flinch** | procedural layers | (not published) |
| **Tier A/B/C** | animation LOD tiers | — |

---

## 1. Gap audit

Severity: **S1** = breaks the 2K feel on every possession. **S2** = obvious in most games. **S3** = polish or missing content.
Code refs are to the files as of 2026-12-05. Research refs: F = `docs/research/2k-feel.md`, H = `2k-handling.md`, S = `2k-shooting.md`, D = `2k-defense.md`, A = `2k-ai.md`, C = `2k-camera.md`.

### 1.1 Locomotion (starts, stops, plants, turns, speed matching)
| # | Gap | Our code | 2K behaviour (ref) | Sev |
|---|---|---|---|---|
| G1 | **Locomotion is 1-D and forward-only.** Only `idle/run/sprint` (and `_ball`) are blended by speed. Nothing handles strafe or backpedal. When facing ≠ velocity (defenders face the ball while running, `server/game.js:634`; on-ball handlers with `post`), the forward run clip plays while the body moves sideways or backward: a **moonwalk**. | `client/world/players.js:286-304`; `blender/player_anims.py:62-70` (no directional clips) | Defenders slide with real footwork. Off-ball and defensive motion runs on the same footage-driven engine (F §1.1, D §2, SOURCED 2K26 courtside) | S1 |
| G2 | **No walk gait, and low-speed skating.** `moveW = smoothstep(0.35,1.9,s)` blends idle with a 4.6 m/s jog, and the phase rate is floored at 0.9 cycles/s (`players.js:307-308`). At 1.0 m/s the feet cycle as if moving about 3.0 m/s, so they slide about 2 m/s. Half-court offense lives at 0.5–3 m/s. | `players.js:287, 307-308` | Feet in phase at all speeds; skating is the #1 "fake" cue (F §0.2, §1.4) | S1 |
| G3 | **No start, stop, plant-cut or turn clips.** Speed changes are a weight blend. Direction changes rotate the whole rigid body (server facing lerp 12/s at `game.js:638`; client `lerpAngle(...damp(16))` at `players.js:227`) while the planted feet spin on the floor. | `players.js:227-229`; `game.js:630-639` | Explosive launches, tight stops, visible plant step on hard cuts, 0.2–0.3 s plant (F §1.3; H §0; SOURCED 2K25 "tighter stops and more explosive launches") | S1 |
| G4 | **No foot IK or foot lock.** The only procedural layer is the head look. | `players.js:347-383` | Real-time lower-body pose matching removes sliding on launches/plants/cuts (F §1.4, SOURCED 2K26) | S1 |
| G5 | **Stride is not scaled with player size or speed rating.** The model is scaled by `height/2.0` (`players.js:215`), but `RUN_STRIDE`/`SPRINT_STRIDE` are fixed. A 2.12 m C's feet over-travel by 6% and a 1.91 m PG's under-travel by 4.5%. Gait thresholds `4.9–6.7` (`players.js:288`) ignore `speedMul`. | `players.js:22-23, 288` | Speed/strength gaps show in how players move (F §1.3) | S2 |
| G6 | **No lean, no weight.** No acceleration/centripetal lean and no landing dip. Clips have fixed lean only. | — | Weight and momentum are the stated design goal (F §1.3) | S2 |
| G7 | **Wrong blend model.** One exponential cross-fade with τ = 0.05 s for every transition (`players.js:21, 315-321`). Locomotion↔action cross-fades are mushy, and action→action (chains) pops through a blended mid-pose. | `players.js:315-333` | Snappy but smooth transitions; inertialization-style (F §1.5) | S2 |

### 1.2 Ball handling and ball-hand sync
| # | Gap | Our code | 2K behaviour (ref) | Sev |
|---|---|---|---|---|
| G8 | **Right hand only.** Every dribble clip holds the ball in the right hand (`idle_ball`, `run_ball`, `sprint_ball`). The crossover always goes R→L→R and ends where it began (`player_anims.py:1288-1340`). The server's move direction `sign` (`game.js:1031-1045`) is never sent, so a left cross and a right cross look identical. There is no ball-hand state anywhere. | `player_anims.py:738, 798, 815, 1288`; `players.js:8-11` | Moves are gestures read relative to the ball hand. Everything mirrors with the ball in the left hand (H §1.1–1.2) | S1 |
| G9 | **No upper/lower split.** One-shot actions take full-body weight 1 (`players.js:280`). During a crossover the server pushes the body laterally at up to 4 m/s (`game.js:1058`), while the clip's legs are planted in place (`player_anims.py:1326`), so the feet skate on every move. | `players.js:280-285`; `game.js:1053-1066` | Ball movement is one continuous stream, separate from footwork (F §1.5, H §0, SOURCED 2K25) | S1 |
| G10 | **Move library: 3 moves** (crossover, spin, stepback). Missing: hesitation, in-and-out, between-legs, behind-back, half-spin, snatchback, rhythm size-up beats, momentum/escape versions, triple-threat jab and rip, Hip Tuck, Arm Bar, pick-up/gather. | `player_anims.py:62-70` | About 30 move types; standing vs sprint families (H §1.2–1.3) | S1 |
| G11 | **No chaining or branch windows.** Clip time = `actionU × dur` (`players.js:272-273`). A repeat is detected only when `actionU` drops by more than 0.25 (`players.js:254-256`), so fast chains can be missed. There is no chain blend or cancel handling. | `players.js:252-256, 272-273` | Branch windows at 55–85%, a 150 ms buffer, cancels (H §1.4–1.5; F §1.6) | S1 |
| G12 | **Dribble cadence is locked to the stride.** `run_ball` has exactly 2 bounces per stride cycle. There is no live/protect dribble near a defender and no Bounce Profile per player. Blending `idle_ball`↔`run_ball` blends two ball positions that are not phase-aligned, so the ball floats mid-air (`players.js:296-299, 330`). | `players.js:296-299, 330`; `player_anims.py:585-626` | Dribble style sets cadence and launch (H §2) | S2 |
| G13 | **Ball attaches to a clip bone only.** There is no hand IK to the ball on catches, rim grabs or loose balls. A caught ball snaps from flight to the `ball` bone via a 16/s error decay (`client/main.js:382-402`). Screenshot `4-alleyoop-replay.jpg`: the dunker's hands are above the rim while the ball sits at net level. | `players.js:386-391`; `main.js:382-402` | Catches flow from the pass; hands meet the ball (F §1.7 "warp the hand to the rim or ball target") | S2 |

### 1.3 Shooting and finishing
| # | Gap | Our code | 2K behaviour (ref) | Sev |
|---|---|---|---|---|
| G14 | **One jumper clip for every jump shot.** Set shots, pull-ups, step-back jumpers, post hooks and fades all use `jumpshot` (`game.js:693, 709`). There is no off-the-dribble gather, no fade, no hook, no no-dip quick catch and no pump fake. | `game.js:678-697`; `player_anims.py:893` | Set/moving/pull-up/hop/spin each have their own release timing; a no-dip catch is about 180 ms faster (S §1.4, §5.1) | S1 |
| G15 | **Statue at the set point.** While the meter fills, clip time is pinned to 0.50 s (`players.js:262-263`), so the shooter freezes mid-air. The clip's release (0.55 s) is unrelated to the meter's sweet spot (0.88 × 48 frames ≈ 0.70 s, `shared/constants.js:22-23`). | `players.js:262-265` | Release judged against an ideal frame inside the animation, about 560–610 ms after shot start (S §0.3, §1.3, SOURCED) | S1 |
| G16 | **One layup, one dunk, one alley-oop, one euro**, all right-handed. There is no reverse, floater, scoop, hop step, spin gather, cradle, mid-air hand switch, one-foot dunk, tomahawk, rim hang or putback/tip. | `player_anims.py:1061-1286` | Six finish families; dunk types by stick and take-off (F §1.7, S §5.2, §5.4) | S1 |
| G17 | **Gather steps don't match the path.** The server eases the body from start to an end point 0.45–0.7 m from the rim (`game.js:848, 890-893`), whatever the clip's step lengths, so the feet slide during gathers. The dunk hand isn't aimed at the rim (screenshot 4). | `game.js:835-893` | Correct take-off mismatches by warping the gather ±20% plus hand IK to the rim (F §1.7) | S2 |
| G18 | **Generic airborne = frozen frame.** Any `y > 0.18` without an action shows `rebound` frozen at 0.4 s (`players.js:249, 268-269`). There is no landing reaction. | `players.js:249-250, 268-269` | — (follows from F §1.8 contact/landing) | S2 |

### 1.4 Defense, rebounding and contact
| # | Gap | Our code | 2K behaviour (ref) | Sev |
|---|---|---|---|---|
| G19 | **Defense stance only when nearly still and the ball is held.** `useDef` requires `defending && !hasBall && s < 3.8` (`players.js:290`), and `defending` requires a held ball (`main.js:357`). `defense_move` is a symmetric in-place shuffle with no direction (`player_anims.py:862-881`). There is no slide L/R, stance backpedal, hip-turn into a run, Wall Step, Lunge Wall or closeout chop steps. | `players.js:290-295`; `main.js:357` | Held stance faces the handler and strafes; fast shuffle; a 0.15 s hip-turn penalty; cutoffs (D §2–3) | S1 |
| G20 | **No contest animation.** Defenders can only `block` (full jump) or `steal`. There is no hands-up, vertical contest, chase-down, lane jump or overreach. | `player_anims.py:1462-1536` | Hands-up hold, jump contest, vertical contest, chase-down swat (D §1, §5, §7) | S1 |
| G21 | **No box-out, swim, one-hand board, tip or chin.** Rebounding is one jump clip. | `player_anims.py:1537` | Box-out held after the shot, swim, timing cue (D §11) | S2 |
| G22 | **No contact reactions.** `collidePlayers` only separates positions (`game.js:646-662`). The only reaction is `stumble` (ankle-break), and it isn't server-timed on the client (`players.js:272`). There is no flinch, bump, stagger, hip-ride, air bump, charge fall, get-up or fumble. Freeze and Drop are not distinguished. | `game.js:646-662, 1094-1098`; `players.js:245, 272` | Physics-driven bumps scaled by strength; no snatching; light vs heavy stun (F §1.8; D §4; H §9) | S1 |
| G23 | **No post or screen animations.** `post` (BTN 4096, bots use it at `server/bots.js:445`) plays `run_ball` at 0.5× speed. Screeners (`ai.screen`) stand in `idle`. | `game.js:633`; `bots.js:445, 587-600` | Seal/backdown/drop step/hook/fade; screen set, roll, pop, slip, angle turns (H §5–6) | S2 |

### 1.5 Passing, off-ball and game flow
| # | Gap | Our code | 2K behaviour (ref) | Sev |
|---|---|---|---|---|
| G24 | **One chest pass, started at the release frame.** The server starts `pass` at u = 0.5 (`game.js:1278, 1302`), so there is never a wind-up. There is no bounce, overhead, one-hand, lob, wrap, behind-back, jump pass or handoff, and no catch animation. | `game.js:1278-1302`; `player_anims.py:1418` | Separate chest/bounce/lob/flashy/wrap passes; catch dwell 250–350 ms (H §8) | S2 |
| G25 | **Gaze is head-only, one target for everyone.** Everyone looks at the ball (`main.js:359-366`). Yaw is limited to ±60° and snaps to 0 behind (`players.js:359-361`). There is no torso twist, no handler scanning the defense, and no defender split between man and ball. | `players.js:347-383`; `main.js:358-366` | (behavioural; supports D §9 deny/help reading) | S2 |
| G26 | **No dead-ball or game-flow animation.** No jump ball (screenshot `3-tipoff.jpg`: everyone idles), inbound hold, FT lane stance, high-fives, dejection or foul acknowledgement. The whole winning team plays the same celebrate loop (`game.js:307`). | `game.js:307`; `players.js:8` | Presentation-heavy flow (C §8) | S3 |
| G27 | **Off-ball idles are one clip.** There is no fatigue pose, no call-for-ball, and no screen-call/point gestures. | `player_anims.py:711-730` | 1,300+ off-ball animations, 150 motion styles (H §0, SOURCED 2K25) | S3 |
| G28 | **No per-player motion style.** Every player runs, dribbles and shoots identically. Only the idle phase is offset (`players.js:139-140`). | `players.js:139-140` | Signature styles; two players' "same" move looks different (F §1.1) | S3 |

### 1.6 Responsiveness, networking, budget
| # | Gap | Our code | 2K behaviour (ref) | Sev |
|---|---|---|---|---|
| G29 | **Local moves and shots appear only after the server echoes them.** `PlayerView.update` reads `st.action` from interpolated snapshots (`main.js:367-370`). The local predictor predicts position only (`client/world/predict.js:62, 77-89`). The first visible frame of a crossover is delayed by RTT/2 + about 100 ms interpolation. | `main.js:301-315, 367`; `predict.js:77` | First visible response within one render frame; anticipation must never lag (F §1.6, ESTIMATED design rule) | S1 |
| G30 | **Clip budget is nearly full.** `player.glb` = 2.7 MB of the 3 MB budget (MEASURED). Animation data is 244 KB for 23 clips, about 10.6 KB per clip (MEASURED, `client/models/player.glb`). Adding about 170 clips to that file breaks the budget. | `player_anims.py:1800-1806` | — | S2 |
| G31 | **No animation LOD.** All 10 mixers evaluate every enabled action at full rate, and `updateMatrixWorld(true)` runs twice per player per frame (`players.js:228-231, 334-335`). Nothing is cheaper on Lite/Chromebook. | `players.js:315-336` | — | S2 |
| G32 | **Replay divergence.** `stumble` and `celebrate` run on local accumulators (`players.js:270-276`), so replays (which re-feed snapshots at 0.32×, `client/world/replay.js:54-60`) don't reproduce them exactly. | `players.js:270-276` | 360° highlight replays need exact re-creation (C §7) | S3 |

---

## 2. Motion Deck architecture

```
 snapshot row / prediction ──► MotionDeck (pure logic, Node-testable)
     x,z,y,vx,vz,facing,          │  state machine (§5), gait & direction selection (§3),
     animKey,animU,animSeq,       │  phase clocks (stride + dribble), time warp, LOD tier
     animFlags, ballHand          ▼
                         LayerPlan { base:[{clip,t,w}], upper:[{clip,t,w}], full:[{clip,t,w}],
                                     additive:[{clip,t,w}], switches:[{layer,halfLife}],
                                     overlays:{lean, gaze, truestep, reach, flinch} }
                                  │
 ClipBank (packed tracks) ──► PoseSampler: sample ≤ 6 clips into Float32 pose buffers,
                                  mask-merge layers, apply inertialization offsets
                                  │
                         Overlay stack (order): Lean → Gaze → Hand Reach → Truestep (legs + pelvis drop)
                                  │
                         write bone.quaternion / pelvis.position / ball.position, one updateMatrixWorld
```

**Decision: we drop `THREE.AnimationMixer` for players.** We sample `KeyframeTrack` interpolants ourselves (`track.createInterpolant()` → `evaluate(t)`), for these reasons:
- the mixer cannot mask by bone per action, inertialize, or apply additive layers relative to a reference pose without per-action bookkeeping;
- today it evaluates every enabled action for every player (G31);
- our own sampler evaluates only the 2–6 clips actually in use.

### 2.1 Layers
| Layer | Bones | Content | Weighting |
|---|---|---|---|
| **Base** | all | locomotion blend (gait × direction), stance slides, transitions | weights sum to 1 |
| **Upper** (Handle Stream, catches, contest hands, call-for-ball) | `spine_02`, `spine_03`, `neck`, `head`, `clavicle_*`, `upperarm_*`, `lowerarm_*`, `hand_*`, `fingers_*`, `thumb_*`, `ball`. `spine_01` at 0.5 | replaces Base on those bones, weight `wU` | `wU` 0..1 |
| **Full** (moves, shots, finishes, passes standing, reactions, game-flow) | all, or the clip's own mask (`full` / `upper` / `lower+upper`) | replaces Base+Upper by `wF`. Moves keep Base legs when `meta.legs = 'loco'` (Breakaways at speed) | `wF` 0..1 |
| **Additive** | clip-defined | flinch, air bump, breathing, landing dip | added as delta from the clip's frame 0 |
| **Overlays** | procedural | Lean, Gaze, Hand Reach, Truestep | §6 |

### 2.2 Inertialization (replaces the τ = 0.05 cross-fade)
When a layer switches its dominant clip, we record a per-bone **offset** and **offset velocity** between the old output pose and the new clip's first sampled pose. The offset then decays with a critically damped spring. The new clip is fully in charge from the first frame, which is what makes a cancel feel instant.

```
on switch at t0, for each bone b:
  q_off  = q_prevOut(b) * inverse(q_new(b, t0))        // shortest-arc
  x0     = log(q_off)            (vec3, axis*angle)
  v0     = log(q_prevOut(b) * inverse(q_prevPrevOut(b))) / dtPrev   // angular velocity, clamp |v0| <= 20 rad/s
each frame (elapsed s):
  y      = 1.386 / halfLife       // 2·ln2/h
  x(s)   = (x0 + (v0 + x0*y) * s) * exp(-y*s)
  q_out  = exp(x(s)) * q_new(b, t)
  stop when s > 4*halfLife
pelvis.position and ball.position use the same spring on vec3 offsets.
```
If a new switch happens during decay, the current output becomes the new "previous" (no pops). Half-lives (ESTIMATED; F §1.5 says 0.1–0.2 s for locomotion, faster for moves):

| From → To | halfLife (s) |
|---|---|
| loco ↔ loco (gait/direction changes are phase-synced blends, not switches) | n/a |
| loco → transition (start/stop/plant/turn) | 0.06 |
| transition → loco | 0.10 |
| loco/stance → move, move → move (chain/branch), Bailout | 0.05 |
| any → reaction (bump/stagger/freeze/drop) | 0.04 |
| loco → shot/finish | 0.06 |
| shot/finish → loco (landing) | 0.12 |
| any → game-flow (celebrate, jump ball…) | 0.15 |
| upper overlay on/off (catch, contest hands, Handle Stream ↔ empty hands) | 0.08 |

### 2.3 Data structures (in `players.js`)
```js
// Bone order is fixed (29 bones, same as the GLB): root, pelvis, spine_01..03, neck, head, ball,
// clavicle/upperarm/lowerarm/hand/fingers/thumb/thigh/calf/foot/toe × _l,_r
export const BONES = [...];                      // index ↔ name
export const UPPER = new Float32Array(29);       // per-bone mask weight (spine_01 = 0.5)
class ClipBank {                                  // built once from the anim packs + anims.json
  get(name) -> { name, len, loop, mask, meta, rot: Interpolant[29]|null, pos: {pelvis, ball}: Interpolant }
  has(name), resolve(name) -> name | fallback (§4.8)
}
class Pose { q = new Float32Array(29*4); pPel = new Float32Array(3); pBall = new Float32Array(3); }
class InertialState { x = new Float32Array(29*3); v = new Float32Array(29*3); s = 0; h = 0.1; active = false; }
export class MotionDeck {                         // pure: imports nothing from three or the DOM
  constructor(meta /* anims.json */, opts /* {id, heightScale, speedMul, style, tier} */)
  step(dt, inp /* DeckInput */) -> LayerPlan
  predict(key, flags, now)                         // local-player anticipation (§7.3)
  get state()                                      // for tests/probe: {top, sub, clip, t, phase, dribblePhase, bodyYaw}
}
// DeckInput = { x, z, y, vx, vz, facing, animKey, animU, animSeq, flags, hasBall, ballHand,
//               ph, ballPos?, ballVel?, rim?, gazeMan?, local, tierHint }
```

---

## 3. Locomotion: Stride Sync, gait/direction blending, transitions

### 3.1 Normalisation
- Height scale `k = height / 2.00`, which is the same as the model scale (CONTRACT §2).
- All gait speeds below are for the 2.00 m model. Use `s' = s / k` for selection and playback rate. A 2.12 m C then takes 6% longer strides at the same rate, which removes the skate in G5.
- Ratings: `speedMul` (`shared/movement.js:35`) changes top speed only. The animation reads it through `s'`. No separate threshold table is needed.

### 3.2 Gait table (base clips; speeds MEASURED from existing clips where marked)
| Gait | Clip(s) | Authored speed (m/s) | Rate clamp | Covers s' (m/s) | Tag |
|---|---|---|---|---|---|
| idle | `idle`, `idle_b`, `idle_tired` | 0 | 1.0 | < 0.25 | ESTIMATED |
| walk | `walk_f`, `walk_l/r`, `walk_b` | 1.50 (f), 1.20 (l/r/b) | 0.8–1.25 | 0.25–1.9 | ESTIMATED |
| jog | `jog_f`, `jog_fl/fr`, `jog_l/r`, `jog_bl/br`, `jog_b` | 3.0 (f, fl, fr), 2.8 (l/r), 2.6 (bl/br/b) | 0.8–1.25 | 1.9–3.9 | ESTIMATED |
| run | `run_f` (= current `run`) | 4.6 | 0.8–1.25 | 3.9–5.8 | MEASURED `player_anims.py:695` |
| sprint | `sprint_f` (= current `sprint`) | 7.1 | 0.8–1.25 | > 5.8 | MEASURED `player_anims.py:699` |

- **Band blending.** Between neighbouring gaits, blend linearly over ±0.25 m/s around the boundary (1.9, 3.9, 5.8). Both clips are phase-locked (§3.3), so feet stay in step during the blend. Outside the clamp, playback rate = clamp(s'/clipSpeed, 0.8, 1.25) and the next gait takes over (F §1.4, ESTIMATED 0.8–1.25).
- **If movement lowers top speeds** (2K's measured sprint for a small guard is 4.73–5.59 m/s, H §3.1, SOURCED https://www.nba2klab.com/speed-and-agility-2k26): the table still works, because sprint then plays at rate 0.8 down to 5.7 m/s and `run_f` covers below that. Re-author `sprint_f` at 6.0 m/s only if the movement area's final top sprint is < 6.0 m/s (§12, X-MOV-3).

### 3.3 Phase sync ("Stride Sync")
- Every locomotion clip carries sync markers in `anims.json`: `sync.lfd` (left-foot-down time) and `sync.rfd`. Normalised phase is 0 at the left foot down and 0.5 at the right foot down.
- There is one per-player **stride phase** `φs ∈ [0,1)`:
  ```
  φs += dt * Σ_i w_i * (s' / strideLen_i)        // strideLen_i = clipSpeed_i * clipLen_i (one full cycle)
  clipTime_i = markerWarp(φs, clip_i)            // piecewise-linear: [0,0.5)→[lfd,rfd), [0.5,1)→[rfd,lfd+len)
  ```
  In stance, slides use the same phase (left foot pushes at 0, right foot at 0.5).
- Idle has its own clock `tIdle` (seeded per player, `hash01(id·3)·2`, kept from today's `players.js:140`).

### 3.4 Direction blending (walk, jog, stance)
- Local velocity direction: `φ = atan2(vl.x, vl.z)`, where `vl = rotate(v, −bodyYaw)`. 0 = forward, +90° = player's left.
- Sample points:

  | Gait | Sample angles |
  |---|---|
  | jog | 0, ±45, ±90, ±135, 180 |
  | walk | 0, ±90, 180 |
  | Lockstance | ±90 slides, ±135 drop-slides, 180 backpedal, 0 → the `df_press` creep, a stance walk-forward loop at 1.0 m/s |

- Weight = linear interpolation between the two nearest samples by angle.
- **Run and sprint are forward-only.** Above s' = 3.9 the body yaw is driven toward the velocity heading (§3.6), and |φ| stays under 40°.
  - Residual |φ| ≤ 40°: absorb it with a pelvis/upper counter-twist of `0.6·φ` and a +2° lateral lean per 10° of φ (ESTIMATED).
  - The defender case of turn-and-run is §3.7.
- Anti-moonwalk rule: forward-clip weight is `0` whenever |φ| > 67.5°. This is a test assertion (T4).

### 3.5 Transition clips and triggers
All thresholds use `s'`. Acceleration `a` comes from velocity smoothed by a critically damped spring (ω = 12 /s), because snapshot velocities arrive at 20 Hz. The local player uses predicted velocity directly.

| Transition | Trigger | Clip choice | Exit | Tag |
|---|---|---|---|---|
| **Start** | was idle (s' < 0.25 for ≥ 0.15 s), s' crosses 0.6 and the along-velocity acceleration > 3 m/s² (or the local stick ≥ 0.6) | angle between body yaw and velocity: \|Δ\| < 45° → `start_f`; 45–135° → `start_l90`/`start_r90`; > 135° → `start_l180`/`start_r180` (side = sign) | at `meta.exitPhase` into jog or run; stride phase set from the clip's last foot-down | ESTIMATED; F §1.3 launch 0–0.25 s |
| **Stop** | s' falls below 1.0 within 0.35 s from ≥ 2.5 (deceleration ≥ 6 m/s²) | `stop_jog_*` if the peak s' < 4.6, else `stop_sprint_*`. Foot: the one currently in swing plants (φs ∈ [0.25,0.75) → `_rf`, else `_lf`) | to idle/idle_ball | ESTIMATED; F §1.3 brake 9–11 m/s², hard stop 16–20 m/s² |
| **Plant-cut** | `flags.plant` from movement (preferred, §12 X-MOV-1), or derived: velocity heading changes > 100° within 0.20 s while s' > 0.55 × top speed | angle bucket 45/90/135/180 by \|Δheading\|, side by sign: `plant_{deg}_{l\|r}` | re-launch into run at `meta.exitPhase` | F §1.3: plant 0.2–0.3 s, decelerate to 25–35% |
| **Turn in place** | s' < 0.4 and \|facing − bodyYaw\| > 50° held for 0.08 s | `turn_90_*` (50–120°), `turn_180_*` (> 120°). The clip's yaw curve is scaled to the real Δ (yaw warp, scale 0.6–1.4) | idle | ESTIMATED; F §1.3 600–720°/s standing |
| **Pivot step** (procedural, no clip) | s' < 0.4 and 15° < \|Δ\| ≤ 50° | two Truestep re-locks: inner foot lifts 0.12 s, then outer 0.12 s; body yaw slews at 400°/s | idle | ESTIMATED |
| **Stance hip-turn** | in Lockstance, the velocity direction is > 70° behind the hip line at s' > 3.0 for > 0.15 s (or the stance flag drops while s' > 3) | `df_hipturn_l/r` (0.25 s), then run | run | D §2: 0.15 s hip-turn penalty; F §1.3: 0.2–0.3 s |
| **Land** | y went > 0.15, now ≤ 0.02 | `vy < −3.5` → `land_hard` (0.40 s); else `land_soft` (0.30 s). One-foot landings after a layup use `land_1f_r/l` | loco | ESTIMATED |

The transitions run on the **Full** layer, except for the with-ball handler. There they run on **Base**, and the Handle Stream keeps dribbling on **Upper** (G9). Truestep locks the plant foot through the whole transition.

### 3.6 Body yaw (visual facing) vs server facing
Today the root takes `facing` directly (`players.js:227-229`). In v3 the render root uses `bodyYaw`:
| Situation | bodyYaw target | Max slew | Tag |
|---|---|---|---|
| s' ≥ 0.6, free | server `facing` | walk 720°/s, jog 360°/s, run 300°/s, sprint 170°/s; faster requests become a Plant | F §1.3 (600–720 / 300–360 / 140–180) |
| Lockstance | `facing` (toward handler/man) | 540°/s | ESTIMATED |
| s' < 0.4 | held; changes only through Turn/Pivot (§3.5) | — | — |
| Full-layer clip running (move/shot/finish) | `facing` at clip start + clip yaw curve (`meta.rm` yaw) | — | — |

**Upper catch-up:** any leftover `facing − bodyYaw` up to ±35° goes into the spine twist (`spine_01` 20%, `spine_02` 35%, `spine_03` 45%). The chest and eyes turn on the first frame and the feet follow. That's the "responsive but grounded" read.

### 3.7 Defensive locomotion (Lockstance)
Driven by `flags.stance` (§8.2). Without that flag (old server), the fallback is `defending && dist(handler) < 4.5 m`.
| Clip | Authored speed | Use |
|---|---|---|
| `df_stance` (= current `defense`) | 0 | idle stance |
| `df_slide_l` / `df_slide_r` | 3.4 m/s lateral | \|φ\| 67.5–112.5° |
| `df_drop_l` / `df_drop_r` | 2.8 m/s at ±135° | drop-step diagonal slides |
| `df_back` | 2.4 m/s | stance backpedal |
| `df_press` | 1.0 m/s forward creep, hands high | \|φ\| < 67.5° or crowding |

- Slide rate clamp 0.8–1.3, so a Quickslide at 1.29× normal speed (D §2) stays in the clip.
- Above the clamp, hip-turn and run (§3.5).
- **Reversal plant:** a lateral direction reversal (φ crosses 0 from ±90 to ∓90) plays `df_wall_l/r`'s first 0.10–0.24 s at rate `lerp(1.6, 0.8, LQ/99)`. This visualises D §2's 0.10–0.24 s reversal plant, the window crossovers exploit. It needs a lateral-quickness rating (§12 X-SRV-6). Until then use `def`.

### 3.8 Lean
```
latAcc  = (v × ω) projected on bodyRight   (from the smoothed velocity/heading)
lonAcc  = d|v|/dt (smoothed)
roll    = clamp(0.6 * atan(latAcc / 9.8),  ±(8° jog | 14° sprint | 6° stance))
pitch   = clamp(0.5 * atan(lonAcc / 9.8), −8°, +10°)          // + = forward on accel
apply: pelvis 40%, spine_01 20%, spine_02 20%, spine_03 20%; spring ω = 12/s, ζ = 1
```
The values are ESTIMATED. Lean is disabled during Full clips that author their own lean (moves, shots), weight `1 − wF·meta.ownLean`.

---

## 4. Clip set (built on the existing rig, `blender/player_anims.py`)

### 4.1 Conventions
- **IN-PLACE** as in CONTRACT §2: `root` never translates. The intended body displacement is exported as **root-motion metadata** `rm` (t, dx, dz, dyaw at 20 Hz in clip space; +z = forward). Stance feet in transition and move clips slide backwards at exactly `−d(rm)/dt`, the same trick the `Gait` class uses today (`player_anims.py:632-680`). That keeps the bake skate check valid.
- **Mirroring.** We author `_r` only. `_l` is generated at bake by mirroring the pose description (§10.2). For ball clips the suffix means **the ball hand at the start**. For directional clips it means **the side moved toward**.
- **Masks** are written into the GLB by channel stripping: upper clips carry only upper-bone channels.
- **Packs.** `core` loads before the lobby closes. `ext` is lazy-loaded after tip-off, with fallbacks (§4.8).
- All lengths are whole 1/100 s frames (`FPS = 100`, `player_anims.py:54`).
- Durations tagged H/F/D are ESTIMATED in the research docs. Our numbers follow those tables.

### 4.2 Locomotion and transitions (pack `core` unless noted)
| Clip | Len | Loop | Mask | Mirror | Notes |
|---|---|---|---|---|---|
| `idle` | 2.00 | ✓ | full | — | existing |
| `idle_b` | 3.00 | ✓ | full | — | weight shift, shorts tug at 1.6 s, look-around |
| `idle_tired` (ext) | 2.40 | ✓ | full | — | hands on knees; used when stamina < 0.25 at a dead ball |
| `walk_f` | 1.10 | ✓ | full | — | 1.5 m/s, sync lfd 0 / rfd 0.55 |
| `walk_l` / `walk_r` | 1.10 | ✓ | full | ✓ | 1.2 m/s side-step walk |
| `walk_b` | 1.20 | ✓ | full | — | 1.2 m/s |
| `jog_f` | 0.84 | ✓ | full | — | 3.0 m/s |
| `jog_fl` / `jog_fr` | 0.84 | ✓ | full | ✓ | 3.0 m/s at 45°, hips open 25° |
| `jog_l` / `jog_r` | 0.80 | ✓ | full | ✓ | 2.8 m/s crossover-step strafe |
| `jog_bl` / `jog_br` | 0.80 | ✓ | full | ✓ | 2.6 m/s back-diagonal |
| `jog_b` | 0.80 | ✓ | full | — | 2.6 m/s backpedal, torso upright, heels light |
| `run_f` | 0.72 | ✓ | full | — | = existing `run` (4.6 m/s) |
| `sprint_f` | 0.60 | ✓ | full | — | = existing `sprint` (7.1 m/s) |
| `start_f` | 0.40 | | full | — | rm 0→3.2 m/s; first push 0.08 s; exit phase 0.5 |
| `start_l90` / `start_r90` | 0.45 | | full | ✓ | step-out with the inside foot, 90° yaw by 0.30 s |
| `start_l180` / `start_r180` | 0.55 | | full | ✓ | pivot on the ball of the inside foot, 180° by 0.38 s |
| `stop_jog_lf` / `_rf` | 0.45 | | full | ✓ | 3.0→0 with 2 steps; plant at 0.10 s |
| `stop_sprint_lf` / `_rf` | 0.60 | | full | ✓ | 7→0, deep knee bend, arms counter-swing; plant at 0.12 s |
| `plant_45_l` / `_r` | 0.22 | | full | ✓ | run→run; outside-foot plant at 0.06 s |
| `plant_90_l` / `_r` | 0.26 | | full | ✓ | decelerate to 30%, re-launch (F §1.3) |
| `plant_135_l` / `_r` | 0.30 | | full | ✓ | |
| `plant_180_l` / `_r` | 0.34 | | full | ✓ | jump-stop style, two-foot plant 0.10–0.20 s |
| `turn_90_l` / `_r` | 0.45 | | full | ✓ | two steps, yaw curve 90° |
| `turn_180_l` / `_r` | 0.60 | | full | ✓ | three steps |
| `air` | 0.60 | | full | — | sampled by vertical velocity (§5.4), not by time |
| `land_soft` | 0.30 | | full | — | two-foot, pelvis dip 0.08 m |
| `land_hard` | 0.40 | | full | — | dip 0.14 m, arms out |
| `land_1f_r` / `_l` | 0.30 | | full | ✓ | after one-foot finishes |

### 4.3 Handle Stream (ball) — upper mask unless noted
Bounce markers: ball in hand at normalised phase 0 and 0.5, on the floor at 0.25 and 0.75. Hold half-width w = 0.06 of a bounce period (MEASURED `player_anims.py:798`).
| Clip | Len | Loop | Mask | Mirror | Bounce period | Notes |
|---|---|---|---|---|---|---|
| `hs_stand_r` | 0.96 | ✓ | upper | ✓ | 0.48 | relaxed stand dribble, off arm guarding |
| `hs_live_r` | 0.56 | ✓ | upper | ✓ | 0.28 | low, quick, shoulder turned in; when a defender is < 2.0 m |
| `hs_walk_r` | 0.84 | ✓ | upper | ✓ | 0.42 | |
| `hs_jog_r` | 0.72 | ✓ | upper | ✓ | 0.36 | |
| `hs_run_r` | 0.72 | ✓ | upper | ✓ | 0.36 | ball pushed ahead 0.45 m |
| `hs_sprint_r` | 0.60 | ✓ | upper | ✓ | 0.30 | push dribble 0.9 m ahead (from existing `sprint_ball`) |
| `hs_protect_r` (Hip Tuck) | 0.30 | | full | ✓ | — | tuck to the hip, lead shoulder rotates 35° into the defender; 0.25 s tuck (H §1.6) |
| `hs_armbar_r` (Arm Bar) | 1.00 | ✓ | upper | ✓ | 0.50 | off forearm out at chest height |
| `hs_pickup_r` | 0.30 | | upper | ✓ | — | dribble → two-hand pocket |
| `hs_triple` | 1.20 | ✓ | full | — | — | triple-threat hold, ball at right hip, weight on the pivot foot |
| `hs_switch_r` | 0.28 | | upper | ✓ | — | silent hand switch at a floor contact; used only to reconcile the hand (§6.4) |

### 4.4 Dribble moves (full body with rm; `_r` = ball in the right hand at the start)
Columns: **Len** = duration at 1.0× (H §1.4 ESTIMATED). **Br** = branch window as a fraction of length, used for chains (H §1.4: 55–85%). **Shot** = earliest shot/pass start (H §1.4: 40%). **Hand end** = ball hand at the end. **Legs**: `own` = the clip drives the legs; `loco` = Base legs run underneath when s' > 2.5 (Breakaways at speed).
| Clip | Len | Br | Shot | Hand end | Legs | Body | Ankle check at |
|---|---|---|---|---|---|---|---|
| `mv_hesi_r` | 0.40 | .55–.85 | .40 | r | own | rise up, eyes to the rim, ball high-hip; s' drops to 40% | — |
| `mv_inout_r` | 0.40 | .55–.85 | .40 | r | own | ball pushed to the middle, then back out; shoulder fake | 0.18 s |
| `mv_cross_r` | 0.45 | .55–.85 | .40 | **l** | own | low cross under the knees, lateral push-off with the right foot | 0.20 s |
| `mv_btl_r` | 0.50 | .55–.85 | .40 | **l** | own | between the legs front→back, left foot forward | 0.22 s |
| `mv_btb_r` | 0.55 | .55–.85 | .40 | **l** | own | behind the back, hips open | 0.25 s |
| `mv_spin_r` | 0.75 | .65–.85 | .60 | r | own | reverse pivot on the left foot, ball pulled tight; strip-vulnerable 0.10–0.40 s (F §1.6) | 0.35 s |
| `mv_halfspin_r` | 0.50 | .55–.85 | .40 | r | own | 180° fake spin, back the other way | 0.22 s |
| `mv_stepback_r` | 0.60 | .55–.85 | .42 (into a jumper) | r→pocket | own | push-off hop back 0.9 m (rm), two-foot land at 0.25 s | 0.25 s |
| `mv_snatchback_r` | 0.55 | .55–.85 | .45 | r | own | moving: snatch the ball back while sliding back 1.2 m | 0.25 s |
| `mv_rock_r` (Feel-Out beat) | 0.35 | .30–1.0 | .40 | r | own | in-and-out rock, starts and ends in `hs_live` pose (loopable); next beat accepted 0.12–0.25 s before the end (F §1.6) | — |
| `mv_rock_x_r` | 0.35 | .30–1.0 | .40 | **l** | own | rock with a between-legs switch | — |
| `mv_jab_r` | 0.40 | .50–.85 | .45 | pocket | own | triple-threat jab, right foot 0.35 m | — |
| `mv_rip_r` | 0.45 | .55–.85 | .45 | r | own | rip-through from triple threat into a first dribble | — |
| `bk_cross_r` | 0.45 | .55–.85 | .40 | **l** | loco | escape cross at speed, lateral rm 1.0 m | 0.20 s |
| `bk_btl_r` | 0.50 | .55–.85 | .40 | **l** | loco | | 0.22 s |
| `bk_btb_r` | 0.50 | .55–.85 | .40 | **l** | loco | behind-back launch | 0.22 s |
| `bk_hesi_r` | 0.45 | .55–.85 | .40 | r | loco | decelerate to 55%, then burst (+8% for 0.4 s is gameplay, F §1.3) | — |
| `bk_spin_r` | 0.70 | .65–.85 | .60 | r | own | | 0.32 s |

Stick-speed scaling (H §1.4: 0.85×/1.0×/1.15×, SOURCED that it exists) needs no animation data. The server's `actionU` advances faster or slower, and the time warp (§7.2) follows it.

### 4.5 Shots (right-handed shooter; lefty = mirrored set, §12 X-SRV-8)
`ev` = event times in seconds. `set` is the set point and `rel` is the ball release.
| Clip | Len | ev | Notes |
|---|---|---|---|
| `sh_set_a` | 1.10 | dip 0–0.15, set 0.50, rel 0.56 | existing `jumpshot`, retimed release 0.55→0.56 |
| `sh_set_b` | 1.10 | set 0.46, rel 0.52 | high set, quick push (style variant) |
| `sh_set_c` | 1.10 | set 0.52, rel 0.58 | lower set, flick (style variant) |
| `sh_quick` | 0.90 | no dip, set 0.32, rel 0.38 | no-dip catch-and-shoot, 180 ms faster (S §1.4, SOURCED https://www.nba2klab.com/videos/nba-2k26-how-to-shoot) |
| `sh_pullup_fr` / `sh_pullup_fl` | 1.05 | gather 0–0.18 from the right/left dribble hand, set 0.48, rel 0.54 | 1-2 step stop; `_fl` is authored, not mirrored, because the shooting hand stays right |
| `sh_fade` | 1.15 | set 0.50, rel 0.58 | lean back 14°, drift 0.5 m (rm) |
| `sh_hop` | 0.45 | land 0.30 | hop gather into `sh_set_*` at its 0.15 s mark |
| `sh_pump` | 0.45 | top 0.22 | pump fake; branch .45–1.0 into any shot, drive or `mv_*` (Bailout) |
| `sh_hook_r` / `sh_hook_l` | 1.00 | rel 0.55 | post hook, mirrored |
| `sh_postfade` | 1.15 | rel 0.60 | one-leg post fade |
| `ft_routine` (ext) | 1.40 | bounces 0.35, 0.80 | pre-shot routine, skipped when the shooting area says so |
| `sh_ft` | 1.60 | set 0.90, rel 1.00 | existing `freethrow` |

**Set-point "loaded hover" instead of a freeze (G15).**
- While the shoot input is held past `set − 0.06`, clip time maps meter progress `m ∈ [0, sweet]` onto `[0, set]` with an ease-out. Past `set − 0.06` it oscillates inside `[set − 0.06, set]` with a 0.18 s sine.
- An additive `breath`/forearm micro-cock layer of ±2° runs on top.
- The release plays from `set` at 1.0× when the server reports release.
- The shooting area owns the timing window. Animation exports `ev.set`/`ev.rel` so that the window centre is placed exactly at the visible push (S §1.1: release judged against an ideal frame inside the animation).

### 4.6 Finishes and dunks (Finish Families; `_r` = ball hand at the gather)
| Clip | Len | ev | Take-off | Notes |
|---|---|---|---|---|
| `fn_gather_r` | 0.40 | steps at 0.10 (L) and 0.30 (R) | — | two-step gather; step lengths 1.0–1.4 m (F §1.7). It is warped to the real gather distance by playback rate and stride scale 0.8–1.2 |
| `fn_layup_r` | 0.90 | off 0.22, rel 0.55 | 1-foot | existing `layup` |
| `fn_reverse_r` | 1.00 | off 0.22, rel 0.62 | 1-foot | under the rim, finishes on the far side |
| `fn_floater_r` | 0.80 | off 0.18, rel 0.45 (~85% of apex, F §1.7) | 1/2-foot | take-off 2.5–4.5 m from the rim |
| `fn_scoop_r` | 0.90 | rel 0.52 | 1-foot | underhand |
| `fn_euro_r` | 0.60 | step1 0.15 (0.9 m lateral), step2 0.40 | — | replaces `eurostep` (0.7 → 0.6; F §1.7 0.5–0.6 s). Drag Gather = rate 0.7 |
| `fn_hop_r` | 0.50 | two-foot land 0.30 | — | hop step 0.9–1.2 m |
| `fn_spin_r` | 0.60 | pivot 0.25 | — | spin gather into a layup |
| `fn_cradle_r` | 0.90 | rel 0.56 | 1-foot | ball cradled away from the contest |
| `fn_switch_r` | 0.90 | switch 0.40, rel 0.62 (left hand) | 1-foot | mid-air hand switch |
| `dk_2h` | 1.00 | slam 0.60, hang 0.60–0.85 | 2-foot | existing `dunk` |
| `dk_1h_r` | 1.00 | slam 0.58 | 1-foot | |
| `dk_tomahawk_r` (ext) | 1.10 | slam 0.64 | 2-foot | flashy |
| `dk_stand` | 0.90 | slam 0.52 | 2-foot, standing | bigs under the rim |
| `dk_hang_r` (ext) | 0.60 | ✓ loop | — | rim hang while the server holds y |
| `dk_oop_2h` | 1.00 | catch 0.35, slam 0.60 | 2-foot | existing `alleyoop` |
| `dk_oop_1h_r` | 1.00 | catch 0.33, slam 0.58 | 1-foot | |
| `dk_putback` | 0.80 | catch 0.20, slam 0.45 | 2-foot | |
| `rb_tip_r` | 0.60 | touch 0.30 | 2-foot | tip-in / tip-out |

**Rim reach (G13, G17).** Between `ev.slam − 0.15` and `ev.slam + 0.05`, Hand Reach (§6.3) pulls the slamming hand(s) toward the rim front: `rimCenter + dirToPlayer·0.20, y = 3.10`. The ball is parented to the palm (not the `ball` bone) from catch/gather until the slam. With the server's dunk end radius of 0.45 m (`game.js:848`), the IK reach needed is ≤ 0.30 m. The test asserts the hand–rim distance is ≤ 0.08 m at `ev.slam`.

### 4.7 Passes, catches, defense, boards, post, screens, contact, game flow
| Group | Clips (len s; `*` = mirrored pair; ext = lazy pack) |
|---|---|
| Passes | `ps_chest` 0.40 (existing; rel 0.20) · `ps_bounce` 0.45 (rel 0.22) · `ps_overhead` 0.50 (rel 0.26) · `ps_push_r*` 0.35 one-hand off the dribble (rel 0.14) · `ps_lob_r*` 0.50 (rel 0.28) · `ps_wrap_r*` ext 0.50 · `ps_btb_r*` ext 0.45 · `ps_jump` 0.70 (rel 0.42) · `ps_handoff_r*` 0.50 · `ib_hold` 1.20 loop (inbounder, ball overhead) · `ib_pass` 0.50 |
| Catches (upper unless noted) | `ct_chest` 0.25 · `ct_high` 0.30 · `ct_low` 0.30 · `ct_move` 0.25 (over jog/run legs) · `ct_dip` 0.30 full (catch → shot pocket; the first 0.15 s of `sh_set` is skipped when used) |
| Lockstance & actions | `df_stance` 1.2 loop (existing `defense`) · `df_press` 1.0 loop · `df_slide_l*` 0.50 loop · `df_drop_l*` 0.55 loop · `df_back` 0.60 loop · `df_hipturn_l*` 0.25 · `df_wall_l*` 0.22 (Wall Step 0.9 m, D §3) · `df_lunge_l*` 0.34 (1.5 m) · `df_closeout` 0.60 (3 chop steps, arms rising) · `df_hands` 0.60 loop **upper** (Hands High) · `df_contest` 0.80 (jump contest) · `df_vert` 0.80 (Wall Up, straight up, arms vertical) · `df_block_r*` 0.90 (existing `block` → hand split) · `df_chase_r*` 1.00 (chase-down from behind) · `df_swipe_r*` 0.40 (existing `steal`) · `df_overreach_r*` ext 0.55 (missed swipe, drops out of stance) · `df_lanejump_r*` 0.50 · `df_deny_r*` 1.0 loop (arm in the lane) · `df_help` 1.2 loop (open "pistols" stance) · `df_charge` 0.40 (plant, arms crossed) · `df_charge_fall` 1.20 · `df_anchor` 0.9 loop (post defense) · `df_pullchair_r*` ext 0.50 |
| Boards | `rb_seal` 0.80 loop (box-out: butt low, arms wide, back to the man) · `rb_seal_l*` 0.60 loop (seal shuffle) · `rb_swim_r*` 0.35 · `rb_2h` 0.90 (existing `rebound`) · `rb_1h_r*` 0.90 · `rb_land_chin` 0.50 |
| Post | `po_stance_r*` 1.0 loop · `po_backdown_r*` 0.90 loop (one bump per cycle, contact at 0.30) · `po_dropstep_r*` 0.60 · `po_spin_r*` 0.70 · `po_hop_r*` 0.50 · `po_shimmy_r*` 0.50 · `po_faceup_r*` 0.40 |
| Screens | `sc_set` 0.35 · `sc_hold` 1.0 loop (feet wide, arms crossed low) · `sc_roll_l*` 0.40 · `sc_pop` 0.40 · `sc_slip` 0.30 · `sc_turn45_l*` 0.20 (screen angle tap) |
| Off-ball (upper) | `ob_call_r*` 0.80 (hand up for the ball) · `ob_clap` 0.60 · `ob_point_r*` 0.60 |
| Bodywork (contact) | `cx_flinch_f/b/l/r` 0.20 **additive** · `cx_bump_f/b/l/r` 0.30 · `cx_stagger_f/b/l/r` 0.45 · `cx_hipride_l*` 1.0 loop (the defender trapped on the hip) · `cx_airbump` 0.30 **additive** (pelvis tilt 1–3°, arm swing; F §1.8) · `cx_fall_back` 1.20 · `cx_getup` 0.90 · `cx_freeze` 0.45 (Freeze: weight caught on the wrong foot; H §9.2 0.35–0.55 s) · `cx_drop` 1.40 (Drop: = existing `stumble`, extended with recovery; H §9.2 1.2–1.6 s) · `cx_fumble_r*` 0.50 |
| Game flow (ext) | `gf_jump_center` 1.20 (jump-ball jumper, tap at 0.55) · `gf_jump_ring` 1.6 loop (others on the circle) · `gf_lane` 2.0 loop (FT lane, hands on knees) · `gf_wait` 2.0 loop (hands on hips) · `gf_hi5_r*` 0.80 (contact 0.35) · `gf_chestbump` 1.00 (contact 0.45) · `gf_flex` 2.0 loop (existing `celebrate`) · `gf_skypoint` 1.6 · `gf_shimmy` 1.4 · `gf_wings` 1.6 (arms-out glide) · `gf_dejected` 2.4 loop · `gf_foul_ack` 1.0 (raised hand) · `gf_palms` 1.2 (palms up at the call) |

**Count:** about 115 authored clips, about 190 after mirroring. Bytes are estimated from the MEASURED ~10.6 KB per full-body clip: upper-only clips are about 45% of that, and int16 rotation quantisation saves about 40% (§10.4). **core ≈ 0.9–1.1 MB, ext ≈ 0.5–0.7 MB** (budgets: core ≤ 1.3 MB, ext ≤ 0.9 MB, ESTIMATED).

### 4.8 Fallbacks (keeps the game working while packs load or clips are missing)
`ClipBank.resolve` walks this chain:
1. the exact name;
2. the same base with the other hand, played mirrored at runtime: negate the quaternion x/w-pairs and swap `_l`/`_r` tracks. This costs about 5 µs per clip and is used only for fallback;
3. the family default: `mv_* → mv_cross_r`, `bk_* → bk_cross_r`, `fn_* → fn_layup_r`, `dk_* → dk_2h`, `sh_* → sh_set_a`, `ps_* → ps_chest`, `df_* → df_stance`, `cx_*` → `cx_flinch_*` additive or none, `gf_* → idle`;
4. the legacy v2 names (`run`, `jumpshot`, …) as an alias table, so v2 assets still load.

Each fallback logs `warnOnce`.

---

## 5. State machine

### 5.1 Top-level states and priorities
`MotionDeck` keeps exactly one **top state**, plus optional **upper overlays** and **additives**. Higher priority wins. A lower-priority request during a higher-priority state is queued only if it is listed as "buffered".
| Pri | State | Entered by | Layer | Exit |
|---|---|---|---|---|
| 1 | `REACT_HEAVY` (`cx_drop`, `cx_fall_back`, `df_charge_fall`, `cx_getup`) | animKey `drop`/`fall`/`charge_fall` | Full | clip end → `cx_getup` (if falling) → LOCO |
| 2 | `FINISH` (gather → air → release → land) | animKey in finish/dunk set | Full | land → LOCO (`land_*`) |
| 3 | `SHOT` | animKey in shot set | Full | release + follow-through → land → LOCO; Bailout → MOVE/LOCO |
| 4 | `REACT` (`cx_bump`, `cx_stagger`, `cx_freeze`, `cx_fumble`) | contact event / animKey | Full; bump = upper + Base legs if s' > 1.5 | clip end |
| 5 | `MOVE` (`mv_*`, `bk_*`, `hs_protect`, `hs_pickup`, `sh_pump`) | animKey | Full (legs per `meta.legs`) | end → LOCO; branch → MOVE / SHOT / PASS |
| 6 | `DEFACT` (`df_wall`, `df_lunge`, `df_contest`, `df_vert`, `df_block`, `df_chase`, `df_swipe`, `df_lanejump`, `df_closeout`, `df_charge`) | animKey | Full | end → STANCE/LOCO |
| 7 | `PASS` | animKey `pass_*` | standing: Full; moving: Upper over Base | end |
| 8 | `BOARD` (`rb_*`), `POST` (`po_*`), `SCREEN` (`sc_*`) | animKey or flags | Full | flag drop |
| 9 | `FLOW` (`gf_*`, `ib_*`, `ft_routine`) | animKey or phase | Full | phase change |
| 10 | `TRANSITION` (start/stop/plant/turn/land/hip-turn) | kinematics (§3.5) | Full or Base | clip end / `exitPhase` |
| 11 | `STANCE` | `flags.stance` | Base | flag drop |
| 12 | `LOCO` | default | Base (+ Upper Handle Stream if `hasBall`) | — |

**Upper overlays** (independent of the top state, only while that state allows Upper): `CATCH` (`ct_*`), `HANDS` (`df_hands` when `flags.handsUp`), `CALL` (`ob_*`), `ARMBAR` (`flags.armbar`), `DENY` (the `df_deny` arm when `flags.deny`).
**Additives** run on top of everything: `cx_flinch_*`, `cx_airbump`, the landing dip, breathing.

### 5.2 Transition rules (exact)
1. **New discrete anim.** `animSeq` changed, or `animKey` changed to a non-`none` key.
   - Resolve the clip (§5.3) and compare priorities.
   - If the new priority ≤ current (numerically), switch immediately with the half-life from §2.2.
   - Otherwise ignore it. The server shouldn't send it, and this case is logged.
2. **Same clip again** (`animSeq` changed, key unchanged): restart at t = 0 with an inertialized switch. This replaces the `actionU + 0.25 < lastU` heuristic in `players.js:254-256` (G11).
3. **Bailout / cancel.** The server switches key mid-clip, for example `pullup → jab` or `stepback → drive`. This is a normal switch with half-life 0.05.
4. **Chain inside a branch window.** Identical to rule 3, half-life 0.05. Branch timing itself is gameplay (server, `MOVE_DEFS`). The client never gates it.
5. **End of a one-shot** (local clip time ≥ len and no new key): return to the pre-action base (STANCE if `flags.stance`, else LOCO). Run kinematic transition checks on the same frame, so a move ending at speed lands straight in run with the right phase. `meta.exitPhase` sets `φs` so the next foot-down matches the clip's last foot-down.
6. **Kinematic transitions** (§3.5) fire only in LOCO/STANCE, or as the "end of TRANSITION" check.
7. **Airborne without a key** (y > 0.15 and no FINISH/SHOT/DEFACT/BOARD): go to `AIR` (§5.4). This replaces the frozen-rebound behaviour (G18).
8. **Dead ball and phases:**

   | Phase / condition | Behaviour |
   |---|---|
   | `ph ∈ {pregame, break}` | FLOW with `gf_wait` / `idle_b` / `idle_tired` by stamina |
   | `ph == 'ft'` | non-shooters get `gf_lane` if on a lane spot (1.8 ≤ \|z\| ≤ 3.0 and 9.0 ≤ \|x\| ≤ 12.4 on the shooting end), else `gf_wait` |
   | jump ball | `gf_jump_center` / `gf_jump_ring` by animKey `jumpball` (§12) |

### 5.3 animKey → clip resolution
```
clipFor(key, ctx):
  base   = KEY_TABLE[key].clip                   // e.g. 'cross' → 'mv_cross'
  hand   = KEY_TABLE[key].handed ? (ctx.ballHand == 'l' ? '_l' : '_r') : ''
  side   = KEY_TABLE[key].sided  ? (ctx.flags.side ? '_l' : '_r') : ''
  vars   = KEY_TABLE[key].variants               // e.g. sh_set: ['a','b','c'] by player style
  v      = KEY_TABLE[key].style ? style(ctx.id) : hash32(ctx.id*131 + ctx.animSeq) % vars.length
  return resolve(base + (vars ? '_' + vars[v] : '') + hand + side)
```
- Cosmetic variants are hashed from `(id, animSeq)`, so every client and every replay picks the same one, and no variant field is sent.
- Style variants (jumper base a/b/c, run arm-swing amplitude) come from `style(id)` = `hash01(id·977)` bucketed. Today these are cosmetic only.
- **Bounce Profile** (H §2) sets the Handle Stream period:

  | Profile | Base period (s) | Condition |
  |---|---|---|
  | Anchor | 0.30 | — |
  | Steady | 0.27 | — |
  | Glide | 0.25 | — |
  | Snap | 0.23 | — |
  | Livewire | 0.21 | — |

  It is chosen from the roster (`role`, `ratings.speed`, and `handle` if added, §12 X-SRV-6). The `hs_*` playback rate = authored period / profile period, clamped 0.8–1.3.

### 5.4 AIR state (generic jumps)
- `vy` = smoothed dy/dt of the interpolated y, using a spring at ω = 20.
- Sample the `air` clip at `t = 0.30 − 0.30·clamp(vy / 4.5, −1, 1)`: rise tuck at 0, apex at 0.30, legs reaching down at 0.60.
- Hands come from the context: a contest/board key keeps its own clip, and otherwise the arms balance.
- Landing → `land_soft` / `land_hard` by impact `vy`.

### 5.5 Time sources (determinism and replays)
| Clip kind | Clock | Why |
|---|---|---|
| Server-timed one-shots (moves, shots, finishes, passes, DEFACT, REACT, BOARD actions) | **time warp** toward `animU × len` (§7.2) | identical on every client and in replays |
| Shots while held | meter mapping (§4.5) | |
| Loops (locomotion, stance, Handle Stream, seal, post, flow) | per-player phase clocks seeded from `hash01(id)`, advanced by `animDt` | replays run the same deterministic integrator from the same snapshots. The phase is reset to `hash01(id ⊕ animSeq)` at each FLOW entry, so `celebrate` replays identically (G32) |
| Kinematic transitions | started by thresholds on replayed snapshots | deterministic given the same snapshot stream |

---

## 6. Procedural overlays

### 6.1 Truestep (foot lock + two-bone leg IK)
Data: `anims.json` `contacts.l/r = [[t0,t1],...]` per clip, computed at bake (§10.3). At runtime a foot is **in contact** when the contact-weighted sum over active base/full clips is ≥ 0.5.

```
per foot f, per frame (after the layers are merged, before skinning):
  A  = clip ankle world position (FK of the merged pose)
  if contact starts:  lock.pos = (A.x, ankleRestHeight*k, A.z); lock.yaw = clip foot yaw; lock.w = 0 → 1 over 0.06 s
  if in contact:      target = lock.pos; drift = |A.xz − lock.pos.xz|
                      if drift > 0.13 m: release (force-relock next contact)       // F §1.4: 12–15 cm cap
  if contact ends:    lock.w → 0 over 0.10 s                                         // F §1.4: 0.08–0.12 s
  goal = lerp(A, target, lock.w * tierWeight * stateWeight)
  solve two-bone (thigh, calf) analytically:
      L1 = |hip−knee|, L2 = |knee−ankle|, d = clamp(|goal−hip|, |L1−L2|+1e-3, (L1+L2)*0.999)
      knee angle by the law of cosines; the bend plane keeps the clip's knee direction (pole = clip knee − projection)
  foot rotation: keep the clip foot local rotation, then yaw-correct toward lock.yaw (50%) and
                 pitch so the sole stays flat while contact weight > 0.8
pelvis drop: deficit = max over feet of (|goal−hip| − 0.995*(L1+L2)), clamp 0..0.06 m → pelvis.y −= deficit   // F §1.4 ≤ 6 cm
floor guard: if not in contact and toe/heel y < 0 → raise the foot goal to y = 0 (no floor penetration)
```
- `stateWeight`:

  | State | stateWeight |
  |---|---|
  | LOCO, STANCE, TRANSITION | 1.0 |
  | MOVE with `legs = own` | 1.0 |
  | MOVE with `legs = loco` | 0.8 |
  | SHOT/FINISH while on the ground | 1.0 |
  | AIR | 0 |
  | REACT | 0.6 |
  | FLOW | 1.0 |

- **Why it works with a server-owned position.** The body is translated by the server, and the clip's stance foot moves backward at the authored speed × rate. When rate-matched (§3.2) the residual is near zero, so the lock only hides the remaining ±10% plus all the turning. While `bodyYaw` slews with planted feet, the lock keeps the feet planted and the legs twist (G3, G4). Past the 0.13 m drift cap, the pivot-step logic (§3.5) re-steps.

### 6.2 Gaze (head, neck, chest)
Target selection, with priority from top to bottom:
| Who | Target |
|---|---|
| shooter / finisher | rim (`attackX(side)`, 3.05, 0), as today |
| catching (ball in flight to me) | ball |
| passer (from 0.15 s before release, local, or `pass` animKey) | receiver chest |
| ball handler, defender within 1.8 m | defender pelvis + 0.4 m (sizing him up) |
| ball handler, free | scan: rim 60% / strong-side wing 20% / weak side 20% of the time, 1.2–2.0 s dwell (hash-seeded) |
| on-ball defender (`flags.stance`, guarding the handler) | handler's belly (y = 1.0·k) — not the ball |
| off-ball defender | head → ball; chest → own man (`gazeMan`), split posture |
| off-ball offense | ball; cutters → ball after the plant |
| rebounders after a shot | ball |
| dead ball | ball, or the scorer during celebrations |

Limits and dynamics (ESTIMATED):
- yaw ±75° total, split neck 40% / head 60%;
- above 45° yaw, `spine_03` takes 25% (max 20°);
- pitch −35° to +40°;
- outside ±110° the target is dropped, and the head eases back to forward over 0.3 s instead of snapping (replaces `players.js:359`);
- dynamics: critically damped spring, ω = 10/s. When the target jumps more than 30°, use ω = 18/s for 0.15 s (a saccade);
- weight 0.35 during Full clips that author their own head (shots/finishes keep 1.0 toward the rim; the clip head is stabilised already).

### 6.3 Hand Reach (two-bone arm IK)
Same analytic solver on `upperarm`→`lowerarm`. The pole comes from the clip elbow. The hand rotation stays as the clip's, aimed by ≤ 25° toward the target.
| Use | Window | Target | Max blend |
|---|---|---|---|
| Catch | from 0.20 s before the predicted catch time (ball pos + vel) to the catch; holds through the `ct_*` contact; release 0.10 s | ball centre − palm normal × (0.12 + 0.022) | 1.0 |
| Dribble contact | `|dribblePhase − 0/0.5| < w` | ball top (Handle Stream ball, §6.4) | 1.0 (upper tiers only) |
| Rim (slam / hang) | `ev.slam − 0.15` … `ev.slam + 0.05`; hang: whole loop | rim front, `y = 3.10` | 1.0 |
| Contest (Hands High / Rise) | while `flags.handsUp` or contest key, shooter within 1.4 m | shooter ball pos + 0.20 m toward the defender, clamped to reach | 0.6 |
| Swipe | `df_swipe` active frames 0.08–0.20 s (D §6: active 120 ms from 80 ms) | ball if within reach + 0.15 m | 0.7 |
| Rebound | `rb_*` secure time ± 0.12 s | ball | 1.0 |
| Loose ball / fumble | `cx_fumble` 0.15–0.40 s | ball | 0.8 |

### 6.4 Handle Stream ball model (ball–hand sync, G12/G13)
- Separate **dribble phase** `φd` in bounces (0 = in hand, 0.5 = floor):
  ```
  φd += dt / period(profile, gait, live)
  ```
  - `period` blends the `hs_*` clip periods by the same gait weights as the legs.
  - `live` = a defender within 2.0 m → `hs_live`.
- **Soft lock to the stride** at jog and above: nudge the `φd` rate by ≤ ±15% so floor contact lands within ±0.04 of the opposite foot's down marker. This converges in about 2 bounces.
- **Ball position:**
  - the horizontal position comes from the weighted Upper-layer `ball` bone positions. All `hs_*` clips share phase markers, so the blend is valid;
  - the **vertical** position is re-synthesised so it always forms a true bounce through the floor:
    ```
    s = 1 − 2·|frac(φd) − 0.5|              // 0 in hand (φd = 0), 1 on the floor (φd = 0.5)
    y = yHand − (yHand − BALL_R)·s²          // same gravity-like profile as Dribble.ball (player_anims.py:601-603)
    ```
  - `yHand` is the blended clip ball-top height. Result: the ball can no longer float between two dribble clips during a blend.
- **Hand switching:** the `ballHand` state comes from the server flag, and moves change it per `meta.hand.end`.
  - If the flag and the visual hand disagree for more than 0.15 s (cancelled move, reconnect), play `hs_switch_*` at the next floor contact.
- `bounced` (used for the bounce sfx, `main.js:372`) fires exactly when `frac(φd)` crosses 0.5. This replaces the bone-velocity detector at `players.js:338-344`.
- **Footstrike events** (`onFootstrike(side, speed)`) fire when a contact starts. `main.js` can drive shoe squeaks from them (§12 X-CLI-4).

### 6.5 Flinch and additives
- `cx_flinch_*` comes from contact tier 1 (closing speed < 1.2 m/s, F §1.8). It is additive at weight 1 for 0.20 s, direction relative to body yaw.
- `cx_airbump` is used for mid-air contact.
- Landing dip: pelvis −(0.03 + 0.02·|vy|) m, clamped to 0.14, with a spring ω = 14.
- Breathing: `spine_03` pitch ±1° at 0.3 Hz, raised to 0.6 Hz and ±2° when stamina < 0.4.

---

## 7. Responsiveness and networking

### 7.1 Snapshot fields (see §8 for the protocol)
Each player row gains `animKey`, `animFlags` and `animSeq`. `actionU` is kept and means "progress of the current animKey".

### 7.2 Time warp for server-timed clips
```
on new anim (seq change): tLocal = animU*len (+ predicted lead if local); rate = 1
each frame: target = animU_interp * len  (animU interpolated between snapshots, as main.js:312 does now)
            err = target − tLocal
            if err > 0.12 s: tLocal = target (forward jump, inertialized halfLife 0.04)
            else rate = clamp(1 + err*4, 0.85, 1.15)
            tLocal += dt*rate              // never moves backwards
```
Effect: no 20 Hz stair-stepping and no backward pops. Every client stays within about 30 ms of the server timeline.

### 7.3 Local anticipation (G29)
- The local player's predicted inputs already exist in `predict.js`. On the press frame, `main.js` calls `view.predict(key, flags)` (§12 X-CLI-2) with the key that the shared deterministic rules imply (`shotType()` already shared; `MOVE_DEFS` gesture → key once handling ships it).
- The Deck starts that clip **at once**, with `seq = pending`.
- When a snapshot arrives with a new `animSeq` and the same key within 300 ms, the Deck **adopts** it. There is no restart; the time warp absorbs the offset.
- If the server sends a different key, or nothing, within 300 ms, the Deck switches to the server's state (inertialized, half-life 0.06). The visible cost of a misprediction is one short blend.
- The rule (F §1.6, ESTIMATED): the first visible pose change happens ≤ 1 render frame after the input. Test T6 measures it.

---

## 8. Protocol and contract changes (requests to SERVER/CONTRACT owners)

### 8.1 Snapshot row (CONTRACT §5)
`p:[[id,x,z,y,vx,vz,facing,pstate,stamina,shootHold,lastSeq,actionU,actionIdx, animKey, animFlags, animSeq], ...]`
- `animKey`: index into `ANIM_KEYS` (shared/constants.js, §8.3). `0 = none`.
- `animFlags`: integer bitfield (§8.2).
- `animSeq`: 0–255, incremented (mod 256) every time the server starts a discrete anim for that player, including a repeat of the same key.
- `actionIdx` stays for one release (legacy clients), then is removed.
- Bandwidth: about 3 small ints × 10 players × 20 Hz, roughly 1–1.5 KB/s of JSON (ESTIMATED).

### 8.2 `animFlags` bits
| Bit | Name | Meaning |
|---|---|---|
| 0 | `ballL` | ball in the left hand (0 = right). Valid when the player holds the ball |
| 1 | `side` | direction/hand selector for sided keys (wall/lunge/hipturn/swim/roll/swipe hand/pull-chair): 1 = left |
| 2 | `stance` | Lockstance held (user LT or AI on-ball/man defense within 4.5 m) |
| 3 | `handsUp` | Hands High |
| 4 | `seal` | boxing out |
| 5 | `post` | in post (offense: Seal/Grind; defense: Anchor) |
| 6 | `screen` | setting/holding a screen |
| 7 | `deny` | deny stance |
| 8 | `gas` | sprint held (picks Breakaway family visuals, sprint posture) |
| 9 | `armbar` | Arm Bar / hold-off active |
| 10 | `hipride` | defender pinned on the handler's hip (Hip Lock) |
| 11 | `plant` | movement plant-cut active (§3.5) |
| 12 | `help` | off-ball help position (open stance) |
| 13 | `tired` | stamina < 0.25 (idle/breathing variants) |
| 14–15 | reserved | |

### 8.3 `ANIM_KEYS` (new export in `shared/constants.js`; order = index)
```
none,
// handle (Probes / Breakaways / Feel-Outs / protect)
hesi, inout, cross, btl, btb, spin, halfspin, stepback, snatchback, rock, rock_x, jab, rip,
bk_cross, bk_btl, bk_btb, bk_hesi, bk_spin, protect, pickup, triple, handswitch,
// shots
jumper, quick, pullup, fade, hop, pump, hook, postfade, ft, ft_routine,
// finishes
gather, layup, reverse, floater, scoop, euro, hopstep, spinlay, cradle, airswitch,
dunk2, dunk1, tomahawk, standdunk, hang, oop2, oop1, putback, tip,
// passing
pass_chest, pass_bounce, pass_overhead, pass_push, pass_lob, pass_wrap, pass_btb, pass_jump, handoff,
inbound_hold, inbound_pass, catch, catch_high, catch_low, catch_dip,
// defense
wall, lunge, hipturn, closeout, contest, vert, block, chase, swipe, overreach, lanejump, charge, charge_fall, pullchair,
// boards / post / screens
rebound, rebound1, swim, chin, backdown, dropstep, postspin, posthop, shimmy, faceup, screen_set, roll, pop, slip, screen_turn,
// contact
flinch, bump, stagger, freeze, drop, fall, getup, fumble,
// flow
jumpball, jumpring, celebrate, hi5, chestbump, dejected, foul_ack, palms, call
```
The client's `KEY_TABLE` (in `players.js`) maps each key to `{clip base, handed, sided, variants, style, priority}`.

### 8.4 Events (new or extended, CONTRACT §5)
| Event | Fields | Purpose |
|---|---|---|
| `contact{a,b,tier,nx,nz}` | tier 1 flinch, 2 bump, 3 stagger; normal from a→b | Bodywork reactions (§6.5) on both players |
| `catch{id,kind}` | kind `chest/high/low/dip` | catch clip choice + Hand Reach timing |
| `plant{id,deg,side}` | optional | only if the movement area prefers events over flag bit 11 |
| `jumpball{a,b,tapT}` | | tip-off clips |
| `move{id,kind,hand,side}` | adds `hand`, `side` | commentary/HUD consistency |

### 8.5 Gameplay timing that must match clips (requests)
- `ACTION_DUR` (`shared/constants.js:72-75`) is replaced by `MOVE_DEFS` / `SHOT_DEFS` owned by handling/shooting. Their `duration`, `branchOpen/Close`, `shotOpen` and release times **must equal** `anims.json` values ±1 frame. This is enforced by test T1.
- Server move displacement should integrate the clip's `rm` velocity curve, not the current sin/cos lateral impulses (`game.js:1056-1063`). Then the feet match without IK doing heavy lifting.
- Drive gather: the server picks the finish family and gives the gather a takeoff point. Gather duration = `fn_gather_r.len × (distance / authoredDistance)`, clamped 0.8–1.2.

---

## 9. `client/world/players.js` — file changes (this area)

Rewrite while keeping the public API used by `main.js` (`PlayerFactory`, `PlayerView`, `update`, `ballWorld`, `bounced`, `height`, `facing`, `x`/`y`/`z`, `dispose`, `applyInfo`).

1. **Module top stays DOM-free.** `canvasTex` is only used inside constructors, as today. Export `MotionDeck`, `KEY_TABLE`, `BONES`, `solveTwoBone`, `GAIT` and `ClipBank` so Node tests can import them (three.js imports in Node are fine: `"type":"module"`, `three` is in `node_modules`).
2. **`PlayerFactory(gltf, animPacks, meta)`.** Builds one shared `ClipBank` (interpolants per clip and bone) from `anims_core.glb` + `anims_ext.glb` + `anims.json`. `addPack(gltf)` merges the ext pack when it arrives. Falls back to legacy clips in `player.glb` (§4.8).
3. **`PlayerView` constructor.**
   - No `AnimationMixer`.
   - Cache the bone refs array in `BONES` order. Store rest local transforms. Pre-compute leg/arm segment lengths at scale 1, multiplied by `k` at use.
   - Allocate `Pose` × 4 (base, upper, full, out) and `InertialState` × 3 (per layer).
   - Create `this.deck = new MotionDeck(meta, {id, heightScale: k, speedMul, style})`.
4. **`update(dt, st)`.** `st` gains `vx, vz, animKey, animSeq, animFlags, ballHand, ball:{x,y,z,vx,vy,vz,state,owner,toId}, rim, gazeMan, tier, local`. The old fields still work: when `animKey` is undefined, derive it from `action`/`pstate` with today's mapping plus `stance = defending && !hasBall`.
   - Order of operations:
     1. `plan = deck.step(dt, st)`;
     2. sample the clips into the layer poses;
     3. mask-merge;
     4. inertialize;
     5. write local transforms;
     6. `root.updateMatrixWorld(true)` once;
     7. overlays: Lean → Gaze → Hand Reach → Truestep. Each updates only its affected chains (`bone.updateMatrixWorld(false)` on a sub-chain);
     8. Handle Stream ball;
     9. set `bounced` and footstrike events.
   - `root.rotation.y = deck.bodyYaw` (not `facing`). The server's `facing` feeds the deck.
5. **`predict(key, flags)`** for the local player (§7.3).
6. **`ballWorld(out)`** returns the post-IK, Handle-Stream ball. During slams, catches and rim hangs it returns the palm-anchored ball.
7. **New getters:** `handWorld(side, out)`, `footWorld(side, out)` (for decals/shadows), `onFootstrike` callback, `animDebug()` (state name, clip names + weights, φs, φd, lock drift, ms spent).
8. **LOD tiers** (`st.tier` from `main.js`, §11):

   | Tier | Update rate | Clips | IK |
   |---|---|---|---|
   | A | every frame | all layers | all IK |
   | B | every frame | — | no Hand Reach except catch/slam, Truestep on |
   | C | sampling every 2nd frame (30 Hz). Between samples, hold the pose and only move the root | Base + one Full layer | no IK, Gaze only |

9. **Delete** the `stride`/`minRate` phase code (`players.js:306-312`), `BLEND_TAU`, the per-clip enable loop (`315-333`) and the bone-velocity bounce detector (`338-344`). They are superseded.
10. **Perf probe.** Under `?animprobe`, expose `window.__hhAnim = { views, stats() }`. The stats are p50/p95 ms per frame for the deck plus sampling plus IK, per-contact lock drift, ball–palm gap in held windows, clip usage counts, and forward-weight-while-|φ|>67.5° violations.

---

## 10. `blender/player_anims.py` — file changes (this area)

1. **Clip registry.** Replace `CLIP_TABLE` (`player_anims.py:62-70`) and `FACTORIES` (`1670-1677`) with
   `ClipSpec(name, length, loop, factory, mask='full'|'upper'|'additive', pack='core'|'ext', mirror=True|False, cat, meta)`.
   The table is exactly §4.2–4.7. Mirrored specs are generated: `name_r → name_l`, `_l90 ↔ _r90`, and so on.
2. **Mirror.** Add `mirror_pose(P)`, applied to the pose description before `Solver.solve`:
   - negate x of every position goal (`pel`, `ball`, hand `w`/`d`/`n`/`pole`, foot plants and paths);
   - negate yaw and roll in `pelr`/`sp`/`look`;
   - swap the `"l"`/`"r"` keys in `arm`, `leg`, `clav`;
   - mirror `hold()` strings.

   This works because the rig is built symmetric (`player_rig.py:2016-2022` mirrors `_l`/`_r` by `m = [sx,1,1]`). QA: bake `X_r` and `mirror(X_r)`, then check that `mirror(mirror(X_r)) == X_r` to < 0.1° per bone.
3. **Root motion.**
   - `Clip(rm=Track)`. Stance feet in rm clips use `foot_plant` positions offset by `−rm(t)`, the same principle as `Gait` (`632-680`).
   - The skate QA in `bake_clip` (`1726-1739`) is generalised: stance-foot velocity must equal `−d rm/dt` within 0.03 m/s.
   - Export `rm` sampled at 20 Hz.
4. **New authoring helpers.** All of them are built on the existing `Track` / `KV` / `KS` / `foot_plant` / `foot_track` / `grip` / `ArmPath` / `TwoHands` / `Dribble` primitives:
   - `Gait(dir=deg)` directional gaits: stance feet slide along the rotated velocity; hips counter-rotate `0.35·dir` for |dir| ≤ 90°; backpedal uses toe-first contact;
   - `stance_slide(dir)`: push-step and close-step, no foot crossing, pelvis height −0.21 (matches `defense_move`, `player_anims.py:868`);
   - `transition(rm, foot_keys)` for starts/stops/plants/turns, with yaw on `pelr` via the rm yaw;
   - `HandleCycle(period, top, floor, hand)` = `Dribble` reused with phase markers normalised (in hand at 0 and 0.5);
   - `jump_profile(t_off, t_land)` keeps the pelvis within ±0.25 m (CONTRACT §2), since the server owns height.
5. **Upper-mask export.** For `mask='upper'` clips, strip the lower-bone channels in `optimize_glb` (`1873-2005`) after the Douglas–Peucker pass. `additive` clips store absolute poses. The client computes deltas against frame 0.
6. **Quantisation.**
   - Write rotation outputs as normalized `SHORT` accessors (glTF allows normalized int16 for rotation samplers; three.js `GLTFLoader` de-normalizes them).
   - Keep translations as float.
   - Expected about −40% bytes (ESTIMATED).
7. **Outputs** (replacing the single `OUT_GLB` with animations):

   | File | Contents | Budget |
   |---|---|---|
   | `client/models/player.glb` | mesh + skin + skeleton, plus the 23 legacy clips **only while** `HH_ANIM_LEGACY=1` | ≤ 3 MB (CONTRACT) |
   | `client/models/anims_core.glb` | armature nodes only (no mesh), core clips | ≤ 1.3 MB |
   | `client/models/anims_ext.glb` | armature nodes only, ext clips | ≤ 0.9 MB |
   | `client/models/anims.json` | all metadata + QA (§10.8) | ≤ 250 KB |

8. **`anims.json` schema:**
   ```json
   {
     "version": 3, "fps": 100, "packs": {"core": "anims_core.glb", "ext": "anims_ext.glb"},
     "bones": ["root", "pelvis", "..."], "upper": {"spine_01": 0.5, "spine_02": 1, "...": 1},
     "clips": {
       "jog_l": {"pack": "core", "len": 0.80, "loop": true, "mask": "full", "cat": "loco",
                 "gait": "jog", "dir": 90, "speed": 2.8,
                 "sync": {"lfd": 0.00, "rfd": 0.40},
                 "contacts": {"l": [[0.00, 0.26]], "r": [[0.40, 0.66]]}, "mirrorOf": "jog_r"},
       "mv_cross_r": {"pack": "core", "len": 0.45, "loop": false, "mask": "full", "cat": "move", "legs": "own",
                 "hand": {"start": "r", "end": "l"},
                 "ball": {"held": {"r": [[0, 0.04]], "l": [[0.20, 0.45]]}, "floor": [0.11]},
                 "win": {"branchOpen": 0.2475, "branchClose": 0.3825, "shotOpen": 0.18},
                 "ankleT": 0.20, "plant": {"t": 0.12, "foot": "l"},
                 "rm": [[0, 0, 0, 0], [0.05, -0.04, 0.10, 0], "..."],
                 "contacts": {"l": [[0, 0.30]], "r": [[0, 0.06], [0.22, 0.45]]}, "exitPhase": 0.5},
       "sh_set_a": {"len": 1.10, "cat": "shot", "ev": {"dipEnd": 0.15, "set": 0.50, "rel": 0.56}}
     },
     "qa": {"jog_l": {"skate": 0.004, "gap": 0.0, "floorErr": 0.0, "soleMin": -0.001, "over": 0.0}}
   }
   ```
   - Contacts are computed at bake: the sole point (ball or heel, `solver.sole`) is below 0.035 m **and** its speed relative to the moving floor frame (−rm or −gait velocity) is < 0.15 m/s for ≥ 3 frames (ESTIMATED; F §1.4 suggests 4–5 cm / 0.15–0.2 m/s).
   - `sync` = the first frame of each foot's main contact.
9. **Previews.** Extend `SHEETS` (`2220-2246`) with one contact sheet per group (loco, handle, moves, shots, finishes, defense, boards/post/screens, contact, flow). Mirrored pairs go side by side. Inspect with Read before shipping.
10. **CLI.** `HH_ANIM_ONLY=jog_l,mv_cross_r` bakes a subset into a scratch pack for iteration. `HH_ANIM_NO_RENDER` and `HH_ANIM_NO_VERIFY` stay as they are.

---

## 11. Lite / Chromebook

| Item | Lite (Chromebook) | Low | Medium/High |
|---|---|---|---|
| Packs at start | core only; ext fetched 15 s after tip-off with low fetch priority | core; ext after tip-off | core + ext before tip-off |
| Tier A | local player + ball handler | + 1 nearest to the camera | + 2 nearest |
| Tier B | — | 3 nearest on-screen | all other on-screen |
| Tier C | everyone else (30 Hz, no IK) | off-screen | off-screen |
| Truestep | A only | A, B | A, B |
| Hand Reach | A only (catch/slam always on for the ball handler and the receiver) | A, B (catch/slam) | all |
| Inertialization | all bones of A; pelvis + spine + thighs + upperarms only for C | all | all |
| Mesh | `player_lod.glb` (unchanged; clips bind by bone name, `player_lod.py` header) | LOD | full |

- CPU budget for the whole animation update of 10 players, measured by the `?animprobe` stats (ESTIMATED; F §8 gives 1.5–2 ms):

  | Device | p95 budget |
  |---|---|
  | medium/high (desktop iGPU/dGPU) | ≤ 1.2 ms |
  | Lite on a Celeron-class Chromebook (or Chrome DevTools 4× CPU throttle as a proxy) | ≤ 2.0 ms |

- Memory: decoded interpolants for about 190 clips are under 12 MB (ESTIMATED from 244 KB per 23 clips of compressed data, plus Float32 expansion).
- **Main.js tier assignment** (§12 X-CLI-3): projected player height in px:

  | Height | Tier |
  |---|---|
  | > 140 px | A-eligible |
  | 50–140 px | B |
  | < 50 px or off-screen | C |

  Ball handler and local player are always A.

---

## 12. Cross-area requests (explicit)

**CONTRACT owner (`docs/CONTRACT.md`)**
- **X-CON-1.** Replace §2's clip table with "animation packs + `anims.json`" (§10.7–10.8). Keep "IN-PLACE root, pelvis ±0.25 m". Add `anims_core.glb` / `anims_ext.glb` budgets.
- **X-CON-2.** §5 snapshot row: append `animKey, animFlags, animSeq` (§8.1). Add the events in §8.4.

**SERVER / movement (`shared/constants.js`, `shared/movement.js`, `server/game.js`, `server/bots.js`, `server/roster.js`)**
- **X-MOV-1.** Movement model per F §1.3 (scalar speed + rate-limited heading + plant state). Expose `p.plantT` / `p.plantDeg` and set flag bit 11. Facing semantics:

  | Situation | Facing |
  |---|---|
  | free, moving | velocity heading, rate-limited |
  | Lockstance / boxout | toward handler / away from the boxed man |
  | idle | unchanged (no 12/s lerp toward the ball at `game.js:634`, which spins idle players in place) |

- **X-MOV-2.** At s > 3.9 m/s (normalised for height), facing must stay within 40° of velocity unless the stance flag is set. Run/sprint have no strafe clips (§3.4).
- **X-MOV-3.** If the final top sprint speed is < 6.0 m/s, tell the animation area so that `sprint_f` is re-authored (§3.2).
- **X-SRV-1.** Add `ANIM_KEYS`, `ANIM_FLAG` bit constants, and `animKey/animFlags/animSeq` per player. Bump `animSeq` on every discrete start, including repeats.
- **X-SRV-2.** Track `ballHand` per handler. Moves flip it per `anims.json` `hand.end`, and catches set it from the receiving side (the hand nearer the passer's lane, else right).
- **X-SRV-3.** Replace `ACTION_DUR` with `MOVE_DEFS`/`SHOT_DEFS` whose durations, windows and release times are read from `client/models/anims.json` at server start (`fs.readFileSync`). Move kinematics integrate `rm` (§8.5).
- **X-SRV-4.** Pass wind-up: delay the ball release by `ps_*.ev.rel` (0.14–0.28 s) instead of starting `pass` at u = 0.5 (`game.js:1278, 1302`). If the gameplay owner wants instant passes, keep instant release but start the clip at `ev.rel − 0.08` so at least the arm extension shows (ESTIMATED compromise).
- **X-SRV-5.** Contact system (D §4 Contact Resolver). Emit `contact{a,b,tier,nx,nz}`; set `hipride` and `drop`/`freeze`/`stagger` keys. Split the current `stumble()` (`game.js:1094-1098`) into Freeze (0.45 s) and Drop (1.4 s) with server-side timing equal to the clip lengths.
- **X-SRV-6.** Roster: add `ratings.handle` and `ratings.lat` (lateral quickness), plus `lefty` (bool, 15% of players), for Bounce Profiles, reversal plants and mirrored shooting. Update CONTRACT §5 roster.
- **X-SRV-7.** Finishes: choose the finish family (layup/reverse/floater/scoop/euro/hop/spin/cradle; dunk type) and send it as animKey. Set the dunk/oop end point so the hand-to-rim IK reach stays ≤ 0.30 m (current dunk endR 0.45 m is fine). The gather duration follows §8.5.
- **X-SRV-8.** Shots: animKey per shot type (`jumper/quick/pullup/fade/hop/hook/postfade/pump`). The shooting area places the timing window centre at `ev.rel` of the clip, plus its own shifts.
- **X-SRV-9.** Bots (`server/bots.js`) set `stance` for on-ball and man defenders within 4.5 m, `handsUp` when the shooter gathers within 2 m, `seal` for the nearest 2–3 defenders when a shot is released (D §11), `screen` while screening (`bots.js:587-600`), `deny`/`help` per the help model, and `call` for open teammates (25% chance per 3 s when open > 2 m, ESTIMATED).
- **X-SRV-10.** Game flow: send `jumpball`/`jumpring` keys at tip-off with a server tap time. Stagger celebrations (`game.js:307`): scorer `celebrate` (style variant), the nearest teammate `hi5`/`chestbump` with a 0.3 s offset when within 3 m, the others clap (`call` upper overlay) or nothing. The losing side gets `dejected` only at `final`.

**CLIENT-RENDER (`client/main.js`, `client/world/assets.js`, `client/world/predict.js`, `client/world/replay.js`, `client/world/arena.js`)**
- **X-CLI-1.** `assets.js`: load `anims_core.glb` + `anims.json` with the player assets, and `anims_ext.glb` lazily (§11). Pass them to `PlayerFactory`, including for the LOD source in `main.js:113-114`.
- **X-CLI-2.** `main.js`:
  - pass the extra `st` fields (§9.4): read row fields 13–15 in `entryLerp` (`main.js:301-315`; use the *near* snapshot for key/flags/seq), ball state/pos/vel and the pass target for catches, `rim`, `gazeMan` (the defender's assigned man, which needs X-SRV-1 matchup info or the nearest opponent), `tier`, `local`;
  - call `view.predict()` on local press frames;
  - use `view.ballWorld()` as the held-ball source in all states, including `pstate !== 'free'` (remove the 2.3 m override at `main.js:389`).
- **X-CLI-3.** `main.js`: compute the LOD tier per player each frame from the projected height (§11).
- **X-CLI-4.** `main.js`: drive `squeakCheck` (`main.js:428-440`) from `view.onFootstrike` with plant/stop clips, rather than velocity heuristics.
- **X-CLI-5.** `predict.js`: expose the predicted animKey for press frames (shot type via `shotType`, move key via the handling gesture recognizer) and the predicted plant flag from the shared movement step.
- **X-CLI-6.** `replay.js`: no change is needed, because all clip time comes from snapshots plus deterministic clocks (§5.5). Replays must pass `local: false` for every player.
- **X-CLI-7.** `arena.js`: trigger rim flex from the Deck's `onRimContact(view)` callback (fired at `ev.slam`) instead of a fixed delay, so the rim bends when the hand arrives.

**CLIENT-UI** — none.

**PLAYER MESH (`blender/player_rig.py`, `blender/player_lod.py`)** — no change. The rig and models stay as they are. `player.glb` loses its animations after migration (§10.7). This happens inside `player_anims.py`'s export, not the rig script.

---

## 13. Acceptance tests (prove it plays like 2K)

All browser checks open the game with `?mute` (sound off). Node tests have no audio.

### T1 — Clip set and timing parity — `node tests/anim/clipset.test.mjs`
- Parse `anims_core.glb`, `anims_ext.glb` and `anims.json` with a minimal GLB reader, the same approach as our size probe.
- **Every** clip in §4.2–4.7 must exist. Each `_r` has its `_l`. Lengths must be within ±0.01 s and loop flags must match.
- Upper-mask clips must contain no lower-bone channels.
- Pack budgets: core ≤ 1.3 MB, ext ≤ 0.9 MB, `anims.json` ≤ 250 KB; `player.glb` ≤ 3 MB.
- Feel-parity durations (H §1.4, F §1.3/1.6, D §2–3, ESTIMATED targets from research):

  | Clip | Duration (s) |
  |---|---|
  | hesi | 0.40 |
  | in-out | 0.40 |
  | cross | 0.45 |
  | between-legs | 0.50 |
  | behind-back | 0.55 |
  | half-spin | 0.50 |
  | spin | 0.75 |
  | stepback | 0.60 |
  | rock | 0.35 |
  | plant | 0.22–0.34 |
  | hip-turn | 0.25 |
  | wall | 0.22 |
  | lunge | 0.34 |

- Branch windows: `branchOpen/len ∈ [0.55, 0.65]`, `branchClose/len ∈ [0.80, 0.90]`, `shotOpen/len ≥ 0.40`.
- If `shared/constants.js` exports `MOVE_DEFS`, every duration and window must equal `anims.json` within ±1/60 s.

### T2 — Bake QA — `node tests/anim/bakeqa.test.mjs` (reads `anims.json.qa`)
| Measure | Applies to | Threshold |
|---|---|---|
| Stance-foot skate | every loco/stance/transition/move clip | ≤ 0.03 m/s |
| Ball–palm gap in held windows | all clips with `ball.held` | \|gap\| ≤ 0.006 m |
| Ball floor contact error | all clips with `ball.floor` | ≤ 0.004 m |
| Sole minimum | all clips | ≥ −0.005 m |
| Limb over-reach | all clips | ≤ 0.002 m |
| Mirror round-trip | all mirrored pairs | ≤ 0.1° |
| Phase markers | all `hs_*` clips | ball in hand at normalised 0 and 0.5 within 1 frame; on the floor at 0.25 and 0.75 |

### T3 — Deck logic — `node tests/anim/deck.test.mjs` (imports `MotionDeck` from `client/world/players.js` and `anims.json`)
Synthetic kinematic streams at 60 Hz, with 20 Hz "snapshot" variants (sample and hold, then the same interpolation as `main.js`):
1. **Start.** Idle 0.5 s, then the stick to 4.6 m/s at 12 m/s² along body yaw. Expect `start_f` on the first frame s' > 0.6, then `jog_f`→`run_f`. The run is reached with `φs` continuous: no foot-down marker skipped or doubled.
2. **Plant.** Sprint at 7 m/s, then the heading flips 180° over 0.15 s. Expect `plant_180_*` within 50 ms of the heading change crossing 100°, with side = turn direction.
3. **Stop.** 4.6 → 0 at 12 m/s². Expect `stop_jog_lf` or `_rf` matching the swing foot at the trigger.
4. **Anti-moonwalk.** Facing +z, velocity −x at 3.5 m/s with `stance` → `df_slide_*` weight ≥ 0.9. Without stance at 2.6 m/s backwards → `jog_b` ≥ 0.8. At every frame of a 30 s random-walk stream, forward-clip weight is 0 when |φ| > 67.5°.
5. **Stride sync.** Speeds 0.5, 1.0, 2.0, 3.0, 4.6, 6.0 m/s with heightScale 0.955 and 1.06. The implied foot speed `strideLen·rate·k` equals s within 3%. The playback rate stays within 0.8–1.25 (the walk/jog gap is covered by the blend).
6. **Handle Stream.** At jog 3.0 m/s, the floor contacts fall within ±40 ms of the opposite foot-down after ≤ 2 bounces. When blending `hs_stand`→`hs_jog`, the synthesised ball y equals `BALL_R` ± 2 mm at every floor marker and never drops below `BALL_R`.
7. **Chains.**
   - `cross` (seq 1) at t = 0 with the ball in the right hand.
   - `cross` (seq 2) at 0.27 s: the Deck switches to `mv_cross_l` immediately, with an inertial half-life of 0.05. `ballHand` visual = r at the end.
   - The same key with a new seq restarts even if `animU` never decreased.
8. **Time warp.** `animU` with ±50 ms jitter and 20 Hz steps: local time is monotonic, the rate stays within 0.85–1.15 except for at most one forward jump per anim, and the final error is ≤ 30 ms.
9. **Bailout.** `pullup` at 0.2 s, then `jab`: switch within 1 frame. No frame shows the shot set pose after the switch, checked by a weight assertion.
10. **Prediction.** `predict('cross')` at frame 0 → clip active at frame 0. A server echo at 120 ms with the same key → no restart (|t − expected| < 20 ms). A mismatched echo → switch to the server clip within 1 frame.
11. **Determinism.** Feed the same snapshot stream twice (a replay at 0.32× and at 1×), then compare clip names, weights and phases at the same snapshot ticks: identical within 1e-6.

### T4 — In-game probe (muted browser) — `?mute&animprobe&room=animtest`
Run with the Browser pane / Playwright on the dev server, full-bot room, 120 s of play, at `?gfx=high` and `?gfx=lite&chromebook`. Read `window.__hhAnim.stats()`:
| Metric | Pass |
|---|---|
| Truestep locked-foot world drift per contact | p95 ≤ 0.02 m, max ≤ 0.13 m (forced releases ≤ 5% of contacts) |
| Forward-clip weight while \|φ\| > 67.5° and s' > 1 | 0 violations |
| Ball–palm distance during held windows (ball handler, Tier A) | p95 ≤ 0.03 m |
| Ball below `BALL_R − 0.001` | 0 frames |
| Dribble floor contacts vs bounce sfx | 1:1 within 1 frame |
| Distinct clips used in 120 s | ≥ 45 (high), ≥ 35 (lite with core only) |
| Plants / starts / stops per player per minute (bots, avg) | ≥ 1 / ≥ 2 / ≥ 2 |
| Dunk hand–rim distance at `ev.slam` | ≤ 0.08 m |
| Catch: ball–palm distance at the catch frame | ≤ 0.05 m |
| Contest: defender within 2 m of a gathering shooter shows `df_hands` or a contest key within 0.15 s | ≥ 90% of shots (needs X-SRV-9) |
| Box-out: `rb_seal` visible within 0.4 s of release for flagged defenders | 100% of flagged |
| Anim CPU per frame (10 players) | p95 ≤ 1.2 ms high; ≤ 2.0 ms lite (DevTools 4× CPU throttle) |

### T5 — Visual contact sheets (manual, original look)
`Blender … player_anims.py` writes `blender/renders/anim_<group>.png`. Review mirrored pairs side by side. The ball must be inside the palm in every held frame. Nothing may imitate 2K UI or art: no meters or overlays appear in the animation sheets.

### T6 — Response latency (muted browser) — `?mute&animprobe`
- Script a local human seat. Inject a crossover keypress, then a shoot press, then a stick reversal at sprint.
- Measure the frames between the input event and the first frame where any upper-body bone differs from the no-input baseline by > 2°.
- Pass: **≤ 1 frame** for moves and shots (predicted start), **≤ 2 frames** for the plant (F §1.6 design rule).

### T7 — Lite smoke test
- `?mute&gfx=lite&chromebook`, 60 s: no `warnOnce` for missing core clips.
- The ext pack arrives within 30 s, and clips switch from fallback to real without a pop: inertialized half-life ≤ 0.15 at the swap.
- FPS is not lower than the v2 baseline on the same machine (record both).

---

## 14. Build order (highest feel per hour first)
1. Pure `MotionDeck` + T3 tests (gait/direction, Stride Sync, time warp, priorities), with the existing 23 clips via aliases. That fixes G2, G7, G11 and G29 groundwork immediately.
2. Truestep + body-yaw model + Lean (G3–G6). Large visual win with existing clips.
3. Locomotion clip pack (walk/jog directional, starts/stops/plants/turns, stance slides) + mirroring + `anims.json` (G1, G19).
4. Handle Stream split + `hs_*` + hand-aware moves (Probes, Breakaways, Feel-Outs) (G8–G12). Needs X-SRV-1/2.
5. Shots/finishes/dunks + rim/catch Hand Reach (G13–G18). Needs X-SRV-7/8.
6. Defense actions, contests, boards (G20–G21). Needs X-SRV-9.
7. Bodywork contact (G22). Needs X-SRV-5.
8. Post/screens/passes/catches (G23–G24).
9. Game flow, style variants, ext pack, LOD tiers (G26–G28, G31).

## Sources
- https://nba.2k.com/2k26/courtside-report/gameplay/ (motion engine, lower-body pose matching, collisions, quick protect, euro decel, layup families, rebound timing)
- https://nba.2k.com/2k25/courtside-report/gameplay/ (dribble engine as one continuous motion, tighter stops / explosive launches, shot canceling, cutoffs, contest weighting)
- https://nba.2k.com/2k26/game-guide/gameplay/ (move and shot controls)
- https://nba.2k.com/2k26/patch-updates/ (move cancel and collision tuning)
- https://developer.microsoft.com/en-us/games/articles/2024/09/closer-look-at-nba-2k25-proplay-system/ (footage-to-animation pipeline, animation counts)
- https://www.nba2klab.com/speed-and-agility-2k26 (measured jog/sprint speeds)
- https://www.nba2klab.com/videos/nba-2k26-how-to-shoot (window position, no-dip catch ~180 ms faster)
- https://www.nba2klab.com/badges-2k26/ankle-assassin (light/heavy stun rates)
- https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more (stick-speed move scaling, more interruptible moves)
- https://www.gdcvault.com/play/1023280/Motion-Matching-and-The-Road , https://www.theorangeduck.com/page/spring-roll-call (technique references: motion matching, inertialization springs; not basketball games)
- Research docs: `docs/research/2k-feel.md`, `2k-handling.md`, `2k-shooting.md`, `2k-defense.md`, `2k-ai.md`, `2k-camera.md`.

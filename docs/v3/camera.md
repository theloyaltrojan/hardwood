# Hardwood Heat v3: Camera, Presentation, HUD and Audio Cues

Area: **camera**. This covers the gameplay camera, alternate angles, situational cuts, replays, game-flow scenes, on-court indicators, HUD layout and timing, the commentary booth, and crowd audio cues.

The rule we work to: copy how NBA 2K (2K25 and 2K26) *behaves*, never how it *looks*. Every feature has an original name and an original visual treatment. No 2K art, meter shapes, menu layouts, logos, music or trademarked feature names. No real teams or players.

Files this area owns and edits: `client/world/cameras.js`, `client/world/replay.js`, `client/ui/hud.js`, `client/ui/commentary.js`, `client/ui/panels.js`, `client/style.css`. Anything else is listed under §14 Cross-area requests.

Research inputs (cited as `[CAM §n]`, `[AI §n]`, `[FEEL §n]`, `[SHOOT §n]`, `[DEF §n]`, `[HANDLE §n]`): `docs/research/2k-camera.md`, `2k-ai.md`, `2k-feel.md`, `2k-shooting.md`, `2k-defense.md`, `2k-handling.md`.

Number tags: **S** = SOURCED (URL given, or the research section that carries the URL). **E** = ESTIMATED (engineering choice; tune in playtest). Each number was checked against our court: x = length ±14, z = width ±7.5, rims at (±12.425, 3.05, 0), near sideline is +z, the lower bowl rises from (z 12.5, y 1.55) to (z 27.1, y 8.35), the upper bowl starts at z 26.5 / y 12.45, and courtside seats sit at z 8.95–10.55 (measured from `client/models/crowd_spots.json`).

---

## 0. Naming map (2K term → our name)

| 2K feature (reference only) | Our name |
|---|---|
| "2K" default gameplay camera | **CourtSight** |
| 2K Low | **CourtSight Tight** |
| Broadcast | **Sideline TV** |
| High / Skybox | **Rafters** |
| Drive cam | **Ride-Along** |
| Zoom / Height / Key Zoom / Rev Angle / Auto Flip / Fix Height / flip style | **Distance / Elevation / Paint Push-In / Mirror Side / Possession Swap / Lock Elevation / Swap Style (Swing, Snap)** |
| Camera Shake | **Screen Jolt** |
| Highlight camera cuts / After-basket cuts | **Moment Cuts** (Big-Play Cuts, Post-Score Close-ups) |
| Action Replays / 360° matrix replay | **Rewind Reel** / **Orbit Replay** |
| Replay transition stinger | **Heat Wipe** |
| Player indicator, turbo/fatigue at feet | **Footprint Marker** with **Burst pips** and **Gas arc** |
| Icon passing icons | **Tag glyphs** (Tag Pass, per [HANDLE §8.2]) |
| Who-to-guard indicator | **Assignment Pointer** |
| On-court shot clock | **Shot Clock Overhead** |
| Shot feedback | **Release Report** (grade scale from [SHOOT §1]; coverage tiers from [DEF §5]) |
| Perfect-release celebration | **Splash Flash** |
| Rebound timing flash (2K26) | **Board Read pulse** |
| Scorebug | **Game Strip** |
| Lower-thirds / overlays | **Context Banner** |
| HUD visibility options | **Screen Clutter** presets |
| Commentary booth / PA announcer | **Booth Engine** / **House Voice** |
| Crowd reactions | **Arena Pulse** |
| Pregame / timeout / quarter / halftime / postgame presentation | **Tip-Off Show / Huddle Break / Quarter Strip / Intermission Reel / Final Horn** |
| Player of the game | **Star of the Night** |
| (new, multiplayer-safe) server-side presentation pause | **Dead-Ball Hold** + **Skip Vote** |

---

## 1. Gap audit

Each row: what our build does now (file:line), what 2K does (research section), and severity (**C** critical to the "feels like 2K" verdict, **H** high, **M** medium).

### 1.1 Gameplay camera

| # | Ours now | NBA 2K | Sev |
|---|---|---|---|
| G1 | The default "Broadcast cam" sits at `(focus.x*0.58, 8.4, 20.8)` (`cameras.js:75`). That point is *inside* the near lower bowl: seats at z 20.8 are at y ≈ 5.4, so fan heads are at ≈ 6.5. Seated fans fill the bottom ~20% of the frame (screenshots `3-tipoff.jpg`, `5-halfcourt-high.jpg`). | The default 2K camera is elevated and wide. It shows the near sideline at the bottom of the frame and the attacked rim and arc in the upper part. No foreground crowd. [CAM §1], [FEEL §2]: height 9–11 m, 19–23 m out (E). | C |
| G2 | The camera is always perpendicular. `basis` is fixed at (0,0,−1) (`cameras.js:81`) and there is no yaw toward the attacked basket. | The camera is yawed toward the basket being attacked, so the offense moves "up and into" the screen. [CAM §1] | C |
| G3 | No possession flip of any kind. `po` only adds a 1.8 m lead (`cameras.js:62-63`). | **Auto Flip** turns the view on a change of possession. The swing takes ≈ 0.5 s (S, nba2klab, [CAM §1]). The direction comes from possession, not ball motion (2K25 patch 2.0 fix, S [CAM §1]). | C |
| G4 | Auto-zoom: FOV is refit every frame to the player spread, from 16° to 44° (`cameras.js:67-79`). The picture breathes in and out, and wide spreads end up tight. | Constant framing that the user sets with Zoom/Height (1–10, S [CAM §1]). No automatic zoom except the optional Key Zoom. | H |
| G5 | Smoothing is exponential lerps on *both* position and look, with fixed rates of 3.2 and 5 (`cameras.js:137-142`). The focus follows `ball.x*0.82` (`cameras.js:64`), so a 15 m skip pass whips the view at ball speed. There is no speed cap and no pass-receiver anticipation. | Damped, lagging follow. It leads in transition [AI §14] and never whips on passes [CAM §1 "cap target speed"]. | H |
| G6 | No transition look-ahead beyond the 1.8 m `po` lead. | Leads the break and keeps the outlet readable [AI §14], [CAM §1]. | M |
| G7 | Stick input is camera-relative with an instant basis (`cameras.js:157-160`). A camera re-orientation would redirect a held stick mid-run. | With flips, movement has to stay stable while the camera swings (implied by [CAM §1]: the "hard to read" 0.5 s). | H (once swap exists) |
| G8 | Only 3 modes: broadcast, player, baseline (`cameras.js:6-10`). No per-angle settings, no offense/defense profiles. `C` just cycles (`main.js:73`). | 15+ angles. Each angle has Zoom, Height, Key Zoom, Rev, Auto Flip, Fix Height and flip style, with separate offense and defense views (S [CAM §1–2]). Competitive pattern: Height 7–10, Key Zoom Off, Auto Flip On (S [CAM §2]). | H |
| G9 | Camera shake is hard-wired: amplitude 0.06×, triggered only for dunks (`cameras.js:145-150`, `main.js:244`). Not configurable. | **Camera Shake** On/Off, triggered on dunks, blocks and collisions. Competitive players turn it off (S [CAM §2]). | M |
| G10 | The FT camera is disabled in player mode (`cameras.js:48`) and cuts in instantly. Geometry: 4.6 m back, 3 m up (`cameras.js:102-109`). | Dedicated shooter-facing FT camera that blends in after the whistle [CAM §3] (E: 3.5 m up, 7 m back, 0.4 s blend). | M |

### 1.2 Cuts, replays, flow

| # | Ours now | NBA 2K | Sev |
|---|---|---|---|
| G11 | Replays start 1.5 s after *any* dunk, alley-oop, and-one, buzzer-beater or block (`replay.js:6`, `main.js:246-258`). The server keeps playing meanwhile, and `main.js:218` zeroes the user's input for the whole ~8 s replay. In practice the replay steals control during live play. | Replays only at dead balls. The 2K26 patches removed cuts that hid live play (S [CAM §3]). Frequency is Never/Occasionally/Often (S [CAM §7]). | C |
| G12 | One replay angle: a slow orbit (`cameras.js:119-128`) at 0.32×/0.7× (`replay.js:51`). Random start angle. No transitions. | Multiple angles per replay, slow motion, and a stinger wipe between live and replay. A 360° orbit is used for showcase games (S [CAM §7], [FEEL §7]). | H |
| G13 | No Moment Cuts (big-play or post-score close-ups). | Highlight cuts and after-basket cuts (Never/Occasionally/Often, S [CAM §3]). | M |
| G14 | Pregame is 6 s (`server/game.js:241`). It's a single 7 s spline flyover (`cameras.js:110-118`) under static lineup cards (`hud.js:768-784`, `panels.js:165-177`). | Establishing shots, light show, warm-ups, PA lineup intros with home team last, and tip framing. Quick Start skips it all (S [CAM §8]). | H |
| G15 | No timeouts at all. CONTRACT §5 has no message for them, and the server and bots have none. | Timeouts (button or coach AI) with a huddle cutscene, subs and a strategy screen (S [AI §9], [CAM §8]). | H |
| G16 | Quarter breaks and halftime use an anonymous orbit (`cameras.js:129-134`) plus a "Q2 starts in N" text (`hud.js:356-363`). Breaks are 7 s and 12 s (`game.js:312`). | Quarter-end stat overlays, a halftime show with highlights, and a postgame player-of-the-game card (S/E [CAM §8]). | M |
| G17 | The replay buffer is 8.5 s (`net.js:5`). Highlights are not stored, so halftime can't show any. | Halftime reuses first-half highlights [CAM §7–8]. | M |
| G18 | Every scene is client-local, so multiplayer clients cannot share a pause. | Online modes default replays and cuts to Off (S [CAM §2,7]). We need a server-agreed hold if we want any of it online. | H |

### 1.3 On-court indicators and HUD

| # | Ours now | NBA 2K | Sev |
|---|---|---|---|
| G19 | Name tags float over **all 10 players** all the time (`hud.js:204-252`, screenshots 3 and 5). | Only the controlled player gets an indicator plus optional name/number text. Other players are unlabeled (S [CAM §4]). | C |
| G20 | A running event feed sits top-right through live play (`hud.js:155-164`, `style.css:372`, screenshots). | No running feed during live play. Info goes into dead-ball overlays (E [CAM §11]). | H |
| G21 | Huge centre-screen toasts during live play: "SLAM!", "REJECTED", "SWISH", "ANKLES!", "PERFECT RELEASE" (`hud.js:131-152`, called at `475-478, 523, 531, 540, 637, 646`). | No centre-screen text during live play. Perfect releases get a small celebration effect at the player (S [CAM §5]). | H |
| G22 | Player lower-thirds appear 0.7–0.85 s after events, *during live play* (`hud.js:482, 535, 610`). | Lower-thirds only at dead balls, 3–4 s (E [CAM §11]). | M |
| G23 | The "me" marker is a pulsing yellow ring (`main.js:98-108, 420-425`). The stamina bar shows under the feet whenever stamina < 98.5% (`hud.js:299-311`). | Indicator at the feet with visibility/graphic/colour/size options, turbo and fatigue on the floor, and 3 adrenaline boosts per possession (S [CAM §4], [AI §8]). | H |
| G24 | Keys 1–4 icon-pass, but no glyph shows who is "1"–"4" (`input.js:73-76`, `CONTROLS` in `ui/util.js:137`). | Holding the icon modifier shows button icons over teammates (S [CAM §4]). | H |
| G25 | No who-to-guard pointer, no on-court shot clock, no rebound timing cue. | All three exist. On-court shot clock is Off / Last 10 / Full; the rebound flash is new in 2K26 (S [CAM §4]). | M |
| G26 | After the shot you get a one-word meter label ("PERFECT") (`hud.js:290-296`). No timing grade, no coverage %. | Shot feedback with a timing grade plus coverage % (2K26 Simple/Full; S [CAM §5]). Coverage comes 400 ms after timing [SHOOT §1]. | H |
| G27 | The score bug has no timeouts (they don't exist) and the info bar (room/ping/cam/gfx) sits on screen during play (`hud.js:103-105`). | The scorebug carries timeouts and bonus. No debug info on screen (S [CAM §11]). | M |
| G28 | No presentation settings: nothing for camera, replays, cuts, HUD elements, or audio mix (`hud.js` has only H and M). | Camera menu per angle, plus Customize HUD, replay/cut frequency, and Audio Presentation presets (S [CAM §1–11]). | H |

### 1.4 Commentary and crowd

| # | Ours now | NBA 2K | Sev |
|---|---|---|---|
| G29 | One TTS voice, **off by default** (`hud.js:104` "commentary off", `audio.js:8`). | The booth is on by default: play-by-play, analyst, sideline reporter (S [CAM §9]). | H |
| G30 | Lines are delayed: scorer lower-third at +850 ms, lead change at +2700 ms (`hud.js:482, 509`). Throttling is priority/gap only (`commentary.js:234-250`). Nothing ever drops a stale call. | Calls land on the play. Our rule: start ≤ 300 ms or drop (E [CAM §9]). | H |
| G31 | No tone states, no filler or storylines, no analyst follow-ups, no PA House Voice. | 2K26 tone shifts by game state (looser early, urgent in a close Q4). Real PA announcers per arena (S [CAM §9]). | M |
| G32 | Crowd audio doesn't care which team scores: every make calls `sfx.cheer` (`hud.js:470`). The bed level is a stateless formula (`hud.js:402-420`, `main.js:506-511`). No groans, runs, chants or clutch murmur. | Louder playoffs, props, wristbands. 2K's known weakness is a flat crowd outside the last 2 min, which is our chance to do better (S [CAM §10]). | M |

---

## 2. Camera architecture (v3)

### 2.1 Layered director

`CameraDirector` (in `cameras.js`) owns one pose `{pos: Vector3, look: Vector3, fov}` per frame. The pose comes from the top of an **override stack**. When the stack is empty, it comes from the active **gameplay rig**.

```
Layers (top wins):
  4  REPLAY     (pushed by Rewind Reel, replay.js)
  3  SCENE      (pushed by SceneDirector: Tip-Off Show, Huddle, Quarter, Halftime, Final Horn)
  2  MOMENT     (pushed by Moment Cuts)
  1  LINE       (FT Line Cam: internal to cameras.js, active when ph === 'ft')
  0  RIG        (CourtSight / Tight / Sideline TV / Rafters / Ride-Along, or Lobby Drift when not joined)
```

Override API (used by `replay.js`):

```js
cams.push(layer, provider, enter)   // provider: { pose(dt, out:{pos,look,fov}) }, enter: {type:'cut'|'blend', t:sec}
cams.pop(layer, exit)               // exit: {type:'cut'|'blend', t}
```

Transitions between layers:

| From → To | Type | Duration | Tag |
|---|---|---|---|
| RIG → LINE (FT) | blend, easeInOutCubic | 0.40 s | E [CAM §3] |
| LINE → RIG, last FT made | blend | 0.50 s | E |
| LINE → RIG, last FT missed (live rebound) | blend | 0.25 s | E |
| RIG → MOMENT, MOMENT → RIG | hard cut | 0 | E (2K cuts hard) |
| any → REPLAY, REPLAY → any | cut hidden under a Heat Wipe (§5.4) | wipe 320 ms, cut at 160 ms | E |
| SCENE → RIG (tip, quarter start) | blend | 0.60 s | E |
| angle change via `C` | blend | 0.35 s | E |

A blend linearly interpolates `pos`, `look` and `fov` from the *frozen* outgoing pose to the *live* incoming pose with eased `u`. Both providers keep updating during the blend, so the result never stalls.

### 2.2 CourtSight: the default rig (end view, MEASURED)

**The rig was re-measured in 2026-12** from 2K26 default-camera frames. The method, per-image table and medians are in [`docs/research/2k-camera-measured.md`](../research/2k-camera-measured.md). The 2K26 default live camera is **not** a sideline camera. It sits about 4 m up, behind the ball handler, near the court's long axis. It looks straight down the court at the basket being attacked, with the rim near the top centre and both sidelines running toward the rim in perspective. The old sideline numbers (y 10.5 m, 18.7 m back, yaw 30°, FOV 36°) were estimates and are retired.

**Rig parameters (per angle, from settings):**

```
k     = lerp(1.25, 0.75, Distance/10)                    // Distance 0..10, default 5
back  = back0 · k          // how far the camera trails the focus along the attack axis
rmin  = rmin0 · k          // the camera stops this far (horizontally) short of the attacked rim
h     = h0 · (E ≤ 5 ? lerp(0.75, 1, E/5) : lerp(1, 1.5, (E−5)/5))       // Elevation E 0..10
θ     = θ0 + (E ≤ 5 ? lerp(−4°, 0, E/5) : lerp(0, +6°, (E−5)/5))
CourtSight: back0 6.5 m (E), rmin0 13.6 m (M), h0 4.0 m (M 3.97), θ0 14.4° (M), φ 42° (M 42.3)
```

M = measured weighted median, E = estimated. Distance 0 → rmin 17.0 m and Distance 10 → rmin 10.2 m. Elevation 0 → 3.0 m at 10.4°, Elevation 10 → 6.0 m at 20.4°.

**Pose.** `dir` is ±1, the attack direction. `yawU` is the swap state in [−1, 1], so heading ψ = yawU·90°.

```
Fp    = F.x · dir                                         // focus along the attack axis
A     = max(smin(−back, RIM_X − rmin − Fp, 2 m), −16 − Fp)  // camera offset from F along the heading (< 0 = behind)
crane = (how far the −16 m stop held the camera back) · 0.5, ≤ 3 m   // deep inbound only
h_dir = (sin ψ, −cos ψ · s)                              // s = +1, or −1 with Mirror Side
pos   = (F.x + h_dir.x·A,  h + crane + lift,  F.z + h_dir.z·A)
look  = pos + (h_dir.x cos θ, −sin θ, h_dir.z cos θ) · L  // fixed pitch: no yaw toward the ball
```

- In the half court the camera trails the ball by `back` and stops `rmin` short of the rim. The camera's along-court coordinate goes through an acceleration-capped follower (≤ 27.6 m/s², 13 m/s, 0.10 s) so that the soft stop never jerks the frame (T5).
- Lateral follow (**Corner Rule**): `F.z = clamp(0.12·ball.z, ±1.0)`, and the camera shares F's z. The camera never yaws toward the ball. In 2K26 the camera moves at most about 0.5 m between a centred and a corner ball handler (frames 1 and 5).
- `smin` is the polynomial smooth minimum. `lift = 0.3·max(0, ball.y − 2.5)` unless Lock Elevation is on.
- Deep inbound: the camera never goes deeper than x = −16 (2 m past our baseline). Sightline Clear hides the seats and the hoop between the camera and the court. If the stop holds the camera back, the camera rises (`crane`) and tilts so the focus stays at least 0.6 of a half-frame below the centre.

**Verified framing** (16:9, ball at the top of the key x = 4.9, dir = +1; measured median in brackets):

| Item | Ours | Measured |
|---|---|---|
| Camera | (−1.91, 4.0, 0) | 5.0–9.3 m behind the ball, 12.9–14.6 m from the rim |
| Rim | (0.50, 0.256) | (0.528, 0.233), v range 0.231–0.269 |
| Horizon v | 0.165 | 0.161 |
| Far baseline v | 0.493 | 0.43–0.50 |
| Baseline corners (u) | 0.165 / 0.835 | 0.12–0.24 / 0.78–0.92 |
| 2 m player at the ball | 0.33 H, feet at v 0.874 | 0.27–0.39 H, feet v 0.886 in frame 1 |

Corner (ball at x 12.3, z ±7):
- The camera stays square to the court and moves 0.84 m sideways.
- The ball handler sits at u 0.18 / 0.82, v 0.55. Measured: u 0.19, v 0.555.
- Both baseline corners, both corner-3 breaks and the arc top stay in frame.

These numbers are the acceptance targets in §15 (T1, T1c).

**Aspect handling:** `φ_eff = clamp(max(φ, 2·atan(tan(hRef/2)/aspect)), φ, 55°)`, where `hRef = 2·atan(tan(φ/2)·16/9)`. A 4:3 or 3:2 Chromebook keeps the same horizontal coverage as 16:9. Half court plus margins stays visible. E.

**Focus target (per frame):**

```
// 1. raw target
if passInFlight and passTo known:  T = receiver.xz            // anticipate the catch, don't chase the ball
elif ballState == 'shot':          T = lerp(shotOrigin.xz, rimXZ(shotDir), 0.5)  // frozen at release
else:                              T = ball.xz
// 2. end view (CourtSight, Tight): the focus is the play itself, no rim bias
T.x = clamp(T.x, -13, 13)
T.z = clamp(0.12*T.z, -1.0, 1.0)                             // M: Corner Rule, weak lateral follow
//    sideline rigs keep their own x rules (§2.5)
// 3. the same view on offense and defense (it always looks at the basket being attacked)
// 4. transition look-ahead
transition = (t_since_possession_change < 4.0 s) && (ball.x*dir < 0 || |ballVel.x| > 4)
if transition: T.x += clamp(ballVel.x * 0.35, -2.5, 2.5)     // E [CAM §1], [AI §14]
              + clamp(ballVel.x * 0.12, -1.2, 1.2)          // spring-lag feed-forward (Wave 1 fix, CAM T6)
// 5. height
Ty = 1.0 + (LockElevation ? 0 : 0.30*max(0, ball.y - 2.5))   // E [CAM §1]
// 6. smoothing (critically damped, speed-capped)
F.x = smoothDamp(F.x, T.x, vx, transition ? 0.12 : 0.22, 12 m/s, dt)
F.z = smoothDamp(F.z, T.z, vz, 0.35, 6 m/s, dt)
F.y = smoothDamp(F.y, Ty,  vy, 0.30, 4 m/s, dt)
```

The 0.12 s transition spring trails a target moving at v by about v·0.12 (≈ 0.85 m at 7 m/s). That would leave the settled lead at 1.6 m instead of the 2.45 m look-ahead, and at only 1.38 m 1.0 s after a steal (T6 fail). The feed-forward term adds that lag back, so the focus settles the full 0.35 s of travel ahead. Measured at 7 m/s: 2.17 m at t0 + 1.0 s, 2.40 m at t0 + 1.5 s, never above 2.45 m.

Smoothing numbers are E. 0.22 s matches [CAM §1]'s 0.18 s half-life within tolerance. The 12 m/s cap is from [CAM §1]. The 2K26 game is ≈10% faster (S [CAM §5]), so transition uses 0.12 s.

`smoothDamp` (critically damped spring, Game Programming Gems 4 form; exported for tests):

```js
export function smoothDamp(cur, target, vel /* {v} */, smoothTime, maxSpeed, dt) {
  const st = Math.max(1e-4, smoothTime), omega = 2 / st, x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  let change = cur - target; const maxChange = maxSpeed * st;
  change = Math.max(-maxChange, Math.min(maxChange, change));
  const t = cur - change, temp = (vel.v + omega * change) * dt;
  vel.v = (vel.v - omega * temp) * exp;
  let out = t + (change + temp) * exp;
  if ((target - cur > 0) === (out > target)) { out = target; vel.v = (out - target) / dt; }
  return out;
}
```

The camera pose is computed *analytically* from smoothed F. There are no extra position/look lerps, which removes the current two-spring wobble (G5).

**Paint Push-In** (default **Off**: the competitive consensus, S [CAM §2]). When the ball is inside the lane (|x| ≥ 8.2 and |z| ≤ 2.45), D eases to 0.85·D over 0.4 s, and back over 0.6 s after the ball leaves. E [CAM §1].

**Near-bowl cull (Sightline Clear):** `cams.nearCull = {x, z, d}` is a floor plane. Seats with `x·sx + z·sz > d` are not drawn in the gameplay view. `main.js` passes it to `crowd.setCull()` and `arena.setSightline(cull, sightYaw)` (cross-area §14.5).
- **End view (CourtSight, Tight):** the normal is the reverse of the camera heading and d = 14.5. Every seat behind our near baseline is hidden, whether it sits between the camera and the court on a deep inbound or behind the camera. During a whip the plane rotates with the heading.
- **Hoop:** `arena.js` also hides the hoop the camera has trailed past (camera at |x| ≥ RIM.X − 0.6 on that end while looking away from it), so the stanchion, board and rim never block a deep inbound.
- **Other fans:** the ray-based fan and bowl tests (VIS §3.12) still hide any fan or surface that would cover the court.
- **Sideline rigs (TV):** they keep `nearCull = {0, s, 8.5}`, and the legacy `cams.nearCullZ = 8.5·s` is still output for them.
- Both outputs are `null` for every other layer, so replays and scenes keep the full bowl. E.

### 2.3 Possession Swap (flip) state machine

**Possession signal.** Never use ball velocity or pass direction (S [CAM §1], 2K25 patch 2.0). `cams.onEvent(e, sideOf)` maps delayed events to a *desired side*:

| Event | Desired side | Apply at |
|---|---|---|
| `rebound{id, offensive:false}` | side(id) | now |
| `steal{id}` | side(id) | now |
| `turnover{team}` | team | now |
| `score{team}` | 1 − team | +0.90 s (hold the make for the reaction; E) |
| `ftresult{make:true}` on the last FT | 1 − side(id) | +0.90 s |
| `tip`, then first snapshot with `po ≥ 0` | po | now |

Fallback: if snapshot `po ≥ 0` disagrees with the camera's side for > 0.30 s, treat it as a change. This fixes missed events and late joiners.

```
SETTLED(dir) ── desired≠dir ──▶ PENDING(t=0)
PENDING: t ≥ 0.15 s ──▶ SWINGING            // grace window, E [CAM §1]
         desired==dir again ──▶ SETTLED(dir)  // loose-ball tip back: no double flip
SWINGING(from=dir·ψ, to=−dir·ψ, T=0.65 s end view / 0.55 s sideline, cosine ease)   // ≈0.5 s S (nba2klab, [CAM §1])
         desired reverts ──▶ SWINGING back from current ψc, T = T·|Δψ|/(2ψ)
         t ≥ T ──▶ SETTLED(−dir), guard = 0.8 s
SETTLED with guard>0: changes are queued; when guard expires ──▶ PENDING with 0 grace
Swap Style = Snap: at PENDING→ the cut happens next frame with a 120 ms dip-to-black (hud.dip(120)), no swing.
Possession Swap = Off: dir is frozen at the user's team attack direction (or +1 when spectating).
Tip (dir = 0): ψc = 0, F → (0, 1, 0). The first possession swings from 0 to ±ψ over 0.80 s (end view) / 0.40 s (sideline).
```

**End-view whip.** ψ = 90°, so a swap turns the heading 180° (peak 435°/s).
- The camera orbits the focus F on the near side (the far side with Mirror Side). Its offset A eases from the old value to the new end's value. The orbit radius is held to ≤ 7 m and the camera rises 1 m at mid-swing.
- The pitch blends to "look at F" mid-whip, so the play stays in frame throughout (T2: F's margin is ≥ 0.1 of the frame).
- The pre-tip view (dir 0) is the centred view across the court: camera 18.7 m out on the near side, 10.5 m up, looking at F.

If a Moment Cut or Rewind Reel is active when the swing would start, set ψc straight to the target when it ends (the swing is hidden under the cut).

Settings for the other side (D, θ for defense) blend over the same 0.55 s.

### 2.4 Input basis latch (stick stays stable during a swing)

`cams.inputBasis(stickHeld)` returns the horizontal forward vector that "stick up" maps to:

```
live = normalize(look - pos) projected to the floor
if !stickHeld:                         latched = live            // re-sync whenever the stick is released
elif swinging or snapped < 0.25 s ago: return latched           // hold the world direction
else: rotate latched toward live at ≤ 180°/s                    // gentle re-alignment after a held swing
return latched
```

`stickHeld` = movement magnitude > 0.3 on the previous input frame (cross-area §14.3). E.

### 2.5 Alternate angles

CourtSight and Tight use the end-view rig (§2.2); the others use the sideline rig. They cycle with `C`. A 1.2 s chip shows the name. Every value is E unless tagged.

| Angle | Based on | Rig | ψ | θ0 | D0 / back · rmin · h0 | φ | Focus x rule | Swap | Near cull |
|---|---|---|---|---|---|---|---|---|---|
| **CourtSight** (default) | 2K (measured 2K26) | end | 90° | 14.4° | back 6.5 · rmin 13.6 · h 4.0 m | 42° | §2.2 | yes (Swing 0.65 s) | near-end plane |
| **CourtSight Tight** | 2K closer (frame 1) | end | 90° | 14° | back 5.0 · rmin 12.6 · h 3.4 m | 46° | §2.2 | yes (Swing 0.65 s) | near-end plane |
| **Sideline TV** | Broadcast | side | 0° | 20° | 24 m | 32° | `0.85·ball.x + 1.8·dir`, clamp ±11 | no | z > 8.5 |
| **Rafters** | High | side | 0° | 47° | 21 m | 40° | `0.6·ball.x` | no | no |
| **Ride-Along** | Drive | side | 70° | 18° | 9 m | 50° | ball, no rim bias, z ×0.8 | yes (Snap) | no |

Sideline rigs (E): `D = D0·k`, `θ = θ0 + lerp(−8°, +8°, Elevation/10)`, and pos = F − D·cos θ·(sin ψc, 0, −cos ψc·s) + D·sin θ·ŷ, look = F. Height checks: TV is at y 9.2, z 22.6. Rafters is at y 16.4 m, below the ceiling rig and clear of the jumbotron (bottom 13.1 m at |x|, |z| ≤ 3.2) for every focus.

**Screen Jolt** (default On solo, Off when ≥ 2 humans; E): an impulse `a` decays with τ = 0.25 s. Position offset = `a·(sin(53t), 0.8·sin(71t+1), 0)` in camera-right/up space. Amplitude by trigger: dunk 0.035 m, block 0.025 m, charge 0.030 m (S trigger list [CAM §2]; E amplitudes).

**FT Line Cam** (layer 1; used in every angle, including Ride-Along; fixes G10). MEASURED from the 2K26 free-throw camera (`2k-camera-measured.md` §5). Shooter S, `dir` = shooter's attack direction:
- pos = (S.x − 9.55·dir, 4.14, 0): on the long axis.
- Heading +dir·x, pitch 13.8° down, φ 39°.
- Frame: rim at (0.50, 0.27), shooter's feet at v ≈ 0.75.
- Enters 0.40 s after `ftstart`. Exits per §2.1.

**Lobby Drift:** keep the current overview orbit (`cameras.js:129-134`) for the lobby only.

### 2.6 Camera settings data

```js
// persisted by hud.js under localStorage 'hh-pres-v3' (key 'cam'); pushed with cams.setSettings(cam)
const CAM_DEFAULTS = {
  angle: 'courtsight',
  per: {                         // one entry per angle id
    courtsight: { off: { distance: 5, elevation: 5 }, def: { distance: 5, elevation: 5 },
                  pushIn: false, mirror: false, swap: true, lockElev: false, swapStyle: 'swing' },
    tight:      { ...same, },
    tv:         { ..., swap: false },
    rafters:    { ..., swap: false },
    ride:       { ..., swapStyle: 'snap' },
  },
  jolt: 'auto',                  // 'auto' (on solo / off multi) | true | false
};
```

Defaults: Distance 5, Elevation 5, Paint Push-In Off, Mirror Off, Swap On, Lock Elevation Off, Style Swing. All E, following the [CAM §1] proposal and the S competitive pattern in [CAM §2]. "Off" and "def" profiles are separate because 2K stores offense and defense views per angle (S [CAM §1]).

---

## 3. Dead-Ball Hold (multiplayer-safe presentation pause)

**Principle:** nothing non-gameplay may cover live play (S [CAM §3], 2K26 patches v1.3/v2.0). An authoritative server can't pause for one client. So every replay and every timeout or halftime scene runs inside a **server-agreed hold**.

- During a hold, the server freezes the simulation: no input is applied, bodies and the ball are frozen, and both clocks are stopped. Then it continues exactly where it left off (normally the pending inbound).
- Hold reasons: `replay`, `timeout`, `pregame`, `half`. Quarter breaks and final already have phases.
- **Who opts in.** Each client sends `{t:'prefs', reel:0|1|2, scenes:'full'|'quick'}`, where reel 0 = Off, 1 = Sometimes, 2 = Often. The server uses the **minimum** across humans. In a solo room (1 human) defaults are Sometimes/full. When ≥ 2 humans are present, the client defaults are Off/quick. That mirrors 2K's online norm (S [CAM §2,7]).
- **Skip Vote.** Any local skip input ends the scene *for that client* immediately (wipe back to the frozen live court) and sends `{t:'skip'}`. The server ends the hold once every human has voted, and never earlier than 1.2 s after the hold started. A waiting client shows the chip "Waiting for players · 1/2".
- The server rolls the replay probability (same seed for everyone), so all clients play the identical clip.

Protocol details are in §12.

---

## 4. Moment Cuts (short cinematic cuts in natural dead-ball gaps; no hold needed)

The window is fixed by the server's existing inbound timing: setup happens 1.1 s after a score (`game.js:1567`). A Moment Cut may run during `[score + 0.25 s, score + 1.25 s]`. It ends 0.15 s after inbound setup, so it also hides the inbound teleport (`resetBody`, `game.js:370`).

The server must guarantee the inbound pass can't happen earlier than setup + 0.45 s (§14.1). That gives the required ≥ 0.3 s of control before the ball is live (E [CAM §3]). Any user input skips the cut on the same frame. A cut never starts if the local user is the inbounder.

| Option | Values | Default solo / multi | Tag |
|---|---|---|---|
| Big-Play Cuts | On / Off | On / Off | S option [CAM §3]; E defaults |
| Post-Score Close-ups | Never / Sometimes / Often | Sometimes / Never | S option [CAM §3]; E defaults |

Triggers and probabilities (E; cooldown 45 s game clock between cuts [CAM §3]):

| Trigger | Probability | Shot |
|---|---|---|
| Dunk or alley-oop | 0.6 (Big-Play) | **Rim Close**: pos = (dir·(12.425+1.0), 3.4, dunker.z+2.6·s), look = dunker head, φ 44° |
| Make with `release.perfect` and a three | 0.6 (Big-Play) | **Shooter Reaction**: pos = shooter + 3.0 m toward the camera side, y 1.7, look = head, φ 32° |
| Any other make | Sometimes 0.12 / Often 0.30 (Post-Score) | Shooter Reaction |

A Rewind Reel hold that follows the same score takes precedence. In that case no Moment Cut plays.

---

## 5. Rewind Reel (replays)

### 5.1 Triggers (server-rolled; one per dead ball; cooldown 40 s game clock except buzzer-beaters)

| Kind | Server condition | Sometimes | Often | Hold `dur` |
|---|---|---|---|---|
| `dunk` | score kind dunk with a defender within 1.2 m at the gather (poster), else any dunk at half probability | 0.7 / 0.35 | 1.0 / 0.6 | 6.2 s |
| `alleyoop` | score kind alleyoop | 0.8 | 1.0 | 6.2 s |
| `block` | block, then the ball goes dead or the defense secures it | 0.4 | 0.8 | 6.4 s |
| `three` | made three from ≥ 8.5 m (28 ft) | 0.3 | 0.6 | 6.3 s |
| `andOne` | score with andOne (uses the shot kind's angles) | 0.5 | 0.9 | 6.3 s |
| `ankle` | ankle event, then the possession ends in a score | 0.5 | 0.9 | 5.8 s |
| `buzzer` | make with clock ≤ 0.0 on release-to-score (quarter end) | 1.0 | 1.0 | 6.5 s |

Probabilities for dunk, block, three, andOne and buzzer are from [CAM §7] (E there). Alley-oop, ankle and the durations are E.

The hold starts at the moment the inbound would have been set up (score + 1.1 s), or at the block's dead ball. The hold event carries `{kind, tick, ids}`.

### 5.2 Clip and angle sequence

Clip times are relative to the event tick (score/block/ankle). Segment speeds blend over 150 ms real time. The real-time total is ≤ `dur − 0.9 s` (wipes plus margin).

| Kind | Segment 1 | Segment 2 | Real time |
|---|---|---|---|
| dunk / alleyoop / andOne(dunk, layup) | CourtSight, −2.6 → −0.6 s @1.0× | **Under-Rim**, −0.6 → +0.9 s @0.45× | 5.3 s |
| block | CourtSight, −2.4 → −0.5 @1.0× | **Sideline Low**, −0.5 → +1.0 @0.40× | 5.65 s |
| three / andOne(jumper) | CourtSight, −3.0 → −1.5 @1.0× | **Shooter's Shoulder**, −1.5 → +0.5 @0.50× | 5.5 s |
| ankle | **Orbit** r 4.5 m, −1.2 → +1.0 @0.45× | — | 4.9 s |
| buzzer, game-winner in Q4/OT | **Orbit Replay** (showcase): 360° in 3.0 s real, r 6 m, y 1.8 m, @0.25× | CourtSight wide, rest @1.0× | ≤ 5.6 s |

[CAM §7] specifies "−3.5 s to +1.5 s; CourtSight 1.0×, then a low angle 0.5×". The Orbit Replay shape follows [FEEL §7] (radius 4–6 m, height 1.2–2 m). Everything here is E within those.

Replay camera poses (computed every frame from the replay sample; `sgn` = sign of hoop x `hx`):
- **Under-Rim**: pos = (sgn·13.7, 1.15, z0) with z0 = −2.4·sign(dunker.z at event) (the side opposite the approach; +2.4 if z ≈ 0). pos.z eases toward 0.6·z0 over the segment. look = (sgn·12.1, 2.85, 0). φ 52°.
- **Sideline Low**: P = block point. pos = (P.x − 1.5·sgn + 0.4·t, 1.6, P.z + 6.0). look = (P.x, 2.4, P.z). φ 40°.
- **Shooter's Shoulder**: S = shooter (tracked until release, then frozen). u = horizontal unit vector S → rim, n = perpendicular toward the camera side. pos = S − 2.6u + 0.9n + (0, 2.1, 0). look = lerp(S + (0, 2.2, 0), rim, 0.65), blended 50% toward the ball once it is in flight. φ 40°.
- **Orbit**: C = midpoint of the event's two actors (or the ball). Angle advances at 360°/segment real time. y 1.7. look C + (0, 1.5, 0). φ 38°.

Rendering reuses `updateWorld(sample, dt, animDt = dt·speed, isReplay=true)` (no change), and arena effects come from `world.arena.replayEffect` (no change).

### 5.3 Clip storage for the Intermission Reel

When a reel clip ends, or when a qualifying event happens with Reel Off, copy that clip's snapshot slice (event −3.0 → +1.0 s, ≤ 80 snapshots at 20 Hz) and its events into `reel.saved[]`. Max 8 per half, ranked by kind weight (buzzer 5, alleyoop 4, dunk 4, block 3, ankle 3, three 2, andOne 2). Lite keeps max 4. Memory is ≤ 8 × 80 × ~1.2 KB ≈ 0.8 MB.

### 5.4 Heat Wipe (original stinger)

A full-screen overlay owned by `hud.js`:
- Two skewed bands (−12°): a team-primary band 62 vw wide, trailed by a graphite band (#0d1118) 30 vw wide.
- They travel left to right across 320 ms with `cubic-bezier(.7,0,.3,1)`. The screen is fully covered from 140 ms to 180 ms. The cut happens at 160 ms.
- The covered moment shows our own "HH" monogram (game identity, original) at 40% opacity.
- Transform-only animation, so it is Lite-safe.
- `hud.wipe(color)` returns a Promise that resolves at the cut point.

### 5.5 Replay HUD

- Game Strip hidden.
- A **"REWIND"** tag top-left (graphite chip, 2 px team-colour left rule, blinking 6 px dot at 1 Hz) plus the kind word ("DUNK", "BLOCK"…). It hides with the wipe.
- Skip hint "Esc / any button" at 60% opacity.
- The jumbotron already shows replay mode (`arena.jumbo.replay`).

---

## 6. Game-flow scenes (SceneDirector in `replay.js`)

Scenes are timelines of `{t0, t1, cam: PoseProvider, overlay?: [name, data], audio?: cue}`. They run only in dead phases or holds. Any input skips the current *segment* locally. Esc skips the whole scene and sends a Skip Vote. Times are E unless marked.

### 6.1 Tip-Off Show (server pregame: 26 s full, 8 s quick)

S structure: arena establish → light show → warm-ups → PA lineup intros, home last → tip [CAM §8].

| t (s) | Segment | Camera | Overlay / audio |
|---|---|---|---|
| 0–4 | Establish | Crane, Catmull path (−26,17,22) → (−18,13,21) → (−14,11.5,19). look (0,2,0) → (0,1.2,0). φ 50 → 42 | Arena light show on (§14.6). House Voice: "Welcome to {home city}!" Arena Pulse target 0.6 |
| 4–6 | Warm-ups A | **Low Hoop** at the home basket: pos (±13.4, 1.2, 3.0), look (±8, 1.6, 0), φ 55 | — |
| 6–8 | Warm-ups B | **Bench Track**: pos (−6+2t, 1.5, 8.6), look pos + (2, −0.1, −8.6), φ 45 | — |
| 8–13.5 | Away starters, 5 × 1.1 s | **Portrait** per player P (height H): pos (P.x+0.8, 0.85H, P.z+3.6), look (P.x, 0.88H, P.z), φ 28. Lite: z+4.6, φ 30 | `lineupCard` bottom-left. House Voice, flat: "{position}, number {n}, {name}". Pulse −0.02 each |
| 13.5–21 | Home starters, 5 × 1.5 s | Portrait | Same card. House Voice, loud: rate 0.9, volume 1.0, "...number {n}... {FIRST} {LAST}!" Pulse +0.06 each |
| 21–26 | Centre Circle | Crane pos (0,9,15) → (0,4.2,10.5), look (0,1.8,0), φ 40 → 36. At 25.4 s, blend 0.6 s into the CourtSight tip | Game Strip slides in at 24.5 s. Booth: tip line |

**Quick (8 s, the default when ≥ 2 humans or Quick Start is on):** Establish 0–3, away group shot 3–5.5 (look at the away five's centroid from 9 m), home group shot 5.5–8 with the centre hand-off. Replaces `main.js:268-286` intro and `hud.showIntro`.

### 6.2 Huddle Break (timeout hold: 8 s solo, 6 s multi)

S behaviour: huddle, subs, strategy screen [CAM §8], [AI §9].

| t | Camera | Overlay |
|---|---|---|
| 0–0.32 | Heat Wipe in the calling team's colour | — |
| 0.32–3.6 | **Huddle**: orbit the calling team's centroid, r 6 m, y 3 m, 20°/s. If the server puts players in huddle formation (§14.1, optional), frame the bench point (±5.5, 0, 8.0) from (+0, 2.6, +4.0) | Context Banner: "TIMEOUT · {TEAM} · {n} LEFT" |
| 3.6–6.8 (multi: 3.6–4.8) | Rafters drift (§6.3) | `huddleHTML`: side-by-side team comparison (FG%, 3P%, FT%, REB, AST, STL, BLK, PF, team fouls) plus each team's top scorer |
| 6.8–8 | Wipe, then CourtSight at the inbound spot | Game Strip back |

### 6.3 Quarter Strip (phase `break`, 7 s) and Intermission Reel (halftime)

- **Quarter break:** wipe in, then **Rafters drift** (orbit 0.04 rad/s at y 16.4, looking at centre). Overlay `quarterStripHTML`, lower third:
  - "END OF Q{n}"
  - score
  - per team: FG%, 3P%, REB, AST, leading scorer (name + PTS)
  - At 6.4 s, blend 0.6 s to CourtSight centre for the tip.
- **Halftime** (server `break` after Q2: 20 s full, 12 s quick, skippable):
  - 0–2 s: Rafters plus a "HALFTIME" title card.
  - 2–17 s: up to 3 saved clips (§5.3), each trimmed to 4.5 s real time and played with its normal angle sequence, Heat Wipe between them.
  - 17–20 s: `intermissionHTML`, first-half leaders (PTS/REB/AST per team) and team shooting splits.
  - With no saved clips, skip straight to the leaders panel.
  - Original take on a halftime show: no studio set, no broadcaster.

### 6.4 Final Horn (phase `final`, 15 s)

| t | Camera | Overlay |
|---|---|---|
| 0–3.5 | **Ground Swirl** around the winning team's top scorer: r 4.5 m, y 1.4 m, 25°/s | Booth final line, Pulse +0.4 (home win) or groan bed (home loss) |
| 3.5–9 | Slow push-in on the same player: D 4.5 → 3.2 m, φ 30 | `starCardHTML` (Star of the Night) |
| 9–15 | Rafters drift | Existing `summaryHTML` plus countdown |

Star of the Night = max of `gameScore + 2.5·(winner)`, as in `panels.js:14-27`. That is [CAM §8]'s formula minus TOV, because our stats have no turnover column (TOV is requested in §14.1).

---

## 7. On-court indicators

World-space floor decals live in a **new render module `client/world/courtmarks.js`**. That file is outside this area's file list, so §14.2 asks the renderer owner to create it from this spec. Screen-space items live in `hud.js`.

Visual language for everything here: thin open arcs and diamond pips. No full rings with pointers and no 2K arc art. Defaults are E; option lists are S where marked.

### 7.1 Footprint Marker (controlled player)

S options [CAM §4]: visibility, graphic, colour, size.

- **Shape:** an open inner arc (r 0.40–0.44 m) spanning 300°, with the 60° gap centred on the player's facing. A 0.10 m chevron sits in the gap and points forward.
- **Burst pips:** 3 diamonds (0.09 m) on r 0.53 m at 150°, 180° and 210° relative to facing (behind the player). Lit = available charge.
  - 3 per possession, refilled on shot-clock reset (S [AI §8]).
  - A spent pip fades to 15% over 120 ms.
  - Data: snapshot field `bc` (§12). Without it, pips are hidden.
- **Gas arc:** r 0.56–0.585 m, a 100° arc on the left side. Length = energy fraction.
  - Visible only when energy < 0.60 or while sprinting.
  - Colour: amber → red below 0.30.
  - Fades in and out over 200 ms. Replaces the bar at `hud.js:299-311`.
- **Colours:** Amber #ffc23d (default), Mint #5cf0b0, Ice #7cc8ff, Rose #ff7aa8.
- **Opacity** pulses 0.75 ↔ 0.90 at 0.8 Hz. With the ball it is a steady 0.95.
- **Size** 70–130% (default 100%).
- **Other human players** in the room get the inner arc only, in their team glow colour at 45% opacity (co-op awareness). Bots get nothing (fixes G19).
- **Name text** (`hud.js`, DOM): None / Name / Number+Pos, default Name. 11 px condensed caps, projected 18 px under the marker centre, for the local user only.
- Rendering: excluded from planar reflections. `depthWrite false`, `renderOrder 3`. At most 4 draw calls.

### 7.2 Tag glyphs (pass targets)

S behaviour [CAM §4]: hold the modifier and icons appear over teammates.

- One chip per teammate, ordered to match the server's icon semantics (teammates by slot, skipping yourself → icon1..icon4).
- Label is the actual input:
  - keyboard: `1 2 3 4`
  - gamepad (`input.js` mapping): `A B X Y`
- **Gamepad:** shown only while RB is held. Appears ≤ 80 ms after press (E [CAM §4]).
- **Keyboard:** shown at 55% opacity whenever the user is the ball handler. Flashes to 100% for 400 ms on a digit press.
- Chip: 22 px rounded square, graphite fill, 2 px team-glow border, condensed bold label. Anchored 0.35 m above the head. Pop-in 120 ms, scale 0.7 → 1.

### 7.3 Assignment Pointer (who-to-guard) and Board Read pulse

- **Assignment Pointer:**
  - Floor strip from the user's feet to the assigned man: 0.06 m wide, dashed 0.25/0.15 m, white at 55%.
  - Ends in an open bracket (two L shapes, 0.35 m) around the target's feet.
  - Shows for 1.5 s when your team switches to defense, and while the user is > 4 m from his man for > 1.5 s.
  - Default **on for difficulty 0–1, off for 2–3** (E [CAM §4]).
  - Data: `assign` event (§12). Hidden if absent.
- **Board Read pulse** (S 2K26 [CAM §4]): on `rebound{timing:'good'}` for the user (or a well-timed jump event from the defense area), a mint ring expands from r 0.3 to 0.8 m over 150 ms and fades.

### 7.4 Shot Clock Overhead (`hud.js`, DOM)

- Off / Last 10 / Full, default **Last 10**. Option list S [CAM §4]; the competitive default is S.
- A 26 px square counter projected 0.45 m above the **ball handler's** head while the local user's team has the ball.
- White → amber at ≤ 5 → red with a 2 Hz pulse at ≤ 3. Tenths below 5.
- Hidden when `sc ≥ c` (game clock shorter than shot clock), matching the existing rule at `hud.js:348`.

### 7.5 Release Report and Splash Flash (`hud.js`, DOM above the shooter)

S basis [CAM §5], [SHOOT §1]. Modes Off / Mine / Simple / Full; default **Simple** (grade only, local user's shots). Full adds teammates' shots and a second line.

- **Line 1, the grade.** Appears at release (raw local event, §14.4). 7-step scale [SHOOT §1]: Way Early, Early, Slightly Early, **Pure**, Slightly Late, Late, Way Late. Condensed italic, 22 px.
  - Colours: Pure #5cf0b0, Slightly #e9eef7, Early/Late #ffb23d, Way #ff5a4f.
  - The grade comes from `release.dms` (signed ms from ideal) and `release.wms` (window ms). Bands: |d| ≤ w/2 → Pure; ≤ w/2+10 → Slightly; ≤ w/2+25 → Early/Late; else Way. E per [SHOOT §1].
  - Fallback while the server lacks these fields: `dms = (m − METER_SWEET)·METER_FRAMES·16.67`, `w = 2·METER_PERFECT_W·METER_FRAMES·16.67` (or the FT width).
- **Line 2 (Full)**, +400 ms (S 2K25 order [SHOOT §1]): "COVER {pct}% · {tier} · {ft} FT".
  - Tiers from [DEF §5]: Clean < 3, Brushed 3–10, Bothered 10–20, Crowded 20–40, Buried > 40.
  - Data: `release.cov` (0–1).
- Anchored 0.55 m above the shooter's head. Exits at +1.6 s with a 180 ms fade and 8 px rise.
- **Splash Flash** (perfect release): at release, *before* the ball lands (S signature behaviour [CAM §5]).
  - A 0.6 s burst over the shooter: two concentric DOM rings scale 0.4 → 1.6, plus 6 short radial ticks, in Pure-mint.
  - Plus `sfx.perfect()`.
  - Replaces the "PERFECT RELEASE" toast (`hud.js:521-524`).

### 7.6 Shot meter placement rule (meter look belongs to the shooting area)

The meter stays in `hud.js`, but its shape is specified by the shooting area ([SHOOT §1] proposes a thin vertical bar at the hip). This area only fixes placement and visibility:
- anchored beside the shooter's hip on the side away from the Release Report
- hidden during REPLAY, SCENE and MOMENT layers
- never overlaps Tag glyphs (glyphs hide while the meter is active)

---

## 8. HUD layout, timing and Screen Clutter

### 8.1 Quiet windows (the core declutter rule)

`hud.js` computes `quiet` every frame from the snapshot:

```
quiet = ph != 'play'
     || bstate == 'dead'
     || inbounder present (any p.pstate == 'inbound')
     || holdRemaining > 0
     || (ball held && owner in his own backcourt (owner.x*attackDir(owner.side) < 0) && nearest defender > 3 m && shot clock > 8)
```

Information overlays (Context Banner, captions, analyst and filler lines) may only **start** while `quiet`. They are dismissed with a 200 ms exit when `quiet` goes false, after a minimum display of 1.2 s. E, from the dead-ball rule in [CAM §11].

### 8.2 Layer table

| Element | Information | Position | Show / hide | Tag |
|---|---|---|---|---|
| **Game Strip** | team tags, scores, period, game clock (tenths < 60 s), shot clock (red ≤ 5, tenths < 5), timeouts as 7 ticks per team, BONUS flag, possession underline | top centre, top 14 px, height `clamp(30px, 4.2vh, 46px)` | always during live play. Hidden in REPLAY and SCENE except Quarter Strip, where it reads "END Q{n}" | S content [CAM §11]; E layout |
| **Context Banner** (replaces lower-thirds `hud.js:168-193`) | subs, streaks ("3 straight makes"), player stat line after a score, fouls (personal + team), run alerts ("9–0 RUN"), timeouts, "2:00 LEFT IN Q4" | centred under the Strip, max width 560 px | quiet windows only. 3.5 s. Queue max 2, priority: foul > run > streak > scorer line > misc | S existence [CAM §11]; E rules |
| Footprint Marker + name text | §7.1 | floor + DOM | always for the local user in live play | §7 |
| Tag glyphs | §7.2 | above teammates | §7.2 | §7 |
| Shot Clock Overhead | §7.4 | above the handler | §7.4 | §7 |
| Release Report / Splash Flash | §7.5 | above the shooter | 1.6 s after release | §7 |
| Play card | called play name and step (AI area feeds `hud.playCall(name, step)`) | bottom-left, 24 px from the edges | 2 s after a call | E [CAM §11] |
| FT panel (`hud.js:366-376`) | FT n of m with pips | bottom centre | FT phase (dead ball). Unchanged | — |
| Captions (Scene Subtitles) | booth line text | bottom centre, 18% from the bottom | **Off** by default. On: quiet windows only, 3.2 s | S option [CAM §8] |
| Info bar (`hud.js:103-105`) | room, ping, cam, graphics | bottom right | hidden in live play. Shown in the lobby, breaks, while Tab is held, or when ping > 150 ms (ping chip only) | E (G27) |
| Box score (Tab) | existing table plus a **Play-by-play** column of the last 12 plays (the old feed moves here) | centre overlay | while Tab is held | E (G20) |
| System toasts | DISCONNECTED, SPECTATING, camera-angle chip | centre / bottom-right chip | as now. **No gameplay toasts** (G21): `toast()` calls for SLAM, REJECTED, SWISH, ANKLES, ALLEY-OOP, PERFECT, STRIPPED, SHOT CLOCK are removed | E |
| Name tags (`hud.js:204-252`) | — | — | **removed** except the local user's name text (§7.1) | G19 |

### 8.3 Screen Clutter presets (S concept [CAM §11]; contents E)

| Element | Full (solo default) | Competitive (multi default) | Cinematic |
|---|---|---|---|
| Game Strip | on | on | on |
| Context Banner | on | off | off |
| Footprint name text | Name | Number+Pos | None |
| Burst pips / Gas arc | on | on | off |
| Tag glyphs | on | on | on (gamepad hold only) |
| Assignment Pointer | difficulty rule | off | off |
| Shot Clock Overhead | Last 10 | Last 10 | Off |
| Release Report | Simple | Simple | Off |
| Big-Play Cuts / Post-Score | On / Sometimes | Off / Never | On / Often |
| Rewind Reel | Sometimes | Off | Often |
| Captions | off | off | off |

Every element also has an individual toggle in the Presentation panel (§10).

### 8.4 Original visual treatment ("Heat Line" style)

This keeps and extends the existing original language in `style.css`: graphite panels, condensed italic numerals (`--cond`), parallelogram cuts (`--cut`), easing `--ease`.

- **Game Strip:**
  - One continuous parallelogram ticket, graphite `rgba(13,17,24,.90)` with a 1 px inner hairline `rgba(255,255,255,.08)`.
  - Team tags are solid team-primary blocks with a 3 px secondary underline. The underline doubles as the possession marker: it slides to the possessing team's tag (220 ms) instead of the current triangle.
  - Timeouts: 7 ticks of 6 × 2 px under each tag. Lit = remaining.
  - Score change: the old number slides up and out while the new one slides in from below (260 ms, `--ease`).
- **Context Banner:**
  - Two-tier chip: a top kicker line (10 px, tracking 0.16em, muted) over a main line (condensed italic 22 px).
  - Left edge is a 4 px team-colour rule.
  - Enters by unmasking left to right (clip-path inset, 240 ms). Exits with a 200 ms fade.
- **All world-anchored DOM** (glyphs, overhead clock, release report, name text) uses `transform: translate3d` only. Positions update every frame (High/Medium) or every 2nd frame (Low/Lite).
- **Motion:** enter 180–260 ms ease-out, exit 160–200 ms ease-in. Nothing loops except the 0.8 Hz marker pulse and the ≤ 3 s shot-clock pulse.
- **`.hh.lite`:** removes all `filter: drop-shadow`, `backdrop-filter`, `text-shadow` stacks and gradients on per-frame elements.

---

## 9. Booth Engine (commentary) and Arena Pulse (crowd)

Both live in `commentary.js`. `hud.js` wires them up.

### 9.1 Voices

| Voice | Role | speechSynthesis setup (E) |
|---|---|---|
| **PxP** | play calls | voice A, rate 1.08, pitch 1.0 |
| **Analyst** | colour after calls, stats, storylines | voice B (≠ A if ≥ 2 English voices exist), rate 1.00, pitch 0.90 |
| **House Voice** | arena PA: lineups, home scorers, fouls, timeouts, "two minutes" | voice C if available, else A with rate 0.92, pitch 0.78. Volume by the House Voice slider |

Voice choice is deterministic per device: English voices sorted by name, prefer non-"compact". Stored in `hh-pres-v3.audio.voices`.

**Default: Booth ON** (2K's booth is on by default, S [CAM §9]). `M` still toggles it. Fictional voices only (S guidance [CAM §9]).

### 9.2 Event model and scheduler

`booth.event(GameEvent)`, where `GameEvent = {type, imp 0..1, vars, at: performance.now(), quiet: boolean, clock, q, diff}`.

Importance (E): final 1.0, buzzer 0.9, alleyoop 0.9, dunk 0.85, andOne 0.85, ankle 0.85, block 0.8, deep three 0.8, three 0.7, pick 0.65, steal 0.6, run 0.6, leadChange 0.6, tip 0.6, tie 0.55, hot 0.55, jumper 0.5, shotClock 0.5, timeout 0.5, layup 0.45, shootingFoul 0.45, foul 0.35, offReb 0.35, turnover 0.3, ftMiss 0.2, ftMake 0.15. In the Tense state, add +0.1.

Rules (E, from [CAM §9]):

1. **Freshness:** a PxP call must *start* ≤ 300 ms after `at`, or it is dropped. No `setTimeout` delays on calls. The current 850 ms and 2700 ms delays are removed (G30). Lead and tie lines fire from the score event itself.
2. **One talk slot.**
   - Idle → speak.
   - Busy and `imp ≥ max(0.7, cur.imp + 0.15)` → cancel and speak (interrupt).
   - Busy and `imp ≥ 0.85` → queue with a 1.0 s TTL.
   - Otherwise drop.
3. **Analyst follow-up:** after a PxP line with imp ≥ 0.5 ends (`onend`), if `quiet` within 4 s → 45% chance of an analyst line. It must start ≤ 1.5 s after the PxP ended, else drop.
4. **Filler** (storylines, stat notes, quarter context) only while `quiet` and the slot has been idle ≥ 6 s, at the tone state's rate (below). Voices alternate.
5. **House Voice:**
   - home scorer calls (S: the PA calls scorers [CAM §9]): "{LAST}... for THREE!" on home makes only; away makes get no PA
   - lineups
   - fouls ("Foul on number {n}")
   - timeouts
   - "Two minutes remaining in the {period}" at 2:00, or at 40% of the quarter for short quarters
   - The PA never interrupts PxP. It queues for ≤ 1.5 s.
6. **Anti-repeat:** remember the last 200 line IDs (`cat:index`) in localStorage `hh-booth-seen` and skip them while unseen variants remain. Per-game shuffle bags are kept (`commentary.js:212-229`).

### 9.3 Tone state machine (S behaviour 2K26 [CAM §9]; thresholds E, scaled to quarter length `L` s)

```
tenseMargin   = max(4,  round(8  * sqrt(L/720)))     // 180 s → 4, 300 → 5, 720 → 8
blowoutMargin = max(10, round(20 * sqrt(L/720)))     // 180 → 10, 300 → 13, 720 → 20
Tense   : q >= 4 && clock < max(60, 0.4*L) && |diff| <= tenseMargin    filler 0          energy 'max'
Blowout : q >= 3 && |diff| >= blowoutMargin                             filler 1 / 20 s   energy 'calm', lighter lines
Mid     : q == 3                                                        filler 1 / 35 s   'around the league' (fictional) drop-ins
Relaxed : otherwise (q 1–2)                                             filler 1 / 25 s   storylines
Precedence: Tense > Blowout > Mid > Relaxed. Re-evaluated on every snapshot; hysteresis 3 s.
```

### 9.4 Line library (v3 minimums; all lines original)

Each category needs ≥ 6 variants per energy level `{calm, up, max}` for play calls, and ≥ 8 lines for filler categories. Tokens: `{name} {last} {team} {city} {from} {n} {pts} {fgm} {fga} {period} {a} {b} {fts}`.
- Existing categories (`commentary.js:4-197`) get energy tags.
- New categories: `stealBreak`, `deepThree`, `poster` (only when the server marks a poster, since `"That's a poster!"` currently fires on every dunk at `commentary.js:22`), `clutchMake`, `goAhead`, `twoMin`, `timeout`, `huddleOut`, `quarterOpen`, `halftime`, `analystScorer` (e.g. "{name} has {pts} on {fgm}-of-{fga} shooting."), `analystDefense`, `analystRun`, `fillerRelaxed`, `fillerMid`, `fillerBlowout`, `paScorer`, `paLineup`, `paFoul`, `paTimeout`, `paTwoMin`, `paWelcome`.

### 9.5 Arena Pulse (crowd hype model; home = side 0)

E, from [CAM §10]:

```
hype ∈ [0,1]; baseline b = 0.35 (+0.15 showcase/playoff flag); decays to b with half-life 6 s
impulses (home positive / away-made events negative "groan" layer):
  made 2 +0.05 · made 3 +0.10 · dunk +0.15 · poster +0.25 · block +0.12
  steal into break +0.10 (+0.15 at the finish) · lead change in Q4 +0.20
  opponent timeout during a home run ≥ 8–0 +0.30
run tracker: unanswered run ≥ 7 points → b += 0.1 until answered
clutch: last 2:00 (or 0.4·L) of Q4, |diff| ≤ 5 → b = max(b, 0.6)
```

Outputs:
- Crowd bed: `sfx.crowdAmbience(0.22 + 0.62·hype)`, throttled to Δ > 0.015. Replaces `hud.js:402-420`.
- Home make → `sfx.cheer(0.5 + impulse·4)`. Away make → `sfx.groan(impulse·4)` plus `sfx.cheer(0.2)` for the travelling fans. This replaces the team-blind cheer at `hud.js:470`.
- Chants: `sfx.chant('defense')`, a two-beat loop every 1.6 s, while home defends in the frontcourt with hype > 0.5 and shot clock > 6. Stop on possession change.
- Away FT: `sfx.murmurRise()` during the routine. Home FT: bed × 0.6 (hush).
- Visual crowd: `crowd.update(dt, 0.05 + 0.35·hype)` and `crowd.setHype(hype)` → 4 tiers (sit < 0.35, lean < 0.55, stand < 0.8, jump ≥ 0.8), with per-fan phase offsets of 0–0.8 s (§14.5).
- Camera flash sparkles in the stands: big plays with hype > 0.7. Toggle "Arena Photo Flashes", default On (S toggle [CAM §10]).

### 9.6 Audio mix presets (S concept "Audio Presentation" [CAM §9]; values E)

| Preset | Booth | House Voice | Crowd | SFX |
|---|---|---|---|---|
| **Broadcast** (default) | 80 | 55 | 60 | 70 |
| **Seats** | 0 | 90 | 90 | 60 |
| **Floor** | 0 | 40 | 55 | 95 |

There is no in-game music (we have none). Any slider move switches the preset to "Custom".

---

## 10. Presentation panel (settings UI)

- **Open** with **P** (keyboard, owned by the UI) or a gamepad **Start tap** (§14.3). Esc or P closes it. Online it does not pause the game. A solo pause is an optional server request (§14.1).
- **Built by** `panels.presentationPanelHTML(settings)`, driven by `hud.js`. Keyboard navigation: arrows/WASD + Enter. Gamepad: D-pad + A/B.
- **Tabs:**
  - **Camera:** Angle; Offense/Defense sub-tabs with Distance 0–10 and Elevation 0–10; Paint Push-In; Mirror Side; Possession Swap; Lock Elevation; Swap Style; Screen Jolt.
  - **Presentation:** Rewind Reel (Off/Sometimes/Often); Big-Play Cuts; Post-Score Close-ups; Scenes (Full/Quick Start); Captions.
  - **HUD:** Screen Clutter preset plus every element toggle from §8.3; Footprint colour, size and name text; Release Report mode; Shot Clock Overhead mode.
  - **Audio:** Booth on/off, mix preset, 4 sliders.
- **Live preview:** camera changes apply immediately. A "Reset to default" button on every tab (S [CAM §1]).
- **Persistence:** localStorage `hh-pres-v3` = `{v:3, cam, pres, hud, audio}`. One profile for all rooms (S newer 2K behaviour [CAM §1]). Changes to `pres.reel` and `pres.scenes` are sent to the server as `prefs`.

---

## 11. Lite / Chromebook

- **Camera math:** O(1) per frame, no cost change. The near-bowl cull *removes* the near lower bowl (≈ 1,600 fan instances at full density) in gameplay. That's a net GPU win.
- **Replays and scenes** reuse the live scene graph: no extra render targets, DOF, motion blur or crossfades. Snap and Heat Wipe are CSS transforms.
- **Portrait shots** on Lite use the LOD body: distance 4.6 m, φ 30°.
- **Reel storage** max 4 clips. The Intermission Reel plays at most 2.
- **HUD:** `hud.setPreset('lite'|'low')` adds `.hh.lite`.
  - no filters, no shadows on per-frame nodes
  - world-anchored DOM updates every 2nd frame
  - at most 8 projected elements (1 name + 4 glyphs + clock + report + splash), down from 10 tags today
- **Booth:** speechSynthesis runs out of process on ChromeOS. If `getVoices()` is empty after 2 s, the Booth disables itself silently and captions stay off.
- **Budgets** (E; checked in B3): `cams.update` ≤ 0.15 ms, `hud.update` ≤ 0.8 ms, `presentation.update` ≤ 0.2 ms per frame, average on a Lite device.

---

## 12. Protocol and contract changes (consolidated)

**Client → server (new):**
- `{t:'prefs', reel:0|1|2, scenes:'full'|'quick'}`, sent on join and on change.
- `{t:'skip'}`: Skip Vote for the current hold, pregame or halftime.
- `{t:'timeout'}`: request a timeout (honoured when the team has the ball or after a made basket, per S [AI §9]).

**Server → client (new or extended):**
- `ev hold{why:'replay'|'timeout'|'pregame'|'half', dur, kind?, tick?, ids?, team?}` and `ev resume{why}`.
- `ev timeout{team, left}`.
- `ev assign{id, target}`: the local user's defensive matchup changed (optional, defense area).
- `release{…, dms, wms, cov}`: signed timing error ms, window width ms, coverage 0..1 (shooting area).
- `rebound{…, timing:'good'|'ok'|'none'}` (defense area).
- `score{…, poster:bool}` (poster dunk flag).
- Snapshot additions:
  - `hd` = hold seconds remaining (0 = none)
  - `hw` = index into `['replay','timeout','pregame','half']`
  - `to:[home, away]` = timeouts left
  - `bc` = burst charges of the body each seat controls, packed as `[[id, n]…]` only for human-controlled bodies, and only if the handling area adds them

**Server behaviour:**
- Hold freezes simulation and clocks.
- Pregame phase length: 26 s if all humans chose `scenes:'full'`, else 8 s.
- Halftime break: 20 s / 12 s.
- Skip votes end holds (min 1.2 s).
- Inbound pass not allowed before setup + 0.45 s (humans included).
- 7 timeouts per team.

**CONTRACT §7 additions** (`createHud` return):
`wipe(color) → Promise`, `dip(ms)`, `scene(name|null, data)`, `releaseNow(e)`, `setPreset(name)`, `presentation` (getter), `onPresentation(fn)`, `quiet` (getter), `playCall(name, step)`, `crowdLevel()` (Arena Pulse hype for the renderer).
`hud.update` ctx gains `input:{device:'kb'|'pad', mod:boolean}`, `hold:{why, left}`, `layer` (top camera layer name), `marks` (projected anchor helpers unchanged).
`showIntro` is deprecated (kept as a no-op).

**Camera API** (`cameras.js`, used by `main.js`):
`setSettings(cam)`, `cycle()`, `onEvent(e, sideOf)`, `update(dt, ctx)`, `inputBasis(stickHeld)`, `push/pop(layer, provider, blend)`, `bump(kind)`, `nearCull` (`{x, z, d}` plane) and the legacy `nearCullZ`, `sightYaw`, `state` (debug: `{layer, angle, mode, dir, yawDeg, swinging, F, D, theta, h, along, camH, fov, nearCull}`).

**Presentation API** (`replay.js`):
`new Presentation({net, cams, hud, sfx})`, `onEvent(e, now, k)`, `onSnapshot(s)`, `update(dt, now, liveSnap) → {sample|null, speed, fired[]}`, `skip(all)`, `isReplay`, plus `debug.fakeHold(kind, dur)` for tests.

**Keyboard (CONTRACT §7):** the UI also owns **P**. The renderer adds **T** (timeout). Gamepad **Back/View** = timeout (2K mapping, S [AI §12]). Camera cycling moves to `C` and the Presentation panel.

---

## 13. File-by-file changes (this area)

### `client/world/cameras.js` (rewrite, ~450 lines)
- Exports `ANGLES` (table §2.5), `CAM_DEFAULTS` (§2.6), `smoothDamp`, `rigPose(params, F, yaw, side, out)`, `class CameraDirector`.
- CourtSight focus pipeline (§2.2), aspect handling, Paint Push-In, Lock Elevation.
- Possession Swap state machine (§2.3), driven by `onEvent` and the `po` fallback. Snap uses `hud.dip` via a callback passed to the constructor.
- Override stack and blends (§2.1). FT Line Cam as layer 1. Lobby Drift.
- Input basis latch (§2.4). Screen Jolt (§2.5). `nearCull` / `nearCullZ` outputs. `state` getter for tests.
- Removes auto-zoom (G4), the fixed basis (G2) and the player/baseline modes. Baseline geometry moves to replay.js as a replay pose.

### `client/world/replay.js` (rewrite into the presentation director, ~500 lines)
- `ReplayDirector` (Rewind Reel): starts **only** on `hold{why:'replay'}` (or `debug.fakeHold`) and plays the `kind` sequence from §5.2 with 150 ms speed ramps. It ends ≥ 0.4 s before the hold ends. Wipes come via `hud.wipe`.
- Saved-clip store (§5.3) for halftime.
- Pose providers: Under-Rim, Sideline Low, Shooter's Shoulder, Orbit, Orbit Replay, Portrait, Crane (Catmull path), Low Hoop, Bench Track, Rafters drift, Ground Swirl, Rim Close, Shooter Reaction.
- `SceneDirector`: Tip-Off Show (full/quick), Huddle Break, Quarter Strip, Intermission Reel, Final Horn (§6). Timelines are data arrays.
- `MomentCuts` (§4): window `[score+0.25, score+1.25]`, cooldown, probabilities, skip on input, suppressed when the local user is the inbounder.
- `Presentation` facade (API §12). Removes the live-play replay requests (G11). Input is never neutralised during live play.

### `client/ui/hud.js`
- Quiet-window computation (§8.1). Context Banner queue (replaces lower-thirds). Game Strip timeouts, possession underline and hold states.
- Removes: 10-player name tags (keeps only the local user's name text), the event feed (moved into the Tab box score as play-by-play), and gameplay toasts.
- Adds: Tag glyphs, Shot Clock Overhead, Release Report + Splash Flash (`releaseNow`), Heat Wipe + dip overlay, REWIND tag, Skip Vote waiting chip.
- Scene overlays via `scene(name, data)`: `lineupCard`, `quarterStrip`, `huddle`, `intermission`, `starCard`, `title`.
- Presentation panel (P), settings persistence (`hh-pres-v3`), `onPresentation` notifications. `setPreset` → `.hh.lite`.
- Booth wiring: every `event(e)` becomes a `GameEvent` with `quiet`. Arena Pulse is ticked from `update()`. Info bar visibility rule. Booth default ON.

### `client/ui/commentary.js`
- `class Booth` (voices, scheduler, freshness, follow-ups, filler, PA, tone state machine, anti-repeat), `class ArenaPulse` (§9.5).
- v3 line library with energy tags and new categories (§9.4). Keeps the existing shuffle-bag `pick` logic.
- Exports `TONE_STATES`, `importanceOf(type)` for tests. `Commentary` stays as a thin alias of `Booth.say` for compatibility.

### `client/ui/panels.js`
- Adds `lineupCardHTML(player, team)`, `quarterStripHTML({snap, stats, players, teamFor})`, `huddleHTML(...)`, `intermissionHTML(...)`, `starCardHTML(...)`, `presentationPanelHTML(settings, tab)`, `pbpHTML(list)`.
- `boxScoreHTML` gains a play-by-play column. `introHTML` is kept (used by Quick show group shots).

### `client/style.css`
- Styles for: Game Strip changes (ticks, underline, number roll), Context Banner, Tag glyphs, Shot Clock Overhead, Release Report, Splash Flash, user name text, Heat Wipe, dip, REWIND tag, waiting chip, lineup card, quarter strip, huddle board, intermission, star card, presentation panel.
- `.hh.lite` reductions. `.hh.scene` hides gameplay HUD.
- Deletes the `.hh-feed` on-court positioning and the `.tg` multi-tag styles.

---

## 14. Cross-area requests (files this area does not own)

1. **`server/game.js`, `server/bots.js`, `shared/constants.js` (server/rules):**
   - Dead-Ball Hold system with the freeze semantics in §3.
   - `prefs`, `skip` and `timeout` messages. Snapshot `hd`, `hw`, `to`. Events `hold`, `resume`, `timeout`.
   - Replay trigger table and probabilities (§5.1), with server RNG and the 40 s game-clock cooldown. `REPLAY_HOLD` durations as constants.
   - Pregame 26 s / 8 s. Halftime 20 s / 12 s.
   - Inbound pass minimum setup + 0.45 s for humans too (`game.js:372` sets `inbWait` for bots only).
   - 7 timeouts per team. CPU timeout logic per [AI §9].
   - Optional: huddle formation during timeout holds. Optional: solo-room pause while the Presentation panel is open.
   - Add `poster` to `score` (defender within 1.2 m at the gather). Add a TOV column to `stats` (for the Star formula).
2. **New file `client/world/courtmarks.js` (renderer owner):** Footprint Marker, Burst pips, Gas arc, other-human arcs, Assignment Pointer, Board Read pulse, exactly as §7.1 and §7.3. API: `new CourtMarks(scene, gfx)`, `update(dt, {me, others, energy, sprinting, burst, assignTarget, facing})`, `pulse(kind)`. Replaces the ring at `main.js:98-108, 420-425`.
3. **`client/world/input.js`:**
   - expose `device` ('kb'|'pad'), `modHeld` (RB), `stickHeld` (|stick| > 0.3 last frame)
   - add `T` → `actions.timeout()`
   - gamepad Back/View → timeout (replaces camera cycle at `input.js:112`)
   - Start tap (< 250 ms) → `actions.panel()`, Start hold → box score
4. **`client/main.js` glue:**
   - `const pres = new Presentation({net, cams, hud, sfx})`
   - `handleEvent`: call `cams.onEvent(e, sideOf)` and `pres.onEvent(e, now, k)`. Delete the `replay.request` calls (`main.js:241-258`) and `cams.bump(0.8)`; jolt comes from `cams.onEvent`.
   - `onRawEvent`: local `release` → `hud.releaseNow(e)`
   - `inputStep`: `input.read(cams.inputBasis(input.stickHeld))`; delete the replay input neutralisation (`main.js:218`)
   - Delete the intro code (`main.js:268-286`)
   - `crowd.setCull(cams.nearCull)` and `arena.setSightline(cams.nearCull, cams.sightYaw)` each frame
   - `world.crowd.update(dt, hud.crowdLevel())` replaces `main.js:506-511`
   - `hud.onPresentation(s => { cams.setSettings(s.cam); net.send({t:'prefs', …}) })`
   - `gfx.onPresetChange` → `hud.setPreset(name)`
   - `hudCtx.input`, `hudCtx.hold`, `hudCtx.layer`
   - `window.__hh` adds `pres`
5. **`client/world/crowd.js`:**
   - `setCull(z|null)`: a uniform; in the vertex shader, collapse instances whose `instanceMatrix[3].z * sign(z) > |z|`
   - `setHype(h)`: 4 animation tiers, per-fan phase offsets 0–0.8 s
   - optional `flashes(on)` photo sparkles
6. **`client/world/arena.js` / `gfx.js`:** `arena.setShow('lightshow'|'none')` for the Tip-Off Show: key lights to 30%, team-colour spot sweeps at 0.5 Hz, LED ribbon chase, restored over 1.5 s.
7. **`client/audio.js`:**
   - `announce(text, {voice:'pxp'|'analyst'|'pa', interrupt, volume, onend})`, with voice selection per §9.1
   - `groan(v)`, `chant(kind)`/`stopChant()`, `murmurRise()`
   - bus gains `setMix({booth, pa, crowd, sfx})`
   - `ui()` tick for panel navigation already exists
8. **`client/world/net.js`:** `HISTORY_TICKS` 8.5 s → 12 s ([CAM §7] buffer), and `send()` passthrough for `prefs`, `skip`, `timeout`.
9. **Shooting area:** `release.dms`, `release.wms`, `release.cov`. Meter shape spec (§7.6).
10. **Defense area:** `rebound.timing`, `assign` events.
11. **Handling area:** snapshot `bc` burst charges and energy semantics (Gas Tank) if they replace `stamina`.
12. **AI area:** `hud.playCall(name, step)` feed when play calling ships.
13. **`docs/CONTRACT.md`:** apply §12.

---

## 15. Acceptance tests

Node tests run with a resolve hook so `/shared/...` imports work:

```js
// tests/v3/alias.mjs
import { register } from 'node:module';
register('./alias-hooks.mjs', import.meta.url);
// tests/v3/alias-hooks.mjs
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/shared/')) return next(new URL('../../shared/' + spec.slice(8), import.meta.url).href, ctx);
  return next(spec, ctx);
}
```

Run: `node --import ./tests/v3/alias.mjs tests/v3/camera/<file>.test.mjs`. Each test exits non-zero on failure.

Helper: `sim(cams, seconds, ctxFn)` steps `cams.update(1/60, ctxFn(t))` on a `THREE.PerspectiveCamera(36, 16/9, 0.1, 260)`, then `proj(v)` = `v.clone().project(camera)` mapped to 0..1 screen coordinates. The director sets the FOV itself (42° for CourtSight). `t05-sightline-end` checks that no fan kept by the end-view plane covers the court from the half court, the corner, a deep inbound or mid-whip. `t03` also checks the bring-up: the camera trails the ball and stops ≥ 13.0 m from the rim.

| ID | Test | Pass criteria |
|---|---|---|
| T1 framing | CourtSight defaults, po = 0, ball held at (4.9, 1.2, 0), settle 3 s. Targets are the measured 2K26 medians (`docs/research/2k-camera-measured.md`) | camera y ∈ [3.6, 4.4] (M 3.97). Yaw straight down the court ±0.5°. Pitch 14.4 ± 0.5° (M). Vertical FOV 42 ± 0.5 (M 42.3). Camera 5.0–9.3 m behind the ball and 12.9–15.0 m from the rim (M 13.9). Rim (12.425, 3.05, 0) at x ∈ [0.46, 0.56], y ∈ [0.22, 0.29] (M 0.528, 0.233). Horizon y ∈ [0.13, 0.20] (M 0.161). Far baseline y ∈ [0.42, 0.52]. Both baseline corners in frame. 2 m body at the ball 0.27–0.39 H, feet at x ∈ [0.45, 0.55], y ∈ [0.80, 0.92]. `cams.nearCull = {x:−1, z:0, d:14.5}`, `nearCullZ === null`. |
| T1c corner rule | ball handler at (12.3, 1.2, ±7.0), settle 4 s | Camera z within 1.0 m of the centred case. Yaw toward the ball ≤ 0.5°. Camera 13.0–14.2 m from the rim. Whole player in frame, feet x ∈ [0.08, 0.30] (left) / [0.70, 0.92] (right) (M 0.19). Both baseline corners, both corner-3 breaks and the arc top in frame. Rim x ∈ [0.42, 0.58]. |
| T2 swap timing | after T1 with the ball at the home rim, emit `rebound{id: away player, offensive:false}` | No yaw change before 0.15 s. The 180° whip finishes 0.80 ± 0.06 s after the event. Yaw sign flips. Max yaw rate ≤ 450°/s. Focus F stays ≥ 0.1 inside the frame on every whip frame. Camera ≤ 6.5 m high. Afterwards the rim at −12.425 and the ball handler frame per T1, mirrored. T2b: the view is the same whether the local user is on offense or defense. |
| T3 grace | po change, then a revert after 0.10 s | No swing. Yaw unchanged within 0.5°. |
| T4 no velocity flip | po = 0, ball moving −x at 10 m/s for 1.5 s | Yaw sign unchanged (no flip on ball motion). |
| T5 skip pass | `pass{to}` to a receiver 9 m across. Ball path linear over 0.6 s | Focus speed ≤ 12 m/s every frame. Camera position jerk free (Δvelocity ≤ 30 m/s² per frame). Focus within 1.2 m of the receiver 0.6 s after the catch. |
| T6 transition lead | 0.5 s after a steal, ball at −8 moving +x at 7 m/s | F.x − ball.x ∈ [1.4, 2.6] after 1.0 s. |
| T7 basis latch | stickHeld true through a swing | Live basis = the camera heading (stick up = toward the attacked basket, yaw ±90°). `inputBasis` unchanged (dot > 0.999) until release. After release, equals the live forward within 1 frame. With a held stick after the 180° whip, converges at ≤ 180°/s. |
| T8 aspect | aspect 4:3 | Horizontal FOV ≥ 68° (16:9 coverage kept). Rim, top-of-key arc point (5.675, 0, 0) and both baseline corners inside the frame. |
| T9 settings | Distance 0/10, Elevation 0/10 | Rim stop D = 17.0 / 10.2 m (±0.01). Height 3.0 / 6.0 m. θ = 10.4° / 20.4°. Profile `def` used when the local team defends, blended over 0.55 s. Every combination legal (R13). |
| T10 FT cam | `ftstart` for a home shooter at (7.8, 0, 0) | Layer = LINE after a 0.40 ± 0.05 s blend. Camera at (7.8 − 9.55, 4.14, 0), φ 39° (M). Rim x ∈ [0.47, 0.53], y ∈ [0.22, 0.32] (M 0.50, 0.27). Shooter's feet y ∈ [0.70, 0.80] (M 0.75). Returns to RIG after the last `ftresult`. |
| T11 reel gating | `replay.js` Presentation with a fake net history | `score{kind:'dunk'}` without a hold → no replay ever. `hold{why:'replay', kind:'dunk', dur:6.2}` → replay starts ≤ 150 ms after hold start (after the wipe midpoint), segments `[courtsight@1.0, underRim@0.45]`, ends ≥ 0.4 s before `dur`. |
| T12 moment cut window | score at t0, Big-Play On, rng forced | Cut active only within [t0+0.25, t0+1.25]. Simulated input at t0+0.5 → cut ends that frame. No cut when the local user is the inbounder. |
| T13 booth freshness | Booth with a fake `sfx.announce` that records start times; slot busy for 2 s with an imp-0.4 line; then a dunk (0.85) and a layup (0.45) arrive | Dunk interrupts within 0 ms. Layup dropped. A queued 0.9 event whose slot frees after 1.2 s is dropped (TTL 1.0 s). No call starts > 300 ms after its `at`. |
| T14 tone states | L = 180: (q4, clock 50, diff 3) → Tense. (q3, diff 11) → Blowout. (q3, diff 2) → Mid. (q1) → Relaxed. Hysteresis 3 s | Exact matches. Filler count over 120 s simulated Relaxed quiet time = 4 ± 1. Zero filler in non-quiet time. |
| T15 arena pulse | impulses then silence | Half-life 6.0 ± 0.2 s. A 7–0 home run raises the baseline to 0.45. An away make calls `groan`, never `cheer > 0.25`. |

**Muted browser checks** (`http://localhost:8080/?mute&room=t-cam-<rand>`; drive with any Playwright/browser tool and evaluate JS against `window.__hh`):

| ID | Steps | Pass |
|---|---|---|
| B1 live HUD declutter | join, wait for `ph==='play'` and ball live for 10 s, sample every 250 ms | `document.querySelectorAll('.tg:not(.off)').length ≤ 1`. No visible `.fd`. `.hh-toast` never shows gameplay words. `.hh-lower`/banner never visible while `!__hh.hud.quiet`. `__hh.cams.state.layer === 'RIG'` and `angle === 'courtsight'`. |
| B2 near-bowl cull | same session | `__hh.cams.nearCull.d === 14.5`, `|sightYaw| = 90°`, camera y ∈ [3.4, 7.0] (CB2). Screenshot `screenshots/v3/camfit-halfcourt.png`: end view, rim top-centre, no fans or stanchion between the camera and the court. |
| B3 Lite budget | `?mute&gfx=lite`, 20 s of play | Mean `__hh.perf.cams` ≤ 0.15 ms, `hud` ≤ 0.8 ms, `pres` ≤ 0.2 ms (the integrator wraps those calls with `performance.now()` into `__hh.perf`). Projected HUD nodes ≤ 8. |
| B4 replay under hold | `__hh.pres.debug.fakeHold('dunk', 6.2)` right after a score | `.hh-wipe` animates. Then `__hh.cams.state.layer === 'REPLAY'`, then back to `RIG` before 6.2 s. Pressing Escape mid-replay returns to RIG within 400 ms. Input bits sent during live play are never zeroed (`__hh.net` send log). |
| B5 flip in the real game | wait for a defensive rebound event | Within 1.0 s, `__hh.cams.state.dir` equals the new attack direction. Screenshots before/after saved to `screenshots/v3/b5-flip-{a,b}.png`. |
| B6 scenes | room with `scenes:'full'`, observe pregame | Lineup cards for 10 players appear in order away→home. Skip (Escape) sends `{t:'skip'}`. Solo room tips within 2 s of the skip. |
| B7 settings persistence | open P, set Distance 8, Swap Off, reload | `JSON.parse(localStorage['hh-pres-v3']).cam.per.courtsight.off.distance === 8`, and `cams.state.D` matches T9's mapping. |

---

## 16. Build order

1. `cameras.js` CourtSight rig, smoothing, Possession Swap, basis latch, near cull (with main.js and crowd.js glue). Then T1–T10 and B1/B2/B5. *Biggest single "looks like 2K" win.*
2. HUD declutter (§8.1–8.2): remove tags, feed and toasts; quiet windows; Context Banner. Then B1.
3. Courtmarks + Tag glyphs + Shot Clock Overhead + Release Report.
4. Server holds + Rewind Reel + Heat Wipe + Moment Cuts. Then T11, T12, B4.
5. Booth Engine + Arena Pulse (needs the audio.js additions). Then T13–T15.
6. Scenes: Tip-Off Show, Quarter Strip, Final Horn, then Huddle Break (needs timeouts) and Intermission Reel. Then B6.
7. Presentation panel + Screen Clutter presets. Then B7, B3.

---

## Sources

Primary URLs (full list in `docs/research/2k-camera.md` §Sources):
- https://www.nba2klab.com/nba2k-best-camera-settings (default cam, flip ≈ 0.5 s, per-angle offense/defense)
- https://hoopsgamers.com/nba-2k23-guide-best-camera-angle-pros-cons-change-mycareer-sesttings-more (setting names and ranges)
- https://noobfeed.com/articles/nba-2k26-camera-control-gameplay-settings (2K26 recommended settings)
- https://comicbook.com/gaming/news/nba-2k25-patch-notes-season-2/ and https://nba.2k.com/2k25/patch-updates/ (flip-direction fix)
- https://www.operationsports.com/nba-2k26-update-1-3-available-today-patch-notes and https://www.destructoid.com/nba-2k26-v2-0-patch-notes/ (cuts must not block play)
- https://nba.2k.com/2k26/courtside-report/presentation/ (pregame, orbit replays, commentary, crowd)
- https://nba.2k.com/2k26/courtside-report/gameplay/ and https://www.nba2klab.com/nba-2k26-mike-wang-faqs (rebound flash, shot feedback, +10% speed)
- https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements (tone states, PA, crowd)
- https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more (indicators)
- https://www.oneesports.gg/nba2k/nba-2k25-best-settings-video-controller/ (HUD/replay/cut options)
- https://www.osftw.com/news/847285/nba-2k-lets-talk-about-some-nba-2k-audio-issues (flat-crowd weakness)

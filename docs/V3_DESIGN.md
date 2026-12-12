# Hardwood Heat v3 — merged build plan

This document merges the five v3 area specs into one plan:
- `docs/v3/gameplay.md` (cited **GP §n**)
- `docs/v3/ai.md` (**AI §n**)
- `docs/v3/camera.md` (**CAM §n**)
- `docs/v3/visuals.md` (**VIS §n**)
- `docs/v3/animation.md` (**ANIM §n**)

The area specs hold the detailed maths and tables, and they stay the reference for each package. This file decides four things:
1. where the specs disagree, and which way each conflict is resolved (§4);
2. the v3 contract that every package codes against (§5). It supersedes `docs/CONTRACT.md` where they differ. `CONTRACT.md` is edited only by package K at the end (§6, WP-K).
3. the work packages, with strictly disjoint file ownership (§6);
4. the build order, by how much each item moves the game toward NBA 2K (§7), and the risks (§8).

Number tags:
- **SOURCED** = from the URL given here or in the area spec section cited.
- **ESTIMATED** = our tuning value.

Numbers this file introduces itself (mostly in conflict resolutions) are ESTIMATED unless a URL is given.

---------------------------------------------------------------------------------------------------

## 1. Goal and the one rule

**Goal.** The user's verdict on v2 was that it "looks and plays almost nothing like 2k". v3 should play and feel like NBA 2K25/2K26 the video game, judged from the default gameplay camera by someone who plays 2K. Concretely:
- momentum-based movement with plants and launches;
- millisecond release timing that defense shrinks;
- a right-stick dribble language relative to the ball hand;
- held-stance defense with real contact;
- a team AI that spaces, helps and rotates;
- a high side camera that swings on change of possession;
- a near-clean screen;
- a bright court with a dark, living bowl;
- feet that stick to the floor.

All of this has to run in a browser, with authoritative-server multiplayer, client prediction, and the Chromebook/Lite preset.

**The rule: copy mechanics, never the look or identity.**

| We copy | We never copy |
|---|---|
| Inputs and what they do in context, timing windows (ms), resolution rules, AI decision logic and delays, camera behaviour (angles, swing timing, framing), game flow (holds, cuts, replays, subs, timeouts), rendering *techniques* and light ratios | 2K UI/HUD art, meter shapes, menu layouts, fonts, colours, logos, music, commentary lines, trademarked feature names (Pro Stick, Takeover, Badges, MyCareer, MyTeam, ProPLAY, Rhythm Shooting, named meter styles), real NBA teams, players, arenas or courts |

Every feature has an original name (§3). HUD elements follow our own "Heat Line" visual language (CAM §8.4). All teams, players, arenas, crowd people, wordmarks and court logos are fictional and procedurally made. Text is written in our own words.

What stays fixed: the rigged player meshes (`blender/player_rig.py`, `blender/player_lod.py` and their outputs) are frozen. Everything else may change.

---------------------------------------------------------------------------------------------------

## 2. What changes, in one page (ranked by how much it moves us toward 2K)

| # | v2 problem (area spec gap IDs) | v3 fix | Packages |
|---|---|---|---|
| 1 | Broadcast camera sits inside the near bowl; fan heads cover the bottom 20% of the frame; the camera auto-zooms and wobbles (CAM G1–G5, VIS C3) | **CourtSight** end view measured from 2K26 (camera ≈ 4.0 m up behind the play, 14.4° pitch, 42° FOV, stops 13.6 m short of the rim, no yaw toward the ball; `docs/research/2k-camera-measured.md`), critically damped focus, **Possession Swap** 0.65 s 180° whip, **Sightline Clear** | G, I, K |
| 2 | Hovercraft movement 30% too fast, no turn limit or plants (GP L1–L4) | **Truestep sim** momentum locomotion: separate speed and heading, speed-limited yaw, 0.22 s plant cut, sourced jog/sprint speeds | A, B |
| 3 | Name plates on all 10 players, event feed and gameplay toasts on screen (CAM G19–G21) | Declutter: only the local **Footprint Marker**, quiet-window rule, **Game Strip** | H, G |
| 4 | Flat lighting; the bowl as bright as the court; matte floor (VIS L1, C2, F1) | **Gamelight** rig with bowl falloff of 2.5–4.5 EV plus the Bowl Fan Grade (dark, muted far stands), Neutral tone map + **Arena Finish**, **Courtgloss** floor and reflections, **Rig Shadows** | I, J |
| 5 | Feet skate, defenders moonwalk, everything cross-fades at 50 ms (ANIM G1–G7) | **Motion Deck**: Stride Sync, direction blending, inertialization, Truestep foot IK, Lean | E, F |
| 6 | 80 ms meter at ~700 ms plus dice rolls; contests barely matter (GP S1–S4) | **Clean Release**: ~40 ms window at 560–640 ms; green-or-miss from Varsity up; **Pressure Score** shrinks the window | A, C, H |
| 7 | Two dribble moves, right hand only, no chaining (GP H1–H3, ANIM G8–G12) | **Handle Stick** gestures relative to the ball hand, 14 moves plus Breakaways, branch windows, 150 ms buffer, **Burst Charges**, **Handle Stream** layer | A, C, E, F |
| 8 | Defense = proximity dice; movers bulldoze defenders (GP C7, D1, D3) | **Lockstance**/**Quickslide**, **Wall Step**, **Swipe** hit-tests, **Rise** timing, **Contact Resolver** (stonewall / bump / blow-by), **Whistle Model** | A, C, F |
| 9 | Bots pack the paint, run one pick-and-roll, never rotate, sub or call timeout (AI §1) | **Sideline Mind**: Mindset tiers (delays, not dice), Floor Grid, Collapse & Recover help, Three-Gear Offense, subs, Huddles, Closing Time | D, B |
| 10 | Own moves and shots show a full round trip late; frame-quantized timing loses taps (GP N1, N2, C4) | Sub-frame input timestamps, predicted own actions, local **ReleaseTimer**, Deck anticipation within ≤ 1 frame | A, E, K |
| 11 | Peg-toy crowd standing in unison (VIS C1, C4, C5) | **Living Bowl** impostors with per-fan delayed reactions, **Arena Pulse**, **Lightband** | I, J |
| 12 | Replays interrupt live play; no game-flow scenes (CAM G10–G12) | **Dead-Ball Hold** + Skip Vote, **Rewind Reel**, **Moment Cuts**, **Tip-Off Show**, **Huddle Break**, **Final Horn** | B, G, H |

---------------------------------------------------------------------------------------------------

## 3. Unified naming map (2K concept → Hardwood Heat)

This is one list across all five specs. Where two specs gave the same 2K concept different names, the resolved name is in **bold**, with the reason in §4.

| 2K concept | Ours | Spec |
|---|---|---|
| Shot meter / green window / shot feedback | Release Bar / the Pocket / Release Report (+ Splash Flash) | GP §8, CAM §7.5 |
| Shot timing system / coverage % | Clean Release / Pressure Score (Clean, Brushed, Bothered, Crowded, Buried) | GP §8 |
| Stick shooting | Swing Shot | GP §8.5 |
| Pro Stick | Handle Stick | GP §7 |
| Standard moves / escapes / size-ups / signature combo | Probes / Breakaways / Feel-Out / Shake Chain (P2) | GP §7 |
| Quick Protect / Hold Off | Hip Tuck / Arm Bar (pin = Hip Lock) | GP §7, §12 |
| Ankle breaker (light / heavy) | Freeze & Drop | GP §7.6 |
| Shot canceling | Bailout | ANIM §5.2 |
| Energy (short / long) / Adrenaline / Turbo | Gas Tank (`gas` / `tank`) / Burst Charges / Gas | GP §6 |
| Intense-D / fast shuffle / cutoff / lunging cutoff | Lockstance / Quickslide / Wall Step / Lunge Wall | GP §11 |
| Body-up / contact system | Contact Resolver (Stonewall / Bump / Blow-by); clips = Bodywork | GP §12 |
| Hands up / block / chase-down / vertical contest | Hands High / Rise / Hammer Rise / Wall Up | GP §11 |
| Steal / RS steal / pass steal / strip | Swipe / Hand Swipe / Lane Jump / Rip | GP §11 |
| Take charge / flop | Plant / Sell | GP §11.7 |
| Box out / swim | **Hold Ground** / Slip | GP §11.8 (AI's "Seal" for box-out is renamed, R18) |
| Post up / backdown / pull the chair | **Seal** / Grind / Give Way (P2) | GP §0.3 |
| Rebound timing cue | Board Read (event `boardread`) | GP §11.8, R17 |
| Icon pass / touch pass / give-and-go | Tag Pass / Relay / Return Route | GP §10 |
| Alley-oop / self-oop / putback | Sky Feed / Glass Toss / Second Chance | GP §9.5 |
| Layup and dunk families | Glide, Backside, Teardrop, Zag Step, Bunny Hop, Tuck, Twirl Finish; Hammer, Strong-Side, Weak-Side, Rim Gauge Slam, Plant Slam (clips = Finish Families) | GP §9.2 |
| Call play / pick control | **Screen Call** (input) / Snap Calls (AI-side play calls) | GP §3.2, AI §11.1, R10 |
| Player swap / icon swap / double team | Swap / Tag Swap / Pinch (user) and Trap Call (AI) | GP §11.7, AI §9.10 |
| Foul sliders / gameplay sliders | Whistle Model dials / Tuning Dials | GP §12.2, AI §5.2 |
| Difficulty levels | **Mindset tiers**: Walk-On, JV, Varsity, Starter, All-League, Legend | AI §5.1, R1 |
| Adaptive coaching | Sideline Mind | AI §12 |
| Freelance / plays / drive-and-kick / spacing / game plans | Flow / Sets / Kick-Out Reader / Floor Grid / Game Scripts | AI §6–7 |
| Who-to-guard | Assignment Pointer (visual) driven by `assign` events | CAM §7.3, AI §11.4 |
| Timeout / hot status / late-game fouling | Huddle / Heat / Closing Time | AI §12 |
| Game speed slider | Pace | GP §5.2 |
| 2K / 2K Low / Broadcast / High / Drive cameras | CourtSight / CourtSight Tight / Sideline TV / Rafters / Ride-Along | CAM §0 |
| Auto flip | Possession Swap (Swing / Snap) | CAM §2.3 |
| Replays / 360 replay / stinger | Rewind Reel / Orbit Replay / Heat Wipe | CAM §5 |
| Highlight cuts | Moment Cuts | CAM §4 |
| Player indicator / icons / on-court shot clock | Footprint Marker (Burst pips, Gas arc) / Tag glyphs / Shot Clock Overhead | CAM §7 |
| Scorebug / lower thirds / HUD presets | Game Strip / Context Banner / Screen Clutter | CAM §8 |
| Commentary / PA / crowd hype | Booth Engine / House Voice / **Arena Pulse** (one model, owned by crowd.js, R14) | CAM §9, VIS §3.6 |
| Pregame / timeout / quarter / halftime / postgame | Tip-Off Show / Huddle Break / Quarter Strip / Intermission Reel / Final Horn | CAM §6 |
| Floor shader / arena lights / light show | Courtgloss / Gamelight + Rig Signature / House Show + Haze Drift | VIS §0 |
| Crowd / LED wristbands / strobes / props / floor staff | Living Bowl / Lightband / Flashbulbs / Rally Props / Floor Crew | VIS §0 |
| Near stands never block the view | **Sightline Clear** (CAM's "near-bowl cull" is the same feature, R13) | VIS §3.7, CAM §2.2 |
| Skin / sweat / jersey sway / colour grade / replay filter | Game-Night Skin / Glisten + Pump / Mesh Kit / Arena Finish / Replay Lens | VIS §3.8–3.9 |
| Dynamic resolution | Frame Keeper | VIS §3.1 |
| Motion engine / pose matching / dribble engine | Motion Deck / Stride Sync / Handle Stream | ANIM §0.3 |

---------------------------------------------------------------------------------------------------

## 4. Conflict resolutions

Each entry gives the conflict, the decision, and the package that implements it. These decisions override the area specs.

**R1 — Difficulty scale (GP uses 4 levels R/P/AS/L; AI uses 6 tiers).** Use AI's 6 **Mindset tiers** 0..5, default **2 (Varsity)**. Every gameplay table indexed by `[R, P, AS, L]` is re-indexed in `GP.TIER` (owned by package A) as below. Green-or-miss starts at Varsity, which keeps the SOURCED rule that whites only exist on Pro and below (https://www.nba2klab.com/nba-2k26-mike-wang-faqs).

| `GP.TIER` field (ESTIMATED unless noted) | Walk-On | JV | Varsity | Starter | All-League | Legend |
|---|---|---|---|---|---|---|
| maps to GP column | R | P | AS | AS–L | L | L+ |
| `white` (non-pure jumper/FT can still fall; ×) | 1.0 | 0.6 | 0 | 0 | 0 | 0 |
| `winHuman` (human window ×, GP §8.3 `diffMulHuman`) | 1.50 | 1.25 | 1.00 | 0.92 | 0.85 | 0.80 |
| `sigJumper` / `sigFt` / `sigFinish` bot release σ (ms) | 50/26/60 | 41/21/50 | 34/17/42 | 32/16/39 | 30/15/36 | 28/14/33 |
| `finishNotPure` × (GP §9.4) | 1.0 | 1.0 | 0.95 | 0.90 | 0.80 | 0.75 |
| `contactBias` (score points, bot defender vs human handler; GP `diffBias` = AI `bodyUpBias`) | −20 | −12 | −5 | 0 | +6 | +10 |
| `freezeBias` (human handler vs bot defender, GP §7.6 `diffBonus`) | +0.08 | +0.05 | +0.02 | 0 | −0.02 | −0.04 |
| `catchBtn` (Sky Feed prompt; random only on top tier, SOURCED https://nba.2k.com/2k26/patch-updates/) | auto | West | West | West | West | random |
| `botCatch` hit rate | 1.0 | 0.95 | 0.92 | 0.90 | 0.88 | 0.85 |
| Whistle dials: reach / shooting / blocking / charging / overback / loose | 30/30/20/20/30/30 | 40/50/30/30/40/40 | 50/70/35/35/45/45 | 60/90/40/40/50/50 | 65/90/45/45/50/55 | 70/90/50/50/50/60 |
| Assignment Pointer default | on | on | off | off | off | off |

- Bots on a team with a human use AI's **Teammate** profile (AI §5.1). For the gameplay columns above, Teammate uses the **Starter** column (neutral).
- Lobby shows the 6 names (package H). `join.settings.difficulty` 0..5. Old values 0..3 map to tiers 0, 1, 2, 4 (ESTIMATED).
- Gameplay test thresholds written "at All-Star" (GP T5, T6, T22) run at **Varsity**; "Legend" (GP T7) runs at **Legend**.

**R2 — Bot shot timing.** GP uses a release σ model; AI has a `cpuRelease` perfect-release probability. Decision: σ is the only mechanism. Bots hold West until `shotMs ≥ ideal + N(0, σ_tier)`. AI's **Release Sharpness** dial divides σ by `2^((v−50)/50)`. `cpuRelease` is deleted as a field; its column becomes a calibration target in AI's `aisim` report (package D).

**R3 — Bot outputs.** AI principle 1 says bots emit `{mx, mz, b}` like a human; GP §17.1 asks for semantic `cmd`. Decision: bots may send `cmd` **in addition to** bits. `game.js` executes `cmd` through the same gated entry points a human gesture reaches (branch windows, burst, dribble state, cooldowns). `cmd` never sets positions or outcomes directly. Allowed `cmd`: `{move}`, `{finish}`, `{shot}`, `{pass:{to,type}}`, `{stance}`, `{wall:±1}`, `{rise}`, `{plant}`, `{hold:oppId}`, `{swipe:'l'|'r'}`, `{lane}`, `{screen:{target,angle}}`, `{slip}`, `{callBall}` (package B executes, D emits).

**R4 — Energy model (GP gas + tank, AI energy E 0–100).** One model, owned by package A in `shared/movement.js` (`gasStep`, `tankStep`) with numbers in `GP.GAS` and `GP.TANK`:
- `gas` (short-term, 0..1) as in GP §6.1.
- `tank` (long-term, 0..1) **is** AI's energy: `energy = round(100·tank)`, sent in the snapshot row.
- Tank drain uses AI §12.3's fallback table divided by 100, per game-clock second: standing 0.0005, jog 0.0010, sprint 0.0070, sprint with ball 0.0085, contact/post 0.0030. It is multiplied by `(1.35 − 0.5·sta/99)` and by `fatigueScale = clamp(720/quarterSec, 1, 3)^0.6`.
- Recovery is AI's: bench +0.0020/s × fatigueScale, dead ball/FT +0.0010/s, timeout +0.25, quarter break +0.10, half +0.35.
- Floor 0.30 (ESTIMATED; GP's 0.55 floor and 0.010/min drain are dropped because they cannot produce rotations in 5-minute quarters). `gas = min(gas, tank)`. Room setting `fatigue:false` freezes tank at 1.
- Package B applies bench recovery to benched persons; package D decides subs.

**R5 — Snapshot player row.** GP (18 fields with `hand`, `flags`, `burst`, `tank`, `actSeq`), ANIM (`animKey`, `animFlags`, `animSeq`) and AI (energy at index 13) all collide. Decision: one 18-field row v3 (§5.4).
- `actionIdx` is replaced by `animKey`.
- GP `hand` is folded into flag bit 0.
- GP and ANIM flag sets are merged into one 24-bit `flags`.
- Energy goes to index 16.
- `actSeq` (input seq that started the action; prediction matching) and `animSeq` (mod-256 start counter; restarts) both stay.

**R6 — Action vocabulary.** GP extends `ACTIONS`/`ACTION_DUR`; ANIM defines `ANIM_KEYS` and asks that `ACTION_DUR` be replaced by `MOVE_DEFS`. Decision:
- `ANIM_KEYS` (ANIM §8.3, plus `passfake` appended) is the wire vocabulary.
- `MOVES`, `SHOTS`, `FINISHES`, `PASSES` in `shared/constants.js` hold all gameplay timing. They are the single source of durations and windows. This is GP's table, which ANIM calls `MOVE_DEFS`.
- `ACTIONS`/`ACTION_DUR` are kept only as deprecated exports until bots migrate.
- The mapping gameplay id → animKey is a shared pure function `animKeyFor(body)` in `shared/movement.js` (package A), so the server and the predictor produce the same key. Mapping table in §5.6.

**R7 — Who owns clip timing.** ANIM X-SRV-3 wants the server to read `anims.json` at start-up; GP puts timings in constants. Decision: **constants win** and the server never reads asset files.
- Package F authors clips to match `MOVES`/`SHOTS`/`FINISHES`/`PASSES` within ±1 frame (1/100 s), and generates each move's root-motion `rm` curve from GP §7.4's analytic `moveVelocity`. The feet then match the server path by construction.
- ANIM test T1 enforces parity. The current tables already agree: hesi 0.40, inout 0.40, cross 0.45, btl 0.50, btb 0.55, halfspin 0.50, spin 0.75, stepback 0.60, rock 0.35, wall 0.22, lunge 0.34.

**R8 — Shot clip vs release timing.** GP says play the jumper at `rate = 550/ideal`; ANIM maps meter progress onto the clip and wants the window centred on the clip's `ev.rel`. Decision: the timing window comes from `SHOTS[kind].ideal` (GP §8.3) and is never derived from the clip. The Deck maps the clip onto it:
- shot time `[0, ideal − 60 ms]` → clip `[0, ev.set]` (piecewise linear after the dip);
- while West is still held, the Deck plays the "loaded hover" (ANIM §4.5);
- on the release input (server event `release`, or the local ReleaseTimer), the Deck plays `ev.set → end` at 1.0×.
- The server launches the ball `GP.SHOT.FLIGHT_LAG = (ev.rel − ev.set)·1000 ≈ 60 ms` after the release input (ESTIMATED). The ball leaves the hand when the push happens. **Grading uses the input time, not the launch time.**
- This replaces GP §8.2's "rate = 550/ideal" and ANIM's meter mapping. A and C implement the lag; E implements the mapping.

**R9 — Pass wind-up (ANIM X-SRV-4).** The ball leaves `GP.PASS.REL_MS` after the press: chest/bounce/skip 120 ms, lob 160 ms, Relay/push 80 ms, Wraparound 140 ms (ESTIMATED; this keeps passes snappy while showing the arm). The Deck starts `ps_*` at `ev.rel − REL_MS/1000` so the release frame lines up. Package C uses `REL_MS`; package F authors `ev.rel ≥ REL_MS`.

**R10 — Screen calls and button semantics (GP §3.2 vs AI §11).** The GP virtual pad is binding. AI's uses of `switch` (Q), `post`, `steal`-hold and `BTN.pinch` are remapped:

| AI intent | v3 input |
|---|---|
| Snap Call: ball screen from the best screener | **LB tap** (Z). Tag glyphs show for 2 s; 1–4 within 2 s chooses the screener |
| Flip Side | LB double-tap ≤ 0.6 s |
| Slip | LB tap while the screener is moving in and > 0.6 m from contact |
| Call favourite Set | LB hold ≥ 0.4 s |
| Call for ball / call for lob (off ball) | South (F) / North double-tap (R) |
| Call for a screen (off ball) | LB tap while off ball |
| Set a screen (human screener) | East hold (V) while off ball |
| Pinch (defense) | LB (Z): edge = send the AI doubler, hold = own body auto-doubles |
| Swap / Tag Swap | South (F) / 1–4 (Q is now LT = Lockstance) |
| Intentional foul | **Hack** (B / L3) only. AI's "hold steal 0.5 s" is dropped. CPU Closing Time calls the same `intentionalFoul()` hook |
| Timeout | `{t:'timeout'}` message (R11), key **T**, gamepad Back/View |

`PAD` mask stays `0x3fff`. No new bits.

**R11 — Timeouts.** AI wants a `BTN.timeout` bit plus a 6 s `timeout` phase; CAM wants a `{t:'timeout'}` message plus a Dead-Ball Hold of 8 s solo / 6 s multi. Decision:
- Use the **message** (a one-shot command that needs no tick precision).
- The timeout is a Dead-Ball Hold: `ph:'timeout'`, `hd` = seconds left, `hw` = `'timeout'`. Duration 8 s solo, 6 s with ≥ 2 humans. Skip Vote can end it after 3.0 s minimum.
- 7 per team, ≤ 2 usable in the last 3:00 of Q4, +1 in OT (AI §12.4). Energy +25.
- Package B owns the server side, D the CPU trigger logic, H the UI.

**R12 — Event names and fields.** `release` uses GP's field names: `d` (signed ms from ideal), `w` (window ms), `p` (pressure 0..1), `tier`, `grade`. CAM's `dms`/`wms`/`cov` are dropped. The HUD shows the **server's** `grade`, and the local ReleaseTimer uses the shared `gradeRelease`. Grade bands are GP's (Slightly ≤ w/2+12 ms, Early/Late ≤ w/2+40 ms, else Way). CAM's +10/+25 bands are dropped. `assign` is `{id, man}` (AI). Burst charges come from row field 15, so CAM's `bc` is dropped.

**R13 — Near-bowl cull = Sightline Clear.**
- Package G (camera) owns the *value*: `cams.nearCull = {x, z, d}`, a floor plane that hides seats with x·sx + z·sz > d. For the CourtSight/Tight end view it is the near-end plane (d 14.5, normal opposite the camera heading). For Sideline TV it is {0, s, 8.5}, and the legacy `cams.nearCullZ` = 8.5·s is still output for TV. Both are `null` otherwise. G also owns `cams.sightYaw`.
- Package I owns the *implementation*: `crowd.setCull(plane | z)` (vertex collapse) and `arena.setSightline(plane, yaw)`. The sightline also hides the hoop the end-view camera has trailed past.
- `main.js` (K) passes the values each frame.
- The camera must also stay out of the ribbon-fascia band: forbidden when d > 13.6 m from the court edge **and** 10.2 < y < 12.2 (VIS §3.12). All CAM §2.5 angles already satisfy this. Package G adds an assert.

**R14 — Arena Pulse has one owner.** CAM puts an `ArenaPulse` class in `commentary.js`; VIS puts `pulseStep` in `crowd.js`. Decision:
- `crowd.js` (package I) owns the model as the pure `pulseStep(state, dt, snap, events)`, using CAM §9.5's impulse table, baseline, half-life (6 s), run tracker and clutch rule.
- `main.js` passes `world.crowd.pulse` into `hud.update(snap, ctx)` as `ctx.pulse = {level, home, away, clutch, run}`.
- The Booth tone machine and the crowd/chant/groan audio calls (package H) read `ctx.pulse`. They do not keep their own model.
- `hud.crowdLevel()` is dropped. VIS N2 and CAM T15 merge into one test owned by I.

**R15 — Light show.** VIS's House Show reducer drives itself from `ph`/`pt`/events. CAM's `arena.setShow('lightshow')` becomes an optional override that the SceneDirector may call; it is not required for the Tip-Off Show to look right. The pregame phase is 26 s (full) or 8 s (quick). The House Show rises at `pt ≤ 4` for either length.

**R16 — Replay look.** `gfx.setLook('replay'|'game', {focusDist})` is driven by `main.js` from `pres.isReplay` and `cams.focusDist` (package G exposes it). It is no longer driven from `jumbo.replay`. The jumbotron's REPLAY card follows the same flag.

**R17 — `board` name clash.** v2 already has `ev board{hx}` (ball hit the backboard, used for sound). The GP Board Read event is renamed **`boardread{id,q}`** (seat-only). CAM's `rebound.timing` is dropped; the Board Read pulse listens to `boardread`.

**R18 — "Seal".** AI and ANIM use "Seal" for box-out; GP uses it for post-up. Decision:
- box-out = **Hold Ground** (flag bit 5 `hold`; AI module `boards.js` calls it Hold Ground);
- post-up = **Seal** (flag bit 6 `post`).
- Clip file names (`rb_seal*`) are internal and stay.

**R19 — Gait speeds vs new locomotion.** GP's top speeds are jog 3.9–5.0 and sprint 4.8–6.1 m/s. ANIM's table assumed run 4.6 and sprint 7.1. Decision (packages E and F; this triggers ANIM X-MOV-3):
- Re-author `run_f` at **4.4 m/s** and `sprint_f` at **5.6 m/s**.
- Sprint gait is chosen by the `gas` flag (bit 9) when s' ≥ 4.2 m/s (0.25 s blend), not by a speed band. A 60-speed player sprinting at 5.6 m/s then shows a sprint, not an over-cranked run.
- Rate clamp 0.8–1.25 covers 4.5–7.0 m/s.

**R20 — Plant cuts.** The server enters `plant` only for heading changes > 110° (GP §5.1) and sets flag bit 12. The Deck plays `plant_135_*` or `plant_180_*` by angle; the clip tail overlaps the server's 0.30 s launch phase. Carves of 45–110° above 3 m/s are client-only cosmetic `plant_45/90` clips, with no server state. ANIM's derived 100° rule is dropped.

**R21 — Freeze/Drop timing.** The server picks Freeze 0.35–0.55 s and Drop 1.2–1.6 s (GP §7.6). The Deck time-warps `cx_freeze` (0.45) and `cx_drop` (1.40) within rate 0.85–1.15. Any duration outside that range is clamped server-side to fit: Freeze 0.39–0.52 s, Drop 1.22–1.60 s.

**R22 — Ball position model.** The server's dribble model (GP §7.1) drives steal hit-tests. The Deck's Handle Stream (ANIM §6.4) is visual only. Both take the bounce period from one shared function `bounceProfile(ratings, role)` → 0.21–0.30 s (package A). The visual ball hand always follows flag bit 0. Exact phase sync between the two is not required.

**R23 — Ratings.** GP adds `hnd, str, lat, stl, blk, pas, vert(0–99), sta, ft`; ANIM asks for `handle`, `lat`, `lefty`. Decision: GP's names (`hnd`, not `handle`), plus `lefty` (bool, 15%). These are generated in `server/roster.js` (package D, which also builds 9-man rosters with `pid`). `deriveRatings` (package A) fills any rating that is missing.

**R24 — Quarter length.** Default **300 s** (AI §14). The lobby offers 2–12 min. `welcome.settings` echoes `quarter`, so Glisten, Pulse clutch windows and fatigue scale use the real value.

**R25 — Per-seat preferences.** One `prefs` object `{meter, stickShot, stanceAssist, holdAssist, autoSwap, reel, scenes, clutter}` is sent in `join.prefs` and again as `{t:'prefs', ...}` on change. GP join prefs and CAM's `prefs` message are merged. The server uses the minimum `reel` and the "quickest" `scenes` across humans (CAM §3).

**R26 — Under-foot indicators.** GP §17.7 (Board Read ring, Pressure ring, stance arc) and CAM §7 both describe under-foot indicators. They go into one new module, `client/world/courtmarks.js`, owned by package G (CAM §7.1–7.3 plus the GP rings), with one shared decal mesh.

**R27 — Pinch / Trap ownership.** GP's `tai[side].pinchReq` is replaced by AI's hook `humanPinch(g, p, held)` (package D), which `game.js` calls on LB edges and holds while defending.

---------------------------------------------------------------------------------------------------

## 5. Contract v3 (deltas to `docs/CONTRACT.md`)

Package K writes these into `docs/CONTRACT.md` as "v3" when Wave 1 merges. Until then, this section is the contract. Anything not mentioned keeps the v2 contract.

### 5.1 §1 World conventions
Unchanged.
- Rendering adds `LAYER_REFLECT = 2` (exported by `client/world/reflect.js`). Meshes that should appear in floor reflections enable layer 2.
- Player view yaw is `deck.bodyYaw`. Server `facing` is gameplay facing.

### 5.2 §2 Player assets (package F)
- `client/models/player.glb`: mesh, skin and skeleton exactly as v2 (bones and meshes unchanged). It keeps the 23 legacy clips **only while** `HH_ANIM_LEGACY=1` (default on until Wave 3, then off). Budget ≤ 3 MB.
- `client/models/anims_core.glb` (≤ 1.3 MB) and `anims_ext.glb` (≤ 0.9 MB): armature nodes only, clips named per ANIM §4. `_r` and `_l` are mirrored pairs; ball clips' suffix is the ball hand at the start. Rotation outputs are normalized int16. Upper-mask clips carry no lower-bone channels.
- `client/models/anims.json` (≤ 250 KB): schema per ANIM §10.8 (`len, loop, mask, cat, pack, gait, dir, speed, sync, contacts, hand, ball, win, ev, rm, exitPhase, mirrorOf, qa`).
- IN-PLACE rule unchanged: `root` never translates, pelvis ±0.25 m. Intended displacement is exported as `rm` metadata.
- Timing parity: every clip that realises a `MOVES`/`SHOTS`/`FINISHES`/`PASSES` entry has `len` and windows equal to the constants within ±0.01 s (R7).
- Clip renames from v2: `run → run_f` (re-authored 4.4 m/s), `sprint → sprint_f` (5.6 m/s), `jumpshot → sh_set_a`, `freethrow → sh_ft`, `defense → df_stance`, `rebound → rb_2h`, `layup → fn_layup_r`, `dunk → dk_2h`, `alleyoop → dk_oop_2h`, `eurostep → fn_euro_r`, `stumble → cx_drop`, `celebrate → gf_flex`, `pass → ps_chest`. The Deck has an alias table for v2 names (ANIM §4.8).

### 5.3 §3 Arena assets (package J)
Apply VIS §3.10 items 1–5:
- `court.glb` `Wood` material: WoodLacquer ORM + clearcoat 1.0.
- `arena.glb`: big parts split into `S<k>_<Part>` sectors (k 0..15 by azimuth); rig lenses in `Rig_Halo/Rails/Grid/Crown` groups.
- Crowd impostor atlases (`crowd_atlas_{hi,lo}.webp`, `crowd_atlasB_{hi,lo}.webp`, `crowd_near.webp`, `crowd_atlas.json`). `crowd.glb` stays as the fallback.
- `crowd_spots.json` v3 (`row, tier, pri, sector, side`, crew spots; 8,000–10,000 entries).
- Asset budget ≤ 24 MB on disk; the Lite download set ≤ 14 MB.

### 5.4 §4 `shared/constants.js` exports (package A)
Kept from v2: `COURT, RIM, BOARD, BALL_R, GRAVITY, PLAYER_GRAVITY, THREE_R, THREE_CORNER_Z, TICK_HZ, DT, SNAPSHOT_HZ, QUARTERS, SHOT_CLOCK, TEAM_SIZE, TEAMS, ROLES, BSTATE, attackX, isThree, FT_LINE_X, BONUS_FOULS`.

New or changed:
- `PAD = {sprint:1, shoot:2, pass:4, bounce:8, lob:16, lt:32, lb:64, rb:128, icon1:256, icon2:512, icon3:1024, icon4:2048, hack:4096, spin:8192}`, `PAD_MASK = 0x3fff`. `BTN` stays as a deprecated alias object until package D migrates (Wave 1), then is removed.
- `GP`: one frozen object holding every gameplay number. Sub-objects: `LOCO, GAS, TANK, BURST, STICK, SHOT, PRESSURE, FT, FINISH, PASS, STANCE, WALL, SWIPE, RISE, BLOCK, BOARD, CONTACT, WHISTLE, RULES, PACE, TIER`. Each value is commented `// SOURCED <url>` or `// ESTIMATED`. `GP.TIER` is R1's table. `GP.SHOT.FLIGHT_LAG` per R8, `GP.PASS.REL_MS` per R9.
- `MOVES`, `SHOTS`, `FINISHES`, `PASSES`: data tables from GP §7.3, §8.1, §9.2, §10.1, with `dur`, `branchOpen`, `shotOpen`, `exposure`, `latDisp`, `fwd`, `handAfter`, `ideal`, `wMul`, `takeoff`, `gather`, `timed`, `relMs`, `animKey`.
- `PSTATE` = `['free','shoot','drive','recover','move','stumble','ft','inbound','plant','freeze','stagger','catch','fake','post','screen','charge','hipturn']`. Append-only; v2 indices kept.
- `ANIM_KEYS`: ANIM §8.3 list in that order, then `passfake` appended. Index 0 = `none`.
- `FLAG`: bit constants per §5.6.
- `ROW = {id:0, x:1, z:2, y:3, vx:4, vz:5, facing:6, pstate:7, gas:8, shotMs:9, lastSeq:10, animU:11, animKey:12, flags:13, animSeq:14, burst:15, energy:16, actSeq:17}`, `ROW_LEN = 18`.
- `TIERS = ['Walk-On','JV','Varsity','Starter','All-League','Legend']`, `DEFAULT_TIER = 2`.
- `QUARTER_SECONDS = 300`, `ROSTER_SIZE = 9`, `TIMEOUTS = 7`, `HOLD = {replayMin:1.2, timeoutSolo:8, timeoutMulti:6, timeoutMin:3, pregameFull:26, pregameQuick:8, halfFull:20, halfQuick:12}`, `INBOUND_MIN_MS = 450` (CAM §4).
- Deprecated, kept until H and D migrate (removed in Wave 3): `ACTIONS, ACTION_DUR, METER_FRAMES, METER_SWEET, METER_PERFECT_W, FT_PERFECT_W, MOVE.ACCEL/SPEED/SPRINT/DRIBBLE_MUL/POST_MUL, DRIVE_RANGE, EURO_RANGE, HOOK_RANGE, JUMP_FRAME, STEPBACK_FRAMES`.

`shared/movement.js` exports (package A, all pure and deterministic; no `Math.random`):
- `speedProfile`, `stepMovement` (v3; same call shape as v2), `yawRate`, `isLockedState`;
- `HandleStick` (with `save()` / `load()`), `moveFor`, `moveVelocity`;
- `shotKind`, `shotIdealMs`, `shotWidthMs`, `pressureScore(shooter, defenders, ctx)`, `pressureMul`, `pressureTier`, `ratingMul`, `ftMul`, `gradeRelease`;
- `finishFor`, `deriveRatings`, `bounceProfile`, `gasStep`, `tankStep`, `animKeyFor(body, ctx)`, `msBetween`;
- `encodeRow(body) → array`, `decodeRow(arr) → object`. This is the single row codec used by the server and the client.

### 5.5 §5 Protocol

**Client → server**
| Message | Fields |
|---|---|
| `join` | `{t:'join', name, room, team:'auto'|0|1, lock:bool, prefs:Prefs, settings:{home, away, quarter (s, default 300), difficulty (0..5, default 2), pace (0..100, 50), rules:{eight,backcourt,three,goaltend} (all true), subs:'auto'|'off', fatigue:bool, seed?:int (tests only, honoured only with AI_TEST=1)}}` |
| `in` | `{t:'in', s, mx, mz, rx, rz, b, e?, eu?}`. `rx,rz` = right stick in world space, [-1,1] at 0.05 steps. `b` masked `PAD_MASK`. `e` = `[[bit, ms], …]` timing-bit edges inside this frame (ms 0..16 int). `eu` = latched up-edges from the previous frame (GP §3.4). Server clamps `ms` to [0,16] and ignores edges whose bit didn't change |
| `prefs` | `{t:'prefs', ...Prefs}`. `Prefs = {meter:'on'|'off'|'ft-only', stickShot:bool, stanceAssist:0-100, holdAssist:0-100, autoSwap:bool, reel:0|1|2, scenes:'full'|'quick'}` |
| `skip` | Skip Vote for the current hold / pregame / halftime |
| `timeout` | Timeout request (allowed when the seat's team has the ball, or right after the opponent scored) |
| `ping` | unchanged |

**Server → client**
- `welcome`: v2, plus a `settings` echo of every room setting above.
- `control`: unchanged.
- `roster`:
  - `players[i]` gains `pid` (= side·100 + index), `lefty`, and the ratings `hnd, str, lat, stl, blk, pas, vert, sta, ft` (plus the v2 eight).
  - New `bench:[{pid, side, name, number, role, height, skin, hair, beard, acc, ratings, energy}]`.
  - Re-sent on every sub.
- `stats`: keyed by **pid** (bench included). The array gains `tov` at index 13: `[pts,reb,ast,stl,blk,fgm,fga,tpm,tpa,ftm,fta,pf,min,tov]`.
- `s` snapshot:
  `{t:'s', k, c, sc, q, ph:'pregame'|'play'|'ft'|'break'|'timeout'|'final', pt, s:[h,a], po, tf:[h,a], to:[h,a], hd, hw, b:[x,y,z,bstate,ownerId,vx,vy,vz], p:[row ×10], sw?}`
  - `to` = timeouts left.
  - `hd` = hold seconds left (0 = none).
  - `hw` = index into `['replay','timeout','pregame','half']`.
  - `sw = [id, ideal, w, P]`, at 20 Hz, only while a human-controlled shooter is in a timed shot or finish.
- `ev` (all v2 events kept unless changed here):

| Event | Fields | Producer | Main consumers |
|---|---|---|---|
| `score` | v2 + `poster:bool` | B/C | H, G, I, E |
| `shotstart` | `{id, kind, ideal, w, seq}` | C | H, K |
| `release` | `{id, kind, grade, d, w, p, tier, pure, three, ft, label, perfect}` (`m`, `prob` removed) | C | H, G, E |
| `finish` | `{id, kind, downgradedFrom?}` (`drive{id,kind}` still sent as an alias in Wave 1–2) | C | H, E |
| `move` | `{id, kind, hand, side, esc}` | B | H |
| `freeze` / `ankle` | `{id, by}` (ankle = Drop) | C | H, G |
| `contact` | `{a, b, tier:1|2|3, outcome:'stonewall'|'bump'|'blowby'|'route', nx, nz}` (merges GP `bump` and ANIM `contact`) | C | E, H |
| `poke` | `{id, from}` | C | E, H |
| `catch` | `{id, kind:'chest'|'high'|'low'|'dip'}` | C | E |
| `pass` | v2 + `type` | C | E, H, G |
| `catchprompt` | `{id, btn, at}` — seat only | C | H |
| `boardread` | `{id, q:'perfect'|'good'|'miss'}` — seat only (R17) | C | G (courtmarks), H |
| `burst` | `{id, n}` — seat only | B | G, H |
| `foul` | `{id, on, kind:'shooting'|'reach'|'blocking'|'charge'|'loose'|'overback'|'screen'|'intentional'|'tech', fts}` | C/B | H, G |
| `violation` | `{kind:'goaltend'|'interference'|'eight'|'backcourt'|'three', team, id}` | B/C | H |
| `warn` | `{id, kind:'flop'}` | C | H |
| `jumpball` | `{a, b, tapT}` | B | E, G |
| `hold` / `resume` | `{why, dur, kind?, tick?, ids?, team?}` / `{why}` | B | G, H, K |
| `timeout` | `{side, left, by:'cpu'|'human'|'official', reason}` | B | G, H, I |
| `sub` | `{side, body, out:pid, in:pid}` | B (decided by D) | E, H, G |
| `call` / `ask` / `assign` / `trap` / `coverage` / `run` | per AI §14 (`assign{id, man}`) | D via B | H, G |

Seat-only events are sent only to the seat whose controlled body is `id`.

### 5.6 Row v3, flags, animKey mapping

**Row v3 (18 fields):**
`[id, x, z, y, vx, vz, facing, pstate, gas(2dp), shotMs(int), lastSeq, animU(3dp), animKey, flags, animSeq(0-255), burst(0-3), energy(0-100), actSeq]`

**`FLAG` bits:**

| Bit | Name | Set by | Meaning |
|---|---|---|---|
| 0 | `ballL` | B | ball in the left hand |
| 1 | `side` | B | side selector for sided keys (wall, lunge, hipturn, swim, swipe hand, roll); 1 = left |
| 2 | `stance` | B | Lockstance (user LT, or AI on-ball defense) |
| 3 | `quick` | B | Quickslide |
| 4 | `handsUp` | B | Hands High (including auto hands-up) |
| 5 | `hold` | B | Hold Ground (box-out) |
| 6 | `post` | B | Seal / post (P2) |
| 7 | `screen` | B | setting or holding a screen |
| 8 | `deny` | B | deny stance (AI) |
| 9 | `gas` | B | sprint held and gas ≥ 0.05 |
| 10 | `armbar` | B | Arm Bar |
| 11 | `hipride` | C | Hip Lock (defender pinned) |
| 12 | `plant` | B | locomotion plant-cut |
| 13 | `help` | B | off-ball help stance (AI) |
| 14 | `tired` | B | gas < 0.25 |
| 15 | `protect` | B | Hip Tuck window |
| 16 | `dead` | B | dribble picked up |
| 17 | `triple` | B | triple threat |
| 18 | `charge` | B | Plant (take charge) |
| 19 | `freeze` | C | Freeze stun |
| 20 | `boost` | B | Breakaway exit boost |
| 21 | `airContest` | C | contesting in the air |
| 22–23 | reserved | | |

**`animKeyFor` mapping** (package A; gameplay id → ANIM key):
- Moves:
  - `hesi`/`hesihold` → `hesi`; `inout` → `inout`; `cross` → `cross`; `btl` → `btl`; `btb` → `btb`;
  - `stepback` → `stepback`; `snatch` → `snatchback`; `halfspin` → `halfspin`; `spin` → `spin`;
  - `sizeup` → `rock`, or `rock_x` when the hand swaps; `tuck` → `protect`; Arm Bar = flag only;
  - Breakaways `cross_esc/btl_esc/btb_esc/hesi_esc/spin_esc` → `bk_cross/bk_btl/bk_btb/bk_hesi/bk_spin`; `inout_esc` → `inout` (+`gas` flag);
  - Through Step → `hopstep`; dribble pickup → `pickup`.
- Shots: `set`/`stepjump`/`heave` → `jumper`; `pullup` → `pullup`; `fade` → `fade`; `quick` → `quick`; `hook` → `hook`; pump fake → `pump`; FT → `ft` (routine `ft_routine`).
- Finishes:
  - gather → `gather`; Glide → `layup`; Backside → `reverse`; Teardrop → `floater`; Zag Step → `euro`;
  - Bunny Hop → `hopstep`; Tuck → `cradle`; Twirl Finish → `spinlay`;
  - Hammer → `dunk2`; Strong-Side → `dunk1`; Weak-Side → `tomahawk`; Rim Gauge Slam → `dunk2` then `hang`; Plant Slam → `standdunk`;
  - Sky Feed finish → `oop2`/`oop1`; Second Chance → `putback` (slam) or `tip`.
- Passes:
  - chest / Return Route → `pass_chest`; skip → `pass_overhead`; bounce → `pass_bounce`; Wraparound → `pass_wrap`;
  - lob / Sky Feed / Glass Toss → `pass_lob`; Relay → `pass_push`; pass fake → `passfake`;
  - inbound → `inbound_hold` / `inbound_pass`; catches → `catch`/`catch_high`/`catch_low`/`catch_dip`.
- Defense: Wall Step → `wall`; Lunge Wall → `lunge`; hip turn → `hipturn`; closeout (AI) → `closeout`; Rise contest → `contest`; Wall Up → `vert`; Rise block → `block`; Hammer Rise from behind → `chase`; Swipe / Hand Swipe / Rip / Hack → `swipe`; Lane Jump → `lanejump`; Plant → `charge`; charge drawn or Sell → `charge_fall`.
- Boards: Rise rebound → `rebound` (or `rebound1` when one-handed); Slip → `swim`; secure → `chin`.
- Contact: per `contact.tier` → `flinch`/`bump`/`stagger`; Freeze → `freeze`; Drop → `drop`; ball loss in a move → `fumble`; fall → `fall`/`getup`.
- Flow: `jumpball`, `jumpring`, `celebrate`, `hi5`, `chestbump`, `dejected`, `foul_ack`, `call`.

### 5.7 §6 Gameplay rules
Replaced by GP §5–§13 with R1–R27 applied. Summary to paste into CONTRACT §6:
- Momentum locomotion.
- Gas Tank and Burst Charges.
- Handle Stick moves with ball hand, branch windows and buffer.
- Clean Release with Pressure (green-or-miss from Varsity).
- Timed finishes with contact dunk gates.
- Ballistic passes, Lane Jump.
- Lockstance, Wall Step, Swipe, Rise, Plant.
- Contact Resolver and Whistle Model.
- Board Read rebounding and Hold Ground.
- Rules: 8-second, backcourt, 3-in-key, goaltending, heave.
- Line Routine FTs.
- 9-man rosters with auto subs, 7 timeouts, Dead-Ball Holds.
- Default quarter 5:00. Six Mindset tiers.

### 5.8 §7 Client module boundary

**Keyboard ownership**
- Renderer (`input.js`): W A S D, arrows, Shift, Space, F, V, R, Q, Z, E, X, B, 1–4, T, C, G, Tab, Escape.
- UI: H (help), M (announcer), P (Presentation panel), N (bench / energy panel).
- Gamepad:
  - Back/View = timeout; Start tap = panel; Start hold = box score;
  - D-pad reserved for bench calls (the AI bench panel, Wave 5);
  - the camera cycles only with C and from the panel.
- The UI ignores keys while an input is focused (unchanged).

**`input.js` (package A) API**
- `read(basis) → {mx, mz, rx, rz, bits, e, eu, sprint, shoot}`.
- Getters: `device:'kb'|'pad'`, `modHeld` (RB), `stickHeld`.
- `actions = {timeout, panel, camera, gfx, boxScore, skip}` callbacks.
- `bindings = {get(), set(map), reset(), preset(name)}`, persisted in `localStorage['hh.bind.v3']`.

**`predict.js` (package A) API**
- `Predictor.step(inp)`, `reconcile(snap)`.
- Getters: `pred.{x, z, y, vx, vz, facing, pstate, animKey, animU, actSeq, flags, gas, burst, shot}`, `pressStartsTimed(...)`.
- `ReleaseTimer.view() → {active, tMs, ideal, w, grade, pure, ft, tier, kind}`.

**`createHud(opts)` (package H)**
- `opts = {TEAMS, sfx, bindings}`.
- v2 methods kept, plus: `wipe(color) → Promise`, `dip(ms)`, `scene(name|null, data)`, `releaseNow(e)`, `setPreset(name)`, `presentation` (getter), `onPresentation(fn)`, `quiet` (getter), `playCall(name, step)`, `setBench(bench)`.
- `showIntro` becomes a no-op.
- `update(snapshot, ctx)` ctx:
  - `{meId, project, bodies, release: ReleaseTimer.view(), me:{gas, energy, burst, flags}, input:{device, mod}, hold:{why, left}, layer, pulse:{level, home, away, clutch, run}}`
  - `ctx.meter` is removed.

**`cameras.js` (package G)**
- `CameraDirector`: `setSettings`, `cycle`, `onEvent(e, sideOf)`, `update(dt, ctx)`, `inputBasis(stickHeld)`, `push/pop(layer, provider, blend)`, `bump(kind)`.
- Getters: `nearCull` (plane), `nearCullZ` (legacy, sideline rigs), `sightYaw`, `focusDist`, `state`.
- Exports: `ANGLES`, `CAM_DEFAULTS`, `smoothDamp`, `rigPose`.

**`replay.js` (package G)**
- `new Presentation({net, cams, hud, sfx})` with `onEvent(e, now, k)`, `onSnapshot(s)`, `update(dt, now, liveSnap) → {sample|null, speed, fired[]}`, `skip(all)`, `isReplay`, `debug.fakeHold`.

**`courtmarks.js` (package G)**
- `new CourtMarks(scene, gfx)`.
- `update(dt, {me, others, gas, energy, sprinting, burst, assignTarget, facing, stance, pressureTier})`.
- `pulse(kind:'boardread'|'burst'|...)`.

**`players.js` (package E)**
- v2 public API kept: `PlayerFactory`, `PlayerView`, `update`, `ballWorld`, `bounced`, `height`, `facing`, `x/y/z`, `dispose`, `applyInfo`.
- `PlayerFactory(gltf, animPacks, meta)`; `addPack(gltf)`.
- `view.update(dt, st)` with `st` per ANIM §9.4: it adds `vx, vz, animKey, animSeq, animFlags(=flags), ballHand, ball, rim, gazeMan, tier, local`.
- `view.predict(key, flags)`, `handWorld`, `footWorld`, `onFootstrike`, `onRimContact`, `reskin(info)` (subs, AI X8), `animDebug()`.
- Exports `MotionDeck, KEY_TABLE, BONES, ClipBank, solveTwoBone, GAIT` for Node tests.
- Uses `makePlayerMaterial` / `PlayerLook` from `materials.js` when they are exported; otherwise it clones v2 materials.

**`materials.js` / `gfx.js` / `arena.js` / `crowd.js` / `screens.js` (package I)**
- APIs per VIS §3.11, plus:
  - `crowd.setCull(z)`, `crowd.onEvent(e, sideOf)`, `crowd.update(dt, snap, now)`, `crowd.pulse` (getter), `crowd.stats()`;
  - `arena.setSightline(z, yaw)`, `arena.updateContacts(bodies)`, `arena.setShow(name)` (optional override);
  - `gfx.setLook(name, opts)`, `gfx.onPresetChange(fn)`, `gfx.cfg.matTier`.

**`audio.js` (package H)**
- v2 API, plus `announce(text, {voice:'pxp'|'analyst'|'pa', interrupt, volume, onend})`, `groan(v)`, `chant(kind)`, `stopChant()`, `murmurRise()`, `setMix({booth, pa, crowd, sfx})`.

### 5.9 Server-internal interfaces (not in CONTRACT.md; needed for parallel server work)

**Resolver API** (package B ↔ C). `game.js` imports `server/sim/index.js` (C). C's functions receive `g` (the Game) and use **only** these members, which B guarantees:
- State: `g.bodies[]`, `g.ball`, `g.phase`, `g.clock`, `g.shotClock`, `g.settings`.
- Helpers: `g.tierOf(side)` → 0..5, `g.isHuman(p)`, `g.rng()` (seeded), `g.event(e, seatOnlyBodyId?)`.
- Flow calls: `g.setAction(p, key, dur)` (bumps `animSeq`, sets `actSeq` from the current input seq), `g.stagger(p, dur, speedMul)`, `g.looseBall(pos, vel, lastTouch)`, `g.launchShot(p, aim, lagMs)`, `g.launchPass(p, type, target, catchPoint, lagMs)`, `g.give(side, how)`, `g.turnover(side, reason)`, `g.callFoul(def, off, kind, fts)`, `g.scoreBasket(p, pts, info)`, `g.statAdd(pid, col, n)`.
- Body fields per GP §14.3.

C exports `shot.{start, tick, release}`, `ft.{start, release}`, `finish.{start, tick, release}`, `pass.{throw, tick}`, `moves.{collisionCheck, freezeCheck}`, `defense.{swipe, handSwipe, laneJump, wallStep, rise, blockCheck, hack, plant}`, `contact.resolvePairs`, `boards.{onRimHit, claim, goaltend}`, `whistle.dials(tier, room)`. Until each C module lands, B keeps calling the v2 code path. C's Wave-1 step 1 is extracting the v2 functions unchanged into `server/sim/*` (C reads `game.js` but never edits it); B then switches the imports and deletes the old copies.

**AI hook API** (package B ↔ D).
- AI §13 hooks H1–H18. B implements the call sites inside `game.js`; D implements the callee functions in `server/bots.js`.
- H13 is remapped by R10, and H14's mask change is dropped (mask stays `0x3fff`).
- The bots.js export surface is AI §13's list, plus `humanPinch`, `tagSwap` (B calls it), `profileFor(side)` → `{tier, teammate, dials, ...}`.
- D's first deliverable is a stub of the full surface that reproduces v2 behaviour, so B can wire every hook on day 1.

---------------------------------------------------------------------------------------------------

## 6. Work packages (strictly disjoint file ownership)

Rules for all packages:
1. A package edits **only** the files it owns. Anything else goes through the contract (§5) or a request to the owner.
2. Output files (GLB, JSON, PNG and WebP under `client/models/`, `blender/renders/`, `screenshots/v3/`) are owned by the package whose script or test writes them. Filenames are disjoint as listed.
3. Every package keeps the game runnable at every merge. New behaviour sits behind a fallback (missing clip → alias; missing field → v2 derivation; missing module → v2 path).
4. A separate bug-fix pass may be editing v2 files right now. Locate code by function name, not line number (line numbers in the area specs are from 2026-12-05 and are drifting).
5. Browser tests always run muted (`?mute`).

Packages: **A** Feel Core · **B** Server Authority & Game Flow · **C** Outcome Resolvers · **D** Sideline Mind AI · **E** Motion Deck · **F** Clip Factory · **G** Camera & Presentation · **H** HUD, Booth & Sound · **I** Arena Look · **J** Arena Assets · **K** Client Integration & Contract.

### WP-A — Feel Core (shared sim, input, prediction)
**Owns:**
- `shared/constants.js`, `shared/movement.js`
- `client/world/input.js`, `client/world/predict.js`
- `server/prediction.test.js`
- `tests/v3/_harness.mjs`, `tests/v3/_rng.mjs`, `tests/v3/alias.mjs`, `tests/v3/alias-hooks.mjs`, `tests/v3/core/**`

**Builds:**
- **A0 (day 1, blocking for everyone):** `PAD`, `PAD_MASK`, `ROW`, `ROW_LEN`, `FLAG`, `ANIM_KEYS`, `TIERS`, `GP` skeleton with R1's `GP.TIER`, `encodeRow`/`decodeRow`, `animKeyFor` (v2-action fallback), the extended `PSTATE`, and deprecated aliases. The v2 `stepMovement` stays callable.
- **Truestep sim:** locomotion (GP §5) and Lockstance/Quickslide strafing (GP §11.1).
- **Energy:** Gas Tank, Tank (R4) and Burst bookkeeping (GP §6).
- **Handle Stick:** recognizer, `moveFor`, `moveVelocity`, chain/buffer/misdirection rules (GP §7.2–7.4); `bounceProfile` (R22).
- **Shared maths:** shot kinds, ideal/width, Pressure, grades, FT (GP §8.1–8.7); `finishFor` (GP §9.1–9.2); `deriveRatings` (GP §4).
- **Input pipeline:** event ring buffer, virtual 60 Hz clock, sub-frame edges, latching, 250 Hz gamepad poller, RS→world, bindings and rebinding, keyboard stick semantics, `T`/Back timeout and Start panel actions (GP §3, CAM §14.3, R10).
- **Predictor:** own-body shared sim, stick history rewind, action clock, `actSeq` adoption, predicted `animKey`/`flags`, `ReleaseTimer` (GP §15.3, §16.5; ANIM X-CLI-5).

**Depends on:** nothing for A0. Uses B's `Game` API in the harness (`new Game`, `addHuman`, `onInput`, `tick`).

**Provides:** §5.4 exports, the `input.js` and `predict.js` APIs (§5.8), the test harness.

**Acceptance:**
- GP T1–T4 (launch, top speed, plant, turn radius), T8 (handle-stick), T9 (chain buffer), T14 (stance), T16 (timing precision at 30 fps, browser), T21 (server vs predictor determinism 1e-9). These run against B's `game.js` once B has wired them.
- New A-1: `decodeRow(encodeRow(b))` round-trips all 18 fields.
- A-2: `animKeyFor` covers every MOVES/SHOTS/FINISHES/PASSES id (no `none` for a valid action).
- A-3: `GP.TIER` has 6 columns for every field.
- A-4: gamepad poller stops when `document.hidden`.

### WP-B — Server Authority & Game Flow
**Owns:**
- `server/game.js`, `server/index.js`
- `tests/v3/server/**`

**Builds:**
- **Inputs and state:** `onInput` (rx/rz/e/eu, `PAD_MASK`, prefs). Bodies v3 with GP §14.3 fields and `deriveRatings`.
- **Dispatcher:** context dispatcher `offenseBall` / `offenseOff` / `defense` / `ftInput` / `inboundInput` (GP §3.2, R10). Executes bot `cmd` (R3).
- **Body update:** new modes (plant, stance, stagger, freeze, catch, fake, charge, hipturn); applies A's move FSM, shot timeline, finish gather path (GP §9.3), gas/tank/burst including bench recovery (R4).
- **Ball and rules:** dribble ball model (GP §7.1); `rules()` for 8-second, backcourt, 3-in-key and heave (GP §13).
- **Wire output:** snapshot v3 with row, `sw`, `to`, `hd`, `hw`; seat-only events; `move`, `burst`, `jumpball`, `violation`.
- **Seeded RNG:** `g.rng` everywhere (AI H1).
- **Settings:** difficulty 0..5, quarter 300, `subs`, `fatigue`, `pace`, `rules`, `seed` (AI H2).
- **AI hooks:** every H1–H18 call site (R10/R11 remaps).
- **Holds and flow:**
  - Dead-Ball Hold system that freezes sim and clocks, with Skip Vote (CAM §3).
  - Timeouts as holds (R11).
  - Pregame 26/8 s; halftime 20/12 s.
  - Replay trigger roll with the 40 s cooldown (CAM §5.1).
  - Inbound pass ≥ setup + 450 ms for humans too.
  - Substitution identity swap with Check-In delay (AI H12).
  - `intentionalFoul` / Hack.
  - Tip-off `jumpball` with tap time; staggered celebrations (ANIM X-SRV-10).
  - `poster` flag; TOV stat.
- **Resolver API** for C (§5.9). Keeps v2 resolvers until C's modules land.

**Depends on:** A0 (constants/row), A's shared functions (Waves 1–3), C's resolver modules, D's hook stubs.

**Provides:** the full §5.5 protocol and the §5.9 Resolver API and hook call sites.

**Acceptance:**
- GP T10 (pump fake), T11 (shot cancel), T19 (rules), T20 (protocol: row length 18, rx/rz/e parsed, mask `0x3fff`).
- CAM server items:
  - B-1: during a hold no body, ball or clock changes for `dur`.
  - B-2: Skip Vote ends a hold only after every human votes and ≥ 1.2 s.
  - B-3: no inbound pass before setup + 450 ms.
- AI `advance` and `timeout-run` scenario tests (with D).
- B-4: 10-minute CPU-vs-CPU game with `seed` gives identical event hashes twice.
- B-5: server tick p99 ≤ 2.0 ms with 10 bots (Node, same machine as the v2 baseline).

### WP-C — Outcome Resolvers
**Owns:**
- `server/sim/index.js`, `server/sim/shot.js`, `server/sim/finish.js`, `server/sim/pass.js`, `server/sim/moves.js`, `server/sim/defense.js`, `server/sim/contact.js`, `server/sim/boards.js`, `server/sim/whistle.js`
- `tests/v3/resolve/**`

**Builds:**
- Step 1: extract the v2 resolvers into these modules unchanged (behaviour parity).
- Then the v3 resolvers:
  - Clean Release server grading with jitter, whites per tier, miss flight by timing, swish rule, `release` and `shotstart` events, `FLIGHT_LAG` launch (GP §8, R8).
  - Line Routine with idle auto-release (GP §8.7).
  - Finish Window recomputed every tick, contact dunk gates and downgrades, Sky Feed and Catch Prompt, Glass Toss, Second Chance (GP §9).
  - Dish System: ballistic lead passes, accuracy, catch radius and dwell, passive deflection, Lane Jump, `REL_MS` (GP §10, R9).
  - Ball loss on collision, Freeze & Drop with the R21 clamps (GP §7.5–7.6).
  - Swipe/Hand Swipe/Rip hit-tests against A's dribble ball, poke stun, Wall Step resolution, Rise/Hammer Rise/Wall Up, block timing, Plant/Sell, Hack (GP §11).
  - Contact Resolver with `contactBias` per tier, Hip Lock, Whistle Model dials per R1, `contact` events (GP §12).
  - Board Read prediction sim, claim resolution, Hold Ground push, Slip, over-the-back, goaltending and interference (GP §11.8, §12.3).

**Depends on:** A's shared maths, B's Resolver API, R1 `GP.TIER`.

**Provides:** the §5.5 events marked C.

**Acceptance:**
- GP T5 (bot calibration), T6 (clean release widths and make rules), T7 (Freeze/Drop rates), T12 (contact), T13 (steals), T15 (finish), T18 (rebound).
- C-1: no `Math.random` in `server/sim` (grep).
- C-2: `pressureMul(0.075) ≈ 0.78`, `pressureMul(0.30) ≈ 0.46` ±0.02 (GP §8.4 calibration to https://www.nba2klab.com/badges-2k26/challenger).
- C-3: passive deflection < 10% for a chest pass 1.0 m from a non-pressing defender.

### WP-D — Sideline Mind AI
**Owns:**
- `server/bots.js`, `server/ai/*.js` (tune, brain, steer, grid, offense, plays, shotdiet, defense, boards, coach, human), `server/roster.js`
- `tools/aisim.mjs`, `tests/ai/**`

**Builds:**
- **D0 (day 1):** the full bots.js export surface as stubs over v2 behaviour; migrate BTN → PAD (block = North, steal = West).
- **Core AI (AI §4–§12):** perception buffer, Mindset tiers and Tuning Dials (R1/R2), Floor Grid, Three-Gear Offense, screen machine, Kick-Out Reader, Shot Diet, matchups and Assignment Cards, Gravity Help, Collapse & Recover, closeouts and contests through A/C mechanics (Lockstance, Hands High, Rise timed to the shooter's ideal), coverages, Trap Call, zones, Hold Ground compliance, Break Logic, Court Command (R10 inputs), Sideline Mind coach (ledger, heat, adjustments, subs on `tank`, CPU timeouts, Closing Time).
- **Bot mechanics:** emit `cmd` per R3 and release via σ per R2. Respect 3-in-key and 8-second. Set AI flags `stance`, `handsUp`, `hold`, `screen`, `deny`, `help` and the `call` key (ANIM X-SRV-9) through `cmd` or B's flag setters.
- **Roster:** 9 players per team with `pid`, `lefty` and the v3 ratings (R23).

**Depends on:** A0/PAD; B's hooks; C's mechanics (degrades gracefully: before C lands, contests use v2 jumps).

**Provides:** AI events (`call`, `ask`, `assign`, `trap`, `coverage`, `run`); sub and timeout decisions; v3 rosters.

**Acceptance:**
- AI §15.1 box-score bands at 5:00 quarters (30-game quick CI, 200-game full), tier monotonicity, CPU time mean ≤ 0.12 ms/tick and p99 ≤ 1.0 ms.
- AI §15.2 scenario tests (help-delay, rotation, closeout, spacing, drive-response, cut-gate, coverage-geometry, switch-hunt, trap, lane-jump, zone, boxout, subs, timeout-run, closing-foul, hold-for-last, two-for-one, heave, user-ask, user-space, user-screen, swap, assign-ping, determinism).
- GP T22 sim-game bands (with A/B/C).

### WP-E — Motion Deck (animation runtime)
**Owns:**
- `client/world/players.js`
- `tests/anim/deck.test.mjs`, `tests/anim/probe/**` (browser scripts for ANIM T4, T6, T7)

**Builds:**
- Rewrite per ANIM §2, §3, §5–§7, §9:
  - pure `MotionDeck` and our own sampler (no `AnimationMixer`);
  - inertialization;
  - layers: Base, Upper (Handle Stream), Full, Additive;
  - Stride Sync with R19 gaits, direction blending and the anti-moonwalk rule;
  - transitions (R20 plants), body yaw, Lean, Lockstance locomotion;
  - Truestep foot IK, Gaze, Hand Reach (rim, catch, contest), Flinch from `contact`;
  - time warp; local anticipation via `predict()` with `actSeq` adoption;
  - shot mapping per R8;
  - LOD tiers A/B/C; ClipBank fallbacks to v2 clips.
- Also: `reskin()` for subs (AI X8); `PlayerLook` hookup when available (VIS §3.12-2); `LAYER_REFLECT` on player meshes; `footWorld` for Rig Shadows; `onRimContact` (ANIM X-CLI-7).

**Depends on:** A0 (`ANIM_KEYS`, `FLAG`, `decodeRow`); F's `anims.json` and packs (works on v2 clips via aliases until then); I's `materials.js` API (optional).

**Provides:** the §5.8 `players.js` API.

**Acceptance:**
- ANIM T3 (deck logic 1–11, including Stride Sync within 3%, anti-moonwalk 0 violations, time warp ≤ 30 ms, prediction no-restart).
- T4 in-game probe (foot drift p95 ≤ 0.02 m, ball–palm p95 ≤ 0.03 m, dunk hand–rim ≤ 0.08 m, anim CPU p95 ≤ 1.2 ms high / ≤ 2.0 ms Lite).
- T6 response ≤ 1 frame for moves and shots.
- T7 Lite smoke.

### WP-F — Clip Factory (Blender animation authoring)
**Owns:**
- `blender/player_anims.py`
- outputs `client/models/player.glb`, `anims_core.glb`, `anims_ext.glb`, `anims.json`, `blender/renders/anim_*.png`
- `tests/anim/clipset.test.mjs`, `tests/anim/bakeqa.test.mjs`

`player_rig.py` and `player_lod.py` are read-only (frozen meshes).

**Builds:**
- `ClipSpec` registry, `mirror_pose`, root-motion export generated from A's `moveVelocity` profile (R7), directional gaits, `stance_slide`, transitions, `HandleCycle`, upper-mask channel stripping, int16 quantisation, two packs + `anims.json`, contact sheets (ANIM §4, §10).
- R19: `run_f` re-authored at 4.4 m/s, `sprint_f` at 5.6 m/s. R8: shots carry `ev.set/ev.rel`. R9: passes carry `ev.rel ≥ REL_MS`.
- Clip order (by feel per hour):
  1. locomotion and transitions (core);
  2. Handle Stream + Probes/Breakaways;
  3. shots and finishes;
  4. defense and boards;
  5. Bodywork;
  6. passes, catches, post and screens;
  7. game flow (ext).

**Depends on:** A0 constants (MOVES etc.) for timing parity; the frozen rig.

**Provides:** §5.2 assets.

**Acceptance:**
- ANIM T1 (clip set, mirror pairs, budgets core ≤ 1.3 MB / ext ≤ 0.9 MB / json ≤ 250 KB / `player.glb` ≤ 3 MB, timing parity with constants ±1/60 s).
- T2 bake QA (skate ≤ 0.03 m/s, ball–palm ≤ 6 mm, mirror round-trip ≤ 0.1°, Handle Stream phase markers).
- T5 contact sheets reviewed (Read the PNGs): no 2K-like overlays.

### WP-G — Camera & Presentation
**Owns:**
- `client/world/cameras.js`, `client/world/replay.js`, `client/world/courtmarks.js` (new)
- `tests/v3/camera/**`, outputs `screenshots/v3/b*-*.png`

**Builds:**
- **Gameplay camera:** CameraDirector override stack; CourtSight rig and its focus pipeline; aspect handling; Possession Swap state machine; input basis latch; 5 angles with offense/defense settings; FT Line Cam; Screen Jolt; `nearCull` (+ legacy `nearCullZ`) and `sightYaw` (R13); fascia-band assert; `focusDist` (R16) (CAM §2).
- **Presentation:** Moment Cuts, Rewind Reel under server holds, saved clips for halftime (CAM §4–§5). SceneDirector: Tip-Off Show, Huddle Break, Quarter Strip, Intermission Reel, Final Horn (CAM §6).
- **CourtMarks** (R26): Footprint Marker with Burst pips and Gas arc, other-human arcs, Assignment Pointer, Board Read pulse, Pressure tier ring on the local shooter, subtle stance arc.

**Depends on:** B's holds and events; H's `wipe` / `dip` / `scene`; I's `crowd.setCull` / `arena.setSightline` (via K); A's `input.stickHeld`.

**Provides:** the §5.8 camera, Presentation and CourtMarks APIs.

**Acceptance:**
- CAM T1–T12, with the T1–T4 framing numbers from the measured 2K26 default cam (`docs/research/2k-camera-measured.md`):
  - T1 end view: camera y 3.6–4.4 m, pitch 14.4 ± 0.5°, FOV 42 ± 0.5°, yaw straight down the court ±0.5°, 12.9–15.0 m from the rim, rim at (0.46–0.56 W, 0.22–0.29 H), horizon 0.13–0.20 H, a 2 m body 0.27–0.39 H, both baseline corners in frame.
  - T1c Corner Rule: a corner ball handler stays in frame at 0.08–0.30 W, camera z within 1.0 m of the centred case, no yaw toward the ball.
  - T2: the 180° whip finishes 0.80 ± 0.06 s after the event at ≤ 450°/s, with the focus in frame throughout.
  - T3: no swing on a 0.10 s revert. T4: no flip on ball velocity.
  - Also: basis latch; 4:3 coverage (≥ 68° horizontal); FT cam (measured: 9.55 m back, 4.14 m up, 39°); reel gating; moment-cut window.
- Browser B1, B2, B4, B5, B6, B7 (muted).
- Lite budget: `cams.update` ≤ 0.15 ms and `pres.update` ≤ 0.2 ms mean.

### WP-H — HUD, Booth & Sound
**Owns:**
- `client/ui/hud.js`, `client/ui/panels.js`, `client/ui/commentary.js`, `client/ui/lobby.js`, `client/ui/util.js`, `client/ui/demo.html`
- `client/style.css`, `client/index.html`, `client/audio.js`

**Builds:**
- **Declutter (CAM §8):** quiet-window rule; Game Strip with timeouts, possession and hold states; Context Banner queue. Removes the 10 name tags, the event feed (moved into the Tab play-by-play) and gameplay toasts.
- **Shooting HUD:**
  - Release Bar: our own thin vertical bar at the hip; Pocket width from `sw`; hidden per `prefs.meter` and in REPLAY/SCENE/MOMENT (GP §17.6, CAM §7.6).
  - Release Report with the server `grade` (R12), Splash Flash.
  - Catch Prompt glyph.
- **Other overlays:** Tag glyphs, Shot Clock Overhead, violation, `call`, `ask`, `sub` and `timeout` banners, Heat Wipe and dip, REWIND tag, Skip-Vote chip, scene overlays (`lineupCard`, `quarterStrip`, `huddle`, `intermission`, `starCard`).
- **Panels:** Presentation panel (P) with Screen Clutter presets and camera settings persistence `hh-pres-v3`; Help (H) with the §3 control tables of GP; bench/energy panel (N).
- **Lobby:** 6 tiers, quarter default 5:00, Auto subs, Fatigue, Pace, rules toggles, meter visibility, stick shooting, stance and hold assists, auto-swap, control preset and rebinding UI via `opts.bindings`, Flashbulbs/Big Board/Crowd Detail toggles (VIS §3.12-6).
- **Box score:** keyed by `pid`, bench included, TOV column.
- **Booth Engine** with the tone machine reading `ctx.pulse` (R14) and line library for v3 events (CAM §9, GP §17.8, AI X12).
- **audio.js** additions (§5.8); crowd bed, cheer, groan and chant driven by `ctx.pulse`; mix presets.
- `.hh.lite` reductions.

**Depends on:** B's events and fields, A's `ReleaseTimer` view, I's pulse (through K's ctx), G's layer and hold state.

**Provides:** the §5.8 `createHud` and `audio.js` APIs.

**Acceptance:**
- CAM T13 (booth freshness), T14 (tone states).
- Browser B1 (≤ 1 visible name tag, no feed, no gameplay toasts, banner never during live play), B3 (`hud.update` ≤ 0.8 ms mean on Lite, ≤ 8 projected nodes).
- H-1: Release Report grade text equals `release.grade` for 50 synthetic events.
- H-2: Lobby sends `difficulty` 0..5 and `prefs`.
- H-3: rebinding persists across reload.
- H-4: no 2K terms or art (grep the UI strings for the §1 forbidden list).

### WP-I — Arena Look (rendering runtime)
**Owns:**
- `client/world/gfx.js`, `client/world/arena.js`, `client/world/crowd.js`, `client/world/materials.js`, `client/world/reflect.js`, `client/world/screens.js`, `client/world/vtest.js` (new)
- `tests/v3/visuals/**`, outputs `screenshots/v3/{tipoff,halfcourt-*,replay,pregame,lite-halfcourt}.png`

**Builds:**
- **Lighting and post (VIS §3.1–3.2, §3.9):** new `PRESET_CFG` and Frame Keeper; Gamelight with Bowl Falloff; Neutral tone map + FinishPass + Lite CSS vignette; Replay Lens via `setLook` (R16).
- **Arena (VIS §3.3–3.5, §3.7):** House Show + Haze (R15); Courtgloss + reflection v3 (contact hardening, layer-2 culling) + Rig Glints on Lite; Rig Shadows; Sightline Clear (`setSightline`, `setCull`) (R13); Home Court Kit, Rig Signature, Big Board Feed; stanchion tone-down.
- **Crowd (VIS §3.6.2):** Living Bowl impostor runtime with per-fan state machine; Arena Pulse `pulseStep` (R14); Lightband, Flashbulbs, Floor Crew.
- **Player look (VIS §3.8):** Game-Night Skin, Glisten/Pump, Mesh Kit cloth. Until J's atlas arrives, the crowd runs on the v2 `crowd.glb` with the new state machine and cull.

**Depends on:** J's assets (with fallbacks); G's cull values (via K); `score`/`release` events (via K).

**Provides:** the §5.8 visuals APIs and `LAYER_REFLECT`.

**Acceptance:**
- VIS N1 (per-fan reactions: 60–90% home standing at +1 s after a dunk, onset s.d. ≥ 0.12 s, ≤ 12% frame change per step), N2 (merged with CAM T15: made 3 → +0.10 and 6 s half-life, run and clutch baselines), N4, N5, N6, N7.
- Browser B1 (luminance ladder: court→lower bowl 2.5–4.5 EV, fans 2.6–4.5 EV, upper 4.0–6.0 EV; amended by the Wave 1 dark-bowl fix, was 1.5–2.8 / 3.0–4.5; Wave 2 courtside ring rung: with ≥ 200 courtside fan pixels in frame the people read 0.3–0.8 EV and the whole ring (dark chairs + people) 0.3–1.3 EV, else the original 0.3–0.8 rule — the dark courtside chairs (#121316 / #1d1f24) are correct, Wave 1 only met 0.3–0.8 because the chair frames were near-white), B11 (display space on the live CourtSight frame: top-20% band ≤ 0.45 × court luma, bowl fans luma ≤ 0.10 and saturation ≈ 0.4), B2 (grazing reflection ≥ 3× and top-down ≤ 0.2×, contact-hardening ratio ≥ 2), B3 (crowd pixels in the court rect ≤ 0.3%), B4–B9, B10 screenshots reviewed against `screenshots/3-tipoff.jpg`, `4-alleyoop-replay.jpg`, `5-halfcourt-high.jpg`.
- B8 Lite: ≤ 140 draw calls, ≤ 300k tris, 0 shadow maps, ≤ 2 forward lights.

### WP-J — Arena Assets (Blender)
**Owns:**
- `blender/arena.py`
- outputs `client/models/{court,arena,hoop,ball,crowd}.glb`, `crowd_spots.json`, `crowd_atlas_{hi,lo}.webp`, `crowd_atlasB_{hi,lo}.webp`, `crowd_near.webp`, `crowd_atlas.json`, and `blender/renders/*` other than `anim_*`

**Builds:**
- WoodLacquer ORM floor and clearcoat values.
- Fixture emissive 30, `Rig_*` groups, sector split `S<k>_*`.
- `crowd_spots.json` v3 with crew spots and priorities.
- `build_crowd_atlas()` step `crowdatlas` (imports `player_rig.py` read-only).
- Preview renders `crowd_atlas_preview.png` and `arena_gamelight.png` (VIS §3.4, §3.6.1, §3.11).

**Depends on:** nothing but the frozen rig.

**Provides:** §5.3 assets.

**Acceptance:**
- VIS N3 (atlas cell counts, spots 8,000–10,000 with ≥ 26 bench, ≥ 12 photo, 2 coach, ≥ 6 table spots, ≥ 64 sector nodes and 4 rig groups, `Wood` clearcoat, total ≤ 24 MB, Lite set ≤ 14 MB).
- Preview PNGs reviewed: original look, no real logos.

### WP-K — Client Integration & Contract
**Owns:**
- `client/main.js`, `client/world/net.js`, `client/world/assets.js`, `client/world/device.js`, `client/world/util.js`
- `blender/build_all.py`, `package.json`, `docs/CONTRACT.md`
- `tests/v3/integration/**`

**Builds:**
- **Wire and input:** `decodeRow` everywhere (Wave 0); `inputStep` sending rx/rz/e/eu and using `cams.inputBasis(input.stickHeld)`; join with prefs and settings; `prefs`/`skip`/`timeout` sends; `net.js` history 12 s.
- **Own-body response:** own-body state from the Predictor (GP §17.4); immediate handling of own `shotstart`/`release`/`catchprompt`/`boardread`/`burst`; `view.predict()` on press frames; remove the `canShoot`/`likelyJumper` gating and the replay input neutralisation.
- **Assets:** `assets.js` loads `anims_core` and `anims.json` with the player, `anims_ext` lazily (Lite: 15 s after tip-off).
- **Animation inputs:** per-player LOD tier from projected height; Deck `st` fields (ball state, rim, `gazeMan`, `local`); `view.ballWorld()` as the held-ball source always; footstrike squeaks.
- **Presentation glue:** `Presentation`, `CourtMarks` and camera event wiring; delete the old intro and replay requests (CAM §14.4).
- **Visuals glue:** `crowd.setCull` / `arena.setSightline` each frame; `crowd.onEvent` and `update`; `arena.updateContacts(bodies)`; `gfx.setLook` from `pres.isReplay`; `ctx.pulse` into the HUD; `gfx.onPresetChange` → `hud.setPreset`.
- **Debug and perf:** `window.__hh` adds `pres`, `world`, `pred`, `perf` timings.
- **Build and docs:** `build_all.py` runs `arena.py` (court, arena, crowd, crowdatlas, hoop, ball) then `player_anims.py`. `package.json` gets `test` scripts running every `tests/**` suite. Writes Contract v3 into `CONTRACT.md` when Wave 1 lands.

**Depends on:** every package's API (§5.8). Integrates continuously; owns no gameplay logic.

**Acceptance:**
- INT-1: 3-minute full-bot game at `?mute&gfx=high` and `?mute&gfx=lite&chromebook`: 0 console errors, 0 `warnOnce` for core clips.
- INT-2: GP T17 (own move visible on the same input frame) and ANIM T6.
- INT-3: Lite average FPS ≥ the v2 baseline on the same machine.
- INT-4: `npm test` runs every node suite green.
- INT-5: `CONTRACT.md` v3 matches §5 (reviewed diff).
- INT-6: two browser seats in one room: both see identical `release` grades and the same replay clip.

### Ownership matrix (proof of disjointness)

| Path | Pkg |
|---|---|
| `shared/*`, `client/world/input.js`, `client/world/predict.js`, `server/prediction.test.js`, `tests/v3/_*`, `tests/v3/alias*`, `tests/v3/core/` | A |
| `server/game.js`, `server/index.js`, `tests/v3/server/` | B |
| `server/sim/*`, `tests/v3/resolve/` | C |
| `server/bots.js`, `server/ai/*`, `server/roster.js`, `tools/aisim.mjs`, `tests/ai/` | D |
| `client/world/players.js`, `tests/anim/deck.test.mjs`, `tests/anim/probe/` | E |
| `blender/player_anims.py`, `client/models/{player.glb,anims_core.glb,anims_ext.glb,anims.json}`, `blender/renders/anim_*`, `tests/anim/{clipset,bakeqa}.test.mjs` | F |
| `client/world/{cameras,replay,courtmarks}.js`, `tests/v3/camera/`, `screenshots/v3/b*-*` | G |
| `client/ui/*`, `client/style.css`, `client/index.html`, `client/audio.js` | H |
| `client/world/{gfx,arena,crowd,materials,reflect,screens,vtest}.js`, `tests/v3/visuals/`, `screenshots/v3/` (non-`b*-` names) | I |
| `blender/arena.py`, `client/models/{court,arena,hoop,ball,crowd}.glb`, `crowd_spots.json`, `crowd_atlas*`, `crowd_near.webp`, `blender/renders/` (non-`anim_*`) | J |
| `client/main.js`, `client/world/{net,assets,device,util}.js`, `blender/build_all.py`, `package.json`, `docs/CONTRACT.md`, `tests/v3/integration/` | K |
| Frozen (no owner; read-only): `blender/player_rig.py`, `blender/player_lod.py`, `blender/build_models.py`, `client/models/player_lod.glb`, `blender/wood.png`, `docs/research/*`, `docs/v3/*` | — |

---------------------------------------------------------------------------------------------------

## 7. Priority and schedule

Order is by how much each item changes **how the game plays or looks toward NBA 2K per unit of work**. Waves run in parallel across packages; within a package, follow its area spec's build order.

### Wave 0 — contract freeze (≈ 0.5 day, blocking)
- **A0:** constants, row codec, `animKeyFor` fallback.
- **D0:** bots.js stub surface on PAD.
- **B:** emits row v3 (animKey derived from v2 actions through `animKeyFor`), `PAD` parsing, seeded RNG.
- **K:** client parses with `decodeRow`.

Exit: v2 gameplay unchanged on the v3 wire. INT-1 green.

### Wave 1 — "looks like 2K at a glance, moves like 2K" (largest delta)
| Pkg | Items |
|---|---|
| G | CourtSight rig, smoothing, Possession Swap, basis latch, `nearCull` (CAM build step 1) |
| I | Bowl Falloff + Gamelight numbers + Neutral/Finish; Sightline Clear on the v2 crowd; then Courtgloss + reflection v3 + Rig Glints + Rig Shadows (VIS steps 1–3) |
| H | Declutter: tags, feed and toasts removed; quiet windows; Game Strip; lobby with 6 tiers and 5:00 default |
| A + B | Input pipeline, protocol, Truestep locomotion, stance strafing, prediction rework (GP M1) |
| E | MotionDeck with v2 clips via aliases: Stride Sync, inertialization, time warp, Truestep, body yaw, Lean (ANIM steps 1–2) |
| F | Locomotion and transition pack, mirroring, `anims.json`, R19 re-authoring (ANIM step 3) |
| D | Seeded skeleton, perception buffer, on-ball defense, Gravity Help, lane timer (AI steps 1–2: kills the paint-packing) |
| C | Extract v2 resolvers into `server/sim` (parity) |
| K | Camera/crowd/HUD/Deck glue; anim pack loading; own-body prediction plumbing |

Exit:
- CAM T1–T10 and B1/B2/B5. T1–T4 use the measured 2K26 end view: camera ≈ 4.0 m (3.6–4.4) up behind the play, pitch 14.4°, FOV 42°, rim at 0.22–0.29 H top-centre, the T1c corner rule, a 0.80 ± 0.06 s whip.
- Wave 2 amendment (G): there is no inbound crane. The **Ball Keeper** holds inbounds at the measured 4.0 m height: END.xMin −19 (5 m past the baseline), keepDistance pull-back, pitch up to +6.5° down / 8° up only when the ball would leave the frame, lateral follow ≤ 3.8 m near our end (5.0 m for a ball outside the sideline), keepMin −21 only for a dead ball past our baseline, the possession swing waits ≤ 3 s while a dead ball rolls out, a dead-ball reset cuts the focus, the break overview cuts back to play. Ball in frame ≥ 99.5 % (tests/v3/camera t06, t08).
- VIS B1–B3.
- GP T1–T4, T14, T16, T17, T20, T21.
- ANIM T3 and T6.
- A side-by-side screenshot set vs `screenshots/5-halfcourt-high.jpg` shows no fans over the court, a dark bowl, a glossy floor and no name plates.

### Wave 2 — "shoots and handles like 2K"
| Pkg | Items |
|---|---|
| A + C + B | Clean Release + Pressure + FT Line Routine + pump fake/cancel (GP M2); Handle Stick + move FSM + ball hand + Freeze & Drop + collision loss + Gas/Burst (GP M3) |
| F | Handle Stream + Probes/Breakaways/Feel-Outs; shots (`sh_*`) with `ev.set/rel` |
| E | Upper layer Handle Stream, hand-aware moves, shot mapping (R8) |
| H | Release Bar, Release Report, Splash Flash, Gas/Burst UI |
| G | CourtMarks (Footprint, Burst pips, Gas arc, Pressure ring), Tag glyphs |
| D | Collapse & Recover, closeouts and contests with tier delays; Floor Grid and Timed Cuts (AI steps 3–4) |

Exit: GP T5–T11; ANIM T1/T2 for those groups; AI help-delay, rotation, closeout, spacing and drive-response tests.

### Wave 3 — "defends and collides like 2K"
| Pkg | Items |
|---|---|
| A + C + B | Lockstance actions, Wall Step, Swipe/Lane Jump, Rise/blocks, Plant/Sell, Swap/Tag/Pinch/Hack, Contact Resolver + Whistle (GP M4) |
| F + E | Defense actions and contests (`df_*`), Bodywork (`cx_*`), Flinch additives |
| D | Screen machine + coverages + switches + Mismatch Hunt; Shot Diet + Kick-Out Reader (AI steps 5–6) |
| I | Living Bowl impostor runtime and Arena Pulse (J's atlas lands here) |
| J | `crowdatlas`, sectors, rig groups, spots v3 |

Deprecated v2 constants and `BTN` are removed at the end of this wave (A, after D and H confirm).

Exit: GP T12–T14; VIS N1–N3, B4; AI coverage-geometry, switch-hunt, lane-jump.

### Wave 4 — "finishes, passes and flows like 2K"
| Pkg | Items |
|---|---|
| A + C + B | Finishing families + Dish System + Sky Feed / Glass Toss / Second Chance (GP M5); Board Read + Hold Ground + rules (GP M6) |
| F + E | Finishes and dunks with rim Hand Reach, passes, catches, boards |
| B + G + H | Dead-Ball Hold + Rewind Reel + Heat Wipe + Moment Cuts; Booth Engine wired to Pulse |
| D | Break Logic, Get Back, Hold Ground; Sets + Flow + ledger (AI steps 7–8) |
| I | Lightband, Flashbulbs, Floor Crew, House Show/haze; Player look (Glisten, cloth) |

Exit: GP T15, T18, T19, T22; CAM T11–T15, B4; AI §15.1 bands at Varsity.

### Wave 5 — game flow and polish
- **B + D + H + E + G:** 9-man rosters, energy and subs with Check-In, timeouts and Huddle Break, Closing Time, Court Command (AI steps 9–11).
- **G + H + F:** Tip-Off Show, Quarter Strip, Intermission Reel, Final Horn, game-flow clips (jump ball, hi-fives, dejected).
- **I:** Big Board Feed, Home Court Kit, Rig Signature, Replay Lens, Frame Keeper tuning.
- **D:** Trap Call, zones, press, full tier sweep.
- **H + G:** Presentation panel and Screen Clutter.
- **P2 (after v3):** post game (Seal/Grind), Shake Chain, Heat/Comfort/Traits, Air Switch.

Exit: all area acceptance suites green; INT-1..6; the playtest checklist (§9).

### First playable "this feels like 2K" build = end of Wave 2
Camera, lighting, clean HUD, momentum movement, sticky feet, Clean Release, Handle Stick and AI help defense together cover rows 1–7 and 10 of §2. If time is cut, ship Wave 2 before any of Waves 3–5.

---------------------------------------------------------------------------------------------------

## 8. Risks and mitigations

### 8.1 Performance on Lite / Chromebook
| Risk | Budget / signal | Mitigation | Owner |
|---|---|---|---|
| Motion Deck CPU (10 players, own sampler + IK) | p95 ≤ 2.0 ms Lite (ANIM §11, ESTIMATED) | Tier C at 30 Hz with no IK for everyone except the local player and handler; inertialize only the major bones on C; preallocated Float32 poses; `?animprobe` gate in CI (ANIM T4) | E |
| Clip memory and download | ~190 clips ≤ 12 MB decoded; core ≤ 1.3 MB | int16 rotations, upper-mask stripping, ext pack lazy-loaded 15 s after tip-off on Lite, fallbacks while loading | F, K |
| Crowd | ≤ 1.0 ms GPU on a UHD 600-class GPU, ≤ 140 draw calls total (VIS §3.13) | impostor quads, priority thinning (0.60 fill + Seat Sheet), Sightline Clear removes ~1,600 near fans; no per-fan CPU work (state machine in the vertex shader) | I, J |
| Floor reflection removed on Lite | the floor would look flat | Rig Glints (cheap streak decals) + Courtgloss grain; reflection only from low preset up | I |
| HUD DOM churn | `hud.update` ≤ 0.8 ms, ≤ 8 projected nodes | world-anchored updates every 2nd frame on Lite; Release Bar is DOM/CSS, never a shader | H |
| Combined frame | ≤ 33 ms at 30 fps Lite, CPU side ≈ deck 2.0 + cams 0.15 + pres 0.2 + hud 0.8 + predict < 0.05 | Frame Keeper pixel-ratio band 0.55–0.80 before any preset drop; INT-3 regression gate vs v2 FPS | I, K |
| Gamepad poller at 250 Hz | a few µs per call | only while a pad is connected; stops when hidden | A |
| Asset size grows from ~17 MB to ≤ 24 MB | Lite downloads ≤ 14 MB | hi/near atlases and `anims_ext` are never fetched on Lite before tip-off; N3 enforces | J, K |

### 8.2 Netcode and prediction of new mechanics
| Risk | Mitigation | Owner |
|---|---|---|
| Predictor and server diverge (HandleStick, move FSM, plant, stance, gas) | All of it is in pure shared code with no randomness; `stickHistory` ring keyed by seq for rewind; determinism test T21 at 1e-9 over 600 inputs; `actSeq` adoption so a reconcile never restarts an animation | A |
| Random outcomes (steals, freezes, contact, blocks) can't be predicted | Not predicted by design (GP §15.3). The local player shows the *attempt* instantly, and the outcome arrives with the snapshot. Error blending is 0.1 s in scripted mode, so stagger/freeze corrections don't pop | A, E |
| Release timing fairness across latency | Grading uses the client's sub-frame input timestamps relative to the press edge (`e` ms), never server arrival time; T16 at a forced 30 fps; both seats see the same `release` (INT-6) | A, B |
| Timestamp abuse (forged `ms`) | `ms` is clamped to [0,16], so a forged value can shift a release by at most one frame (16.7 ms) against a ~40 ms window. Edges must match bit state changes. The server rejects `e` on bits that didn't change. Accept the residual risk for a learning project; log outliers | B |
| Misprediction of the timed-action type (jumper vs finish vs pass) | `pressStartsTimed` uses the same `shotKind`/`finishFor` as the server; the Deck adopts or switches within 300 ms with a 0.06 s inertial blend (ANIM §7.3) | A, E |
| Holds and timeouts in multiplayer | Server-side freeze, minimum-opt-in rule, Skip Vote with a 1.2 s (replay) or 3.0 s (timeout) floor; Moment Cuts only in natural gaps and never for the inbounder | B, G |
| Bandwidth | Row grows from 13 to 18 fields (+~250 B per snapshot, ~5 KB/s at 20 Hz); `e`/`eu` only on edges; seat-only events | B |
| Concurrent v2 bug-fix pass editing `game.js` / `main.js` | Packages B and K rebase by function name; C extracts code by reading, never by editing `game.js`; Wave 0 starts after the bug-fix pass lands, or B owns merging its fixes | B, K |

### 8.3 Blender clip authoring time
| Risk | Mitigation | Owner |
|---|---|---|
| ~115 authored clips (~190 with mirrors) with procedural pose code is the longest task in the plan | Author `_r` only and mirror automatically; root motion generated from A's analytic `moveVelocity` (R7), not hand-keyed; ordered by feel per hour (§6 WP-F); `HH_ANIM_ONLY` subset bakes; ext pack and game-flow clips last | F |
| Bake time and QA iteration | `HH_ANIM_NO_RENDER` / `HH_ANIM_NO_VERIFY` during iteration; full QA (T1/T2) only on merge | F |
| Clips not ready when mechanics ship | ClipBank fallback chain (exact → mirrored → family default → v2 alias, ANIM §4.8) so every mechanic is playable with placeholder motion; E's Deck works on v2 clips from Wave 1 | E |
| Timing drift between clips and gameplay | Constants are the single source (R7); T1 parity test fails the bake on any mismatch > 1 frame | F, A |
| `crowdatlas` adds 5–10 min to `npm run models` | Separate step; Lite and fallback work on `crowd.glb` until it lands | J, K |

### 8.4 Design and scope risks
| Risk | Mitigation |
|---|---|
| Green-or-miss from Varsity feels too punishing to a new player | Walk-On and JV keep whites (R1); the lobby says which tiers are green-or-miss; meter-off widens the window 10% (GP §8.3) |
| AI box-score bands need Wave 2–4 mechanics to calibrate | AI's harness runs from Wave 1; bands are asserted only from Wave 4; tier monotonicity is checked every wave |
| Accidental 2K identity leaks (names, shapes) | H-4 string grep; G/H/I/F visual review of screenshots and contact sheets against the §1 rule; every feature uses its §3 name |
| Too many simultaneous wire changes | Wave 0 freezes the whole v3 wire (§5) at once with v2-derived values. Later waves only fill in values; they don't change the shape |

---------------------------------------------------------------------------------------------------

## 9. Global acceptance

### 9.1 Automated (all from `npm test` plus the muted browser suites)
- **Feel:** GP T1–T22, ANIM T1–T7, CAM T1–T15 and B1–B7, VIS N1–N7 and B1–B10, AI §15.1–15.3, INT-1..6.
- Every number tested is tagged SOURCED or ESTIMATED in its area spec.

### 9.2 Playtest checklist (human, default camera, Varsity, 5:00 quarters, muted for automated runs only)
1. From standstill, a quick guard covers the court width in about 2.8–3.4 s. SOURCED range: https://www.nba2klab.com/speed-and-agility
2. A hard reversal at sprint shows a visible plant before the re-launch, and the feet never slide.
3. A set three released ~560 ms after the press with nobody near goes in every time. The same release with a defender's hand up in your face misses at Varsity.
4. A crossover reads differently with the ball in each hand. Chained moves feel buffered, not dropped.
5. A defender in Lockstance stands a driving handler up instead of being pushed aside.
6. Beating your man downhill triggers a help defender; the kick-out finds the open shooter.
7. The camera swings to the other side about half a second after a defensive rebound and never on a long pass.
8. During live play the screen shows only the Game Strip and your own Footprint Marker.
9. The court is bright and glossy, the bowl is darker, no heads cover the floor, and fans react with staggered timing.
10. At no point does any screen, name or shape look like NBA 2K's own UI or branding.

---------------------------------------------------------------------------------------------------

## 10. Sources

Detailed source lists live in each area spec and in `docs/research/*`. Primary references used for decisions in this file:
- https://nba.2k.com/2k26/courtside-report/gameplay/
- https://nba.2k.com/2k25/courtside-report/gameplay/
- https://nba.2k.com/2k26/courtside-report/presentation/
- https://nba.2k.com/2k26/patch-updates/
- https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- https://www.nba2klab.com/shooting-comparison
- https://www.nba2klab.com/badges-2k26/challenger
- https://www.nba2klab.com/speed-and-agility-2k26
- https://www.nba2klab.com/speed-and-agility
- https://www.nba2klab.com/nba2k-best-camera-settings
- https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements
- https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox

---------------------------------------------------------------------------------------------------

## 11. Critic additions

A completeness pass over `docs/research/*`, the five area specs and §1–§10 above. Each item states the problem, the fix, and the owning package. These additions override the sections they cite. Numbers are ESTIMATED unless a URL is given.

### CA-1 — Release jitter makes the local grade disagree with the server (A, C, H) — important
- **Problem.** GP §8.3 adds server-only jitter `U(−2,+2)` ms to `idealMs`, but the local ReleaseTimer grades without it (GP §8.8, R12). Near the window edges the HUD can show Pure and fire the Splash Flash, then the server returns Slightly Late. The same jitter makes GP T6 ("release at ideal ± (w/2 − 1) → 200/200 makes") fail about 25% of the time.
- **Fix.**
  - A adds the pure function `releaseJitter(gameSeed, shooterId, pressSeq) → int ms ∈ [−2, 2]` (mulberry32 hash) to `shared/movement.js`. `shotIdealMs` takes the jitter as an argument. The server and the Predictor call the same function.
  - B sends `welcome.settings.seed32`, a random seed per game. It is separate from the test-only `seed`.
  - The jitter stays invisible on the Release Bar, so the soft edge that the lab measures is kept, but local and server grades are now identical.
  - T6 becomes: ±(w/2 − 3) → 200/200 makes; ±(w/2 + 3) → 0/200 at Varsity and above.
  - New test A-5: for 1,000 random releases, the Predictor grade equals the server grade.
  - H fires the Splash Flash from the local grade only once A-5 is green. Until then it waits for the server `release`.

### CA-2 — Sprint top speed is above the 2K26 measurement (A, F) — important
- **Problem.** GP §5.2 and T2 set a 99-speed sprint at 6.1 m/s. The 2K26 lab range is 4.73–5.59 m/s (SOURCED https://www.nba2klab.com/speed-and-agility-2k26). The 6.1 value comes from the court-width test at https://www.nba2klab.com/speed-and-agility, which is **2K27** data (research 2k-handling §3.1 labels it that way). §9.2 item 1 cites that 2K27 test as SOURCED with no version note.
- **Fix.**
  - `sprint = lerp(4.75, 5.6, speed/99)` m/s. This matches R19's 5.6 m/s `sprint_f` clip exactly. Jog is unchanged.
  - T2: sprint tops 5.27 ± 0.1 (speed 60) and 5.6 ± 0.1 (speed 99).
  - T1 court width (15.24 m) from a standstill: [3.05, 3.35] s at speed 99 and [3.20, 3.55] s at speed 60 (ESTIMATED, derived from the 2K26 tops and the GP accelerations).
  - §9.2 item 1 is re-labelled: "about 3.1–3.5 s (ESTIMATED from 2K26 top speeds; the 2K27 lab shows 2.8–3.4 s)".
  - T1's 0.76 m launch check stays at [0.40, 0.55] s. The SOURCED 0.58 s includes about 0.1 s of press-to-motion anticipation, which the Deck shows as a weight shift (ANIM T6).

### CA-3 — Two sim-game tests with conflicting bands (D, C)
- **Problem.** GP T22 (Pro: points 42–58, 3PA share 28–45%, steals 3–9, blocks 1–6) and AI §15.1 (Varsity: points 45–55, 3PA 36–44%, steals 2.5–4.5, blocks 1.5–3.0) are both acceptance gates for WP-D. They can't both be targets. Also, "Pro" has no mapping in R1.
- **Fix.** AI §15.1 at **Varsity** is the only box-score gate. T22 is retired. Its unique checks are added as rows to `tools/aisim.mjs` (D): fouls per team 7–12, and Freezes per game ≥ 2. C's resolvers are tuned against aisim, not T22.

### CA-4 — Foul-out and defensive three seconds are requested but unassigned (B, D)
- **Problem.** AI X6 needs a foul-out at 6 PF (Smart subs, Closing Time's "≤ 4 PF" rule, and the bench). The AI lane timer asserts "0 defensive-lane violations", but there is no rule that detects them, so a human can camp in the paint for free. Neither item appears in WP-B.
- **Fix (B, `rules()`):**
  - **Foul-out:** at 6 PF the player is subbed at the next dead ball through D's `substitute`. If nobody is eligible, he stays (NBA rule). Emits `ev foulout{pid}`.
  - **Defensive three seconds:** a defender with his centre in the key on his own end for > 3.0 s while not within 1.8 m of an opponent (and not during a shot) → technical, 1 FT, `violation{kind:'def3'}`. Room toggle `rules.def3` (default true).
  - Tests: `tests/v3/server/rules-v3.mjs`. D's lane-timer test must stay at 0 calls.

### CA-5 — No client→server channel for human coaching or manual subs (B, D, H, A) — important
- **Problem.** The protocol has no message for subs, coverages, pressure, zones or Game Scripts. With `subs:'off'` a human team can never substitute. 2K exposes manual subs and on-the-fly defensive and offensive calls (research 2k-ai §8, §12; 2k-defense §10). The D-pad is "reserved for bench calls", but no package builds them.
- **Fix.**
  - New message `{t:'coach', sub?:{out:pid, in:pid}, cover?:'sink'|'chase'|'duck'|'flip'|'show'|'jumpout'|'swarm'|'push', press?:'sag'|'neutral'|'press'|'hound', help?:'full'|'norotate'|'stay', shape?:'man'|'2-3'|'3-2'|'press', script?:string}`.
  - **B** validates it: the sender's team must have a human, subs are queued to the next dead ball, and the message is rate-limited to 4 per second.
  - **D** adds `applyCoach(g, side, cmd)`. A human call overrides the coach's adjustments for that side until the next timeout or quarter.
  - **A** maps the D-pad and F1–F4 to `actions.bench(dir)`.
  - **H** builds the 4-slot radial and the sub actions in the N panel.
  - Test: `tests/v3/server/coach.mjs`. A queued sub applies only at a dead ball, and an invalid pid is ignored.

### CA-6 — User mechanics in the research but missing from the plan (A, B, C, D, H)
- **Screen angle taps** (2K26 SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/). Only bots get the screen angle (AI §7.5).
  - While a human is screening (East held), an LS lateral tap (|mx| > 0.5 for < 180 ms) turns the screen 45° toward the tap.
  - A tap in the opposite direction within 400 ms turns it 180°.
  - A recognizes the tap, B applies the angle to the screen capsule, and D's coverage reads the new angle.
- **Lead to basket** (hold lob, release to pass; SOURCED https://hoopsgamers.com/nba-2k26-ultimate-passing-guide).
  - North held ≥ 250 ms with the ball → the receiver in the LS cone gets D hook `humanLead(g, p, target)` and cuts to the rim.
  - Releasing North throws a lob or a chest pass (by lane) with lead 1.0 to the cutter's path.
  - A owns the hold timing, B the dispatch, C the flight.
- **User deny** ("Front Arm", research 2k-defense §1, §9).
  - Off-ball defender, LT held, his man within 3 m and the ball > 4 m away → the body holds the deny spot (15% of man→ball, as in AI §9.2), and flag bit 8 is set.
  - Passive deflection hand radius +0.15 m, and the deflection P ×1.3 on passes to his man. D's cut gate already punishes deny with backdoors.
  - C owns the deflection change, B the stance target.
- H adds all three to the Help tables.

### CA-7 — Meter and feedback preferences are too coarse (A, C, H)
- **Problem.** 2K sets meter visibility separately for jumpers, layups and FTs, and the hidden-meter bonus also applies to layups (SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs). `prefs.meter` is one enum. The Release Report modes (Off / Mine / Simple / Full, CAM §7.5) have no pref key in R25.
- **Fix.**
  - `prefs.meter = {jumper, finish, ft}`, each 'on' | 'off'. The legacy strings still parse: 'on' → all on, 'off' → all off, 'ft-only' → {off, off, on}.
  - Add `prefs.feedback: 'off'|'mine'|'simple'|'full'` (default 'simple').
  - C applies ×1.10 per family from the matching key (GP §8.3, §8.7, §9.4).
  - H updates the lobby and the panel.

### CA-8 — Green/mint success feedback copies 2K's look (G, H) — important
- **Problem.** These look like 2K's green perfect release and its 2K26 green rebound flash under the feet. The mechanics are fine; the look is 2K's.
  - Pure grade colour `#5cf0b0` (CAM §7.5).
  - "Pure-mint" Splash Flash rings.
  - Board Read as "a mint ring expanding under the feet" (CAM §7.3).
- **Fix.**
  - **Rule:** no timing-feedback element may use a hue between 75° and 175° (greens and mints).
  - Pure = white-gold `#fff1c2` with an amber `#ffc23d` edge. The Splash Flash keeps the timing (fires on release) but is a short upward spark fan, not concentric rings.
  - **Board Read** = two amber chevrons that slide inward under the feet over 150 ms. No ring.
  - The Footprint colour option "Mint" is replaced by "Violet `#b48cff`".
  - H-4 is extended with a colour lint over `hud.js`, `style.css` and `courtmarks.js` timing constants.

### CA-9 — Release Bar and Footprint Marker shapes are too close to 2K (H, G) — important
- **Problem.** GP §17.6 specifies "a thin vertical bar beside the hip, filling bottom → top, with a notch". That is the shape of 2K's long-standing default meter, which §1 forbids ("meter shapes"). Separately, the Footprint Marker (a 300° arc with a forward chevron) is in effect the "full ring with a pointer" that CAM §7 itself rules out.
- **Fix.**
  - **Heat Line meter** (H): a 64 px horizontal hairline 0.55 m above the head. Two ticks start at the ends and slide toward the centre on the shot timeline, so they meet at `ideal`. The Pocket is a centre gap of width ∝ `w` that narrows live from `sw`. Nothing ever fills, and there is no vertical bar and no arc. The Release Report moves to +0.80 m. CAM §7.6 placement is updated to match.
  - **Footprint Marker** (G): two 70° bracket arcs at ±50° from facing, plus the chevron. Burst diamonds and the Gas arc are unchanged.
  - New H-5 visual review of a mid-shot screenshot against these rules.

### CA-10 — Nothing enforces fictional names (D, H)
- **Problem.** H-4 greps only for 2K terms. No test stops a generated roster, team, arena or Booth line from matching a real NBA team or player.
- **Fix.**
  - D generates names by syllable synthesis.
  - `tests/ai/names.test.mjs` checks 10,000 generated names against a bundled denylist of the 30 NBA cities and nicknames. If the user supplies `tests/ai/realnames.txt`, it checks player names against that too.
  - H-4 also covers `commentary.js` lines, lobby team presets and control-preset labels. The keyboard preset is "Numpad", never "2K layout".

### CA-11 — Pressure calibration is tested as function values, not outcomes (C)
- **Problem.** C-2 checks `pressureMul(0.075) ≈ 0.78`. The 2K calibration in GP §8.4 only holds if human release error is about 23 ms σ, and nothing checks that end to end.
- **Fix.** New test C-4, a Monte Carlo run through the full shared pipeline:
  - Pipeline: `shotIdealMs`, `shotWidthMs`, `releaseJitter`, `gradeRelease`, with release error N(0, 23 ms).
  - Setup: 92-rated three, Legend tier, meter on, 20,000 shots per row.
  - Pass bands: open 54–62%, P = 0.075 → 41–49%, P = 0.30 → 23–31%. SOURCED targets 58.1 / 45.0 / 26.7%, https://www.nba2klab.com/badges-2k26/challenger.
  - A second row checks the lab core at Varsity, rating 80, open: releases within ±4 ms of ideal make ≥ 95% (SOURCED 8 ms always-green core, https://www.nba2klab.com/shooting-comparison).

### CA-12 — The sourced fatigue timing shift is untested (C)
- **Fix.** Test C-5: the same release offset with gas 1.0 vs 0.15. `ideal` shifts by +40 ± 1 ms (SOURCED https://www.nba2klab.com/videos/2k24-timing-stability) and the width is ×0.65. With tank pinned at the R4 floor (0.30), gas never goes above 0.30, so the shift is +25 ms.

### CA-13 — Online timing fairness is untested; the §8.2 forgery bound is overstated (K, B)
- **Problem.**
  - T16 covers only the local frame rate. Nothing tests that grades survive real latency, and 2K treats online timing accuracy as a design goal (research 2k-shooting §1, §2).
  - §8.2 says a forged `ms` can shift a release by "at most one frame". That is only true inside an honest frame. A modified client chooses the release **seq** too.
- **Fix.**
  - INT-7 (K): two seats through a local proxy adding 150 ms RTT ± 30 ms jitter and 2% reordering. 50 scripted 560 ms holds → `release.d` matches a zero-latency run within ±3 ms on every shot. Own-move visuals still start on the press frame.
  - B adds a drift check: if the claimed press→release time (seq·16.667 + Δms) differs from the server arrival delta by more than 250 ms, grade the shot Way Late and log it.
  - §8.2 wording becomes: "client-timed grading trusts the client; this is accepted for a learning project".

### CA-14 — Test-path ownership gaps and ID collisions (H, J, G, I, K)
- **Problems.**
  - H's tests H-1 to H-4 have no owned directory.
  - J's N3 can only live in I's `tests/v3/visuals/`.
  - CAM B1 and B3 are listed as acceptance for both G and H.
  - "B1–B7" (CAM) and "B1–B10" (VIS) are different suites that share IDs.
  - `docs/V3_DESIGN.md` has no owner.
- **Fix.**
  - H owns `tests/v3/hud/**`. J owns `tests/v3/assets/**`, and N3 moves there.
  - Rename the browser suites to **CB1–CB7** (files owned by G; H's acceptance reads CB1/CB3 results but never edits them) and **VB1–VB10** (I).
  - `docs/V3_DESIGN.md` is owned by K. Other packages send change requests.

### CA-15 — Clip timing parity tolerance is stated three ways (F, E, A)
- **Problem.** R7 and §5.2 say ±0.01 s. WP-F acceptance says ±1/60 s. §8.3 says "> 1 frame".
- **Fix.** ±0.01 s everywhere (the 100 Hz authoring frame). F's `clipset.test.mjs` asserts 0.01.

### CA-16 — The gamepad Back button has two meanings (A, H)
- **Problem.** GP §3.1 maps Back to camera/graphics. §5.8 maps Back/View to timeout and says the camera cycles only with C or from the panel.
- **Fix.** §5.8 wins (it matches 2K's View = timeout, research 2k-ai §12). A changes the default bindings, and H updates the Help table.

### CA-17 — Scope of "Heat"; the review flag is unlisted (D, H)
- **Heat.** §7 puts "Heat" in P2, but AI §12.1 uses heat in v3 for the Trap Call trigger, Smart subs and the "Hot" sub-panel label. Decision: heat bookkeeping and those AI uses ship in v3 (D, Wave 4). Only the shooting `heatMul` stays 1 (P2). H shows the Hot label in the N panel.
- **Review flag.** Add **Review Flag** (2K's one-per-game challenge, research 2k-ai §9) to the P2 list. It replays the deterministic event log.

### CA-18 — No basketball-quality instrumentation beyond box scores (D)
- **Problem.** Box-score bands can pass while the AI still plays arcade basketball.
- **Fix.** Add a **Floor IQ** logger to `tools/aisim.mjs`, using the research 2k-ai §13 events. Bands per team per game at Starter and above:
  - "left assignment > 2.5 s, not helping, man open": ≤ 3;
  - "not back in transition": ≤ 4;
  - correct rotations: ≥ 80% of TAG events;
  - bad looks taken with a teammate ≥ 0.25 PPP better: ≤ 15% of FGA.

### CA-19 — Visual and playtest acceptance compares against the wrong reference (K, I)
- **Problem.** VIS B10 and the Wave 1 exit "review against" `screenshots/3-tipoff.jpg` and `5-halfcourt-high.jpg`. Those are the **v2** screenshots the user rejected. Matching them proves nothing about 2K-likeness. §9.2 is also a one-person pass/fail.
- **Fix.**
  - Screenshot reviews become before/after against v2 plus a written rubric from the research, with every item measured:
    - court 5000–5600 K;
    - lower bowl 2.5–4.5 EV darker than the court (linear), and bowl fans at display luma ≤ 0.10 in the CourtSight top band (VB11);
    - a 2 m body ≥ 11% of frame height;
    - no fans in the bottom 15% of the frame;
    - blurred floor reflections stretched along the view direction.
  - §9.2 becomes a scored rubric: each item 1–5, rated from a 3-minute clip by the user plus any available 2K25/26 player. Pass at the Wave 2 exit = mean ≥ 3.5. Pass at the Wave 5 exit = mean ≥ 4.0. Any item ≤ 2 blocks the exit. K records results in `docs/playtest/<wave>.md` (owned by K).

### CA-20 — Checklist item 3 uses the wrong ideal (K)
- **Problem.** §9.2 item 3 says a set three "released ~560 ms after the press" always goes in. `idealMs` for a three includes the distance shift `clamp((d − 4.6)·4, −10, +20)`, which is about +11 ms at 7.24 m.
- **Fix.** Reword the item to "released in the Pocket (≈ 570 ms for a fresh above-the-break three)". A contested release at the same time must miss at Varsity.

**Count: 20 additions. Most important: CA-1, CA-9, CA-8, CA-2, CA-5, CA-3, CA-6, CA-11.**

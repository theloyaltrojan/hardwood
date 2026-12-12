# What makes NBA 2K look and feel real — animation, movement, rendering

Spec input for the Hardwood Heat rebuild. Subject: the NBA 2K video game only (NBA 2K25 = 2024, NBA 2K26 = 2025; NBA 2K27 shipped Sept 2026 and is noted only where it changes the picture).

**Ground rules**
- We copy how it **plays and feels**: movement, timing, how commitment works, camera behaviour, rendering *techniques*.
- We do **not** copy 2K's look or identity: no UI or meter art, no 2K feature names, no real teams or players. Every 2K feature below gets an original name for our version.
- **SOURCED** = the number or fact is in the linked page. **ESTIMATED** = our own tuning target, from frame-counting experience, genre convention and the physics. 2K publishes almost no hard numbers for movement or rendering, so most of the movement numbers here are ESTIMATED. They are meant to be tuned in playtests.
- Units match `shared/constants.js`: metres, seconds, 60 Hz sim tick.

---

## 0. TL;DR — the ten things that sell "2K realism"

1. **Movement comes from real game footage, not hand-authored loops.** Since 2K24, a footage-to-animation pipeline has fed a huge clip library: 2K25 added about 9,000 animations (SOURCED). In 2K26 a machine-learning motion engine picks and blends those clips for all on-ball, defensive and off-ball movement (SOURCED).
2. **Feet stick to the floor.** 2K26's headline fix was real-time lower-body pose matching that removes foot sliding on starts, plants and cuts (SOURCED). Foot sliding is the main thing that makes us look fake.
3. **Weight and momentum.** Players cannot reverse instantly. Speed builds over a short burst, and hard cuts need a visible plant step. This has been the design goal since 2K21's next-gen rebuild (SOURCED, qualitative).
4. **Ball handling is one continuous motion.** 2K25 replaced scripted clip-to-clip dribble transitions with a single generated stream, so moves chain and can be cancelled midway (SOURCED).
5. **Contact is simulated, not canned.** 2K26 resolves collisions with a physics-driven system rather than mocap "snatches" that warp one player into place (SOURCED). 2K21 removed that snatching for mid-air contact (SOURCED).
6. **Animation commitment is the skill axis.** The inputs are simple, but each move commits you for a few hundred ms. Good players live inside the cancel windows. Shot canceling (2K25) and the deceleration-on-trigger tools (2K26) make that commitment readable (SOURCED).
7. **The court is a glossy, view-dependent mirror.** 2K26 added new floor shaders where wood-grain contrast shifts with camera height (SOURCED). Blurry reflections of players and light rigs are the strongest single visual cue.
8. **Bright court, darker bowl.** The court is lit hard and neutral, and the crowd falls off into shadow. 2K26 redid light intensity and colour correction (SOURCED).
9. **Skin and cloth react to the game.** 2K26 added a new skin shader with sweat, plus muscle definition after dunks, finer jersey stitching and curved name lettering (SOURCED).
10. **60 fps gameplay.** Current consoles advertise 60 fps (SOURCED for Xbox Series X|S). Switch 2 is locked at 30 fps and reviewers singled that out as a weakness (SOURCED).

---

## 1. Motion / animation engine (the core of "feel")

### 1.1 How it works in NBA 2K

**Data source**
- 2K's footage-to-animation pipeline turns broadcast NBA footage into skeletal animation. That means far more clips than a mocap stage can produce, and player-specific styles.
- First used in 2K24. 2K25 was its second year.
- 2K describes the goal as ingesting a much bigger animation library much faster.
- Source: https://developer.microsoft.com/en-us/games/articles/2024/09/closer-look-at-nba-2k25-proplay-system/

**2K25 dribble engine**
- Before 2K25, dribbling used hand-programmed, pre-scripted transitions between mocap clips.
- 2K25 generates the motion from footage and treats ball movement as one continuous motion.
- 2K called it "one of the biggest changes to gameplay in 15 years" (Visual Concepts, via Microsoft).
- 2K's own description of the result: tighter stops and more explosive launches.
- Sources: https://nba.2k.com/2k25/courtside-report/gameplay/ and the Microsoft article above.

**2K26 motion engine**
- Extends the dribble-engine approach to all movement: offense, defense and off-ball.
- Machine learning runs on current-gen platforms only.
- 2K calls it the biggest movement change since 2K21.
- Adds dynamic lower-body pose matching, which adjusts legs and feet in real time so launches, plants and cuts no longer slide.
- Collisions between players are now system-generated, not scripted mocap pairs.
- Overall game speed was raised.
- Source: https://nba.2k.com/2k26/courtside-report/gameplay/
- Coverage: https://comicbook.com/gaming/news/nba-2k26-gameplay-update/ and https://africa.espn.com/gaming/story/_/id/45878530/nba-2k26-gameplay-changes

**2K27 (for context)**
- Over 7,000 new footage-derived animations.
- A "dynamic layup engine" moves the finishing hand mid-air away from contests and cleans up rim and backboard clipping (SOURCED, press release).
- Source: https://newsroom-anz.2k.com/news/nbar-2k27-gameplay-unleashes-complete-on-court-control-in-a-balanced-two-way-era

**What this looks like in play**
- Two players doing "the same" crossover look different: each has their own signature style.
- A move launched at full speed looks different from one launched standing still.
- Feet plant before a direction change.
- Defenders slide with real footwork instead of gliding.

### 1.2 Animation library sizes

| Item | Value | Status |
|---|---|---|
| New footage-derived animations in 2K25 | ~9,000 | SOURCED (MS article, 2K25 Courtside Report) |
| Dribble animations in 2K25 | ~1,500 | SOURCED (same) |
| Signature shot animations in 2K25 | ~1,100 | SOURCED (same) |
| Off-ball animations in 2K25 | 1,300+ | SOURCED (same) |
| New signature movement styles in 2K25 | 150 | SOURCED (same) |
| New animations in 2K27 | 7,000+ | SOURCED (2K27 newsroom) |
| 2K26 new animation count | not published (thousands) | SOURCED (2K26 Courtside Report) |

**What we need for a convincing browser version** (ESTIMATED)

| Clip group | Count | Contents |
|---|---|---|
| Locomotion | 60–90 | idle, walk, jog, run and sprint loops per direction; 8-way starts; stops; 45/90/135/180° plant-turns; defensive slide L/R; backpedal |
| Dribble moves | 25–40 | for each hand: cross, between-legs, behind-back, hesi, in-out, spin, half-spin, stepback, two size-up rhythm sets, protect |
| Shots | 20–30 | jumpers ×3 bases, pull-up, stepback jumper, fadeaway, hook, layups ×6 types, dunks ×4, floater |
| Defense | 15–25 | slides, contest, block, steal reach, box-out, post defense |
| Contact reactions | 15–20 | bump stagger ×4 directions, hold-off, shoulder bump, charge fall, mid-air bump |

That is roughly 150–200 clips. The point is coverage of transitions, not raw count.

### 1.3 Locomotion: acceleration, deceleration, turning, momentum

**2K behaviour (qualitative, SOURCED)**
- Movement has weight and momentum.
- 2K21 next-gen cut down sudden speed bursts.
- Speed and strength gaps show in how players move.
- Source: https://gameinformer.com/2020/10/14/visual-concepts-talks-nba-2k21-movement-and-contact-for-new-gen
- Reviewers called 2K25's weight and momentum its strength. PSU flagged that natural acceleration still felt off: https://psu.com/reviews/nba-2k25-ps5-review

**Gap in our code today**
- `MOVE.ACCEL = 32 m/s²` is applied to the velocity vector in every direction.
- A sprinter goes 0 → 7.1 m/s in about 0.22 s.
- The same rule reverses 7.1 → −7.1 m/s in about 0.44 s, with no plant and no turn limit.
- This "ice-skater / hovercraft" feel is the first thing that separates us from 2K.

**Proposed model** (all ESTIMATED; tune in playtests)

| Parameter | Value | Notes |
|---|---|---|
| Jog top speed (`SPEED`) | 4.4–4.8 m/s | keep 4.6 |
| Sprint top speed (`SPRINT`) | 6.6–7.4 m/s, scaled by rating | keep 7.1 × `speedMul` |
| With-ball speed multiplier | 0.90–0.95 | keep 0.93 |
| Launch acceleration, first 0.25 s from < 1 m/s | 11–13 m/s² | explosive first step |
| Sustained acceleration toward sprint | 4–6 m/s² | 0 → 7 m/s in ~1.0–1.2 s total |
| Braking deceleration (stick released) | 9–11 m/s² | coast to stop from sprint in ~0.7 s |
| Hard-stop deceleration (stick reversed or stop button) | 16–20 m/s² | stop from sprint in ~0.4 s, with a stop clip |
| Max yaw rate, standing (< 0.5 m/s) | 600–720 °/s | pivot 180° in ~0.25–0.3 s |
| Max yaw rate, jog (~4.5 m/s) | 300–360 °/s | |
| Max yaw rate, sprint (~7 m/s) | 140–180 °/s | turning radius at sprint ≈ 2.2–2.8 m (r = v/ω) |
| Plant-cut trigger | desired heading > 100–120° from velocity while speed > 55% of max | |
| Plant-cut sequence | decelerate to 25–35% of speed over 0.18–0.25 s, foot-plant clip, re-launch with launch accel | |
| Defensive slide speed | 3.4–4.0 m/s lateral, 2.6–3.2 m/s backpedal | |
| Slide acceleration | 14–18 m/s² | defenders must feel quicker laterally than a jogger |
| Slide → turn-and-run trigger | desired heading > 70° behind the hip line, at > 3 m/s for > 0.15 s | 0.2–0.3 s "open the hips" transition |
| Post-move speed boost (elite handler) | +6–12% top speed for 0.3–0.5 s after a well-timed move | |
| Bump slowdown | −30 to −60% speed for 0.2–0.4 s; scaled by strength/weight gap and closing speed | |

**Implementation notes**
- Split velocity into **speed** (scalar) and **heading** (angle).
- Turn the heading toward the stick at the speed-dependent max yaw rate.
- Integrate speed with the separate launch, sustain, brake and hard-stop accelerations.
- This "rate-limited heading + scalar speed" model is the cheapest way to get momentum. It stays deterministic, so server/client prediction in `shared/movement.js` still works.
- Plant-cuts become a short `plant` lock state (0.2–0.3 s) where stick input only picks the exit heading.
- The animation layer then plays the matching plant clip.
- Big men get lower yaw and acceleration: scale both by about `0.8 + 0.4 * agilityRating/99` (ESTIMATED).

### 1.4 Foot planting / anti-skate

**2K26 (SOURCED)**
- Real-time lower-body pose matching adjusts legs and feet to remove foot sliding on launches, plants and cuts.
- Source: https://nba.2k.com/2k26/courtside-report/gameplay/

**Our version: "Truestep"**
1. **Stride sync.**
   - Each locomotion clip stores its authored root speed (m/s).
   - Playback rate = `actualSpeed / clipSpeed`, clamped to 0.8–1.25 (ESTIMATED).
   - Outside that range, cross-fade to the next gait clip (walk, jog, run, sprint) instead of stretching.
   - A 2D blend space of speed × turn-rate keyed to sync markers (left-foot-down, right-foot-down) keeps feet in phase across the blend.
2. **Foot lock IK.**
   - Bake per-frame foot contact curves in Blender (`player_anims.py`).
   - Rule (ESTIMATED): contact when foot height < 4–5 cm and foot speed < 0.15–0.2 m/s.
   - While in contact, pin the foot's world position and solve two-bone IK (thigh, shin) at runtime.
   - Release with a 0.08–0.12 s blend.
   - Cap pin drift at 12–15 cm before forcing release, so pinned feet never stretch the legs.
   - three.js has `CCDIKSolver` in its examples. A hand-written analytic two-bone solve is cheaper and more stable: about 20 lines per leg, run for 10 players.
3. **Pelvis drop.**
   - Lower the hips by the IK shortfall (≤ 6 cm) so the leg never fully straightens.
4. **Root motion for transitions.**
   - Starts, stops and plant-cuts use the clip's root motion for 0.2–0.4 s. The sim still owns position.
   - Blend sim position toward the root-motion path rather than snapping. If the gap is > 0.25 m, let the sim win and rely on foot IK to hide it.

### 1.5 Transition and blend method

**2K (qualitative)**
- Since 2K25, 2K generates continuous motion in place of authored transition graphs. 2K26 adds ML-driven selection.
- Neither source names the technique. Implementation details are not published (SOURCED: the MS article says so by omission).

**Our version: "Flowstate motion"**
This is a motion-matching-lite system. Full ML or learned motion matching is too heavy for a browser with 10 skinned players.
- **Layered state machine** for discrete actions: dribble move, shot, contest, reaction.
- **Pose-and-trajectory matcher** for locomotion only:
  - Feature vector: root velocity now; future positions at +0.2, +0.4 and +0.6 s; future facing at the same times; left/right foot positions and velocities.
  - That is about 27 floats.
  - Search over about 60–90 locomotion clips sampled every 3 frames, so roughly 3–6k poses. That fits easily in a Float32Array.
  - Search cost: about 0.2–0.4 ms per player in JS.
  - Re-search every 6 frames (0.1 s), or immediately when the stick changes by more than 45° (ESTIMATED).
  - The approach follows the published motion-matching method: https://www.gdcvault.com/play/1023280/Motion-Matching-and-The-Road
- **Inertialization** instead of cross-fades:
  - When switching clips, record the pose offset and velocity, then decay the offset to zero over 0.1–0.2 s with a critically damped spring.
  - The new clip takes over immediately, which is what makes transitions feel snappy instead of mushy.
  - Reference: https://www.theorangeduck.com/page/spring-roll-call
- **Upper/lower body split**:
  - The ball arm and torso run the dribble layer.
  - The legs run locomotion, masked at the spine.
  - Mirrors 2K treating ball movement as its own continuous stream (SOURCED, 2K25).

### 1.6 Input → animation latency and commitment

**2K facts**
- 2K25 shot canceling: you can break out of any advanced shot at any time and go into another move or a shot fake. Example: stepback started → cancel → drive (SOURCED). https://nba.2k.com/2k25/courtside-report/gameplay/
- 2K26 trigger-held deceleration:
  - Hold the left trigger mid-euro to slow the gather into a drag-step.
  - Tap it to "Quick Protect" (decelerate into the defender).
  - Hold it on a catch for a no-dip catch-and-shoot.
  - SOURCED. https://nba.2k.com/2k26/courtside-report/gameplay/
- Size-ups are rhythm-driven: repeated stick flicks in rhythm chain the size-up set (SOURCED). https://nba.2k.com/2k26/game-guide/gameplay/
- Community guides describe chaining momentum crosses into behind-the-backs and speed-boosting out of a snatchback (SOURCED, community). https://www.nba2klab.com/videos/community-day-dribbling
- Community claim: older 2K games had a hidden start-up lag on shots that varied by shot type (longest off the dribble), and 2K26 evened it out. Not official.
  - Source: https://www.magicgameworld.com/nba-2k26-how-the-new-shooting-system-changes-everything/
- Reviewers report moves that sometimes fire late or swap to a worse animation. That is the downside of commitment (SOURCED, anecdotal).
- Hardware/system latency, PC, 2K27: with DLSS 5 + frame generation, measured PC latency was ~79 ms, about 50 ms more than without it. That puts the base pipeline near ~30 ms at high frame rates (SOURCED via search summary of https://www.91mobiles.com/gaming/nba-2k27-with-dlss-5-performance-review/ — page was 403 to our fetcher; treat as approximate).

**Our version: "Commit & Bail"**

Hard rule: **the first visible frame of a response must appear within 1 render frame (≤ 17 ms)** of the input, predicted client-side. The *committed* part can be long. What must never lag is the *anticipation*: weight shift, head turn, ball dip (ESTIMATED design rule).

| Action | Total duration | Uncancellable core | Cancel/chain window | Notes |
|---|---|---|---|---|
| Crossover / between-legs | 0.35–0.45 s | first 0.15 s | last 0.15 s → any dribble move or shot | ESTIMATED |
| Behind-back | 0.45–0.55 s | first 0.2 s | last 0.15 s | ESTIMATED |
| Hesitation | 0.3–0.6 s, held by stick | none | release = explode with speed boost | ESTIMATED |
| Spin | 0.55–0.7 s | first 0.3 s | last 0.15 s; vulnerable to strip during core | ESTIMATED |
| Stepback | 0.45–0.6 s | first 0.25 s (the hop) | landing → jumper / cancel into drive | ESTIMATED |
| Size-up rhythm chain | 0.25–0.35 s per beat | per beat | next flick accepted 0.12–0.25 s before the beat ends | ESTIMATED |
| Jumper (bailout) | until ~70% of the way to the set point | — | bailing before the set point = shot fake or dribble | ESTIMATED; mirrors 2K25 shot cancel |
| Euro gather | 0.45–0.6 s | — | holding the decel trigger stretches the 2nd step ×1.3–1.5 | ESTIMATED |
| Plant-cut (no ball) | 0.2–0.3 s | all of it | — | ESTIMATED |

- **Input buffer**: keep the last move input for 150–200 ms and fire it at the next cancel window (ESTIMATED). This makes chains feel intentional rather than mashy.
- **Networking**: our server is authoritative at 60 Hz with 20 Hz snapshots. Predict the move start locally from the same deterministic `shared/` code. Reconcile position only, and never restart an animation on reconcile.

### 1.7 Gathers, layups, dunks

**2K26 (SOURCED)**
- Layup timing is always on.
- Custom layup packages mix six finish families: normal/reverse, floaters, quick scoops, euro, hop, spin.
- Euro deceleration on the trigger.
- Source: https://nba.2k.com/2k26/courtside-report/gameplay/
- 2K27 adds mid-air hand switching against contests and rim-clipping fixes (SOURCED, 2K27 newsroom).

**Gather numbers** (ESTIMATED; NBA 2-step rule geometry)

| Gather | Steps / geometry | Duration |
|---|---|---|
| Two-step gather | step lengths 1.0–1.4 m at drive speed | ~0.5 s; take-off 1.2–2.2 m from the rim for a layup, 0.9–1.5 m for a dunk |
| Euro | 1st step 0.8–1.0 m lateral offset, 2nd step back across | 0.5–0.6 s |
| Hop step | both feet land together, 0.9–1.2 m forward | 0.45 s |
| Floater | take-off 2.5–4.5 m from the rim | release at ~85% of jump apex |

**Our version: "Finish Families"**
- Six finish families, each with 2–3 clips.
- Pick by: distance to rim at gather, approach angle, defender position (left/right/behind), and hand.
- Correct take-off point mismatches by warping the gather steps by up to ±20% stride length (motion warping) rather than sliding.
- Warp the hand to the rim or ball target with a one-bone aim plus arm IK during the last 0.15 s.

### 1.8 Contact and collisions

**2K (SOURCED)**
- 2K21 next-gen's contact system removed snatching and resolved mid-air collisions in real time.
- Ground contact got better charge handling.
- PS5 haptics were scaled by player strength and impact severity.
- Source: https://gameinformer.com/2020/10/14/visual-concepts-talks-nba-2k21-movement-and-contact-for-new-gen
- 2K26: collisions are system-driven, not scripted mocap. Interior defenders get easier mid-air body bumps at the rim. Quick Protect can decelerate into a defender to trap them.
- Source: https://nba.2k.com/2k26/courtside-report/gameplay/

**Our version: "Bodywork"** (all numbers ESTIMATED)
- Players are capsules with radius 0.33–0.40 m (we use 0.36), scaled by build.
- Contact impulse is resolved with mass from weight (90–120 kg) times a strength factor.
- Reaction tiers by closing speed `v` along the contact normal:

| Closing speed | Reaction |
|---|---|
| < 1.2 m/s | additive upper-body flinch (0.15 s), no speed loss |
| 1.2–2.5 m/s | "bump": −30% speed, 0.2 s, shoulder-bump clip on both players (loser picks a stagger direction) |
| > 2.5 m/s | "stagger": −60% speed, 0.35–0.45 s, stagger clip; charge/block foul check if the defender was set (velocity < 0.5 m/s for > 0.25 s, outside the restricted arc) |

- Mid-air contact: apply a 1–3° pelvis tilt and an arm-swing additive.
- Reduce shot quality by the contest model. Do not snap either player.
- **Never teleport-align players for a paired animation.**
  - If a paired move (strip, post bump) needs alignment, start it only when the players are within 0.15 m and 20° of the authored offset.
  - Otherwise fall back to the procedural bump.
  - This is the "no snatching" rule.

### 1.9 Defense movement

**2K25 (SOURCED)**
- Right-stick cutoff system: lateral slides to wall off the driver. A correct read can stop the offense or cause a fumble.
- Source: https://nba.2k.com/2k25/courtside-report/gameplay/
- The contest model uses dynamic weighting: impact at shot start vs at release, plus ratings and height difference.

**2K26 (SOURCED)**
- Help defense collapses as the ball nears the rim, then recovers to shooters.
- Defenders choose over, under or through screens.
- Screen-setters can turn 45° or 180° with a stick tap.
- Source: https://nba.2k.com/2k26/courtside-report/gameplay/

**Our version: "Wall-Off"**
- The right stick, while defending on ball, triggers a 0.25 s lateral burst at slide speed × 1.25 (ESTIMATED).
- Cooldown 0.4 s (ESTIMATED).
- If the burst lands inside the driver's path, closer than 0.6 m, within ±25° of their heading: the driver takes a bump stagger (above), and a fumble roll of 8–15% scales with the handling-vs-defense rating gap (ESTIMATED).
- Contest score = 0.4 × (contest at shot start) + 0.6 × (contest at release), each from distance, angle and height gap (ESTIMATED weights; structure SOURCED from 2K25).

### 1.10 Rebound timing

**2K26 (SOURCED)**
- The best jump is just before the ball's last bounce off the rim.
- Higher rebound ratings widen the window.
- Source: https://nba.2k.com/2k26/courtside-report/gameplay/

**Our version: "Board Timing"**
- The sim knows each rim bounce in advance (ball physics are deterministic), so predict the final bounce time `tb`.
- Perfect jump press = `tb − (time to reach hand height)`.
- Window: ±60 ms at 25 rating up to ±140 ms at 99 (ESTIMATED).
- Shown with our own under-feet ring cue, not a copy of 2K's meter.

### 1.11 Game speed

- 2K26 raised overall game speed to reward faster decisions (SOURCED, Courtside Report).
- After a launch patch, players said the game felt slower. 2K's gameplay lead answered that game speed had not changed (SOURCED via search snippet of https://tech.yahoo.com/gaming/articles/developers-respond-complaints-shooting-game-220219340.html, 403 to fetcher). Speed *perception* is driven by animation tempo as much as by m/s.
- **Our version: "Pace" slider**, 0.85–1.15, default 1.0 (ESTIMATED).
  - Scales locomotion speeds and animation playback together.
  - Never scale one without the other, or feet skate.

---

## 2. Player scale and proportions on screen

**2K**
- Players are modelled at real heights with real-length limbs.
- The player builder separates height, weight and wingspan, so long-armed and stocky builds read differently on screen.
- 2K26 adds muscle definition that shows after dunks (SOURCED: https://blog.playstation.com/2025/08/06/nba-2k26-captures-authentic-nba-presentation-with-new-improvements/).

**Target proportions** (ESTIMATED; athletic adult anthropometry)

| Item | Value |
|---|---|
| Heights | guards 1.85–1.98 m, wings 1.98–2.06 m, bigs 2.06–2.18 m |
| Wingspan | height × 1.03–1.10 (default 1.06) |
| Head height | ~1/7.8 of body height (≈ 0.25–0.27 m); heads bigger than 1/7 read as "cartoon" |
| Shoulder width (biacromial) | 0.44–0.50 m |
| Hip width | 0.34–0.38 m |
| Leg length (floor to hip joint) | ~0.50–0.52 × height |
| Hand length | ~0.11 × height; NBA hands look big next to a 0.24 m ball and that sells scale |
| Ball diameter | 0.239 m (size 7); we use r = 0.12 ✓ |
| Rim height | 3.05 m ✓ |
| Court | 28.65 × 15.24 m; ours is 28 × 15, close enough but consider matching exactly |

**On-screen scale in 2K's default side camera** (ESTIMATED from gameplay frames at 16:9)
- A 2.0 m player near mid-court is about 11–15% of screen height.
- The whole half-court width fits on screen at the default zoom.
- Community 2K25 setup: "2K" camera with zoom 10, height 10, key zoom off for the widest useful view (SOURCED: https://deltiasgaming.com/?p=68029).
- In 2K26 most competitive players still use the "2K" camera (SOURCED: https://www.nba2klab.com/nba2k-best-settings).

**Our version: "Sideline Cam" defaults** (ESTIMATED)
- Camera height 9–11 m, horizontal distance 19–23 m from the near sideline line of action.
- Vertical FOV 30–36° at 16:9.
- Look-at point = 0.55 × ball + 0.45 × the attacking team's centroid, at y ≈ 1.2 m.
- Horizontal follow uses critically damped springs: position ω ≈ 3, look ω ≈ 4–5.
- Lead the ball 1.5–2.5 m toward the attacking basket.
- Our `cameras.js` already uses FOV 32–44 and rates 3/4. Keep those, and make sure the player is ≥ 11% of screen height. If they're smaller, it looks like a top-down minigame.

**Proportion fixes for our rig** (Blender `player_rig.py`)
- Check head ratio and hand size first.
- Then add muscle and shape: a normal map with deltoid, trap and calf definition. A dunk-triggered "pump" can be a 0.1–0.2 normal-intensity boost for 20 s (ESTIMATED; mirrors 2K26's post-dunk definition).

---

## 3. Court rendering — glossy hardwood and painted areas

**2K (SOURCED)**
- 2K26 introduced new floor shaders for more sheen, with wood-grain colour contrast.
- Grain contrast changes with camera height (higher camera vs lower camera).
- Sources: https://newsroom-uk.2k.com/news/latest-presentation-enhancements-bring-lifelike-atmosphere-and-authenticity-to-nbar-2k26 and the PS Blog link above.
- On PC, 2K26 offers a "Reflections" quality setting and optional ray-traced reflections. Guides call RT reflections "situational" because of the cost (SOURCED, community guides via search, e.g. https://deltiasgaming.com/?p=342205).
- Consoles do not publish their method. The look is consistent with screen-space or planar reflections plus environment probes.

**What makes it read as "real" floor** (observations; ESTIMATED values)
- **Strong Fresnel.** Near-mirror at grazing angles toward the far side of the court, mostly diffuse wood straight down.
- **Reflections are blurred and stretched vertically.**
  - Light rigs and players smear into streaks along the view direction.
  - That's micro-roughness at grazing angles; it behaves like anisotropy.
  - A sharp mirror looks like ice, so blur it.
- **Players' reflections**: a dim inverted copy under every player, strongest under their feet. Contact plus reflection grounds the player more than shadows do.
- **Two layers**: matte, warm, grainy wood under a thin clear lacquer. Painted areas are a flatter colour under the same lacquer, with a slightly different gloss.
- **Board-level variation**: maple strips of 5–6 cm width, 2–3 m random lengths, ±4–8% brightness variance per board. Grain contrast stays low from a high camera and rises at low angles (SOURCED behaviour from the PS Blog).
- **Wear**: slightly duller "traffic" patches in the key and around the 3-point arc, plus faint scuff marks. Roughness rises by +0.05–0.08 in those areas.

**Our version: "Courtgloss" floor material** (we already have PBR, PMREM, planar reflection, GTAO, bloom)
- `MeshPhysicalMaterial`:
  - Base wood: `roughness 0.45–0.55`, `color` from a board-mosaic texture (baked in Blender `arena.py`, 4k or 2× 2k atlases).
  - `clearcoat 1.0`, `clearcoatRoughness 0.06–0.12`.
  - Painted areas (key, center circle, logos) via a mask: base `roughness 0.35–0.45`, same clearcoat.
  - `envMapIntensity` 0.6–0.9 against the arena PMREM.
- Planar reflection (have it):
  - Render at 0.5× (we do), mix through clearcoat Fresnel.
  - Blur kernel radius ∝ `clearcoatRoughness × distance-from-reflector` (contact-hardening). That keeps feet sharp and heads soft.
  - Anisotropic "stretch": sample the blur 2–3× longer along screen-space vertical than horizontal.
  - Mix strength 0.35–0.5 at grazing, 0.08–0.15 looking down (ESTIMATED).
- Grain-contrast trick:
  - In `onBeforeCompile`, multiply grain detail by `mix(0.6, 1.25, 1.0 - abs(dot(V, N)))`.
  - Grain pops at low camera angles and flattens from above, mirroring 2K26's camera-dependent contrast.
  - Costs one line of shader.
- Reflection culling: render only players, ball, hoops, light rigs and the first 3 crowd rows into the mirror. Skip the upper bowl, which is replaced by a dark gradient. This roughly halves the reflection pass cost.
- Light-rig "hot spots": put emissive bars at rig positions so bloom plus reflection yields the bright smeared streaks on the floor. These are the cheapest strong realism cue.

---

## 4. Arena lighting style

**2K (SOURCED)**
- 2K26 redesigned arena lighting for higher intensity and better colour correction, so players stand out.
- Arena-specific spotlight shapes, team-colour court lighting for intros, and post-pyro haze that fades by tip-off.
- Sources: https://nba.2k.com/2k26/courtside-report/presentation/ and the newsroom link above.
- A reviewer noted lighting that changes by venue: https://blog.bestbuy.ca/video-games/nba-2k26-review

**The look** (ESTIMATED)
- Court near-white neutral, ~5000–5600 K.
- Crowd bowl 1.5–2.5 EV darker than the court; upper bowl 3–4 EV darker.
- Many overhead sources make soft, multiple, faint shadows instead of one hard sun shadow. The dominant cue is a dark contact/AO pool under each player.
- Specular highlights on skin, ball and floor come from a ring of rig lights.

**Our version: "Gamelight" rig**
- **Sun-style key**: keep the one shadowed `DirectionalLight` almost straight down (elevation 75–85°).
  - Soft PCF (`PCFSoftShadowMap`), 2048 map, frustum tight to court ±16 × ±9 m.
  - Shadow opacity ~0.5, so it reads as one of many sources.
- **Multi-shadow fake**: per player, add 2–4 very faint (opacity 0.08–0.12) blob or projected shadows offset toward 4 rig directions. These are cheap textured quads on the floor.
- **Contact shadow**: GTAO (have it), plus a soft dark ellipse under each foot that fades with foot height (0 → 0.3 m).
- **Environment**: build the PMREM from a custom arena scene: dark bowl, bright rig ring at 17–20 m, scoreboard emissive. Never use a sky HDRI. We already do `buildArenaEnv`; just make rigs brighter (emissive 20–40 in linear HDR) so skin and floor speculars show rig shapes.
- **Spot rigs**: 6–8 spots exist. Make sure they light only court and players. Use a light layer or fall off before row 3, so the crowd stays darker.
- **Team intro light show**: animate spot colours and intensity, and add a haze sprite volume that fades out over 20–40 s (mirrors 2K26 post-pyro haze; our own content).

---

## 5. Crowd

**2K (SOURCED)**
- 2K26 doubled crowd variety: twice as many unique character models across body types, heads, sizes and ages.
- Props (towels, foam fingers, rubber chickens) at key moments.
- LED wristband light shows at intros and big plays in some arenas.
- Fans in current and historic jerseys.
- Fans heckle the user's created player.
- Sources: 2K newsroom, PS Blog (above), https://nba.2k.com/2k26/courtside-report/presentation/
- Secondary coverage says crowd animation instances also doubled to cut visible sync and repetition. Not confirmed by 2K.
- Source: https://www.operationsports.com/the-little-things-you-might-have-missed-in-nba-2k26 (403 to fetcher; seen via search summary)
- Operation Sports also notes a crowd section copying a cheerleader's dance (search summary).
- 2K26 PC exposes crowd detail and NPC density settings separately (SOURCED, community guides).

**Why ours looks like "peg people"**
- 3 variants.
- No silhouette breakup: no shoulders, necks, hair or clothing folds.
- Uniform per-instance flat colours.
- Synchronized vertex-shader sway.
- Lit as brightly as the court.

**Our version: "Living Bowl"** — three tiers (counts and costs ESTIMATED)

| Tier | Where | Tech | Count | Cost target |
|---|---|---|---|---|
| A — courtside + first 3 rows | ≤ 12 m from the court edge | low-poly skinned humans (600–1,200 tris) animated with **vertex animation textures (VAT)** baked in Blender; instanced | 150–300 | ≤ 1.5 ms GPU |
| B — lower bowl | 12–35 m | same VAT meshes at an LOD of 200–350 tris, or **multi-angle impostor cards** (8 yaw angles × 3 pitch × 6 animation frames, baked from tier-A meshes) | 1,500–4,000 | ≤ 1.5 ms |
| C — upper bowl | > 35 m | dark seat geometry + scrolling noise "crowd sheet" texture with per-pixel flicker + emissive phone or wristband dots | n/a | ≤ 0.3 ms |

- **Variety**: 12–16 body meshes (male/female, slim/average/heavy, child, elderly) × 6–8 hair and hat options × colour palettes.
  - Shirts weighted 50–60% home colours, 15–20% away, the rest neutral.
  - Per-instance random: 0.92–1.08 height scale, 0.95–1.1 width scale, skin tone, shirt/pants colour, accessory on/off.
  - That gives ~2,000 visually distinct combinations from about 30 assets.
- **Animation**: 6–10 VAT loops, each 1–3 s at 15–20 fps: sit idle, sit clap, lean forward, stand clap, stand arms-up, stand jump, point, phone-up, towel-wave, sit-down.
  - Per instance: random phase offset 0–1 loop, random playback rate 0.9–1.1. This kills the sync.
- **Reaction state machine** driven by game events (ESTIMATED):
  - Home make / dunk / block: fans whose allegiance matches stand with probability 0.6–0.9.
  - Reaction delay per fan 0.15–0.6 s (random, plus a slower ripple of +0.05 s per 5 m from the action).
  - Hold standing for 1.5–3 s, then sit over 0.5–1 s.
  - Away fans: "slump" clip or stay seated.
  - Clutch moments (last 2 min, margin ≤ 5): 30–50% of the home section stay standing.
  - Free throws by the away team: home-side waving towel/arms loop.
- **Lighting**:
  - Crowd material is a darker, matte PBR (roughness 0.8–0.9).
  - Apply a per-instance brightness falloff of 1.5–2.5 EV vs the court, plus a little rim light from rigs for silhouette.
  - Hide the low detail in the dark rather than lighting it flat.
- **Props**: towels and foam fingers as small extra instanced meshes parented in VAT space, enabled in playoff/clutch states. LED dots in tier C at intros ("Light Show" mode; original).
- **Pipeline**: we already bake from Blender (`build_models.py`). Add a VAT baker: write positions (and normals, or recompute) per frame into an RGBA16F texture (EXR/KTX2), and sample in the vertex shader by `gl_InstanceID`-driven frame. Shader size is about the same as the current sway shader.

---

## 6. Skin, sweat, hair, jersey cloth

**2K (SOURCED)**
- 2K26's new skin shader shows each player's skin detail.
- Sweat runs down faces; dehydration shows as cracked lips.
- Sharper muscle definition after dunks.
- Under the new lighting, players reflect the arena lights.
- Jerseys: embroidered names curve properly, with ultra-fine stitching.
- Sources: PS Blog, ESPN https://www.espn.co.uk/gaming/story/_/id/45925459/nba-2k26-graphics-myplayer, 2K newsroom.
- Swaying jerseys, swaying hair and sweat beads were already established in 2K25 (review). https://bleacherreport.com/articles/10134521-nba-2k25-review-gameplay-impressions-videos-and-top-features

**Our version: "Game-Night Skin" + "Glisten" sweat + "Mesh Kit" cloth** (all values ESTIMATED)
- **Skin**: `MeshPhysicalMaterial`.
  - Base `roughness 0.5`, `specularIntensity 0.5`, `sheen 0.15` with a warm `sheenColor` for a soft rim.
  - Cheap subsurface: wrap lighting `NdotL' = saturate((NdotL + w)/(1 + w))` with `w = 0.3–0.4`, plus a red-shifted wrap term. Done via `onBeforeCompile`, about 5 lines.
  - Normal-map detail at 0.3–0.5 strength from a tiled pore texture.
- **Sweat ("Glisten")**:
  - A per-player uniform `sweat` ramps from 0 at tip-off to 1 after ~8–10 game minutes on court; it decays on the bench.
  - A painted sweat mask (forehead, temples, neck, chest, shoulders, forearms) drives `roughness → mix(0.5, 0.25, sweat*mask)` and `clearcoat → 0.35*sweat*mask`.
  - Optional animated "bead" normal map scrolling downward at 0.02 UV/s on the face.
  - Rig-light reflections on sweaty skin are what 2K26 shows off; our arena PMREM provides them for free.
- **Jersey**:
  - Separate mesh from the body, slightly loose.
  - Fabric `sheen 0.4–0.6`, `sheenRoughness 0.4`, base `roughness 0.75`.
  - A mesh-hole alpha or normal texture tiled at about 3 mm.
  - Numbers and names as a separate decal UV layer with a slight normal bump, so the lettering follows body curvature.
- **Cloth motion (cheap)**:
  - Vertex-shader secondary motion for jersey hem and shorts.
  - Displacement = spring(torso acceleration), with frequency 6–9 Hz and damping ratio 0.3–0.4.
  - Weighted by a painted vertex mask: hem 1.0, chest 0.1.
  - Shorts flutter amplitude 2–4 cm at sprint.
  - CPU cost: one spring per player (two vec3s), passed as a uniform.
- **Hair/headbands/arm sleeves**: rigid or one spring bone.

---

## 7. Post-processing look

**2K (observed and SOURCED pieces)**
- 2K26 emphasizes stronger light intensity and colour correction (SOURCED).
- PC exposes ambient occlusion (SSAO/HBAO), motion blur and reflections quality. Guides split on motion blur; competitive players turn it off (SOURCED, community guides via search).
- Instant replays use a 360° orbit "matrix"-style camera (SOURCED, PS Blog).
- TechRadar found base PS5 / Switch 2 quite blurry and PS5 Pro excellent, so image clarity is part of the perceived quality (SOURCED): https://www.techradar.com/gaming/nba-2k26-review

**Our version: "Broadcast-free grade"** (ESTIMATED; stays original, no 2K overlays)

| Stage | Setting |
|---|---|
| Tone mapping | ACES (current) or AgX/Neutral (three r160+). Neutral keeps team colours truer; test both. Exposure 0.9–1.0. |
| Bloom | threshold ≥ 1.0 (linear, only HDR lights and specular hot spots), strength 0.25–0.4, radius 0.4–0.6. Floor reflections of rigs plus bloom = the "arena glow". |
| GTAO | radius 0.4–0.6 m, intensity 1.0–1.3; main contact cue. Run at half resolution with bilateral upsample. |
| Colour grade | slight S-curve (+5–8% contrast), +5% saturation on the court; warm floor/neutral highlights via a 3D LUT (32³) |
| Vignette | 0.15–0.25 strength; draws the eye to the court |
| Sharpen | CAS/unsharp 0.2–0.35 after SMAA; prevents the "blurry console" read |
| Motion blur | off in gameplay; camera-only blur (shutter 0.3–0.5) in replays |
| DOF | replays and cutscenes only (bokeh, focus on ball handler) |
| Film grain | ≤ 0.02 or off |
| Chromatic aberration | off |

### Our version of the replay cam: "Orbit Replay"
- 360° orbit around a frozen or slow-motion highlight.
- Radius 4–6 m, height 1.2–2.0 m.
- 0.3× time scale, 4–6 s duration.

---

## 8. Frame rate and performance budget

**2K (SOURCED)**
- Xbox Series X|S listing: 4K, HDR, 60 fps: https://www.xbox.com/en-US/games/nba-2k25
- Starting with 2K25, PC got current-gen parity (same graphics and features as PS5/Series): https://www.techspot.com/news/103795-nba-2k25-gives-series-huge-technical-upgrade-pc.html (403 to fetcher; seen via search).
- Switch 2 version of 2K26 is locked at 30 fps docked and handheld, and reviewers marked it down: https://www.nintendolife.com/reviews/nintendo-switch-2/nba-2k26 and TechRadar above.

**Our target: "60 or bust"** (ESTIMATED)
- 60 fps render on a mid-range laptop iGPU at 1080p, with dynamic pixel ratio between 0.75 and 1.5.
  - We already cap at 1.5.
  - Add a frame-time governor: drop pixel ratio 0.1 when the 2 s average is > 17.5 ms, raise it when < 14 ms.
- Frame budget at 16.6 ms:

| Item | Budget |
|---|---|
| Sim | 0.5 ms |
| Animation (10 skinned players, motion matching + IK) | 1.5–2 ms CPU |
| Main pass | 5 ms |
| Planar reflection at 0.5× | 2 ms |
| GTAO at half resolution | 1.5 ms |
| Bloom + SMAA + grade | 1.5 ms |
| Crowd | 2 ms |
| Headroom | 2 ms |

- Update rates: player animation at full rate. Crowd VAT frame stepping at 15–20 Hz, but the vertex shader interpolates every frame. Planar reflection can drop to every other frame on the lowest preset.

---

## 9. Name map (2K term → our original name)

| 2K term (identity, do not use) | What it is | Our name |
|---|---|---|
| footage-derived ML motion engine | footage-derived motion selection | **Flowstate Motion** |
| 2K25 dribble engine | continuous ball-handling stream | **Handle Stream** |
| lower-body pose matching | anti-skate foot IK | **Truestep** |
| system-driven collisions | procedural contact | **Bodywork** |
| Size-Ups / Dribble Breakdowns | rhythmic setup dribbles | **Rock Steps** |
| Signature Go-To Shots | dribble-into-shot combo | **Pocket Moves** |
| Shot Canceling | abort a shot into another move | **Bailout** |
| Quick Protect | brief ball shield / decel into defender | **Shield Tap** |
| Slow-motion euro (trigger decel) | stretched gather | **Drag Gather** |
| Cutoff slides | right-stick lateral wall-off | **Wall-Off** |
| Contest system (start vs release) | two-sample contest score | **Contest Delta** |
| Rebound timing | jump-before-final-bounce window | **Board Timing** |
| Custom Layups | finish package | **Finish Families** |
| Game Speed slider | global tempo | **Pace** |
| Presentation skin/sweat shader | dynamic sweat | **Glisten** |
| Floor shaders | glossy view-dependent floor | **Courtgloss** |
| Crowd variety and props | tiered living crowd | **Living Bowl** |
| Matrix-cam replay | orbit replay | **Orbit Replay** |
| "2K" default camera | side gameplay cam | **Sideline Cam** |

---

## 10. Build order (highest feel/realism per hour first)

1. **Movement model** (§1.3): scalar speed + rate-limited heading + plant-cuts + separate launch/brake decel, in `shared/movement.js`. Pure math, deterministic, biggest feel win.
2. **Truestep foot lock + stride sync** (§1.4). Removes the cheapest-looking artefact.
3. **Inertialization blending + upper/lower split** (§1.5). Snappy but smooth.
4. **Commit & Bail timing table + input buffer** (§1.6).
5. **Courtgloss**: clearcoat, contact-hardening anisotropic reflection blur, grain-contrast trick, rig emissive streaks (§3).
6. **Gamelight**: darker bowl, multi-shadow blobs, contact shadows (§4).
7. **Living Bowl** tiers with VAT + reaction state machine (§5). Replaces peg people.
8. **Skin/Glisten/Mesh Kit cloth springs** (§6).
9. **Grade + sharpen + frame-time governor** (§7–8).
10. **Bodywork** contact tiers and **Wall-Off** (§1.8–1.9). Gameplay-heavy, needs the movement model first.

---

## 11. Known gaps / not published by 2K

- No official millisecond values for any movement, cancel window or input latency in 2K25/2K26. All timing tables above are ESTIMATED and must be tuned by feel.
- 2K does not publish its blending method, its ML architecture, or how it renders reflections on console.
- No official console resolution/fps breakdown for 2K26 PS5 was found. The 60 fps gameplay target is from store listings and reviews.
- Several community pages (Operation Sports, Deltias, TechSpot, Yahoo) blocked direct fetch. Facts from them were taken from search-result summaries and are flagged.

## Sources
- https://nba.2k.com/2k26/courtside-report/gameplay/
- https://nba.2k.com/2k26/courtside-report/presentation/
- https://nba.2k.com/2k26/game-guide/gameplay/
- https://nba.2k.com/2k25/courtside-report/gameplay/
- https://developer.microsoft.com/en-us/games/articles/2024/09/closer-look-at-nba-2k25-proplay-system/
- https://newsroom-uk.2k.com/news/latest-presentation-enhancements-bring-lifelike-atmosphere-and-authenticity-to-nbar-2k26
- https://newsroom-anz.2k.com/news/nbar-2k27-gameplay-unleashes-complete-on-court-control-in-a-balanced-two-way-era
- https://blog.playstation.com/2025/08/06/nba-2k26-captures-authentic-nba-presentation-with-new-improvements/
- https://www.espn.co.uk/gaming/story/_/id/45925459/nba-2k26-graphics-myplayer
- https://comicbook.com/gaming/news/nba-2k26-gameplay-update/
- https://africa.espn.com/gaming/story/_/id/45878530/nba-2k26-gameplay-changes
- https://gameinformer.com/2020/10/14/visual-concepts-talks-nba-2k21-movement-and-contact-for-new-gen
- https://newsroom.2k.com/news/nba-2k21-next-generation-movement-and-impact-engine-revealed-in-second-courtside-report
- https://psu.com/reviews/nba-2k25-ps5-review
- https://bleacherreport.com/articles/10134521-nba-2k25-review-gameplay-impressions-videos-and-top-features
- https://www.techradar.com/gaming/nba-2k26-review
- https://www.nintendolife.com/reviews/nintendo-switch-2/nba-2k26
- https://blog.bestbuy.ca/video-games/nba-2k26-review
- https://www.xbox.com/en-US/games/nba-2k25
- https://www.nba2klab.com/nba2k-best-settings
- https://www.nba2klab.com/videos/community-day-dribbling
- https://deltiasgaming.com/?p=68029 (2K25 camera settings)
- https://www.magicgameworld.com/nba-2k26-how-the-new-shooting-system-changes-everything/
- https://www.91mobiles.com/gaming/nba-2k27-with-dlss-5-performance-review/
- Technique references (not basketball games): https://www.gdcvault.com/play/1023280/Motion-Matching-and-The-Road , https://www.theorangeduck.com/page/spring-roll-call

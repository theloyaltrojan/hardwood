# Ball Handling & Offensive Movement: NBA 2K25 / 2K26 reference spec for Hardwood Heat

Scope: how the NBA 2K video game (2K25 = Sept 2024, 2K26 = Sept 2025) handles dribbling, sprint/energy, driving, post play, screens, off-ball movement and passing. The goal is to copy how it **plays and feels**. We copy none of its look or identity: no 2K UI, meter art, menu layouts, logos, trademarked feature names, or real teams and players. Each mechanic ends with an **Our version** block that gives an original name and implementation notes.

Number tags:
- **SOURCED**: comes from the cited URL.
- **ESTIMATED**: our own tuning proposal. 2K does not publish frame data, so most timing numbers are estimates and need playtesting.

Controller notation: PlayStation names, with the Xbox equivalent in brackets where it matters. RS = right stick, LS = left stick, R2 [RT] = sprint, L2 [LT] = post/protect, L1 [LB] = call play/screen, R1 [RB] = icon pass.

---

## 0. Cross-cutting design facts (read first)

| Fact | Version | Tag |
|---|---|---|
| 2K25 rebuilt dribbling as a new "dribble engine". It drops pre-scripted mocap transitions and treats dribbling as one continuous motion built from real game footage. Stops are tighter and launches more explosive. | 2K25 | SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ |
| 2K25 animation budget: about 9,000 new animations total, about 1,500 of them dribbling, about 1,100 signature shots, and 1,300+ off-ball animations including 150 motion styles. | 2K25 | SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ |
| 2K26 extended the same approach to all movement (offense, defense, off-ball). It added lower-body pose matching that adapts feet and legs in real time to remove foot sliding. Overall game speed went up. | 2K26 | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |
| 2K26: more moves can be interrupted than in 2K25, and branching/chaining is more responsive. | 2K26 | SOURCED https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more |
| How fast you move the RS changes how fast a dribble or triple-threat move plays (slow push = slow move, snap = quick move). | 2K26 | SOURCED https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more |
| Dribble launch (first-step burst with the ball) uses only the Speed With Ball attribute. In 2K24 it used Acceleration. | 2K25 | SOURCED https://nba.2k.com/2k25/courtside-report/myplayer-and-mycareer/ |
| On lower AI difficulties the on-ball defender reacts with a scaled delay, which makes blow-bys easier. | 2K25 | SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ |
| The Game Speed slider defaults to 50. Competitive players leave it there. | 2K26 | SOURCED https://realsport101.com/article/best-nba-2k26-settings-for-a-competitive-advantage |

**Takeaway for our engine:** the "2K feel" comes from three things:
1. Moves are **stick gestures read relative to the ball hand**.
2. Moves **branch and cancel** at defined points in the animation, so they can chain.
3. Movement has real **momentum and plants**: no instant velocity flips, and feet lock to the floor.

A rigid state machine that plays clips to the end will not feel right. Every move needs explicit branch windows (see §1.4).

---

## 1. Right-stick dribble move system

### 1.1 How it works in NBA 2K
- The RS acts as a "move stick" while the player holds the ball. Gestures are **flick and release** (snap in a direction and let it return to neutral), **hold** (keep it pushed), **rotate** (quarter or full circle), or **rock** (alternate directions in rhythm).
- Directions depend on the **ball hand**. The listed mappings assume the ball is in the **right** hand. With the ball in the left hand, everything mirrors left/right.
- Holding **sprint (R2)** while flicking changes the move family from standing/"probe" moves to **escape / attacking** moves that create space or go downhill.
- Holding **RS up** (a hold, not a flick) triggers a player-specific "go-to" dribble-into-shot combo (2K25), and in the post, a go-to post shot (2K26).

### 1.2 Gesture → move table (ball in RIGHT hand; mirror for left)

| Gesture | No sprint | With sprint held (R2) | Sources |
|---|---|---|---|
| RS left (toward off hand), release | Between-the-legs cross | Escape crossover / between-legs escape | SOURCED official https://nba.2k.com/2k26/game-guide/gameplay/ ; https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox |
| RS up-left, release | Crossover | Attacking (moving) crossover | SOURCED https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox |
| RS down-left, release | Behind-the-back | Moving/aggressive behind-the-back launch (then push LS up-diagonal) | SOURCED official game guide; https://www.nba2klab.com/videos/community-day-dribbling |
| RS down, release | Stepback | Stepback crossover (official) / snatchback when running forward | SOURCED official game guide; https://www.magicgameworld.com/nba-2k26-how-to-speed-boost-break-ankles-dribble-guide/ |
| RS right (toward ball hand), release | Hesitation | Hesitation escape | SOURCED official game guide; hoopsgamers |
| RS up-right, release (official: RS up) | In-and-out | (n/a) | SOURCED, sources conflict: official says up, hoopsgamers says up-right |
| RS up, release | Breakdown combo (hoopsgamers) | Breakdown combo (official: R2 + RS up) | SOURCED, sources conflict |
| RS up **held** | Signature go-to dribble-into-shot | | SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ |
| RS full rotation clockwise (right hand) | Spin | Cross-spin / spin escape | SOURCED official game guide |
| RS quarter circle (right → up) | Half spin | | SOURCED official game guide |
| RS left then quickly right, release | Crossover combo (double cross) | Escape package combo 1 | SOURCED hoopsgamers; nba2klab video |
| RS rapidly left-right from a standing dribble | Crossover chain / size-up | | SOURCED hoopsgamers |
| RS rocked left-right (or back-and-forth), or repeated up flicks, in rhythm | Signature size-up | | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |
| RS up twice while bringing the ball up | Driving signature combo | | SOURCED hoopsgamers |
| LS held down + RS flick up | Walk-back size-up | | SOURCED nba2klab video |
| Flick in one direction, hold sprint, flick the opposite way **before the first bounce** | Misdirection (the first flick picks the animation) | | SOURCED https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more ; nba2klab video |
| RS up flick, then sprint + LS toward off hand | Momentum crossover | | SOURCED magicgameworld speed-boost guide |
| Tap L2 while dribbling | Quick ball protect (see §1.6) | | SOURCED official |
| Hold L2 while dribbling | Hold off / shield a trailing defender | | SOURCED official |
| Triple threat: R2 + RS anticlockwise rotation, release | Triple-threat cross spin-out | | SOURCED https://deltiasgaming.com/?p=338281 |

**2K25 → 2K26 changes**
- In 2K26 a behind-the-back no longer needs a move before it. Aggressive behind-the-backs also dropped the earlier double-flick requirement. SOURCED nba2klab video.
- Patch 2.0 (Oct 2025) let players cancel standing in-and-outs, and turned some retreat size-ups into hesitations. SOURCED https://nba.2k.com/2k26/patch-updates/
- Patch 2.0 replaced the behind-back escape in the default ("Normal") dribble package. Behind-back escapes stopped firing by mistake when the player tried a stepback out of a body-up. SOURCED, same URL.
- Patch 7.0 (May 2026) refined drive transitions out of standing stepbacks. SOURCED, same URL.

### 1.3 Move taxonomy (what an "animation package" is)
nba2klab's catalogue lists about 30 move types (this is **2K27** data, a useful taxonomy because it grew directly out of 2K26): dribble style; signature size-up; combo; breakdown combo; breakdown moving combo; double-cross combo; hesi-cross combo; crossover; crossover escape; crossover stepback; misdirection crossover; between-legs cross; between-legs escape; behind-back; behind-back escape; behind-back launch; misdirection behind-back; hesitation; hesitation escape; lateral hesitation; misdirection hesitation; spin; cross spin; stepback; lateral stepback; in-and-out; triple-threat breakdown; jab steps; triple-threat style; stepovers. The dribble style is gated by Speed With Ball and every other type is gated by Ball Handle. SOURCED https://www.nba2klab.com/it/nba2k-best-dribble-moves

### 1.4 Timing (none published by 2K; all ESTIMATED unless noted)

| Parameter | Value | Tag |
|---|---|---|
| RS dead zone (radius, normalized) | 0.25 | ESTIMATED |
| "Flick" = magnitude crosses 0.75, then returns under 0.3 within | 180 ms | ESTIMATED |
| "Hold" = magnitude stays above 0.75 for longer than | 220 ms | ESTIMATED |
| Direction sectors | 8 sectors of 45°, with ±7° hysteresis | ESTIMATED |
| Rotation: half spin = sweep of at least 80°, full spin = sweep of at least 200°, within | 300 ms | ESTIMATED |
| Rocking size-up: alternate opposite flicks within | 450 ms of each other | ESTIMATED |
| Misdirection: the second (opposite) flick must land before the first bounce of move 1 | about 200–250 ms after move start | SOURCED that the window exists (hoopsgamers); ESTIMATED value |
| Stick-speed scaling: time from 0.3 to 0.9 magnitude, mapped to a playback rate | <40 ms → 1.15x; 40–120 ms → 1.0x; >120 ms → 0.85x | SOURCED that it exists; ESTIMATED values |
| Input buffer for the next move | the last 150 ms before a branch window opens | ESTIMATED |
| Typical move durations at 1.0x (standing) | hesi 0.40 s, in-and-out 0.40 s, crossover 0.45 s, between-legs 0.50 s, behind-back 0.55 s, stepback 0.60 s, half spin 0.50 s, full spin 0.75 s, size-up rock 0.35 s per side | ESTIMATED (built from about 2 dribble bounces per move at roughly 0.22–0.28 s per bounce) |
| Branch window (when the next move or a shot may start) | from 55% to 85% of move duration; shot/pass may start from 40% | ESTIMATED |
| Shot cancel: a started advanced shot (e.g. stepback jumper) can be cancelled into a hesi, pump fake or drive | 2K25 allows it "at any time". We allow it until 70% of the gather. | SOURCED for the existence (https://nba.2k.com/2k25/courtside-report/gameplay/); ESTIMATED window |
| LS cancel: flick LS in the move direction right after a move (e.g. snatchback) to chain the next move early | cuts the move recovery by about 30% | SOURCED that it exists (nba2klab video; magicgameworld); ESTIMATED value |

### 1.5 Combo chaining and the anti-spam rule
- Chain rules: crossover → behind-back → stepback/quick stop is the canonical 2K26 "momentum" combo. Snatchback → speed boost into a moving behind-back, cross, or moving combo. SOURCED magicgameworld speed-boost guide; nba2klab video.
- **Anti-spam:** doing three escape/sprint crosses back to back costs one adrenaline (burst) bar, so good players stop at two. SOURCED https://www.nba2klab.com/videos/community-day-dribbling
- Repeated back-and-forth stick "dexing" also costs adrenaline in 2K26, and unrealistically sharp cuts from dexing were toned down. SOURCED hoopsgamers 2K26 breakdown.
- **Collision:** a move made straight into a defender's body causes a lost ball. SOURCED nba2klab video. Patch 2.0 made ball-into-defender collision more reliable. Patch 2.1 rolled escape-move collision sensitivity back to pre-2.0 levels after community feedback. SOURCED https://nba.2k.com/2k26/patch-updates/ (So the tuning was contentious, and we should expose it as a constant.)

### 1.6 Ball protection
- **Quick protect (2K26, new):** tap L2 to tuck the ball and turn a hip into the defender. If timed against a reach it **counters the steal**. During a drive it slows the player and pins the defender on the hip. It does **not** cost adrenaline and works with nobody nearby. SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ ; hoopsgamers breakdown.
- **Hold off (hold L2):** shields a trailing defender with the body so they can't cut in front. SOURCED official game guide.
- Post-ups far from the rim leave the ball more open to steals, which stops players abusing L2. SOURCED hoopsgamers.

### Our version: "Handle Stick" system
- **Names:** RS = **Handle Stick**. Moves are grouped as **Probes** (standing moves: hesi, in-out, cross, between-legs, behind-back, stepback, spin), **Breakaways** (with sprint: escape and launch versions of each), **Feel-Outs** (rhythmic rocking, our version of size-ups), **Shake Chains** (preset 2–3 move combos fired by RS-up), and **Pet Move** (RS-up hold into a player's signature dribble-into-shot). Quick protect = **Hip Tuck**; hold off = **Arm Bar**.
- **Data model:** `MoveDef { id, family (Probe|Breakaway|FeelOut|Chain|Pet), gesture, requiresSprint, handRelative: true, duration, branchOpen, branchClose, shotOpen, ballHandAfter (same|swap), rootMotion (curve), burstCost, collisionRadius }`.
- **Gesture recognizer:** runs every frame on raw RS samples. Rotate into **ball-hand-local space**: +X = toward the off hand, +Y = toward the handler's attack direction, which is the basket-facing vector projected on the floor. Mirror X when the ball is in the left hand. Emit `Flick(dir8, speed)`, `Hold(dir8)`, `Rotate(sweepDeg, cw)` and `Rock(count)`.
- **Execution:** a move is a root-motion clip plus a procedural lateral impulse. Animation plays at `rate = stickSpeedScale × handleRatingScale`, where handleRatingScale = 0.9 + 0.2 × (BallHandle − 50) / 49, clamped to 0.9–1.1 (ESTIMATED).
- **Branching:** inside `[branchOpen, branchClose]` a buffered gesture starts the next move with a 60–90 ms crossfade (ESTIMATED). Outside the window, inputs are buffered for 150 ms and otherwise dropped.
- **Collision:** sweep a capsule along the ball path for the move. If it touches a defender body capsule and `random() > ballSecurity`, the ball comes loose. Keep `ESCAPE_COLLISION_SCALE` as a tunable, since 2K had to revert its own change here.
- **Hip Tuck:** a 0.25 s tuck (ESTIMATED). If a defender reach overlaps the first 0.18 s, the steal is fully negated and the reacher gets a 0.3 s recovery. No burst cost (matching the SOURCED behaviour).

---

## 2. Dribble styles and signature handles

### 2.1 How it works in NBA 2K
- **Dribble style** sets base dribble cadence, the **speed boost/launch** out of standing moves, and cross launch. It is gated by **Speed With Ball** and height. SOURCED nba2klab move page (2K27); nba2klab video.
- Example Speed-With-Ball gates in 2K26: bigs' style around 55; mid-tier styles at 75 (up to 6'9"), 80, 84, 85; the fastest guard styles at 90 (under 6'5"). SOURCED https://www.nba2klab.com/videos/community-day-dribbling ; https://www.magicgameworld.com/nba-2k26-how-to-speed-boost-break-ankles-dribble-guide/ ; destructoid/deltias summaries via search (sources disagree by 1–5 points).
- **Signature size-ups** are gated by Ball Handle and height. Examples: the elite small-guard size-up needs 92+ BH under 6'5"; a wing size-up needs 85+ BH between 6'5" and 6'10"; a big-man size-up needs 65+ BH. SOURCED (aggregated) https://www.destructoid.com/best-nba-2k26-dribble-styles-for-all-builds/ and the Dot Esports 2K25 requirements via search.
- Testing shows the **burst** (first 4 bounces) is where styles and launch traits differ. Raw Speed With Ball barely matters over a full court: 86 vs 94 SWB was only about 2% faster end to end. SOURCED https://www.nba2klab.com/videos/lightning-launch
- 2K26 dribble styles are built on the same footage-driven motion system. Faster, more explosive styles need higher attributes. SOURCED hoopsgamers.

### Our version: "Bounce Profiles"
Five profiles with original names. Each profile scales motion and has a requirement.

| Profile | Gate (Speed w/ Ball, height) | Bounce period | Launch accel multiplier | Cross lateral impulse | Tag |
|---|---|---|---|---|---|
| Anchor (bigs) | ≥55, ≥6'10" | 0.30 s | 0.85 | 0.80 | ESTIMATED |
| Steady | ≥65, any | 0.27 s | 0.92 | 0.90 | ESTIMATED |
| Glide | ≥75, ≤6'9" | 0.25 s | 1.00 | 1.00 | ESTIMATED |
| Snap | ≥84, ≤6'7" | 0.23 s | 1.07 | 1.08 | ESTIMATED |
| Livewire | ≥90, ≤6'4" | 0.21 s | 1.12 | 1.15 | ESTIMATED |

Feel-Out packages (size-ups) use their own gates. Ball Handle 65 / 75 / 85 / 92 unlocks four tiers. Higher tiers get shorter rock duration (0.40 → 0.30 s per side) and a bigger chance to freeze the defender (§9). ESTIMATED.

---

## 3. Sprint ("turbo"), stamina and the burst system

### 3.1 How it works in NBA 2K
2K runs **two separate resources**:

1. **Stamina (energy bar):** drains continuously with effort and refills with rest. When low:
   - movement is slower,
   - jump-shot release is slower and harder to time,
   - the player is easier to strip and passes are easier to intercept.

   Holding sprint for a whole possession is the biggest drain. Timeouts restore energy. SOURCED https://www.magicgameworld.com/nba-2k26-stamina-fatigue-guide-outlast-everyone-on-the-court/ ; https://www.magicgameworld.com/?p=128802
   - MyPLAYER base Stamina is 85, +2 per training workout, and max 99 (2K25). A perk grants an extra turbo meter. SOURCED https://nba.2k.com/2k25/courtside-report/myplayer-and-mycareer/
   - Patch 2.0 (2K26): energy now resets on change of possession in 1v1 games. SOURCED https://nba.2k.com/2k26/patch-updates/
2. **Adrenaline / burst bars:**
   - **3 per possession**, shown as small segments under the energy bar.
   - Spent by explosive acts: sprint launches, hard escape moves, get-open bursts off-ball, and chained escapes (3 in a row costs 1). Quick protect costs nothing.
   - Once all 3 are gone the player is less explosive for the rest of the possession. SOURCED https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more ; nba2klab dribbling video.
   - **History:** in 2K23 every explosive move cost one bar and empty bars cut speed and acceleration. In **2K24** bars stopped draining on dribble combos and short moves (they still drain when a defender bumps the driver), and the empty-bar penalty **moved from speed to shooting**. 2K25 and 2K26 keep this model ("very close to 2K25"), with 2K26 adding a drain for spamming escapes. SOURCED https://www.videogamer.com/guides/nba-2k24-gameplay ; https://clutchpoints.com/gaming/nba-2k24-gameplay-brings-changes-to-every-phase-of-the-game ; hoopsgamers 2K26 breakdown.
   - A 2K27-era explainer says an empty bar lowers shot ratings and shrinks the timing window, and that a full steal chance reportedly needs all 3 bars on defense (community claim). Marked as later-version and unverified. https://timesaver.gg/blog/nba-2k27-adrenaline-bar-explained
3. **Sprint speed (measured, 2K26, 5'9" guard):**
   - standard top speed 8.71–11.40 mph (3.89–5.10 m/s),
   - sprint top speed 10.58–12.51 mph (4.73–5.59 m/s),
   - quickest time to cover the first 2.5 ft: 0.59 s standard / 0.58 s sprint.

   Medians of 20 runs across 42 motion styles. SOURCED https://www.nba2klab.com/speed-and-agility-2k26
   - 2K27 re-test: court-width sprint 3.4 s at 60 Speed down to 2.8 s at 99 (6'4" build). SOURCED https://www.nba2klab.com/speed-and-agility (later version; useful as a calibration check).

### 3.2 Our version: "Gas Tank" + "Burst Charges"
- **Gas Tank** (0–100, per player). ESTIMATED tuning, aimed at a starter fading noticeably after about 7–9 game minutes of heavy use:

| Activity | Rate |
|---|---|
| Standing / walking (live ball) | +0.6 /s |
| Jog | −0.10 /s |
| Sprint (no ball) | −0.70 /s |
| Sprint with ball | −0.85 /s |
| Probe move | −0.4 each |
| Breakaway move | −0.9 each |
| Post backdown contact | −0.3 /s |
| Dead ball | +1.5 /s |
| Timeout | +25 instant (cap 100) |
| Bench | +12 per game minute |

  Stamina attribute scales drain: `drain × (1.35 − 0.5 × Stamina/99)`.

- **Fatigue effects** (ESTIMATED; matching the SOURCED qualitative list):

| Tank | Top speed | Accel | Shot release speed | Timing window | Ball security |
|---|---|---|---|---|---|
| ≥ 60 | 100% | 100% | 100% | 100% | 100% |
| 40–60 | 97% | 95% | 97% | 90% | 95% |
| 20–40 | 93% | 88% | 93% | 75% | 88% |
| < 20 | 88% | 80% | 88% | 60% | 80% |

- **Burst Charges:** 3, refilled to 3 on every change of possession. **No regen during a possession** (ESTIMATED; 2K23 had slow regen, but the per-possession reset is simpler and matches the 2K24+ feel).
  - Costs: sprint launch from a near-standstill (speed < 1.0 m/s, then sprint pressed with LS ≥ 0.8): 1. Breakaway move: 0 alone, but the **3rd consecutive Breakaway or direction-reversal within 1.6 s** costs 1 (matches the SOURCED "3 in a row = 1 bar"). Off-ball get-open burst: 1. Being bumped by the on-ball defender during a drive: 1 (mirrors 2K24's SOURCED rule).
  - At 0 charges: shot timing window ×0.6 and shot ratings −8; launch accel ×0.85 (a mild speed hit, since 2K24+ shifted most of the penalty to shooting); Breakaway moves are still allowed but get ×1.3 collision radius. ESTIMATED.
- **Speed constants** (5'9"–6'4" guards; scale by height and the Speed rating):
  - Standard top speed = lerp(3.9, 5.1, Speed/99) m/s.
  - Sprint top speed = lerp(4.7, 5.6, Speed/99) m/s.
  - With ball: ×0.97–0.99 (SWB 60→99), so raw with-ball top speed only differs by ~2% (SOURCED behaviour).
  - Accel to 2.5 ft ≈ 0.58–0.75 s. Sanity check: court-width (15.2 m) sprint should take 2.8–3.4 s.
  - Bigs (≥6'10"): ×0.92 top speed, ×0.88 accel. ESTIMATED.
- **Sprint name:** call the button **Gas** (generic). Don't use the word "turbo" in UI.

---

## 4. Driving lanes, bumps and blow-bys

### 4.1 How it works in NBA 2K
- A drive succeeds through either **separation** (a move left the defender's hips facing the wrong way, giving a blow-by) or **body contact** (a bump or body-up, decided by size, strength and timing).
- 2K25 added **defensive cutoffs**: the defender uses the RS to slide and cut off a drive. A good cutoff stalls the drive or causes a fumble. SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/
- The defender can also hold L2 near the handler to bump them off their line. SOURCED https://www.magicgameworld.com/nba-2k26-controls-guide-for-xbox-shooting-dribbling-more/
- In 2K26, quick protect while driving slows the handler and pins the defender on the hip, setting up a seal finish. SOURCED 2K26 courtside report.
- 2K26 breakdown combos (R2 + RS up) are designed to put the defender out of position for a blow-by. SOURCED official game guide.
- 2K26 improved help defense: defenders collapse into the paint based on off-ball pressure and ball position, and navigate screens better (over, under, or through). SOURCED 2K26 courtside report.
- 2K26 improved baseline handling and sensitivity for baseline drives. SOURCED hoopsgamers.
- Community guidance: read the defender after a freeze move. If they step up, go by them. If they sag, shoot. If they reach, cross away. SOURCED (community) via search summary of 2K26 guides.

### 4.2 Our version: "Lane Read"
Resolve drives each tick with a geometric test (all ESTIMATED):
- Define the **drive axis** = handler velocity direction once speed > 2.0 m/s and LS points within 35° of the rim.
- Compute the defender's **hip lead** = how far the defender's pelvis sits along the drive axis relative to the handler's lead shoulder.
- **Blow-by:** hip lead < −0.35 m (the defender is behind) **or** the defender is in a recovering state from a freeze/fall. The handler gets a clean path, and the defender can only trail-contest.
- **Contest/bump:** hip lead in [−0.35, +0.25] m and lateral offset < 0.6 m. Resolve a bump with `p_win = sigmoid((Str_h − Str_d)/12 + (Spd_h − Spd_d)/18 + angleBonus)`, where angleBonus = +0.6 if the handler's drive angle is > 25° off the defender's facing. A win means the handler is pushed off line by 0.2 m but keeps the lane. A loss means the handler is redirected up to 0.6 m and loses 1 Burst Charge (matching 2K24's bump rule). A big loss (p_win < 0.25) means the handler is stood up and the drive is dead.
- **Cutoff:** a hip lead > +0.25 m with the defender square ends the drive. The handler is forced into a pick-up or a counter move.
- **Hip Tuck while driving:** if the defender is beside you (|hip lead| < 0.3 m), Hip Tuck slows you by 25% for 0.4 s and gives a "sealed" flag. The next finish gets +10% contest reduction. ESTIMATED.
- **Help:** when the handler gets inside 5.5 m of the rim with a blow-by, the nearest weak-side defender gets a rotation target.
  - Reaction delay = 0.45 s (Rookie) → 0.15 s (Hall-tier), mirroring 2K25's SOURCED difficulty-scaled delays.

---

## 5. Post game

### 5.1 How it works in NBA 2K (2K26 inputs; L2 must be held to post)

| Action | Input | Source |
|---|---|---|
| Enter post | Hold L2 near a defender | SOURCED https://www.magicgameworld.com/?p=128661 |
| Face up / exit post | Release L2 | SOURCED via search (2K26 controls guides) |
| Aggressive backdown | L2 + R2 + LS toward the defender | SOURCED magicgameworld post guide |
| Drop step | LS toward the hoop side + tap Square | SOURCED magicgameworld post guide; hoopsgamers |
| Post hop shot | LS left/right/down + tap Square | SOURCED hoopsgamers |
| Post spin | Rotate RS toward either shoulder | SOURCED both |
| Post hook | LS neutral + hold RS up-left/up-right | SOURCED both |
| Post fade | Hold RS left/right (away from the hoop) | SOURCED both |
| Shimmy hook / fade | R2 + RS up-diag / R2 + RS left-right (2K26 magicgameworld). Hoopsgamers describes a two-step gesture instead: RS down → up-diag for the hook; RS up → down-diag for the fade. | SOURCED, sources conflict |
| Post pump fake | Flick RS any direction and release | SOURCED magicgameworld |
| Up-and-under | After the pump fake, release L2 and push RS again before the fake ends | SOURCED both |
| Post layup | LS toward hoop + RS up-diag | SOURCED hoopsgamers |
| Post dunk | R2 + LS and RS up | SOURCED both |
| Signature go-to post shot | Hold RS up in the post (2K26 adds shimmy floaters, baby hooks, up-and-unders). Go-to post shots with a dribble can be cancelled like regular go-tos. Pump fakes chain into step-throughs. | SOURCED 2K26 courtside report; hoopsgamers |
| Pull the chair (defense-side counter) | Tap Circle when the backdown makes contact | SOURCED hoopsgamers |
| Post protect (older: hold L2 + RS down) | 2K23-era input. No 2K26 source found. | SOURCED (2K23) https://www.dbltap.com/posts/nba-2k23-post-move-controls-full-list-01ge0pzyr2by |

**Versions:**
- 2K25 post spins can cancel into a stepback jumper (RS down) or chain into a drop step/hook (RS toward the basket). SOURCED https://www.aoeah.com/news/3599--nba-2k25-best-scoring-moves--post-moves-for-all-builds
- 2K25 v8.0 limited post spin shots to live-dribble situations to stop double-dribble violations. SOURCED (via search summary of the official 2K25 patch page) https://nba.2k.com/2k25/patch-updates/
- Post moves far from the rim are easier to steal (2K26). SOURCED hoopsgamers.

### 5.2 Our version: "Block Game"
- **Names:** post-up = **Seal**, backdown = **Grind**, go-to post shot = **Pet Move (Post)**, pull the chair = **Pull Away**.
- **Grind physics** (ESTIMATED):
  - Each backdown "bump" is a 0.45 s cycle. Ground gained per bump = clamp(0.10 + (Str_o − Str_d) × 0.006, 0.0, 0.35) m.
  - Aggressive Grind: ×1.5 gain, but costs 0.3 Gas/s more and gives 15% charge-call risk if the defender is set.
  - Pull Away: if the defender removes contact during a bump, the attacker stumbles forward 0.5 m and loses the post for 0.6 s.
- **Steal exposure:** dribble steal chance in the post ×(1 + 0.15 per metre beyond 3.0 m from the rim), matching the SOURCED 2K26 "far from rim = vulnerable" rule.
- **Move set:** Drop Step, Hop, Spin (shoulder), Hook, Fade, Shimmy Hook/Fade, Pump, Up-and-Under, Seal Layup, Seal Dunk.
  - Every post move has a cancel window into Pump or Spin from 30–65% of its duration. ESTIMATED.
  - Use the hoopsgamers two-step gesture scheme for shimmies, so R2 stays reserved for power finishes.

---

## 6. Screens and pick-and-roll calling

### 6.1 How it works in NBA 2K

| Action | Input | Source |
|---|---|---|
| Call a ball screen (auto-picks the screener, usually the big) | Hold L1 | SOURCED https://www.magicgameworld.com/nba-2k26-offense-guide-how-to-run-quick-screens-pick-controls-plays/ |
| Choose the screener | Tap L1 → icons appear over teammates → press/hold that teammate's button | SOURCED same |
| Choose the screen side | While holding L1, push LS | SOURCED same; realsport101 controls |
| Roll vs pop/fade | While holding L1, press R1 to toggle what the screener does after the screen | SOURCED same |
| Slip | Tap L1 again **before** the screen makes contact. Slipping too early means the screen is never set. | SOURCED same; https://compete.playstation.com/en-us/nba_2k23/articles/228784 (2K23) |
| User sets a screen (off-ball) | Hold Circle = full/set screen; tap Circle = quick (brush) screen | SOURCED hoopsgamers; magicgameworld offense guide |
| Screen angle (2K26) | While screening, a slight LS tap left/right turns 45°; a tap the opposite way turns 180° | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |
| Call a screen as an off-ball user | L1 | SOURCED nba2klab controls map |
| Pick-and-fade AI | 2K26 adds drive-and-kick logic so AI receivers find openings in pick-and-fade | SOURCED 2K26 courtside report |
| Defender navigation | 2K26 AI goes over, under, or through screens | SOURCED 2K26 courtside report |
| Playbook capacity | 2K26 playbooks hold up to 80 plays | SOURCED 2K26 courtside report |
| Quick plays (2K26) | Off-ball signals: announce a screen, call a post-up, call a floppy action | SOURCED 2K26 courtside report |
| D-pad quick calls | D-pad left: favourite plays / isolation / post-up for the big | SOURCED magicgameworld offense guide |

### 6.2 Our version: "Screen Call"
- **Call:** hold L1 ≥ 200 ms = auto-screen from the best-rated screener within 9 m (score = ScreenRating × 0.6 + proximity × 0.4). Tap < 200 ms = show teammate tags for 2.0 s. ESTIMATED.
- **Side:** while L1 is held, LS left/right sets the screen side; default is the side away from the nearest help defender.
- **Action toggle (R1 while holding L1):** cycles **Dive** (roll) → **Drift** (pop to the nearest open 3pt/midrange spot) → **Ghost** (fake the screen, then flare).
- **Slip:** second L1 tap while the screener is more than 0.6 m from contact → **Slip** (screener cuts to the rim). If the second tap comes while the screener is still more than 3 m from the screen spot, the screen is cancelled and the screener just relocates (keeps 2K's "too early = no screen").
- **Screen contact model:** the screener plants for 0.35 s (ESTIMATED).
  - Defender navigation choice weighted by scheme and rating: Over / Under / Through / Switch.
  - Hard screen (hold Circle) → defender displaced 0.8–1.4 m, recovery 0.6 s.
  - Brush screen (tap Circle) → 0.3–0.6 m, recovery 0.25 s.
  - Moving screen foul if the screener's planted velocity > 0.5 m/s at contact; probability 35% per offence (ESTIMATED).
- **Screen angle taps:** ±45° per small LS tap, 180° for a reverse tap (copy 2K26's input feel).
- **Signals:** our quick-play radial on the D-pad: **Set me a pick**, **Post him**, **Run the floppy**, **Clear out**.

---

## 7. Off-ball movement

### 7.1 How it works in NBA 2K
- **Call for the ball:** X. **Call for a lob:** double-tap Triangle while cutting. **Lead to basket:** hold Triangle so the receiver cuts, then release to pass. SOURCED https://www.magicgameworld.com/nba-2k26-how-to-juke-defenders-get-open-off-ball/ ; https://hoopsgamers.com/nba-2k26-ultimate-passing-guide
- **Off-ball juke:** flick RS left/right and release. **Off-ball spin:** rotate RS. **Get-open burst:** tap R2 while moving. The burst uses an adrenaline boost. SOURCED magicgameworld off-ball; hoopsgamers indicators page.
- **Off-ball launches and cuts** are governed by the **Agility** attribute (2K25). SOURCED https://nba.2k.com/2k25/courtside-report/myplayer-and-mycareer/
- **AI spacing (2K25):** more than 20 spacing spots inside the arc. Freelance and double-team reactions were rebuilt around them. Cut-to-basket logic was revamped to cut down on badly timed AI cuts. SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/
- **2K26:** the AI freelance engine considers **where the user is standing** when they are off-ball, giving better spacing and more passes to the user. SOURCED 2K26 courtside report.
- Backdoor cuts against a defender sitting in the corner are a reliable counter. SOURCED (community) https://www.operationsports.com/how-to-play-better-off-ball-in-nba-2k26

### 7.2 Our version: "Flow Offense" + "Shake Loose"
- **Shake Loose** (off-ball RS):
  - Juke = 0.3 s lateral feint. It freezes the defender for 0.15–0.35 s, scaled by Agility_o − PerimD_d.
  - Spin = 0.5 s turn that beats a denial when the defender's hip is ahead.
  - Burst (R2 tap) = +18% accel for 0.6 s, costs 1 Burst Charge. ESTIMATED.
- **Spacing grid:** 5 perimeter spots (two corners, two wings, top) plus 4 mid spots (two elbows, two short corners) plus 2 dunker spots. That is 11 spots, a pared-down version of 2K's 20+. ESTIMATED.
  - Each AI teammate scores spots by: distance from the ball (prefer > 4.5 m), distance from teammates (prefer > 4.0 m), and passing lane openness. The user's position is treated as an occupied spot (copying 2K26 behaviour).
  - Re-evaluate every 0.5 s. Commit to a spot for at least 1.2 s to avoid jitter.
- **Cut triggers:**
  - Backdoor when the defender's denial angle > 60° and they are more than 1.5 m above the cutter toward the ball.
  - Basket cut when the help defender's head is turned toward the ball for > 0.8 s.
  - Cuts are suppressed while the ball handler is mid-move or inside 3 m of the rim (fixing the "untimely cut" problem 2K25 called out). ESTIMATED.

---

## 8. Passing

### 8.1 How it works in NBA 2K (2K26 mapping unless noted)

| Pass | Input | Notes | Source |
|---|---|---|---|
| Chest / normal pass | X | Direction chosen with LS | SOURCED https://hoopsgamers.com/nba-2k26-ultimate-passing-guide |
| Bounce | Circle | | SOURCED same |
| Lob | Triangle | | SOURCED same |
| Icon pass | Hold R1 → receiver's button. LS leads the receiver. | Removes LS ambiguity | SOURCED same |
| Pro-stick pass | Hold R1 + RS in the pass direction | | SOURCED same |
| Skip pass | Hold X to target a farther receiver | | SOURCED same |
| Lead to basket | Hold Triangle (receiver cuts), release to pass | | SOURCED same |
| Get-open / full receiver control | Hold Circle, steer the receiver with LS, release to pass | | SOURCED same |
| Handoff | Hold Circle (needs the setting enabled) | | SOURCED same |
| Touch pass | Press X again **before the first receiver catches**. LS picks the 2nd receiver. | Instant one-touch relay | SOURCED same |
| Give-and-go | Hold X until the catch, move the passer with LS, release X to get it back | | SOURCED same |
| Alley-oop | Double-tap Triangle, LS picks the receiver | | SOURCED same |
| Self-oop (off the glass) | 2K25: double-tap Triangle + LS toward the hoop. **2K26 moved it to Square + Triangle.** | | SOURCED hoopsgamers 2K26 breakdown |
| Flashy pass | **2K26 moved it to X + Circle** (some guides still list double-tap Circle) | High risk with low passing ratings | SOURCED hoopsgamers; destructoid via search |
| Wrap pass (new in 2K26) | Double-tap Circle | Slower than a normal pass but safer | SOURCED 2K26 courtside report |
| Pass fake | Triangle + Circle | | SOURCED both hoopsgamers pages |
| Jump pass | Square + X | Often turned over | SOURCED same |
| Auto-lob setting (2K26) | Option that turns chest passes to moving receivers into lobs when a chest pass is likely to be picked off | Can be disabled | SOURCED hoopsgamers 2K26 breakdown |
| Alley-oop finish (receiver side) | 2K26 random face-button finish on higher difficulties. Patch 2.0 limited this to Hall of Fame and competitive online; other modes use one dedicated button. | | SOURCED 2K26 courtside report; https://nba.2k.com/2k26/patch-updates/ |

### 8.2 Our version: "Dish System"
- **Names:** icon pass = **Tag Pass**, touch pass = **Relay**, give-and-go = **Return Route**, flashy = **Showtime Dish**, wrap = **Wraparound**, alley-oop = **Sky Feed**, self-oop = **Glass Toss**, auto-lob = **Safe Arc**.
- **Receiver selection:** score candidates = cos(angle between LS and target)^3 × (1 − lane-risk) × distance falloff. Ignore teammates more than 70° off the LS direction. With LS neutral, pass to the teammate the handler is facing. ESTIMATED.
- **Ball flight** (ESTIMATED):

| Pass | Release speed | Shape | Accuracy and risk |
|---|---|---|---|
| Chest | 11–14 m/s, scaled by PassAccuracy | Flat | |
| Bounce | 9–11 m/s | Bounce point at 62% of distance; COR 0.75 | Lane steal radius ×0.8 against standing hands |
| Lob | 7.5–9 m/s | Apex 1.8–2.6 m above release | Deflection by tall defenders only |
| Skip | Chest speed ×1.1 | | Lane risk ×1.3 |
| Showtime Dish | | | Accuracy −15% if PassAccuracy < 75; +5% receiver catch-and-go speed |
| Wraparound | ×0.85 speed | | Lane risk ×0.6 |

- **Leading:** aim at `receiverPos + receiverVel × flightTime × leadFactor` (lead 0.85 default; 1.0 when Tag Pass is used with LS).
- **Relay window:** the second X press is accepted from release until 120 ms before the catch. The relayed pass leaves on the catch frame with no gather (0 ms dwell vs 250–350 ms for a normal catch). ESTIMATED.
- **Return Route:** while X is held after release, the passer cuts with LS at +8% speed. Releasing X while the receiver holds the ball sends it back instantly (Relay timing). Auto-fires if held longer than 2.5 s. ESTIMATED.
- **Interception model:**
  - For each defender within 1.2 m of the flight path at the moment the ball passes, `p_steal = base(0.12) × (PassPerception_d/80) × (1 − PassAccuracy_o/150) × closenessFactor`.
  - Halve the chance for lobs over defenders under 2.0 m reach height.
  - Deflection (not catch) on a 40% share of steal outcomes. ESTIMATED.
- **Sky Feed:** the receiver must be cutting toward the rim with speed > 3 m/s and inside 6 m.
  - Finish input: one dedicated button by default. Random-button mode only on the top difficulty and in ranked play, copying 2K's post-patch 2.0 rule.
  - Finish timing window 180 ms around the catch apex (ESTIMATED).

---

## 9. Ankle breakers and freeze states

### 9.1 How it works in NBA 2K
- Dribble sequences can produce a **light stun** (defender stumbles or freezes) or a **heavy stun** (defender falls). They are rate-based and fairly random. A trait/badge (2K26 "Ankle Assassin") raises the rate, and the defender's Perimeter Defense lowers it. Lower difficulties produce more of them.
- **Measured 2K26 rates** (200 attempts per tier; escape → escape → snatchback against an 80 PerD defender on Hall of Fame difficulty). SOURCED https://www.nba2klab.com/badges-2k26/ankle-assassin

| Trait tier | Light stun | Heavy stun |
|---|---|---|
| Bronze | 20.0% | 1.5% |
| Silver | 23.5% | 2.0% |
| Gold | 28.0% | 3.5% |
| HoF | 29.0% | 3.5% |
| Legend | 31.0% | 4.5% |

- **Any-stun rate at the top tier vs defender PerD:** 25 → 39%, 50 → 35%, 75 → 33.5%, 99 → 28%. SOURCED same.
- Ball Handle gates for that trait: 75 / 86 / 93 / 95 / 98. SOURCED same.
- The stepback snatchback is reported to produce more stuns than other stepback packages. SOURCED magicgameworld speed-boost guide.

### 9.2 Our version: "Freeze & Drop"
- **States** (ESTIMATED):
  - **Freeze:** the defender locks in place for 0.35–0.55 s, then recovers at 70% speed for 0.3 s.
  - **Drop:** a stumble or fall lasting 1.2–1.6 s, after which the defender is out of the play.
- **Trigger check:** runs only on moves that **change direction** (cross, between-legs, behind-back, spin, stepback, snatchback, hesi-go). The move must also succeed: the defender's hip-lead error is > 0.3 m at the move's direction change.
- **Probability:**
  - `p_any = clamp(0.10 + 0.0035 × (BallHandle − 70) + traitBonus − 0.0012 × (PerD − 50) + chainBonus + difficultyBonus, 0.02, 0.45)`.
  - traitBonus 0 / 0.06 / 0.10 / 0.14 / 0.16 for none and the four tiers.
  - chainBonus +0.04 if this is the 2nd or 3rd move of a chain and the defender bit on the previous move.
  - difficultyBonus +0.08 (easiest) → −0.04 (hardest).
  - Then `p_drop = p_any × 0.12`.
  - Calibration target: these should reproduce the SOURCED 20–31% light / 1.5–4.5% heavy band and the 39% → 28% PerD slope.
- **Feel:**
  - A Drop triggers a 120 ms camera micro-push and a crowd swell.
  - A Freeze gets no camera change.
  - Never let a Drop happen twice on the same defender within 20 s of game clock (anti-silliness, ESTIMATED).

---

## 10. Triple threat and layup handoffs (brief: covered in the shooting/finishing doc)
- Triple-threat moves are their own packages: jab steps, triple-threat breakdowns, stepovers and triple-threat style. SOURCED nba2klab move catalogue (2K27 taxonomy).
- 2K26 euro-step:
  - holding L2 after starting a euro-step turns it into a slow-motion drag step,
  - custom layups mix six categories: normal/reverse, floaters, quick scoops, euros, hop steps, spins,
  - layup timing is always on.

  SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/
- **Our version:** **Triple Stance** moves (Jab, Rip-Through, Step-Over) use the same Handle Stick recognizer. LS/RS gestures stay identical, so players learn one language.

---

## 11. Implementation checklist (priority order)
1. **Gesture recognizer** (ball-hand-local, flick/hold/rotate/rock, stick-speed scaling): §1.4.
2. **Move definitions with branch/shot/cancel windows**, a 150 ms input buffer, and crossfade chaining: §1.4–1.5.
3. **Momentum locomotion:** sprint/standard top speeds and accel from §3.2. Plant frames on cuts (no instant reversal: max 540°/s yaw at speed > 3 m/s, ESTIMATED).
4. **Gas Tank + Burst Charges** with the per-possession reset and shooting-focused empty penalty: §3.2.
5. **Lane Read** drive resolution plus Hip Tuck / Arm Bar: §1.6, §4.2.
6. **Screen Call** (hold/tap L1, side, Dive/Drift/Ghost, slip timing) and the user screen with angle taps: §6.2.
7. **Dish System** (Tag Pass, Relay, Return Route, Sky Feed, lane-steal model): §8.2.
8. **Block Game** post set: §5.2.
9. **Flow Offense** spacing grid plus Shake Loose: §7.2.
10. **Freeze & Drop** calibration harness: script the escape→escape→snatchback sequence 200× per tier and compare against the §9.1 table.

## 12. Naming map (2K term → Hardwood Heat term)
| NBA 2K concept | Ours |
|---|---|
| Pro Stick (RS) | Handle Stick |
| Signature Size-Up | Feel-Out |
| Breakdown Combo / Signature Go-To | Shake Chain / Pet Move |
| Escape moves | Breakaways |
| Quick Protect / Hold Off | Hip Tuck / Arm Bar |
| Dribble Style | Bounce Profile |
| Adrenaline boosts | Burst Charges |
| Stamina / Energy | Gas Tank |
| Turbo | Gas (button) |
| Badges (e.g. ankle / launch traits) | Traits: "Knee Buckler", "First Step Spark" |
| Icon pass / Touch pass / Give-and-go | Tag Pass / Relay / Return Route |
| Flashy / Wrap / Alley-oop / Self-oop | Showtime Dish / Wraparound / Sky Feed / Glass Toss |
| Pick control / Quick Plays / Freelance | Screen Call / Signals / Flow Offense |
| Defensive cutoff (for the defense doc) | Wall-Off |
| Post up / backdown / pull the chair | Seal / Grind / Pull Away |
| Ankle breaker | Freeze & Drop |

## Sources
- https://nba.2k.com/2k26/game-guide/gameplay/
- https://nba.2k.com/2k26/courtside-report/gameplay/
- https://nba.2k.com/2k26/patch-updates/
- https://nba.2k.com/2k25/courtside-report/gameplay/
- https://nba.2k.com/2k25/courtside-report/myplayer-and-mycareer/
- https://nba.2k.com/2k25/patch-updates/
- https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox
- https://hoopsgamers.com/nba-2k26-ultimate-passing-guide
- https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more
- https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more
- https://www.nba2klab.com/videos/community-day-dribbling
- https://www.nba2klab.com/videos/lightning-launch
- https://www.nba2klab.com/badges-2k26/ankle-assassin
- https://www.nba2klab.com/speed-and-agility-2k26
- https://www.nba2klab.com/speed-and-agility (2K27 re-test)
- https://www.nba2klab.com/it/nba2k-best-dribble-moves (2K27 taxonomy)
- https://www.magicgameworld.com/nba-2k26-how-to-speed-boost-break-ankles-dribble-guide/
- https://www.magicgameworld.com/nba-2k26-stamina-fatigue-guide-outlast-everyone-on-the-court/
- https://www.magicgameworld.com/?p=128661 (2K26 post moves)
- https://www.magicgameworld.com/nba-2k26-offense-guide-how-to-run-quick-screens-pick-controls-plays/
- https://www.magicgameworld.com/nba-2k26-how-to-juke-defenders-get-open-off-ball/
- https://www.magicgameworld.com/nba-2k26-controls-guide-for-xbox-shooting-dribbling-more/
- https://deltiasgaming.com/?p=338281
- https://www.aoeah.com/news/3599--nba-2k25-best-scoring-moves--post-moves-for-all-builds
- https://www.videogamer.com/guides/nba-2k24-gameplay
- https://clutchpoints.com/gaming/nba-2k24-gameplay-brings-changes-to-every-phase-of-the-game
- https://timesaver.gg/blog/nba-2k27-adrenaline-bar-explained
- https://www.dbltap.com/posts/nba-2k23-post-move-controls-full-list-01ge0pzyr2by
- https://compete.playstation.com/en-us/nba_2k23/articles/228784
- https://www.operationsports.com/how-to-play-better-off-ball-in-nba-2k26
- https://realsport101.com/article/best-nba-2k26-settings-for-a-competitive-advantage

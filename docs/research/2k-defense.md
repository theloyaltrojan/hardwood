# Hardwood Heat research: defense, physicality and rebounding (reference: NBA 2K25 / NBA 2K26)

Scope: this covers how NBA 2K, the video game, plays on defense. It is the spec input for Hardwood Heat's defensive systems. We copy the **feel and logic** (inputs, timing, outcome resolution, AI behaviour). We do **not** copy 2K's look or identity: no 2K UI or HUD art, no meter shapes, no menu layouts, no trademarked feature or badge names, no real teams or players. Every 2K feature below comes with an original Hardwood Heat name.

Tag legend:
- **SOURCED**: the number or claim comes from the cited URL.
- **ESTIMATED**: our own engineering estimate or a value derived from sourced numbers. Tune it in playtests.
- **2K25 / 2K26** marks which version a behaviour belongs to. NBA 2K27 shipped in fall 2026; where its guides show a 2K26 behaviour changed, a short "2K27 note" is added so we know which way the series is heading. The spec target stays 2K25/2K26.

Units: we work in metres and seconds. 1 ft = 0.3048 m. A regulation court is 28.65 m x 15.24 m (94 x 50 ft) and the rim is 3.05 m (10 ft) high.

---

## 0. Executive summary (design pillars pulled from 2K)

1. **Defense is held, not tapped.** Holding the left trigger (stance) is the default state. Almost every defensive verb is a modifier of that stance: shuffle, cutoff, bump, deny, post engage, box out.
2. **Contest quality is a continuous score, not a binary.** 2K computes coverage from distance, hand state, height, defender ratings and *timing*. In 2K25 it is weighted between the gather and the release. In 2K26 the score shrinks the shooter's timing window instead of only rolling a percentage.
3. **Physics-driven contact (2K26).** Collisions moved from canned paired animations to system-generated contact. Strength decides stonewalls, and the ball itself has collision with defenders' hands and bodies.
4. **Skill over canned outcomes (2K26).** Canned "pluck" steals are almost entirely off. Steals come from positioning and hand-side reads. Rebounds have a timing window with visible feedback.
5. **CPU difficulty = perception and reaction delays**, not just shooting percentages. 2K25 added this and 2K26 added ten more variables.

---

## 1. Control map (reference) → Hardwood Heat proposal

2K's defensive layout, cross-checked across three guides (SOURCED: https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox , https://www.magicgameworld.com/nba-2k26-defense-guide-steals-blocks-post-defense-matchups/ , https://hoopsgamers.com/nba-2k26-ultimate-defensive-guide):

| Action | 2K26 input (PS / Xbox) | Hardwood Heat action name | Our default binding (gamepad / keyboard) |
|---|---|---|---|
| Move | LS | Move | LS / WASD |
| Defensive stance (hold) | L2 / LT | **Lockstance** | LT / Shift |
| Sprint | R2 / RT | Burst | RT / Space-hold |
| Fast shuffle | hold L2+R2, move LS | **Quickslide** | LT+RT / Shift+Space |
| Crowd dribbler | hold L2, push LS toward handler | **Press-up** | LT + LS toward target |
| Steal (button) | Square / X | **Swipe** | X / J |
| Directional steal | flick RS L/R (2K25: only when stance is *released*) | **Hand Swipe** | RS flick L/R / Q,E |
| Hands up / contest | hold RS up | **Hands High** | RS up hold / K hold |
| Block | Triangle / Y | **Rise** | Y / I |
| Vertical contest | hold LS away from shooter + Triangle/Y | **Wall Up** | LS away + Y |
| Swat / chase-down block | hold R2 + Triangle/Y | **Hammer Rise** | RT + Y |
| Take charge | Circle / B | **Plant** | B / L |
| Player swap | X / A | Swap | A / Tab |
| Icon swap | R1 / RB | Pick Player | RB / 1-5 |
| Switch matchup (hold) | hold X / A on ball | **Trade** | A hold |
| Double team | L1 / LB (icon variant: L1 then icon) | **Pinch** | LB / G |
| Deny (hands out) | hold RS any direction near man | **Front Arm** | RS hold |
| Deny engage / off-ball bump | hold L2 near man / in his path | **Shadow** / **Route Bump** | LT near man |
| Post engage / push / pull chair | L2 near post man; L2+LS toward; tap Circle/B on contact | **Anchor**, **Lean**, **Give Way** | LT, LT+LS, B tap |
| Post entry steal | hold L2 + Square/X on entry pass | Front Pick | LT + X |
| Box out | hold L2 after shot, steer LS | **Seal** | LT after shot |
| Rebound | Triangle / Y after rim contact | **Board** | Y |
| Swim (vs box out) | flick LS L/R while being boxed out | **Slip** | LS flick |
| Dive for loose ball | mash Square / X | Dive | X mash |
| Intentional foul | Touch pad / View | Hack | Back / F |
| On-the-fly coaching | D-pad | **Bench Calls** | D-pad / F1-F4 |

Note: 2K binds rebound and block to the same button. Context decides which happens: the ball in flight toward the rim with a shooter in range means block, a ball off the rim means rebound. We copy that.

---

## 2. On-ball stance and lateral movement

### How it works in 2K
- Holding L2 puts the defender in a low stance that faces the ball handler and strafes. Guides say to hold it "almost the whole time" you guard the ball. (SOURCED: https://www.magicgameworld.com/nba-2k26-defense-guide-steals-blocks-post-defense-matchups/)
- L2+R2 gives a **fast shuffle**: faster lateral coverage without breaking the stance. Sprinting out of the stance (R2 alone) is faster but turns the hips, so the defender gets beaten more easily. (SOURCED: hoopsgamers controls guide)
- **Crowd dribbler**: L2 plus LS toward the handler closes the gap. Pressing up too close lets a quick handler blow by. (SOURCED: hoopsgamers ultimate defensive guide)
- Lateral speed comes from **Lateral Quickness, Perimeter Defense, Speed, Agility**, and from the motion style. NBA2KLab: motion style changes how fast defensive animations play, but Lateral Quickness and Perimeter Defense still set the defensive ceiling. (SOURCED: https://www.nba2klab.com/defensive-motion-styles)
- 2K26 raised overall game speed to reward faster reads. (SOURCED: https://nba.2k.com/2k26/courtside-report/gameplay/)
- 2K26 ProPLAY motion generates movement from real footage for defense and off-ball movement too. This gives the on-ball defender "more freedom of movement" alongside the new collision tech. (SOURCED: https://nba.2k.com/2k26/courtside-report/gameplay/)
- Stamina ("adrenaline") affects ratings situationally. Steal-mashing drains it. (SOURCED: magicgameworld defense guide)

### Numbers
| Quantity | Value | Tag |
|---|---|---|
| Top jog speed across 42 motion styles (5'9" guard) | 8.71 to 11.40 mph (3.89 to 5.10 m/s) | SOURCED https://www.nba2klab.com/speed-and-agility-2k26 |
| Top sprint speed | 10.58 to 12.51 mph (4.73 to 5.59 m/s) | SOURCED same |
| Fastest "launch", 0 to 2.5 ft (0.76 m) | 0.59 s jog, 0.58 s sprint | SOURCED same |
| Fastest vs slowest motion style speed gap | up to ~20% | SOURCED same |
| Stance slide speed as a fraction of the player's jog speed | 0.62 (normal), 0.80 (Quickslide) | ESTIMATED |
| Stance acceleration to full slide speed | 0.18 s (elite LQ) to 0.32 s (poor LQ) | ESTIMATED |
| Direction-reversal "plant" time (L↔R) | 0.10 s (99 LQ) to 0.24 s (40 LQ), linear in LQ | ESTIMATED |
| Turn-and-run penalty when sprint is pressed out of stance | 0.15 s hip-turn, during which lateral mirror is lost | ESTIMATED |
| Quickslide stamina drain | 2.5x normal stance drain | ESTIMATED |
| CPU slider defaults for Lateral Quickness and On-Ball Defense | 50 at All-Star+ (40 / 42 / 45 on Rookie / Semi-Pro / Pro for On-Ball D) | SOURCED (2K23 table, the latest full default table found) https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more |

### Version differences
- 2K25: added the right-stick cutoff system (section 3). Stance mostly carried over.
- 2K26: ProPLAY motion engine applied to defensive movement, faster game speed, and stance contact made physics-driven (section 4).

### Our version: **Lockstance**
- State machine: `Free` → (LT held, within 4.5 m of the handler or a man) → `Lockstance` → optional `Quickslide` (RT also held) → `Broken` (sprint without stance, or beaten by a move).
- In Lockstance the body faces the ball handler (or a point between man and ball when off-ball). Locomotion is strafe-only. The left stick maps to **lateral and depth offsets relative to the handler-to-rim line**, not to world space. This is what makes 2K defense feel "attached".
- Slide speed = `jogSpeed * 0.62 * lerp(0.85, 1.10, LQ/99)` (ESTIMATED). Quickslide multiplies by 1.29 and costs stamina.
- **Mirror assist**: with no stick input, the defender drifts to keep a 1.1 m cushion on the handler-to-rim line at 3 m/s max. The strength is a controller setting, "Stance Assist" (0–100, default 25). 2K exposes a similar "Defensive Assist Strength"; NBA2KLab recommends 15 for 2K27 (SOURCED https://www.nba2klab.com/nba2k-best-settings).
- Plant/reversal time comes from the table above. While planting, the defender cannot slide. This is the exploitable window for crossovers.
- Pressure distance has three bands set by the "On-Ball Cushion" team setting (see section 10): Back-off 1.6 m, Normal 1.1 m, Press 0.7 m (ESTIMATED). A closer band raises steal and bump chances and lowers the blow-by reaction time.

---

## 3. Cutoffs (lateral wall step)

### How it works in 2K
- 2K25 introduced a **defensive cutoff system**: while in stance, flick the right stick to slide-step laterally into the driving lane, the defensive mirror of offensive RS moves. A well-timed cutoff can stop a drive or make the handler fumble. (SOURCED: https://nba.2k.com/2k25/courtside-report/gameplay/)
- Cutoffs fire only while L2 is held. With L2 released, the same RS flick is a steal attempt. Cutoffs **cost no adrenaline/stamina**. Users can "create more jam-ups and fumbles" with them. (SOURCED, Mike Wang via https://www.nba2klab.com/nba-2k25-mike-wang-faqs)
- 2K27 note: a quick RS flick is a one-step cutoff, and **R2 + flick is a bigger, riskier lunging cutoff**. Cutoffs use Speed and Agility. A cutoff that forces a body-up drains the handler's adrenaline and can force a fumble or a picked-up dribble. (SOURCED: https://nba.2k.com/2k27/features/gameplay/ and https://games.gg/nba-2k27/guides/nba-2k27-defense-guide/)

### Numbers
| Quantity | Value | Tag |
|---|---|---|
| Cutoff step distance | 0.9 m (normal), 1.5 m (lunge, 2K27-style) | ESTIMATED |
| Cutoff duration | 0.22 s normal, 0.34 s lunge | ESTIMATED |
| Recovery (cannot cutoff again) | 0.35 s normal, 0.65 s lunge | ESTIMATED |
| "Good read" window: cutoff begins within this time of the handler committing to a drive direction | 0–200 ms gives a Jam outcome, 200–350 ms gives a Body-up, >350 ms or wrong direction gives a Blow-by | ESTIMATED |
| Fumble chance on a Jam outcome | 8% base + (PerD − BallHandle)*0.4%, clamp 2–30% | ESTIMATED |
| Stamina cost | 0 (copying 2K25) | SOURCED principle (2K25 Wang) |

### Our version: **Wall Step** (normal) and **Lunge Wall** (with Burst)
- Input: Lockstance held + RS flick left/right. Without Lockstance, an RS flick is a Hand Swipe (section 6). This matches 2K's split.
- The resolution compares the step's arrival point against the handler's projected path 0.3 s ahead. If the defender's capsule overlaps the path, the Contact Resolver (section 4) runs with a "set feet" bonus (+15 resolver score). If it misses, the defender is out of position: a Lunge Wall leaves a 0.65 s recovery, which is the risk.
- Wrong-direction cutoff against a crossover: the defender enters a stumble and the **Ankle Check** (copying the 2K27 skill-based ankle-breaker idea) rolls a 25% fall chance scaled by the handler's Ball Handle vs. the defender's Agility (ESTIMATED).

---

## 4. Body-ups, bumps and collision physics

### How it works in 2K
- **2K26**: player-to-player collisions are produced by a **system-driven tech, not scripted mocap pairs**, which 2K says is more reliable. With ProPLAY motion this gives both handler and defender more freedom. The marketing line is about playing "with physicality". (SOURCED: https://nba.2k.com/2k26/courtside-report/gameplay/)
- **Strength** sets the chance of stonewalling a handler on a drive body-up. (SOURCED, Mike Wang via https://www.nba2klab.com/nba-2k26-mike-wang-faqs)
- Interior defense was revamped in 2K26 so **strong mid-air body bumps on finishers are easier to land**, and bigs feel more physical in the paint. (SOURCED: 2K26 courtside report)
- Bigs stumble when heavily contested under the rim, and handlers are briefly stunned after being poked. Both create 50/50 balls. (SOURCED: 2K26 Mike Wang FAQ page)
- Patch 2K26 v2.0: "several improvements to body-ups for better reliability" and **more reliable ball collision detection when dribbling into defenders** and during blitz steals. v2.1 rolled ball-collision sensitivity on *escape dribbles* back to pre-2.0 levels but kept the better responsiveness for well-timed steals. (SOURCED: https://nba.2k.com/2k26/patch-updates/)
- Offensive counter, 2K26: the handler taps L2 for **Quick Protect**, which shields the ball, counters a reach, and can **pin the defender on the handler's hip** ("defender jail"). (SOURCED: 2K26 courtside report)
- **Off-ball bump**: hold L2 while in a cutter's path to bump them off their route. (SOURCED: hoopsgamers controls guide)
- 2K25 difficulty scaling: lower AI levels have **on-ball defensive delays** and **more body-up wins for the offense** (easier blow-bys). (SOURCED: https://nba.2k.com/2k25/courtside-report/gameplay/)
- 2K25 patch 4.0: a defender trailing a dunker can no longer bump him from behind to cancel a skill dunk into a layup. (SOURCED: https://dexerto.com/nba-2k/nba-2k25-update-4-0-patch-notes-season-4-changes-explained-3023888)
- 2K25 v2.0: face-down shot landings only trigger when hit **from behind**, and catch collisions were retuned. (SOURCED: https://nba.2k.com/2k25/patch-updates/)
- Slider: **Body-Up Sensitivity**, 0–100. 2K23 CPU defaults were 50 at most levels and 80 at All-Star; the user default is 50 everywhere. (SOURCED, 2K23 table: hoopsgamers sliders page)
- 2K27 note: there is a new collision system where riding a driver's hip "holds up", and missed reaches pull the defender out of stance. (SOURCED: games.gg 2K27 defense guide)

### Numbers
| Quantity | Value | Tag |
|---|---|---|
| Player collision capsule radius | 0.30 m (guards) to 0.38 m (bigs), from listed width/weight | ESTIMATED |
| Contact trigger | capsule overlap with closing speed > 0.6 m/s | ESTIMATED |
| Stonewall threshold | resolver score ≥ +25 | ESTIMATED |
| Bump-and-continue (handler slowed) | −10 to +25, handler speed × 0.45 for 0.35 s | ESTIMATED |
| Blow-by | < −10, defender stumbles 0.4 s | ESTIMATED |
| Hip-ride ("jail") duration | up to 1.2 s while the handler holds the protect input | ESTIMATED |
| Stamina drain on handler per body-up | 6% of bar (Jam: 10%) | ESTIMATED |

### Our version: **Contact Resolver**, **Hip Lock** and **Route Bump**
Resolver score (all terms ESTIMATED, start here and tune):
```
score = 0.9*(DefStrength - OffStrength)
      + 0.6*(DefPerD     - OffBallHandle) * (onBall ? 1 : 0)
      + 25 * setFeet            // defender was stationary or finished a Wall Step >= 0.12 s before contact
      - 30 * hipBeaten          // contact point behind defender's shoulder line
      + 0.25*(DefWeightKg - OffWeightKg)
      - 0.15*(OffSpeedAtContact_mps*10)  // momentum
      + difficultyBias          // CPU-on-defense: Rookie -20 ... Legend +10
      + noise(N(0, 8))
```
- Outcomes: Stonewall, Bump, Blow-by, plus foul checks (section 12). A defender moving *into* the driver's path when contact happens (velocity toward the driver > 1.0 m/s) raises blocking-foul risk. A set defender raises charge risk.
- **Hip Lock** (offense counter, our Quick Protect equivalent): the handler presses Protect. If a Swipe lands within 250 ms after, it is negated (ESTIMATED window), and on a drive the defender's capsule is attached to the handler's hip. The defender escapes by reversing direction (costs 0.3 s).
- **Route Bump** (off-ball): LT near a cutter in his path. The resolver runs with the onBall term at zero. On a win the cutter's path is delayed by 0.4–0.7 s.
- **Air Bump** (2K26 interior revamp): when a finisher's takeoff point is within 1.2 m of a set defender who presses Rise or Wall Up, a mid-air contact event fires. It applies a layup-window shrink (section 5) instead of a foul, unless the defender's horizontal velocity toward the shooter is > 1.5 m/s.

---

## 5. Contesting shots and how contest is measured

### How it works in 2K
- **Hands up**: hold RS up. A shot contest happens automatically when the shooter rises near you. **2K25 patch 3.0** changed RS defense to *only* do hands-up. It no longer jumps to contest layups or tries strips. (SOURCED, patch summary via search of https://www.destructoid.com/nba-2k25-update-3-0-patch-notes/; the page itself returned 403, so treat as secondary-sourced.)
- **Jump contest**: press Triangle/Y. **Vertical contest** = LS away from the shooter + Y, the no-foul option at the rim. (SOURCED: hoopsgamers ultimate defensive guide)
- **2K25 contest system**: coverage uses a **dynamic weighting** of how much the defense mattered at the shot's *start* versus its *release*. Perimeter D, Interior D and **height differential** weigh more than before. (SOURCED: 2K25 courtside report.) Mike Wang: height and Int/Per D matter "much more" in contest calculation, and **user-controlled defenders get a slight contest-score boost** over AI teammates. (SOURCED: 2K25 Mike Wang FAQ)
- 2K25 v2.0: more reliable coverage scores for perimeter and interior; **hand-down no longer counts as "Tight"**; open shots slightly buffed. (SOURCED: 2K25 patch page)
- 2K25 v4.0: the "Light Pressure" feedback tier was split into **Weak / Moderate / Strong**. (SOURCED: dexerto 2K25 4.0)
- **2K26**: hands-up, no-jump and jumping contests were rebalanced toward real shot impact. Coverage % is shown in full shot feedback. A defender who **jumps early and lands as the shot releases loses most of his impact**, even up close and in the paint too. **Layup/dunk timing windows shrink dynamically with the contest.** (SOURCED: 2K26 Mike Wang FAQ)
- 2K26 makes "green or miss" universal and keeps layup timing always on. On higher difficulty only excellent timing scores. The contest therefore acts mainly by **shrinking the shooter's green window**. NBA2KLab: well-positioned, well-timed contests narrow the window "even further". (SOURCED: 2K26 courtside report; https://www.nba2klab.com/videos/2k26-jumpshot-contest-gameplay-update)
- 2K26 v2.0: reduced **"ghost contests"**, where coverage was too high when the defender was not actively contesting. (SOURCED: 2K26 patch page)
- A 2K26 patch "slightly reduced the impact of height mismatches" and buffed strong, well-timed contests. (SOURCED: NBA2KLab contest-update video page above)
- Post fades and hooks use different contest logic, weighted more to shooter timing. Hand-up or jump still helps. (SOURCED: 2K25 Mike Wang FAQ)
- 2K27 note: RS **up** = aggressive hands-up with auto jump-contest and verticality; RS **down** = conservative hands-up that avoids fouls. Feedback has 8 colour tiers and a "defensive impact" arc under the shooter. (SOURCED: https://nba.2k.com/2k27/features/gameplay/)

### Numbers (NBA2KLab Challenger test, 2K26, HoF difficulty, 75 PerD / 75 Block defender vs 92 3PT shooter)
SOURCED: https://www.nba2klab.com/badges-2k26/challenger

| Condition | Make % |
|---|---|
| Wide open, no badge | 58.13 |
| Light contest (5–10% coverage), Bronze → Legend | 44.96 / 42.42 / 39.79 / 36.75 / 33.33 |
| Heavy contest (20–40% coverage), Bronze → Legend | 26.71 / 23.79 / 21.08 / 18.83 / 16.67 |

Takeaways: the coverage bands are **light ≈ 5–10%, heavy ≈ 20–40%**. A defensive skill boost cuts makes by about 2–3 percentage points per tier. Higher PerD/Block with hands up added "only a slight boost, if any", so most of the contest comes from positioning and timing.

Height test (NBA2KLab, 2K26, >1,000 shots, HoF): a 7'4" defender with hands up, close, against a 7'4" shooter averaged an **81% contest**. Before the patch no height averaged a double-digit contest from farther out; after it 6'9"–6'11" did. (SOURCED: https://www.nba2klab.com/videos/2k26-jumpshot-contest-gameplay-update)

Slider defaults (2K23 table, latest complete set found; the structure persists in 2K25/26): Shot Coverage Impact 50; Jump Shot Defense Strength (Gather) and (Release), Layup Defense Strength: CPU 70/65/60/50/50/50 and user 30/35/40/50/50/50 from Rookie to HoF; CPU Contest Shots tendency 25/30/35/45/50/50. (SOURCED: hoopsgamers 2K23 sliders page)

### Our version: **Pressure Score** (0–100%) with a **Closeout Read** feedback ring
Compute two samples per shot, **Gather** (t_g = shot start) and **Release** (t_r):
```
P(t) = base(dist, angle) * hand(state) * height(dh) * rating(PerD or IntD) * jumpPhase(t)
  base:   1.0 at <=0.6 m, linear to 0 at 2.4 m (jumper) / 1.6 m (layup), ESTIMATED
  angle:  1.0 if defender inside a 60-degree cone from shooter toward rim, 0.5 at 90 degrees, 0.15 behind, ESTIMATED
  hand:   down 0.25 (never above "Light"), up 1.0, jump 1.25, ESTIMATED (mirrors 2K25 v2.0 "hand down not tight")
  height: 1 + 0.035 * clamp(defH_in - shooterH_in + wingspan_delta_in*0.5, -8, +8), ESTIMATED
  rating: 0.85 + 0.30*(rating/99), ESTIMATED (deliberately small, matching NBA2KLab's "slight boost")
  jumpPhase: 1.0 if defender airborne within +/-120 ms of release; falls to 0.25 if he landed > 80 ms before release (early jumper), ESTIMATED
Pressure = w_g*P(t_g) + w_r*P(t_r)
  w_r = clamp(0.5 + 0.5*closingSpeed_mps/3.0, 0.5, 0.9); w_g = 1 - w_r   // dynamic weighting, ESTIMATED
Ghost guard: if defender's hand state is down AND he is not moving toward shooter, cap Pressure at 8%.
User-controlled defender: x1.05 (2K25 behaviour).
```
**Applying it** (2K26 model, ESTIMATED):
- Timing window: `window_ms = openWindow_ms * (1 - 0.75*Pressure)`. For example, a 40 ms open window drops to 28 ms at 40% Pressure. Shot-window base sizes live in the shooting doc.
- Pressure also adds a make-chance multiplier for non-perfect releases: `1 - 0.9*Pressure`.
- Calibration target: a 92-rated shooter at HoF hits about 58% wide open, about 45% at 5–10% Pressure and about 25% at 20–40% (from the NBA2KLab table).
- Feedback tiers, our own names and colours: **Clean** (<3%), **Brushed** (3–10%), **Bothered** (10–20%), **Crowded** (20–40%), **Buried** (>40%). Shown in post-shot feedback as text with a thin ring on the floor. We do not use 2K's arc art or colour scheme.
- **Wall Up** (vertical contest): Pressure ×1.15 at the rim and the shooting-foul roll is suppressed unless horizontal velocity > 1.0 m/s.
- Two input modes, copying the 2K27 split: RS up = aggressive Hands High (auto hop-contest on jumpers, +foul risk); RS down = **Soft Hands** (no jump, foul-safe, Pressure ×0.85).

---

## 6. Steals (on-ball, lane, blitz, strips)

### How it works in 2K
- Square/X is the generic steal. An RS flick left/right swipes with that hand. Guides agree that swiping with the **hand nearer the ball** works better, and that pointing LS *away* from the swipe direction cuts the lunge or slide. (SOURCED: magicgameworld defense guide)
- Timing cues from guides: go when the handler switches hands, hesitates or spins, or when the ball is exposed. Mashing causes **reach-in fouls, gets you beaten, and drains stamina**. (SOURCED: hoopsgamers and magicgameworld guides)
- **2K26**: on-ball steal targeting and animations reward positioning and anticipation. **Canned pluck-steal animations are "almost entirely disabled"**, but a high Steal rating still matters for on-ball and blitz steals. Handlers are **briefly stunned after being poked**. Pass interceptions are roughly as effective as in 2K25. Posting up far from the rim makes the ball much easier to steal. (SOURCED: 2K26 Mike Wang FAQ)
- 2K26: the handler's Quick Protect can counter a reach if he reacts fast enough. (SOURCED: 2K26 courtside report)
- 2K25 v2.0 reduced **pass-steal** effectiveness (SOURCED: 2K25 patch page). 2K25 3.0 reduced **bump steals right after a change of possession** and slightly lengthened handler "stuns" after successful steals. (SOURCED: patch summary from search results; the destructoid page returned 403.)
- 2K27 note: bigs with low Steal can no longer rely on cheap bump steals. Handlers can lose control and still recover. Reaching is punished harder because a missed swipe breaks stance. (SOURCED: 2K27 gameplay page; games.gg 2K27 guide)
- Lane steals: stand between passer and receiver and press Steal. Don't hold L2 while jumping the lane. Sprint to reach it. Pass IQ of the passer decides how often bait works. (SOURCED: magicgameworld)
- Strips on layups belong to the on-ball steal skill set. (SOURCED: https://www.nba2klab.com/nba-2k26/badge-descriptions)

### Numbers
| Quantity | Value | Tag |
|---|---|---|
| Lane-steal success rate, Steal 70 vs 60 | about +6 points | SOURCED https://www.nba2klab.com/badges-2k26/interceptor |
| Max vs min wingspan on lane steals | about +2 points | SOURCED same |
| Lane-steal skill boost, first tier vs none | about +10 points, miss rate about halved; then about +5 per tier, tapering at the top | SOURCED same |
| Lane-steal rate at top tiers (Steal 94 / 98) | 68% / 73%, 0% miss | SOURCED same |
| Steal Success slider default | 50 user; CPU 40/45/50/50/50/50 (R→HoF) | SOURCED (2K23 table) |
| Reaching Foul Frequency default | 30/35/40/60/70/70 (R→HoF) | SOURCED (2K23 table) |
| CPU "Go for On-Ball Steals" / "Play Passing Lanes" tendency default | 50 | SOURCED (2K23 table) |
| Swipe active frames (hand hitbox live) | 120 ms, starting 80 ms after input | ESTIMATED |
| Swipe recovery (no stance) | 380 ms; missed swipe = +150 ms and the defender drops out of Lockstance | ESTIMATED (2K27 direction) |
| Handler stun after poke | 250 ms (dribble frozen, speed ×0.4) | ESTIMATED |
| Swipe cooldown anti-mash | 3rd swipe inside 1.5 s → foul chance ×2 | ESTIMATED |

### Our version: **Swipe** (button), **Hand Swipe** (RS), **Lane Jump**, **Rip** (strip)
Success model (ESTIMATED):
```
P_clean = base_exposure * handSide * timing * rating * protectPenalty
  base_exposure: 0.04 ball tucked (protect/hip lock), 0.10 normal dribble, 0.28 crossover/hand-switch in-flight,
                 0.35 hesitation/size-up apex, 0.45 behind-back/spin exposure frames
  handSide: 1.3 if swiping hand is nearer the ball, 0.6 otherwise (2K guides)
  timing: 1.0 if hitbox overlaps ball during exposure frames, else 0.3
  rating: 0.6 + 0.8*(Steal/99) - 0.4*(BallHandle-50)/99
  protectPenalty: 0 if handler pressed Protect within 250 ms before contact (counter)
P_foul  = 0.03 + 0.25*(1 - timing) + 0.12*(reachingBehindOrAcrossBody) + mashPenalty, scaled by Reaching Foul slider/50
Outcome tree: clean steal -> poke (loose ball, 50/50 scramble) -> nothing -> foul
  poke share of "success" = 55% when Steal < 75, 35% when >= 85 (high steal = cleaner possession)
```
- **No canned plucks**. A steal only happens when the hand hitbox physically meets the ball's collision sphere (radius 0.12 m). This is the 2K26 direction.
- **Lane Jump**: when a pass is thrown, any defender within a 1.2 m corridor of the pass line who presses Swipe rolls `P = 0.25 + 0.5*(Steal/99) + 0.08*tier`, minus 0.15 for bounce passes. Calibrate so a 98-Steal top-tier defender lands about 73% of in-lane attempts (2KLab).
- **Possession-change guard**: bump steals are disabled for 1.0 s after a change of possession (copying 2K25 3.0).

---

## 7. Blocks and goaltending

### How it works in 2K
- Triangle/Y is block. Time it to the **peak of the shot**, or the ball's entry into a blockable window, not just because the attacker reached the paint. Jumping early gets you faked out. (SOURCED: hoopsgamers ultimate guide; games.gg 2K27 guide)
- **Swat / chase-down** (R2 + Y): aggressive and spectacular. Proximity matters, otherwise it plays as a contest. (SOURCED: hoopsgamers ultimate guide; https://www.videogamer.com/?p=203508 2K23 guide on proximity)
- **Vertical contest** (LS away + Y) is the safe, low-foul option at the rim. Jumping *forward* draws fouls. (SOURCED: hoopsgamers ultimate guide; games.gg 2K27 guide)
- Guides note an RNG element: perfect timing can still miss and bad timing can occasionally block. (SOURCED: search summary of https://brisk5412.blogspot.com/2026/03/master-defensive-techniques-in-nba-2k26.html, low-authority)
- 2K26: interior defense revamp (air bumps), bigs stumble when heavily contested under the rim, and layup timing is always on, so rim contests also shrink the layup window. (SOURCED: courtside report; Mike Wang FAQ)
- Rim-protection skill improves blocks and contests at the rim. A separate leap skill boosts a defender's speed and vertical on block attempts. (SOURCED: https://www.nba2klab.com/nba-2k26/badge-descriptions)
- Block-related sliders: Blocking (attribute) CPU 10/20/40/50/50/50, user 50. (SOURCED: 2K23 table)
- Goaltending: 2K enforces real NBA rules (the ball touched on its downward flight above the rim, or touching the backboard after release, or in the cylinder). No 2K-specific numbers were found. We implement the rule directly (ESTIMATED / rulebook).

### Numbers
| Quantity | Value | Tag |
|---|---|---|
| Block hand hitbox active window | 160 ms around the jump apex | ESTIMATED |
| "Good timing" window: defender apex within ±90 ms of the ball passing the defender's max reach height (jumpers) / of release (layups) | ±90 ms gives full chance; ±90–180 ms ×0.45; else contest only | ESTIMATED |
| Block chance at good timing | `0.10 + 0.55*(Block/99) + 0.04*(reachAdv_in)`, × shotType (layup 1.0, dunk 0.55, jumper 0.35, floater 0.8) | ESTIMATED |
| Max reach (standing) | height × 1.33; jump adds Vertical/99 × 0.9 m | ESTIMATED (real-world anthropometry) |
| Chase-down: must be within 1.5 m behind and closing > 1.0 m/s | | ESTIMATED |
| Goaltend check | ball vz < 0 AND ball center above 3.05 m AND horizontal distance to rim center < 1.6 m, OR ball in cylinder (r = 0.23 m above rim), OR backboard touched after release then defender touch | ESTIMATED (rule-derived) |
| Block-foul chance | `0.04 + 0.30*clamp(horizVelTowardShooter_mps/3,0,1) + 0.10*(bodyOverlap)` × Shooting Foul slider/50 | ESTIMATED |

### Our version: **Rise**, **Hammer Rise** (chase-down / swat), **Wall Up** (vertical)
- Outcomes: Clean block (ball keeps momentum, with a "pin" variant against the backboard if `vz` ≤ 0 and below rim height), Tip (deflection, 50/50 ball), Contest only (Pressure, section 5), Foul, Goaltend.
- Swat direction follows LS at the moment of the block. Hammer Rise launches the ball 2–3x faster, and out of bounds more often.
- Air Bump from section 4 applies when a Rise or Wall Up overlaps the finisher's body. It shrinks the layup window by 35% instead of fouling (2K26 interior revamp).

---

## 8. Post defense

### How it works in 2K (2K26)
- Hold L2 near a post player to **engage**. L2 + LS toward him **pushes**. **Tap Circle/B on contact to "pull the chair"**, so the attacker stumbles and may lose the ball (L2 + RS in the push direction is listed as an alternative). L2 + RS gives transitions and fighting for position. L2 + Square on the entry pass is an entry steal. LS away disengages. (SOURCED: hoopsgamers controls guide; Mike Wang via 2K26 FAQ)
- Posting far from the rim makes the ball much easier to steal, to stop the "L2 post trap" exploit. (SOURCED: 2K26 Mike Wang FAQ)
- A post-defense skill improves defense against post moves with a higher strip chance. (SOURCED: 2K26 badge descriptions)

### Our version: **Anchor** (engage), **Lean** (push), **Give Way** (pull chair), **Front Pick** (entry steal)
- Anchor uses the Contact Resolver every 0.25 s while backed down. Each attacker "win" moves the pair 0.25 m toward the rim (ESTIMATED).
- Give Way: tap within 200 ms of an attacker push impulse (ESTIMATED). Success = 45% + 0.4×(IntD − PostCtrl)%. The attacker stumbles for 0.6 s with a 20% ball-loss chance. A mistimed tap lets the attacker gain 0.6 m free.
- Ball exposure for post steals scales with the distance from the rim: ×1.0 inside 3 m, ×2.0 beyond 5 m (ESTIMATED, mirrors the 2K26 fix).

---

## 9. Off-ball and help defense (user controls and AI logic)

### How it works in 2K
User-side tools (SOURCED: hoopsgamers guides):
- **Deny**: hold RS toward an opponent ("hands out") or L2 near a perimeter man ("deny engage").
- **Switch request**: hold X/A while guarding someone; the AI teammate swaps.
- **Matchup changes**: R1 + hold a teammate icon. The change persists; 2K25 v2.0 fixed manual matchups resetting after timeouts. (SOURCED: 2K25 patch page)
- **Double team**: L1 for a quick double, or L1 + icon to pick the doubler.
- Mike Wang: no explicit penalty for playing off-ball, but manually defending the ball has clear advantages. (SOURCED: 2K25 FAQ)

AI help logic:
- 2K25: help logic rebuilt for **better pursuit angles and rotations**; double-team reactions prioritise spacing; the AI spacing engine uses **20+ dynamic floor locations** to decide help, doubles and rotations. AI teammates have **rating-based perception delays**, so they give up driving lanes more than a good user would. (SOURCED: 2K25 courtside report; 2K25 Mike Wang FAQ)
- 2K26: help **scales with the off-ball pressure setting and the ball's position relative to the basket**. As the ball nears the rim, defenders feel its "gravity", collapse on the paint, then recover to shooters. Double-team logic tracks moving targets and anticipates dangerous players. Screen navigation picks over/under/through routes according to strategy. (SOURCED: 2K26 courtside report)
- 2K27 note: rotations are more fluid instead of rigid spots; switching logic recognises twice as many defender types. (SOURCED: 2K27 gameplay page)
- Slider: **Help Defense Strength**, default 50 at all difficulties (2K23 table, SOURCED). Community sim sets for 2K26 use 53–75 (SOURCED: search summary of OS forum slider threads, e.g. https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/nba-2k-basketball-sliders/26863707-stumpy-s-nba-2k26-cpuvcpu-simulation-sliders).

### Our version: **Gravity Help** AI plus **Front Arm** / **Trade** / **Pinch** user tools
Help model (ESTIMATED):
```
For each off-ball defender d guarding man m:
  ballThreat = clamp(1 - distBallToRim/7.5 m, 0, 1)            // "gravity" grows as ball nears rim
  manThreat  = m.shootingThreat(spot) * (1 - distManToBall/12 m)
  helpWeight = ballThreat * helpSetting * (1 - manThreat) * awareness(d)
  target = lerp(denyPoint(m), helpPoint(ball, rim), helpWeight)
  reactionDelay = lerp(450 ms, 120 ms, DefIQ/99) + difficultyDelay
Recover trigger: ball leaves the paint OR pass thrown -> closeout to m at Burst speed, with "closeout brake" 1.2 m out
Floor anchors: 24 spacing nodes (corners, wings, slots, elbows, short corners, dunker spots, top) used as help/rotation targets
```
- **Trade** (switch) happens instantly if both defenders are within 2.5 m. Otherwise it is queued for the next screen.
- **Pinch** (double) sends the nearest non-critical defender, scored by distance and the shooting threat of the man he leaves. The others rotate one "node" toward the ball (sink-and-fill).
- AI perception delay is applied per defender and per event: drive start, pass release, cut start. This is the main difficulty lever (section 13).

---

## 10. Pick-and-roll and team defensive settings

### How it works in 2K
2K exposes per-player or team **defensive settings** in the gameplan/pause menu, plus on-the-fly D-pad calls. Setting names and options, collated from guides (SOURCED: https://itemlevel.net/nba-2k23-best-defensive-settings-guide/ , https://vortexgaming.io/en/postdetail/714419 , https://steamcommunity.com/app/2878980/discussions/0/4629230764944283204):

| 2K setting | Options seen | Notes |
|---|---|---|
| On-Ball Pressure | Moderate / Tight / Smother (+ Auto) | Smother is easier to blow by; Moderate allows shots |
| Off-Ball Pressure | Gap / Moderate / Tight / Deny Ball | Deny invites backdoor cuts |
| On-Ball Screen (and a Center variant) | Automatic / Go Over / Go Under / Switch / ICE | ICE only engaged when the ball is clearly on a side of the floor, not in the middle quarter (2K25 test, SOURCED via search summary of https://operationsports.com/nba-2k25-defensive-settings-mostly-working-right-post-patch, page itself 403) |
| Hedge (and a Center variant) | Automatic / No Hedge / Soft Hedge / Hard Hedge / Catch Hedge | Hard hedge is a "soft switch"; the hedger recovers to the screener |
| Stay Attached | Yes/No/Always | keeps defenders on their man through screens |
| Off-Ball Screen | Go Over / Go Under / Auto | |
| Force Direction | Auto / Middle / Baseline | |
| Double Team Perimeter / Post | Manual / Auto variants | |
| Switch Rules Off Ball | Auto / … | |
| Pre-Rotate | Yes / No | |
| Screen / Drive / Cutter Help Rules | Automatic / Help in No Rotation / No Help | No Help stops corner threes being left open |

- Community reliability findings: 2K25 settings "mostly" do what they say after patches (SOURCED: OS article title/summary). A 2K23 community collection found Go Over/Under reliable, ICE rarely triggered, and Switch inconsistent; on-the-fly calls needed auto play-calling on (SOURCED: search summary of https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/927089-nba-2k23-off-def-settings-knowledge-collection).
- 2K26 adds AI screen navigation that picks over/under/through routes according to strategy. (SOURCED: 2K26 courtside report)

### Our version: **Screen Calls** (team strategy) and **Bench Calls** (on-the-fly)
We use generic basketball coverage vocabulary, which nobody owns, and our own menu layout. Coverages:

| Our coverage | Ball defender | Screener's defender | Trigger geometry (ESTIMATED) |
|---|---|---|---|
| **Chase** (over) | trails over the screen on the handler's hip | sits at the level of the screen 1.5 m back, recovers when the handler turns the corner | default for shooters ≥ 80 3PT |
| **Duck** (under) | goes under both bodies | stays at the screen | default for non-shooters |
| **Flip** (switch) | swaps instantly | swaps instantly | allowed if height difference < 10 cm or "Switch All" set |
| **Sideline Push** (ICE) | jumps the screen side and pushes toward the sideline | drops to the elbow-block area on the sideline side | only when ball x is > 3.8 m from the court midline (outer quarters), mirroring 2K's behaviour |
| **Show** (soft hedge) | over | steps out 1.0 m for 0.6 s, then recovers | |
| **Jump Out** (hard hedge) | over | steps out 2.0 m for 0.9 s, then recovers to the roller | |
| **Swarm** (trap / blitz) | over | traps until the handler gives up the dribble or passes; low man tags the roller | |
| **Sink** (drop) | over | stays 3–4 m back at the free-throw line or below | |

- Per-player overrides plus team default, and a **Help Rule** setting (Full Help / Help-No-Rotate / Stay Home). Pressure, Force Direction and Stay Attached work as in 2K.
- Bench Calls: D-pad opens a 4-slot radial for quick switching of coverage, pressure, help rule and double target.
- Coverage reliability is a design goal. We log every screen event (coverage requested vs. executed) so we can fix the "label vs. actual" gap that 2K players complain about.

---

## 11. Rebounding (box out, positioning, timing)

### How it works in 2K
- **Box out**: hold L2 near an opponent after the shot and steer with LS. **Swim**: the boxed-out player flicks LS left/right. **Rebound**: Y after the ball hits the rim. (SOURCED: hoopsgamers controls guide)
- **2K26 rebound timing**: the ideal jump is **just before the ball's final bounce off the rim**. **Higher rebounding ratings make the timing easier**, and a well-timed jump is shown by a **green indicator flashing under the player's feet**. (SOURCED: 2K26 courtside report)
- Mike Wang: core rebounding mechanics are unchanged; the indicator is there to teach timing. You can rebound without a perfect press. If two players both time it well, **positioning, ratings and height decide**. Perfect timing often can't overcome a much bigger player, unless the big makes no effort. Putback dunks have their own timing that isn't tied to the meter. (SOURCED: 2K26 Mike Wang FAQ)
- **Boxout Assist Strength** controller setting (0–100) sets how strongly the player is pulled into a box-out. High is magnetic, low is manual. Reported default 50; NBA2KLab recommends 0 for 2K27; Operation Sports suggests below 50 for bigs and above 50 for smalls. (SOURCED: https://www.magicgameworld.com/nba-2k26-how-to-adjust-boxout-assist-strength/ ; https://www.nba2klab.com/nba2k-best-settings ; search summary of operationsports "best boxout assist setting")
- 2K25 patch 4.0: rim bounce physics made more realistic, with fewer excessively long rebounds. (SOURCED: dexerto 2K25 4.0)
- Skills: a box-out skill (better box-outs and position) and a chase skill (can track rebounds from farther away). (SOURCED: 2K26 badge descriptions)
- Team setting "Crash the Glass" sends more players to the boards. (SOURCED: https://www.magicgameworld.com/nba-2k26-rebounding-guide-top-15-tips-for-dominating-the-boards/)
- Sliders: Offensive/Defensive Rebounding CPU 30/35/40/50/50/50, user 50; Over the Back Foul Frequency 30/35/40/50/50/50. (SOURCED: 2K23 table)
- 2K27 note: one rebound ability shows where a miss will land. Guides describe rebound timing as "totally different" from 2K26 (SOURCED: search summary of https://timesaver.gg/blog/nba-2k27-how-to-rebound). We stick to the 2K26 model.

### Numbers
| Quantity | Value | Tag |
|---|---|---|
| Ideal jump moment | just before the ball's final rim bounce | SOURCED (2K26 courtside) |
| Perfect window width | 70 ms (40 Reb) → 180 ms (99 Reb), centred 120 ms before predicted final-bounce time | ESTIMATED |
| Good (non-perfect) window | ±2.2× perfect width | ESTIMATED |
| Rebound "claim radius" around ball at catch height | 0.9 m base; chase skill +0.3/+0.6/+0.9 m by tier | ESTIMATED |
| Box-out seal: the boxing player holds position against pushes if resolver ≥ 0; push-back speed 0.6 m/s | | ESTIMATED |
| Swim success | 30% + 0.5×(OffReb − DefStrength)%, 0.35 s animation | ESTIMATED |
| Long-rebound share | 3PT misses: 55% land > 3 m from rim; midrange 30%; rim attempts 12% | ESTIMATED (tune to real NBA ranges) |

### Our version: **Board Read** (timing cue) + **Seal** (box out) + **Slip** (swim)
Resolution when two or more players contest the same ball (ESTIMATED):
```
score_i = 40*timingQuality_i (perfect=1, good=0.6, miss=0.15, noJump=0)
        + 0.35*Reb_i + 0.20*Vertical_i
        + 6*(reachAtApex_i - maxReachAtApex_all)/0.1m   // height/reach dominates ties
        + 15*insidePosition_i  (1 if between ball landing spot and opponent)
        + 10*sealActive_i
        - 12*overTheBackContact_i (also rolls Over-the-Back foul)
winner = argmax(score + N(0,6)); runner-up within 5 points -> tip/50-50 ball
```
- This matches the 2K26 rule that timing helps, but size plus position wins ties.
- Feedback is a short pulse ring at the player's feet. We pick our own colour language and shape (not 2K's green bar).
- Seal assist setting: "Seal Pull" 0–100, default 40 (ESTIMATED; our default is lower than 2K's reported 50 because the competitive community turns it down).

---

## 12. Fouls (reaching, blocking, charging, shooting, loose ball, over the back)

### How it works in 2K
- Foul types with separate frequency sliders: **Over the Back, Charging, Blocking, Reaching, Shooting, Loose Ball, Illegal Screen**. (SOURCED: 2K23 slider table)
- Default frequencies (R / SP / P / AS / SS / HoF, same for user and CPU): Over the Back 30/35/40/50/50/50; Charging 20/25/30/40/50/50; Blocking 20/25/30/40/50/50; **Reaching 30/35/40/60/70/70**; **Shooting 30/40/50/90/90/90**; Loose Ball 30/35/40/50/60/60; Illegal Screen 50 everywhere. (SOURCED: hoopsgamers 2K23 sliders page.) Contact-shot frequency sliders exist too (Driving Contact Shot Frequency CPU 35→50, user 65→50).
- Behaviour from guides: mashing steal causes reach-ins; jumping forward to block causes fouls, while vertical contests avoid them; sprinting into closeouts causes fouls; verticality in the paint can draw an offensive foul. (SOURCED: hoopsgamers ultimate guide; games.gg 2K27 guide)
- Take charge: Circle/B. In older entries a held press is a charge and a double-tap is a flop. (SOURCED: hoopsgamers controls guide; https://www.digitaltrends.com/gaming/nba-2k19-defense-guide/ for the hold/double-tap detail, old version)
- Intentional foul: touch pad / View. (SOURCED: hoopsgamers controls guide)
- 2K26 v2.0: CPU intentional fouls no longer count toward the player penalty in Starting 5. (SOURCED: 2K26 patch page)

### Our version: **Whistle Model**
Each contact event produces a foul probability. Each foul type is scaled by its slider (default 50 = ×1.0, linear 0–100 → ×0–2):
```
Reach (on-ball swipe):     P = 0.03 + 0.25*(1-timing) + 0.12*acrossBody + 0.10*mash
Shooting (contest/block):  P = 0.04 + 0.30*horizVelTowardShooter/3 + 0.15*bodyOverlapAtRelease - 0.03*(WallUp?1:0)
Blocking vs Charge (drive contact, defender in path):
   if defender setFeet >= 0.25 s AND outside restricted arc (1.22 m from rim center) AND torso square:
        Charge P = 0.55 + 0.25*(DefTakeCharge/99) - 0.20*(offender in air when defender arrived)
   else Blocking P = 0.35 + 0.30*defVelIntoPath/2
   else no-call (incidental) remainder
Over the back:             P = 0.25 when rebounder's torso contacts sealed player's back from behind
Loose ball:                P = 0.08 per collision in a scramble
Illegal screen:            P = 0.12 if screener's feet moving > 0.4 m/s at contact
```
All coefficients are ESTIMATED. The 1.22 m restricted area (4 ft) is the real NBA rule.
- **Plant** (take charge): hold B. The defender locks his feet; setFeet time starts counting. Double-tap = **Sell** (flop), with a 20% chance of a "flop warning/tech" if there was no contact within 0.3 s (ESTIMATED).
- Difficulty presets copy 2K's shape: low difficulties call fewer fouls on the user's defense and more on the CPU.

---

## 13. How the CPU defends you (AI and difficulty)

### How it works in 2K
- **2K25**: difficulty is no longer only shooting percentages. Lower levels have less aggressive defense, fewer strategy adjustments, **scaled on-ball defensive delays**, and more body-up wins for the offense. (SOURCED: 2K25 courtside report)
- **2K26**: **ten new difficulty variables** on top of 2K25's, for example awareness of help rotations, how fast help commits once triggered, and how fast defenders recognise a pass to jump the lane. (SOURCED: 2K26 courtside report)
- AI perception delays come from ratings. (SOURCED: 2K25 Mike Wang FAQ)
- Help gravity, double-team targeting, screen-route choice and closeouts are described in section 9. (SOURCED: 2K26 courtside report)
- Tendency sliders (CPU): Contest Shots 25/30/35/45/50/50; Go for On-Ball Steals 50; Play Passing Lanes 50. Attribute sliders: Defensive Awareness 10/20/30/40/50/50; Stealing and Blocking 10/20/40/50/50/50; On-Ball Defense 40/42/45/50/50/50; Defensive Consistency 20/25/30/50/50/50; Help Defense Strength 50. (SOURCED: 2K23 table)
- 2K27 note: AI uses the new hands-up contests better, gives up less to triple-threat stepovers, and its rotators evaluate matchups and help targets dynamically. (SOURCED: 2K27 gameplay page)

### Our version: **Coach Brain** difficulty profile
One profile per difficulty. Every value is ESTIMATED; the spread copies 2K's "delays, not dice" idea.

| Variable | Rookie | Pro | All-Star | Superstar | Legend |
|---|---|---|---|---|---|
| On-ball reaction delay (handler direction change → mirror) | 320 ms | 230 ms | 170 ms | 130 ms | 100 ms |
| Help commit delay (drive start → help starts) | 600 ms | 420 ms | 300 ms | 220 ms | 160 ms |
| Lane-read delay (pass release → interception attempt decision) | 400 ms | 280 ms | 200 ms | 150 ms | 110 ms |
| Closeout start delay (pass → closeout) | 450 ms | 320 ms | 240 ms | 180 ms | 140 ms |
| Contest tendency (prob. CPU contests when in range) | 0.50 | 0.70 | 0.90 | 1.00 | 1.00 |
| Contest timing error σ (ms, around ideal hop) | 150 | 100 | 70 | 50 | 35 |
| Body-up bias (Contact Resolver term for CPU on D) | −20 | −8 | 0 | +5 | +10 |
| Steal attempt rate on exposure frames | 0.05 | 0.10 | 0.15 | 0.18 | 0.22 |
| Rotation awareness (prob. correct sink-and-fill) | 0.55 | 0.75 | 0.88 | 0.94 | 0.98 |
| Double-team aggressiveness on hot scorer (pts in last 3 min ≥ 7) | off | 0.2 | 0.4 | 0.6 | 0.8 |
| Strategy adjustment cadence (re-evaluate coverages) | never | per half | per quarter | every 4 min | every 2 min + after 2 straight scores |
| Box-out compliance on shot | 0.45 | 0.65 | 0.80 | 0.90 | 0.95 |

- Adaptive layer: the CPU tracks the user's scoring source over the last 8 possessions (PnR handler, isolation, post, spot-up) and shifts coverage. Examples: PnR scoring → switch from Duck to Chase/Show; iso scoring → bump pressure and pre-rotate help; spot-up corners → Help Rule = Stay Home on corners.
- Per-defender perception delay = profile delay × lerp(1.3, 0.8, DefIQ/99).

---

## 14. Version difference summary (2K25 → 2K26, plus 2K27 direction)

| System | 2K25 | 2K26 | 2K27 direction |
|---|---|---|---|
| On-ball movement | new RS cutoff system (L2 + RS); cutoffs free of stamina | ProPLAY motion applied to defense; faster game speed | one-step vs lunging (R2) cutoffs; Speed/Agility drive cutoffs |
| Collisions | mostly scripted paired animations | system-driven collisions; easier interior air-bumps; strength sets stonewall chance | new collision system; hip-riding holds up |
| Contest | dynamic gather/release weighting; height and Per/Int D weigh more; user boost; hand-down not "Tight" | hands-up / no-jump / jump rebalance; early jump loses impact; contests shrink green windows; ghost-contest fix; height mismatch slightly reduced | RS up aggressive vs RS down conservative hands-up; 8-tier feedback |
| Steals | pass steals nerfed; bump steals after possession change nerfed; longer post-steal stun | canned plucks almost off; positioning-based targeting; Quick Protect counter; poke stun; far-post ball vulnerable | missed reach breaks stance; big-man bump steals nerfed |
| Rebounding | rim bounce physics fixed (fewer long boards) | timing window with green feedback under feet; ratings widen window | ability to see landing spot; different timing |
| AI | perception delays by rating; 20+ spacing locations; scaled on-ball delays | +10 difficulty variables; ball-gravity help; better doubles and screen routes | fluid rotations; 2x defender types in switch logic |

---

## 15. Naming map (2K term → Hardwood Heat term)

| 2K concept | Hardwood Heat name |
|---|---|
| Intense D / defensive stance | Lockstance |
| Fast shuffle | Quickslide |
| Defensive cutoff (RS) | Wall Step / Lunge Wall |
| Body-up | Contact Resolver (outcomes: Stonewall / Bump / Blow-by) |
| Quick Protect "defender jail" (offense) | Hip Lock |
| Off-ball bump | Route Bump |
| Hands up / shot contest | Hands High (aggressive) / Soft Hands (conservative) |
| Coverage % / shot feedback contest tiers | Pressure Score; tiers Clean / Brushed / Bothered / Crowded / Buried |
| Vertical contest | Wall Up |
| Block / swat / chase-down | Rise / Hammer Rise |
| Steal / RS steal / pass steal | Swipe / Hand Swipe / Lane Jump |
| Layup strip | Rip |
| Post engage / push / pull chair | Anchor / Lean / Give Way |
| Switch / double team | Trade / Pinch |
| Defensive settings / on-the-fly coaching | Screen Calls / Bench Calls |
| ICE / hedge / trap / drop / over / under | Sideline Push / Show, Jump Out / Swarm / Sink / Chase / Duck |
| Rebound timing green indicator | Board Read |
| Box out / swim | Seal / Slip |
| Boxout Assist Strength / Defensive Assist Strength | Seal Pull / Stance Assist |
| Take charge / flop | Plant / Sell |
| Foul system | Whistle Model |
| Difficulty AI variables | Coach Brain |
| Defensive and rebounding badges (Challenger, Glove, Interceptor, Paint Patroller, Boxout Beast, Rebound Chaser, and so on) | **Traits**, named in our own style. Examples: Shot Shadow (perimeter contest), Quick Mitts (on-ball steals), Lane Reader (pass interceptions), Rim Wall (rim protection), Glass Eater (box-out), Long Reach Boards (rebound range). Avoid "Hawk", which 2K27 uses. |

Do **not** use in shipped UI or code-facing names: Pro Stick, Takeover, Badges, MyCareer, MyTeam, ProPLAY, Shot Meter names, or any 2K badge or ability name listed above.

---

## 16. Implementation checklist (spec hand-off)

1. Stance state machine plus handler-relative strafe mapping (section 2).
2. Capsule collision with the Contact Resolver; ball collision sphere vs. hand hitboxes (sections 4 and 6).
3. Cutoff input split: LT held → Wall Step, LT released → Hand Swipe (section 3).
4. Pressure Score computed at gather and release, feeding the shooting window shrink (section 5; coordinate with the shooting doc).
5. Block/goaltend physics checks on the ball trajectory (section 7).
6. Post engage loop (section 8).
7. Gravity Help AI with 24 floor nodes; coverage executor for Screen Calls; event logging for coverage fidelity (sections 9 and 10).
8. Rebound predictor (rim and backboard bounce sim) → Board Read window → resolution formula (section 11).
9. Whistle Model with per-type sliders (section 12).
10. Coach Brain difficulty table plus adaptive coverage layer (section 13).
11. Slider and settings menu (our own layout): all 0–100 with default 50 = ×1.0, per-difficulty presets shaped like the 2K23 table.

---

## 17. Sources
- NBA 2K26 Courtside Report, gameplay: https://nba.2k.com/2k26/courtside-report/gameplay/
- NBA 2K25 Courtside Report, gameplay: https://nba.2k.com/2k25/courtside-report/gameplay/
- NBA 2K26 patch notes: https://nba.2k.com/2k26/patch-updates/
- NBA 2K25 patch notes: https://nba.2k.com/2k25/patch-updates/
- NBA 2K27 gameplay features (direction only): https://nba.2k.com/2k27/features/gameplay/
- NBA 2K26 Game Guide, gameplay (offense moves incl. Quick Protect): https://nba.2k.com/2k26/game-guide/gameplay/
- NBA2KLab, Mike Wang 2K26 FAQ: https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- NBA2KLab, Mike Wang 2K25 FAQ: https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- NBA2KLab, Challenger contest test 2K26: https://www.nba2klab.com/badges-2k26/challenger
- NBA2KLab, contest gameplay update video page: https://www.nba2klab.com/videos/2k26-jumpshot-contest-gameplay-update
- NBA2KLab, Interceptor test 2K26: https://www.nba2klab.com/badges-2k26/interceptor
- NBA2KLab, 2K26 badge descriptions: https://www.nba2klab.com/nba-2k26/badge-descriptions
- NBA2KLab, speed and agility 2K26: https://www.nba2klab.com/speed-and-agility-2k26
- NBA2KLab, defensive motion styles (2K27): https://www.nba2klab.com/defensive-motion-styles
- NBA2KLab, best settings (2K27): https://www.nba2klab.com/nba2k-best-settings
- HoopsGamers, 2K26 controls guide: https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox
- HoopsGamers, 2K26 ultimate defensive guide: https://hoopsgamers.com/nba-2k26-ultimate-defensive-guide
- HoopsGamers, 2K23 sliders with per-difficulty defaults: https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more
- Magic Game World, 2K26 defense guide: https://www.magicgameworld.com/nba-2k26-defense-guide-steals-blocks-post-defense-matchups/
- Magic Game World, 2K26 rebounding guide: https://www.magicgameworld.com/nba-2k26-rebounding-guide-top-15-tips-for-dominating-the-boards/
- Magic Game World, Boxout Assist Strength: https://www.magicgameworld.com/nba-2k26-how-to-adjust-boxout-assist-strength/
- Dexerto, 2K25 update 4.0: https://dexerto.com/nba-2k/nba-2k25-update-4-0-patch-notes-season-4-changes-explained-3023888
- Destructoid, 2K25 update 3.0 (403 on fetch; used via search summary): https://www.destructoid.com/nba-2k25-update-3-0-patch-notes/
- Operation Sports, 2K25 defensive settings (403 on fetch; used via search summary): https://operationsports.com/nba-2k25-defensive-settings-mostly-working-right-post-patch
- itemlevel, 2K23 defensive settings list: https://itemlevel.net/nba-2k23-best-defensive-settings-guide/
- Vortex Gaming, 2K26 defensive settings: https://vortexgaming.io/en/postdetail/714419
- Steam community, 2K25 defensive settings: https://steamcommunity.com/app/2878980/discussions/0/4629230764944283204
- games.gg, 2K27 defense guide (direction only): https://games.gg/nba-2k27/guides/nba-2k27-defense-guide/
- Digital Trends, 2K19 defense guide (charge/flop input history): https://www.digitaltrends.com/gaming/nba-2k19-defense-guide/

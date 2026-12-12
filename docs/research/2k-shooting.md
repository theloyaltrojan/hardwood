# NBA 2K Shooting: Gameplay Reference for Hardwood Heat

Scope: how shooting **plays and feels** in NBA 2K (focus 2K25 → 2K26; a few 2K27 lab results are used only where they are the best measured data on a mechanic that carried over, and are labelled as such). Covers release timing, shot types and how they are triggered, the make/miss model, free throws, alley-oops, putbacks, and default controls.

We copy behaviour, not identity. 2K's names (Pro Stick, Rhythm Shooting, Takeover, Badges, Hot/Lethal Zones, ProPLAY, MyPLAYER, etc.) appear below only to identify the mechanic being researched. Each section ends with **Our version:** giving an original name and implementation notes.

Number tags:
- **SOURCED** = from the cited URL (official 2K page, developer statement relayed by a named outlet, or a published lab test).
- **ESTIMATED** = our design value, inferred from sourced behaviour, to be tuned in playtests.
- **[2K27 data]** = measured in NBA 2K27 (released Sept 2026); the mechanic exists in 2K26 but the exact value may differ.

---

## 0. Executive summary (the feel in one page)

1. Every jump shot, layup, dunk-with-meter and free throw is a **timed release**: the player starts the shot (press/hold or stick pull), the animation runs, and the release moment is compared against an ideal frame inside that animation.
2. **2K25** used a *probability falloff*: a tiny pure-make core (about one frame) and make chance that ramps down either side, plus selectable risk profiles. **2K26** switched to **"green or miss"**: any release inside the window is a make; outside it is a miss (except on easy difficulties). The window itself is larger and is resized by ratings, coverage (contest) and boosts. SOURCED: https://clutchpoints.com/gaming/exclusive-nba-2k-gameplay-director-mike-wang-reveals-biggest-changes-to-nba-2k26 , https://www.nba2klab.com/nba-2k26-mike-wang-faqs
3. Typical open-shot window in 2K26 ≈ **35-60 ms** wide, centred roughly **560-610 ms** after shot start for a standard set shot. SOURCED: https://www.nba2klab.com/videos/nba-2k26-how-to-shoot , https://www.nba2klab.com/shooting-comparison
4. Things that **move** the window (timing shift): animation/release speed, distance, catch type, stamina, set vs moving. Things that **shrink/grow** it (width): shooting rating, contest quality, release speed choice, meter visibility, boosts/traits, hot zones, adrenaline. SOURCED: https://www.nba2klab.com/green-windows
5. Hiding the timing meter is rewarded with a slightly larger window (historically quoted as +20%; measured around +9-10 make-percentage points). SOURCED: https://escapistmagazine.com/?p=283503 , https://www.nba2klab.com/videos/nba-2k26-how-to-shoot
6. Stick shooting (2K "Rhythm/Tempo") judges **two** things: when you start pushing the stick up (timing) and how fast you push it (tempo). Base window equals button shooting; matching tempo widens slightly, rushing/dragging narrows. SOURCED: https://www.nba2klab.com/mike-wang-faqs , https://www.nba2klab.com/nba-2k25-mike-wang-faqs
7. Layups are timed (always on in 2K26), dunks off the meter are timed; contests shrink those windows dynamically during the move. SOURCED: https://nba.2k.com/2k26/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k26-mike-wang-faqs

---

## 1. Release timing system (jump shots)

### 1.1 How it works in NBA 2K

- **Input → animation → release.** The shooter starts a jump shot by holding the shoot button (or pulling the right stick down). The shot animation plays: dip/gather → jump → set point (ball at its highest "loaded" spot) → push → release. Letting go of the button (or pushing the stick up) is the release input. The game measures the release input time against the animation's ideal release frame. SOURCED (official control description: hold, then release at the top of the shot animation): https://nba.2k.com/2k26/game-guide/gameplay/
- **Visual cue.** Without a meter, the player times off a body cue. In 2K24 the cue choices were Jump, Set Point, Push, Release; 2K25 let custom jumpers put the cue at any point in the shot. SOURCED: https://nba.2k.com/2k25/courtside-report/gameplay/ . The cue does not change the window, only where you look; for stick shooting the bonus depends on matching the real set-point-to-release motion, not the cue setting. SOURCED: https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- **Meter.** Optional on-screen meter fills during the shot; in 2K25 some meter styles showed no green zone and the ideal release was the frame the meter disappears. 2K26 brought back all older meter styles plus a new default; most show the green zone. SOURCED: https://www.nba2klab.com/nba-2k25-mike-wang-faqs , https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- **Feedback.** After the shot, a feedback readout reports timing (early ↔ late scale, with a best grade the community calls "Excellent") and defensive coverage. 2K25 added a "Simple" mode on by default showing timing immediately after release; full feedback (with coverage) appears with a delay. 2K26 restored coverage percentages in full feedback, and made feedback/celebrations dynamic (ratings + coverage + timing). SOURCED: https://www.nba2klab.com/nba-2k25-mike-wang-faqs , https://www.nba2klab.com/nba-2k26-mike-wang-faqs . The exact five-step label set (very early / slightly early / best / slightly late / very late) is the long-standing community description, not verified on an official page this session — ESTIMATED.

### 1.2 Make model by version

| Aspect | 2K25 | 2K26 |
|---|---|---|
| Core idea | Pure-make core ~1 frame (or sub-frame), percentage falloff beyond it | Any release inside window = make; outside = miss |
| Risk profiles | Low / Normal / High risk-reward, default "Difficulty Based" (Rookie-Pro → Low, All-Star/Superstar → Normal, Hall of Fame → High) | Removed. Same rules for everyone; window size scales by difficulty/mode instead |
| Non-green makes ("whites") | Possible on Low/Normal | Only on Pro and below |
| Ratings role | "Much larger role" than 2K24 | Ratings resize window (mostly the edges) |
| Sources | https://www.nba2klab.com/nba-2k25-mike-wang-faqs , https://nba.2k.com/2k25/courtside-report/gameplay/ | https://nba.2k.com/2k26/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k26-mike-wang-faqs , https://clutchpoints.com/gaming/exclusive-nba-2k-gameplay-director-mike-wang-reveals-biggest-changes-to-nba-2k26 |

2K25 profile detail (SOURCED, https://nba.2k.com/2k25/courtside-report/gameplay/ and https://www.nba2klab.com/nba-2k25-mike-wang-faqs):
- **Low**: timing matters less; ratings, openness and shot selection matter more; mistimed shots can still fall but the perfect-make window is smaller.
- **High**: green-or-miss, larger green window and bigger bonus, zero margin outside it.
- Developer framing: 2K24's feel sat between 2K25's Normal and High.

Historical note: 2K19 and 2K24 had window edges where make chance ramped from 100% to 0%; 2K26 removed that ramp. SOURCED: https://www.nba2klab.com/nba-2k26-mike-wang-faqs

### 1.3 Concrete timing numbers

| Quantity | Value | Tag |
|---|---|---|
| 2K25 pure-green window of a measured shot | 560-600 ms and 570-610 ms (two shots, ~40 ms each); windows shift a little between attempts | SOURCED https://www.nba2klab.com/videos/2k25-pure-green-window |
| 2K25 pure core per developer | about one frame / sub-frame (≈16.7 ms at 60 fps or less) | SOURCED (frame) https://clutchpoints.com/gaming/exclusive-nba-2k-gameplay-director-mike-wang-reveals-biggest-changes-to-nba-2k26 ; ms conversion ESTIMATED |
| 2K26 window width, typical | ~40-60 ms | SOURCED https://www.nba2klab.com/videos/nba-2k26-how-to-shoot |
| 2K26 window position shift from animation + distance | ~30-40 ms | SOURCED same |
| 2K26 lab shot: width (full-width-half-max) | 39.2 ms; centre 563.1 ms | SOURCED https://www.nba2klab.com/shooting-comparison |
| 2K26 lab shot: always-green core (≥95/100 makes) | 8 ms (561-568 ms) | SOURCED same |
| 2K26 lab shot: make % by timing band | 541-549: 54% · 550-558: 80% · 559-569: 97% · 570-579: 69% · 580-585: 52% · 586-590: 30% | SOURCED same (note: lab-measured "green or miss" still shows a soft edge because the window jitters a few ms shot-to-shot) |
| Two example 2K26 jumpers, window sizes | 35 ms vs 20 ms | SOURCED https://www.nba2klab.com/videos/nba-2k26-how-to-shoot |
| 2K26 avg make % across window (open, no boosts) | ~57-69% depending on jumper | SOURCED same |
| 2K25 fastest custom jumper start of green | low ~430 ms (2K24 fastest ~470 ms) | SOURCED https://nba2klab.com/nba2k-best-jumpers (search summary) |
| 2K26 vs 2K27 window | 39.2 → 35.3 ms (−10%) | SOURCED [2K27 data] https://www.nba2klab.com/shooting-comparison |
| Patch 2.0 (2K26) fading 3s | window −5 to −7 ms; avg make in window 53% → 44% | SOURCED https://www.nba2klab.com/videos/shooting-update |
| Community 3PT% 2K26 | Park 45.6%, Comp 3v3 37.6%, REC 44.5%, 5v5 comp 35.1% | SOURCED https://www.nba2klab.com/shooting-comparison |

### 1.4 What shifts or resizes the window

From the lab's factor list (SOURCED https://www.nba2klab.com/green-windows, mostly [2K27 data] but same factor set as 2K26) plus 2K26 developer statements:

**Width (how forgiving):**
| Factor | Effect | Tag |
|---|---|---|
| Shooting rating 65 → 99 | core band ±3.1 → ±3.6 ms; 70%-make band ±5.8 → ±13.9 ms (≈2.4× wider shoulders); no cliffs at 80/85/90 | SOURCED [2K27 data] https://www.nba2klab.com/shooting-ratings-test |
| Release speed choice | Very Quick −10%, Quick −5% (dev); measured −12.1% / −8.5%; Slow/Very Slow ≈ +1% | SOURCED [2K27 data] https://www.nba2klab.com/mike-wang-faqs , https://www.nba2klab.com/green-windows |
| Meter hidden | +20% window (developer figure from the 2K24 era, still applied in 2K25); 2K26: "slightly" larger; measured +9 make-pct points (57% vs 48%) | SOURCED https://escapistmagazine.com/?p=283503 , https://www.nba2klab.com/videos/nba-2k26-how-to-shoot |
| Contest quality | strong contests shrink window considerably; smothered → a sliver | SOURCED https://clutchpoints.com/gaming/exclusive-nba-2k-gameplay-director-mike-wang-reveals-biggest-changes-to-nba-2k26 , https://www.newgamenetwork.com/article/2917/nba-2k26-review-shooting-movement-and-missed-potential |
| Shooter height (open shot) | no effect; equal ratings = equal window | SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs |
| Trait/badge e.g. set-shot specialist tier 1-5 | +2 / +4 / +6 / +9 / ≈+14 make-pct points on standstill shots (legend tier window ≈46 ms) | SOURCED https://www.nba2klab.com/videos/set-shot-specialist |
| Hot zone / lethal / cold | lethal ≈ +5.4 pts (mostly late releases), cold ≈ −2.1 pts | SOURCED [2K27 data] https://www.nba2klab.com/green-windows |
| Low adrenaline (dribble-move budget spent) | shrinks window and lowers shot ratings together | SOURCED [2K27 data] https://www.nba2klab.com/mike-wang-faqs |
| Difficulty / mode | windows tighter in competitive modes, looser in card mode | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |

**Timing shift (when the window happens):**
| Factor | Effect | Tag |
|---|---|---|
| Release speed notch | ≈15 ms per notch; Very Quick vs Very Slow ≈ 60 ms apart | SOURCED [2K27 data] https://www.nba2klab.com/green-windows |
| Stamina | drained shooter releases later. 2K24 test: open window 611-640 ms fresh → 651-676 ms at zero stamina (+40 ms shift, width 29 → 25 ms) | SOURCED via search summary of https://www.nba2klab.com/videos/2k24-timing-stability |
| Distance | deep vs inside shots release at different moments (2K26: part of the 30-40 ms shift) | SOURCED https://www.nba2klab.com/videos/nba-2k26-how-to-shoot |
| Catch quality / awkward load-up | can shift window far enough to miss | SOURCED https://www.nba2klab.com/green-windows |
| Set vs moving vs pull-up vs hop vs spin | each has its own release timing | SOURCED same |
| No-dip quick catch-and-shoot | ~180 ms faster release, same 59 ms window in that test | SOURCED https://www.nba2klab.com/videos/nba-2k26-how-to-shoot |
| Contest | changes release clock and narrows window | SOURCED [2K27 data] https://www.nba2klab.com/green-windows |

Note on a common misread: one guide claims distance and contests don't change release speed (https://www.magicgameworld.com/?p=128802). The lab tests disagree; trust the lab numbers.

### 1.5 Version differences recap
- 2K24 → 2K25: ratings weigh more; risk profiles; stick shooting added; custom cue position; new meter styles. 
- 2K25 → 2K26: green-or-miss universal (whites only Pro and below); profiles removed; bigger base window resized by ratings/coverage/boosts; stick tempo now drives the actual body motion; AI shot timing slider added (separate jumper and layup values). SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/
- 2K26 → 2K27 (for awareness): window ~10% smaller, core halved, late contests weaker, all dunks timed. SOURCED https://www.nba2klab.com/shooting-comparison , https://www.nba2klab.com/mike-wang-faqs

### Our version: **"Clean Release"** timing (window = "the Pocket")

Model (deterministic, green-or-miss, with an assist tier for easy difficulty):

```
// per shot, computed at shot start, re-evaluated at release for contest
anim.idealReleaseMs         // authored per animation, e.g. 560 ms set shot (ESTIMATED from SOURCED 560-610)
center = anim.idealReleaseMs
       + releaseSpeedShift      // -30,-15,0,+15,+30 ms for 5 speed notches (ESTIMATED from SOURCED 15 ms/notch)
       + staminaShift           // lerp(0, +40 ms, 1 - stamina) (SOURCED 2K24 shift)
       + distanceShift          // 0 at FT line, up to +20 ms at 28 ft, -10 ms in paint (ESTIMATED)
       + catchShift             // clean 0, reach/awkward +25..+60 ms (ESTIMATED)

width  = BASE_WIDTH_MS                 // 40 ms (SOURCED ~39 ms 2K26 lab)
       * ratingMul(rating)              // 0.75 at 60, 1.00 at 80, 1.20 at 99, linear (ESTIMATED from 2.4x shoulder growth)
       * releaseSpeedMul                // VeryQuick 0.90, Quick 0.95, Normal 1, Slow 1.01, VerySlow 1.02 (SOURCED [2K27])
       * coverageMul(coverage)          // see §3
       * (meterHidden ? 1.10 : 1.0)     // ESTIMATED: between "slightly" (2K26) and 20% (2K24/25)
       * traitMul * zoneMul * energyMul // traits up to 1.15, comfort spot 1.06 / cold 0.97 (ESTIMATED)
       * difficultyMul                  // Rookie 1.6, Pro 1.3, All-Star 1.0, Superstar 0.9, HoF 0.8 (ESTIMATED)
width  = max(width, 6 ms)               // never zero (ESTIMATED; 2K26 "sliver")

delta = releaseInputMs - center
if |delta| <= width/2  -> CLEAN (make; choose swish vs rim-in by |delta|/(width/2))
else if difficulty <= Pro -> "near" make chance = assistCurve(|delta|, rating, coverage) (whites)
else -> miss; miss type from sign(delta) (early = front rim/short, late = long/back rim)
```

- Add per-shot jitter of ±2 ms to the centre (ESTIMATED) to reproduce the "soft edge" 2K labs measure even in green-or-miss.
- Release Report (our feedback HUD): timing grade on a 7-step scale (Way Early, Early, Slightly Early, **Pure**, Slightly Late, Late, Way Late) plus coverage tier and % (§3). Show timing instantly; show coverage 400 ms later (2K25 behaviour). Grades derived from delta in ms: |delta| ≤ width/2 → Pure; then bands of 10/25/50 ms (ESTIMATED).
- **Release Cue** setting: Jump, Set Point, Push, Release, or Custom (0-100% of the animation). Cosmetic only.
- **Release Bar** (our meter) must be our own shape: proposal = thin vertical bar at shooter's hip that fills bottom→top, with the Pocket drawn as a notch. Hidden-bar bonus 1.10× width.
- Must implement: input latency compensation (subtract measured input lag in online play; 2K says meters are more accurate online and stick tempo helps latency).

---

## 2. Stick shooting (2K "Rhythm" / "Tempo" shooting)

### 2.1 How it works in NBA 2K
- Pull the right stick **down** to start the shot, then push **up** to release. The game judges (a) **push timing**: the moment you start moving the stick up, ideally at the animation's set point; and (b) **tempo**: the speed of the up-stroke, which should match the shooter's set-point-to-release motion. SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- 2K26: tempo now drives the body. Early/quick flick → quick release; late/slow flick → delayed push, lazier release. Each shooter has a tempo signature (fast flick for a quick-release guard, slow throw for a big). SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ , https://clutchpoints.com/gaming/exclusive-nba-2k-gameplay-director-mike-wang-reveals-biggest-changes-to-nba-2k26
- 2K26: you don't need to "green" the push timing, but better timing gives more room on tempo; you **must** green the tempo. Rushed shots have a smaller tempo window. Longer pull-up hangs demand more precise tempo; hold time before auto-release is capped. SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- 2K25's version mostly timed two points (allowing recovery from a late first input); 2K26 focuses on true stick speed. SOURCED ClutchPoints link above.
- Window size: identical to button shooting at base; matching tempo slightly enlarges it, mismatch shrinks below button size (2K27 statement, consistent with 2K26 "neither should have an advantage"). SOURCED https://www.nba2klab.com/mike-wang-faqs , https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- Stick method is more tolerant of bad latency. SOURCED same.

### 2.2 Numbers
| Quantity | Value | Tag |
|---|---|---|
| Down-pull dead zone | 0.6 stick magnitude | ESTIMATED |
| Up-stroke measured | time from leaving bottom zone (y < −0.6) to reaching top zone (y > 0.6) | ESTIMATED |
| Ideal stroke time | per shooter signature: 60 ms (quick) to 160 ms (slow) | ESTIMATED |
| Tempo tolerance | ±25% of ideal stroke time for full bonus at 80 rating | ESTIMATED |
| Matched-tempo width bonus | ×1.05-1.10 | ESTIMATED (SOURCED "slightly") |
| Mismatch penalty | up to ×0.80 at ±60% error | ESTIMATED |
| Auto-release cap if never pushed | 900 ms after shot start | ESTIMATED |

### Our version: **"Swing Shot"**
- Same right stick ("**Flow Stick**" is our name for the multi-purpose right stick). Down = load, up = release.
- Score = push-timing delta (vs set point) and stroke-time ratio (actual / signature). Animation playback rate of the push/release segment = clamp(signature/actual, 0.7, 1.4) so a fast flick visibly rushes the release and a slow one hangs (copies the 2K26 feel).
- Final width = buttonWidth × tempoMul × timingGraceMul, where better push timing widens tempo tolerance (2K26 coupling).
- Never strictly better than button shooting on average; tune so a skilled player gains ~3-5 make-pct points (ESTIMATED).

---

## 3. Contest / coverage and openness

### 3.1 How it works in NBA 2K
- 2K25 contest system weighs defensive impact both at shot start and at release, then computes coverage; perimeter/interior defensive rating and height difference matter more than before. User-controlled defenders get a slight coverage bonus over AI teammates; AI defenders have perception delays. SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- 2K26: hands-up, no-jump and jumping contests rebalanced; a defender who jumps early loses most of his impact if the shot is released as he lands (also in the paint); patch 2.0 removed "ghost contests" (coverage from defenders not actively contesting); Sept 22, 2025 update slightly reduced height-mismatch impact and slightly increased strong-contest effectiveness. SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs , https://realsport101.com/article/nba-2k26-patch-20-full-notes-major-gameplay-changes-ghost-contest-fix , https://twistedvoxel.com/nba-2k26-gameplay-update-adjusts-contest-coverage-effectiveness/
- For jump-shot contests, height is a stronger factor than perimeter defense rating; perimeter defense drives the "defensive impact" calculation much more than the block rating (block helps targeting the ball). SOURCED [2K27 statements] https://www.nba2klab.com/mike-wang-faqs
- Late contests were strong in 2K26 (weakened in 2K27). SOURCED same.
- Coverage tiers (2K27 published 8 tiers, spanning wide open → smothered). SOURCED https://www.nba2klab.com/shooting-comparison
- Pressured threes drop make rate by up to ~30% (guide claim). SOURCED (low reliability) https://games.gg/nba-2k26/guides/nba-2k26-guide-master-shooting
- Post fades/hooks use separate contest logic where shooter timing matters more. SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs

### Our version: **"Coverage"** score 0-100%
```
for each defender d within 12 ft of shooter (ESTIMATED radius):
  dist   = distance d → shooter's ball at release (ft)
  angle  = angle between d's facing/hand and shooter→rim line
  hand   = 1.0 hand up in shot line, 0.6 hand up off-line, 0.25 no hand
  jump   = 1.0 jump-timed (airborne within ±120 ms of release), 0.35 landed early, 0.8 standing tall contest
  height = clamp(1 + 0.05 * (defReach - shooterReleaseHeight)/inch, 0.7, 1.3)   // reduced weight per 2K26 patch
  rating = lerp(0.7, 1.15, perimDef/99) (jumper) or interiorDef (inside 10 ft)
  timing = 0.6*impactAtStart + 1.0*impactAtRelease (normalised)  // two-sample model from 2K25
  impact_d = falloff(dist: 1.0 at ≤2 ft, 0.5 at 4 ft, 0.1 at 7 ft) * hand * jump * height * rating
coverage = 1 - Π(1 - impact_d)        // combine multiple defenders
userDefenderBonus: ×1.05 (ESTIMATED from SOURCED "slight")
```
Tiers (our names, ESTIMATED thresholds): Free (0-10%), Clear (10-25%), Leaning (25-40%), Bothered (40-55%), Hand Up (55-70%), Tight (70-85%), Buried (85-100%).

Window multiplier `coverageMul = lerp(1.0, 0.15, coverage^1.3)` (ESTIMATED; "smothered" ≈ sliver). Free throws ignore coverage.

---

## 4. Ratings, streaks and situational modifiers (shot success model)

### 4.1 How it works in NBA 2K
- **Ratings** resize the window edges (see §1.4) and gate which shot bases/releases a custom player can equip (3PT and mid-range thresholds). SOURCED https://www.nba2klab.com/shooting-ratings-test
- **No RNG** in 2K26 above Pro: ratings act through the window, not a dice roll. SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- **Shot speed** varies with stamina, defensive pressure, the catch, pull-up vs triple-threat, and signature-shot grades. SOURCED [2K27 statement] https://www.nba2klab.com/mike-wang-faqs
- **Hot zones**: court regions where a player is better (about a 5% shooting boost reported in older versions) or worse (cold); earned by efficient shooting (~10 attempts in an area in 2K22); "lethal" tier added in 2K24. SOURCED https://dotesports.com/?p=363631 (search summary), https://nba2kw.com/nba-2k24-hot-zones-lethal-zones-explained-how-to-get-check-hot-zones , 2K27 lab values in §1.4.
- **Streak meter**: 2K26 has a 5-level in-game performance meter that auto-activates a boosted state when full (often around a B+/A performance grade); a cold-rhythm state shows a visible performance drop. When the boosted state ends the meter drops to between "warm" and "hot" ([2K27]). SOURCED https://www.operationsports.com/how-to-unlock-and-activate-takeover-in-nba-2k26 (search summary), https://www.nba2klab.com/mike-wang-faqs
- **Slump** (2K24): an icon appeared after consecutive missed 3s (guide said 2, developer said 3, planned 5); developer said it does not lower shooting ability. SOURCED https://www.gosunoob.com/nba-2k24/shooting-slump-explained/
- **Adrenaline**: limited explosive dribble moves per possession; when spent, shot ratings and window drop together. SOURCED [2K27] https://www.nba2klab.com/mike-wang-faqs
- **Shot selection**: 2K25/26 developer messaging is that open, good-shot-selection attempts get a generous window; contested, bad shots get small windows. SOURCED ClutchPoints link.

### Our version: **"Heat Gauge"** + **"Comfort Spots"** + **"Traits"**
- Shot success = window maths only (no hidden dice) on All-Star+; Pro and below adds the assist curve.
- **Comfort Spots**: 14 court zones (ESTIMATED: restricted area, paint L/R, 4 mid-range, 2 corners, 3 wings/top threes, 2 deep zones). Per-player rating per zone in {Cold −3%, Neutral, Comfort +4%, Sweet +6%} width multipliers (ESTIMATED from SOURCED +5.4 / −2.1 pts).
- **Heat Gauge** (in-game streak): 5 stages Ice, Cool, Neutral, Warm, Blazing. +1 step per 2 consecutive clean makes or 3 makes in 5 attempts; −1 step per 3 consecutive misses (ESTIMATED). Warm ×1.04, Blazing ×1.08 width; Cool ×0.98, Ice ×0.95 (ESTIMATED, kept small so it never overrides timing). After Blazing ends → drop to Warm.
- **Traits** (our version of badges): 5 tiers each, +2/+4/+6/+9/+14% make-equivalent (SOURCED shape) mapped to width multipliers 1.03/1.05/1.08/1.11/1.15 (ESTIMATED). Example traits: Planted Feet (standstill), On-The-Move, Quick Draw (quick catch), Deep Range, Closeout Killer (reduces coverage penalty).
- **Burst** (adrenaline equivalent): 3 explosive moves per possession; at 0, width ×0.92 and release +15 ms (ESTIMATED).

---

## 5. Shot types and how they are triggered

### 5.1 Jumpers (2K26 official control list + guides)
| Shot | NBA 2K input (controller) | Tag |
|---|---|---|
| Standard jumper (timed) | hold shoot button (Square/X), release at top | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ |
| Stick jumper | right stick down, then up | SOURCED same |
| Signature go-to shot (dribble-into-shot combo) | right stick straight **up**, release at top | SOURCED same; 2K25 intro https://nba.2k.com/2k25/courtside-report/gameplay/ |
| Pull-up | right stick held while moving (needs momentum) | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ |
| Quick / no-dip catch-and-shoot | hold Left Trigger as pass arrives, standing still | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |
| Step-back | right stick **down** (away from hoop) and release; into a jumper by shooting out of it; "momentum" step-back adds RT | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ , https://www.magicgameworld.com/nba-2k26-controls-guide-for-xbox-shooting-dribbling-more/ |
| Hop gather (into jumper or layup) | tap shoot, or right stick left/right then release | SOURCED https://www.magicgameworld.com/nba-2k26-ps5-controls-guide/ |
| Spin (into jumper/layup) | rotate right stick (full = spin, quarter = half-spin) | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ |
| Pump fake | tap shoot button (quick release) | SOURCED https://www.magicgameworld.com/nba-2k26-ps5-controls-guide/ |
| Shot cancel | break out of advanced shots at any time (into hesitation, fake, drive) | SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ |
| Fadeaway (perimeter) | contextual: moving away from basket / step-back momentum; post fade see §5.3 | ESTIMATED (no clean official source found) |

### 5.2 Layups and floaters (driving)
| Finish | NBA 2K input | Tag |
|---|---|---|
| Normal layup | right stick held **up**/toward hoop while driving | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ |
| Reverse layup | right stick held to the side (right on baseline drive) | SOURCED same |
| Floater / runner | right stick held **down** (away from hoop) in the paint | SOURCED same |
| Euro step | right stick down-left with ball in right hand (mirror for left); or double-tap shoot with left stick toward off hand; hold LT to slow the gather (2K26 "slow motion euro") | SOURCED same + https://nba.2k.com/2k26/courtside-report/gameplay/ |
| Hop step | hold RT + right stick down-left/down-right; or single tap shoot while driving | SOURCED same + https://hoopsgamers.com (nba2kw) controls guide via search |
| Cradle (protect) layup | double-tap shoot with left stick toward ball hand | SOURCED https://nba2kw.com/nba-2k26-controls-guide-playstation-xbox (search summary) |
| Step-through | pump fake, then move right stick before fake ends | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ |
| Mid-air change shot | shoot, then shoot again in the air | SOURCED https://www.magicgameworld.com/nba-2k26-ps5-controls-guide/ |
| Bank shot | shoot / stick toward hoop at bank angles | SOURCED same |
| Custom layup packages (2K26) | mix styles: normal/reverse, floaters, quick scoops, euro, hop, spin | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |

Layup package gates (rating/height), 2K26 — SOURCED https://www.magicgameworld.com/nba-2k26-dunk-layup-requirements-the-complete-guide-contact-dunks/ : small-guard packages need Driving Layup 85-87 and height < 6'5"; general packages 83-88; a 7-footer package 70 and ≥ 6'10". Package gates in 2K26 match 2K25. SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs

**Layup timing**:
- 2K25: optional, off by default; profiles Real Player % (ratings only), Low, Normal, High. SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- 2K26: always on, profiles removed, window resizes dynamically with contest (shrinks late as a defender arrives); meter-off gives a slightly larger window. SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- 2K27 note: layup meter starts smaller and shrinks less late; best practice is to release when the fill bar is full. SOURCED https://www.nba2klab.com/mike-wang-faqs
- Late-release finishing boost for off-dribble/layups (+10% in 2K27). SOURCED same.

### 5.3 Post shots (2K26, guide-sourced)
SOURCED https://www.magicgameworld.com/?p=128661 and https://nba.2k.com/2k26/courtside-report/gameplay/
- Post up: hold LT/L2. Aggressive backdown: + RT + left stick into defender.
- Hook: post up, left stick neutral, right stick up-left/up-right.
- Fade: right stick left/right away from hoop.
- Shimmy hook / shimmy fade: hold RT + right stick up-diagonal / sideways.
- Drop step: left stick toward hoop side + tap shoot.
- Spin: rotate right stick.
- Pump fake: flick right stick and release; up-and-under: release LT after fake and move right stick again before fake ends.
- Post dunk: RT + both sticks up.
- Signature post go-to shot: right stick up in post (2K26).
- Post fades depend on close/mid shot ratings, not post control. SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs

### 5.4 Dunks
| Dunk | NBA 2K input | Tag |
|---|---|---|
| Two-hand | hold RT + right stick up, close range | SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ |
| Dominant / off-hand | hold RT + right stick left/right (matches ball hand) | SOURCED same |
| Skill (meter/contact) dunk | hold RT + right stick down while driving the lane; meter appears; flick up at green | SOURCED same + https://www.magicgameworld.com/nba-2k26-dunk-guide-master-driving-standing-flashy-alley-oop-putback-dunks/ |
| Flashy one-hand / two-hand | RT + stick down then hold up / up-release-up again | SOURCED magicgameworld dunk guide |
| Button dunk | hold RT + press shoot while driving | SOURCED same |
| Standing dunk | under rim, RT + right stick up | SOURCED same |
| Rim hang | keep holding RT after one-hand dunk; sticks swing/pull up; too long risks a technical | SOURCED same + https://www.nba2klab.com/nba-2k25-mike-wang-faqs |
| Flashy from shoot button | contextual when wide open with no trailing threat (2K26) | SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs |

Dunk timing:
- 2K25: skill-dunk timing always on but dunks possible without the meter; the dunk meter window adjusts throughout the dunk (not fixed at start). SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- 2K26: open driving and standing dunks have much bigger windows; window adjusts dynamically to contest like layups; standing dunks reworked for bigs; standing skill dunks have larger windows. SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- 2K27: all dunks timed; legacy ball-slips-on-contact being removed. SOURCED https://www.nba2klab.com/mike-wang-faqs

**When a dunk triggers vs a layup** (2K behaviour, partly inferred): the stick direction + RT asks for a dunk; the game grants it if the player is in range, ratings allow it, and the lane is clear enough; otherwise it falls back to a layup. Contact dunks (finishing through a defender) require package ratings:

| Contact package (2K26) | Height | Driving Dunk | Vertical | Standing Dunk |
|---|---|---|---|---|
| Pro (two feet) | any | 87 | 75 | – |
| Elite (two feet) | any | 96 | 82 | – |
| Small (two feet) | < 6'5" | 86 | 75 | – |
| Pro (one foot) | any | 89 | 78 | – |
| Elite (one foot) | any | 99 | 90 | – |
| Small (one foot) | < 6'5" | 93 | 80 | – |
| Pro big | ≥ 6'10" | – | 60 | 80 |
| Elite big | ≥ 6'10" | – | 70 | 90 |
SOURCED https://www.magicgameworld.com/nba-2k26-dunk-layup-requirements-the-complete-guide-contact-dunks/ (same values largely carried from 2K25)

### Our version
- **Shot launcher names**: Pocket Jumper (button), Swing Shot (stick), Signature Pull ("go-to"), Quick Pocket Catch (no-dip; hold LT on catch), Rewind Step (step-back), Skip Gather (hop), Twirl (spin), Lean-Away (fade), Kiss Glass (bank).
- **Finish names**: Glide (normal), Backside (reverse), Teardrop (floater), Zag Step (euro), Bunny Hop (hop step), Tuck (cradle), Through Step (step-through), Air Switch (mid-air change).
- **Slam family**: Hammer (two-hand), Strong-Side / Weak-Side (hand), Rim Gauge Slam (meter/contact), Showtime (flashy), Hang (rim hang), Plant Slam (standing).
- **Stick → finish map** (right stick while driving, relative to the rim): Up = Glide; Side toward baseline = Backside; Down = Teardrop (inside 14 ft); Down-diagonal toward off-hand = Zag Step; RT + Down-diagonal = Bunny Hop; RT + Up = Hammer; RT + Left/Right = hand-specific slam; RT + Down = Rim Gauge Slam; rotate = Twirl gather.
- **Dunk/layup resolver** (ESTIMATED):
  - Dunk allowed if `distToRim ≤ dunkRange` where dunkRange = 6 ft (standing) / 11 ft (two-foot takeoff) / 13 ft (one-foot, Vertical ≥ 80) (ESTIMATED), `DrivingDunk ≥ 60` (or Standing Dunk ≥ 60 for standing), and no defender owning the landing spot unless contact package qualifies; else downgrade to the matching layup.
  - Contact slam requires the rating table above (use our own tier names: Strong, Elite, Small-Frame, Big-Frame).
- **Finish timing ("Finish Window")**: Always on. Fill bar 0→100% over the gather-to-release segment (≈350-550 ms, ESTIMATED). Clean window = last 18% of the fill at 80 rating, 25% at 99, 12% at 60 (ESTIMATED), multiplied by coverageMul re-evaluated **every frame** so a late helper visibly shrinks it. Release at "full" is ideal. Easy difficulties: Real-Rating mode (no timing) available offline only.
- **Rim Gauge Slam**: window 120 ms when open, shrinking to 30 ms when Buried (ESTIMATED from SOURCED "much bigger when open").

---

## 6. Free throws

### How it works in NBA 2K
- Hold shoot (or right stick down), release at the top of the shooting motion/meter (stick: release straight up). SOURCED https://nba.2k.com/2k26/game-guide/gameplay/
- All-Star and above: green-or-miss with a pure window; Pro and below can make "whites". SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- 2K25 retuned free throws so the FT rating matters more; low-rated shooters struggle. SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- Community guidance: ~65 FT rating ≈ 50% with decent timing; 70-80 reliable; 85+ near automatic. SOURCED https://hoopsgamers.com/nba-2k26-best-free-throw-animations-how-to-shoot-fts
- Separate meter visibility toggle for free throws in HUD settings. SOURCED https://games.gg/nba-2k26/guides/nba-2k26-guide-master-shooting

### Our version: **"Line Routine"**
- Same Clean Release maths with: no coverage, no stamina shift, `BASE_WIDTH_MS = 34` (ESTIMATED), `ratingMul` steeper: 0.55 at 50, 0.8 at 65, 1.0 at 75, 1.35 at 95 (ESTIMATED to hit SOURCED "65 ≈ 50%, 85+ near auto" for an average-skill human).
- Pressure: final 2 minutes of 4th/OT within 5 points → width ×0.9 unless "Ice Veins" trait (ESTIMATED).
- Pre-shot routine animation is skippable after first view; camera locks behind shooter.

---

## 7. Alley-oops

### How it works in NBA 2K
- Passer: double-tap Triangle/Y to throw an oop to the best cutter (that player auto-runs to the rim). Off-ball: double-tap Triangle/Y while cutting to call for it. SOURCED https://www.destructoid.com/how-to-master-alley-oops-in-nba-2k26 (search summary), https://www.magicgameworld.com/nba-2k26-dunk-guide-master-driving-standing-flashy-alley-oop-putback-dunks/
- Receiver: a finish prompt appears; press it with good timing on the meter. On higher difficulties in 2K26 the prompt is randomised among the four face buttons instead of always Square/X. SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ . 2K27 note: Rookie has no button, Semi-Pro/Pro fixed Square/X, others directional. SOURCED https://www.nba2klab.com/mike-wang-faqs
- Self-oop: 2K25 moved to Cross+Circle (A+B); 2K26 is Square+Triangle (X+Y). SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs , https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- 2K25 added contextual bounce oops when the lane is clearly open. SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- Contact alley-oop packages (2K26): Pro DD 84/Vert 70; Elite DD 92/Vert 60; Big ≥6'10" Vert 60/SD 85; Small <6'5" DD 86/Vert 85. SOURCED https://www.magicgameworld.com/nba-2k26-dunk-layup-requirements-the-complete-guide-contact-dunks/
- PC: lob/alley-oop = Numpad 3; receiver finish = Numpad 5. SOURCED https://www.magicgameworld.com/?p=119472

### Our version: **"Sky Feed"** / **"Catch Slam"**
- Double-tap lob button = Sky Feed to the highest-scoring cutter (score = rim distance, lane clearance, vertical). Self-toss off the backboard: Shoot + Lob together while moving toward the rim.
- Receiver gets a **Catch Prompt**: a face-button glyph drawn in our own style above the receiver when the ball is ~400 ms from the catch point (ESTIMATED). Easy: no prompt (auto); Normal: always Shoot button; Hard+: random among 4 face buttons (2K26 behaviour). Window = 150 ms open, ×coverageMul (ESTIMATED). Wrong button = miss/bobble. Finish type (slam vs lay-in) from ratings and package.
- Bounce feed variant auto-selected when the cutter's lane is empty and the passer is within 18 ft (ESTIMATED).

---

## 8. Putbacks and tip-ins

### How it works in NBA 2K
- When an offensive rebound is coming off the rim, crash and press shoot (Square/X); ratings and traits decide dunk vs layup. SOURCED https://www.magicgameworld.com/nba-2k26-dunk-guide-master-driving-standing-flashy-alley-oop-putback-dunks/
- 2K26 rebound timing: a green indicator flashes under the player's feet for a well-timed jump; ideal jump is just before the ball's last bounce off the rim; higher rebound ratings make the timing easier. Rebounds can still be secured without a green; if two players green, positioning, ratings and height decide. Putback dunks have their own timing element, not tied directly to the rebound meter. SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- PC: putback/receiver finish = Numpad 5. SOURCED https://www.magicgameworld.com/?p=119472

### Our version: **"Second Chance"**
- Pressing shoot (instead of rebound) while the ball is above the rim and within 4 ft of the player's reach envelope (ESTIMATED) attempts a putback: Tip (one hand, ball not secured, Standing Dunk / Close Shot < 70), Tip Slam (Standing Dunk ≥ 75 and vertical clearance), or Lay-back (otherwise).
- Timing: window of 100 ms centred on the ball's apex-to-descent crossover at reach height (ESTIMATED); show our **Board Flash** (small under-foot ring) on clean jump timing for rebounds.
- Coverage from box-out contact multiplies the window (body contact ×0.6, ESTIMATED).

---

## 9. AI shooting behaviour

- 2K26 added an **AI Shot Timing** slider (Play Now / franchise mode), separate for jumpers and layups. SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/
- Community slider makers lower CPU shot timing (e.g. 25 or 45 vs default) to stop the CPU greening everything; recommended 3PT Success values ~70-76. SOURCED (search summaries) https://www.operationsports.com/nba-2k26-the-eccentric-edition-realistic-slider-set , https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/nba-2k-basketball-sliders/26863707-stumpy-s-nba-2k26-cpuvcpu-simulation-sliders?p=26870332
- 2K25 sliders included Shot Timing Impact and Shot Coverage Impact; a 2K26 slider maker says the coverage-impact slider no longer exists. SOURCED (search summary) same OS forum thread.
- 2K25 AI difficulty considers more than shooting % (aggression, strategy changes, on-ball delays per difficulty). SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/
- Default slider value convention in 2K is 50 on a 0-100 scale. ESTIMATED (not verified on an official page this session).

### Our version: **"CPU Release Skill"**
- AI shooters use the same window maths; the AI's release error is sampled from a normal distribution with σ = lerp(45 ms, 6 ms, cpuReleaseSkill/100) × (1 + 0.5×fatigue) (ESTIMATED), mean bias 0. Separate sliders: CPU Jumper Release (default 50), CPU Finish Release (default 50).
- Additional sliders (all 0-100, default 50): Inside Success, Close Success, Mid Success, Three Success, Finish Success, Coverage Strength, Timing Strictness. Each maps linearly to a width multiplier 0.5×-1.5× (ESTIMATED).
- AI shot selection should respect the same coverage tiers: AI prefers shots at Clear or better unless shot clock < 4 s.

---

## 10. Default controls

### 10.1 Controller (2K26 defaults, PlayStation / Xbox)
| Action | PS | Xbox | Tag |
|---|---|---|---|
| Shoot / pump fake / hop & spin gather | Square | X | SOURCED https://nba2klab.com/nba2k-controls , https://www.magicgameworld.com/?p=119472 |
| Pass | Cross | A | SOURCED https://nba2klab.com/nba2k-controls |
| Bounce pass (wrap pass = double tap) | Circle | B | SOURCED same + 2K26 courtside |
| Lob / alley-oop (double tap) | Triangle | Y | SOURCED same |
| Self alley-oop | Square + Triangle | X + Y | SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs |
| Flashy pass | Cross + Circle | A + B | SOURCED same |
| Post up / quick protect (tap) / no-dip catch (hold on catch) / slow euro (hold) | L2 | LT | SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ |
| Sprint (+ dunk modifier) | R2 | RT | SOURCED https://nba2klab.com/nba2k-controls |
| Call play | L1 | LB | SOURCED same |
| Icon pass | R1 | RB | SOURCED same |
| Shot stick / dribble stick | Right stick | Right stick | SOURCED same |
| Move | Left stick | Left stick | SOURCED same |

Note: the nba2klab controls page now reflects 2K27; the base face-button map is unchanged from 2K26 per the 2K26 guides cited.

### 10.2 PC keyboard defaults (2K25 and 2K26, identical)
| Action | Key | Tag |
|---|---|---|
| Move | W A S D | SOURCED https://www.magicgameworld.com/?p=106462 , https://www.magicgameworld.com/?p=119472 |
| Sprint | Numpad Enter | SOURCED same |
| Shoot / pump fake / hop / spin gather; receiver finish; putback | Numpad 5 | SOURCED same |
| Right-stick equivalent (dribble/shot directions) | Numpad 8 / 4 / 6 / 2 | SOURCED same |
| Pass / skip pass / call for ball | Space | SOURCED same |
| Bounce/flashy/handoff pass; set screen | Numpad 1 | SOURCED same |
| Lob / alley-oop / lead to basket | Numpad 3 | SOURCED same |
| Icon pass | Numpad + | SOURCED same |
| Post up / hard stop / protect | Left Shift | SOURCED same |
| Call play / pick controls | Tab | SOURCED same |
| Jump pass | Numpad 5 + Space | SOURCED https://www.magicgameworld.com/?p=119472 |
| Timeout / pause | Page Up / Page Down | SOURCED same |

### Our version: defaults
Controller: keep the genre-standard layout (shoot = west face button, pass = south, bounce = east, lob = north, LT = post/protect/quick-catch, RT = sprint/slam modifier, right stick = **Flow Stick** for moves and Swing Shots). These are conventions, not 2K-specific art.

Keyboard (laptop-friendly, no numpad required; ESTIMATED design):
| Action | Key |
|---|---|
| Move | W A S D |
| Sprint / slam modifier | Left Shift |
| Shoot (hold/release) | J |
| Pass | K |
| Bounce pass | L |
| Lob / Sky Feed (double tap) | I |
| Post up / protect / quick catch | Space |
| Flow Stick directions | Arrow keys (Up/Down/Left/Right; diagonals by pairs) |
| Swing Shot | Down-arrow press then Up-arrow press (tempo = gap between key-down events) |
| Call play | Q |
| Icon pass | E |
| Timeout / pause | T / Esc |
Also expose a numpad preset mirroring the 2K layout for players coming from it, and full rebinding.

---

## 11. Implementation checklist (spec handoff)

1. Author per-animation `idealReleaseMs`, `setPointMs`, `signatureStrokeMs`, gather length; aim for 520-620 ms set-shot ideal releases, pull-ups +20-40 ms, quick catch −180 ms.
2. Implement Clean Release solver (§1) with the multiplier stack; unit-test that an 80-rated, Free coverage, meter-hidden, All-Star shot has width ≈ 43 ms (coverage 0.05) and a Buried one (coverage 0.9) ≈ 11 ms.
3. Coverage sampler at shot start and release (§3), every frame for finishes/slams.
4. Swing Shot stroke detector at ≥ 240 Hz input polling; latency compensation.
5. Finish Window and Rim Gauge Slam with live-shrinking windows.
6. Release Report HUD + Release Bar (own visual design), visibility toggles for jumpers / finishes / free throws separately.
7. Heat Gauge, Comfort Spots, Traits as small width multipliers only.
8. Difficulty: assist curve (whites) on Rookie/Pro only; green-or-miss above.
9. CPU Release Skill sliders.
10. Telemetry: log delta-ms, width, coverage per shot so we can reproduce 2K-like curves (target open-3 make rate for an average player at All-Star ≈ 40-45%, SOURCED 2K26 community 3PT% 35-46%).

---

## Sources
- https://nba.2k.com/2k26/courtside-report/gameplay/
- https://nba.2k.com/2k25/courtside-report/gameplay/
- https://nba.2k.com/2k26/game-guide/gameplay/
- https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- https://www.nba2klab.com/mike-wang-faqs
- https://www.nba2klab.com/videos/nba-2k26-how-to-shoot
- https://www.nba2klab.com/videos/2k25-pure-green-window
- https://www.nba2klab.com/videos/shooting-update
- https://www.nba2klab.com/videos/set-shot-specialist
- https://www.nba2klab.com/shooting-comparison
- https://www.nba2klab.com/shooting-ratings-test
- https://www.nba2klab.com/green-windows
- https://nba2klab.com/nba2k-best-jumpers
- https://nba2klab.com/nba2k-controls
- https://clutchpoints.com/gaming/exclusive-nba-2k-gameplay-director-mike-wang-reveals-biggest-changes-to-nba-2k26
- https://escapistmagazine.com/?p=283503
- https://www.newgamenetwork.com/article/2917/nba-2k26-review-shooting-movement-and-missed-potential
- https://realsport101.com/article/nba-2k26-patch-20-full-notes-major-gameplay-changes-ghost-contest-fix
- https://twistedvoxel.com/nba-2k26-gameplay-update-adjusts-contest-coverage-effectiveness/
- https://games.gg/nba-2k26/guides/nba-2k26-guide-master-shooting
- https://www.magicgameworld.com/nba-2k26-ps5-controls-guide/
- https://www.magicgameworld.com/nba-2k26-controls-guide-for-xbox-shooting-dribbling-more/
- https://www.magicgameworld.com/nba-2k26-dunk-guide-master-driving-standing-flashy-alley-oop-putback-dunks/
- https://www.magicgameworld.com/nba-2k26-dunk-layup-requirements-the-complete-guide-contact-dunks/
- https://www.magicgameworld.com/?p=128661
- https://www.magicgameworld.com/?p=128802
- https://www.magicgameworld.com/?p=119472
- https://www.magicgameworld.com/?p=106462
- https://hoopsgamers.com/nba-2k26-best-free-throw-animations-how-to-shoot-fts
- https://www.gosunoob.com/nba-2k24/shooting-slump-explained/
- https://nba2kw.com/nba-2k24-hot-zones-lethal-zones-explained-how-to-get-check-hot-zones
- https://www.operationsports.com/how-to-unlock-and-activate-takeover-in-nba-2k26
- https://www.operationsports.com/nba-2k26-the-eccentric-edition-realistic-slider-set
- https://www.destructoid.com/how-to-master-alley-oops-in-nba-2k26

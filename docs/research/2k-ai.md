# Team AI & Game Flow: NBA 2K Reference (spec input for Hardwood Heat)

Scope: NBA 2K the video game only, mainly **NBA 2K25** and **NBA 2K26**, in Play Now / quick game. This covers how 2K's team AI and game flow *behave* so Hardwood Heat can match the feel. It does **not** copy 2K's names, UI, meters, menus or brand. Every 2K feature below comes with an original Hardwood Heat name.

Legend:
- **SOURCED**: the number or fact is backed by the linked URL.
- **ESTIMATED**: our own engineering estimate, made to match the described behaviour. Tune these in playtesting.
- **(25)** / **(26)** mark which 2K version a statement applies to. **(older)** means an earlier 2K entry, used only where nothing newer was published. The behaviour is assumed to carry forward.

Research caveat: 2K does not publish most internal numbers such as timing windows in ms, AI reaction times or fatigue rates. The official Courtside Reports describe behaviour only. Where real values exist (slider defaults, playbook size, spacing slot count, etc.) they are marked SOURCED. Everything else is an ESTIMATED starting value, chosen so the behaviour described by 2K comes out right.

---

## 0. Big picture: how 2K's team AI is layered

Across 2K25 and 2K26 the AI breaks into these layers (pieced together from the Courtside Reports):

1. **Coach layer** (2K: Adaptive Coaching Engine, "ACE"). It picks plays and defensive schemes, makes substitutions, calls timeouts and adapts to what is working. It tracks success per action type, e.g. post scoring, off-screen actions, isos and rim attempts. (older 2K23: https://www.givemesport.com/88043901-nba-2k23-courtside-report-reveals-impressive-ai-gameplay-improvements, https://www.operationsports.com/os-reacts-nba-2k23-gameplay-improvements)
2. **Team offense layer**. It runs in three phases (26): **called plays**, **freelance** (continuous motion with no play called) and **drive-and-kick reads**, which can run alone or mixed. The spacing engine underneath gives 20+ adjustment spots inside the arc (25). https://nba.2k.com/2k26/courtside-report/gameplay/ , https://nba.2k.com/2k25/courtside-report/gameplay/
3. **Team defense layer**. Per-player settings cover on-ball pressure, off-ball pressure, stay-attached, screen coverage and matchups. Help logic collapses toward the rim and then recovers to shooters (26). It also handles double-team logic and screen navigation (over/under/through).
4. **Individual layer**. Ratings and tendencies decide what each player does with the ball. Gameplay sliders scale all of it.
5. **Difficulty layer**. It no longer scales just shooting %. It also scales aggressiveness, how often the coach changes strategy, on-ball reaction delay and body-up resolution (25). 2K26 adds 10 more variables (26).

**Our version: "Sideline Mind" architecture.** Build the same five layers as separate systems that share one blackboard:
`CoachBrain` → `OffenseDirector` / `DefenseDirector` → `PlayerAgent` (x10) → `DifficultyProfile` + `TuningDials` (multipliers applied everywhere). Every AI decision reads its numbers from the DifficultyProfile, never from hard-coded constants. That is the main lesson from 2K25 and 2K26.

---

## 1. Game setup & pacing

### 1.1 Quarter length, game speed, clock

How it works in 2K:
- Play Now quarter length is set from the main menu Settings, from **1 to 12 minutes**. (SOURCED, https://nba2kw.com/how-to-change-quarter-length-in-nba-2k25-mycareer-myteam-more) MyCAREER has its own setting.
- Short quarters are the usual default in 2K: **5 or 6 minutes**. (SOURCED as a general claim, https://www.nba-live.com/mto-are-short-quarters-the-standard/) Competitive 2K leagues commonly use **5-minute quarters**, and a game takes about 25 real minutes. (SOURCED, https://help.playvs.com/en/articles/6417922-nba-2k24-rulebook)
- **Game Speed** slider: community "realistic" sets use **50** for Play Now (2K25) and **48–52** in 2K26. 50 is effectively the neutral value. (SOURCED, https://www.operationsports.com/nba-2k25-sliders-from-eccentric/)
- **(26)** Overall game speed is **about 10% faster** than earlier titles, to reward quick decisions. (SOURCED: dev FAQ summary https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; the official report says only "faster", https://nba.2k.com/2k26/courtside-report/gameplay/)
- **(26 v3.0)** Added the new NBA heave rule. Heaves in the **final 3 seconds of quarters 1–3** are treated specially (no FG% penalty). (SOURCED, https://nba.2k.com/2k26/patch-updates)
- Shot clock: 24 s, reset to 14 s on an offensive rebound or kicked ball. 2K follows the league rule. (ESTIMATED, from 2K rule parity)

Typical pacing (no official data exists):
| Metric | Value | Status |
|---|---|---|
| Average half-court possession length at speed 50 | 13–16 s | ESTIMATED |
| Transition possession length | 4–7 s | ESTIMATED |
| Possessions per team, 5-min quarters (20 min of game clock) | 38–44 | ESTIMATED |
| Possessions per team, 12-min quarters | 95–102 | ESTIMATED |
| Points per possession, Pro/All-Star, evenly matched | 1.05–1.15 | ESTIMATED |
| Final score per team, 5-min quarters | 42–55 | ESTIMATED |
| Final score per team, 12-min quarters (sim-tuned) | 105–118 | ESTIMATED |
| 2K competitive league reference scores | 58–77 per team, with 111–103 an outlier (OT) | SOURCED, 2K League results via search (2kleague.nba.com game pages) |

Version differences: 2K26 plays faster than 2K25 (~10%), so possessions per minute go up slightly. 2K26 v3.0 added the heave rule.

**Our version: "Match Settings"**
- `quarterMinutes`: 1–12, default **5** (ESTIMATED, matches the 2K norm).
- `gameSpeed`: 0–100, default 50. Maps to a global animation/locomotion time scale of `0.85 + 0.003*gameSpeed`, so 50 gives 1.0 and 100 gives 1.15. (ESTIMATED)
- `clockMode`: `real` (stops on dead balls, like 2K) or `brisk` (an optional runoff of 3–5 s per dead ball, giving more realistic box scores in short quarters). (ESTIMATED; our own addition)
- Implement the heave rule: a shot from beyond half court with ≤3.0 s left in Q1–Q3 is not counted in FG attempts.
- Pacing target to validate in automated CPU-vs-CPU runs: 5-min quarters, both teams at Pro, final score per team **45–55**. Treat anything outside 38–62 as a tuning bug.

### 1.2 Quarter flow

How it works in 2K (observed behaviour, partly ESTIMATED):
- Tip-off jump ball, then alternating possession at quarter starts.
- Each quarter has natural rotation points. The CPU coach runs subs on a rotation timeline, so starters go out around the middle of Q1 and Q3 and come back late in Q2 and Q4. 2K25 exposes a "Rotation Timeline" editor. (SOURCED that it exists: 2K25 v2.0 patch notes, https://nba.2k.com/2k25/patch-updates/)
- End-of-quarter logic. The AI times plays against the game clock for buzzer beaters, holds for the last shot and launches heaves at 0–2 s. (older 2K21 next-gen: "better timing of plays against the shot clock for buzzer-beater situations", https://blog.playstation.com/2020/10/21/nba-2k21-next-gen-gameplay-courtside-report-myplayer-ai/)

**Our version: "Quarter Script"**
- When `gameClock < shotClock` and `gameClock` is between 4 and 24 s, the offense goes into **Hold-for-Last** mode. It runs out the clock until `gameClock ≈ 6–8 s`, then starts its action (a high pick or iso), so the shot goes up at 1–3 s. (ESTIMATED)
- Have 2-for-1 logic: if `gameClock` is 30–40 s when possession starts, the offense looks for a shot within 8 s. (ESTIMATED; 2K's AI is weak at this, but it is real basketball and cheap to build)
- Heave: if the ball is in the backcourt with `gameClock ≤ 2.0 s`, the ball handler launches immediately.

---

## 2. Difficulty levels

How it works in 2K:
- Six levels: **Rookie, Semi-Pro, Pro, All-Star, Superstar, Hall of Fame**. (SOURCED, https://dotesports.com/nba-2k/news/all-nba-2k25-difficulty-modes-explained , https://www.destructoid.com/nba-2k25-difficulty-modes-explained/)
- **(25)** Difficulty is **no longer just shooting percentages**. Lower levels give a less aggressive CPU offense and defense, **fewer coaching strategy changes**, **on-ball defensive reaction delays that scale per difficulty**, and more **body-up wins** for the user (blow-bys are easier). (SOURCED, https://nba.2k.com/2k25/courtside-report/gameplay/)
- **(26)** **Ten new difficulty variables** were added on top of 2K25's. The named examples are help-rotation awareness, how fast help defenders commit once called, and how fast defenders recognise a pass for a lane steal. (SOURCED, https://nba.2k.com/2k26/courtside-report/gameplay/)
- **(26)** Shooting is "green or miss" in all modes, but **timing windows scale by difficulty**. On **Pro and below**, mistimed (non-green) shots can still go in. **Free throws on All-Star and above** are pure green-or-miss with no RNG. (SOURCED, https://nba.2k.com/2k26/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k26-mike-wang-faqs)
- **(26)** On higher difficulties the alley-oop finish button is randomised across the 4 face buttons. (SOURCED, 2K26 Courtside Report)
- **(older)** In the ACE coach, Superstar and Hall of Fame give the most realistic adjustments. Lower levels see fewer double teams and fewer coverage changes. (SOURCED as 2K18-era dev notes, summarised via https://www.operationsports.com/nba-2k18-offensive-tendencies-ai-execution-motion-blog-da_czar)
- Reward multipliers for VC/currency scale by difficulty (Pro 100% up to HoF 160%). This is not relevant to Play Now feel. (SOURCED loosely, 2K24/26 guides)

Per-difficulty slider defaults: see §3. The sliders are how 2K applies most of the "shooting %" side of difficulty.

**Our version: "Challenge Tiers"**: Walk-On, JV, Varsity, Starter, All-League, Legend. Each tier is a `DifficultyProfile` holding these variables (all ESTIMATED unless noted):

| Variable | Walk-On | JV | Varsity | Starter | All-League | Legend |
|---|---|---|---|---|---|---|
| CPU on-ball reaction delay (ms) to a user direction change | 320 | 260 | 200 | 150 | 115 | 85 |
| CPU help-commit delay after the ball beats a defender (ms) | 650 | 520 | 400 | 300 | 230 | 170 |
| CPU recover-to-shooter delay after a kick-out (ms) | 600 | 480 | 380 | 300 | 240 | 190 |
| CPU pass-lane recognition delay (ms) | 500 | 400 | 300 | 220 | 160 | 120 |
| CPU help-rotation awareness (0–1 chance the correct tagger rotates) | 0.45 | 0.60 | 0.75 | 0.85 | 0.92 | 0.97 |
| CPU double-team propensity multiplier | 0.3 | 0.5 | 0.8 | 1.0 | 1.15 | 1.3 |
| Coach strategy-change check interval (game-clock s) | never | 360 | 240 | 180 | 120 | 90 |
| User body-up win bias (added to the user's win chance) | +0.25 | +0.18 | +0.10 | +0.04 | 0 | −0.03 |
| User jumper green window (ms), average shooter, open | 90 | 75 | 60 | 45 | 35 | 28 |
| Non-green shots can score? | yes | yes | yes | no | no | no |
| Free throws pure green-or-miss? | no | no | no | yes | yes | yes |
| CPU "release sharpness" (chance of a perfect release on an open look) | 0.25 | 0.35 | 0.45 | 0.55 | 0.62 | 0.68 |
| CPU shot-selection discipline (0 = takes anything, 1 = only good looks) | 0.3 | 0.45 | 0.6 | 0.75 | 0.85 | 0.92 |
| Alley-oop finish button randomised? | no | no | no | no | yes | yes |

The Varsity/Starter rows of non-green scoring and FT green-or-miss follow 2K26's SOURCED rule (Pro and below = whites can score; All-Star and above = FT green-or-miss). The 2K lab example of a ~50 ms green window (https://www.nba2klab.com/2k25-shot-profile) is the anchor for the green-window row; the per-tier values are ESTIMATED.

---

## 3. Gameplay sliders ("Tuning Dials")

How it works in 2K:
- Sliders run 0–100 with separate **User** and **CPU** columns. Picking a difficulty **loads that difficulty's default slider set**. Community sim sets start from the Hall of Fame defaults and change only a few values. (SOURCED, forum summary via search: https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/nba-2k-basketball-sliders/948738-nba-2k25-the-eccentric-edition-realistic-slider-set)
- The most complete published per-difficulty default table is for **2K23**. The slider list in 2K25 and 2K26 is nearly identical, so that table is the best available baseline. (SOURCED, https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more)
- Changes in 2K25: Shot Timing Impact and "FT Window Size" sliders are present. "Agility" appears where older lists had "Acceleration". (SOURCED from slider set listings, https://www.operationsports.com/nba-2k25-sliders-from-eccentric/)
- **(26)** New **AI Shot Timing Ability** slider in Play Now and MyNBA. It changes how well the CPU times jumpers and layups, separately from its other intelligence. (SOURCED, https://nba.2k.com/2k26/courtside-report/gameplay/) Community sim sets drop it to **25** because the default lets the CPU green nearly every semi-open shot, then raise shot-success sliders to make up for it. (SOURCED, https://www.operationsports.com/nba-2k26-the-eccentric-edition-realistic-slider-set/)

### 3.1 Default slider table by difficulty (2K23 baseline; R / SP / P / AS / SS / HoF)

SOURCED (hoopsgamers 2K23 table). "50" means 50 at every level.

**Offense**
| Slider | User | CPU |
|---|---|---|
| Inside / Close / Mid / 3PT / Layup / Alley-oop / Contact shot success | 70/60/54/52/50/50 | 30/40/47/50/53/56 |
| Shot Coverage Impact | 50 | 50 |
| Shot Timing Impact | 50 | 0/0/50/50/50/50 |
| Dunk in Traffic Frequency | 50 | 50 |
| Dunk in Traffic Success | 50 | 25/40/50/52/54/56 |
| Pass Accuracy | 50 | 50 |
| Ball Security | 100/90/80/50/50/50 | 0/40/80/80/90/100 |
| Body-Up Sensitivity | 50 | 50 (80 at AS) |
| Pass Speed | 50 | 50 (80 at AS) |
| Free Throw Difficulty | 50 | n/a |

**Defense**
| Slider | User | CPU |
|---|---|---|
| Driving / Inside Contact Shot Frequency | 65/62/60/55/50/50 | 35/38/40/45/50/50 |
| Layup Def. Strength (Takeoff / Release) | 30/35/40/50/50/50 | 70/65/60/50/50/50 |
| Jump-shot Def. Strength (Gather / Release) | 30/35/40/50/50/50 | 70/65/60/50/50/50 |
| Help Defense Strength | 50 | 50 |
| Steal Success | 50 | 40/45/50/50/50/50 |

**Attributes** (multiplier on ratings; User is 50 everywhere)
| Slider | CPU |
|---|---|
| Acceleration/Agility, On-Ball Def, Ball Handling | 40/42/45/50/50/50 (BH: 40/40/45/50/50/50) |
| Stealing, Blocking | 10/20/40/50/50/50 |
| Off. Awareness | 10/20/30/50/50/50 |
| Def. Awareness | 10/20/30/40/50/50 |
| Hustle, Hands, Off/Def Rebounding | 30/35/40/50/50/50 |
| Off/Def Consistency | 20/25/30/50/50/50 |
| Vertical, Strength, Stamina, Speed, Durability, Dunking, Fatigue Rate | 50 |

**Tendencies**: every one is 50 for both sides at every level except **Contest Shots** (User 60/58/55/50/45/40, CPU 25/30/35/45/50/50). The tendency list: Take Inside / Close / Mid / 3PT shots, Post Shots, Attack the Basket, Look for Post Players, Throw Alley-oops, Attempt Dunks, Attempt Putbacks, Play Passing Lanes, Go for On-Ball Steals, Contest Shots, Backdoor Cuts.

**Fouls** (same for both sides): Over-the-back 30/35/40/50/50/50, Charging 20/25/30/40/50/50, Blocking 20/25/30/40/50/50, Reaching 30/35/40/60/70/70, **Shooting 30/40/50/90/90/90**, Loose ball 30/35/40/50/60/60, Illegal screen 50.

**Movement** (same at all levels): Speed with ball max/min rating 60/30, Accel with ball 60/30, Speed without ball 75/35, Accel without ball 75/35. These map rating to speed, so a 99-speed player runs at slider 60 with the ball and 75 without. The ball handler is always slower than off-ball runners.

### 3.2 What sim players change (shows where the defaults feel wrong)
From 2K25 and 2K26 community sim sets (SOURCED, https://www.operationsports.com/nba-2k25-sliders-from-eccentric/):
- Help Defense Strength **90**, Defensive Awareness **100**, Hustle **100**. The default help is too passive.
- Jump-shot defense Gather/Release **70/75**, Layup defense Takeoff/Release **60/65**. Contests count for more.
- Off/Def Consistency **0**, so there are fewer random hot and cold swings.
- Pass Accuracy **25**, Pass Speed **25**. Lazy passes get picked off more often.
- Body-Up Sensitivity **85**. Drives get stopped more easily.
- Tendencies: Contest Shots 100/80, Play Passing Lanes 100/80, Go for On-ball Steals 100/80.
- Foul sliders mostly near 100 in 2K25, because the defaults produce too few free throws.
- **(26)**: CPU shot timing **25**, shot success raised (Inside 65 / Close 70 / Mid 75), Game Speed **48**. A 2K26 complaint is that the AI **won't attack the basket** and settles for jumpers. (SOURCED, https://www.operationsports.com/nba-2k26s-ai-refuses-to-attack-the-basket-can-it-be-fixed)
- Coach-side sim settings: ACE on for offense and defense, timeouts/minutes/subs Auto, sub method ACE, freelance series order **Dynamic**, series repeat **Do Not Repeat**.

**Our version: "Tuning Dials"**
- Use the same 0–100 User/CPU pairs. A 50 maps to ×1.0. Use a non-linear mapping, `mult = 2^((v-50)/50)`, so 0 gives ×0.5 and 100 gives ×2.0 (ESTIMATED). Apply that multiplier to the relevant probability's odds, not to the raw probability, so values never go above 1.
- Ship a tier → dial preset that copies the 2K23 table *shape* (user gets help on low tiers, CPU gets help on high tiers). Adjust it as follows, since sim players say the defaults are weak here:
  - Legend/All-League preset: Help Defense Strength 65, Shooting Foul 70, Reaching Foul 60. (ESTIMATED)
  - Add a **"CPU Release Sharpness"** dial (our version of AI Shot Timing Ability), default 50, mapped to the tier's perfect-release chance.
- Rename every dial in our own words. For example, "Rim Finish %", "Contest Bite", "Help Eagerness", "Ball Glue" (ball security), "Burst Speed (ball)".
- Validation harness: a headless CPU-vs-CPU batch of 200 games per preset. Assert FG% 45–49, 3P% 34–38, FTA 18–24 per team per 48 min, TOV 12–15, and **≥ 28% of FGA at the rim**. The last check guards against 2K26's "won't attack" failure. (ESTIMATED targets)

---

## 4. Coach AI: play calling, game plans, adaptation

How it works in 2K:
- **Coach Settings** (25), from a 2K25 settings guide: Adaptive Coaching Engine (Off / Offense / Defense / Both), Timeout (Auto/Manual), Player Minutes (Auto/Manual), Substitution (Auto/Manual), Substitution Method (ACE / Rotation), Offensive PlayVision (All plays / …), PlayVision Display (Lite / Full / Lite+Full), Playcalling Messages, Offense Playcalling (Auto/Manual), Defense Playcalling (Auto/Manual), **Late-game Fouling** (Auto/Manual), Team Communication, **Freelance Series Order** (Dynamic / …), **Freelance Series Repeat** (Repeat on success / Do not repeat), **Teammate Cut to Basket** (Auto/Manual). (SOURCED, https://www.oneesports.gg/nba2k/nba-2k25-best-settings-video-controller/)
- Some guides also list a play-calling mode where the coach suggests and you confirm. (Low-confidence guide: https://www.ludo.guide/guide/nba-2k24/tips-secrets/effective-playcalling-offensive-flow/coach-settings-playbook-customization)
- **Offensive Tempo** and **Offensive Rebounding** are team strategy settings. When ACE controls offense they are set to Auto. (2K25 v3.0 patch: these settings can now be edited with ACE off, https://www.nba2klab.com/nba2k-patch-notes/patch-notes-nba-2k25-v-3-0)
- Coach sliders under Gameplan include **Help Defense**. Raising it to ≥65 gives earlier help. (SOURCED, forum via search, https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/nba-2k-basketball-sliders/949493-beat-defensive-settings-to-defend-the-paint)
- **Game Plans** (older 2K21, still present). There are **8 preset plans** in the OTFC panel. Examples: "Play Through Star", where the coach finds the best scorer, runs only that player's scoring actions and sets tempo and rebounding to suit; and "Pound the Ball Inside", which runs post actions for the best post scorer. (SOURCED, https://blog.playstation.com/2020/10/21/nba-2k21-next-gen-gameplay-courtside-report-myplayer-ai/)
- The coach **measures success per action type** (post, off-screen, iso, rim finishes) and leans into what works. On defense it adjusts coverage and doubles against hot actions. (older 2K23, see §0 links)
- Playbooks hold **up to 80 plays** (26). (SOURCED) Playbooks can be saved and shared (25). (SOURCED)
- **Favorite plays** go on the D-pad. They can be set separately for starters and bench (older 2K21, SOURCED above). Some guides report **8** favorite slots (low confidence).
- **(25 v8.0)** "Custom" on-the-fly lineups can be set in Coach Gameplan. (SOURCED, https://nba.2k.com/2k25/patch-updates/)

**Our version: "Sideline Mind" coach**
- **Action ledger.** For each action family (`PnR_ball`, `PnR_roll`, `Iso`, `Post`, `OffScreen`, `Handoff`, `Cut`, `Transition`, `SpotUp_kick`), track `possessions, points` over a sliding window of the last 12 possessions per team. (ESTIMATED)
- **Offense play selection** each half-court possession:
  1. `P(run called play)` = tempo-dependent base: **0.55 at Slow, 0.40 at Normal, 0.25 at Fast** (ESTIMATED). Otherwise run Flow (freelance).
  2. Pick a play family by softmax over `expectedPPP(family) = prior(roster fit) * 0.6 + ledger PPP * 0.4`, temperature 0.35. (ESTIMATED)
  3. Within the family, pick the play whose primary option is the highest "usage weight" player on the floor.
- **Defensive adaptation**, at each strategy-check interval (per difficulty, §2):
  - If one offensive player has scored ≥ 30% of his team's points in the last 6 minutes of game time and ≥ 8 points: raise the double-team propensity on him (§6.5) and set his defender to "Tight".
  - If the opponent's ledger PPP on PnR > 1.15 over ≥ 6 PnRs: change screen coverage (Drop → Hedge → Switch → Blitz).
  - If the opponent's 3PA share > 45% and 3P% > 40% over ≥ 10 attempts: set off-ball pressure to Tight on the top two shooters ("Glue On").
- **Game Scripts** (our version of Game Plans, 8 presets): Feed the Star, Inside Grind, Five-Out Spray, Pick-and-Roll Heavy, Run & Gun, Grind Clock, Switch Everything, Pack the Paint. Each is a bundle of tempo, rebounding, play-family weights and defensive settings.
- **Coach Settings menu** with original names: "Coach Brain" (Off/O/D/Both), "Timeouts", "Minutes", "Subs", "Sub Style" (Smart / Rotation), "Route Glow" (play path display: Off / Minimal / Full; our version of PlayVision), "Play Calling", "Clock Fouls" (late-game fouling), "Flow Order" (Dynamic / Fixed), "Flow Repeat", "Auto-Cut Teammates".

---

## 5. CPU offense

### 5.1 Spacing

How it works in 2K:
- **(25)** A new spacing engine has **20+ adjustment locations inside the 3-point line**. Freelance was rebuilt around it, and the AI's reaction to double teams now puts spacing first. (SOURCED, https://nba.2k.com/2k25/courtside-report/gameplay/)
- **(25)** Cut-to-basket logic was revamped to cut down on **badly timed cuts** in freelance. That leaves driving lanes and drive-and-kick chances open. (SOURCED, same)
- **(older 2K21)** Against a double team, off-ball players **move less and space out** behind the arc for spot-ups. Pick-and-roll and iso spacing adjust when the ball is driven. (SOURCED, PlayStation Blog 2K21 link above)
- **(26)** With a user-controlled player (MyPLAYER), AI teammates space around the user's off-ball position. (SOURCED)

**Our version: "Floor Grid"**
- 5 perimeter slots (2 corners, 2 wings, top), 4 short-corner/dunker slots, 4 elbow/slot spots, and about 12 lane/mid spots. That gives 25 named spots. A spot's score is `openness + roleFit − crowding`. (ESTIMATED geometry: corners at (±6.6 m, 0.9 m from baseline); wings at 45° and 7.3 m from the rim; top at 7.6 m)
- Spacing rule: keep ≥ 4.5 m between any two off-ball teammates (ESTIMATED; most 2K "bad spacing" complaints come down to two players on one spot).
- **Drive response**, when the ball handler crosses the arc going downhill:
  - Same-side corner shooter stays put (the "drift lock").
  - Wing shooter on the drive side **lifts** 1–2 m toward the slot.
  - Weak-side wing **drifts** to the corner if the corner is empty.
  - Big **dunker-slides** to the baseline side opposite the help.
  - All four moves trigger in 150–300 ms (ESTIMATED).
- **Double-team response**: every off-ball player moves to the nearest perimeter slot. One "release valve" (the closest non-trapped player) moves to the open middle (the 4.5 m arc around the free-throw line). Movement is capped at a 1.5 m step every 0.8 s, so it stays readable for the passer.
- **Cut timing gate**: a cutter only cuts when (a) his defender's head is turned (ball-watching) or overplaying, and (b) the lane he cuts through holds no teammate's drive path for the next 1.2 s. (ESTIMATED; this is our version of 2K25's "fewer untimely cuts")

### 5.2 Three-phase offense (plays / flow / drive-and-kick)

How it works in 2K:
- **(26)** The offensive AI runs **plays**, **freelance**, or **drive-and-kick**, alone or mixed. The drive-and-kick module works *outside* plays. It reads defender rotations to find open shooters, chains drive → catch → drive sequences, and finds the popper in pick-and-fade. (SOURCED, https://nba.2k.com/2k26/courtside-report/gameplay/)
- Freelance types (older 2K24): **Motion** builds actions automatically around the best players on the floor and shifts between 3-out, 4-out and 5-out. **Comp/competitive freelance** puts the AI in a static five-out with no auto cuts or passes, for users who want full control. (SOURCED via search snippets, https://www.vhpg.com/?p=51303) Team-specific freelance packages also exist.
- Freelance "series" are ordered and repeated by the Coach Settings above (Dynamic order, repeat on success / do not repeat).
- **(26)** Known weakness: the AI doesn't attack the rim enough (§3.2).

**Our version: "Three-Gear Offense"**
- **Gear 1, Called Play**: a scripted sequence of node steps (screens, cuts, handoffs) with reads at each node. Abort to Gear 2 when the shot clock < 8 s or 2 consecutive reads fail.
- **Gear 2, Flow** (our name for freelance). The packages are "Five-Out Spread", "Four-Out One-In", "Motion Mix" (adaptive 3/4/5-out) and "Static Spread" (for users who want control). Flow runs short **series** of 2–3 actions (e.g. high PnR → swing → DHO). Order: Dynamic means the next series is picked by ledger PPP, Fixed means round-robin. Repeat: on success, run the same series again with 50% probability.
- **Gear 3, Kick-Out Reader** (our version of drive-and-kick). This is a module that runs over gears 1 and 2. It triggers whenever a ball handler gets *downhill*: his defender is beaten by ≥ 0.6 m, or he reaches the restricted-area boundary plus 2 m. Each tick (every 100 ms) it scores the possible receivers: `openness(receiver) * shotQuality(receiver) − passRisk(lane)`. It passes if the best receiver beats the handler's own `finishValue` by margin `m`. Set `m` by tier (ESTIMATED): Walk-On 0.15 (CPU rarely kicks), Legend 0.02 (kicks crisply). After the catch, the receiver gets a **catch-and-attack check**: if his closeout defender arrives with momentum toward him at > 4 m/s, he attacks the closeout (one-dribble pull-up or drive) instead of shooting.

### 5.3 Shot selection & how often the CPU shoots / drives / passes

How it works in 2K:
- Player behaviour comes from per-player tendencies (shot zones, drive vs pull-up, pass vs shoot), scaled by the team **Take X Shots / Attack the Basket / Look for Post** sliders (default 50). (SOURCED, slider list above)
- Higher difficulties mean better shot selection and fewer "hero" shots. Lower difficulties make the CPU passive and less aggressive. (SOURCED in general terms, 2K25 Courtside Report)
- Late in the shot clock the CPU forces a shot. Some guides describe a "Shot Clock Cheese" setting that makes the AI create a late-clock shot (low-confidence guide).

**Our version: "Shot Diet"**: each touch is a utility choice between SHOOT, DRIVE, PASS, POST and RESET.
- `U(shoot) = shotMake%(zone, contest, fatigue) * points * discipline_adj + clockPressure`
- `clockPressure = max(0, (6 − shotClock)/6) * 0.4` (ESTIMATED): the urge to shoot rises sharply below 6 s.
- `U(pass) = max over receivers of (receiver's next-best U * 0.92) − turnoverRisk`. The 0.92 discount stands for the time a pass costs.
- `U(drive) = P(beat defender) * rimFinish% * 2 + P(kick) * kickValue`
- Choose with softmax. Temperature = `0.6 − 0.5*discipline` (tier variable from §2), so Legend picks near the max and Walk-On is noisy.
- Usage weighting: multiply SHOOT/DRIVE utility by `usage^0.5`, where usage is a 0.6–1.6 per-player value (stars about 1.4). This copies 2K's tendency to put the ball in stars' hands.
- Target touch distribution in the half court (ESTIMATED, sim-tuned): passes per possession ~2.8–3.5; 38% of possessions end in a drive attempt or a drive-and-kick; 3PA share 38–42% of FGA; rim attempts ≥ 28%.

### 5.4 Quick plays / user-called actions

How it works in 2K:
- **(26)** Off-ball **Quick Plays**: from off the ball you can tell the ball handler you're coming to set a screen, or call a quick post-up or floppy action for yourself. (SOURCED)
- Calling plays: **L1/LB** opens the call-play menu. Favorite plays sit on the D-pad. Holding L1 calls a ball screen. Tapping cycles the screen side. (SOURCED, https://realsport101.com/article/nba-2k25-controls-guide)
- Screen setting (26): a slight left-stick tap turns the screener 45°, and tapping the opposite way turns him 180°. (SOURCED)
- "Call for Pick and Roll vs Fade" is a controller setting (Auto/Manual). (SOURCED, oneesports)

**Our version: "Snap Calls"**: a radial menu on the play-call button with 4 instant actions (Ball Screen / Re-screen flip, Post Me, Flare for [player], Clear Out). Each one adds a weight bump of +1.5 to that action family for the next 6 s in the OffenseDirector. Players then run the action with their normal AI.

---

## 6. CPU defense

### 6.1 Man defense: per-player settings

How it works in 2K (25), via Pause → Gameplan → Defensive Settings:
- **On-Ball Pressure**: Gap / Normal / Tight / Smother (some guides list these four). Gap sags off non-shooters to take away the drive, and Tight/Smother crowds shooters and creators.
- **Off-Ball Pressure**: Loose / Normal / Tight (deny). **(26)** Help defenders' positioning now **depends on the off-ball pressure you assign** plus where the ball is relative to the rim. (SOURCED, 2K26 Courtside Report)
- **Stay Attached** (per player): Always / Never / Auto. "Always" means he never leaves his man to help, which is used on elite shooters. "Never" makes that defender a designated helper. (SOURCED in use, https://www.operationsports.com/nba-2k25-sliders-from-eccentric/)
- **Screen coverage** per player, including **Hedge** options (e.g. Hard Hedge) and **Switch on PnR**. Operation Sports reports that Switch on PNR works after the 2K25 patches, while off-ball pressure, stay-attached and transition/wall settings only "kind of work". **Team focus** in the pause menu **overrides** player focus when they conflict. (SOURCED summary of https://operationsports.com/nba-2k25-defensive-settings-mostly-working-right-post-patch)
- **Matchups** are set pre-game or in-game (Gameplan → Defensive Settings → Matchups). 2K25 v2.0 fixed manual matchups resetting after timeouts. (SOURCED, https://hoopsgamers.com/nba-2k-tips-how-to-switch-on-defense-all-modes , 2K25 patch notes)
- **(25)** Help logic was rebuilt for better pursuit angles and rotations. (SOURCED)
- **(26)** AI defenders pick better routes **over, under or through** screens depending on the strategy. (SOURCED)

**Our version: "Assignment Card"** per defender:
- `onBall`: Sag / Neutral / Press / Hound → stance distance to the ball handler at the 3PT line = **2.4 / 1.6 / 1.1 / 0.8 m** (ESTIMATED). Bigger distance = harder to blow by, more open pull-up.
- `offBall`: Sink / Neutral / Deny → position on the line from man to ball at **55% / 35% / 15%** of the man-to-ball distance from the man (ESTIMATED). Deny also turns his chest toward the passing lane.
- `glue`: Auto / Glued / Helper. Glued players are left out of help assignment. Helper players get a +0.3 m sink and first priority for help.
- `screenCoverage` (per defender, overridden by team setting): Drop / Over / Under / Hedge-Soft / Hedge-Hard / Switch / Blitz.
- A team-level setting always overrides a player-level one, like 2K.

### 6.2 Help & rotation ("Collapse & Recover")

How it works in 2K (26): when the ball gets near the rim, defenders collapse to protect the paint, then recover to shooters. That opens passes for the offense and passing-lane chances for the defense. (SOURCED) Difficulty scales rotation awareness, help-commit speed and pass recognition (§2). Community sims push Help Defense Strength up to 90 because default help is too soft.

**Our version, the help state machine for each off-ball defender:**
1. `GUARD` → normal position (per §6.1).
2. Trigger `TAG` when the ball handler's projected position in 0.4 s is inside 4.5 m of the rim *and* his on-ball defender is beaten (behind him, or lateral gap > 0.8 m). Help candidates are scored by `distanceToHelpSpot + glueBias + (manIsShooter ? 1.5 m penalty : 0)`. The lowest score helps (one primary helper; a second helper only if the driver keeps coming and the primary is beaten).
3. Commit delay = tier help-commit delay (§2), ±20% jitter.
4. `ROTATE`: the next-closest defender "sinks and splits" between the two shooters nearest the vacated man (the "X-out"). With probability `1 − helpRotationAwareness` (§2) he stays home instead. That leaves an open shooter on lower tiers, which matches 2K's easier difficulties.
5. `RECOVER`: on the kick-out, the closest defender closes out. Closeout speed is 85% of sprint for the first 70% of the distance, then chop steps. Arriving at > 4 m/s gives the shooter a 'blow-by' bonus, and arriving ≤ 2.5 m/s with hands up gives the full contest. (ESTIMATED)
6. Everyone else resets to `GUARD` within 1.0 s.

### 6.3 Contests (team-relevant parts)

How it works in 2K:
- **(25)** The contest system uses dynamic weighting. It compares defensive impact at the **start of the shot** with impact at the **release**. Perimeter/interior defense ratings and **height difference** matter more. (SOURCED)
- **(25 v2.0)** Hand-down situations no longer count as "tight", and open shots got a slight buff. (SOURCED)
- **(26)** Hands-up, no-jump and jumping contests were rebalanced. **If the defender jumps early and the shooter releases as he lands, the defender's impact drops a lot**, even in the paint. (SOURCED, nba2klab FAQ) 2K26 v2.0 reduced "ghost contests". (SOURCED)

**Our version: "Contest Bite"**: `contest = w_gather * impact(t_gather) + w_release * impact(t_release)`, with w = 0.35/0.65 (ESTIMATED). `impact = f(distance, handsUp, airborne, heightDiff, defRating)`. A defender who is descending (vertical velocity < 0 at release) has his impact multiplied by 0.35.

### 6.4 Zone defense & press

How it works in 2K:
- Zones (2-3, 3-2, etc.) and presses are chosen from the defensive sets menu (D-pad left on defense, or the L1 call menu in 2K26 guides). (SOURCED via search: https://www.magicgameworld.com/nba-2k26-how-to-call-3-2-zone-2-3-zone-defense/)
- **(26 v2.0)** 3-second logic was improved to handle 2-3 zones and stop exploits. (SOURCED, https://nba.2k.com/2k26/patch-updates)
- Some freelance packages are known in the community as "zone busters". For example, a 3-out "active" motion set works well against a 2-3. (SOURCED loosely, search snippet)

**Our version: "Shape Defense"**
- Zones are areas assigned to each defender, plus rules. 2-3: two top defenders cover from the arc to the elbow on their side; three back defenders cover the block and corner on each side plus the middle. When the ball goes to a corner, the near-side back defender closes out and the middle back slides to the block. Every defender sets their position from ball location using a lookup over a 7×5 court grid (ESTIMATED; a hand-authored table per zone).
- Defensive 3-seconds: count time in the lane only when no offensive player is within 1.8 m (an arm's length plus a step). Whistle at 3.0 s.
- CPU coach uses a zone when (a) the opponent's team 3P% < 33% over ≥ 10 attempts, or (b) the opponent's rim-attempt PPP > 1.35. Probability scales with tier (Walk-On 0, Legend 1.0). Zone is used for ≤ 4 possessions at a time before it is re-evaluated. (ESTIMATED)
- Press: full-court 2-2-1 after made baskets only when trailing by ≥ 8 points with ≤ 4 minutes left. (ESTIMATED)

### 6.5 Double teams

How it works in 2K:
- **(26)** Double-team logic tracks moving targets better, picks out dangerous players, **anticipates when to send** and **closes out more intelligently** after the trap. (SOURCED)
- **(older 2K21)** The user can **hold L1 to call help**, which puts the user in control of help timing. It used to only call a double. (SOURCED) A 2K25 controller setting chooses the "Help Defense Button Function" (e.g. Double Team), and another sets "Double Team Reaction" (Manual/Auto). (SOURCED, oneesports)
- Dev notes from older versions say early doubles were a problem. The ACE coach should make small adjustments instead of doubling straight away. (SOURCED, older)

**Our version: "Trap Call"**
- Trigger: offensive player with heat ≥ threshold (`hotness` from §11) *or* post-up position within 3.5 m of the rim *or* a star iso above the arc. Then `P(send double per possession) = base 0.15 * tier.doubleMult * coachBoost`, where coachBoost is 2.0 when the Sideline Mind flagged him (§4).
- Timing: send on the **first dribble** in post-ups or the **second dribble** on perimeter isos. Never send while the target is facing a passing lane to an open shooter (ESTIMATED).
- The doubler is the defender whose man is the worst shooter within 6 m. The rest go into a "shrink" rotation (each moves 1 slot toward the ball, leaving the farthest-from-ball shooter open).
- Exit: the trap breaks the instant the ball is passed. The doubler recovers to the nearest unguarded player.

---

## 7. Transition & fast breaks

How it works in 2K:
- Transition is driven by team settings. **Offensive rebounding**: Crash Offensive Glass / Balanced / Limit Offensive Rebounds (get back). **Tempo**: a slower or faster offense. Both are editable even with ACE off (25 v3.0). (SOURCED: patch, plus https://www.ludo.guide/... and OS forum snippets)
- The defense has a "transition / wall" style setting that OS says works only partly (25). (SOURCED)
- **(25 v3.0)** Bump steals right after a possession change were made **less effective**, and ball handlers get **slightly longer stuns after steals**. (SOURCED, via patch summaries https://dexerto.com/nba-2k/nba-2k25-update-4-0-patch-notes-season-4-changes-explained-3023888 and nba2klab v3.0)
- MyNBA sim pace values show where the defaults sit. Community sim sets use Team Pace about 45–50 and Fastbreak about 32–36. (SOURCED loosely, search snippet referencing https://outsidergaming.com/nba-2k21-sliders-guide-for-a-realistic-experience/)

**Our version: "Break Logic"**
- After a defensive rebound or steal, each of the 5 offensive players gets a lane role in the first 0.5 s: **Outlet** (closest guard to the rebounder, ≤ 6 m), **Ball** (the rebounder or the outlet receiver), **Wings ×2** (sprint the sidelines to the corners), **Trailer** (the rebounder, if a big, jogs to the top of the key).
- Push decision: the ball handler pushes if `attackers ahead of the ball − defenders ahead of the ball ≥ 1` *or* the tempo setting is Fast and no defender is set in the paint. Otherwise, **pull it out** when the third defender gets back. That flows into Gear 2 (Flow) within 1.5 s.
- Defense "Get Back" setting: Crash (2 crash, 3 get back), Balanced (1 crash), Get Back (0 crash; the two players furthest from the rim sprint back on release). The first player back runs to the restricted area and the second takes the ball. (ESTIMATED; standard basketball.)
- Rebound crash odds feed the box-score target: offensive rebound rate of 22–27% at Balanced. (ESTIMATED)
- 2-on-1 and 3-on-2 reads are handled by the Kick-Out Reader (§5.2), with the same scoring and a higher openness weight.

---

## 8. Substitutions & fatigue

How it works in 2K:
- Substitutions are **Auto by default**. Manual subs are also available. You can pause and queue subs, and they go in at the next dead ball. (SOURCED, https://www.wepc.com/gaming/nba-2k24-substitutions/)
- **Substitution Method**: **ACE** (based on scorers and the game plan) or **Rotation** (follows the coach's rotation preferences, *playing time and fatigue*; players come out when tired). (SOURCED, https://www.magicgameworld.com/nba-2k26-how-to-change-substitution-settings-automatic-manual-sub-method-guide/)
- The **on-the-fly substitution overlay** shows each player's energy %. 2K25 v7.0 fixed that % display. A "Hot" label appears in the subs menu (25 v2.0). The AI no longer refuses to sub out players on long hot streaks (25 v1.4 fix). (SOURCED, 2K25 patch notes)
- **Fatigue**: Fatigue Rate and Stamina sliders (default 50). Fatigue can be toggled on or off in settings. An empty energy bar **lowers attribute ratings**. Jump shots get **slower and harder to time** at low stamina (2K23 and 2K26 guides). (SOURCED, https://www.dbltap.com/posts/nba-2k23-stamina-explained-01gd4azdpgpw , https://www.magicgameworld.com/nba-2k26-stamina-fatigue-guide-outlast-everyone-on-the-court/)
- **Adrenaline**: **3 boost bars per possession**, restored on shot-clock resets. Hard launches, explosive sprints and (26) spamming escape moves or repeated "dexing" each use one. Quick Protect does not. With all 3 gone, explosive launches are slower. (SOURCED: 2K23 baseline https://www.dbltap.com/posts/nba-2k23-stamina-explained-01gd4azdpgpw ; 2K26 "works like 2K25 with minor tweaks" https://www.nba2klab.com/nba-2k26-mike-wang-faqs)
- 2K26 v2.0: in 1v1 modes, energy resets on change of possession (not relevant to 5v5). (SOURCED)

**Our version: "Gas Tank" + "Burst Charges"**
- Energy E is 0–100. Drain per second of game clock (ESTIMATED; scaled by `(100 − stamina)/50 + 0.5` and the Fatigue Rate dial):
  - standing/jogging: 0.12; running: 0.30; sprinting: 0.90; active on-ball defense (Lockdown Stance held): 0.55; contact events (post-ups, body-ups, screens): 0.6 each.
- Recovery: bench +1.6/s of game clock; free-throw and dead-ball time +0.10/s on court; timeout +8 instantly, +4 extra per quarter break, and +20 at halftime. (ESTIMATED)
- Effects (ESTIMATED): below 70, speed/accel −5% and shot release +15 ms slower. Below 50, −10% and +30 ms, and the green window shrinks by 15%. Below 30, ratings −12% across the board.
- Burst Charges: 3 per possession, refilled on shot-clock reset. Each hard first-step launch or sprint-burst uses 1. Three escape moves within 2.0 s also use 1 (copying 2K26's anti-spam rule). With 0 charges, launch acceleration ×0.75.
- **CPU auto-sub (Rotation style)**: each player has a target minutes value (starters 32–36 of 48, scaled to quarter length). Sub out when `E < 62` *or* minutes are over the scheduled stint. Sub in when the bench player's `E > 90` *and* a dead ball comes. **Smart style** keeps a "Sizzle" (hot) player in until `E < 45`. In the last 4 minutes of a close game (margin ≤ 8), starters stay in unless `E < 35`. (ESTIMATED)
- Fouls in sub logic: 2 fouls in Q1, 3 in Q2, 4 in Q3 → sit until the next quarter (CPU only, Smart style). (ESTIMATED)

---

## 9. Timeouts & reviews

How it works in 2K:
- Timeout button: **View** (Xbox) or **Share/Touchpad** (PS). The user can call it while on offense or after a made basket. The same button triggers a **Coach's Challenge** after a foul or violation, **one challenge per game**. (SOURCED, https://realsport101.com/article/nba-2k25-controls-guide)
- Timeout coach setting is Auto or Manual. With Auto, the coach calls timeouts. With ACE, timeouts tie into the gameplan clipboard. (older 2K17: clipboard-style timeout flow, SOURCED via search)
- Timeouts reset some fatigue and let you change strategy. (SOURCED in general terms, 2K26 stamina guide)

**Our version: "Huddle" & "Review Flag"**
- Team timeouts: 7 per game. At most 2 can be used in the last 3:00 of Q4 (league-style; ESTIMATED).
- **CPU timeout triggers** (Auto): (1) the opponent goes on a **run ≥ 8–0** (tier-dependent: Legend 7–0, Walk-On 12–0); (2) the average on-court energy of its five is < 55; (3) last 24 s of a 1–3-possession game with the ball in the backcourt, to advance the ball (allowed in Q4 under 2:00); (4) to set a last-shot play when `gameClock ≤ 24` and the game is tied or the margin ≤ 3. Never call one when 0–1 timeouts are left before the last 2:00. (ESTIMATED)
- A huddle opens the Game Script menu (§4) and quick subs, and applies the timeout energy recovery.
- Review Flag: 1 per game, kept if successful. It works on out-of-bounds, blocking/charging calls and goaltending. Resolve it by replaying the deterministic event log.

---

## 10. End-of-game situations

How it works in 2K:
- **Late-game Fouling** coach setting: Auto (the AI fouls intentionally when trailing late) or Manual. Guides recommend Manual for full control. (SOURCED, https://www.oneesports.gg/nba2k/nba-2k25-best-settings-video-controller/ , https://diamondlobby.com/nba-2k24/best-defensive-settings-for-nba-2k24-myteam/)
- **Intentional foul** button: Touchpad / Back (Xbox) on defense. (SOURCED, https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox)
- (26 v2.0) Intentional fouls by CPU players no longer count toward the player penalty in Starting 5. (SOURCED)
- Clock-aware play timing for buzzer beaters (older 2K21, §1.2). Heave rule (26 v3.0).

**Our version: "Closing Time" logic**
- Trailing team on defense, Q4/OT: foul intentionally if `deficit ∈ [4, 9]` and `gameClock ≤ 0:45`, or `deficit ∈ [1, 3]` and `gameClock ≤ shotClock` (the leader can run the clock out). The fouler is the closest defender to the ball who has ≤ 4 fouls, and the target is the worst FT shooter on the floor if a defender is near him (≤ 2 m). (ESTIMATED)
- Leading team on offense: at `gameClock < 35` with the lead, **milk mode**. Don't shoot until the shot clock ≤ 5, spread to five-out, and the best FT shooter goes to the ball.
- Up 3 with ≤ 7 s left and the opponent in the frontcourt: **foul-up-3** with probability by tier (Walk-On 0, Varsity 0.3, Legend 0.75). (ESTIMATED)
- Down 3 with < 10 s: the offense looks only for 3s. Down 2: the coach picks a 2 or a 3 by the team's PPP on each (prefers a rim attack if the rim PPP > 1.1).
- After a timeout in the last 24 s: the inbound runs a set play (sideline out-of-bounds playbook family).

---

## 11. Momentum, crowd, hot streaks

How it works in 2K:
- The visible "meter" momentum system (2K's activatable boosts) is **only in MyPLAYER modes**. It does **not** apply in Play Now. (SOURCED, https://www.operationsports.com/how-to-activate-takeover-in-nba-2k25 , https://primagames.com/tips/how-to-activate-takeovers-in-nba-2k25)
- In Play Now, streaks show up as a **"Hot" status per player** (seen in the subs menu, 25 v2.0 fix). Older versions had a 5-state hot/cold rhythm that also counted defense and ball control (2K14). Hot zones on the court give a shooting boost when a player has been hitting from a zone (2K21–23 testing). (SOURCED, https://www.osftw.com/features/1732/nba-2k14-developer-diary-player-rhythm-personality-badges-more , https://sportskeeda.com/basketball/nba-2k22-how-find-hot-zones-within-game)
- **Consistency** sliders (Off/Def Consistency, default 50) control how much streaky variance there is. Sim players set them to **0** to remove random swings. (SOURCED, §3.2)
- I found **no published evidence of a crowd or home-court gameplay modifier** in 2K25 or 2K26 (no FT-meter shake or home buff in any official notes). Crowd noise appears to be presentation only. (Researched; nothing found, so treat it as "not modelled".)

**Our version: "Heat Level"** (Play Now team version)
- Per-player `heat ∈ [−2, +3]` (Ice, Cool, Neutral, Warm, Hot, Blazing). Gain: made shot +0.35 (+0.15 more for a well-timed release), assist +0.2, stop/steal/block +0.25. Lose: miss −0.2, turnover −0.35, getting scored on in iso −0.2. Decays toward 0 at 0.02 per game-clock second. (ESTIMATED)
- Effect: shot success odds ×(1 + 0.04·heat), green window +4 ms per positive level. The CPU's **feed-the-hot-hand** bias multiplies SHOOT utility by `1 + 0.08·heat`. The defense's double-team trigger reads heat (§6.5). Scale everything by the Consistency dial (0 = heat effects off).
- **Team run tracker** (our "Swing" system): a scoring run of ≥ 8–0 gives the running team a short +3% contest/steal bump for 60 s of game clock. Home team only, and only if "Crowd Effect" is on (default **off**, so we stay true to 2K's apparent behaviour). (ESTIMATED; an optional feature beyond 2K)

---

## 12. Human team control

How it works in 2K (PS / Xbox; SOURCED from https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox , https://realsport101.com/article/nba-2k25-controls-guide , https://nba2klab.com/nba2k-controls ; these mappings have been stable from 2K25 to 2K26):

| Situation | Input | Action |
|---|---|---|
| Offense, ball | X/A | Pass (direction-based) |
| | Circle/B | Bounce pass. (26) Double-tap = wrap pass |
| | Triangle/Y | Lob pass |
| | R1/RB, then a face button | **Icon pass** to the player wearing that button's icon |
| | L1/LB (tap) | Open call-play menu. Hold = call a ball screen, tap again = flip side |
| | Hold X/A | Give-and-go (hold until the catch, release to get the ball back) |
| | D-pad | On-the-fly coaching (one guide: Left = favorite plays, Up = HUD, Right = gameplan, Down = subs) |
| Offense, off-ball (user-controlled) | X/A | Call for pass |
| | Square/X | Tell teammate to shoot |
| | Double-tap Triangle/Y | Call for alley-oop |
| | Hold Circle/B | Set screen |
| Defense | X/A | **Player swap** to the defender closest to the ball |
| | R1/RB + face button | **Icon swap** to a chosen defender |
| | L1/LB | Double team / call help |
| | L2/LT | Intense-D stance |
| | Circle/B | Take charge |
| | Touchpad / Back | Intentional foul |
| | D-pad Left | Defensive sets (man/zone/press) |
| System | Share/View | Timeout, Coach's Challenge |

Related controller settings (2K25; SOURCED, oneesports): **Icon Passing** (Default / Full Receiver Control), **Icon Lead Passing** On/Off, **Skip Pass** enabled, **Hold Lob = Skip pass**, **Pass Target Profile** (direction / distance / openness weights; a sim set uses Direction 65, Distance 5, Openness 30), **Who To Guard** indicator On/Off, **Shading Indicator** On/Off, **Defensive Assist Strength** (players commonly use 0–15; it pulls your defender toward the ball handler), **Boxout Assist** (default 50). (SOURCED: https://www.operationsports.com/nba-2k25-sliders-from-eccentric/ , https://www.operationsports.com/best-boxout-assist-setting-for-nba-2k26)

Defensive switching: 2K has **no automatic switch-to-ball setting on defense**. Switching is manual: X/A goes to the defender closest to the ball, R1/RB gives icon swap. Player Lock is an option (it was hidden in some modes in 2K25), and Player Lock and Position Lock can't be used together. (SOURCED, https://jamtest.dexerto.com/nba-2k/how-to-player-lock-in-nba-2k25-2893823) On offense, control follows the ball automatically.

**Our version: "Court Command" scheme**. Same *ergonomics*, our own names and visuals:
- **Tag Pass** (icon pass): hold the Tag button. Every teammate gets a small shape glyph (●▲■◆ plus a 5th via direction). Press the matching face button to pass. A "lead" option passes to where the receiver is going, 0.5 s ahead. (Our glyph art, not 2K's icons.)
- **Pass targeting** when no tag is used: score each teammate by `w_dir * cos(angle to stick) + w_dist * (1 − d/20 m) + w_open * openness`. Default weights 0.65 / 0.05 / 0.30, copying the sim-set balance. (SOURCED proportions from the 2K25 sim set; mapping ESTIMATED)
- **Defensive swap**: the Swap button selects the defender closest to the ball. **Auto-swap option** (our addition, default Off for 2K parity): on a pass, if the user's defender is > 6 m from the receiver, swap to the receiver's defender. **Tag Swap**: hold Tag on defense to choose any defender.
- **Lock Mode**: Player Lock / Position Lock (mutually exclusive), like 2K.
- **Defensive Assist dial** (0–100, default 20): adds a pull toward the ball handler's cut-off point on the user's defender. Pull = `assist/100 * 2.5 m/s²` lateral acceleration. (ESTIMATED)
- **Sideline Pad** (D-pad): Left = favorite plays (offense) or defensive shapes (defense); Right = Game Scripts; Down = quick subs with energy %; Up = HUD toggle.
- **Assignment Ping** (who-to-guard) and **Lean Marker** (shading arrow): optional overlays.

---

## 13. Teammate AI grades

How it works in 2K:
- A letter grade (A+ to F) applies only to **MyPLAYER** games. Each action adds or subtracts points. Harsh penalties are a common complaint. (SOURCED, https://hoopsgamers.com/nba-2k24-teammate-grade-mypoints-how-to-get-a-full-list-tips-more)
- Positive actions include made shot, good shot selection, excellent release, assist, pass leading to a score or foul, good ball movement, find open teammate, **good spacing**, **fill lane correctly**, good screen, screen assist, steal, block, good contest, tipped pass, drawn charge, good double team, forced turnover, box-out, rebounds, multiple defensive stops.
- Negative actions include ignored or excessive call-for-pass, turnover, bad shot selection, holding the ball too long, **leaving your assignment** (penalised after a few seconds, then repeatedly), bad steal or block attempt, **bad transition defense**, defensive breakdown, getting dunked on, and excessive violations.
- 2K publishes no point values.

Play Now team control has no teammate grade. It is a MyPLAYER system. For Hardwood Heat it is still worth building as **instrumentation**, because it gives us an objective way to judge "good basketball". It can also drive player feedback in a solo mode.

**Our version: "Floor IQ"**. A running score starts at 0 and maps to a letter: ≥ +12 A+, +8 A, +5 B+, +2 B, 0 C+, −2 C, −5 D, < −8 F (ESTIMATED). Event points (ESTIMATED):
| Event | Pts |
|---|---|
| Assist / screen assist / alley-oop | +1.0 / +0.8 / +1.2 |
| Made shot rated "good look" / made contested shot | +0.8 / +0.4 |
| Shot rated "bad look" (open teammate expected PPP > shooter's by 0.25) | −0.8 |
| Steal / block / charge drawn | +1.0 / +0.8 / +1.2 |
| Contest that forces a miss | +0.5 |
| Correct help rotation (in TAG/ROTATE window) | +0.4 |
| Left assignment > 2.5 s while not helping, man becomes open | −0.6, repeated each 2.5 s |
| Turnover (live ball / dead ball) | −1.2 / −0.8 |
| Correct transition lane fill | +0.3 |
| Not back in transition (last back, defender ≥ 5 m behind) | −0.6 |
| Ball held > 4 s with no action | −0.3 |

The same evaluator runs on CPU players in debug builds and logs "AI IQ" per possession, which helps with AI tuning.

---

## 14. Camera (team-play relevant only)

The camera is covered in detail in the feel doc (2k-feel.md). For team-control behaviour only: 2K's default gameplay camera is a sideline view raised above court level that tracks the ball and **leads in the direction of the break in transition**. 2K25 v2.0 fixed the camera facing the wrong way after a turnover right off a rebound, which shows the camera re-targets on possession change. (SOURCED, https://nba.2k.com/2k25/patch-updates/)

**Our version**: on change of possession, ease the camera's look-ahead offset toward the new attacking basket over **0.35 s** (ESTIMATED). Look-ahead distance = `clamp(ballVelocityX * 0.6 s, −4 m, 4 m)`.

---

## 15. Implementation checklist (priority order)

1. `DifficultyProfile` + `TuningDials` data files (§2, §3). Everything reads from these.
2. Floor Grid spacing + drive response + double-team response (§5.1).
3. Three-Gear Offense with Kick-Out Reader (§5.2). Add the rim-attempt floor check from §3 to the test harness first.
4. Assignment Card + Collapse & Recover help state machine + Contest Bite (§6.1–6.3).
5. Shot Diet utility AI (§5.3).
6. Break Logic (§7).
7. Gas Tank / Burst Charges + Rotation auto-sub (§8).
8. Sideline Mind coach ledger + adaptation + Game Scripts (§4).
9. Closing Time + Huddle logic (§9–10).
10. Shape Defense zones + Trap Call (§6.4–6.5).
11. Heat Level (§11), Floor IQ instrumentation (§13).
12. Headless CPU-vs-CPU validation harness with box-score assertions (§1.1, §3).

---

## Sources

Official 2K
- NBA 2K26 Courtside Report, Gameplay: https://nba.2k.com/2k26/courtside-report/gameplay/
- NBA 2K25 Courtside Report, Gameplay: https://nba.2k.com/2k25/courtside-report/gameplay/
- NBA 2K25 patch notes: https://nba.2k.com/2k25/patch-updates/
- NBA 2K26 patch notes: https://nba.2k.com/2k26/patch-updates
- NBA 2K21 next-gen AI Courtside Report (PlayStation Blog): https://blog.playstation.com/2020/10/21/nba-2k21-next-gen-gameplay-courtside-report-myplayer-ai/

Sliders / settings
- 2K23 full slider defaults by difficulty: https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more
- 2K25 sim slider set (Eccentric): https://www.operationsports.com/nba-2k25-sliders-from-eccentric/
- 2K26 sim slider set (Eccentric): https://www.operationsports.com/nba-2k26-the-eccentric-edition-realistic-slider-set/
- 2K26 AI won't attack the basket: https://www.operationsports.com/nba-2k26s-ai-refuses-to-attack-the-basket-can-it-be-fixed
- 2K25 defensive settings post-patch: https://operationsports.com/nba-2k25-defensive-settings-mostly-working-right-post-patch
- 2K25 coach/controller settings list: https://www.oneesports.gg/nba2k/nba-2k25-best-settings-video-controller/
- 2K25 v3.0 patch notes (nba2klab): https://www.nba2klab.com/nba2k-patch-notes/patch-notes-nba-2k25-v-3-0
- 2K26 dev FAQ compilation: https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- 2K25 shot profile / green window example: https://www.nba2klab.com/2k25-shot-profile
- Box-out assist: https://www.operationsports.com/best-boxout-assist-setting-for-nba-2k26
- Coach settings guide (low confidence): https://www.ludo.guide/guide/nba-2k24/tips-secrets/effective-playcalling-offensive-flow/coach-settings-playbook-customization

Difficulty
- https://dotesports.com/nba-2k/news/all-nba-2k25-difficulty-modes-explained
- https://www.destructoid.com/nba-2k25-difficulty-modes-explained/

Controls / switching
- https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox
- https://realsport101.com/article/nba-2k25-controls-guide
- https://nba2klab.com/nba2k-controls
- https://hoopsgamers.com/nba-2k-tips-how-to-switch-on-defense-all-modes
- https://jamtest.dexerto.com/nba-2k/how-to-player-lock-in-nba-2k25-2893823
- https://www.magicgameworld.com/nba-2k26-how-to-call-3-2-zone-2-3-zone-defense/

Game flow / fatigue / subs / misc
- https://nba2kw.com/how-to-change-quarter-length-in-nba-2k25-mycareer-myteam-more
- https://www.nba-live.com/mto-are-short-quarters-the-standard/
- https://help.playvs.com/en/articles/6417922-nba-2k24-rulebook
- https://www.magicgameworld.com/nba-2k26-how-to-change-substitution-settings-automatic-manual-sub-method-guide/
- https://www.wepc.com/gaming/nba-2k24-substitutions/
- https://www.dbltap.com/posts/nba-2k23-stamina-explained-01gd4azdpgpw
- https://www.magicgameworld.com/nba-2k26-stamina-fatigue-guide-outlast-everyone-on-the-court/
- https://www.operationsports.com/how-to-activate-takeover-in-nba-2k25
- https://hoopsgamers.com/nba-2k24-teammate-grade-mypoints-how-to-get-a-full-list-tips-more
- https://diamondlobby.com/nba-2k24/best-defensive-settings-for-nba-2k24-myteam/
- https://www.osftw.com/features/1732/nba-2k14-developer-diary-player-rhythm-personality-badges-more

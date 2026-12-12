# Hardwood Heat v3: Team AI and game flow ("Sideline Mind")

Area: **ai**. This covers CPU offense, CPU defense, difficulty tiers, pacing, substitutions and fatigue, timeouts, how AI teammates behave around a human, and auto-switching.
Files owned: `server/bots.js` (it may split into new `server/ai/*.js` modules, see §4.1), plus the hooks in `server/game.js` listed in §13.
Reference: NBA 2K25 / 2K26 behaviour only. We copy how it **plays** (logic, timing, flow) and none of its look or names. All feature names here are original.
Inputs: `docs/research/2k-ai.md` (cited as **AI §n**), `2k-defense.md` (**DEF §n**), `2k-handling.md` (**HND §n**), `2k-shooting.md` (**SHT §n**), and the current code.
Number tags: **[S]** = SOURCED (URL in the cited research section or given inline). **[E]** = ESTIMATED (our tuning value).

---

## 0. TL;DR

The current bots are one decision loop with dice-roll difficulty. They forget everything at each change of possession and run one pick-and-roll on repeat. The defense crowds the paint, never rotates and never switches. Nobody subs, tires, calls a timeout or manages the clock.

2K's AI is layered: coach → team offense/defense directors → players, all tuned by a difficulty profile made mostly of **perception and reaction delays** (AI §0, AI §2, DEF §13). v3 rebuilds the bots the same way:

1. **Mindset tiers** (6 difficulty profiles). Every AI number is read from the profile. Difficulty works by delaying what CPU players see, not by rolling dice.
2. **Floor Grid** spacing (22 spots) with drive and double-team responses and cut gating.
3. **Three-Gear Offense**: called **Sets**, a continuous **Flow** offense, and a **Kick-Out Reader** that runs over both. A real screen state machine (roll / pop / slip / re-screen) that reads the coverage it faces.
4. **Shot Diet** utility AI: shoot / drive / pass / post / reset, scaled by shot clock, star usage and the tier's shot discipline.
5. **Assignment Cards** and dynamic matchups. **Gravity Help** positioning. The **Collapse & Recover** help state machine (tag → rotate → closeout → scramble). Eight screen coverages, switching, **Trap Call** doubles, **Shape** zones, **Seal** box-outs.
6. **Sideline Mind** coach: a possession ledger, mid-game adjustments, Game Scripts, auto-subs from a 9-man roster with long-term energy, CPU and human timeouts, and **Closing Time** clock logic (hold for the last shot, 2-for-1, intentional fouls, milk mode, heave).
7. **Court Command** human integration: teammates space around you, answer call-for-ball, set screens on request, and switching works the 2K way (offense follows the ball; defense is manual by default).
8. A seeded headless **sim harness** with box-score and behaviour assertions, so "plays like 2K" can be measured.

---

## 1. Baseline: what the current AI actually does (measured)

I ran a headless harness (read-only use of `server/game.js`) for 6 CPU-vs-CPU games per level, 3:00 quarters (the current default):

| Metric (per team, 12 game-min) | diff 1 | diff 3 | 2K-like target | Target tag |
|---|---|---|---|---|
| Points | 30.4 | 30.2 | 30–33 at 3:00 Q (≈45–55 at 5:00 Q) | [E] AI §1.1 |
| Possessions | 32.5 | 36.8 | 24–26 (≈2.0–2.2 per team-min) | [E] AI §1.1 |
| Points per possession | 0.94 | 0.82 | 1.05–1.15 | [E] AI §1.1 |
| FG% | 42% | 36% | 45–49% | [E] AI §3 |
| 3PA share of FGA | 48% | 56% | 38–42% | [E] AI §5.3 |
| 3P% | 33% | 34% | 34–38% | [E] AI §3 |
| Steals | 5.2 | 6.6 | 1.8–2.2 (≈7–8 per 48) | [E] |
| Blocks | 2.2 | 2.8 | 1.0–1.4 (≈4–6 per 48) | [E] |
| Offensive rebound rate | 19% | 21% | 22–27% | [E] AI §7 |
| Passes per possession | 2.6 | 2.7 | 2.8–3.5 | [E] AI §5.3 |
| Pick-and-rolls per possession | ~0.85 | ~0.69 | 0.30–0.45 as the primary action | [E] |
| Random cuts | 41 | 36 | timed cuts only (gated) | [S] AI §5.1 (2K25 cut revamp) |
| Help triggers (one helper, no rotation) | 8 | 13 | every beat drive → tag + rotate | [S] AI §6.2 |

Half-court snapshot (diff 1, sampled every 0.25 s while the ball is in the half court):

| Metric | Current | Target |
|---|---|---|
| Mean minimum distance between off-ball attackers | 3.26 m | ≥ 4.5 m [E] AI §5.1 |
| Off-ball pairs closer than 3 m (per sample) | 0.46 | ≤ 0.05 |
| Defenders standing in the lane, average | **3.20 of 5** | 1.0–1.6 (a weak-side helper plus a roamer) [E] |
| Defenders in the lane when the ball is within 4.5 m of the rim | 4.03 | 2.5–3.5 (collapse) [S] AI §6.2 |
| On-ball gap | 1.17 m | 1.1–2.4 m depending on pressure and shooter threat [E] AI §6.1 |
| Shot clock left at the shot (p10 / p50 / p90) | 5.9 / 13.5 / 21.1 s | 3 / 9–11 / 20 s |
| Shots with < 4 s on the shot clock | 0% | 5–10% [E] |

Reproduce: `node tools/aisim.mjs --tier 1 --games 6 --quarter 180` (the v3 harness, §15).

---

## 2. GAP AUDIT

Line numbers come from the 2026-12-05 read. A bug-fix pass is editing `game.js` at the same time, so its numbers can drift by about 30 lines; find each spot by the function name given. Each gap has: **ours** (file:line), **2K** (research reference), and **severity**: H = the user would notice in the first possession, M = within a game, L = polish.

### A. Architecture and difficulty
| # | Gap | Ours | 2K | Sev |
|---|---|---|---|---|
| G1 | **No memory or coach layer.** All team AI state is a per-possession object that is thrown away on every change of possession and every period, so nothing can adapt, track runs or plan subs. | `bots.js:42-44` `newTeamAI`; wiped at `game.js:236`, `game.js:320`, `game.js:408-409` | Five layers: coach → offense/defense → player → difficulty (AI §0). The coach tracks success per action type and adapts (AI §4) | H |
| G2 | **Difficulty is dice, not perception.** 4 levels × 11 multipliers (release noise, swipe chance per tick, shot multiplier). There are no reaction delays, help-commit delays, closeout delays or lane-read delays, and no 6-tier ladder. | `bots.js:18-31`, `game.js:97-100`, `game.js:760`, `game.js:974`, `game.js:1127`, `game.js:1317` | 2K25: difficulty scales on-ball reaction delay, aggressiveness and strategy-change frequency [S] AI §2. 2K26 adds 10 more variables (help awareness, help commit speed, lane recognition) [S] AI §2, DEF §13 | H |
| G3 | **Teammates of a human are always "level 2"**, and the bot squads in human-vs-human rooms use the room's difficulty. There is no neutral profile and no user/CPU split. | `game.js:97-100` | 2K sliders have separate User and CPU columns. User-side attributes are neutral (50) at every tier, and shot success favours the user on low tiers [S] AI §3.1 | M |
| G4 | **Precognitive defense.** Defenders aim at the man's position plus his velocity times a lead (more lead on higher levels), so they anticipate cuts instead of reacting late. The contest jump reads the shooter's held input frames with no delay. | `bots.js:657-659`, `bots.js:626`, `bots.js:299` | Defense is "delays, not dice": perception delay per defender and per event, set by rating and tier [S] DEF §9, DEF §13 | H |
| G5 | **Not deterministic or testable.** `Math.random` is used everywhere, and there is no headless harness or assertion that the AI produces basketball-like box scores. | `bots.js:9`, `game.js:12`; `package.json` has no tests | AI §3 validation harness; AI §15 item 12 | M |

### B. CPU offense
| # | Gap | Ours | 2K | Sev |
|---|---|---|---|---|
| G6 | **Thin spacing.** Only 9 spots, reassigned greedily by slot every 0.33 s. There is no teammate-distance term (mean minimum pair distance 3.26 m), no drive response (lift/drift/dunker slide) and no double-team response. A human's spot is "assigned" but the human never goes there, so the AI ignores where the human actually stands. | `bots.js:181-213`, `bots.js:218` | 2K25 spacing engine with 20+ spots; spacing comes first against doubles [S] AI §5.1. 2K26 spaces around the user's off-ball position [S] AI §5.1, HND §7.1 | H |
| G7 | **One action on a loop.** A pick-and-roll by slot 4/3 starts whenever a cooldown expires (about 75% of possessions). It always sets on the side away from the handler's z, with pop 50/50. There are no slips, re-screens, flips or reads of the coverage. | `bots.js:248-264`, `bots.js:587-604` | Plays, freelance and drive-and-kick, run alone or mixed (AI §5.2). Screens have side, roll/pop toggle and slip (HND §6.1) | H |
| G8 | **Cuts on a timer.** A random wing cuts every 2.5–5.5 s at 65% odds, whatever his defender is doing. | `bots.js:223-234` | 2K25 revamped cut logic to cut down on badly timed cuts [S] AI §5.1. Backdoor against denial (HND §7.1) | H |
| G9 | **No drive-and-kick reader.** A drive only reconsiders passing at the general decision cadence (8–20 ticks), and it scores receivers by static shot value, not by which defender helped. There is no catch-and-attack against a hard closeout. | `bots.js:410-413`, `bots.js:527-559`, `bots.js:131-154` | 2K26 drive-and-kick module reads rotations and chains drive → catch → drive [S] AI §5.2 | H |
| G10 | **Shot selection is off.** 3PA share is 48–56% and PPP 0.82–0.94. No shot goes up with < 4 s on the shot clock, the "urgent" rule only fires at 2.3 s, and there is no usage or star bias and no hot-hand bias. | `bots.js:483-525` (thresholds `:505`), `bots.js:407` | Shot Diet targets: 3PA 38–42%, rim ≥ 28%, discipline by tier [E] AI §5.3. Stars get the ball (AI §5.3 usage) | H |
| G11 | **No called sets or Flow packages**, no off-ball screens (pin-down, flare, back screen), no hand-offs and no post-entry actions. A post-up is a 30% coin flip for bigs within 5 m. | `bots.js:518` | Playbooks hold up to 80 plays [S] AI §4; freelance types: motion, 3/4/5-out, static [S] AI §5.2 | M |
| G12 | **Transition is "push to the 3PT line".** No lane roles (outlet, wings, rim-runner, trailer). The numbers check only counts defenders behind the ball. There is no pull-out rule into the half-court offense. | `bots.js:454-458`, `bots.js:487-499`, `bots.js:582-584` | Break Logic: lanes, push only with an advantage, pull out [E] AI §7 | M |
| G13 | **Handler moves are random rolls** (12% + 4%·level crossover/spin, 7% stepback) instead of reads of the defender's position. | `bots.js:514-517` | Reads after a freeze: step-up → go, sag → shoot, reach → cross [S] HND §4.1 | M |
| G14 | **No mismatch hunting after switches**, because switches never happen. | n/a | Switch on PnR works after 2K25 patches [S] AI §6.1. Mismatch play is core 2K meta [E] | M |

### C. CPU defense
| # | Gap | Ours | 2K | Sev |
|---|---|---|---|---|
| G15 | **The defense packs the paint.** On average 3.2 of 5 defenders stand in the lane during half-court offense. Off-ball defenders more than 6.8 m from the ball sit halfway to a point 3.6 m from the rim, whoever their man is. There is no lane-time awareness. | `bots.js:669-680` | Help position depends on the off-ball pressure setting and where the ball is relative to the rim [S] AI §6.1, DEF §9. 3-second logic exists (2K26 v2.0) [S] AI §6.4 | H |
| G16 | **No rotation behind the help.** Exactly one helper steps in, nobody covers his man (no tag of the roller, no X-out), there is no recover phase and no scramble. | `bots.js:272-292`, `bots.js:640-645` | Collapse to the paint, then recover to shooters [S] AI §6.2. Help-rotation awareness is a 2K26 difficulty variable [S] | H |
| G17 | **Fixed slot-vs-slot matchups.** `manOf` is the same slot on the other team, so a matchup never changes: no switches, no cross-match pick-up in transition, no star-stopper choice. | `game.js:87` | Matchups set pre-game and in-game; Switch on PnR [S] AI §6.1. A 2K25 fix stopped manual matchups resetting [S] | H |
| G18 | **Only drop coverage** on ball screens: the screener's defender sags to the free-throw area. No over/under/through choice for the ball defender, no hedge, switch, trap or ICE. | `bots.js:661-665` | Over/under/through routes chosen by strategy (2K26) [S] AI §6.1. Coverage list in DEF §10 | H |
| G19 | **No closeout behaviour.** Defenders "contest" any shooter within 3.2 m by running at him. There is no closeout speed profile (sprint then chop), no short closeout against non-shooters and no hard closeout against shooters. | `bots.js:618-628` | Closeouts and contest timing scale by tier [S] DEF §13. Contest weighting from gather to release [S] AI §6.3 | M |
| G20 | **Steals and blocks run about 3× too high** (5–6.6 STL and 2–3 BLK per team per 12 min). Swipes are a per-tick random roll within 1.3 m, and passers accept lanes with a defender 0.8 m away. | `bots.js:685`, `bots.js:141-142`, `game.js:1315-1319` | Steal attempts on "exposure" windows by tier; pass-lane recognition delay [S] DEF §13, AI §2 | H |
| G21 | **No double teams, zones or press.** | n/a | Doubles that read moving targets (2K26) [S] AI §6.5. Zones and press from the defensive sets menu [S] AI §6.4 | M |
| G22 | **No real box-outs.** Defenders stand 0.85 m rim-side of their man only if he is within 7.5 m. There is no seal, no compliance by tier, crash rules go by slot, and the offensive rebound rate is 19–21%. | `bots.js:689-722` | Box-out compliance by tier [E] DEF §13. Crash/Balanced/Get-back team setting [S] AI §7, DEF §11 | M |
| G23 | **Transition defense** is "anyone behind the ball runs to a point 3.2 m from the rim" for 4.5 s. There is no first-back-to-rim / second-to-ball / match-up order. | `bots.js:646-652` | Get-back setting; wall/transition setting [S] AI §7 | M |

### D. Game flow (coach, clock, subs, timeouts)
| # | Gap | Ours | 2K | Sev |
|---|---|---|---|---|
| G24 | **No bench, substitutions or long-term fatigue.** Only 5 bodies per team exist. `stamina` is a sprint gauge that refills in 20 s (+0.05/s). | `constants.js:42` `TEAM_SIZE`, `roster.js:52`, `movement.js:29` | Auto subs by default, ACE or Rotation method, energy % overlay [S] AI §8. Fatigue slows players and makes release harder [S] AI §8, HND §3.1 | H |
| G25 | **No timeouts**: no human button, no CPU triggers, no ball advance, no energy recovery. | n/a | Timeout button; Auto/Manual coach setting; timeouts restore energy [S] AI §9 | H |
| G26 | **No clock management.** No hold-for-last, no 2-for-1, no intentional fouls when trailing, no milk mode, no foul-up-3. A heave only happens by accident through the 2.3 s "urgent" rule. | `bots.js:405-409` | Clock-aware play timing for buzzer beaters [S] AI §1.2. Late-game fouling setting, Auto by default [S] AI §10 | H |
| G27 | **No coach adaptation or Game Scripts**: no tempo, rebounding, pressure or help-rule settings, no ledger, no reaction to a hot scorer. | n/a | Coach adapts coverage and doubles to hot actions [S] AI §4. 8 preset game plans [S] AI §4 | M |
| G28 | **Pacing.** The default quarter is 3:00 (2K norm 5:00), and teams run about 2.9 possessions per team-minute against a real-game ≈ 2.1. There is no tempo setting. | `constants.js:38`, `client/main.js:146` | Short quarters, 5-min norm [S] AI §1.1. Half-court possession 13–16 s [E] AI §1.1 | M |
| G29 | **No hot-hand model** for the AI to feed or trap. | n/a | "Hot" status per player in Play Now [S] AI §11 | L |

### E. Human integration and switching
| # | Gap | Ours | 2K | Sev |
|---|---|---|---|---|
| G30 | **AI teammates ignore the human.** No call-for-ball (pass/lob pressed off the ball does nothing), no "set me a screen", no user-called screen for the handler, no snap play calls. | `game.js:540-551` (off-ball branch handles only jump/steal) | X/A off the ball = call for pass, double-tap Y = call for a lob, L1 = call a screen, quick plays (2K26) [S] AI §5.4, AI §12, HND §6.1 | H |
| G31 | **Switching is minimal.** Defense only has Q = nearest to the ball. There is no icon/tag swap on defense, no optional auto-swap, no assignment ping, and the human's matchup never changes. | `game.js:179-193`, `game.js:560` | X/A = closest to the ball, R1 + icon = pick a defender, no automatic defensive switch by default; Player Lock [S] AI §12 | M |
| G32 | **No double-team or help call** for a human defender, and no intentional-foul input. | n/a | L1 double/help, touchpad intentional foul [S] AI §12, DEF §1 | M |

---

## 3. Design principles for v3

1. **One rules path.** Bots still output `{mx, mz, b}` exactly like a human seat. That stays (`bots.js:1-3`), and it keeps prediction and authority intact. The AI never moves bodies directly. The only exceptions are the explicit game hooks in §13: substitution identity swaps and intentional-foul calls.
2. **Delays, not dice.** Every defensive read goes through a per-player perception buffer (§4.3). Difficulty changes delays, awareness probabilities and discipline. It does not change shot dice. Shot make-odds belong to the shooting area, which reads the profile's dial fields.
3. **Every number comes from the profile or the dials.** No literal tuning constant sits in decision code. All of them live in `server/ai/tune.js` (§5).
4. **Deterministic.** Use `g.rng()` (seeded mulberry32) everywhere in the AI. The game uses it too (hook H1).
5. **Cheap.** Team brains run at 10 Hz, staggered by side. Per-player steering runs at 60 Hz, allocation-free. Budget: mean ≤ 0.12 ms per room tick for all AI, p99 ≤ 1.0 ms (§14).

---

## 4. Architecture

### 4.1 Modules
`server/bots.js` stays the only import used by `game.js`. It re-exports from new modules owned by this area. If the integrator forbids new files, concatenate them into `bots.js`; the export surface does not change.

| Module | Contents |
|---|---|
| `server/ai/tune.js` | Mindset tiers, Tuning Dials, Game Scripts, every constant in this doc |
| `server/ai/brain.js` | `TeamBrain`, `PossState`, the perception buffer, the blackboard, the tick scheduler |
| `server/ai/steer.js` | `seek`, `arrive`, `avoid` (screen and body avoidance), `chop` (closeout), `slide` (defensive shuffle) |
| `server/ai/grid.js` | Floor Grid spots, shapes, spacing assignment, drive and double responses, cut gate |
| `server/ai/offense.js` | Possession phase machine, Gears (Set / Flow / Create), Screen machine, hand-offs, Kick-Out Reader |
| `server/ai/plays.js` | Data: 8 Sets and 7 Flow series (§7.4) |
| `server/ai/shotdiet.js` | Utility scoring and softmax choice for the ball handler |
| `server/ai/defense.js` | Matchups, Assignment Cards, on-ball, Gravity Help, Collapse & Recover state machine, coverages, closeouts, Trap Call, Shape zones, lane timer, steal and lane-jump intents |
| `server/ai/boards.js` | Seal box-outs, crash/get-back, rebound pursuit, Break Logic lanes, transition defense |
| `server/ai/coach.js` | Ledger, heat, adjustments, subs, timeouts, Closing Time |
| `server/ai/human.js` | Teammate integration (asks, snap calls, occupied spots), switching helpers, assignment pings |

### 4.2 Data structures
```js
// one per side, created in Game.newGame(); NEVER reset on possession change
TeamBrain = {
  side, profile /*Mindset*/, dials /*0..100 map*/, script /*GameScript key*/,
  set: { tempo:'normal'|'slow'|'fast', boards:'crash'|'balanced'|'getback',
         onBall:'auto'|'sag'|'neutral'|'press'|'hound', help:'full'|'norotate'|'stay',
         coverage:'auto'|COVERAGE, defense:'man'|'zone23'|'zone32'|'press', flowPkg:'motion'|'five'|'four'|'static' },
  cards: Map(pid -> AssignmentCard),          // per-defender overrides (§9.2)
  match: Int16Array(6),                        // match[slot] = offensive body id this defender guards
  ledger: { ring: Array(12) of {fam, pts, sc}, i, fam: {poss, pts} },       // my offense
  oppLedger: same shape, filled from the opponent's possessions         // for defensive adjustments
  heat: Float32Array(maxPid+1),                // [-2,+3] per person (§12.1)
  run: { pts:[0,0], startClock },              // current scoring run
  timeouts: 7, lastAdjustT: 0, zonePossLeft: 0, trapBoost: Map(pid->mult),
  rotation: { stintStart: Map(pid->gameT), minutes: Map(pid->s), queue: [] },
  closing: null|{mode, since},                 // Closing Time mode (§12.5)
  poss: PossState,                             // reset by onPossession()
};
PossState = {
  phase:'inbound'|'advance'|'early'|'set'|'create'|'scramble'|'close',
  t0, sc0, family:null, gear:null|'set'|'flow'|'create', set:null|{def, step, t, roles},
  series:null|{def, step, t}, screen:null|ScreenState, dho:null, kick:{armed, t},
  spots: Map(id->spotIdx), spotT: Map(id->commitUntil), occupied: Set(spotIdx),
  touches:0, passes:0, lastPassT:0,
  def: { help: Map(id->HelpState), scramble: Map(defId->offId), trap:null|TrapState,
         coverage:null|CoverageState, zone:null|ZoneState, mode },
};
p.ai (per body, extends newAI()) = {
  out, prev, releaseAt, jumpAt,                  // existing
  intent:{kind, ...},                            // current steering intent
  perc: { ring: Float32Array(48*6), head },      // perception history of THIS body (written by brain)
  laneT, closeout:null|{target, t0, phase}, seal:null|{man, t0},
  ask:null|{kind:'ball'|'lob'|'screen', t},      // human requests (for human bodies)
  decideT, lastMoveT, burstUsed,
};
```

### 4.3 Perception buffer: how "delays not dice" is built
- At the start of each `teamThink`, every tick, write each body's `[x, z, vx, vz, stateCode, shootHold]` into its ring (48 samples = 800 ms at 60 Hz).
- `see(observer, target, ms)` returns the sample from `round(ms·60/1000)` ticks ago (clamped to 47).
- The delay a defender uses is `ms = tierDelay[kind] × lerp(1.3, 0.8, def/99) × (1 ± 0.2·jitter)`. [E] DEF §13. The jitter is drawn once per event, not per tick.
- Delay kinds: `onBall` (mirroring the handler), `help` (commit to a tag), `closeout` (starting after a pass), `lane` (jumping a passing lane), `contest` (reacting to a shot start), `cut` (following a cutter).
- The offense perceives the defense through the tier's `offRead` delay, which keeps a low-tier CPU offense from reading rotations instantly.
- Humans are never delayed. Their bots-only `ai` fields are not used.

### 4.4 Tick schedule (60 Hz server)
| What | Rate | Note |
|---|---|---|
| Perception write | every tick | 10 × 6 floats |
| Per-body steering (`botThink`) | every tick | Follows the current `intent`. Cheap math only |
| Team offense brain (phase, gears, spacing re-score at 2 Hz, kick reader) | 10 Hz, side 0 on `tick%6==0`, side 1 on `tick%6==3` | Event-driven re-runs on pass, catch, shot, drive start or screen contact are queued for the next tick |
| Team defense brain (help FSM, coverage, trap, zone) | 10 Hz, same stagger | The help FSM also re-evaluates on drive and pass events |
| Ball-handler Shot Diet | every `decideMs` (tier: 200/170/140/120/100/100 ms) [E] | Plus immediately on catch |
| Coach | on dead balls, period starts and every 1.0 s of game clock | Subs, timeouts, adjustments, Closing Time |

---

## 5. Mindset tiers (difficulty) and Tuning Dials

### 5.1 Tiers
Six tiers replace the current 0–3: **0 Walk-On, 1 JV, 2 Varsity (default), 3 Starter, 4 All-League, 5 Legend**. They mirror 2K's six levels (Rookie … Hall of Fame) [S] AI §2. Every value is [E] unless tagged. The shape follows AI §2 and DEF §13.

| Field | W-On | JV | Var | Start | AllL | Leg | Used by |
|---|---|---|---|---|---|---|---|
| `onBallMs` on-ball mirror delay | 320 | 260 | 200 | 150 | 115 | 85 | §9.3 |
| `helpMs` help-commit delay | 650 | 520 | 400 | 300 | 230 | 170 | §9.5 |
| `closeoutMs` pass → closeout start | 600 | 480 | 380 | 300 | 240 | 190 | §9.6 |
| `laneMs` pass → lane-jump decision | 500 | 400 | 300 | 220 | 160 | 120 | §9.9 |
| `contestMs` shot start → contest reaction | 260 | 210 | 170 | 130 | 100 | 80 | §9.6 |
| `offReadMs` offense perceives the defense | 380 | 320 | 260 | 200 | 160 | 130 | §7–8 |
| `decideMs` handler decision interval | 200 | 170 | 140 | 120 | 100 | 100 | §8 |
| `rotateAware` P(correct rotation) | 0.45 | 0.60 | 0.75 | 0.85 | 0.92 | 0.97 | §9.5 [E] AI §2 |
| `contestRate` P(contest when in range) | 0.50 | 0.62 | 0.75 | 0.90 | 1.00 | 1.00 | §9.6 [E] DEF §13 |
| `contestSigmaMs` jump timing σ | 150 | 120 | 100 | 70 | 50 | 35 | §9.6 |
| `vertical` P(vertical rather than lunging contest) | 0.40 | 0.55 | 0.65 | 0.80 | 0.90 | 0.95 | §9.6 |
| `boxOut` box-out compliance | 0.45 | 0.55 | 0.65 | 0.80 | 0.90 | 0.95 | §10.1 |
| `stealTry` swipe chance per exposure window | 0.05 | 0.08 | 0.10 | 0.15 | 0.18 | 0.22 | §9.9 [E] DEF §13 |
| `laneGamble` P(jump a reachable lane) | 0.10 | 0.18 | 0.25 | 0.32 | 0.38 | 0.45 | §9.9 |
| `doubleMult` | 0.3 | 0.5 | 0.8 | 1.0 | 1.15 | 1.3 | §9.10 |
| `adjustEvery` coach check (game-clock s) | ∞ | 360 | 240 | 180 | 120 | 90 | §12.2 |
| `discipline` shot selection 0..1 | 0.30 | 0.45 | 0.60 | 0.75 | 0.85 | 0.92 | §8 |
| `kickMargin` (lower = kicks more readily) | 0.15 | 0.12 | 0.09 | 0.06 | 0.04 | 0.02 | §7.6 |
| `passSafety` lane margin needed (m) | 0.25 | 0.30 | 0.40 | 0.50 | 0.55 | 0.60 | §8.3 |
| `setRate` called-set share at Normal tempo | 0.15 | 0.25 | 0.35 | 0.40 | 0.45 | 0.50 | §7.3 |
| `cutIQ` P(cut taken when the gate opens) | 0.35 | 0.5 | 0.65 | 0.75 | 0.85 | 0.9 | §7.2 |
| `clockIQ` P(Closing Time logic used) | 0.2 | 0.4 | 0.7 | 0.9 | 1.0 | 1.0 | §12.5 |
| `foulUp3` P(foul when up 3, ≤ 6 s) | 0 | 0 | 0.3 | 0.45 | 0.6 | 0.75 | §12.5 [E] AI §10 |
| `zoneUse` multiplier on zone choice | 0 | 0.3 | 0.6 | 0.8 | 0.9 | 1.0 | §9.11 |
| `runTO` opponent run that triggers a CPU timeout | 12–0 | 10–0 | 9–0 | 8–0 | 8–0 | 7–0 | §12.4 [E] AI §9 |
| `cpuRelease` → shooting area (perfect-release chance on an open look) | 0.25 | 0.35 | 0.45 | 0.55 | 0.62 | 0.68 | SHT §9 [E] AI §2 |
| `bodyUpBias` → defense/handling contact resolver (added to the user's win chance) | +0.25 | +0.18 | +0.10 | +0.04 | 0 | −0.03 | [E] AI §2 |

**Who gets which profile** (replaces `botLevel`, `game.js:97-100`):
- CPU side vs humans: the tier's values above.
- Bots on a team with at least one human ("teammates"): the **Teammate** profile = Starter-tier perception values with `discipline` 0.8, `setRate` 0 (sets only when the user calls one, see §11), `clockIQ` 1. This mirrors 2K's neutral user-side attributes [S] AI §3.1. The *user-side* shot dials come from the tier's User column (§5.2).
- Humans on both sides (bots filling): both sides use Teammate.
- No humans (attract mode or tests): both sides use the room tier.

### 5.2 Tuning Dials (2K sliders → our original names)
0–100, 50 = ×1.0. Mapping: `mult = 2^((v−50)/50)`, applied to the **odds** of a probability, not to the probability itself [E] AI §3. Each tier loads a preset whose *shape* follows the 2K23 default table (user gets help on low tiers, CPU gets help on high tiers) [S] AI §3.1, with the sim-community fixes from AI §3.2.

| Dial (ours) | 2K analogue | User col. W-On…Leg | CPU col. W-On…Leg | Consumer |
|---|---|---|---|---|
| Help Eagerness | Help Defense Strength | 50 | 50,50,55,60,65,65 | §9.4 helpWeight |
| Contest Bite | Contest Shots tendency | 60,58,55,50,45,40 | 25,30,35,45,50,50 → our `contestRate` | §9.6 |
| Lane Hunting | Play Passing Lanes | 50 | 50 | `laneGamble` mult |
| Reach Itch | Go for On-Ball Steals | 50 | 50 | `stealTry` mult |
| Crash Weight | Off/Def Rebounding | 50 | 30,35,40,50,50,50 | §10.1 |
| Rim Hunger | Attack the Basket | 50 | 50 → **55 default** (fixes the 2K26 "won't attack" complaint [S] AI §3.2) | §8 U(drive) |
| Arc Love | Take 3PT Shots | 50 | 50 | §8 U(shoot, 3) |
| Post Appetite | Post Shots / Look for Post | 50 | 50 | §8 U(post) |
| Feed Lobs | Throw Alley-oops | 50 | 50 | §7.6 |
| Burst Pace | Speed with/without ball | 50 | 40,42,45,50,50,50 (CPU accel/agility) | movement area (cross-area) |
| Release Sharpness | AI Shot Timing (2K26) | n/a | 50 → `cpuRelease` | shooting area |
| Gas Drain | Fatigue Rate | 50 | 50 | §12.3 |

The shot-success dials (Rim Finish %, Mid %, Arc %, …) belong to the shooting area. We only define the user/CPU split and the tier preset table shape. Cross-area request X3.

---

## 6. Floor Grid (spacing)

### 6.1 Spots
Coordinates are `(along, |lat|)` in the existing frame `W(side, along, lat)` (`bots.js:49`): `along` = metres from the attacked rim toward half court, `lat` = court z. `.s` = strong side (the ball's side, `sign(ball.z)`, +1 if |z| < 0.5), `.w` = weak side. All [E], checked against the court lines: 3PT radius 6.75 m, corner z 6.6 m, lane half-width 2.45 m.

| Id | along | lat | Ring | Notes |
|---|---|---|---|---|
| TOP | 8.0 | 0 | P | |
| SLOT.s/.w | 7.4 | 3.0 | P | |
| WINGHI.s/.w | 6.4 | 4.6 | P | "lifted wing" |
| WING.s/.w | 4.9 | 5.9 | P | 45° wing, 7.7 m from the rim |
| CLIFT.s/.w | 2.0 | 6.95 | P | "corner lift" |
| CORNER.s/.w | 0.0 | 7.0 | P | corner three, 1.575 m from the baseline |
| ELBOW.s/.w | 4.2 | 2.45 | M | |
| HIGH | 4.6 | 0 | M | high post / nail |
| MIDWING.s/.w | 3.3 | 4.4 | M | |
| SC.s/.w | 0.3 | 4.6 | M | short corner |
| BLOCK.s/.w | 1.0 | 2.1 | I | low post |
| DUNK.s/.w | −0.4 | 2.7 | I | dunker spot |

That gives 22 spots (2K25 uses 20+ [S] AI §5.1).

### 6.2 Shapes (Flow packages)
- **Five-Out**: the 4 off-ball players take P spots only.
- **Four-Out One-In**: 3 P + 1 of {DUNK, BLOCK, SC}.
- **Motion Mix** (default): count the off-ball players with `three ≥ 70` → 4 gives Five-Out, 3 gives Four-Out One-In, ≤ 2 gives Three-Out Two-In (2 P + ELBOW/BLOCK/DUNK). Re-pick at each new possession and after each sub.
- **Static Spread**: Five-Out with no cuts, no auto screens and no Flow series (for humans who want control) [S] AI §5.2 (2K's static competitive freelance).

### 6.3 Assignment (every 0.5 s, and immediately on drive start, double start or catch)
For each AI off-ball attacker, `cost(p, spot)` =
```
0.35*travel(m)
+ roleFit:  shooter (three>=74) on P: -2 ; three<60 on P: +3 ; big (slot>=3 or close>=80) on I: -2 ; guard (slot<=1) on I: +4
+ ball:     dist(spot, ball) < 3.6 m: +25 ; spot inside the handler's drive corridor (lateral < 1.5 m of the handler→rim segment): +8
+ crowd:    +15 for each already-assigned teammate or OCCUPIED spot within 4.5 m
+ shape:    +10 if the spot's ring would break the shape quota
+ stick:    -2.5 for the current spot ; switching away is forbidden before commitUntil (= assign time + 1.2 s)
```
- **Human handling:** every human-controlled attacker marks the spot nearest his real position as OCCUPIED, plus every spot within 3.0 m of him. AI teammates are never assigned there (2K26 behaviour [S] AI §5.1, HND §7.1).
- **Solver:** regret-greedy. Sort players by (second-best − best) descending, assign, repeat. With 4 × 22 this is under 1k evaluations at 2 Hz.
- **Arrive:** jog unless more than 4 m away (then sprint), arrive radius 0.35 m. While waiting at a spot, face the ball and drift ±0.3 m toward the passing-lane opening (the open lane angle from the ball).

### 6.4 Drive response ("Floor Shift")
Trigger: the handler moves toward the rim faster than 2.0 m/s and is inside 7.6 m, or a Kick-Out Reader "downhill" flag is set. Within 150–300 ms (tier: 300 → 150) [E] AI §5.1:
- The same-side corner stays put ("drift lock").
- The drive-side wing **lifts** to WINGHI.s, or drifts to CORNER.s if the corner is empty.
- The weak-side wing **drifts** to CORNER.w if that corner is empty, else to WING.w.
- The big **dunker-slides** to DUNK on the side opposite the tagging helper (from the defense's perceived help, `offReadMs`).
- The top player slides to SLOT on the side the ball came from (the "safety valve").

### 6.5 Double-team response
When a Trap is perceived: everyone off the ball moves to the nearest free P spot. The non-trapped player nearest the ball moves to the **release spot** (HIGH, or ELBOW.s if HIGH is within 3 m of the trap), with steps capped at 1.5 m per 0.8 s [E] AI §5.1. This applies before the 2K25 "spacing first versus doubles" rule [S].

### 6.6 Cut gate ("Timed Cuts")
A cut is allowed only when **all** of these hold [E] AI §5.1, HND §7.2:
1. The cutter's defender (as perceived with `offReadMs`) **is overplaying**: deny angle > 60° and ≥ 1.5 m above the cutter toward the ball → **backdoor**. **Or he is ball-watching**: facing within 35° of the ball for > 0.8 s and > 2.5 m from the cutter → **basket cut**.
2. The handler is not mid-move, not inside 3 m of the rim, and not driving (no cut into a live drive lane during the next 1.2 s).
3. No teammate is in the cut path corridor (1.2 m wide) or already cutting.
4. `rng() < cutIQ` (tier).
Cut path: to `BLOCK.s` (backdoor) or `DUNK` (basket cut). The cutter sprints, and the passer's Kick-Out Reader treats him as a receiver with a lob option if `dunk ≥ 68`. If the cutter is not hit within 1.0 s of reaching the rim area, he **fills out** to the weak-side empty P spot and the next teammate in line **replaces** his old spot (the "fill" rule).

Expected rate: about 0.6 cuts per half-court possession, against about 1.2 now.

---

## 7. Three-Gear Offense

### 7.1 Possession phase machine (per team, `PossState.phase`)
```
inbound ──catch──▶ advance ──(ball crosses half court)──▶ early
early: Break Logic (§10.3). Exit to `set` when: push denied, OR 3+ defenders set inside the arc, OR t > 6 s since change of possession
set:   choose a Gear (§7.3); run it; Kick-Out Reader + Shot Diet always on
create: shot clock ≤ 8 s (Gear 1/2 abort) → Late-Clock Create (§7.5)
scramble: after an offensive rebound with no putback within 0.6 s → kick out to the nearest P spot and go to `set` with the 14 s clock
close: Closing Time overrides (§12.5): HOLD / TWO4ONE / MILK / NEED3 / HEAVE
```

### 7.2 Roles
Assigned at `set` entry from ratings, not slot:
- **BH**: the ball handler, or the highest `speed + ovr` guard if the ball is with a big.
- **STAR**: the highest-`usage` player (§8.1).
- **W1**: best shooter (`three`) among the rest. **W2**: next wing.
- **B1**: the best screener (`height·40 + close·0.3 + def·0.2`). **B2**: the other big.
For a human teammate, the role is kept but plays never *require* him to move. If a step needs a human, the step is skipped, or the AI waits up to 1.5 s for him to arrive, then skips.

### 7.3 Gear selection at `set`
- `P(Gear 1: Set)` = `setRate(tier) × tempoMult` (Slow ×1.4, Normal ×1.0, Fast ×0.6) [E] AI §4 (0.55/0.40/0.25 shape). A human-led offense uses Gear 1 only when the human calls a Snap Call (§11.2).
- Otherwise use **Gear 2: Flow**. Series order is **Dynamic**: softmax over `expectedPPP(series) = 0.6·prior(rosterFit) + 0.4·ledgerPPP`, temperature 0.35 [E] AI §4. **Repeat**: after a scored series, run it again with p = 0.5 ("repeat on success") [S] AI §4 settings list.
- Abort Gear 1 or 2 into `create` when the shot clock is ≤ 8 s or 2 reads in a row fail.

### 7.4 Plays (data, `server/ai/plays.js`)
Step DSL: `{who, do, to?, on?, after?, wait?}`. `do` is one of `move | screen | handoff | pass | cut | post | read`. `to` is a spot id. `on` is the role being screened for. `after` is one of `roll | pop | slip | replace | flare`. `wait` is the trigger for the next step: `arrive | contact | catch | t:<s>`. A play mirrors to the side the ball is on. Every step boundary runs the Kick-Out Reader and Shot Diet. If either fires, the play ends.

**Sets (Gear 1)**, all original names; basketball terms (horns, pin-down, Spain-style) are generic:
| Set | Family | Start | Steps |
|---|---|---|---|
| **Sunset Roll** | Screen_ball | BH TOP, W1 CORNER.s, W2 CORNER.w, B2 DUNK.w, B1 SLOT.s | B1 screen on BH at TOP (side away from the help) → roll to rim; W1 drift-lock, W2 lift on the drive; read: pocket pass to roller, skip to the weak corner |
| **Pitchfork** | Screen_ball | BH TOP, B1 ELBOW.s, B2 ELBOW.w, W1/W2 CORNERs | BH picks the side with lower help (perceived) → that big screens and rolls; the other big pops to SLOT; read: the "twist" re-screen by the second big if the first is switched |
| **Downtown** | OffScreen | W1 BLOCK.s, B1 ELBOW.s, BH WING.s… | B1 down-screens for W1 → W1 **curls** if his defender trails (perceived behind), **fades** to CORNER if the defender cheats under; BH hits W1; then B1 sets a ball screen for W1 |
| **Ladder** | Screen_ball | Sunset Roll start, W2 SLOT.w | B1 ball screen → roll; W2 back-screens B1's defender (screen the screener) → W2 pops to WING.w; read: roller first, then W2 |
| **Elbow Split** | Post | B2 BLOCK.s, B1 ELBOW.w, BH WING.s, W1 TOP | BH passes to B2 in the post → BH screens for W1 (split) → W1 curls or fades; B2 reads the cutter, then the kick, then goes to work |
| **Corner Lift** | Iso/Drive | BH WING.s, W1 CORNER.s, others Five-Out | W1 lifts to CLIFT.s as BH drives baseline; B2 DUNK.w; read: drop-off to the dunker, kick to the lifted man |
| **Weave Chain** | Handoff | BH SLOT.s, W1 WING.s, W2 WING.w, bigs DUNK | BH dribbles at W1 → hand-off (keep if the defender jumps it) → W1 dribbles at W2 → hand-off; a big re-screens on the second hand-off |
| **Clear Side** | Iso | STAR WING.s; the other 4 move weak side (CORNER.w, WING.w, SLOT.w, DUNK.w) | STAR isolates; the trap response is pre-armed (§6.5) |

**Flow series (Gear 2)**: short 2–3 action chains [S] AI §5.2 (freelance "series"):
`F1 High Screen & Swing` (ball screen → swing to the weak wing → re-screen), `F2 Wing Hand-off`, `F3 Pin-down for W1`, `F4 Post Touch` (entry to the best post when his `close ≥ 75` and he has a height edge ≥ 5 cm), `F5 Corner Lift Drive`, `F6 Flare Slip` (screener flares for W1 then slips), `F7 Reject Read` (BH rejects the screen when the ball defender jumps over early).

### 7.5 Screen machine (ball screens and off-ball screens)
```
CALL → APPROACH → SET → USE → READ → (ROLL | POP | SLIP | REPLACE) → EXIT
```
- **APPROACH:** the screener walks to the screen point: 0.75 m from the target defender, on the side chosen by `screenSide` (away from the perceived help; forced middle if the defender is pushing sideline). Screen angle: perpendicular to the defender's path to the rim, ±45° (2K26 screen-angle taps [S] AI §5.4, HND §6.1).
- **SET:** the screener plants for ≥ 0.35 s [E] HND §6.2, with collision weight 0.25 (existing `ai.screen`, `game.js:648`). The handler waits outside 2.5 m and leaves when the screener is ≤ 0.6 m from contact ("set your man up"), so he does not run before the screen is set.
- **USE:** the handler runs shoulder-to-shoulder past the screener (target 0.6 m off the screener's hip, then 1.6 m past toward the rim side).
- **READ** happens 0.25 s after contact, using the **perceived** coverage (§9.7):
  - *Sink/drop:* pull-up if `mid ≥ 70` and the drop defender is ≥ 2.2 m away; else attack the big and float, or hit the roller late.
  - *Show / Jump Out:* pocket pass to the roller within 0.8 s, or a split if the gap is ≥ 1.2 m.
  - *Flip (switch):* start a **Mismatch Hunt** (§7.7).
  - *Swarm (trap):* pass to the short roll (screener stops at HIGH) within 0.6 s.
  - *Duck (under):* immediate pull-up three if `three ≥ 72`, else re-screen.
  - *Chase (over):* turn the corner, then the Kick-Out Reader takes over.
- **After the screen:** roll if `dunk ≥ 65` or the coverage is Show/Swarm. Pop if `three ≥ 72` (to SLOT/WING on the screen side). **Slip** if the screener's defender jumps out early (≥ 1.0 m out before contact) [S] HND §6.1 (slip). Replace (move to the vacated P spot) otherwise.
- **Re-screen:** if READ produced nothing within 1.5 s, the screener flips the angle and screens again (p = 0.3) [E].
- **Hand-off (DHO):** the receiver approaches on a curved path. The hand-off fires at ≤ 1.0 m, and the giver becomes a screener for 0.35 s. If the receiver's defender is ≥ 1.0 m ahead (jumping the hand-off), the giver **keeps** and drives (the "keep" read).

### 7.6 Kick-Out Reader (Gear 3; always on)
- **Arms** when the handler is *downhill*: his on-ball defender is beaten by ≥ 0.6 m along the drive axis (perceived), or he is within 4.5 m of the rim moving toward it faster than 2.0 m/s [E] AI §5.2.
- Each 100 ms while armed, score every receiver `r`:
  ```
  value(r) = shotQuality(r at catch point) * openness(r) - passRisk(lane)
  openness = clamp((d_closestDefender - 0.9) / 2.0, 0, 1) * (1 - 0.5*helperIsMan(r))
  ```
- Pass when `max value(r) > finishValue(handler) + kickMargin(tier)`. `finishValue` = Shot Diet U(drive finish) from the handler's current spot, including the perceived help.
- **Priority:** the man whose defender is TAGGING gets +0.15 (the read "who helped?"). A dunker or roller with no defender within 1.5 m gets the lob or drop-off if `Feed Lobs` allows it.
- **Catch-and-attack:** the receiver's first decision after the catch. If the closeout defender is arriving faster than 4 m/s and is ≤ 2.5 m away, attack the closeout: rip-through drive (P = 0.6) or one-dribble pull-up (P = 0.4, if `mid ≥ 70`). Otherwise shoot if open, or swing [S] AI §5.2 (drive → catch → drive chains).
- **Swing rule:** if the receiver is not open and has no attack, swing to the next perimeter man within 0.5 s (an extra pass), as long as the shot clock is > 6 s.

### 7.7 Mismatch Hunt
After any switch (Flip, scramble or cross-match), score each attacker/defender pair: `mm = (h_att − h_def)·10 (post) | (speed_att − speed_def)/12 (perimeter)`. If the best `mm ≥ 1.0`, call "Post Me" (height) or "Clear Side" (speed) for that player for the next 6 s, with weight +1.5 to that family [E] AI §5.4. The defense may answer with a **scram switch** (§9.8) or a trap.

### 7.8 Late-Clock Create (shot clock ≤ 8 s)
Give the ball to STAR (handler passes if STAR is open and his catch point is ≥ 6.5 m from the rim; otherwise BH keeps). Run a high screen with B1, or a Clear Side if B1's defender is a switch-capable big. Shot Diet clock pressure ramps from 6 s (§8.2). Target: 5–10% of FGA with < 4 s left [E].

---

## 8. Shot Diet (ball-handler utility)

### 8.1 Per-player profile, derived from ratings once per game
- `usage`: rank by ovr within the five on the floor: 1.45, 1.25, 1.05, 0.85, 0.70 [E] AI §5.3 (0.6–1.6 range).
- Tendencies: `arc = three/99`, `pull = mid/99`, `rim = (speed + dunk + close)/297`, `post = clamp((close − 60)/30 + (height − 2.0)·4, 0, 1)`.

### 8.2 Utilities (computed every `decideMs`, and on catch)
```
U_shoot = pMake(p, spot, contest, energy, heat) * pts * arcLoveMult(if 3) * sqrt(usage) * (1 + 0.08*heat)
          * (lookGrade in {Tight, Smothered} && sc > 6 ? (1 - 0.35*discipline) : 1)
          + clockPressure
U_drive = P_beat * pRimFinish * 2 * rimHungerMult * sqrt(usage) + P_kick * bestKickValue
          P_beat = sigmoid((speed_h - speed_d)/15 + 1.2*laneOpen + 1.5*defBeaten - 0.8*helpNear)
U_pass  = max_r ( 0.92 * U_best(r) - 1.1 * tovRisk(r) )        // U_best = r's best of shoot/drive at his catch spot
U_post  = (post-eligible ? pPostScore * 2 * postAppetiteMult : -inf)
U_reset = 0.85 * (sc/24) * (phase == 'set' ? 1 : 0.5)          // probe/hold: keeps early-clock patience
clockPressure = max(0, (6 - sc)/6) * 0.4                         [E] AI §5.3
```
- `pMake` comes from the shooting area's exported `g.shotValue(p, x, z, {contest, type})`. Until that exists, use the current `g.botShotProb` (`game.js:756`).
- **Look grades** (shared with the shooting HUD wording): Wide Open (closest defender ≥ 2.4 m), Open (1.5–2.4), Tight (0.9–1.5), Smothered (< 0.9) [E] SHT §3.
- **Choice:** softmax over the five utilities with temperature `T = 0.6 − 0.5·discipline` [E] AI §5.3. Hard rules first:
  - Never shoot Smothered with sc > 4 unless `pMake ≥ 0.5` (rim).
  - Heave when the ball is beyond half court with game clock ≤ 2.0 s.
  - Always shoot when sc ≤ 1.2 s or the game clock ≤ 1.2 s and it is the last possession.
- **Handler moves from reads** (replaces the random rolls at `bots.js:514-517`), using the perceived defender:
  - Defender's lateral offset > 0.35 m to one side → cross away.
  - Defender closing faster than 2 m/s → spin or drive by.
  - Defender sagging ≥ 2.0 m while the handler is a shooter → pull up or step back.
  - Defender square and ≤ 1.3 m → probe or reset.
  - Moves are rate-limited by the handling area's burst charges (HND §3.2).

### 8.3 Pass safety
`margin = min over defenders (distance to the pass segment − reach(t))`, where `reach(t) = 0.9 m + v_def·t·0.6` and `t` = ball flight time to that point.
`tovRisk = 0.5·sigmoid((passSafety − margin)/0.15)`. Refuse a pass when `margin < passSafety − 0.2` (unless sc < 2). This replaces the 0.8 m lane check at `bots.js:141-142`.

### 8.4 Targets (validated in §15)
CPU vs CPU at Varsity, 5:00 quarters, per team: FG% 45–49, 3P% 34–38, **3PA share 38–42%**, **rim attempts ≥ 28% of FGA**, PPP 1.05–1.15, passes per possession 2.8–3.5, assists on 55–65% of FGM [E] AI §3, AI §5.3.

---

## 9. CPU defense

### 9.1 Matchups (replaces `manOf`, `game.js:87`)
- **Pre-game / dead ball:** brute-force all 120 permutations to minimise
  `Σ 3·|Δheight| + 0.04·|Δspeed| − 0.03·def_d·usage_o` (the best defender takes the top-usage scorer).
  Then apply per-card `matchLock`.
- **Transition pick-up** (first 3 s after a change of possession): each defender takes the most dangerous unguarded attacker in front of him, in order of distance to the rim. That creates a temporary `scramble` map.
- **Back to normal** at the first dead ball, or when two cross-matched defenders are both within 2.5 m of each other's men (a "scram switch").
- `matchOf(g, p)` is exported for game.js (rebound positions, FT lanes and so on): `scramble.get(p) ?? match[p]`.

### 9.2 Assignment Card (per defender; the team setting overrides on conflict, like 2K [S] AI §6.1)
`onBall: sag|neutral|press|hound`, `offBall: sink|neutral|deny`, `glue: auto|glued|helper`, `coverage: auto|COVERAGE`, `matchLock: id|null`, `force: auto|middle|baseline`.
- **Auto on-ball** by the man's shooting threat: `three ≥ 82` → press, `three < 60` → sag, otherwise neutral. A star with ovr ≥ 85 becomes "hound" at All-League and above.
- **Auto off-ball:** shooters ≥ 80 → deny when one pass away, otherwise neutral.

### 9.3 On-ball defense
- **Target** = the perceived handler (`see(def, h, onBallMs)`) + perceived velocity × 0.10 s, pushed toward the rim by the **stance gap**:
  - Base gap by pressure: Sag 2.4 / Neutral 1.6 / Press 1.1 / Hound 0.8 m at the 3PT line [E] AI §6.1.
  - Minus 0.15 m per metre inside the arc (min 0.7 m). Plus 1.0 m when the handler is beyond 9.5 m from the rim (pick up at about the 3PT line + 2 m, unless Hound).
- **Shade:** offset 0.25 m laterally to force the handler toward the help (Auto), or toward the middle/baseline per card.
- **Movement:** `slide` steering (no sprint) while |Δ| < 1.5 m. Switch to a sprint when beaten by > 1.0 m along the drive axis. The cutoff/wall-step outcome is the defense area's resolver; the AI only gives the intent.
- **Contest:** see §9.6. **Steals:** see §9.9.

### 9.4 Off-ball: Gravity Help positioning
For defender `d` guarding man `m` (perceived with `onBallMs`):
```
ballThreat = clamp(1 - dist(ball, rim)/7.5, 0, 1)
manThreat  = shootThreat(m, spot) * (1 - dist(m, ball)/12)            // shootThreat = arc*isPerimeter + rim*isInside
helpW      = ballThreat * helpEager(dial) * (1 - manThreat) * awarenessCap
denyPt     = m + (ball - m) * f_off  where f_off = 0.15 deny / 0.35 neutral / 0.55 sink
helpPt     = rim + unit(ball - rim) * 3.0 + perp(side of m) * 0.6
target     = lerp(denyPt, helpPt, helpW)                                [E] DEF §9, AI §6.1
```
- Caps: helpW ≤ 0.35 if `m` is one pass away (`dist(m, ball) ≤ 6.5` and a clean lane), ≤ 0.85 if two passes away.
- "Glued" cards: helpW = 0. "Helper" cards: +0.3 m deeper.
- **Lane timer:** a defender inside the lane whose man is not within 1.8 m accumulates `laneT`. At 2.4 s his target is moved to the nearest lane edge for 0.6 s. That prevents defensive-3-second violations [S] AI §6.4 (2K26 3-second logic). Target in the sims: 0 violations, with avg defenders in the lane 1.0–1.6.

### 9.5 Collapse & Recover (help state machine)
Per off-ball defender: `GUARD → TAG → (ROTATE) → RECOVER/CLOSEOUT → GUARD`. Team triggers, evaluated on the perceived state with `helpMs` delay ±20% jitter [S] AI §2 (help commit speed) [E] values:

| Trigger | Condition |
|---|---|
| **Beat drive** | handler projected 0.4 s ahead is inside 4.5 m of the rim AND his defender is beaten (behind him, or lateral gap > 0.8 m) |
| **Free roller** | screener in ROLL is within 4 m of the rim with no defender within 1.5 m |
| **Deep post** | post catch within 3.5 m of the rim, with the defender behind |
| **Cut** | cutter within 3.5 m of the rim with a step on his defender (> 1.0 m) |

- **TAG** (one primary helper): the low man = the defender whose `distance to the help spot + glueBias + (his man is a 3PT threat ≥ 0.7 ? 1.5 m : 0)` is smallest. The help spot is 1.2 m in front of the driver on the driver→rim line, or the roller's path. A second helper is added only if the driver keeps coming within 2.5 m and the primary is beaten.
- **ROTATE** ("X-out"): with probability `rotateAware`, the next-closest defender covers the tagger's man if he is a dunker/roller/cutter. Otherwise he **sinks and splits** the two weak-side shooters (a point 1/3 of the way from their midpoint toward the rim). With probability `1 − rotateAware` he stays home, which leaves a shooter open on lower tiers, as 2K's easier tiers do [E] AI §6.2.
- **RECOVER:** when the ball is passed out of the paint, the defender closest to the receiver starts a closeout after `closeoutMs` (§9.6). Every other defender takes the nearest unguarded attacker (scramble map). If help rule = `stay`, no TAG is triggered for corner-shooter men. If it is `norotate`, TAG happens but ROTATE does not [S] DEF §10 (help-rule options).
- **Reset:** everyone returns to GUARD within 1.0 s of the ball stopping outside the arc (handler speed < 1.0 m/s for 0.5 s) [E] AI §6.2.

### 9.6 Closeouts and contests ("Contest Bite" inputs)
- **Closeout profile:** run at 85% of sprint for the first 70% of the distance, then chop steps capped at 2.2 m/s, with hands up for the last 1.2 m [E] AI §6.2, DEF §9.
- **Distance:** stop 0.9 m from a shooter with `three ≥ 75` ("hard"). Against non-shooters (`three < 62`), stop at 2.0 m ("short closeout", which takes away the drive).
- **Fly-by:** if the defender arrives faster than 4 m/s, it counts as a fly-by. That flag is exported to the contest/drive resolvers (shooting/defense areas); the AI's job is just not to do it on high tiers: chop starts earlier, at 1.6 m, on All-League and Legend.
- **Contest decision:** when a shot starts within 2.2 m (jumper) or 2.6 m (rim), contest with probability `contestRate` (the dial scales the odds).
  - Jumpers: the contest jump fires at the perceived gather + 0.22 s + N(0, contestSigmaMs) [E]. This replaces the meter-frame jump at `bots.js:294-301` and `:626`, and it is applied through `see(…, contestMs)`, so the CPU reacts to what it saw rather than reading input.
  - With probability `vertical`, the defender stops forward motion 0.15 s before jumping (fewer shooting fouls). Otherwise he lunges. The jump-early penalty is the shooting area's [S] AI §6.3 (2K26: early jumpers lose impact).
- **Rim protection:** the help or rim defender meets the driver 0.9 m in front of the rim path. He jumps when the driver is airborne and within 1.5 m, with P = `0.35 + 0.08·tierIndex` × (block ≥ … from ratings). This replaces `bots.js:629-639`'s fixed roll.

### 9.7 Screen coverages (team default + card override)
Detection: the screen machine (own offense) or, for the opponent's screens, any attacker within 1.0 m of the ball defender's path to the handler with speed < 0.5 m/s for ≥ 0.25 s (works for human screens too). The geometry follows DEF §10 [E]:

| Coverage (ours) | Ball defender | Screener's defender | Auto rule |
|---|---|---|---|
| **Chase** (over) | trail over the top on the handler's hip, 0.5 m behind | "level" 1.5 m below the screen, back to the screener when the handler turns the corner | default vs handler `three ≥ 80` |
| **Duck** (under) | path behind the screener (waypoint 1.2 m rim-side of the screener) | stays at the screen | vs handler `three < 65` |
| **Flip** (switch) | swaps instantly | swaps instantly | when Δheight < 0.10 m, or team "Switch All" |
| **Sideline Push** (ICE) | jumps to the screen side and pushes the handler toward the sideline | drops to the block on the sideline side | only when the ball is > 3.8 m from the midline z (wing screens) [S] DEF §10 |
| **Show** (soft hedge) | over | steps out 1.0 m for 0.6 s, then recovers to the roller | vs good pull-up shooters with mid ≥ 80 |
| **Jump Out** (hard hedge) | over | 2.0 m out for 0.9 s, then recovers | Legend vs a STAR handler |
| **Swarm** (trap) | over | traps until the pass; the low man tags the roller | Trap Call (§9.10) |
| **Sink** (drop) | over | stays 3–4 m back at the FT line | default for bigs with speed < 65 |

- "Through" (slipping between screener and his defender) is chosen by the ball defender when the screener's defender is in Sink and there is a ≥ 1.2 m gap. This matches 2K26's over/under/through routes [S] AI §6.1.
- **Every screen is logged** (`coverage requested → executed`) for the harness [E] DEF §10.
- A Flip updates `match` (both defenders) and emits `assign` to any human involved (§11.4).

### 9.8 Switch handling
- **Scram switch:** after a Flip that leaves a guard on a big near the block (mismatch ≥ 1.0, §7.7), the weak-side big and the small defender swap when the ball is on the opposite side ≥ 6 m away and both men are within 3 m of each other's spots [E].
- **Re-match:** at each dead ball, rerun §9.1 so long switch chains don't last forever.

### 9.9 Steals and passing lanes (intent only; resolution belongs to defense/game)
- **On-ball swipe:** only during *exposure windows*: the handler mid-move (crossover/spin) within 1.3 m and in front; the handler picking up the ball; the handler's back turned in a post-up; a lazy pass wind-up. Chance per window = `stealTry × ReachItch`. There are no per-tick rolls (replaces `bots.js:685`).
- **Lane jump:** on pass release, each defender within 4 m of the lane decides after `laneMs`. If he can reach the intercept point before the ball (time-to-point < ball time − 0.10 s) and `rng() < laneGamble`, he sprints to it. A gamble that misses leaves his man open; that is the 2K risk/reward.
- Targets: steals 1.8–2.2 per team per 12 game-min, blocks 1.0–1.4 [E].

### 9.10 Trap Call (double teams)
- **Triggers:**
  1. a post-up within 3.5 m of the rim for 0.5 s;
  2. a STAR isolation above the arc for 1.0 s with Clear Side spacing;
  3. heat ≥ 2 (§12.1);
  4. coach `trapBoost` [S] AI §6.5.
- **Per possession:** `P(send) = 0.15 × doubleMult × coachBoost` (×2 when flagged) [E].
- **Never send** while the target faces a clean passing lane to an open shooter (margin > 1.0 m).
- **Doubler:** the defender whose man is the worst shooter within 6 m. Everyone else does a "shrink" rotation one spot toward the ball, leaving the attacker farthest from the ball open.
- **Exit:** the instant the ball is passed. The doubler recovers to the nearest unguarded attacker.

### 9.11 Shape zones and press
- **2-3:** each defender gets `target = home + K·(ball − home)`, clamped to his region [E]:
  - Tops: home (6.2, ±1.8), K 0.45, along ∈ [3.5, 9].
  - Backs: home (1.2, ±3.0), K 0.5, along ∈ [−1.4, 5.5], own half of the width.
  - Middle: home (1.2, 0), K 0.25, along ∈ [−0.5, 4.2], |lat| ≤ 2.6.
  - Corner rule: the ball-side back closes out, the middle slides to the ball-side block, the weak-side back slides to the middle.
- **3-2:** tops (7.0, 0) and (5.8, ±3.6); backs (1.0, ±2.4).
- **Coach use:**
  - opponent team 3P% < 33% over ≥ 10 attempts, **or** opponent rim PPP > 1.35;
  - `P = zoneUse(tier)`; hold for ≤ 4 possessions, then re-evaluate [E] AI §6.4.
- **Press:** a 2-2-1 after made baskets only when trailing by ≥ 8 with ≤ 4:00 left in Q4. It falls back at half court after 5 s [E].

---

## 10. Boards and transition

### 10.1 Seal (box-out) and crash
- **On shot release:** each defender with probability `boxOut`. If his man is within 5 m of the rim, or crashing (speed toward the rim > 1.5 m/s), he moves to the contact point (0.6 m rim-side of the man, facing away from the rim) and holds the seal until 0.3 s after the rim hit, then pursues. A defender guarding a perimeter man with a mid/long shot in the air holds his ground ("hit and hold") for 0.6 s, then pursues [E] DEF §11.
- **Offense crash** by team setting [S] AI §7:
  - Crash: B1, B2 + the best-rebounding wing crash; 2 get back.
  - Balanced: B2 + one more if `reb ≥ 70`; the rest get back.
  - Get Back: only the nearest big within 3 m crashes.
  - Guards not crashing go to the safety spot (along 10 m from their own rim, i.e. near half court) on release.
- **Pursuit after rim contact:** the landing point is re-predicted every tick (game physics). The ranked nearest two per team pursue; others hold seals. The jump timing input comes from the defense area's rebound-timing rule (DEF §11).
- Target offensive rebound rate 22–27% at Balanced [E] AI §7.

### 10.2 Transition defense ("Get Back")
- On a change of possession, the first defender back runs to the restricted area (along 1.0, lat 0).
- The second back takes the ball at the 3PT line plus 1 m.
- The others take the most dangerous unguarded attackers ahead of the ball (§9.1 pick-up).
- The phase lasts until the offense enters `set` or 6 s pass.
- This replaces `bots.js:646-652`.

### 10.3 Break Logic (offense)
In the first 0.5 s after a defensive rebound or steal, assign lanes [E] AI §7:

| Lane | Who | Path |
|---|---|---|
| Outlet | closest guard ≤ 6 m from the rebounder | to the outlet spot (along 21, lat ±5.5 ball side), calls for the ball |
| Ball | rebounder → outlet, or the stealer | middle-third push |
| Wing ×2 | next fastest | sprint the sideline lanes (lat ±6.3) to the corners (along 0.5) |
| Rim-runner | a big who is not the rebounder and is ahead of his defender | middle to the rim |
| Trailer | the rebounder if he is a big | jog to the top (along 8.5, lat 1.5 on the ball side) |

- **Push decision**, every 0.2 s: `adv = attackers ahead of the ball − defenders between the ball and the rim`. Push if `adv ≥ 1`, or tempo is Fast and no defender is set in the paint.
- **Pull out** when the third defender gets back (inside 7 m of the rim and ahead of the ball). Flow into `set` within 1.5 s.
- 2-on-1 and 3-on-2 decisions use the Kick-Out Reader with openness weight ×1.3.
- Transition FGA target: 12–18% of FGA with ≥ 18 s on the shot clock [E].

---

## 11. Court Command: human + AI teammates, switching

### 11.1 When a human has the ball
- Teammates run **Flow** around him: spacing, drive responses, Timed Cuts. No Sets run unless he calls one (2K: plays run only when called). The Floor Grid treats him as BH.
- **Snap Calls** on the switch key (Q / `BTN.switch`) while holding the ball:
  - *tap*: **Ball Screen** from B1, side away from the help.
  - *tap again within 0.6 s*: **Flip Side**.
  - *hold Q + icon key 1–4*: that teammate screens.
  - *hold Q ≥ 0.4 s with no icon*: the next favourite Set from the Game Script [E] AI §5.4, HND §6.1.
  - Each call bumps that family +1.5 for 6 s.
  - Before contact, a second Q tap while the screener is more than 0.6 m from contact = **Slip** [S] HND §6.1.
- An `ev call{side, name}` lets the HUD show the call text (our own styling, cross-area).

### 11.2 When a human is off the ball (offense)
| Input (existing bits; no new keys) | Meaning | AI response |
|---|---|---|
| `pass` edge (E) | Call for ball | The AI handler adds the human as a receiver with **user bias +0.15** to value when the human's look grade is Open or better [S] AI §5.1 (2K26 passes more to the user). It passes within 0.4 s if the lane margin ≥ `passSafety`; otherwise it holds the request up to 1.2 s. Ignored mid-drive inside 4 m (it fires after the drive ends). |
| `lob` edge (R) | Call for a lob | Same, with a lob if the human is cutting toward the rim within 6 m faster than 3 m/s (alley rules `game.js:1251`) |
| `switch` edge (Q) | Call for a screen | The nearest AI big screens the human's defender off the ball (a pin-down or flare toward the human's current direction) |
| `post` held, standing still | Set a screen | The human is a screener (collision weight 0.25 via `ai.screen`). The AI handler uses the screen if it is within 4 m of him |

The ask expires after 2.0 s. `ev ask{id, kind}` lets the HUD/teammate show a raised-hand cue.

### 11.3 Human on defense
- AI teammates defend by the same rules. A human's man is covered by help logic only through normal TAG/ROTATE triggers. The AI does **not** shadow-cover a human who leaves his man; 2K penalises leaving your assignment and the AI does not fix it for you [S] AI §13.
- **Pinch** (new bit `BTN.pinch`): edge = send the best doubler at the handler (§9.10 rules for who and the rotation). Hold = the human's own body auto-doubles (the steering assist moves toward the trap spot while held) [S] AI §12.
- **Intentional foul:** hold `steal` for ≥ 0.5 s within 1.5 m of the handler during Q4/OT with ≤ 2:00 left, or any time the human's team trails late. It calls the game hook `intentionalFoul(p)` [S] AI §10 (2K has a dedicated button; we reuse a hold to avoid a new key).

### 11.4 Auto-switching (2K parity)
| Situation | Behaviour | 2K ref |
|---|---|---|
| Offense, pass completed | control follows the ball (existing `game.js:1280`) unless Lock | [S] AI §12 |
| Possession change | an unlocked seat jumps to the new handler or rebounder (existing `game.js:195-205`) | [S] |
| Defense, Q | swap to the defender closest to the ball (existing `game.js:179`) | [S] |
| **Defense, icon key 1–4 (new)** | **Tag Swap**: swap to that teammate (slot order skipping yourself, same as icon pass) | [S] AI §12 (icon swap) |
| **Defense, pass caught** | **no auto-swap by default**. Room/seat option `autoSwap`: if the human is > 6 m from the catcher, swap to the catcher's defender | [S] AI §12 (no auto defensive switch) |
| Defensive switch (Flip/scram) involving the human's body | the body's assignment changes; `ev assign{id, man}` so the HUD can show the **Assignment Ping** | [S] AI §12 (who-to-guard indicator) |
| Lock | the seat never moves; plays route around the locked body (§7.2) | [S] |

---

## 12. Sideline Mind coach

### 12.1 Ledger and heat
- On each possession end, the offense brain records `{family, pts, sc}`. Family is one of `Screen_ball | OffScreen | Handoff | Post | Iso | Cut | Transition | SpotUp_kick | Putback`. Keep a 12-possession ring per team [E] AI §4.
- `oppLedger` is the opponent's ring, used for defense.
- **Heat** per person, in [−2, +3]:
  - Gain: made shot +0.35, assist +0.2, steal/block +0.25.
  - Loss: miss −0.2, turnover −0.35.
  - Decays toward 0 at 0.02 per game-clock second [E] AI §11.
  - The AI uses it for feed-the-hot-hand (Shot Diet ×(1 + 0.08·heat)) and as a Trap trigger. The make-odds effect belongs to the shooting area. Heat ≥ +2 shows as "Hot" in the sub panel [S] AI §11 (Hot label in the subs menu).

### 12.2 Adjustments, every `adjustEvery` game-clock seconds and at each timeout [E] AI §4, DEF §13
1. An attacker with ≥ 30% of his team's points over the last 6 game-min and ≥ 8 pts (scaled by quarter length / 12) → `trapBoost[him] = 2`, card `onBall = hound`, his best defender gets `matchLock`.
2. Opponent PPP on Screen_ball > 1.15 over ≥ 6 → coverage escalates Sink → Show → Flip → Swarm (one step per check).
3. Opponent 3PA share > 45% and 3P% > 40% over ≥ 10 → `offBall = deny` on the top two shooters; help rule `norotate` toward the corners.
4. Opponent rim PPP > 1.35 → help rule `full`, Help Eagerness +10, consider a zone (§9.11).
5. Own offense: increase the weight of a family with ledger PPP > 1.2. Drop to the prior for families < 0.8.

### 12.3 Energy and substitutions
- **Roster:** 9 players per team (5 starters + 4 bench), each with a stable `pid` (cross-area X1).
- **Energy** `E ∈ [0, 100]` per person:
  - The on-court drain/effects table is owned by the **handling area** (HND §3.2 "Gas Tank"). The AI owns bench and dead-ball recovery and the decisions.
  - Fallback if handling's drain is not shipped: per game-clock second, standing −0.05, jog −0.10, sprint −0.70, sprint with ball −0.85, contact/post −0.3/s, times `(1.35 − 0.5·stamina/99)`, times `fatigueScale` [E] HND §3.2.
  - `fatigueScale = clamp(720/quarterSec, 1, 3)^0.6`, so 5:00 quarters (×1.69) still produce real rotations [E].
- **Recovery:** bench +0.20/s × fatigueScale; on court during FTs/dead balls +0.10/s; timeout +25; quarter break +10; half +35 [E] HND §3.2, AI §8.
- **Sub style Rotation** (default) [S] AI §8 (ACE/Rotation methods):
  - Sub out when `E < 62`, or the stint exceeds the planned stint. Starters target 70% of minutes [E] AI §8 (32–36 of 48).
  - Sub in the bench player with `E > 90` at the same or the adjacent position.
  - Last 4:00 of Q4/OT with margin ≤ 8: starters stay unless `E < 35`.
- **Sub style Smart:** also keeps a player with heat ≥ +2 until `E < 45`, and benches for foul trouble: 2 PF in Q1, 3 in Q2, 4 in Q3 → sit until the next quarter. This needs the foul-out rule (X6).
- **When:** only at dead balls: before an inbound after a made basket/turnover/foul, before the FT sequence, at quarter breaks and in timeouts.
- **How:** the game hook `substitute(bodyId, pid)` swaps the body's identity in place during a 1.0 s **Check-In Cut**. The server delays the inbound by 1.0 s, and the client cuts away or fades (cross-area X8, X9). That copies 2K's dead-ball sub cutscene feel without walking bodies to the table.
- **Human rooms:** the room setting `subs: 'auto'|'off'` (default auto). A body controlled by a human is **never** subbed out automatically. If that person's energy falls below 30, show the HUD hint only.

### 12.4 Timeouts ("Huddle")
- **7 per team per game**, at most 2 usable in the last 3:00 of Q4 (and OT +1) [E] AI §9.
- **New phase `timeout`**, 6.0 s (the client may skip it once all humans press any button; that is a server-validated vote).
- **Effects:** energy +25 for everyone on the team; the coach runs an adjustment check (§12.2) and subs.
- **Advance rule:** in the last 2:00 of Q4/OT, if the timeout follows a made basket or a backcourt possession, the inbound moves to the frontcourt sideline at along 8.6 from the attacked rim (`setupInbound(side, 'advance')`).
- **Human:** `BTN.timeout` edge (new bit). Allowed when your team has the ball (held or dead) or right after the opponent scored [S] AI §9 (Share/View button).
- **CPU triggers** (Auto), each evaluated only at dead balls or own possession [E] AI §9:
  1. Opponent run ≥ `runTO(tier)`.
  2. Mean on-court energy < 55.
  3. Last 24 s, margin ≤ 3 possessions, ball in the backcourt → advance (only with ≤ 2:00 in Q4).
  4. Tied or margin ≤ 3 with the game clock ≤ 24 s → set up the last play (§12.5 HOLD, run a Set from the sideline-out-of-bounds family).
  - Never use a trigger that would leave fewer than 2 timeouts before the last 2:00 of Q4, except trigger 3 or 4.

### 12.5 Closing Time
Applied with probability `clockIQ` per possession. Otherwise the team plays normally, which is the low-tier 2K feel [E] AI §1.2, AI §10.

| Mode | Condition | Behaviour |
|---|---|---|
| **HOLD** (last shot) | own ball, 4 s < gameClock < shotClock and ≤ 24 s, margin ≤ 3 or tied | Five-Out, probe/reset only until gameClock ≈ 7 s (±1), then a Set (Sunset Roll / Clear Side for STAR); shot target at 1–3 s |
| **TWO4ONE** | possession starts with gameClock 30–40 s in Q1–Q3 | the shot threshold drops (`thr −0.15`) for the first 8 s; prefer early offense |
| **MILK** | leading, gameClock < 35 s | no shot until sc ≤ 5; Five-Out; best FT shooter (FT rating = `mid`) gets the ball; avoid drives into traffic |
| **NEED3** | down 3, gameClock < 10 s | 2-pt U_shoot = 0, so only 3PT looks; on a missed 3 with < 3 s, a putback only if within 2 m |
| **NEED2** | down 2, < 10 s | choose 2 or 3 by ledger PPP; prefer a rim attack if rim PPP > 1.1 |
| **HEAVE** | ball beyond half court and gameClock ≤ 2.0 s | immediate shot; the 2K26 heave rule (no FGA penalty in Q1–3, last 3 s) is a rules-area stat flag (X6) [S] AI §1.1 |
| **FOUL** (defense) | trailing, Q4/OT, `deficit ∈ [4, 9]` and gameClock ≤ 45 s, or `deficit ∈ [1, 3]` and gameClock ≤ shotClock | the closest defender with ≤ 4 PF to the handler (or the worst FT shooter within 2 m) calls `intentionalFoul` within 1.5 s of the inbound catch |
| **FOULUP3** | leading by 3, ≤ 6 s, opponent in the frontcourt, before the shooting motion | with probability `foulUp3(tier)`, foul the handler beyond the arc |
| **NO3** | leading by 3 without fouling | everyone in "deny"/press on shooters; Flip all screens; help rule `stay` |

---

## 13. game.js hooks (this area may edit these lines/functions only)
Find each hook by its function name. The line numbers are from the 2026-12-05 read and are drifting while the bug-fix pass edits `game.js`.


| # | Hook | Change |
|---|---|---|
| H1 | ctor / `newGame` | `this.rng = mulberry32(settings.seed ?? (Date.now() ^ id hash))`. Replace `Math.random` in game.js with `this.rng()` (mechanical edit at the lines found by grep: `:12`, `:307`, `:353`, `:674`, `:791`, `:793`, `:814`, `:874`, `:977`, `:1009`, `:1091`, `:1129`, `:1132`, `:1227`, `:1319`, `:1322`, `:1466`, `:1507`). |
| H2 | `normalizeSettings` (`:23-34`) | `difficulty` 0..5, default 2. `quarter` default 300. Add `subs:'auto'|'off'` (default auto), `fatigue:true`, `seed?:int` (tests only, ignored from browsers unless `AI_TEST=1`). |
| H3 | `newGame` (`:215-242`) | `this.tb = [createTeamBrain(this, 0), createTeamBrain(this, 1)]` (persistent). Keep `this.tai` as an alias of `tb[side].poss` for one release. |
| H4 | `give()` (`:398-417`), `startPeriod` (`:316-333`) | Replace `this.tai[...] = newTeamAI()` with `onPossession(this, side, how)` and `onPeriod(this)`. |
| H5 | `manOf` (`:87`) | `return matchOf(this, p);` |
| H6 | `botLevel` (`:97-100`) | Becomes `profileFor(side)` → Mindset object. Replace `DIFF.*[lvl]` uses (`:760`, `:974`, `:1008`, `:1127`, `:1208`, `:1226`, `:1317`, `:1465`) with `prof.shotMul` / `prof.ftMul` / `prof.blockMul` / `prof.stealSuccess` / `prof.intercept`. Keep these 5 legacy fields in each profile, interpolated from the old tables (W-On = old 0, JV = 0.5·(0+1), Var = 1, Start = 2, AllL = 0.5·(2+3), Leg = 3) until the shooting/defense areas replace them. |
| H7 | `event()` (`:120`) | Also call `onEvent(this, e)` (ledger, heat, runs, run-trigger timeouts). |
| H8 | `tick()` (`:441-469`) | Before `teamThink`: `recordPerception(this)`. After `rules()`: `coachTick(this)` (energy accounting, 1 Hz checks). |
| H9 | Dead-ball sites: `turnover` (`:432`), `scoreBasket` (`:1564-1570`), `callFoul` (`:1150-1167`), `endPeriod` | Before scheduling `setupInbound`/`startFTs`, call `const plan = coachDeadBall(this, kind)`. If `plan.timeout` → `startTimeout(side, by)`. If `plan.subs.length` → apply `substitute` and add +1.0 s to the scheduled delay. |
| H10 | new `startTimeout(side, by)` + `phaseUpdate` `'timeout'` branch | `phase='timeout'`, `phaseT=6`. On end: `setupInbound(side, advance ? 'advance' : prevKind, spot, scKeep, keepClock)`. Emits `timeout`. |
| H11 | `setupInbound` (`:346-396`) | New `kind:'advance'`: inbounder at the frontcourt sideline, along 8.6. |
| H12 | new `substitute(bodyId, pid)` | Copies identity (`name, number, height, skin, hair, beard, acc, r, vert, pid`) into the body, saves the outgoing person's `energy`/fouls, sets `rosterDirty`, emits `sub`. Bodies keep ids 1..10. |
| H13 | `applyInput` (`:525-573`) off-ball branch | Off-ball attacker: `pass` / `lob` / `switch` edges → `humanAsk(this, p, 'ball'|'lob'|'screen')`; `post` held → `p.ai.screen = true`. Handler: `switch` edge/hold → `humanSnapCall(...)`. Defender: icon edge → `tagSwap(seat, k)`; `BTN.pinch` → `humanPinch`; `steal` held ≥ 30 ticks → `intentionalFoul(p)` if allowed. Any phase: `BTN.timeout` edge → `requestTimeout(seat)`. |
| H14 | `onInput` (`:210`) | Mask `0x1fff` → `0x7fff`. |
| H15 | new `intentionalFoul(def)` | Target = handler if within 1.5 m, else the nearest attacker within 1.2 m. Calls `callFoul(def, target, 'intentional', 0)`, which counts as a team foul (bonus → 2 FTs; `kind: 'intentional'` in `foul` ev). |
| H16 | `snapshot` (`:1610`) | Append energy (int 0–100) as player row index 13. Add `to:[timeoutsLeftHome, timeoutsLeftAway]`. `ph` may be `'timeout'`. |
| H17 | `rosterMsg`/`statsMsg` | Add `pid` to players, `bench:[…]` (same fields + `energy`), stats keyed by `pid` (covers the bench). |
| H18 | `switchDefense` (`:179`) | Unchanged behaviour. Add `tagSwap(seat, k)` next to it. Optional `seat.autoSwap` handling in `catchPass` (`:1309`). |

`bots.js` export surface v3: `botThink, teamThink, onGather (kept, now a no-op wrapper → onShotStart), newAI, createTeamBrain, onPossession, onPeriod, onEvent, recordPerception, coachTick, coachDeadBall, matchOf, profileFor, humanAsk, humanSnapCall, humanPinch, releaseFrame (now profile-aware), W, spotPoint`.

---

## 14. Contract / protocol changes (update CONTRACT.md §4–§6)
| Item | Change |
|---|---|
| `join.settings.difficulty` | 0..5 (Walk-On … Legend), default 2. Old clients sending 0..3 still work (they map to the lower four tiers) |
| `join.settings.quarter` | default 300 s (5:00) [S] AI §1.1 |
| `join.settings` new | `subs:'auto'|'off'`, `fatigue:bool` |
| `join` new top-level | `autoSwap:bool` (per seat, like `lock`) |
| `BTN` | add `timeout: 8192`, `pinch: 16384`. Server mask `0x7fff` |
| snapshot `p[i][13]` | energy 0–100 (int) |
| snapshot `to` | `[homeTimeouts, awayTimeouts]` |
| snapshot `ph` | adds `'timeout'` |
| roster | `players[i].pid`; `bench:[{pid, side, name, number, role, height, skin, hair, beard, acc, ratings, energy}]` |
| stats | keyed by `pid` (bench included) |
| events new | `sub{side, body, out:pid, in:pid}` · `timeout{side, left, by:'cpu'|'human'|'official', reason}` · `call{side, name, family}` · `ask{id, kind}` · `assign{id, man}` · `trap{side, on}` · `coverage{side, kind}` · `run{side, pts:[a,b]}` |
| `foul.kind` | adds `'intentional'` |
| Debug (server env `AI_DEBUG=1` only) | `ai{side, phase, gear, family, help:[...]}` at 2 Hz, so it costs nothing in normal play |

---

## 15. Acceptance tests

All node tests use the seeded RNG (H1) and run headless through `new Game(id, () => {}, {seed, …})`. A fake human seat = `addHuman({readyState: 1, send() {}}, …)` + `onInput`. Files: `tools/aisim.mjs` (batch harness) and `tests/ai/*.test.mjs` (`node --test`). New files, owned by this area.

### 15.1 Box-score harness (`node tools/aisim.mjs --tier T --games N --quarter 300`)
CPU vs CPU, same tier both sides. Quick CI is 30 games; full is 200 games. Pass bands per team per game, 5:00 quarters:

| Metric | Band | Ref |
|---|---|---|
| Points | 45–55 (fail outside 38–62) | [E] AI §1.1 |
| Possessions | 38–44 | [E] AI §1.1 |
| PPP | 1.02–1.18 | [E] AI §1.1 |
| FG% / 3P% | 44–50 / 33–39 | [E] AI §3 |
| 3PA share | 36–44% | [E] AI §5.3 |
| Rim attempts | ≥ 28% of FGA | [E] AI §3 (2K26 "won't attack" guard) |
| Shots with sc < 4 s | 4–12% | [E] |
| Transition FGA (sc ≥ 18) | 10–20% | [E] |
| Passes per poss | 2.6–3.6 | [E] AI §5.3 |
| Steals / Blocks | 2.5–4.5 / 1.5–3.0 | [E] |
| TOV per 100 poss | 11–16 | [E] AI §3 |
| FTA | 7–12 | [E] |
| OREB% | 22–28% | [E] AI §7 |
| Primary action mix | Screen_ball 25–40%, OffScreen+Handoff 10–20%, Iso 10–20%, Post 5–12%, Transition 10–20% | [E] |
| Defensive-lane violations (laneT ≥ 3.0 s) | 0 | [S] AI §6.4 |
| AI CPU time | mean ≤ 0.12 ms per tick, p99 ≤ 1.0 ms | §3 |

**Tier monotonicity:** run CPU tier T vs a fixed Teammate-profile opponent, 60 games each. The CPU's PPP must rise and the opponent's must fall from T=0 to T=5, with each adjacent step separated by ≥ 0.01 PPP.

### 15.2 Scenario tests (`tests/ai/*.test.mjs`)
| Test | Setup | Pass |
|---|---|---|
| `help-delay` | Handler beats his man going downhill (place bodies; ball held; drive starts) | The first help-committed tick minus the beat tick is within `helpMs(tier)·[0.6,1.4]` (rating scaled), for every tier, over 40 seeds |
| `rotation` | As above, with a dunker on the weak side | At Starter+: the dunker is covered (a defender ≤ 1.5 m) within 0.7 s of TAG in ≥ 80% of 50 seeds. At Walk-On: ≤ 55% |
| `closeout` | Kick-out pass to a corner shooter (`three` 85) from the paint | The closeout starts within `closeoutMs` ±25%. Arrival speed ≤ 2.5 m/s in ≥ 80% (All-League+). Stop distance 0.9 ± 0.3 m. Against a `three` 55 receiver, stop at 2.0 ± 0.4 m |
| `spacing` | 60 s of half-court Flow (CPU vs CPU) | mean minimum off-ball pair distance ≥ 4.5 m, p10 ≥ 3.8 m. No pair < 3 m for > 1.0 s continuous |
| `drive-response` | Handler drives baseline from WING.s | Within 0.35 s: the CORNER.s man has moved ≤ 0.5 m, the weak wing is at CORNER.w ±1 m, the big is at a DUNK spot |
| `cut-gate` | Off-ball defender in deny > 60° | backdoor within 1.0 s in ≥ `cutIQ − 0.1`. Defender in neutral → 0 cuts over 20 s |
| `coverage-geometry` | One test per coverage: forced team coverage, scripted ball screen | At contact + 0.5 s the positions match the §9.7 table ±0.5 m (Sink depth 3–4 m, Show 1.0 m out, Jump Out 2.0 m, Duck path rim-side of the screener) |
| `switch-hunt` | Flip coverage creates a guard-on-big pair | The offense calls Post Me / Clear Side within 3 s in ≥ 60%. Scram switch happens when its conditions hold |
| `trap` | Post-up at 2.5 m, Legend | The double arrives 0.5–0.9 s after the post starts in ≥ 50%. The farthest attacker is left open. On the pass, the doubler leaves within 0.3 s |
| `lane-jump` | Lazy cross-court pass past a defender who can reach it | Jump decided after `laneMs` ±25%. Jump rate ≈ `laneGamble` ±0.1 |
| `zone` | Coach forced to 2-3 | 4 possessions of zone, then re-evaluated. With the ball in the corner, the ball-side back closes out (≤ 1.5 m) and the middle is at the ball-side block |
| `boxout` | 20 missed mid-range jumpers | defenders seal (≤ 0.8 m, rim-side) in ≥ `boxOut − 0.1` of cases |
| `subs` | Full 5:00-quarter CPU game | ≥ 6 subs per team. Every starter 55–85% of minutes. No sub during a live ball. Every sub preceded by a dead ball and accompanied by a +1.0 s inbound delay |
| `timeout-run` | Force an 8–0 run vs a Legend CPU | The CPU calls a timeout at the next eligible dead ball in ≥ 90%. Energy +25 applied. `timeout` ev emitted |
| `advance` | Human timeout after a score with 1:30 left in Q4 | Inbound at frontcourt along 8.6 ±0.3 |
| `closing-foul` | Down 5, 40 s left, opponent inbounds | Intentional foul within 6 s of the inbound catch in ≥ 90% (Starter+). Never by a defender with 5 PF if another is available |
| `hold-for-last` | Tied, 20 s, own ball in the frontcourt | Shot released with game clock 0.3–4.0 s in ≥ 80% (Starter+) |
| `two-for-one` | Possession starts at 36 s in Q2 | FGA within 9 s in ≥ 70% |
| `heave` | Ball in the backcourt, 1.6 s left | A shot is attempted in 100% |
| `user-ask` | Fake human standing Open in the corner presses `pass` | The AI handler passes within 0.6 s in ≥ 80% when the lane margin ≥ 0.6 m. 0% when a defender sits in the lane |
| `user-space` | Fake human parks at the WING.s spot | No AI teammate within 3 m of him for > 1.0 s during 30 s of Flow |
| `user-screen` | Human handler taps Q | B1 arrives and sets within 2.5 s. A second tap before contact makes B1 slip |
| `swap` | Defense: pass caught, `autoSwap` off | The seat's body doesn't change. With `autoSwap` and distance > 6 m, it changes to the catcher's defender. Icon 1–4 swaps to slot order |
| `assign-ping` | Flip involving a human's body | An `assign` ev is sent to that seat within the same tick |
| `determinism` | Same seed twice | Identical final box score and event stream hash |

### 15.3 Browser checks (muted; Lite preset)
Run `npm start`, then open `http://localhost:8080/?room=aiqa&mute&gfx=lite` (memory note: browser tests always run muted with `?mute`). Join with difficulty Legend and 1:00 quarters. Through `window.__hh` (`client/main.js:528`) and the network panel, check:
1. a `call` ev appears within the first 3 half-court possessions;
2. a `sub` ev occurs by Q2, and the HUD box score lists bench players by `pid`;
3. pressing the timeout key while on offense shows `ph: 'timeout'` for about 6 s and decrements `to`;
4. Lite frame time does not regress more than 0.5 ms versus before (sub/timeout handling must not rebuild more than one body's textures).
Each check passes from snapshot and event data. Take screenshots only for the HUD owner.

---

## 16. Lite / Chromebook considerations
- All AI runs on the authoritative Node server, so it adds no per-frame client cost. Client prediction is untouched except reading `energy` (row 13) to scale the predicted top speed (only if the handling area applies energy to movement; otherwise ignored).
- **Bandwidth:** +1 int per player per snapshot (≈ 0.6 KB/s at 20 Hz). The new events average under 1 per second. Roster messages (~2.5 KB) are re-sent only on subs (about 10–16 per game).
- **Sub swaps** must only redraw that body's name/number CanvasTextures and swap hair/skin material colours. No GLB reloads. On Lite, the Check-In Cut is a 0.3 s fade instead of a camera cutaway (cross-area X9).
- **Timeout phase:** the client may drop to a static camera and pause crowd animation, which saves Chromebook GPU time.
- **Server cost:** the perception rings are fixed `Float32Array`s and the brains are staggered at 10 Hz, keeping AI under 0.12 ms per tick, so a Chromebook (Crostini) host can run 2–3 rooms.
- `AI_DEBUG` overlays are server-gated and never sent in normal rooms.

---

## 17. Cross-area requests
| # | Area / file | Request |
|---|---|---|
| X1 | `server/roster.js` | `generateRoster(teamIdx)` returns **9** deterministic players (5 starters in slot order + PG/G-F/F/C bench, bench ovr 6–10 lower). Each has `pid = side·100 + index` assigned by game.js. Keep the same naming pools |
| X2 | `shared/constants.js` | `BTN.timeout = 8192`, `BTN.pinch = 16384`; `QUARTER_SECONDS = 300`; `ROSTER_SIZE = 9`; `TIMEOUTS = 7`; export `TIERS = ['Walk-On','JV','Varsity','Starter','All-League','Legend']` |
| X3 | shooting area (`game.js` shot functions) | Export `g.shotValue(p, x, z, {contest, type})` (the pure make probability the AI uses for planning). Consume `profile.cpuRelease`, the user/CPU shot dials (§5.2) and `heat` (§12.1; AI §11) |
| X4 | defense area (contest/steal/block/contact resolvers) | Read `profile.bodyUpBias`. Read the AI's `closeout.flyBy` flag and `vertical` intent. Resolve intentional fouls (`kind: 'intentional'`). Resolve rebound timing (DEF §11) for AI jump intents |
| X5 | handling area (`shared/movement.js`) | Own the on-court Gas Tank drain/effects (HND §3.2) on `p.energy`, and export `fatigueMul(energy)`. Burst charges gate AI moves. Read energy from snapshot row 13 for prediction |
| X6 | rules area (`game.js` rules) | Foul-out at 6 PF (needs the bench), defensive 3-seconds (the AI avoids it), the 2K26 heave stat rule, 7 timeouts per game with the ≤ 2-in-last-3:00 rule if they own timeouts instead of us (otherwise H10) |
| X7 | `client/world/input.js` / controls | Keyboard `T` = timeout, `B` = pinch (double team); gamepad View/Back = timeout, LB = pinch. Icon keys 1–4 on defense = Tag Swap (the server handles it; the client just sends bits). Q tap/double-tap/hold on offense as in §11.1 (bits only) |
| X8 | `client/world/players.js` | Re-skin one body in place on a roster change (name, number, skin, hair, accessories, height scale) without rebuilding the scene. Short fade on a `sub` ev |
| X9 | `client/world/cameras.js` | `ph: 'timeout'`: huddle/bench camera. `sub` ev: 1.0 s check-in cutaway (Lite: 0.3 s fade) |
| X10 | `client/ui/lobby.js`, `client/main.js:155` | 6 difficulty tiers with our names; quarter default 5:00; "Auto subs" and "Fatigue" toggles; "Auto-swap on pass (defense)" checkbox → `autoSwap`. Remove the clamp to 3 |
| X11 | `client/ui/hud.js`, `panels.js` | Timeouts left in the score strip; energy bars in a sub panel (D-pad down / key); `call` banner (our styling); `sub` and `timeout` toasts; Assignment Ping on `assign`; raised-hand cue on `ask`; box score keyed by `pid` with the bench |
| X12 | `client/ui/commentary.js` | Lines for `timeout`, `sub`, `coverage`, `trap`, `run` |
| X13 | `blender/player_anims.py` (animations) | New clips the AI would use: `screen_set` (loop, planted, arms crossed), `boxout` (loop, wide, backside), `closeout` (0.6 s chop with hands up), `deny` (loop, arm in the lane), `call_ball` (0.8 s raised hand), `huddle_idle` (loop). Map via `ACTIONS` (X2) |
| X14 | `docs/CONTRACT.md` | Apply §14 |

---

## 18. Build order (each step keeps the game playable)
1. **H1, H2, H3–H6:** seeded RNG, the persistent TeamBrain, `matchOf`, profiles with legacy fields. Port the current behaviour onto the new skeleton and get the `determinism` test green. Write `tools/aisim.mjs` first, so every later step is measured against §15.1.
2. **Perception buffer** + on-ball defense (§9.3) + Gravity Help (§9.4) + lane timer → the paint-packing fix shows up in the metrics.
3. **Collapse & Recover** + closeouts + contests (§9.5–9.6).
4. **Floor Grid** + drive/double responses + Timed Cuts (§6).
5. **Screen machine** + coverages + switches + Mismatch Hunt (§7.5, §9.7–9.8).
6. **Shot Diet** + Kick-Out Reader + pass safety (§7.6, §8) → tune to the §15.1 bands.
7. **Break Logic** + Get Back + Seal (§10).
8. **Sets + Flow series + ledger** (§7.3–7.4, §12.1–12.2).
9. **Roster X1 + energy + subs + timeouts** (H9–H12, H16–H17, §12.3–12.4).
10. **Closing Time** + intentional fouls (§12.5, H15).
11. **Court Command** (§11, H13–H14, H18).
12. **Trap Call, zones, press** (§9.10–9.11). Then the full 200-game tier sweep and the monotonicity test.

---

## 19. Naming map (2K term → Hardwood Heat)
| 2K | Ours |
|---|---|
| Adaptive Coaching Engine | Sideline Mind |
| Difficulty levels (Rookie…Hall of Fame) | Mindset tiers: Walk-On, JV, Varsity, Starter, All-League, Legend |
| Gameplay sliders | Tuning Dials |
| Freelance | Flow |
| Plays / playbook | Sets |
| Drive-and-kick logic | Kick-Out Reader |
| Spacing engine | Floor Grid |
| Game plans | Game Scripts |
| Defensive settings (pressure / stay attached / screen coverage) | Assignment Card |
| Double team | Trap Call / Pinch |
| Zones | Shape defense |
| Box out | Seal |
| Icon swap / player swap | Tag Swap / Swap |
| Who-to-guard indicator | Assignment Ping |
| Quick plays / call play | Snap Calls |
| Timeout | Huddle |
| Late-game fouling | Closing Time (FOUL mode) |
| Energy / fatigue | Gas Tank (shared with handling) |
| Hot status | Heat |

# Hardwood Heat v3: gameplay rebuild spec (area: gameplay)

Owner files: `shared/constants.js`, `shared/movement.js`, `server/game.js`, `client/world/input.js`, `client/world/predict.js`.
Everything else is listed under **§17 Cross-area requests**.

Reference game: NBA 2K25 and NBA 2K26, the video games only. We copy how they **play and feel**: inputs, timing windows, resolution rules, momentum. We do not copy their look or identity. No 2K UI or meter art, no trademarked feature names, no real teams or players. Every mechanic below has an original Hardwood Heat name (see §0.3).

Number tags (same convention as `docs/research/*`):
- **SOURCED** means the value comes from the cited URL. The research doc section that collected it is given in brackets, e.g. [shooting §1.3].
- **ESTIMATED** means our own design or tuning value. Many are derived from sourced behaviour. Tune these in playtests.

Units: metres, seconds, ms. Court axes as in CONTRACT §1. Tick = 60 Hz (`DT` = 16.667 ms).

---------------------------------------------------------------------------------------------------

## 0. Summary

### 0.1 The verdict, and the cause in this area
The user's verdict is that the game "looks and plays almost nothing like 2k". Six things cause that in gameplay:
1. **Movement.** Players move like hovercraft. Velocity accelerates the same way in every direction at 32 m/s², with no turn limit and no plant step. Sprint speed is about 30% faster than 2K's.
2. **Shooting.** The jumper meter is wide and late, and makes are still dice rolls. Contests barely matter.
3. **Moves and defense.** There are two dribble moves and no ball hand. There is no stance-based defense, and steals are proximity dice rolls.
4. **Contact is inverted.** A player doing a move or drive has zero collision weight, so he shoves defenders aside instead of being stood up.
5. **Finishing and passing.** Finishes are untimed scripted drives. Passes home in on the receiver.
6. **Netcode.** Your own moves and shots appear one network round trip late. Input timing is frame-quantized, and short taps can be lost.

### 0.2 Design pillars for v3 (what "plays like 2K" means here)
1. **Momentum locomotion.** Speed and heading are separate. Turn rate is limited by speed, cuts need plant steps, and launches are soft (§5).
2. **Clean Release timing.** Shots are graded in milliseconds against an ideal release inside the animation. Above Pro difficulty a shot is green or a miss. Ratings and defensive Pressure resize the window (§8).
3. **Handle Stick.** The right stick reads gestures relative to the ball hand: flick, hold, rotate, rock. Moves have branch windows, a 150 ms input buffer and burst economics (§7).
4. **Held defense.** Defense starts from a held stance: slide, wall step, hands up, rise. Steals need the hand to reach a ball that is exposed (§11).
5. **Contact is resolved, not shoved.** Each contact ends in a stonewall, a bump, a blow-by, or a foul (§12).
6. **Instant own-player response.** The client predicts its own actions on the same frame as the input, and timing uses sub-frame event timestamps (§3, §15).

### 0.3 Naming map (2K concept → Hardwood Heat)
| 2K concept | Ours |
|---|---|
| Shot meter / green window | Release Bar / the Pocket |
| Timing system | Clean Release |
| Shot feedback | Release Report |
| Coverage % | Pressure Score (tiers Clean / Brushed / Bothered / Crowded / Buried) |
| Stick shooting | Swing Shot |
| Pro Stick (RS) | Handle Stick |
| Standing / escape moves | Probes / Breakaways |
| Size-ups | Feel-Out |
| Signature go-to / breakdown combo | Pet Move / Shake Chain (Phase 2) |
| Quick Protect / Hold Off | Hip Tuck / Arm Bar |
| Energy / Adrenaline | Gas Tank / Burst Charges |
| Turbo | Gas (button) |
| Intense-D stance / fast shuffle | Lockstance / Quickslide |
| Defensive cutoff | Wall Step / Lunge Wall |
| Body-up | Contact Resolver (Stonewall / Bump / Blow-by) |
| Hands up | Hands High |
| Block / chase-down / vertical contest | Rise / Hammer Rise / Wall Up |
| Steal / RS steal / pass steal / strip | Swipe / Hand Swipe / Lane Jump / Rip |
| Take charge / flop | Plant / Sell |
| Player swap / icon swap / double | Swap / Tag Swap / Pinch |
| Box out / swim | Hold Ground / Slip |
| Rebound timing cue | Board Read |
| Ankle breaker | Freeze & Drop |
| Icon pass / touch pass / give-and-go | Tag Pass / Relay / Return Route |
| Alley-oop / self-oop / wrap pass | Sky Feed / Glass Toss / Wraparound |
| Layup families | Glide, Backside, Teardrop, Zag Step, Bunny Hop, Tuck, Twirl Finish |
| Dunk families | Hammer, Strong-Side, Weak-Side, Rim Gauge Slam, Plant Slam |
| Post up / backdown / pull the chair | Seal / Grind / Give Way |
| Pick control | Screen Call |
| Free-throw routine | Line Routine |
| Putback | Second Chance |
| Foul system | Whistle Model |
| Difficulty AI variables | Coach Brain (AI area) |
| Game speed slider | Pace |

---------------------------------------------------------------------------------------------------

## 1. Gap audit

Format: **ID — gap.** It cites where our code is and the research section that describes 2K's behaviour. Severity: S1 = core feel broken, S2 = clearly un-2K, S3 = missing depth.

### 1.1 Controls and input
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| C1 | Face-button semantics differ from 2K. Steal is on B, switch is on LB, block is the shoot button, and there is no bounce pass. 2K puts steal on West, block/rebound on North, swap on South, and charge on East. | `client/world/input.js:84-95`, `server/game.js:548-549,560` | [defense §1], [shooting §10.1] | S1 |
| C2 | The right stick only flicks: horizontal = crossover, vertical = spin. It is not relative to the ball hand, and it has no hold, rotate, rock, or stepback/hesi/behind-back moves. | `input.js:96-106` | [handling §1.2, §1.4] | S1 |
| C3 | The keyboard has no right-stick equivalent. Arrows duplicate WASD, and moves are bound to X and V. | `input.js:55-71` | 2K PC maps the right stick to keys [shooting §10.2] | S1 |
| C4 | Input is sampled once per 60 Hz frame from the current key set. A press-and-release inside one frame is lost. During catch-up bursts (`client/main.js:478`), every frame reads the same state, so at 30 fps timing is quantized to 33 ms. | `input.js:29-45,52-71` | 2K windows are 20–60 ms wide [shooting §1.3] | S1 |
| C5 | A tap on shoot fires a Very Early jumper. There is no pump fake, no shot cancel, and no dribble pick-up state. | `game.js:541,551-554` | Tapping shoot is a pump fake. Advanced shots can be cancelled [shooting §5.1, handling §1.4] | S2 |
| C6 | Passing has no bounce, skip, relay, give-and-go, pass fake, Sky Feed double-tap, or Glass Toss. | `game.js:540-546,1261-1307` | [handling §8.1] | S2 |
| C7 | There is no Lockstance, Quickslide, Hands High, Wall Step, Plant, Pinch, Hold Ground, or Hack. | n/a | [defense §1] | S1 |
| C8 | The input protocol carries no right-stick axes and no sub-frame timestamps. Bits are masked to 13. | `game.js:207-212` | n/a | S1 |

### 1.2 Locomotion and stamina
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| L1 | Acceleration is isotropic at `ACCEL 32`: 0 → 7.1 m/s in 0.22 s, and a full reversal takes 0.44 s with no plant. | `shared/constants.js:35`, `shared/movement.js:20-25` | 0 → 0.76 m takes 0.58–0.59 s, SOURCED https://www.nba2klab.com/speed-and-agility-2k26 [handling §3.1]. Plant-cuts, momentum [feel §1.3] | S1 |
| L2 | Sprint is 7.1 m/s and jog is 4.6 m/s. | `constants.js:35` | Sprint 4.73–5.59 m/s, jog 3.89–5.10 m/s, SOURCED (same URL). Court-width sprint takes 2.8–3.4 s, SOURCED https://www.nba2klab.com/speed-and-agility | S1 |
| L3 | There is no yaw-rate limit. Facing lerps at 12/s and 14/s. | `game.js:626-639`, `client/world/predict.js:62` | Turn rate falls with speed; sprint turn radius is about 2.2–2.8 m [feel §1.3, ESTIMATED] | S1 |
| L4 | Defenders use offense locomotion. There is no strafe, slide speed, or reversal plant. | `movement.js:11-32` | [defense §2] | S1 |
| L5 | Stamina is a single 14-second sprint battery (−0.07/s, +0.05/s). Its only effects are gating sprint below 0.02 and a ×0.88–1.0 shot factor. | `movement.js:17,28`, `game.js:752` | Stamina slows release timing, speed and ball security. There are 3 Burst charges per possession [handling §3.1] | S2 |
| L6 | There are no Burst charges and no anti-spam rule. Moves have a flat 0.7 s cooldown. | `game.js:1047` | [handling §1.5, §3.1] | S2 |
| L7 | There is no Pace (game speed) setting. | n/a | 2K26 is about 10% faster than 2K25 [ai §1.1] | S3 |

### 1.3 Shooting
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| S1 | The meter runs 48 frames (800 ms) with the sweet spot at 0.88, so ideal release is about 704 ms. The perfect window is ±0.05 of 48 frames, about 80 ms total. | `constants.js:22-28` | Window about 40 ms (39.2 ms FWHM), centred about 563 ms, SOURCED https://www.nba2klab.com/shooting-comparison [shooting §1.3] | S1 |
| S2 | "Perfect" still rolls dice (`open*1.9`, cap 0.97), and non-perfect shots can still fall at any difficulty. | `game.js:765-772` | 2K26: green or miss. Whites only on Pro and below, SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs | S1 |
| S3 | Ratings scale make probability, not window size. | `game.js:742-753` | Ratings resize the window edges, SOURCED https://www.nba2klab.com/shooting-ratings-test | S2 |
| S4 | Contest is a probability multiplier capped at −20%. It has no hand state, no jump timing, no gather/release sampling, and no ghost-contest guard. | `game.js:724-740` | Coverage weighted between gather and release. It shrinks the window. Early jumpers lose impact [defense §5] | S1 |
| S5 | Shot type comes from velocity alone: moving away + shoot = stepback; lateral stick = euro. | `movement.js:46-60` | Stepback is RS down. Pull-up, fade and quick catch-and-shoot are separate launchers [shooting §5.1] | S2 |
| S6 | There is no stamina or distance timing shift, and no Release Report with a Pressure tier. | `movement.js:64-72` | [shooting §1.4, §1.1] | S2 |
| S7 | Misses aim at a random point on the rim. They do not reflect early or late timing. | `game.js:813-817` | Early shots come up short / front rim; late shots go long [shooting §1 "Our version"] | S3 |
| S8 | Free throws have a ±0.09 window (about 144 ms) and 97% on perfect. An idle human is auto-shot "perfect" after 9 s. | `constants.js:25`, `game.js:485,1225` | Green or miss above Pro; FT rating matters more, SOURCED https://www.nba2klab.com/nba-2k25-mike-wang-faqs [shooting §6] | S2 |
| S9 | Shooting fouls on jumpers are a flat 4.5–13.5% roll when a defender is within 1 m. | `game.js:784-792` | Fouls come from closing speed and contact [defense §12] | S2 |
| S10 | The client starts the meter while in `move` (`client/main.js:224`), but the server only accepts shoot in `free` (`game.js:538`). Result: phantom meters, and no shooting out of moves. | `main.js:224`, `game.js:538` | Moves branch into shots [handling §1.4] | S2 |

### 1.4 Ball handling
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| H1 | Only crossover and spin exist (plus a stepback triggered by shooting). There is no hesi, in-and-out, between-the-legs, behind-the-back, half-spin, size-up, or snatchback. | `game.js:1027-1073`, `constants.js:68` | [handling §1.2] | S1 |
| H2 | There is no ball-hand state. The ball is always on the right side. | `game.js:1388` | Moves mirror with the ball hand [handling §1.1] | S1 |
| H3 | No branch or chain windows, no input buffer, no stick-speed scaling, no misdirection. | `game.js:1028,1053-1073` | [handling §1.4] | S1 |
| H4 | Ankle check is a 4–5% flat roll into a 0.8 s stumble. There is no light Freeze tier and no defender-misread condition. | `game.js:1075-1092` | Light stun 20–31%, heavy 1.5–4.5% under test conditions, SOURCED https://www.nba2klab.com/badges-2k26/ankle-assassin | S2 |
| H5 | A move into a defender's body costs nothing. | `game.js:648` | Collision gives a lost ball, SOURCED https://www.nba2klab.com/videos/community-day-dribbling [handling §1.5] | S1 |
| H6 | There is no Hip Tuck or Arm Bar. | n/a | 2K26 Quick Protect counters reaches [handling §1.6] | S2 |
| H7 | There is no triple-threat or picked-up-dribble state. | n/a | [handling §10] | S3 |
| H8 | Post play is "hold Z, walk at ×0.5, shoot = hook". | `movement.js:19,53`, `game.js:565` | Seal, Grind, hooks, fades, drop step [handling §5] | S3 |

### 1.5 Finishing
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| F1 | Layups and dunks are untimed probability rolls. | `movement.js:61`, `game.js:963-997` | 2K26 layup timing is always on, and the window shrinks live with the contest, SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ | S1 |
| F2 | The finish is chosen by distance (3.4 m) and sprint only. The stick does not select Glide, Backside, Teardrop, Zag, Hop, or Hammer. | `movement.js:54-57`, `game.js:682-683` | RS direction selects the finish [shooting §5.2, §5.4] | S1 |
| F3 | Drive fouls are pre-rolled at drive start, up to 20%, before any contact. | `game.js:855,860-875` | Contact decides fouls [defense §12] | S2 |
| F4 | Dunk eligibility is "dunk ≥ 50 + sprint". There is no contact-dunk gate and no fallback to a layup. | `game.js:682` | Contact packages gate dunks through traffic [shooting §5.4] | S2 |
| F5 | Blocks on drives are a single roll when the defender is airborne within 1.1 m. Jump timing is ignored. | `game.js:999-1024` | Block timing vs ball peak [defense §7] | S2 |
| F6 | Alley-oops auto-finish. There is no catch prompt and no double-tap throw. | `game.js:1283-1307` | Double-tap lob, plus a timed catch prompt that is randomised on high difficulty [shooting §7] | S3 |

### 1.6 Passing
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| P1 | Chest passes re-aim at the receiver every tick, so they can't lead, sail, or miss. | `game.js:1340-1345` | Ballistic passes with lead [handling §8.2] | S1 |
| P2 | Passive defenders intercept at 12–42% per pass, ×2.2 after any steal press. | `game.js:1315-1319` | Lane steals reward positioning and a press; passive deflection is rare [defense §6] | S1 |
| P3 | Receiver choice is cosine minus distance only. There is no openness weight. | `game.js:580-592` | Direction 65 / distance 5 / openness 30 sim weights [ai §12] | S3 |
| P4 | There is no catch dwell and no quick catch. | `game.js:1309-1313` | Hold LT on the catch for a no-dip shot, SOURCED 2K26 courtside [shooting §5.1] | S3 |

### 1.7 Defense, contact, fouls, rebounding, rules
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| D1 | A steal is a 3–38% roll within 1.5 m, ignoring hand side, ball exposure, and protect. | `game.js:1111-1148` | Canned plucks are almost entirely off in 2K26; position and hand reads decide [defense §6] | S1 |
| D2 | One button does both block and rebound with fixed hops. There is no jump timing or Wall Up. | `game.js:1101-1109` | [defense §7] | S2 |
| D3 | Collisions are positional. Bodies in `drive` or `move` have weight 0 (immovable), so the mover bulldozes. | `game.js:646-662` | System-driven contact; strength stonewalls [defense §4] | S1 |
| D4 | Blocking fouls are 1.5% at high speed. There are no charges and no Plant. | `game.js:665-675` | [defense §12] | S2 |
| D5 | Rebounds go to the nearest body by proximity + rating + `random()*0.35`. There is no timing or box-out. | `game.js:1498-1530` | 2K26 rebound timing cue; position and height decide ties [defense §11] | S2 |
| D6 | There is no goaltending, 8-second, backcourt, or 3-second rule. | `game.js:1573-1607` | Real NBA rules [defense §7] (rules ESTIMATED) | S3 |
| D7 | The snapshot has no stance, hand, burst, or flags, so the renderer can't show defense states. | `game.js:1610-1619` | n/a | S2 |

### 1.8 Netcode and prediction
| ID | Gap | Our code | 2K behaviour | Sev |
|---|---|---|---|---|
| N1 | The controlled player's moves, drives and inbounds follow the server (`SERVER_DRIVEN`). Own actions show only after RTT + interpolation delay. | `predict.js:25,77` | The first response frame must show within one render frame [feel §1.6] | S1 |
| N2 | The shot meter counts frames, so precision is 16.7 ms against a 40 ms window. | `predict.js:116-179` | [shooting §1.3] | S1 |

### 1.9 Top 10 (ranked)
1. L1/L2/L3: hovercraft locomotion that is too fast. No heading model, plant-cuts, or soft launches.
2. S1/S2/S3: wrong shot timing model. The window is about 80 ms at about 700 ms, plus dice rolls. 2K uses about 40 ms at 560–610 ms, green or miss, resized by rating.
3. S4: contests don't shrink anything. No hands-up state, jump timing, or gather/release sampling.
4. C2/C3/H1/H2/H3: no Handle Stick. There are 2 moves, no ball hand, and no chaining or buffer.
5. C7/L4/D1: no held defense (stance, slide, wall step). Steals are proximity dice.
6. D3/H5/D4: inverted contact. Movers shove defenders, and there are no stonewalls, bumps or charges.
7. F1/F2/F3: untimed scripted finishes chosen by distance, with pre-rolled fouls.
8. P1/P2: homing passes and passive 12–42% interceptions.
9. N1/N2/C4: own actions are not predicted, and timing is frame-quantized with lost taps. This is worse on Chromebook.
10. C1/L5/L6/D5/D6: wrong button semantics, plus no burst/fatigue effects, rebound timing, box-out, or violations.

---------------------------------------------------------------------------------------------------

## 2. Architecture overview (v3)

```
client/world/input.js   raw events (keyboard timeStamp, gamepad 250 Hz poller) → virtual pad
                         → per-60Hz-frame InputFrame {seq, mx, mz, rx, rz, b, e:[[bit,ms]...]}
client/world/predict.js  own-body prediction using shared sim (locomotion + HandleStick + move FSM
                         + shot clock), ReleaseTimer (ms-accurate local Release Bar / instant report)
shared/movement.js      deterministic shared sim: stepLocomotion, HandleStick recognizer, move FSM,
                         root motion, shot/finish selection, Clean Release maths, Pressure → window
shared/constants.js      PAD bits, GP tuning table, MOVES, SHOTS, FINISHES, PSTATE/ACTIONS (extended)
server/game.js           authority: applies inputs through the same shared sim, resolves contact,
                         steals, blocks, Pressure, Whistle Model, rebounds, rules; emits v3 snapshot
```
Rules:
- Every number that both sides need lives in `GP` in `constants.js`.
- Every function that both sides need lives in `movement.js`, as a pure function or a class with explicit state. No `Math.random` is allowed in shared code.
- Randomness is server-only (steal rolls, ankle rolls, bot release noise, ±2 ms window jitter).

---------------------------------------------------------------------------------------------------

## 3. Controls and bindings

### 3.1 Virtual pad
All devices map onto one virtual pad. The server only sees virtual-pad bits plus stick vectors.

| Virtual input | Bit (`PAD`) | Gamepad (W3C standard mapping) | Keyboard default |
|---|---|---|---|
| Left stick (move) | `mx,mz` | axes 0/1, radial deadzone 0.18 | W A S D |
| Right stick (Handle Stick) | `rx,rz` | axes 2/3, radial deadzone 0.25 (ESTIMATED [handling §1.4]) | Arrow keys (8-way) |
| RT = Gas (sprint / slam modifier / Quickslide / Hammer Rise) | `sprint`=1 | button 7 (value > 0.35) | Left Shift |
| West = Shoot / Swipe | `shoot`=2 | button 2 (X) | Space |
| South = Pass / Swap / Call-for-ball | `pass`=4 | button 0 (A) | F |
| East = Bounce / Plant / Set screen | `bounce`=8 | button 1 (B) | V |
| North = Lob / Rise (block, rebound) | `lob`=16 | button 3 (Y) | R |
| LT = Protect / Seal / Lockstance / Hold Ground / Quick catch | `lt`=32 | button 6 (value > 0.35) | Q |
| LB = Screen Call / Pinch | `lb`=64 | button 4 | Z |
| RB = Tag modifier | `rb`=128 | button 5 | E (hold) |
| Tag 1–4 | `icon1..4`=256..2048 | RB + A/B/X/Y | 1 2 3 4 (direct; E not required) |
| Hack (intentional foul, defense) | `hack`=4096 | button 10 (L3) | B |
| Twirl shortcut (spin; keyboard convenience) | `spin`=8192 | — | X |
| Camera / graphics / box score / skip | client-only | Back / Back+Up / Start / any face | C / G / Tab / Escape |

Mask: `0x3fff`.

These layouts follow 2K's convention: shoot is West, pass South, bounce East, lob North, LT protect/stance, RT sprint, RB icon pass, LB call play. SOURCED https://nba2klab.com/nba2k-controls and https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox [shooting §10.1, defense §1]. The keyboard layout is our own laptop-friendly design, with no numpad needed (ESTIMATED). Space as shoot keeps v2 muscle memory.

### 3.2 Context matrix
| Input | Offense, with ball | Offense, off ball | Defense | Free throw / inbound |
|---|---|---|---|---|
| West (Space) | Hold = jumper / finish, release = shoot. Tap < 140 ms = pump fake (§8.6). In the air during a finish = Air Switch (P2) | Tell the handler to shoot (bots) | Swipe (button steal, auto hand) §11.4 | FT: hold / release (Line Routine) |
| South (F) | Pass (LS-directed). Hold ≥ 250 ms = skip pass. Second press before the catch = Relay. Hold through the catch, then release = Return Route | Call for ball | Swap to the defender nearest the ball. Hold 400 ms = Trade request (AI) | Inbound pass |
| East (V) | Bounce pass. Double-tap within 250 ms = Wraparound | Hold = set screen, tap = brush screen | Hold = Plant (take charge). Double-tap = Sell | — |
| North (R) | Lob. Double-tap = Sky Feed (alley-oop). With West = Glass Toss. With East = pass fake | Double-tap = call for lob | Rise: block, contest or rebound by context. + RT = Hammer Rise. LS away from shooter + Rise = Wall Up | Inbound lob |
| LT (Q) | Tap = Hip Tuck. Hold with a defender behind = Arm Bar. Hold within 6 m of the rim with a defender in contact = Seal (post, P2). Hold while a pass arrives = Quick Pocket Catch | Post seal for an entry (P2) | Hold = Lockstance. After a shot = Hold Ground (box out) | — |
| RT (Shift) | Gas. Modifies the Handle Stick into Breakaways and finishes into slams | Gas. A tap while moving = Get-Open Burst | Gas. LT + RT = Quickslide | — |
| RS (arrows) | Handle Stick moves (§7). While driving into range: finish select (§9) | Flick L/R = Shake Loose juke. Rotate = off-ball spin | LT + flick L/R = Wall Step (+RT = Lunge Wall). Flick L/R without LT = Hand Swipe. Hold any direction ≥ 220 ms = Hands High | — |
| LB (Z) | Hold ≥ 200 ms = auto Screen Call. Tap = show Tags for 2 s, then 1–4 picks the screener. RB while holding = Dive / Drift / Ghost toggle. Second tap before contact = Slip | Call a screen for yourself | Pinch (double team the handler) | — |
| RB (E) + face / 1–4 | Tag Pass (leads if LS held) | — | Tag Swap | Tag inbound |
| X (keyboard) | Twirl (full spin; direction = away from the nearest defender) | Off-ball spin | — | — |
| B (keyboard) / L3 | — | — | Hack (intentional foul; deliberate, never accidental) | — |

### 3.3 Keyboard Handle Stick (arrows) semantics
- Arrow state is turned into a digital vector (8 directions, magnitude 1, diagonals normalized), then into world space through the camera basis, exactly like WASD.
- **Flick** = press and release within 180 ms.
- **Hold** = held ≥ 220 ms.
- **Rotate** = adjacent arrows pressed in sequence (e.g. → ↑ ←), with gaps ≤ 90 ms allowed (`digital` mode in §7.2).
- **Rock** = alternating ← → taps within 450 ms while standing.
- Every keyboard tap is latched for at least one input frame (§3.4), so a 20 ms tap is never lost.
- Keyboard Swing Shot (Down then Up) is off by default. Keyboard ↓ alone is the stepback.

### 3.4 Input pipeline (client/world/input.js)
1. **Event capture.** `keydown`/`keyup` push `{code, down, t: e.timeStamp}` into a ring buffer (64 entries). Repeats are ignored. A gamepad poller runs `setInterval(…, 4)` and pushes button/axis transitions with `t = performance.now()`. It only runs while `navigator.getGamepads()` reports a connected pad.
2. **Virtual clock.** `read()` advances `vt += 16.667` ms each call. It initializes to `performance.now()` and re-syncs if `|vt − now| > 100 ms`. Frame k covers `[vt_k − 16.667, vt_k)`. Events with `t < vt_k` are applied in order. Bursty catch-up frames (`main.js:478`) therefore still get correctly timed transitions. **This is the Chromebook fix.**
3. **Edge timestamps.** For timing-critical bits (`shoot`, `lob`, `pass`, `bounce`, `lt`), the frame records `e: [[bit, ms], …]`. `ms` is the integer offset 0..16 of the transition inside the frame. It covers both down and up edges; the bit's state in `b` tells you which.
4. **Latching.** If a press and release both happen inside one frame, that frame reports the bit down, with the down-edge `ms` in `e`. The next frame reports the bit up and carries the up-edge `ms` in `eu`. That `ms` is measured from the start of the *previous* frame, where the release really happened (§15.1). The server can then time taps shorter than one frame exactly.
5. **Sticks.**
   - LS: radial deadzone 0.18 then rescale (keep v2 behaviour, `input.js:79`).
   - RS: radial deadzone 0.25, then camera basis → world `(rx, rz)`, quantized to 0.05.
   - D-pad no longer moves the player. It is reserved for Bench Calls (AI area).
6. **Rebinding.** `localStorage['hh.bind.v3']` = `{action: [codes…]}`. The defaults are the table above. A preset `'numpad'` mirrors 2K PC: Numpad5 shoot, Space pass, Numpad1 bounce, Numpad3 lob, Numpad8/4/6/2 Handle Stick, NumpadEnter sprint, LShift LT. SOURCED https://www.magicgameworld.com/?p=119472 [shooting §10.2].
7. **Settings** (per seat, sent in `join.prefs`, §15.1):
   - `meter` 'on' | 'off' | 'ft-only' (default 'on')
   - `stickShot` (default gamepad true, keyboard false)
   - `stanceAssist` 0–100 (default 25)
   - `holdAssist` 0–100 (box-out pull, default 40)
   - `autoSwap` false
   - Sources: [defense §2 "Mirror assist"], [defense §11], [ai §12]. Defaults ESTIMATED.

---------------------------------------------------------------------------------------------------

## 4. Ratings used by gameplay

Roster today has `ovr, three, mid, close, dunk, speed, def, reb` (`server/roster.js:76-100`). v3 needs more. `game.js` derives any missing ones with `deriveRatings(p)` so it works before roster.js is updated (cross-area §17.2). Derivations are ESTIMATED. `h` = height in m, `t = clamp((h−1.85)/0.35, 0, 1)` (0 = small guard, 1 = 7-footer).

| key | meaning | fallback derivation |
|---|---|---|
| `hnd` | ball handle | `clamp(ovr + 18 − 40t + 0.2(speed−70), 35, 99)` |
| `str` | strength | `clamp(45 + 45t + 0.15(dunk−70), 30, 99)` |
| `lat` | lateral quickness | `clamp(0.6·speed + 0.4·def − 8t, 30, 99)` |
| `stl` | steal | `clamp(def + 6 − 18t, 30, 99)` |
| `blk` | block | `clamp(def − 10 + 30t, 25, 99)` |
| `pas` | pass accuracy / IQ | `clamp(ovr + 10 − 30t, 35, 99)` |
| `vert` | vertical 0..1 | existing `p.vert` (`game.js:79`) ×99 |
| `sta` | stamina | `clamp(70 + 0.2(ovr−70), 50, 95)` |
| `ft` | free throw | `round(0.65·mid + 0.35·three)` (matches `game.js:1223`) |
| `kg` | weight | `85 + 100·(h − 1.85)` |

---------------------------------------------------------------------------------------------------

## 5. Locomotion ("Truestep sim")

### 5.1 Model
State per body:
- `x, z`
- `vx, vz` (derived; kept for the snapshot)
- `spd` (scalar ≥ 0) and `hdg` (heading rad, same convention as facing: forward = (sin, cos))
- `mode` ∈ {`run`, `stance`, `plant`, `hipturn`, `air`, `scripted`}
- `plantT`, `launchT`

Per tick, with stick `m = (mx, mz)`, |m| ≤ 1:

```
prof = speedProfile(p)                      // §5.2, includes gas/burst/pace multipliers
want = |m| < 0.12 ? 0 : |m| * (sprint && gasOK ? prof.sprint : prof.jog)   // analog walk/jog on pads
desiredHdg = atan2(mx, mz)

if mode == 'run':
  dh = wrap(desiredHdg - hdg)
  if want > 0 && |dh| > PLANT_ANGLE (110°) && spd > 0.55 * prof.jog -> mode='plant', plantT=GP.PLANT_T (0.22 s), exitHdg=desiredHdg
  else:
    yawMax = yawRate(spd)                                     // §5.2 table, rad/s
    hdg += clamp(dh, -yawMax*dt, yawMax*dt)   (only when want > 0)
    accel = spd < 1.0 ? prof.launch : prof.sustain
    if want < spd: accel = (|m| < 0.12) ? -GP.BRAKE : -GP.BRAKE*0.6   // coast-down vs partial stick
    spd = approach(spd, want, |accel|*dt)
    if |dh| > 60° and spd > 3: spd -= GP.TURN_BLEED * (|dh|-60°)/120° * dt   // carve loses speed
if mode == 'plant':
  spd = approach(spd, 0, GP.HARD_STOP*dt); plantT -= dt            // velocity never flips during the plant
  if plantT <= 0: hdg = exitHdg; spd = 0.25 * spdAtPlantStart; mode='run'; launchT = 0.30
                                                                    // push-off impulse, then launch accel for 0.30 s
vx = sin(hdg)*spd ; vz = cos(hdg)*spd ; x += vx*dt ; z += vz*dt
```
- `stance` mode replaces this with the strafe model in §11.1.
- `air` keeps horizontal velocity (no air control, as in `game.js:568`).
- `scripted` (moves, gathers, stagger) takes velocity from the action's root-motion curve (§7.4, §9.3).
- Facing:
  - With the ball: `facing = hdg` when `spd > 1.5`. Otherwise turn toward the rim at 360°/s (ESTIMATED).
  - Off-ball offense: facing = hdg.
  - Defense outside stance: v2 rule, but rate-limited to 540°/s (`game.js:634` intent kept).

### 5.2 Constants (all in `GP.LOCO`)
| Constant | Value | Tag |
|---|---|---|
| `jog` top | `lerp(3.9, 5.0, speed/99)` m/s | SOURCED range 3.89–5.10 m/s https://www.nba2klab.com/speed-and-agility-2k26 ; rating mapping ESTIMATED |
| `sprint` top | `lerp(4.8, 6.1, speed/99)` m/s | SOURCED 4.73–5.59 m/s (one build, same URL); top end set so a 99-speed court-width sprint takes about 2.8 s, SOURCED https://www.nba2klab.com/speed-and-agility ; mapping ESTIMATED |
| with-ball multiplier | `lerp(0.96, 0.99, hnd/99)` | SOURCED about 2% with-ball difference https://www.nba2klab.com/videos/lightning-launch ; mapping ESTIMATED |
| `launch` accel (spd < 1 m/s, and for 0.30 s after a plant) | 7.5 m/s² | ESTIMATED. Calibrated to SOURCED 0.58 s for 0.76 m (0.45 s of motion + about 0.1 s anticipation) |
| `sustain` accel | 5.5 m/s² | ESTIMATED. Gives 2.8–3.1 s court width at speed 99 and 3.0–3.3 s at 60 (SOURCED target 2.8–3.4 s) |
| `BRAKE` (stick released) | 9 m/s² | ESTIMATED [feel §1.3] |
| `HARD_STOP` (plant) | 16 m/s² | ESTIMATED [feel §1.3] |
| `PLANT_ANGLE`, `PLANT_T` | 110°, 0.22 s | ESTIMATED [feel §1.3] |
| `TURN_BLEED` | 4 m/s² | ESTIMATED |
| `yawRate(v)` | piecewise linear: 660°/s at ≤ 0.5 m/s, 330°/s at 4.5, 145°/s at ≥ 5.5 | ESTIMATED [feel §1.3]. Sprint turn radius = v/ω ≈ 2.2 m at 5.5 m/s, 2.4 m at 6.1 m/s |
| bigs (h ≥ 2.06 m) | top ×0.96, accel ×0.88, yaw ×0.85 | ESTIMATED [handling §3.2] |
| Pace (room `pace` 0–100, default 50) | `0.85 + 0.003·pace`, scales tops, accels and action durations together (windows in ms are **not** scaled) | ESTIMATED [ai §1.1, feel §1.11] |
| gas multipliers | from §6.1 table | ESTIMATED |
| burst = 0 | launch ×0.85 | ESTIMATED [handling §3.2] |

### 5.3 Stagger / bump / freeze locks
`mode='scripted'` with velocity decaying to the outcome's speed factor (§12) for its duration. The stick is ignored during the lock.

---------------------------------------------------------------------------------------------------

## 6. Gas Tank and Burst Charges

### 6.1 Gas Tank (two layers)
- `gas` (0..1) is the short-term energy bar. It refills toward `tank`.
- `tank` (0.55..1) is long-term fatigue. It lowers the ceiling over the game. 2K shows both short-term drain and in-game fatigue [handling §3.1]; the two-layer split is ESTIMATED.

| Activity (per s of live play unless noted) | gas Δ | Tag |
|---|---|---|
| stand / walk (< 1.5 m/s) | +0.06 | ESTIMATED |
| jog | −0.005 | ESTIMATED |
| sprint, no ball / with ball | −0.06 / −0.07 (about 15 s from full to empty, matching v2's sprint budget) | ESTIMATED |
| Lockstance / Quickslide | −0.01 / −0.03 (2.5× stance; [defense §2]) | ESTIMATED |
| Probe move / Breakaway (each) | −0.02 / −0.04 | ESTIMATED |
| any jump (Rise, jumper, finish) | −0.03 each | ESTIMATED |
| bump / stagger / Grind cycle | −0.03 / −0.05 / −0.02 | ESTIMATED |
| dead ball, FT, break | +0.12 | ESTIMATED |

Rules:
- All drains are multiplied by `(1.35 − 0.5·sta/99)` [handling §3.2].
- `tank` drains 0.010 per game-minute on court + 0.02 per 60 s of accumulated sprint time. It recovers +0.08 at a quarter break and +0.15 at halftime. Floor 0.55.
- `gas = min(gas, tank)`.

Effects (applied through `speedProfile` and the shot maths). Direction SOURCED: low stamina slows movement and release and hurts ball security, https://www.magicgameworld.com/nba-2k26-stamina-fatigue-guide-outlast-everyone-on-the-court/ . Values ESTIMATED [handling §3.2]:

| gas | top speed | accel | release shift | window ×  | ball security × |
|---|---|---|---|---|---|
| ≥ 0.60 | 1.00 | 1.00 | 0 ms | 1.00 | 1.00 |
| 0.40–0.60 | 0.97 | 0.95 | +10 ms | 0.92 | 0.95 |
| 0.20–0.40 | 0.93 | 0.88 | +25 ms | 0.80 | 0.88 |
| < 0.20 | 0.88 | 0.80 | +40 ms (SOURCED max shift +40 ms at zero stamina, 2K24 lab https://www.nba2klab.com/videos/2k24-timing-stability) | 0.65 | 0.80 |

- Sprint input is ignored while `gas < 0.05`.

### 6.2 Burst Charges
- 3 charges. They refill to 3 on every change of possession and on every shot-clock reset. There is no regeneration within a possession.
- SOURCED: 3 per possession, spent on explosive acts, chained escapes cost one, Quick Protect is free. https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more , https://www.nba2klab.com/videos/community-day-dribbling [handling §3.1].

Costs (ESTIMATED):
- Sprint launch: from `spd < 1.0`, with `|m| ≥ 0.8` and sprint held → 1.
- Chained Breakaways: the third Breakaway or lateral reversal within 1.6 s → 1.
- Off-ball Get-Open Burst → 1.
- Losing a Contact Resolver bump while driving → 1 (2K24 rule, SOURCED https://www.videogamer.com/guides/nba-2k24-gameplay [handling §3.1]).
- A Jam from a Wall Step → 1.

At 0 charges (ESTIMATED): launch accel ×0.85, shot window ×0.85, release +15 ms, Breakaway collision radius ×1.3. 2K24+ moved the empty-bar penalty to shooting (SOURCED, same URL).

---------------------------------------------------------------------------------------------------

## 7. Ball handling: Handle Stick

### 7.1 Ball states and hand
- `p.dribble` ∈ {`triple`, `live`, `dead`}:
  - `triple` = just caught, no dribble yet.
  - `live` = dribbling.
  - `dead` = picked up (after a pump fake or stop off the dribble, or after a post gather).
- Transitions:
  - `triple` → `live` on the first LS movement > 0.3 or the first dribble move.
  - `live` → `dead` on a pump fake, a pass fake, or a jump stop.
  - `dead` allows pivot (rotate facing ≤ 540°/s, no translation), shoot, pass, and pump fake. Nothing else.
  - This prevents travel and double dribble by construction (rule detail ESTIMATED).
- `p.hand` ∈ {`R`, `L`}: crossover, between-legs, behind-back and spin swap it (§7.3). Default `R`. On a catch, the hand is set to the side away from the nearest defender.
- Server ball position when held and live:
  - Ball-hand side offset 0.30 m, forward 0.22 m.
  - `y = 0.12 + 0.75·|cos(π·dribT/period)|·(h/2)`, with `period` from the bounce profile: 0.30 (`str` big) to 0.21 s (`hnd ≥ 90`) [handling §2].
  - This replaces `game.js:1388`. It drives steal hitboxes (§11.4).

### 7.2 Gesture recognizer (`HandleStick`, shared)
Per body. It is fed one sample per tick: world `(rx, rz)`, `sprint`, `digital` flag (keyboard), and an attack frame (`f` = unit vector to the rim, `left = (fz, −fx)` per CONTRACT §1 convention).

Hand-local coordinates:
- `fwd = rs·f`
- `side = rs·handVec`, where `handVec = (hand=='R' ? −left : left)`
- Positive `side` = toward the ball hand.

Sector names (8 × 45°, ±7° hysteresis): F, FB (forward-ballside), B, KB, K (back), KO, O (off hand), FO.

| Param | Value | Tag |
|---|---|---|
| DEAD / OUT / BACK magnitudes | 0.25 / 0.75 / 0.30 | ESTIMATED [handling §1.4] |
| FLICK max (OUT → < BACK) | 11 ticks (183 ms) | ESTIMATED |
| HOLD min | 13 ticks (217 ms) | ESTIMATED |
| K-hold Swing Shot threshold | 9 ticks (150 ms) | ESTIMATED |
| ROTATE half / full sweep | ≥ 80° within 18 ticks (300 ms) / ≥ 200° within 18 ticks | ESTIMATED |
| ROCK window | opposite lateral flick within 27 ticks (450 ms) of the last one | ESTIMATED |
| digital gap tolerance | magnitude may drop to 0 for ≤ 5 ticks (83 ms) without ending the gesture, if the next direction is within 90° | ESTIMATED |
| stick-speed rate | ticks from 0.3 to 0.9 magnitude: ≤ 2 → ×1.15, ≤ 7 → ×1.0, else ×0.85 (keyboard always ×1.0) | SOURCED that it exists https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more ; values ESTIMATED [handling §1.4] |

State machine:
```
IDLE --mag>=OUT--> OUT{t0, dir0=sector, sweep=0}
OUT: each tick with mag>=0.6: sweep += wrap(ang-lastAng)
     |sweep|>=200 -> emit ROTATE(full, sign) -> SPENT
     age>=HOLD and |sweep|<45 -> emit HOLD(dir0) -> HOLDING
     dir0==K and age>=9 and stickShot and hasBall and !sprint -> emit SWING_START(t0) -> HOLDING
     mag<BACK: if age<=FLICK: emit (|sweep|>=80 ? ROTATE(half,sign) : FLICK(dir0, rate)) ; -> IDLE
               else -> IDLE (no gesture)
HOLDING: mag<BACK -> emit HOLD_END(dir0) -> IDLE ; SWING: see §8.5
SPENT: mag<BACK -> IDLE
```
- The recognizer object holds only numbers. `snapshotState()` / `restoreState()` let the client rewind it on reconcile (§15.3).

### 7.3 Move table (`MOVES` in constants.js)
Gestures assume the ball is in the right hand; they mirror automatically through hand-local coordinates. Holding RT gives the **Breakaway** version. 2K's gesture mapping is SOURCED https://nba.2k.com/2k26/game-guide/gameplay/ and https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox [handling §1.2]. All timings and displacements are ESTIMATED [handling §1.4, feel §1.6].

| id | Name | Gesture | dur s | lateral disp m (+ = toward off hand) | forward | hand after | exposure window (u) : value | branchOpen u | shotOpen u | clip |
|---|---|---|---|---|---|---|---|---|---|---|
| `hesi` | Hesi | FLICK B | 0.40 | 0 | decel to 0.35·v0, then hold | same | 0.15–0.60 : 0.35 | 0.55 | 0.40 | `hesi` |
| `hesihold` | Hesi Hold | HOLD B | until HOLD_END, max 0.8 | 0 | stop | same | whole : 0.35 | on release | on release | `hesi` (held at apex) |
| `inout` | In-and-Out | FLICK F or FB | 0.40 | +0.25 → back to 0 | 0.8·v0 | same | 0.20–0.50 : 0.20 | 0.55 | 0.40 | `inout` |
| `cross` | Crossover | FLICK FO | 0.45 | +0.90 | 0.85·v0 | swap | 0.30–0.60 : 0.28 | 0.55 | 0.40 | `crossover` |
| `btl` | Between-the-Legs | FLICK O | 0.50 | +0.60 | −0.20 m | swap | 0.30–0.60 : 0.20 | 0.55 | 0.40 | `btl` |
| `btb` | Behind-the-Back | FLICK KO | 0.55 | +1.00 | 0.6·v0 | swap | 0.30–0.70 : 0.45 | 0.60 | 0.45 | `btb` |
| `stepback` | Rewind Step | FLICK K (no RT) | 0.60 (hop 0.35) | 0 | −1.10 m | same | 0.10–0.40 : 0.20 | 0.60 | 0.58 (landing) | `stepback` |
| `snatch` | Snatchback | RT + FLICK K while v0 > 3 m/s | 0.45 | 0 | −0.90 m | same | 0.20–0.45 : 0.20 | 0.55 | 0.45 | `stepback` |
| `halfspin` | Half Twirl | ROTATE half | 0.50 | ±0.50 arc (sign = rotation) | 0.3·v0 | same | 0.20–0.60 : 0.35 | 0.60 | 0.45 | `halfspin` |
| `spin` | Twirl | ROTATE full, or X key | 0.75 | ±1.10 arc | 0.6·v0 | swap | 0.25–0.65 : 0.45 | 0.65 | 0.50 | `spin` |
| `sizeup` | Feel-Out beat | ROCK (alternating lateral flick ≤ 450 ms, spd < 1.5) | 0.35 per beat (0.40 → 0.30 with hnd 65 → 92) | ±0.15 | 0 | swap per beat | whole : 0.35 | 0.50 | 0.40 | `sizeup_l` / `sizeup_r` |
| `tuck` | Hip Tuck | tap LT (< 200 ms) | 0.25 | 0 | ×0.75 speed for 0.4 s | same | whole : 0.04 | 0.6 | 0.6 | `protect` |
| `armbar` | Arm Bar | hold LT, defender behind (angle > 120°) within 1.2 m | while held | 0 | ×0.9 | ball to far hand | whole : 0.06 | — | release | `armbar` |
| `*_esc` | Breakaway versions of hesi/inout/cross/btl/btb/spin | RT + gesture | ×0.9 | ×1.3 | ×1.1 | as base | ×1.1 | as base | as base | same clips at rate ×1.1 |

Additional rules:
- **Exit boost.** Breakaways and the release of `hesihold` set `boostT = 0.4 s`, giving +10% top speed. Elite handlers (hnd ≥ 85) get +12% (ESTIMATED [feel §1.3]).
- **Rate.** `rate = stickSpeedRate × clamp(0.9 + 0.2·(hnd−50)/49, 0.9, 1.1)` [handling §1.6]. Duration = dur / rate / pace.
- **Phase 2.** `HOLD F` = Pet Move / Shake Chain (preset combo cross → btb → pull-up). Until then, `HOLD F` = `inout`.

### 7.4 Move FSM and root motion
```
p.state = 'move', p.mv = { id, t, dur, v0, hdg0, latSign(+1 toward off hand in world), seq, chainN, esc, checked }
velocity(u) = hdg0-forward * fwdProfile(u) + lateralWorld * (latDisp*π/(2*dur)) * sin(π u)
```
- `lateralWorld` = the off-hand direction at move start (−handVec).
- `fwdProfile` gives the "forward" column. `−x m` means displacement = x spread as `(x·π/(2·dur))·sin(πu)` backwards.
- On exit: `hdg = hdg0` rotated 25° toward the lateral direction (cross/btl/btb/spin). `spd = max(0.9·v0, 2.2)`, or `max(v0, 3.0)` for Breakaways (ESTIMATED).
- **Chaining.** In `[branchOpen·dur, dur]`, a new gesture starts the next move with a 70 ms blend (render side). Shots and passes are allowed from `shotOpen·dur`.
- **Input buffer.** A gesture or button that arrives up to 150 ms before the window opens fires when it opens. Older inputs are dropped (ESTIMATED [handling §1.4, feel §1.6]).
- **Misdirection.** With RT held, an opposite-direction FLICK within 0.22 s of a Breakaway start mirrors that move: same start time, `latSign` flips, counts toward the burst rule. SOURCED that the window exists (hoopsgamers 2K26 breakdown); timing ESTIMATED.
- **LS cancel.** LS flicked in the move's lateral direction after `branchOpen` ends the move 30% early (ESTIMATED [handling §1.4]).
- `moveCd` is removed. Spam is limited by commitment, branch windows and the burst rule.

### 7.5 Ball loss on collision
At every tick of a move, if the ball sphere (server ball position) overlaps a defender's body capsule:
- Condition: `dist < r_def + 0.12`, and the defender is "set" (in Lockstance, or `spd < 1.5`, or in a Wall Step).
- Loss chance: `P_loss = 0.6·(1 − sec)·ESCAPE_COLLISION_SCALE`, where `sec = (0.4 + 0.5·hnd/99)·gasSecurity`. That is about 21% at hnd 50, 13% at hnd 75, 7% at hnd 95.
- Checked once per move per defender. On loss the ball goes loose in the direction of the move.
- `ESCAPE_COLLISION_SCALE` = 1.0. It is a tunable because 2K itself reverted a change here. SOURCED https://nba.2k.com/2k26/patch-updates/ [handling §1.5].

### 7.6 Freeze & Drop (replaces `ankleCheck`)
Checked at u = 0.4 of cross / btl / btb / spin / halfspin / stepback / snatch / hesi-release, against the nearest defender in front within 1.9 m.

**Read condition** — the defender bit on the move. Any of:
- His velocity component along the fake direction (−lateral) > 0.8 m/s.
- He is in a Wall Step toward the wrong side.
- He is in a stance reversal plant.

Probabilities:
```
p_any = clamp(0.10 + 0.0035*(hnd-70) - 0.0012*(def-50) + chainBonus(0.04 if 2nd/3rd chained move and previous move read)
              + sizeupBonus(0.02 per Feel-Out beat in last 1.5 s, max 0.06) + diffBonus[lvl], 0.02, 0.45)
if !readCondition: p_any *= 0.25
p_drop = p_any * 0.12
```
- `diffBonus` (applied when a human is the handler vs a bot defender): +0.08 / +0.03 / 0 / −0.04 for Rookie / Pro / All-Star / Legend.
- **Freeze**: defender `state='freeze'` for 0.35–0.55 s (stick ignored), then 0.3 s at 70% speed.
- **Drop**: `state='stumble'` for 1.2–1.6 s. At most one Drop per defender per 20 s of game clock.
- All values ESTIMATED, calibrated to SOURCED 20–31% light / 1.5–4.5% heavy stuns per escape-escape-snatchback sequence, https://www.nba2klab.com/badges-2k26/ankle-assassin [handling §9]. Calibration test: §19 T7.

---------------------------------------------------------------------------------------------------

## 8. Shooting: Clean Release

### 8.1 Launchers
Pressing West (or a Swing Shot start) while holding the ball and not in a finish range (§9.1) starts a jumper. Its kind depends on context (SOURCED behaviour [shooting §5.1]; ideal release values ESTIMATED from the SOURCED 560–610 ms band https://www.nba2klab.com/videos/2k25-pure-green-window and 563 ms centre https://www.nba2klab.com/shooting-comparison):

| kind | Name | Trigger | idealMs (from press) | kind width × | takeoff ms |
|---|---|---|---|---|---|
| `set` | Pocket Jumper | spd < 1.0, live / triple / dead dribble | 560 | 1.00 | ideal − 250 |
| `pullup` | Pull-Up | spd ≥ 1.0 with live dribble | 600 | 0.92 | ideal − 250 |
| `fade` | Lean-Away | moving away from rim > 1.5 m/s, or LS held away (dot < −0.6) | 640 | 0.85 | ideal − 280 |
| `quick` | Quick Pocket Catch | LT held when the pass arrived, press within 400 ms of the catch, spd < 1.0 | 380 (SOURCED about 180 ms faster, same window https://www.nba2klab.com/videos/nba-2k26-how-to-shoot) | 1.00 | ideal − 200 |
| `stepjump` | Rewind jumper | press at or after the stepback's shotOpen | 560, measured from the later of press and landing | 0.92 | ideal − 250 |
| `hook` | Post Hook | in Seal (P2), or v2 hook rule meanwhile | 520 | 1.10 (close rating) | ideal − 200 |
| `heave` | Heave | beyond half court | 600 | 0.20 | ideal − 250 |

### 8.2 Timeline
- t = 0 is the press (with sub-frame `ms`, §3.4). Dip 0–150 ms, rise, set point at `ideal − 60`, release at `ideal`.
- Takeoff: `vy` is chosen so the apex lands at `ideal`, i.e. `vy = PLAYER_GRAVITY·(ideal − takeoff)/1000`.
- Auto-release when still held at `ideal + 300 ms`. It is graded, normally as Way Late. 2K26 caps hold time, SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs .
- Render: the `jumpshot` clip plays so that clip time 0.55 s (ball leaves) lands on `ideal`, i.e. `rate = 550/ideal`. Cross-area §17.4.

### 8.3 Window maths (server authoritative; shared functions)
```
releaseMs = (relSeq - pressSeq)*16.667 + (relMs - pressMs)          // sub-frame offsets from e[] (§3.4)
idealMs   = SHOTS[kind].ideal / pace
          + gasShift(gas)              // §6.1 table (0..+40)
          + clamp((d - 4.6)*4, -10, +20)  // distance shift, ESTIMATED from SOURCED 30-40 ms combined shift
          + catchShift                 // 0 clean, +25..+50 on a pass caught > 0.5 m off target (ESTIMATED)
          + (burst==0 ? 15 : 0)
          + jitter U(-2,+2)            // server only (ESTIMATED; reproduces 2K lab soft edge)
widthMs   = 40                         // SOURCED 39.2 ms FWHM 2K26
          * ratingMul(rating)          // 0.75 @60, 1.00 @80, 1.20 @99, linear, clamp 0.6..1.2 (ESTIMATED from SOURCED 2.4x shoulder growth 65->99)
          * distMul(d, three)          // <3 m 1.35, 3-5 m 1.15, mid 1.0, three 0.95, beyond 8.2 m: 0.95 - 0.25*(d-8.2) floor 0.3 (ESTIMATED)
          * SHOTS[kind].wMul
          * pressureMul(P)             // exp(-2.1 * P^0.82), §8.4
          * gasWindow(gas) * (burst==0 ? 0.85 : 1)
          * diffMulHuman[lvl]          // humans only: Rookie 1.5, Pro 1.25, All-Star 1.0, Legend 0.85 (ESTIMATED; SOURCED that windows scale by difficulty https://nba.2k.com/2k26/courtside-report/gameplay/)
          * (meterOff ? 1.10 : 1)      // ESTIMATED between SOURCED "slightly" (2K26) and +20% (2K24) https://escapistmagazine.com/?p=283503
widthMs   = max(widthMs, 6)
delta     = releaseMs - idealMs
pure      = |delta| <= widthMs/2
```
- `rating` = `three` for threes, `mid` for 3–6.75 m, `close` for < 3 m, `ft` for FTs.
- **Outcome.**
  - `pure` → make.
  - Not pure on Rookie (lvl 0): white chance `= jumperBase(p,d,three,kind) × (1 − 0.8P) × clamp(1 − (|delta| − w/2)/60, 0, 1)`. Pro (lvl 1) multiplies that by 0.6.
  - Not pure on All-Star or Legend → miss. SOURCED: green-or-miss, whites only on Pro and below, https://www.nba2klab.com/nba-2k26-mike-wang-faqs . The curve values are ESTIMATED; `jumperBase` stays from `game.js:742-753` only for this purpose and for bot shot valuation.
- **Grade** (Release Report, 7 steps, ESTIMATED):
  - Pure.
  - Slightly Early/Late: |delta| ≤ w/2 + 12.
  - Early/Late: ≤ w/2 + 40.
  - Way Early/Late: beyond that.
- **Miss flight.**
  - Early: aim 0.20–0.30 m short of the rim centre on the shooter's side (front rim / short).
  - Late: 0.20–0.30 m long (back rim).
  - Way: 0.40–0.65 m.
  - Pure: centre, offset ≤ 0.05 m. Swish if `|delta| ≤ 0.35·w/2` and P < 0.2.
  - Replaces `game.js:813-817`.
- **Bots** use the same maths. Release time = `idealMs + N(0, σ_lvl)`, with `σ_jumper = [50, 41, 34, 30]` ms and `σ_ft = [26, 21, 17, 15]` ms for Rookie → Legend. Calibration targets (§19 T5): an open 75-rated three makes about 28 / 34 / 40 / 45%. ESTIMATED. Community 3PT% in 2K26 is 35–46%, SOURCED https://www.nba2klab.com/shooting-comparison .
- **Heat Gauge, Comfort Spots, Traits** are not in v3. They are reserved as width multipliers `heatMul`, `zoneMul`, `traitMul` = 1.

### 8.4 Pressure Score
Computed for every defender d within 3.0 m. It is sampled at gather (press) and at release.
```
fDist   = clamp((2.6 - dist)/2.1, 0, 1) ^ 1.6            // 1.0 at <= 0.5 m, 0 at >= 2.6 m
fAngle  = lerp(0.2, 1.0, clamp((cosA + 0.2)/1.0, 0, 1))   // cosA = cos(angle between shooter->rim and shooter->d)
fHand   = down 0.30 | autoUp 0.80 | HandsHigh 1.00 | Rise airborne at release ±120 ms 1.15 | Rise landed >80 ms before release 0.30
fHeight = 1 + 0.025 * clamp((d.h - s.h)*100 / 2.54 + (d.y - s.y)*40, -8, 8)     // inches-ish, reduced weight (2K26 patch)
fRating = 0.88 + 0.24 * def/99
P_d     = 0.85 * fDist * fAngle * fHand * fHeight * fRating * (d.ctrl ? 1.05 : 1)
P(t)    = 1 - Π(1 - P_d)
w_r     = clamp(0.5 + 0.5*closingSpeed/3, 0.5, 0.9) ; P = (1-w_r)*P(gather) + w_r*P(release)
Ghost guard: if fHand==0.30 and closingSpeed<0.5 -> P_d capped at 0.08
pressureMul(P) = exp(-2.1 * P^0.82)
```
- **Sources.** The structure (gather/release weighting, hand state, early-jump loss, user bonus, ghost-contest fix, reduced height weight) is SOURCED: https://nba.2k.com/2k25/courtside-report/gameplay/ , https://www.nba2klab.com/nba-2k25-mike-wang-faqs , https://www.nba2klab.com/nba-2k26-mike-wang-faqs , https://nba.2k.com/2k26/patch-updates/ [defense §5].
- **Calibration.** `pressureMul` is fitted to the SOURCED Challenger lab table, https://www.nba2klab.com/badges-2k26/challenger : 58% open → about 45% at light (P 0.05–0.10) → about 27% at heavy (P 0.20–0.40). It assumes a skilled human with σ ≈ 23 ms. Check: P = 0.075 → ×0.78; P = 0.30 → ×0.46. All coefficients ESTIMATED.
- **autoUp** (2K raises hands automatically when a shooter rises nearby, [defense §5]): the defender is within 2.2 m, in the front cone (cosA > 0.3), and `|facing error| < 60°`. It applies after `react = lerp(300, 120, def/99)` ms from shot start. ESTIMATED.
- **Tiers** (our names, [defense §5]): Clean < 0.03, Brushed 0.03–0.10, Bothered 0.10–0.20, Crowded 0.20–0.40, Buried > 0.40.
- **Expected widths** (80-rated three, meter hidden, All-Star): open 41.8 ms; P 0.02 → 38.4; P 0.30 → 19.1; P 0.60 → 10.5; P 0.90 → 6.1.

### 8.5 Swing Shot (stick shooting)
- **Start.** SWING_START (RS held K ≥ 150 ms). The shot is back-dated to `t0`, the tick the stick crossed OUT (sub-frame not available, so 0 ms).
- **Release.** The tick the stick leaves the bottom zone (`fwd > −0.6`) is the push. The tick it reaches `fwd > 0.6` ends the stroke.
- **Timing.** `releaseMs` = push time. `strokeMs` = push → top.
- **Tempo.** Signature `sigMs = lerp(60, 160, 1 − speed/99)` (ESTIMATED [shooting §2.2]).
- **Tempo multiplier.** `tempoMul = 1.08` if `|strokeMs/sigMs − 1| ≤ 0.25`. Otherwise `lerp(1.0, 0.80, clamp((|ratio−1| − 0.25)/0.35, 0, 1))`. SOURCED that matching tempo slightly widens and a mismatch narrows, https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; values ESTIMATED.
- **Grace.** Good push timing (|delta| ≤ w/2) widens the tempo tolerance to ±0.35 (2K26 coupling, SOURCED same).
- **Render.** The release segment plays at `clamp(sigMs/strokeMs, 0.7, 1.4)` (2K26 tempo drives the body, SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/).

### 8.6 Pump fake, shot cancel
- **Pump fake.** Shoot is released < 140 ms after the press, and before the takeoff tick → `state='fake'`.
  - Timings: 0.45 s, cancellable from 0.20 s.
  - It sets `dribble='dead'`, except from `triple`, which stays `triple` so a drive is still allowed. No FGA.
  - A second press during or after the fake starts the jumper with `ideal −= 60` (no dip).
  - An RS flick toward the rim during the fake = Through Step (hop 0.9 m toward the rim, keeps the dribble dead → finish only).
  - SOURCED that a tap is a pump fake and step-through exists [shooting §5.1–5.2]; timings ESTIMATED.
- **Shot cancel.** A jumper started from a `live` dribble can be cancelled by an RS FLICK before `0.7 × (ideal − 60)` ms. The move starts immediately and `dribble` stays live.
  - LT tap cancels into Hip Tuck.
  - SOURCED: advanced shots can be broken out of at any time in 2K25, https://nba.2k.com/2k25/courtside-report/gameplay/ ; window ESTIMATED.

### 8.7 Free throws: Line Routine
- Press West to start. `ideal = 600 ms`.
- `width = 34 × ftMul(ft) × diffMulHuman × meterOff`, where `ftMul` = 0.55 at 50, 0.80 at 65, 1.00 at 75, 1.35 at 95 (piecewise linear). No Pressure, no gas shift.
- Clutch: Q4/OT, last 2:00, margin ≤ 5 → ×0.9.
- Green or miss on All-Star and Legend; whites as in §8.3 on Rookie/Pro.
- SOURCED behaviour: green-or-miss FTs on All-Star+, https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; 65 FT about 50%, 85+ near automatic, https://hoopsgamers.com/nba-2k26-best-free-throw-animations-how-to-shoot-fts . Values ESTIMATED [shooting §6].
- Remove the 9-second auto-perfect (`game.js:485`). Replace it with: after 10 s idle, auto-release at `ideal + 200 ms` (Late).

### 8.8 Release Report and Release Bar (data only; drawing is HUD's job)
- On press, the server emits `shotstart` to everyone: `{id, kind, ideal, w, seq}`. `w` is the width at gather.
- While a human-controlled shooter is in a timed action, the snapshot carries `sw: [id, ideal, w, P]` at 20 Hz, so the Pocket shrinks live.
- The client computes `ideal` locally from the shared function, without jitter, so the bar starts on the press frame.
- On release, the server emits `release`: `{id, kind, grade, d, w, p, tier, pure, three, ft, label, perfect}`.
  - `label` and `perfect` are kept for v2 HUD and commentary compatibility.
  - The HUD shows the timing grade at once and the tier 400 ms later. SOURCED 2K25 simple-then-full feedback, https://www.nba2klab.com/nba-2k25-mike-wang-faqs .

---------------------------------------------------------------------------------------------------

## 9. Finishing: drives, layups, dunks

### 9.1 Gather trigger
Driving means: live dribble, `spd ≥ 2.0`, and heading within 50° of the rim direction.
- `gatherRange(kind) = takeoff(kind) + spd × 0.45 s`.
- Pressing West while driving inside `gatherRange(glide) + 0.3` starts a **finish**. Farther out, it is a pull-up jumper (2K behaviour, ESTIMATED distances).
- An RS hold in a finish direction (§9.2) inside `gatherRange + 1.0` also starts a finish. The gather begins when the range is reached; the input is buffered for up to 600 ms (ESTIMATED).
- **Standing finishes.** `spd < 2.0` and `d ≤ 1.6 m`: West → standing layup / Plant Slam (if eligible).

### 9.2 Finish selection
SOURCED mapping: https://nba.2k.com/2k26/game-guide/gameplay/ [shooting §5.2, §5.4]. Directions are relative to the rim: Up = toward the rim, Side-baseline = toward the nearest baseline side.

| Input while driving | Finish | takeoff m | gather s | idealMs | timed |
|---|---|---|---|---|---|
| West (button), contextual | Glide; or Zag Step if a set defender is in the lane within 1.5 m and hnd ≥ 60; or Hammer if RT held and dunk-eligible | 1.7 / 1.2 dunk | 0.45 | 630 | yes (Hammer: no) |
| RS Up (hold) | Glide (normal layup) | 1.7 | 0.45 | 630 | yes |
| RS Side toward baseline | Backside (reverse) | 1.4 | 0.45 | 670 | yes |
| RS Down, 2.5 ≤ d ≤ 4.6 at takeoff | Teardrop (floater; release at 85% of apex) | 3.2 | 0.35 | 550 | yes |
| RS down-diagonal toward off hand | Zag Step (euro; lateral 0.8–1.0 m) | 1.6 | 0.60 | 780 | yes |
| RT + RS down-diagonal | Bunny Hop (hop step 0.9–1.2 m) | 1.5 | 0.45 | 630 | yes |
| RS toward ball-hand side, defender on ball-hand side | Tuck (cradle; +10% Pressure reduction) | 1.6 | 0.45 | 650 | yes |
| ROTATE | Twirl Finish (spin gather → layup) | 1.6 | 0.55 | 720 | yes |
| RT + RS Up / RT + West | Hammer (two-hand dunk) | 1.2 | 0.45 | — | no (2K26 non-skill dunks untimed) |
| RT + RS ball side / off side | Strong-Side / Weak-Side slam | 1.2 | 0.45 | — | no |
| RT + RS Down (then flick Up to release) | Rim Gauge Slam | 1.3 | 0.50 | 700 | yes (window 120 → 30 ms) |
| LT held after the gather starts (Zag only) | Drag Zag (slow euro: 2nd step ×1.4 duration) | — | ×1.4 | +100 | yes |

- Takeoff and gather lengths ESTIMATED from [feel §1.7]. SOURCED that LT slows the euro gather in 2K26 (courtside report).
- **Dunk eligibility** (ESTIMATED; gates follow the shape of the SOURCED contact-package table https://www.magicgameworld.com/nba-2k26-dunk-layup-requirements-the-complete-guide-contact-dunks/):
  - Driving dunk: `dunk ≥ 60` and `vert ≥ 0.45`. Standing (Plant Slam): `d ≤ 1.2`, and `h ≥ 2.03` or `dunk ≥ 80`.
  - Lane check: a "set" defender (Lockstance, Rise, Plant, or `spd < 1.0`) within 1.0 m of the takeoff → rim segment needs a contact package:
    - **Strong**: `dunk ≥ 85` and `vert ≥ 0.75`. Dunk through; defender staggers.
    - **Elite**: `dunk ≥ 95`. Plus a Poster flag.
    - Otherwise downgrade to the matching layup (Hammer → Glide, side slams → Backside/Glide) and emit `drive{kind}` with the downgraded kind.

### 9.3 Gather motion
- The gather path is a quadratic curve from the current position, keeping current velocity (no snap), to the takeoff point, then the air arc. That replaces `drivePos` easing (`game.js:890-893`).
- Step lengths come from speed (1.0–1.4 m). The path is warped ±20% to hit the takeoff point.
- If the takeoff point would need more than 20% warp, the gather extends by one extra dribble (0.25 s) instead (ESTIMATED [feel §1.7]).

### 9.4 Finish Window
- The press time (button) or the RS hold start is t = 0.
- Release = West released, or RS released (returns < BACK).
- `widthMs = 90 × ratingMul(close or dunk) × pressureMul(P_rim(t)) × diffMulHuman × meterOff`, recomputed **every tick**. The value used is the one at the release tick.
- `P_rim` uses the §8.4 formula with these changes:
  - `fDist = clamp((1.8 − dist)/1.2, 0, 1)^1.4`.
  - Front cone is measured along the drive line.
  - `fHand` Rise-timed = 1.25.
  - `fRating = 0.85 + 0.30·blk/99`.
  - Air Bump: a set defender who pressed Rise or Wall Up within 1.2 m of takeoff → width ×0.65 (2K26 interior revamp, SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/).
- **Outcome.**
  - Pure → make, unless blocked (§11.6).
  - Not pure → `make chance = (0.55 + 0.35·close/99) × (1 − 0.8·P_rim) × clamp(1 − (|delta| − w/2)/150, 0.2, 1) × [1, 1, 0.9, 0.75][lvl]`.
  - Finishes in traffic keep some rating-driven outcome off the window. ESTIMATED; 2K26's exact non-green layup rule is unconfirmed, so this is a deliberate design choice.
- Live window shrink is SOURCED: https://www.nba2klab.com/nba-2k26-mike-wang-faqs .
- Rim Gauge Slam: width = `lerp(120, 30, clamp(P_rim/0.6, 0, 1))` ms (ESTIMATED from SOURCED "much bigger windows when open"). Miss → rim-out.
- Hammer / side slams: make = `0.98 × (1 − 0.5·P_rim)` when not blocked. Contact dunks: 0.90.

### 9.5 Sky Feed (alley-oop), Glass Toss, Second Chance
- **Sky Feed.**
  - Trigger: North double-tap ≤ 250 ms.
  - Target: best cutter by `score = (1 − dRim/6) + 0.5·toward + 0.3·vert − laneBlockers`.
  - Eligibility: `dRim ∈ [1, 6]`, and either moving to the rim > 3 m/s or `dRim < 3.5`; `dunk ≥ 50`. That is v2 `alleyEligible` (`game.js:1251-1259`) with the speed raised to 3 m/s.
  - Ball flight: existing `throwAlleyOop` maths.
- **Catch Prompt.**
  - When the ball is 400 ms from the catch point, the receiver's seat gets `ev catchprompt{id, btn, at}`.
  - `btn` by difficulty: Rookie none (auto); Pro and All-Star West; Legend random among West/South/East/North.
  - The right button within ±90 ms of the catch tick → finish (slam if eligible). Wrong button or none → bobble → loose ball. Rookie: auto.
  - Bots: hit with probability `[1, 0.92, 0.88, 0.85][lvl]` (ESTIMATED).
  - SOURCED: 2K26 randomises the face button on higher difficulty, https://nba.2k.com/2k26/courtside-report/gameplay/ , and patch 2.0 limited that to the top difficulty, https://nba.2k.com/2k26/patch-updates/ . Window ESTIMATED [handling §8.2].
- **Glass Toss** (self-oop). West + North within 60 ms while driving inside 6 m → the ball is tossed off the board, then a self Catch Prompt. SOURCED input change to shoot+lob in 2K26, https://www.nba2klab.com/nba-2k26-mike-wang-faqs .
- **Second Chance** (putback).
  - An offensive player is airborne after Rise, the ball is within 0.6 m of his hand at reach height, and he presses West while airborne.
  - `dunk ≥ 75` → putback slam (window 100 ms at the apex, ESTIMATED). Otherwise a tip with `make = 0.45·close/99 × (1 − 0.8P)`.
  - Without the West press it is a normal rebound.

---------------------------------------------------------------------------------------------------

## 10. Passing: Dish System

### 10.1 Pass types
Flight values ESTIMATED [handling §8.2]. `acc = pas/99`.

| Input | Pass | Speed m/s | Shape | Lane risk × |
|---|---|---|---|---|
| South | Chest (directional) | `12·lerp(0.92, 1.08, acc)` | flat ballistic to the catch point at 1.2 m height | 1.0 |
| South held ≥ 250 ms | Skip (farthest valid receiver in the LS cone) | chest ×1.1 | flat, higher arc for > 12 m | 1.3 |
| East | Bounce | 10 | floor contact at 62% of the distance, COR 0.75 | 0.8 vs standing hands, ×0.7 vs Lane Jump |
| East double-tap | Wraparound | ×0.85 | flat, starts from the hip | 0.6 |
| North | Lob | 8 | apex 1.8–2.6 m above release | tall defenders only (reach > ball height) |
| North double-tap | Sky Feed | §9.5 | | |
| RB/E + face, or 1–4 | Tag Pass | as the base type held with it (default chest; with North = lob) | lead factor 1.0 when LS is held | |
| South again before the catch | Relay (one-touch) | chest | leaves on the catch tick, 0 ms dwell | 1.1 |
| South held through the catch, released later | Return Route (give-and-go) | chest | back to the passer's current lead point | 1.0 |
| North + East together | Pass fake | — | 0.35 s; defenders with `lat` lane-read delay (AI) may bite | — |

Pass type set SOURCED https://hoopsgamers.com/nba-2k26-ultimate-passing-guide [handling §8.1].

### 10.2 Targeting, lead, accuracy
- **Receiver score** = `0.65·cos(θ)³ + 0.05·(1 − d/25) + 0.30·open − laneRisk`.
  - Skip any teammate whose θ is more than 70° off the LS direction. With LS neutral, use facing.
  - `open` = 1 − (nearest-defender pressure on the receiver).
  - `laneRisk` = max over defenders of `(1 − distToSegment/1.2)` × hands-up factor.
  - Weights SOURCED from a 2K25 sim set (Direction 65 / Distance 5 / Openness 30), https://www.operationsports.com/nba-2k25-sliders-from-eccentric/ [ai §12]. Mapping ESTIMATED.
- **Lead.** `catchPoint = receiver + receiverVel × T × lead`, with lead = 0.85 (1.0 for Tag + LS). T is solved iteratively: 2 iterations of T = dist/speed.
- **Accuracy.** Aim error angle σ = `lerp(4°, 0.8°, acc) × (1 + 1.5·P_passer)`. `P_passer` is the Pressure on the passer from §8.4 with hand factor ×1. ESTIMATED.
- **Flight is ballistic.** Remove the homing at `game.js:1340-1345`.
- **Catch.**
  - The receiver's AI steering moves toward `catchPoint`. A user receiver gets an auto-step of ≤ 0.5 m in the last 0.3 s.
  - Catch if the ball centre is within 0.6 m of the chest point (y 1.0–1.7 m), or within 0.9 m with a reach (catch → `catchShift` +25..+50 ms on the next jumper).
  - Otherwise the ball goes loose.
  - Catch dwell `state='catch'` for 0.30 s (ESTIMATED 250–350 ms [handling §8.2]). Exceptions: Relay, and Quick Pocket Catch (LT held), which may shoot immediately.
- **Pass-follow control** stays (v2 behaviour, `game.js:1280`). It matches 2K Play Now, where control follows the ball on offense [ai §12].

### 10.3 Interceptions
- **Passive deflection.** For each defender not pressing anything: when the ball passes within 0.45 m of either hand point (§11.4 geometry, at 0.9–2.3 m height), `P = 0.08 + 0.12·stl/99`. The result is always a deflection (loose ball), never a clean catch. Replaces `game.js:1315-1319`.
- **Lane Jump.**
  - Trigger: a defender presses West while a pass is in flight and he is within a 1.2 m corridor of the remaining flight segment, ahead of the ball.
  - He lunges up to 1.2 m in 0.25 s toward the closest point.
  - `P = 0.25 + 0.5·stl/99 − 0.15·bounce + 0.1·(lob && reach > ballY)`, with `P_catch = 0.6` of successes and deflection for the rest.
  - Calibrate so a 98-steal defender lands about 70% of in-lane attempts. SOURCED 68–73% at top tiers, https://www.nba2klab.com/badges-2k26/interceptor [defense §6]. Values ESTIMATED.
- **Bots.** They Lane Jump after a lane-read delay (Coach Brain, AI area).

---------------------------------------------------------------------------------------------------

## 11. Defense

### 11.1 Lockstance (LT hold) and Quickslide (LT+RT)
- **Entry.** LT held, no ball, target within 4.5 m. Target = the ball handler if within 4.5 m, else the assigned man.
- **Facing.** Locked to the target, at ≤ 720°/s.
- **Movement.** Vector acceleration (not heading-based):
  - Desired velocity = `m × slideTop`, split into lateral (perpendicular to facing) and depth.
  - `slideTop`: lateral `jog × 0.80 × lerp(0.85, 1.10, lat/99)` (about 3.3–3.9 m/s); backpedal ×0.68 of that; forward ×0.85.
  - Quickslide ×1.20, with gas drain 2.5×.
  - Slide accel 16 m/s².
  - Values ESTIMATED [feel §1.3: 3.4–4.0 m/s lateral, 2.6–3.2 backpedal; defense §2].
- **Reversal plant.** When the desired lateral sign flips while `|v_lat| > 1.0`, accel is 0 for `plantT = lerp(0.24, 0.10, lat/99)` s and velocity decays at 20 m/s². This is the crossover-exploitable window [defense §2].
- **Break stance with RT alone** → `hipturn`: 0.15 s with no lateral control, then run mode (ESTIMATED [defense §2]).
- **Stance Assist** (`stanceAssist`/100). With no stick input, drift toward the cushion point on the handler-to-rim line at up to `3 m/s × assist`. Cushion = 1.1 m (ESTIMATED [defense §2]; 2K exposes a similar assist, SOURCED https://www.nba2klab.com/nba2k-best-settings).
- 2K behaviour SOURCED: hold LT for stance, LT+RT fast shuffle, RT alone turns the hips, https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox , https://www.magicgameworld.com/nba-2k26-defense-guide-steals-blocks-post-defense-matchups/ .

### 11.2 Wall Step / Lunge Wall (LT + RS flick L/R, relative to facing)
| | Wall Step | Lunge Wall (+RT) | Tag |
|---|---|---|---|
| step | 0.9 m in 0.22 s | 1.5 m in 0.34 s | ESTIMATED |
| recovery | 0.35 s | 0.65 s | ESTIMATED |
| gas | 0 (SOURCED free in 2K25, https://www.nba2klab.com/nba-2k25-mike-wang-faqs) | −0.02 | |

**Resolution** at the step's end. Project the handler's path 0.3 s ahead. If the defender's capsule overlaps it, use the read timing: the time between the handler's commit (heading change > 30° or a move start) and the Wall Step start.
- **Jam** (0–200 ms): handler speed ×0.30. `fumble = clamp(0.08 + (stl − hnd)·0.004, 0.02, 0.30)`. Handler −1 burst.
- **Body-up** (200–350 ms): Contact Resolver (§12.1) with setFeet +15.
- **Miss** (> 350 ms, or no overlap): defender out of position for the recovery time.
- **Wrong direction vs a cross/btl/btb**: the §7.6 read condition holds automatically.

2K25 cutoff behaviour is SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ [defense §3]. Windows ESTIMATED.

### 11.3 Hands High (RS held ≥ 220 ms, any direction, no ball)
- `hands = HandsHigh` (fHand 1.0). Movement ×0.85. Lateral reach for passive deflection +0.15 m.
- In Lockstance the RS hold is still Hands High. Flicks are Wall Steps.

### 11.4 Swipe (West), Hand Swipe (RS flick L/R without LT), Rip
- **Hand points.** `chest + facing·0.55 ± leftVec·0.35`, at y 0.9 m (low swipe), radius 0.22 m.
  - Button Swipe uses the hand nearer the ball.
  - Hand Swipe uses the flicked side (relative to the defender's facing).
- **Active window.** 80–200 ms after the press (ESTIMATED [defense §6]). Recovery 380 ms. Missed swipe +150 ms.
- **Hit test.** The ball sphere (r 0.12) overlaps the hand sphere during the active window. The ball's position comes from the dribble model (§7.1), so the ball hand and dribble phase matter.
- On a hit:
```
exposure = tucked 0.04 | normal live dribble 0.10 | triple/dead (two hands) 0.06 | move exposure window value (§7.3)
handSide = 1.3 if swiping hand is the one nearer the ball else 0.6
rating   = 0.6 + 0.8*stl/99 - 0.4*(hnd-50)/99
protect  = handler started Hip Tuck within the previous 250 ms -> 0 (and swiper gets +0.3 s recovery)
P_clean  = exposure * handSide * rating * protect * gasSecurity^-1 * [0.8,0.9,1.0,1.1][lvl if bot]
P_foul   = (0.03 + 0.25*(1-timing) + 0.12*acrossBody + mash) * whistle.reach
           timing = 1 if hit during exposure window else 0.3 ; acrossBody = swiping hand crosses handler's torso line
           mash = +0.10 if this is the 3rd swipe in 1.5 s
outcome: r<P_clean -> success (poke: loose ball, share 0.55 if stl<75 else 0.35; else clean possession)
         else r<P_clean+P_foul -> reach foul ; else nothing
```
- A miss (no overlap) can still foul if the hand passes within 0.15 m of the handler's body: `P = 0.05·whistle.reach`.
- **Poke stun.** Handler speed ×0.4 and no dribble move for 250 ms.
- **Possession-change guard.** No bump/poke steals for 1.0 s after a change of possession (SOURCED 2K25 3.0 direction [defense §6]).
- **Rip.** A swipe on a gathering finisher before takeoff: exposure 0.30, P_foul ×2.
- 2K26 behaviour SOURCED: canned plucks almost entirely off, hand-side and position reads, poke stun, https://www.nba2klab.com/nba-2k26-mike-wang-faqs [defense §6]. Coefficients ESTIMATED.

### 11.5 Rise / Hammer Rise / Wall Up (North)
- **Jump.** `vy = 2.9 + 0.8·vert` (apex 0.53–0.86 m, time to apex 0.36–0.46 s at `PLAYER_GRAVITY` 8). `jumpCd` 0.55 s. ESTIMATED.
- **Context.**
  - A shot or finish in progress within 2.6 m, or a ball in shot flight with `flightT < 0.5` → block/contest jump (`hands` = Rise).
  - Ball off the rim → rebound jump with a Board Read grade (§11.8).
  - Otherwise a plain contest hop.
- **Wall Up.** LS points away from the shooter (`dot < −0.5`) or is neutral, within 1.5 m. Horizontal velocity is zeroed. The shooting-foul roll is ×0.15. Pressure ×1.15 at the rim. SOURCED that vertical contests avoid fouls [defense §7].
- **Hammer Rise** (RT + North). Horizontal lunge 1.2 m toward the ball. Block chance ×1.2, foul chance ×1.6. Swat speed ×2 (often out of bounds).

### 11.6 Blocks (jumpers and finishes)
- **Check.** While the ball is within 0.5 m of either hand point at the defender's current reach height. Reach = `h·1.33 + y`. Once per defender per shot.
- **Timing factor.** 1.0 if the defender's apex is within ±90 ms of the ball passing his max reach height (jumpers) or of the finisher's release (finishes); 0.45 within ±180 ms; else 0 (Pressure only).
- **Chance.** `P = (0.10 + 0.55·blk/99 + 0.04·reachAdvInches) × timing × type`, clamp 0..0.75. Type: layup 1.0, dunk 0.55, floater 0.8, jumper 0.35, hook 0.6. Chase-down (from behind within 1.5 m, closing > 1 m/s) ×1.2.
- **Outcome.** The ball goes loose along the LS direction at swat time (default: away from the rim), 3–6 m/s; Hammer ×2. Pin variant: `vy ≤ 0` and ball below rim height near the board → ball pinned, then dropped.
- **Block foul.** `(0.04 + 0.30·clamp(vTowardShooter/3, 0, 1) + 0.10·bodyOverlap) × whistle.shooting`, ×0.15 for Wall Up.
- All ESTIMATED [defense §7]. Replaces `game.js:999-1024` and `game.js:1457-1474`.

### 11.7 Plant (East hold), Sell (East double-tap), Swap, Tag Swap, Pinch, Hack
- **Plant.** Feet locked (stick ignored except facing); `setFeetT` counts up. Used by the charge rule (§12.2).
- **Sell.** 0.4 s flop animation. If there is no contact within 0.3 s → `ev warn{id,'flop'}`; the second warning → technical: 1 FT (ESTIMATED).
- **Swap.** South on defense = v2 `switchDefense` (`game.js:179-192`): the defender closest to the ball. Q is no longer used. **Tag Swap**: 1–4 / RB + face → that teammate by slot order.
- **Pinch.** LB on defense → `this.tai[side].pinchReq = {t: now}` for bots (AI area executes it).
- **Hack.** Instant foul on the nearest opponent within 1.5 m, or on the ball handler if within 2 m. `kind: 'intentional'`; FTs per bonus rules.

### 11.8 Rebounding: Board Read, Hold Ground, Slip
- **Prediction.** On the first rim/board contact of a shot (`game.js:1437-1443`), the server clones the ball and simulates up to 1.5 s with the same physics. It records `tb`, the time of the last rim contact before the ball drops below 2.9 m. Cost: about 360 substeps, once per miss.
- **Timing.** Ideal jump press = `tb − 120 ms`. Perfect window `lerp(70, 180, reb/99)` ms; good window = 2.2× that.
  - The seat gets `ev board{id, q:'perfect'|'good'|'miss'}` for the under-foot cue.
  - SOURCED: ideal jump just before the final bounce, ratings widen the timing, https://nba.2k.com/2k26/courtside-report/gameplay/ . Values ESTIMATED [defense §11].
- **Resolution.** When the ball first becomes reachable, i.e. below the max reach of any player within 0.9 m claim radius:
```
score_i = 40*q_i(1/0.6/0.15/0 for perfect/good/miss/no jump) + 0.35*reb + 0.20*vert*99
        + 6*(reach_i - maxReach)/0.1 + 15*inside_i + 10*holdGround_i - 12*overBack_i + N(0,6)
winner = argmax ; runner-up within 5 -> tip (ball deflected 1.5-3 m/s random), loose
```
  - [defense §11] structure; values ESTIMATED. Replaces the proximity + random pickup for `reboundable` balls (`game.js:1498-1530`). Non-rebound loose balls keep the v2 pickup.
- **Hold Ground** (LT held after a shot release, an opponent within 1.2 m).
  - The body steers to put itself between that opponent and the predicted landing spot.
  - Pushes back at 0.6 m/s via the Contact Resolver with no onBall term.
  - `holdAssist` adds pull. Gas −0.01/s.
  - Bots use the AI area's box-out compliance.
- **Slip** (LS lateral flick while being held off). Success `0.30 + 0.005·(reb − str_def)` → slides past 0.5 m in 0.35 s. On failure, 0.3 s stuck.
- **Over the back.** A rebounder's torso contacts a holding player's back from behind at the claim → `P = 0.25·whistle.overback`.

---------------------------------------------------------------------------------------------------

## 12. Contact and fouls

### 12.1 Bodywork + Contact Resolver (replaces `collidePlayers` / `contactFoul`, `game.js:646-675`)
- **Capsules.** `r = 0.30 + 0.08·clamp((h − 1.85)/0.35, 0, 1)` m (ESTIMATED [defense §4]).
- **Mass.** `kg × (0.8 + 0.4·str/99)`.
- **No immovable bodies.** Movers in `move` or `drive` get mass ×1.5, not infinite. `scripted` actions get their velocity clipped on contact.
- For each overlapping pair, with closing speed `vc` along the normal:
  - `vc < 0.6`, or both on the same team → mass-weighted positional separation (soft), as v2 but with the new masses. No reaction.
  - Opponents, `vc ≥ 0.6`, with one the ball handler (or a finisher in gather) → **Contact Resolver** once per episode (0.5 s cooldown):
```
score = 0.9*(str_d - str_o) + 0.6*(def_d - hnd_o) + 25*setFeet - 30*hipBeaten + 0.25*(kg_d - kg_o)
      - 1.5*vHandler + diffBias[lvl] + N(0,8)
setFeet: defender in Plant, finished a Wall Step >= 0.12 s ago, or speed < 0.5 for >= 0.25 s
hipBeaten: contact point behind the defender's shoulder line (handler's centre behind defender lateral axis)
diffBias (bot defender vs human handler): -20 / -8 / 0 / +10 (Rookie..Legend); 0 for human defenders
```
  - Off-ball opponents with `vc ≥ 0.6` (cuts, screens, rebounding) → the same resolver with the `def − hnd` term at 0. A loss delays the loser's path 0.4–0.7 s (Route Bump). Screens: screener mass ×2.
- **Outcomes** (ESTIMATED [defense §4, feel §1.8]):

| score | Outcome | Handler | Defender | Extra |
|---|---|---|---|---|
| ≥ +25 | Stonewall | `stagger` 0.35 s, speed ×0.15, pushed back 0.3 m, −1 burst, −0.05 gas | holds | if handler in a move → ball-loss check ×1.5; charge check (§12.2) |
| −10 … +25 | Bump | speed ×0.45 for 0.35 s, redirected 0.2–0.6 m off line, −1 burst if score > 0 | pushed 0.2 m | blocking-foul check if the defender was moving into the path |
| < −10 | Blow-by | unaffected | `stagger` 0.4 s | — |

- Strength deciding stonewalls is SOURCED, https://www.nba2klab.com/nba-2k26-mike-wang-faqs . 2K26 system-driven collisions are SOURCED, https://nba.2k.com/2k26/courtside-report/gameplay/ . Lower difficulties giving more body-up wins to the user is SOURCED, https://nba.2k.com/2k25/courtside-report/gameplay/ .
- **No teleport alignment** ("no snatching" rule [feel §1.8]).
- **Hip Lock.** Handler in Hip Tuck with a defender beside him (|hip lead| < 0.3 m): the defender's speed is capped at the handler's for 0.4 s, and the next finish gets −10% Pressure (2K26 Quick Protect pin, SOURCED courtside report [handling §1.6]).

### 12.2 Whistle Model
- Each foul type has a dial (0–100, default per difficulty) → multiplier `dial/50`.
- Per-difficulty defaults copy the SOURCED 2K23 slider table, https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more [defense §12]. The table maps onto our 4 levels (R / P / AS / Legend = R / P / AS / HoF):

| Foul | dial R / P / AS / L | Probability at dial 50 (ESTIMATED) |
|---|---|---|
| Reaching | 30 / 40 / 60 / 70 | §11.4 |
| Shooting (jumper) | 30 / 50 / 90 / 90 | at release, for each defender within 1.2 m: `0.02 + 0.20·clamp(vToward/3,0,1) + 0.12·overlap + 0.30·landingSpace`. landingSpace = defender within 0.5 m of the shooter's landing point when he lands |
| Shooting (finish / block) | same dial | §11.6 |
| Blocking | 20 / 30 / 40 / 50 | Bump/Stonewall where the defender's velocity into the path > 1.0: `0.10 + 0.25·clamp((v−1)/2, 0, 1)` |
| Charging | 20 / 30 / 40 / 50 | Stonewall/Bump where setFeet ≥ 0.25 s, the defender is outside the restricted arc (1.22 m), and his torso is square (|facing error| < 35°): `0.55 + 0.25·def/99 − 0.20·(handler airborne when the defender arrived)`. On a call: offensive foul, turnover, PF to the offender, not a team foul |
| Over the back | 30 / 40 / 50 / 50 | §11.8 |
| Loose ball | 30 / 40 / 50 / 60 | 0.08 per opponent collision with `vc > 1.5` while the ball is loose |
| Illegal screen | 50 | 0.12 if the screener's speed > 0.4 m/s at contact |

- **Free-throw counts.** Shooting: 2 or 3, and-one 1. Otherwise bonus after 5 team fouls (keep `BONUS_FOULS`).
- Remove the pre-rolled drive foul (`game.js:855,860-875`) and the random closeout foul (`game.js:784-792`). Fouls only happen from the contact events above.
- **Calibration target** (CPU vs CPU, Pro, 5-min quarters): 7–12 fouls per team per game (ESTIMATED).

### 12.3 Goaltending and basket interference
- **Goaltend.** Ball in `shot` state, `vy < 0`, centre above `RIM.Y`, within 1.6 m horizontally of the rim, touched by a defender's hand sphere (or any defender touch inside the cylinder r 0.23 above the rim). The basket counts (shot value), `ev violation{kind:'goaltend', id}`, then a dead ball as a made basket.
- **Offensive interference.** Same geometry with an offensive touch → no basket, turnover.
- Rule-derived, ESTIMATED [defense §7].

---------------------------------------------------------------------------------------------------

## 13. Rules and violations (game.js `rules()`)
All are on by default. Room setting `rules: {eight, backcourt, three, goaltend}` (booleans).

| Rule | Spec | Tag |
|---|---|---|
| 8-second | The team gaining possession in its backcourt (ball x on its defensive half) must get the ball into the frontcourt within 8.0 s of clock run. Violation → turnover at half court | NBA rule; ESTIMATED that 2K defaults it on |
| Backcourt | After team control in the frontcourt, the first touch by the offense with the ball's last position in the backcourt → turnover. Exempt: tip-offs and deflections by the defense | NBA rule |
| Offensive 3-in-key | An offensive player whose centre is inside the key on the attacking end for > 3.0 s while his team has control and nobody is shooting → turnover. The counter resets when he leaves, or on any shot | NBA rule |
| Goaltending | §12.3 | NBA rule |
| Heave | Shot from beyond half court with ≤ 3.0 s left in Q1–Q3 → not an FGA | SOURCED 2K26 v3.0, https://nba.2k.com/2k26/patch-updates |
| Travel / double dribble | Prevented by construction (§7.1) | ESTIMATED |

Bots must respect 3-in-key and 8-second (AI area, §17.1).

---------------------------------------------------------------------------------------------------

## 14. Player state machine and data

### 14.1 PSTATE (append-only; keeps v2 indices)
`['free','shoot','drive','recover','move','stumble','ft','inbound','plant','freeze','stagger','catch','fake','post','screen','charge','hipturn']`

- `plant` is the locomotion plant-cut.
- `charge` = Plant (take charge).
- Stance is a **flag** on `free`, not a state.

### 14.2 ACTIONS (append-only)
v2 list, plus:
`'hesi','inout','btl','btb','halfspin','sizeup','protect','armbar','pumpfake','fade','hook','floater','reverse','hop','zag','bouncepass','lobpass','stagger','plantcut','boxout','contest','charge','wallstep','swipe','catch','screen','slam1'`

Matching `ACTION_DUR` entries: `hesi 0.40, inout 0.40, btl 0.50, btb 0.55, halfspin 0.50, sizeup 0.35, protect 0.25, armbar 1.0 (loop), pumpfake 0.45, fade 1.15, hook 0.95, floater 0.9, reverse 1.0, hop 0.9, zag 1.1, bouncepass 0.4, lobpass 0.45, stagger 0.4, plantcut 0.22, boxout 1.0 (loop), contest 0.6, charge 1.0 (loop), wallstep 0.22, swipe 0.38, catch 0.3, screen 1.0 (loop), slam1 1.0`. Also `spin` 0.5 → 0.75.

### 14.3 Body fields (server; shared subset in brackets used by prediction)
```
[x,z,y,vx,vz,vy,spd,hdg,facing,mode,plantT,launchT,boostT]
[state, act, actT, actU, actSeq]          // actSeq = input seq that started the current action (prediction key)
[hand:'R'|'L', dribble:'triple'|'live'|'dead', dribT]
[stance:bool, quick:bool, hands:0..4, setFeetT]
[gas, tank, burst, breakawayTimes:[t,t,t]]
[mv:{id,t,dur,v0,hdg0,latSign,esc,chainN,checked}]
shot:{kind, pressSeq, pressMs, ideal, w, P0, swing:{...}|null, released}
fin:{kind, t, path, takeoff, ideal, w, released, contact}
stick: HandleStick state ; buffer:{gesture|button, untilT}
stealT, swipeHand, recoverT, jumpCd, riseAt, boardQ, holdGround:{opp}|null, warn
r:{...ratings + derived}
```

### 14.4 Top-level transitions
```
free --West(ball,in finish range)--> drive(gather) --takeoff--> drive(air) --release/land--> recover --> free
free --West(ball)--> shoot --release<140ms--> fake --> free(dribble dead|triple)
                   --release--> recover ; shoot --RS flick early--> move
free --gesture(ball)--> move --branch gesture--> move ; --West after shotOpen--> shoot ; --end--> free
free --LT(no ball)--> free[stance] ; --LT+RS flick--> free[stance]+wallstep(scripted) ; --RT--> hipturn --> free
free --North--> airborne (recover on land) ; free --East hold(no ball,D)--> charge
any(ball handler) --Stonewall/Bump--> stagger --> free ; defender --Freeze--> freeze ; --Drop--> stumble
pass caught --> catch(0.30 s) --> free(triple)
```

---------------------------------------------------------------------------------------------------

## 15. Protocol and contract changes

### 15.1 Client → server
- `join` gets `prefs: {meter:'on'|'off'|'ft-only', stickShot:bool, stanceAssist:0-100, holdAssist:0-100, autoSwap:bool}`.
  - Per seat. Only `meter` affects game maths (width ×1.10 when 'off', and for FTs when 'ft-only' is off-for-jumpers).
- `in` becomes `{t:'in', s, mx, mz, rx, rz, b, e?, eu?}`:
  - `rx, rz`: right stick in world space, [-1, 1], 0.05 steps.
  - `b`: `PAD` bits, mask `0x3fff`.
  - `e`: optional `[[bit, ms], …]`, edges of timing bits inside this frame (ms 0..16, int).
  - `eu`: optional `[[bit, ms]]`, up-edges that happened inside the previous frame (latched taps, §3.4).
  - The server clamps every `ms` to [0, 16]. Edges for bits whose state didn't change are ignored.

### 15.2 Server → client
- **Snapshot player row** (append-only):
  `[id,x,z,y,vx,vz,facing,pstate,gas,shotMs,lastSeq,actionU,actionIdx, hand, flags, burst, tank, actSeq]`
  - `shotMs`: ms since press of the current timed action (int), 0 if none. It replaces the frame count `shootHold`.
  - `hand`: 0 = R, 1 = L.
  - `flags` bitmask: 1 stance, 2 quickslide, 4 handsHigh, 8 airborneContest, 16 protect, 32 dribbleDead, 64 triple, 128 holdGround, 256 plant(charge), 512 freeze, 1024 boostT > 0, 2048 sealed (Hip Lock).
  - `burst` 0..3; `tank` 2 dp; `actSeq` int.
- New top-level snapshot field `sw: [id, ideal, w, P]` while a human is in a timed shot or finish. Rules (8-sec and 3-sec counters) are server-only.
- **New / changed events:**
  - `shotstart{id,kind,ideal,w,seq}`
  - `release{id,kind,grade,d,w,p,tier,pure,three,ft,label,perfect}` (drops `m` and `prob`)
  - `finish{id,kind,downgradedFrom?}` (the old `drive{id,kind}` stays as an alias)
  - `move{id,kind,hand,esc}`
  - `freeze{id,by}` / `ankle{id,by}` (Drop)
  - `bump{a,b,outcome:'stonewall'|'bump'|'blowby'}`
  - `poke{id,from}`
  - `catchprompt{id,btn,at}` (seat-only)
  - `board{id,q}` (seat-only)
  - `foul{id,on,kind:'shooting'|'reach'|'blocking'|'charge'|'loose'|'overback'|'screen'|'intentional'|'tech',fts}`
  - `violation{kind:'goaltend'|'interference'|'eight'|'backcourt'|'three',team,id}`
  - `warn{id,kind:'flop'}`
  - `burst{id,n}` (seat-only, on spend)

### 15.3 Prediction contract (predict.js)
- The client runs the shared sim on its own body for locomotion, stance, HandleStick, the move FSM, jumper start/hold/release timing, finish gather start (animation only), and gas/burst bookkeeping.
- It does **not** predict random outcomes (steals, freezes, contact results) or other bodies.
- On a snapshot:
  - Restore the body and stick state from the row and from `stickHistory[lastSeq]`.
  - Replay pending inputs.
  - If the server's `actSeq` equals the predicted action's start seq, keep the local action clock (never restart an animation on reconcile, [feel §1.6]). Otherwise adopt the server action.
- Position error is smoothed as in v2 (`predict.js:83-87`). In `scripted` mode the error is also blended out over 0.1 s instead of zeroed.

### 15.4 CONTRACT.md edits (integration owner)
- §4: replace `BTN` with `PAD`; add `GP, MOVES, SHOTS, FINISHES, HAND`; extend `PSTATE`, `ACTIONS`, `ACTION_DUR`; keep `METER_*` exported as deprecated (unused) until the HUD migrates.
- §5: as §15.1–15.2.
- §6: gameplay rules replaced by this document's §5–§13 (summary paragraph).
- §7: renderer keys become WASD, arrows, Shift, Space, F, R, V, Q, E, Z, X, B, 1–4, C, G, Tab, Escape. UI keeps H and M.

---------------------------------------------------------------------------------------------------

## 16. File-by-file changes (owned files)

### 16.1 `shared/constants.js`
- Replace `BTN` with `PAD = {sprint:1, shoot:2, pass:4, bounce:8, lob:16, lt:32, lb:64, rb:128, icon1:256, icon2:512, icon3:1024, icon4:2048, hack:4096, spin:8192}`.
- Change `MOVE` to `{RADIUS_MIN:0.30, RADIUS_MAX:0.38}`. Remove `ACCEL/SPEED/SPRINT/DRIBBLE_MUL/POST_MUL`, after confirming that `client/world/players.js` stride-sync reads `GP.LOCO` (cross-area §17.4).
- Add `GP` — one frozen object holding every number from §5–§13 with `// SOURCED url` or `// ESTIMATED` comments. Sub-objects: `LOCO, GAS, BURST, STICK, SHOT, PRESSURE, FT, FINISH, PASS, STANCE, WALL, SWIPE, RISE, BLOCK, BOARD, CONTACT, WHISTLE, RULES, PACE`.
- Add `MOVES` (§7.3 table as data), `SHOTS` (§8.1), `FINISHES` (§9.2).
- Extend `PSTATE`, `ACTIONS`, `ACTION_DUR` append-only (§14).
- Remove `DRIVE_RANGE/EURO_RANGE/HOOK_RANGE/METER_*/JUMP_FRAME/STEPBACK_FRAMES` after the HUD and bots migrate. Until then keep them exported, marked deprecated.

### 16.2 `shared/movement.js` (all pure / deterministic)
Exports:
- `speedProfile(p, ctx)` → `{jog, sprint, launch, sustain, slideTop, …}` (§5.2, §6.1, §11.1).
- `stepMovement(p, inp, ctx, dt)` — the v3 model (§5.1, §11.1). `ctx = {phase, hx, target, pace, assist}`. Keeps the v2 signature shape so prediction stays a drop-in.
- `yawRate(v)`, `isLockedState(state, phase)` (extended set).
- `class HandleStick { update(rx, rz, frame, sprint, digital, attack, hand, stickShot, hasBall) → gesture|null; save(); load(s) }` (§7.2).
- `moveFor(gesture, ctx)` → MOVES id or `null` (§7.3, including sprint/Breakaway, rock and misdirection rules).
- `moveVelocity(mv, u, out)` (§7.4).
- `shotKind(ctx)`, `shotIdealMs(kind, gas, dist, burst, catchShift, pace)`, `shotWidthMs(ctx)`, `pressureMul(P)`, `pressureTier(P)`, `ratingMul(r)`, `ftMul(r)`, `gradeRelease(deltaMs, widthMs)` → `{grade, pure, label}` (§8).
- `finishFor(ctx)` → `{kind, takeoff, gather, ideal, timed}` (§9.1–9.2).
- `deriveRatings(r, height)` (§4).
- `msBetween(seqA, msA, seqB, msB)`.
- Remove `shotType` / `hasMeter` (superseded); keep them for one release as thin wrappers.

### 16.3 `server/game.js`
- `onInput`: parse `rx, rz, e, eu`; mask `0x3fff`; per-seat `prefs` from join.
- `makeBody` / `applyRosters`: v3 fields (§14.3) and `deriveRatings`.
- `applyInput` rewrite as a dispatcher by context (§3.2): `offenseBall()`, `offenseOff()`, `defense()`, `ftInput()`, `inboundInput()`.
  - Feed `HandleStick` every tick for every human body.
  - Bots provide `inp.cmd` (§17.1) or bits.
  - Implement the buffer (§7.4).
- `updateBody`: new modes (`plant`, `stance`, `stagger`, `freeze`, `catch`, `fake`, `charge`, `hipturn`), move FSM (§7.4), shot timeline (§8.2), finish gather (§9.3), gas/burst (§6).
- Replace `startShot` / `updateJumper` / `releaseJumper` / `jumperProb` / `contestAt` with the Clean Release + Pressure implementation (§8). Keep `jumperBase` for whites and bot valuation.
- Replace `startDrive` / `rollDriveFoul` / `finishDrive` / `checkDriveBlock` with Finish (§9) and blocks (§11.6).
- Replace `startMove` / `updateMove` / `ankleCheck` with the move FSM, ball-loss collision and Freeze & Drop (§7.5–7.6).
- Replace `jump` / `trySteal` with Rise / Swipe / Lane Jump / Wall Step / Plant / Hack (§11).
- `passTo` / `updatePass` / `interceptCheck` / `catchPass` → Dish System (§10).
- `collidePlayers` / `contactFoul` → Bodywork + Contact Resolver + Whistle Model (§12).
- `updateBall`: dribble ball model (§7.1); rebound prediction on the first rim hit (§11.8); goaltending (§12.3).
- `tryPickup`: Board Read resolution for `reboundable` balls (§11.8).
- `rules()`: 8-sec, backcourt, 3-in-key, heave (§13).
- `releaseFT` / `ftInput` → Line Routine (§8.7); remove the auto-perfect.
- `snapshot()`: row v3 + `sw` (§15.2).
- `give()`: reset `burst=3` on a possession change. A shot-clock reset (offensive rebound off the rim) also refills burst.
- Room settings: `pace`, `rules`, foul dials (optional; defaults by difficulty).

### 16.4 `client/world/input.js`
- Event ring buffer with timestamps, a virtual 60 Hz clock, edge `ms`, latching, a 250 Hz gamepad poller, RS → world vector, the new virtual-pad mapping and bindings, rebinding storage, keyboard arrow → stick semantics (§3).
- `read(basis)` returns `{mx, mz, rx, rz, bits, e, eu, sprint, shoot}`.
- Arrows no longer move. The D-pad no longer moves.

### 16.5 `client/world/predict.js`
- `Predictor` holds the shared body subset (§14.3), a `HandleStick` instance plus `stickHistory` (ring of 180 saved states keyed by seq), and an action clock.
- `step(inp)` runs `stepMovement`, the recognizer, the move FSM and shot start/hold/release locally.
- `reconcile(s)` per §15.3.
- Exposes `pred.act`, `pred.actU`, `pred.hand`, `pred.flags`, `pred.shot` to the renderer.
- `SERVER_DRIVEN` shrinks to `{'stumble','freeze','stagger','inbound'}`. Moves and gathers are predicted.
- `ShotMeter` → `ReleaseTimer`:
  - ms clock from the press edge (`seq`, `ms`).
  - `ideal` from `shotIdealMs`.
  - Width from the last `sw`, or the local estimate at press.
  - Local grade on release via `gradeRelease`, overridden by the server's `release` event.
  - `view()` → `{active, tMs, ideal, w, grade, pure, ft, tier}`.
- `likelyJumper` → `pressStartsTimed(pred, side, inp)` using the shared `finishFor` / `shotKind`.

---------------------------------------------------------------------------------------------------

## 17. Cross-area requests

### 17.1 `server/bots.js` (AI area) — blocking for M1
1. Migrate from `BTN` to `PAD`. Defense jump = `lob` (North), steal = `shoot` (West). Do not press `shoot` to block.
2. Prefer semantic commands: `out.cmd = {move:'cross'|'btb'|…}`, `{finish:'glide'|'zag'|'hammer'|…}`, `{shot:'set'|'pullup'|'fade'}`, `{pass:{to, type}}`, `{stance:true}`, `{wall:±1}`, `{rise:true}`, `{plant:true}`, `{hold:oppId}`. `game.js` executes them through the same code paths as gestures. Bits still work.
3. Release timing:
   - Replace `releaseFrame` (frames) with `releaseAtMs = ideal + N(0, σ)` (§8.3 σ tables).
   - Hold `shoot` until `shotMs ≥ releaseAtMs`. `game.js` grades bot releases at exact ms.
   - Finishes: σ_finish = `[60, 50, 42, 36]` ms. FTs: σ_ft.
4. Defense:
   - Use Lockstance on the ball within 4.5 m.
   - Hands High when the shooter gathers within 2.2 m, after a reaction delay.
   - Closeout Rise timed to the shooter's ideal (error σ `[150, 100, 70, 35]` ms, [defense §13]).
   - Wall Step on a handler commit after the on-ball reaction delay (`[320, 230, 170, 100]` ms).
   - Lane Jump after a lane-read delay (`[400, 280, 200, 110]` ms).
   - Swipe only on exposure windows (rate `[0.05, 0.10, 0.15, 0.22]` per exposure).
   - Hold Ground on shots (compliance `[0.45, 0.65, 0.80, 0.95]`).
   - Respect pump fakes (bite chance by `def`).
   - Pinch on `tai.pinchReq`.
   - Values from [defense §13], ESTIMATED.
5. Offense:
   - Use Handle Stick moves via `cmd`, chain within branch windows, spend Burst sparingly (≤ 2 Breakaways in a row).
   - Respect 3-in-key and 8-second.
   - Execute `tai[side].screenReq` (Screen Call) and `slip`.
   - Cutters accept Sky Feed.
   - Bots that catch with LT get quick shots.
6. Rebounds: jump at `tb − 120 ± σ` (σ `[120, 90, 60, 40]` ms).
7. Remove the `DIFF.closeout` frame logic (`bots.js:299,626`) and the frame-based `p.shootHold` checks (`bots.js:312,341-342`).

### 17.2 `server/roster.js`
Add ratings `hnd, str, lat, stl, blk, pas, vert(0-99), sta, ft` per player. Use role-based ranges with the same deterministic RNG. They must also appear in the `roster` message `ratings` (HUD player cards).

### 17.3 `server/index.js`
- Pass `rx, rz, e, eu` through to `game.onInput` (don't strip fields).
- Pass `join.prefs` to `addHuman(conn, name, team, lock, prefs)`.
- Accept room settings `pace`, `rules`.

### 17.4 `client/main.js` + `client/world/players.js` (render)
- `inputStep`: send `rx, rz, e, eu`. Pass prefs at join. Replace the `canShoot` / `likelyJumper` gating with `predictor.pressStartsTimed`. Handle `shotstart`, `release`, `catchprompt`, `board`, `burst` **without** the interpolation delay when they concern `net.me` (extend `main.js:210`).
- **Own body.** Drive the animation state from `pred.act / pred.actU / pred.hand / pred.flags` instead of the snapshot.
- **Other bodies.** Use the snapshot row fields `hand, flags`.
- **Jumpshot clip rate** = `550/ideal` (§8.2). FT clip mapped similarly.
- **Stride sync.** Locomotion playback rate = actual speed / clip authored speed, clamped 0.8–1.25. New speeds: jog ~4.4, sprint ~5.5 m/s. [feel §1.4]
- **New clip mapping** (with fallbacks until the clips exist):

| clip | fallback |
|---|---|
| `hesi` | `idle_ball` |
| `inout` | `crossover` |
| `btl` / `btb` | `crossover` |
| `halfspin` | `spin` |
| `sizeup_l` / `sizeup_r` | `idle_ball` |
| `protect` / `armbar` | `idle_ball` |
| `pumpfake` | `jumpshot` (u 0–0.3) |
| `fade` | `jumpshot` |
| `hook` / `floater` / `reverse` / `hop` / `zag` | `layup` / `eurostep` |
| `slide_l` / `slide_r` / `backpedal` / `stance` | `defense_move` / `defense` |
| `plantcut_l` / `plantcut_r` | `run` |
| `stagger_f` / `stagger_b` | `stumble` (u 0–0.3) |
| `charge` / `screen` / `boxout` | `defense` |
| `contest` | `block` |
| `wallstep_l` / `wallstep_r` | `defense_move` |
| `swipe_l` / `swipe_r` | `steal` |
| `catch` | `idle_ball` |
| `bouncepass` / `lobpass` | `pass` |
| `slam1` | `dunk` |

- **Ball hand.** Use the left-hand variants (`*_L` clips, §17.5). Otherwise mirror the ball-bone offset across the body plane.

### 17.5 `blender/player_anims.py` (animation area)
- Author the clips above, with left-hand variants (`_L` suffix) for every dribble clip: `idle_ball, run_ball, sprint_ball, crossover, btl, btb, hesi, inout, spin, halfspin, stepback, protect`.
- Retime `run` to 4.4 m/s and `sprint` to 5.5 m/s.
- Bake foot-contact curves (the render side uses them for foot lock, [feel §1.4]).
- Set `jumpshot` set point 0.50 and release 0.55 (unchanged).
- Budget: +~0.8 MB GLB (ESTIMATED).

### 17.6 `client/ui/hud.js` (+ panels, help)
- **Release Bar.** Our own design: a thin vertical bar beside the shooter's hip, filling bottom → top over `[0, ideal+150]`. The Pocket is drawn as a notch of width `w` that shrinks live from `sw`. Hidden when `prefs.meter` is off.
- **Release Report.** Timing grade (7-step) shown instantly; Pressure tier + % 400 ms later.
- **Gas bar** with a darker tank cap; **Burst pips** (3).
- **Catch Prompt glyph** (our shapes).
- Violation toasts.
- **Help (H) overlay** with the §3 tables.
- **Lobby settings:** meter visibility, stick shooting, stance assist, hold assist, control preset, rebinding UI.
- Remove the meter-frames UI.

### 17.7 `client/world/gfx.js` or `players.js`
Under-foot rings: Board Read (perfect/good flash), Pressure ring on the shooter (tier colour, our palette), stance indicator (subtle arc in front of the user's defender).

### 17.8 `client/ui/commentary.js`
New events: `freeze`, `bump` (stonewall), `foul` kinds, `violation`, `release.grade` "pure" lines, `finish` kinds, Sky Feed.

### 17.9 `docs/CONTRACT.md` (integration)
Apply §15.4.

---------------------------------------------------------------------------------------------------

## 18. Lite / Chromebook considerations
1. **Timing fairness at low fps.** The virtual clock plus event timestamps (§3.4) mean a 30 fps Chromebook grades releases to about 1 ms, not 33 ms. This is mandatory. Test T16 asserts it.
2. **Gamepad poller.** `setInterval(4)` only while a pad is connected. It costs a few µs per call. If `document.hidden`, stop it.
3. **Prediction cost.** One body: locomotion + recognizer + move FSM is under 0.05 ms per tick. Allocation-free: preallocated `HandleStick` buffers, `stickHistory` as a typed ring of numbers (≤ 16 floats × 180).
4. **Server cost.** The rebound prediction sim runs once per missed shot (≤ 360 substeps). The Contact Resolver is O(45 pairs) per tick, already the case. Pressure is computed at 2 samples per jumper, per tick only during finishes.
5. **Bandwidth.** The snapshot row grows by 5 numbers × 10 players, about +250 B per snapshot (5 KB/s at 20 Hz). `e`/`eu` appear only on edges.
6. **Rendering** (cross-area): the Release Bar must be DOM/CSS or a 2D canvas, not a shader. Under-foot rings use one shared decal mesh. Lite keeps the same clip set; the left-hand variants are just extra clips.
7. **Input on Chromebook keyboards.** No numpad needed. The arrows and the right Shift/Ctrl area are reachable. Search/launcher keys are not used.

---------------------------------------------------------------------------------------------------

## 19. Acceptance tests
Location: `tests/v3/*.mjs` (new). Run with `node tests/v3/<name>.mjs`; each exits non-zero on failure.

**Harness** (`tests/v3/_harness.mjs`):
- `new Game('t', (m) => msgs.push(m), {difficulty, quarter: 300})`.
- `seat = g.addHuman({send(){}, readyState: 1}, 'T', 0, true, prefs)`.
- Then `g.phase = 'play'`, place bodies directly, feed `g.onInput(seat, {s, mx, mz, rx, rz, b, e})`, and call `g.tick()`.
- Bots are frozen by the helper `freezeBots(g)`, which overrides `p.ctrl` with dummy seats, so tests are deterministic.
- `Math.random` is seeded via `tests/v3/_rng.mjs` (mulberry32 monkeypatch).

| ID | Test | Pass criteria |
|---|---|---|
| T1 locomotion-launch | Speed-99 guard from standstill, full stick + sprint | time to 0.76 m ∈ [0.40, 0.55] s; 15.24 m ∈ [2.75, 3.15] s. Speed-60: ∈ [2.95, 3.45] s |
| T2 locomotion-top | Steady sprint / jog, speed 60 and 99, gas ≥ 0.6 | sprint tops 5.59 ± 0.1 and 6.1 ± 0.1 m/s; jog tops 4.57 ± 0.1 and 5.0 ± 0.1 |
| T3 plant-cut | Sprint at full speed, stick reversed 180° | enters `plant`; velocity never points backwards before 0.20 s; ≥ 3 m/s the other way within 0.6 s |
| T4 turn-radius | Full sprint, stick held 90° to velocity | path radius ∈ [2.1, 2.7] m (speed 99) and ∈ [1.9, 2.5] m (speed 60) |
| T5 bot-calibration | 4,000 direct calls to the release solver per row | open 75-rated three at All-Star: make 36–44%; Crowded (P = 0.3): 15–24%; open close jumper: 50–60%; FT (ft 75) All-Star: 60–75%; Rookie open three 24–32% |
| T6 clean-release | Human, All-Star, rating 80 three, meter off | width(P=0) ∈ [41, 43] ms; width(P=0.9) ∈ [6, 6.5] ms; release at ideal ± (w/2 − 1) → 200/200 makes; at ideal ± (w/2 + 3) → 0/200 on All-Star, > 0 on Rookie |
| T7 freeze-calibration | Scripted btb_esc → cross_esc → snatch vs an 80-def defender with the read condition forced, hnd 92, Legend, 2,000 trials | any-stun 22–36%; drop 1–5% |
| T8 handle-stick | Synthetic RS samples | flick FO with hand R → `cross`, hand → L; same flick world-mirrored with hand L → `cross`; hold B 300 ms → `hesihold`; 220° in 15 ticks → `spin`; flick K → `stepback`; RT + flick O → `btl_esc`; keyboard digital → ↑ ← with 60 ms gaps → `spin`; flick K held 150 ms with stickShot → `SWING_START` |
| T9 chain-buffer | Second gesture 120 ms before branchOpen | the second move starts exactly at branchOpen; a gesture 200 ms before → dropped |
| T10 pump-fake | Shoot down 100 ms (with `e` ms) | `fake`, no FGA, dribble `dead`; from `triple` → stays `triple`. Down 600 ms → jumper released, FGA +1 |
| T11 shot-cancel | Jumper from live dribble, flick FO at 250 ms | becomes `cross`, no FGA. Same flick at 450 ms → ignored |
| T12 contact | Handler 5 m/s into a set Lockstance defender (str +20) | outcome Stonewall/Bump in ≥ 85% of 500 trials; handler speed after ≤ 45% of before; defender displacement ≤ 0.3 m (v2 would shove ≥ 0.7 m). Crossover into the body by a hnd-75 handler → ball loss 8–20% |
| T13 steals | Swipe with near hand vs far hand at an equal ball-hit rate | success ratio 1.9–2.5; with Hip Tuck in the previous 250 ms → 0 steals / 300; chest pass passing 1.0 m from a non-pressing defender → interceptions < 10% / 300 |
| T14 stance | LT held, stick lateral (defender speed 75, lat 75) | facing error to handler < 10°; lateral top ∈ [3.2, 4.0] m/s; reversal plant ∈ [0.10, 0.24] s by `lat` |
| T15 finish | Drive 5 m/s at rim; West at 6 m | gather starts at d ≤ gatherRange; RS Down → `floater`; RT + RS Up with dunk 88/vert 0.8, open → `hammer`; same with a set defender and dunk 70 → downgraded `glide`; window at release < window at gather when a helper arrives |
| T16 timing-precision (browser, muted) | `http://localhost:PORT/?mute&chromebook&gfx=lite`. Throttle the main thread to about 30 fps (busy-loop in rAF). Dispatch Space keydown, busy-wait 560 ms, keyup | the `release` event `d` equals the measured hold − ideal within ±3 ms, over 20 trials |
| T17 instant-response (browser, muted) | `?mute`, own handler: press ArrowLeft tap | `window.__hh.pred.act` changes to a move on the same input frame; the renderer's own-body clip starts before the next snapshot |
| T18 rebound | Missed shot, two jumpers: A perfect Board Read and 5 cm shorter; B miss timing | A wins ≥ 70%; with equal timing, the taller wins ≥ 60% |
| T19 rules | 8-sec, backcourt, 3-in-key, goaltend, heave scenarios | each emits `violation` / the correct score / no FGA |
| T20 protocol | Snapshot row length 18; input with `rx`/`rz`/`e` parsed; bits masked `0x3fff` | exact |
| T21 determinism | 600 recorded inputs through server `applyInput` vs client `Predictor` (no other bodies) | positions equal within 1e-9; move ids and start ticks equal |
| T22 sim-game (needs §17.1) | CPU vs CPU, Pro, 5-min quarters, 20 seeds | points per team 42–58; FG% 42–50; 3PA share 28–45%; fouls per team 7–12; steals 3–9; blocks 1–6; Freezes per game ≥ 2 |

---------------------------------------------------------------------------------------------------

## 20. Build order (milestones)
| M | Scope | Proves |
|---|---|---|
| M1 | PAD + input pipeline (§3) + protocol (§15) + locomotion (§5) + prediction rework (§15.3) + bots migrated to PAD (§17.1.1) | T1–T4, T16, T17, T20, T21 |
| M2 | Clean Release + Pressure + Release Report data + FT Line Routine + pump fake/cancel (§8) | T5, T6, T10, T11 |
| M3 | Handle Stick + move FSM + ball hand + Freeze & Drop + collision ball loss + Gas/Burst (§6–7) | T7–T9 |
| M4 | Defense: Lockstance, Wall Step, Swipe, Rise/blocks, Plant, Swap/Tag/Pinch/Hack (§11) + Contact Resolver + Whistle (§12) | T12–T14 |
| M5 | Finishing + Dish System + Sky Feed/Glass Toss/Second Chance (§9–10) | T15 |
| M6 | Board Read + Hold Ground + rules (§11.8, §13) | T18, T19, T22 |
| P2 | Post game (Seal/Grind/post moves), Screen Call user side, Pet Move / Shake Chain, Heat Gauge / Comfort Spots / Traits | — |

---------------------------------------------------------------------------------------------------

## Sources
(Every SOURCED tag above cites one of these; the research docs hold the full lists.)
- https://nba.2k.com/2k26/courtside-report/gameplay/
- https://nba.2k.com/2k25/courtside-report/gameplay/
- https://nba.2k.com/2k26/game-guide/gameplay/
- https://nba.2k.com/2k26/patch-updates/
- https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- https://www.nba2klab.com/nba-2k25-mike-wang-faqs
- https://www.nba2klab.com/shooting-comparison
- https://www.nba2klab.com/shooting-ratings-test
- https://www.nba2klab.com/videos/nba-2k26-how-to-shoot
- https://www.nba2klab.com/videos/2k25-pure-green-window
- https://www.nba2klab.com/videos/2k24-timing-stability
- https://www.nba2klab.com/speed-and-agility-2k26
- https://www.nba2klab.com/speed-and-agility
- https://www.nba2klab.com/videos/lightning-launch
- https://www.nba2klab.com/videos/community-day-dribbling
- https://www.nba2klab.com/badges-2k26/ankle-assassin
- https://www.nba2klab.com/badges-2k26/challenger
- https://www.nba2klab.com/badges-2k26/interceptor
- https://www.nba2klab.com/nba2k-best-settings
- https://nba2klab.com/nba2k-controls
- https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox
- https://hoopsgamers.com/nba-2k26-ultimate-passing-guide
- https://hoopsgamers.com/nba-2k26-gameplay-full-breakdown-proplay-shooting-dribbling-more
- https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more
- https://hoopsgamers.com/nba-2k26-best-free-throw-animations-how-to-shoot-fts
- https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more
- https://www.magicgameworld.com/nba-2k26-stamina-fatigue-guide-outlast-everyone-on-the-court/
- https://www.magicgameworld.com/nba-2k26-defense-guide-steals-blocks-post-defense-matchups/
- https://www.magicgameworld.com/nba-2k26-dunk-layup-requirements-the-complete-guide-contact-dunks/
- https://www.magicgameworld.com/?p=119472
- https://www.operationsports.com/nba-2k25-sliders-from-eccentric/
- https://www.videogamer.com/guides/nba-2k24-gameplay
- https://escapistmagazine.com/?p=283503

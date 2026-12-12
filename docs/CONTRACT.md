# Hardwood Heat — build contract v3

Contract v3 landed with Wave 1 (2026-12-10). It is V3_DESIGN.md §5 (copied below, numbered v3.1–v3.8)
plus the as-built notes in this section. The v2 contract follows as an appendix and still holds for
anything v3 does not mention. Server-internal interfaces (resolver API B↔C, AI hooks B↔D) stay in
V3_DESIGN.md §5.9 and are not part of this file.

Everything in the game is original: no real leagues, teams, players, logos, arenas, commercial UI or
art, and no trademarked feature names (V3_DESIGN §1).

## As built at the end of Wave 1 (differences and additions to v3.1–v3.8)

Client integration (package K, `client/main.js`):
- Input: `input.read(cams.inputBasis(input.stickHeld))`; `in` messages carry `e`/`eu` only when non-empty.
  The frame loop clamps `dt` at 0.1 s (input.js re-syncs its virtual clock at 100 ms) with an 8-step cap.
  No replay input neutralisation.
- `new Input(actions)`: `timeout() → {t:'timeout'}`; `skip(escape)` stops a running replay, else sends
  `{t:'skip'}` while a server hold / pregame / timeout is on (rate-limited); `panel() → hud.toggleHelp()`;
  `bench(dir)` sends one CA-5 coach call per D-pad direction (up `press:'press'`, down `press:'sag'`,
  left `help:'stay'`, right `cover:'show'`) and shows it with `hud.playCall`.
- Join: `settings` = the lobby's full `o.settings` (home, away, quarter, difficulty 0..5, pace, rules,
  subs, fatigue); quarter defaults to `QUARTER_SECONDS` (300). `prefs` = `o.prefs`.
- Predictor wiring: `setSettings(welcome.settings)`, `setPrefs(prefs)`, `setRatings(r.ratings, r.side, r)`,
  `setRoster(roster.players)`, `onEvent(e)` for every raw event. main.js never writes `pred.facing`.
- Own body: position, velocity, height and facing from the Predictor while it is not server-driven;
  `shotMs` from the Predictor while a predicted shot runs. On a predicted press the Deck gets
  `local:true, predKey, predSeq` (→ `view.predict`), once per press seq.
- Deck `st` per frame: `x, y, z, vx, vz, facing, speed, pstate, animKey, animSeq, animU, flags, hasBall,
  defending, shotMs, shotIdeal (shotstart ideal, else SHOTS by animKey, FT: GP.FT.IDEAL), look, rim,
  ph, stamina, tier, local, predKey, predSeq, live`. Tier per ANIM §11 from projected height (> 140 px
  A-eligible, ≥ 50 px B); the local player and the ball handler are always A; extra A / B slots per preset.
- Ball: `view.ballWorld()` is the held-ball source in every held state (capsule fallback only without
  player.glb). Squeaks fire from `view.onFootstrike` during a detected cut (plant flag or heading change).
- Camera: `new CameraDirector(camera, {dip: hud.dip})`; `cams.onEvent(e, sideOf)` for every delayed
  event; ctx adds `bodies[].id`, `bstate`, `ballVel`, `humans`. `cams.bump(0.8)`, the v2 intro and
  live-play replay requests are gone; the only remaining ReplayDirector request is an end-of-period
  buzzer-beater (period already over), until the Presentation lands.
- Visuals: every frame `crowd.setCull(cams.nearCullZ)`, `arena.setSightline(cams.nearCullZ, cams.sightYaw)`,
  `arena.updateContacts(bodies)` (body + both feet from `view.footWorld`), `crowd.update(dt, snap, now)`;
  `crowd.onEvent(e, sideOf)` replaces `crowd.cheer`. Crowd is built with `new Crowd(gfx, {crowd, spots})`.
- HUD ctx: `{meId, project, bodies, stamina, meter, me:{gas, energy, burst, flags}, layer, pulse, input:{device, mod},
  settings}`; `ctx.meter` (v2 ShotMeter view) stays until ReleaseTimer ships (Wave 2). Local `release`
  events also go to `hud.releaseNow(e)`. `gfx.onPresetChange → hud.setPreset(name)`.
  `hud.onPresentation(p)` → `cams.setSettings(p.cam)` and `{t:'prefs', clutter, feedback, reel, scenes}`.
- Stats are keyed by pid; main.js maps body id → pid through the roster for jumbotron points.
- `window.__hh = {net, players, pred, predictor, input, hud, gfx, cams, meter, replay, perf, tiers, world}`;
  `perf.{frame,input,world,cams,hud,render}` hold last/mean/max/p95 ms (`perf.summary()`, `perf.reset()`).

Assets (`client/world/assets.js`):
- `loadAssets()` adds `anims` (anims.json, validated `clips` table) and `animsCore` (anims_core.glb, file
  name from `anims.packs.core`). `loadExtPack(meta, lowPriority)` fetches anims_ext.glb once. main.js
  loads ext: medium/high right after assets, low at tip-off, Lite 15 s after tip-off (low fetch priority),
  then `factory.addPack(ext)` on every PlayerFactory. `PlayerFactory.noAutoLoad = true`.
- Both factories (full and LOD) are built as `new PlayerFactory(src, [animsCore], anims)`.

`client/world/net.js`: replay history 12 s.

`client/ui/hud.js` (integration addition): `toggleHelp(on?)` (H key and pad Start tap).

Build and tests:
- `blender/build_all.py` runs arena.py (court, arena, crowd, crowdatlas, hoop, ball), player_anims.py,
  player_lod.py, each in a fresh Blender process; `-- --only arena,anims,lod`, `--arena-only <steps>`,
  `--render`, `--dry-run`.
- `npm test` = `node --test --test-concurrency=1 server/prediction.test.js "tests/**/*.test.mjs"`
  (every node suite; serial so the B-5 tick-time test is not starved). `npm run test:fast`,
  `test:ai`, `test:integration`. Browser checks (Playwright, not in npm test):
  `tests/v3/integration/browser-int.mjs`, `tests/v3/hud/browser-b1b3.mjs`, `tests/v3/camera/browser/cb-suite.js`.

## As built at the end of Wave 2 (additions to the Wave 1 notes above)

Wire and events:
- `in` gains `kd:1` while the Handle Stick is digital (keyboard): the server's recognizer then reads the
  stick exactly like the Predictor (a keyboard flick starts its move on the key's own frame).
- Seat-only: `autopilot {id, on}` (idle seat taken over by the Sideline Mind / handed back), `burst {id, n}`,
  `mirror {id}`. Broadcast: `move {id, kind, hand, to, side:'l'|'r', esc, chain}`, `shotcancel {id}`,
  `release` (identical for every seat, INT-6).
- `prefs` (and `join.prefs`) carry `meter:{jumper, finish, ft}` ('on'|'off') and `feedback` from the
  Presentation panel; a hidden meter widens the server Pocket by 10 % (CA-7).

Client integration (package K, `client/main.js`):
- Release Bar: `hudCtx.release = predictor.release.view()` every frame (A's ReleaseTimer: `{active, tMs,
  ideal, w, grade, pure, ft, kind, d, p, ptier, tier, sync, srv, auto, ver}`; also `__hh.release`). On a
  Feel Core server (`predictor.v3`) the v2 ShotMeter is not fed and `hudCtx.meter = null`; the v2 meter
  only runs against a v2 server.
- Raw (undelayed) own `shotstart`, `release` and `burst` go to `hud.rawEvent(e)`; the delayed copies
  still reach `hud.event(e)` (teammates' Release Reports, fallbacks).
- Deck: `view.release()` on every delayed `release` event except our own predicted shot (the local
  seat passes `release` = the ReleaseTimer view and `ballHand` = the predicted hand in `v.update`).
  `guard` is left to the Deck's nearest-opponent fallback.
- CourtMarks: `new CourtMarks(scene, gfx)` + `cams.attachMarks(marks)` (the v2 ring is gone);
  camContext `marks` = `{meId, me:{x, z, facing, hasBall}, gas, energy, burst, sprinting (FLAG.gas),
  stance (FLAG.stance), defending, assignOn (difficulty ≤ 1), bodies, shooting, pressure (live P),
  live (ph play/ft), others:[{x, z, facing, color}] (other humans), glyphs:{mates by slot, device, mod,
  handler}}`. Team glow colours with a hue in 75°–180° fall back to neutral (CA-8).
  `marks.pulse('tag', i)` on every Tag bit edge; `hudCtx.gasArc = true` hands the Gas gauge to the arc.
  Presentation `p.marks` (when present) goes to `marks.setOptions`.
- Idle-seat autopilot: on `autopilot{on:true}` our body is drawn from the snapshots (no Predictor, no
  Deck anticipation) and the HUD toasts AUTOPILOT; the first non-rest input frame (unless the body is
  in a bot-pressed jumper / FT) switches back to the Predictor on that frame, `on:false` confirms.
- `window.__hh` adds `marks`, `auto`, `release`.

Browser checks (Playwright, muted, own rooms): `tests/v3/integration/wave2-browser.mjs`
`smoke | play high|lite | int6 | idle`, and `browser-int.mjs int1` with `SHOT_PREFIX=wave2`.

## v3.1 §1 World conventions
Unchanged.
- Rendering adds `LAYER_REFLECT = 2` (exported by `client/world/reflect.js`). Meshes that should appear in floor reflections enable layer 2.
- Player view yaw is `deck.bodyYaw`. Server `facing` is gameplay facing.

## v3.2 §2 Player assets (package F)
- `client/models/player.glb`: mesh, skin and skeleton exactly as v2 (bones and meshes unchanged). It keeps the 23 legacy clips **only while** `HH_ANIM_LEGACY=1` (default on until Wave 3, then off). Budget ≤ 3 MB.
- `client/models/anims_core.glb` (≤ 1.3 MB) and `anims_ext.glb` (≤ 0.9 MB): armature nodes only, clips named per ANIM §4. `_r` and `_l` are mirrored pairs; ball clips' suffix is the ball hand at the start. Rotation outputs are normalized int16. Upper-mask clips carry no lower-bone channels.
- `client/models/anims.json` (≤ 250 KB): schema per ANIM §10.8 (`len, loop, mask, cat, pack, gait, dir, speed, sync, contacts, hand, ball, win, ev, rm, exitPhase, mirrorOf, qa`).
- IN-PLACE rule unchanged: `root` never translates, pelvis ±0.25 m. Intended displacement is exported as `rm` metadata.
- Timing parity: every clip that realises a `MOVES`/`SHOTS`/`FINISHES`/`PASSES` entry has `len` and windows equal to the constants within ±0.01 s (R7).
- Clip renames from v2: `run → run_f` (re-authored 4.4 m/s), `sprint → sprint_f` (5.6 m/s), `jumpshot → sh_set_a`, `freethrow → sh_ft`, `defense → df_stance`, `rebound → rb_2h`, `layup → fn_layup_r`, `dunk → dk_2h`, `alleyoop → dk_oop_2h`, `eurostep → fn_euro_r`, `stumble → cx_drop`, `celebrate → gf_flex`, `pass → ps_chest`. The Deck has an alias table for v2 names (ANIM §4.8).

## v3.3 §3 Arena assets (package J)
Apply VIS §3.10 items 1–5:
- `court.glb` `Wood` material: WoodLacquer ORM + clearcoat 1.0.
- `arena.glb`: big parts split into `S<k>_<Part>` sectors (k 0..15 by azimuth); rig lenses in `Rig_Halo/Rails/Grid/Crown` groups.
- Crowd impostor atlases (`crowd_atlas_{hi,lo}.webp`, `crowd_atlasB_{hi,lo}.webp`, `crowd_near.webp`, `crowd_atlas.json`). `crowd.glb` stays as the fallback.
- `crowd_spots.json` v3 (`row, tier, pri, sector, side`, crew spots; 8,000–10,000 entries).
- Asset budget ≤ 24 MB on disk; the Lite download set ≤ 14 MB.

## v3.4 §4 `shared/constants.js` exports (package A)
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

## v3.5 §5 Protocol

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

## v3.6 Row v3, flags, animKey mapping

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

## v3.7 §6 Gameplay rules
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

## v3.8 §7 Client module boundary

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
- Getters: `nearCullZ`, `sightYaw`, `focusDist`, `state`.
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

---

# Appendix: v2 base contract (in force wherever v3 is silent)

Goal: a realistic, sim-style 5-on-5 basketball game in the browser (the genre of the big annual
basketball sims) with online multiplayer. **Everything is original**: no real leagues, teams, players,
logos, or copies of any commercial game's UI/art/audio. Fictional teams/players only.

Repo layout (root = folder containing `package.json`):
```
blender/build_all.py        runner (integration owns) – runs arena.py then player_anims.py
blender/player_rig.py       PLAYER MESH agent: realistic body + clothing + armature + skinning
blender/player_anims.py     PLAYER ANIMS agent: imports player_rig, authors clips, exports player.glb
blender/arena.py            ARENA agent: court, arena bowl, hoop, ball, crowd → GLBs + crowd_spots.json
blender/renders/            preview PNGs agents render to self-check
shared/constants.js         SERVER agent owns (client imports it)
shared/movement.js          SERVER agent owns (client imports it, deterministic prediction)
server/*.js                 SERVER agent
client/main.js, client/world/*.js     CLIENT-RENDER agent
client/index.html, client/style.css, client/ui/*.js, client/audio.js   CLIENT-UI agent
client/models/*             outputs of the Blender scripts (do not hand-edit)
```
Never edit files owned by another agent. If you need something from another agent's area, code
against this contract exactly.

Blender: `/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python <script>`
(4.5 LTS, numpy available, Rigify available). Scripts must be fully procedural (no external assets,
no downloads). Three.js r187 is in node_modules (served at `/vendor/three/`, import map `three` and
`three/addons/`).

---------------------------------------------------------------------------------------------------
### 1. World conventions
- Metres. three.js: x = court length (±14), z = width (±7.5), y up. Blender: X same, Blender Y = −three Z,
  Z up (glTF exporter with `export_yup=True` converts).
- Rim center: (±12.425, 3.05, 0), rim radius 0.23. Backboard face at |x| = 12.8. Ball radius 0.12.
- Team side 0 ("home") attacks +x, side 1 ("away") attacks −x (all game long).
- Player facing angle θ: forward vector = (sin θ, cos θ) in (x, z); three `rotation.y = θ`.
  Player models face +Z in three (−Y in Blender).

---------------------------------------------------------------------------------------------------
### 2. `client/models/player.glb` (PLAYER MESH + PLAYER ANIMS agents)
One armature + skinned meshes, height 2.00 m at scale 1 (root at floor origin, between feet).
Client scales the whole player uniformly by `height / 2.00`.

### Bones (exact names; deform bones unless noted)
`root` (non-deform, at origin) → `pelvis` → `spine_01` → `spine_02` → `spine_03` → `neck` → `head`
`spine_03` → `clavicle_l` → `upperarm_l` → `lowerarm_l` → `hand_l` → (`thumb_l`, `fingers_l`)
same for `_r`
`pelvis` → `thigh_l` → `calf_l` → `foot_l` → `toe_l`; same for `_r`
`root` → `ball` (NON-deform helper). Its head position = where the ball's CENTER should be whenever
the player holds the ball in a clip (dribble bounces included). In clips without the ball, park it at
the right hip.
`_l` = player's left = +X in Blender (player faces −Y).

### Meshes (object names → material names). All skinned to the armature.
| object | material | notes |
|---|---|---|
| `Body` | `Skin` | full body incl. head/face/hands/feet-under-shoes; realistic athletic anatomy |
| `Eyes` | `Eye` | | 
| `Brows` | `Hair` | |
| `Jersey` | `Jersey` | sleeveless tank, sits over torso, armholes/neckline trim use `JerseyTrim` |
| `JerseyTrim` | `JerseyTrim` | |
| `Shorts` | `Shorts` | long, loose basketball shorts to just above knee, waistband `ShortsTrim` |
| `ShortsTrim` | `ShortsTrim` | |
| `Socks` | `Sock` | crew socks |
| `Shoes` | `Shoe` | high-top sneakers; soles object `ShoeSoles` material `ShoeSole` |
| `ShoeSoles` | `ShoeSole` | |
| `NumberFront` | `NumberFront` | flat-ish plane conforming to chest, UV 0..1, skinned to spine_03 |
| `NumberBack` | `NumberBack` | same on back |
| `NameBack` | `NameBack` | strip above back number, UV 0..1 (u along the name) |
| `Hair_0` | `Hair` | short fade / buzz |
| `Hair_1` | `Hair` | high-top / afro-ish volume |
| `Hair_2` | `Hair` | short twists / textured crop |
| (`hair` index 3 = bald → client hides all Hair_*) | | |
| `Beard` | `Hair` | optional, toggled by client |
| `Headband` | `Accent` | toggled |
| `ArmSleeve_R` | `Accent` | toggled |
| `KneeSleeve_L` | `Accent` | toggled |
| `Wristband_L`, `Wristband_R` | `Accent` | toggled |
The client clones materials per player and sets colours: Jersey/Shorts = team primary, JerseyTrim/
ShortsTrim = team secondary, Accent = team secondary or white, Skin from a palette, Hair dark.
Number/Name materials get a per-player CanvasTexture (transparent background) – so those materials
must be exported with alpha blend/mask (alpha mode BLEND or MASK) and UVs filling 0..1 upright when
viewed from outside.

Budget: ≤ 25k triangles total, ≤ 3 MB GLB. Realism target: proportions of a 2 m pro athlete
(long limbs, broad shoulders, narrow waist), sculpted-looking face (brow ridge, nose, lips, chin,
cheekbones, ears), defined muscles via geometry, smooth shading. Must look good from a broadcast
camera 15–20 m away and in close-up replays.

### Animation clips (glTF animations; exact names). IN-PLACE: `root` never translates; pelvis may
bob/crouch. Vertical jump height comes from the server (client offsets the whole model), so clips must
NOT bake the airborne height into the pelvis beyond small crouch/extension (±0.25 m).
| clip | loop | length s | semantics |
|---|---|---|---|
| `idle` | yes | 2.0 | relaxed stance, breathing |
| `idle_ball` | yes | 1.0 | triple-threat-ish stationary dribble, right hand, 2 bounces: ball top (in hand) at t=0, 0.5; on floor at 0.25, 0.75 |
| `run` | yes | 0.72 | jog matching 4.6 m/s |
| `sprint` | yes | 0.60 | sprint matching 7.1 m/s |
| `run_ball` | yes | 0.72 | jog while dribbling right hand, 2 bounces/loop (in hand t=0, 0.36) |
| `sprint_ball` | yes | 0.60 | speed dribble, 2 bounces/loop (in hand t=0, 0.30) |
| `defense` | yes | 1.2 | low defensive stance, active hands, in place |
| `defense_move` | yes | 0.5 | defensive shuffle steps (in place), arms wide |
| `jumpshot` | no | 1.1 | 0–0.15 dip, 0.15–0.50 rise bringing ball to set point above forehead; **set point at exactly 0.50** (client holds here while the meter fills); 0.50–0.58 release flick (ball leaves at 0.55); follow-through held to end |
| `layup` | no | 0.9 | one-leg take-off, right hand extends high; ball leaves at 0.55 |
| `dunk` | no | 1.0 | two-hand take-off, ball raised, slam at 0.60, hang on rim 0.60–0.85, drop |
| `alleyoop` | no | 1.0 | catch in the air at 0.35 (hands up), slam at 0.60 |
| `eurostep` | no | 0.7 | two exaggerated lateral gather steps carrying ball, ends ready to lay up |
| `crossover` | no | 0.35 | ball crosses right→left→right low, lateral lean |
| `spin` | no | 0.5 | 360° spin dribble (rotation on pelvis/root-children only, ends facing original direction) |
| `stepback` | no | 0.35 | hop backwards gathering ball into shooting pocket |
| `pass` | no | 0.4 | two-hand chest pass, ball leaves at 0.2 |
| `steal` | no | 0.4 | quick right-arm reach swipe, low |
| `block` | no | 0.9 | jump arms fully extended up, peak 0.4 |
| `rebound` | no | 0.9 | jump arms up, secure ball high at 0.45, chin it |
| `freethrow` | no | 1.6 | settle 0–0.6 (one bounce), set point 0.9, release 1.0, follow-through |
| `stumble` | no | 0.8 | ankle-break: legs give out, hand to floor, recover |
| `celebrate` | yes | 2.0 | chest pump / flex |
Export all actions (`export_animation_mode='ACTIONS'`, sampled), clip names exactly as above.

---------------------------------------------------------------------------------------------------
### 3. Arena assets (ARENA agent)
- `client/models/court.glb` – `Floor` (material `Wood`, baseColor + roughness textures, UV), `CourtLines`
  (`CourtLines`), `Paint` (material `Paint`, client tints with home team), `CenterLogo` (material
  `CenterLogo`, original "HH" mark), `Apron` (material `Apron`, client tints), `CourtText` (baseline/
  sideline "HARDWOOD HEAT" text, material `CourtText`). Court lines exactly as v1 (3pt r 6.75, corner 6.6,
  key 4.9 × 5.8, FT circle r 1.8, center circle r 1.8, restricted arc r 1.25, hash marks).
- `client/models/arena.glb` – lower + upper seating bowls (seat rows with individual seat shapes or a
  convincing seat-row profile), aisles/stairs, tunnels, courtside chairs, team benches, scorer's table
  (front panel material `TableLED`, UV 0..1), a continuous ribbon board ring on the fascia between bowls
  (material `RibbonBoard`, UV u 0..1 around the ring), centre-hung `Jumbotron` with 4 screens
  (material `JumboScreen`, each face UV 0..1 upright), ceiling truss + light fixtures (material
  `Fixture`, emissive), banners (original). Dark ceiling. Must not cover the court airspace below 18 m
  except the jumbotron (bottom ≥ 12 m).
- `client/models/crowd.glb` – fan meshes `Fan_0`, `Fan_1`, `Fan_2` (seated, varied body shapes/poses,
  ≤ 400 tris each), each a SINGLE mesh with vertex colours OR with 3 materials named `Shirt`,
  `Skin`, `Pants` (client builds one InstancedMesh per (fan, material) and sets per-instance colours).
  Seated pose origin at seat surface center, facing +Z in three (−Y in Blender) at rotation 0.
- `client/models/crowd_spots.json` – `[{ "x":..,"y":..,"z":..,"ry":..,"sec":"lower"|"upper"|"court" }]`
  4000–7000 spots, ry = three rotation.y so fans face the court centre.
- `client/models/hoop.glb` – origin = rim centre projected on the floor, backboard toward +x.
  Objects: `Backboard` (material `Glass`, alpha blend), `BoardFrame`, `Rim` (material `Rim`; object
  ORIGIN at the rim-to-backboard hinge so rotating about three's local Z bends the rim down for dunks),
  `Net` (material `Net`, real diamond-mesh net, with shape keys `swish` (net pulled down/narrowed) and
  `sway` (pushed toward −x), exported as morph targets), `Stanchion` (padded base + arm, material
  `Steel`/`Pad`; `Pad` is tinted by client), `BaseLED` (material `BaseLED`, emissive strip on stanchion
  base, UV 0..1), `ShotClock` housing on top of the backboard with `ShotClockFace` (material
  `ShotClockFace`, front+back faces UV 0..1 upright).
- `client/models/ball.glb` – `Ball` (material `BallLeather`, baseColor + normal map with pebbling and
  black channels), radius 0.12, origin at centre.
- Textures generated procedurally (numpy) and embedded; prefer JPEG for colour maps. Total arena-side
  assets ≤ 15 MB. Render preview PNGs to `blender/renders/` and inspect them.

---------------------------------------------------------------------------------------------------
### 4. `shared/constants.js` exports (SERVER agent; client relies on these names)
`COURT, RIM, BOARD, BALL_R, GRAVITY, PLAYER_GRAVITY, THREE_R, THREE_CORNER_Z, TICK_HZ, DT, SNAPSHOT_HZ,
METER_FRAMES, METER_SWEET, METER_PERFECT_W, FT_PERFECT_W, MOVE, QUARTERS, SHOT_CLOCK, TEAM_SIZE (=5),
TEAMS, ROLES, PSTATE, ACTIONS, BSTATE, BTN, attackX(side), isThree(x,z,hoopX), FT_LINE_X (=8.2)`
- `TEAMS`: ≥ 6 fictional franchises `{ key, city, name, short, primary, secondary, accent, court }`
  (`court` = paint colour). E.g. Night Owls, Solar Flares, … invent; avoid any real team name.
- `ROLES`: 5 entries PG, SG, SF, PF, C `{ role, height }`.
- `PSTATE = ['free','shoot','drive','recover','move','stumble','ft','inbound']`
- `ACTIONS = ['none','jumpshot','layup','dunk','alleyoop','eurostep','crossover','spin','stepback',
   'pass','steal','block','rebound','freethrow','celebrate']`
- `BSTATE = ['held','shot','pass','loose','dead']`
- `BTN = { sprint:1, shoot:2, pass:4, steal:8, switch:16, cross:32, spin:64, lob:128, icon1:256, icon2:512,
   icon3:1024, icon4:2048, post:4096 }`

### 5. Protocol (JSON over WebSocket, same port as HTTP)
Client → server
- `{t:'join', name, room, team:'auto'|0|1, lock:bool, settings:{home:teamIdx, away:teamIdx, quarter:secs, difficulty:0..3}}`
  settings only applied by the FIRST human creating the room.
- `{t:'in', s:seq, mx, mz, b:bits}` one per 60 Hz frame (bits = BTN). Camera-relative already resolved to world.
- `{t:'ping', c}` → `{t:'pong', c}`
Server → client
- `{t:'welcome', you:playerId|null, room, settings:{home, away, quarter, difficulty}}`
- `{t:'control', you:playerId}` — your seat moved to another body (switch / pass-follow). Client
  resets prediction to that body.
- `{t:'roster', teams:[homeIdx, awayIdx], players:[{id, side, slot, name, human, ctrl:bool, role, number,
   height, skin:0-4, hair:0-3, beard:bool, acc:bitmask(1 headband,2 armsleeve,4 kneesleeve,8 wristbands),
   ratings:{ovr,three,mid,close,dunk,speed,def,reb}}]}`
- `{t:'s', k:tick, c:clock, sc:shotClock, q, ph:'pregame'|'play'|'ft'|'break'|'final', pt:phaseTimer,
   s:[home,away], po:possessionSide, tf:[teamFoulsHome, teamFoulsAway],
   b:[x,y,z,bstate,ownerId,vx,vy,vz],
   p:[[id,x,z,y,vx,vz,facing,pstate,stamina,shootHold,lastSeq,actionU,actionIdx], ...10]}`
  `actionU` 0..1 progress of the current timed action, `actionIdx` index into ACTIONS.
  `lastSeq` = last input seq the server applied for whichever seat controls that body.
- `{t:'stats', players:{[id]:[pts,reb,ast,stl,blk,fgm,fga,tpm,tpa,ftm,fta,pf,min]}}` ≤ 1 Hz, on change.
- `{t:'ev', k, ...}` events:
  `score{team,pts,by,ast,swish,kind,hx,andOne}` `release{id,label,m,perfect,prob,three,ft}`
  `block{id,shooter}` `steal{id,from,pick}` `swipe{id}` `rim{v,hx}` `board{hx}` `bounce{v}`
  `turnover{reason,team}` `tip` `buzzer{q}` `final{score,winner}` `rebound{id,offensive}`
  `join{name,team}` `leave{name}` `drive{id,kind}` `pass{from,to,lob}` `gather{id}`
  `foul{id,on,kind:'shooting'|'reach'|'blocking',fts}` `ftstart{id,n,of}` `ftresult{id,make,n,of}`
  `ankle{id,by}` `alleyoop{from,to}` `control{id,name}` `move{id,kind}` (crossover/spin/stepback)

### 6. Gameplay rules (SERVER)
5v5 full court, 4 quarters (room setting, default 3:00) + 1:00 OT, 24 s shot clock (reset to 14 on
offensive rebound off the rim), shooting fouls (2/3 FTs, and-one), reach-in fouls (side inbound,
2 FTs in the bonus after 5 team fouls/quarter), free-throw sequence (`ph:'ft'`, shooter at FT line,
others on lane spots, human uses shot meter with wider window FT_PERFECT_W), out of bounds,
backcourt not required. Moves: crossover (X), spin (V), step-back (shoot while moving away from
hoop), eurostep (shoot near rim with lateral stick), layup / dunk (+sprint) / alley-oop (lob R to a
teammate near/cutting to the rim → he catches in air and finishes), icon pass (1–4 → teammates in
slot order skipping yourself), directional pass (E), steal (F), block/rebound jump (Space on D),
switch player on defense (Q → teammate nearest the ball not controlled by a human), pass-follow
control on offense unless the human chose `lock`. Ankle-breakers: crossover/spin vs a close defender
can make him `stumble` (0.8 s). Ratings drive shot %, speed, steal/block chances. Bots: 5-out motion
offense with spacing, cuts, pick-and-roll by the C, help defense, rebounding/box-outs; difficulty 0–3
scales release noise, reaction, steal aggression. Box score tracking. Seats: up to 10 humans per room,
extra joiners spectate.

### 7. Client module boundary (CLIENT-RENDER ↔ CLIENT-UI)
`client/ui/hud.js` default-exports `createHud(opts)` where `opts = { TEAMS, sfx }` and returns:
```
showLobby(defaults, onJoin)     // defaults:{name, room, team, lock, home, away, quarter, difficulty, gfx}
                                 // onJoin(opts) with same keys; hud hides lobby itself
setRoom(room, meId)              // after welcome
setRoster(roster)                // roster message object
setStats(statsMsg)               // stats message object
event(e)                          // every ev message (already time-delayed by the renderer); toasts, feed, commentary, sounds
update(snapshot, ctx)            // every frame. ctx = { meId, project(x,y,z)->{x,y,vis}, bodies: Map(id->{x,y,z,height}),
                                 //   stamina, meter:{active, frames, flashT, label, good, ft} }
setPing(ms)  setCamLabel(text)  setGfxLabel(text)
showBoxScore(bool)               // held Tab
setReplay(active:boolean)        // shows REPLAY bug, hides gameplay HUD
showIntro(lineups|null)          // pregame starting-five cards: {home:[players], away:[players]}; null hides
toast(big, sub, color)          // generic
```
`client/audio.js` default-exports `class Sfx` with: `init()`, `bounce(v)`, `swish()`, `rim(v)`, `board()`,
`buzzer()`, `whistle()`, `cheer(intensity)`, `swipe()`, `perfect()`, `squeak()`, `dunk()`, `crowdAmbience(level 0..1)`
(continuous murmur loop), `announce(text)` (speechSynthesis commentary, toggle via `setAnnouncer(bool)`).
The UI owns the DOM inside `<div id="ui">`; the renderer owns `<div id="game">` (canvas). `index.html`
contains both divs, the import map, and loads `/main.js` as a module. Keyboard: renderer owns gameplay
keys (WASD/arrows, Shift, Space, E, F, Q, X, V, R, 1-4, C camera, G graphics preset, Tab box score,
Escape skip replay); UI owns H help and M announcer toggle and must ignore keys while an input is focused.

### 8. v3 wire (Wave 0)
Supersedes the input bits and the player row of §4–§5. `docs/V3_DESIGN.md` §5 is the full v3 contract;
this section is what is live after Wave 0.

**Input** `{t:'in', s, mx, mz, rx, rz, b}`. `b` = `PAD` bits, masked with `PAD_MASK` (0x3fff):
`sprint 1, shoot 2 (West), pass 4 (South), bounce 8 (East), lob 16 (North), lt 32, lb 64, rb 128,
icon1..4 256..2048, hack 4096, spin 8192`. `rx/rz` = Handle Stick in world space, clamped to [-1, 1].
In Wave 0 the server reads the stick as a flick: armed while |rs| < 0.3, one crossover when |rs| ≥ 0.85
(direction from the move stick, as v2). Clients send a 3-frame unit pulse; raw stick streaming starts
in Wave 1. `BTN` is deprecated (kept in constants.js for old code).

Server dispatch (Wave 0, v2 behaviour): with the ball West = shoot, icon = icon pass (lob while North
held), North = lob pass, South = pass, `spin` = spin, flick = crossover. Off the ball North = jump; West =
swipe on defence, jump on offence; South = switch man on defence. Shoot hold/release and the free-throw
meter use West. `lt` = post. The v2 keys are translated by the client at press time (latched until release):

| Key / pad | v2 action | PAD sent |
|---|---|---|
| Space / X | shoot / jump | `shoot` with the ball or on offence, else `lob` |
| F / B | steal | `shoot` on defence |
| E / A | pass | `pass` with the ball or on offence |
| Q / LB | switch | `pass` on defence |
| R / Y | lob | `lob` with the ball |
| X / RS sideways | crossover | rx/rz pulse with the ball |
| V / RS vertical | spin | `spin` |
| Z / LT | post | `lt` |
| Shift / RT | sprint | `sprint` |
| 1-4 / RB+face | icon pass | `icon1..4` |

**Player row v3** (`s.p[i]`, 18 fields, `ROW` indices; encode with `encodeRow`, read with `decodeRow`):
`[id, x, z, y, vx, vz, facing, pstate, gas (2dp, 0..1), shotMs (int, ms of shoot hold), lastSeq,
animU (3dp), animKey (ANIM_KEYS index), flags (FLAG bits), animSeq (0..255, bumps per new action),
burst (0..3), energy (0..100), actSeq (input seq that started the action)]`. Ids, positions and facing
keep their v2 indices (0..6). `decodeRow` also reads a v2 13-field row. In Wave 0 `animKey` is derived
from the v2 action with `animKeyFor`, `gas` = v2 stamina, `burst` = 3 and `energy` = 100; flags set:
`side, post, screen, gas, tired, help, airContest`. `v2ActionOf(animKey)` maps back to a v2 action
name for renderers that still pick v2 clips. Frames = round(shotMs · 0.06).

**Settings / join.** `difficulty` = Mindset tier 0..5 (`TIERS`: Walk-On, JV, Varsity (default 2),
Starter, All-League, Legend). A join without `prefs` is a v2 client: its 0..3 difficulty maps to tiers
`[0, 1, 2, 4]` (`LEGACY_DIFFICULTY_TIER`). `quarter` default 300 s. `seed` (integer) seeds the room RNG
and is honoured only when the server runs with `AI_TEST=1`. `welcome.settings` echoes
`{home, away, quarter, difficulty}`. `join.prefs` / `{t:'prefs', ...}` are stored per seat
(`meter, stickShot, stanceAssist, holdAssist, autoSwap, reel, scenes`).

**Events added:** `ask{id, kind}`, `call{side, name, family}` (AI hooks; no client UI yet).

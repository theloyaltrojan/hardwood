# NBA 2K Camera and Presentation Reference (for Hardwood Heat)

Scope: NBA 2K (the video game) only, with the focus on NBA 2K25 (2024) and NBA 2K26 (2025). Where the only source I could find covers an older or newer edition (2K23, 2K24, 2K27), it says so. This is a spec input. It covers how 2K *behaves* and what information it shows. It does not describe or copy 2K's art, meter shapes, menu layouts, branding or trademarked feature names. Every "Our version" uses an original name.

Number tags:
- **SOURCED**: stated by the cited URL.
- **ESTIMATED**: my engineering estimate, either inferred from how 2K behaves or picked as a sensible default. Tune these in playtests.

Source quality: 2K publishes almost no hard camera numbers (no FOV, distances or millisecond values). Official courtside reports describe features, not parameters. The menu option names and ranges below come from consistent third-party settings guides. The geometry numbers are mine.

---

## 1. Default gameplay camera

### How it works in NBA 2K
- The shipped default is the **"2K" camera**, often called "2K Cam". It is also the angle most competitive and esports players use. SOURCED: https://hoopsgamers.com/nba-2k23-guide-best-camera-angle-pros-cons-change-mycareer-sesttings-more ; https://www.nba2klab.com/nba2k-best-camera-settings (2K27 page, which says nearly all online 2K content is played on it).
- Viewpoint: an elevated, wide view that stays close enough to the action to read the defense, passing lanes, rebound and ball trajectories, and how far away each defender is. Weaknesses: you see less of the baseline, and some players find the possession flip annoying. SOURCED: same two URLs.
- Geometry (inferred from footage, not published): the camera sits off-court on the near sideline. It is yawed toward the basket the ball handler is attacking, so the offense moves "up and into" the screen and the attacked rim is in the upper part of the frame. Because the view is oriented to the attacking direction, it has to turn around when possession changes. That turn is the **flip**. ESTIMATED.
- The **flip** happens on a change of possession when Auto Flip is On. While it happens there is roughly **0.5 s** where the action is hard to read. SOURCED (≈half a second): https://www.nba2klab.com/nba2k-best-camera-settings.
- Flip direction comes from game state, and it has had bugs. NBA 2K25 patch 2.0 fixed a case where the 2K camera flip misread the direction of play after a turnover that came straight after a rebound. SOURCED: https://comicbook.com/gaming/news/nba-2k25-patch-notes-season-2/ (also listed on https://nba.2k.com/2k25/patch-updates/). Takeaway: drive the flip from *possession team plus that team's attack basket*. Never drive it from ball velocity or the last pass direction.
- NBA 2K26: full-court dribbling in the practice court (MyCOURT) does **not** flip the camera. SOURCED: https://www.nba2klab.com/nba-2k26-mike-wang-faqs.
- NBA 2K26: the court floor's wood-grain contrast is tuned differently for high and low camera views. SOURCED: https://nba.2k.com/2k26/courtside-report/presentation/. This is a rendering note, not a camera behaviour.
- **Half court:** the camera mostly frames the ball side of the half court. It pans laterally to follow the ball and keeps the rim plus most of the arc in view. ESTIMATED.
- **Fast break:** the camera follows the ball up the floor with lag (smoothing). The flip happens during the first ~0.5 s of the break, which is exactly when the outlet pass happens. That is the most common complaint about the 2K Cam. In 2K, the fast-break "camera cut" is a separate optional system (see §5). ESTIMATED, apart from the 0.5 s flip window.

### Camera settings exposed to the player (per camera angle; each angle stores its own values)
| Setting | Range / options | What it does | Tag |
|---|---|---|---|
| Zoom | 1–10 (some guides quote 0). Higher means closer | Distance or framing of the camera | SOURCED range 1–10: hoopsgamers 2K23 guide above |
| Height | 1–10 | Camera elevation | SOURCED, same |
| Key Zoom | On/Off | Pushes in when the ball is in the paint | SOURCED, same |
| Rev Angle | On/Off | Mirrors the camera to the opposite side of the court | SOURCED, same |
| Auto Flip | On/Off | Flips the camera on a change of possession | SOURCED, same |
| Fix Height | On/Off | Keeps the camera height fixed instead of following the ball's height (lobs, shot arcs) | SOURCED, same |
| Flip style | Spin / Cut | Visual style of the flip: rotate around the court, or hard cut | SOURCED, same |
| Reset to Default | action | Restores that angle's defaults | SOURCED, same |

- Defaults: I could not find official numbers. The 2K23 guide says most competitive players simply use the default 2K Cam, with no values given. ESTIMATED defaults: Zoom 5, Height 5, Key Zoom Off, Rev Angle Off, Auto Flip On, Fix Height Off, Flip Style Spin.
- Each angle has separate offense and defense views. SOURCED (2K27 page): https://www.nba2klab.com/nba2k-best-camera-settings.
- Settings menu: pause, then Camera, then L1/R1 (LB/RB) to cycle angles, adjust, back out, and confirm saving for all modes. In the online hub modes (Park / Rec / Pro-Am) you press **D-pad Right** in-game for a reduced camera overlay where you can cycle angles but cannot edit the full settings. SOURCED (2K27 page): https://www.nba2klab.com/nba2k-best-camera-settings. In 2K25, changes made in single-player modes did not carry into The City. SOURCED: https://jamtest.dexerto.com/nba-2k/nba-2k25-best-camera-settings-how-to-change-it-2891751 (search-summary level). The 2K27 guides say a profile saved in MyCAREER now carries into Park, Rec and Pro-Am.

### Our version: **"CourtSight" camera** (default)
Settings use our own names: **Distance** (0–10), **Elevation** (0–10), **Paint Push-In** (on/off), **Mirror Side** (on/off), **Possession Swap** (on/off), **Lock Elevation** (on/off), **Swap Style** (Swing / Snap).

Implementation spec (court is 28.65 m × 15.24 m; rim at 3.05 m; all ESTIMATED):
- Rig = target point + yaw + pitch + distance + FOV.
  - `target` = ball position projected to the floor, blended toward the attacked rim: `target = lerp(ballXZ, rimXZ, 0.25)`, with Y fixed at 1.2 m. Ball height is ignored unless Lock Elevation is off, in which case add `0.3 × max(0, ballY − 2.5)`.
  - `yaw`: 35° rotated from pure-sideline toward the attacked basket (0° would be broadcast-perpendicular). The sign is set by the attack direction and flipped by Mirror Side.
  - `pitch`: `lerp(18°, 42°, Elevation/10)` downward. Default Elevation 5 gives about 30°.
  - `distance` from target: `lerp(26 m, 12 m, Distance/10)`. Default Distance 5 gives about 19 m.
  - Vertical FOV 40°, fixed. Use distance for zoom rather than FOV so the perspective stays stable.
- Follow smoothing: critically damped spring on target position. Lateral (sideline-to-sideline) half-life 0.18 s. Lengthwise (baseline-to-baseline) half-life 0.12 s, so fast breaks don't drift off-screen. Cap target speed at 12 m/s to hide ball-snap on passes.
- Look-ahead: offset the target 1.5 m along the ball handler's velocity, clamped to 2.5 m, in transition only (ball past half court within 4 s of a possession change).
- Paint Push-In: when the ball is inside the lane rectangle (4.88 m × 5.79 m), ease the distance down by 15% over 0.4 s, and ease it back out over 0.6 s after the ball leaves.
- Possession Swap (flip):
  - Trigger on the *possession state change* event (defensive rebound secured, steal, made basket inbound, violation). Never trigger on ball direction.
  - Add a 0.15 s grace delay so a loose-ball tip back to the offense doesn't flip twice. Cancel the swap if possession reverts within the grace window.
  - Swing style: rotate yaw around the court centre over 0.55 s with ease-in-out, keeping the target tracked. Snap style: hard cut on the next frame plus a 0.1 s crossfade.
  - Defense view: same rig, but `target` blends toward your assigned man (weight 0.3) instead of the rim.
  - No swap in practice or free-roam modes with Possession Swap forced off, matching the 2K26 practice-court behaviour.
- Settings are stored per camera *and* per offense/defense, with one shared profile for all modes (the newer 2K behaviour).

---

## 2. Other camera angles and what competitive players use

### In NBA 2K
Angle list seen across 2K23–2K27 menus. The exact list varies by edition. SOURCED: https://www.nba2klab.com/nba2k-best-camera-settings ; hoopsgamers 2K23 guide.
| 2K angle | Description | Pros / cons |
|---|---|---|
| 2K (default) | Elevated wide side view, flips on possession | Best for reads and rebounding; flip is disorienting |
| 2K Low | Same idea as 2K, closer and lower | Easier to read jump-shot release cues; less view of long passing lanes |
| 2K Legacy | Older version of the 2K cam | Not described in any source I found |
| 2K Wire | Newer variant (2K27 list) | Not described |
| Broadcast / Broadcast Zoom / Broadcast Stadium | TV-style fixed sideline; zoom variant is farther out | Good for baseline drives and shot cues; poor for defensive rotation and down-court view |
| High | Zoomed-out, near bird's-eye | Good for spacing and gaps; feels distant |
| Skybox / Nosebleed | Very far broadcast-style | Wide east-west view; weak in transition |
| Drive | Close, follows the ball, feels first-person | Distracting motion on passes; slow flip |
| On-Court / Courtside / Side | Low and close | Good for post play against AI; poor team view |
| Rail | Cinematic tracking rail | Looks good; poor down-court view |
| Baseline, Lower Bowl, Shot Clock, Director's Cut, Parametric | Novelty or dynamic views; Parametric shifts between views and has no auto flip | Mostly for style or replays |

Settings that guides recommend (SOURCED as recommendations, not as 2K defaults):
| Edition | Angle | Zoom | Height | Key Zoom | Rev | Auto Flip | Fix Height | Source |
|---|---|---|---|---|---|---|---|---|
| 2K23 | 2K | 1 | 4 | Off | Off | Off | On (Spin) | https://segmentnext.com/nba-2k23-camera-angles |
| 2K25 | 2K Low | 5 | 7 | Off | Off | On | Off (Spin) | dexerto 2K25 guide (URL above) |
| 2K25 | 2K | 10 | 10 | Off | – | – | – | https://deltiasgaming.com/?p=68029 (search summary) |
| 2K26 | 2K | 5 | 10 | Off | Off | On | Off | https://noobfeed.com/articles/nba-2k26-camera-control-gameplay-settings |
| 2K26 (NBA games) | Drive | 2 | 8 | Off | Off | On | Off | operationsports 2K26 best settings (search summary) |
| 2K27 | 2K | 1 | 10 | Off | Off | On | On | https://noobfeed.com/articles/nba-2k27-camera-gameplay-settings |

The consistent pattern is **high Height (7–10), Key Zoom Off, Rev Off, Auto Flip On**. Zoom splits between "wide" (1) and "mid" (5). I found no published settings from named 2K League pros.

Related toggles: **Camera Shake** (On/Off; jolts on dunks, blocks and collisions). Most competitive guides turn it Off. SOURCED: noobfeed 2K26 URL above; https://www.oneesports.gg/nba2k/nba-2k25-best-settings-video-controller/.

### Our version
Ship 5 angles, all built on the same rig with different parameters (all ESTIMATED):
| Our name | Based on | Yaw | Pitch | Distance | Possession swap |
|---|---|---|---|---|---|
| **CourtSight** (default) | 2K | 35° | 30° | 19 m | Yes |
| **CourtSight Tight** | 2K Low | 30° | 24° | 14 m | Yes |
| **Sideline TV** | Broadcast | 0° (perpendicular, centred on half court + ball x-offset) | 20° | 24 m | No |
| **Rafters** | High/Skybox | 0° | 55° | 30 m | No |
| **Ride-Along** | Drive | 70° (behind the ball handler) | 14° | 8 m | Yes |

Also add a **Screen Jolt** toggle (camera shake, default On, 2–4 cm amplitude, 0.25 s decay, only on dunks, blocks and charges).

---

## 3. Situational camera behaviour and cuts

### In NBA 2K
- **Highlight Play Camera Cuts** (On/Off). Big plays trigger cinematic cuts. A user report says it cuts on perfect-release threes and open-court fast breaks, though fast-break cuts are rare. SOURCED: hoopsgamers 2K23 settings guide https://hoopsgamers.com/nba-2k23-general-settings-explained-recommendations ; Operation Sports thread summary https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/939461-highlight-setting.
- Some moves (finishers, signature moves) still cut even with cuts turned Off. 2K support acknowledged this. SOURCED: https://support.2k.com/hc/ar/community/posts/27112780650643-Turning-Off-Camera-Cuts-Doesn-t-Work.
- **After Basket Camera Cuts**: Never / Occasionally / Often. These are close-ups of players after a score. SOURCED: hoopsgamers 2K23 settings guide. Competitive recommendation: Never. SOURCED: oneesports 2K25 guide.
- In NBA 2K26, patches removed *long camera cuts that blocked play on possession changes* in Pro-Am (v1.3) and on 3v3 sideline inbounds (v2.0), and fixed obstructed Broadcast and High views in The REC. SOURCED: https://www.operationsports.com/nba-2k26-update-1-3-available-today-patch-notes ; https://www.destructoid.com/nba-2k26-v2-0-patch-notes/. Lesson: **cuts must never overlap live control**.
- Free throws switch to a dedicated shooter-facing camera. Inbounds and dead balls use broadcast-style shots. ESTIMATED from play experience; no source found.

### Our version: **"Moment Cuts"**
- Options: **Big-Play Cuts** (On/Off, default On offline and Off online) and **Post-Score Close-ups** (Never/Sometimes/Often, default Sometimes offline and Never online).
- Hard rule: a cut may only start when the ball is dead, or during the first 0.6 s after a made basket while the inbounder has not yet received the ball. A cut must hand control back at least 0.3 s before the inbound pass can be made. Any input from the player skips it immediately. ESTIMATED.
- Big-Play triggers (ESTIMATED): perfect-release three, dunk in transition, block that sends the ball out of bounds, and buzzer-beater. Probability 0.6 on a trigger and 1.0 for buzzer-beaters. Cooldown 45 s of game clock between cuts.
- Free-throw camera: behind and to the side of the shooter at 3.5 m height, 7 m back, aimed at the rim. Blend in 0.4 s after the whistle cutscene.

---

## 4. On-court indicators

### In NBA 2K
- **Player indicator** (the marker under the controlled player). Customize HUD has Visibility, Graphic, Color and Size. The ring shape can be changed. SOURCED: https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more (2K26-era).
- **Ball Handler Text**: None / Name / Number & Position, shown with the indicator. **Gameplay Indicators** On/Off. SOURCED: hoopsgamers 2K23 settings guide.
- **Turbo and fatigue indicators** sit on the floor near the player. Guides recommend Visible, on the floor, medium size. SOURCED: https://games.gg/nba-2k26/guides/nba-2k26-settings-guide-optimize-your-controls-for-competitive-play. An "exhausted" icon tells you to sub or take a timeout. Players get **3 adrenaline boosts per offensive possession**, and once all 3 are spent the player is less explosive. SOURCED: hoopsgamers indicators page.
- **Icon passing**: hold R1/RB and teammates show their face-button icons. Press one to pass to that player. Flicking the left stick right after makes it an **icon lead pass**. Older pass-type control: tap the icon for a normal pass, hold for a lob, double-tap for a bounce. SOURCED: https://www.magicgameworld.com/nba-2k26-how-do-i-do-an-icon-pass/ ; https://nba2kw.com/nba-2k24-tips-how-to-icon-pass. L1 plus an icon issues off-ball commands (post up, cut, receive screen). SOURCED: hoopsgamers indicators page. Settings: Player Icons On/Off, Icon Lead Passing On/Off. SOURCED: oneesports 2K25 guide.
- **Defensive indicators**: a *Shading Indicator* (shade left/right/straight-up with the left stick) and a *Who-to-Guard* arrow pointing to your matchup or spot. SOURCED: hoopsgamers indicators page; oneesports 2K25 guide.
- **Play diagrams (PlayVision in 2K)**: start-location marker, move line ending at the destination, pass line, screen line ending in a "T", a pass icon above the receiver, a screener icon, and a shoot prompt on the floor. Display options include Full display and Show-all play messages. SOURCED: hoopsgamers indicators page; oneesports 2K25 guide. **Pick & Roll Overlay** On/Off. SOURCED: same.
- **Player ability badges over heads**: a star for an elite player (shown on offense, defense, or both), plus dunker and shooter icons. Hold L1 to view abilities. SOURCED: hoopsgamers indicators page.
- **Rebound timing indicator** (new in NBA 2K26): a brief green flash under the player's feet on a well-timed rebound jump. Higher rebounding ratings make the timing easier. Missing the timing can still win the rebound. SOURCED: https://nba.2k.com/2k26/courtside-report/gameplay/ ; https://www.nba2klab.com/nba-2k26-mike-wang-faqs.
- **On-court shot clock**: Off / Last 10 Seconds / Full 24 Seconds. Competitive guides use the last 10 s. SOURCED: hoopsgamers 2K23 settings guide; oneesports 2K25 guide.

### Our version
- **Footprint Marker**: a ground decal under the controlled player. Options: visibility, shape set (our own art), colour, size 70–130% (default 100%). It carries **Burst pips** (our sprint-boost charges: 3 per possession) and a thin **Gas arc** (fatigue) that fades in only when below 60% or when bursting. Name text: None/Name/Number+Pos (default Name). ESTIMATED.
- **Callsign Passing**: hold the modifier and, within 80 ms, show button glyphs above the 4 teammates. Glyph assignment is fixed by lineup slot (not by court position) so it stays stable. Tap = chest/bounce by distance (bounce if a defender's hands are in the lane), hold > 180 ms = lob, double-tap within 250 ms = bounce. Stick flick within 200 ms after release = lead pass toward the flick direction, 3 m ahead. ESTIMATED.
- **Lean Indicator** (shading) and **Assignment Pointer** (who-to-guard): on by default for Rookie and Pro, off for Elite and up.
- **Play Lines**: our play-diagram overlay, with move/screen/pass lines and the receiver marker. It fades 1.0 s after the play's final action.
- **Board Timing Flash**: a 150 ms ground flash on a good rebound jump. Rating-scaled window: 120 ms at a 25 rating up to 260 ms at 99. ESTIMATED.
- **Shot Clock Overhead**: Off / Last 10 / Full (default Last 10), drawn above the rim.

---

## 5. Shot feedback after a shot

### In NBA 2K
- **Shot meter visibility** is set separately for jump shots, layups and free throws. Competitive players turn the jump-shot meter **Off** because a hidden meter **slightly enlarges the green window** (2K26; it applies to the layup meter too). SOURCED: https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; oneesports 2K25 guide.
- **Shot Timing Visual Cue** (introduced in 2K24): Jump / Set Point / Push / Release. 2K25 let jumpshot-creator users put the cue at any point in the motion. SOURCED: https://nba.2k.com/2k25/courtside-report/gameplay/.
- **Shot Feedback**:
  - 2K23 options: All Shots / Off / User Only / Free Throws Only. SOURCED: hoopsgamers 2K23 settings guide.
  - 2K25: Visibility (All Shots, etc.) plus sub-toggles for **Distance, Timing, Free Throw Chance, Coverage**. The default is a simple timing pop-up. SOURCED: oneesports 2K25 guide; operationsports 2K25 visual-cue article (search summary).
  - 2K26: **Simple** vs **All Shots** (full). Full feedback brings back **defensive coverage percentages**. Feedback is dynamic, based on shooter ratings, coverage, and timing (or tempo for stick shooting). SOURCED: https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; https://games.gg/nba-2k26/guides/nba-2k26-settings-guide-optimize-your-controls-for-competitive-play.
  - Timing grades are shown as text grades from very early to excellent to very late. The exact label set is not confirmed in sources. ESTIMATED.
- **Perfect release celebration + SFX**: Visibility, Graphic, Placement (e.g. above the player) and Sound Effect. SOURCED: oneesports 2K25 guide; games.gg 2K26 guide.
- **Version change, 2K25 → 2K26**:
  - 2K26 made green-or-miss universal. On higher difficulties only "greened" shots go in. Anywhere inside the green window is a make. 2K25 used a pure centre with RNG falloff toward the edges.
  - Below Pro difficulty, "white" (non-green) makes are still possible.
  - Windows are tighter in competitive modes.
  - Three 2K25 meter styles do not display the green window in 2K26.
  - SOURCED: https://nba.2k.com/2k26/courtside-report/gameplay/ ; https://www.nba2klab.com/nba-2k26-mike-wang-faqs.
- 2K26 game speed is about 10% faster than earlier titles. SOURCED: nba2klab Mike Wang FAQ. This matters for camera follow speed.

### Our version: **"Release Readout"**
- Shows for 1.4 s, anchored above the shooter's head in screen space, starting 120 ms after release. ESTIMATED.
- Line 1 is the timing grade on a 5-step scale: Way Early / Early / **Pure** / Late / Way Late. Line 2 (full mode) shows coverage % (0–100, where 100 is fully smothered), shot distance in ft, and make chance for free throws.
- Modes: Off / Mine Only / Simple (grade only, default) / Full.
- **Splash Flash** (our perfect-release celebration): a 0.6 s burst over the rim plus a sound sting. Players pick from our own effect set. The sting plays on release, before the ball lands, which is the signature feel of a perfect release.
- Hidden-meter bonus: +8% window width when the meter is off. ESTIMATED; it mirrors the SOURCED 2K26 "slightly enlarges" behaviour.

---

## 6. Teammate grade (career / single-player-character modes)

### In NBA 2K
- A letter grade (A+ down to F) is shown in the **top-right** during play, with suggestions for raising it. SOURCED: escapist 2K25 guide (search summary).
- Positive events: made shots, good shot selection or release, assists and passes leading to scores or fouls, screens, spacing, drawn fouls, rebounds and boxouts, steals, blocks, contests, drawn charges, forced turnovers.
- Negative events: bad shot selection, turnovers, holding the ball too long, leaving your assignment, bad gambles on steals or blocks, bad transition defense, getting dunked on, excess fouls, calling for the ball too much.
- SOURCED (list, no point values): https://hoopsgamers.com/nba-2k-teammate-grade-mypoints-how-to-get-a-full-list-tips-more (2K26).
- Point values aren't published. An old (2K20) guide says a turnover the opponent converts costs about a 4-point swing. SOURCED: search summary, 2K20 era. Feedback is shown as short text pop-ups (e.g. "+ Good Screen"). ESTIMATED wording.
- Grade also feeds the post-game reward/XP. Longer quarters give more grading events.

### Our version: **"Court IQ"**
- Hidden score starts at 50 (shown as C+).
- Bands: A+ ≥ 95, A ≥ 88, A− ≥ 82, B+ ≥ 76, B ≥ 70, B− ≥ 64, C+ ≥ 50, C ≥ 44, D ≥ 32, else F.
- Events (ESTIMATED):

| Event | Points |
|---|---|
| Assist | +1.5 |
| Screen leading to a score | +1.0 |
| Contest forcing a miss | +1.0 |
| Steal | +1.5 |
| Good shot made | +1.0 |
| Bad shot attempt (heavily contested, early clock) | −1.5 |
| Turnover | −2.0 |
| Turnover converted by the opponent | −2.0 extra |
| Left man, he scored | −2.5 |
| Ball hog (held > 6 s without action) | −0.5 |

- Normalise the per-quarter impact by quarter length.
- The grade chip sits in the top-right. Event toasts slide in under it for 1.8 s, max 2 stacked.

---

## 7. Replays

### In NBA 2K
- **Action Replays**: Never / Occasionally / Often. This sets how often automatic in-game replays play after big plays. Competitive and career guides recommend Never. SOURCED: hoopsgamers 2K23 settings guide; oneesports 2K25; games.gg 2K26.
- NBA 2K26 NBA Cup games use a **360° "matrix" orbit camera** for replays of highlight moments. SOURCED: https://nba.2k.com/2k26/courtside-report/presentation/.
- Manual tools: Instant Replay (scrub and free camera), Photo Moments and Highlight Builder. 2K26 added saveable filter presets and cinematic looks. SOURCED: same.
- Replay length and trigger list: not published. From observation, replays run about 4–8 s of game time, are often in slow motion, play at dead balls, and use 2–3 angle changes. ESTIMATED.
- The halftime show reuses first-half highlights (see §8).

### Our version: **"Rewind Reel"**
- Setting: Off / Sometimes / Often (default Sometimes offline, Off online).
- Buffer: keep a ring buffer of the last 12 s of full skeletal and ball state at 30 Hz. Replays render from the buffer, not from video.
- Triggers and probabilities (Sometimes / Often), all ESTIMATED:

| Trigger | Sometimes | Often |
|---|---|---|
| Poster dunk | 0.7 | 1.0 |
| Block | 0.4 | 0.8 |
| Deep three (≥ 28 ft) make | 0.3 | 0.6 |
| And-one | 0.5 | 0.9 |
| Buzzer-beater | 1.0 | 1.0 |

- Only play at a dead ball or a timeout, never during live play. Max one replay per dead ball.
- Clip = event time −3.5 s to +1.5 s. Angle sequence: (1) CourtSight at 1.0×, then (2) a low baseline angle at 0.5× for the last 2 s.
- **Orbit Replay**: a 360° orbit at a 6 m radius around the play over 3 s, for showcase games only (finals, tournament).
- Skip with any button. Show a small "REPLAY" tag, our own style.

---

## 8. Cutscenes and game flow

### In NBA 2K
Pregame (2K26 additions SOURCED: https://nba.2k.com/2k26/courtside-report/presentation/ ; https://blog.playstation.com/2025/08/06/nba-2k26-captures-authentic-nba-presentation-with-new-improvements/):
1. Arena establishing shots, with team-specific light shows or team-colour court lighting. Teams with pyrotechnics leave a thin haze that fades as the game starts.
2. Shootaround: players and trainers drilling (new animations in 2K26).
3. Mascots, hype crews and anthem singers. 2K26 recorded new US and Canadian anthems.
4. Starting lineup introductions by the arena PA announcer, with light shows from fans' LED wristbands.
5. Tip-off.

- In 2K26, award ceremonies (7 regular-season awards) and championship banner raisings appear in franchise/career pregames, at the winner's first home game afterward. SOURCED: same URLs. Game Informer reports a conflicting "first game of next season" timing: https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements.

Timeouts, challenges and quarter ends (SOURCED, 2K26 report):
- Bench huddles with coaches drawing plays.
- Substitutions shown.
- Entertainers, dancers and mascots on the floor.
- Some players argue foul calls with officials.

Halftime:
- The broadcast studio crew does a desk segment with highlights. In 2K25 this was the TNT studio crew. A user forum post describes it as a full halftime show with highlight reactions. Anecdotal: https://forums.ea.com/discussions/madden-nfl-26-general-discussion-en/halftime-panel-sideline-reporting-and-real-dialogue-%E2%80%93-like-nba-2k25-does-it/12220277.
- A 2K25 review flags that the licensing for that crew was ending: https://hardcoregamer.com/nba-2k25-review/.
- I found no source on the 2K26 halftime content.

Playoffs and specials (SOURCED, Game Informer):
- Custom graphics packages and bracket overlays.
- Playoff shirts on seats.
- NBA Cup overlays showing group standings and points needed to advance.

Postgame:
- Final-buzzer celebration.
- Player-of-the-game stat card.
- Box score and grades.
- ESTIMATED from play experience; no current source found.

Skip behaviour: almost every non-gameplay scene is skippable with a button. The settings above (cuts, replays) control frequency. **Scene Subtitles** On/Off. SOURCED: hoopsgamers 2K23 settings guide.

### Our version
- **Tip-Off Show** (pregame, 45–70 s total, skippable per segment):
  - Arena establish, 6 s
  - Light show, 8 s
  - Warm-ups montage, 8 s
  - Lineup intros: 5 × 4 s per team, with the home team last and loudest
  - Centre-circle tip shot, 4 s
  - Quick Start option jumps straight to the tip.
- **Huddle Break** (timeout, 6–10 s): huddle shot, a coach board close-up showing the play the user just called, and a bench sub shot. Then return to the inbound camera.
- **Quarter Break** (8 s): stat-strip overlay showing team FG%, turnovers and the leading scorer.
- **Intermission Desk** (halftime, 30–45 s): a fictional 2-person studio with 3 first-half highlights from the Rewind Reel buffer (saved as event markers) and 1 stat graphic. Skippable.
- **Final Horn** (postgame, ≤ 20 s): buzzer celebration, then **Star of the Night** card (pick the max of a game-score formula: PTS + 0.4·FGM − 0.7·FGA − 0.4·(FTA−FTM) + 0.7·OREB + 0.3·DREB + STL + 0.7·AST + 0.7·BLK − 0.4·PF − TOV), then box score.
- Hard rule: no scene ever starts while the ball is live (the 2K26 patch lesson from §3).

---

## 9. Commentary system

### In NBA 2K
- Multi-voice booth: play-by-play, colour analyst(s) and a sideline reporter, plus rotating guest analysts and an insider who drops in with league news. 2K26 added more analysts and international crews (Chinese, Spanish). SOURCED: https://nba.2k.com/2k26/courtside-report/presentation/ ; https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements ; 2K25 additions: https://opencritic.com/news/4729/nba-2k25-adding-three-new-commentators.
- **Game-state-aware tone** (2K26), SOURCED (Game Informer):
  - First half: looser, with longer conversations between baskets.
  - Second or early third quarter: the insider drops in with league updates.
  - Close fourth quarter: urgent and outcome-focused, with fewer tangents. This is also contrasted against blowouts.
  - Playoffs: louder overall, and references to regular-season head-to-head results.
- **Real arena PA announcers per team** (2K26). SOURCED: same. The PA calls lineups, scorers ("for three...") and fouls, separate from the TV booth.
- Scale: commentators record roughly 40–50 hours per season. SOURCED (2013-era): https://www.npr.org/sections/alltechconsidered/2013/11/18/245974844/calling-the-shots-realistic-commentary-heightens-video-games. Repetition is still a known complaint.
- 2K25 reviews describe the booth as excellent but largely unchanged year to year. SOURCED: https://hardcoregamer.com/nba-2k25-review/.
- Audio options: Commentary Language, Commentary Vol 0–100, PA Vol 0–100 (PA plus arena music), SFX, Crowd and Player Chatter volumes 0–100 each. **Audio Presentation** presets: Default / TV Broadcast / In Stands / On Court / Custom / Blacktop. SOURCED: hoopsgamers 2K23 settings guide.

### Our version: **"Booth Engine"**
- Voices: Play-by-Play (PxP), Analyst, optional Floor Reporter, and the **House Voice** (our PA announcer). All voices are fictional.
- Architecture: an event bus emits `GameEvent{type, actors, importance 0–1, clock, scoreDiff}`. The scheduler holds one "talk slot". Events above 0.7 importance interrupt filler. PxP calls must start within 300 ms of the event, or else drop them (a late call is worse than none). ESTIMATED.
- Tone state machine, matching the SOURCED 2K26 behaviour:

| State | Condition | Filler rate | Notes |
|---|---|---|---|
| Relaxed | Q1–Q2 | 1 per 25 s | Storylines and banter |
| Mid | Q3 | 1 per 35 s | Guest "around the league" drop-ins (fictional league) |
| Tense | Q4 and \|diff\| ≤ 8 with < 5:00 left | 0 | Clock and score focus, higher energy line variants |
| Blowout | \|diff\| ≥ 20 in the 2nd half | 1 per 20 s | Lighter jokes |

- Anti-repeat: remember the last 200 line IDs and block repeats within 2 games. Each event type needs at least 6 variants per energy level. ESTIMATED.
- Mix presets, our names: **Broadcast** (booth loud, crowd medium), **Seats** (no booth, crowd plus PA loud), **Floor** (player chatter, sneakers, coach voices loud). Sliders 0–100 per bus: Booth, House Voice, Crowd, SFX, Chatter, Music.

---

## 10. Crowd reactions and arena audio

### In NBA 2K
- 2K26: twice as many unique crowd models, and twice as many crowd animation instances, so fans don't stand or sit in unison. SOURCED: Game Informer URL above.
- 2K26 crowd props:
  - Rally towels, foam fingers and rubber chickens, at key moments of special games (Cup and playoffs).
  - LED wristband light shows during intros and after big plays.
  - Fan jerseys with player names.
  - Heckling of the user's player in career mode.
  - SOURCED: 2K26 presentation report.
- Playoffs are louder throughout. SOURCED: Game Informer.
- Known weakness: players report the crowd only gets loud in the last ~2 minutes of games and doesn't react enough to runs or fast breaks. SOURCED: https://www.osftw.com/news/847285/nba-2k-lets-talk-about-some-nba-2k-audio-issues ; Operation Sports crowd thread https://forums.operationsports.com/forums/forum/basketball/nba-2k-basketball/813546-crowd-still-zombies/page4. This is our chance to do better.
- **Arena Photo Strobe Flashes** On/Off (camera flashes in the stands). SOURCED: hoopsgamers 2K23 settings guide.

### Our version: **"Arena Pulse"**
- `hype` ∈ [0,1] per arena. Each frame it decays toward a baseline of 0.35, plus 0.15 in playoffs, with a 6 s half-life. ESTIMATED.
- Event impulses (home team positive, away team scoring a negative "groan" layer):

| Event | Impulse |
|---|---|
| Made 2 | +0.05 |
| Made 3 | +0.10 |
| Dunk | +0.15 |
| Poster dunk | +0.25 |
| Block | +0.12 |
| Steal into fast break | +0.10 at the steal, +0.15 at the finish |
| Opponent timeout during a home run of ≥ 8–0 | +0.30 |
| Lead change in Q4 | +0.20 |

- **Run tracker**: an unanswered run of ≥ 7 points raises the baseline by 0.1 until it's answered.
- **Clutch**: last 2:00 with \|diff\| ≤ 5 gives a baseline of 0.6. Rising murmur on opponent free throws plus organised "defense" chants when the home team is on defense with hype > 0.5.
- Audio layers: bed (murmur), react (cheer/groan one-shots chosen by impulse size), chants (home defense, rally), PA stingers, organ/DJ cues at dead balls only. Crowd animation intensity maps to hype through 4 tiers (sit, lean, stand, jump). Randomise per-fan phase offsets of 0–0.8 s so the crowd never moves in unison.
- Visual hype extras: camera-flash sparkles on big plays (toggleable), and light-show beats on intros and at hype > 0.85.

---

## 11. HUD information layout (information and behaviour only)

### In NBA 2K
- **Scorebug**: team abbreviations, scores, quarter, game clock, shot clock, timeouts left, bonus/foul state. Broadcast-style. In 2K24 it moved to the bottom-right (secondary source: Wikipedia mirror https://en.wikipedia.org/wiki/NBA_2K24). 2K25 introduced a new scorebug that reviewers called mixed (hardcoregamer review).
- **Contextual overlays**:
  - Player lower-thirds on substitutions and hot streaks
  - Foul notices
  - Play-call messages (with a "Show all" option)
  - Team-communication prompts
  - NBA Cup and playoff standings overlays
  - SOURCED (existence of options): oneesports 2K25; 2K26 presentation report.
- **On-court layer**: player indicator with name text, turbo/fatigue meters, icons, shot meter, shot feedback, on-court shot clock (§4–5).
- **Career layer**: teammate grade chip, top-right (§6).
- **Coach/strategy**: play-call menu on the D-pad with PlayVision diagrams (§4).
- Visibility rules (ESTIMATED from play): the scorebug is always on in live play and hides during cutscenes and replays (replaced by a replay tag). Lower-thirds appear for 3–4 s at dead balls only. Shot feedback appears after release and fades within ~1.5 s.

### Our version: **"Game Strip"** plus layered HUD
| Layer | Info | Position | Show / hide rule |
|---|---|---|---|
| Game Strip | team tags, scores, period, game clock, shot clock (red at ≤ 5), timeouts as pips, bonus flag | top-centre (our choice; differs from 2K's corner) | Always during live play. Hidden in cutscenes and replays |
| Context banner | subs, streaks ("3 straight makes"), fouls (player fouls + team fouls), run alerts ("9–0 run") | directly under the Game Strip | Dead balls only, 3.5 s, queue max 2 |
| Court IQ chip | grade plus event toasts | top-right | Career mode only |
| Play card | called play name and step | bottom-left | 2 s after a call, plus while Play Lines are active |
| Footprint Marker plus Burst/Gas | control, sprint charges, fatigue | world-space at the feet | Always, with fade rules from §4 |
| Release Readout | shot grade / coverage | world-space above the shooter | 1.4 s after release |
| Shot Clock Overhead | shot clock | world-space above the rim | Last 10 s by default |
| Stats strip | quarter-end box | lower third | Quarter breaks |

Everything has its own on/off toggle under a **"Screen Clutter"** settings page, with presets: Full / Competitive (no banners, no Play Lines, meter off, feedback Simple) / Cinematic (no HUD except the Game Strip).

---

## 12. Version differences summary (2K25 → 2K26)
| Area | 2K25 | 2K26 | Source |
|---|---|---|---|
| Shot result logic | Pure centre + RNG edges; Low/High risk-reward timing profiles | Green-or-miss universal; whole green window = make; whites only ≤ Pro | 2K25 & 2K26 gameplay reports; Mike Wang FAQ |
| Shot feedback | Visibility + Distance/Timing/FT chance/Coverage toggles | Simple vs Full; coverage % back; feedback dynamic by shot quality | oneesports 2K25; Mike Wang FAQ |
| Meter off bonus | n/a in sources | Hiding the meter slightly enlarges the green window | Mike Wang FAQ |
| Rebound indicator | none | New green rebound timing flash under the feet | 2K26 gameplay report |
| Camera flip | Patch 2.0 fixed flip direction after a turnover off a rebound | No flip on full-court dribble in practice court; patches removed long cuts on possession change / inbounds | comicbook 2K25 notes; Mike Wang FAQ; 2K26 v1.3/v2.0 notes |
| Replays | Action Replays frequency setting | + 360° orbit replays (Cup), filter presets in highlight tools | 2K26 presentation report |
| Commentary | Harlan-led booth, + Van Gundy, Charania, Hurtwitz added | + Legler, game-state tone shifts, real PA per arena, more international crews | opencritic; Game Informer |
| Crowd | Baseline | 2× models, 2× animation instances, props, LED bands, heckling | Game Informer; 2K26 report |
| Pace | Baseline | ~10% faster game speed | Mike Wang FAQ |

---

## 13. Implementation priorities for Hardwood Heat
1. CourtSight rig with possession-event-driven swap (0.55 s Swing / Snap), per-angle × per-side settings, and the Distance/Elevation 0–10 mapping above.
2. Dead-ball-only rule for all cuts, replays and scenes. Any input skips.
3. Footprint Marker + Callsign Passing + Release Readout (these carry the 2K "feel").
4. Booth Engine tone state machine + Arena Pulse hype model (beat 2K's known flat-crowd weakness).
5. Tip-Off Show / Huddle Break / Intermission Desk / Final Horn flow with Quick Start.
6. Screen Clutter presets, with Competitive as the online default.

## Sources (primary list)
- https://nba.2k.com/2k26/courtside-report/presentation/
- https://nba.2k.com/2k26/courtside-report/gameplay/
- https://nba.2k.com/2k25/courtside-report/gameplay/
- https://blog.playstation.com/2025/08/06/nba-2k26-captures-authentic-nba-presentation-with-new-improvements/
- https://gameinformer.com/preview/2025/08/06/vp-of-development-discusses-presentation-improvements
- https://www.nba2klab.com/nba-2k26-mike-wang-faqs
- https://www.nba2klab.com/nba2k-best-camera-settings
- https://hoopsgamers.com/nba-2k23-guide-best-camera-angle-pros-cons-change-mycareer-sesttings-more
- https://hoopsgamers.com/nba-2k23-general-settings-explained-recommendations
- https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more
- https://hoopsgamers.com/nba-2k-teammate-grade-mypoints-how-to-get-a-full-list-tips-more
- https://www.oneesports.gg/nba2k/nba-2k25-best-settings-video-controller/
- https://games.gg/nba-2k26/guides/nba-2k26-settings-guide-optimize-your-controls-for-competitive-play
- https://noobfeed.com/articles/nba-2k26-camera-control-gameplay-settings
- https://segmentnext.com/nba-2k23-camera-angles
- https://jamtest.dexerto.com/nba-2k/nba-2k25-best-camera-settings-how-to-change-it-2891751
- https://comicbook.com/gaming/news/nba-2k25-patch-notes-season-2/
- https://www.operationsports.com/nba-2k26-update-1-3-available-today-patch-notes
- https://www.destructoid.com/nba-2k26-v2-0-patch-notes/
- https://support.2k.com/hc/ar/community/posts/27112780650643-Turning-Off-Camera-Cuts-Doesn-t-Work
- https://www.magicgameworld.com/nba-2k26-how-do-i-do-an-icon-pass/
- https://opencritic.com/news/4729/nba-2k25-adding-three-new-commentators
- https://hardcoregamer.com/nba-2k25-review/
- https://www.osftw.com/news/847285/nba-2k-lets-talk-about-some-nba-2k-audio-issues
- https://www.npr.org/sections/alltechconsidered/2013/11/18/245974844/calling-the-shots-realistic-commentary-heightens-video-games

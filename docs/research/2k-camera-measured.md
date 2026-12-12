# NBA 2K26 default gameplay camera: measured from game frames

Measured 2026-12-10. This file adds to `2k-camera.md` and `2k-camera-2k26.md` and replaces their estimated geometry for the default camera. The earlier docs assumed a camera on the near sideline about 10 m up. The frames show that the 2K26 default live camera is an **end view**: it sits about 4 m up, behind the ball handler and close to the court's long axis, and looks straight down the court at the basket being attacked.

No images were copied into the project. The 5 local frames are the user's own screenshots. The others were viewed in a browser and not saved.

Tags: **MEASURED** means solved from the frames below. **ESTIMATED** means our choice where the frames do not pin the number down.

## 1. Method

- **Solve.** For each frame, a pinhole camera with square pixels, zero roll and the principal point at the frame centre was fitted by least squares to court landmarks with known NBA positions. The fit used 9–17 point landmarks per frame: lane, free-throw and corner-3 intersections, baseline/sideline corners, the rim centre and backboard corners. On some frames it also used points sampled along lines, arcs and circles. Focal length was a free parameter.
- **Cross-check.** Every frame was also re-solved with the vertical FOV fixed at 35°, 45° and 55°. For every frame the free-focal solve fitted best, by a factor of 2 to 20.
- **Coordinates.** x runs along the court toward the attacked basket: the NBA rim is at x = 12.75 and the baseline at 14.325. z runs across the court (sidelines at ±7.62). y is up. The error column is the mean reprojection error, scaled to a 1920-wide frame.
- **Aggregation.** Each frame got a weight by how sure we are that it shows the default live camera. The table reports the weighted median and the weighted median absolute deviation (MAD).
- **Rejection.** Frames were dropped from the live-camera aggregate if they showed a different camera kind: the free-throw camera, or sideline broadcast views. Frame 6 was also dropped because it contradicts the user's own corner screenshot (frame 5) and the user's Corner Rule. It also has the highest error of any end-view candidate.

## 2. Per-image results

| # | Source | Kind | Weight | Cam x | Cam z | Height (m) | Yaw from axis (°) | Pitch down (°) | vFOV (°) | Error (px) | Ball (x, z) | Rim (u, v) | 2 m player (H) | Used for |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | user-supplied screenshot | live default | 0.9 | −0.11 | −1.33 | 3.30 | 7.9 | 14.4 | 47.6 | 1.85 | (4.90, −0.63) | (0.477, 0.233) | 0.385 | live median |
| 2 | user-supplied screenshot | live default | 1.0 | −6.70 | −0.85 | 3.97 | 0.4 | 13.7 | 39.6 | 2.0 | (2.60, −2.24) | (0.528, 0.231) | 0.272 | live median |
| 3 | user-supplied screenshot (trailer frame, "angles adjusted") | trailer | 0.3 | −0.86 | −0.47 | 4.43 | 0.2 | 14.8 | 36.9 | 4.28 | (12.40, −2.20) | (0.526, 0.260) | 0.21 | live median (low weight) |
| 4 | user-supplied screenshot (cropped strip) | free-throw cam | n/a | −1.03 | −0.05 | 4.14 | 0.1 | 13.8 | 39* | 2.85 | shooter (8.3, 0) | (0.501, 0.266†) | 0.27† | FT camera |
| 5 | user-supplied screenshot (corner) | live default | 1.0 | −1.11 | −1.34 | 4.76 | 1.0 | 17.3 | 42.3 | 2.19 | (12.25, −7.04) | (0.557, 0.269) | 0.18 | live median + Corner Rule |
| 6 | https://i.ytimg.com/vi/a8RI4uVZ9iA/maxresdefault.jpg | live, corner | 0.75 | 2.56 | 19.80 | 5.93 | 62.5 | 16.8 | 23.1 | 6.5 | (9.35, 6.49) | (0.494, 0.094) | 0.296 | **rejected** (outlier) |
| 7 | https://i.ytimg.com/vi/D44Qg158Z5Y/maxresdefault.jpg | sideline broadcast | 0.4 | 0.43 | −31.34 | 13.09 | 72.3 | 20.1 | 14.2 | 1.1 | (10.0, 1.75) | (0.360, 0.258) | 0.207 | rejected (other camera) |
| 8 | https://i.ytimg.com/vi/tcGKZPF-H5Q/maxresdefault.jpg | sideline broadcast | 0.5 | 1.95 | −30.60 | 10.10 | 72.3 | 16.6 | 15.2 | 3.1 | (11.3, −2.2) | (0.432, 0.218) | 0.23 | rejected (other camera) |
| 9 | https://i.ytimg.com/vi/mGKARsSWIKU/maxresdefault.jpg | sideline broadcast | 0.4 | 0.14 | −27.35 | 8.90 | 68.4 | 15.2 | 17.8 | 3.6 | (5.94, 0.85) | (0.403, 0.267) | 0.21 | rejected (other camera) |
| 10 | https://i.ytimg.com/vi/OSsN_nJdEmw/maxresdefault.jpg | sideline broadcast | 0.3 | 1.00 | 26.90 | 11.00 | 73.3 | 20.1 | 15.3 | 7.3 | (7.57, 1.13) | (0.744, 0.186) | 0.24 | rejected (other camera) |
| 11 | https://i.ytimg.com/vi/NRTz9FlGSSw/maxresdefault.jpg | sideline broadcast | 0.25 | 0.60 | 30.40 | 10.00 | 71.3 | 16.6 | 14.8 | 4.0 | (8.1, 1.2) | (0.612, 0.178) | 0.235 | rejected (other camera) |

\* Frame 4 is a cropped 843×281 strip. Its 39° vertical FOV assumes the original frame was 16:9 and centred on the crop. The solver's free principal point landed on the strip centre, which supports this.
† Converted from strip coordinates to the assumed 16:9 frame: rim v 0.105 → 0.266, shooter feet v 0.93 → 0.754, head v 0.50 → 0.50.

**Why frames 6–11 are out.** Frames 7–11 are high, long-lens sideline cameras: 9–13 m up, 23–31 m outside the near sideline, vFOV 14–18°, yawed about 70° off the long axis. All five come from YouTube thumbnails. They show a different camera from the one in the user's screenshots, probably 2K's Broadcast camera or the uploader's own setting. Frame 6 is the only end-view candidate that swings about 63° toward a corner ball handler. Frame 5, the user's own screenshot of the same corner situation, shows the camera staying on the axis. The user's Corner Rule agrees with frame 5. The frame 6 solve also has the highest error among end-view candidates (6.5 px).

## 3. Live default camera: weighted medians (frames 1, 2, 3, 5)

| Quantity | Weighted median | MAD | Per-frame values (1, 2, 3, 5) |
|---|---|---|---|
| Camera height | **3.97 m** | 0.67 | 3.30, 3.97, 4.43, 4.76 |
| Pitch down | **14.4°** | 0.7 | 14.4, 13.7, 14.8, 17.3 |
| Vertical FOV (16:9) | **42.3°** | 2.7 | 47.6, 39.6, 36.9, 42.3 |
| Yaw off the long axis | **1.0°** (≈ 0) | 0.6 | 7.9, 0.4, 0.2, 1.0 |
| Horizontal camera → attacked rim | **13.86 m** | 1.0 | 12.86, 19.45, 13.61, 13.86 |
| Camera behind the ball handler (along x) | 9.3 m (bimodal, see §4) | 4.1 | 5.0, 9.3, 13.3, 13.4 |
| Camera x (rim at 12.75) | **−1.11** | 1.0 | −0.11, −6.70, −0.86, −1.11 |
| Rim in frame (u, v) | **(0.528, 0.233)** | (0.029, 0.002) | v: 0.233, 0.231, 0.260, 0.269 |
| Horizon v | **0.161** | 0.047 | 0.209, 0.161, 0.104, 0.097 |
| Far baseline v (under the rim) | 0.43–0.50 | – | 0.469, 0.427, 0.538 (trailer), 0.496 |
| 2 m player at the ball (fraction of H) | 0.27–0.39 when 5–9 m from the camera; 0.18–0.21 at 13–14 m | – | 0.385, 0.272, 0.21, 0.18 |

What every live frame agrees on:
- The full court width is visible at the far baseline. Both baseline/sideline corners are in frame at u ≈ 0.12–0.24 and u ≈ 0.78–0.92.
- The sidelines run in perspective toward the rim, and the near sideline is out of frame.
- Everything above the far baseline, roughly the top 43–54% of the frame, is the baseline stands, stanchion and crowd.

## 4. The camera relative to the ball handler and the rim (how to drive it)

- **Along the court.** In the half court the camera does not hold a fixed distance behind the ball. Frames 1, 3 and 5 all have it 12.9–13.9 m from the attacked rim, near half court. The ball handler was at the top of the arc in frame 1 and in the corner or block in frames 3 and 5. Only frame 2 is further back (19.5 m), and there the ball handler has only just crossed half court on a bring-up. That fits a camera that **trails the ball by about 6–9 m and stops about 13.6 m short of the rim**. Model: `camX = smin(ballX − back, rimX − rmin)` with back = 6.5 m (ESTIMATED, between frame 1's 5–5.8 m and frame 2's 7.4–9.3 m; frame 2 likely includes follow lag) and rmin = 13.6 m (MEASURED, median of frames 1, 3 and 5 with frame 1 at its fixed-FOV solve of 13.65).
- **Lateral (Corner Rule).** In both frame 1 (ball z −0.63) and frame 5 (ball z −7.04), the camera sits at z −1.33. Between a centred and a corner ball handler it moves at most about 0.5 m.
  - A least-squares fit through the origin gives camZ ≈ 0.22·ballZ, but that figure comes almost entirely from frame 5.
  - A fit with an intercept gives camZ ≈ −0.98 + 0.04·ballZ: a nearly constant offset of about 1 m to the left.
  - All four live frames have the ball on the −z side, so the two fits can't be told apart. The safe reading is that lateral follow is **small, between 0 and 0.2·ballZ, and at most about 1.3 m**.
- **Yaw.** About 0 (median 1.0°). The camera never turns toward the ball. In frame 5 the shooter is 23° off the optical axis and sits at u 0.19. The camera faces the rim side.
- **Pitch and height.** Both are fixed: 14.4° down, about 4.0 m up. Because they don't change, the rim's v depends only on distance: 0.23 at 19 m and 0.26–0.27 at 13.6 m.
- **FOV.** 42.3° vertical at 16:9, which is 69° horizontal. 2K stores separate 16:9 and 4:3 camera blocks (`2k-camera-2k26.md` §2), so on 4:3 we keep the 16:9 horizontal coverage.
- **Offense and defense.** All the frames show the team with the ball attacking. Nothing measured, and nothing in `2k-camera-2k26.md`, says the default view changes when the local user defends (2K27 adds separate offense and defense *settings* per camera, with the same defaults). Our camera uses one view: it always looks at the basket being attacked.
- **Possession change.** No frames show this. The swing duration comes from `2k-camera-2k26.md` §5 (≈ 0.5 s flip window).

## 5. Free-throw camera (frame 4)

All MEASURED:
- Position: on the long axis (z ≈ 0, yaw ≈ 0), 4.14 m up, 9.55 m behind the shooter (9.6 m behind the free-throw line), which is 13.8 m from the rim.
- Aim: pitch 13.8° down, vertical FOV ≈ 39° at 16:9.
- Framing: rim at (0.50, 0.27), shooter's feet at v ≈ 0.75, head at v ≈ 0.50. The full court width is just visible at the baseline.

## 6. What we built from it (CAM §2.2, `client/world/cameras.js`)

| Parameter | Old CourtSight (ESTIMATED sideline) | New CourtSight (end view) |
|---|---|---|
| Camera placement | near sideline, F − 18.7 m along a 30° yaw | behind the play: x = smin(F − 6.5, rim − 13.6, 2 m blend), clamped to ≥ −16 |
| Height | 10.5 m | 4.0 m |
| Pitch | 27° | 14.4° |
| vFOV (16:9) | 36° | 42° |
| Yaw toward the attacked basket | ±30° off the sideline normal | ±90° (straight down the court), no yaw toward the ball |
| Lateral follow | F.z = 0.30·ball.z, clamped ±2.5 | camera z = 0.12·ball.z, clamped ±1.0 |
| Possession swap | 60° yaw swing, 0.55 s | 180° whip around the focus, 0.65 s, radius ≤ 7 m, +1 m rise |
| Sightline Clear | sideline plane z > 8.5 | near-end plane: seats > 14.5 m behind centre court, plus the hoop the camera has trailed past |
| FT camera | 6.8 m back, 3.4 m up, 2 m to the side, 34° | 9.55 m back, 4.14 m up, on the axis, 13.8° pitch, 39° |

Our frame at the T1 reference spot (16:9, ball handler at the top of the key, x 4.9):

| | Ours | Measured median |
|---|---|---|
| Rim (u, v) | (0.500, 0.256) | (0.528, 0.233), v range 0.231–0.269 |
| Horizon v | 0.165 | 0.161 |
| Far baseline v | 0.493 | 0.43–0.50 |
| 2 m player | 0.33 H | 0.27–0.39 H at 5–9 m |

Corner (ball at x 12.3, z ±7):
- The ball handler's feet are at u 0.18 / 0.82, v 0.55. Measured: u 0.19, v 0.555.
- The camera moves 0.84 m sideways and stays square to the court.

## 7. Gaps

- There are only 4 live frames, and all have the ball on the −z side. Lateral follow (§4) and the trailing distance (`back`) are the least certain numbers. A frame with the ball in the right corner, and a mid-bring-up frame with the ball handler near the centre circle, would settle both.
- None of the frames show a possession change, a deep inbound or the defensive view. Those behaviours are ESTIMATED (`cameras.js` END constants).
- Default zoom and height settings are still unconfirmed (`2k-camera-2k26.md` §1). The measured frames may come from players with non-default settings. The spread in height (3.3–4.8 m) is consistent with that.

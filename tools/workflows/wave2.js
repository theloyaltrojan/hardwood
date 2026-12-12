export const meta = {
  name: 'hardwood-heat-v3-wave2',
  description: 'Build v3 Wave 2 (Clean Release shooting, Handle Stick dribbling, AI closeouts/spacing, Release Bar, CourtMarks) plus Wave 1 carry-overs in parallel packages, integrate, gate, fix',
  phases: [
    { title: 'Build', detail: 'Wave 2 packages A-J in parallel (disjoint files)' },
    { title: 'Integrate', detail: 'package K glue + full test run + screenshots' },
    { title: 'Gate', detail: 'independent check of Wave 2 exit criteria, fix loop' },
  ],
}

const ROOT = args.root
const P = (s) => `"${ROOT}/${s}"`
const BASE = `Project "Hardwood Heat" — original browser 5v5 basketball (three.js r187 client, Node authoritative server, Blender models). Root (quote it, has spaces): ${P('')}.
We are rebuilding it as v3 so it PLAYS and FEELS like NBA 2K (mechanics, controls, camera, AI, animation feel) while keeping an ORIGINAL look and identity (no 2K UI art/meter shapes/menus/logos/trademarked names, no green/mint timing feedback, no real NBA teams/players) — see §1 of the plan.
Binding plan: ${P('docs/V3_DESIGN.md')} — read §1 (rule), §3 (naming map), §4 (conflict resolutions R1–R27), §5 (Contract v3), §6 (your work package), §7 (waves), §11 (Critic additions CA-1..CA-20 — apply the ones assigned to your package). Area specs: ${P('docs/v3/')} gameplay.md (GP), ai.md (AI), camera.md (CAM), visuals.md (VIS), animation.md (ANIM). Research: ${P('docs/research/')} 2k-*.md. Current contract: ${P('docs/CONTRACT.md')}.
HARD RULES:
- Edit ONLY files your package owns (ownership matrix in §6). Other packages are editing their files concurrently. If you need something from another package, code against the contract API with a graceful fallback, and append the request to ${P('docs/v3/requests.md')} as a line "[<your pkg> → <their pkg>] <request>".
- Build end-to-end: no stubs, TODOs or placeholder logic in what you ship for this wave. Keep the game runnable at all times (fallbacks per §6 rule 3).
- Locate code by function name; line numbers in the specs have drifted (a bug-fix pass already changed v2).
- Testing: start your OWN server instance with "PORT=<your port> node server/index.js" from the root (run it in the background, kill it when done; never touch port 8082). Browser tests: ToolSearch "select:mcp__Claude_Browser__tabs_create,mcp__Claude_Browser__navigate,mcp__Claude_Browser__computer,mcp__Claude_Browser__javascript_tool,mcp__Claude_Browser__read_console_messages,mcp__Claude_Browser__tabs_close"; open your own tab with tabs_create, ALWAYS use the ?mute URL flag (e.g. http://localhost:<port>/?room=<unique>&mute&gfx=high, add &chromebook or &gfx=lite for the Lite path), close your tab when done, never touch tab "seed". window.__hh exposes {net, players, pred, hud, gfx, cams, meter, replay, ...}. Other packages' in-progress edits may briefly break the page — if an error comes from a file you don't own, note it and retry later rather than "fixing" it. Node test scripts go under the test paths your package owns (tests/...), scratch files in <scratch>
- Blender: /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python <script> (see existing blender/*.py for the conventions).
- Never add the user's personal info anywhere.`

const REPORT = {
  type: 'object',
  properties: {
    pkg: { type: 'string' },
    built: { type: 'array', items: { type: 'string' } },
    tests: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, pass: { type: 'boolean' }, evidence: { type: 'string' } }, required: ['name', 'pass', 'evidence'] } },
    notDone: { type: 'array', items: { type: 'string' }, description: 'wave items not completed and why' },
    requests: { type: 'array', items: { type: 'string' } },
  },
  required: ['pkg', 'built', 'tests', 'notDone', 'requests'],
}
const GATE = {
  type: 'object',
  properties: {
    criteria: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, pass: { type: 'boolean' }, evidence: { type: 'string' }, fixHint: { type: 'string' } }, required: ['id', 'pass', 'evidence'] } },
    looksMore2K: { type: 'string', description: 'honest comparison of new screenshots vs screenshots/3-tipoff.jpg and 5-halfcourt-high.jpg' },
  },
  required: ['criteria', 'looksMore2K'],
}


const CTX = `STATE: Waves 0 and 1 are DONE and gated green (npm test 486/487 pass, 1 todo). The default camera CourtSight is now a measured NBA 2K26 END VIEW (behind the ball handler ~4 m up, looking down the court at the attacked rim; corner rule: weak lateral follow, no yaw toward the ball) — its numbers live in docs/V3_DESIGN.md §6 WP-G and tests/v3/camera/; never revert to the old sideline numbers. Read docs/v3/requests.md for open cross-package requests addressed to you. We are now on WAVE 2 ("shoots and handles like 2K", §7) — the first build that must FEEL like 2K end to end.
Originality reminders that matter this wave: CA-8 (no green/mint feedback anywhere), CA-9 (Release Bar = our own horizontal bar with a two-bracket marker, Footprint Marker = our own shape, never 2K's meter/ring shapes), §3 naming map (Clean Release, Handle Stick, Release Bar, CourtMarks ... never 2K trademarks).`

const W2 = {
  A: { port: 9510, area: 'gameplay.md', items: 'Wave 2 A-side of GP M2 + M3 (shared/* and client/world/input.js, predict.js): ReleaseTimer in predict.js (sub-frame release edge e/eu ms, view() for the HUD), Clean Release timing model + Pressure inputs computed in pure shared code, FT Line Routine input flow, pump fake / shot cancel; Handle Stick: raw right-stick (and keyboard mapping) -> stickHistory ring keyed by seq, gesture classifier -> move FSM (pure, deterministic, shared), ball hand (L/R) state, Freeze & Drop, collision ball-loss inputs, Gas/Burst meter in shared sim; predictor runs all of it locally so moves start next frame. Tests: GP T5-T11 shared/predictor parts under tests/v3/core/, plus T21 determinism extended to the new FSM. Add tests/v3/core/t16-browser.mjs (gate asked for it) asserting release.d = hold - ideal +-3 ms once B emits it.' },
  B: { port: 9520, area: 'gameplay.md', items: 'Wave 2 B-side of GP M2 + M3 (server/game.js, server/index.js): accept e/eu edges, grade releases with C\'s sim/shot.js using client sub-frame timestamps (never arrival time), emit `release` events with d (ms off ideal) and grade to BOTH seats identically (INT-6 release part), FT Line Routine game flow, pump fake/cancel, Handle Stick moves executed through C\'s sim/moves.js, ball hand in the row, Freeze & Drop, collision loss, Gas/Burst state on the wire. ALSO carry-over fix: an idle human seat must not stall the game — after ~6 s with no input while it holds the ball (or ~10 s otherwise) the seat is auto-driven by D\'s bot brain until any input arrives (seamless hand-back, no teleport). Also verify the baseline inbound after a make puts the inbounder at a legal spot that the camera can frame (coordinate with G via requests.md). Tests under tests/v3/server/.' },
  C: { port: 9530, area: 'gameplay.md', items: 'Wave 2 resolvers in server/sim/*: shot.js Clean Release grading (release window by rating/shot type, d->make-probability curve, Pressure from closest defender + contest angle per CA-11 tested as OUTCOME distributions over seeded sims, not function values), FT grading, pump-fake bite rules; moves.js Handle Stick move resolution (crossover/behind-back/spin/hesi/stepback/Probes/Breakaways/Feel-Outs per GP M3, defender reaction, Freeze & Drop odds, collision ball-loss). All seeded g.rng. Tests under tests/v3/resolve/ for GP T5-T11 outcome bands.' },
  D: { port: 9540, area: 'ai.md', items: 'AI steps 3-4: Collapse & Recover, closeouts and contests with tier delays (R1 tiers), Floor Grid and Timed Cuts; bots use Handle Stick moves and Clean Release like humans (via PAD/stick, no cheating). Fix the strict spacing clause for good (no close-pair episodes > 1.0 s off-ball) and keep it fixed. Expose a clean `driveSeat(seat)` / `releaseSeat(seat)` API for B\'s idle-seat takeover. Tests in tests/ai/: help-delay, rotation, closeout, spacing, drive-response; tools/aisim.mjs box-score bands at tier 2.' },
  E: { port: 9550, area: 'animation.md', items: 'Motion Deck Wave 2: upper layer Handle Stream, hand-aware moves (ball hand drives mirrored clips), shot mapping R8 (sh_* set/rel events aligned to the ReleaseTimer ideal), next-frame response for moves via local prediction (ANIM T6 must stay <=1 frame). PERF carry-over (VB8): merge each player\'s submeshes so a player is at most 2 draw calls on High and 1 on Lite (keep LOD swap working); show draw-call numbers before/after. Tests: ANIM T1/T2 for the handle and shot groups in tests/anim/.' },
  F: { port: 9560, area: 'animation.md', items: 'Clips Wave 2 in blender/player_anims.py: Handle Stream set (hs_* dribble cycles both hands, crossovers, behind-back, between-legs, spin, hesi, stepback), Probes/Breakaways/Feel-Outs, jumpshots and FTs (sh_*) with ev.set/ev.rel markers, foot-down markers on every locomotion clip, mirror flags correct. Make them look like real basketball motion (believable weight shift, dribble height, ball-hand contact), not stiff poses. Rebuild player.glb/anims_core.glb/anims_ext.glb/anims.json and keep tests/anim/{clipset,bakeqa} green. Render a contact sheet PNG of key poses to screenshots/v3/clips-wave2.png and Read it to check it honestly.' },
  G: { port: 9570, area: 'camera.md', items: 'CourtMarks (Footprint Marker per CA-9 replacing the yellow v2 ring, Burst pips, Gas arc, Pressure ring) and Tag glyphs in client/world/courtmarks.js + cameras.js glue. CARRY-OVER camera fixes: (1) inbound framing — after a make the camera currently cranes to y~6 over the paint and loses the inbounder/ball (ball off-frame 3.6% of samples); sideline inbounds also drop the ball off-frame. Make the ball stay in frame >= 99.5% of live samples incl. all inbounds while keeping the END view character (2K never goes top-down here). (2) cb-suite cb2 must wait for cams.state.dir !== 0 (was flaky at tip-off). Tests in tests/v3/camera/.' },
  H: { port: 9580, area: 'camera.md', items: 'HUD Wave 2 (client/ui/*, style.css, index.html, audio.js): Release Bar (CA-9: our own horizontal bar + two-bracket marker, NO green/mint per CA-8), Release Report (short post-shot timing readout in our own style), Splash Flash, Gas/Burst UI; prefs for meter on/off and feedback level (CA-7). hud.update <= 0.8 ms. Sounds for release/splash via audio.js respecting ?mute.' },
  I: { port: 9590, area: 'visuals.md', items: 'CARRY-OVERS for the look (client/world/{gfx,arena,crowd,materials,reflect,screens,vtest}.js): (1) the lit courtside/baseline fans are flat faceless mannequins with identical raised arms on blank white chairs, sitting right under the rim in the END view — replace them with the photographic impostor atlas (crowd_near.webp / crowd_atlas*) with varied seated poses and subtle idle motion, on proper dark courtside chairs; they must read as real people at camera distance. (2) On Lite, floor glints read as orange halos around players — fix. (3) Backboard glass glare and a stanchion-level LED ad ribbon (original fictional brands only). Keep VB budgets (High <= 420 calls, Lite <= 140) and VIS B1-B3 green. Screenshot before/after.' },
  J: { port: 9600, area: 'visuals.md', items: 'Assets supporting I (blender/arena.py and the court/arena/hoop glb files, crowd_* assets): realistic courtside chairs (dark padded, varied), if the near atlas lacks seated courtside poses render more seated variants into crowd_near.webp (keep crowd_atlas.json in sync), stanchion padding detail, backboard glass with a proper frame, LED ribbon geometry/UVs for I. Fictional branding only. Render blender/renders/arena_courtside_wave2.png and Read it to check honestly.' },
}

phase('Build')
const reports = await parallel(Object.entries(W2).map(([pkg, w]) => () =>
  agent(`${BASE}\n\n${CTX}\n\nYou are PACKAGE ${pkg} (see §6 WP-${pkg} for the files you own). Your test server port: ${w.port}. Main area spec: docs/v3/${w.area}.\nBuild your WAVE 2 items completely:\n${w.items}\nWhen done, run your acceptance tests and report honestly (failing tests stay failing in the report with evidence).`,
    { label: `w2:${pkg}`, phase: 'Build', schema: REPORT, effort: 'high' })))
const ok = reports.filter(Boolean)
log(`wave2 packages done: ${ok.map((r) => r.pkg).join(', ')}`)

phase('Integrate')
const integ = await agent(`${BASE}\n\n${CTX}\n\nYou are PACKAGE K (integration), port 9610. All Wave 2 package agents have finished; you are the only agent running, so beyond K's files you MAY make minimal cross-file integration fixes (note each one). Package reports:\n${JSON.stringify(ok, null, 1)}\nOpen requests: ${P('docs/v3/requests.md')}.\nWire Wave 2 end to end in client/main.js and friends: hud ctx.release from pred ReleaseTimer.view(), Release Bar/Report/Splash on real release events, CourtMarks from cams/pred state, Handle Stick input to predictor and wire, Deck fields for hand/handle/shot set-rel, idle-seat takeover visible correctly on the client. Then VERIFY: npm test (all suites), a full headless bot game to final, muted browser games at ?gfx=high and ?gfx=lite&chromebook for 3+ minutes each with 0 console errors, a two-tab multiplayer check where both seats shoot and see the SAME release grade, and actually play: hold/release a jumper (keyboard) and do a crossover + spin + stepback with the Handle Stick keys, confirming each responds next frame. Save screenshots/v3/wave2-{halfcourt,shot-release,handle,courtside,lite}.png and Read them; describe them honestly. Report every remaining failure.`, { label: 'integrate:K', phase: 'Integrate', schema: REPORT, effort: 'high' })

phase('Gate')
const EXIT = `Wave 2 exit criteria (§7): GP T5-T11; ANIM T1/T2 for the handle and shot groups; ANIM T6 still <= 1 frame; AI help-delay, rotation, closeout, spacing (strict) and drive-response tests; plus all Wave 1 criteria still green (CAM T1-T10 + B1/B2/B5, VIS B1-B3, GP T1-T4/T14/T16/T17/T20/T21, ANIM T3). Carry-overs that are now REQUIRED: ball in frame >= 99.5% of 1 s samples over a 3-minute muted bot game incl. inbounds; an idle human seat never stalls the game (score progresses normally with no input); courtside fans read as real seated people (no mannequins) in the END view; no orange halos on Lite; High draw calls <= 420 and Lite <= 140; release grade identical on two seats; INT-1 (0 console errors muted high and lite&chromebook); npm test green; originality: no green/mint, Release Bar/Footprint shapes are not 2K's.`
let gate = null
for (let round = 0; round < 3; round++) {
  gate = await agent(`${BASE}\n\n${CTX}\n\nYou are an independent, skeptical GATE reviewer (port ${9620 + round}). READ-ONLY: do not edit project files (scratch files in the scratchpad are fine). Check every criterion yourself by running the tests / browser checks (muted) — do not trust package reports. ${EXIT}\nAlso PLAY it in a muted browser (shoot jumpers, FTs, dribble moves) and judge honestly whether shooting and handling now feel like NBA 2K, list the most glaring remaining differences, and save screenshots/v3/gate2-r${round}-{halfcourt,shot}.png.`, { label: `gate:${round}`, phase: 'Gate', schema: GATE, effort: 'high' })
  const fails = ((gate && gate.criteria) || []).filter((c) => !c.pass)
  log(`gate round ${round}: ${fails.length} failing criteria`)
  if (!fails.length || round === 2) break
  await agent(`${BASE}\n\n${CTX}\n\nYou are the Wave 2 FIXER (port ${9630 + round}); you are the only agent editing now, so you may edit any project file needed (fix the owner's file the way the owner would). Fix every failing criterion below at the root cause, then re-run each check yourself (muted browser for browser checks):\n${JSON.stringify(fails, null, 1)}`, { label: `fix:${round}`, phase: 'Gate', schema: REPORT, effort: 'high' })
}

return { packages: ok.map((r) => ({ pkg: r.pkg, failing: r.tests.filter((t) => !t.pass).map((t) => t.name), notDone: r.notDone })), integrate: integ && { failing: (integ.tests || []).filter((t) => !t.pass), notDone: integ.notDone }, gate }

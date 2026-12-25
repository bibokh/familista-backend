# Familista — 3D & Interactive Experience Upgrade: the permanent roadmap

The campaign that brings Familista to the approved visual reference, kept in the repository so progress survives
session restarts and context compression. **Update this file in the same commit as the work it describes.** Every
status below is one of: **done** (implemented, tested, evidence recorded here), **partial** (some of it is done; the
rest is listed), **pending** (not started), **blocked** (needs a decision or an input that is not in the repository).
"Done" never means deployed: deployment is recorded separately, and only after the owner approves it.

## 1 · Approved visual reference

`approved-reference-2026-12-02-a.webp` and `approved-reference-2026-12-02-b.webp` (this folder), approved by the
Platform Owner on 2026-12-02 as the visual acceptance target, not inspiration.

What the reference asks for, and how it is read here:

| In the reference | Adopted as | Note |
| --- | --- | --- |
| A real 3D pitch in a lit stadium, players standing on it, tactical arrows and a hatched pressing zone | the Tactical 3D Stage (§4) | built and in the Squad simulation |
| 3D / 2D switch and fullscreen at the pitch's top corner | the stage's dock | the pitch is data and is not mirrored in Arabic, so the dock stays at the pitch's top right, as in the (Arabic) reference |
| Violet for the selected tab or control | `--sel-a` / `--sel-b` (app.css): every selected or on state outside the competition screens | D1 approved; 45 rules moved so far (W10) |
| Player card with photo, rating ring, passes, distance, heat map | **not built** | needs real per-player match data; the platform must not invent a rating, a heat map or a distance (CLAUDE.md: no placeholder numbers) |
| "AI Tactical Brain" quick analysis and recommendations | existing engine (`_sqSimBrain`, `public/app.js`) | already computes these from the formation model; not yet restyled to the reference |
| Bottom row: 3D motion analysis, physical data, radar, trend, staff | **not built** | each needs measured data (wearables, video tracking) the platform does not hold for most clubs |
| "100%" quality badges along the bottom | **rejected** | a quality figure the platform does not measure would be a placeholder number |

## 2 · Production baseline

- `main` at `172eaca` (UI quality programme phase 5, P35), following PRs #173–#181 as the owner recorded them verified.
- The next authorised restore drill must independently confirm the eight telemetry protections in the production
  backup. **It has not been run as part of this campaign, and nothing here claims it passed.**
- This campaign has merged nothing and deployed nothing. See §9.

## 3 · Architecture constraints (apply to every workstream)

- Extend, never rebuild: engines, algorithms, schema, APIs and business logic stay as they are.
- One renderer: Babylon.js, vendored at `public/vendor/babylon.js` (Apache-2.0), loaded lazily and **once** — the
  tactical stage and the drill engine share the load (`_famScript` in `app.js`).
- No invented data. A 3D view draws what an engine or a record gives it, and says what it is (the tactical stage
  labels its positions "Formation model — not tracking data").
- Tenant isolation, RBAC, RLS and Owner-only rooms are untouched by visual work; nothing global moves into a Club
  Workspace.
- Every view: production CSP (`script-src 'self'`), reduced motion, keyboard, RTL, 44 px touch targets, i18n for every
  string, a 2D fallback when WebGL is missing, and no layout shift (CLAUDE.md).
- Variables: club-facing shared components read `app.css`'s official variables, as the platform dialog does. The
  Design Core `--fam-*` namespace is read only by the rooms listed in `tools/tokens/scripts/verify.mjs` — see D2.

## 4 · Engine and visualisation inventory

| Engine / surface | File | Technology | State in this campaign |
| --- | --- | --- | --- |
| **Tactical 3D Stage** (new, shared) | `public/tactical-3d/tactical-3d.js`, `.css` | Babylon.js | **done** — §6 W1 |
| Squad tactical simulation (10 scenes, Brain, Decisions, Opponent AI, What-If, Prediction, Report) | `public/app.js` `_sqSim*` | DOM/SVG board | **done**: hosts the 3D stage (W2); its engines unchanged |
| Drill presentation engine (Training) | `public/de3d.js`, `app.js` `_de*` | Babylon.js + 2.5D canvas fallback | **done** (W5): the stage's standards and its own footballer |
| Design Studio product 3D | `public/product-design/pd-3d.js` | Babylon.js | pending (W8) |
| Neural Digital Twin (Owner) | `public/neural-twin/` | Babylon.js | **done** (W7): its own stage, on the shared standards |
| Infrastructure City, Agents Room, Architecture View, Cyber Defense, Data Vault, System (Owner) | `public/infrastructure-city/` … | DOM/SVG + the shared district engine | **done** (W7): each has a 3D view of its own registered entities; Architecture View is its own room |
| Formation / lineup boards, Match Centre, Video Intelligence | `public/app.js` | DOM/SVG/video | pending (W6) |

## 5 · Owner decisions (2026-12-02)

- **D1 — visual identity: approved.** Blue and violet are the primary identity; amber stays where it carries
  competition meaning. Implemented as official `app.css` variables (`--sel-a`, `--sel-b`, `--sel-tx`, `--sel-ink`,
  `--sel-ink-2`), inventoried in `tools/tokens/legacy-map.json` as `no-canonical-role`: a canonical selected-state role
  in the Design Core is the Owner's to add in Design System Control.
- **D2 — governance: approved as proposed.** Club-facing components consume shared variables through the established
  public interface (`app.css`); the `--fam-*` consumer list is unchanged; global governance stays Owner-only.
- **D3 — player realism: approved.** Stylised capsules are not the acceptance target. Done so far: an original
  procedural footballer (W1). Next: rigged, animated figures from original or properly licensed assets.
- **D4 — CSP: resolve without weakening the policy.** W11.
- **D5 — performance: optimise the existing renderers; keep software-rendering results apart from GPU results.** §8.

## 6 · Workstreams

| ID | Workstream | Status | Depends on |
| --- | --- | --- | --- |
| W1 | Shared Tactical 3D Stage | **done** | — |
| W2 | Squad simulation on the 3D stage (2D/3D switch, presets, fullscreen, scene sync, persistence) | **done** | W1 |
| W3 | Design System Control governs 3D standards | **done** (the stage is not a registry component: see W3) | W1, D2 |
| W4 | Shared floating, movable, resizable glass panels with saved layouts | **done** | — |
| W5 | Training drill engine on the shared standards (render on demand, adaptive resolution, context loss), footballer and stadium | **done** | W1 |
| W6 | Match Centre and Video Intelligence on the stage (event positions; tracking only where recorded) | **partial** | W1, real data |
| W7 | Owner environments in 3D, bound to registered entities | **done**: six owner rooms; the Neural Digital Twin's own stage on the shared standards | W1 |
| W8 | Design Studio fabric, lighting presets, version comparison | **done** (before this campaign, #164) | — |
| W9 | Visual regression with pixel baselines | **partial** | W1 |
| W10 | Platform-wide visual identity to the reference | **done** for the chrome; Familista Vision now in AR/DE/EN/ES/FR | D1 |
| W11 | Inline styles without CSP violations, then style-src-attr enforced | **partial** | D4 |
| W12 | Player realism (D3) | **partial** | W1 |
| W13 | Page transitions | **done**: shell, floating panels and room stylesheets; the shared dialog waits on the client app rebuild | — |
| W14 | Controls that work under the CSP (no inline event handlers) | **done** | — |

### W1 · Tactical 3D Stage — done

One Babylon scene any tactical surface mounts over its 2D board: `FamTactical3D.mount(host, opts)` returns
`{ setBoard, setView, resetView, select, zoomBy, project, stats, dispose }`, or `null` without WebGL.

- Pitch: 105 × 68 m, mown stripes, every marking at regulation size, goals with nets, tiered stands with a lit rim and
  floodlights (skipped on the low tier).
- Players: team-coloured figures, base rings, number labels that face the camera, highlight halos for the scene's key
  players, the shape network, movement trails between scenes, the ball.
- Overlays: straight and curved arrows with heads, dashed for runs, overlaps and cover; hatched zones in the 2D board's
  own colours, with labels.
- Camera: mouse orbit, right-drag pan, wheel zoom, one-finger orbit, **two-finger pinch and pan (the stage's own
  handler)**, keyboard (arrows orbit, + / − zoom, 0 resets, [ ] select, Escape clears). Presets: Broadcast, Tactical,
  Top view (orthographic), Behind goal, with eased transitions.
- Picking: tap, click or keyboard; the selection is shown in a chip and announced (`aria-live`).
- Rendering standards (`QUALITY` in the engine): low / medium / high tiers set texture size, shadow map, MSAA/FXAA,
  glow, stands and the device-pixel cap; the tier is chosen from the device. Adaptive resolution steers toward a
  45–58 fps band. Render on demand: no frame is drawn while nothing moves, and drawing continues until every shader has
  compiled.
- Resilience: WebGL context loss shows a status and restores the drawn textures; `dispose()` is idempotent.
- Reduced motion: every transition is instant and the layer does not fade.

### W2 · Squad simulation — done

Squad → Formation → Simulation opens on the 3D pitch. The dock (top corner of the pitch) switches 2D / 3D, holds the
camera presets, reset and fullscreen. The 3D board follows every scene the 2D board enters, with the same duration.
2D flies the camera down to the top view and hands back to the 2D board; the choice is kept per browser
(`fam.sim.board`). With no WebGL the 2D board stays and says why.

### W3 · Design System Control — done (Storybook case pending)

Done: the stage's stylesheet is registered in the Design System graph (`src/design-system/generated/design-system-graph.json`,
37 stylesheets); its colours come from `app.css`'s official variables; the rendering standards are one table in the
engine, pinned by `tests/tactical-3d.unit.test.ts`.

Done: **Design Tokens → 3D rendering**, a fourth tab in Design System Control. It loads the engine once (no WebGL needed
to read it) and draws its table: the three quality tiers (pixel-ratio cap, pitch texture, shadow map, antialiasing, glow,
stands, figure segments), the adaptive-resolution budget (45 / 58 fps, coarsest scale 1 / 2.5), the tier this device
gets, and the four views that draw to it. No figure is written into the room; a test proves each listed view really reads
the standards. Read-only, like the room. Measured in Chromium at 1440 in English and German and 390 in Arabic: values
equal the engine's table, keyboard focus kept across the load, 0 CSP violations, 0 page errors, no overflow
(`ds3d-1440en.png`, `ds3d-390ar.png`). Not done, deliberately: registering the stage in
`tools/components/registry.json`. The registry's render functions may only come from `public/app.js` and
`public/design-system/design-system.js` (a guard in `scripts/design-system-components.js`), and its verified tier rests on
a text golden, which a WebGL canvas cannot have. The stage's visual evidence is P36's real-browser screenshots instead.

### W9 · Visual regression — partial

Done: P36 captures real-browser screenshots of the stage (desktop presets, tablet and phone touch, RTL) and of the
Squad simulation in English, Arabic and German, desktop and phone, and records an interaction video. Pending: pixel
baselines that fail on drift (the screenshots are deterministic — adaptive resolution is pinned for them — but no
image is compared yet).

### W4 · Glass workspace — done

Done: `public/ui/glass-workspace.js` — one controller for floating glass panels: pointer events with capture (mouse,
touch, pen), keyboard moving from a focusable header (arrows, Shift for larger steps, Alt + arrows to resize), a corner
grip (44 × 44 on touch), front on press, never closed by an outside click, each panel's rectangle remembered per browser
and clamped into the viewport. The Squad simulation's six panels use it (their mouse-only drag is gone). Proven on the
compiled app: mouse, finger (CDP touch), keys, Alt-resize and grip all act; an outside click leaves the panel open; a
reload restores the exact rectangle.

Done since: the **Squad command windows** (Matchup, Heatmap, Stats, Zones, Set Pieces, Instructions) are its second
host. The controller gained two optional hooks, `bounds()` and `onChange(panel, rect)`, so a host can keep panels in its
own box and keep its own state; `fit` is `fitIn` on the viewport, so the simulation is unchanged (pinned). The windows'
mouse-only drag and native CSS resize are gone: they move by mouse, finger, pen and keyboard, size by the shared grip
(44 × 44 and 44 px header buttons on touch), and every settled rectangle is written back to `SQ_FORM.cmdWins`, so a
re-render puts a window exactly where it was left and a minimised one reopens at its size. They now stay inside the
Squad content column: dragged left they used to slide under the sidebar, which paints above them (seen in the
screenshot). Formation re-renders enter by the W11 shim: **16–36 → 0** CSP violations per window. Proven on the dev
app in English and German at 1440 and Arabic at 1440 and 390 (mouse, CDP touch, arrows, Shift, Alt-resize, grip, clamp,
re-render, outside click, minimise and restore; state equals the drawn rectangle after every step; no page error, no
overflow), recorded as `w4-cmdwin-1440en-interaction.webm`.

Done: **the windows' content in the official languages.** 74 catalogue entries (thirds, zone states and actions, the
Heatmap's three summary sentences, stats rows, set-piece roles, instructions and role labels) in German, Arabic,
French and Spanish, and Dutch; the other locales carry them as recorded English placeholders
(`public/i18n/_pending-translation.json`). Lists and names composed into one line were split so each part is its own
entry, and club and player names are marked `data-user-content`. ATT, MID and DEF stay as codes, as every two- and
three-letter capital does in the catalogue. Measured in Chromium (German 1440, Arabic 390): no English left in the
six windows apart from names and codes; 0 CSP violations, 0 page errors, no overflow. Backlog 4135 → 4102.

Then the **Training desk** windows, the third host. They sit `absolute` inside the desk, so the controller gained a
third optional hook, `origin(panel)`: it moves panels in viewport space and tells the host the rectangle in the
container's own coordinates. `_TRN.win` stays the state; the desk's magnetic edges and double-click maximise are kept;
a maximised window fills the desk, has no grip and does not move under a drag. Their mouse-only drag and corner are
gone (finger, pen and keyboard work; 44 px controls on touch). On a phone the first window opened 16 px past the desk
with its controls cut off; a window now opens inside the desk. Proven on the dev app in English and German at 1440 and
Arabic at 390: every step's state equals the drawn rectangle in desk coordinates, re-render keeps it, maximise fills
and holds, 0 CSP violations, no page error, no overflow. All three hosts that grew their own drag code now share one.

### W7 · Owner environments — done

Done: **Infrastructure City → 3D City**, a fifth view over the room's one state: districts as plots, each registered
component a tower (height = the room's link rank, colour = its health state; no-data states never green), future items
as empty plots, proven relationships as roads; a picked tower opens the existing inspector; the stage survives
repaints. Verified on the compiled app: 54 towers for 54 components, picking opens the inspector, 0 CSP violations.

Done: **AI Agents Operations Room → Registry in 3D**, a fourth view on the same one district engine (no second engine):
each registered domain a plot, each agent a tower. Height is the number of tools its manifest grants — every agent in
the registry today declares the same autonomy ceiling (Approve) and the same lifecycle (Running), so height drawn from
either would say nothing; colour is the declared lifecycle, read from the room's stylesheet swatches (`--fam-*`
tokens), never from the script. An agent the filters leave out stays in place, faint; a filter updates the one engine;
a picked tower opens the room's own manifest inspector, and Escape returns focus to the stage; no road is drawn
because the registry declares no agent-to-agent relationship. Verified on the compiled app at 1440 × 900 (English)
and 390 × 844 (Arabic, RTL): 16 towers for 16 agents, picking opens the manifest, 0 CSP violations, 0 page errors,
no sideways overflow.

The shared district engine (`public/infrastructure-city/city-3d.js`) now takes a room's own label, palette and tower
height, frames the whole city on any stage (on a portrait phone it turns so the long side runs into the screen; the
distance is computed from the field of view and tilt), and draws an unlit grid table and smoked-glass plots instead of
a lit ground (the sun's broad specular on a rough surface read as a grey sheet), with tower footprints, distance fog
scaled to the framing distance, and glow on roofs at the high tier only.

Implemented (not yet merged): **Architecture View** Phase 1, authorised by the Owner on 2026-12-03 — a separate,
global Owner-only workspace at `#architecture`, a projection of the Neural Digital Twin's graph (no second composer),
in 3D (six glass layers, parts by kind, maturity as the fill, summed flows) and as an outline, with a floating
inspector that keeps maturity, runtime health and evidence apart; five languages and RTL; P32, P34 and P35 clean on
the route. Delivered scope, evidence and what is not built: `docs/ARCHITECTURE_VIEW_PROPOSAL.md` §10.

Implemented (not yet merged): **Familista Vision** (the Vision Control Plane) — Live Analysis gains a 3D mode on the
shared stage: calibrated ground positions only (a track with no metric position is not placed), a picked player opens
the existing track panel, and its controls survive a page rebuild. Every Vision control is 44 × 44 on a touch layout
(P35; merged in #186). Known gap, older than this campaign: the module is marked `data-no-i18n`, so its interface is
English in every language until its strings move into a room catalogue.

Done: **Data Vault → Sources in 3D**, a Cards / In 3D switch on Registered sources: each registry category a plot, each
registered source a tower. Height is the database's historical row count on a log scale (a measured zero is the plinth
alone), colour whether it recorded today, only before today, or never; no road (the registry declares no relationship
between sources). A pick repaints only the card under the stage; colours from the Vault's own `--dv-*` tokens. Its
distribution bars moved from inline `style` (blocked by the policy) to `data-fs`. Verified on the dev server at
1440 × 900 (English, German) and 390 × 844 (Arabic, RTL, touch): 13 towers for 13 registered sources, the pick shows
the database's figures, the canvas survives the pick, 0 CSP violations, 0 page errors, no sideways overflow, 44 px
switch targets on touch.

Done: **Cybersecurity → the security map in 3D**, a Map / In 3D switch on the Command Center's Platform security map:
each group a plot, each platform area a tower. Height is the number of trust boundaries the area answers for in the
coverage map, colour its protection state (a state the evidence does not prove is never painted as protected). The
domain buttons sit above the stage and the room's own lens drives it: a locked domain leaves the areas it does not
protect in place, faint. A pick opens the existing area inspector and Escape returns focus to the stage. Verified at
1440 × 900 (English) and 390 × 844 (Arabic, RTL, touch): 33 towers for 33 areas, the lens dims 4 of 33 for tenant
isolation, 0 CSP violations, 0 page errors, no overflow.

Done: **SYSTEM → the capability registry in 3D**, an Overview panel that runs no canvas until the owner asks: each group
of the rail a plot, each capability the server's registry declares a tower. Colour is live, partial or not available,
height the declared risk (safe to protected). A pick shows the registry's own entry and opens its module. A full SYSTEM
paint keeps the canvas, and leaving SYSTEM tears it down (`teardownFamilistaSystem`, new). Verified at 1440 × 900
(English) and 390 × 844 (Arabic, RTL, touch): 43 towers for 43 capabilities, no canvas before asked, 0 CSP violations,
0 page errors, no overflow. Known gap, older than this campaign: the registry's capability labels and notes are
server English, untranslated in every language (the module Controls tables show the same text).

Engine fix (every owner room): `setCity` and `select` rendered one frame, and a mesh whose new material was still
compiling was skipped in it, so a filter or lens showed towers without plots and roofs until the stage was touched. A
live update now renders until the scene is ready. Pinned in `tests/infrastructure-city-3d.unit.test.ts`.

Evidence (scratchpad, attached to the campaign report): `dv3d-*`, `cs3d-*`, `sy3d-*` screenshots and
`w7-dv3d-1440en-interaction.webm`, `w7-cs3d-1440en-interaction.webm`, `w7-sy3d-1440en-interaction.webm`.

Done: **the Neural Digital Twin's own stage on the shared standards.** It keeps its own scene (render on demand was
already there) and now takes the device tier's pixel-ratio cap, as the district engine does (`FamTactical3D.standards`
when loaded, else the medium tier), instead of letting Babylon draw at the full device ratio, and it stops drawing on a
lost WebGL context and resumes on restore. Measured in Chromium (992 nodes): a 2× desktop draws at 1.5× (1126 px of
backing for 751 css px), a 3× phone in Arabic at 1.5×; with the context forcibly lost, 0 frames are drawn; after the
restore, 91 and 149 frames, and the restored frame matches the one before (`nt-std-before-restored.png`). 0 CSP
violations, 0 page errors, no sideways overflow.

Not changed, for the Owner: the Owner navigation's active tab, the language chip and the twin's mark read
`--fam-module-accent`, which falls back to the Design Core's `--fam-brand-accent` — amber. Under D1 and D2 a Design
Core role is the Owner's to change in Design System Control, so this campaign leaves it.

### W8 · Design Studio — done (found delivered)

The audit for this workstream found it already built in the Design Studio's 3D view (`public/product-design/pd-3d.js`,
DS-1c, merged in #164): lighting presets (studio, daylight, stadium), fabrics (smooth, mesh), and comparison with a
saved version side by side (reads it, writes nothing). P16 (`tools/components/product-design-3d-proof.cjs`) proves
each in Chromium under the production CSP, and CI runs it on every pull request (the isolation shard's Design Studio
proof), so it passed on #186's tree. Nothing was rebuilt. What a viewer sees remains a visual simulation, as the room
says: not measured materials, inks or a colour proof.

### W6 · Match Centre — partial

Done: the match modal's Replay tab draws the recorded tactical snapshots (`MatchTacticalSnapshot`, through the existing
tenant-checked `GET /matches/:id/replay`) on the shared stage at the replay cursor: players exactly as recorded (a
position with no recorded side or no coordinates is left out), the ball at the last recorded timeline event with pitch
coordinates, an empty state before the first snapshot, a provenance label, one engine across re-renders, disposed on
close and reset. Verified on the compiled app with a dev-database match: 22 of 23 recorded positions drawn (the
side-less one left out), stepping back redraws the earlier snapshot, the start shows the empty state.

Done since: recorded passes and shots (`MatchEvent`, through the existing club-checked
`GET /phase-q/events/match/:matchId`) are arrows on the same stage, from where each was recorded to where it ended,
for the five minutes up to the replay cursor. Only an event with both ends and a side (its `teamSide`, or its team
against the match's) is drawn; nothing is inferred. Events are recorded on a 120 × 80 pitch with every team attacking
toward x = 120 (the xG model's `GOAL_X`), so the away side's are turned half a turn. A key under the pitch names the
arrows and counts them, or says that none is recorded there; it is not a live region. Pinned in
`tests/match-replay-3d.unit.test.ts` (mapping, the away turn, exclusions, the window, the key). Verified on the
compiled app with nine dev-database events: seven drawn (the side-less and end-less ones left out), four passes and two
shots at the end, one pass two steps back, Arabic key translated, no page error, no overflow.

Pending: Video Intelligence on the stage, and the other match-modal tabs' inline styles (they still report CSP
violations — W11).

### W14 · Controls that work under the CSP — done

Production's policy refuses inline event handlers, so the 130 `onclick` / `oninput` / `onchange` / `onsubmit` /
`onerror` / `onkeydown` attributes in `app.js` did nothing (`tests/csp-inline-handlers.unit.test.ts` had recorded them as
a functional backlog). They are delegated calls now: `data-call` names a function on an explicit allowlist
(`_FAM_CALLS`), `data-call-args` keeps the original argument text, which is parsed (strings, numbers, booleans, null,
this, this.value, this.checked, event) and never evaluated. Statement handlers became fixed functions; image fallbacks
are caught in the capture phase; a hover became a CSS rule. Ratchet `inlineHandlers` = 0. Proven in the compiled app
under the production CSP: all 74 allowlisted names resolve; a click toggles, a failed image hides itself, Enter fires
and another key does not; a non-allowlisted function and an out-of-grammar argument are refused.

### W5 · Training 3D — done

Done: `public/de3d.js` reads `FamTactical3D.standards` (one table for every 3D view): render on demand (a paused drill
stops drawing once its last change settles, and draws again on a camera change), shaders compiled before idling, a
per-tier pixel-ratio cap, adaptive resolution while playing, context loss pausing rendering until restore. Measured on
the compiled app with a real timeline drill ('transition', WebGL): frames 25 while playing; 44 → 44 over 1.5 s paused;
50 after a camera change.

Done: **the drill stands in the stage's own stadium.** The bowl (three tiers and a lit rim a side, four floodlights) is
one builder, `FamTactical3D.stadium`, which the stage and the drill both call; it is drawn on the tiers the shared
standards give stands (medium and high) and skipped on low, and its rim keeps the identity violet rather than the
drill's colour, which can be red or green. Measured on the dev app with the 'transition' drill: 24 bowl meshes on a
four-core device, 0 on a two-core one (low tier), 0 CSP violations, no page error, no overflow, at 1440 in English and
390 in Arabic (`w5-stands-*`). P36 still passes 44 of 44 with the stage on the shared builder. Pinned in
`tests/tactical-3d.unit.test.ts` (mesh count, nothing on the field of play, the glow, the gate in both views).

Done: **the drill draws the stage's own footballer.** `FamTactical3D.figures` is the one factory (the original figure,
its rig and its vertex-animation bake); the drill builds one kit mesh per team from it and every player is an instance,
so the CesiumMan test figure, its glTF and the loaders bundle are no longer loaded. A player runs while the drill moves
them (cadence from their speed, turned along their path) and stands when the drill is paused; reduced motion keeps
every figure standing. Pinned by `tests/tactical-3d.unit.test.ts`; screenshots `w5-drill-figure-playing.png` and
`-paused.png`. The test figure (`public/vendor/player.glb`) and the glTF loaders (`babylonjs.loaders.min.js`), no
longer referenced, are removed (726 KB).

### W10 · Global identity — done (chrome)

Done: 45 selected / on rules outside the competition screens moved from amber (17) and green (28) to the blue-violet
identity (Squad, Training, simulation, drills, scouting, transfers, coaches, settings, modals, the language switch),
and the active Club Workspace sidebar item is the reference's blue-violet pill. Kept on purpose: amber on competition
screens, green where it means good or enforced, the Transfers favourite star and workspace toggle (gold theme). Raw
colours in `app.css` 7128 → 7060.

Done: the club chrome — club cards (tint, hairline, hover), the logo tile's gradient, the club-theme edge and the
workspace section label — and the Owner trace toggle take the identity tokens (`--sel-a`, `--sel-b`, `--sel-ink`).

Done: **Familista Vision in the official languages.** The page is `data-no-i18n`, so it carries a room catalogue
(`public/familista-vision/i18n/`, 785 keys × AR/DE/EN/ES/FR) and the house translator: English is the key, digit runs
are `%d` slots, `data-user-content` is never touched. Arabic turns the shell right to left; the pitch keeps its data
orientation. Measured in Chromium with a real session at 1440 and 390 in Arabic and 1440 in German, every section and
the loading, empty, unavailable and forbidden states forced: 0 overflow, 0 CSP violations, 0 page errors. Left in
English on purpose: model identifiers, enum tokens, licences, file paths and product names.

### W11 · CSP — partial (the 312 resolved)

Production's policy (`style-src 'self'`, unchanged) blocks every `style="…"` attribute; an existing rescue in `app.js`
re-applies them through the CSSOM. So pages rendered as authored, but every load logged hundreds of violations and the
rescue applied any style attribute at all. Now markup carries `data-fs="…"`, applied by the same rescue without a
violation: converted at the source (index.html 158, the Squad simulation, the sidebar, System 14, Vision 99) and at the
choke points pages enter by (`_famInlineToData`: boot render, lazy mount, tactics board, lineup, academy portal,
Training desk, drill library and player). The rescue's own blocking probe, itself a violation, is gone.

Measured on the compiled app under the production CSP: the Squad simulation page **313 → 0**; first load of club home,
squad, training, academy, transfers, league, video intelligence, match centre and of the Owner rooms (home, design
system, agents, infrastructure city, algorithms, neural twin, system, vision, product design) **0**; opening and playing
a drill **100 → 0**. Ratchet: `inlineStyleAttrs` in `scripts/ui-quality-audit.js`, 6095 → 5809, may only fall. When
it reaches 0 the raw-attribute rescue is removed and `style-src-attr` is enforced for real; until then a style
attribute injected into markup would still be applied, exactly as before this work.

Since: the match modal's Overview, Lineup, Timeline, Tactical and AI tabs are built from the competition's shared
panel, metric tiles and empty state, with their layout in `app.css` (`.mm-*`). Measured on the dev app with a
dev-database match: **62 → 0** `style-src-attr` violations across the five tabs (the committed code as the control),
in English and Arabic at 1440 and 390, no overflow. Developer instructions that reached the screen ("PUT
/matches/:id/lineups", "AIAgentJob") are empty states that say what would fill the tab; the timeline names a side by
its team; notes and names are escaped and marked user content. The tab strip and these tabs are translated in every
catalogue. Pinned in `tests/match-modal-tabs.unit.test.ts`. `inlineStyleAttrs` 5809 → 5764.

Then the Live, Fusion, Brain and Predict tabs, on the same pieces: a header row (`.mm-head`), the shared panel, metric
tiles for team shape, status dots that mean an alert or a device's health and nothing else, and bars whose width is a
`data-fs` declaration. Measured the same way: **451 → 0** violations (live 27, fusion 318, brain 22, predict 84), in
English, German and Arabic at 1440 and Arabic at 390, no overflow, no page error. On the way: a prediction of a kind
the tab did not list was dropped without a word (now shown after the known ones; reproduced in a test before the
fix); the kinds are named in words instead of their engine token; the Predict header never translated because its
key held a literal `v1` the runtime slots (re-keyed with two slots); a measured 0 shows 0 and an unrecorded figure
`—`. 345 catalogue entries in every locale, backlog 4164 → 4135. 30 tests pin the nine tabs. `inlineStyleAttrs`
5764 → 5659.

Still English in these tabs, because the engine writes it: the predictors' rationale sentences and event kinds in
the chain of play (`GOAL`). Localising them means the engine emitting a key and parameters, not the screen guessing.
Seen in the screenshots and fixed in the shared modal, not per tab: the neural theme drew `.modal` as 94 % glass
while its backdrop blur is off for performance, so the page's text read through it, sharp. A modal is opaque now;
cards keep their glass.

### W12 · Player realism — partial

Done: an original footballer built in the engine from primitives (head and hair, shirt and sleeves, forearms, shorts,
legs, socks, boots), vertex-coloured into one mesh per kit, goalkeepers in their own kit, facing the goal they attack in
a three-quarter stance; every player is an instance (one draw call per kit instead of two per player).

Done: **the figure is rigged and animated** — eleven rigid bones, an original running stride and an original strike,
computed in `tactical-3d.js` (no captured or third-party motion) and baked once into a vertex-animation texture, so
every player is still an instance of their kit's one mesh and each plays at their own phase and cadence. A player
runs only when the board moves them further than a step (cadence from the distance, turned toward the run and back
to their set facing on arrival); the player nearest the ball strikes it only when the board sends it on a pass from
their feet. Nothing moves that the caller did not move: a figure stands as modelled between moves, so render on
demand still draws nothing while the board is still. Reduced motion, and a GPU without vertex float textures, keep
every figure standing. Proven: the frames in Jest (rest is identity, the stride closes, legs in counter-phase, feet
above the ground, the strike starts and ends at rest) and in Chromium (P36 44/44; 11 runners and 1 striker on the
fixture's move; 0 page errors).

Done: **shirt numbers on the back**, one small plate per numbered player (ink chosen by the kit's luminance), skinned to
the trunk bone and driven by the same vertex-animation parameters as its player, so the number runs with the body.
Officials and unnumbered players carry none. Recorded in `w12-shirt-interaction.webm`.

Pending: realistic, licensed models (D3) in place of the stylised figure — needs licensed assets.

### W13 · Page transitions — done (the shared dialog excepted)

Done: **one duration for every entrance.** Pages, modals, toasts, overlays and every floating panel
and workspace window (League, Match Centre, People, Transfers, the Training desk, the Squad panels) enter on `--trans`,
the club stylesheet's one motion variable, which the token legacy map already binds to the canonical
`semantic.duration.base` (150 ms, standard easing); owner rooms read the canonical `--fam-duration-*` tokens directly.
No new token system: one existing variable, now zero under reduced motion, so every transition and entrance that
reads it is instant for a reader who asked for less motion.

Fixed: the page fade still played under reduced motion — a stability rule set `animation-name` with `!important`,
which beat the reduced-motion `animation: none`. Measured in Chromium before the fix (reduced motion): page fade
150 ms, modal 220 ms, toast 250 ms; after: page none, modal, toast and dialog 0 s; without the preference, all 150 ms.
Then the room stylesheets: 98 literal entrance and feedback durations in System, Familista Vision, Cybersecurity,
Source Core, Data Vault, Infrastructure City, the Tactical 3D stage and the product designer now read the same motion.
The Design Core allows its `--fam-*` names only in its seven consumer rooms (`tools/tokens/scripts/verify.mjs`), so the
product designer reads `--fam-duration-*` and the others read `--trans`; widening that list is a Design Core decision,
not a side effect. Ambient loops (shimmer, breathe, spin) keep their periods, as do delays and anything over 400 ms.
The shared dialog keeps its own 160/180 ms: the admin console and the client app load it too and declare no `--trans`,
and a fallback inside it is refused by its own test; moving it needs the client app rebuilt, which this environment
cannot do (its lockfile resolves from a registry the network refuses). Its own reduced-motion rule turns it off.

## 7 · Acceptance criteria (per module)

A module is done when each applies and is evidenced: visual match to the reference where the data exists; real
interaction by mouse, touch and keyboard; transitions that move nothing the reader did not move; the 2D fallback;
Arabic RTL, German and English; 44 px touch targets; axe clean at WCAG 2.2 AA (P32); production CSP without a
violation caused by the module; measured performance on a real device; existing behaviour unchanged; security and
tenant isolation unchanged; CI green; owner-approved deployment observed in production.

## 8 · Test evidence (2026-12-02, this branch)

| Evidence | Command | Result |
| --- | --- | --- |
| Stage in a real browser (WebGL in software) | `node tools/components/tactical-3d-proof.cjs <out>` | 43 passed, 0 failed |
| Stage inside the app: compiled server, real PostgreSQL, production CSP | `PROOF_ONLY=P36 node tools/components/product-design-browser-proof.cjs <out>` | 21 passed, 0 failed |
| Unit: geometry, honesty, standards, integration contract | `npx jest tests/tactical-3d.unit.test.ts` | 27 passed |
| Localisation gate | `npm run i18n:check` | pass; backlog lowered 4191 → 4190 |
| UI quality ratchet | `npm run ui-quality:check` | pass; no figure rose |
| Design System manifests | `node scripts/design-system-discover.js --check` | current |

Measured (software WebGL, SwiftShader, no GPU — **not** a hardware measurement): time to first 3D frame ≈ 2.5 s, to
every material drawn ≈ 2.5 s; frame rate during orbit ≈ 1.7 fps at the high tier, where adaptive resolution then
lowers the pixel count. Hardware frame rates must be measured on real devices before W1 is called performant.

CSP: the Squad simulation page carries 312 `style-src-attr` violations with or without the 3D stage — all from the
simulation's existing inline `style=""` markup in `app.js`. The stage and Babylon cause none.

## 9 · Deployment status

Each merge to `main` deploys through the `deploy` workflow after CI on `main`. "Verified" below means: every changed
public file served by production is byte-identical (SHA-256) to the merged commit, the production CSP header is
unchanged, and a browser on the production site mounts the 3D stage with 0 CSP violations and 0 page errors.

| PR | Scope | Merged | Production |
| --- | --- | --- | --- |
| #182 | W1, W2 | `c8e1156`, 2026-12-03 | verified |
| #183 | W5, W10, W11, W12, W13 | `3cb8f43`, 2026-12-03 | verified (login page CSP violations ≈ 160 → 0) |
| #184 | W6, W14 | `30fba4f`, 2026-12-03 | verified (seven changed files match; CSP header unchanged) |
| #185 | W4, W7 (Infrastructure City 3D) | `960140a`, 2026-12-03 | verified (eight changed files match; CSP header unchanged; 3D stage mounts, 0 CSP violations) |
| #186 | W7 (AI Agents Operations Room 3D; district engine framing and look; Vision touch targets) | `1c068dc`, 2026-12-06 | verified (live 20:49 UTC; ten changed files match; CSP header unchanged; production probe: no page error, no CSP violation) |
| #187 | W7 (Architecture View Phase 1, Owner-only; Familista Vision in 3D) | `d89fb84`, 2026-12-07 | verified (58 changed files match; CSP header unchanged; Architecture View API answers 401 anonymously) |
| #188 | W7 (Data Vault, Cybersecurity, SYSTEM in 3D), W11, W4, W13 | `d8dbd9b`, 2026-12-07 | verified (live 20:20 UTC after main CI's one re-run; 61 changed public files match; CSP header unchanged; production probe: 3D stage mounts, 0 CSP violations, no page error) |
| #191 | W3 (3D standards in Design System Control), W5 (drill footballer and stadium), W7 (Neural Digital Twin standards), W10 (club chrome, Vision languages), W12 (shirt numbers) | — | — |

The restore-drill confirmation of the eight telemetry protections (#173) is **not** part of this campaign's evidence:
the next authorised restore drill must confirm it independently.

## 10 · Known limitations

- Frame rate on real hardware is unmeasured (see §8).
- Player figures are stylised (animated since W12, numbered since this campaign's last PR), not realistic models (D3):
  realistic models need licensed assets.
- In the first, video-recorded desktop context of P36 a 2 px focus-coloured edge appears around the canvas although no
  element matches `:focus-visible`; it does not appear in any other context or in a reproduction. Unexplained; the
  reference screenshots are taken from a clean context.
- 5655 `style="…"` attributes remain in source (W11); pages convert them at their choke points, so first loads report
  nothing, but a re-render path not yet routed through `_famInlineToData` can still report.
- Touch on the canvas captures gestures (`touch-action: none`); on a phone, the page scrolls from outside the pitch.

## 11 · Next, in order

What remains needs an input this repository does not hold, or is the long migration:

1. W11 — migrate templates at the source until `inlineStyleAttrs` is 0, then remove the raw rescue and enforce
   `style-src-attr` (5655 left; the ratchet only lets the figure fall).
2. W6 — Video Intelligence on the stage: needs an architecture decision on where tracked positions come from.
3. W12 — realistic footballers (D3): needs licensed assets.
4. W9 — pixel baselines: needs one pinned Chrome build (software rendering differs between builds).

## 12 · Events Center — accepted future integrations (2026-12-15)

PR #204 ships the Events Center integrated with Match Center fixtures, Training sessions, the club calendar,
competitions, notifications, audit and Design System Control (`docs/events-center/integrations.md`). The Platform
Owner accepted the four integrations below as future tasks on 2026-12-15. None is built, and none is approved by
recording it here. PR #204 expands no AI permission and does not start Design Stage 2c.

| ID | Integration | Status | Blocked on |
| --- | --- | --- | --- |
| E1 | Video Intelligence: a result linked to a participant's clip | **blocked** | club isolation for `VideoClip`; consent decision (Owner, legal) |
| E2 | AI Tactical Brain: scoring `AI_TACTICAL_CHALLENGE` entries | **blocked** | challenge format; evaluation algorithm approval |
| E3 | Operations Research: tournament slots, facilities, resources | **blocked** | cross-club hand-off approval; facility and resource models |
| E4 | Agents Operations Room: an agent that reads or drafts events | **blocked** | Owner decision on agent permissions |
| E5 | Event Artwork Library: Owner-managed uploads, cinematic banners, realistic imagery, reusable templates | **accepted, postponed** (2026-12-16: FLEAO first) | licensing and image-rights decision (Owner, legal); asset pipeline type safety; storage migration under RLS |

E5 was accepted on 2026-12-15, after PR #205 shipped the ten vector artwork templates; it is not part of that PR.
On 2026-12-16 the Platform Owner made the Familista Loop Engineering & Agent Orchestration Engine (FLEAO,
`docs/fleao/`) the highest-priority project. E5 stays accepted, and its plan below is unchanged, but it is postponed
until FLEAO allows it.
Each is a separate PR with its own Owner approval.
Every one of them must leave CI green, including the PostgreSQL, authorization and browser-security suites.

### E1 · Video Intelligence

- **What exists.**
  - `VideoAsset` is club-private under FORCE RLS.
  - `VideoClip` has a table in production, and `20261224200000_production_only_tables` creates the same table on every
    database built from the migrations. It has no row-level security yet.
- **Dependencies, in order:**
  0. A migration that puts `VideoClip` under club isolation with FORCE RLS.
  1. An Owner and legal consent decision: who may attach a clip, who may see it, for how long, and whether clips of
     minors are allowed at all.
  2. A cross-club share grant on `VideoClip`, scoped to one event, revocable, with its own RLS policy and audit
     record. The existing `shareToken` and `sharedWithIds` are not that grant.
  3. A migration adding `FamEventResult.videoClipId`, validated against the grant.
- **Smaller scope, if the Owner chooses it.** For a club's internal event, linking only the club's own clips needs
  steps 0 and 3, plus the tests.
- **Security requirements:**
  - `VideoAsset` and `VideoClip` are club-private under FORCE RLS.
  - The organiser reads a clip only through an unexpired, unrevoked grant for that event.
  - Every grant, read and revocation is audited.
  - A minor's clip follows the consent decision with no default allowance.
- **Acceptance criteria:**
  - Integration tests on real PostgreSQL prove the organiser is refused without a grant, after revocation, after
    expiry and for another event.
  - Each test has a negative control that fails when the policy is removed.
  - The migration is additive and reversible.
  - P37 shows the link in EN, DE and AR, at 1440 and 390.

### E2 · AI Tactical Brain

- **What exists.** `analyzeMatch` and `analyzeTeam` in `src/tactical/tactical-ai.service.ts`. There is no challenge,
  submission or evaluation API.
- **Dependencies, in order:**
  1. A defined challenge format: what an entrant submits, for example a line-up and instructions against a fixed
     scenario.
  2. A deterministic evaluation function in the tactical module, registered in `src/algorithms/registry.ts`, with its
     own tests and Owner approval.
  3. A results writer that records the score through the Events `results` path, so it is audited like a human
     organiser's result.
- **Security requirements:**
  - The evaluation reads only the submission and the published scenario, never another club's data.
  - It writes nothing except through the results path.
  - Until it is approved, `AI_TACTICAL_CHALLENGE` results come from the organiser, as now.
- **Acceptance criteria:**
  - The same submission always scores the same, tested.
  - Scores are reproducible from the stored submission and the algorithm version.
  - The algorithm registry test covers the new entry.
  - The result shows the algorithm and its version, not "AI judgement".

### E3 · Operations Research

- **What exists.** `generateRoundRobinFixtures` in `src/competition/competition.service.ts` draws matchdays a number
  of days apart. There is no in-day slot placement, no facility or venue model, and no resource model or solver.
- **Dependencies, in order:**
  1. **Tournament slot scheduling:**
     - an approved hand-off from confirmed event entries to a competition's teams, which is a cross-club write;
     - a slot scheduler over pitches × time slots with a minimum rest between a team's matches, registered as an
       algorithm with tests;
     - fixtures written through `createFixture`, so the Events clash detection sees them.
  2. **Facility allocation:** a club-owned, bookable facility model with capacity, before any allocation.
  3. **Resource optimisation** (staff, transport, equipment): resource models first, then a solver chosen against an
     open-source option such as OR-Tools, measured, with any spend proposed and approved first. EUR 0 is the
     default.
- **Security requirements:**
  - The hand-off writes only entries in `REGISTERED` status, for the event's own competition, through an audited
    system path registered in `rlsSystemPaths`.
  - Facilities are club-owned under RLS.
  - The scheduler reads no data outside the event.
- **Acceptance criteria:**
  - The scheduler's tests prove no team plays two matches in one slot, the minimum rest holds and no pitch is
    double-booked, each with a negative control.
  - The schedule for 64 teams × 3 days is measured against a stated time budget.
  - Generated fixtures appear in the Events clash list.

### E4 · Agents Operations Room

- **What exists.** `src/platform/agents/catalog.ts` registers ten running agents with
  `autonomyCeiling: AutonomyLevel.APPROVE`. Their outputs are declared in `src/security/ai-read-policy.ts`, and
  `tests/agents-registry.unit.test.ts` fails on drift.
- **Dependencies, in order:**
  1. An Owner decision on which agent may read events (for example the operations agent), and whether it may only
     draft or may also act.
  2. A read tool such as `getClubEvents` in `src/workers/agent-handlers.ts`, built over the existing club-lens
     services so it inherits their RLS.
  3. The manifest and read-policy changes in one reviewed PR, with the registry test updated.
- **Security requirements:**
  - The agent reads in the club's RLS context only.
  - Any action, such as entering a team, stays behind the human-approval path (`APPROVE`).
  - The agent gets no write tool without a separate Owner decision.
  - No DRAFT manifest without a tool behind it.
- **Acceptance criteria:**
  - The registry and read-policy tests pass with the new declaration.
  - An integration test proves the tool returns only the calling club's events and fails without the RLS context.
  - An agent action reaches the approval queue and does nothing until a human approves it.

### E5 · Event Artwork Library (Owner-managed)

- **What exists.**
  - PR #205 draws every banner from one of ten vector templates in `public/events/events-art.js` (a floodlit
    stadium, a pitch, rim-lit players, a trophy, a podium and so on). The Owner assigns one per event type in
    Events design (`FamEventDesign`, which is versioned and audited); an organiser may choose one for a single
    event (the `ARTWORKS` enum in `src/events-center/rules.ts`). These are illustrations, not photographs.
  - An upload pipeline already exists for white-label assets: `src/services/admin-asset.service.ts`, with a MIME
    whitelist, size caps, a sha256 checksum, the local or S3 storage adapter (`src/lib/storage/`) and an audit
    entry. Storage keys are guarded by `src/security/storage-keys.ts`. The pipeline is scoped to one club and
    marked `@ts-nocheck`.
  - The CSP's `img-src` already allows `'self'`, `data:`, `blob:` and `https:`.
- **Dependencies, in order:**
  1. **An Owner decision on licensing and image rights:**
     - which sources are allowed: commissioned, licensed stock or club-owned;
     - who may upload: the Owner only, or clubs too;
     - what is kept with each image: the licence, its holder, its expiry and the credit line.
     Realistic imagery of identifiable players needs image rights and consent, so this is a legal decision as
     well as a product one.
  2. **Asset pipeline type safety:** export `PayloadTooLargeError` and `UnsupportedMediaTypeError` from
     `src/utils/errors`, then remove `@ts-nocheck`. Then extend the pipeline to a platform scope, rather than
     building a second one beside it.
  3. **A migration for a platform-scoped library** (for example `FamEventArtwork`):
     - fields for the template or image kind, storage key, content type, size, dimensions, checksum, licence,
       status and version;
     - FORCE RLS: every club can read it; only the Owner, in system mode, can write it.
     - Events and the design refer to a library item by id beside today's enum, so existing events keep
       working unchanged.
  4. **Server-side processing:**
     - re-encode every upload, which also strips EXIF and GPS metadata;
     - derive 16:9 WebP or AVIF sizes for 640, 1280 and 1920 px;
     - enforce byte and pixel limits. `sharp` is already an optional dependency.
  5. **Delivery:** from S3-compatible storage through the existing adapter, same-origin or by signed URL, with
     cache headers. No new third-party origin.
  6. **UI:**
     - Owner, in Events design: upload, preview on a real card at 1440 and 390 px, set the crop focal point,
       assign to an event type, retire.
     - Club organiser: picks from the library for a single event.
- **Security requirements:**
  - Only the Owner writes to the library. Every change is audited (`events.artwork.*`), and so is every refusal.
    Clubs only read.
  - Uploads are checked by their content (magic bytes), not by the type the client declares.
  - SVG uploads are refused, because SVG can carry script.
  - Byte and pixel limits are enforced, and re-encoding removes metadata.
  - Storage keys sit under a platform root asserted by `storage-keys.ts`. No club can write or overwrite one.
  - The CSP stays the same or gets narrower.
  - Retiring an image never breaks an event: the event falls back to its template.
- **Acceptance criteria:**
  - **PostgreSQL integration test:**
    - the Owner uploads and assigns an image, and both test clubs' cards draw it;
    - a club administrator's upload is refused with 403 and audited;
    - a write in club-mode RLS is denied;
    - a retired image falls back to its template.
  - **Hostile uploads:** SVG, polyglot, oversized and EXIF/GPS-carrying files are refused or stripped, each
    with a negative control.
  - **Browser proof (P37 style):**
    - EN, DE and AR at 1440 and 390 px;
    - the banner keeps its fixed 16:9 box, so the page does not shift as it loads;
    - axe finds nothing; there is no CSP violation;
    - the banner stays decorative (`aria-hidden`), as it is today.
  - **Budget:** a banner is at most 150 KB as WebP at 1280 px, and the Events page's largest-contentful-paint
    time does not regress.
  - An image cannot be assigned until its licence fields are filled.
- **Cost:** EUR 0 to build on the existing storage and pipeline. Licensed photography or commissioned 3D artwork
  is a spend that the Owner approves first.

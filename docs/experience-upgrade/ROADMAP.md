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
| Violet for the selected tab or control | `--purple` (app.css) on `aria-pressed` controls of the stage | violet is not yet a platform-wide accent — see decision D1 |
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
| Drill presentation engine (Training) | `public/de3d.js`, `app.js` `_de*` | Babylon.js + 2.5D canvas fallback | pending (W5): shares the Babylon load already |
| Design Studio product 3D | `public/product-design/pd-3d.js` | Babylon.js | pending (W8) |
| Neural Digital Twin (Owner) | `public/neural-twin/` | Babylon.js | pending (W7) |
| Infrastructure City, Agents Room, Architecture View, Cyber Defense, Data Vault, System (Owner) | `public/infrastructure-city/` … | DOM/SVG | pending (W7) |
| Formation / lineup boards, Match Centre, Video Intelligence | `public/app.js` | DOM/SVG/video | pending (W6) |

## 5 · Decisions waiting for the owner

- **D1 — platform accent.** The reference's violet active state is used inside the tactical stage only (`--purple`).
  Making violet the platform-wide accent would change CLAUDE.md's rule that amber is the competition's accent. Not done.
- **D2 — Design Core adoption.** Admitting club-facing components to the `--fam-*` namespace is a governance change to
  `tools/tokens/scripts/verify.mjs`. The stage uses `app.css` variables instead, so it needs no decision to ship.
- **D3 — realistic player models.** The stage draws stylised figures (capsule body, team colour, number). Realistic
  rigged players need licensed assets and a per-player identity pipeline; the drill engine's CesiumMan (CC-BY 4.0) is a
  walking test figure, not a footballer.

## 6 · Workstreams

| ID | Workstream | Status | Depends on |
| --- | --- | --- | --- |
| W1 | Shared Tactical 3D Stage | **done** | — |
| W2 | Squad simulation on the 3D stage (2D/3D switch, presets, fullscreen, scene sync, persistence) | **done** | W1 |
| W3 | Design System Control governs 3D standards | **partial** | W1, D2 |
| W4 | Shared floating, movable, resizable glass panels with saved layouts | pending | — |
| W5 | Training drill engine on the shared standards (render on demand, adaptive resolution, context loss) | pending | W1 |
| W6 | Match Centre and Video Intelligence on the stage (event positions; tracking only where recorded) | pending | W1, real data |
| W7 | Owner environments in 3D, bound to registered entities | pending | W1 |
| W8 | Design Studio fabric, lighting presets, version comparison | pending | — |
| W9 | Visual regression with pixel baselines | **partial** | W1 |
| W10 | Platform-wide visual identity to the reference | blocked | D1 |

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

### W3 · Design System Control — partial

Done: the stage's stylesheet is registered in the Design System graph (`src/design-system/generated/design-system-graph.json`,
37 stylesheets); its colours come from `app.css`'s official variables; the rendering standards are one table in the
engine, pinned by `tests/tactical-3d.unit.test.ts`. Pending: surfacing the 3D standards (tiers, budgets) in the Design
System Control room and registering the stage in `tools/components/registry.json` (needs a Storybook case).

### W9 · Visual regression — partial

Done: P36 captures real-browser screenshots of the stage (desktop presets, tablet and phone touch, RTL) and of the
Squad simulation in English, Arabic and German, desktop and phone, and records an interaction video. Pending: pixel
baselines that fail on drift (the screenshots are deterministic — adaptive resolution is pinned for them — but no
image is compared yet).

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

Not merged, not deployed. Branch `claude/peaceful-allen-57rti9`. Merge and deployment wait for the owner's approval
(CLAUDE.md).

## 10 · Known limitations

- Frame rate on real hardware is unmeasured (see §8).
- Player figures are stylised, not realistic models (D3).
- In the first, video-recorded desktop context of P36 a 2 px focus-coloured edge appears around the canvas although no
  element matches `:focus-visible`; it does not appear in any other context or in a reproduction. Unexplained; the
  reference screenshots are taken from a clean context.
- The simulation's existing inline styles produce CSP `style-src-attr` reports (pre-existing, §8).
- Touch on the canvas captures gestures (`touch-action: none`); on a phone, the page scrolls from outside the pitch.

## 11 · Next, in order

1. W5 — the drill engine on the shared standards (the largest existing 3D surface after the simulation).
2. W4 — one movable, resizable, persistent glass panel shared by the simulation's Brain / Decisions / Prediction
   panels and the squad command windows.
3. W6 — Match Centre: event positions on the stage, labelled; tracking only where it is recorded.
4. W9 — pixel baselines for the P36 screenshots.
5. D1 / D2 with the owner, then W10.

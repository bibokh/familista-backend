# Events Center — browser proof screenshots (P37)

Captured on 15 December 2026 (refreshed for the global publishing corrections) by `tools/components/events-proof.cjs` (P37), in Chromium,
against the PR's head on a local PostgreSQL 16 database seeded by the proof itself (no
production data). Desktop is 1440 × 900 and mobile 390 × 844, both at device scale 2.
Stored as WebP (quality 90, full captured resolution); every run of the proof writes the
same views as PNG to its output folder.

| File | What it shows |
|---|---|
| `p37-club-desktop-en-GB.webp` | Club Workspace → Events: banners, category rail, filter tabs, calendar, upcoming, countdowns |
| `p37-club-desktop-de-DE.webp` | The same page in German |
| `p37-club-desktop-ar.webp` | The same page in Arabic, right to left |
| `p37-club-desktop-{en-GB,de-DE,ar}-detail.webp` | The floating event panel in each language |
| `p37-club-desktop-en-GB-clash.webp` | The entry list naming a Match Center fixture the team already has at that time |
| `p37-club-desktop-en-GB-registered.webp` | After registering through the panel |
| `p37-club-desktop-en-GB-after-design.webp` | The club card after the Owner changed the category's accent |
| `p37-club-mobile-{en-GB,de-DE,ar}.webp` | The Events page at 390 px in each language |
| `p37-owner-{en-GB,de-DE,ar}.webp` | SYSTEM → Events Control Center, overview |
| `p37-owner-{en-GB,de-DE,ar}-events.webp` | The Control Center's list of every event |
| `p37-owner-en-GB-approval.webp` | Approving a club's public event through the shared dialog |
| `p37-design-en-GB-edited.webp` | Design System Control → Events design, after the Owner's change |
| `p37-design-ar.webp` | Events design in Arabic |
| `p37-publishing-{desktop,mobile}-*-global.webp` | The **Global events** filter: Familista's events only, each labelled *Global event · Familista Platform* (desktop in EN, DE, AR; mobile in EN, AR) |
| `p37-publishing-{desktop,mobile}-*-club.webp` | The **Club events** filter as the club's organiser sees it: its draft (*Draft*, not yet seen by members), its published events (*Published*), each labelled *Club event · Home FC* |
| `p37-design-en-GB-saved.webp` | Events design after **Save design**: the success line says the version and that no event was created or published |
| `p37-owner-en-GB-control-from-design.webp` | The Global Events Control Center opened from Events design in one step: ownership and publication state on every row |

Every banner is one of the ten artwork templates in `public/events/events-art.js` (a floodlit stadium, a pitch and
rim-lit players, a trophy, a podium…), drawn in the colour of its event type. They are illustrated vector scenes,
not photographs: realistic player imagery needs licensed photography or 3D assets, which the platform does not hold.

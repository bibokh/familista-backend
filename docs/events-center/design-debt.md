# Events Center — design control and tokenization debt

The Owner's decision for PR #204, 15 December 2026: accept the existing architectural restriction for now, do not
start Stage 2c (aliasing the legacy colour variables to the Design Core tokens) in this PR, keep every configurable
Events design property under the Owner's control in Design System Control, and record the remaining debt
accurately. This file is that record.

## What the Owner controls, and how

**Events design** in Design System Control (`public/design-system/events-design.js`, served by
`src/events-center/design.service.ts`) holds the platform's look for events. It is one row, `FamEventDesign`.

- **Who can change it.** Only the Owner. Anyone else is refused, and the refusal is audited. Every change is
  versioned, and a stale edit gets a 409.
- **Category accent.** For each of the ten event categories, the Owner picks an accent from a curated set of eight:
  amber, violet, green, blue, rose, teal, orange, slate (`ACCENTS`, `src/events-center/rules.ts`). The Owner can
  also leave the category on its built-in accent.
- **Banner artwork.** For each category, the Owner picks one of ten drawn emblems (`ARTWORKS`), or leaves the
  built-in one.
- **Default layout.** List or grid, for every club's Events page (`LAYOUTS`).

**A club organiser** may choose an accent and an artwork for an event of their own, from the same curated sets.
The server validates both (`z.enum(ACCENTS)`, `z.enum(ARTWORKS)`), so a club cannot introduce a colour. An event
with no choice of its own follows the Owner's design for its category, then the category's built-in look
(`resolveStyle`). P37 checks this in a browser: the club card changes when the Owner changes the category's accent.

No interface colour of the Events Center is configurable anywhere else. In particular, no hex value is ever
accepted from a request.

## The restriction, and why the stylesheet holds raw colours

The Design Core tokens (`--fam-*`) may be consumed only under `public/design-system/` until Stage 2c is approved.
`tools/tokens/README.md` and the token verifier enforce this. The club workspace's own variables (`--tx-*`, used
across `public/app.css` as `var(--tx-n, #literal)`) are declared nowhere, so each of those expressions always
resolves to its literal. `public/app.css` carries 6,980 raw colours on this basis. `public/events/events.css`
follows the same convention, because it renders inside the same workspace.

## The 199 raw colours in `public/events/events.css`

Each literal was classified by the rule it appears in. They are counted by `tests/design-system-components.unit.test.ts` against `tools/components/colour-baseline.json`,
which may fall and never rises without a reviewed change. The breakdown:

| Group | Count | What it is | Owner-controlled? |
|---|---:|---|---|
| Category palettes (`.ev-acc--*`) | 48 | Eight accents × six stops (four from light to deep, two background stops). | Yes, by choice: the Owner and organisers pick which palette; the palettes themselves are fixed artwork. |
| Banner artwork paints | 22 | Spotlights, pitch lines and emblem shading of the cinematic banner. | No. Part of the drawing. |
| State colours | 10 | Open, live, full, closed and cancelled chips and the countdown's urgency. | No. They mean a state, and the platform's state colours are fixed by rule. |
| Text colours as `var(--tx-n, #literal)` | 73 | The workspace convention; the variable is declared nowhere, so the literal applies. | No. This is legacy debt shared with all of `app.css`. |
| Interface tints, hairlines and glass | 46 | Panel gradients, borders, blurred backdrops, matching Training's surfaces. | No. Same surfaces as every workspace panel. |
| **Total** | **199** | | |

Of the 199, the 70 artwork colours (palettes and paints) are justified by the banner artwork: they *are* the
artwork. The other 129 are the same interface debt every workspace stylesheet carries, not something the Events
Center introduced.

## What Stage 2c would change here, when it is approved

1. Declare `--tx-*` (and the workspace surface variables) as aliases of Design Core tokens in one place, so the
   73 text colours and 46 surface colours follow the Owner's tokens. No pixel should change.
2. Replace the 10 state colours with the Design Core's semantic status tokens.
3. Leave the 70 artwork colours as they are. Express each palette as a token set only if the Owner wants palettes
   editable, which would be a product decision; today they are deliberately curated.
4. Lower the baseline in `tools/components/colour-baseline.json` as each group moves. The ratchet then holds the
   gain.

Until then, nothing in this PR adds a colour outside these groups. The ratchet fails any change that does.

---
name: familista-ui-quality
description: "Quality checklist for Familista interface work: accessibility (skip link, landmarks, focus, contrast, touch targets, reduced motion), interaction states (hover, active, focus, loading, empty, error), responsive checks, honest content, and the structure of public marketing pages. Use when building or reviewing a Familista screen, panel, component or public page. It never sets fonts, colours, type sizes, spacing or icons: those come from the Familista design system (CLAUDE.md, the stylesheet of the surface being changed, and the Design Core tokens inside Design System Control), which always takes precedence over this file."
---

# Familista UI quality

A checklist that sits **under** the Familista design system. Adapted from
`elayadesign/ai-design-skills` (MIT, see `LICENSE` in this folder); only the rules compatible
with Familista were kept.

## Precedence

1. The Owner's explicit instruction.
2. `CLAUDE.md` (design is part of the feature, localization is part of the feature) and the
   design system: the shared `_lg*` building blocks, the room conventions, and each surface's own
   stylesheet.
   - The Design Core tokens (`public/tokens/familista-tokens.css`) belong to Design System Control
     alone. No other production file references their namespace (`tests/design-tokens.unit.test.ts`).
   - The rest of the app styles with its own stylesheet's variables (in `public/app.css`: `--bg`,
     `--card`, `--bd`, `--tx`, `--radius`, `--shadow`, the theme's focus colour).
3. This file.

This file never chooses a typeface, colour, type size, spacing value, radius, icon set or
gradient policy. Familista uses Inter and Noto Sans Arabic, dark gradient surfaces with a hairline
border, and amber as the competition accent. Do not "fix" any of them
toward another system. Copy rules from other design systems (for example "no hyphens") do not
apply either: the catalogue is keyed by the English a screen already says, and rewording a
string breaks its translations.

## 1. Accessibility (WCAG 2.2 AA)

- **Skip link and landmarks.**
  - The app shell's skip link is the first stop. It takes focus to the page's own `<main>`, and
    never changes the route.
  - There is exactly one main landmark. The rooms draw their own `<main>`; for a page that draws
    none, the page region takes `role="main"` (`_mainLandmarkSync` in `public/app.js`).
  - Keep `<nav>`, `<main>`, `<section>` and heading order meaningful.
- **Focus.** Every interactive element has a visible focus ring with a contrast of at least 3:1.
  Never `outline: none` without a replacement. Opening a panel moves focus into it, and closing
  it returns focus to the control that opened it.
- **Contrast.** Body text at least 4.5:1, and large text (24px and up, or 18px bold and up) at
  least 3:1. Icons, input borders and focus rings at least 3:1. On a gradient, measure at the
  lightest end.
- **Colour is never the only signal.** Pair a state colour with an icon, a label or a weight.
  Green and red mean a result or an availability state and nothing else (CLAUDE.md).
- **Touch targets** at least 44 × 44 CSS px on touch layouts.
- **Labels.** Every input has a label. An icon-only button has an `aria-label` that goes through
  the bundle (`data-i18n`, CLAUDE.md), so it is translated.
- **Right to left.** Use logical properties (`inset-inline-start`, `margin-inline-end`). A back
  or forward arrow is `_dirArrow()` / `window.famDirArrow` (CLAUDE.md).
- **Proof.** Run axe (WCAG 2.2 AA) on the region in the browser proof. Do not claim compliance
  without it.

## 2. Motion

- Animate only `opacity` and `transform` (CLAUDE.md: nothing moves that the reader did not move).
- Use the surface's own durations: the Design Core duration tokens inside Design System Control,
  and short literal durations elsewhere.
- Under `prefers-reduced-motion: reduce`, each surface handles its own motion. The Design Core
  tokens go to 0ms, and a stylesheet with literal durations gets its own `prefers-reduced-motion`
  rule (`transition: none`), as the Lab and the league screens do.
- Never add a global `!important` override. Some rooms read computed durations, and the Lab proof
  pins "animates nothing" as `0s`.
- Never attach work to an unthrottled `scroll` listener. Use `IntersectionObserver` or
  `requestAnimationFrame`.

## 3. Interaction states

Every interactive element and data view ships with its full set:

- **Hover and active**: a background shift or `transform` only.
- **Focus**: visible, as in section 1.
- **Loading**: a skeleton the size of the content it stands in for (CLAUDE.md: stable layout),
  not a spinner that resizes the panel.
- **Empty**: names what is missing and what would fill it (`_lgEmpty`, `K.emptyState`).
- **Error**: inline and specific ("Upload failed. The file is over 20 MB."). Never
  `window.alert()`. Prefer the room's own confirm panel to `window.confirm()` for new work.
- **Disabled**: visibly disabled, with the reason available. No control that points at `#`.
- The current page or tab is indicated (`aria-current`, `aria-selected`).

## 4. Responsive

- Check at **390px** and at **1440px**. No sideways scroll, buttons keep their text inside, and
  the primary action is visible in the first screen.
- Workspaces keep their escape hatch (`max-width: 980px`, `max-height: 620px`), which returns the
  page to normal scrolling rather than crushing panels (CLAUDE.md).
- Align shared elements across side-by-side cards (titles, figures, buttons start at the same
  line).

## 5. Honest content

- **Never invent facts.** A measured zero renders `0`; a figure the platform does not keep
  renders `—` (CLAUDE.md). No placeholder numbers, names or testimonials in product screens.
- **Public claims** come only from `docs/launch/claims.json` with status `verified`
  (`tests/launch-claims.unit.test.ts`).
- **System messages** are calm and specific. Confirmations name what happened ("Invoice sent to
  Dana"). Errors say what failed and what to do next. No exclamation marks.
- Avoid filler: "revolutionize", "supercharge", "cutting edge", "effortless", "world class".
- Club, player, coach and competition names are data: `data-user-content`, never translated.

## 6. Public marketing and landing pages only

For a public page such as the Owner-gated landing page, decide the content before the visuals:

- **One offer, one audience, one primary action.** No competing calls to action above the fold.
- **Above the fold**:
  1. a headline (outcome plus audience);
  2. a subheadline that adds the specifics;
  3. the primary action (a verb plus what the visitor gets);
  4. one proof signal;
  5. a product visual.
- **Then**:
  1. problem to solution;
  2. three to five benefits written as outcomes;
  3. how it works in three steps;
  4. proof beside the claim it supports;
  5. an FAQ;
  6. risk reversal, but only what is true (CLAUDE.md: no commercial-readiness claim without
     evidence);
  7. the same primary action again.
- **Ship requirements**:
  - privacy and terms links;
  - a branded 404;
  - client-side validation;
  - `<title>`, meta description and social tags;
  - alt text on every meaningful image;
  - the 390px check.
- **Indexing.** Mark time-bound or invitation-only pages `noindex`.

## 7. How the standard is enforced

It is not advisory. These run without anyone remembering them:

- **`npm run ui-quality:check`**, also run by `npm test` through `tests/ui-quality.unit.test.ts`.
  `scripts/ui-quality-audit.js` reads source and holds three figures at or below
  `scripts/ui-quality-baseline.json`:
  - native `alert`/`confirm`/`prompt` calls, counted from the syntax tree;
  - hand-authored stylesheets that animate with literal durations and have no reduced-motion rule
    of their own;
  - `outline: none` declarations.
- **P32, the browser audit**, run with the design proof in CI (`tools/components/ui-quality-audit-proof.cjs`).
  - It opens a route of every area, as the Owner and as a club, at 1440 and 390 and in Arabic.
  - It runs axe (WCAG 2.2 AA) and checks sideways overflow, the main landmark, CSP and native dialogs.
  - It fails when a route gains a violation against `tools/components/ui-quality-baseline.json`.
  - A new area adds its route to `ROUTES` there.
- **P33, the platform dialog** (`tools/components/ui-dialog-proof.cjs`). `window.famDialog` (alert, confirm,
  form) is the only way to ask a question. P33 proves its role, focus, Tab trap, Escape, inline validation,
  Arabic, 390px and axe in the browser.
- **P34, the keyboard** (`tools/components/ui-focus-proof.cjs`). It walks a route of every area with Tab and
  photographs each control focused and not focused.
  - It fails a control whose pixels do not change, which means focus is not visible (2.4.7).
  - It fails a visible element wired for a click that no keyboard can reach (2.1.1).
  - It fails a sidebar item the keyboard skips.
  - A `<div>` or href-less `<a>` that acts as a control takes `role`, `tabindex="0"` and `data-key-activate`,
    and Enter or Space then clicks it.
  - Its baseline (`tools/components/ui-focus-baseline.json`) is empty.
- **P35, touch** (`tools/components/ui-touch-proof.cjs`). It opens a route of every area at 390 × 844 with a touch
  screen and measures every control a finger can reach.
  - It fails a kind of control smaller than 44 × 44 that is not in `tools/components/ui-touch-baseline.json`,
    and a route that scrolls sideways.
  - Its baseline holds one exception, with its reason (a data mark whose agent opens from a 44px row too).
  - The fix is `min-width` / `min-height: 44px` under `@media (pointer: coarse)` in the control's own
    stylesheet, so a mouse layout keeps its density.
- **A feature's own proof** checks its region with axe and walks it in English, German and Arabic,
  as P31 section 4 does.

A baseline only ever falls. Raising one is a reviewed decision, never a way to make CI pass.

## Checklist before calling UI work done

- [ ] Design system untouched: each surface's own stylesheet, the `_lg*` blocks, Inter and Noto Sans Arabic, the amber accent; Design Core tokens only inside Design System Control
- [ ] Skip link and landmarks intact; focus visible; axe clean on the region
- [ ] Contrast 4.5:1 for body text and 3:1 for large text and UI parts; colour never the only signal
- [ ] Hover, active, focus, loading (skeleton), empty, error and disabled states present
- [ ] Only `opacity` and `transform` animate; reduced motion respected
- [ ] 390px and 1440px: no sideways scroll; the escape hatch is kept
- [ ] Every string in the catalogue or bundle, in every locale (`npm run i18n:check`); RTL checked
- [ ] No invented figures, names or claims

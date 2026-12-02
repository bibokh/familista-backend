# Familista — repository rules

Rules that apply to every change made in this repository, by anybody, with or
without an assistant. They are here because each one has already been learned
the expensive way.

---

## Design is part of the feature, not a follow-up

> **Every Familista feature must be implemented with production-quality
> professional UI/UX as part of the same task. Functional correctness alone is
> not sufficient. New UI must follow Familista's existing design system,
> interaction patterns, accessibility, responsiveness, i18n, visual hierarchy,
> stable layout, and premium product quality. Do not wait for a separate
> redesign request.**

A feature that works and looks unfinished is unfinished, in the same sense as
one that returns the wrong number. "Make it professional" is not a follow-up
ticket; it is the same ticket. Nobody should have to ask twice.

### What that means in practice

**Use the system, do not invent beside it.** The competition screens are built
from `_lgPanel`, `_lgIdent`, `_lgCrest`, `_lgChip`, `_lgStatusChip`, `_lgForm`,
`_lgMetric`, `_lgEmpty`, `_lgFloat` and `_lgVersus`, and the surfaces they draw
are Training's: a dark gradient, a blurred backdrop, a hairline border, a 16px
radius. A new screen that needs a panel uses that panel. A new screen that needs
a different panel is a change to the shared one, not a second one beside it.

**Colour means something.** Amber is the competition's own accent — identity, a
leader, the current club. Green and red mean a result or an availability state
and nothing else. A highlight is an edge, a hairline or a whisper of tint; a
filled block of colour across a row is not a highlight, it is a mistake.

**Nothing may move that the reader did not move.** Opening a panel, switching a
tab or loading a section must not shift one pixel of what is underneath. That
means: floating panels are `position: fixed` and animate on `opacity` and
`transform` only; a workspace is a fixed-height flex column whose body scrolls
inside itself with `scrollbar-gutter: stable`; a skeleton is the size of the
content it stands in for; and a repaint touches the one region that changed.
`tests/league-premium.unit.test.ts` pins each of those.

**Show what is recorded, and say so when nothing is.** A measured zero renders
as `0`; a figure the platform does not keep renders as `—`. They are different
answers. Every panel has an empty state that names what is missing and what
would fill it. No placeholder numbers, ever.

**Stay on one screen.** Prefer an internal tab, a floating panel or a
contextual overlay to a page that has to be navigated away from and back to.

**Back points back in every language.** A control that goes back (or pages
forward) writes its arrow once, in `<span class="fam-dir-ic" aria-hidden="true">←</span>`
— `_dirArrow()` in `app.js`, `window.famDirArrow` from a module — and the
stylesheet mirrors it right to left. An arrow that means data flow, movement on
the pitch, time or a key is plain text and keeps its direction.
`tests/rtl-navigation-a11y.unit.test.ts` holds the line.

**Responsive and translated, in the same commit.** Every workspace carries an
escape hatch (`max-width:980px`, `max-height:620px`) that returns the page to
normal scrolling rather than crushing panels, and every new string goes through
the catalogue below before the feature is called done.

---

## UI quality is a standard, not a pass

> **Every interface change meets `.claude/skills/familista-ui-quality`, and the platform proves it
> automatically. A figure the audits measure may fall; it never rises.**

- `npm test` runs the static ratchet (`npm run ui-quality:check`, `scripts/ui-quality-audit.js`).
  - No new native `alert`/`confirm`/`prompt`: the module's own panel or the shared dialog instead.
  - No stylesheet that animates with literal durations goes without its own `prefers-reduced-motion`
    rule. Never a global `!important` override: rooms read computed durations.
  - No new `outline: none` without a visible replacement.
- The design proof runs P32 (`tools/components/ui-quality-audit-proof.cjs`): axe (WCAG 2.2 AA),
  sideways overflow, one main landmark, CSP and native dialogs.
  - It covers a route of every area, at 1440 and 390 and in Arabic.
  - It ratchets against `tools/components/ui-quality-baseline.json`.
  - A new area adds its route.
- Names contain what a control shows (WCAG 2.5.3). Touch targets are 44 × 44 on touch layouts (P35: `min-width` and
  `min-height` under `@media (pointer: coarse)`, in the stylesheet that draws the control).
  Every page has exactly one main landmark.
- Questions go through `window.famDialog` (P33). Every control is reachable by keyboard and shows its
  focus (P34; a control drawn as a `<div>` takes `role`, `tabindex="0"` and `data-key-activate`).

## Localization is part of the feature, not a follow-up

> **Any feature containing user-facing text is incomplete until all text uses the
> Familista i18n system and all supported locale files are synchronized. Never
> wait for a separate localization request.**

A feature that renders English into a Spanish session is a broken feature, in
the same sense as one that renders the wrong number. It does not become finished
when somebody later asks for translations; it was never finished. Treat
"the strings are not translated yet" exactly as you would treat "the endpoint is
not written yet".

### How Familista translates, in one paragraph each

There are two mechanisms, and both were here before you. **Do not add a third.**

**The catalogue** — `public/i18n/catalogue/<tag>.json` — is the one that carries
most of the interface. It is keyed by the English the screen already says, so
`"Match Centre"` is itself the key, and `public/i18n/dom.js` swaps the text as
the DOM is drawn. Nothing at the call site changes: you write English into the
markup and the string is translated because it is in the catalogue. A digit run
is replaced by a slot, so `"%d players"` is one entry that answers every count,
and `…|plural` holds one form per plural category the language actually uses.

**The bundle** — `public/i18n/locales/<tag>.json` — is the key-based one, read
through `t('navigation.squad')` or `data-i18n="navigation.squad"`, and applied by
`public/i18n/apply.js`. Use it where the English cannot be the key: an
abbreviation whose translation collides with an ordinary word (`TEAM` → Brazilian
Portuguese `TIME`), an `aria-label` with no visible text, anything where two
different English strings must stay distinct. A cell owned by a bundle key must
carry `data-no-i18n` so the catalogue pass does not translate it a second time.

### What is never translated

Club names, player names, coach names, stadium names, competition names, and
anything a user typed. These are data, and translating them is a bug. Mark them
`data-user-content` in the markup so the catalogue pass leaves them alone. The
same goes for IDs, API routes, enum tokens, code identifiers and technical
strings — do not invent translations for them to make a number look better.

### The locale registry is the single source of truth

`src/i18n/locales.ts` declares which languages exist. `public/i18n/config.js`
mirrors it and a test pins the two together. Nothing else may hold a list of
languages, and no script, test or comment should state how many there are —
adding a locale to the registry must be enough for the tooling to start
demanding files for it. The base locale is `en-GB` and does not change.

### Before you call a feature done

```
npm run i18n:check      # every locale complete; nothing new left untranslated
npm run i18n:sync       # what is missing, per locale — writes nothing by default
npm test                # includes the same check, so CI cannot miss it
```

`i18n:check` fails on a missing bundle key, a key the source asks for that does
not exist, an incomplete catalogue, a malformed locale file, a registry that has
drifted from its mirror, or a growth in the number of untranslated strings. The
last of these is a ratchet against `scripts/i18n-baseline.json`: the backlog that
predates the rule is tolerated, adding to it is not.

`i18n:sync` fills only keys that are **absent**. It never overwrites an existing
translation — there is no flag that makes it. Without a translation provider it
reports the work rather than inventing it; with `--provider=passthrough` it fills
gaps with English and records every one in
`public/i18n/_pending-translation.json`, so a placeholder is never mistaken for a
translation. Real translation runs through `--provider=anthropic`, which uses the
`@anthropic-ai/sdk` dependency the repository already has and the
`ANTHROPIC_API_KEY` it already reads, and only when that key is set.

`scripts/i18n-walk.js` opens the running app in a browser and reports what is
still English on screen. That is the check that proves a language works; run it
when you have changed a lot of interface.

### Adding a language

Add the entry to `src/i18n/locales.ts` and the identical entry to
`public/i18n/config.js`, create `public/i18n/locales/<tag>.json` and
`public/i18n/catalogue/<tag>.json`, then `npm run i18n:sync` to see what is
missing and `npm run i18n:check` to confirm it is complete. Set `dir: 'rtl'` for
a right-to-left language and check the dynamically opened panels — modals,
drawers and dropdowns are where RTL breaks, not the page behind them.

### Runtime behaviour you can rely on

A missing key never renders as `undefined`, as a raw key path, or as a blank
button: `public/i18n/i18n.js` falls through the active locale, then `en-GB`, then
a humanised form of the key's last segment. In development the miss is logged
once per key and listed by `I18N.missingKeys()`; in production it is silent. The
fallback exists so a gap is not a visible break — it is not a reason to leave the
gap.

---

## Token & Execution Efficiency

These rules apply to all future Familista tasks.

1. Minimize unnecessary token usage, tool calls and execution time.

2. Read only task-relevant files. Avoid unnecessary repository-wide searches.

3. Run targeted tests during development.

4. Run required full verification once at the final approval gate, unless
   changes invalidate prior results.

5. Never repeat successful tests without a documented reason.

6. If the same failure occurs twice, stop the debugging loop and report the
   blocker.

7. Avoid unnecessary polling, duplicate processes, excessive logs and repeated
   builds.

8. Reuse valid test results from the same commit and environment.

9. Keep progress reports short and informative.

10. For operations expected to take over 15 minutes, explain why they are
    needed before starting.

11. If execution exceeds 15 minutes, give a concise checkpoint before
    beginning additional expensive work.

12. Never weaken security or skip required CI, PostgreSQL, authorization or
    browser-security tests.

13. Do not merge, deploy or begin another stage without explicit owner
    approval.

14. Prefer: Inspect → Plan → Implement → Targeted Tests → Final Verification →
    Report → Human Approval.

15. Distinguish wall-clock execution time from actual token consumption.

16. If testing cannot be completed, report the missing verification and block
    release approval.

17. Existing security, governance and human-approval rules always take
    precedence.

---

## Engineering depth and verification

These apply to every substantial Familista task. They never override the owner's
approval gates, the security controls or the rules above, which stay where they are.

### Depth over length

The owner's working prompt, kept verbatim:

> "A simple prompt that often helps me:
>
> I want a deeper version of this task, not a bigger
> one. Before rewriting it: (1) say what a top
> professional in this field would do here that
> I’m not asking for; (2) name the rawest material
> they would start from instead of what has already
> been digested for me; (3) name the specific methods
> and tools they would use; (4) say what, other than
> you or me, would show the result is right.
> Then rewrite my prompt to ask for exactly that."

Before a major design or change, answer those four questions for yourself: what an
expert would also investigate (missing requirements, hidden risks, weak architecture);
the primary evidence (source code, schemas, raw measurements, specifications, official
standards, reproducible experiments) rather than summaries of it; the methods and tools
that actually improve the result; and the independent evidence that would show it is
right. Prefer better evidence to more text, and better verification to confident claims.
Read no more than the task needs.

### Verified, not just completed

Code that compiles and a test that passes do not prove the system is correct. An
important result is done when evidence independent of the author and the owner says
so: deterministic tests with negative controls, the failure reproduced before the fix,
measurements against stated budgets, security controls, and, for production, production
observation. Report which of these exist and which do not, and never claim more.

### Advanced systems engineering

Familista is built as a high-reliability football intelligence and club-management
platform, at the level of serious systems engineering: architecture, distributed and
real-time systems, AI/ML and multi-agent workflows under human supervision, computer
vision, secure and auditable data, automated verification, simulation, observability,
and performance at scale. Keep the whole system in view (Owner Control Plane, Club
Workspaces, Infrastructure City, Cybersecurity, Algorithms, Intelligence, Vision, Video
Intelligence, data, Design Universe, devices and sensors, roles and privacy), but never
widen an approved task without asking.

An advanced capability is proposed only with: why Familista needs it and the real
problem it solves; the primary evidence for it; the professional method that applies;
the simpler alternative; its cost; the new risks; how it will be tested independently;
whether the infrastructure can carry it; and what measurable success is. Complexity is
never a goal, and advanced never means autonomous.

### The two loops

Continuous intelligence: observe → learn → propose → simulate → test → **human
approval** → deploy → measure → learn again.

Security lifecycle: new development → security tests and controls → CI gate →
review / **human approval** → merge → deploy → monitoring.

No step marked human approval is skipped or automated away, and nothing reaches
production without explicit authorisation. EUR 0 is the default cost; any spend is
proposed and approved first.

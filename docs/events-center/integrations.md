# Events Center — platform integrations

What the Events Center reads from or writes to other Familista modules, what it deliberately does not, and what
each missing integration needs before it can be built. Written for PR #204, 15 December 2026, from the code on
the branch; every path below is the file that does the work.

## Integrated

| Module | What Events does with it | Where |
|---|---|---|
| **Match Center** (fixtures) | The entry list names any fixture the team already plays while the event runs: home or away, not cancelled or postponed, earliest first, up to five per team. The coach sees "Match · Berlin Youth League · 20 Dec, 13:31" beside the team before pressing Enter. Nothing is blocked; entering anyway stays the club's decision. | `src/events-center/clashes.ts`, `entries.service.ts` (`options`), `public/events/events-kit.js` |
| **Training Center** (sessions) | The same list names the team's training sessions that overlap the event, by their own title and duration. | the same |
| **Club operations calendar** | A confirmed entry writes a `ClubCalendarEntry` (`externalRef` = the registration) into the entering club's calendar. Withdrawing or a declined entry removes it. When the organiser moves, renames or relocates the event, the entry is rewritten; when the event is cancelled, it is removed. The last two were missing until this PR's verification found them. | `entries.service.ts` (`syncCalendar`, `followEventInCalendars`), `manage.service.ts` |
| **League / competitions** | An event can name an existing `Competition` (`competitionId`); the id is checked to exist when the event is created or edited. Events does not create, draw or score competitions. | `manage.service.ts` |
| **Teams and players** | Eligibility by age band uses the team's own kind (U8 … U23) or the player's date of birth on the event's start date. | `rules.ts` (`teamBand`, `playerBand`, `bandEligible`) |
| **Notifications** | Registration, waitlist promotion, declined entry, change of date or place, cancellation, results, awards and the Owner's publication decision each reach the users concerned through the platform's `UserNotification`. | `support.ts` (`notify`) |
| **Audit** | Every write and every refusal is recorded in the platform audit and the tamper-evident audit chain. | `support.ts` (`auditWrite`, `refuse`) |
| **Design System Control** | The Owner's Events design (category accent, banner artwork, default layout) is one versioned row, edited only by the Owner, read by every club page. | `design.service.ts`, `public/design-system/` |

### The assumption behind a match clash

A fixture records its kick-off and no length. `MATCH_BLOCK_MINUTES = 120` takes a match to hold both teams for two
hours from kick-off (ninety minutes, half-time and stoppage, rounded up). Travel, warm-up and recovery are not
counted. If the platform later records a fixture's end, `clashes.ts` should read it instead of the constant.

### Isolation

The clash reads run in the caller's own row-level-security context, the one Match Center and Training read in, and
only for teams the caller could enter. `tests/events-center.integration.test.ts` seeds two clubs' fixtures and
sessions and checks each club sees only its own; it fails if the wiring is removed.

## Not integrated, and why

Each of these was inspected. Building them now would mean inventing functionality the platform does not have,
or opening a data flow that needs the Owner's decision first.

### Video Intelligence

- **What it has.** `VideoAsset` is club-private under FORCE row-level security. `VideoClip` is declared in the schema,
  with sharing by token (`shareToken`, `shareExpiresAt`) or with named users (`sharedWithIds`). However, no migration
  creates its table: `tests/production-shape-remediation.integration.test.ts` lists it as unmigrated, so production
  has no clip table and no RLS policy for clips.
- **Blocker.** An event's results are recorded by its organiser, often the platform or another club. Linking a result
  to a participant's clip would let the organiser read another club's video, frequently of minors. No consent flow
  covers that.
- **What completing it needs:**
  0. A migration creating `VideoClip` with club isolation under FORCE RLS, before any clip can be linked.
  1. A consent decision by the Owner and legal: who may attach, who may see, for how long, and whether minors' clips
     are allowed at all.
  2. A cross-club share grant on `VideoClip`, scoped to one event and revocable, with its own RLS policy and audit.
  3. A migration adding `FamEventResult.videoClipId`, validated against that grant.
  4. Integration tests for the refusal paths.
- **Possible smaller scope.** A club's internal event linking only the club's own clips needs steps 0, 3 and 4 alone.

### AI Tactical Brain

- **What it has.** `src/tactical/tactical-ai.service.ts` exposes `analyzeMatch(matchId, clubId)` and `analyzeTeam`,
  read through `/api/v1/tactical-ai/matches/:matchId` and `/teams/:teamId`.
- **Blocker.** There is no challenge, submission or evaluation API. Scoring an `AI_TACTICAL_CHALLENGE` entry with it
  would mean writing a new evaluation engine and presenting it as the Tactical Brain's judgement.
- **What completing it needs:**
  1. A defined challenge format: what an entrant submits, such as a line-up and instructions against a fixed scenario.
  2. A deterministic evaluation function in the tactical module, registered as an algorithm (`src/algorithms/registry.ts`)
     with its own tests and Owner approval.
  3. A results writer that records the score through the existing `results` path, so it is audited like a human
     organiser's.
- Until then, `AI_TACTICAL_CHALLENGE` events take results from their organiser, like any other category.

### Operations Research

There is no operations-research engine in the platform. `src/operations/operations.service.ts` covers guardians,
attendance, payments, invoices and calendar entries, and Events already uses its calendar.

- **Tournament scheduling.**
  - **What it has.** `generateRoundRobinFixtures` in `src/competition/competition.service.ts` draws a league by the
    circle method: matchdays a number of *days* apart, from the `CompetitionTeam` rows of a competition owned by the
    caller's club.
  - **Blocker.** A three-day tournament needs several matches a day across pitches. The generator does not place
    matches inside a day, and turning other clubs' entries into `CompetitionTeam` rows is a cross-club write nobody
    has approved.
  - **What completing it needs:**
    1. An approved hand-off from confirmed event entries to a competition's teams.
    2. A slot scheduler (pitches × time slots, minimum rest between a team's matches) as a registered algorithm with
       its own tests.
    3. Fixtures written through `createFixture`, so the clash detection above sees them.
- **Facility allocation.** There is no facility, pitch or venue model; an event's place is free text. This needs a
  facility model (club-owned, bookable, with capacity) before allocation can exist.
- **Resource optimisation** (staff, transport, equipment). There is no resource model or solver. This needs the
  models first, then a solver chosen against an open-source option such as OR-Tools, measured and approved before
  any spend.

### Agents Operations Room

- **What it has.** `src/platform/agents/catalog.ts` is the governed registry of the ten running agents. An agent's
  tools and data classes are its AI permissions, its outputs are declared in `src/security/ai-read-policy.ts`, and
  `tests/agents-registry.unit.test.ts` fails on any drift.
- **Blocker.** Letting an agent read or draft events changes an agent's permissions. The repository's rules route
  that through Owner review, and a DRAFT manifest with no tool behind it would be the placeholder this PR was asked
  not to ship.
- **What completing it needs:**
  1. An Owner decision on which agent (for example the operations agent) may read events, and whether it may only
     draft or may also act.
  2. A read tool, such as `getClubEvents`, implemented in `src/workers/agent-handlers.ts` over the existing club-lens
     services, so it inherits their RLS.
  3. The manifest and read-policy changes in one reviewed PR, with the registry test updated.
  4. Any action, such as entering a team, kept behind the existing human-approval path (`autonomyCeiling: APPROVE`).

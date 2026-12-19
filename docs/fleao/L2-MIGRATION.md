# FLEAO L2 · database migration proposal

**Status: written and tested, not applied.** The Owner approved writing and testing the migration on 19 December
2026. It is `prisma/migrations/20261219100000_fleao_l2_loops/migration.sql`, tested on scratch databases only by
`tests/fleao-l2-db.integration.test.ts`. Merging it applies it to production (`scripts/render-start.sh` runs
`prisma migrate deploy`), so merging and deploying each need the Owner's separate approval (D2). Where the build
differs from the proposal below, [As built](#as-built) is the record. The L1.1 gate still holds: persistent run
records do not allow effectful autonomous workflows in production, and L2 loops still run in the LAB only.

**Decided in principle by the Owner (19 December 2026), architecture only:** the separate `PlatformApprovalRequest`
table, the dedicated `LoopRun` and `LoopRunEvent` tables, and a hash chain on the agent-governance audit categories.
The Owner's review then asked for five corrections, made in this revision and listed in
[Review findings addressed](#review-findings-addressed).

It covers the four things ROADMAP L2 lists under "A migration (needs D2)", plus how to undo them and how they will
be tested:

1. platform-scope approvals and their kinds;
2. integrity of the platform audit chain;
3. persistent run records;
4. tenant isolation for all of the above;
5. rollback;
6. acceptance tests.

ARCHITECTURE §9 proposed the shape of each change and left two choices to "measurement in L2". Those
measurements are below. In both cases they point away from the shape §9 preferred, so each was put to the Owner as a
decision. The Owner chose the recommendation each time ([Decided](#decided)).

## What was measured (main at `2f240e2`)

| Fact | Where | Consequence |
|---|---|---|
| `AIApprovalRequest.clubId` and `.agent` are both `NOT NULL`; `agent` is the `AIAgent` enum. | `prisma/schema.prisma` | A platform request (Owner scope, an agent from the registry) fits neither column as it stands. |
| `AIApprovalRequest` is read or written in 7 files, 9 `.clubId` uses in `ai-approval.service.ts` alone. | `src/` | Making `clubId` nullable changes the type at every one of them, in the club approval path AC6 says must not change. |
| `Object.values(AIAgent)` drives the runtime registry's profiles and refusals. | `src/platform/intelligence/agent-jobs.ts:107,118` | A new `AIAgent` value such as `PLATFORM` would appear there as an agent with no manifest. |
| `AIApprovalRequest` and `AIAgentJob` have no row-level security. | `prisma/migrations/` (baseline only) | Retrofitting it is a behaviour change on live club paths. A new table can be created already enforced, as the Design Studio tables were. |
| `AIAgentJob`: `clubId NOT NULL`, 60 call sites in 14 files, `status` is `AutomationStatus`, which two other models share. | `prisma/schema.prisma`, `src/` | It has no place for run-level state (the nine terminal states and `WAITING_APPROVAL`, budgets spent, context digest) without altering a shared enum or adding a JSON blob. |
| PostgreSQL cannot drop a value from an enum. | PostgreSQL 16 | Every `ALTER TYPE … ADD VALUE` is permanent; a rollback can only stop using it. |
| `PlatformAuditLog.clubId` and `.adminId` are `ON DELETE SET NULL`. | `prisma/schema.prisma` | A hash over those columns would break the moment a club or admin is deleted, without anyone tampering. |
| RLS enforcement is on (`20261006100000_rls_enforce`); context is per transaction (`src/security/db-context.ts`); `familista_rls_club_ok(NULL)` is false in club mode and true in system mode. | migrations, `db-context.ts` | A row with no club is reachable only on a named system path. That is exactly what platform rows need. |

## 1 · Platform-scope approvals

**Option A, as ARCHITECTURE §4.6 wrote it.** `AIApprovalRequest` gains `scope` (`CLUB` | `PLATFORM`).
`clubId` becomes nullable, with a `CHECK` that it is null exactly for `PLATFORM`. `AIApprovalKind` gains
`PLATFORM_CHANGE`, `BUDGET` and `LOOP_PROMOTION`. `agent` becomes nullable, beside a new `agentId` (the registry id).

- Cost: the club approval service, the tenant guard, the AI worker, the control-plane runtime and the security
  routes all change type at their `clubId` and `agent` reads.
- It adds three permanent values to a shared enum.
- Row-level security on the table would be a retrofit onto live club paths.

**Option B, decided.** A new table, `PlatformApprovalRequest`, for the Owner's scope only. It reuses the same
rules, never a second copy of them. The executor's decision rules (`decideLoopApproval`) move into one module
that both scopes call:

- no self-approval;
- the approver role;
- the 24 h expiry;
- discarding a decision made under another context.

Existing club approvals are untouched by construction: not one line of the club path changes, so AC6's "the
existing approval tests pass unchanged" holds structurally.

The split is a scope boundary that already exists elsewhere in Familista: the platform's audit (`PlatformAuditLog`)
is kept apart from the club's (`SecurityAuditEvent`).

Option A's shape also has a precedent: `DesignProject` keeps a platform design as a row with no club, in the same
table as the clubs'. The difference is timing. `DesignProject` was created with row-level security already on, whereas
`AIApprovalRequest` would have it retrofitted onto paths that run today.

The Approval Center lists both in the Owner's view, read side by side.

```prisma
enum PlatformApprovalKind { PLATFORM_CHANGE BUDGET LOOP_PROMOTION }

model PlatformApprovalRequest {
  id            String           @id @default(uuid())
  kind          PlatformApprovalKind
  agentId       String           // registry id, familista.agent/v1
  loopId        String?          // the loop and run that raised it, when one did
  loopRunId     String?
  loopRunScope  LoopRunScope     @default(PLATFORM)   // CHECK = PLATFORM: with loopRunId, a foreign key to a platform run
  requesterId   String           // never the decider (CHECK below)
  contextDigest String           // the security context when requested; a decision under another is discarded
  dossier       Json             // what is decided, the evidence, cost so far, what happens on yes and on no
  status        AIApprovalStatus @default(PENDING)   // the existing enum, unchanged
  decidedBy     String?
  decidedAt     DateTime?
  rejectedReason String?
  expiresAt     DateTime
  createdAt     DateTime         @default(now())

  @@index([status, expiresAt])
  @@index([loopRunId])
}
```

The database enforces two `CHECK`s and one foreign key:

- `"decidedBy" IS NULL OR "decidedBy" <> "requesterId"`;
- `"expiresAt" <= "createdAt" + interval '24 hours'`;
- `("loopRunId", "loopRunScope")` references `LoopRun ("id", "scope")`, with `"loopRunScope" = 'PLATFORM'`: a platform
  approval can name a platform run only, never a club's.

Row-level security is on from creation: `ENABLE` and `FORCE`, with one policy `FOR ALL` whose `USING` and
`WITH CHECK` are both `familista_rls_club_ok(NULL)`. That is the existing helper, which already makes a row with no
club reachable on the system path only, as for a `VideoAsset` with no club. No new function is added, and the Stage 3
rollback file covers it unchanged. A club request can neither read nor write a platform approval.

**Owner authorization, enforced in addition to the system context.** The system path is not the Owner: workers, the
backup runner and other named system paths run there too. So a decision is checked at three layers, and the
database refuses it even when the two above are bypassed:

1. **The route.** Every platform-approval endpoint calls the existing `assertPlatformOwner`. A club administrator
   gets 403, and the refusal is audited.
2. **The context.** A new `runAsOwner(reason, actor, fn)` in `src/security/db-context.ts` checks the Owner
   itself, so it cannot be entered without the check. It is the system mode plus one more transaction-local setting,
   `familista.actor_id`, the verified user. `dbSettings` sets that setting to `''` in every other context, as it does
   for the others, so none leaks between transactions.
3. **The database.** A new function, `familista_is_platform_owner(user_id)`, returns true for exactly what
   `isPlatformOwner` accepts in code: an active `PlatformAdmin` row with role `PLATFORM_OWNER`, or a user with role
   `SUPER_ADMIN`. A test pins the two together over the same cases. A trigger on `PlatformApprovalRequest` then allows
   only these state changes:
   - `PENDING` → `APPROVED` or `REJECTED`: only when `decidedBy` equals `familista.actor_id`, that user is the Owner,
     is not the requester, and `now()` is before `expiresAt`;
   - `PENDING` → `EXPIRED`: only once `now()` has reached `expiresAt`, with no decider;
   - `APPROVED` → `EXECUTED`: the decider unchanged;
   - every other change of status refused, and every column other than the status and decision fields immutable.

   A row is inserted only as `PENDING` with no decider, and `DELETE` is refused. Starting a platform run carries
   the same rule: a `PLATFORM` row in `LoopRun` is inserted only when `requesterId` equals `familista.actor_id`
   and that user is the Owner. A run's later steps and events are then written on the system path by the executor.
   Every sensitive step still stops at a `PlatformApprovalRequest` that only the Owner can decide.

## 2 · Platform audit chain

**Decided.** Platform audit entries in the agent categories are chained, using the method `SecurityAuditEvent`
already uses for clubs (`src/security/audit-chain.service.ts`): a head row locked and bumped in the same
transaction as the insert. Those entries are the stop engaged, released or refused; an approval requested or decided;
a run started or ended.

- **Additive columns on `PlatformAuditLog`,** all nullable, so existing rows stay valid and unchained:
  `chainPosition BigInt?`, `previousHash String?`, `currentHash String?` and `subjectDigest String?`.
- **`subjectDigest`** is the SHA-256 of `clubId` and `adminId` as they were at write time. The hash covers that
  digest, never the live columns, so a referential `SET NULL` cannot break verification, and an edit to either
  column is still detected against the digest.
- **`PlatformChainHead`:** one row (`id = 'platform'`, `nextPosition`, `lastHash`), with
  `UNIQUE (chainPosition) WHERE chainPosition IS NOT NULL` on the log.
- **Positions without gaps.** A trigger on insert locks the head row, refuses any `chainPosition` other than its
  `nextPosition` and any `previousHash` other than its `lastHash`, and then advances the head. That is the same rule as
  run events (§3), so a concurrent writer waits and then takes the next position, and no position can be skipped.
- **The hash** reuses `chainHash` from `src/platform/agents/trace-chain.ts`, with the same canonical form and
  1-based sequence as the LAB trace, so one verifier (`verifyChainFrom`) checks both.
- **What it proves and what it does not.** The chain makes an edit, deletion or reorder of a chained entry
  detectable. It does not stop an attacker who holds the database owner's credentials from rewriting the whole chain
  consistently. External anchoring of the head (for example in the CI evidence) belongs to L1.1, which owns
  restore integrity, and is named there, not built here.
- **Load.** Every chained write takes one row lock on the head. The writes are Owner and agent-governance actions,
  tens a day, not request traffic. A test measures contention (§6).

## 3 · Persistent run records

**Decided: two new tables.** ARCHITECTURE §9 preferred extending `AIAgentJob`. The measurement above says that
extension cannot hold a run:

- `AIAgentJob` has no field for the run's state;
- its status enum is shared with two other models;
- its `clubId` is `NOT NULL`, and platform runs have no club.

`AIAgentJob` gains nothing in L2. When L3 dispatches real agent jobs from a step, a nullable `loopRunId` there is the
link, in L3's own migration.

```prisma
enum LoopRunScope { CLUB PLATFORM }
enum LoopRunState { RUNNING WAITING_APPROVAL SUCCEEDED REJECTED EXPIRED BUDGET_EXHAUSTED
                    REPEATED_FAILURE ITERATION_LIMIT STOPPED CONTEXT_CHANGED REFUSED }

model LoopRun {                      // one row per run: lab/orchestrator/loop-execution.ts LoopRunRecord, minus events
  id            String       @id @default(uuid())
  scope         LoopRunScope
  clubId        String?      // CHECK: null exactly when scope = PLATFORM
  loopId        String
  loopVersion   String
  loopDigest    String
  runKey        String       // idempotency key
  requesterId   String
  contextDigest String
  state         LoopRunState
  endingCode    String?
  endingLevel   String?      // the budget level, for BUDGET_EXHAUSTED and ITERATION_LIMIT
  usage         Json         // iterations, attempts, tokens, eur, wallClockMs
  cursor        Json
  eventCount    Int          @default(0)
  lastHash      String       // head of this run's own chain
  createdAt     DateTime     @default(now())
  endedAt       DateTime?

  @@unique([loopId, runKey])
  @@unique([id, scope])              // targets of the events' and approvals' composite foreign keys
  @@unique([id, clubId])
  @@index([clubId, createdAt])
  @@index([state])
}

model LoopRunEvent {                 // append-only, hash-chained per run
  runId   String
  seq     Int                        // 1-based, as verifyChainFrom expects; exactly the run's eventCount + 1
  scope   LoopRunScope               // the parent's, held by a foreign key (below)
  clubId  String?                    // the parent's, held by a foreign key, so the policy needs no join
  type    String
  stepId  String?
  agentId String?
  code    String?
  detail  String
  prev    String
  hash    String
  at      DateTime @default(now())

  @@id([runId, seq])
}
```

- **Gap-free sequencing, under concurrent writes.** The primary key `(runId, seq)` refuses a duplicate but not a
  missing number, so a `BEFORE INSERT` trigger on `LoopRunEvent` does the rest:
  1. It locks the parent run (`SELECT … FOR UPDATE`).
  2. It refuses the event unless `seq = eventCount + 1` and `prev = lastHash`.
  3. It refuses any event on a run already in a terminal state.
  4. It advances `eventCount` and `lastHash` to the new event's, in the same transaction.

  Writers to one run are serialized on that row lock. A second writer that read the same count waits, and is then
  refused, because the count has moved on. It retries, up to a stated bound, with the next number. Events are never
  updated or deleted, so `seq` is always exactly `1 … eventCount`.

  The trigger checks the link, not the hash's content. The database does not recompute the canonical-JSON SHA-256;
  `verifyChainFrom` does, in the tests and in a periodic verification.
- **The event matches its run, tenant and scope included.** The same `CHECK` sits on both tables:
  `("scope" = 'PLATFORM') = ("clubId" IS NULL)`. The event then carries two composite foreign keys onto its run:
  - `("runId", "scope")` references `LoopRun ("id", "scope")`. Both columns are never null, so it is always checked,
    and a platform event can only belong to a platform run.
  - `("runId", "clubId")` references `LoopRun ("id", "clubId")`. PostgreSQL checks it whenever `clubId` is set, so a
    club's event can only belong to a run of the same club.

  Together they leave no mismatch: a platform event on a club run, a club event on a platform run and one club's
  event on another club's run are all refused. A run's identity columns (`id`, `scope`, `clubId`, `loopId`,
  `loopVersion`, `loopDigest`, `runKey`, `requesterId`, `contextDigest`, `createdAt`) are immutable, by trigger.
- **Only the event trigger moves the chain head.** `eventCount` and `lastHash` change only inside the event trigger
  (`pg_trigger_depth() > 1`). A direct `UPDATE` of either is refused, so no one can skip numbers by moving the count.
- **Append-only.** A trigger refuses `UPDATE` and `DELETE` on `LoopRunEvent` on every path, the system path included,
  as the Design Studio's collection trigger holds a roster to its club.
- **Terminal means final.** A terminal state has `endedAt`; `WAITING_APPROVAL` and `RUNNING` do not. A run in a
  terminal state cannot change state again.
- **Replay as an acceptance test.** A `LoopRunRecord` written and read back must give the same replay digest as
  the LAB. AC7's recorded digest stays the reference.

## 4 · Tenant isolation

All four new tables are created with row-level security already on: `ENABLE` and `FORCE` in the same migration,
like the Design Studio tables, so there is no window without it.

| Table | Policy | Effect |
|---|---|---|
| `PlatformApprovalRequest` | `FOR ALL` with `familista_rls_club_ok(NULL)` | System path only. |
| `PlatformChainHead` | `FOR ALL` with `familista_rls_club_ok(NULL)` | System path only. |
| `LoopRun` | `FOR ALL` with `familista_rls_club_ok("clubId")` | A club's runs reach that club only. Platform runs (`clubId` null) reach the system path only. |
| `LoopRunEvent` | `FOR SELECT` and `FOR INSERT` with `familista_rls_club_ok("clubId")`; no `UPDATE` or `DELETE` policy | The same as `LoopRun`, and append-only twice over: the trigger and the absent policies. |

`docs/security/row-level-security.md` gains the four tables, and `scripts/security-discover.js` is re-run so the Cyber
Defense posture reflects them. Every path that writes them runs `runInClubContext` or
`runAsSystem(reason)`, so a path with no context sees nothing and fails closed. A decision on a platform approval, and
the start of a platform run, also need `runAsOwner`, as set out in §1.

## 5 · Rollback

The approach is the repository's own: forward-only, through the same gates, and no manual database edit
(`docs/security/row-level-security.md`, Rollback). The migration is additive only (expand, then later contract),
so the order of undoing is the reverse of doing:

1. **The code.** Every reader and writer of the new tables ships behind the L2 promotion. The tables are empty
   until a run is persisted. Reverting the application's deploy is the first rollback, and needs no schema change:
   the old code does not know the new tables or the nullable columns exist.
2. **The data.** If rows exist, a forward migration revokes nothing and drops nothing. It is a code-side switch.
   The run and approval history is evidence, and it is exported (system path, `pg_dump --enable-row-security`, the
   existing backup runner) before anyone decides to remove it.
3. **The schema.** Dropping the new tables and columns is a separate, reviewed, forward migration, made only after
   that export, under its own D2 approval. The new enums (`PlatformApprovalKind`, `LoopRunScope`, `LoopRunState`)
   go with their tables, and so do their triggers and the new function `familista_is_platform_owner`. Option B adds no value to any existing enum, so nothing permanent is left behind. Option A
   would leave three values in `AIApprovalKind` for good.
4. **A database restore** to before the migration is covered by the L1.1 interim procedure: an explicit agent
   shutdown and the Owner-controlled recovery. The redeploy re-applies migrations before serving
   (`scripts/render-start.sh`).

A backup is taken and its restore verified immediately before production applies the migration, as for any
migration.

**Prepared, not a migration:** `scripts/fleao/l2-rollback.sql` undoes step 3 in one transaction (the trigger on
`PlatformAuditLog`, the four tables, the check, index and columns on `PlatformAuditLog`, the seven new functions and
the three enums). It keeps `familista_audit_refuse`, which predates L2. It drops chain positions and run history, so
it is run only after the export in step 2 and under its own approval. A test applies it to a migrated database
holding rows, re-applies the migration, and finds the pre-existing rows unchanged.

## 6 · Acceptance tests

Before the migration PR asks for approval:

- **The migration matches the schema, and replays.**
  - The SQL is written by hand, because Prisma cannot express the triggers, checks, policies or composite foreign
    keys. Every statement is guarded (`IF NOT EXISTS`, or a catalogue check), so it can run again safely. A test runs
    `prisma migrate diff` from the migrated database to `schema.prisma` and requires that it names no L2 object.
  - It applies to an empty database, to a database with existing rows, and twice in a row.
  - It contains no statement that changes existing rows.
- **AC6, platform approvals,** on real PostgreSQL:
  - the Owner decides one;
  - a club administrator gets 403, and the refusal is in the audit;
  - the requester cannot decide their own request, refused by the service and, as a negative control with the
    service bypassed, by the `CHECK`;
  - an expired request is never applied;
  - a decision under another context is discarded;
  - the existing club approval suites pass with no test file changed, and the diff proves it.
- **AC9, tenant isolation,** with a negative control on each:
  - in club mode, club A cannot read, write or update club B's runs, and sees no platform run or platform approval;
  - the same rows appear on the system path (proving the rows exist);
  - with the Stage 3 rollback file applied, they appear in club mode (proving the policies, not the query, hide
    them).
- **Chain integrity:**
  - append, then verify;
  - edit one column, delete one row, swap two positions: verification fails at that position each time;
  - delete a club whose id a chained entry holds: verification still passes (`subjectDigest`);
  - 20 concurrent appends give a gapless, unique chain;
  - head contention is measured and reported against a budget stated in the PR.
- **Runs:**
  - a `LoopRunRecord` persists and reloads to the identical replay digest;
  - every terminal state round-trips;
  - `UPDATE` and `DELETE` on `LoopRunEvent` are refused on the club path and the system path alike;
  - a terminal run without `endedAt` is refused, and so is any state change after a terminal state.
- **Gap-free sequencing,** each refusal tested on the system path, where row-level security gives no help:
  - an event with `seq = eventCount + 2`, a repeated `seq`, and a `prev` other than the run's `lastHash` are each
    refused;
  - a direct `UPDATE` of `eventCount` or `lastHash` is refused;
  - an event on a run in a terminal state is refused;
  - 20 concurrent writers append to one run: the result is exactly `1 … 20`, `count(*) = eventCount`, and
    `verifyChainFrom` passes;
  - **negative control:** on a scratch database with the trigger disabled, events `1, 2, 4` are accepted, and the
    gap query and the verifier both report the missing 3. This proves the tests can see a gap, and that the trigger
    is what prevents one.
  - The same set runs against the platform audit chain's head.
- **Event and run consistency,** each refused, with a valid event accepted as the positive control:
  - a platform event on a club run;
  - a club event on a platform run;
  - club B's event on club A's run, on the system path, so the foreign key and not row-level security refuses it;
  - an event whose `scope` and `clubId` disagree (the `CHECK`);
  - changing a run's `scope`, `clubId` or any other identity column;
  - a platform approval that names a club run.
- **Owner authorization,** each refused, with the Owner's own decision applied as the positive control:
  - a decision on the system path with no actor, as a worker would make it;
  - a decision by an active `PLATFORM_ADMIN`, by an inactive `PLATFORM_OWNER`, and by a club administrator;
  - an actor that differs from `decidedBy`;
  - the Owner deciding their own request;
  - a decision after `expiresAt`, and `EXPIRED` set before it;
  - any status change outside the four allowed;
  - a `PLATFORM` run started without the Owner as actor;
  - `familista_is_platform_owner` and `isPlatformOwner` give the same answer for every case in one shared table:
    an active owner row, an inactive one, an admin row, a `SUPER_ADMIN` user, an ordinary user, and no user.
- **Separation:** nothing under `src/` imports `lab/`, unchanged.

## As built

Where the migration differs from the proposal above, this is the record.

- **Chaining is a step after the write, not part of the insert** (§2). An entry is inserted unchained. Chaining it
  locks the head, takes the oldest unchained governance entry by `(createdAt, id)`, and sets its position, hashes and
  `subjectDigest`. The trigger `PlatformAuditLog_chain_guard` refuses any other position or previous hash, any change
  of content while chaining, and any later edit or deletion of a chained entry. This let the emergency stop be
  chained after its commit, an exception the Owner approved with seven safeguards (ARCHITECTURE §4.7). Platform
  approvals chain in their own transaction. Run records and the stop are chained by the post-commit chainer, which
  is off unless `FLEAO_AUDIT_CHAIN=on`.
- **`subjectDigest` and a deleted club or admin.** A referential `SET NULL` on `clubId` or `adminId` must stay
  possible, so the trigger allows exactly that change to a chained entry, and the verifier accepts a digest mismatch
  on an entry where either is now null. It lists those positions (`nulledReferences`) instead of failing. The
  residual risk: a direct `UPDATE` that nulls one of those two columns is reported, not refused.
- **`LoopRun` holds the whole LAB record,** so a stored run reloads to the identical replay digest. Beyond §3 it has
  `requesterRole`, `endingMessage`, `signatures String[]` and `pending Json?`. `requesterRole` is immutable.
- **`runAsOwner(reason, actor, fn)`** reads the actor's role and `PlatformAdmin` row from the database
  (`isPlatformOwnerUser`), never from the caller's token, and sets `familista.actor_id` for the trigger. Its reason
  is reviewed by name in `rlsSystemPaths`, as `runAsSystem`'s are.
- **Append-only `LoopRunEvent`** is held twice. There is no `UPDATE` or `DELETE` policy, so either statement touches
  no row on any path. With row-level security lifted, as a table owner could, the trigger refuses it. The test proves
  both, the second in a rolled-back transaction.
- **No route yet.** L2 adds no HTTP endpoint: the stores are reached from the LAB and the tests only. The route
  check (`assertPlatformOwner`) arrives with the first endpoint; the context and trigger checks are in place now.
- **The chain index** on `PlatformAuditLog` is a plain unique index on `chainPosition`. PostgreSQL treats nulls as
  distinct, so it behaves as the partial index §2 proposed.

## 7 · Risks

| Risk | Mitigation |
|---|---|
| A worker writes a new table with no context and silently sees nothing. | Fail closed is intended. A test runs each writer with no context and expects a refusal, not an empty success. |
| Two approval tables drift in their rules. | One decision module for both, and a single test table run against both scopes. |
| The chain head becomes a hot row. | Only governance actions are chained; contention is measured in §6. |
| Concurrent writers to one run are refused and retry. | That is the price of having no gaps. Writers to one run are few, since a run is sequential; the retry bound is stated and tested. |
| Owner rules in SQL drift from the code's. | `familista_is_platform_owner` is pinned to `isPlatformOwner` by a shared table of cases. A change to either fails CI. |
| Logic in triggers is harder to see than in services. | Each trigger does one thing and has its own refusal test on the system path. The service checks first, so a trigger refusal means a bug or a bypass, and is audited. |
| A restore rolls the chain back to an earlier valid state. | Not detectable from inside the database. External anchoring is L1.1's and is recorded there. |
| The migration runs on production before its code is approved. | The tables are inert until the L2 promotion. The migration still needs its own D2 approval and the usual backup. |

## Decided

The Owner approved all three recommendations in principle on 19 December 2026, as architecture only:

1. **Approvals:** the separate `PlatformApprovalRequest` table (Option B).
2. **Run records:** the dedicated `LoopRun` and `LoopRunEvent` tables.
3. **The chain:** a hash chain on the agent-governance categories of `PlatformAuditLog` only.

ARCHITECTURE §4.6 and §9 now record these decisions.

## Review findings addressed

| Finding | Where it is answered |
|---|---|
| The document said three new tables in one place and listed four. | §4: four tables, `PlatformApprovalRequest`, `PlatformChainHead`, `LoopRun` and `LoopRunEvent`. |
| A composite primary key stops duplicates but not missing numbers. | §3, "Gap-free sequencing": the trigger locks the run and requires `eventCount + 1`; tested in §6 with a negative control. The same rule holds for the platform chain (§2). |
| An event must match its run, tenant and scope included, in the database. | §3, "The event matches its run": a `CHECK` on both tables, two composite foreign keys, and immutable run identity. A platform approval can name only a platform run (§1). |
| The Owner's authority must be enforced, not only the system context. | §1, "Owner authorization": the route, `runAsOwner`, and the database trigger with `familista_is_platform_owner`. |
| Negative tests for each of the above. | §6: one group per requirement, each with a positive control, run on the system path where row-level security does not help. |

## Still to approve, separately

1. ~~Writing the migration and its tests, in a PR.~~ Approved 19 December 2026; done, in its own PR.
2. Merging and applying that migration (D2), with the usual backup and verified restore first.
3. Turning on the platform audit chainer in production (`FLEAO_AUDIT_CHAIN=on`).

The L1.1 requirements are unchanged: external anchoring of the chain head and the production safety gate.

# FLEAO L2 · database migration proposal

**Status: a proposal, not applied.** Nothing here is in `prisma/migrations/`, and no schema changes until the
Owner approves this milestone's migration (D2). Approving this document approves the design only; writing,
applying and deploying the migration each need their own approval. The L1.1 gate still holds: persistent run
records do not allow effectful autonomous workflows in production, and L2 loops still run in the LAB only.

It covers the four things ROADMAP L2 lists under "A migration (needs D2)", plus how to undo them and how they will
be tested:

1. platform-scope approvals and their kinds;
2. integrity of the platform audit chain;
3. persistent run records;
4. tenant isolation for all of the above;
5. rollback;
6. acceptance tests.

ARCHITECTURE §9 proposed the shape of each change and left two choices to "measurement in L2". Those
measurements are below. In both cases they point away from the shape §9 preferred, so each is set out as a decision
for the Owner, not taken here.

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

**Option B, recommended.** A new table, `PlatformApprovalRequest`, for the Owner's scope only. It reuses the same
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

The database enforces two `CHECK`s:

- `"decidedBy" IS NULL OR "decidedBy" <> "requesterId"`;
- `"expiresAt" <= "createdAt" + interval '24 hours'`.

Row-level security is on from creation: `ENABLE` and `FORCE`, with one policy `FOR ALL` whose `USING` and
`WITH CHECK` are both `familista_rls_club_ok(NULL)`. That is the existing helper, which already makes a row with no
club reachable on the system path only, as for a `VideoAsset` with no club. No new function is added, and the Stage 3
rollback file covers it unchanged. A club request can neither read nor write a platform approval. The API answers a club administrator 403 before the database is asked, and
audits it.

## 2 · Platform audit chain

**Proposed.** Platform audit entries in the agent categories are chained, using the method `SecurityAuditEvent`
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
- **The hash** reuses `chainHash` from `src/platform/agents/trace-chain.ts`, with the same canonical form and
  1-based sequence as the LAB trace, so one verifier (`verifyChainFrom`) checks both.
- **What it proves and what it does not.** The chain makes an edit, deletion or reorder of a chained entry
  detectable. It does not stop an attacker who holds the database owner's credentials from rewriting the whole chain
  consistently. External anchoring of the head (for example in the CI evidence) belongs to L1.1, which owns
  restore integrity, and is named there, not built here.
- **Load.** Every chained write takes one row lock on the head. The writes are Owner and agent-governance actions,
  tens a day, not request traffic. A test measures contention (§6).

## 3 · Persistent run records

**Proposed: two new tables.** ARCHITECTURE §9 preferred extending `AIAgentJob`. The measurement above says that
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
  @@index([clubId, createdAt])
  @@index([state])
}

model LoopRunEvent {                 // append-only, hash-chained per run
  runId   String
  seq     Int                        // 1-based, as verifyChainFrom expects
  clubId  String?                    // copied from the run, so the policy needs no join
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

- **Database invariants.** A terminal state has `endedAt`. `WAITING_APPROVAL` and `RUNNING` do not.
  `(runId, seq)` is the primary key, so a gap or a duplicate cannot be inserted silently. A trigger refuses
  `UPDATE` and `DELETE` on `LoopRunEvent`, on the system path too, as the Design Studio's collection trigger holds a
  roster to its club. A run's state changes only through its row in `LoopRun`.
- **Replay as an acceptance test.** A `LoopRunRecord` written and read back must give the same replay digest as
  the LAB. AC7's recorded digest stays the reference.

## 4 · Tenant isolation

All three new tables are created with row-level security already on: `ENABLE` and `FORCE` in the same migration,
like the Design Studio tables, so there is no window without it.

| Table | Policy | Effect |
|---|---|---|
| `PlatformApprovalRequest` | `FOR ALL` with `familista_rls_club_ok(NULL)` | System path only. |
| `PlatformChainHead` | `FOR ALL` with `familista_rls_club_ok(NULL)` | System path only. |
| `LoopRun` | `FOR ALL` with `familista_rls_club_ok("clubId")` | A club's runs reach that club only. Platform runs (`clubId` null) reach the system path only. |
| `LoopRunEvent` | `FOR SELECT` and `FOR INSERT` with `familista_rls_club_ok("clubId")`; no `UPDATE` or `DELETE` policy | The same as `LoopRun`, and append-only twice over: the trigger and the absent policies. |

`docs/security/row-level-security.md` gains the four tables, and `scripts/security-discover.js` is re-run so the Cyber
Defense posture reflects them. Every path that writes them runs `runInClubContext` or
`runAsSystem(reason)`, so a path with no context sees nothing and fails closed.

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
   go with their tables. Option B adds no value to any existing enum, so nothing permanent is left behind. Option A
   would leave three values in `AIApprovalKind` for good.
4. **A database restore** to before the migration is covered by the L1.1 interim procedure: an explicit agent
   shutdown and the Owner-controlled recovery. The redeploy re-applies migrations before serving
   (`scripts/render-start.sh`).

A backup is taken and its restore verified immediately before production applies the migration, as for any
migration.

## 6 · Acceptance tests

Before the migration PR asks for approval:

- **The migration is generated, not hand-written.**
  - The committed SQL is what `prisma migrate diff` writes; `tests/migration-replay.unit.test.ts` enforces this.
  - It applies to an empty database, to a copy of the current schema, and twice in a row (the idempotent guards on
    policies).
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
  - a terminal run without `endedAt` is refused.
- **Separation:** nothing under `src/` imports `lab/`, unchanged.

## 7 · Risks

| Risk | Mitigation |
|---|---|
| A worker writes a new table with no context and silently sees nothing. | Fail closed is intended. A test runs each writer with no context and expects a refusal, not an empty success. |
| Two approval tables drift in their rules. | One decision module for both, and a single test table run against both scopes. |
| The chain head becomes a hot row. | Only governance actions are chained; contention is measured in §6. |
| A restore rolls the chain back to an earlier valid state. | Not detectable from inside the database. External anchoring is L1.1's and is recorded there. |
| The migration runs on production before its code is approved. | The tables are inert until the L2 promotion. The migration still needs its own D2 approval and the usual backup. |

## What the Owner decides

1. **Approvals:** Option B (new table, recommended) or Option A (extend `AIApprovalRequest`).
2. **Run records:** new `LoopRun` and `LoopRunEvent` tables (recommended) or the `AIAgentJob` extension of §9.
3. **The chain:** chain the agent-governance categories of `PlatformAuditLog` (recommended), or every new platform
   audit entry.

Then, separately: approval to write the migration and its tests in a PR, and later approval to merge and apply it
(D2). ARCHITECTURE §9 is updated to the decisions taken, in that PR.

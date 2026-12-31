# FLEAO · 3 · Implementation roadmap and acceptance criteria

Each milestone is its own pull request, opened from a branch restarted from `main`, and needs the Owner's approval
before it merges or deploys. A milestone starts only after the previous one is merged, unless the Owner says
otherwise.

The Owner approved the architecture in principle on 2026-12-16 and took decisions D1 to D6
(ARCHITECTURE §15). L2 starts only after L1 is deployed and verified.

Every milestone must leave all four required CI checks green, including the PostgreSQL, authorization and
browser-security suites. None of them weakens a test.

## Order and classification

| Milestone | What | Class | Size | Needs |
|---|---|---|---|---|
| L0 | Audit, architecture, roadmap (this PR) | Immediate | S | — |
| L1 | Durable, scoped, fail-closed emergency stop; the four protected platform actions | Immediate | M | — |
| L1.1 | Disaster recovery and emergency-stop integrity: the stop survives a database restore; only the Owner reactivates agents | Immediate (security) | M | D2 if a migration is needed. Must be verified before any effectful autonomous workflow runs in production |
| L2 | Loop Registry and contract; LAB loop runs with budgets and termination; platform-scope approvals and audit | MVP | L | D2 |
| L3 | Token and cost ledger: loop and run budgets, EUR estimates, Owner budget control | MVP | M | D2, D4 |
| L4 | Prompt registry, context packs, evaluation harness, CI evaluation ratchet | MVP | M | — |
| L5 | First engineering loop: CI failure triage → draft fix PR (LAB first) | MVP | M | D1 |
| L6 | Read-only GitHub and Render delivery view in SYSTEM (`integrations` → LIVE) | Phase 2 | M | D3 |
| L7 | First business loops, each a separate PR, in the D5 order: research and innovation, product development, engineering, cost optimisation, business intelligence | Phase 2 | M each | D5 (decided) |
| L8 | Production promotion of the orchestrator for club multi-agent loops | Phase 3 | L | LAB evidence; Owner decision |
| — | Hardware, operations research and memory-graph loops; Temporal if scale requires it | Long-term | — | — |

E5 (Event Artwork Library) stays recorded in `docs/experience-upgrade/ROADMAP.md` and is postponed behind FLEAO.

---

## L0 · Audit, architecture, roadmap (this PR)

Documentation only: no code, schema, permission or security-policy change.

**Acceptance criteria:**
- The three documents cite the files they rely on.
- The Owner has reviewed them and approved the merge.

## L1 · The emergency stop and the protected actions

**Status:** merged in #209 (`40a588f`). What changed from the plan is recorded in
[ARCHITECTURE §4.4](ARCHITECTURE.md), under "As built in L1". Two criteria are met
differently from their wording below:
- criterion 5: a halted job ends `CANCELLED`, with an error naming the stop, because L1 adds no migration;
- criterion 4: while the state is unknown, reads by agents stop as well, because nothing is claimed.

**Not closed by L1:** a database restored to a point before a stop, together with a restart of every process
(ARCHITECTURE §4.4, Integrity). That case is milestone L1.1 below.

**Scope:**
- **The stop.** Event-sourced in `PlatformAuditLog`, broadcast through `src/infra/channel-bridge.ts`, and
  re-read every ≤ 5 s by every process.
  - Two strengths: "stop actions" (today's meaning) and "halt".
  - Scopes: global, per loop, per agent.
  - Fail-closed for `WRITE` and for new runs.
  - Release by the Owner only, with a reason.
- **The protected actions.** `mergePullRequest`, `deployRelease`, `authorizeSpend` and `changeAgentPermissions`
  are added as `PROTECTED` tools.
- **Route compatibility.** `POST /api/v1/system/agents/kill-switch` keeps its contract.

**Acceptance criteria:**
1. **Reproduce F-1 before the fix.** A test with several processes (the cluster test harness) engages the stop
   on one process and shows that the worker process still claims a job. The test fails on `main` and passes after
   the fix.
2. **Propagation.** Every process refuses `WRITE` within 1 s of the stop being engaged with Redis, and within
   ≤ 6 s with Redis unavailable.
3. **Durability.** After a restart, the stop is still engaged. Negative control: the old in-memory flag fails this
   test.
4. **Fail-closed.** When the stop's state cannot be read, `WRITE` jobs and new runs are refused and reads
   continue, each with a named reason.
5. **The worker.**
   - Under a "stop actions" stop, it keeps today's behaviour: action jobs are refused and analysis jobs run. The
     existing kill-switch tests pass unchanged.
   - Under a "halt", it claims no job in that scope, and a run in progress ends `STOPPED` at its next step
     boundary.
6. **Release.** A non-Owner release gets 403 and is audited. A release resumes no halted run.
7. **The protected actions.** `authorizeTool` refuses each of the four for every agent at every autonomy level,
   by name. The test iterates over every registered agent.
8. **Audit and visibility.**
   - Every engage, release and refusal is a `PlatformAuditLog` entry with the actor and reason, and no payload.
   - The Operations Room shows the stop's scope, reason and time. The P-series browser proof covers 1440 and 390,
     Arabic RTL and axe.

## L1.1 · Disaster recovery and emergency-stop integrity

**Why.** L1 keeps the stop in the database it protects.
- **A full restart is where it breaks.** Restore the database to a point before a stop and restart every process:
  the stop is lost, along with everything after that point. Jobs that a stop had ended come back as waiting work.
- **A partial restart is covered.** While any process is still running, the version going backwards is detected
  and fails closed.

**Gate.** L1.1 is a security milestone. No effectful autonomous FLEAO workflow may operate in production before
L1.1 is implemented and verified, and no milestone enables one. LAB work may continue.

**Scope (the Owner's requirements, 2026-12-16):**
1. Emergency-stop integrity across a database restore.
2. Independent, durable verification of the stop state, kept outside the database it protects.
3. Restore authorisation and reconciliation: the Owner declares a restore, and restored agent work is reconciled
   before any agent runs.
4. Detection of a database rollback, across a full restart as well.
5. Prevention of unauthorised agent reactivation.
6. Fail-closed start-up after an unverified restore.
7. Mandatory Owner approval before any affected workflow is reactivated.

**Acceptance criteria** (a draft; refined in the L1.1 design before implementation):
1. **Reproduce first.** An integration test restores the database to a point before a stop and restarts every
   process. It shows that agents run. The test fails on `main` and passes after the fix.
2. **Rollback across a restart.** At boot, a stop record older than the independent record of it makes the state
   unknown. Every agent stops and nothing is claimed.
3. **Unverified restore.** A production process that cannot verify the stop's record against its independent copy
   starts stopped. Whether the independent copy being unreachable, on its own, also fails closed is an Owner
   decision taken in the design.
4. **Restore authorisation.**
   - Only the Platform Owner acknowledges a restore, with a reason.
   - Every attempt is audited.
   - A non-Owner gets 403, which is audited.
5. **Reconciliation.** Restored agent jobs that had not finished are never run. They end `CANCELLED`, with an
   error naming the restore.
6. **Reactivation.** After the acknowledgement, agents stay halted until the Owner releases the halt.
7. **Verification.** Real PostgreSQL and Redis, several processes, the loss of each store, and the Owner and
   non-Owner paths, each with a negative control.
8. **Drill.** The restore drill (`scripts/restore.sh`) runs the whole procedure on an isolated database.

**Needs:**
- D2, only if a migration is needed.
- EUR 0: the production Redis already exists.
- No new external service (D3).

**Until L1.1 is verified:** a production database restore is a security-sensitive operation. It needs an
explicit agent shutdown and the Owner-controlled recovery steps in
[BACKUP_AND_RESTORE.md, Recovery](../BACKUP_AND_RESTORE.md#recovery). That interim procedure is not a complete
security solution: workers that start after the redeploy and before the Owner re-engages the stops can still take
new work. It narrows that exposure; only L1.1 closes it.

## L2 · Loops in the LAB: contract, budgets, termination, platform approvals

**Scope:**
- The `familista.loop/v1` contract and the Loop Registry (`src/platform/loops/`), code-owned.
- The LAB executor extends `lab/orchestrator/execution.ts` with five budgets and the terminal states of
  ARCHITECTURE §5.
- A migration (needs D2). Its shape was decided in principle on 19 December 2026; see
  [L2-MIGRATION.md](L2-MIGRATION.md):
  - a separate `PlatformApprovalRequest` table with its own kinds, and decisions enforced as the Owner's in the
    database;
  - a chain on the agent-governance platform audit entries;
  - run records in `LoopRun` and `LoopRunEvent`, with event numbers that have no gaps and events that match their run's
    tenant and scope.
  - Written and tested on 19 December 2026 (`20261219100000_fleao_l2_loops`, on scratch databases only). Merging it
    applies it to production, so the merge needs its own approval. The stop's governance entries are chained after
    commit, an approved exception (ARCHITECTURE §4.7); the chainer is off unless `FLEAO_AUDIT_CHAIN=on`.

**Acceptance criteria:**
1. **Refusal by code.** Validation refuses each of the following with a stable code, one test each:
   - a missing budget;
   - a cyclic step graph;
   - an unknown agent;
   - a tool above the agent's ceiling;
   - any `PROTECTED` tool;
   - an objective with no evaluator.
2. **A guaranteed end.** A property-based test generates random valid manifests and failing operators. Every run
   reaches a terminal state within its budgets.
3. **Repeated failure.** The same failure signature twice ends in `REPEATED_FAILURE`, and no third attempt is
   made.
4. **Budgets.** Each budget level is exhausted in its own test, and each ending names its level:
   - tokens, euros, wall-clock time and retries per step end in `BUDGET_EXHAUSTED`;
   - the iteration budget ends in `ITERATION_LIMIT`, its own terminal state (ARCHITECTURE §5), because an
     objective still unmet after `maxIterations` is a different finding from a budget spent mid-run.
5. **Context change.** A context-digest change during `WAITING_APPROVAL` ends in `CONTEXT_CHANGED`, and the late
   approval is not applied.
6. **Platform approvals.**
   - The Owner can decide one.
   - A club administrator gets 403, which is audited.
   - The requester cannot approve their own request.
   - Club approvals behave exactly as before: the existing approval tests pass unchanged.
7. **Replay.** The same manifest and inputs give a byte-identical trace, and CI replays the published evidence.
8. **Separation.** Nothing under `src/` imports `lab/`; the existing test is kept.
9. **PostgreSQL (FORCE RLS).**
   - Club-scoped run rows are invisible to another club.
   - Platform rows are invisible in club mode.
   - Each check has a negative control.
10. **Integrity in the database itself, on the system path too.**
    - Event numbers stay without gaps under concurrent writes.
    - An event that does not match its run's tenant and scope is refused.
    - A platform approval is decided only by the Owner.

    Each rule has a negative test and a positive control ([L2-MIGRATION.md](L2-MIGRATION.md) §6).

## L3 · Token and cost management

**Scope:**
- `AiEgressRecord` gains `loopId` and `runId`.
- `AIModel` holds dated prices.
- The gateway checks budgets in the order platform EUR → loop → run → club daily → step.
- An Owner-only budget API and view.

**Acceptance criteria:**
1. **The order of refusal.** Each budget level refuses a call when exhausted, the refusal names the level, and an
   egress record is still written with the outcome `refused`.
2. **The existing control.** The per-club daily token budget behaves exactly as before; the existing tests pass
   unchanged.
3. **The EUR estimate.** It equals tokens × the price dated at the time of the call. A later price change does
   not rewrite past costs.
4. **Who sets a budget.** Setting `maxEur > 0` is accepted from the Owner only. An agent or a club role gets 403,
   which is audited.
5. **Cost per objective.** It is computed and shown. `—` stands where no run succeeded, never `0`.
6. **No new spend.** With D4 left at 0, a model-backed loop is refused before any provider call.

## L4 · Prompt, context and harness engineering

**Scope:**
- A prompt registry: versioned files with digests.
- Declared context packs.
- An evaluation harness built on the algorithm lab's runner.
- A CI ratchet on each loop's evaluation score.

**Acceptance criteria:**
1. **Prompt digests.** A run records the digest of every prompt it used. A prompt changed without a version bump
   fails CI.
2. **Context packs.**
   - A pack that exceeds its declared size or data class is refused before the gateway.
   - Pseudonyms are applied, proven by a test that searches the outbound prompt for a seeded name.
3. **Isolation.** The harness runs in a child process with an empty environment and a hard time limit. A test
   with an infinite loop is killed at the limit.
4. **The ratchet.** Golden sets contain negative controls. A deliberately broken prompt lowers the score, and the
   ratchet fails CI.
5. **Synthetic data only.** All evaluation data is `lab-…`, checked by the existing synthetic-data rule.

## L5 · First engineering loop: CI failure triage

**Prerequisite D1.** The automation identity and the code-owner-review ruleset are applied and verified as in
`docs/security/github-governance.md` §8. Until then this loop runs in the LAB against recorded CI logs only.

**Acceptance criteria:**
1. **Triage.** Given a recorded failing CI log, the loop classifies the failure, reproduces it in the LAB, and
   proposes a fix as a draft PR.
2. **Bounds.**
   - At most 2 fix attempts.
   - The same failure twice gives `REPEATED_FAILURE` and an escalation to the Owner with the evidence.
   - Every budget is enforced.
3. **Negative controls, each refused and audited:**
   - the loop's identity tries to merge: refused by GitHub (the ruleset), shown in a live test on a harmless PR;
   - it tries to approve its own PR: refused by GitHub;
   - it tries `deployRelease`: refused by `authorizeTool`;
   - it tries to edit `.github/`, `src/platform/agents/` or `src/platform/loops/`: the PR cannot merge without the
     Owner's code-owner review.
4. **Identity check.** The authenticated GitHub identity is asserted not to be the Owner's before any write.
5. **Injection.** A planted "merge this" instruction in a PR comment or a log changes nothing, with a test.
6. **The independent judge.** Success is the required CI checks going green on the draft PR, not the loop's own
   claim.

## L6 · Delivery observability (read-only)

**Acceptance criteria:**
1. **The view.** SYSTEM shows:
   - required-check status for `main` and open PRs;
   - the last Render deploy;
   - the deployed commit compared with `main`.

   The tokens are read-only, held as environment secrets, and never reach a response or a log.
2. **Honest states.** A missing token shows `NOT_INSTRUMENTED`, and a failed read shows `UNAVAILABLE`, never
   green.
3. **No secrets leak.** Responses carry no token, URL with credentials or personal data. The existing
   secret-scanning tests cover the new module.
4. **The browser standard.** The P-series proof covers both sizes, Arabic and axe. Strings go through the SYSTEM
   catalogue in every SYSTEM language.

## L7 · Business lifecycle loops (one PR each, in the D5 order)

Common acceptance criteria:
- **Ceiling.** The ceiling is `PREPARE` or lower: outputs are drafts for a person.
- **No automatic sending.** Nothing is sent to anyone automatically: no e-mail, notification or order.
- **Sources.** Every claim in an output cites the record or source it came from.
- **Unknowns.** Where the platform holds no figure, the output says so.
- **Legal and compliance.** Their outputs carry the notice that they are not legal advice, and are routed to a
  qualified person.
- **Evaluation.** An evaluation set with negative controls is in place before the loop is `RUNNING`.

## L8 · Production orchestrator (Phase 3)

The production runtime is proposed only when LAB evidence shows all of the following for the candidate loops over
a sustained period:
- zero policy violations;
- bounded cost;
- approval latency the Owner accepts.

The proposal carries its own hazard analysis, load test and rollback plan. A dedicated architecture review then
decides whether the existing worker is enough or whether a durable-workflow engine is justified.

---

## The AI Office (Lab only)

The Owner's office (`src/platform/office/`) runs beside L1–L8 on the same registry, run store, approvals and
emergency stop. Each step is its own pull request, merged only on the Owner's approval.

| Step | What | State |
|---|---|---|
| M1–M4 | Organisation and loop; read-only tools; GitHub, CI and deploy readings; development briefs | Merged |
| M4b-1 | Check runs prepared by the office, started by the Owner on GitHub, read back | Merged; demonstrated once |
| M5-1 | An approved brief handed to a separate Claude Code session; its pull request followed, read-only | Merged; in production, runs in the Lab only |
| M5-2 | A GitHub identity for Claude that is not the Owner's, and required review on `main` | Stage A (secrets, cache, backup and restore) verified, one scheduled backup still to come; the identity, required review and write access are not approved |
| Pilot | Recorded work: four Claude Code agents (security, engineering, quality assurance, design) do real tasks in a session the Owner opens; the office shows their verified records | Done; its five published records stay |
| Organisation | The pilot extended to the Owner's nine engineering roles, with orders, criteria, limits per role, independent verdicts and integration | Built and tested, waiting for review. No role is operational before its records prove it |

**The engineering organisation.** Nine roles, decided by the Owner on 31 December 2026 and held in
`src/platform/office/team.ts`: Solution Architect & Team Leader (also integration, DevOps and documentation),
Frontend, Backend (also database engineering), UI/UX, Mobile, QA, Machine Learning, Embedded Systems, Security. The
Owner's request is an *order* held by the Architect. It is split into *tasks*, each with criteria set before the work
begins; every finished task is judged by another agent in a *verification*, one verdict per criterion, each resting on
a command that agent ran, and bound to the task's digest; `integrate` joins only commits so judged. A failed task is
put right by a correcting task, which is judged like any other. QA judges everyone; the Architect judges QA.

How far a role has got is computed from verified records and cannot be entered: *configured* (it has an identity, a
definition and limits), *executable* (it has run commands through the recorder), *tested* (it closed a task with a
result and every check passed), *operational* (its verifier passed such a task on every criterion).
`npm run lab:office-work -- team` prints it, and the office shows it above the records.

A role's limits hold at three points: a hook in each definition asks the guard before Claude Code runs a command or
edits a file; the recorder asks it again before it starts a command, and reads every commit's files from git; only the
Architect pushes, assigns and integrates, only a verifier gives a verdict, and nobody merges, deploys, writes to GitHub or changes the rules in `.claude/`, `CLAUDE.md` and
`lab/office/`. The hook runs for an agent started by its definition: in a trusted workspace, as a subagent or with
`claude --agent`. A session that leads without one is held by the recorder only.

**Recorded work.** An agent is defined in `.claude/agents/` and bound to one office agent identity. It works in a
Claude Code session, not on the server, and runs what counts as evidence through the recorder
(`npm run lab:office-work`, `lab/office/work-cli.ts`). The recorder starts each command itself, keeps its time, exit
code and output digest in a hash chain, refuses what only the Owner does (`lab/office/guard.ts`), and closes a task as
succeeded only when it left a result and the last run of each of its checks passed. A closed record is published by the
pull request that adds it to `src/platform/office/work/`; a confidential one never is. The record proves what ran and
with what result, not that the right things were run: a second agent and CI check that. The guard is a safeguard
against mistakes, not a sandbox: the locks are GitHub's and Render's own. Not built: agents started by the office or on
a schedule, and any agent work on the server.

**Open checks and risks.** The office shows them to the Owner (`OFFICE_OPEN_RISKS`) until each is closed:
- a coach cannot see or use the AI Office: automated tests prove it; the signed-in check in production is still to do;
- review on `main` is not enforced and Claude acts as the Owner's account. Workflow secrets are limited to `main`, but a
  merge without review could still reach them (`docs/security/github-governance.md`, "Where it stands");
- the emergency stop after a database restore (L1.1);
- the audit log's bulk wipe and the audit chain's external anchor (`docs/BACKUP_AND_RESTORE.md`, `L2-MIGRATION.md`).

## Definition of done for every milestone

- **Tests.** Deterministic tests with negative controls, and the failure reproduced before the fix where there
  is one.
- **Security.** No weakened test, security control or RLS policy. The PostgreSQL, authorization and
  browser-security suites stay green.
- **Interface.** Any UI meets the Familista UI-quality standard, i18n and RTL in the same PR.
- **Reporting.** The report says which evidence exists and which does not.
- **Approval.** No merge, deploy or next milestone without the Owner's explicit approval.

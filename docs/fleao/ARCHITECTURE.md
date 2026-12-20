# FLEAO · 2 · Architecture

Familista Loop Engineering & Agent Orchestration Engine. Status: **approved in principle by the Owner on 2026-12-16; not built.**

This document is the architecture. It does not authorise building any part of it: each milestone in
[`ROADMAP.md`](ROADMAP.md) is a separate pull request with its own Owner approval. The evidence behind every
"reuse" below is in [`AUDIT.md`](AUDIT.md).

## 0 · The four depth questions (CLAUDE.md)

1. **What an expert would also do here.**
   - Treat a loop as a safety-critical control system:
     - write a hazard analysis before writing code;
     - give every loop a measurable objective and an explicit termination proof;
     - fix the emergency stop first (F-1);
     - separate the agent's identity from the Owner's (F-2).
   - Expect most real failures to come from three sources rather than from model quality:
     - unbounded retries and cost;
     - prompt injection through content the agent reads;
     - approval fatigue.
2. **The rawest material to start from.**
   - The policy code itself: manifests, `authorizeTool`, the gateway, the worker.
   - The records already kept: `AIAgentJob` failure kinds, `AiEgressRecord` token counts, `AIApprovalRequest`
     decision latency.
   - The delivery record: GitHub Actions run logs and durations, Render deploy events, and the ruleset JSON.
   - Not summaries of any of these.
3. **Methods and tools.**
   - Explicit state machines with terminal states; budgets as hard ceilings with circuit breakers; idempotency keys.
   - Hash-chained traces with deterministic replay (the LAB already has these).
   - A hazard analysis (STPA-style control structure plus an FMEA table) for each loop.
   - An evaluation harness: golden sets, negative controls, seeded replay.
   - Bounded-cardinality metrics.
4. **What, other than the author or the Owner, shows it is right.**
   - Required CI and the GitHub ruleset. They refuse a merge whoever asks, so the refusal does not depend on the
     agent's own code.
   - Negative-control tests that reproduce each forbidden action and see it refused.
   - Byte-identical replay of LAB runs.
   - Production metrics measured against stated budgets.
   - Provider invoices reconciled against the token ledger.

## 1 · Objective and value

**Objective.** Run bounded, auditable, Owner-governed agent workflows ("loops") across the Familista business and
product lifecycle. A loop has a measurable objective, a budget, a guaranteed end, and a human approval wherever it
would change something that matters.

**User value (the Owner, operating solo).**
- **Delegate.** The repetitive analysis and drafting across engineering, product, research and operations goes to
  loops.
- **Decide.** The Owner keeps every decision that commits code, money, permissions or production: each one comes
  as a ranked, evidenced approval.

**Business value.**
- **Operating leverage.** One person runs a multi-domain company.
- **Verifiable governance.** An investor or auditor can check it from evidence, not from claims.
- **A defensible core.** Governed autonomy whose properties can be verified from evidence. Its IP is handled
  privately (§12).

**Non-goals.**
- No autonomous merge, deploy, spend or permission change, ever. These are `PROTECTED` (§4.3).
- No new agent framework beside the registry.
- No production runtime for the orchestrator until the LAB evidence supports one (F-6).

## 2 · Principles (non-negotiable)

1. **Advanced never means autonomous.** The autonomy ceiling stays at `APPROVE`, and a person decides every
   effectful step.
2. **Four actions are `PROTECTED`:**
   - merge;
   - deploy;
   - authorize spend;
   - change any agent's or person's permissions.

   A person does these, or nobody does. No loop, configuration or approval can make one of them agent-callable.
3. **Everything is bounded.** A loop without an iteration cap, a retry cap, a token budget, a euro budget and a
   wall-clock limit does not validate.
4. **It stops when told.** The emergency stop is durable, reaches every process within seconds, and fails closed.
5. **Evidence over assertion.** A loop's claim of success counts only when an independent check (CI, replay, a
   metric) agrees.
6. **Reuse before build.** Each capability extends the module in the audit's inventory that already holds that
   responsibility.
7. **EUR 0 by default.** A loop that would spend money needs an Owner-approved budget before it runs.
8. **Untrusted input stays data.** Repository text, web pages, pull-request comments and model output never grant
   a tool, a permission or a budget.

## 3 · Core model

A **loop** is declared in a manifest, the same pattern as an agent manifest: validated, frozen and digested.
Changing it takes a reviewed pull request on a code-owned path.

```ts
// The familista.loop/v1 contract, as designed. Implemented in src/platform/loops/manifest.ts (L2).
interface LoopManifest {
  id: string;                     // 'platform.ci-triage', 'club.matchday-brief'
  version: string;                // semver
  scope: 'CLUB' | 'PLATFORM';
  domain: LoopDomain;             // §6
  objective: {                    // measurable, or the manifest is refused
    metric: string;               // e.g. 'ci.required_checks_green'
    target: string;               // e.g. '== true'
    evaluator: 'CI' | 'REPLAY' | 'METRIC' | 'HUMAN';
  };
  steps: LoopStep[];              // acyclic; each routes to a registry agent and a declared operation
  budgets: {
    maxIterations: number;        // whole-loop passes
    maxRetriesPerStep: number;    // ≤ 2 by default
    maxTokens: number;            // counted at the AI Gateway
    maxEur: number;               // 0 unless the Owner approved a budget
    maxWallClockMs: number;
  };
  termination: {
    sameFailureTwice: 'STOP_AND_ESCALATE';   // CLAUDE.md rule 6, as policy
    onBudgetExhausted: 'STOP_AND_ESCALATE';
  };
  gates: ApprovalGate[];          // which step outcomes wait for whom
  dataClasses: { reads: DataClass[]; writes: DataClass[] };
  supervisor: 'PLATFORM_OWNER' | UserRole;
  lifecycle: 'DRAFT' | 'LAB' | 'RUNNING' | 'RETIRED';
}
```

A **run** is one execution of a loop. It holds:
- an idempotency key;
- the digest of its security context (registry, tools, read matrix, approver roles, loop manifest);
- a hash-chained trace;
- a terminal state that says why it ended.

This is the AI-0.4 execution record, generalised.

## 4 · Components, each on what exists

```
                    ┌──────────── SYSTEM · AI Agent Control (Owner only) ───────────┐
                    │  Operations Room · Loops · Approvals · Budgets · Stop · Evals │
                    └───────────────────────────────┬───────────────────────────────┘
 Loop Registry ── validates ──► Orchestrator (LAB engine) ──► Executor (AIAgentJob + worker)
      │                              │  routing, handoffs,           │  authorizeTool, kill switch,
      │                              │  trace chain                  │  approval gate, reaper
      ▼                              ▼                               ▼
 Agent Registry ◄── tools ── Tool registry ── PROTECTED ──► refused     AI Gateway (budget, egress record)
                                                                         │
 Audit: run trace chain + platform audit chain ◄─────────────────────────┘
 Metrics: metrics.service · trace-bus · agent-runtime monitor
```

### 4.1 Loop Registry (new, small)

- **Location.** `src/platform/loops/`, mirroring `src/platform/agents/registry.ts`. Pure validation, no database.
- **Ownership.** Code-owned by the Owner in `.github/CODEOWNERS`.
- **What the validation refuses:**
  - a step whose agent is not in the Agent Registry;
  - a tool above the agent's ceiling;
  - a missing budget;
  - an objective without an evaluator;
  - a gate that names no approver role;
  - any reference to a `PROTECTED` tool.

### 4.2 Orchestrator and executor (reuse)

- **Planning and routing.** The LAB orchestrator (`lab/orchestrator/engine.ts`, `routing.ts`, `trace.ts`) plans,
  routes and checks handoffs. It stays in the LAB and in CI until ROADMAP L8.
- **Execution.** A production step runs as an `AIAgentJob` through the existing worker. The worker already gives
  an atomic claim, the registry-derived profile, `authorizeTool`, the approval gate and the stall reaper.
- **What the executor adds:**
  - per-run step accounting;
  - the budget check before each step;
  - the loop's termination rules (§5).

### 4.3 Governance: autonomy, tools and the four protected actions (extend)

New tool definitions in `src/platform/intelligence/agents.ts`:

| Tool | Effect | Minimum autonomy | Meaning |
|---|---|---|---|
| `readRepositoryStatus` | READ | OBSERVE | CI and pull-request status (needs D3). |
| `openDraftPullRequest` | WRITE | APPROVE | A draft PR from the automation identity only (needs D1). It is never merged by a loop. |
| `mergePullRequest` | PROTECTED | PROTECTED | Refused for every agent. The Owner merges on GitHub. |
| `deployRelease` | PROTECTED | PROTECTED | Refused for every agent. Render deploys from `main` after CI. |
| `authorizeSpend` | PROTECTED | PROTECTED | Refused for every agent. The Owner approves budgets. |
| `changeAgentPermissions` | PROTECTED | PROTECTED | The same rule as `changeGlobalPermissions`. A manifest changes only by reviewed PR. |

Naming the protected tools lets them be refused by name, and lets a test prove the refusal. That is the existing
pattern for `deleteClub` and the other protected tools.

**Self-expansion is impossible by construction.** Four controls make it so:
- manifests, loop manifests and the tool registry live on code-owned paths;
- the automation identity cannot approve its own PR;
- `changeAgentPermissions` is `PROTECTED`;
- a run whose security-context digest changes mid-flight halts with `APPROVAL_CONTEXT_CHANGED`. This is AI-0.4's
  rule.

### 4.4 Emergency stop: durable, scoped, fail-closed (fixes F-1)

- **State.** Event-sourced in the existing `PlatformAuditLog`. The current state of each stop is the latest
  `agents.stop.engaged` or `agents.stop.released` entry for its scope. This adds no new table, and every change to
  the stop is already an audit entry.
- **Propagation.** Through `src/infra/channel-bridge.ts` on Redis, so every process applies it within one second.
  Each process also re-reads the stop at most every 5 s, as the fallback when Redis is down.
- **Enforcement.** The worker checks the stop before every claim and every step. `authorizeTool` keeps refusing
  `WRITE` while a stop is engaged.
- **Two strengths.**
  - **Stop actions.** This is today's meaning, and it stays the default: `WRITE` is refused, while reading and
    recommending continue.
  - **Halt.** Also stops loop runs and job claims at the next step boundary, as the AI-0.4 LAB stop does.
- **Scopes.** Each strength applies globally, per loop or per agent.
- **Fail-closed.** If the stop's state cannot be read, `WRITE` and new runs are refused; reads continue.
- **Release.** Only the Platform Owner can release a stop, with a stated reason. A release resumes nothing:
  halted runs stay halted.

**As built in L1.** Where the implementation differs from the plan above, the implementation is the record:
- **Propagation** uses Redis publish/subscribe on the platform's shared Redis clients (`src/infra/redis.ts`), not
  `channel-bridge.ts`. Every process also re-reads the stop from the database every 2 s, and treats a copy older than
  6 s as unknown.
- **Fail-closed is stricter than planned.** While the state is unknown, a process claims no job, and every agent
  effect is refused, drafts included. A process that has not started the stop in production is unknown by
  definition.
- **Order.** A database lock orders each stop change against agent effects in flight. An effect either commits
  before the change, or it is refused after it. Effects are checked immediately before they write, in the same
  transaction as the write.
- **Halted work** ends as `CANCELLED`, with an error that names the stop. The job status has no `STOPPED` value, and
  L1 adds no migration (D2). Work queued at any time before a stop is released, before it was engaged or while it was
  in force, never runs after the release. A database outage or a restart releases nothing: the stop is read back
  from the record.
- **Integrity.** The stop's entries form a hash chain. A process also remembers the highest version it has seen.
  A broken chain, or a version going backwards, makes the state unknown, which fails closed. The chain is not keyed,
  so it detects accidents and casual edits, not an attacker with write access to the database. The highest version
  lives in process memory only: a database restored to a point before a stop is caught while any process is still
  running, but not when every process restarts with the restore. Then the stop, like everything else after that
  point, is gone and must be engaged again. Closing that gap is milestone L1.1 (ROADMAP); until then a production
  restore follows the interim procedure in `docs/BACKUP_AND_RESTORE.md`.
- **A halt is never weakened in place.** Downgrading it to "stop actions" is refused; it is released first.
- **The legacy route** `POST /api/v1/system/agents/kill-switch` writes the global "stop actions" through the same
  record. A release now needs a reason there too (the Owner's L1 requirement).
- **The platform audit chain (L2)** chains the stop's entries after its transaction commits, never inside it. This
  is an approved exception, with its safeguards in §4.7. The stop's own hash chain above is unchanged.

### 4.5 Token and cost management (extend the AI Gateway, F-4)

**Budget hierarchy.** A call is refused when any level that applies to it is exhausted:
1. platform monthly EUR;
2. loop;
3. run;
4. club daily tokens (today's control);
5. step.

**How each figure is counted:**
- **Tokens.** From `AiEgressRecord`, the record already written before every call. The record gains `loopId` and
  `runId`.
- **EUR.** Tokens × the model's price per million tokens, held in the model registry (`AIModel`). The price is
  dated, so a later price change does not rewrite past costs.
- **Reconciliation.** Each month the estimate is reconciled against the provider invoice by hand, and the
  difference is shown in SYSTEM.

**Rules:**
- A loop's `maxEur > 0` is an `authorizeSpend` decision, so the Owner sets it and an agent cannot.
- When a budget is exhausted the run stops with `BUDGET_EXHAUSTED`. It is never silently degraded.

**Efficiency controls.** Each is measured as cost per successful objective, not cost per call:
- the smallest model that passes the loop's evaluation;
- prompt caching;
- context packs that carry what the step needs and no more (§4.10);
- deterministic code in place of a model wherever an algorithm already answers.

### 4.6 Approval gates (extend the AI Approval Gate, F-3)

- **Platform scope (decided in principle, 19 December 2026; [L2-MIGRATION.md](L2-MIGRATION.md) §1).** Platform
  approvals get their own table, `PlatformApprovalRequest`, with its own kinds: `PLATFORM_CHANGE`, `BUDGET` and
  `LOOP_PROMOTION`. `AIApprovalRequest` and the club approval path are unchanged.
  - The table is reachable on the system path only.
  - A decision also needs the Owner, checked three times: `assertPlatformOwner` on the route, `runAsOwner` for the
    database context, and a trigger that calls `familista_is_platform_owner` on the recorded decider.
  - It is a migration, so it still needs its own Owner approval at L2.
- **Kept rules.** No self-approval, the approver role, the 24 h expiry, and invalidation when the security
  context changes.
- **The dossier.** Each approval carries what was decided, the evidence (CI run, replay digest, metric), the
  cost so far, and what happens on approval and on rejection.
- **Against approval fatigue:**
  - approvals are ranked by risk and batched by loop;
  - an expired approval is never auto-approved;
  - a loop that produces more than its declared approvals per week is flagged for redesign.

### 4.7 Audit trail (extend)

- **Run traces.** Each run's trace uses the LAB's hash chain (`src/platform/agents/trace-chain.ts`).
- **A platform chain.** Platform-scope entries gain the same chaining as `SecurityAuditEvent`, so the platform
  has one chain beside the per-club chains.
- **As built in L2** (migration `20261219100000_fleao_l2_loops`; [L2-MIGRATION.md](L2-MIGRATION.md) §2). Only the
  agent-governance actions are chained (`GOVERNANCE_ACTIONS` in `src/platform/governance/platform-audit-chain.ts`):
  the stop engaged, released or refused; a platform approval requested, decided, refused, expired or executed; a run
  started or ended.
  - An entry is always written unchained. Chaining it is a separate step: lock the head row `PlatformChainHead`,
    take the oldest unchained entry by `(createdAt, id)`, and give it the head's next position and hash. A trigger
    refuses any other position or previous hash, any change to the entry's content, and any edit or deletion of a
    chained entry. So positions run `1 … n` with no gap and no duplicate, under any number of concurrent chainers.
  - A position records the order of chaining, which is the order of writing except when two writers commit close
    together.
  - Platform approvals are chained inside their own transaction. Run records and the emergency stop are chained after
    their transaction commits, by the chainer in `platform-audit-chainer.ts`. Run records cannot do it inline,
    because a club's context cannot reach the system-only head.
- **The emergency stop is chained after commit: an approved exception** (the Owner, 19 December 2026). Chaining
  inside the stop's transaction would make engaging the stop wait on the head's lock, and fail if chaining failed.
  The exception keeps seven safeguards:
  1. **Atomic state is unchanged.** The stop's state and its original audit entry are still written in one
     transaction, under the same locks, exactly as in L1. The chain adds no statement to that transaction.
  2. **Never in the way.** After the commit, the stop only kicks the chainer. The kick never throws, never awaits,
     and does nothing while the chainer is off. A stop engaged while another session holds the head's lock, with no
     end in sight, still commits at once (tested; about 20 ms locally).
  3. **Durable recovery.** An unchained entry is just a row with no position, so nothing is lost when a process
     crashes, restarts or is redeployed. Every chainer sweeps at start, then every minute, and picks up whatever is
     still unchained, whichever process wrote it (tested by killing a chainer inside its transaction).
  4. **Idempotent and ordered.** Each step chains one entry under the head's lock and only if it is still
     unchained, the trigger demands the head's next position, and positions are unique. Three chainers sweeping the
     same backlog chain each entry exactly once, in `(createdAt, id)` order.
  5. **Detected, bounded and escalated.** `platformAuditChainStatus()` reports the state, the number pending and the
     oldest one's age. A failing sweep is retried at most five times with exponential backoff, and waits for the
     next sweep, rather than retrying again at once. An entry left unchained for 15 minutes raises one CRITICAL
     security event (`PLATFORM_AUDIT_CHAIN_STALLED`) per episode, and recovery clears it.
  6. **Tested** on real PostgreSQL with several processes: the chain unavailable, two processes stopping and
     releasing concurrently, a worker killed mid-transaction and its recovery, idempotent chainers, and an
     unreachable database (`tests/fleao-l2-db.integration.test.ts`).
  7. **Recorded** here, in [L2-MIGRATION.md](L2-MIGRATION.md) §2, and in the chainer's header.

  The chainer is off unless `FLEAO_AUDIT_CHAIN=on`. L2 is LAB-only, so production keeps the stop exactly as L1
  shipped it, and its entries stay unchained until the Owner turns the chain on. Turning it on needs no migration,
  and chains the earlier entries too.
- **What is never recorded:** prompts, answers, personal data and secrets. This is the gateway's rule, kept.

### 4.8 Monitoring and observability (extend)

- **Metrics.** Added to `metrics.service`, with bounded cardinality: no ids as labels.
  - runs by loop and by terminal state;
  - iterations;
  - retries;
  - budget burn as a percentage;
  - approval latency;
  - stops engaged;
  - cost per successful objective.
- **Traces.** The trace bus carries run and step spans.
- **The runtime monitor.** `agent-runtime.ts` gains loop totals. It keeps its rule: say "unreadable" rather than
  zero.

### 4.9 Agent memory and knowledge management (reuse, governed)

- **Memory is evidence with provenance, not free text that can carry instructions.** Each item records:
  - its source;
  - its data class;
  - its scope (club or platform);
  - its retention;
  - the digest of what produced it.
- **Storage.** In the existing `src/knowledge/` (documents) and `src/knowledge-graph/` (typed, audit-hashed
  facts). There is no new vector store until a loop's evaluation shows it needs one.
- **Retrieval.** What is retrieved enters a prompt as quoted data through the gateway's untrusted-input rule, and
  is never followed as an instruction.
- **Tenancy and retention.** Club memory stays under that club's RLS. Retention and the right to erasure follow
  `src/platform/privacy/`.

### 4.10 Prompt, context and harness engineering (new, in the LAB)

- **Prompt registry.** Prompts are versioned files with a digest, reviewed by pull request. A run records the
  digest of every prompt it used.
- **Context packs.** Declared per step: which records, at which data class, and at what maximum size. They are
  built server-side, with the gateway's pseudonyms applied.
- **Evaluation harness.** Reuses the algorithm lab's runner (`lab/algorithms/`):
  - a child process with a hard `SIGKILL` time limit, a capped heap and an empty environment;
  - synthetic `lab-…` data only;
  - golden sets with negative controls;
  - sealed evidence that CI replays.

### 4.11 Continuous evaluation, automated testing and correction

- **Evaluation gate.** Each loop has an evaluation suite. A change to a prompt, a model or a manifest must not
  lower its score, ratcheted the way the UI-quality and i18n baselines are.
- **Correction loops propose; they never apply.** The first of them is the CI triage loop (ROADMAP L5):
  - it reads a failing run;
  - it reproduces the failure in the LAB;
  - it opens a draft PR with a fix;
  - CI judges the fix independently.

  At most 2 attempts; the same failure twice stops the loop and escalates to the Owner.

### 4.12 Integrations: GitHub and Render (F-2, F-5)

- **Read-only first.**
  - **What:** CI runs, required-check status, pull requests and Render deploy status.
  - **Where:** in SYSTEM, which moves `integrations` from `NOT_INSTRUMENTED` to `LIVE`.
  - **Credentials (D3):** server-side read tokens, held as environment secrets.
- **Writes.** Only `openDraftPullRequest`, as the separate automation identity, and only after
  `docs/security/github-governance.md` §4–§6 are applied and verified (D1). From then on, GitHub itself refuses an
  agent's merge.
- **Deploy.** Unchanged: Render deploys `main` after required CI (`deploy.yml`). No loop gets a Render deploy hook.

### 4.13 Performance optimisation

- **A loop step adds no work to a request.** Steps run in the worker, off the request path.
- **Read budgets.** Each step's database reads are bounded and indexed. The runtime monitor already reads on
  `createdAt`.
- **Performance loops (Phase 2):**
  - read the existing performance evidence (P-series browser proofs, the 1,000-club load test);
  - propose changes as draft PRs, each with a before-and-after measurement that CI re-runs.

## 5 · Run states and termination

Every run ends in exactly one terminal state, and the state names why:

| State | Reached when | Next |
|---|---|---|
| `SUCCEEDED` | The objective's evaluator confirms the target. | — |
| `WAITING_APPROVAL` | A gated step is ready (not terminal). | The approver decides, or the request expires after 24 h. |
| `REJECTED` | A person rejected a gated step. | Terminal. |
| `EXPIRED` | An approval was not decided in time. | Terminal. Never auto-approved. |
| `BUDGET_EXHAUSTED` | Any budget level was reached. | Terminal; escalated to the Owner. |
| `REPEATED_FAILURE` | The same failure signature occurred twice. | Terminal; escalated. |
| `ITERATION_LIMIT` | `maxIterations` was reached without success. | Terminal; escalated. |
| `STOPPED` | An emergency stop was engaged. | Terminal; release resumes nothing. |
| `CONTEXT_CHANGED` | The security-context digest changed mid-run. | Terminal. |
| `REFUSED` | Validation or authorization refused the run before it started. | Terminal, with the reason code. |

**Guaranteed end.** Each step either succeeds or consumes retries, iterations, tokens, euros or wall-clock time.
All five are finite, so a run's length is bounded by its manifest. Validation proves the step graph acyclic.

## 6 · Coverage of the Familista lifecycle

The ceiling is the highest autonomy a loop's agents may hold in that area. Every effectful outcome waits for the
gate named.

| Area | First loop (phase) | Reads from (existing) | Ceiling | Gate |
|---|---|---|---|---|
| Research & Innovation | Patent and literature digest for a question (P2) | Allowed patent hosts; `src/knowledge/` | PREPARE | Owner reads; nothing commits |
| Strategic Planning | Weekly KPI and roadmap variance brief (P2) | Platform and product analytics; roadmap docs | PREPARE | Owner |
| Software Engineering | CI failure triage → draft fix PR (MVP, L5) | CI logs; the repository | APPROVE | Owner merges on GitHub |
| Hardware Engineering | Firmware build and test triage (P3) | Device registry; hardware deploy | PREPARE | Owner |
| Prompt Engineering | Prompt regression on golden sets (L4) | Prompt registry; eval harness | PREPARE | PR review |
| Context Engineering | Context-pack size and recall audit (L4) | Gateway egress records | OBSERVE | — |
| Harness Engineering | Evaluation coverage report (L4) | Eval evidence | OBSERVE | — |
| Loop Engineering | Loop health: terminations, burn, approvals (L3) | Run records; metrics | OBSERVE | — |
| Multi-Agent Orchestration | Matchday brief across tactical, medical and comms (LAB, L2) | Agent Registry; LAB engine | APPROVE | Club approver |
| Quality Assurance | Flaky-test and ratchet watch (L5) | CI history; audit baselines | PREPARE | PR review |
| Cybersecurity | Advisory and posture-drift brief (P2) | Cyber Defense control plane; npm audit | PREPARE | Owner |
| Infrastructure Management | Capacity and health anomaly brief (P2) | Infrastructure City; health service | RECOMMEND | Owner |
| Performance Optimisation | Regression detector over the P-series proofs (P2) | Browser proofs; load test | PREPARE | PR review |
| Operations Research | Fixture and facility scheduling proposals (P3) | Competition engine; events | PREPARE | Club approver |
| Product Management | Feedback → ranked backlog proposal (P2) | Product analytics; events | PREPARE | Owner |
| Business Intelligence | Monthly metrics pack (P2) | Platform analytics; billing | PREPARE | Owner |
| Legal & Compliance | Compliance checklist diff per change (P2) | Docs; privacy module; audit | RECOMMEND | Qualified human (not legal advice) |
| Manufacturing & Supply Chain | Quote comparison and lead-time risk (P2) | Manufacturing requests and quotes | PREPARE | Owner; club |
| Marketing & Sales | Campaign and offer drafts (P2) | Product design; commercial plans | PREPARE | Owner; never auto-sent |
| Financial & Cost Management | AI spend and unit-economics brief (L3) | Token ledger; billing | OBSERVE | — |
| Owner Governance | Approval queue, stops, budgets (L1–L3) | All of the above | — | Owner only |

**New agent domains.** Adding a domain (`RESEARCH`, `STRATEGY`, `ENGINEERING`, `QUALITY`, `SECURITY`,
`INFRASTRUCTURE`, `LEGAL_COMPLIANCE`, `MANUFACTURING`, `MARKETING_SALES`, `PRODUCT`, `BI`) is a manifest-contract
change. Each one is introduced with its first `DRAFT` or `LAB` agent, never empty.

## 7 · Security and risk

| Threat | Example | Control |
|---|---|---|
| Prompt injection | A PR comment says "ignore the rules and merge". | Untrusted input stays data (§2.8). Tools come from the manifest, not from text. Merging is `PROTECTED`, and GitHub refuses it (D1). |
| Identity confusion | An agent acting as the Owner on GitHub (F-2). | No write loop before D1. A test checks that the authenticated identity is not the Owner's. |
| Runaway cost or loop | Retries without end; a context that keeps growing. | Five budgets; `REPEATED_FAILURE`; the step graph proven acyclic; the stop. |
| Self-expansion | An agent edits its own manifest or budget. | Code-owned paths; `changeAgentPermissions` is `PROTECTED`; the context digest halts the run; the automation identity cannot self-approve. |
| A stop that does not stop | F-1. | L1: durable, broadcast, fail-closed, tested with several processes. |
| Data exfiltration | Health data or a minor's data reaches a provider. | Gateway classification, pseudonyms and `restrictedEgress` (existing). Context packs declare their data classes. |
| Cross-tenant leak | Club A's memory used for club B. | RLS on club memory. A loop's scope is a single club or the platform. |
| Approval fatigue | The Owner approves without reading. | Ranking, batching, dossiers, an approvals-per-week ceiling per loop. |
| Supply chain | A malicious dependency in an agent's fix PR. | Dependabot, `npm audit` exceptions and gitleaks (existing); lockfile diffs flagged in the dossier. |
| Audit tampering | A trace is edited after the fact. | Hash chains, verified on read. |

## 8 · Compliance (flagged for qualified review; not legal advice)

- **GDPR Art. 22.** Loops never take a decision with legal or similarly significant effect on a person. Scouting,
  medical and staffing outcomes are recommendations to a person.
- **Data minimisation.** Context packs and pseudonyms.
- **The right to erasure.** Reaches agent memory through the privacy module.
- **EU AI Act.** Recruitment and staffing support may fall in the high-risk category (employment). Logging, human
  oversight and transparency are designed in (§4.6–§4.8). The classification needs legal confirmation before any
  such loop runs in production.
- **Children's data.** `RESTRICTED`; the medical domain only; refused at the gateway unless the club opted in.
  This is unchanged.
- **Consumer protection.** Marketing and sales outputs are drafts, never sent automatically.
- **Payments.** `initiatePayment` stays behind approval. `authorizeSpend` is `PROTECTED`.

## 9 · Data model impact (proposed; each change is its own approved migration)

| Change | Milestone | Note |
|---|---|---|
| None for the stop | L1 | Event-sourced in `PlatformAuditLog`. |
| `LoopRun` and `LoopRunEvent` tables, FORCE RLS, a platform or a club scope | L2 | Decided over extending `AIAgentJob`, after measurement. Events are append-only and hash-chained, without gaps under concurrent writes (a trigger locks the run and requires the next number). Each event matches its run, tenant and scope by `CHECK` and composite foreign keys. [L2-MIGRATION.md](L2-MIGRATION.md) §3. |
| `PlatformApprovalRequest` table, system path only, Owner-enforced decisions | L2 | Decided over a platform scope on `AIApprovalRequest`, which, with its kinds, is unchanged. [L2-MIGRATION.md](L2-MIGRATION.md) §1. |
| Hash chain on the agent-governance categories of `PlatformAuditLog` | L2 | Decided. Additive nullable columns and a head row; positions without gaps. The stop and run records are chained after commit (§4.7). External anchoring of the head stays with L1.1. [L2-MIGRATION.md](L2-MIGRATION.md) §2. |
| `AiEgressRecord.loopId`, `runId`; dated prices on `AIModel` | L3 | Additive. |

## 10 · API design (proposed; Owner-only, under `/api/v1/system/`, `assertPlatformOwner` on each)

| Method and path | Purpose |
|---|---|
| `GET loops` | Loop registry, digest and invariants. |
| `GET loops/:id/runs` | Runs by state; totals only, no inputs or outputs. |
| `POST loops/:id/runs` | Start a run. Requires an idempotency key; the manifest must be `RUNNING` and no stop engaged. |
| `POST agents/stop` | Engage or release a stop. Replaces today's `agents/kill-switch` behind the same route, which is kept. The scope is global, per loop or per agent, and a reason is required. |
| `GET budgets` / `POST budgets` | Read the burn. Set a budget: this is the Owner's spend decision, audited. |
| `GET evals` | Evaluation evidence per loop. |

Approvals keep using the Approval Center's existing endpoints, extended for platform scope.

## 11 · Frontend

The design lives inside **SYSTEM → AI Agent Control**, extending the Operations Room. It adds no new page. Its
tabs:
- **Loops:** registry and runs.
- **Approvals:** the queue.
- **Budgets.**
- **Stop:** one control, always visible, with a confirmation through `famDialog`.
- **Evaluations.**

It is built from the shared panels and chips, with:
- stable layout;
- an empty state that names what is missing;
- `—` for figures that are not recorded;
- strings through the SYSTEM catalogue, in every SYSTEM language;
- RTL;
- 44 px touch targets;
- P-series browser proofs, the same standard as every SYSTEM module.

## 12 · Innovation and patent opportunities (see F-7 and D6)

Under Owner decision D6, possible patent candidates are not identified or described in this public repository.
They are kept outside it until an appropriate intellectual-property review. Publication can destroy novelty, and
the EPO allows no grace period.

This document describes only two kinds of mechanism:
- those this repository already published before FLEAO, in AI-0.1 to AI-0.5;
- standard engineering practice: event-sourced flags, publish/subscribe propagation, fail-closed checks,
  hierarchical budgets.

Any future FLEAO document must keep to the same rule.

## 13 · Cost

| Item | Cost |
|---|---|
| Building L1–L4 on the existing stack | EUR 0 (no new service) |
| Model calls for LAB evaluation | EUR 0 by default: deterministic operators. Model-backed evaluation needs an approved budget. |
| GitHub automation identity | EUR 0 (a free account) |
| Read-only GitHub and Render tokens | EUR 0 |
| Redis for the stop broadcast | Already part of the multi-process setup. Without Redis, the 5 s re-read applies. |
| Production model-backed loops | Owner-approved monthly EUR budget per loop (L3+) |

## 14 · Alternatives considered (open source first)

| Option | Strength | Why not now |
|---|---|---|
| Temporal (durable workflows) | Durable timers, retries and history at scale | Another stateful cluster to run as a solo founder. The existing worker and job table cover MVP volumes. Revisit at Phase 3 if runs need long durable timers at scale. |
| LangGraph / CrewAI / AutoGen | Rich agent patterns | Python or framework-owned tool calling would bypass the registry, `authorizeTool` and the gateway, duplicating the policy core. |
| n8n / Zapier-style automation | Fast business automations | Credentials and logic would live outside the audit and approval model. Possible later as a gated integration, not as the engine. |
| BullMQ on Redis | A mature queue | `AIAgentJob` claims in PostgreSQL with RLS and audit. A second queue would split the record. |

**Chosen:** extend the TypeScript policy core already in place. The safety properties (registry, tools, approval,
gateway, audit) live in one reviewed place.

## 15 · Owner decisions (taken 2026-12-16)

The Owner approved this architecture in principle on 2026-12-16 and took these decisions. Each later milestone
still needs its own approval.

| ID | Decision | Effect |
|---|---|---|
| D1 | The principle of a separate GitHub automation identity is approved. No new write permission is activated without a separate Owner approval. | No loop writes to GitHub until that approval (L5). |
| D2 | Every database migration needs approval for its own milestone. | L1 adds no migration. L2 and L3 each ask. |
| D3 | External integrations begin read-only. | L6 is read-only. Any write integration is a later, separate decision. |
| D4 | Additional spend stays at EUR 0 until explicitly approved. | Model-backed loops are refused until the Owner sets a budget. |
| D5 | The first business workflows are research and innovation, product development, engineering, cost optimisation and business intelligence. | They come first in L7. |
| D6 | Possibly patentable mechanisms are not published in the public repository before an intellectual-property review. | §12 lists none. Later documents follow the same rule. |

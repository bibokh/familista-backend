# FLEAO · 1 · Read-only audit of what already exists

Familista Loop Engineering & Agent Orchestration Engine (FLEAO). This is the audit the Platform Owner asked for
before any design: what the platform already has for agents, loops, approvals, budgets, audit and stopping, read
from the code on `main` at `3a30d1e` (2026-12-16). Nothing was changed to write it.

It is the evidence for [`ARCHITECTURE.md`](ARCHITECTURE.md). The roadmap and acceptance criteria are in
[`ROADMAP.md`](ROADMAP.md).

## 1 · Verdict

Familista has already built most of the controlled-agent foundation that FLEAO needs, in stages AI-0.1 to AI-0.5.
FLEAO does not need a new engine beside it. It needs four things the foundation lacks:

1. **A durable emergency stop that reaches every process.** Today the stop is held in one process's memory
   (finding F-1).
2. **Loops as declared, bounded objects,** with iterations, retries, tokens, euros and wall-clock time budgeted,
   and a stated reason for every termination. Today these exist only as fixed constants in the worker and per-club
   token budgets.
3. **Platform-scope approvals and audit.** The approval gate and the hash-chained audit are club-scoped today
   (finding F-3).
4. **A separate automation identity on GitHub** before any loop writes to the repository. Today Claude's GitHub
   connection acts as the Owner's own account (finding F-2).

## 2 · Inventory: what FLEAO reuses

| Capability | Where it lives | State | What it gives FLEAO |
|---|---|---|---|
| Agent manifests | `src/platform/agents/manifest.ts` | Live | Identity, scope (`CLUB` / `PLATFORM`), domain, autonomy ceiling (never above `APPROVE`), tools, data classes, outputs, supervisor, lifecycle `DRAFT / LAB / RUNNING / RETIRED`. Pure, deterministic validation with a stable reason code on every refusal. |
| Agent Registry | `src/platform/agents/registry.ts`, `catalog.ts` | Live | Validated, frozen manifests with an order-independent digest. Sixteen `RUNNING` agents: ten club agents and six Design Studio agents. Only an agent bound to a runtime agent can be `RUNNING`. |
| Tool registry and autonomy scale | `src/platform/intelligence/agents.ts` | Live | `OBSERVE → RECOMMEND → PREPARE → ACT → APPROVE → PROTECTED`. `PROTECTED` tools (`deleteClub`, `deleteData`, `changeClubOwner`, `deleteUser`, `changeGlobalPermissions`) are refused for every agent at every level. `authorizeTool` names every refusal. |
| Runtime profiles | `src/platform/intelligence/agent-jobs.ts` | Live | A job's permissions come from its `RUNNING` manifest only. An invalid registry refuses every job and keeps the server up. |
| Agent worker | `src/workers/ai-agent.worker.ts` | Live | An atomic claim, up to 5 jobs per tick, and a reaper that fails jobs stalled for more than 10 minutes. It runs on the leader only (`src/infra/leader.ts`). |
| Human approval gate | `src/security/ai-approval.service.ts`, `approver-roles.ts` | Live | `AIApprovalRequest` with a 24 h expiry. The approver must not be the requester. Every transition is audited. |
| AI Gateway (egress policy) | `src/platform/intelligence/gateway.ts` | Live | One door to every model provider. Data classification, pseudonyms, a per-club daily token budget (`AI_CLUB_DAILY_TOKEN_BUDGET`), and an `AiEgressRecord` written before the call ("no record, no call"). Model output is treated as untrusted data. |
| Runtime monitor | `src/platform/intelligence/agent-runtime.ts` | Live | Jobs over 24 h by outcome; failure kinds (registry, authorization, approval, stalled, execution); backlog and stall thresholds. Read-only, and it says "unreadable" instead of answering zero. |
| AI Agents Operations Room | `src/platform/agents/operations-room.service.ts`, `src/routes/agents-room.routes.ts`, `public/agents-room/` | Live, Owner-only | Registry, invariants, kill-switch state, the runtime, and the verified LAB evidence. |
| LAB multi-agent orchestrator | `lab/orchestrator/` (outside the production build) | LAB / CI | Acyclic plans, routing to registry agents, handoff and output checks, hash-chained traces, deterministic replay. |
| Controlled execution (AI-0.4) | `lab/orchestrator/execution.ts` | LAB | Idempotency keys, step limits, and a workflow-wide stop. No self-approval. Approvals are invalidated when the security-context digest changes. |
| Approved publication (AI-0.5) | `lab/orchestrator/publish-cli.ts`, `src/platform/agents/published/`, `execution-evidence.ts` | Live reader | LAB evidence reaches production only through a merged, code-owned pull request. A typed approver name is refused ("the approval is the merge"). |
| Algorithm lab | `lab/algorithms/` | LAB / CI | Candidates run in a child process with a hard `SIGKILL` time limit, a capped heap and an empty environment. The evidence is sealed and replayed in CI. This is the model for an evaluation harness. |
| Audit | `src/security/audit-chain.service.ts` (`SecurityAuditEvent`, per club), `PlatformAuditLog` | Live | A tamper-evident chain per club, and a platform audit log with no hash chain. |
| Observability | `src/observability/metrics.service.ts`, `trace-bus.ts`, `trace.middleware.ts` | Live | Bounded-cardinality metrics and the Owner's end-to-end trace bus. |
| Cross-process fan-out | `src/infra/channel-bridge.ts`, `redis.ts`, `leader.ts` | Live when Redis is verified | Repeats local events on Redis to every process; one process leads the timers. |
| Cyber Defense control plane | `src/cyber-defense/control-plane/` | Live | Protection status based on evidence only (`PROTECTED / PARTIAL / AT RISK / UNKNOWN`), kept separate from liveness. |
| Infrastructure City | `src/infra/infrastructure-registry.service.ts` + `infrastructure-health.service.ts` | Live | A build-time inventory, discovered from the repository, combined with live health. Nothing is hand-listed. |
| Release record | `src/platform/system-updates/` | Live | The build's release record and `RENDER_GIT_COMMIT`. It fetches nothing from outside. |
| SYSTEM modules | `src/platform/system-modules.ts` | Live | `agents` (AI Agent Control, PARTIAL), `approvals` (LIVE), `automation` (PARTIAL), `releases` (PARTIAL), `models` (PARTIAL), `integrations` (NOT_INSTRUMENTED: "no integration registry exists yet"). |
| Decision engines | `src/services/ai-orchestrator.service.ts`, `src/executive/decision-council.service.ts` | Live | One AI decision persisted as `AIDecision`; deterministic multi-agent voting. |
| Knowledge | `src/knowledge/`, `src/knowledge-graph/` | Live | Club and platform knowledge documents; a typed knowledge graph whose changes are hashed into the audit chain. |
| Lifecycle domains | `src/platform/product-design/`, `src/platform/manufacturing/`, `src/platform/commercial/`, `src/services/admin-asset.service.ts` | Live / partial | Design, manufacturing requests and quotes, plans and subscriptions, and assets. These are where business loops would read from. |
| Delivery pipeline | `.github/workflows/ci.yml`, `deploy.yml`, `CODEOWNERS`, ruleset `25019943` | Live | Four required checks. Render deploys from `workflow_run` after CI passes on `main`. CODEOWNERS names the Owner for security, agents, `lab/` and publications. |

## 3 · Findings

### F-1 · The emergency stop is process-local and does not survive a restart (safety defect)

`engageKillSwitch()` sets a module variable in `src/platform/intelligence/agents.ts`, and
`POST /api/v1/system/agents/kill-switch` (`src/controllers/system.controller.ts:401`) calls it in whichever process served the request.

- **More than one process.** `render.yaml` sets `WEB_CONCURRENCY=auto`. It takes effect once Redis is verified at
  boot, and `src/infra/cluster.ts` then forks one worker per core. Nothing repeats the stop to the other processes.
  The agent worker runs on the leader process. When the request lands elsewhere, the Operations Room shows the
  stop engaged, but the worker that runs jobs never sees it.
- **One process.** A restart or a deploy releases the stop silently.

Whether production runs more than one process today depends on Redis being verified at boot, and that was not
measured for this audit. The restart case holds either way. FLEAO's first milestone fixes this before anything
else (ROADMAP L1).

### F-2 · Claude's GitHub connection acts as the Owner's own account

`docs/security/github-governance.md` §1 records it: pull requests opened from Claude sessions are authored and
mergeable as `bibokh`. The ruleset requires 0 approvals and no code-owner review. The separate automation
identity and the stricter ruleset are written down (§3–§6) but still **await the Owner**.

Until they are applied, "no agent may merge" is enforced by process: the session rules in `CLAUDE.md` and the
Owner's explicit approvals. GitHub cannot tell an agent's merge from the Owner's.

FLEAO must not give any loop a write path to GitHub until §4–§6 are applied and verified (ROADMAP L5,
prerequisite D1).

### F-3 · Approvals and the tamper-evident audit are club-scoped

`AIApprovalRequest.clubId` is required, and `AIApprovalKind` holds six club actions plus `OTHER`.
`SecurityAuditEvent` keeps one chain per club. `PlatformAuditLog` is not chained.

A platform loop, such as one that proposes a change to Familista itself, has no first-class place to wait for the
Owner and no tamper-evident record. Using a placeholder club for this would mix tenancies. FLEAO needs a
platform scope here (ROADMAP L2), and that needs a migration, which needs its own Owner approval.

### F-4 · Budgets are per club and per day, in tokens only

The gateway refuses a call once a club's daily token total reaches `AI_CLUB_DAILY_TOKEN_BUDGET`. There is no
budget for a loop, a run or an agent, no limit on iterations or wall-clock time beyond the worker's fixed
constants, and no estimate in euros. All platform-scope calls (`clubId = null`) share one bucket.

### F-5 · Nothing outside the platform is read at runtime

GitHub CI status, pull requests and Render deploys are not read at runtime. `system-updates` reads only the build's
release record and `RENDER_GIT_COMMIT`. The `integrations` module is declared `NOT_INSTRUMENTED`.

This is a deliberate choice, and it keeps credentials out of the server. A FLEAO view of the delivery loop
therefore needs an Owner decision on read-only tokens (prerequisite D3), held as environment secrets and never
in the repository or in chat.

### F-6 · The orchestrator is LAB-only, and that is correct for now

The multi-agent orchestrator has no production runtime. Only evidence crosses over, through a merged pull
request. FLEAO keeps that boundary: a loop proves itself in the LAB and in CI before any production runtime is
proposed.

### F-7 · The repository is public (intellectual-property risk)

`bibokh/familista-backend` is public. Everything committed here is a public disclosure, and a public disclosure
can count as prior art against Familista's own patent filings. Many jurisdictions, including the European Patent
Office, give no grace period.

The FLEAO documents therefore name no patent candidate (Owner decision D6, [`ARCHITECTURE.md`](ARCHITECTURE.md)
§12). Mechanisms that may be inventive are assessed by an intellectual-property professional **before** they are
committed.

## 4 · What the audit did not do

- **Production processes.** It did not measure how many processes production runs (F-1 depends on it), and it did
  not read production data or logs.
- **Load and latency.** It did not load-test the worker or the gateway.
- **Legal assessment.** Nothing here is legal advice. Every compliance point in these documents is flagged for
  qualified review.

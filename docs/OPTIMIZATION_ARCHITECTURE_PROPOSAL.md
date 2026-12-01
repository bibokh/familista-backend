# Familista Optimization Foundation — Architecture Proposal

Status: **PROPOSAL FOR OWNER REVIEW. Nothing in this document is implemented.** On 1 December 2026 the Owner accepted
these directions *in principle*: one shared foundation, reuse of the Algorithm Registry, solver-neutral models, CP-SAT
as primary candidate and HiGHS as additional candidate, independent validation, reuse of the existing background
execution where technically appropriate, Owner-only global governance, club-scoped capabilities, human approval
before consequential decisions, and no parallel agent management. That is **not** authorisation to implement. The six
decisions in §0 each need an explicit Owner decision, and each phase in §10 its own authorisation.

Baseline: every repository fact below was read from `main` at `e6f215f` (1 December 2026). Prices and versions marked
*(verify)* change over time and were checked on the date of writing; they must be re-checked at implementation.
Figures marked *(assumption)* are planning assumptions, not measurements; §12 says how each is to be measured.

Confidential material: the brief asked for patent and innovation candidates. This repository is **public**, and a
public commit is a disclosure that can destroy novelty (the European Patent Office applies absolute novelty, with no
grace period). §15 therefore lists only research directions that are already public knowledge; the specific candidates
were delivered to the Owner privately, as the Design Studio's confidential research was.

---

## 0. Owner Decision Matrix (D1–D6)

Status legend:
- **Accepted in principle**: the direction was accepted on 1 December 2026; implementing it still needs approval.
- **Not yet reviewed**: no Owner decision exists.
- **Submitted**: a change is open for review.

No row below is assumed approved.

| | Decision | Status | Recommendation |
|---|---|---|---|
| D1 | Shape of the foundation | Accepted in principle (one shared foundation, solver-neutral models); the shape below not yet reviewed | Approve B: one module inside the monolith, behind a runner interface |
| D2 | Solver stack | CP-SAT and HiGHS accepted in principle *as candidates*; final selection not yet reviewed | Approve CP-SAT primary and HiGHS secondary, conditional on the Phase 0 spike and benchmark |
| D3 | Where the solver runs | "Reuse existing background execution where appropriate" accepted in principle; the option not yet reviewed | Approve B for Phase 1, with the measured trigger to C |
| D4 | Algorithm Registry mode `PROPOSE` | Not yet reviewed | Approve |
| D5 | First use case | Not yet reviewed | Approve the club's weekly training schedule |
| D6 | Restore the telemetry CHECK constraints | Submitted as [PR #173](https://github.com/bibokh/familista-backend/pull/173), for review, not merged | Approve and merge after review |

### D1 — Shape of the optimization foundation

| | |
|---|---|
| **Decision required** | Where the shared foundation lives and how domains use it |
| **Alternatives** | A. Each domain solves its own problems (no foundation). B. **One module, `src/optimization`, inside the existing application, with domains contributing problem modules and one runner interface.** C. A separate optimization service with its own API, data copy and auth |
| **Recommendation** | B |
| **Technical justification** | B reuses the Algorithm Registry, the job claim and lease, RLS, audit, fabric and i18n without copying them. The runner interface keeps the solver replaceable and movable (D3). A duplicates solvers, statuses and approvals across domains, which the brief forbids. C duplicates auth, tenancy and data for no benefit at the stated scale |
| **Security** | B keeps one authorisation model and forced RLS on every new table. C adds a second trust boundary and service credentials. A spreads security reviews across domains |
| **Cost** | B €0 hosting, with founder time per §10. C at least one more paid service plus inter-service auth. A has the highest long-run maintenance |
| **Dependencies** | The Algorithm Registry (D4), the background lease, `RLS_PILOT_MODELS` and posture policy, fabric registration |
| **Risks** | Module boundaries eroding over time. Mitigation: problem modules may call only the foundation's API, enforced by an import-boundary test |
| **Scalability** | Compute scales by moving the runner (D3), not the module. 1,000 clubs and 20,000 users are within one PostgreSQL and one queue (§14) |
| **Acceptance criteria** | One solver interface, one status enum, one approval path, all used by every problem module (test-enforced). No domain imports a solver package |
| **If approved** | Phase 0 can design the module skeleton (after D4). |
| **If rejected** | Optimization remains manual, or is built per domain with duplicated governance |

### D2 — Solver stack

| | |
|---|---|
| **Decision required** | Which solvers the runner may use |
| **Alternatives** | A. CP-SAT only. B. **CP-SAT primary, HiGHS secondary.** C. HiGHS only, in-process (WebAssembly). D. A commercial solver (Gurobi, CPLEX, Hexaly). E. A JVM planner (Timefold) |
| **Recommendation** | B, conditional on the Phase 0 spike (S1) and benchmark |
| **Technical justification** | CP-SAT is strongest on timetabling and assignment (intervals, no-overlap, cumulative, infeasibility cores). HiGHS is a strong open-source LP/MIP engine for coverage and location models, and a second, independent engine makes differential testing possible (§13). C cannot express scheduling well. D adds licence cost without measured need. E adds a second runtime and toolchain for a solo founder |
| **Security** | Both are permissively licensed (Apache-2.0, MIT). Wheels are pinned with hashes, at least two weeks old, under `pip-audit`. No network at solve time. GPL solvers are excluded by a licence allow-list |
| **Cost** | €0 licence. Python runtime footprint in the build *(to be measured in S1)* |
| **Dependencies** | S1: the wheels install and run on Render's build. A `pip-audit` CI gate. The IR (§4.2) |
| **Risks** | R1 (runtime availability) and R11 (second language). Fallback: WebAssembly HiGHS for LP/MIP-only problems until S1 passes |
| **Scalability** | CP-SAT parallelises with workers; on 1 CPU it runs single-worker (quality measured in the benchmark). Moving to a 2-CPU worker (D3 option C) is the scale step |
| **Acceptance criteria** | §12 Phase 1 criteria met on the benchmark. CP-SAT and HiGHS agree within tolerance on every shared MIP instance |
| **If approved** | S1 and the benchmark harness can start (Phase 0). |
| **If rejected** | Choose A (no differential testing) or C (no CP), with weaker scheduling quality |

### D3 — Where the solver runs

| | |
|---|---|
| **Decision required** | The runner's process placement for Phase 1, and the rule for moving it |
| **Alternatives** | A. In-process WebAssembly HiGHS. **B. A sandboxed child process of the existing leader-owned background worker (as FFmpeg runs today).** C. A Render background worker running the same runner. D. A separate HTTP microservice. E. GitHub Actions (synthetic data only). F. External solving services (rejected for club data) |
| **Recommendation** | B for Phase 1. Move to C when, over seven days, queue wait p95 exceeds 60 s, web p95 latency worsens by more than 10% during solves, or solver CPU exceeds 20% of the instance's daily CPU |
| **Technical justification** | B reuses the lease, job claim, limits and audit with no new service and no code change to move to C. D adds a network surface and a second auth model without benefit |
| **Security** | B and C: the runner receives only the opaque-ID IR, with a scrubbed environment and no credentials; time, memory and input limits apply. C also has no inbound network. D adds a public or private HTTP surface to defend |
| **Cost** | B €0. C $25/month (Standard, 1 CPU / 2 GB) or $85 (Pro, 2 CPU / 4 GB) *(verify)*. D the same as C plus its auth work |
| **Dependencies** | D2 (S1), the leader lease, the queue tables (§7.1) |
| **Risks** | R2: contention on the 1-CPU web instance. Mitigation: one concurrent solve, `nice`, time caps, and the measured trigger |
| **Scalability** | B suffices at MVP. At 1,000 clubs the Monday peak is about 0.8 CPU sustained *(assumption, §14)*, so C is expected at scale |
| **Acceptance criteria** | §12.8: queue wait p95 ≤ 60 s at the simulated 1,000-club peak, and web p95 regression ≤ 10% |
| **If approved** | Phase 1 runs at €0. |
| **If rejected** | Choose C from the start (+$25–85/month), or A (LP/MIP only) |

### D4 — Algorithm Registry mode `PROPOSE`

| | |
|---|---|
| **Decision required** | Whether the registry admits a second mode: output that is a **proposal**, applied only after a named human approval |
| **Alternatives** | A. **Add `PROPOSE` to `ALGORITHM_MODES`, gated by the same fingerprint-and-approval rule.** B. Keep `READ_ANALYZE` only, and register optimization models outside the registry. C. Register them as `READ_ANALYZE`, which would misdescribe them |
| **Recommendation** | A |
| **Technical justification** | Optimization output is acted on, so it belongs in the registry's approval record. B creates a second, ungoverned registry. C makes the registry's statement untrue |
| **Security** | `PROPOSE` never writes. Apply is a separate, role-checked, audited action that re-validates against current state. The loop gate still refuses any mode that changes data autonomously |
| **Cost** | €0. A registry and gate change with tests |
| **Dependencies** | `src/algorithms/loop.ts` (`ALGORITHM_MODES`), the change gate in `scripts/security-discover.js`, the registry tests. **Not** the LAB registry, which is untouched |
| **Risks** | A mode later stretched to cover autonomous action. Mitigation: a test that a `PROPOSE` algorithm has no write path except the approved `apply` |
| **Scalability** | None (governance only) |
| **Acceptance criteria** | Registry tests: a `PROPOSE` entry needs a fingerprinted Owner approval. Without approval, CI fails. Apply without approval returns 403 |
| **If approved** | Problem modules can be registered and approved one by one. |
| **If rejected** | The foundation cannot be governed by the existing registry, and Phase 1 should not start |

### D5 — First use case

| | |
|---|---|
| **Decision required** | Which capability Phase 1 delivers |
| **Alternatives** | A. **A club's weekly training schedule (pitches, staff, workload, recovery).** B. Match rescheduling. C. League scheduling. D. Camera placement |
| **Recommendation** | A |
| **Technical justification** | Single-tenant (no inter-club negotiation), weekly and repeated (retention value), uses data the platform already holds (workload engine, sessions, staff), and exercises every part of the foundation. B needs two-party approval flows first. C is seasonal and organiser-scoped. D needs the geometry service and hardware data |
| **Security** | Club-scoped only, with forced RLS. Youth-team hard rules (hours, school times). No medical data, only availability flags |
| **Cost** | €0 hosting. It needs the minimal facility model (G2) |
| **Dependencies** | D1–D4. `ClubFacility`/`ClubSpace`/`SpaceAvailability` (minimal). The workload engine's bands |
| **Risks** | R5: free-text pitches. Mitigation: club-assisted migration of free text, never automatic |
| **Scalability** | Small models (hundreds of intervals) solved in seconds *(assumption, measured in §12.1)* |
| **Acceptance criteria** | §12 Phase 1, items 1–10 |
| **If approved** | Phase 1 scope is fixed. |
| **If rejected** | Choose B (it needs `FixtureChangeRequest` integration first), or postpone Phase 1 |

### D6 — Restore the algorithm telemetry CHECK constraints

| | |
|---|---|
| **Decision required** | Whether to merge [PR #173](https://github.com/bibokh/familista-backend/pull/173) (migration `20261201300000_restore_algorithm_telemetry_checks` and the drill audit) |
| **Alternatives** | A. **Merge #173:** idempotent, non-destructive, `NOT VALID` then `VALIDATE`, marked for an exact rollback. B. Regenerate the PR #169 replay to include the migration, which would modify an applied migration and break its checksum (rejected). C. Leave the table unguarded |
| **Recommendation** | A |
| **Technical justification** | The only path that restores the guards without touching an applied migration or any row. It is proven on the production shape, the fresh path, breaking rows, replay and rollback, with a negative control |
| **Security** | Restores the database-level guarantee that no name, email or sentence can be written to platform telemetry (privacy by design). It adds no access path |
| **Cost** | €0. A brief table lock while adding constraints to a small table |
| **Dependencies** | Owner review. A backup after the deploy, then the drill, for direct evidence |
| **Risks** | Existing rows breaking a check: handled (`NOT VALID` plus a `WARNING`, counted by the drill). A drill between the merge and the next backup reports the schema head as behind, which is expected |
| **Scalability** | None |
| **Acceptance criteria** | CI green. After deploy and backup, the drill reports `Algorithm telemetry protections: 8 of 8 present` and zero breaking rows. The Owner's read-only query returns 8 |
| **If approved** | Merge, deploy, then evidence from the next drill. |
| **If rejected** | Production telemetry keeps no database-level free-text guard. Optimization telemetry (Phase 1) should then not be written to this table |

## 1. Current repository architecture assessment

**Shape.** One Express + TypeScript application (`src/app.ts`, `src/server.ts`), Prisma 5 over PostgreSQL 16
(370 models in `prisma/schema.prisma`), Redis for rate limiting and caches, S3-compatible storage. Deployed on Render
(`render.yaml`: one `standard` web service in Frankfurt, `standard` PostgreSQL, `starter` Redis). It is a modular
monolith: domains live in `src/<domain>` and `src/platform/<domain>`, and share one database, one authorisation model
and one deployment.

**Process model.** `src/infra/cluster.ts` can fork `WEB_CONCURRENCY` HTTP workers. Background work (auction
settlement, notification dispatch, video transcoding, AI agents) runs in **exactly one process**, chosen by a lease
(`src/infra/background-workers.ts`, `src/infra/leader.ts`). Jobs are claimed from PostgreSQL with a conditional update
(`AIAgentJob`: `PENDING → RUNNING`), not from a separate broker. The video worker already spawns a native process
(FFmpeg) from that owned worker. That precedent matters here: CPU-heavy native work already runs under the platform's
own lease, limits and audit, without a separate service.

**Governance.** Three governance spines exist and must be reused, not copied:

- **Algorithm Registry** (`src/algorithms/registry.ts`). Every algorithm that turns data into a number or verdict
  somebody acts on is declared with a version, inputs and outputs, the source symbols it is made of, its tests, and an
  Owner approval bound to a source fingerprint. A code change moves the fingerprint, and CI fails until a new approval
  is recorded in a reviewed diff. Scenarios (`scenarios.ts`) run the real production function on synthetic inputs.
  Telemetry is bucketed in `AlgorithmTelemetryBucket`. The only permitted mode today is `READ_ANALYZE` (`loop.ts`,
  `ALGORITHM_MODES`).
- **Agent Registry and runtime** (`src/platform/agents/*`, `src/workers/ai-agent.worker.ts`). Manifests carry
  domain, supervisor, tools, data ceilings and autonomy. Jobs pass through claim, authorisation and an approval gate.
  The Operations Room's kill switch stops write tools. `platformAgentRegistry()` (ten agents) is bound to the
  Owner-approved LAB evidence. `runtimeAgentRegistry()` adds the six design agents beside it, without changing the LAB.
- **Tenancy and security.** Forced row-level security with `familista_rls_owner_ok(clubId, creatorId)` on the pilot
  tables (`RLS_PILOT_MODELS`), `security:check` posture gates, zod validation, audited Owner writes
  (`assertPlatformOwner`), per-IP, per-user, per-club and credential rate buckets
  (`src/middleware/rate-limit.middleware.ts`), an edge limiter (observed in production: `ratelimit-policy: 1200;w=60`),
  and an off-site backup with a signed, Owner-approved restore drill.

**Assessment.** The platform's strength is governance: versioned, fingerprinted, approved and tested algorithms;
supervised agents; strict tenancy. Its weakness for optimization is data. Facilities, pitches and equipment are free
text (`TrainingSession.pitch`, `.location`, `.equipment`; `ClubCalendarEntry.location`), so nothing can be allocated
until they are modelled. There is also no mathematical-programming capability at all: no solver dependency, and the
only "optimization" code is heuristic or stubbed (§2).

---

## 2. Existing capabilities and reusable components

| Component | Where | Reuse in the optimization foundation |
|---|---|---|
| Algorithm Registry, fingerprints, approvals, scenarios, telemetry | `src/algorithms/*`, `public/algorithms` (Owner room) | Every optimization model is a registry entry. Its builder and validator symbols are fingerprinted and approved. Owner governance is a tab in the existing Algorithms room, not a new console |
| Kickoff window rule | `src/competition/match-scheduling.ts` (`validateKickoff`, registry `kickoff-window` v1.0) | Generates the allowed-slot domain for match scheduling. The same function is the validator's check |
| League eligibility | `src/competition/league-eligibility.ts` (registry `league-eligibility`) | Filters which teams enter a league model |
| Round-robin generator (circle method) | `generateRoundRobinFixtures` in `src/competition/competition.service.ts` | Kept as the baseline heuristic and fallback. The optimizer must beat it on the same instance to be offered |
| Fixture change workflow with two-party approval | `FixtureChangeRequest`, `FixtureChangeEvent` | The approval path for an optimized reschedule. No second approval system |
| Workload science (ATL/CTL/TSB/ACWR) | `src/workload/workload-science.service.ts`, registry `training-load` | Supplies load budgets and recovery windows as constraints |
| Training and calendar | `TrainingSession`, `ClubCalendarEntry`, `SeasonPlan`, `TrainingOptimizationPlan` (JSON payload) | The read model for training scheduling. `TrainingOptimizationPlan` is the existing place a weekly plan is stored, so the optimizer writes proposals beside it rather than inventing a parallel plan table |
| Staff | `StaffProfile`, `StaffLicence`, `StaffSeason` | Qualification and assignment constraints |
| Devices and inventory | `Device`, `DeviceInventoryEntry`, `GpsDevice`, `DeviceHealth` | Equipment allocation (GPS units, charging state) |
| Vision | `Camera`, `CameraRig`, `CameraCalibration`, `src/vision-platform/source-types.ts` | Camera placement inputs. `FIELD_NODE` is declared `implemented: false, waitingOn: 'FUTURE_HARDWARE'` and must stay so in any optimization UI |
| Edge infrastructure | `EdgeNode`, `RegionNode`, `src/infra/*` (Infrastructure City manifest and health) | Sensor-fusion and compute planning inputs. The runner is registered as an infrastructure component |
| Agent runtime | `runtimeAgentRegistry()`, `AIAgentJob`, approval gate, kill switch | Optimization is exposed to agents as a tool. A scheduling agent is a runtime manifest, never a new manager |
| Data Fabric, Neural Digital Twin | `registerFabricSource`, `publishFabricEventDetached`, `src/platform/neural-twin` | An `optimization` source with registered events. Twin nodes come only from real registrations and real runner health |
| Feature flags and rollout | `FeatureFlag`, the design rollout pattern (platform default plus per-club override, audited) | Availability of each optimization capability per club |
| Background lease and job claim | `src/infra/leader.ts`, the `AIAgentJob` claim pattern | The solve queue: claim, run, record, with no new broker |
| Twin simulation | `src/simulation/twin-simulation.service.ts`, `TwinSimulationSession` | Scenario analysis reuses the simulation session concept for what-if runs |
| Quantum stub | `src/quantum/quantum-interfaces.ts` (no-op, greedy QUBO stub) | **Not** a foundation. It is documentation only. The foundation replaces its "scheduling" slot, and the stub's greedy result must never be presented as an optimization result |

---

## 3. Architectural gaps

| Gap | Consequence | Closed in |
|---|---|---|
| G1 No solver or mathematical-programming capability | Every schedule today is manual, or comes from the fixed-interval circle method | Phase 1 |
| G2 No structured facility, space, availability or equipment model (free-text `pitch`, `location`, `equipment`) | Nothing can be allocated or checked for clashes | Phase 1 (minimal), Phase 2 |
| G3 The Algorithm Registry admits only `READ_ANALYZE` | An optimizer that proposes changes has no approved mode | Phase 0 (D4) |
| G4 No uniform result-status vocabulary (optimal, feasible, heuristic, infeasible, unknown) | Users cannot tell a proved optimum from a guess | Phase 1 |
| G5 No independent validation of computed plans | A model or solver bug could publish an invalid schedule | Phase 1 |
| G6 No explanation contract (binding constraints, objective breakdown, infeasibility core) | Decisions are not explainable, and infeasibility gives no help | Phase 1 (core), Phase 2 (counterfactuals) |
| G7 No per-club compute budget for heavy jobs | One tenant could exhaust shared CPU | Phase 1 |
| G8 `AlgorithmTelemetryBucket` CHECK constraints likely absent in production (migration `20261007100000` recorded without running and not covered by the PR #169 replay) | Optimization telemetry would land in a table whose shape guards are missing | D6: [PR #173](https://github.com/bibokh/familista-backend/pull/173) submitted for review |
| G9 No geometry service for coverage (camera field of view, occlusion, UWB line of sight) | Placement models have no coverage matrix | Phase 3 |
| G10 No pip/Python supply-chain gate (`npm-audit-gate` covers npm only) | A Python solver dependency would be unaudited | Phase 0 |

---

## 4. Proposed target architecture

### 4.1 Principle

One foundation, `src/optimization/`, owns problem definition, solving, validation, explanation and the proposal
lifecycle. Domains (training, competition, facilities, vision, devices, manufacturing) contribute **problem modules**
that build a model from their own data and map results back. No domain contains its own solver, queue, status
vocabulary or approval path.

```
Domain service (e.g. training)           Optimization foundation (src/optimization)                 Runner (sandboxed)
──────────────────────────────           ─────────────────────────────────────────                 ──────────────────
build input snapshot (tenant ctx)  ──►   ProblemModule.build(snapshot) → IR (fam-opt-ir/1)
                                         hash(IR, model version, config version, solver, seed)
                                         enqueue OptimizationRun (RLS, budget check)
                                         leader worker claims run ────────────────────────────────►  IR → CP-SAT / HiGHS
                                                                                                      time, memory, thread limits
                                         ◄──────────────────────────────────────────── status, values, bound, gap, core
                                         Validator.check(snapshot, solution)   ← independent of solver and builder
                                         Explainer.explain(...)                ← binding constraints, objective terms, core
                                         status ∈ {OPTIMAL, FEASIBLE, HEURISTIC, INFEASIBLE, UNKNOWN, INVALID}
                                         OptimizationProposal (diff vs current state)
human approval (role per problem) ──►    apply(): re-validate against current state, idempotent, audited
                                         fabric events, telemetry, twin node
```

### 4.2 The intermediate representation (IR)

TypeScript problem modules emit a solver-neutral, versioned JSON model (`fam-opt-ir/1`) with these parts:

- integer, boolean and interval variables, with opaque IDs only (no names or personal data);
- linear constraints, plus the structured constraints CP-SAT supports (no-overlap, cumulative, all-different,
  implications). **Every constraint belongs to a named constraint group** (`pitch-no-overlap`, `rest-after-match`, …)
  with an i18n key;
- one or more objectives with named terms and weights, and a lexicographic order;
- solver parameters: time limit, seed, workers, gap tolerance.

The runner translates the IR to CP-SAT or HiGHS and returns values, status, bound, gap, statistics and, for
infeasibility, the violated groups.

Why an IR rather than writing models in Python:

1. Domain logic, tenancy and validation stay in one language and one codebase, under the existing tests and security
   gates.
2. The runner stays small, auditable and stateless.
3. The IR is hashable, so every run is reproducible and fingerprinted.
4. Two solvers can run the same IR, which is the differential test in §13.
5. A future solver change does not touch the domains.

### 4.3 Result status: one vocabulary, everywhere

| Status | Meaning | When the UI may say "best" |
|---|---|---|
| `OPTIMAL` | Solver proved optimality for this model (gap ≤ configured tolerance) | Yes: "optimal for the rules as entered" |
| `FEASIBLE` | A valid solution with a proven bound. The gap is shown | No. Shown as "valid, within X% of the best possible" |
| `HEURISTIC` | Produced by a heuristic (circle method, greedy, local search) with no bound, or a bound too weak to quote | No. Shown as "valid, quality not proven" |
| `INFEASIBLE` | Proved: no solution satisfies the hard rules. Comes with the smallest set of rule groups found to conflict | n/a |
| `UNKNOWN` | Time or resource limit reached with no solution, or the runner failed | n/a |
| `INVALID` | The validator rejected the solver's answer, or the model was malformed. Never shown as a plan; raises an operational alert | n/a |

Solver status and validation are separate facts. A solution is **offered** only when the validator passed.

### 4.4 Runner placement: options compared

| Option | What | Cost *(verify)* | Security | Scale | Verdict |
|---|---|---|---|---|---|
| A. In-process WebAssembly HiGHS (`highs` / `highs-ts` npm, MIT) in a `worker_thread` | LP/MIP only | €0 | Same process; no new surface | Single-threaded; shares web memory | Useful for tiny LP/MIP and browser previews. **No CP-SAT**, so it is weak on timetabling |
| **B. Sandboxed child process (Python + OR-Tools + highspy) started by the leader-owned worker** | CP-SAT, LP, MIP | **€0 extra** at MVP | No network credentials passed, environment scrubbed, time, memory and input-size limits; same pattern as FFmpeg | Competes with web traffic on a 1-CPU `standard` instance; one solve at a time | **Recommended for Phase 1** |
| C. Render background worker running the same runner | Same as B | Starter $7, Standard $25 (1 CPU / 2 GB), Pro $85 (2 CPU / 4 GB) per month | Background workers receive no inbound traffic and pull jobs from PostgreSQL | Isolated CPU; scale by plan or instances | **The scale step**, triggered by the measurable thresholds below |
| D. Separate HTTP microservice | Same as B, behind HTTP | Same as C, plus inter-service auth | New network attack surface and a second auth model | Independent scaling | Rejected: its cost and attack surface buy nothing that C does not give |
| E. GitHub Actions runners | Batch | Free for a public repository | **Public logs and runners: tenant data must never go there** | n/a | Synthetic benchmarks and CI only |
| F. External optimization services (commercial cloud, NEOS) | Remote solve | Licence or free | Club data leaves the platform; a public research service such as NEOS offers no confidentiality commitment suitable for club data | n/a | Rejected for tenant data |

Moving from B to C needs no code change: the runner contract is the same, and only the process that claims jobs
moves. Trigger it when any of these is measured over seven days:

- queue wait p95 above 60 s;
- web p95 latency more than 10% worse during solves than outside them;
- solver CPU above 20% of the instance's daily CPU.

**Unverified dependency (Phase 0 spike S1).** Whether Render's native Node runtime can install and run the pinned
`ortools` and `highspy` wheels during the existing build. If it cannot, Option C uses a Docker runtime for the worker
only, and the web service stays as it is. Until S1 passes, Option A stays available for LP/MIP-only problems.

### 4.5 Multi-objective, scenarios and stochastic optimization

- **Lexicographic** (default): hard rules first; then primary objective, fixed within tolerance; then secondary. This
  is easy to explain ("first we minimised clashes, then travel").
- **Weighted sum** with normalised terms, only where the Owner or club configures weights. Weights are versioned
  configuration.
- **Pareto exploration** (ε-constraint) for scenario analysis only. It produces a small set of alternatives for a human
  to choose from, never an automatic pick.
- **Scenarios**: a scenario is an `OptimizationRun` with overrides on a base snapshot (a pitch closed, a player
  unavailable, a kickoff moved). The response is the comparison: objective deltas, changed assignments, newly binding
  rules.
- **Stochastic and robust**: sample-average approximation over availability or weather scenarios, and buffer-based
  robust schedules. Phase 3 and later, and only with privacy-safe inputs (§8.5).

---

## 5. Solver technology comparison

| Technology | Licence | Problem classes | Strengths | Limits for Familista | Role |
|---|---|---|---|---|---|
| **OR-Tools CP-SAT** | Apache-2.0 | Integer/boolean CP, scheduling (intervals, no-overlap, cumulative), assignment, integer linear | State of the art on timetabling and assignment; LNS; infeasibility cores via assumptions; deterministic mode | Python/C++/Java/.NET; no official Node binding; best with several workers (we have 1 CPU) | **Primary**: scheduling, assignment, allocation |
| OR-Tools GLOP / PDLP | Apache-2.0 | LP | GLOP: accurate simplex; PDLP: large first-order LP | LP only | LP sub-problems, capacity planning |
| **HiGHS** (`highspy`; WASM `highs`) | MIT | LP, MIP, QP | Fast open-source LP/MIP; IIS for LP; MIT licence | MIP weaker than CP-SAT on heavily logical models | **Second engine**: coverage and location MIPs; differential testing against CP-SAT |
| SCIP | Apache-2.0 (from 8.0.3) | MIP, MINLP | Non-linear and branch-and-price research | Heavier; slower to integrate | Research only (e.g. non-linear placement) |
| CBC | EPL-2.0 | MIP | Mature | Slower than HiGHS; less active | Not needed |
| GLPK (`glpk.js`) | **GPL-3.0** | LP/MIP | Simple | Copyleft risk for a commercial platform; slow | Rejected |
| Timefold Solver | Apache-2.0 (community) | Metaheuristic planning | Mature employee and timetabling planning | JVM: a second runtime and toolchain for a solo founder | Rejected for now |
| MiniZinc | MPL-2.0 | Modelling language over many solvers | Fast prototyping and benchmarking | Not a production runtime here | Offline prototyping only |
| Gurobi / CPLEX / Xpress / Hexaly | Commercial | All | Fastest on hard MIPs; support | Licence cost; no evidence of need | Reconsider only with a measured gap on real instances |
| `javascript-lp-solver` | Unlicense | Small LP/MIP | Pure JS | Not robust on MIP; no bounds or IIS | Rejected |
| Metaheuristics (simulated annealing, tabu, genetic, LNS) | n/a (own code) | Any | No dependency; anytime | No optimality proof, so results are `HEURISTIC` | Fallback and continuous placement refinement only, labelled as heuristic |
| Quantum or annealing | n/a | QUBO | None demonstrated for these sizes | No hardware, no evidence | The existing stub stays documentation |

Versions are pinned at implementation to releases at least two weeks old *(verify)*. At writing, OR-Tools' latest
release seen was v9.15 (January 2026), so a newer one may exist.

---

## 6. Mathematical model examples (priority use cases)

Notation: binary variables $x$, integer $y$, interval variables $I$. "Hard" rules are constraints; "soft" rules are
objective terms with named weights. Every constraint below is a named group in the IR.

### 6.1 Training scheduling (Phase 1, first use case)

Sets: sessions $s \in S$ (team, duration $d_s$, type, planned load $\ell_s$), spaces $p \in P$ (pitch or half-pitch, with
capacity $c_p$ in pitch units), time grid $t \in T$ (15-minute slots in the week), staff $k \in K$, matches $m$ in the
horizon.

- Optional interval $I_{s,p}$ with presence $x_{s,p}$; exactly one space per session: $\sum_p x_{s,p} = 1$.
- **Space capacity**: `cumulative` over $\{I_{s,p}\}$ with demand $u_s$ (1 = full pitch, 0.5 = half) ≤ $c_p$.
- **Availability**: $I_{s,p} \subseteq$ open windows of $p$; team and staff availability windows.
- **Staff**: `no-overlap` over the sessions each staff member $k$ is assigned to; $z_{s,k} \le$ licence-qualified$(k,s)$.
- **Recovery** (from workload policy): no session with $\ell_s >$ high-intensity threshold in $[\text{kickoff}_m, \text{kickoff}_m + 48h]$, and only "light" types in the 24 h before a match.
- **Load budget**: $\sum_{s \in \text{week}} \ell_s \in [L^{\min}, L^{\max}]$, where the band comes from the team's chronic load, so planned ACWR stays inside the configured band (e.g. 0.8–1.3). The workload engine supplies the numbers; the optimizer does not compute physiology.
- **Minors**: for youth teams, maximum weekly hours and no sessions in school hours. These are hard rules from club or federation configuration.
- **Objective (lexicographic)**: (1) minimise unscheduled requested sessions; (2) minimise deviation from preferred times $\sum_s |start_s - pref_s|$; (3) minimise fragmentation (gaps between a team's sessions) and pitch changeovers.

Solver: CP-SAT. Expected size *(assumption)* for a club with 6 teams, 4 spaces and a week of 15-minute slots: a few
hundred optional intervals, which CP-SAT solves within seconds. §12 measures it.

### 6.2 Match scheduling and rescheduling (Phase 2)

For fixtures $f$ and candidate slots $\sigma \in \Sigma_f$, generated only where `validateKickoff` allows them (the
venue's local time and the competition window):

- $\sum_{\sigma} x_{f,\sigma} = 1$; venue capacity: $\sum_{f \text{ at } v} x_{f,\sigma} \le 1$ for overlapping $\sigma$.
- **Rest**: for each team, kickoffs are at least $R$ hours apart (configurable: 48 h, 72 h).
- **Broadcast and derby rules** as soft or hard groups.
- **Objective**: minimise weighted deviation from requested or current kickoffs plus the number of changed fixtures (minimum disruption).

Output: a set of `FixtureChangeRequest` drafts. It is applied only through the existing two-party approval.

### 6.3 League and tournament scheduling (Phase 3)

Double round robin, $n$ teams (a bye is added when $n$ is odd), rounds $r \in R$, $|R| = 2(n-1)$:

- $x_{i,j,r} = 1$ if $i$ hosts $j$ in round $r$. Each team plays once per round: $\sum_j (x_{i,j,r} + x_{j,i,r}) = 1$. Each ordered pair meets once: $\sum_r x_{i,j,r} = 1$.
- **Mirroring or phased** second half (configurable).
- **Breaks** (two consecutive home or away games): $b_{i,r} \ge h_{i,r} + h_{i,r+1} - 1$ and $b_{i,r} \ge 1 - h_{i,r} - h_{i,r+1}$, where $h_{i,r} = \sum_j x_{i,j,r}$. Minimise $\sum b$.
- **Venue sharing** (two clubs, one stadium): $h_{a,r} + h_{b,r} \le 1$. Plus capacity limits, blackout dates, and top-pair separation.
- **Phase 2 of the model**: assign rounds to dates and slots (§6.2).

Solver: CP-SAT. Oracle for tests: for even $n$, the minimum number of breaks in a single round robin is $n-2$
(de Werra, 1981), so the model's break count must equal $n-2$ on unconstrained instances. Benchmark: the public ITC2021
sports-timetabling instances. The circle method stays as the `HEURISTIC` baseline.

### 6.4 Player and staff assignment (Phase 2)

- **Staff to sessions and teams**: generalised assignment. $\sum_k z_{s,k} \ge$ required$(s)$; qualification $z_{s,k} \le q_{k,s}$; workload per staff member $\le H_k$; minimise travel and changeovers, and maximise continuity.
- **Players to training groups**: balanced partition. Positional quotas per group, size bounds, and load-band homogeneity (players in a group within a load range supplied by the workload engine). Minimise imbalance $\max_g - \min_g$.

### 6.5 Pitch and facility allocation (Phase 2)

Multi-team sharing as a time-indexed or interval model (6.1 generalised across teams). **Fairness**: minimise the
maximum relative shortfall $\max_t (\text{entitled}_t - \text{allocated}_t)/\text{entitled}_t$ before secondary
objectives. Club-level priority rules (first team first, youth protected minimums) are versioned configuration.

### 6.6 Equipment and resource allocation (Phase 2)

GPS units and vests to sessions: bipartite assignment or min-cost flow over units × sessions, with charging windows
(a unit used in session $s$ is unavailable for a charging time $\tau$ afterwards) and health state from `DeviceHealth`.
LP relaxation is integral for pure assignment (total unimodularity), so this is solved exactly and quickly.

### 6.7 Camera placement (Phase 3)

Maximum coverage location (Church & ReVelle, 1974), with multi-view coverage for triangulation:

$$\max \sum_{p} w_p\, y_p \quad \text{s.t.}\quad 2\,y_p \le \sum_{m} a_{p,m}\, x_m,\;\; \sum_m c_m x_m \le B,\;\; x_m, y_p \in \{0,1\}$$

- $p$ are sampled pitch points, weighted toward penalty areas and goal mouths.
- $m$ are candidate mounts.
- $a_{p,m} = 1$ when $p$ is inside the camera's field of view, within range, above a pixels-per-metre threshold, and not
  occluded. The geometry service (G9) computes this matrix.
- The "2" requires two views per point for 3D. Use 1 for 2D coverage.

Solver: HiGHS or CP-SAT. Validation recomputes coverage independently from the chosen mounts.

### 6.8 Sensor and Field Node placement (long-term; hardware not yet built)

UWB/LPS anchors: $k$-coverage with line of sight ($\ge 4$ anchors visible per point for 3D positioning, $\ge 5$ for
single-failure tolerance) as a set-cover MIP over discretised candidates. Geometric dilution of precision (GDOP) is
non-linear, so continuous refinement uses local search (labelled `HEURISTIC`) seeded by the MIP solution.
`FIELD_NODE` stays "waiting on future hardware" until hardware exists. These models run on simulated pitches only.

### 6.9 Sensor-fusion infrastructure planning (Phase 3+)

Capacitated facility location for gateways and edge nodes (`EdgeNode`):
$\min \sum_g f_g o_g + \sum_{s,g} c_{s,g} a_{s,g}$ s.t. $\sum_g a_{s,g} = 1$, $\sum_s \beta_s a_{s,g} \le C_g o_g$
(bandwidth), and latency $a_{s,g} = 0$ when $\text{lat}(s,g) > \Lambda$. Backhaul is a Steiner-tree or min-cost-flow
extension.

### 6.10 Infrastructure and compute optimization (Phase 3+)

- Capacity planning as an LP or stochastic program: choose plan levels to meet p95 queue-wait and latency objectives
  at minimum monthly cost under demand scenarios.
- Job scheduling across workers: bin packing with release times.
- This informs the B→C decision in §4.4 with data rather than opinion.

### 6.11 Manufacturing and supply chain (long-term)

Supplier and order allocation MIP: minimise cost subject to minimum order quantities (binary $o_{s}$ with
$q_s \ge MOQ_s\, o_s$), capacities, lead times and quality ratings. **It produces a non-binding recommendation only.**
Binding orders, supplier contact and payment stay disabled until the Owner authorises them, and the optimizer never
gains a tool that performs them.

---

## 7. Data model and API contracts

### 7.1 New tables (proposed; one migration per phase, idempotent, guarded constraints as in `20261201200000`)

| Table | Key fields | Tenancy |
|---|---|---|
| `OptimizationConfig` | `problemKey`, `version`, `clubId?` (null = platform default), `params` (time limits, weights, tolerances), `createdById`, `supersededAt` | Platform rows Owner-written; club rows forced RLS (`familista_rls_owner_ok`). Rows immutable; a change is a new version (audited) |
| `OptimizationRun` | `id`, `clubId?`, `problemKey`, `modelVersion`, `modelFingerprint`, `configId`, `irHash`, `inputSnapshot` (compressed JSONB, retention-limited), `solver` {name, version}, `params`, `seed`, `state` (QUEUED/RUNNING/DONE/CANCELLED/FAILED), `result` (OPTIMAL/FEASIBLE/HEURISTIC/INFEASIBLE/UNKNOWN/INVALID), `objective`, `bound`, `gap`, `validation` {passed, checks[]}, `explanation` (structured), `timings`, `requestedById`, `agentJobId?`, `scenarioOfId?` | Forced RLS; added to `RLS_PILOT_MODELS` |
| `OptimizationProposal` | `runId`, `clubId`, `kind`, `diff` (proposed vs current, typed per problem), `basisHash` (state the proposal was computed on), `status` (PROPOSED/APPROVED/REJECTED/APPLIED/SUPERSEDED/EXPIRED), `decidedById`, `decidedAt`, `appliedAt`, `approvalRef` (e.g. `FixtureChangeRequest.id`) | Forced RLS |
| `ClubFacility`, `ClubSpace`, `SpaceAvailability` (Phase 1 minimal, Phase 2 full) | facility, spaces (type, surface, size, units, lighting), weekly windows and exceptions | Forced RLS. `TrainingSession.pitch` stays (backward compatible) and gains an optional `spaceId` |

Problem definitions (key, version, builder, validator, explainer, i18n keys, allowed roles) live in code, in a
registry under `src/optimization/problems/`, and each is declared in the Algorithm Registry with mode `PROPOSE`. The
approval is therefore the existing fingerprinted Owner approval, not a database flag.

### 7.2 Runner contract (internal, no network)

`stdin`: `{ "schema": "fam-opt-ir/1", "irHash": "…", "solver": "cp-sat|highs", "params": { "timeLimitSec": 20, "seed": 7, "workers": 1, "relativeGap": 0.01 }, "model": { … } }`

`stdout`: `{ "status": "OPTIMAL|FEASIBLE|INFEASIBLE|UNKNOWN|MODEL_INVALID", "objective": 123, "bound": 120, "gap": 0.024, "values": { "<varId>": 1 }, "core": ["pitch-capacity", "rest-after-match"], "stats": { "wallMs": 1830, "branches": 0, "conflicts": 0 }, "solverVersion": "…" }`

The runner process gets an empty environment except locale and threads, a hard wall-clock kill at the time limit plus
grace, a memory ceiling, and an input-size cap. It never sees database URLs, tokens or names.

### 7.3 HTTP API (zod-validated; same conventions as `club-design` and `system/product-design`)

Club scope (`/api/v1/club-optimization`, `requirePart`-style capability gate, role per problem):

| Method & path | Purpose |
|---|---|
| `GET /problems` | Capabilities enabled for this club, with their status vocabulary and required role |
| `POST /runs` `{ problem, scope: { teamIds?, from, to }, configOverrides?, scenarioOf?, overrides? }` | Create a run (202 with `runId`); budget-checked |
| `GET /runs?problem&state&cursor` · `GET /runs/:id` | Status, result, validation, explanation |
| `POST /runs/:id/cancel` | Cancel a queued or running solve |
| `POST /runs/:id/why-not` `{ fix: { … } }` | Counterfactual: re-solve with the user's choice fixed; returns the objective delta and the rules it breaks |
| `POST /runs/:id/proposal` · `POST /proposals/:id/decision` `{ decision, note }` · `POST /proposals/:id/apply` (Idempotency-Key) | The human-approval lifecycle. `apply` re-validates against current state (`basisHash`) and refuses stale proposals |

Owner scope (`/api/v1/system/optimization`, `assertPlatformOwner`, every write audited):

| Method & path | Purpose |
|---|---|
| `GET /overview` | Queue depth, throughput, result-status mix, validator rejections, solver versions, budget use. Aggregates only; no club data |
| `GET/PUT /problems/:key/config` | Platform defaults (new version per change) |
| `PUT /rollout/:clubId` · `PUT /rollout-defaults/:key` | Availability per club and the platform default (feature flags, as for the design rollout) |
| `PUT /engine` `{ accepting: boolean }` | Stop new runs and applies platform-wide (emergency stop for the engine; agent-initiated runs also stop at the Operations Room kill switch) |

Agents: a tool `proposeOptimization` (read-class plus proposal creation) in the runtime registry. No agent has an
`apply` tool. A future "Scheduling" agent is a runtime manifest beside the existing sixteen, and the LAB-bound
registry does not change.

---

## 8. Security and governance model

1. **Tenant isolation.** All club tables use forced RLS through `familista_rls_owner_ok`, and are added to
   `RLS_PILOT_MODELS` and the posture policy. The restore drill then checks them automatically, because it reads that
   list. Snapshots are built server-side under the tenant context, so the runner cannot read anything. The queue is
   **fair by club** (round-robin over clubs with queued runs), so one club cannot starve others.
2. **Authorisation.** Server-side only. The role is per problem (training: head coach or club admin; facilities: club
   admin; fixtures: competition organiser, plus both clubs through `FixtureChangeRequest`). Platform configuration is
   Owner-only (`assertPlatformOwner`).
3. **Budgets and rate limits.** A per-club daily solve-seconds budget, configurable by the Owner (default
   *(assumption)*: 600 s/day). A per-run time-limit ceiling. The existing HTTP buckets still apply.
4. **Human approval before consequence.** Solving never changes data. Only `apply` writes, and only after the
   problem's approval. `apply` re-validates against current state, is idempotent, is audited
   (`optimization.proposal.applied`), and emits a fabric event.
5. **Data minimisation and special-category data.** The IR carries opaque IDs and the numbers the model needs. Medical
   data (GDPR Art. 9) is **not** an optimizer input. The optimizer consumes only the availability flag a club already
   records ("unavailable from–to"), never diagnoses or risk scores. Using the `medical-risk` algorithm's output in a
   stochastic model would need a DPIA and an explicit lawful basis first.
6. **Automated decisions.** Human approval keeps decisions from being solely automated (GDPR Art. 22). The
   explanation is stored with every proposal.
7. **Minors.** Youth constraints (hours, school times) are hard rules from configuration. Youth players' data follows
   the existing privacy foundation (retention, export gating).
8. **Supply chain.** Python wheels are pinned with hashes (`--require-hashes`) and must be at least two weeks old;
   `pip-audit` becomes a CI gate beside `npm-audit-gate`, with an SBOM. GPL solvers are excluded.
9. **Explainability and audit.** Every run stores model version, fingerprint, config version, IR hash, solver version
   and seed, so the result can be reproduced and its approval traced.
10. **Emergency stop.** The Owner's engine switch stops new runs and applies. The Operations Room kill switch stops
    agent-initiated work as it does today. Neither creates a second agent-management system.
11. **Production verification** follows the existing gates (CI, PostgreSQL suites, browser proofs, restore drill,
    Owner approval).

---

## 9. Integration map

```mermaid
flowchart LR
  subgraph Domains
    TR[Training engine<br/>TrainingSession · ClubCalendarEntry]
    WL[Workload science<br/>ATL/CTL/ACWR]
    CO[Competition<br/>Fixture · kickoff-window · FixtureChangeRequest]
    FA[Club facilities<br/>new: ClubFacility · ClubSpace]
    ST[Staff<br/>StaffProfile · StaffLicence]
    DV[Devices<br/>DeviceInventoryEntry · DeviceHealth]
    VI[Vision<br/>Camera · CameraRig · FIELD_NODE future]
    ED[Edge<br/>EdgeNode · RegionNode]
    MF[Manufacturing<br/>DesignMaterial · suppliers · non-binding]
  end
  subgraph Foundation[src/optimization]
    PM[Problem modules] --> IR[IR fam-opt-ir/1]
    IR --> Q[Run queue · fair by club · budgets]
    Q --> RN[Runner: CP-SAT / HiGHS<br/>sandboxed child process]
    RN --> VA[Independent validator]
    VA --> EX[Explainer]
    EX --> PR[Proposal lifecycle<br/>human approval · apply]
  end
  TR & WL & CO & FA & ST & DV & VI & ED & MF --> PM
  PR -->|fixtures| CO
  PR -->|sessions| TR
  AR[Algorithm Registry<br/>mode PROPOSE · fingerprints · approvals] --- PM
  AG[Agent runtime<br/>tool: proposeOptimization] --> Q
  OR[Operations Room<br/>kill switch] --- AG
  DF[Data Fabric<br/>source: optimization] --- PR
  NT[Neural Digital Twin<br/>nodes from real registrations] --- DF
  IC[Infrastructure City<br/>runner component · real health] --- RN
  AV[Architecture View<br/>reads the generated manifest] --- IC
  ALG[Owner Algorithms room<br/>Optimization tab] --- AR
```

- **Architecture View**: Phase 0 is in place and its UI is not yet built. The runner and foundation are declared in
  the generated infrastructure manifest, so they appear when that view is built. No separate integration is needed.
- **Infrastructure City**: shows the runner as a component with real health: queue depth, last success, solver
  version and validator rejections. Never a simulated indicator.
- **Owner governance**: one **Optimization** tab in the existing Algorithms room, covering the registry entries in
  `PROPOSE` mode, configuration versions, rollout, the engine switch and the overview.

---

### 9.1 Integration by module

Every row reuses an existing surface; none adds a console, registry, queue or agent manager. "Phase" refers to §10.

| Module | What it gives the foundation | What the foundation gives it | Existing touchpoint | Phase |
|---|---|---|---|---|
| **Algorithm Registry** | Versioning, fingerprinted Owner approval, scenarios on synthetic inputs, telemetry | Each problem module is one registry entry in mode `PROPOSE` (D4), with builder and validator symbols fingerprinted | `src/algorithms/registry.ts`, `loop.ts`, `scenarios.ts`, `AlgorithmTelemetryBucket` (after D6) | 0–1 |
| **Architecture View** | n/a (Phase 0 only; UI not built) | The runner and module are declared in the generated infrastructure manifest, so the view shows them when it is built | `scripts/infrastructure-discover.js`, `docs/ARCHITECTURE_VIEW_PROPOSAL.md` | 1 |
| **Infrastructure City** | Its component model and health service | The runner as a component with **real** health: queue depth, last success, solver version, validator rejections, budget use. No simulated indicator | `src/infra/infrastructure-health.service.ts`, `component-coverage.ts`, `public/infrastructure-city` | 1 |
| **Neural Digital Twin** | Nodes and edges from registered sources | A registered `optimization` fabric source (events `optimization.run.completed` with status, `optimization.proposal.decided`, `optimization.proposal.applied`; no payload). Edges to Training and Competition exist only where events flow | `registerFabricSource`, `src/platform/neural-twin` | 1 |
| **AI Agents Operations Room** | Runtime registry, approval gate, kill switch | A tool `proposeOptimization` (it creates runs and proposals, never applies). A future scheduling agent is one runtime manifest beside the existing sixteen. The LAB-bound ten are unchanged | `runtimeAgentRegistry()`, `ai-agent.worker.ts`, Operations Room kill switch | 2 |
| **Owner Control** | Owner auth (`assertPlatformOwner`), audit, rollout flags | One **Optimization** tab in the existing Algorithms room: `PROPOSE` entries and approvals, configuration versions, per-club rollout, engine switch, overview (aggregates only) | `public/algorithms`, `FeatureFlag` | 1 |
| **Club Workspaces** | Club roles, RLS context, rollout gate | Club-scoped runs, proposals and configs (forced RLS), per-club budgets, and contextual panels inside existing club screens (no new page) | Club routes, `RLS_PILOT_MODELS` | 1 |
| **First Team** (`TeamKind` SENIOR, RESERVES) | Matches, sessions, workload bands | Weekly schedule with match-anchored recovery (MD−1 light; no high intensity in MD+1/MD+2) and the team's ACWR band as a constraint | `TrainingSession`, `src/workload/workload-science.service.ts` | 1 |
| **Academy** (`TeamKind` ACADEMY_U7 … ACADEMY_U23, WOMEN_U17/U19) | Age group per team | Youth hard rules per age group: maximum weekly hours, school hours, minimum rest. Shared-pitch fairness across many academy teams (Phase 2) | `TeamKind` enum; privacy foundation (minors) | 1–2 |
| **Match Center** | Fixtures, the kickoff-window rule, two-party change approval, match weather | Reschedule proposals as `FixtureChangeRequest` drafts that minimise disruption; scenarios using weather (Phase 3) | `src/competition/match-center.service.ts`, `match-scheduling.ts`, `match-weather.service.ts` | 2–3 |
| **Familista League** | Eligibility, participants, the circle-method generator | An organiser-scoped league scheduler (breaks, venue sharing, rest, blackout dates). The circle method stays as the `HEURISTIC` baseline the optimizer must beat | `familista-league.*.ts`, `league-eligibility.ts`, `generateRoundRobinFixtures` | 3 |
| **Training** | Sessions, calendar, plans, the training engine's existing heuristic plan | The first use case (D5). Proposals are stored beside `TrainingOptimizationPlan`, and the existing heuristic plan stays as a fallback | `TrainingSession`, `ClubCalendarEntry`, `TrainingOptimizationPlan`, `src/training-engine` | 1 |
| **Vision Intelligence** | Cameras, rigs, calibrations, source registry and health | Camera-placement recommendations (§6.7), computed in simulation and validated by recomputed coverage. It never controls a camera | `src/vision-platform/*`, `Camera`, `CameraRig`, `CameraCalibration` | 3 |
| **Future sensor and camera infrastructure** | `FIELD_NODE` declared `implemented: false, waitingOn: FUTURE_HARDWARE`; `EdgeNode`, `RegionNode` | Anchor-placement and gateway-location models (§6.8–6.9), simulation only, until hardware exists and the Owner authorises it. **Smart Ball is out of scope and unchanged** | `src/vision-platform/source-types.ts`, `src/edge`, `src/hardware*` | Later |
| **Future manufacturing and commercial** | Materials, product settings, non-binding quotations, plan entitlements | Non-binding supplier and quantity recommendations only (§6.11). No tool that orders, pays or contacts a supplier. Optimization capabilities may later be plan-gated through the existing entitlements, with no commercial-readiness claim | `DesignMaterial`, `DesignProductSetting`, manufacturing requests, commercial plans | Later |

**Academy age groups (a data question for the Owner):** the brief names U8–U23. The platform's `TeamKind` holds U7,
U9, U11 … U23 (odd ages) and has no U8. Youth rules would attach to the existing groups. Adding even age groups would be
a separate, reviewed schema change.

## 10. Phased implementation roadmap

| Phase | Class | Scope | Exit evidence | Cost |
|---|---|---|---|---|
| **0 — Prerequisites** (~1–2 weeks *(assumption)*; starts only after D1–D4 are approved) | Immediate | D6 telemetry checks (PR #173, under review); S1 spike (wheels on Render build); IR v1 schema and validator library with no solver; registry mode `PROPOSE` (Owner-approved); `pip-audit` gate; synthetic benchmark harness on CI | Spike report; registry test green; drill shows telemetry constraints | €0 |
| **1 — Foundation + training week** (~3–5 weeks) | MVP | `src/optimization` (queue, runner B, status vocabulary, validator, explainer v1: binding groups, objective terms, infeasibility core); `OptimizationConfig/Run/Proposal` with RLS; minimal `ClubFacility/ClubSpace/SpaceAvailability`; training-week problem (§6.1); club UI as a floating panel in Training (stable layout, skeletons, RTL, every locale); Owner Optimization tab; fabric source; Infrastructure City health | §12 criteria for Phase 1 met | €0 |
| **2 — Club operations** | Phase 2 | Facility allocation across teams (§6.5), equipment (§6.6), staff/player assignment (§6.4), match rescheduling through `FixtureChangeRequest` (§6.2), scenarios and "why not", runtime agent tool | §12 Phase 2 criteria | €0, or $25/month if the B→C trigger fires |
| **3 — Competitions and vision** | Phase 3 | League/tournament scheduler (§6.3) for organisers, beside the circle method; camera placement (§6.7) with the geometry service; multi-objective Pareto view; compute planning (§6.10) | ITC2021 and oracle results; placement validated in simulation | Worker plan as measured |
| **Later** | Long-term | Field Node/UWB placement (§6.8) once hardware exists; sensor-fusion planning (§6.9); stochastic and robust training plans; supply-chain allocation (§6.11, non-binding) | Per-capability proposals | Per proposal |

Scope control: no phase starts before the previous phase's exit evidence is reviewed and the Owner approves the next. Phase 1 additionally needs D5.

---

## 11. Dependencies and risk register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Python wheels cannot be installed or run on Render's native Node build | Medium | Delays Phase 1 | Spike S1 first; fallback: Docker worker (Option C) or WASM HiGHS for LP/MIP-only problems |
| R2 | CPU contention on the 1-CPU web instance degrades the app | Medium | User-facing latency | One concurrent solve, `nice`, time caps, measured B→C trigger |
| R3 | Model or solver bug publishes an invalid plan | Low | High | Independent validator; `INVALID` never shown; differential tests; apply re-validates |
| R4 | Users over-trust "optimal" (optimal for the model, not the world) | Medium | Medium | Wording fixed per status; the explanation names the rules used; human approval |
| R5 | Free-text facility data blocks allocation | High | Medium | Minimal facility model in Phase 1; migration path from free text, assisted by the club and never automatic |
| R6 | Infeasible inputs frustrate users | High | Medium | Core-based explanation naming conflicting rule groups, plus "relax this rule" suggestions computed by an elastic model |
| R7 | Cross-tenant leakage through queue, cache or logs | Low | Critical | Forced RLS, opaque IDs in IR, no names in logs, fair queue keyed by club, negative-control tests |
| R8 | Supply-chain compromise of Python packages | Low | High | Hash pinning, two-week age rule, `pip-audit`, SBOM, no network at solve time |
| R9 | Licence contamination (GPL) | Low | High | Allow-list: Apache-2.0, MIT, EPL-2.0 only; licence check in CI |
| R10 | Special-category data (medical) creeps into models | Medium | High (GDPR) | Availability flags only; DPIA gate before any risk-score input; review checklist |
| R11 | Solo-founder maintenance burden of a second language | Medium | Medium | The runner is a thin translator (target under 500 lines), and all domain logic stays in TypeScript |
| R12 | Scope creep across many use cases | High | High | One use case per phase; exit evidence; Owner gate |
| R13 | Public repository discloses patentable ideas | Medium | High | Confidential annex kept out of the repository; counsel before any filing |
| R14 | Third-party patents on sports scheduling (freedom to operate) | Unknown | Medium | Counsel's FTO search before commercial launch of league scheduling |
| R15 | Telemetry table guards missing in production (G8) | High (likely) | Medium | D6: PR #173; confirm with the Owner's read-only query, or the drill's new audit after merge |
| R16 | Determinism: parallel CP-SAT runs differ between executions | Medium | Low | Deterministic mode (fixed seed, single worker) for proposals; parallel runs record their seed and are validated, not compared assignment-by-assignment |

---

## 12. Measurable acceptance criteria

**Phase 1 (training week):**

1. **Speed**: on a synthetic club with 6 teams, 4 spaces, 12 staff and 30 requested sessions in one week, on 1 vCPU,
   a valid solution in ≤ 10 s (p95), and `OPTIMAL` or gap ≤ 5% within 30 s (p95), over 500 generated instances.
2. **Validation**: the independent validator passes 100% of offered solutions. Seeded invalid solutions (negative
   controls) are rejected 100%.
3. **Infeasibility**: on 200 instances made infeasible by construction, the reported core contains at least one
   injected conflict in 100% of cases. Removing the core's groups restores feasibility in ≥ 95%.
4. **Reproducibility**: the same IR, seed, solver version and single worker give an identical result. 100 of 100 reruns.
5. **Baseline**: on instances where the current manual plan is known, the optimizer's plan has no more clashes and no
   more unmet requests.
6. **Isolation**: PostgreSQL suites with negative controls. Another club's runs, proposals and configs return 404 or
   0 rows; RLS is forced on all new tables; `security:check` is current.
7. **Approval**: `apply` without approval returns 403; a stale proposal (changed `basisHash`) returns 409; every
   apply is audited exactly once (idempotency).
8. **Scale**: a simulated load of 1,000 clubs submitting 2 runs each within a 2-hour peak, with queue wait p95
   ≤ 60 s on the chosen runner placement; web p95 regression ≤ 10% while solving.
9. **Language**: `i18n:check` green; the browser proof walks the panel in en-GB, de-DE and ar (RTL) with no catalogue
   string left in English (the P31 section-4 method), axe WCAG 2.2 AA clean, nothing moving that the reader did not
   move.
10. **Cost**: €0 incremental hosting.

**Phase 2 and 3** add, per model: the oracle results (e.g. $n-2$ breaks for even $n$), ITC2021 instances
solved or within the published best-known gap *(target set after Phase 2 measurement)*, and coverage recomputed
independently for placement.

---

## 13. Testing and mathematical validation strategy

- **Independent validator** (TypeScript, separate from builder and runner): re-checks every hard rule on the
  domain objects, not on the IR. If it uses the same IR as the solver, a modelling error cannot be caught, so it must
  not.
- **Oracles**: tiny instances solved by brute-force enumeration (the optimum must match); closed-form results
  (minimum breaks $n-2$; perfect matching sizes; total unimodularity of assignment, where the LP optimum must be
  integral).
- **Differential testing**: the same IR on CP-SAT and HiGHS. Optimal objectives agree within tolerance, and any
  disagreement fails CI.
- **Metamorphic tests**: adding a non-binding constraint leaves the objective unchanged; scaling all weights leaves the
  argmin unchanged; permuting IDs permutes the solution; tightening a constraint never improves the objective.
- **Infeasibility certificates**: the reported core is infeasible on its own, and removing it restores feasibility.
- **Property-based generation** of instances (seeded) for validator and status coverage, including negative controls.
- **Benchmarks**: synthetic club instances and ITC2021, run on CI runners (synthetic data only, never tenant data).
  Results are stored as evidence like the existing algorithm scenarios.
- **Registry scenarios**: each problem module is an Algorithm Registry entry, with scenarios running the real builder
  on fixed synthetic inputs.
- **PostgreSQL integration** (RLS, budgets, approvals, idempotency), **browser proofs** (panel, languages, axe,
  CSP), and **load tests** for §12.8.
- **Independent human review**: an operations-research reviewer outside the project checks each model formulation
  before its Phase exit. This is the evidence that does not come from the author or the Owner.

---

## 14. Infrastructure and operating cost estimates

| Item | Phase 1 | At target scale (1,000 clubs, 20,000 users) *(assumptions)* |
|---|---|---|
| Solver runtime | €0 (child process in the existing web service) | Render background worker: Standard $25/month (1 CPU, 2 GB) or Pro $85/month (2 CPU, 4 GB) *(verify)* |
| Compute demand | negligible | 1,000 clubs × 2 runs/week × 10 s ≈ 5.6 CPU-hours/week (3% of one CPU on average). A Monday peak of 30% of clubs within 2 h ≈ 0.8 CPU sustained, hence a dedicated worker at scale |
| Storage | negligible | 2,000 runs/week × ~50 KB snapshot ≈ 100 MB/week raw. Compressed (5–10×) and kept 30 days ≈ 50–90 MB |
| Licences | €0 (Apache-2.0, MIT) | €0 unless a measured gap justifies a commercial solver |
| CI | €0 (GitHub-hosted runners, public repository) | €0 |
| People | Founder time, plus an independent OR review per model (budget to be proposed) | Same |

Rates in USD from Render's pricing page *(verify)*; EUR depends on the exchange rate at billing.

---

## 15. Future research and innovation directions (public-safe)

Publicly known directions worth evaluating after Phase 2. None is claimed as novel here:

- **Learning-augmented solving**: warm starts and hints from previous weeks' accepted plans, which reduce solve time
  and plan churn.
- **Robust and stochastic scheduling** under availability and weather uncertainty, using privacy-safe inputs only.
- **Interactive optimization**: "why not" counterfactuals and minimal-relaxation suggestions as a coaching UX.

Specific candidate inventions, the reasoning behind them, and the questions for patent counsel were delivered to the
Owner privately and are not in this repository.

### Sources consulted for changeable facts *(verify at implementation)*

- Render pricing and compute plans: https://render.com/pricing, https://render.com/docs/compute-plans
- HiGHS WebAssembly packages (MIT): https://www.npmjs.com/package/highs, https://github.com/lovasoa/highs-js
- OR-Tools release notes: https://developers.google.com/optimization/support/release_notes

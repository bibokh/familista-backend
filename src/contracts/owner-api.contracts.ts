// The contract between the owner APIs and the screens that read them
// ─────────────────────────────────────────────────────────────────────────────
// WHY THIS FILE EXISTS
//
// Infrastructure City shipped with a defect that every test in the repository
// passed through: the inventory endpoint returned districts, components and
// future plots but NOT `relationships`. The backend was correct on its own
// terms, the frontend was correct on its own terms, both compiled, CI was
// green — and three features rendered empty, because the frontend guards each
// read with `|| []` and an absent field is indistinguishable from an empty one.
//
// It was found by looking at a screenshot. That is not a control.
//
// WHAT A CONTRACT IS HERE
//
// One zod schema per endpoint, and the list of paths the frontend actually
// reads off it. The schema is checked in BOTH directions:
//
//   BACKEND   the real app is booted, the endpoint is called, and the response
//             is parsed by the schema. A renamed, removed or retyped field
//             fails here.
//
//   FRONTEND  every path the consumer reads must be a path the schema
//             promises. A frontend that starts reading `dependencies` from a
//             payload carrying `relationships` fails here — which is the
//             defect above, caught before it renders.
//
// Neither direction alone is sufficient, and that is the whole point: the bug
// lived in the gap between two things that were each individually correct.
//
// WHY ZOD, AND WHY NOT A SHARED TYPE
//
// `public/` is plain ES5 JavaScript served as static files. It cannot import a
// TypeScript interface, so a shared interface would constrain exactly one side
// of a two-sided problem — the side that was already right. A runtime schema
// can be executed against a real response AND read as data by a test that
// inspects the other side, which is what makes it a shared source of truth
// rather than a second opinion.
//
// zod is already this repository's validator, in 68 source files. Nothing new
// is introduced here.
//
// WHAT THIS FILE IS NOT
//
// It is not a second definition of the API. The schemas describe what the
// route already returns; where an interface already exists in `src/`, the
// schema is pinned to it by a compile-time check at the bottom of this file,
// so the two cannot drift apart silently.

import { z } from 'zod';
import {
  AUTHORITIES as TWIN_AUTHORITIES, EDGE_KINDS as TWIN_EDGE_KINDS, MATURITIES as TWIN_MATURITIES, NODE_KINDS as TWIN_NODE_KINDS,
} from '../platform/neural-twin/model';
import { DEPLOY_FACTS, UPDATE_REASONS } from '../platform/system-updates/model';
import { BANDS as ARCH_BANDS, EVIDENCE_STATES as ARCH_EVIDENCE, KEPT_KINDS as ARCH_KINDS } from '../platform/architecture/view';
import { AIAgent } from '@prisma/client';
import { CONFIG_VALUES } from '../cyber-defense/control-plane/registry';
import {
  CandidateEntrySchema, LabMethodCheckSchema, LabRunStateSchema, LabSpecSchema,
} from '../algorithms/candidate-evidence';
import { DossierLimitSchema } from '../algorithms/approval-dossier';
import { BINDING_REASONS, type BindingReason } from '../algorithms/release';

// ── shared leaves ────────────────────────────────────────────────────────────

/** An ISO-8601 instant. Tested as parseable, not as a particular spelling. */
export const Instant = z.string().refine((s) => !Number.isNaN(Date.parse(s)), {
  message: 'not a parseable ISO-8601 instant',
});

/**
 * Every owner response is `{ success, data }`.
 *
 * Asserted rather than assumed: a route that answered a bare object would
 * break every consumer, and no test looked for it before.
 */
export const envelope = <T extends z.ZodTypeAny>(data: T) =>
  z.object({ success: z.literal(true), data });

export const HEALTH_STATES = ['HEALTHY', 'WARNING', 'CRITICAL', 'NOT_CONFIGURED',
  'NOT_INSTRUMENTED', 'UNVERIFIED', 'UNKNOWN'] as const;
export const SEVERITIES = ['CRITICAL', 'WARNING', 'INFO'] as const;
export const INCIDENT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export const COMPONENT_STATUSES = ['ACTIVE', 'NOT_CONFIGURED', 'FUTURE', 'UNKNOWN'] as const;
export const OVERALL_STATES = ['HEALTHY', 'WARNING', 'CRITICAL', 'UNKNOWN'] as const;

// ── Infrastructure City ──────────────────────────────────────────────────────

export const InfraDistrictSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string(),
  zone: z.string(),
  priority: z.number(),
  status: z.string(),
});

export const InfraComponentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  district: z.string().min(1),
  category: z.string(),
  type: z.string(),
  version: z.string().nullable(),
  status: z.enum(COMPONENT_STATUSES),
  runtime: z.string().nullable(),
  provider: z.string().nullable(),
  region: z.string().nullable(),
  repositoryPath: z.string().nullable(),
  sourceEvidence: z.string().min(1),
  dependencies: z.array(z.string()),
  healthKey: z.string().nullable(),
  note: z.string().nullable(),
});

export const InfraRelationshipSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  kind: z.string().min(1),
  evidence: z.string().min(1),
});

export const InfraFutureSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  district: z.string().min(1),
  reason: z.string().min(1),
});

export const InfraTechnologySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string(),
  version: z.string().nullable(),
  usedBy: z.array(z.string()),
  sourceEvidence: z.string().min(1),
});

export const InfraInventorySchema = z.object({
  state: z.literal('READY'),
  generatedAt: Instant,
  loadedAt: Instant,
  platform: z.object({ name: z.string(), version: z.string() }),
  districts: z.array(InfraDistrictSchema).min(1),
  components: z.array(InfraComponentSchema).min(1),
  // The field whose absence started all this. `.min(1)` rather than a bare
  // array: an empty roads list and a missing one look the same on screen, and
  // this repository has relationships.
  relationships: z.array(InfraRelationshipSchema).min(1),
  future: z.array(InfraFutureSchema),
  // Cyber Defense coverage per component id (R5): the weakest row and the rows.
  coverage: z.record(z.string(), z.object({
    state: z.enum(['C', 'P', 'U']),
    rows: z.array(z.object({ id: z.number().int().positive(), coverage: z.enum(['C', 'P', 'U']) })).min(1),
  })),
  counts: z.record(z.string(), z.number()),
  surface: z.record(z.string(), z.number()),
  database: z.object({
    provider: z.string(),
    models: z.number(),
    enums: z.number(),
    migrations: z.number(),
    latestMigration: z.string().nullable(),
  }),
  typescript: z.record(z.string(), z.unknown()).nullable(),
  deployment: z.object({
    provider: z.string(),
    services: z.array(z.object({
      name: z.string(),
      type: z.string(),
      runtime: z.string().nullable(),
      region: z.string().nullable(),
      plan: z.string().nullable(),
      autoDeploy: z.boolean().nullable(),
      healthCheckPath: z.string().nullable(),
    })),
    observable: z.boolean(),
    observabilityNote: z.string().min(1),
  }),
  ci: z.object({ workflows: z.array(z.object({
    file: z.string(), name: z.string(), jobs: z.number(),
    steps: z.array(z.string()), services: z.array(z.string()), runsOn: z.array(z.string()),
  })) }),
  environment: z.object({
    total: z.number(),
    architectural: z.array(z.string()),
    secretShapedCount: z.number(),
  }).strict(),                       // strict: a `values` key must never appear
  evidence: z.object({ filesRead: z.array(z.string()).min(1) }),
  layout: z.object({
    zones: z.array(z.object({
      zone: z.string(),
      districts: z.array(z.object({
        id: z.string(), name: z.string(), priority: z.number(),
        components: z.number(), future: z.number(),
      })),
    })),
  }),
});

export const InfraSignalSchema = z.object({
  key: z.string().min(1),
  state: z.enum(HEALTH_STATES),
  summary: z.string(),
  measurements: z.record(z.string(), z.union([z.number(), z.string(), z.boolean(), z.null()])),
  evidence: z.string().min(1),
  measuredAt: Instant,
});

export const InfraIncidentSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  title: z.string().min(1),
  severity: z.enum(SEVERITIES),
  componentId: z.string().min(1),
  districtId: z.string().min(1),
  status: z.enum(INCIDENT_STATUSES),
  detectedAt: Instant,
  updatedAt: Instant,
  resolvedAt: Instant.nullable(),
  acknowledgedAt: Instant.nullable(),
  occurrences: z.number().int().positive(),
  evidence: z.record(z.string(), z.unknown()),
  summary: z.string(),
  impact: z.string().min(1),
  nextStep: z.string().min(1),
});

export const InfraHealthSchema = z.object({
  overall: z.enum(OVERALL_STATES),
  signals: z.array(InfraSignalSchema).min(1),
  incidents: z.array(InfraIncidentSchema),
  resolved: z.array(InfraIncidentSchema),
  counts: z.object({
    critical: z.number(), warning: z.number(), info: z.number(),
    healthy: z.number(), notInstrumented: z.number(),
  }),
  thresholds: z.record(z.string(), z.number()),
  scope: z.literal('PROCESS'),
  measuredAt: Instant,
});

export const InfraTopologySchema = z.object({
  nodes: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    district: z.string(),
    category: z.string(),
    type: z.string(),
    status: z.enum(COMPONENT_STATUSES),
    version: z.string().nullable(),
    provider: z.string().nullable(),
    region: z.string().nullable(),
    health: z.enum(HEALTH_STATES),
    dependencies: z.array(z.string()),
    dependents: z.array(z.string()),
  })).min(1),
  edges: z.array(InfraRelationshipSchema).min(1),
  districts: z.array(InfraDistrictSchema).min(1),
  future: z.array(InfraFutureSchema),
});

export const InfraRuleSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  severity: z.enum(SEVERITIES),
  componentId: z.string().min(1),
  districtId: z.string().min(1),
  condition: z.string().min(1),
  nextStep: z.string().min(1),
  impact: z.string().min(1),
});

export const InfraIncidentsSchema = z.object({
  open: z.array(InfraIncidentSchema),
  resolved: z.array(InfraIncidentSchema),
  rules: z.array(InfraRuleSchema).min(1),
  thresholds: z.record(z.string(), z.number()),
  scope: z.literal('PROCESS'),
  scopeNote: z.string().min(1),
});

const Instrumentation = z.object({
  state: z.enum(['NOT_INSTRUMENTED', 'NOT_CONFIGURED', 'UNVERIFIED', 'UNKNOWN', 'HEALTHY']),
  note: z.string().min(1),
  evidence: z.string().min(1),
});

export const InfraTechnologyMapSchema = z.object({
  technologies: z.array(InfraTechnologySchema.extend({
    usage: z.object({ districts: z.array(z.string()), components: z.array(z.string()) }),
  })).min(1),
  dependencies: z.array(z.object({
    name: z.string().min(1),
    declared: z.string(),
    resolved: z.string().nullable(),
    classification: z.string(),
    technology: z.string().nullable(),
  })).min(1),
  vulnerabilityScanning: Instrumentation,
  lint: Instrumentation,
  coverage: Instrumentation,
});

export const InfraChangesSchema = z.object({
  changes: z.array(z.record(z.string(), z.unknown())),
  window: z.object({ from: Instant, to: Instant }),
  source: z.literal('Historical Event Store'),
  build: z.object({
    manifestGeneratedAt: Instant,
    platformVersion: z.string(),
    latestMigration: z.string().nullable(),
  }).nullable(),
  deployment: z.object({ state: z.literal('UNVERIFIED'), note: z.string().min(1) }),
});

export const InfraComponentDetailSchema = z.object({
  component: InfraComponentSchema,
  health: InfraSignalSchema.nullable(),
  dependencies: z.array(InfraComponentSchema),
  dependents: z.array(InfraComponentSchema),
  incidents: z.array(InfraIncidentSchema),
  rules: z.array(InfraRuleSchema),
});

/**
 * The SSE frame the dashboard reads.
 *
 * The stream carries a full health frame under the event name `health`, so the
 * frame contract IS the health contract. Saying so here rather than
 * duplicating it is the point: a change to one cannot leave the other behind.
 */
export const InfraStreamFrameSchema = InfraHealthSchema;
export const INFRA_STREAM_EVENT = 'health';

// ── Data Vault ───────────────────────────────────────────────────────────────

export const VaultHistoryHealthSchema = z.object({
  window: z.object({
    earliest: Instant.nullable(),
    latest: Instant.nullable(),
    total: z.number(),
  }),
  writer: z.object({
    state: z.string(),
    written: z.number(), failures: z.number(), dropped: z.number(),
    duplicates: z.number(), retryBacklog: z.number(),
    lastWriteAt: Instant.nullable(), lastError: z.string().nullable(),
    scope: z.string(),
  }),
  delivery: z.object({
    enabled: z.boolean(),
    pending: z.object({ pending: z.number(), examined: z.number() }).passthrough(),
    lastSweep: z.object({
      examined: z.number(), recovered: z.number(), alreadyPresent: z.number(),
      failed: z.number(), skipped: z.number(),
    }),
    lastSweepAt: Instant.nullable(),
    lookbackMs: z.number(), sweepMs: z.number(), totalRecovered: z.number(),
    scope: z.string(),
  }),
  archive: z.object({
    state: z.string(),
    enabled: z.boolean(),
    bucket: z.string().nullable(),
    missing: z.array(z.string()),
    format: z.string(),
    partitioning: z.string(),
    lastBatch: z.unknown().nullable().optional(),
    objectStore: z.object({ port: z.string(), provider: z.string() }),
  }),
  retention: z.object({
    classes: z.array(z.string()).min(1),
    policyConfigured: z.boolean(),
    note: z.string().min(1),
  }),
});

export const VaultStatsSchema = z.object({
  total: z.number(), today: z.number(), month: z.number(), year: z.number(),
  window: z.object({ earliest: Instant.nullable(), latest: Instant.nullable() }),
  sources: z.array(z.object({
    source: z.string().min(1),
    name: z.string().min(1),
    icon: z.string(),
    category: z.string(),
    total: z.number(), today: z.number(),
    earliest: Instant.nullable(), latest: Instant.nullable(),
    registeredEventTypes: z.number(), producedEventTypes: z.number(),
  })).min(1),
  unregisteredSources: z.array(z.unknown()),
  generatedAt: Instant,
});

/**
 * The page core, shared by the query and the replay.
 *
 * Cursor pagination: `nextCursor` null means the window is exhausted, a string
 * means ask again with it. A change to either shape silently breaks paging —
 * the consumer keeps asking with a value the server no longer understands —
 * so both are pinned.
 */
export const VaultHistoryPageSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())),
  nextCursor: z.string().nullable(),
  more: z.boolean(),
});

/**
 * `GET /history` adds the page ceiling; `GET /history/replay` does not.
 *
 * Found by this contract layer on its first run, which is the point of it: the
 * two endpoints look interchangeable, read almost identically, and differ.
 * Modelling them as one shape would have made the contract wrong rather than
 * making the API right.
 */
export const VaultHistoryQuerySchema = VaultHistoryPageSchema.extend({
  maxPageSize: z.number().int().positive(),
});

export const VaultReplaySchema = VaultHistoryPageSchema.extend({
  readOnly: z.literal(true),
  sideEffects: z.literal('NONE'),
});

export const VaultEntityTypesSchema = z.object({
  entityTypes: z.array(z.unknown()),
});

export const FabricSourcesSchema = z.object({
  sources: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    icon: z.string(),
    category: z.string(),
    domain: z.string(),
    description: z.string(),
    enabled: z.boolean(),
    order: z.number(),
    status: z.string(),
    registeredEventTypes: z.number(),
    eventsPerMinute: z.number(),
    lastEventAt: Instant.nullable(),
    showInLiveDataFlow: z.boolean(),
    eventDomains: z.array(z.string()),
  })).min(1),
  health: z.object({
    unknownEventCount: z.number(),
    unknownEventTypes: z.array(z.unknown()),
    schemaFailureCount: z.number(),
    schemaFailureTypes: z.array(z.unknown()),
    quarantinedCount: z.number(),
  }),
});

// ── SYSTEM ───────────────────────────────────────────────────────────────────

/**
 * A SYSTEM metric.
 *
 * `value: null` with a `source` of NOT_INSTRUMENTED is a first-class answer and
 * must never be coerced to zero — the distinction is the whole reason the
 * `source` field exists, so the schema keeps them apart.
 */
export const MetricSchema = z.object({
  value: z.number().nullable(),
  source: z.enum(['LIVE', 'DERIVED', 'NOT_INSTRUMENTED']),
  how: z.string().min(1),
  unavailable: z.string().optional(),
});

export const SystemOverviewSchema = z.object({
  access: z.record(z.string(), MetricSchema),
  activity: z.record(z.string(), MetricSchema),
}).passthrough();

// ── Source Core ──────────────────────────────────────────────────────────────
//
// The provenance layer. Every schema here is pinned to the interface in
// `src/sources/source-registry.service.ts` at the bottom of this file, so a
// field renamed there fails the build rather than emptying a panel.

export const SourceControlSchema = z.object({
  id: z.string().min(1),
  state: z.enum(['APPLIED', 'NOT_INSTRUMENTED', 'NOT_IMPLEMENTED']),
  evidence: z.string().min(1),
});

export const PlatformSourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sourceType: z.enum([
    'INTERNAL_PLATFORM', 'USER_GENERATED', 'SYSTEM_GENERATED', 'EXTERNAL_PROVIDER',
    'TECHNOLOGY', 'DATABASE', 'EVENT', 'FILE_MEDIA', 'AI', 'DEVICE',
    'UNREGISTERED_INTAKE', 'FUTURE',
  ]),
  category: z.string(),
  origin: z.string().min(1),
  provider: z.string().nullable(),
  internalOrExternal: z.enum(['INTERNAL', 'EXTERNAL']),
  status: z.string(),
  health: z.enum(['HEALTHY', 'WARNING', 'CRITICAL', 'DELAYED', 'DISCONNECTED',
    'UNKNOWN', 'NOT_INSTRUMENTED', 'FUTURE']),
  connectionState: z.enum(['LIVE', 'CONNECTED', 'NOT_CONFIGURED', 'NOT_CONNECTED',
    'UNVERIFIED', 'UNKNOWN']),
  // Null is the answer when nothing measured it, and the schema says so rather
  // than letting a zero stand in for a reading that was never taken.
  lastEventAt: z.string().nullable(),
  eventsPerMinute: z.number().nullable(),
  updateMode: z.enum(['EVENT_DRIVEN', 'REQUEST_DRIVEN', 'POLLED', 'BUILD_TIME', 'UNKNOWN']),
  intake: z.enum(['REST_API', 'WEBHOOK', 'SSE', 'INTERNAL_EVENT', 'DATABASE_WRITE',
    'FILE_UPLOAD', 'BACKGROUND_WORKER', 'OUTBOUND_CALL', 'BUILD_TIME',
    'DEPLOY_HOOK', 'NOT_APPLICABLE', 'UNKNOWN']),
  produces: z.array(z.string()),
  producesCount: z.number(),
  consumers: z.array(z.string()),
  dependencies: z.array(z.string()),
  dependents: z.array(z.string()),
  destinationModules: z.array(z.string()),
  dataClassification: z.string().nullable(),
  authMethod: z.string().nullable(),
  environment: z.string().nullable(),
  region: z.string().nullable(),
  version: z.string().nullable(),
  schemaVersion: z.number().nullable(),
  riskState: z.enum(['NONE', 'UNMEASURED', 'DEGRADED', 'FAILED', 'UNCONFIGURED']),
  futureState: z.enum(['ACTIVE', 'NOT_CONNECTED', 'NOT_IMPLEMENTED']),
  controls: z.array(SourceControlSchema),
  evidence: z.string().min(1),
  repositoryPath: z.string().nullable(),
  crossLinks: z.array(z.object({ module: z.string(), target: z.string() })),
  note: z.string().nullable(),
});

export const SourceCountsSchema = z.object({
  total: z.number(), internal: z.number(), external: z.number(),
  live: z.number(), warning: z.number(), critical: z.number(),
  notInstrumented: z.number(), notConnected: z.number(), future: z.number(),
  unregisteredIntake: z.number(),
});

export const SourceRegistrySchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().optional(),
  remedy: z.string().optional(),
  sources: z.array(PlatformSourceSchema),
  counts: SourceCountsSchema,
  generatedAt: z.string().nullable(),
  measuredAt: Instant,
});

export const SourceHealthSchema = z.object({
  counts: SourceCountsSchema,
  overall: z.enum(['CRITICAL', 'WARNING', 'HEALTHY', 'UNKNOWN']),
  measuredNote: z.string().min(1),
  measuredAt: Instant,
  generatedAt: z.string().nullable(),
});

export const SourceFlowSchema = z.object({
  origins: z.record(z.string(), z.array(PlatformSourceSchema)),
  intake: z.record(z.string(), z.number()),
  validation: z.array(SourceControlSchema),
  consumers: z.array(z.string()),
  counts: SourceCountsSchema,
  measuredAt: Instant,
});

export const SourceDetailSchema = z.object({ source: PlatformSourceSchema });

export const SourceConsumersSchema = z.object({
  consumers: z.array(z.string()),
  destinationModules: z.array(z.string()),
  impact: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    relation: z.enum(['DIRECTLY_AFFECTED', 'DEPENDENT', 'POTENTIALLY_AFFECTED']),
    evidence: z.string().min(1),
  })),
  impactNote: z.string().min(1),
});

export const SourceLineageSchema = z.object({
  source: z.object({
    id: z.string().min(1), name: z.string().min(1), sourceType: z.string().min(1),
  }),
  stages: z.array(z.object({
    stage: z.enum(['ORIGIN', 'INTAKE', 'VALIDATION', 'PROCESSING', 'DESTINATION', 'HISTORY']),
    label: z.string().min(1),
    detail: z.string().min(1),
    state: z.enum(['VERIFIED', 'NOT_INSTRUMENTED', 'NOT_APPLICABLE']),
    evidence: z.string().min(1),
  })),
});

// ── Cybersecurity Command Center ─────────────────────────────────────────────
//
// Every object below is STRICT. This is the one owner surface whose whole job
// is security evidence, so a field the contract does not name must not travel:
// a key, a token, an address or an id added to a view by mistake fails CI here
// before it reaches a screen.

export const PROTECTION_STATES = ['PROTECTED', 'PARTIAL', 'OBSERVING', 'AT_RISK', 'UNKNOWN'] as const;
export const LIVE_STATES = ['LIVE', 'WARNING', 'NOT_INSTRUMENTED', 'NOT_APPLICABLE', 'UNAVAILABLE'] as const;
const Protection = z.enum(PROTECTION_STATES);
const Live = z.enum(LIVE_STATES);
const ControlStatus = z.enum(['PRESENT', 'PARTIAL', 'ABSENT', 'MISSING']);
const Count = z.number().int().nonnegative();
const MaybeCount = Count.nullable();

export const SecFigureSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
  kind: z.enum(['count', 'flag', 'instant', 'hours', 'text']),
  source: z.enum(['build', 'runtime', 'process']),
  why: z.string().nullable(),
}).strict();

export const SecConfigItemSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.enum(CONFIG_VALUES),
}).strict();

export const SecWarningSchema = z.object({ key: z.string().min(1), text: z.string().min(1) }).strict();

export const SecControlSchema = z.object({
  id: z.string().min(1),
  status: ControlStatus,
  required: z.boolean(),
  knownGap: z.string().nullable(),
  evidence: z.string().nullable(),
  note: z.string().nullable(),
}).strict();

export const SecRowSchema = z.object({
  id: Count,
  name: z.string(),
  coverage: z.enum(['C', 'P', 'U']),
  boundaryType: z.string(),
  flow: z.string(),
  owner: z.string(),
  dataClass: z.string(),
  controls: z.array(z.string()),
  reason: z.string().nullable(),
  plannedIn: z.string().nullable(),
}).strict();

export const SecSignalTypeSchema = z.object({
  type: z.string().min(1),
  category: z.string(),
  describes: z.string(),
  produced: z.boolean(),
  count24h: MaybeCount,
  count7d: MaybeCount,
}).strict();

const SecKindCountSchema = z.object({
  kind: z.string().min(1),
  label: z.string().min(1),
  count24h: MaybeCount,
  count7d: MaybeCount,
  critical24h: MaybeCount,
}).strict();

export const SecDomainEventsSchema = z.object({
  state: Live,
  kinds: z.array(SecKindCountSchema),
  signals: z.array(SecSignalTypeSchema),
  total24h: MaybeCount,
  total7d: MaybeCount,
  why: z.string().nullable(),
}).strict();

export const SecDomainSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  protects: z.string().min(1),
  state: Protection,
  protection: Protection,
  live: Live,
  liveWhy: z.string().nullable(),
  rows: z.array(Count),
  controls: z.object({ total: Count, present: Count, partial: Count, absent: Count }).strict(),
  figures: z.array(SecFigureSchema),
  config: z.array(SecConfigItemSchema),
  warnings: z.array(SecWarningSchema),
  events: SecDomainEventsSchema,
  areas: z.array(z.string()),
}).strict();

const RecentState = z.enum(['READ', 'UNAVAILABLE', 'NOT_INSTRUMENTED']);

export const SecDomainDetailSchema = SecDomainSummarySchema.extend({
  controlList: z.array(SecControlSchema),
  rowList: z.array(SecRowSchema),
  recentEvents: z.object({
    state: RecentState,
    items: z.array(z.object({ kind: z.string(), label: z.string(), severity: z.string(), at: Instant }).strict()),
    why: z.string().nullable(),
  }).strict(),
  recentSignals: z.object({
    state: RecentState,
    items: z.array(z.object({ type: z.string(), at: Instant }).strict()),
    why: z.string().nullable(),
  }).strict(),
}).strict();

export const SecAreaSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  group: z.enum(['PLATFORM', 'DATA', 'INTERFACES', 'AI', 'VISION_DEVICES', 'FOOTBALL', 'OPERATIONS']),
  state: Protection,
  rows: z.array(Count),
  gaps: z.array(SecRowSchema),
  domains: z.array(z.string()),
  routers: z.array(z.string()),
  api: z.object({
    routers: Count, handlers: Count, publicHandlers: Count, routerWideAuth: Count,
    authz: z.record(z.string(), Count),
    tenancy: z.object({ guarded: Count, exempt: Count, unguarded: Count }).strict(),
  }).strict().nullable(),
  note: z.string().nullable(),
}).strict();

export const SecStageSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  describes: z.string().min(1),
  state: z.enum([...PROTECTION_STATES, 'NOT_INSTRUMENTED', 'INFO']),
  controls: z.array(z.object({ id: z.string(), status: ControlStatus }).strict()),
  figures: z.array(SecFigureSchema),
  outsideView: z.string().nullable(),
}).strict();

export const SecRlsSchema = z.object({
  state: Protection,
  mode: z.enum(['off', 'observe', 'on']),
  enforced: z.boolean().nullable(),
  stage: z.object({ index: Count, id: z.string(), title: z.string(), describes: z.string() }).strict(),
  stages: z.array(z.object({
    id: z.string(), title: z.string(), describes: z.string(), reached: z.boolean(), current: z.boolean(),
  }).strict()),
  tables: z.array(z.string()),
  unprotected: z.array(z.string()).nullable(),
  systemPaths: z.array(z.object({ reason: z.string(), review: z.string() }).strict()),
  observations: z.array(z.object({ model: z.string(), operation: z.string(), firstSeenAt: Instant }).strict()),
  windowStart: Instant,
  warnings: z.array(SecWarningSchema),
}).strict();

export const SecEventsOverviewSchema = z.object({
  state: Live,
  why: z.string().nullable(),
  total24h: MaybeCount,
  total7d: MaybeCount,
  critical24h: MaybeCount,
  warning24h: MaybeCount,
  kinds: z.array(SecKindCountSchema),
  signals: z.array(SecSignalTypeSchema),
  alerts: z.object({ dispatcherRunning: z.boolean(), recipientConfigured: z.boolean() }).strict(),
}).strict();

export const SecPostureSchema = z.object({
  verdict: Protection,
  boundaries: z.object({ total: Count, C: Count, P: Count, U: Count }).strict(),
  controls: z.object({ total: Count, present: Count, partial: Count, absent: Count }).strict(),
  required: z.object({ total: Count, present: Count }).strict(),
  knownGaps: z.array(z.object({ id: z.string(), status: ControlStatus, text: z.string() }).strict()),
  domains: z.object({ PROTECTED: Count, PARTIAL: Count, OBSERVING: Count, AT_RISK: Count, UNKNOWN: Count }).strict(),
  generatedAt: Instant,
  generator: z.string(),
}).strict();

export const CommandCenterSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  generatedAt: Instant.nullable(),
  measuredAt: Instant,
  instance: z.object({ startedAt: Instant, uptimeHours: Count }).strict(),
  posture: SecPostureSchema.nullable(),
  groups: z.array(z.object({
    id: z.enum(['PLATFORM', 'DATA', 'INTERFACES', 'AI', 'VISION_DEVICES', 'FOOTBALL', 'OPERATIONS']),
    title: z.string().min(1),
  }).strict()),
  domains: z.array(SecDomainSummarySchema),
  areas: z.array(SecAreaSchema),
  lifecycle: z.array(SecStageSchema),
  boundaries: z.array(SecRowSchema),
  rls: SecRlsSchema.nullable(),
  events: SecEventsOverviewSchema,
  unassignedRouters: z.array(z.string()),
}).strict();

// ── Algorithms ───────────────────────────────────────────────────────────────

const LoopStageEnum = z.enum(['OBSERVE', 'LEARN', 'PROPOSE', 'SIMULATE', 'TEST', 'HUMAN_APPROVAL', 'DEPLOY', 'MEASURE']);
const GateEnum = z.enum(['APPROVED', 'NO_APPROVAL', 'VERSION_NOT_APPROVED', 'CHANGED_SINCE_APPROVAL',
  'FINGERPRINT_UNAVAILABLE', 'EVALUATION_FAILED', 'MODE_NOT_ALLOWED']);
const EvalState = z.enum(['PASS', 'FAIL', 'NOT_SIMULATED']);
const Fingerprint = z.string().regex(/^[0-9a-f]{64}$/);

export const AlgSummarySchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  domain: z.string().min(1),
  version: z.string().min(1),
  mode: z.string().min(1),
  stage: LoopStageEnum,
  gate: GateEnum,
  evaluation: z.object({ state: EvalState, passed: Count, total: Count }).strict(),
  approval: z.object({ kind: z.enum(['BASELINE', 'CHANGE']), version: z.string().min(1) }).strict().nullable(),
}).strict();

export const AlgorithmsOverviewSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  measuredAt: Instant,
  mode: z.literal('READ_ANALYZE'),
  loop: z.array(z.object({
    id: LoopStageEnum,
    title: z.string().min(1),
    describes: z.string().min(1),
    who: z.enum(['PLATFORM', 'HUMAN']),
    next: z.array(LoopStageEnum),
    algorithms: Count,
  }).strict()),
  domains: z.array(z.object({
    id: z.string().min(1), title: z.string().min(1), describes: z.string().min(1), algorithms: Count,
  }).strict()),
  algorithms: z.array(AlgSummarySchema),
  guarantees: z.array(z.object({
    id: z.string().min(1), basis: z.enum(['RUNTIME', 'BUILD']), text: z.string().min(1), holds: z.boolean(),
  }).strict()),
  totals: z.object({
    registered: Count, approved: Count, awaitingApproval: Count, failing: Count,
    simulated: Count, checks: Count, checksPassed: Count,
  }).strict().nullable(),
  monitoring: z.object({
    evaluationRuns: Count, failingRuns: Count, lastRunAt: Instant.nullable(),
    lastDurationMs: z.number().nonnegative().nullable(), refreshSeconds: Count,
  }).strict().nullable(),
}).strict();

const Port = z.object({ name: z.string().min(1), unit: z.string() }).strict();

export const AlgDetailSchema = AlgSummarySchema.extend({
  summary: z.string().min(1),
  usedBy: z.array(z.string().min(1)),
  inputs: z.array(Port),
  outputs: z.array(Port),
  dependsOn: z.array(z.string().min(1)),
  source: z.object({
    file: z.string().min(1), symbols: z.array(z.string().min(1)),
    error: z.string().nullable(), missing: z.array(z.string()),
  }).strict(),
  fingerprint: z.object({ current: Fingerprint.nullable(), approved: Fingerprint.nullable(), matches: z.boolean() }).strict(),
  approval: z.object({
    kind: z.enum(['BASELINE', 'CHANGE']), version: z.string().min(1), approvedBy: z.literal('PLATFORM_OWNER'),
    reference: z.string().min(1), approvedAt: z.string().min(1),
  }).strict().nullable(),
  versions: z.array(z.object({ version: z.string().min(1), date: z.string().min(1), note: z.string().min(1) }).strict()),
  tests: z.array(z.string().min(1)),
  notSimulatedBecause: z.string().nullable(),
  scenarios: z.array(z.object({
    id: z.string().min(1), title: z.string().min(1), pass: z.boolean(),
    checks: z.array(z.object({ label: z.string().min(1), pass: z.boolean(), observed: z.string(), expected: z.string() }).strict()),
  }).strict()),
}).strict();

// ── Algorithms — production monitoring (Step 2) ──────────────────────────────

const MonStateEnum = z.enum(['HEALTHY', 'WARNING', 'FAILING', 'NOT_INSTRUMENTED', 'NOT_ENOUGH_DATA']);
const FindingEnum = z.enum(['FINGERPRINT_MISMATCH', 'FINGERPRINT_UNVERIFIED', 'EVALUATION_FAILED', 'CONTRACT_VIOLATIONS',
  'REPEATED_FAILURES', 'FAILURES', 'STALE', 'NO_EXECUTIONS', 'DISTRIBUTION_SHIFT', 'LATENCY_REGRESSION']);
const RuntimeVerdictEnum = z.enum(['MATCH', 'MISMATCH', 'UNVERIFIED']);
const RuntimeBasisEnum = z.enum(['SOURCE', 'COMPILED']);
const NonNeg = z.number().nonnegative();
const RunFingerprint = z.union([Fingerprint, z.literal('unavailable')]);

export const AlgMonitoringSummarySchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  domain: z.string().min(1),
  version: z.string().min(1),
  state: MonStateEnum,
  instrumented: z.boolean(),
  workflows: Count,
  executions24h: Count,
  failures24h: Count,
  executions7d: Count,
  failures7d: Count,
  lastExecutionAt: Instant.nullable(),
  p95AtMostUs: NonNeg.nullable(),
  runtimeCode: RuntimeVerdictEnum,
  evaluation: EvalState,
  findings: z.array(FindingEnum),
}).strict();

export const AlgorithmsMonitoringSchema = z.object({
  state: z.enum(['READY', 'STORE_UNAVAILABLE']),
  reason: z.string().nullable(),
  measuredAt: Instant,
  thresholds: z.object({
    recentDays: Count, baselineDays: Count, retentionDays: Count, failureWindowHours: Count,
    staleAfterDays: Count, minHealthySample: Count, minDriftRecent: Count, minDriftBaseline: Count,
    driftPsiWarn: NonNeg, repeatedFailures: Count, repeatedFailureRate: NonNeg,
    latencyRegressionRatio: NonNeg, flushIntervalSeconds: Count,
  }).strict(),
  coverage: z.object({ registered: Count, instrumented: Count, notInstrumented: Count, workflows: Count }).strict(),
  states: z.object({ HEALTHY: Count, WARNING: Count, FAILING: Count, NOT_INSTRUMENTED: Count, NOT_ENOUGH_DATA: Count }).strict(),
  totals: z.object({
    executions24h: Count, failures24h: Count, executions7d: Count, failures7d: Count,
    outOfContract7d: Count, lastExecutionAt: Instant.nullable(),
  }).strict(),
  runtime: z.object({
    basis: RuntimeBasisEnum, computedAt: Instant, durationMs: NonNeg,
    verified: Count, mismatched: Count, unverified: Count,
  }).strict(),
  store: z.object({
    state: z.enum(['OK', 'FAILING', 'NOT_STARTED', 'IDLE']),
    lastFlushAt: Instant.nullable(),
    lastFlushFailure: z.string().nullable(),
    rowsWritten: Count, pendingEntries: Count, droppedRuns: Count, flushIntervalSeconds: Count,
  }).strict(),
  writePath: z.object({
    thisServer: z.enum(['VERIFIED', 'FAILING', 'UNVERIFIED', 'NOT_RUNNING']),
    serverStartedAt: Instant,
    verifiedAt: Instant.nullable(),
    stored: z.enum(['ROWS_PRESENT', 'NO_ROWS', 'UNKNOWN']),
    storedNewestRunAt: Instant.nullable(),
  }).strict(),
  loop: z.object({
    measured: Count, notInstrumented: Count, healthy: Count, warning: Count, failing: Count,
    notEnoughData: Count, withFindings: Count,
  }).strict(),
  algorithms: z.array(AlgMonitoringSummarySchema),
}).strict();

const LatencyViewSchema = z.object({
  samples: Count, meanUs: NonNeg.nullable(), p50AtMostUs: NonNeg.nullable(), p95AtMostUs: NonNeg.nullable(),
  maxUs: NonNeg.nullable(), bins: z.array(Count),
}).strict();
const RunCounts = z.object({ executions: Count, failures: Count }).strict();
const OutCounts = z.object({ executions: Count, failures: Count, outputs: Count, outOfContract: Count }).strict();
const SourceKindEnum = z.enum(['REQUEST', 'WORKER']);

export const AlgMonitoringDetailSchema = AlgMonitoringSummarySchema.extend({
  storeState: z.enum(['READY', 'STORE_UNAVAILABLE']),
  coverage: z.object({
    reason: z.string().nullable(),
    evidence: z.array(z.string().min(1)),
    paths: z.array(z.object({ source: z.string().min(1), kind: SourceKindEnum, entry: z.string().min(1), file: z.string().min(1) }).strict()),
  }).strict(),
  fingerprint: z.object({
    basis: RuntimeBasisEnum, file: z.string().min(1), approved: Fingerprint.nullable(), runtime: Fingerprint.nullable(),
    source: Fingerprint.nullable(), verdict: RuntimeVerdictEnum, reason: z.string().min(1), computedAt: Instant,
  }).strict(),
  counts: z.object({ last24h: RunCounts, recent: OutCounts, baseline: OutCounts, retained: RunCounts }).strict(),
  firstSeenAt: Instant.nullable(),
  lastFailureAt: Instant.nullable(),
  lastFailureKind: z.string().nullable(),
  latency: z.object({ edgesUs: z.array(Count), recent: LatencyViewSchema.nullable(), baseline: LatencyViewSchema.nullable() }).strict(),
  distribution: z.object({
    name: z.string().min(1), kind: z.enum(['NUMERIC', 'CATEGORICAL']), labels: z.array(z.string().min(1)),
    recent: z.array(Count), baseline: z.array(Count), psi: NonNeg.nullable(),
  }).strict().nullable(),
  quality: z.object({ describes: z.string().min(1), ok: Count, partial: Count, empty: Count, notAssessed: Count }).strict().nullable(),
  freshness: z.object({ describes: z.string().min(1), fresh: Count, stale: Count, notAssessed: Count }).strict().nullable(),
  bySource: z.array(z.object({
    source: z.string().min(1), kind: SourceKindEnum, entry: z.string().min(1),
    executions7d: Count, failures7d: Count, lastAt: Instant.nullable(),
  }).strict()),
  fingerprintsSeen: z.array(z.object({
    fingerprint: RunFingerprint, version: z.string().min(1), executions: Count, lastAt: Instant.nullable(),
    current: z.boolean(), approved: z.boolean(),
  }).strict()),
  daily: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), executions: Count, failures: Count }).strict()),
  checks: z.array(z.object({
    id: z.enum(['runtime-code', 'evaluation', 'output-contract', 'failures', 'activity', 'distribution', 'latency']),
    label: z.string().min(1),
    state: z.enum(['PASS', 'WARN', 'FAIL', 'NOT_ENOUGH_DATA', 'NOT_APPLICABLE']),
    observed: z.string().min(1),
    required: z.string().min(1),
  }).strict()),
  findingList: z.array(z.object({ id: FindingEnum, severity: z.enum(['FAILING', 'WARNING', 'INFO']) }).strict()),
}).strict();

// ── Algorithms — learning (Step 3) ───────────────────────────────────────────
//
// Two lanes that never merge: SYNTHETIC method checks, and a REAL_WORLD lane
// that is DISABLED. `evidence` is a literal on every synthetic object, so a
// response that dropped or changed it fails here.

const LearnStatusEnum = z.enum(['SYNTHETIC_ONLY', 'DERIVED', 'NO_GROUND_TRUTH', 'EXCLUDED_HEALTH']);
const LearnVerdictEnum = z.enum(['MISCALIBRATION_DETECTED', 'NONE_DETECTED', 'NOT_ENOUGH_DATA', 'INCONCLUSIVE', 'UNAVAILABLE']);
const LearnSignalEnum = z.enum(['CITL', 'SLOPE']);
const MethodCheckEnum = z.enum(['PASSED', 'FAILED', 'UNVERIFIED', 'UNAVAILABLE']);
const TruthKindEnum = z.enum(['MODEL', 'LOGIT_SHIFT', 'LOGIT_SCALE']);
const FitFailureEnum = z.enum(['NO_VARIATION_IN_OUTCOMES', 'NO_VARIATION_IN_PREDICTIONS', 'SINGULAR', 'NON_FINITE', 'SEPARATION', 'NO_CONVERGENCE']);
const ScenarioReasonEnum = z.enum([
  'NO_SAMPLE', 'NON_FINITE_PREDICTION', 'EXPECTED_GOALS_BELOW_FLOOR', 'EXPECTED_NON_GOALS_BELOW_FLOOR', 'CITL_UNAVAILABLE',
  'SLOPE_UNAVAILABLE:NO_VARIATION_IN_OUTCOMES', 'SLOPE_UNAVAILABLE:NO_VARIATION_IN_PREDICTIONS', 'SLOPE_UNAVAILABLE:SINGULAR',
  'SLOPE_UNAVAILABLE:NON_FINITE', 'SLOPE_UNAVAILABLE:SEPARATION', 'SLOPE_UNAVAILABLE:NO_CONVERGENCE',
  'TIME_BUDGET_EXCEEDED', 'LIMIT_EXCEEDED', 'ERROR',
]);
const ScenarioIdEnum = z.enum(['consistent', 'shifted', 'overconfident', 'below-floor']);
const IntervalSchema = z.object({ value: z.number(), low: z.number(), high: z.number(), level: NonNeg }).strict();

export const LearnMetricsSchema = z.object({
  shots: Count, goals: Count, expectedGoals: NonNeg, clipped: Count, invalid: Count,
  brier: IntervalSchema.nullable(), brierReference: NonNeg.nullable(), logLoss: IntervalSchema.nullable(),
  observedOverExpected: IntervalSchema.nullable(),
  citl: z.object({ z: z.number(), detected: z.boolean() }).strict().nullable(),
  slope: IntervalSchema.nullable(), intercept: IntervalSchema.nullable(), slopeDetected: z.boolean().nullable(),
  fit: z.object({ ok: z.boolean(), reason: FitFailureEnum.nullable(), iterations: Count }).strict(),
  ece: NonNeg.nullable(), minimumDetectableError: NonNeg.nullable(),
  bins: z.array(z.object({
    from: NonNeg, to: NonNeg, shots: Count, meanPredicted: NonNeg.nullable(), observedRate: NonNeg.nullable(),
    low: NonNeg.nullable(), high: NonNeg.nullable(), readable: z.boolean(),
  }).strict()),
}).strict();

const RunMeasuredSchema = z.object({
  computedAt: Instant, wallMs: NonNeg, busyMs: NonNeg, maxSliceMs: NonNeg, slices: Count, yields: Count,
  shots: Count, allocatedBytes: Count, peakHeapDeltaBytes: NonNeg, peakArrayBuffersDeltaBytes: NonNeg,
}).strict();

export const SyntheticScenarioResultSchema = z.object({
  evidence: z.literal('SYNTHETIC'),
  id: ScenarioIdEnum, title: z.string().min(1), purpose: z.string().min(1), circular: z.boolean(),
  truth: z.object({ kind: TruthKindEnum, parameter: z.number().nullable() }).strict(),
  seed: Count, verdict: LearnVerdictEnum, signals: z.array(LearnSignalEnum), reasons: z.array(ScenarioReasonEnum),
  expected: z.object({ verdict: LearnVerdictEnum, signal: LearnSignalEnum.nullable() }).strict(),
  methodCheck: MethodCheckEnum,
  metrics: LearnMetricsSchema.nullable(),
  fitAttempted: z.boolean(),
  measured: z.object({ wallMs: NonNeg, busyMs: NonNeg, maxSliceMs: NonNeg, slices: Count, allocatedBytes: Count }).strict(),
}).strict();

export const SyntheticEvaluationSchema = z.object({
  evidence: z.literal('SYNTHETIC'),
  key: z.enum(['xg', 'xgot']),
  code: z.object({ verdict: RuntimeVerdictEnum, fingerprint: Fingerprint.nullable() }).strict(),
  state: z.enum(['COMPLETE', 'ABORTED']),
  abortReason: z.enum(['TIME_BUDGET_EXCEEDED', 'LIMIT_EXCEEDED', 'ERROR']).nullable(),
  methodChecks: z.object({ passed: Count, total: Count }).strict(),
  scenarios: z.array(SyntheticScenarioResultSchema),
  measured: RunMeasuredSchema,
}).strict();

const Share = z.object({ value: z.string().min(1), share: NonNeg }).strict();

export const AlgLearningSummarySchema = z.object({
  key: z.string().min(1), name: z.string().min(1), domain: z.string().min(1), version: z.string().min(1),
  status: LearnStatusEnum, reason: z.string().min(1), derivedFrom: z.string().min(1).nullable(),
  synthetic: z.object({
    evidence: z.literal('SYNTHETIC'),
    state: z.enum(['COMPLETE', 'ABORTED']),
    codeVerdict: RuntimeVerdictEnum,
    methodChecks: z.object({ passed: Count, total: Count }).strict(),
    scenarios: z.array(z.object({ id: z.string().min(1), verdict: LearnVerdictEnum, methodCheck: MethodCheckEnum }).strict()),
    measured: RunMeasuredSchema,
    servedFromCache: z.boolean(),
  }).strict().nullable(),
}).strict();

export const AlgorithmsLearningSchema = z.object({
  evidence: z.object({ synthetic: z.literal('SYNTHETIC'), realWorld: z.literal('DISABLED') }).strict(),
  notice: z.string().min(1),
  measuredAt: Instant,
  realWorld: z.object({
    state: z.literal('DISABLED'), reason: z.string().min(1),
    prerequisites: z.array(z.object({ id: z.string().min(1), label: z.string().min(1), met: z.boolean() }).strict()),
  }).strict(),
  rules: z.object({
    minExpectedEvents: Count, alphaPerTest: NonNeg, familyAlpha: NonNeg, testZ: NonNeg, power: NonNeg, ciLevel: NonNeg,
    minBinShots: Count, probabilityEpsilon: NonNeg, binEdges: z.array(NonNeg),
    justifications: z.object({
      sampleFloor: z.string().min(1), miscalibration: z.string().min(1), noneDetected: z.string().min(1),
      binDisplay: z.string().min(1), probabilityClip: z.string().min(1),
    }).strict(),
  }).strict(),
  limits: z.object({
    shotsPerScenarioMax: Count, shotsPerAlgorithmMax: Count, sliceShots: Count, busyBudgetMs: Count, scenarioBufferBytesMax: Count,
  }).strict(),
  generator: z.object({
    x: z.array(z.number()), y: z.array(z.number()),
    bodyPart: z.array(Share), technique: z.array(Share), situation: z.array(Share),
    pressured: NonNeg, counter: NonNeg,
  }).strict(),
  scenarios: z.array(z.object({
    id: z.string().min(1), title: z.string().min(1), purpose: z.string().min(1), circular: z.boolean(),
    truth: z.object({ kind: TruthKindEnum, parameter: z.number().nullable() }).strict(),
    size: z.object({ shots: Count.nullable(), untilExpectedGoals: NonNeg.nullable(), shotCap: Count.nullable() }).strict(),
    seed: Count,
    expected: z.object({ verdict: LearnVerdictEnum, signal: LearnSignalEnum.nullable() }).strict(),
  }).strict()),
  counts: z.object({ syntheticOnly: Count, derived: Count, noGroundTruth: Count, excludedHealth: Count }).strict(),
  algorithms: z.array(AlgLearningSummarySchema),
}).strict();

export const AlgLearningDetailSchema = z.object({
  key: z.string().min(1), name: z.string().min(1), domain: z.string().min(1), version: z.string().min(1),
  status: LearnStatusEnum, reason: z.string().min(1), derivedFrom: z.string().min(1).nullable(),
  evidence: z.enum(['SYNTHETIC', 'NONE']),
  notice: z.string().min(1).nullable(),
  realWorld: z.object({ state: z.literal('DISABLED') }).strict(),
  synthetic: SyntheticEvaluationSchema.nullable(),
  servedFromCache: z.boolean(),
}).strict();

// ── Algorithms — candidates (Step 4) ─────────────────────────────────────────
//
// Read from the evidence the lab wrote and CI re-derives; the server runs no
// candidate. `evidence`, `production`, `status`, `approval` and `deployable`
// are literals: a response that ever called a candidate approved, deployable
// or run in production fails here.

const CandidateTestEnum = z.enum(['PASSED', 'FAILED', 'INCONCLUSIVE', 'UNAVAILABLE']);
export const AlgCandidateSummarySchema = z.object({
  id: z.string().min(1), algorithm: z.string().min(1),
  version: z.string().min(1).nullable(), baselineVersion: z.string().min(1).nullable(),
  status: z.literal('EXPERIMENTAL'), approval: z.literal('NOT_APPROVED'),
  stage: LoopStageEnum, gate: GateEnum, deployable: z.literal(false),
  test: CandidateTestEnum, runState: LabRunStateSchema,
  freshness: z.enum(['CURRENT', 'STALE']), staleReasons: z.array(z.string().min(1)),
  changedShare: z.number().nullable(),
  properties: z.object({ kept: Count, fixed: Count, broken: Count, stillFailing: Count }).strict(),
}).strict();
export const AlgorithmsCandidatesSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED', 'INVALID']), reason: z.string().min(1).nullable(),
  evidence: z.literal('SYNTHETIC'), production: z.literal('NEVER_RUN'), notice: z.string().min(1),
  generatedAt: z.string().min(1).nullable(), spec: LabSpecSchema.nullable(),
  methodChecks: z.object({ passed: Count, total: Count, runState: LabRunStateSchema.nullable(), checks: z.array(LabMethodCheckSchema) }).strict(),
  counts: z.object({ candidates: Count, awaitingApproval: Count, returned: Count, inTest: Count, unavailable: Count }).strict(),
  candidates: z.array(AlgCandidateSummarySchema),
}).strict();
export const AlgCandidateDetailSchema = AlgCandidateSummarySchema.extend({
  evidence: z.literal('SYNTHETIC'), production: z.literal('NEVER_RUN'), notice: z.string().min(1),
  generatedAt: z.string().min(1), spec: LabSpecSchema,
  methodChecks: z.object({ passed: Count, total: Count }).strict(),
  path: z.array(LoopStageEnum).min(1),
  dependants: z.array(z.object({ key: z.string().min(1), name: z.string().min(1), simulated: z.boolean() }).strict()),
  approvalNeeds: z.object({
    version: z.string().min(1).nullable(), fingerprint: z.string().min(1).nullable(),
    approvedVersion: z.string().min(1).nullable(), approvedFingerprint: z.string().min(1).nullable(),
  }).strict(),
  entry: CandidateEntrySchema,
}).strict();

// ── Algorithms — releases (Step 5) ───────────────────────────────────────────
//
// What this server can see between a human approval and a measurement, and
// what it cannot. `deploy.requested` and `deploy.live` are literals: a
// response that ever claimed to know whether a deploy is live fails here.

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
export const AlgDossierSummarySchema = z.object({
  file: z.string().min(1), digest: Hex64, candidate: z.string().min(1),
  baseline: z.object({ version: z.string().min(1), fingerprint: Hex64 }).strict(),
  engine: z.object({ specVersion: z.number().int().positive(), fingerprint: Hex64, commit: z.string().regex(/^[0-9a-f]{40}$/).nullable() }).strict(),
  test: z.object({ verdict: z.literal('PASSED'), agreement: z.enum(['AGREE', 'DISAGREE']), methodChecks: z.object({ passed: Count, total: Count }).strict() }).strict(),
  properties: z.object({ kept: Count, fixed: Count, broken: Count, stillFailing: Count }).strict(),
  dependants: z.array(z.object({ key: z.string().min(1), path: z.enum(['CODE', 'DATA']), simulated: z.boolean(), broken: Count }).strict()),
  limits: z.array(DossierLimitSchema),
}).strict();
export const AlgReleaseSchema = z.object({
  key: z.string().min(1), name: z.string().min(1), version: z.string().min(1),
  approval: z.object({
    kind: z.enum(['BASELINE', 'CHANGE']), version: z.string().min(1), fingerprint: Hex64,
    reference: z.string().min(1), approvedAt: z.string().min(1),
  }).strict().nullable(),
  binding: z.object({
    state: z.enum(['NOT_APPLICABLE', 'VALID', 'INVALID']),
    reasons: z.array(z.enum(BINDING_REASONS as unknown as [BindingReason, ...BindingReason[]])),
    dossier: AlgDossierSummarySchema.nullable(),
  }).strict(),
  runtime: z.object({ verdict: z.enum(['MATCH', 'MISMATCH', 'UNVERIFIED']), basis: z.enum(['SOURCE', 'COMPILED']) }).strict(),
  production: z.enum(['MEASURED', 'NOT_OBSERVABLE']),
  history: z.array(z.object({ version: z.string().min(1), date: z.string().min(1), note: z.string().min(1) }).strict()).min(1),
}).strict();
export const AlgorithmsReleasesSchema = z.object({
  build: z.object({ commit: z.string().regex(/^[0-9a-f]{40}$/).nullable() }).strict(),
  deploy: z.object({ requested: z.literal('NOT_KNOWN_HERE'), live: z.literal('NOT_KNOWN_HERE') }).strict(),
  algorithms: z.array(AlgReleaseSchema),
  totals: z.object({
    registered: Count, baseline: Count, change: Count, bindingValid: Count, bindingInvalid: Count, runtimeMatch: Count, measured: Count,
  }).strict(),
}).strict();

// ── Design System Control ────────────────────────────────────────────────────

const DsEvidence = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ state: z.enum(['MEASURED', 'RECORDED']), value, source: z.string().min(1) }).strict();
const DsCounts = z.record(z.string(), Count);
export const DsSourceSchema = z.object({
  id: z.string().min(1), path: z.string().min(1), label: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: Count,
}).strict();
export const DsLayerSchema = z.object({
  layer: z.string().min(1), variant: z.string().min(1), base: z.string().nullable(), isDefault: z.boolean(),
  description: z.string().nullable(), tokenCount: Count, selectors: z.array(z.string()), media: z.string().nullable(),
}).strict();
export const DsTokenSchema = z.object({
  path: z.string().min(1), cssName: z.string().regex(/^--fam-/), layer: z.string().min(1), type: z.string().min(1),
  declared: z.string().min(1), resolved: z.string().min(1), aliasOf: z.string().nullable(),
  description: z.string().nullable(), source: z.string().nullable(),
}).strict();
export const DsContrastSchema = z.object({
  id: z.string().min(1), context: z.string().min(1), module: z.string().nullable(), fg: z.string().min(1), bg: z.string().min(1),
  role: z.enum(['text', 'ui', 'exempt']), ratio: z.number().positive(), required: z.number().nonnegative(),
  pass: z.boolean(), baseline: z.boolean(),
}).strict();
export const DsOverviewDataSchema = z.object({
  tokens: z.object({ total: DsEvidence(Count), byLayer: DsEvidence(DsCounts), byType: DsEvidence(DsCounts) }).strict(),
  css: z.object({
    prefix: z.string().min(1), version: z.string().min(1), declarations: DsEvidence(Count), bytes: DsEvidence(Count),
    publishedIdentical: DsEvidence(z.boolean()),
  }).strict(),
  contexts: DsEvidence(Count),
  modules: DsEvidence(Count),
  legacyMap: z.object({
    declarations: DsEvidence(Count), byStatus: DsEvidence(DsCounts),
    undefinedNames: DsEvidence(z.object({ css: Count, appJs: Count }).strict()),
  }).strict(),
  contrast: z.object({
    pairs: DsEvidence(Count), byRole: DsEvidence(DsCounts), failing: DsEvidence(Count), newFailures: DsEvidence(Count),
    baselineFailures: DsEvidence(Count),
    thresholds: DsEvidence(z.object({ text: z.number(), ui: z.number(), exempt: z.string() }).strict()),
  }).strict(),
  storybook: z.object({ storyFiles: DsEvidence(Count), foundationFiles: DsEvidence(Count) }).strict(),
  unavailable: z.array(z.object({ id: z.string().min(1), reason: z.string().min(1) }).strict()),
}).strict();
export const DesignSystemOverviewSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  readOnly: z.literal(true),
  build: z.object({ commit: z.string().nullable() }).strict(),
  generator: z.string().nullable(),
  sources: z.array(DsSourceSchema),
  overview: DsOverviewDataSchema.nullable(),
  layers: z.array(DsLayerSchema),
}).strict();
export const DesignSystemTokensSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  tokens: z.array(DsTokenSchema),
  layers: z.array(DsLayerSchema),
  contrast: z.array(DsContrastSchema),
}).strict();

// ── Design System Control: Visual Explorer (Stage 3.2.1) ─────────────────────

const GraphScalar = z.union([z.string().max(400), z.number(), z.boolean(), z.null()]);
const GraphEvidenceSchema = z.enum(['MEASURED', 'RECORDED']);
const GraphViewIdSchema = z.enum(['token-architecture', 'legacy-to-canonical', 'stylesheets-to-surfaces']);
export const GraphSourceSchema = z.object({
  id: z.string().min(1), path: z.string().min(1), label: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: Count, basis: z.enum(['file', 'derived']),
}).strict();
const GraphProvenanceSchema = z.object({ id: z.string().min(1), locator: z.string().min(1) }).strict();
export const GraphNodeSchema = z.object({
  id: z.string().min(1), kind: z.enum(['reference', 'semantic', 'context', 'module', 'legacy', 'stylesheet', 'surface']),
  label: z.string().min(1), group: z.string().min(1), evidence: GraphEvidenceSchema, source: GraphProvenanceSchema,
  props: z.record(z.string(), GraphScalar),
  w: z.number(), h: z.number(), isolated: z.boolean(), x: z.number(), y: z.number(),
}).strict();
export const GraphEdgeSchema = z.object({
  id: z.string().min(1), kind: z.enum(['alias', 'override', 'maps-to', 'loaded-by']),
  from: z.string().min(1), to: z.string().min(1), evidence: GraphEvidenceSchema, source: GraphProvenanceSchema,
  count: z.number().int().min(1), props: z.record(z.string(), GraphScalar),
}).strict();
const GraphLayoutSchema = z.object({
  strategy: z.enum(['layered', 'clusters']), width: z.number().positive(), height: z.number().positive(),
  nodeW: z.number().positive(), nodeH: z.number().positive(),
}).strict();
const GraphStatsSchema = z.object({
  nodes: Count, edges: Count, isolated: Count,
  nodesByKind: DsCounts, edgesByKind: DsCounts, nodesByEvidence: DsCounts, edgesByEvidence: DsCounts,
}).strict();
export const GraphViewSummarySchema = z.object({
  id: GraphViewIdSchema, title: z.string().min(1), summary: z.string().min(1), flow: z.array(z.string().min(1)),
  sources: z.array(z.string().min(1)), notes: z.array(z.string().min(1)), layout: GraphLayoutSchema, stats: GraphStatsSchema,
}).strict();
export const GraphViewSchema = GraphViewSummarySchema.extend({
  columns: z.array(z.object({
    id: z.string().min(1), label: z.string().min(1), x: z.number(), y: z.number(), w: z.number(), count: Count,
  }).strict()),
  parked: z.object({ x: z.number(), y: z.number(), w: z.number(), count: Count }).strict().nullable(),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
}).strict();
export const DesignSystemGraphIndexSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  readOnly: z.literal(true),
  generator: z.string().nullable(),
  sources: z.array(GraphSourceSchema),
  views: z.array(GraphViewSummarySchema),
}).strict();
export const DesignSystemGraphViewSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  sources: z.array(GraphSourceSchema),
  view: GraphViewSchema.nullable(),
}).strict();

// ── Design System Control: Components Library (Stage 3.2.2) ──────────────────

const CmpKind = z.enum(['component', 'primitive', 'pattern', 'css-family', 'layout-utility', 'page-specific', 'candidate']);
const CmpTier = z.enum(['verified', 'catalogued', 'listed']);
const CmpEvidence = z.enum(['MEASURED', 'RECORDED', 'NONE']);
const CmpText = z.string().min(1).max(400);
const CmpSha = z.string().regex(/^[0-9a-f]{64}$/);
const CmpTaxonomyEntry = z.object({ id: z.string().min(1), label: z.string().min(1), description: z.string().optional() }).strict();
const CmpSections = z.object({
  overview: CmpEvidence, anatomy: CmpEvidence, styling: CmpEvidence, source: CmpEvidence,
  variants: CmpEvidence, stories: CmpEvidence, accessibility: CmpEvidence, dependencies: CmpEvidence,
}).strict();
export const ComponentsTaxonomySchema = z.object({
  categories: z.array(CmpTaxonomyEntry), modules: z.array(CmpTaxonomyEntry), kinds: z.array(CmpTaxonomyEntry), tiers: z.array(CmpTaxonomyEntry),
}).strict();
export const ComponentsCoverageSchema = z.object({
  total: Count, byKind: DsCounts, byTier: DsCounts, byCategory: DsCounts, withStories: Count, withVariants: Count, withSource: Count,
}).strict();
export const ComponentSummarySchema = z.object({
  id: z.string().min(1), name: CmpText, category: z.string().min(1), kind: CmpKind, tier: CmpTier, module: z.string().min(1), summary: CmpText,
  symbol: z.string().nullable(), sections: CmpSections,
  counts: z.object({ rules: Count, selectors: Count, variants: Count, anatomy: Count, cases: Count, facts: Count, dependencies: Count }).strict(),
}).strict();
export const ComponentRecordSchema = z.object({
  id: z.string().min(1), name: CmpText, category: z.string().min(1), kind: CmpKind, tier: CmpTier, module: z.string().min(1), summary: CmpText,
  depth: z.enum(['full', 'presence']),
  source: z.object({
    js: z.object({ file: z.string().min(1), symbol: z.string().min(1), sha256: CmpSha, bytes: Count }).strict().nullable(),
    css: z.array(z.object({ file: z.string().min(1), rules: Count, sha256: CmpSha, bytes: Count }).strict()),
    presence: z.array(z.object({ file: z.string().min(1), matched: z.literal(true) }).strict()),
  }).strict(),
  styling: z.object({
    selectors: z.array(CmpText), selectorsTotal: Count, rules: Count, states: z.array(CmpText), mediaQueries: z.array(CmpText),
    customProperties: z.array(CmpText), customPropertiesTotal: Count, focusVisible: z.boolean(), rtl: z.boolean(), reducedMotion: z.boolean(),
  }).strict(),
  anatomy: z.array(z.object({ cls: z.string().min(1), rules: Count, emitted: z.boolean().nullable() }).strict()),
  variants: z.array(z.object({
    name: CmpText, class: z.string().min(1), rules: Count, cases: z.array(CmpText), stories: z.array(CmpText), exercised: z.boolean(),
  }).strict()),
  stories: z.object({
    file: z.string().min(1), title: CmpText, cases: z.array(CmpText), golden: z.array(CmpText), options: z.array(CmpText),
    review: z.object({ rtl: z.boolean(), tablet: z.boolean(), mobile: z.boolean() }).strict(),
  }).strict().nullable(),
  accessibility: z.object({ facts: z.array(z.object({ id: z.string().min(1), label: CmpText, evidence: z.literal('MEASURED'), where: CmpText }).strict()) }).strict(),
  dependencies: z.object({
    calls: z.array(z.object({ symbol: z.string().min(1), component: z.string().nullable() }).strict()),
    calledBy: z.array(z.string().min(1)), helpers: z.array(z.string().min(1)),
  }).strict(),
  referencedIn: z.array(z.string().min(1)),
  sections: CmpSections,
}).strict();
export const DesignSystemComponentsIndexSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  readOnly: z.literal(true),
  generator: z.string().nullable(),
  sources: z.array(GraphSourceSchema),
  taxonomy: ComponentsTaxonomySchema.nullable(),
  coverage: ComponentsCoverageSchema.nullable(),
  components: z.array(ComponentSummarySchema),
}).strict();
export const DesignSystemComponentDetailSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  sources: z.array(GraphSourceSchema),
  component: ComponentRecordSchema.nullable(),
}).strict();

// ── Design System Control: Specimen Lab (Stage 3.2.3 M1) ─────────────────────

const PvReason = z.enum(['no-fixtures', 'css-only', 'application-shell', 'utility', 'css-family', 'page-specific', 'candidate']);
const PvAvailabilitySchema = z.object({
  id: z.string().min(1), state: z.enum(['preview', 'unavailable']), reason: PvReason.nullable(),
}).strict();
const PvPolicySchema = z.object({
  version: z.number().int(),
  tags: z.record(z.string(), z.object({ ns: z.string().min(1), void: z.boolean(), attributes: z.array(z.string().min(1)) }).strict()),
  limits: z.record(z.string(), z.number()),
  neutralised: z.array(z.object({ code: z.string().min(1), action: z.string().min(1) }).strict()),
}).strict();
const PvCoverageSchema = z.object({
  registered: Count, previewable: Count, unavailable: Count, fixtures: Count, bytes: Count, nodes: Count,
  neutralised: z.record(z.string(), Count), byReason: z.record(z.string(), Count),
}).strict();
const PvFixtureSchema = z.object({
  id: z.string().min(1), label: CmpText, call: z.string().min(1).max(600), html: z.string().max(4096), sha256: CmpSha,
  bytes: Count, nodes: Count, elements: Count, depth: Count, tags: z.array(z.string().min(1)),
  classes: z.array(z.object({ name: z.string().min(1), owner: z.string().min(1), rules: Count }).strict()),
  variantClasses: z.array(z.string().min(1)),
  neutralised: z.array(z.object({ code: z.string().min(1), action: z.string().min(1), count: Count }).strict()),
  goldenSha256: CmpSha,
}).strict();
const PvComponentSchema = z.object({
  id: z.string().min(1), symbol: z.string().min(1),
  source: z.object({
    js: z.object({ file: z.string().min(1), symbol: z.string().min(1), sha256: CmpSha, bytes: Count }).strict(),
    css: z.array(z.object({ file: z.string().min(1), rules: Count, sha256: CmpSha, bytes: Count }).strict()),
  }).strict(),
  mediaQueries: z.array(CmpText),
  variants: z.array(z.object({ class: z.string().min(1), name: CmpText, rules: Count, exercisedBy: z.array(z.string().min(1)) }).strict()),
  fixtures: z.array(PvFixtureSchema),
}).strict();
export const DesignSystemPreviewsIndexSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  readOnly: z.literal(true),
  generator: z.string().nullable(),
  sources: z.array(GraphSourceSchema),
  policy: PvPolicySchema.nullable(),
  coverage: PvCoverageSchema.nullable(),
  availability: z.array(PvAvailabilitySchema),
  components: z.array(z.object({ id: z.string().min(1), symbol: z.string().min(1), fixtures: Count, bytes: Count, variants: Count }).strict()),
}).strict();
export const DesignSystemPreviewDetailSchema = z.object({
  state: z.enum(['READY', 'NOT_GENERATED']),
  reason: z.string().nullable(),
  sources: z.array(GraphSourceSchema),
  component: PvComponentSchema.nullable(),
}).strict();

// ── the AI Agents Operations Room ────────────────────────────────────────────
//
// Domains, roles, tool keys and data classes are strings here, not enums: the
// room discovers them from the registry and must keep drawing when a domain or
// a role is added, and this file may not import the registry (only the room's
// router does). Scope and lifecycle are closed sets the room styles by, and the
// activation block is pinned to its AI-0.1 values: nothing is activated.

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const AgentScopeSchema = z.enum(['CLUB', 'PLATFORM']);
const AgentLifecycleSchema = z.enum(['DRAFT', 'LAB', 'RUNNING', 'RETIRED']);
// ── Familista Neural Digital Twin (src/platform/neural-twin/model.ts) ──
const TwinEvidenceSchema = z.object({
  a: z.enum(TWIN_AUTHORITIES), p: z.string().min(1), l: z.number().int().min(1).optional(), n: z.string().min(1).optional(),
}).strict();
const TwinFactSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const TwinNodeSchema = z.object({
  id: z.string().min(1), kind: z.enum(TWIN_NODE_KINDS), label: z.string().min(1), parent: z.string().min(1).nullable(),
  maturity: z.enum(TWIN_MATURITIES), summary: z.string().min(1).optional(), facts: z.record(z.string(), TwinFactSchema).optional(),
  evidence: z.array(TwinEvidenceSchema).min(1), unknown: z.array(z.string().min(1)).optional(), room: z.string().min(1).optional(),
}).strict();
const TwinEdgeSchema = z.object({
  from: z.string().min(1), to: z.string().min(1), kind: z.enum(TWIN_EDGE_KINDS), sub: z.string().min(1).optional(),
  weight: z.number().int().min(1), evidence: z.array(TwinEvidenceSchema).min(1),
}).strict();
export const NeuralTwinGraphSchema = z.object({
  schemaVersion: z.literal(1),
  provenance: z.array(z.object({ authority: z.enum(TWIN_AUTHORITIES), path: z.string().min(1), sha256: Sha256 }).strict()).min(1),
  counts: z.object({ nodes: z.record(z.string(), Count), edges: z.record(z.string(), Count) }).strict(),
  nodes: z.array(TwinNodeSchema).min(1),
  edges: z.array(TwinEdgeSchema),
  discrepancies: z.array(z.object({ id: z.string().min(1), subject: z.string().min(1), detail: z.string().min(1), evidence: z.array(TwinEvidenceSchema) }).strict()),
  commit: z.string().min(1).nullable(),
}).strict();

// ── Familista Architecture View (src/platform/architecture/view.ts): a projection of the twin's graph ──
const ArchNodeSchema = z.object({
  id: z.string().min(1), kind: z.enum(ARCH_KINDS), label: z.string().min(1), parent: z.string().min(1).nullable(),
  band: z.enum(ARCH_BANDS), maturity: z.enum(TWIN_MATURITIES), evidence: z.enum(ARCH_EVIDENCE), refs: z.array(TwinEvidenceSchema),
  summary: z.string().min(1).optional(), facts: z.record(z.string(), TwinFactSchema).optional(),
  unknown: z.array(z.string().min(1)).optional(), room: z.string().min(1).optional(),
  rolled: z.object({ modules: Count, files: Count }).strict().optional(), bandBasis: z.enum(['category', 'none']).optional(),
}).strict();
const ArchEdgeSchema = z.object({
  from: z.string().min(1), to: z.string().min(1), kind: z.enum(TWIN_EDGE_KINDS), sub: z.string().min(1).optional(),
  weight: z.number().int().min(1), via: z.number().int().min(1), evidence: z.array(TwinEvidenceSchema).min(1),
}).strict();
export const ArchitectureViewSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.object({ graph: z.literal('neural-twin'), nodes: Count, edges: Count }).strict(),
  provenance: z.array(z.object({ authority: z.enum(TWIN_AUTHORITIES), path: z.string().min(1), sha256: Sha256 }).strict()).min(1),
  bands: z.array(z.object({ id: z.enum(ARCH_BANDS), label: z.string().min(1), systems: z.array(z.string().min(1)) }).strict()).length(ARCH_BANDS.length),
  counts: z.object({
    nodes: z.record(z.string(), Count), edges: z.record(z.string(), Count),
    maturity: z.record(z.string(), Count), evidence: z.record(z.string(), Count),
  }).strict(),
  nodes: z.array(ArchNodeSchema).min(1),
  edges: z.array(ArchEdgeSchema),
  discrepancies: z.array(z.object({ id: z.string().min(1), subject: z.string().min(1), detail: z.string().min(1), evidence: z.array(TwinEvidenceSchema) }).strict()),
  commit: z.string().min(1).nullable(),
}).strict();
export const ArchitectureNodeDetailSchema = z.object({
  node: ArchNodeSchema, children: z.array(z.string().min(1)), outgoing: z.array(ArchEdgeSchema), incoming: z.array(ArchEdgeSchema),
}).strict();

// ── Familista System Updates (src/platform/system-updates/model.ts) ──
const Sha40 = z.string().regex(/^[0-9a-f]{40}$/);
const IsoTime = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'an ISO 8601 time');
const UpdateReasonSchema = z.enum(UPDATE_REASONS);
const UpdatesConnectionSchema = z.object({ state: z.literal('NOT_CONNECTED'), reason: UpdateReasonSchema }).strict();
const UpdatesApprovalSchema = z.object({
  state: z.enum(['AVAILABLE', 'UNAVAILABLE']), awaiting: Count.nullable(), total: Count.nullable(), reason: UpdateReasonSchema.nullable(),
}).strict();
const UpdatesHistorySchema = z.union([
  z.object({
    state: z.literal('RECORDED'), shallow: z.boolean().nullable(),
    items: z.array(z.object({ sha: Sha40, date: IsoTime, subject: z.string().max(200), pr: z.number().int().positive().nullable() }).strict()),
  }).strict(),
  z.object({ state: z.literal('UNAVAILABLE'), reason: z.literal('NO_REPOSITORY_HISTORY') }).strict(),
  z.object({ state: z.literal('UNAVAILABLE'), reason: z.literal('NO_BUILD_RECORD') }).strict(),
]);
const UpdatesDeployPathSchema = z.union([
  z.object({
    state: z.literal('RECORDED'),
    facts: z.array(z.object({ fact: z.enum(DEPLOY_FACTS), evidence: z.object({ path: z.string().min(1), line: z.number().int().min(1) }).strict() }).strict()),
    files: z.array(z.object({ path: z.string().min(1), sha256: Sha256 }).strict()),
  }).strict(),
  z.object({ state: z.literal('UNAVAILABLE'), reason: z.literal('NO_DEPLOY_CONFIGURATION') }).strict(),
  z.object({ state: z.literal('UNAVAILABLE'), reason: z.literal('NO_BUILD_RECORD') }).strict(),
]);
export const SystemUpdatesViewSchema = z.object({
  schemaVersion: z.literal(1),
  measuredAt: IsoTime,
  mode: z.literal('READ_ONLY'),
  running: z.object({
    commit: Sha40.nullable(), builtCommit: Sha40.nullable(), branch: z.string().min(1).nullable(), onRender: z.boolean(),
    environment: z.string().min(1), builtAt: IsoTime.nullable(), startedAt: IsoTime, node: z.string().min(1),
    tag: z.string().min(1).nullable(), record: z.enum(['PRESENT', 'ABSENT']), reason: UpdateReasonSchema.nullable(),
  }).strict(),
  deployPath: UpdatesDeployPathSchema,
  ci: UpdatesConnectionSchema,
  provider: UpdatesConnectionSchema,
  changes: UpdatesHistorySchema,
  approvals: z.object({ algorithms: UpdatesApprovalSchema, candidates: UpdatesApprovalSchema, code: UpdatesConnectionSchema }).strict(),
  repository: z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/).nullable(),
}).strict();

export const AgentsRoomSummarySchema = z.object({
  id: z.string().min(1), version: z.string().min(1), title: z.string().min(1), domain: z.string().min(1),
  scope: AgentScopeSchema, lifecycle: AgentLifecycleSchema, autonomyCeiling: z.string().min(1),
  tools: Count, dataCeiling: z.string().min(1), outputs: Count, supervisor: z.string().min(1),
  runtimeAgent: z.string().min(1).nullable(), digest: z.string().regex(/^[0-9a-f]{12}$/),
}).strict();
// The emergency stop (FLEAO L1, platform/intelligence/emergency-stop.ts): every stop in force with the Owner's reason,
// whether this process could read and verify the record, and how a change reaches every process. Agents appear by
// registry id and title only; no job, club, person, input or output is part of the shape.
const StopStrengthSchema = z.enum(['ACTIONS', 'HALT']);
export const AgentStopViewSchema = z.object({
  mode: z.enum(['AUTHORITATIVE', 'MEMORY']),
  status: z.enum(['KNOWN', 'UNAVAILABLE']),
  cause: z.enum(['NOT_STARTED', 'NOT_LOADED', 'READ_FAILED', 'STALE', 'INTEGRITY']).nullable(),
  global: z.object({ engaged: z.boolean(), strength: StopStrengthSchema.nullable(), reason: z.string().nullable() }).strict(),
  active: z.array(z.object({
    scope: z.string().min(1), kind: z.enum(['GLOBAL', 'LOOP', 'AGENT']), id: z.string().min(1).nullable(),
    strength: StopStrengthSchema, reason: z.string(), engagedAt: z.string(), version: Count,
  }).strict()),
  version: Count, head: Sha256.nullable(), readAt: z.string().nullable(), ageMs: Count.nullable(),
  pollMs: Count, staleAfterMs: Count, sync: z.enum(['REDIS_AND_POLL', 'POLL', 'NONE']),
  agents: z.array(z.object({ id: z.string().min(1), title: z.string().min(1) }).strict()),
}).strict();
export const AgentsRoomOverviewSchema = z.object({
  environment: z.enum(['PRODUCTION', 'STAGING', 'LAB', 'PREVIEW']),
  activation: z.object({ newAgentsActive: z.literal(0), labRuntime: z.literal('NOT_PRESENT') }).strict(),
  killSwitch: z.object({ engaged: z.boolean() }).strict(),
  registry: z.object({
    digest: Sha256, agents: Count,
    byScope: z.record(z.string(), Count), byLifecycle: z.record(z.string(), Count), byDomain: z.record(z.string(), Count),
  }).strict(),
  invariants: z.array(z.object({ id: z.string().min(1), holds: z.boolean(), detail: z.string().min(1) }).strict()),
  agents: z.array(AgentsRoomSummarySchema),
  emergencyStop: AgentStopViewSchema,
}).strict();
// The agent runtime the room draws beside the registry (platform/intelligence/agent-runtime.ts):
// whether the runtime enforces the registry, and what its agents did in the last 24 hours, as totals
// across every club. Agents are the runtime's own (the AIAgent enum); no club, person, job input,
// output or error text is part of the shape, and a section the server could not read is null.
const RuntimeAgentSchema = z.enum(Object.values(AIAgent) as [AIAgent, ...AIAgent[]]);
const RegistryRefusalSchema = z.enum(['NOT_REGISTERED', 'NOT_RUNNING', 'REGISTRY_INVALID']);
const RuntimeFailuresSchema = z.object({ registry: Count, authorization: Count, approval: Count, stalled: Count, execution: Count }).strict();
export const AgentsRoomRuntimeSchema = z.object({
  generatedAt: z.string().min(1),
  windowHours: z.number().int().positive(),
  registry: z.object({
    state: z.enum(['ENFORCED', 'INVALID']), digest: Sha256.nullable(),
    running: z.array(RuntimeAgentSchema),
    refused: z.array(z.object({ agent: RuntimeAgentSchema, code: RegistryRefusalSchema }).strict()),
    failure: z.string().min(1).nullable(),
  }).strict(),
  killSwitch: z.object({ engaged: z.boolean() }).strict(),
  queue: z.object({
    pending: Count, oldestPendingSeconds: Count.nullable(), running: Count, stalled: Count,
    state: z.enum(['CLEAR', 'DRAINING', 'BACKLOG']),
  }).strict().nullable(),
  agents: z.array(z.object({
    agent: RuntimeAgentSchema, runs: z.boolean(), refusedCode: RegistryRefusalSchema.nullable(),
    queued: Count, succeeded: Count, failed: Count, cancelled: Count, inFlight: Count,
    failures: RuntimeFailuresSchema, approvalsPending: Count, lastSucceededAt: z.string().min(1).nullable(),
  }).strict()).nullable(),
  totals: z.object({
    queued: Count, succeeded: Count, failed: Count, cancelled: Count, inFlight: Count, approvalsPending: Count,
    failures: RuntimeFailuresSchema,
  }).strict().nullable(),
  failureSample: z.object({ read: Count, limit: Count, complete: z.boolean() }).strict().nullable(),
  unavailable: z.string().min(1).nullable(),
}).strict();
// AI-0.3: the LAB orchestration evidence the room draws, as the server verified it
// (the orchestration evidence reader beside the Agent Registry). States, outcomes and trace event
// types are closed sets the room styles by; agent ids, roles, domains and codes are
// strings, for the same reason as above.
const OrchTaskStateSchema = z.enum(['PENDING', 'AWAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'REFUSED', 'SKIPPED', 'REJECTED']);
const OrchOutcomeSchema = z.enum(['COMPLETED', 'PARTIAL', 'FAILED', 'AWAITING_APPROVAL', 'REFUSED']);
const OrchReasonSchema = z.object({ code: z.string().min(1), message: z.string().min(1) }).strict();
export const AgentsRoomOrchestrationSchema = z.object({
  state: z.enum(['VERIFIED', 'NOT_GENERATED', 'INVALID']),
  reason: z.string().min(1).nullable(),
  notice: z.string().min(1),
  contract: z.literal('familista.orchestration-evidence/v1'),
  evidenceDigest: Sha256.nullable(),
  registry: z.object({ evidence: Sha256.nullable(), current: Sha256, matches: z.boolean() }).strict(),
  agents: z.array(z.object({ id: z.string().min(1), known: z.boolean(), current: z.boolean() }).strict()),
  operations: z.array(z.object({
    key: z.string().min(1), title: z.string().min(1), tool: z.string().min(1), domain: z.string().min(1).nullable(),
    output: z.string().min(1),
  }).strict()),
  runs: z.array(z.object({
    id: Sha256, scenario: z.string().min(1), title: z.string().min(1), planId: z.string().min(1).nullable(),
    scope: z.union([z.object({ kind: z.literal('CLUB'), clubId: z.string().regex(/^lab-/) }).strict(), z.object({ kind: z.literal('PLATFORM') }).strict()]),
    requestedByRole: z.string().min(1),
    steps: z.array(z.union([
      z.object({ kind: z.literal('START') }).strict(),
      z.object({ kind: z.literal('DECISION'), taskId: z.string().min(1), decision: z.enum(['APPROVED', 'REJECTED']), byRole: z.string().min(1), accepted: z.boolean() }).strict(),
    ])).min(1),
    outcome: OrchOutcomeSchema,
    refusal: OrchReasonSchema.nullable(),
    order: z.array(z.string().min(1)),
    tasks: z.array(z.object({
      id: z.string().min(1), operation: z.string().min(1), tool: z.string().min(1), state: OrchTaskStateSchema,
      dependsOn: z.array(z.string().min(1)),
      agent: z.object({ id: z.string().min(1), version: z.string().min(1), digest: Sha256 }).strict().nullable(),
      eligibleAgents: z.array(z.string().min(1)), dataClass: z.string().min(1).nullable(), recordClass: z.string().min(1).nullable(),
      outputDigest: Sha256.nullable(),
      approval: z.object({ eligibleRoles: z.array(z.string().min(1)), decision: z.enum(['APPROVED', 'REJECTED']).nullable(), decidedByRole: z.string().min(1).nullable() }).strict().nullable(),
      reason: OrchReasonSchema.nullable(),
      inputs: z.array(z.object({ from: z.string().min(1), status: z.enum(['ACCEPTED', 'BLOCKED']) }).strict()),
    }).strict()),
    trace: z.array(z.object({
      seq: Count, type: z.string().regex(/^[A-Z_]+$/), taskId: z.string().min(1).nullable(), agentId: z.string().min(1).nullable(),
      code: z.string().min(1).nullable(), detail: z.string().min(1), prev: Sha256, hash: Sha256,
    }).strict()).min(1),
    digest: Sha256,
  }).strict()),
}).strict();
// AI-0.5: LAB executions approved for publication — v2 evidence as the server verified it
// (the execution evidence reader beside the Agent Registry). The task states, outcomes and stop
// codes are v1's closed sets plus what AI-0.4 added; event types are strings, as above.
const PubTaskStateSchema = z.enum(['PENDING', 'AWAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'REFUSED', 'SKIPPED', 'REJECTED', 'CANCELLED']);
const PubOutcomeSchema = z.enum(['COMPLETED', 'PARTIAL', 'FAILED', 'AWAITING_APPROVAL', 'REFUSED', 'CANCELLED', 'HALTED']);
const PubChainEventSchema = z.object({
  seq: Count, type: z.string().regex(/^[A-Z_]+$/), taskId: z.string().min(1).nullable(), agentId: z.string().min(1).nullable(),
  code: z.string().min(1).nullable(), detail: z.string().min(1), prev: Sha256, hash: Sha256,
}).strict();
export const AgentsRoomPublicationsSchema = z.object({
  state: z.enum(['VERIFIED', 'NOT_GENERATED', 'INVALID']),
  reason: z.string().min(1).nullable(),
  notice: z.string().min(1),
  contract: z.literal('familista.orchestration-evidence/v2'),
  supported: z.array(z.string().regex(/^familista\.orchestration-evidence\/v\d+$/)).min(1),
  rule: z.string().min(1),
  record: z.object({ digest: Sha256.nullable(), entries: Count }).strict(),
  checks: z.array(z.object({ id: z.string().min(1), detail: z.string().min(1) }).strict()).min(1),
  unapproved: z.array(z.string().regex(/^pub-[0-9a-f]{24}(\.provenance)?$/)),
  publications: z.array(z.object({
    publicationId: z.string().regex(/^pub-[0-9a-f]{24}$/),
    reference: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[1-9]\d*$/),
    dossierDigest: Sha256,
    registry: z.object({ evidence: Sha256, current: Sha256, matches: z.boolean() }).strict(),
    agents: z.array(z.object({ id: z.string().min(1), known: z.boolean(), current: z.boolean() }).strict()),
    evidence: z.object({
      contract: z.literal('familista.orchestration-evidence/v2'), orchestration: z.string().min(1), notice: z.string().min(1),
      environment: z.literal('LAB'), classification: z.literal('SYNTHETIC'), publicationId: z.string().min(1),
      source: z.object({ contract: z.string().min(1), executionId: z.string().regex(/^exec-[0-9a-f]{24}$/), requestId: z.string().min(1), recordDigest: Sha256 }).strict(),
      operator: z.object({ userId: z.string().regex(/^lab-/), role: z.string().min(1) }).strict(),
      plan: z.object({
        id: z.string().min(1), title: z.string().min(1), digest: Sha256, requestedByRole: z.string().min(1),
        scope: z.union([z.object({ kind: z.literal('CLUB'), clubId: z.string().regex(/^lab-/) }).strict(), z.object({ kind: z.literal('PLATFORM') }).strict()]),
      }).strict(),
      limits: z.object({ maxSteps: Count }).strict(),
      context: z.object({ digest: Sha256, registryDigest: Sha256, operationsDigest: Sha256, policyDigest: Sha256 }).strict(),
      operations: z.array(z.object({
        key: z.string().min(1), title: z.string().min(1), tool: z.string().min(1), domain: z.string().min(1).nullable(), output: z.string().min(1),
      }).strict()),
      routing: z.array(z.object({
        taskId: z.string().min(1), operation: z.string().min(1), tool: z.string().min(1), domain: z.string().min(1).nullable(),
        selected: z.string().min(1).nullable(), ranked: z.array(z.string().min(1)),
        passedOver: z.array(z.object({ agentId: z.string().min(1), reason: z.string().min(1) }).strict()),
      }).strict()),
      decisions: z.array(z.object({ taskId: z.string().min(1), decision: z.enum(['APPROVED', 'REJECTED']), byRole: z.string().min(1), accepted: z.boolean() }).strict()),
      run: z.object({
        outcome: PubOutcomeSchema,
        refusal: OrchReasonSchema.nullable(),
        stop: z.object({ outcome: z.enum(['HALTED', 'CANCELLED']), code: z.string().min(1), message: z.string().min(1) }).strict().nullable(),
        steps: Count,
        order: z.array(z.string().min(1)),
        tasks: z.array(z.object({
          id: z.string().min(1), operation: z.string().min(1), tool: z.string().min(1), state: PubTaskStateSchema,
          dependsOn: z.array(z.string().min(1)),
          agent: z.object({ id: z.string().min(1), version: z.string().min(1), digest: Sha256 }).strict().nullable(),
          eligibleAgents: z.array(z.string().min(1)), dataClass: z.string().min(1).nullable(), recordClass: z.string().min(1).nullable(),
          outputDigest: Sha256.nullable(),
          approval: z.object({ eligibleRoles: z.array(z.string().min(1)), decision: z.enum(['APPROVED', 'REJECTED']).nullable(), decidedByRole: z.string().min(1).nullable() }).strict().nullable(),
          reason: OrchReasonSchema.nullable(),
          inputs: z.array(z.object({ from: z.string().min(1), status: z.enum(['ACCEPTED', 'BLOCKED']) }).strict()),
        }).strict()).min(1),
        trace: z.array(PubChainEventSchema).min(1),
        digest: Sha256,
      }).strict(),
      log: z.array(PubChainEventSchema).min(1),
      digest: Sha256,
    }).strict(),
    provenance: z.object({
      contract: z.literal('familista.evidence-provenance/v1'),
      publicationId: z.string().regex(/^pub-[0-9a-f]{24}$/), executionId: z.string().regex(/^exec-[0-9a-f]{24}$/),
      dossierDigest: Sha256, recordDigest: Sha256,
      definition: z.object({ contract: z.literal('familista.lab-definition/v1'), name: z.string().min(1), path: z.string().regex(/^lab\/orchestrator\/definitions\/[a-z0-9-]+\.json$/), digest: Sha256 }).strict(),
      source: z.object({
        repository: z.string().min(1), revision: z.string().regex(/^[0-9a-f]{40}$/), digest: Sha256, files: Count,
        packages: z.array(z.object({ name: z.string().min(1), version: z.string().min(1) }).strict()),
      }).strict(),
      replay: z.object({ method: z.literal('DETERMINISTIC_REPLAY'), steps: Count }).strict(),
      digest: Sha256,
      statement: z.string().min(1),
    }).strict(),
  }).strict()),
}).strict();
// The AI Agents Office (office/views.ts): the organisation and the published records everywhere; objectives in the Lab only.
const OfficeCapabilityStatus = z.enum(['IMPLEMENTED', 'LAB_ONLY', 'SIMULATED', 'PLANNED', 'UNAVAILABLE']);
const OfficeObjectiveSummarySchema = z.object({
  runId: z.string().guid(), key: z.string().min(1), state: z.string().min(1), createdAt: z.string().min(1), endedAt: z.string().nullable(),
  kind: z.enum(['GENERAL', 'RELEASE_READINESS', 'AGENT_HEALTH', 'WORK_ITEM', 'CI_TRIAGE', 'IMPLEMENTATION']),
  title: z.string().nullable(), priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']).nullable(), deadline: z.string().nullable(),
  verdict: z.enum(['PASS', 'CONDITIONAL', 'FAIL']).nullable(), recommendation: z.enum(['APPROVE', 'APPROVE_WITH_CONDITIONS', 'REVISE']).nullable(),
  outcome: z.enum(['NOT_READ', 'NOT_OPENED', 'CHECKS_NOT_READ', 'CHECKS_RUNNING', 'CHECKS_FAILED', 'REPEATED_FAILURE', 'ATTEMPTS_SPENT',
    'READY_FOR_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'MERGED', 'CLOSED']).nullable(),
  steps: Count, ending: z.string().nullable(),
  approval: z.object({ id: z.string().guid(), status: z.string().min(1), expiresAt: z.string().min(1), expired: z.boolean() }).strict().nullable(),
}).strict();
/** One task a Claude Code agent did, as its verified record says (office/work.ts summariseWork). */
const OfficeWorkRecordSchema = z.object({
  taskId: z.string().min(1), agentId: z.string().min(1), title: z.string().min(1), assignment: z.string().min(1), executor: z.string().min(1),
  definition: z.object({ path: z.string().min(1), sha256: Sha256 }).strict().nullable(), confidential: z.boolean(), baseCommit: z.string().nullable(),
  state: z.enum(['ASSIGNED', 'WORKING', 'SUCCEEDED', 'FAILED', 'BLOCKED']), reason: z.string().nullable(),
  kind: z.enum(['ORDER', 'TASK', 'VERIFICATION']), order: z.string().nullable(), assignedBy: z.string().nullable(), criteria: z.array(z.string().min(1)),
  verifies: z.object({ taskId: z.string().min(1), digest: Sha256 }).strict().nullable(), corrects: z.string().nullable(),
  verdict: z.enum(['PASS', 'FAIL', 'INCOMPLETE']).nullable(),
  verdicts: z.array(z.object({ criterion: z.string().min(1), verdict: z.enum(['PASS', 'FAIL', 'NOT_TESTED']), seq: Count, evidence: Count.nullable(), note: z.string() }).strict()),
  integration: z.object({ seq: Count, commit: z.string().min(1), tasks: z.array(z.string().min(1)), leftOut: z.array(z.string().min(1)) }).strict().nullable(),
  assignedAt: z.string().min(1), finishedAt: z.string().nullable(),
  commands: z.array(z.object({
    seq: Count, label: z.string(), command: z.string().nullable(), check: z.boolean(), expect: Count, exitCode: Count.nullable(),
    startedAt: z.string().min(1), finishedAt: z.string().min(1), ms: Count, outputSha256: Sha256, commit: z.string().nullable(),
  }).strict()), commandMs: Count,
  refused: z.array(z.object({ seq: Count, code: z.string().min(1), label: z.string() }).strict()),
  checks: z.array(z.object({ label: z.string(), ok: z.boolean(), exitCode: Count.nullable(), runs: Count, seq: Count, finishedAt: z.string().min(1) }).strict()),
  artifacts: z.array(z.object({ seq: Count, kind: z.enum(['COMMIT', 'BRANCH', 'PULL_REQUEST', 'REPORT', 'TEST_RESULT', 'SCREENSHOT', 'CODE']), label: z.string(), ref: z.string().nullable(), sha256: Sha256.nullable() }).strict()),
  results: z.array(z.object({ seq: Count, code: z.string().min(1), label: z.string(), value: z.string(), severity: z.string().nullable() }).strict()),
  gates: z.array(z.object({ seq: Count, gate: z.enum(['OPEN_PULL_REQUEST', 'MERGE', 'DEPLOY', 'MIGRATE_PRODUCTION', 'CHANGE_PERMISSIONS', 'PUBLISH_FINDINGS']), about: z.string() }).strict()),
  // Only a record that verifies is shown (office/work-store.ts); any other is named under `invalid`.
  events: Count, digest: Sha256, verified: z.literal(true), issues: z.array(z.never()), source: z.enum(['PUBLISHED', 'LAB']),
}).strict();
/** One engineering role and what its records prove (office/team.ts). `status` is computed there, never stored. */
const OfficeEngineeringRoleSchema = z.object({
  role: z.enum(['ARCHITECT', 'FRONTEND', 'BACKEND', 'DESIGN', 'MOBILE', 'QA', 'ML', 'EMBEDDED', 'SECURITY']), title: z.string().min(1), agentId: z.string().min(1),
  department: z.string().min(1), definition: z.string().min(1), writes: z.array(z.string().min(1)), carries: z.array(z.string().min(1)), verifiedBy: z.string().min(1),
  status: z.enum(['CONFIGURED', 'EXECUTABLE', 'TESTED', 'OPERATIONAL']),
  evidence: z.object({
    assigned: Count, succeeded: Count, failed: Count, blocked: Count, open: Count, confirmed: Count, refuted: Count,
    checksPassed: Count, checksTotal: Count, commands: Count, commandMs: Count, defectsFound: Count, lastTask: z.string().nullable(), lastAt: z.string().nullable(),
  }).strict(),
}).strict();
export const AgentsOfficeOverviewSchema = z.object({
  contract: z.literal('familista.office/v1'),
  environment: z.enum(['PRODUCTION', 'STAGING', 'LAB', 'PREVIEW']),
  lab: z.boolean(),
  preCompany: z.literal(true),
  agentsDigest: Sha256, loopDigest: Sha256,
  capabilities: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), status: OfficeCapabilityStatus, note: z.string().min(1) }).strict()).min(1),
  risks: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), note: z.string().min(1), doc: z.string().min(1) }).strict()),
  departments: z.array(z.object({
    id: z.string().min(1), title: z.string().min(1), mandate: z.string().min(1), reportsTo: z.string().nullable(),
    status: z.enum(['LAB_ACTIVE', 'PLANNED']), agentId: z.string().nullable(),
    relatedClubAgents: z.array(z.object({ id: z.string().min(1), title: z.string().nullable(), lifecycle: z.string().nullable() }).strict()),
    relatedModules: z.array(z.object({ key: z.string().min(1), label: z.string().nullable(), readiness: z.string().nullable() }).strict()),
  }).strict()).min(1),
  agents: z.array(z.object({
    id: z.string().min(1), version: z.string().min(1), title: z.string().min(1), purpose: z.string().min(1), department: z.string().nullable(),
    lifecycle: z.enum(['DRAFT', 'LAB', 'RUNNING', 'RETIRED']), autonomy: Count, tools: z.array(z.string().min(1)),
    reads: z.array(z.string().min(1)), writes: z.array(z.string().min(1)), supervisor: z.string().min(1), identity: z.string().min(1),
  }).strict()).min(1),
  loop: z.object({
    id: z.string().min(1), version: z.string().min(1), digest: Sha256,
    objective: z.object({ metric: z.string().min(1), target: z.string().min(1), evaluator: z.string().min(1) }).strict(),
    budgets: z.object({ maxIterations: Count, maxRetriesPerStep: Count, maxTokens: Count, maxEur: Count, maxWallClockMs: Count }).strict(),
    gates: z.array(z.object({ step: z.string().min(1), approvers: z.array(z.string().min(1)) }).strict()),
    steps: z.array(z.object({
      id: z.string().min(1), agentId: z.string().nullable(), department: z.string().nullable(), tool: z.string().nullable(),
      operation: z.string().nullable(), dependsOn: z.array(z.string().min(1)), reads: z.array(z.string().min(1)),
    }).strict()).min(1),
  }).strict(),
  stop: z.object({ stopped: z.boolean(), reason: z.string().nullable(), status: z.enum(['KNOWN', 'UNAVAILABLE']), scope: z.string().min(1) }).strict(),
  work: z.object({
    now: z.string().min(1), total: Count, window: Count,
    objectives: z.array(OfficeObjectiveSummarySchema), queue: z.array(OfficeObjectiveSummarySchema),
    states: z.record(z.string(), Count),
    performance: z.array(z.object({ agentId: z.string().min(1), department: z.string().nullable(), completed: Count, refused: Count, avgMs: z.number().nonnegative().nullable() }).strict()),
    cost: z.object({ tokens: Count, eur: z.number().nonnegative(), wallClockMs: Count, steps: Count }).strict(),
  }).strict().nullable(),
  engineering: z.array(OfficeEngineeringRoleSchema).length(9),
  recorded: z.object({
    records: z.array(OfficeWorkRecordSchema),
    invalid: z.array(z.object({ file: z.string().min(1), source: z.enum(['PUBLISHED', 'LAB']), issues: z.array(z.string().min(1)).min(1) }).strict()),
    live: z.boolean(),
  }).strict(),
}).strict();
export const AgentsRoomDetailSchema = z.object({
  agent: z.object({
    id: z.string().min(1), version: z.string().min(1), title: z.string().min(1), purpose: z.string().min(1),
    domain: z.string().min(1), scope: AgentScopeSchema, lifecycle: AgentLifecycleSchema,
    autonomyCeiling: z.number().int().nonnegative(), tools: z.array(z.string().min(1)),
    data: z.object({ reads: z.array(z.string().min(1)), writes: z.array(z.string().min(1)) }).strict(),
    outputs: z.array(z.object({ type: z.enum(['alert', 'recommendation', 'report', 'job']), kind: z.string().min(1) }).strict()),
    supervisor: z.string().min(1),
    binding: z.object({ legacyAgent: z.string().min(1) }).strict().optional(),
    digest: Sha256,
  }).strict(),
  autonomyCeiling: z.string().min(1),
  tools: z.array(z.object({ key: z.string().min(1), effect: z.string().min(1), minAutonomy: z.string().min(1), classification: z.string().min(1) }).strict()),
  outputs: z.array(z.object({ type: z.string().min(1), kind: z.string().min(1), classes: z.array(z.string().min(1)), readableBy: z.array(z.string().min(1)) }).strict()),
  issues: z.array(z.object({ code: z.string().min(1), message: z.string().min(1) }).strict()),
}).strict();

// ── the registry ─────────────────────────────────────────────────────────────

// ── Familista Design Studio (DS-1b): the saved designs list ──
// What GET /system/product-design/projects answers. Dates are the service's Date
// objects as JSON writes them, ISO text, so the schema is pinned to the wire and
// not to the service's TypeScript type.
const DesignProjectSchema = z.object({
  id: z.string().guid(), name: z.string().min(1).max(120), templateKey: z.string().min(1), templateVersion: z.number().int().min(1),
  headRevision: z.number().int().min(1), origin: z.enum(['EDITOR', 'FILE_IMPORT', 'BROWSER_DRAFT']),
  archivedAt: IsoTime.nullable(), createdAt: IsoTime, updatedAt: IsoTime,
}).strict();
export const DesignProjectListSchema = z.object({
  projects: z.array(DesignProjectSchema), limit: z.number().int().min(1), truncated: z.boolean(),
}).strict();

export interface ApiContract {
  /** The path under /api/v1, exactly as the frontend calls it. */
  endpoint: string;
  /** Query string appended when the contract needs one to be meaningful. */
  query?: string;
  /** Which product this belongs to, for the failure message. */
  module: string;
  /** The schema for the `data` member of the envelope. */
  schema: z.ZodTypeAny;
  /**
   * The file that reads this payload, or null when nothing reads it yet.
   *
   * `null` is a real answer and not a gap in the contract. Two Infrastructure
   * City endpoints are served, guarded and correct, and no screen calls them:
   * the City assembles its topology and its inspector from the INVENTORY
   * payload instead. Recording that is worth more than inventing a consumer,
   * and it is the same overlap that produced the `relationships` defect — the
   * data was available on two endpoints and the frontend read the one that was
   * not sending it.
   */
  consumer: string | null;
  /**
   * The paths the consumer reads off `data`, dotted, arrays elided.
   *
   * Declared rather than only inferred, because a declaration can be asserted
   * from BOTH sides: the schema must promise each one, and the consumer source
   * must actually contain each one. A path that rots fails rather than lying.
   */
  reads: string[];
}

export const OWNER_API_CONTRACTS: ApiContract[] = [
  // ── Infrastructure City ──
  {
    endpoint: '/system/infrastructure', module: 'Infrastructure City',
    schema: InfraInventorySchema, consumer: 'public/infrastructure-city/infrastructure-city.js',
    reads: ['state', 'districts', 'components', 'relationships', 'future', 'layout', 'coverage'],
  },
  {
    endpoint: '/system/infrastructure/health', module: 'Infrastructure City',
    schema: InfraHealthSchema, consumer: 'public/infrastructure-city/infrastructure-city.js',
    reads: ['overall', 'signals', 'incidents', 'resolved', 'counts'],
  },
  {
    endpoint: '/system/infrastructure/topology', module: 'Infrastructure City',
    schema: InfraTopologySchema, consumer: null,
    reads: [],
  },
  {
    endpoint: '/system/infrastructure/incidents', module: 'Infrastructure City',
    schema: InfraIncidentsSchema, consumer: 'public/infrastructure-city/infrastructure-city.js',
    reads: ['rules', 'resolved'],
  },
  {
    endpoint: '/system/infrastructure/technology', module: 'Infrastructure City',
    schema: InfraTechnologyMapSchema, consumer: 'public/infrastructure-city/infrastructure-city.js',
    reads: ['technologies', 'dependencies', 'vulnerabilityScanning', 'lint', 'coverage'],
  },
  {
    endpoint: '/system/infrastructure/changes', module: 'Infrastructure City',
    schema: InfraChangesSchema, consumer: 'public/infrastructure-city/infrastructure-city.js',
    reads: ['changes', 'build', 'deployment'],
  },
  {
    endpoint: '/system/infrastructure/components/postgres', module: 'Infrastructure City',
    schema: InfraComponentDetailSchema, consumer: null,
    reads: [],
  },

  // ── Data Vault ──
  {
    endpoint: '/system/fabric/history/health', module: 'Data Vault',
    schema: VaultHistoryHealthSchema, consumer: 'public/data-vault/data-vault.js',
    reads: ['window', 'writer', 'retention'],
  },
  {
    endpoint: '/system/fabric/history/stats', module: 'Data Vault',
    schema: VaultStatsSchema, consumer: 'public/data-vault/data-vault.js',
    reads: ['sources'],
  },
  {
    endpoint: '/system/fabric/history', query: '?limit=2', module: 'Data Vault',
    schema: VaultHistoryQuerySchema, consumer: 'public/data-vault/data-vault.js',
    reads: [],
  },
  {
    endpoint: '/system/fabric/history/replay', query: '?limit=2', module: 'Data Vault',
    schema: VaultReplaySchema, consumer: 'public/data-vault/data-vault.js',
    reads: [],
  },
  {
    endpoint: '/system/fabric/history/entity-types', module: 'Data Vault',
    schema: VaultEntityTypesSchema, consumer: 'public/data-vault/data-vault.js',
    reads: ['entityTypes'],
  },
  {
    endpoint: '/system/fabric/sources', module: 'Data Vault / Live Data Flow',
    schema: FabricSourcesSchema, consumer: 'public/data-vault/data-vault.js',
    reads: [],
  },

  // ── Source Core ──
  {
    endpoint: '/system/sources', module: 'Source Core',
    schema: SourceRegistrySchema, consumer: 'public/source-core/source-core.js',
    reads: ['state', 'sources', 'counts', 'generatedAt', 'measuredAt'],
  },
  {
    endpoint: '/system/sources/health', module: 'Source Core',
    schema: SourceHealthSchema, consumer: 'public/source-core/source-core.js',
    reads: ['overall'],
  },
  {
    endpoint: '/system/sources/flow', module: 'Source Core',
    schema: SourceFlowSchema, consumer: 'public/source-core/source-core.js',
    reads: ['origins', 'intake', 'validation', 'counts'],
  },
  {
    endpoint: '/system/sources/fabric:users', module: 'Source Core',
    schema: SourceDetailSchema, consumer: null,
    reads: [],
  },
  {
    endpoint: '/system/sources/fabric:users/consumers', module: 'Source Core',
    schema: SourceConsumersSchema, consumer: 'public/source-core/source-core.js',
    reads: ['impact'],
  },
  {
    endpoint: '/system/sources/fabric:users/lineage', module: 'Source Core',
    schema: SourceLineageSchema, consumer: 'public/source-core/source-core.js',
    reads: ['stages'],
  },

  // ── SYSTEM ──
  {
    endpoint: '/system/overview', module: 'SYSTEM',
    schema: SystemOverviewSchema, consumer: 'public/system/system.js',
    reads: [],
  },

  // ── Cybersecurity Command Center ──
  {
    endpoint: '/system/cybersecurity', module: 'Cybersecurity',
    schema: CommandCenterSchema, consumer: 'public/cybersecurity/cybersecurity.js',
    reads: ['state', 'reason', 'measuredAt', 'instance', 'posture', 'groups', 'domains', 'areas',
      'lifecycle', 'boundaries', 'rls', 'events', 'unassignedRouters'],
  },
  {
    endpoint: '/system/cybersecurity/domains/rls', module: 'Cybersecurity',
    schema: SecDomainDetailSchema, consumer: 'public/cybersecurity/cybersecurity.js',
    reads: ['controlList', 'rowList', 'recentEvents', 'recentSignals'],
  },

  // ── Algorithms ──
  {
    endpoint: '/system/algorithms', module: 'Algorithms',
    schema: AlgorithmsOverviewSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['state', 'reason', 'measuredAt', 'loop', 'domains', 'algorithms', 'guarantees', 'totals', 'monitoring'],
  },
  {
    endpoint: '/system/algorithms/xg', module: 'Algorithms',
    schema: AlgDetailSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['summary', 'usedBy', 'inputs', 'outputs', 'dependsOn', 'source', 'fingerprint', 'approval',
      'versions', 'tests', 'notSimulatedBecause', 'scenarios'],
  },
  {
    endpoint: '/system/algorithms/monitoring', module: 'Algorithms',
    schema: AlgorithmsMonitoringSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['state', 'reason', 'measuredAt', 'thresholds', 'coverage', 'states', 'totals', 'runtime', 'store', 'writePath', 'loop', 'algorithms'],
  },
  {
    endpoint: '/system/algorithms/medical-risk/monitoring', module: 'Algorithms',
    schema: AlgMonitoringDetailSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['storeState', 'coverage', 'fingerprint', 'counts', 'firstSeenAt', 'lastFailureAt', 'lastFailureKind',
      'latency', 'distribution', 'quality', 'freshness', 'bySource', 'fingerprintsSeen', 'daily', 'checks', 'findingList'],
  },
  {
    endpoint: '/system/algorithms/learning', module: 'Algorithms',
    schema: AlgorithmsLearningSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['evidence', 'notice', 'measuredAt', 'realWorld', 'rules', 'limits', 'generator', 'scenarios', 'counts', 'algorithms'],
  },
  {
    endpoint: '/system/algorithms/xg/learning', module: 'Algorithms',
    schema: AlgLearningDetailSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['status', 'reason', 'derivedFrom', 'evidence', 'notice', 'realWorld', 'synthetic', 'servedFromCache'],
  },
  {
    endpoint: '/system/algorithms/candidates', module: 'Algorithms',
    schema: AlgorithmsCandidatesSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['state', 'reason', 'evidence', 'production', 'notice', 'generatedAt', 'spec', 'methodChecks', 'counts', 'candidates'],
  },
  {
    endpoint: '/system/algorithms/releases', module: 'Algorithms',
    schema: AlgorithmsReleasesSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['build', 'deploy', 'algorithms', 'totals'],
  },
  {
    endpoint: '/system/algorithms/candidates/xg-v1.1', module: 'Algorithms',
    schema: AlgCandidateDetailSchema, consumer: 'public/algorithms/algorithms.js',
    reads: ['stage', 'gate', 'deployable', 'test', 'freshness', 'staleReasons', 'path', 'dependants', 'approvalNeeds', 'entry', 'methodChecks', 'spec', 'notice'],
  },

  // ── Design System Control ──
  {
    endpoint: '/system/design-system', module: 'Design System Control',
    schema: DesignSystemOverviewSchema, consumer: 'public/design-system/design-system.js',
    reads: ['state', 'reason', 'build', 'generator', 'sources', 'overview', 'layers'],
  },
  {
    endpoint: '/system/design-system/tokens', module: 'Design System Control',
    schema: DesignSystemTokensSchema, consumer: 'public/design-system/design-system.js',
    reads: ['state', 'reason', 'tokens', 'layers', 'contrast'],
  },
  {
    endpoint: '/system/design-system/graph', module: 'Design System Control',
    schema: DesignSystemGraphIndexSchema, consumer: 'public/design-system/explorer.js',
    reads: ['state', 'reason', 'sources', 'views'],
  },
  {
    endpoint: '/system/design-system/graph', query: '?view=token-architecture', module: 'Design System Control',
    schema: DesignSystemGraphViewSchema, consumer: 'public/design-system/explorer.js',
    reads: ['state', 'reason', 'sources', 'view'],
  },
  {
    endpoint: '/system/design-system/components', module: 'Design System Control',
    schema: DesignSystemComponentsIndexSchema, consumer: 'public/design-system/components.js',
    reads: ['state', 'reason', 'sources', 'taxonomy', 'coverage', 'components'],
  },
  {
    endpoint: '/system/design-system/components', query: '?id=lg-chip', module: 'Design System Control',
    schema: DesignSystemComponentDetailSchema, consumer: 'public/design-system/components.js',
    reads: ['state', 'reason', 'sources', 'component'],
  },
  {
    endpoint: '/system/design-system/components/preview', module: 'Design System Control',
    schema: DesignSystemPreviewsIndexSchema, consumer: 'public/design-system/lab.js',
    reads: ['state', 'reason', 'policy', 'coverage', 'availability', 'components'],
  },
  {
    endpoint: '/system/design-system/components/preview', query: '?id=lg-chip', module: 'Design System Control',
    schema: DesignSystemPreviewDetailSchema, consumer: 'public/design-system/lab.js',
    reads: ['state', 'reason', 'sources', 'component'],
  },

  // ── Familista Neural Digital Twin ──
  {
    endpoint: '/system/neural-twin', module: 'Neural Digital Twin',
    schema: NeuralTwinGraphSchema, consumer: 'public/neural-twin/neural-twin.js',
    reads: ['schemaVersion', 'provenance', 'counts', 'nodes', 'edges', 'discrepancies', 'commit'],
  },
  // ── Familista Architecture View ──
  {
    endpoint: '/system/architecture', module: 'Architecture View',
    schema: ArchitectureViewSchema, consumer: 'public/architecture-view/architecture-view.js',
    reads: ['schemaVersion', 'source', 'bands', 'counts', 'nodes', 'edges', 'discrepancies', 'commit'],
  },
  {
    // The room holds the whole view and derives a node's detail from it, so no screen calls this yet: its shape is
    // pinned for the API's own callers, as Infrastructure City's component detail is.
    endpoint: '/system/architecture/nodes/component:postgres', module: 'Architecture View',
    schema: ArchitectureNodeDetailSchema, consumer: null,
    reads: [],
  },
  // ── Familista System Updates ──
  {
    endpoint: '/system/updates', module: 'System Updates',
    schema: SystemUpdatesViewSchema, consumer: 'public/system-updates/system-updates.js',
    reads: ['measuredAt', 'mode', 'running', 'deployPath', 'ci', 'provider', 'changes', 'approvals', 'repository'],
  },
  // ── Familista Design Studio ──
  {
    endpoint: '/system/product-design/projects', module: 'Design Studio',
    schema: DesignProjectListSchema, consumer: 'public/product-design/product-design.js',
    reads: ['projects', 'truncated', 'limit'],
  },
  // ── The AI Agents Operations Room ──
  {
    endpoint: '/system/agents', module: 'AI Agents Operations Room',
    schema: AgentsRoomOverviewSchema, consumer: 'public/agents-room/agents-room.js',
    reads: ['environment', 'activation', 'killSwitch', 'registry', 'invariants', 'agents', 'emergencyStop'],
  },
  {
    endpoint: '/system/agents/stop', module: 'AI Agent Control',
    schema: AgentStopViewSchema, consumer: 'public/system/system.js',
    reads: ['status', 'cause', 'active', 'version', 'head', 'sync', 'agents'],
  },
  {
    endpoint: '/system/agents/runtime', module: 'AI Agents Operations Room',
    schema: AgentsRoomRuntimeSchema, consumer: 'public/agents-room/agents-room.js',
    reads: ['windowHours', 'registry', 'killSwitch', 'queue', 'agents', 'totals', 'failureSample', 'unavailable'],
  },
  {
    endpoint: '/system/agents/club.tactical', module: 'AI Agents Operations Room',
    schema: AgentsRoomDetailSchema, consumer: 'public/agents-room/agents-room.js',
    reads: ['agent', 'autonomyCeiling', 'tools', 'outputs', 'issues'],
  },
  {
    endpoint: '/system/agents/orchestration', module: 'AI Agents Operations Room',
    schema: AgentsRoomOrchestrationSchema, consumer: 'public/agents-room/agents-room.js',
    reads: ['state', 'reason', 'notice', 'evidenceDigest', 'registry', 'agents', 'operations', 'runs'],
  },
  {
    endpoint: '/system/agents/office', module: 'AI Agents Office',
    schema: AgentsOfficeOverviewSchema, consumer: 'public/agents-room/office.js',
    reads: ['lab', 'capabilities', 'risks', 'departments', 'agents', 'loop', 'stop', 'work', 'engineering', 'recorded'],
  },
  {
    endpoint: '/system/agents/publications', module: 'AI Agents Operations Room',
    schema: AgentsRoomPublicationsSchema, consumer: 'public/agents-room/agents-room.js',
    reads: ['state', 'reason', 'notice', 'rule', 'record', 'checks', 'unapproved', 'publications'],
  },
];

// ── the compile-time pin ─────────────────────────────────────────────────────
//
// Where an interface already exists in `src/`, the schema is not a second
// opinion about the same shape — it is the same shape, and `tsc` enforces it.
// Add a field to `InfraComponent` without adding it here and the build fails,
// which is the cheapest possible moment to find out.

import type {
  InfraComponent, InfraDistrict, InfraRelationship, InfraTechnology,
} from '../infra/infrastructure-registry.service';
import type {
  DesignSystemOverview, DesignSystemTokens, DesignToken, DesignLayer, ContrastPair, ManifestSource,
  DesignSystemGraphIndex, DesignSystemGraphView, GraphView, GraphViewSummary, GraphNode, GraphEdge, GraphSource,
  DesignSystemComponentsIndex, DesignSystemComponentDetail, ComponentRecord, ComponentSummary, ComponentsTaxonomy, ComponentsCoverage,
  DesignSystemPreviewsIndex, DesignSystemPreviewDetail, PreviewComponent, PreviewFixture,
} from '../design-system/types';
import type { Signal, Incident, InfraRule } from '../infra/infrastructure-health.service';
import type {
  PlatformSource, SourceControl, LineageStage, ImpactNode,
} from '../sources/source-registry.service';
import type {
  CommandCenterOverview, DomainDetail, DomainSummary, AreaView, StageView, RlsView, EventsOverview, PostureView,
} from '../cyber-defense/control-plane/control-plane.service';
import type { AlgorithmsOverview, AlgorithmSummary, AlgorithmDetail } from '../algorithms/algorithms.service';
import type { MonitoringOverview, MonitoringSummary, AlgorithmMonitoringDetail } from '../algorithms/monitoring';

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

/* eslint-disable @typescript-eslint/no-unused-vars */
const _component: Exact<z.infer<typeof InfraComponentSchema>, InfraComponent> = true;
const _district: Exact<z.infer<typeof InfraDistrictSchema>, InfraDistrict> = true;
const _relationship: Exact<z.infer<typeof InfraRelationshipSchema>, InfraRelationship> = true;
const _technology: Exact<z.infer<typeof InfraTechnologySchema>, InfraTechnology> = true;
const _signal: Exact<z.infer<typeof InfraSignalSchema>, Signal> = true;
const _incident: Exact<z.infer<typeof InfraIncidentSchema>, Incident> = true;
const _rule: Exact<z.infer<typeof InfraRuleSchema>, InfraRule> = true;
const _source: Exact<z.infer<typeof PlatformSourceSchema>, PlatformSource> = true;
const _control: Exact<z.infer<typeof SourceControlSchema>, SourceControl> = true;
const _stage: Exact<z.infer<typeof SourceLineageSchema>['stages'][number], LineageStage> = true;
const _impact: Exact<z.infer<typeof SourceConsumersSchema>['impact'][number], ImpactNode> = true;
const _ccOverview: Exact<z.infer<typeof CommandCenterSchema>, CommandCenterOverview> = true;
const _ccDomain: Exact<z.infer<typeof SecDomainSummarySchema>, DomainSummary> = true;
const _ccDetail: Exact<z.infer<typeof SecDomainDetailSchema>, DomainDetail> = true;
const _ccArea: Exact<z.infer<typeof SecAreaSchema>, AreaView> = true;
const _ccStage: Exact<z.infer<typeof SecStageSchema>, StageView> = true;
const _ccRls: Exact<z.infer<typeof SecRlsSchema>, RlsView> = true;
const _ccEvents: Exact<z.infer<typeof SecEventsOverviewSchema>, EventsOverview> = true;
const _ccPosture: Exact<z.infer<typeof SecPostureSchema>, PostureView> = true;
const _algOverview: Exact<z.infer<typeof AlgorithmsOverviewSchema>, AlgorithmsOverview> = true;
const _algSummary: Exact<z.infer<typeof AlgSummarySchema>, AlgorithmSummary> = true;
const _algDetail: Exact<z.infer<typeof AlgDetailSchema>, AlgorithmDetail> = true;
void [_algOverview, _algSummary, _algDetail];
const _monOverview: Exact<z.infer<typeof AlgorithmsMonitoringSchema>, MonitoringOverview> = true;
const _monSummary: Exact<z.infer<typeof AlgMonitoringSummarySchema>, MonitoringSummary> = true;
const _monDetail: Exact<z.infer<typeof AlgMonitoringDetailSchema>, AlgorithmMonitoringDetail> = true;
void [_monOverview, _monSummary, _monDetail];
import type { LearningOverview, LearningAlgorithmSummary, AlgorithmLearningDetail } from '../algorithms/learning';
import type { SyntheticEvaluation, SyntheticScenarioResult } from '../algorithms/learning-synthetic';
import type { Metrics as LearnMetrics } from '../algorithms/learning-stats';
const _learnOverview: Exact<z.infer<typeof AlgorithmsLearningSchema>, LearningOverview> = true;
const _learnSummary: Exact<z.infer<typeof AlgLearningSummarySchema>, LearningAlgorithmSummary> = true;
const _learnDetail: Exact<z.infer<typeof AlgLearningDetailSchema>, AlgorithmLearningDetail> = true;
const _learnRun: Exact<z.infer<typeof SyntheticEvaluationSchema>, SyntheticEvaluation> = true;
const _learnScenario: Exact<z.infer<typeof SyntheticScenarioResultSchema>, SyntheticScenarioResult> = true;
const _learnMetrics: Exact<z.infer<typeof LearnMetricsSchema>, LearnMetrics> = true;

import type { CandidatesOverview, CandidateSummary, CandidateDetail } from '../algorithms/candidates';
const _candOverview: Exact<z.infer<typeof AlgorithmsCandidatesSchema>, CandidatesOverview> = true;
const _candSummary: Exact<z.infer<typeof AlgCandidateSummarySchema>, CandidateSummary> = true;
const _candDetail: Exact<z.infer<typeof AlgCandidateDetailSchema>, CandidateDetail> = true;
void [_learnOverview, _learnSummary, _learnDetail, _learnRun, _learnScenario, _learnMetrics];
void [_candOverview, _candSummary, _candDetail];

import type { AlgorithmReleases, AlgorithmRelease, DossierSummary } from '../algorithms/release';
const _relOverview: Exact<z.infer<typeof AlgorithmsReleasesSchema>, AlgorithmReleases> = true;
const _relOne: Exact<z.infer<typeof AlgReleaseSchema>, AlgorithmRelease> = true;
const _relDossier: Exact<z.infer<typeof AlgDossierSummarySchema>, DossierSummary> = true;
void [_relOverview, _relOne, _relDossier];
const _dsOverview: Exact<z.infer<typeof DesignSystemOverviewSchema>, DesignSystemOverview> = true;
const _dsTokens: Exact<z.infer<typeof DesignSystemTokensSchema>, DesignSystemTokens> = true;
const _dsToken: Exact<z.infer<typeof DsTokenSchema>, DesignToken> = true;
const _dsLayer: Exact<z.infer<typeof DsLayerSchema>, DesignLayer> = true;
const _dsPair: Exact<z.infer<typeof DsContrastSchema>, ContrastPair> = true;
const _dsSource: Exact<z.infer<typeof DsSourceSchema>, ManifestSource> = true;
const _gIndex: Exact<z.infer<typeof DesignSystemGraphIndexSchema>, DesignSystemGraphIndex> = true;
const _gView: Exact<z.infer<typeof DesignSystemGraphViewSchema>, DesignSystemGraphView> = true;
const _gOne: Exact<z.infer<typeof GraphViewSchema>, GraphView> = true;
const _gSummary: Exact<z.infer<typeof GraphViewSummarySchema>, GraphViewSummary> = true;
const _gNode: Exact<z.infer<typeof GraphNodeSchema>, GraphNode> = true;
const _gEdge: Exact<z.infer<typeof GraphEdgeSchema>, GraphEdge> = true;
const _gSource: Exact<z.infer<typeof GraphSourceSchema>, GraphSource> = true;
void [_dsOverview, _dsTokens, _dsToken, _dsLayer, _dsPair, _dsSource];
void [_gIndex, _gView, _gOne, _gSummary, _gNode, _gEdge, _gSource];
import type { AgentRuntimeView } from '../platform/intelligence/agent-runtime';
const _agentRuntime: Exact<z.infer<typeof AgentsRoomRuntimeSchema>, AgentRuntimeView> = true;
void [_agentRuntime];
import type { StopView } from '../platform/intelligence/emergency-stop';
const _agentStop: Exact<z.infer<typeof AgentStopViewSchema>, StopView> = true;
void [_agentStop];
const _cIndex: Exact<z.infer<typeof DesignSystemComponentsIndexSchema>, DesignSystemComponentsIndex> = true;
const _cDetail: Exact<z.infer<typeof DesignSystemComponentDetailSchema>, DesignSystemComponentDetail> = true;
const _cRecord: Exact<z.infer<typeof ComponentRecordSchema>, ComponentRecord> = true;
const _cSummary: Exact<z.infer<typeof ComponentSummarySchema>, ComponentSummary> = true;
const _cTaxonomy: Exact<z.infer<typeof ComponentsTaxonomySchema>, ComponentsTaxonomy> = true;
const _cCoverage: Exact<z.infer<typeof ComponentsCoverageSchema>, ComponentsCoverage> = true;
void [_cIndex, _cDetail, _cRecord, _cSummary, _cTaxonomy, _cCoverage];
const _pIndex: Exact<z.infer<typeof DesignSystemPreviewsIndexSchema>, DesignSystemPreviewsIndex> = true;
const _pDetail: Exact<z.infer<typeof DesignSystemPreviewDetailSchema>, DesignSystemPreviewDetail> = true;
const _pComponent: Exact<z.infer<typeof PvComponentSchema>, PreviewComponent> = true;
const _pFixture: Exact<z.infer<typeof PvFixtureSchema>, PreviewFixture> = true;
void [_pIndex, _pDetail, _pComponent, _pFixture];
void [_component, _district, _relationship, _technology, _signal, _incident, _rule,
  _source, _control, _stage, _impact,
  _ccOverview, _ccDomain, _ccDetail, _ccArea, _ccStage, _ccRls, _ccEvents, _ccPosture];
import type { SystemUpdatesView } from '../platform/system-updates/model';
const _systemUpdates: Exact<z.infer<typeof SystemUpdatesViewSchema>, SystemUpdatesView> = true;
void _systemUpdates;
import type { ArchitectureView, ArchNode, ArchEdge } from '../platform/architecture/view';
const _archView: Exact<z.infer<typeof ArchitectureViewSchema>, ArchitectureView & { commit: string | null }> = true;
const _archNode: Exact<z.infer<typeof ArchNodeSchema>, ArchNode> = true;
const _archEdge: Exact<z.infer<typeof ArchEdgeSchema>, ArchEdge> = true;
void [_archView, _archNode, _archEdge];

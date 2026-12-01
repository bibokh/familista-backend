// The Design Studio, as a Data Fabric producer
// ─────────────────────────────────────────────────────────────────────────────
// The studio's facts on the platform's one event path: a design created, a
// version saved, an approval decided, a design validated, a quotation asked
// for, an agent's analysis finished, the catalogue changed. Each is emitted
// AFTER its write commits (publishFabricEventDetached never throws at the
// caller), stored in the fabric's history like every other lane, and read back
// by the studio's analytics (src/platform/product-design/analytics.service.ts)
// as recorded usage, kept apart from the historical counts the tables hold.
//
// WHAT A DESIGN EVENT MAY CARRY
//
// Ids, closed tokens and counts. Never a design document, a design's or a
// person's name, a roster entry, an address or a price. The workspace a fact
// belongs to is told by its scope: a club's events carry the club (subject
// CLUB), a creator's carry no club and the subject USER with no id, the
// platform's carry the subject PLATFORM.
import { z } from 'zod';
import { registerFabricEvent } from '../registry/event-registry';
import { registerFabricSchema } from '../registry/schema-registry';
import { registerFabricSource } from '../registry/source-registry';
import { publishFabricEventDetached } from '../registry/publisher';

export const DESIGN_SOURCE_ID = 'design';

/** The studio's event types, in the order the analytics reads them. */
export const DESIGN_EVENT_TYPES = Object.freeze([
  'design.project.created', 'design.revision.saved', 'design.approval.decided', 'design.validation.completed',
  'design.manufacturing.requested', 'design.agent.completed', 'design.catalogue.changed',
] as const);
export type DesignEventType = (typeof DESIGN_EVENT_TYPES)[number];

const token = z.string().min(1).max(64).regex(/^[A-Za-z0-9_.@-]+$/);
const count = z.number().int().min(0).max(1_000_000);

const SPECS: Record<DesignEventType, { describes: string; schema: z.ZodTypeAny }> = {
  'design.project.created': {
    describes: 'A design was created in a workspace, from a released template',
    schema: z.object({ template: token, origin: token }).strict(),
  },
  'design.revision.saved': {
    describes: 'A new version of a design was saved (or restored)',
    schema: z.object({ kind: token, revision: count }).strict(),
  },
  'design.approval.decided': {
    describes: 'A design version was approved, or changes to it were requested',
    schema: z.object({ decision: z.enum(['APPROVED', 'CHANGES_REQUESTED']) }).strict(),
  },
  'design.validation.completed': {
    describes: 'A design was validated against its template’s print rules',
    schema: z.object({ verdict: z.enum(['ready', 'warnings', 'blocked']), blockers: count, warnings: count }).strict(),
  },
  'design.manufacturing.requested': {
    describes: 'A workspace asked for a manufacturing quotation (brokered by the Platform Owner; no supplier is contacted)',
    schema: z.object({ sets: count, forms: count }).strict(),
  },
  'design.agent.completed': {
    describes: 'One of the Design Studio’s agents finished an analysis through the agent runtime',
    schema: z.object({ agent: token, outcome: z.enum(['SUCCESS', 'FAILED']), findings: count }).strict(),
  },
  'design.catalogue.changed': {
    describes: 'The Platform Owner changed the catalogue: a material, a product’s settings or a workspace override',
    schema: z.object({ part: z.enum(['material', 'product', 'override']) }).strict(),
  },
};

export function registerDesignProducer(): void {
  registerFabricSource({
    id: DESIGN_SOURCE_ID, name: 'Design Studio', domain: 'design', icon: 'product', category: 'operations', order: 85,
    description: 'Designs, versions, approvals, validation, quotations, design agents and the catalogue',
    eventDomains: ['design'],
  });
  for (const type of DESIGN_EVENT_TYPES) {
    registerFabricEvent({ type, describes: SPECS[type].describes, classification: 'INTERNAL', source: DESIGN_SOURCE_ID, entityType: null, auditRelevant: false });
    registerFabricSchema({ eventType: type, version: 1, describes: SPECS[type].describes, schema: SPECS[type].schema });
  }
}

/** Whose fact it is: a club's, a creator's or the platform's. */
export type DesignEventScope = { kind: 'CLUB'; clubId: string } | { kind: 'PERSONAL' } | { kind: 'PLATFORM' };

/** Records one fact after its write committed. Never throws: an event that cannot be built is logged by the fabric. */
export function publishDesignEvent(type: DesignEventType, scope: DesignEventScope, payload: Record<string, unknown>, actorUserId?: string | null): void {
  publishFabricEventDetached({
    eventType: type,
    clubId: scope.kind === 'CLUB' ? scope.clubId : null,
    teamId: null,
    actorUserId: actorUserId ?? null,
    subjectType: scope.kind === 'CLUB' ? 'CLUB' : scope.kind === 'PLATFORM' ? 'PLATFORM' : 'USER',
    subjectId: scope.kind === 'CLUB' ? scope.clubId : null,
    sourceType: 'USER',
    payload,
  });
}

registerDesignProducer();

/** The event scope of a club's or a creator's tenant (platform/tenancy/tenant.ts). */
export function tenantEventScope(t: { kind: 'club'; clubId: string } | { kind: 'creator'; creatorId: string }): DesignEventScope {
  return t.kind === 'club' ? { kind: 'CLUB', clubId: t.clubId } : { kind: 'PERSONAL' };
}

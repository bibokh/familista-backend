// Events Center — HTTP handlers. Parse, call the service, answer { success, data }.
// No rule lives here: who may do what is decided in src/events-center/.

import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import * as catalogue from '../events-center/catalogue.service';
import * as entries from '../events-center/entries.service';
import * as manage from '../events-center/manage.service';
import * as control from '../events-center/control.service';
import * as design from '../events-center/design.service';
import type { EventActor } from '../events-center/support';
import {
  awardsSchema, createEventSchema, designSchema, listQuerySchema, manageListSchema, optionalReasonSchema, optionsQuerySchema,
  pageQuerySchema, publicationDecisionSchema, publicationRequestSchema, publishSchema, rangeQuerySchema, reasonSchema,
  registerSchema, resultsSchema, updateEventSchema,
} from '../events-center/schemas';

const idParam = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

function actorOf(req: Request): EventActor {
  const u = req.user;
  return {
    userId: u?.id ?? '',
    clubId: u?.clubId ?? null,
    role: u?.role ?? null,
    isPlatformOwner: u?.isPlatformOwner === true,
    ipAddress: req.ip ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
  };
}

type Handler = (req: Request, actor: EventActor) => Promise<unknown>;
function h(fn: Handler, status = 200) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await fn(req, actorOf(req));
      res.status(status).json({ success: true, data });
    } catch (err) { next(err); }
  };
}
const id = (req: Request, key = 'id') => idParam.parse(req.params[key]);

// ── Club: the catalogue ─────────────────────────────────────────────────────
export const list = h((req, a) => catalogue.listEvents(a, listQuerySchema.parse(req.query)));
export const calendar = h((req, a) => { const r = rangeQuerySchema.parse(req.query); return catalogue.calendar(a, r.from, r.to); });
export const upcoming = h((req, a) => catalogue.upcoming(a, z.coerce.number().int().min(1).max(10).default(4).parse(req.query.limit)));
export const detail = h((req, a) => catalogue.eventDetail(a, id(req)));
export const leaderboard = h((req, a) => catalogue.leaderboard(a, id(req)));
export const history = h((req, a) => { const q = pageQuerySchema.parse(req.query); return catalogue.history(a, q.page, q.pageSize); });
export const awards = h((req, a) => { const q = pageQuerySchema.parse(req.query); return catalogue.awards(a, q.page, q.pageSize); });

// ── Club: entering ──────────────────────────────────────────────────────────
export const options = h((req, a) => entries.options(a, id(req), optionsQuerySchema.parse(req.query).q));
export const register = h((req, a) => entries.register(a, id(req), registerSchema.parse(req.body ?? {})), 201);
export const withdraw = h((req, a) => entries.withdraw(a, id(req), id(req, 'regId'), optionalReasonSchema.parse(req.body ?? {}).reason));

// ── Organising (club administrators for their club; the Owner for any) ────
export const manageList = h((req, a) => manage.listOwn(a, manageListSchema.parse(req.query)));
export const manageGet = h((req, a) => manage.getManaged(a, id(req)));
export const create = h((req, a) => manage.createEvent(a, createEventSchema.parse(req.body ?? {})), 201);
export const update = h((req, a) => manage.updateEvent(a, id(req), updateEventSchema.parse(req.body ?? {})));
export const publish = h((req, a) => manage.publishEvent(a, id(req), publishSchema.parse(req.body ?? {}).publishAt));
export const cancel = h((req, a) => manage.cancelEvent(a, id(req), reasonSchema.parse(req.body ?? {}).reason));
export const complete = h((req, a) => manage.completeEvent(a, id(req)));
export const archive = h((req, a) => manage.archiveEvent(a, id(req)));
export const requestPublication = h((req, a) => manage.requestPublication(a, id(req), publicationRequestSchema.parse(req.body ?? {})));
export const participants = h((req, a) => manage.participants(a, id(req), pageQuerySchema.parse(req.query)));
export const results = h((req, a) => manage.recordResults(a, id(req), resultsSchema.parse(req.body ?? {}).entries));
export const issueAwards = h((req, a) => manage.issueAwards(a, id(req), awardsSchema.parse(req.body ?? {})));
export const declineEntry = h((req, a) => manage.declineEntry(a, id(req), id(req, 'regId'), reasonSchema.parse(req.body ?? {}).reason));

// ── The Owner's Global Events Control Center ────────────────────────────────
// The Owner is checked before the request is read: anyone else is refused (a write's refusal audited) whatever they
// sent, so a malformed body never answers 400 to a caller who may not ask at all. The services check again.
const target = (req: Request): string | null => { const r = idParam.safeParse(req.params.id); return r.success ? r.data : null; };
export const controlOverview = h((_req, a) => control.overview(a));
export const controlList = h(async (req, a) => { await control.ownerRead(a); return control.listAll(a, manageListSchema.parse(req.query)); });
export const controlApprovals = h((_req, a) => control.approvals(a));
export const controlDecide = h(async (req, a) => {
  await control.ownerWrite(a, 'publication-decision', target(req));
  const b = publicationDecisionSchema.parse(req.body ?? {});
  return control.decidePublication(a, id(req), b.decision, b.note);
});
export const controlTargets = h(async (req, a) => { await control.ownerRead(a); return control.targets(a, z.string().trim().max(80).optional().parse(req.query.q)); });
export const controlTeams = h(async (req, a) => {
  await control.ownerRead(a);
  return control.teamsOf(a, z.string().max(3500).optional().parse(req.query.clubIds)?.split(',').map((s) => idParam.parse(s)) ?? []);
});

// ── The platform's event design (Design System Control) ─────────────────────
// Read by any signed-in reader (it holds no club or personal data); changed by the Platform Owner alone.
export const designRead = h(() => design.readDesign());
export const designUpdate = h(async (req, a) => { await design.ownerDesignWrite(a); return design.updateDesign(a, designSchema.parse(req.body)); });

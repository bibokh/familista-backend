/**
 * Familista Design Studio — the HTTP handlers of the Platform Owner's rollout control (M8a), mounted by
 * src/routes/product-design.routes.ts behind authenticate and assertPlatformOwner.
 */
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { listRollout, setRollout, setRolloutDefault, type RolloutKey } from './rollout.service';
import { designOverview } from './overview.service';
import type { DesignActor } from './service';

const Setting = z.enum(['on', 'off', 'default']);
const RolloutBody = z.object({
  studio: Setting.optional(), teamKit: Setting.optional(), brandKit: Setting.optional(), manufacturing: Setting.optional(), reviews: Setting.optional(), assistant: Setting.optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Name at least one of studio, teamKit, brandKit, manufacturing, reviews, assistant' });
const ClubId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

function actorOf(req: Request): DesignActor {
  const ua = req.headers['user-agent'];
  return { userId: req.user?.id ?? '', ipAddress: req.ip ?? null, userAgent: typeof ua === 'string' ? ua.slice(0, 400) : null, correlationId: req.requestId ?? null };
}
function handler(work: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await work(req, res); } catch (err) { next(err); } };
}

const Page = z.object({ q: z.string().trim().max(80).optional(), offset: z.coerce.number().int().min(0).max(1_000_000).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });
export const readRollout = handler(async (req, res) => { res.json({ success: true, data: await listRollout(Page.parse(req.query ?? {})) }); });
export const changeRollout = handler(async (req, res) => {
  res.json({ success: true, data: await setRollout(actorOf(req), ClubId.parse(req.params.clubId), RolloutBody.parse(req.body ?? {})) });
});

/** Design System Control's Product Design Studio section: every club's studio, the catalogue, suppliers, plans, agents, governance. */
export const readOverview = handler(async (_req, res) => { res.json({ success: true, data: await designOverview() }); });

const DefaultKey = z.enum(['studio', 'teamKit', 'brandKit', 'manufacturing', 'reviews', 'assistant']);
const DefaultBody = z.object({ enabled: z.boolean() }).strict();
/** PUT /rollout-defaults/:key { enabled }: the platform default of one release key (Design System Control). */
export const changeRolloutDefault = handler(async (req, res) => {
  res.json({ success: true, data: { keys: await setRolloutDefault(actorOf(req), DefaultKey.parse(req.params.key) as RolloutKey, DefaultBody.parse(req.body ?? {}).enabled) } });
});

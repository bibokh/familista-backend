// Familista — Predictive controller (Phase G)

import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { predictAll, listPredictions } from '../intel/predictive.service';
import { sendSuccess } from '../utils/response';
import { BadRequestError } from '../utils/errors';
import { readablePredictionKinds } from '../security/biometric-telemetry';
import { teamsReadAsActing } from '../middleware/team-scope.middleware';

const KINDS = ['TACTICAL_COLLAPSE','INJURY_RISK','FATIGUE_TRAJECTORY','POSITIONING_DEGRADATION','MOMENTUM_SHIFT','SUBSTITUTION_WINDOW'] as const;

function zerr(err: z.ZodError): BadRequestError {
  return new BadRequestError(err.issues.map((e) => `${e.path.slice(1).join('.') || String(e.path[0] || 'body')}: ${e.message}`).join(', '));
}

const runSchema = z.object({
  body: z.object({
    dryRun: z.boolean().optional(),
  }),
});

export async function runPredictors(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = runSchema.safeParse({ body: req.body ?? {} });
    if (!parsed.success) throw zerr(parsed.error);
    const out = await predictAll(req.params.id, req.user!.clubId, { dryRun: parsed.data.body.dryRun });
    // Injury risk and fatigue trajectory are computed from medical status and
    // heart rate: returned only to a role that may read them (biometric-telemetry.ts).
    const readable = new Set<string>(readablePredictionKinds(req.user!.role, KINDS));
    const shown = out.filter((p) => readable.has(p.kind));
    return sendSuccess(res, shown, `${out.length} predictions generated`);
  } catch (err) { return next(err); }
}

const listSchema = z.object({
  query: z.object({
    matchId:  z.string().guid().optional(),
    playerId: z.string().guid().optional(),
    kind:     z.enum(KINDS).optional(),
    page:     z.coerce.number().int().min(1).max(10_000).optional(),
    limit:    z.coerce.number().int().min(1).max(200).optional(),
  }),
});

export async function listPredictionsCtl(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = listSchema.safeParse({ query: req.query });
    if (!parsed.success) throw zerr(parsed.error);
    const out = await listPredictions(req.user!.clubId, { ...parsed.data.query, readableKinds: readablePredictionKinds(req.user!.role, KINDS), teamIds: await teamsReadAsActing(req) });
    return sendSuccess(res, out);
  } catch (err) { return next(err); }
}

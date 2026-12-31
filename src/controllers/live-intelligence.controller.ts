// src/controllers/live-intelligence.controller.ts
// Phase 15 — Live Match Intelligence controller

import type { Request, Response, NextFunction } from 'express';
import { sendSuccess }  from '../utils/response';
import { PERFORMANCE_ROLES } from '../security/club-roles';
import { holdsForTeamsNamed } from '../security/role-reach';
import { lineupSight }  from '../security/match-lineup';
import * as svc         from '../live-intelligence/live-intelligence.service';

export async function getLiveIntelligence(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const all  = await svc.getLiveIntelligence(req.params['id']!, req.user!.clubId);
    const data = svc.withLineups(all, await lineupSight(req.user, req.params['id']!));
    sendSuccess(res, holdsForTeamsNamed(req, PERFORMANCE_ROLES) ? data : svc.withoutPlayerLoad(data));
  } catch (err) { next(err); }
}

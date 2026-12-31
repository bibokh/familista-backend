// src/controllers/tactical-ai.controller.ts
// Phase 13 — Tactical AI Engine

import type { Request, Response, NextFunction } from 'express';
import { sendSuccess }   from '../utils/response';
import { PERFORMANCE_ROLES } from '../security/club-roles';
import { holdsForTeamsNamed } from '../security/role-reach';
import { lineupSight }   from '../security/match-lineup';
import * as svc          from '../tactical/tactical-ai.service';

export async function getMatchAnalysis(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const { HOME } = await lineupSight(req.user, req.params['matchId']!);
    const data = await svc.analyzeMatch(req.params['matchId']!, req.user!.clubId, { withLineup: HOME.board });
    sendSuccess(res, data);
  } catch (err) { next(err); }
}

export async function getTeamAnalysis(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const raw   = req.query['matches'];
    const limit = Math.min(parseInt(typeof raw === 'string' ? raw : '5', 10) || 5, 10);
    const data  = await svc.analyzeTeam(req.params['teamId']!, req.user!.clubId, limit);
    // The team's tactics are for everybody assigned to it; who is overloaded is for the staff who act on it.
    sendSuccess(res, holdsForTeamsNamed(req, PERFORMANCE_ROLES) ? data : svc.withoutWorkload(data));
  } catch (err) { next(err); }
}

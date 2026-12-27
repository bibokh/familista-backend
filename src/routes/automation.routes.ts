// Familista — Automation + AI Agent routes (Phase B)
// Mounted under /api/v1/automation.

import { Router } from 'express';
import * as ctrl from '../controllers/automation.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { CLUB_STAFF } from '../security/club-roles';
import { requireAIRecordTeam, requireNamedRows } from '../middleware/team-scope.middleware';

const router = Router();

router.use(authenticate);
// The staff's own work: a player, a parent or a device reads none of it.
router.use(authorizeClub(CLUB_STAFF));
// A player, a match, a training session or a team named here is asked for with the caller's role for its team.
router.use(...requireNamedRows());

// ── Tasks (declarative recurring jobs) ───────────────────────────────────
router.get('/tasks',                  ctrl.listTasks);
router.post('/tasks',                 authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.createTask);
router.get('/tasks/:id',              ctrl.getTask);
router.patch('/tasks/:id',            authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.updateTask);
router.put('/tasks/:id',              authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.updateTask);
router.delete('/tasks/:id',           authorize('CLUB_ADMIN'),              ctrl.deleteTask);
router.post('/tasks/:id/trigger',     authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.triggerTask);
router.get('/tasks/:id/runs',         ctrl.listTaskRuns);

// ── AI agent jobs (single agentic invocation) ────────────────────────────
router.get('/agents/jobs',            ctrl.listAgentJobs);
router.post('/agents/jobs',           authorize('CLUB_ADMIN','HEAD_COACH','ANALYST','MEDICAL_STAFF'), ctrl.enqueueAgentJob);
router.get('/agents/jobs/:id',        requireAIRecordTeam('job'), ctrl.getAgentJob);
// Medical staff may cancel only a job that may hold medical data, and the
// other roles only one that does not (automation.service cancelAgentJob).
router.post('/agents/jobs/:id/cancel', authorize('CLUB_ADMIN','HEAD_COACH','MEDICAL_STAFF'), requireAIRecordTeam('job'), ctrl.cancelAgentJob);

export default router;

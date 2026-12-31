// Familista — the AI Agents Office API (Owner Control Plane, FLEAO L2, Lab only for work)
// ─────────────────────────────────────────────────────────────────────────────
// The office inside the Agents Operations Room: eighteen departments, seven of
// them staffed by platform agents that work in the Lab. Behind the SAME guard as
// the room, SYSTEM and CYBERSECURITY: the platform Owner only, never a club role,
// and no Club Workspace links here.
//
//   GET  /system/agents/office                     the organisation, the agents, the loop,
//                                                  every capability's status; in the Lab,
//                                                  the objectives, the decisions waiting,
//                                                  per-agent figures and cost; and the verified
//                                                  records of what Claude Code agents really ran
//   GET  /system/agents/office/objectives/:runId   one objective in full (Lab only)
//   POST /system/agents/office/objectives          the Owner sets an objective; the office
//                                                  runs it to the Owner's gate (Lab only)
//   POST /system/agents/office/objectives/:runId/results
//                                                  the Owner asks for the result of a check
//                                                  run they started by hand on GitHub; the
//                                                  reading is recorded (Lab only)
//   POST /system/agents/office/objectives/:runId/handoff
//                                                  the Owner hands off the brief they approved:
//                                                  one recorded text for a separate Claude Code
//                                                  session, which nothing here sends (Lab only)
//   POST /system/agents/office/objectives/:runId/followups
//                                                  the Owner asks what that hand-off's pull
//                                                  request amounts to; read from GitHub and
//                                                  recorded (Lab only)
//   POST /system/agents/office/decisions/:id       the Owner approves or rejects the
//                                                  consolidated report (Lab only)
//
// The five writes refuse with 409 outside the Lab (office/runner.ts assertOfficeLab),
// and the runner's agents are Lab identities that authorizeTool refuses anywhere else.
// Nothing here calls a model, spends money or acts outside the platform.

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { assertPlatformOwner } from '../platform/system.service';
import { prisma } from '../config/database';
import { BadRequestError } from '../utils/errors';
import { officeObjective, officeOverview } from '../platform/office/views';
import { decideObjective, followHandoff, handOffObjective, readObjectiveResult, startObjective } from '../platform/office/runner';
import { isDevelopmentKind, SETTABLE_KINDS, SUBJECT_REQUIRED } from '../platform/office/loop';

const router = Router();
router.use(authenticate);

type Authed = Request & { user?: { id?: string; clubId?: string; role?: string } };
const ownerOf = (req: Request): { userId: string } => ({ userId: (req as Authed).user?.id ?? '' });

router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const u = (req as Authed).user;
    await assertPlatformOwner({ userId: u?.id ?? '', clubId: u?.clubId ?? null, role: u?.role });
    res.setHeader('Cache-Control', 'no-store');
    next();
  } catch (err) { next(err); }
});

const line = z.string().trim().min(3).max(200);
export const objectiveSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).default(''),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']),
  /**
   * GENERAL plans new work; RELEASE_READINESS and AGENT_HEALTH review the platform as it is; WORK_ITEM and CI_TRIAGE
   * write a development brief for one issue or pull request (CI_TRIAGE without one: main). Absent: GENERAL.
   * A hand-off is not set here: it starts from an approved brief (POST …/handoff).
   */
  kind: z.enum(SETTABLE_KINDS).default('GENERAL'),
  /** The issue or pull request number a development task is about. Required for WORK_ITEM; refused for other kinds. */
  subject: z.number().int().min(1).max(9_999_999).optional(),
  deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'not a date'),
  successCriteria: z.array(line).min(1).max(10),
  constraints: z.array(line).max(10).default([]),
}).strict()
  .refine((o) => !SUBJECT_REQUIRED.includes(o.kind) || o.subject !== undefined, { message: 'A work item names its issue or pull request', path: ['subject'] })
  .refine((o) => o.subject === undefined || isDevelopmentKind(o.kind), { message: 'Only a development task names a subject', path: ['subject'] });

export const decisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().trim().max(500).optional(),
}).strict().refine((d) => d.decision === 'APPROVED' || (d.reason ?? '').length >= 3, { message: 'A rejection states its reason', path: ['reason'] });

/** Which prepared run; its commit, check and files come from the recorded brief, never from the caller. */
export const resultSchema = z.object({ requestId: z.string().regex(/^ofc-[0-9a-f]{12}$/) }).strict();

/** A hand-off and a follow-up take nothing from the caller but which objective: any field is refused. */
export const emptySchema = z.object({}).strict();

const RUN_ID = /^[0-9a-f-]{36}$/i;

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await officeOverview(prisma) });
  } catch (err) { next(err); }
});

router.get('/objectives/:runId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const runId = String(req.params.runId ?? '');
    if (!RUN_ID.test(runId)) throw new BadRequestError('Not an objective id');
    res.json({ success: true, data: await officeObjective(prisma, runId) });
  } catch (err) { next(err); }
});

router.post('/objectives', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = objectiveSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new BadRequestError(parsed.error.issues.some((i) => i.path[0] === 'subject')
        ? 'A work item names its issue or pull request number; only a development task names one'
        : 'An objective needs a title, a priority, a deadline (YYYY-MM-DD) and 1–10 success criteria');
    }
    const result = await startObjective(prisma, ownerOf(req), parsed.data);
    res.status(201).json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.post('/objectives/:runId/results', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const runId = String(req.params.runId ?? '');
    if (!RUN_ID.test(runId)) throw new BadRequestError('Not an objective id');
    const parsed = resultSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequestError('Not a prepared run\'s request id');
    res.json({ success: true, data: await readObjectiveResult(prisma, runId, parsed.data.requestId) });
  } catch (err) { next(err); }
});

router.post('/objectives/:runId/handoff', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const runId = String(req.params.runId ?? '');
    if (!RUN_ID.test(runId)) throw new BadRequestError('Not an objective id');
    if (!emptySchema.safeParse(req.body ?? {}).success) throw new BadRequestError('A hand-off takes no field: it is the brief as approved');
    res.status(201).json({ success: true, data: await handOffObjective(prisma, ownerOf(req), runId) });
  } catch (err) { next(err); }
});

router.post('/objectives/:runId/followups', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const runId = String(req.params.runId ?? '');
    if (!RUN_ID.test(runId)) throw new BadRequestError('Not an objective id');
    if (!emptySchema.safeParse(req.body ?? {}).success) throw new BadRequestError('A follow-up takes no field: the hand-off is the recorded one');
    res.json({ success: true, data: await followHandoff(prisma, runId) });
  } catch (err) { next(err); }
});

router.post('/decisions/:approvalId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const approvalId = String(req.params.approvalId ?? '');
    if (!RUN_ID.test(approvalId)) throw new BadRequestError('Not a decision id');
    const parsed = decisionSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw new BadRequestError('Approve, or reject with a reason');
    const result = await decideObjective(prisma, ownerOf(req), approvalId, parsed.data.decision, parsed.data.reason ?? null);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

export default router;

// SYSTEM — HTTP shim over platform/system.service.ts
//
// Every handler is platform-owner only, checked in the service as well as at
// the route. Nothing here is club-scoped, and nothing club-scoped belongs here.

import { Request, Response, NextFunction } from 'express';
import * as system from '../platform/system.service';
import { SYSTEM_MODULES } from '../platform/system-modules';
import { describeAuthority, diagnosePlatformAuthority } from '../platform/access-levels';
import { engageKillSwitch, releaseKillSwitch } from '../platform/intelligence/agents';
import {
  changeStop, recordStopRefusal, stopAuthoritative, stopView, validateChange, type StopChange,
} from '../platform/intelligence/emergency-stop';
import { defineFlag, listFlags, isEnabled, type FlagAudience } from '../platform/innovation/flags';
import { decideExperiment, registerExperiment, listExperiments, type ExperimentStatus } from '../platform/innovation/experiments';
import { currentEnvironment, type FamilistaEnvironment } from '../platform/environment';
import * as onboarding from '../platform/club-onboarding.service';
import * as lifecycle from '../platform/club-lifecycle.service';
import * as analytics from '../platform/analytics/service';
import { emailConfiguration, emailMetrics } from '../platform/email/service';
import { analyticsSignals } from '../platform/analytics/signals';
import { ANALYTICS_EVENTS } from '../platform/analytics/contracts';
import { publish } from '../platform/events/bus';
import { sendSuccess } from '../utils/response';
import { BadRequestError } from '../utils/errors';

function actorOf(req: Request): { userId: string; clubId: string | null; role?: string } {
  const u = req.user as unknown as { id?: string; role?: string; clubId?: string } | undefined;
  return { userId: u?.id ?? '', clubId: u?.clubId ?? null, role: u?.role };
}

/**
 * The same actor, plus the request metadata every platform-level write is
 * audited with: who, from where, and which request this was part of.
 */
function onboardingActorOf(req: Request): onboarding.OnboardingActor {
  return {
    ...actorOf(req),
    ipAddress: (req.headers['x-forwarded-for'] as string) ?? req.ip ?? null,
    userAgent: (req.headers['user-agent'] as string) ?? null,
    correlationId: (req.headers['x-correlation-id'] as string)
      ?? (req.headers['x-request-id'] as string) ?? null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Club onboarding — creating a club without becoming its owner
// ─────────────────────────────────────────────────────────────────────────────

/** The same actor an onboarding write is audited with, for a lifecycle write. */
function lifecycleActorOf(req: Request): lifecycle.LifecycleActor {
  return onboardingActorOf(req);
}

export async function createClub(req: Request, res: Response, next: NextFunction) {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const p = (b.president ?? {}) as Record<string, unknown>;
    const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

    const out = await onboarding.createClubWithPresidentInvite(onboardingActorOf(req), {
      name: String(b.name ?? ''),
      city: String(b.city ?? ''),
      shortName: str(b.shortName),
      country: str(b.country),
      timezone: str(b.timezone),
      defaultLocale: str(b.defaultLocale),
      contactEmail: str(b.contactEmail),
      websiteUrl: str(b.websiteUrl),
      president: {
        firstName: String(p.firstName ?? ''),
        lastName: String(p.lastName ?? ''),
        email: String(p.email ?? ''),
        message: str(p.message),
      },
    });
    return sendSuccess(res, out, out.idempotentHit ? 'That club and invitation already existed' : 'Club created', out.idempotentHit ? 200 : 201);
  } catch (err) { return next(err); }
}

// ─────────────────────────────────────────────────────────────────────────────
// Club lifecycle — the platform's, and nobody else's
// ─────────────────────────────────────────────────────────────────────────────
// Every handler below delegates to `club-lifecycle.service`, which asserts
// platform authority itself. That assertion is not repeated here and must not
// be removed there: these routes are on the SYSTEM router, which a club role
// cannot reach, and the service is the wall that holds if anything is ever
// mounted anywhere else.

/** The reason a change was made, when one was given. Optional, and bounded. */
function reasonOf(req: Request): string | null {
  const b = (req.body ?? {}) as Record<string, unknown>;
  return typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim() : null;
}

export async function deactivateClub(req: Request, res: Response, next: NextFunction) {
  try {
    const out = await lifecycle.deactivateClub(lifecycleActorOf(req), req.params.clubId, reasonOf(req));
    return sendSuccess(res, out, 'Club deactivated. Everything in it has been kept.');
  } catch (err) { return next(err); }
}

export async function reactivateClub(req: Request, res: Response, next: NextFunction) {
  try {
    const out = await lifecycle.reactivateClub(lifecycleActorOf(req), req.params.clubId, reasonOf(req));
    return sendSuccess(res, out, 'Club reactivated. It is back exactly as it was.');
  } catch (err) { return next(err); }
}

export async function archiveClub(req: Request, res: Response, next: NextFunction) {
  try {
    const out = await lifecycle.archiveClub(lifecycleActorOf(req), req.params.clubId, reasonOf(req));
    return sendSuccess(res, out, 'Club archived. Everything in it has been kept.');
  } catch (err) { return next(err); }
}

export async function restoreClub(req: Request, res: Response, next: NextFunction) {
  try {
    const out = await lifecycle.restoreClub(lifecycleActorOf(req), req.params.clubId, reasonOf(req));
    return sendSuccess(res, out, 'Club restored. It is back exactly as it was.');
  } catch (err) { return next(err); }
}

export async function clubLifecycle(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await lifecycle.clubLifecycleState(actorOf(req), req.params.clubId));
  } catch (err) { return next(err); }
}

export async function clubLifecycleHistory(req: Request, res: Response, next: NextFunction) {
  try {
    const limit = Number.parseInt(String(req.query.limit ?? ''), 10);
    return sendSuccess(res, {
      events: await lifecycle.clubLifecycleHistory(actorOf(req), req.params.clubId,
        { limit: Number.isFinite(limit) ? limit : undefined }),
    });
  } catch (err) { return next(err); }
}

/**
 * What would have to go with the club.
 *
 * Read before the confirmation dialog is drawn, so that the person confirming
 * an irreversible act is looking at what it costs rather than at a warning.
 */
export async function clubDependencies(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await lifecycle.clubDependencies(actorOf(req), req.params.clubId));
  } catch (err) { return next(err); }
}

export async function deleteClubForever(req: Request, res: Response, next: NextFunction) {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const out = await lifecycle.deleteClubForever(lifecycleActorOf(req), req.params.clubId, {
      name: typeof b.confirmName === 'string' ? b.confirmName : '',
    });
    return sendSuccess(res, out, 'Club permanently deleted');
  } catch (err) { return next(err); }
}

export async function clubSetup(req: Request, res: Response, next: NextFunction) {
  try {
    await system.assertPlatformOwner(actorOf(req));
    return sendSuccess(res, await onboarding.clubSetupState(req.params.clubId));
  } catch (err) { return next(err); }
}

export async function resendPresidentInvite(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await onboarding.resendPresidentInvite(onboardingActorOf(req), req.params.clubId),
      'A new invitation link was minted');
  } catch (err) { return next(err); }
}

export async function revokePresidentInvite(req: Request, res: Response, next: NextFunction) {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    return sendSuccess(res, await onboarding.revokePresidentInvite(onboardingActorOf(req), req.params.clubId, reason),
      'Invitation revoked');
  } catch (err) { return next(err); }
}

export async function replacePresidentInvite(req: Request, res: Response, next: NextFunction) {
  try {
    const p = (req.body?.president ?? {}) as Record<string, unknown>;
    const out = await onboarding.replacePresidentInvite(
      onboardingActorOf(req),
      req.params.clubId,
      {
        firstName: String(p.firstName ?? ''),
        lastName: String(p.lastName ?? ''),
        email: String(p.email ?? ''),
        message: typeof p.message === 'string' ? p.message : null,
      },
      typeof req.body?.reason === 'string' ? req.body.reason : undefined,
    );
    return sendSuccess(res, out, 'A different president was invited');
  } catch (err) { return next(err); }
}

/**
 * Who the caller is, in platform terms — and, when they are refused, why.
 *
 * The SYSTEM shell asks before drawing anything, so this is the one route on
 * the router that answers for a non-platform account. It says what that account
 * is and what is missing; it does not describe any other account, count
 * anything across the platform, or carry a credential. Being told "your account
 * has no platform assignment" is not a privilege — it is the only useful thing
 * a refused person can be told.
 */
export async function whoAmI(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    const [authority, diagnosis] = await Promise.all([
      describeAuthority(actor),
      diagnosePlatformAuthority(actor),
    ]);
    return sendSuccess(res, { ...authority, platformAuthority: diagnosis });
  } catch (err) { return next(err); }
}

export async function modules(req: Request, res: Response, next: NextFunction) {
  try {
    await system.assertPlatformOwner(actorOf(req));
    return sendSuccess(res, { modules: SYSTEM_MODULES });
  } catch (err) { return next(err); }
}

export async function overview(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.platformOverview(actorOf(req)));
  } catch (err) { return next(err); }
}

export async function clubs(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, { clubs: await system.listClubs(actorOf(req)) });
  } catch (err) { return next(err); }
}

export async function people(req: Request, res: Response, next: NextFunction) {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const clubId = typeof req.query.clubId === 'string' ? req.query.clubId : undefined;
    return sendSuccess(res, { people: await system.listPeople(actorOf(req), { search, clubId }) });
  } catch (err) { return next(err); }
}


// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

export async function approvals(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.approvalsSurface(actorOf(req)));
  } catch (err) { return next(err); }
}

// ─────────────────────────────────────────────────────────────────────────────
// Analytics — every read here is cross-club, and therefore the platform
// owner's alone. The service asserts that as well as the route.
// ─────────────────────────────────────────────────────────────────────────────

/** The filters a request may set. The environment defaults to PRODUCTION. */
function analyticsQuery(req: Request): analytics.AnalyticsQuery {
  const q = req.query as Record<string, string | undefined>;
  const env = (q.environment ?? '').toUpperCase();
  return {
    environment: (analytics.ANALYTICS_ENVIRONMENTS as string[]).includes(env)
      ? (env as never) : 'PRODUCTION',
    days: q.days ? Number(q.days) : undefined,
    clubId: q.clubId ?? null,
    module: q.module ?? null,
    role: q.role ?? null,
  };
}

export async function platformAnalytics(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    const q = analyticsQuery(req);
    const [active, rhythm, roles, clubs, retentionReport, activity] = await Promise.all([
      analytics.activeUsers(actor, q),
      analytics.usageRhythm(actor, q),
      analytics.roleUsage(actor, q),
      analytics.clubUsage(actor, q),
      analytics.retention(actor, q),
      analytics.platformActivity(actor, q),
    ]);
    return sendSuccess(res, {
      environments: analytics.ANALYTICS_ENVIRONMENTS,
      query: { environment: q.environment, days: q.days ?? 30 },
      active, rhythm, roles, clubs, retention: retentionReport, activity,
      policy: analytics.retentionPolicy(),
    });
  } catch (err) { return next(err); }
}

export async function productAnalytics(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    const q = analyticsQuery(req);
    const [modules, paths, activity] = await Promise.all([
      analytics.moduleUsage(actor, q),
      analytics.journeys(actor, q),
      analytics.platformActivity(actor, q),
    ]);
    return sendSuccess(res, {
      environments: analytics.ANALYTICS_ENVIRONMENTS,
      query: { environment: q.environment, days: q.days ?? 30 },
      events: ANALYTICS_EVENTS,
      modules, journeys: paths, activity,
      policy: analytics.retentionPolicy(),
    });
  } catch (err) { return next(err); }
}

/**
 * Email delivery, as an operator needs to see it.
 *
 * Configuration and counters. There is no field here a key could be in, and no
 * code path that reads one into this shape — it is returned to a screen, and a
 * screen is a place a secret must never reach.
 */
export async function email(req: Request, res: Response, next: NextFunction) {
  try {
    await system.assertPlatformOwner(actorOf(req));
    return sendSuccess(res, { configuration: emailConfiguration(), metrics: emailMetrics() });
  } catch (err) { return next(err); }
}

export async function signals(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    const [operational, usage] = await Promise.all([
      system.platformSignals(actor),
      // Deterministic thresholds over two windows, never a prediction. A
      // failure to compute them must not empty the operational feed.
      analyticsSignals('PRODUCTION').catch(() => []),
    ]);
    return sendSuccess(res, { signals: [...operational, ...usage] });
  } catch (err) { return next(err); }
}

export async function capabilities(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.controlSurface(actorOf(req)));
  } catch (err) { return next(err); }
}

export async function intelligence(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.intelligenceSurface(actorOf(req)));
  } catch (err) { return next(err); }
}

export async function innovation(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.innovationSurface(actorOf(req)));
  } catch (err) { return next(err); }
}

export async function governance(req: Request, res: Response, next: NextFunction) {
  try {
    const q = req.query as Record<string, string | undefined>;
    return sendSuccess(res, await system.governanceSurface(actorOf(req), {
      actorLevel: q.actorLevel as never,
      jurisdiction: q.jurisdiction,
      resource: q.resource,
      action: q.action as never,
      subjectIsMinor: q.subjectIsMinor === 'true',
      aiInvolved: q.aiInvolved === 'true',
      consentGiven: q.consentGiven === 'true',
    }));
  } catch (err) { return next(err); }
}

export async function security(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.securitySurface(actorOf(req)));
  } catch (err) { return next(err); }
}

export async function audit(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, await system.auditSurface(actorOf(req)));
  } catch (err) { return next(err); }
}

// ─────────────────────────────────────────────────────────────────────────────
// Controls
// ─────────────────────────────────────────────────────────────────────────────
//
// Each one asserts platform authority first, performs a real change, and
// publishes the event that records it. There are no decorative handlers here:
// a control that cannot act is declared NOT_AVAILABLE in the capability
// catalogue and has no endpoint at all.

const AUDIENCES = ['OWNER_ONLY', 'INTERNAL', 'SELECTED_USERS', 'SELECTED_CLUBS', 'PERCENTAGE_ROLLOUT', 'PUBLIC'];

/**
 * Run the Platform Owner check the handler names, and write a refusal to the
 * audit log when it fails (FLEAO L1): every attempt on the emergency stop
 * leaves evidence, the refused ones included. The check itself stays visible
 * in each handler, where the security inventory reads it.
 */
async function ownerOrRecordedRefusal(actor: ReturnType<typeof actorOf>, attempted: unknown, assertOwner: () => Promise<unknown>): Promise<void> {
  try {
    await assertOwner();
  } catch (err) {
    await recordStopRefusal({ userId: actor.userId || null }, attempted, 'NOT_PLATFORM_OWNER');
    throw err;
  }
}

/** The change, validated; an invalid one is recorded as refused before it is answered. */
async function stopChangeOf(actor: ReturnType<typeof actorOf>, body: unknown): Promise<StopChange> {
  try {
    return validateChange(body);
  } catch (err) {
    await recordStopRefusal({ userId: actor.userId || null }, body, 'INVALID_REQUEST');
    throw err;
  }
}

/**
 * Stop, or resume, autonomous AI actions across the platform: the global
 * "stop actions" emergency stop (FLEAO L1). In a server process it is durable
 * and shared by every process; only the Lab and tests, which never start the
 * stop, keep the in-memory switch. A release states its reason too.
 */
export async function killSwitch(req: Request, res: Response, next: NextFunction) {
  try {
    const engage = req.body?.engage !== false;
    const reason = String(req.body?.reason ?? '').trim();
    const attempted = { action: engage ? 'ENGAGE' : 'RELEASE', scope: 'global', strength: 'ACTIONS', reason };
    const actor = actorOf(req);
    await ownerOrRecordedRefusal(actor, attempted, () => system.assertPlatformOwner(actor));

    if (stopAuthoritative() || currentEnvironment() === 'PRODUCTION') {
      await changeStop({ userId: actor.userId }, await stopChangeOf(actor, attempted));
    } else {
      if (!reason) throw new BadRequestError('Say why: the reason is shown to anyone who finds an agent refused.');
      if (engage) engageKillSwitch(reason); else releaseKillSwitch();
    }
    publish({
      name: engage ? 'AIActionRefused' : 'AIActionExecuted',
      actor: { type: 'PLATFORM_OWNER', id: actor.userId },
      payload: { control: 'kill-switch', engaged: engage, reason },
    });
    return sendSuccess(res, await system.intelligenceSurface(actor),
      engage ? 'Autonomous AI actions stopped' : 'The stop is released. Stopped work stays stopped.');
  } catch (err) { return next(err); }
}

/**
 * FLEAO L1 — engage or release an emergency stop: global, for one agent or for
 * one loop; "stop actions" (writes refused) or "halt" (agents stop at their next
 * step). The Platform Owner only, a reason every time, one audit entry per
 * change and one per refusal. A release resumes nothing.
 */
export async function agentStop(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    await ownerOrRecordedRefusal(actor, req.body, () => system.assertPlatformOwner(actor));
    const change = await stopChangeOf(actor, req.body);
    const result = await changeStop({ userId: actor.userId }, change);
    publish({
      name: change.action === 'ENGAGE' ? 'AIActionRefused' : 'AIActionExecuted',
      actor: { type: 'PLATFORM_OWNER', id: actor.userId },
      payload: { control: 'emergency-stop', action: change.action, scope: change.scope, strength: change.strength ?? null, reason: change.reason },
    });
    return sendSuccess(res, { changed: result.changed, fenced: result.fenced, runningJobs: result.runningJobs, stop: stopView() },
      change.action === 'ENGAGE' ? 'Emergency stop engaged' : 'Emergency stop released. Stopped work stays stopped.');
  } catch (err) { return next(err); }
}

/**
 * Define or retarget a feature flag.
 *
 * The whole shape is sent every time rather than patched: a flag's audience and
 * its environments decide who sees an unfinished feature, and a partial update
 * that leaves one of them behind is exactly how an experiment escapes.
 */
export async function setFlag(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    await system.assertPlatformOwner(actor);
    const key = String(req.params.key ?? '').trim();
    if (!key) throw new BadRequestError('A flag key is required');

    const body = req.body ?? {};
    const audience = String(body.audience ?? 'OWNER_ONLY');
    if (!AUDIENCES.includes(audience)) throw new BadRequestError(`Unknown audience "${audience}"`);
    const environments = Array.isArray(body.environments) && body.environments.length
      ? (body.environments as FamilistaEnvironment[])
      : ([currentEnvironment()] as FamilistaEnvironment[]);

    defineFlag({
      key,
      description: typeof body.description === 'string' ? body.description : undefined,
      environments,
      audience: audience as FlagAudience,
      userIds: Array.isArray(body.userIds) ? body.userIds.map(String) : undefined,
      clubIds: Array.isArray(body.clubIds) ? body.clubIds.map(String) : undefined,
      percentage: typeof body.percentage === 'number' ? body.percentage : undefined,
      enabled: body.enabled !== false,
    });

    publish({
      name: 'FeatureFlagChanged',
      actor: { type: 'PLATFORM_OWNER', id: actor.userId },
      payload: { key, audience, environments, enabled: body.enabled !== false },
    });
    return sendSuccess(res, { flags: listFlags(), reachesOwner: isEnabled(key, { isPlatformOwner: true }) }, 'Flag updated');
  } catch (err) { return next(err); }
}

export async function createExperiment(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    await system.assertPlatformOwner(actor);
    const body = req.body ?? {};
    const title = String(body.title ?? '').trim();
    if (!title) throw new BadRequestError('An experiment needs a title');

    const record = registerExperiment({
      id: String(body.id ?? `exp-${Date.now()}`),
      flagKey: typeof body.flagKey === 'string' ? body.flagKey : null,
      title,
      hypothesis: String(body.hypothesis ?? ''),
      successMetrics: Array.isArray(body.successMetrics) ? body.successMetrics.map(String) : [],
      ownerUserId: actor.userId,
      modelVersions: Array.isArray(body.modelVersions) ? body.modelVersions.map(String) : undefined,
      costNote: typeof body.costNote === 'string' ? body.costNote : null,
    });
    publish({
      name: 'ExperimentStarted',
      actor: { type: 'PLATFORM_OWNER', id: actor.userId },
      payload: { experimentId: record.id, environment: record.environment },
    });
    return sendSuccess(res, { experiments: listExperiments() }, 'Experiment registered');
  } catch (err) { return next(err); }
}

export async function decideExperimentState(req: Request, res: Response, next: NextFunction) {
  try {
    const actor = actorOf(req);
    await system.assertPlatformOwner(actor);
    const id = String(req.params.id ?? '');
    const next_ = String(req.body?.status ?? '') as ExperimentStatus;
    const record = decideExperiment(id, next_, typeof req.body?.note === 'string' ? req.body.note : undefined);
    publish({
      name: 'ExperimentDecided',
      actor: { type: 'PLATFORM_OWNER', id: actor.userId },
      payload: { experimentId: id, status: record.status },
    });
    return sendSuccess(res, { experiments: listExperiments() }, `Experiment ${record.status.toLowerCase()}`);
  } catch (err) { return next(err); }
}

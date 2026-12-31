// Familista — Match Server-Sent Events (Phase E)
// ─────────────────────────────────────────────────────────────────────────
// SSE is the chosen protocol for the Live Intelligence panel.
//
// Why SSE over WS for this surface:
//   - One-way push (server → client) is exactly what we need here
//   - EventSource auto-reconnects on the client (no custom backoff)
//   - Plays nicely with Render's HTTP proxy and corporate firewalls
//   - We keep /ws/match (Phase C) for the bi-directional admin tooling
//
// Wire format (Express handler):
//   GET /api/v1/matches/:id/live?token=<JWT>
//   Content-Type: text/event-stream
//   Server emits: `event: <kind>\ndata: <json>\n\n`
//
//   Initial frames:
//     event: hello           — { matchId, userId, ts }
//     event: LIVE_STATE_UPDATE — TacticalState bootstrap
//   Periodic:
//     `: keepalive\n\n`       — every 25s, comment line (ignored by EventSource)
//   On every MatchChannel publish: the event as this subscriber's role may see it.
//
// Failure mode: SSE is best-effort. Any subscriber write failure
// disconnects this single client but cannot affect other subscribers.

import type { UserRole } from '@prisma/client';
import type { Request, Response } from 'express';
import { prisma } from '../config/database';
import { logger } from '../utils/logger';
import { assignmentsKey, verifySessionToken } from '../middleware/auth.middleware';
import { subscribe, subscriberCount, trainingTopic, MatchChannelEvent } from './match-channel';
import { getState } from './tactical-state';
import { endStream, watchSession } from './session-watch';
import { presentLiveEvent, presentTacticalState, type LiveView } from '../security/biometric-telemetry';
import type { HeldRole } from '../security/club-roles';
import { lineupSight, presentPicture } from '../security/match-lineup';
import { liveViewOf, mayWatchMatchLive, mayWatchTrainingLive } from './live-access';

const HEARTBEAT_MS = 25_000;

interface LiveViewerSession {
  userId: string;
  clubId: string | undefined;
  role: UserRole | undefined;
  holds?: string;
  clubAssignments?: HeldRole[];
  isPlatformOwner?: boolean;
  tokenVersion: number | null;
}

/**
 * Who is asking — either via req.user (mounted by authenticate middleware) or
 * via ?token= (browsers cannot set headers on EventSource). The same session
 * rule as every request: signature, active user and token version. Answers
 * the refusal itself and returns null.
 */
async function liveViewer(req: Request, res: Response): Promise<LiveViewerSession | null> {
  const reqUser = req.user;
  if (reqUser?.id) {
    return {
      userId: reqUser.id,
      clubId: reqUser.currentClubId ?? reqUser.clubId,
      role: reqUser.role,
      holds: reqUser.clubAssignments && assignmentsKey(reqUser.clubAssignments),
      clubAssignments: reqUser.clubAssignments,
      isPlatformOwner: reqUser.isPlatformOwner,
      tokenVersion: (req as Request & { sessionTokenVersion?: number | null }).sessionTokenVersion ?? null,
    };
  }
  const token = String(req.query.token ?? '');
  if (!token) {
    res.status(401).json({ error: 'missing token' });
    return null;
  }
  try {
    return await verifySessionToken(token);
  } catch (err) {
    const msg = (err as Error)?.message ?? '';
    const error = /deactivated/.test(msg) ? 'inactive user' : /Session ended/.test(msg) ? 'session ended' : 'invalid token';
    res.status(401).json({ error });
    return null;
  }
}

/** Answers the refusal itself when the gate says no or cannot answer; true when cleared. */
async function cleared(res: Response, label: string, gate: () => Promise<boolean>): Promise<boolean> {
  let allowed = false;
  try { allowed = await gate(); }
  catch (err) {
    logger.warn('[match-sse] access check failed', { label, err: (err as Error)?.message });
    res.status(500).json({ error: 'access check failed' });
    return false;
  }
  if (!allowed) { res.status(403).json({ error: 'forbidden' }); return false; }
  return true;
}

/**
 * The stream itself, once the viewer is cleared: hello, an optional bootstrap,
 * every channel event on `topic` as this viewer's role may see it, a heartbeat,
 * and the session watch (R1c).
 */
async function openLiveStream(
  req: Request, res: Response, viewer: LiveViewerSession,
  target: { topic: string; teamId: string | null; hello: Record<string, unknown>; bootstrap?: (role: LiveView['role']) => Promise<unknown> },
): Promise<void> {
  const { userId } = viewer;
  const view = liveViewOf(viewer, target.teamId);
  res.status(200);
  res.setHeader('Content-Type',  'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection',    'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');  // disable nginx buffering if present
  // Tell client to retry every 5s if the stream drops.
  res.write('retry: 5000\n\n');
  res.flushHeaders?.();

  // Hello frame. `ts` is the server clock, so a client can measure its offset.
  writeEvent(res, 'hello', { ...target.hello, userId, ts: new Date().toISOString() });

  if (target.bootstrap) {
    try { writeEvent(res, 'LIVE_STATE_UPDATE', await target.bootstrap(view.role)); }
    catch (err) { logger.warn('[match-sse] state bootstrap failed', { topic: target.topic, err: (err as Error).message }); }
  }

  const unsubscribe = subscribe(target.topic, (event: MatchChannelEvent) => {
    if (res.writableEnded) return;
    // Filtered for what this subscriber is for the topic's team: AI records by
    // the AI read policy, biometric telemetry by the field registry, the players'
    // load by the performance roles (biometric-telemetry.ts).
    const visible = presentLiveEvent(view, event);
    if (!visible) return;
    try { writeEvent(res, visible.kind, visible); }
    catch (err) { logger.warn('[match-sse] write failed', { topic: target.topic, err: (err as Error)?.message }); }
  });

  const heartbeat = setInterval(() => {
    if (res.writableEnded) return;
    try { res.write(`: keepalive ${Date.now()}\n\n`); } catch { /* ignore */ }
  }, HEARTBEAT_MS);

  // Held to the session it opened under for as long as it stays open (R1c).
  const unwatch = watchSession({
    userId, tokenVersion: viewer.tokenVersion, channel: 'match-sse', opened: viewer,
    close: () => endStream(res),
  });

  const teardown = () => {
    clearInterval(heartbeat);
    unsubscribe();
    unwatch();
    logger.info('[match-sse] disconnected', { topic: target.topic, userId, remaining: subscriberCount(target.topic) });
  };
  req.on('close', teardown);
  req.on('aborted', teardown);
  res.on('close', teardown);

  logger.info('[match-sse] connected', { topic: target.topic, userId, totalSubs: subscriberCount(target.topic) });
}

/** SSE handler — mounted at GET /api/v1/matches/:id/live */
export async function matchLiveSse(req: Request, res: Response): Promise<void> {
  const matchId = String(req.params.id || '').trim();
  if (!matchId) { res.status(400).json({ error: 'matchId required' }); return; }
  const viewer = await liveViewer(req, res);
  if (!viewer) return;

  // Tenant and team gate — the rule every request to this match meets (live-access.ts).
  const match = await prisma.match.findUnique({
    where:  { id: matchId },
    select: { id: true, clubId: true, teamId: true },
  });
  if (!match) { res.status(404).json({ error: 'Match not found' }); return; }
  if (!(await cleared(res, matchId, () => mayWatchMatchLive({ userId: viewer.userId, clubId: viewer.clubId, role: viewer.role }, match)))) return;

  await openLiveStream(req, res, viewer, {
    topic: matchId,
    teamId: match.teamId,
    hello: { matchId },
    // Bootstrap with current TacticalState — one bounded read, presented for this role and for what they are to the team.
    bootstrap: async (role) => presentPicture(await lineupSight(viewer, matchId), presentTacticalState(role, await getState(matchId, match.clubId))),
  });
}

/**
 * SSE handler — mounted at GET /api/v1/training/:trainingId/live
 *
 * The live telemetry of a training session: the device sessions filed against
 * it publish on its own topic (realtime-ingest.ts). The gate is the one every
 * request to the training session meets (live-access.ts). There is no tactical
 * state for training, so there is no bootstrap: what arrives is what is
 * measured, from the moment the stream opens.
 */
export async function trainingLiveSse(req: Request, res: Response): Promise<void> {
  const trainingSessionId = String(req.params.trainingId || '').trim();
  if (!trainingSessionId) { res.status(400).json({ error: 'trainingSessionId required' }); return; }
  const viewer = await liveViewer(req, res);
  if (!viewer) return;

  const session = await prisma.trainingSession.findUnique({
    where:  { id: trainingSessionId },
    select: { id: true, clubId: true, teamId: true },
  });
  if (!session) { res.status(404).json({ error: 'Training session not found' }); return; }
  if (!(await cleared(res, trainingSessionId, () => mayWatchTrainingLive({ userId: viewer.userId, clubId: viewer.clubId, role: viewer.role }, session)))) return;

  await openLiveStream(req, res, viewer, { topic: trainingTopic(trainingSessionId), teamId: session.teamId, hello: { trainingSessionId } });
}

function writeEvent(res: Response, kind: string, payload: unknown): void {
  // SSE wants \n-terminated lines and a blank line as the record separator.
  res.write(`event: ${kind}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

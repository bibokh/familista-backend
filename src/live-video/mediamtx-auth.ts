// Familista — who may do what on the media server
// ─────────────────────────────────────────────────────────────────────────
// MediaMTX asks this backend before every action (authMethod: http). The
// answer is decided here, from the path contract and the platform's own
// identities, so the media server holds no user list and no club rule of its
// own:
//
//   read      a current playback grant for exactly that session
//   publish   test  → only from the media host itself, with the test
//                     publisher's key; labelled TEST_PATTERN everywhere
//             cam-* → a camera registered to the session's club and not
//                     retired, proving its own key over the exact path
//   api, metrics, pprof → only from the media host itself
//   anything else → refused
//
// The session named by a path must exist and belong to the club the path
// names, so nothing can be published under an invented or foreign session.
// Every refusal is the same answer; the reason is for the server log only.

import { timingSafeEqual } from 'crypto';
import { prisma } from '../config/database';
import { resolveCredential, signingKeyOf, verifyDeviceHmac } from '../fabric/secrets/device-credentials';
import { LivePath, cameraIdOf, formatLivePath, parseLivePath } from './live-path';
import { grantCovers, readPlaybackToken } from './playback-token';

/** The body MediaMTX v1.x posts to authHTTPAddress. */
export interface MtxAuthRequest {
  ip?: string;
  user?: string;
  password?: string;
  token?: string;
  action?: string;
  path?: string;
  protocol?: string;
  query?: string;
}

export type MtxDecision =
  | { allow: true; as: string }
  | { allow: false; reason: string };

export const TEST_PUBLISHER = 'test-pattern';

const deny = (reason: string): MtxDecision => ({ allow: false, reason });

export function isLoopback(ip: unknown): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function sameSecret(supplied: unknown, expected: string | undefined): boolean {
  if (typeof supplied !== 'string' || !expected) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The message a camera signs to publish to `path`. Bound to the path, so a credential for one session opens no other. */
export const publishMessage = (path: string): string => `mediamtx-publish\0${path}`;

function tokenOf(req: MtxAuthRequest): string | null {
  if (req.token) return req.token;
  if (req.password) return req.password;
  if (req.query) {
    const t = new URLSearchParams(req.query).get('token');
    if (t) return t;
  }
  return null;
}

async function sessionClub(path: LivePath): Promise<string | null> {
  const where = { where: { id: path.sessionId }, select: { clubId: true } } as const;
  const row = path.kind === 'match'
    ? await prisma.match.findUnique(where)
    : await prisma.trainingSession.findUnique(where);
  return row?.clubId ?? null;
}

async function mayPublishCamera(path: LivePath, cameraId: string, req: MtxAuthRequest): Promise<MtxDecision> {
  if (req.user !== cameraId) return deny('camera user mismatch');
  const cam = await prisma.camera.findUnique({
    where: { id: cameraId },
    select: { id: true, clubId: true, status: true, secretRef: true, hmacSecret: true },
  });
  if (!cam || cam.clubId !== path.clubId) return deny('camera not in club');
  if (cam.status === 'RETIRED') return deny('camera retired');
  const key = signingKeyOf(await resolveCredential(cam));
  if (!key) return deny('camera has no key');
  if (!verifyDeviceHmac(key, publishMessage(formatLivePath(path)), req.password ?? '')) return deny('camera signature');
  return { allow: true, as: `camera:${cam.id}` };
}

export async function decideMediaMtx(req: MtxAuthRequest, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): Promise<MtxDecision> {
  const action = req.action;

  if (action === 'api' || action === 'metrics' || action === 'pprof') {
    return isLoopback(req.ip) ? { allow: true, as: 'media-host' } : deny('control from outside the media host');
  }

  if (action !== 'read' && action !== 'publish') return deny(`action ${String(action)} not offered`);

  const path = parseLivePath(req.path);
  if (!path) return deny('path outside the contract');

  if (action === 'read') {
    const grant = readPlaybackToken(tokenOf(req), now);
    if (!grant) return deny('no current playback grant');
    if (!grantCovers(grant, path)) return deny('grant is for another session');
    return { allow: true, as: `viewer:${grant.userId}` };
  }

  const club = await sessionClub(path);
  if (!club || club !== path.clubId) return deny('session not in club');

  if (path.feed === 'test') {
    if (!isLoopback(req.ip)) return deny('test pattern from outside the media host');
    if (req.user !== TEST_PUBLISHER || !sameSecret(req.password, env.LIVE_VIDEO_TEST_PUBLISH_KEY)) return deny('test publisher key');
    return { allow: true, as: TEST_PUBLISHER };
  }

  const cameraId = cameraIdOf(path.feed);
  return cameraId ? mayPublishCamera(path, cameraId, req) : deny('unknown feed');
}

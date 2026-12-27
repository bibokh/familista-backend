// Familista — Device authentication middleware (Phase C)
//
// Two flavours:
//   * requireDevice         — REJECTS unless caller presents a valid DEVICE JWT.
//   * acceptUserOrDevice    — accepts EITHER a user JWT (Authorization: Bearer …)
//                              OR a device JWT. Inspects the token's `kind` field
//                              to pick the right verification path.
//                              On success populates either req.user OR req.device
//                              and req.clubId.

import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { verifyDeviceToken, DeviceJwtPayload } from '../services/device-auth.service';
import { prisma } from '../config/database';
import { UnauthorizedError, ForbiddenError } from '../utils/errors';
import type { MembershipRole } from '@prisma/client';
import { verifyToken } from '../security/jwt-tokens';
import { attachSession, authorizeClub, type JwtPayload } from './auth.middleware';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      device?: DeviceJwtPayload;
    }
  }
}

function extractToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

/** A person's token here is held to exactly what `authenticate` holds it to. */
async function verifyUserToken(tok: string, req: Request): Promise<void> {
  let payload: JwtPayload;
  try { payload = verifyToken<JwtPayload>('access', tok); }
  catch { throw new UnauthorizedError('Invalid or expired token'); }
  await attachSession(req, payload);
}

async function verifyDeviceTokenAndAttach(tok: string, req: Request): Promise<void> {
  const payload = verifyDeviceToken(tok);
  const session = await prisma.deviceSession.findUnique({
    where: { id: payload.sub },
    select: { id: true, clubId: true, endedAt: true },
  });
  if (!session)                          throw new UnauthorizedError('Device session not found');
  if (session.endedAt)                   throw new ForbiddenError('Device session is closed');
  if (session.clubId !== payload.clubId) throw new ForbiddenError('Device session tenant mismatch');

  req.device = payload;
  req.clubId = payload.clubId;
}

export async function requireDevice(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const tok = extractToken(req);
    if (!tok) throw new UnauthorizedError('Device token required');
    await verifyDeviceTokenAndAttach(tok, req);
    next();
  } catch (err) { next(err); }
}

/** A device token writes as itself; a person needs one of these roles in the club they act in. */
export function authorizeClubOrDevice(roles: readonly MembershipRole[]) {
  const people = authorizeClub(roles);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.device && !req.user) return next();
    people(req, res, next);
  };
}

// User OR device. Detects the token type by decoding the payload first
// (cheap, no signature check) and then routes to the right verifier.
export async function acceptUserOrDevice(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (req.user) return next();                        // already authenticated upstream

    const tok = extractToken(req);
    if (!tok) throw new UnauthorizedError('Token required');

    // Peek at the payload to decide which verifier to use.
    let decoded: { kind?: string } | null = null;
    try { decoded = jwt.decode(tok) as { kind?: string } | null; } catch { /* ignore */ }
    if (decoded && decoded.kind === 'device') {
      await verifyDeviceTokenAndAttach(tok, req);
    } else {
      await verifyUserToken(tok, req);
    }
    next();
  } catch (err) { next(err); }
}

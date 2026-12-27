// Familista — Device sessions + sensor packets + device auth (Phase B + C)
// Mounted under /api/v1/devices.
//
// Three auth surfaces:
//   1. Handshake `/auth/token`           PUBLIC — secured by HMAC + clock skew.
//   2. Session lifecycle (/sessions/*)   USER JWT only.
//   3. Sensor packet ingest              USER JWT *or* DEVICE JWT.

import { Router, type Request, type RequestHandler } from 'express';
import * as ctrl        from '../controllers/device-session.controller';
import * as authCtrl    from '../controllers/device-auth.controller';
import * as gpsCtrl     from '../controllers/gps-status.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { acceptUserOrDevice, authorizeClubOrDevice } from '../middleware/device-auth.middleware';
import { requireNamedRows, requireRowTeamPrivate } from '../middleware/team-scope.middleware';
import { DEVICE_READING_ROLES, PERFORMANCE_ROLES, isDeviceAccount } from '../security/club-roles';

const router = Router();

/** Reading the club's devices and what they recorded: its staff, and the devices themselves. */
const reading = authorizeClub(DEVICE_READING_ROLES);

// A session recorded for a team is that team's, as its matches are: a person reads it, closes it and writes into it
// with their role for that team. The device a session names writes as itself, and a device account of the club sees
// which sessions there are, not what they recorded.
const sessionTeam = requireRowTeamPrivate('deviceSession', 'id');
const unless = (other: (req: Request) => boolean, gate: RequestHandler): RequestHandler => (req, res, next) => (other(req) ? next() : gate(req, res, next));
const sessionTeamOfPeople = unless((req) => !req.user, sessionTeam);

// ── 1. Public device handshake (NO auth middleware) ──────────────────────
router.post('/auth/token', authCtrl.issueToken);

// ── 3. Sensor packet ingest (user OR device JWT) ─────────────────────────
// Registered BEFORE the user-only block so requests carrying a device JWT
// are not rejected by `authenticate`. A device writes for the session its token
// names; a person writes only as the staff who work with that data.
const ingest = authorizeClubOrDevice(PERFORMANCE_ROLES);
router.post('/sessions/:id/packets',       acceptUserOrDevice, ingest, sessionTeamOfPeople, ctrl.ingestPacket);
router.post('/sessions/:id/packets/batch', acceptUserOrDevice, ingest, sessionTeamOfPeople, ctrl.ingestBatch);

// Phase E · Device-keyed alias — `/devices/:id/packet` mirrors the
// canonical `/devices/sessions/:id/packets` so wearables can use the
// shorter URL spec'd by the public device firmware API. The `:id`
// regex restricts matches to UUID-shaped strings so we never collide
// with the literal `/sessions/...` prefix.
router.post(
  '/:id([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/packet',
  acceptUserOrDevice,
  ingest,
  sessionTeamOfPeople,
  ctrl.ingestPacket,
);

// ── Phase 14: GPS fleet status (user auth, read-only) ────────────────────
router.get('/gps-status',                authenticate, reading, gpsCtrl.getFleetStatus);

// ── 2. User-authenticated session lifecycle ──────────────────────────────
router.get('/sessions',                  authenticate, reading, ctrl.listSessions);
router.post('/sessions',                 authenticate, authorize('CLUB_ADMIN','HEAD_COACH','MEDICAL_STAFF','ANALYST'), ...requireNamedRows(), ctrl.openSession);
router.get('/sessions/:id',              authenticate, reading, unless((req) => isDeviceAccount(req.user), sessionTeam), ctrl.getSession);
router.post('/sessions/:id/close',       authenticate, authorize('CLUB_ADMIN','HEAD_COACH','MEDICAL_STAFF','ANALYST'), sessionTeam, ctrl.closeSession);
router.get('/sessions/:id/packets',      authenticate, reading, sessionTeam, ctrl.listPackets);

export default router;

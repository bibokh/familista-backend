// Familista — Device sessions + sensor packets + device auth (Phase B + C)
// Mounted under /api/v1/devices.
//
// Three auth surfaces:
//   1. Handshake `/auth/token`           PUBLIC — secured by HMAC + clock skew.
//   2. Session lifecycle (/sessions/*)   USER JWT only.
//   3. Sensor packet ingest              USER JWT *or* DEVICE JWT.

import { Router } from 'express';
import * as ctrl        from '../controllers/device-session.controller';
import * as authCtrl    from '../controllers/device-auth.controller';
import * as gpsCtrl     from '../controllers/gps-status.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { acceptUserOrDevice, authorizeClubOrDevice } from '../middleware/device-auth.middleware';
import { requireRowTeamPrivate, requireTeamPrivate } from '../middleware/team-scope.middleware';
import { DEVICE_READING_ROLES, PERFORMANCE_ROLES } from '../security/club-roles';

const router = Router();

/** Reading the club's devices and what they recorded: its staff, and the devices themselves. */
const reading = authorizeClub(DEVICE_READING_ROLES);

// ── 1. Public device handshake (NO auth middleware) ──────────────────────
router.post('/auth/token', authCtrl.issueToken);

// ── 3. Sensor packet ingest (user OR device JWT) ─────────────────────────
// Registered BEFORE the user-only block so requests carrying a device JWT
// are not rejected by `authenticate`. A device writes for the session its token
// names; a person writes only as the staff who work with that data.
const ingest = authorizeClubOrDevice(PERFORMANCE_ROLES);
router.post('/sessions/:id/packets',       acceptUserOrDevice, ingest, ctrl.ingestPacket);
router.post('/sessions/:id/packets/batch', acceptUserOrDevice, ingest, ctrl.ingestBatch);

// Phase E · Device-keyed alias — `/devices/:id/packet` mirrors the
// canonical `/devices/sessions/:id/packets` so wearables can use the
// shorter URL spec'd by the public device firmware API. The `:id`
// regex restricts matches to UUID-shaped strings so we never collide
// with the literal `/sessions/...` prefix.
router.post(
  '/:id([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/packet',
  acceptUserOrDevice,
  ingest,
  ctrl.ingestPacket,
);

// ── Phase 14: GPS fleet status (user auth, read-only) ────────────────────
router.get('/gps-status',                authenticate, reading, gpsCtrl.getFleetStatus);

// ── 2. User-authenticated session lifecycle ──────────────────────────────
router.get('/sessions',                  authenticate, reading, ctrl.listSessions);
router.post('/sessions',                 authenticate, authorize('CLUB_ADMIN','HEAD_COACH','MEDICAL_STAFF','ANALYST'), requireTeamPrivate({ keys: ['teamId'] }), requireRowTeamPrivate('match', 'matchId'), ctrl.openSession);
router.get('/sessions/:id',              authenticate, reading, ctrl.getSession);
router.post('/sessions/:id/close',       authenticate, authorize('CLUB_ADMIN','HEAD_COACH','MEDICAL_STAFF','ANALYST'), requireRowTeamPrivate('deviceSession', 'id'), ctrl.closeSession);
router.get('/sessions/:id/packets',      authenticate, reading, ctrl.listPackets);

export default router;

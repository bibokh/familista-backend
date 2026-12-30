// Familista — Vision routes (Phase G)
// Mounted at /api/v1/vision.

import { Router } from 'express';
import * as ctrl from '../controllers/vision.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { DEVICE_READING_ROLES } from '../security/club-roles';
import { guardTeamScopedRouter, requireMatchTeamAccess } from '../middleware/team-scope.middleware';
import { tenantParam } from '../middleware/tenant-guard.middleware';

const router = Router();

/** The club's cameras: its staff, and the devices themselves. */
const reading = authorizeClub(DEVICE_READING_ROLES);

// Frame ingest is HMAC-signed (the camera's hmacSecret IS the auth).
// No user JWT required — registered BEFORE `authenticate`.
router.post('/cameras/:id/frame', ctrl.ingestFrame);

router.use(authenticate);

// Team scope, on every route of this router that names a team, a player or a
// match. A camera, a frame and a match's video belong to the team that plays it.
// Club membership opens the club's shell; working on the team opens what is
// inside it. Enforced by the same access service the Squad, Training, the
// Match Center and the Familista League already use — reading takes private
// sight of the team, writing takes an assignment to manage it, and a team,
// player or match id from another team or another club is refused with 403
// before the handler runs.
guardTeamScopedRouter(router);

// Multi-sport directory (public to authenticated users).
router.get('/sports', ctrl.listSportAdapters);

// Cameras
router.get('/cameras',                reading, ctrl.listCameras);
router.post('/cameras',               authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.registerCamera);
router.get('/cameras/:id',            tenantParam('camera'), reading, ctrl.getCamera);
router.post('/cameras/:id/retire',    tenantParam('camera'), authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.retireCamera);

// Calibration
router.get('/cameras/:id/calibration', tenantParam('camera'), reading, ctrl.getCalibration);
router.post('/cameras/:id/calibration', tenantParam('camera'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.applyCalibration);

// Frame log (read)
router.get('/matches/:id/frames', requireMatchTeamAccess(), ctrl.listFrames);

export default router;

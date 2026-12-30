// Familista — Phase K routes. Mounted at /api/v1/neuro.

import { Router } from 'express';
import * as ctrl from '../controllers/neuro.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { DEVICE_READING_ROLES, PERFORMANCE_ROLES } from '../security/club-roles';
import { requireNamedRows } from '../middleware/team-scope.middleware';
import { tenantParam } from '../middleware/tenant-guard.middleware';

const router = Router();

// HMAC-anchored event batch ingest — no JWT (the camera HMAC is the auth).
router.post('/streams/:id/event-batch', ctrl.ingestEventBatch);

router.use(authenticate);
// The club's equipment: its staff, and the devices themselves.
router.use(authorizeClub(DEVICE_READING_ROLES));
// The match filmed and the player measured are asked for with the caller's role for their team.
const named = requireNamedRows();

// Event streams
router.post('/streams',                  authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ...named, ctrl.openStream);
router.get('/streams',                   ctrl.listStreams);
router.post('/streams/:id/close',        tenantParam('eventCameraStream'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.closeStream);
router.get('/streams/:id/batches',       tenantParam('eventCameraStream'), ctrl.listBatches);
router.post('/streams/sync',             authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.registerSync);

// Camera rigs
router.post('/rigs',                                authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.createRig);
router.get('/rigs',                                 ctrl.listRigs);
router.get('/rigs/:id',                             tenantParam('cameraRig'), ctrl.getRig);
router.post('/rigs/:id/members',                    tenantParam('cameraRig'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.addRigMember);
router.delete('/rigs/:id/members/:memberId',        tenantParam('cameraRig'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.removeRigMember);
router.post('/rigs/:id/sync-sessions',              tenantParam('cameraRig'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ...named, ctrl.startSyncSession);
router.post('/rigs/sync-sessions/:sessionId/observations', tenantParam('cameraSyncSession', 'sessionId'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.recordObservation);

// Edge vision runtime
router.post('/runtimes',                       authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.provisionRuntime);
router.get('/runtimes',                        ctrl.listRuntimes);
router.post('/runtimes/:id/inference',         tenantParam('edgeVisionRuntime'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ...named, ctrl.recordInference);
router.post('/runtimes/:id/health',            tenantParam('edgeVisionRuntime'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.recordRuntimeHealth);

// Edge model manifests + versions
router.post('/models/manifests',               authorize('SUPER_ADMIN','CLUB_ADMIN'), ctrl.publishManifest);
router.post('/models/versions',                authorize('SUPER_ADMIN','CLUB_ADMIN'), ctrl.publishModelVersion);

// Tactical detectors
router.post('/matches/:id/detect/:kind',       tenantParam('match'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST','ASSISTANT_COACH'), ctrl.runTacticalDetector);

// Biomechanical patches
router.post('/biomech/:deviceId/packet',       tenantParam('device', 'deviceId'), authorizeClub(PERFORMANCE_ROLES), ...named, ctrl.ingestBiomech);
router.get('/biomech',                          authorizeClub(PERFORMANCE_ROLES), ...named, ctrl.listBiomech);

// Neuromorphic metric snapshot (pure-function utility)
router.post('/metrics/snapshot',               ctrl.metricsSnapshot);

export default router;

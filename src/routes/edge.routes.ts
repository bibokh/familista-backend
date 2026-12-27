// Familista — Edge compute routes (Phase J). Mounted at /api/v1/edge.

import { Router } from 'express';
import * as ctrl from '../controllers/edge.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { DEVICE_READING_ROLES } from '../security/club-roles';
import { tenantParam } from '../middleware/tenant-guard.middleware';

const router = Router();
router.use(authenticate);
// The club's equipment: its staff, and the devices themselves.
router.use(authorizeClub(DEVICE_READING_ROLES));

router.get('/nodes',                       ctrl.list);
router.post('/nodes',                      authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.register);
router.get('/nodes/:id',                   tenantParam('edgeNode'), ctrl.getOne);
router.post('/nodes/:id/retire',           tenantParam('edgeNode'), authorize('CLUB_ADMIN','HEAD_COACH'), ctrl.retire);
router.post('/nodes/:id/sync-window',      tenantParam('edgeNode'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.recordSync);
router.post('/nodes/:id/buffer',           tenantParam('edgeNode'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.recordBuffer);
router.post('/nodes/:id/inference',        tenantParam('edgeNode'), authorize('CLUB_ADMIN','HEAD_COACH','ANALYST'), ctrl.recordInference);

export default router;

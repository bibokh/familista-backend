// Familista — Phase J billing routes. Mounted at /api/v1/billing-j to
// avoid collision with the legacy /billing namespace from Phase A.

import { Router } from 'express';
import * as ctrl from '../controllers/billing-j.controller';
import { authenticate, authorize, authorizeClub } from '../middleware/auth.middleware';
import { FINANCE_ROLES } from '../security/club-roles';

const router = Router();
router.use(authenticate);

router.get('/tiers',                              ctrl.listTiers);
router.get('/account',                            authorizeClub(FINANCE_ROLES), ctrl.getAccount);
router.post('/account/plan',                      authorize('CLUB_ADMIN','SUPER_ADMIN'), ctrl.changePlan);
router.post('/account/cancel',                    authorize('CLUB_ADMIN','SUPER_ADMIN'), ctrl.cancelAccount);
router.get('/devices/:deviceId/plans',            authorizeClub(FINANCE_ROLES), ctrl.listDevicePlans);
router.post('/devices/plans',                     authorize('CLUB_ADMIN','SUPER_ADMIN'), ctrl.assignDevicePlan);
router.get('/usage',                              authorizeClub(FINANCE_ROLES), ctrl.listUsage);
router.get('/invoices',                           authorize('CLUB_ADMIN','SUPER_ADMIN','HEAD_COACH'), ctrl.listInvoiceDrafts);
router.post('/invoices',                          authorize('CLUB_ADMIN','SUPER_ADMIN'), ctrl.createInvoiceDraft);

export default router;

import { Router } from 'express';
import express from 'express';
import * as ctrl from '../controllers/billing.controller';
import { authenticate, authorizeClub } from '../middleware/auth.middleware';
import { FINANCE_ROLES } from '../security/club-roles';

const router = Router();

// Webhook must use raw body — mounted BEFORE json middleware in app
router.post(
  '/webhook',
  express.raw({ type: 'application/json' }),
  ctrl.handleWebhook
);

// Authenticated routes
router.get('/plans',        ctrl.getPlans);
router.get('/subscription', authenticate, ctrl.getSubscription);
// What the club pays is for the people who keep its money.
router.post('/checkout',    authenticate, authorizeClub(FINANCE_ROLES), ctrl.createCheckout);
router.post('/portal',      authenticate, authorizeClub(FINANCE_ROLES), ctrl.createPortal);

export default router;

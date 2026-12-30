// Familista — Home Dashboard routes
// Mounted at /api/v1/home

import { Router } from 'express';
import * as ctrl from '../controllers/home.controller';
import { authenticate, authorizeClub } from '../middleware/auth.middleware';
import { CLUB_STAFF } from '../security/club-roles';

const router = Router();

router.use(authenticate);

router.get('/dashboard', authorizeClub(CLUB_STAFF), ctrl.getDashboard);

export default router;

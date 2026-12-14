// Events Center — /api/v1/events
//
// Three audiences on one router, each checked by the service on every call:
//
//   any member of the club now open   the catalogue, an event, its standings;
//   the club's staff                  its entries, history and certificates;
//                                     entering and leaving (team coaches for
//                                     their teams, administrators for the club);
//   the organiser                     /manage — a club administrator for the
//                                     club's own events, the Platform Owner for
//                                     platform events and any other;
//   the Platform Owner                /control — the Global Events Control Center, and
//                                     /control/design — the platform's event design (Design System Control);
//   any signed-in reader              /design — that design, to draw with.
//
// `requireMembership()` is the door for the club routes (platform authority
// passes it); the services decide everything finer. Writes go through the
// app-wide origin check and rate limits like every other route.

import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { requireMembership } from '../middleware/tenant.middleware';
import * as ctrl from '../controllers/events.controller';

const router = Router();
router.use(authenticate);

// ── The Owner's control center (assertPlatformOwner in the service; refusals audited) ──
router.get('/control/overview', ctrl.controlOverview);
router.get('/control/events', ctrl.controlList);
router.get('/control/approvals', ctrl.controlApprovals);
router.post('/control/events/:id/publication', ctrl.controlDecide);
router.get('/control/targets', ctrl.controlTargets);
router.get('/control/teams', ctrl.controlTeams);
// The platform's event design: Design System Control writes it (assertPlatformOwner in the service; refusals audited).
router.put('/control/design', ctrl.designUpdate);

// ── Organising ──
router.get('/manage', requireMembership(), ctrl.manageList);
router.post('/manage', ctrl.create);
router.get('/manage/:id', ctrl.manageGet);
router.patch('/manage/:id', ctrl.update);
router.post('/manage/:id/publish', ctrl.publish);
router.post('/manage/:id/cancel', ctrl.cancel);
router.post('/manage/:id/complete', ctrl.complete);
router.post('/manage/:id/archive', ctrl.archive);
router.post('/manage/:id/publication-request', ctrl.requestPublication);
router.get('/manage/:id/participants', ctrl.participants);
router.put('/manage/:id/results', ctrl.results);
router.post('/manage/:id/awards', ctrl.issueAwards);
router.post('/manage/:id/entries/:regId/decline', ctrl.declineEntry);

// ── The platform's event design, read by every page that draws events (before /:id, which it would match) ──
router.get('/design', ctrl.designRead);

// ── The club's catalogue and entries ──
router.get('/', requireMembership(), ctrl.list);
router.get('/calendar', requireMembership(), ctrl.calendar);
router.get('/upcoming', requireMembership(), ctrl.upcoming);
router.get('/history', requireMembership(), ctrl.history);
router.get('/awards', requireMembership(), ctrl.awards);
router.get('/:id', requireMembership(), ctrl.detail);
router.get('/:id/leaderboard', requireMembership(), ctrl.leaderboard);
router.get('/:id/options', requireMembership(), ctrl.options);
router.post('/:id/registrations', requireMembership(), ctrl.register);
router.post('/:id/registrations/:regId/withdraw', requireMembership(), ctrl.withdraw);

export default router;

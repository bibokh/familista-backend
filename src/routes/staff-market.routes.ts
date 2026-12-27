// Familista — coaches & technical staff market routes
// ─────────────────────────────────────────────────────────────────────────────
// Reading the market is open to any authenticated club, exactly as the player
// market is: knowing who is available is not the same as being able to hire
// them. Everything that commits a club — an approach, a counter, an acceptance,
// a need, a record edit — is a recruitment action and takes the same
// club-operator tier the transfer routes use.

import { Router } from 'express';
import { MembershipRole } from '@prisma/client';
import { authenticate, authorizeClub } from '../middleware/auth.middleware';
import { CLUB_STAFF } from '../security/club-roles';
import { requireMembership } from '../middleware/tenant.middleware';
import { requireClubWideManage, requireActingClubMembership } from '../middleware/team-scope.middleware';
import { guardTeamScopedRouter } from '../middleware/team-scope.middleware';
import * as ctrl from '../controllers/staff-market.controller';

const router = Router();
router.use(authenticate);
// The staff's own work: a player, a parent or a device reads none of it.
router.use(authorizeClub(CLUB_STAFF));

// Team scope, on every route of this router that names a team, a player or a
// match. A team's staffing is that team's business.
// Club membership opens the club's shell; working on the team opens what is
// inside it. Enforced by the same access service the Squad, Training, the
// Match Center and the Familista League already use — reading takes private
// sight of the team, writing takes an assignment to manage it, and a team,
// player or match id from another team or another club is refused with 403
// before the handler runs.
guardTeamScopedRouter(router);

// Recruiting staff is the CLUB's decision, so it takes the club's authority and
// not a team's. This was `authorize(...)` on `User.role`, which says HEAD_COACH
// for anybody invited as one — so a coach scoped to a single team could open
// approaches to another club's staff, publish the club's recruitment needs,
// negotiate, and accept. The membership is what can tell a club's head coach
// from one team's, so the membership is what decides. Same pair as the transfer
// market: how senior, and whether it is club-wide.
const recruitGuard = [requireMembership(MembershipRole.HEAD_COACH), requireClubWideManage()];

// Shortlisting is not recruiting. Marking somebody the club is watching sends
// nothing out of the club: no approach, no offer, no message to the person, no
// money, and nothing he or his club can see. It is the coach's own note of
// interest, and the coach who scouts a team is the person who takes it — so it
// asks for the rank, and deliberately not for club-wide authority.
//
// Everything that FOLLOWS from an entry is club-wide and stays on
// recruitGuard: the recruitment stage and priority (PATCH below), the club's
// written note on a person, an approach, a counter, an acceptance, a need.
const shortlistGuard = [requireActingClubMembership(MembershipRole.HEAD_COACH)];

// ── the market ──────────────────────────────────────────────────────────────
router.get('/summary',                 ctrl.summary);
router.get('/discover',                ctrl.discover);
// Every club on the platform, so the filters populate themselves. Nothing in
// this module carries a list of clubs.
router.get('/clubs',                   ctrl.clubs);
router.get('/staff/:staffUserId',      ctrl.readStaff);

// Side by side, from the same projection a profile is read with.
router.get('/compare',                 ctrl.compare);

// ── this club's desk ────────────────────────────────────────────────────────
router.get('/my-staff',                ctrl.myStaff);
router.get('/activity',                ctrl.activity);

// ── the shortlist ───────────────────────────────────────────────────────────
// The club's own watchlist. Reading it is reading this club's desk; changing it
// is a recruitment action.
router.get('/shortlist',                      ctrl.readShortlist);
// What this club has written about somebody. Private to it.
router.put('/notes/:staffUserId',             recruitGuard, ctrl.saveClubNote);
router.put('/shortlist/:staffUserId',         shortlistGuard, ctrl.addToShortlist);
// Priority and recruitment stage — WATCHING through OFFER_SENT — are the club's
// pipeline, not one coach's list, so this one keeps the club-wide guard.
router.patch('/shortlist/:staffUserId',       recruitGuard, ctrl.setShortlistMeta);
router.delete('/shortlist/:staffUserId',      shortlistGuard, ctrl.removeFromShortlist);

// ── needs ───────────────────────────────────────────────────────────────────
router.get('/needs',                   ctrl.readNeeds);
router.post('/needs',                  recruitGuard, ctrl.createNeed);
router.delete('/needs/:needId',        recruitGuard, ctrl.closeNeed);

// ── recruitment ─────────────────────────────────────────────────────────────
router.post('/approaches',                       recruitGuard, ctrl.approach);
router.get('/approaches/:approachId',            ctrl.readApproach);
router.post('/approaches/:approachId/counter',   recruitGuard, ctrl.counter);
router.post('/approaches/:approachId/accept',    recruitGuard, ctrl.accept);
router.post('/approaches/:approachId/reject',    recruitGuard, ctrl.reject);
router.post('/approaches/:approachId/withdraw',  recruitGuard, ctrl.withdraw);
router.post('/approaches/:approachId/viewed',    ctrl.markViewed);
router.post('/approaches/:approachId/interview', recruitGuard, ctrl.invite);

// ── keeping the record ──────────────────────────────────────────────────────
// A club completes what it knows about its own staff. Nothing here invents a
// licence, a trophy or a season.
router.patch('/staff/:staffUserId',    recruitGuard, ctrl.upsertProfile);
// Gives a club's existing technical staff their professional record, from the
// memberships the platform already holds. Idempotent.
router.post('/bootstrap',              recruitGuard, ctrl.bootstrapStaff);
// A candidate the platform does not employ anywhere. One User, one profile, no
// membership — which is what a free agent is here.
router.post('/external',               recruitGuard, ctrl.addExternal);

export default router;

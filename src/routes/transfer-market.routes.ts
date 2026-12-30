// Familista — club-to-club transfer market routes
// ─────────────────────────────────────────────────────────────────────────────
// Visibility and mutation are deliberately different routes with different
// guards: any authenticated club may READ the market, only the owning club may
// list or delist, and only a club that does not own the listing may buy it.

import { Router } from 'express';
import { MembershipRole } from '@prisma/client';
import { authenticate, authorizeClub } from '../middleware/auth.middleware';
import { CLUB_STAFF, FINANCE_ROLES } from '../security/club-roles';
import { requireMembership } from '../middleware/tenant.middleware';
import { requireClubWideManage, requireActingClubMembership } from '../middleware/team-scope.middleware';
import * as ctrl from '../controllers/transfer-market.controller';

const router = Router();
router.use(authenticate);

// Who may trade on a club's behalf.
//
// This was `authorize('SUPER_ADMIN','CLUB_ADMIN','MANAGER','HEAD_COACH')` — a
// check on `User.role`, the account-level field. An invited head coach's
// account role IS HEAD_COACH, whatever their membership says, so a coach hired
// to run one team could list the club's players, bid at auction, publish to the
// open market, accept offers and rewrite contracts. Every one of those is the
// club's decision, and none of them was ever meant to follow from running a
// team. The interface stopped offering the module; that changed nothing about
// what the API answered, which is why this is the fix and that was not.
//
// Two questions, each asked by the mechanism that already exists to ask it:
//
//   requireMembership(HEAD_COACH)  — how senior, by membership rank. Keeps the
//                                    tier the module always had (owner, club
//                                    administrator, head coach) and keeps out
//                                    the assistant, the analyst, the scout,
//                                    the physio, the parent and the player.
//   requireClubWideManage()        — whether that authority is the CLUB's or
//                                    one team's. This is the half that was
//                                    missing, and the whole of the hole.
//
// A club-wide head coach still trades. A first-team head coach does not, and
// neither does an academy one. SUPER_ADMIN short-circuits both, so the platform
// owner can still lift a club's roster — the reason SUPER_ADMIN was added here
// in the first place.
const tradeGuard = [requireMembership(MembershipRole.HEAD_COACH), requireClubWideManage()];

// The club's own watchlist, and nothing beyond it. See the shortlist routes
// below for why this asks only how senior the membership is.
const shortlistGuard = [requireActingClubMembership(MembershipRole.HEAD_COACH)];

// The club's own desk: its balance, listings, offers, needs and watchlist. The
// people the club appoints read it; a player or a parent reads the market.
const deskGuard = [authorizeClub(CLUB_STAFF)];

// ── read: every authenticated club sees other clubs' active listings ─────────
router.get('/market',       ctrl.readMarket);
router.get('/my-listings',  deskGuard, ctrl.readOwnListings);
router.get('/balance',      deskGuard, ctrl.getBalance);
// What the club gives itself to spend is decided by the people who keep its accounts.
router.put('/budget',       authorizeClub(FINANCE_ROLES), ctrl.setBudget);

// ── write: owner-only ────────────────────────────────────────────────────────
router.post('/listings',              tradeGuard, ctrl.listPlayer);
router.delete('/listings/:listingId', tradeGuard, ctrl.delistPlayer);

// ── the roster as it stands, for a page opened before clubs entered their own 
router.post('/bootstrap', tradeGuard, ctrl.bootstrapRoster);

// ── auctions: real bids, held by the server ─────────────────────────────────
// Reading is open to every authenticated club — an auction is public. Listing,
// bidding and cancelling are trade actions, and each one resolves the acting
// club from the session rather than the request.
router.get('/auctions',                                     ctrl.readAuctions);
router.get('/auctions/:listingId',                          ctrl.readAuction);
router.post('/auctions',                        tradeGuard, ctrl.listAuction);
router.post('/auctions/:listingId/bids',        tradeGuard, ctrl.placeBid);
router.post('/auctions/:listingId/cancel',      tradeGuard, ctrl.cancelAuction);

// ── the open market: public to every eligible club ──────────────────────────
// Reading is open to the tier that may read the market — the board is public by
// definition. Publishing, extending and closing are the selling club's, and
// bidding goes through the auction engine's own route, unchanged.
router.get('/open-market',                                  ctrl.readOpenMarket);
router.get('/open-market/:listingId',                       ctrl.readOpenListing);
router.post('/open-market',                     tradeGuard, ctrl.publishToOpenMarket);
router.post('/open-market/:listingId/extend',   tradeGuard, ctrl.extendOpenListing);
router.post('/open-market/:listingId/close',    tradeGuard, ctrl.closeOpenListing);

// ── settlement: buyer-only, atomic, idempotent ───────────────────────────────
router.post('/listings/:listingId/purchase', tradeGuard, ctrl.purchase);

// ── club-to-club negotiation ────────────────────────────────────────────────
// Reading is scoped inside the service to the club's own side of things, so a
// club can only ever see negotiations it is part of. Writing is a trade action.
router.post('/interest',                        tradeGuard, ctrl.registerInterest);
router.patch('/interest/:interestId',           tradeGuard, ctrl.respondToInterest);

router.post('/offers',                          tradeGuard, ctrl.makeOffer);
router.get('/offers/activity',                              deskGuard, ctrl.readActivity);
router.get('/offers/player/:playerId',                      deskGuard, ctrl.readOffersForPlayer);
router.get('/offers/:offerId',                              deskGuard, ctrl.readOffer);
router.post('/offers/:offerId/accept',          tradeGuard, ctrl.acceptOffer);
router.post('/offers/:offerId/reject',          tradeGuard, ctrl.rejectOffer);
router.post('/offers/:offerId/withdraw',        tradeGuard, ctrl.withdrawOffer);
router.post('/offers/:offerId/counter',         tradeGuard, ctrl.counterOffer);
// The conversation itself, oldest offer first. Readable only by the two clubs
// in it — the service checks that before it reads anything.
router.get('/offers/:offerId/negotiation',                  deskGuard, ctrl.readNegotiation);

// Completed moves this club was part of, in or out.
router.get('/completed',                                    deskGuard, ctrl.readCompletedDeals);

// ── the market's activity ───────────────────────────────────────────────────
// The feed mixes what the market publishes with what this club is negotiating,
// and the service — not the caller — decides which events are which.
router.get('/feed',                                         ctrl.readMarketFeed);
// Where players actually went, market-wide.
router.get('/completed/market',                             ctrl.readMarketCompleted);

// ── scouting: finding a real player at another real club ────────────────────
// Discovery is a read, so every authenticated club may do it — the same tier
// that may read the market. What a result lets you DO is decided per player by
// the service, from what his own club actually did with him.
router.get('/discover',                                     ctrl.discover);
// The public view of one footballer. Deliberately NOT /players/:id, which stays
// own-club-only: this is the other question, with its own narrow projection.
router.get('/players/:playerId',                            ctrl.readPublicPlayer);

// ── contract renewal: keeping him, which is the fourth answer to selling ─────
// Reading his terms and rewriting them are both own-club actions, so both sit
// behind the same trade tier as listing him. The service resolves the acting
// club from the session and refuses a player another club owns. It asks nothing
// about which team he is in: the First Team and every age group renew here.
router.get('/players/:playerId/contract',        tradeGuard, ctrl.readPlayerContract);
router.post('/players/:playerId/contract/renew', tradeGuard, ctrl.renewPlayerContract);

// ── the club's own transfer desk ────────────────────────────────────────────
// One read replacing four. Scoped to the caller inside the service, so it can
// only ever describe the club whose session asked.
router.get('/my-club',                                      deskGuard, ctrl.readMyClub);

// ── shortlist: the club's own TransferTarget pipeline ───────────────────────
// Club-scoped inside the service on every call, so one club can neither read
// nor change another's list.
router.get('/shortlist',                                    deskGuard, ctrl.readShortlist);
// Shortlisting is not trading. Putting a player on the club's own list sends
// nothing out of the club — no bid, no offer, no approach, no money, and
// nothing his club can see — so it asks for the rank and deliberately not for
// club-wide authority: the coach who scouts is the person who keeps the list.
// Everything that follows from an entry — an offer, a bid, a signing, a
// published need — is club-wide and stays on tradeGuard.
router.post('/shortlist',                   shortlistGuard, ctrl.addToShortlist);
router.delete('/shortlist/:playerId',       shortlistGuard, ctrl.removeFromShortlist);

// ── recruitment needs: a club publishes what it is looking for ──────────────
router.get('/needs',                                        ctrl.readMarketNeeds);
router.get('/needs/mine',                                   deskGuard, ctrl.readOwnNeeds);
router.post('/needs',                           tradeGuard, ctrl.createNeed);
router.patch('/needs/:needId',                  tradeGuard, ctrl.updateNeed);
router.delete('/needs/:needId',                 tradeGuard, ctrl.deleteNeed);

// ── matching, and the owner taking his player to a club that wants one ──────
router.get('/matches/:playerId',                            ctrl.matchesForPlayer);
// The mirror: the clubs' needs are public, so any club may ask which of ITS
// OWN players fit one. The squad scored is always the caller's.
router.get('/needs/:needId/matches',                        ctrl.matchesForNeed);
router.post('/offer-to-clubs',                  tradeGuard, ctrl.offerPlayerToClubs);
// ── offered to clubs: the board, the desk, and managing a publication ────────
// The board is what other clubs wrote to this one, so the club's staff reads it:
// it is how they learn a player has been offered. Changing a publication is
// a trade action, and the service refuses a player this club does not own.
router.get('/offered-to-clubs',                             deskGuard, ctrl.readOfferedToClubs);
router.get('/offered-to-clubs/mine',                        deskGuard, ctrl.readMyOffersToClubs);
router.get('/offered-to-clubs/player/:playerId',            deskGuard, ctrl.readMyOfferForPlayer);
router.patch('/offer-to-clubs/:playerId',       tradeGuard, ctrl.updateOfferToClubs);
router.delete('/offer-to-clubs/:playerId',      tradeGuard, ctrl.withdrawOfferToClubs);
// Answering a published need with a player this club owns.
router.post('/offer-to-need',                   tradeGuard, ctrl.offerPlayerToNeed);

export default router;

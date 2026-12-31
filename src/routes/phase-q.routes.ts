// Familista — Phase Q Routes (Football Intelligence Core)
// Target: src/routes/phase-q.routes.ts
// Mounted at: /api/v1/phase-q
// ─────────────────────────────────────────────────────────────────────────────
// All routes require an authenticated session (JWT middleware upstream in app.ts).
// Club-scope isolation is enforced inside each service via actor.clubId checks.
//
// Domain layout:
//   /events          — Match Event Engine (record, batch ingest, list, delete)
//   /stats           — Player Statistics (per-match rebuild, season rollup, profile)
//   /workload        — Workload & Injury science (GPS ingest, ATL/CTL/TSB, injuries)
//   /video           — Video Intelligence (assets, clips, playlists, annotations)
//   /transfer        — Transfer Intelligence (scouting, market values, contracts)
//   /competitions    — Competition Engine (leagues, fixtures, standings)

import { Router } from 'express';
import * as C from '../controllers/phase-q.controller';
import { authenticate, authorizeClub } from '../middleware/auth.middleware';
import { requirePlayerTeamAccess, requireRowTeamManage, requireRowTeamPrivate, requireTeamPrivate } from '../middleware/team-scope.middleware';
import { tenantParam } from '../middleware/tenant-guard.middleware';

import {
  FINANCE_ROLES, MEDICAL_ROLES, PERFORMANCE_ROLES, RECRUITMENT_ROLES,
  TECHNICAL_ROLES, VALUATION_ROLES, VIDEO_PUBLISHING_ROLES,
} from '../security/club-roles';

const router = Router();

// Who may do what kind of work here (security/club-roles.ts). A route that
// changes something, or reads a medical, contract or recruitment record, names
// the roles whose work that is; the team gates below say for which team.
const medical = authorizeClub(MEDICAL_ROLES);
const finance = authorizeClub(FINANCE_ROLES);
const technical = authorizeClub(TECHNICAL_ROLES);
const performance = authorizeClub(PERFORMANCE_ROLES);
const publishing = authorizeClub(VIDEO_PUBLISHING_ROLES);
const recruitment = authorizeClub(RECRUITMENT_ROLES);
const valuation = authorizeClub(VALUATION_ROLES);

// A player's workload, his medical profile and his statistics are his team's
// private content. Every route here addressed by :playerId passes through the
// same gate the Squad does — reading takes private sight of his team, writing
// takes an assignment to manage it — so none of them can be reached with a
// player id belonging to a team the caller does not work on.
router.param('playerId', (req, res, next) => requirePlayerTeamAccess('playerId')(req, res, next));

// A route addressed by a match names two guards: another club's match is
// refused, and recorded, first; then the match's team decides.
const matchTeam = requireRowTeamPrivate('match', 'matchId');

// The same boundary for a route addressed by something else that belongs to a
// team in the same way: an injury record, a clip, a playlist.
router.param('injuryId', (req, res, next) => requireRowTeamPrivate('injury', 'injuryId')(req, res, next));
router.param('playlistId', (req, res, next) => requireRowTeamPrivate('videoPlaylist', 'playlistId')(req, res, next));
router.param('annotationId', (req, res, next) => requireRowTeamPrivate('videoAnnotation', 'annotationId')(req, res, next));
router.param('clipId', (req, res, next) => requireRowTeamPrivate('videoClip', 'clipId')(req, res, next));
router.param('assetId', (req, res, next) => requireRowTeamPrivate('videoAsset', 'assetId')(req, res, next));

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC routes — no JWT required (share token IS the credential).
// These MUST be registered before router.use(authenticate) below.
// ─────────────────────────────────────────────────────────────────────────────

// Public shared-clip lookup: the caller supplies a share token, not a Bearer JWT.
// Service validates the token and enforces expiry server-side.
router.get('/video/shared/:shareToken', C.getSharedClip);

// ─────────────────────────────────────────────────────────────────────────────
// AUTHENTICATED routes — all routes below this line require a valid JWT session.
// The transcode callback is not here: a user session must never be able to set
// where a video plays from. It is POST /internal/video/transcode-callback,
// authenticated as a worker (src/controllers/internal-video.controller.ts).
// ─────────────────────────────────────────────────────────────────────────────
router.use(authenticate);

// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN 1 — Match Events
// ─────────────────────────────────────────────────────────────────────────────

// Single event
router.post  ('/events',                             technical, requireRowTeamPrivate('match', 'matchId'), C.recordEvent);
router.get   ('/events/match/:matchId',              tenantParam('match', 'matchId'), matchTeam, C.listEvents);
router.get   ('/events/match/:matchId/summary',      tenantParam('match', 'matchId'), matchTeam, C.getEventSummary);
router.delete('/events/:id',                         technical, requireRowTeamPrivate('matchEvent', 'id'), C.deleteEvent);

// Bulk ingest (up to 5 000 events from a data provider feed)
router.post  ('/events/batch',                       technical, requireRowTeamPrivate('match', 'matchId'), C.batchIngestEvents);

// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN 2 — Player Statistics
// ─────────────────────────────────────────────────────────────────────────────

// Force rebuild for a match (idempotent — safe to call repeatedly)
router.post  ('/stats/matches/:matchId/rebuild',     tenantParam('match', 'matchId'), matchTeam, technical, C.computeMatchStats);

// Per-match stats queries
router.get   ('/stats/matches/:matchId',             tenantParam('match', 'matchId'), matchTeam, C.listMatchStats);
router.get   ('/stats/matches/:matchId/players/:playerId', tenantParam('match', 'matchId'), matchTeam, C.getMatchStats);

// Season rollup (manual trigger — normally fired by stats-aggregator worker)
router.post  ('/stats/season-rollup',                technical, requireRowTeamPrivate('player', 'playerId'), C.rollupSeasonStats);

// Season + career read
router.get   ('/stats/players/:playerId/seasons',    C.getSeasonStats);
router.get   ('/stats/players/:playerId/profile',    C.getPlayerProfile);

// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN 3 — Workload & Injury
// ─────────────────────────────────────────────────────────────────────────────

// GPS session ingest
router.post  ('/workload/gps',                       performance, requireRowTeamPrivate('player', 'playerId'), C.ingestGPSSession);

// ATL/CTL/TSB recompute for a player
router.post  ('/workload/players/:playerId/recompute', performance, C.recomputeWorkload);

// Squad readiness dashboard — a team's own availability, which is private to
// the people who work on that team. The team named in the URL is checked
// against the caller's assignments before the dashboard is read.
router.get   ('/workload/teams/:teamId/readiness',   performance, requireTeamPrivate({ keys: ['teamId'], required: true }), C.squadReadiness);

// Injuries — CRUD
router.post  ('/workload/injuries',                   medical, requireRowTeamPrivate('player', 'playerId'), C.recordInjury);
router.get   ('/workload/injuries',                   medical, requireTeamPrivate({ keys: ['teamId'] }), C.listInjuries);
router.get   ('/workload/injuries/:injuryId',          medical, C.getInjury);
router.patch ('/workload/injuries/:injuryId',          medical, C.updateInjury);
router.delete('/workload/injuries/:injuryId',          medical, C.deleteInjury);
router.patch ('/workload/injuries/:injuryId/return',   medical, C.updateInjuryReturn);
// Player medical profile
router.get   ('/workload/players/:playerId/medical',   medical, C.getPlayerMedicalProfile);

// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN 4 — Video Intelligence
// ─────────────────────────────────────────────────────────────────────────────

// Assets
router.post  ('/video/assets/request-upload',        technical, requireTeamPrivate({ keys: ['teamId'] }), matchTeam, C.requestVideoUpload);
router.post  ('/video/assets/confirm-upload',        technical, requireRowTeamPrivate('videoAsset', 'assetId'), C.confirmVideoUpload);
router.get   ('/video/assets',                       C.listVideoAssets);
router.get   ('/video/assets/:assetId',              C.getVideoAsset);
router.get   ('/video/assets/:assetId/stream',               C.getVideoStreamUrl);
// HLS proxy — manifest + segment bytes piped through Express (auth required).
router.get   ('/video/assets/:assetId/hls/:filename',        C.streamHlsFile);
router.delete('/video/assets/:assetId',                      technical, C.deleteVideoAsset);

// Clips
router.post  ('/video/clips',                        technical, requireRowTeamPrivate('videoAsset', 'assetId'), requireTeamPrivate({ keys: ['teamId'] }), matchTeam, C.createVideoClip);
router.get   ('/video/clips',                        C.listVideoClips);
router.get   ('/video/clips/:clipId',                C.getVideoClip);
router.patch ('/video/clips/:clipId',                technical, C.updateVideoClip);
router.delete('/video/clips/:clipId',                technical, C.deleteVideoClip);

// Clip sharing (share token — enables unauthenticated external access)
router.post  ('/video/clips/:clipId/share',          publishing, C.shareVideoClip);
router.delete('/video/clips/:clipId/share',          publishing, C.revokeVideoShare);

// Playlists
router.post  ('/video/playlists',                    technical, requireTeamPrivate({ keys: ['teamId'] }), requireRowTeamPrivate('videoClip', 'clipIds'), C.createVideoPlaylist);
router.get   ('/video/playlists',                    C.listVideoPlaylists);
router.get   ('/video/playlists/:playlistId',        C.getVideoPlaylist);
router.delete('/video/playlists/:playlistId',        technical, C.deleteVideoPlaylist);
router.post  ('/video/playlists/:playlistId/clips',  technical, requireRowTeamPrivate('videoClip', 'clipId'), C.addClipToPlaylist);
router.delete('/video/playlists/:playlistId/clips/:clipId', technical, C.removeClipFromPlaylist);
router.put   ('/video/playlists/:playlistId/order',  technical, C.reorderPlaylist);

// Annotations (telestration)
router.get   ('/video/clips/:clipId/annotations',    C.listAnnotations);
router.post  ('/video/annotations',                  technical, requireRowTeamPrivate('videoClip', 'clipId'), C.createAnnotation);
router.patch ('/video/annotations/:annotationId',    technical, C.updateAnnotation);
router.delete('/video/annotations/:annotationId',    technical, C.deleteAnnotation);
// Bulk-replace all annotations for a clip in one save operation
router.put   ('/video/clips/:clipId/annotations',    technical, C.replaceAnnotations);

// Video Intelligence Dashboard + per-match video summary (Phase 8)
router.get   ('/video/dashboard',                    C.getVideoDashboard);
router.get   ('/video/match/:matchId/summary',       tenantParam('match', 'matchId'), matchTeam, C.getMatchVideoSummary);

// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN 5 — Transfer Intelligence
// ─────────────────────────────────────────────────────────────────────────────

// Scouting reports
router.post  ('/transfer/reports',                   recruitment, C.createScoutingReport);
router.get   ('/transfer/reports',                   recruitment, C.listScoutingReports);
router.get   ('/transfer/reports/:reportId',         recruitment, C.getScoutingReport);
router.patch ('/transfer/reports/:reportId',         recruitment, C.updateScoutingReport);
router.delete('/transfer/reports/:reportId',         recruitment, C.deleteScoutingReport);

// Transfer pipeline
router.post  ('/transfer/targets',                   recruitment, C.createTransferTarget);
router.get   ('/transfer/targets',                   recruitment, C.listTransferTargets);
router.get   ('/transfer/pipeline',                  recruitment, C.getPipelineBoard);
router.patch ('/transfer/targets/:targetId',         recruitment, C.updateTransferTarget);
router.post  ('/transfer/targets/:targetId/advance', recruitment, C.advanceTransferStage);

// Market values (append-only history)
router.post  ('/transfer/market-values',             valuation, requireRowTeamPrivate('player', 'playerId'), C.recordMarketValue);
router.get   ('/transfer/market-values/squad',       valuation, C.squadValuationSummary);
router.get   ('/transfer/market-values/:playerId',   valuation, C.getMarketValueHistory);
router.get   ('/transfer/market-values/:playerId/latest', valuation, C.getLatestMarketValue);

// Contract status
router.put   ('/transfer/contracts/:playerId',       finance, C.upsertContractStatus);
router.get   ('/transfer/contracts/:playerId',       finance, C.getContractStatus);
router.get   ('/transfer/contracts-expiring',        finance, C.getExpiringContracts);

// Transfer Intelligence (cross-module aggregates)
router.get   ('/transfer/intelligence/squad',                    valuation, C.getSquadTransferIntelligence);
router.get   ('/transfer/intelligence/player/:playerId',         recruitment, C.getPlayerTransferIntelligence);

// Transfer Scoring Engine (Phase 10)
router.get   ('/transfer/scoring/ranked',                        recruitment, C.getRankedTargets);
router.get   ('/transfer/scoring/squad-depth',                   recruitment, C.getSquadDepthAnalysis);
router.post  ('/transfer/scoring/scorecard',                     recruitment, C.computeSingleScorecard);

// Unified Intelligence Engine (Phase 11)
router.get   ('/transfer/intelligence/unified/:playerId',        recruitment, C.getUnifiedPlayerIntelligence);
router.get   ('/transfer/intelligence/squad-summary',            recruitment, C.getSquadIntelligenceSummary);
router.get   ('/transfer/intelligence/succession/:position',     recruitment, C.getSuccessionCandidates);
router.get   ('/transfer/intelligence/squad-future',             recruitment, C.getSquadFuturePlan);

// ─────────────────────────────────────────────────────────────────────────────
// DOMAIN 6 — Competition Engine
// ─────────────────────────────────────────────────────────────────────────────

// Competitions
router.post  ('/competitions',                       technical, C.createCompetition);
router.get   ('/competitions',                       C.listCompetitions);
router.get   ('/competitions/:competitionId',        C.getCompetition);

// Teams in competition
router.post  ('/competitions/:competitionId/teams',  technical, C.addTeamToCompetition);
router.get   ('/competitions/:competitionId/teams',  tenantParam('competition', 'competitionId'), C.listTeamsInCompetition);
router.delete('/competitions/:competitionId/teams/:teamId', technical, C.removeTeamFromCompetition);

// Fixtures. One is tied to a match by who manages that match's team.
const itsMatch = requireRowTeamManage('match', 'matchId');
router.post  ('/competitions/:competitionId/fixtures',         technical, itsMatch, C.createFixture);
router.get   ('/competitions/:competitionId/fixtures',         C.listFixtures);
router.patch ('/competitions/fixtures/:fixtureId',             technical, itsMatch, C.updateFixture);
router.post  ('/competitions/fixtures/:fixtureId/result',      technical, C.recordResult);
router.post  ('/competitions/fixtures/:fixtureId/cancel',      technical, C.cancelFixture);

// Round-robin auto-generator
router.post  ('/competitions/:competitionId/fixtures/generate-round-robin', technical, C.generateRoundRobinFixtures);

// Standings
router.get   ('/competitions/:competitionId/standings',        C.getStandings);
router.post  ('/competitions/:competitionId/standings/rebuild', technical, C.rebuildStandings);

export default router;

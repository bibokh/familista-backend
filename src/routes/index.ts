import { Router } from 'express';
import authRoutes       from './auth.routes';
import playerRoutes     from './player.routes';
import matchRoutes      from './match.routes';
import analyticsRoutes  from './analytics.routes';
import aiRoutes         from './ai.routes';
import billingRoutes    from './billing.routes';
import trainingRoutes   from './training.routes';
// Phase A — Global SaaS Foundation
import teamRoutes       from './team.routes';
import membershipRoutes from './membership.routes';
import invitationRoutes from './invitation.routes';
import systemRoutes from './system.routes';
import ownerTraceRoutes from './owner-trace.routes';
import dataPulseRoutes from './data-pulse.routes';
import fabricRoutes from './fabric.routes';
import infrastructureRoutes from './infrastructure.routes';
import sourcesRoutes from './sources.routes';
import cybersecurityRoutes from './cybersecurity.routes';
import algorithmsRoutes from './algorithms.routes';
import designSystemRoutes from './design-system.routes';
import agentsRoomRoutes from './agents-room.routes';
import agentsOfficeRoutes from './agents-office.routes';
import neuralTwinRoutes from './neural-twin.routes';
import architectureRoutes from './architecture.routes';
import systemUpdatesRoutes from './system-updates.routes';
import productDesignRoutes from './product-design.routes';
import manufacturingRoutes from './manufacturing.routes';
import clubDesignRoutes from './club-design.routes';
import creatorAuthRoutes from './creator-auth.routes';
import creatorRoutes from './creator.routes';
import telemetryRoutes from './telemetry.routes';
import contextRoutes    from './context.routes';
// Phase B — Match Intelligence + Hardware Sessions + Automation
import deviceRoutes     from './device-session.routes';
import automationRoutes from './automation.routes';
// Phase E — AI Operations (alerts / recommendations / reports)
import aiOpsRoutes      from './ai-ops.routes';
// Phase F — Device PCB infrastructure (registry / firmware / calibration)
import deviceInfraRoutes from './device-infra.routes';
// Phase G — Vision intelligence + cognitive spatial + predictive intelligence
import visionRoutes     from './vision.routes';
// FAMILISTA VISION — the sixth top-level platform module. A different thing
// from `vision.routes` above, which is the Phase-G camera and frame-ingest API
// and keeps its own prefix untouched.
import familistaVisionRoutes from './familista-vision.routes';
import liveVideoRoutes from './live-video.routes';
import spatialRoutes    from './spatial.routes';
import predictiveRoutes from './predictive.routes';
// Phase I — Zero-trust security: audit chain + events + approvals
import securityRoutes   from './security.routes';
import { rateLimit, rateLimitAuth } from '../middleware/rate-limit.middleware';
// Phase J — Global distributed sports cloud
import distributedRoutes  from './distributed.routes';
import edgeRoutes         from './edge.routes';
import provisioningRoutes from './provisioning.routes';
import billingJRoutes     from './billing-j.routes';
import observabilityRoutes from './observability.routes';
// Phase K — Neuromorphic vision + autonomous visual tactical engine
import neuroRoutes        from './neuro.routes';
// Phase L — Federated cognition + real HW + simulation + cognitive graph + biochem + sport catalog + quantum
import phaseLRoutes       from './phase-l.routes';
// Phase M — Autonomous Sports Ecosystem (twins + exec + recruitment + training + economics + scouting + marketplace + council + knowledge)
import phaseMRoutes       from './phase-m.routes';
// Phase N — Global Sports Knowledge Graph + Universal Identity + Multi-Sport + Reasoning + Cryptographic Anchoring
import phaseNRoutes       from './phase-n.routes';
// Phase O — Production Reality Layer (RBAC + Auth sessions + MFA + Ops + Lifecycle + HW deploy + Notifications + Governance + Monitoring)
import phaseORoutes       from './phase-o.routes';
// Phase P — Real-launch layer (status rollup + attendance reports + payer balance + in-app inbox + FC Familista seed)
import phasePRoutes       from './phase-p.routes';
// Phase Q — Football Intelligence Core (match events + xG + player stats + workload + video + transfer + competition)
import phaseQRoutes       from './phase-q.routes';
import transferMarketRoutes from './transfer-market.routes';
import coachesRoutes from './coaches.routes';
import staffMarketRoutes from './staff-market.routes';
// Phase S — Enterprise Football Intelligence Platform (Video + AI + Realtime + Sensors + Multi-Club + Big Data)
import intelligenceRoutes from './intelligence.routes';
// Phase 7 — Scouting & Recruitment Center
import scoutingRoutes from './scouting.routes';
// Phase 12 — Club Admin Control Center (data quality + system health + audit log)
import clubAdminRoutes from './club-admin.routes';
// Phase 13 — Tactical AI Engine (formation analysis + tactical scores + recommendations)
import tacticalAIRoutes from './tactical-ai.routes';
// Phase R — Club System (club profile + branding, reuses Club + WhiteLabelConfig)
import clubRoutes from './club.routes';
// Club Home Dashboard
import homeRoutes from './home.routes';
// Familista League — the competition between clubs on the platform (read-only).
import familistaLeagueRoutes from './familista-league.routes';
// Events Center — tournaments, challenges, talent days, camps, offers, rewards (club and platform events).
import eventsRoutes from './events.routes';
import matchCenterRoutes from './match-center.routes';
import realtimeRoutes from './realtime.routes';
import aiDataPolicyRoutes from './ai-data-policy.routes';

const router = Router();

// Phase I — global rate limit (SUPER_ADMIN exempt; per-IP + per-user buckets).
// Auth routes get the tighter bucket via /auth chain below.
router.use(rateLimit);

router.use('/auth',        rateLimitAuth, authRoutes);
router.use('/players',     playerRoutes);
router.use('/matches',     matchRoutes);
router.use('/analytics',   analyticsRoutes);
router.use('/ai',          aiRoutes);
router.use('/billing',     billingRoutes);
router.use('/training',    trainingRoutes);
router.use('/teams',       teamRoutes);
router.use('/memberships', membershipRoutes);
router.use('/invitations', invitationRoutes);
// SYSTEM / FOS — the platform's own surface. Never a club's.
// WebSocket tickets: the session token stays out of socket URLs (Cyber Defense R7).
router.use('/realtime', realtimeRoutes);
router.use('/ai-data-policy', aiDataPolicyRoutes);
router.use('/system', systemRoutes);
// The platform owner's live request trace. SYSTEM's, like everything above it:
// the router's own guard is assertPlatformOwner, so a club role reaches none of
// it however senior it is inside its club.
router.use('/system/trace', ownerTraceRoutes);
router.use('/system/data-pulse', dataPulseRoutes);
// The Data Fabric registry: which sources and event types exist, as opposed to
// what is moving through them right now. Same owner guard as data-pulse.
router.use('/system/fabric', fabricRoutes);
router.use('/system/infrastructure', infrastructureRoutes);
router.use('/system/sources', sourcesRoutes);
// The Cybersecurity Command Center: read-only, the platform owner's alone, the
// same guard as the rooms above. It shows the security architecture; it changes
// none of it.
router.use('/system/cybersecurity', cybersecurityRoutes);
// The Algorithms room: read/analyze-only, the platform owner's alone, the same
// guard again. It shows every algorithm, its version, its evaluation and the
// human approval it runs under; it changes none of them.
router.use('/system/algorithms', algorithmsRoutes);
// Design System Control: read-only, the platform owner's alone, the same guard
// again. It shows the Design Core's tokens and the evidence behind them; it
// changes none of it.
router.use('/system/design-system', designSystemRoutes);
// The AI Agents Operations Room: read-only, the platform owner's alone, the same
// guard again. It shows every agent's manifest, what it may do and touch, who
// answers for it and whether the registry agrees with what runs; it starts,
// stops and changes none of them.
// The AI Agents Office inside the room: Owner only; its two writes run in the Lab only. Mounted before the room's /:agentId.
router.use('/system/agents/office', agentsOfficeRoutes);
router.use('/system/agents', agentsRoomRoutes);
// Familista Neural Digital Twin: the platform's architecture as an explorable graph. Owner-only, read-only.
router.use('/system/neural-twin', neuralTwinRoutes);
// Familista Architecture View: the same graph by band and system (a projection, not a second composition). Owner-only, read-only.
router.use('/system/architecture', architectureRoutes);
// Familista System Updates: what is running, how a change reaches production, what waits for the owner. Owner-only, read-only.
router.use('/system/updates', systemUpdatesRoutes);
// Familista Design Studio: the platform owner's saved designs and their revisions. Owner-only, enforced on the server.
router.use('/system/product-design', productDesignRoutes);
router.use('/system/manufacturing', manufacturingRoutes);
router.use('/club-design', clubDesignRoutes);
// The creator's way in first: /creator/auth is public, everything else under /creator needs a creator session.
router.use('/creator/auth', creatorAuthRoutes);
router.use('/creator', creatorRoutes);
// Product-usage ingestion. Deliberately not '/analytics' — that is a club's own
// football analytics, and the two must never be confused for one another.
router.use('/telemetry',   telemetryRoutes);
router.use('/me',          contextRoutes);
router.use('/devices',     deviceRoutes);
router.use('/automation',  automationRoutes);
router.use('/ai-ops',      aiOpsRoutes);
router.use('/device-infra', deviceInfraRoutes);
router.use('/vision',      visionRoutes);
router.use('/familista-vision', familistaVisionRoutes);
router.use('/live-video', liveVideoRoutes);
router.use('/spatial',     spatialRoutes);
router.use('/predictive',  predictiveRoutes);
router.use('/security',    securityRoutes);
router.use('/distributed', distributedRoutes);
router.use('/edge',        edgeRoutes);
router.use('/provisioning', provisioningRoutes);
router.use('/billing-j',   billingJRoutes);
router.use('/observability', observabilityRoutes);
router.use('/neuro',       neuroRoutes);
router.use('/phase-l',     phaseLRoutes);
router.use('/phase-m',     phaseMRoutes);
router.use('/phase-n',     phaseNRoutes);
router.use('/phase-o',     phaseORoutes);
router.use('/phase-p',     phasePRoutes);
router.use('/phase-q',     phaseQRoutes);
// Club-to-club transfer market: cross-club listing visibility + atomic settlement
router.use('/transfer-market', transferMarketRoutes);
// The coaches & technical staff market — its own surface, sharing the Transfers
// ecosystem but never mixing with the player market.
router.use('/staff-market', staffMarketRoutes);
// The current technical staff directory — its own module, beside the market.
router.use('/coaches', coachesRoutes);
router.use('/phase-s/intelligence', intelligenceRoutes);
router.use('/scouting',            scoutingRoutes);
router.use('/club-admin',          clubAdminRoutes);
router.use('/tactical-ai',         tacticalAIRoutes);
router.use('/clubs',               clubRoutes);
router.use('/home',                homeRoutes);
router.use('/familista-league',    familistaLeagueRoutes);
router.use('/events',              eventsRoutes);
router.use('/match-center',        matchCenterRoutes);

// Health check
router.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: process.env.npm_package_version ?? '1.0.0',
  });
});

// Public build marker — no auth, no DB. Lets clients self-verify which
// commit Render has actually deployed.
//
// `commit` reads RENDER_GIT_COMMIT (set automatically in the Render build
// environment) and falls back to a hand-bumped MANUAL_BUILD_MARKER when
// running outside Render (local dev, tests). This means the field
// auto-updates on every Render deploy with no manual bump needed.
router.get('/_build', (_req, res) => {
  const renderCommit = process.env.RENDER_GIT_COMMIT;
  const MANUAL_BUILD_MARKER = 'local-dev';
  res.json({
    commit:    renderCommit ? renderCommit.slice(0, 7) : MANUAL_BUILD_MARKER,
    fullSha:   renderCommit ?? null,
    onRender:  Boolean(renderCommit),
    routes: {
      meContext: '/api/v1/me/context',
      meDiag:    '/api/v1/me/_diag',
      clubs:     '/api/v1/clubs',
    },
    note: 'Compare the `commit` field to your latest push to main. Match = deploy is live.',
  });
});

export default router;

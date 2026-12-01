/**
 * Familista Design Studio — the platform owner's saved designs (DS-1b).
 *
 * Mounted at /system/product-design. Every handler is behind authenticate and
 * assertPlatformOwner, enforced here on the server before any handler runs; the
 * room's own owner check in the browser is convenience, never the boundary.
 * Never cached. A cross-site request is refused before it gets here by the CORS
 * origin allowlist (app.ts), and a body that is not JSON never parses.
 *
 * These routes reach the platform's own designs alone (PLATFORM scope); a club's
 * designs have their own mount, src/routes/club-design.routes.ts, with the same
 * handlers (src/platform/product-design/http.ts). The database holds the line
 * underneath: both tables are under row-level security.
 *
 *   GET  /projects?state=active|archived          the projects, newest change first
 *   POST /projects                                 a new project from a document (revision 1)
 *   GET  /projects/:id                             a project and its newest document
 *   POST /projects/:id/revisions                   save: { baseRevision, document } → next revision, or 409
 *   GET  /projects/:id/revisions                   the revisions, newest first, without documents
 *   GET  /projects/:id/revisions/:number           one revision, with its document
 *   POST /projects/:id/revisions/:number/restore   copy it into a new revision: { baseRevision }, or 409
 *   POST /projects/:id/archive | /unarchive        archive a project, or return it to the list
 *   GET  /overview                                 Design System Control: every club's studio, catalogue, suppliers, governance
 *   GET  /analytics, /catalogue/*, /workspaces/*   Design System Control's administration (src/platform/product-design/admin-http.ts)
 *   GET  /rollout                                  M8a: which clubs the Club Design Studio and its parts are released to
 *   PUT  /rollout/:clubId                          set a club's release: { studio?, teamKit?, brandKit?, manufacturing?, reviews? }
 *   GET|PUT /privacy/retention, POST …/apply       P1: retention rules for the studio's personal data (none set by default)
 *
 * Documents are validated by the editor's own core (src/platform/product-design/core.ts);
 * a refused document answers 400 DESIGN_DOCUMENT_INVALID with the core's codes and paths.
 */
import { ownerAnalytics, ownerMaterials, ownerProducts, ownerSaveMaterial, ownerSaveOverride, ownerSaveProduct, ownerWorkspace, ownerWorkspaces } from '../platform/product-design/admin-http';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { assertPlatformOwner } from '../platform/system.service';
import { PLATFORM_SCOPE } from '../platform/product-design/service';
import {
  archiveDesign, createDesign, listDesignRevisions, listDesigns, openDesign, openDesignRevision, restoreDesignRevision,
  saveDesign, setDesignScope, unarchiveDesign,
} from '../platform/product-design/http';
import { changeRollout, changeRolloutDefault, readOverview, readRollout } from '../platform/product-design/rollout-http';
import { ownerApplyRetention, ownerReadRetention, ownerSetRetention } from '../platform/privacy/privacy-http';
import {
  ownerCreateCreatorInvite, ownerListCreatorInvites, ownerListCreators, ownerReinstateCreator, ownerRevokeCreatorInvite, ownerSuspendCreator, ownerVerifyCreatorEmail,
} from '../platform/creator/http';
import {
  ownerBilling, ownerReadinessView, ownerCreatePlan, ownerEndSubscription, ownerExpire, ownerGrantPlan, ownerListPlans, ownerUpdatePlan, ownerVoidInvoice,
} from '../platform/commercial/http';

const router = Router();
router.use(authenticate);

router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const u = req.user;
    await assertPlatformOwner({ userId: u?.id ?? '', clubId: u?.clubId ?? null, role: u?.role });
    setDesignScope(res, PLATFORM_SCOPE);
    res.setHeader('Cache-Control', 'no-store');
    next();
  } catch (err) { next(err); }
});

router.get('/projects', listDesigns);
// M8a: the Owner releases the Club Design Studio, and each of its parts, to the clubs invited to it.
router.get('/rollout', readRollout);
router.put('/rollout/:clubId', changeRollout);
// P1: the retention of the personal data the studio keeps; none is set until the Owner sets it.
router.get('/privacy/retention', ownerReadRetention);
router.put('/privacy/retention', ownerSetRetention);
router.post('/privacy/retention/apply', ownerApplyRetention);
// The Creator Studio's accounts (P2): invitations are the only way in, and they are the Owner's to issue.
router.get('/creators', ownerListCreators);
router.get('/creators/invites', ownerListCreatorInvites);
router.post('/creators/invites', ownerCreateCreatorInvite);
router.post('/creators/invites/:inviteId/revoke', ownerRevokeCreatorInvite);
router.post('/creators/:creatorId/verify-email', ownerVerifyCreatorEmail);
router.post('/creators/:creatorId/suspend', ownerSuspendCreator);
router.post('/creators/:creatorId/reinstate', ownerReinstateCreator);
// P5: the plans (creators' and clubs'); P6: every subscription and invoice, a plan granted outright, an end, a void.
router.get('/plans', ownerListPlans);
router.post('/plans', ownerCreatePlan);
router.put('/plans/:planId', ownerUpdatePlan);
router.get('/billing', ownerBilling);
// P8: what commercial access still depends on: email, payments, suppliers, plans, creators, released clubs.
router.get('/readiness', ownerReadinessView);
// Design System Control: the whole studio at once, counts and states only (overview.service.ts).
router.get('/overview', readOverview);
// Design System Control's central administration (admin-http.ts): analytics, the catalogue, every workspace.
router.get('/analytics', ownerAnalytics);
router.get('/catalogue/materials', ownerMaterials);
router.put('/catalogue/materials/:key', ownerSaveMaterial);
router.get('/catalogue/products', ownerProducts);
router.put('/catalogue/products/:templateKey', ownerSaveProduct);
router.get('/workspaces', ownerWorkspaces);
router.get('/workspaces/:kind/:id', ownerWorkspace);
router.put('/workspaces/:kind/:id/overrides/:templateKey', ownerSaveOverride);
router.put('/rollout-defaults/:key', changeRolloutDefault);
router.post('/billing/grant', ownerGrantPlan);
router.post('/billing/subscriptions/:subscriptionId/end', ownerEndSubscription);
router.post('/billing/invoices/:invoiceId/void', ownerVoidInvoice);
router.post('/billing/expire', ownerExpire);
router.post('/projects', createDesign);
router.get('/projects/:id', openDesign);
router.post('/projects/:id/revisions', saveDesign);
router.get('/projects/:id/revisions', listDesignRevisions);
router.get('/projects/:id/revisions/:number', openDesignRevision);
router.post('/projects/:id/revisions/:number/restore', restoreDesignRevision);
router.post('/projects/:id/archive', archiveDesign);
router.post('/projects/:id/unarchive', unarchiveDesign);

export default router;

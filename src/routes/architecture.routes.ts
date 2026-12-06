/**
 * Familista Architecture View — the owner-only, read-only view of the platform's architecture by band and system.
 *
 * Mounted at /system/architecture. Every handler is behind authenticate and assertPlatformOwner, enforced here on the
 * server; the room's own owner check is convenience. GETs only, never cached. It serves a projection of the Neural
 * Digital Twin's graph (src/platform/architecture/view.ts): the same one composition, no second source of truth. The
 * graph is effectively a map of the system, so it holds repository paths and counts and no address, credential,
 * environment value or club data (the twin's exposure rules, which the tests also run on this view).
 *
 *   GET /system/architecture             the view: bands, systems and their parts, relationships lifted to them
 *   GET /system/architecture/nodes/:id   one node with its children and the relationships that touch it
 */
import { Router, type Request, type Response } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { assertPlatformOwner } from '../platform/system.service';
import { loadTwinGraph, TwinGraphUnavailable } from '../platform/neural-twin/store';
import { architectureNode, architectureViewOf } from '../platform/architecture/view';
import { NotFoundError } from '../utils/errors';
import { config } from '../config';

const router = Router();
router.use(authenticate);

router.use(async (req: Request, res: Response, next) => {
  try {
    const u = (req as Request & { user?: { id?: string; clubId?: string; role?: string } }).user;
    await assertPlatformOwner({ userId: u?.id ?? '', clubId: u?.clubId ?? null, role: u?.role });
    res.setHeader('Cache-Control', 'no-store');
    next();
  } catch (err) { next(err); }
});

function unavailable(res: Response, err: unknown): boolean {
  if (!(err instanceof TwinGraphUnavailable)) return false;
  res.status(503).json({ success: false, error: { code: 'ARCHITECTURE_GRAPH_UNAVAILABLE', message: err.message } });
  return true;
}

router.get('/', (_req: Request, res: Response, next) => {
  try {
    res.json({ success: true, data: { ...architectureViewOf(loadTwinGraph()), commit: config.buildCommit ?? null } });
  } catch (err) { if (!unavailable(res, err)) next(err); }
});

/** One node. The id is a graph id (`component:postgres`), never a row id. */
router.get('/nodes/:id', (req: Request, res: Response, next) => {
  try {
    const found = architectureNode(architectureViewOf(loadTwinGraph()), String(req.params.id));
    if (!found) throw new NotFoundError('Architecture node');
    res.json({ success: true, data: found });
  } catch (err) { if (!unavailable(res, err)) next(err); }
});

export default router;

// Local validation harness: the REAL live-video router, token signing, MediaMTX
// decision and proxy, with the database and the session middleware replaced by
// fixtures (one club, one team, one match, one training session, one camera).
/* eslint-disable @typescript-eslint/no-var-requires */
const ROOT = require('path').resolve(__dirname, '../..');
const path = require('path');

const F = JSON.parse(process.env.HARNESS_FIXTURE as string);
type P = { id: string; role: string; clubId: string; memberships: Array<{ teamId: string | null; role: string }> };
const people: Record<string, P> = {
  'coach-on-team': { id: 'coach-on-team', role: 'HEAD_COACH', clubId: F.club, memberships: [{ teamId: F.team, role: 'HEAD_COACH' }] },
  'coach-elsewhere': { id: 'coach-elsewhere', role: 'HEAD_COACH', clubId: F.club, memberships: [{ teamId: F.team2, role: 'HEAD_COACH' }] },
  'coach-club-b': { id: 'coach-club-b', role: 'HEAD_COACH', clubId: F.clubB, memberships: [{ teamId: null, role: 'HEAD_COACH' }] },
};
const prisma = {
  team: { findUnique: async ({ where }: any) => ({ [F.team]: { id: F.team, clubId: F.club }, [F.team2]: { id: F.team2, clubId: F.club } } as any)[where.id] ?? null },
  membership: { findMany: async ({ where }: any) => (people[where.userId]?.clubId === where.clubId ? people[where.userId].memberships : []) },
  platformAdmin: { findUnique: async () => null },
  match: { findUnique: async ({ where }: any) => (where.id === F.match ? { id: F.match, clubId: F.club, teamId: F.team } : null) },
  trainingSession: { findUnique: async ({ where }: any) => (where.id === F.training ? { id: F.training, clubId: F.club, teamId: F.team } : null) },
  camera: { findUnique: async ({ where }: any) => (where.id === F.camera ? { id: F.camera, clubId: F.club, status: 'ACTIVE', secretRef: null, hmacSecret: F.cameraKey } : null) },
};
const stub = (rel: string, exports: unknown) => {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports } as any;
};
stub('src/config/database', { prisma });
stub('src/middleware/auth.middleware', {
  authenticate: (req: any, res: any, next: any) => {
    const p = people[req.headers['x-harness-user']];
    if (!p) return res.status(401).json({ success: false });
    req.user = { id: p.id, role: p.role, clubId: p.clubId };
    next();
  },
});

const express = require(path.join(ROOT, 'node_modules/express'));
const liveVideo = require(path.join(ROOT, 'src/routes/live-video.routes')).default;
const app = express();
app.use(express.json());
app.use('/api/v1/live-video', liveVideo);
app.use((err: any, _req: any, res: any, _next: any) => res.status(err.statusCode ?? 500).json({ success: false, message: err.message }));
app.use('/live-video', express.static(path.join(ROOT, 'public/live-video')));
app.get('/hls.min.js', (_req: any, res: any) => res.sendFile(process.env.HLS_JS as string));
app.use(express.static(__dirname));
app.listen(Number(process.env.PORT), '127.0.0.1', () => console.log(`harness ${process.pid} on ${process.env.PORT}`));

// Who is asking the database (Cyber Defense, R14 — row-level security pilot)
// ─────────────────────────────────────────────────────────────────────────────
// PostgreSQL checks club isolation itself on the pilot tables
// (prisma/migrations/20261004100000_rls_pilot). It can only do that if every
// query on them says who is asking. This module holds that answer for the
// current request or task, and config/database.ts hands it to PostgreSQL as
// transaction-local settings before each query on a pilot table:
//
//   club     a signed-in request inside one club (set by `authenticate`)
//   creator  a signed-in creator's request (Creator Studio, P2; set by `authenticateCreator`): it reaches that creator's
//            own Design Studio and manufacturing rows and no club's — familista_rls_club_ok admits no creator at all
//   system   an explicit, named path that acts across clubs: the platform
//            owner, a background worker, sign-in before a club is known,
//            a transfer that moves a player between clubs. Every use names
//            its reason, and the list is reviewed (posture: db-rls-context).
//
// No context at all is not "system". It is nothing, and once enforcement is on
// the database answers it with no rows and no writes. Fail closed.
//
// DB_RLS_CONTEXT decides what the application does, independently of the
// database's own switch (familista_rls_enforced()):
//
//   off      (default) nothing changes — the exported client is the plain one
//   observe  queries run as before; a pilot-table query with no context is
//            logged once per model and operation, so the paths still missing
//            a context are found before anything is enforced
//   on       every pilot-table query carries its context to the database

// A Prisma query runs when it is awaited, not when it is built: await it
// inside the context (`async () => await prisma.x.findMany()`), which every
// request handler does by construction, since it runs inside `authenticate`.

import { AsyncLocalStorage } from 'async_hooks';

export type DbContext =
  | { mode: 'club'; clubId: string | null; userId?: string | null }
  | { mode: 'creator'; creatorId: string }
  | { mode: 'system'; reason: string };

type Held = DbContext & { inTransaction?: boolean };

export type RlsContextMode = 'off' | 'observe' | 'on';

/**
 * The tables under row-level security, by Prisma model name: the pilot's four
 * (20261004100000_rls_pilot), the club-private tables added after it
 * (20261005100000_rls_club_private_tables) and the Design Studio's projects and
 * revisions (20261122200000_design_studio_club_projects), its brand kits (20261123100000), its team rosters
 * (20261123200000) and its collections (20261123210000); and manufacturing's requests, events and quotations
 * (20261123220000); and design reviews and approvals (20261124100000); and creators' shares (20261125200000); and the Events Center's events, entries, results and awards
 * (20261214100000). Extended table by table; the
 * posture check holds this list and the migrations to each other.
 */
export const RLS_PILOT_MODELS: ReadonlySet<string> = new Set([
  'Player', 'Membership', 'PlayerInjury', 'VideoAsset',
  'BiochemicalSignal', 'HydrationEstimate', 'StressIndex', 'NeuromuscularLoad', 'TendonRiskEstimate',
  'PlayerGuardianLink', 'PlayerContractRecord', 'PlayerEvaluationRecord', 'PlayerOnboardingStep',
  'TrainingAttendanceRecord', 'MatchAttendanceRecord', 'OperationsPayment', 'ClubCalendarEntry', 'StaffClubNote',
  'DesignProject', 'DesignRevision', 'DesignBrandKit', 'DesignBrandAsset', 'DesignRoster', 'DesignCollection', 'DesignCollectionItem',
  'ManufacturingRequest', 'ManufacturingRequestEvent', 'ManufacturingQuote', 'DesignReviewComment', 'DesignApproval', 'ManufacturingRequestPerson',
  'DesignShare', 'CommercialSubscription', 'CommercialInvoice', 'PaymentEvent', 'DesignWorkspaceSetting',
  'FamEvent', 'FamEventRegistration', 'FamEventResult', 'FamEventAward',
]);

const store = new AsyncLocalStorage<Held>();

export function rlsContextMode(env: Record<string, string | undefined> = process.env): RlsContextMode {
  const v = (env.DB_RLS_CONTEXT ?? '').trim().toLowerCase();
  return v === 'on' || v === 'observe' ? v : 'off';
}

/**
 * The one startup line that says which mode is in effect. It names the
 * validated mode only — never the raw value, which is not echoed even when it
 * is unrecognised (that case is said in words, and falls back to off).
 */
export function rlsModeStartupLine(env: Record<string, string | undefined> = process.env): { level: 'info' | 'warn'; message: string } {
  const mode = rlsContextMode(env);
  const raw = (env.DB_RLS_CONTEXT ?? '').trim();
  if (raw !== '' && mode === 'off' && raw.toLowerCase() !== 'off') {
    return { level: 'warn', message: '[rls] context mode: off (DB_RLS_CONTEXT is set to an unrecognised value; expected off, observe or on)' };
  }
  return { level: 'info', message: `[rls] context mode: ${mode}` };
}

export function currentDbContext(): Held | undefined {
  return store.getStore();
}

/** Run `fn` as a request inside one club. */
export function runInClubContext<T>(clubId: string | null | undefined, userId: string | null | undefined, fn: () => T): T {
  return store.run({ mode: 'club', clubId: clubId ?? null, userId: userId ?? null }, fn);
}

/** Run `fn` as a signed-in creator's request: that creator's own rows, and nothing of any club's. */
export function runInCreatorContext<T>(creatorId: string, fn: () => T): T {
  if (typeof creatorId !== 'string' || !creatorId) throw new Error('runInCreatorContext needs the creator');
  return store.run({ mode: 'creator', creatorId }, fn);
}

/**
 * Run `fn` across clubs, on purpose. The reason is required, short and
 * literal, so every path that steps outside a club can be found and reviewed.
 */
export function runAsSystem<T>(reason: string, fn: () => T): T {
  if (!/^[a-z][a-z0-9:-]{2,63}$/.test(reason)) throw new Error(`runAsSystem needs a literal reason, got ${JSON.stringify(reason)}`);
  return store.run({ mode: 'system', reason }, fn);
}

/** The context an interactive transaction's queries run under: already set inside it. */
export function runInTransaction<T>(ctx: Held | undefined, fn: () => T): T {
  return store.run({ ...(ctx ?? { mode: 'club', clubId: null }), inTransaction: true } as Held, fn);
}

/** The settings PostgreSQL reads, for the context (or for none). Every one is always set, so none leaks from before. */
export function dbSettings(ctx: DbContext | undefined): { mode: string; clubId: string; creatorId: string } {
  if (!ctx) return { mode: '', clubId: '', creatorId: '' };
  if (ctx.mode === 'system') return { mode: 'system', clubId: '', creatorId: '' };
  if (ctx.mode === 'creator') return { mode: 'creator', clubId: '', creatorId: ctx.creatorId };
  return { mode: 'club', clubId: ctx.clubId ?? '', creatorId: '' };
}

// Events Center — what a request may say, and nothing else.
//
// Every write is parsed here before a service sees it. A field a schema does
// not name is dropped (zod's default), so a client cannot set `ownerClubId`,
// `status`, the counters or the publication decision by adding a key: those
// are the server's to set, and the services set them.

import { z } from 'zod';
import { ACCENTS, ARTWORKS, CATEGORIES, countryKey, LAYOUTS } from './rules';

const id = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'not an identifier');
const when = z.coerce.date().refine((d) => !Number.isNaN(d.getTime()), 'not a date');
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).nullish().transform((v) => (v ? v : null));

function validZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

const category = z.enum(CATEGORIES as unknown as [string, ...string[]]);
const participation = z.enum(['INDIVIDUAL', 'TEAM', 'CLUB']);
const visibility = z.enum(['CLUB_INTERNAL', 'TARGETED', 'PUBLIC']);
const band = z.number().int().min(5).max(99);

const targets = {
  targetClubIds: z.array(id).max(1000).optional(),
  targetCountries: z.array(text(64).min(2)).max(250).transform((l) => Array.from(new Set(l.map(countryKey)))).optional(),
  targetTeamIds: z.array(id).max(1000).optional(),
};

const fields = {
  category,
  participation,
  visibility: visibility.optional(),
  title: text(140).min(3),
  subtitle: optText(200),
  description: optText(5000),
  location: optText(160),
  online: z.boolean().optional(),
  timezone: text(64).refine(validZone, 'not a time zone').nullish(),
  startsAt: when,
  endsAt: when,
  registrationOpensAt: when.nullish(),
  registrationClosesAt: when.nullish(),
  capacity: z.number().int().min(1).max(100_000).nullish(),
  maxPerClub: z.number().int().min(1).max(1000).nullish(),
  waitlist: z.boolean().optional(),
  ageMin: band.nullish(),
  ageMax: band.nullish(),
  ...targets,
  rewards: z.array(z.object({ label: text(80).min(1), detail: optText(160) })).max(10).nullish(),
  // null: follow the platform's event design (Design System Control) for the category.
  accent: z.enum(ACCENTS).nullish(),
  artwork: z.enum(ARTWORKS).nullish(),
  reminderHours: z.number().int().min(1).max(336).nullish(),
  notifyOnPublish: z.boolean().optional(),
  competitionId: id.nullish(),
};

type Windowed = {
  startsAt?: Date; endsAt?: Date; registrationOpensAt?: Date | null; registrationClosesAt?: Date | null;
  ageMin?: number | null; ageMax?: number | null;
};

/** The cross-field rules, applied to a create and to an update merged over the stored event. */
export function windowProblems(e: Windowed): string[] {
  const out: string[] = [];
  if (e.startsAt && e.endsAt && e.endsAt.getTime() <= e.startsAt.getTime()) out.push('The event must end after it starts');
  if (e.registrationOpensAt && e.registrationClosesAt && e.registrationClosesAt.getTime() <= e.registrationOpensAt.getTime()) {
    out.push('Registration must close after it opens');
  }
  if (e.registrationClosesAt && e.endsAt && e.registrationClosesAt.getTime() > e.endsAt.getTime()) {
    out.push('Registration must close before the event ends');
  }
  if (e.ageMin != null && e.ageMax != null && e.ageMin > e.ageMax) out.push('The youngest band must not be above the oldest');
  return out;
}

export const createEventSchema = z.object({
  scope: z.enum(['PLATFORM', 'CLUB']).default('CLUB'),
  ...fields,
}).superRefine((v, ctx) => {
  for (const m of windowProblems(v)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: m });
});
export type CreateEventInput = z.infer<typeof createEventSchema>;

export const updateEventSchema = z.object({
  version: z.number().int().min(1),
  ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])),
}) as unknown as z.ZodType<{ version: number } & Partial<Omit<CreateEventInput, 'scope'>>>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;

export const publishSchema = z.object({ publishAt: when.nullish() });
export const reasonSchema = z.object({ reason: text(500).min(3, 'Give a reason (at least 3 characters)') });
export const optionalReasonSchema = z.object({ reason: optText(500) });

export const publicationRequestSchema = z.object({
  visibility: z.enum(['TARGETED', 'PUBLIC']),
  ...targets,
  note: optText(500),
});
export const publicationDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: optText(500),
});

export const registerSchema = z.object({
  participantType: participation,
  teamId: id.nullish(),
  playerId: id.nullish(),
  note: optText(500),
});

export const resultsSchema = z.object({
  entries: z.array(z.object({
    registrationId: id,
    rank: z.number().int().min(1).max(100_000).nullish(),
    score: z.number().finite().min(-1e9).max(1e9).nullish(),
    scoreUnit: optText(16),
    note: optText(300),
  })).min(1).max(500),
});

export const awardsSchema = z.object({
  registrationIds: z.array(id).min(1).max(500),
  kind: z.enum(['CERTIFICATE', 'REWARD']),
  title: text(120).min(2),
  detail: optText(300),
});

export const TABS = ['all', 'global', 'live', 'upcoming', 'completed', 'club', 'archive'] as const;
export const listQuerySchema = z.object({
  tab: z.enum(TABS).default('all'),
  category: category.optional(),
  q: text(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export const rangeQuerySchema = z.object({ from: when, to: when }).refine(
  (r) => r.to.getTime() > r.from.getTime() && r.to.getTime() - r.from.getTime() <= 62 * 86_400_000,
  'A range of up to 62 days',
);

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(['REGISTERED', 'WAITLISTED', 'WITHDRAWN', 'REJECTED']).optional(),
  q: text(80).optional(),
});

export const manageListSchema = z.object({
  status: z.enum(['DRAFT', 'SCHEDULED', 'REGISTRATION_OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'ARCHIVED']).optional(),
  scope: z.enum(['PLATFORM', 'CLUB']).optional(),
  category: category.optional(),
  publication: z.enum(['NONE', 'PENDING', 'APPROVED', 'REJECTED']).optional(),
  q: text(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const optionsQuerySchema = z.object({ q: text(80).optional() });

/** The Owner's change to the platform's event design: the whole design, and the version it was read at. */
export const designSchema = z.object({
  version: z.number().int().min(0),
  defaultLayout: z.enum(LAYOUTS),
  // A category the design does not name keeps its built-in look (zod 4: a partial record, not an exhaustive one).
  styles: z.partialRecord(z.enum(CATEGORIES as unknown as [string, ...string[]]), z.object({
    accent: z.enum(ACCENTS).nullish(),
    artwork: z.enum(ARTWORKS).nullish(),
  }).strict()).default({}),
}).strict();
export type DesignInput = z.infer<typeof designSchema>;

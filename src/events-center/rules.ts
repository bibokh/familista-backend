// Events Center — the rules, as pure functions.
// ─────────────────────────────────────────────────────────────────────────────
// Everything here is a decision that depends only on its arguments and the
// clock it is handed: what state an event is in now, whether its registration
// window is open, which clubs may see it, and whether a team or a player falls
// inside its age bands. No database, no request. The services call these, the
// lifecycle worker calls these, and the unit tests pin them without either.
//
// The stored status and the clock
//
//   DRAFT, CANCELLED and ARCHIVED are set by a person and never by time.
//   Once an event is published, SCHEDULED → REGISTRATION_OPEN → ACTIVE →
//   COMPLETED follow the clock. `effectiveStatus` is what every reader is
//   shown, so a reader is never told an event is "upcoming" because the worker
//   that stores the transition has not run yet; the worker only makes the
//   stored value catch up, for queries and analytics that filter on it.

import type {
  FamEventCategory, FamEventParticipation, FamEventPublication, FamEventScope,
  FamEventStatus, FamEventVisibility, TeamKind,
  Prisma,
} from '@prisma/client';

export const CATEGORIES: readonly FamEventCategory[] = [
  'TOURNAMENT', 'TRAINING_CHALLENGE', 'TALENT_DISCOVERY', 'AI_TACTICAL_CHALLENGE', 'FRIENDLY_MATCH',
  'TRAINING_CAMP', 'COMMERCIAL_OFFER', 'REWARDS_CERTIFICATES', 'ADMINISTRATIVE_SOCIAL', 'CUSTOM',
];

/** Design-system accents an event may wear (public/events/events.css, .ev-acc--*). */
export const ACCENTS = ['amber', 'violet', 'green', 'blue', 'rose', 'teal', 'orange', 'slate'] as const;
export type EventAccent = typeof ACCENTS[number];

/** Banner artwork drawn by the Events design system (public/events/events-kit.js, EMBLEM). */
export const ARTWORKS = ['trophy', 'sprint', 'scout', 'ai', 'friendly', 'camp', 'offer', 'award', 'social', 'custom'] as const;
export type EventArtwork = typeof ARTWORKS[number];

/** The accent and artwork a category wears when the organiser chose neither. */
export const CATEGORY_DEFAULTS: Readonly<Record<FamEventCategory, { accent: EventAccent; artwork: EventArtwork }>> = Object.freeze({
  TOURNAMENT:            { accent: 'violet', artwork: 'trophy' },
  TRAINING_CHALLENGE:    { accent: 'rose',   artwork: 'sprint' },
  TALENT_DISCOVERY:      { accent: 'blue',   artwork: 'scout' },
  AI_TACTICAL_CHALLENGE: { accent: 'teal',   artwork: 'ai' },
  FRIENDLY_MATCH:        { accent: 'green',  artwork: 'friendly' },
  TRAINING_CAMP:         { accent: 'blue',   artwork: 'camp' },
  COMMERCIAL_OFFER:      { accent: 'orange', artwork: 'offer' },
  REWARDS_CERTIFICATES:  { accent: 'amber',  artwork: 'award' },
  ADMINISTRATIVE_SOCIAL: { accent: 'slate',  artwork: 'social' },
  CUSTOM:                { accent: 'amber',  artwork: 'custom' },
});

/** The layouts a club's Events page can open on: cinematic banners in a list, or a grid of cards. */
export const LAYOUTS = ['list', 'grid'] as const;
export type EventLayout = typeof LAYOUTS[number];

/** The platform's event design as the services use it: a look per category, where the Owner set one. */
export type CategoryStyles = Partial<Record<FamEventCategory, { accent?: EventAccent; artwork?: EventArtwork }>>;

/**
 * The look an event wears: its organiser's choice, else the platform's design for its category, else the category's
 * built-in look. Each half (accent, artwork) is resolved on its own, so an Owner may restyle only the colour.
 */
export function resolveStyle(
  category: FamEventCategory, accent: string | null | undefined, artwork: string | null | undefined, styles: CategoryStyles,
): { accent: EventAccent; artwork: EventArtwork; follows: { accent: boolean; artwork: boolean } } {
  const own = (list: readonly string[], v: string | null | undefined) => (v && list.indexOf(v) >= 0 ? v : null);
  const platform = styles[category] || {};
  const d = CATEGORY_DEFAULTS[category] || CATEGORY_DEFAULTS.CUSTOM;
  const a = own(ACCENTS, accent), w = own(ARTWORKS, artwork);
  return {
    accent: (a || own(ACCENTS, platform.accent) || d.accent) as EventAccent,
    artwork: (w || own(ARTWORKS, platform.artwork) || d.artwork) as EventArtwork,
    follows: { accent: !a, artwork: !w },
  };
}

/** Keep only what a stored design may hold: known categories, known accents and artworks. Anything else is dropped. */
export function cleanStyles(v: unknown): CategoryStyles {
  const out: CategoryStyles = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const c of CATEGORIES) {
    const s = (v as Record<string, unknown>)[c];
    if (!s || typeof s !== 'object') continue;
    const accent = (s as { accent?: unknown }).accent, artwork = (s as { artwork?: unknown }).artwork;
    const e: { accent?: EventAccent; artwork?: EventArtwork } = {};
    if (typeof accent === 'string' && (ACCENTS as readonly string[]).includes(accent)) e.accent = accent as EventAccent;
    if (typeof artwork === 'string' && (ARTWORKS as readonly string[]).includes(artwork)) e.artwork = artwork as EventArtwork;
    if (e.accent || e.artwork) out[c] = e;
  }
  return out;
}

/** The age bands the platform plays in: U8 … U23. */
export const AGE_BAND_MIN = 8;
export const AGE_BAND_MAX = 23;
/** An adult or open-age team or player, for comparison with a band. */
export const ADULT_BAND = 99;

export interface LifecycleFields {
  status: FamEventStatus;
  publishedAt: Date | null;
  startsAt: Date;
  endsAt: Date;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
}

/** Visible to anybody but its organisers: published, and the publication time has come. */
export function isPublished(e: Pick<LifecycleFields, 'status' | 'publishedAt'>, now: Date): boolean {
  return e.status !== 'DRAFT' && e.publishedAt != null && e.publishedAt.getTime() <= now.getTime();
}

/** When registration opens and closes. Opens at publication unless set; closes at kick-off unless set. */
export function registrationWindow(e: LifecycleFields): { opens: Date | null; closes: Date } {
  return { opens: e.registrationOpensAt ?? e.publishedAt, closes: e.registrationClosesAt ?? e.startsAt };
}

export function registrationOpenAt(e: LifecycleFields, now: Date): boolean {
  if (!isPublished(e, now)) return false;
  if (e.status === 'CANCELLED' || e.status === 'ARCHIVED' || e.status === 'COMPLETED') return false;
  if (now.getTime() >= e.endsAt.getTime()) return false;
  const w = registrationWindow(e);
  return (w.opens == null || w.opens.getTime() <= now.getTime()) && now.getTime() < w.closes.getTime();
}

/** The state a reader is shown now. */
export function effectiveStatus(e: LifecycleFields, now: Date): FamEventStatus {
  if (e.status === 'DRAFT' || e.status === 'CANCELLED' || e.status === 'ARCHIVED' || e.status === 'COMPLETED') return e.status;
  // Published with a publication time still to come: scheduled, seen by nobody but its organisers.
  if (!isPublished(e, now)) return 'SCHEDULED';
  if (now.getTime() >= e.endsAt.getTime()) return 'COMPLETED';
  if (now.getTime() >= e.startsAt.getTime()) return 'ACTIVE';
  if (registrationOpenAt(e, now)) return 'REGISTRATION_OPEN';
  return 'SCHEDULED';
}

/**
 * The rows whose effectiveStatus(now) is `status`, as one query: what the Owner counts and filters by is the state a
 * reader is shown, not the stored one the lifecycle worker moves on its next tick. Mirrors effectiveStatus case by case;
 * tests/events-center.integration.test.ts proves the two agree on every row of a real database.
 */
export function effectiveStatusWhere(status: FamEventStatus, now: Date): Prisma.FamEventWhereInput {
  const open: Prisma.FamEventWhereInput = { status: { in: ['SCHEDULED', 'REGISTRATION_OPEN', 'ACTIVE'] } };
  const published: Prisma.FamEventWhereInput = { publishedAt: { lte: now } };
  switch (status) {
    case 'DRAFT': case 'CANCELLED': case 'ARCHIVED': return { status };
    case 'COMPLETED': return { OR: [{ status: 'COMPLETED' }, { AND: [open, published, { endsAt: { lte: now } }] }] };
    case 'ACTIVE': return { AND: [open, published, { startsAt: { lte: now } }, { endsAt: { gt: now } }] };
    // Registration opens at publication unless set (publishedAt ≤ now here) and closes at kick-off unless set (startsAt > now here).
    case 'REGISTRATION_OPEN': return { AND: [open, published, { startsAt: { gt: now } }, { endsAt: { gt: now } },
      { OR: [{ registrationOpensAt: null }, { registrationOpensAt: { lte: now } }] },
      { OR: [{ registrationClosesAt: null }, { registrationClosesAt: { gt: now } }] }] };
    case 'SCHEDULED': return { AND: [open, { OR: [
      { publishedAt: null }, { publishedAt: { gt: now } },
      { AND: [published, { startsAt: { gt: now } }, { endsAt: { gt: now } }, { OR: [{ registrationOpensAt: { gt: now } }, { registrationClosesAt: { lte: now } }] }] },
    ] }] };
    default: { const never: never = status; throw new Error(`unknown status ${String(never)}`); }
  }
}

/** States a person may move an event to, from the state it is in now. Time-driven moves are not here. */
export function allowedActions(e: LifecycleFields, now: Date): { publish: boolean; edit: boolean; cancel: boolean; complete: boolean; archive: boolean; results: boolean } {
  const s = effectiveStatus(e, now);
  const started = now.getTime() >= e.startsAt.getTime();
  return {
    publish: e.status === 'DRAFT' || (e.status === 'SCHEDULED' && !isPublished(e, now)),
    edit: s !== 'CANCELLED' && s !== 'ARCHIVED' && s !== 'COMPLETED',
    cancel: s !== 'CANCELLED' && s !== 'ARCHIVED' && s !== 'COMPLETED',
    complete: (s === 'ACTIVE' || (s !== 'DRAFT' && started)) && e.status !== 'COMPLETED' && s !== 'CANCELLED' && s !== 'ARCHIVED',
    archive: s === 'COMPLETED' || s === 'CANCELLED' || e.status === 'DRAFT',
    results: started && s !== 'CANCELLED' && s !== 'ARCHIVED' && s !== 'DRAFT',
  };
}

// ── Visibility ───────────────────────────────────────────────────────────────

export interface VisibilityFields {
  scope: FamEventScope;
  ownerClubId: string | null;
  status: FamEventStatus;
  publishedAt: Date | null;
  visibility: FamEventVisibility;
  publication: FamEventPublication;
  targetClubIds: string[];
  targetCountries: string[];
  targetTeamIds: string[];
}

/** What a club is, for the purpose of being targeted. */
export interface ClubLens {
  clubId: string;
  country: string | null;
  teamIds: string[];
}

/** Does the event reach clubs other than its organiser at all? */
export function isExternal(e: Pick<VisibilityFields, 'scope' | 'visibility' | 'publication'>): boolean {
  if (e.scope === 'PLATFORM') return true;
  return e.visibility !== 'CLUB_INTERNAL' && e.publication === 'APPROVED';
}

/** Is the club inside the event's targets? (PUBLIC reaches everybody.) */
export function isTargeted(e: Pick<VisibilityFields, 'visibility' | 'targetClubIds' | 'targetCountries' | 'targetTeamIds'>, lens: ClubLens): boolean {
  if (e.visibility === 'PUBLIC') return true;
  if (e.visibility !== 'TARGETED') return false;
  if (e.targetClubIds.includes(lens.clubId)) return true;
  if (lens.country && e.targetCountries.some((c) => sameCountry(c, lens.country as string))) return true;
  return e.targetTeamIds.some((t) => lens.teamIds.includes(t));
}

/** May the club's people see this published event? Organisers see drafts through the management views only. */
export function visibleToClub(e: VisibilityFields, lens: ClubLens, now: Date): boolean {
  if (!isPublished(e, now)) return false;
  if (e.ownerClubId === lens.clubId) return true;
  return isExternal(e) && isTargeted(e, lens);
}

/** A country as targets store it: trimmed and lower-cased, so the catalogue's exact array filter matches every spelling of it. */
export function countryKey(c: string): string {
  return c.trim().toLocaleLowerCase('en');
}

export function sameCountry(a: string, b: string): boolean {
  return countryKey(a) === countryKey(b);
}

// ── Age bands ────────────────────────────────────────────────────────────────

const KIND_BAND: Partial<Record<TeamKind, number>> = {
  ACADEMY_U23: 23, ACADEMY_U21: 21, ACADEMY_U19: 19, ACADEMY_U17: 17, ACADEMY_U15: 15,
  ACADEMY_U13: 13, ACADEMY_U11: 11, ACADEMY_U9: 9, ACADEMY_U7: 7, WOMEN_U19: 19, WOMEN_U17: 17,
};

/** A team's band from its kind: ACADEMY_U15 is 15; a senior, reserve, women's or futsal team is adult. */
export function teamBand(kind: TeamKind): number {
  return KIND_BAND[kind] ?? ADULT_BAND;
}

/**
 * A player's band on the day the event starts: an eleven-year-old plays in U12.
 * Whole years of age, plus one. Clamped to the adult band from 23 upwards.
 */
export function playerBand(dateOfBirth: Date, on: Date): number {
  let age = on.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const m = on.getUTCMonth() - dateOfBirth.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < dateOfBirth.getUTCDate())) age -= 1;
  const band = age + 1;
  return band > AGE_BAND_MAX ? ADULT_BAND : band;
}

export function bandEligible(band: number, ageMin: number | null, ageMax: number | null): boolean {
  if (ageMin != null && band < ageMin) return false;
  if (ageMax != null && band > ageMax) return false;
  return true;
}

/** "U12 – U18", "U8+", "Up to U16", or null when open. Shown, never translated as a figure. */
export function bandLabel(ageMin: number | null, ageMax: number | null): string | null {
  if (ageMin == null && ageMax == null) return null;
  if (ageMin != null && ageMax != null) return ageMin === ageMax ? `U${ageMin}` : `U${ageMin} – U${ageMax}`;
  if (ageMin != null) return `U${ageMin}+`;
  return `≤ U${ageMax}`;
}

/** The participant key a registration is unique by. */
export function participantKey(type: FamEventParticipation, id: string): string {
  return `${type === 'INDIVIDUAL' ? 'player' : type === 'TEAM' ? 'team' : 'club'}:${id}`;
}

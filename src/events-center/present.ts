// Events Center — how an event leaves the server.
//
// One shape for every screen, with the organiser-only fields (targets, the
// stored lifecycle, the version, the allowed actions) present only when the
// reader may organise the event. Dates are ISO strings; a value the event does
// not have is null, never a guess. `serverNow` lets a countdown correct for a
// device whose clock is wrong.

import type { FamEvent } from '@prisma/client';
import {
  allowedActions, bandLabel, type CategoryStyles, effectiveStatus, registrationOpenAt, registrationWindow, resolveStyle,
} from './rules';

export const ORGANISER_SELECT = { id: true, name: true, shortName: true, crestUrl: true, emblem: true, country: true } as const;
export type OrganiserClub = { id: string; name: string; shortName: string | null; crestUrl: string | null; emblem: string | null; country: string };
export type EventRow = FamEvent & { ownerClub?: OrganiserClub | null };

export interface PresentOptions {
  now: Date;
  manager: boolean;
  viewerClubId: string | null;
  /** The platform's event design (design.service currentDesign().styles): the look of an event that chose none. */
  styles: CategoryStyles;
}

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

function rewardsOf(v: unknown): Array<{ label: string; detail: string | null }> {
  if (!Array.isArray(v)) return [];
  return v.filter((r) => r && typeof r === 'object' && typeof (r as { label?: unknown }).label === 'string')
    .slice(0, 10)
    .map((r) => ({ label: String((r as { label: string }).label), detail: typeof (r as { detail?: unknown }).detail === 'string' ? String((r as { detail: string }).detail) : null }));
}

export function presentEvent(e: EventRow, o: PresentOptions) {
  const w = registrationWindow(e);
  const look = resolveStyle(e.category, e.accent, e.artwork, o.styles);
  const spotsLeft = e.capacity == null ? null : Math.max(0, e.capacity - e.registeredCount);
  const base = {
    id: e.id,
    scope: e.scope,
    category: e.category,
    title: e.title,
    subtitle: e.subtitle,
    description: e.description,
    location: e.location,
    online: e.online,
    timezone: e.timezone,
    startsAt: iso(e.startsAt),
    endsAt: iso(e.endsAt),
    registrationOpensAt: iso(w.opens),
    registrationClosesAt: iso(w.closes),
    status: effectiveStatus(e, o.now),
    registrationOpen: registrationOpenAt(e, o.now),
    participation: e.participation,
    capacity: e.capacity,
    registeredCount: e.registeredCount,
    waitlistCount: e.waitlistCount,
    spotsLeft,
    maxPerClub: e.maxPerClub,
    waitlist: e.waitlist,
    ageMin: e.ageMin,
    ageMax: e.ageMax,
    ageLabel: bandLabel(e.ageMin, e.ageMax),
    rewards: rewardsOf(e.rewards),
    accent: look.accent,
    artwork: look.artwork,
    competitionId: e.competitionId,
    cancelReason: e.status === 'CANCELLED' ? e.cancelReason : null,
    // Who an event belongs to and whom it reaches, for the label every screen prints: a Familista event for every
    // club (GLOBAL), a Familista event for chosen clubs, countries or teams (TARGETED), or a club's own (CLUB).
    audience: e.scope === 'CLUB' ? 'CLUB' as const : e.visibility === 'TARGETED' ? 'TARGETED' as const : 'GLOBAL' as const,
    organiser: e.scope === 'PLATFORM'
      ? { type: 'PLATFORM' as const, club: null }
      : { type: 'CLUB' as const, club: e.ownerClub ? { id: e.ownerClub.id, name: e.ownerClub.name, shortName: e.ownerClub.shortName, crestUrl: e.ownerClub.crestUrl ?? e.ownerClub.emblem ?? null } : null },
    isOwnClub: !!o.viewerClubId && e.ownerClubId === o.viewerClubId,
    canManage: o.manager,
    serverNow: o.now.toISOString(),
  };
  if (!o.manager) return base;
  return {
    ...base,
    storedStatus: e.status,
    visibility: e.visibility,
    publication: e.publication,
    publicationNote: e.publicationNote,
    publishedAt: iso(e.publishedAt),
    rawRegistrationOpensAt: iso(e.registrationOpensAt),
    rawRegistrationClosesAt: iso(e.registrationClosesAt),
    targetClubIds: e.targetClubIds,
    targetCountries: e.targetCountries,
    targetTeamIds: e.targetTeamIds,
    reminderHours: e.reminderHours,
    notifyOnPublish: e.notifyOnPublish,
    rawAccent: e.accent,
    rawArtwork: e.artwork,
    announcedAt: iso(e.announcedAt),
    version: e.version,
    actions: allowedActions(e, o.now),
    createdAt: iso(e.createdAt),
    updatedAt: iso(e.updatedAt),
  };
}

export type PresentedEvent = ReturnType<typeof presentEvent>;

/** The name of a person in another club's entry, minimised: "Lena K." — a first name and an initial. */
/**
 * The name an entry goes by, chosen by how it was entered: an individual entry also records the player's team, so the
 * type decides, never which relation happens to be present. `full` false minimises a player's name.
 */
export function entrantName(
  r: { participantType: string; club?: { name: string } | null; team?: { name: string } | null; player?: { firstName: string; lastName: string } | null },
  full = true,
): string | null {
  if (r.participantType === 'CLUB') return r.club?.name ?? null;
  if (r.participantType === 'TEAM') return r.team?.name ?? null;
  if (!r.player) return null;
  return full ? `${r.player.firstName} ${r.player.lastName}` : minimisedName(r.player.firstName, r.player.lastName);
}

export function minimisedName(first: string | null | undefined, last: string | null | undefined): string {
  const f = (first ?? '').trim();
  const l = (last ?? '').trim();
  if (!f && !l) return '—';
  return l ? `${f} ${l.charAt(0).toUpperCase()}.`.trim() : f;
}

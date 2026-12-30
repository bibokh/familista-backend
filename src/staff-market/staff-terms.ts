// Who reads which part of a staff member's record
// ─────────────────────────────────────────────────────────────────────────────
// One person's record is read from the directory, the market, the club's own
// staff list and its negotiations. What it says about him professionally is the
// market's; two parts of it are not everybody's:
//
//   terms       what a club pays him, the clause it wrote and how the renewal
//               stands. Between the employing club and the person: its
//               administrators and finance, the club-wide head coach who
//               negotiates staff contracts for it, and he himself.
//   employment  whether he is looking, until when he is bound and what he asks.
//               The market's, so for the staff of a club: a parent or a player
//               reads who works with the team, not who is thinking of leaving.
//
// The answer is always about ONE club, from the memberships the reader holds in
// that club. Belonging to a second club says nothing about the first.

import { MembershipRole } from '@prisma/client';
import { prisma } from '../config/database';
import { resolvePlatformAuthority } from '../platform/access-levels';
import { CLUB_ADMINISTRATORS, CLUB_STAFF, FINANCE_ROLES, type HeldRole } from '../security/club-roles';

export interface StaffRecordReader {
  /** The clubs whose staff this person runs as a whole; null: every club. */
  administers: string[] | null;
  /** Whether they work for the club, so its staff's standing is their business. */
  employment(clubId: string): boolean;
  /** Whether they may read what this club pays somebody who works for these of its teams (null: for the whole club). */
  terms(about: { userId: string; clubId: string; teamIds: ReadonlyArray<string | null> }): boolean;
}

export async function staffRecordReader(actor: { userId: string; role?: string }): Promise<StaffRecordReader> {
  if (await resolvePlatformAuthority(actor)) {
    return { administers: null, employment: () => true, terms: () => true };
  }
  const held: Array<HeldRole & { clubId: string }> = await prisma.membership.findMany({
    where: { userId: actor.userId, isActive: true },
    select: { clubId: true, teamId: true, role: true },
  });
  const inClub = (clubId: string) => held.filter((h) => h.clubId === clubId);

  return {
    administers: held.filter((h) => !h.teamId && CLUB_ADMINISTRATORS.includes(h.role)).map((h) => h.clubId),
    employment: (clubId) => inClub(clubId).some((h) => CLUB_STAFF.includes(h.role)),
    terms: ({ userId, clubId, teamIds }) => userId === actor.userId || inClub(clubId).some((h) => (h.teamId
      ? FINANCE_ROLES.includes(h.role) && teamIds.includes(h.teamId)
      : FINANCE_ROLES.includes(h.role) || h.role === MembershipRole.HEAD_COACH)),
  };
}

/** What a record names when a part of it was withheld, so that a screen can say so instead of "not recorded". */
export function withheld(parts: { terms?: boolean; employment?: boolean }): string[] {
  return [...(parts.employment ? ['employment'] : []), ...(parts.terms ? ['terms'] : [])];
}

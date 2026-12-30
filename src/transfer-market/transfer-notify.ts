// Familista — telling a club what happened to it
// ─────────────────────────────────────────────────────────────────────────────
// This lived inside the negotiation service, which was fine while negotiation
// was the only thing that had news. It no longer is: a fixed-price purchase
// completes a transfer too, and the module that owns purchases cannot import
// the module that owns negotiations — negotiation already imports it back for
// the balance. So the one implementation moved here, where both can reach it,
// and negotiation re-exports it so nothing that already imported it has to
// change.
//
// There is still exactly one notifyClub.

import { Prisma, UserNotificationKind } from '@prisma/client';
import { prisma } from '../config/database';
import { CLUB_STAFF } from '../security/club-roles';
import { runInClubContext } from '../security/db-context';

/** The news this module writes: offers, bids and what was paid. Read by the inbox, so it shows them by the same rule. */
export const TRANSFER_NEWS: readonly UserNotificationKind[] = [
  'TRANSFER_INTEREST', 'TRANSFER_OFFER_RECEIVED', 'TRANSFER_OFFER_ACCEPTED', 'TRANSFER_OFFER_REJECTED',
  'TRANSFER_COUNTER_OFFER', 'TRANSFER_OFFER_WITHDRAWN', 'PLAYER_OFFERED_TO_CLUB',
  'AUCTION_STARTED', 'AUCTION_BID_RECEIVED', 'AUCTION_ENDING', 'AUCTION_WON', 'AUCTION_LOST', 'TRANSFER_COMPLETED',
];

// Transfers talk to a club, and at a club they are its staff's business, as the
// transfer desk is: everybody with an active staff membership of the receiving
// club gets the row, and the platform's own people acting in it. A parent or a
// player does not read what was bid. The payload carries what the UI needs to
// open the right thing and nothing more — no budgets, no scouting, no internal
// notes.
export async function notifyClub(
  clubId: string,
  kind: UserNotificationKind,
  title: string,
  body: string | null,
  payload: Record<string, unknown>,
) {
  // Asked as the club that is told: it is usually the other club's request that brings the news.
  const staff = await runInClubContext(clubId, null, async () => await prisma.membership.findMany({
    where: { clubId, isActive: true, role: { in: [...CLUB_STAFF] } }, select: { userId: true }, take: 200,
  }));
  const platform = await prisma.user.findMany({
    where: { OR: [{ clubId }, { currentClubId: clubId }], isActive: true, role: 'SUPER_ADMIN' },
    select: { id: true }, take: 200,
  });
  const ids = Array.from(new Set(staff.map((m) => m.userId).concat(platform.map((u) => u.id))));
  if (!ids.length) return 0;
  await prisma.userNotification.createMany({
    data: ids.map((userId) => ({
      clubId, userId, kind, title, body,
      payload: payload as Prisma.InputJsonValue,
    })),
  });
  return ids.length;
}

export const fmt = (eur: number) =>
  eur >= 1_000_000 ? '€' + (eur / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
    : eur >= 1_000 ? '€' + Math.round(eur / 1_000) + 'K' : '€' + eur;

// Familista — Club-to-club transfer market
// ─────────────────────────────────────────────────────────────────────────────
// The marketplace already had listings, but a listing is not a market. Reading
// it was hard-scoped to your own club, a TRANSFER_LISTING could never leave
// DRAFT, and nothing existed that moved a player from one club to another. This
// module supplies exactly those three things and nothing else.
//
// It reuses what is already there:
//   • MarketplaceItem / TRANSFER_LISTING  — the listing itself
//   • Player.clubId + Player.teamId       — who owns the footballer
//   • PlayerContractStatus.isAvailableForTransfer — that he is on the market
//   • AthleteTransferHistory              — the completed move
// and adds one small table, ClubTransferBalance, because a sale needs a buyer
// who can pay and a seller who gets paid, and no such figure existed.
//
// The rule that makes a market safe is separation: WHO MAY SEE a listing and
// WHO MAY CHANGE it are different questions. Every club may see another club's
// active listings; only the owner may delist one; only somebody else may buy it.

import { MarketplaceItem, Player, Prisma } from '@prisma/client';
import { withRecorded } from '../services/player-recorded';
import { prisma } from '../config/database';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { appendAuditEvent, appendAuditEventAsync } from '../security/audit-chain.service';
import { publicClubSelect, publicPlayerSelect, toPublicPlayer, UNKNOWN_CLUB } from './public-player';
import { leadingCommitmentInTx, cancelAuctionForSettlement, notifyCancelled } from './transfer-auction.service';
import { notifyClub, fmt } from './transfer-notify';
import { emitListingCreated, emitListingWithdrawn, emitTransferCompleted } from './transfer-events';
import { runAsSystem } from '../security/db-context';

export interface MarketActor { userId: string; clubId: string; role?: string }

const KIND = 'TRANSFER_LISTING' as const;

// Which board a listing belongs to. Declared here because this is the module
// every listing reader already imports, and because the Open Market service
// imports from this one — putting it there would be a cycle.
export function isOpenMarket(item: { payload: Prisma.JsonValue }): boolean {
  const pl = (item.payload ?? {}) as Record<string, unknown>;
  return pl.channel === 'OPEN_MARKET';
}

// ── money ────────────────────────────────────────────────────────────────────
/** A club that has entered no budget has none. The column would start it with an amount nobody gave it. */
export const NO_BUDGET = { budgetEur: 0n } as const;
const BUDGET_SET = 'TRANSFER_BUDGET_SET';
const MAX_BUDGET_EUR = 10_000_000_000;

export async function ensureBalance(clubId: string) {
  return prisma.clubTransferBalance.upsert({
    where:  { clubId },
    update: {},
    create: { clubId, ...NO_BUDGET },
  });
}

/** Whether the figure in `budgetEur` is one the club entered. Rows written before a club could enter one hold the column's
 *  own starting amount; it stays what it is, and the desk says that nobody at the club entered it. */
export async function budgetEntered(clubId: string): Promise<boolean> {
  return !!(await prisma.securityAuditEvent.findFirst({ where: { clubId, action: BUDGET_SET }, select: { id: true } }));
}

/** What the club gives itself to spend on players. Its administrators and finance managers decide it (the route asks). */
export async function setBudget(actor: MarketActor, budgetEur: number) {
  if (!Number.isInteger(budgetEur) || budgetEur < 0 || budgetEur > MAX_BUDGET_EUR) {
    throw new BadRequestError('Enter a budget in whole euros, zero or more.');
  }
  const before = await ensureBalance(actor.clubId);
  await prisma.clubTransferBalance.update({ where: { clubId: actor.clubId }, data: { budgetEur: BigInt(budgetEur) } });
  await appendAuditEvent({
    actor: { userId: actor.userId, clubId: actor.clubId, ipAddress: null, userAgent: null },
    action: BUDGET_SET, entityType: 'ClubTransferBalance', entityId: before.id,
    payload: { fromEur: Number(before.budgetEur), toEur: budgetEur },
  });
  return deskBalance(actor.clubId);
}

/** The balance as the club's desk shows it. */
export async function deskBalance(clubId: string) {
  return { ...(await getBalance(clubId)), budgetEntered: await budgetEntered(clubId) };
}

export async function getBalance(clubId: string) {
  const b = await ensureBalance(clubId);
  return {
    clubId,
    budgetEur: Number(b.budgetEur),
    earnedEur: Number(b.earnedEur),
    spentEur:  Number(b.spentEur),
    // what the club may actually commit to a deal right now
    availableEur: Number(b.budgetEur) + Number(b.earnedEur) - Number(b.spentEur),
  };
}

// ── can this club actually spend that? ───────────────────────────────────────
// The check used to run before the transaction and to look only at the balance
// row, which left two holes. Two purchases started in the same instant both
// read the same figure and both passed; and a club leading a €10M auction could
// still spend its whole budget on a listing, then lose the difference when the
// auction settled.
//
// So it runs INSIDE the settlement transaction, and it starts by locking the
// club's own balance row. A second transaction for the same club waits at that
// lock, and by the time it reads, the first one's spend is committed. The auction
// leads are subtracted from what is left — the same figure placeBid has always
// enforced, so the two paths cannot disagree about what a club can afford.
export async function assertCanSpend(
  tx: Prisma.TransactionClient, clubId: string, feeEur: number,
): Promise<void> {
  // SELECT … FOR UPDATE. The row exists because ensureBalance runs first.
  await tx.$queryRaw`SELECT id FROM "ClubTransferBalance" WHERE "clubId" = ${clubId} FOR UPDATE`;
  const b = await tx.clubTransferBalance.findUnique({ where: { clubId } });
  const available = b
    ? Number(b.budgetEur) + Number(b.earnedEur) - Number(b.spentEur)
    : 0;
  const committed = await leadingCommitmentInTx(tx, clubId);
  if (available - committed < feeEur) throw new BadRequestError('Insufficient transfer budget');
}

// ── the shortlist, after a player moves ──────────────────────────────────────
// A club that has just signed a player does not still have him on its list of
// targets, and leaving the row there would show a shortlisted player the club
// already owns. Archived, not deleted — it is the lifecycle TransferTarget
// already has, and the pipeline keeps its history. Other clubs' targets are
// left alone: he is still a real player they can still want.
export async function archiveShortlistAfterTransfer(playerId: string, newClubId: string): Promise<number> {
  const done = await prisma.transferTarget.updateMany({
    where: { playerId, clubId: newClubId, archivedAt: null },
    data: { archivedAt: new Date() },
  });
  return done.count;
}

// ── a club's roster ──────────────────────────────────────────────────────
// A club's players are the ones it enters (POST /players). This route used to write the sample squad a page sent for an
// empty club; a page that was opened before that ended still calls it, and is answered with the roster as it stands.
export async function bootstrapRoster(actor: MarketActor) {
  const players = await prisma.player.findMany({ where: { clubId: actor.clubId, isActive: true } });
  return { seeded: false, reason: 'a club enters its own players', players: await withRecorded(players) };
}

// ── listing ──────────────────────────────────────────────────────────────────
export interface ListDto { playerId: string; askingPriceEur: number; validUntil?: string }

// A club lists a player it owns. He does NOT leave the squad — being for sale
// and being sold are different states, and only the second one moves anybody.
export async function listPlayer(actor: MarketActor, dto: ListDto): Promise<MarketplaceItem> {
  if (!dto?.playerId || typeof dto.askingPriceEur !== 'number' || dto.askingPriceEur < 0) {
    throw new BadRequestError('playerId + askingPriceEur required');
  }
  const player = await prisma.player.findUnique({ where: { id: dto.playerId } });
  if (!player)                     throw new NotFoundError('Player');
  if (player.clubId !== actor.clubId) throw new ForbiddenError('That player belongs to another club');
  if (player.isActive === false)   throw new BadRequestError('That player is not active');

  const open = await findActiveListingForPlayer(dto.playerId);
  if (open) return open;                        // listing twice is the same listing
  // A player already being negotiated is not a player to put on the market:
  // whichever of the two completed would have to tear the other down.
  const pending = await pendingOfferForPlayer(dto.playerId);
  if (pending) throw new ConflictError('That player has an open transfer offer — answer it before listing him');

  const row = await prisma.$transaction(async (tx) => {
    const item = await tx.marketplaceItem.create({
      data: {
        clubId:      actor.clubId,
        kind:        KIND,
        title:       `${player.firstName} ${player.lastName} · ${player.position}`,
        description: null,
        status:      'ACTIVE',
        validFrom:   new Date(),
        validUntil:  dto.validUntil ? new Date(dto.validUntil) : null,
        createdById: actor.userId,
        payload: {
          playerId:       player.id,
          sellerClubId:   actor.clubId,
          sellerTeamId:   player.teamId ?? null,
          askingPriceEur: Math.round(dto.askingPriceEur),
        } as Prisma.InputJsonValue,
      },
    });
    await setAvailability(tx, player, actor, true);
    return item;
  });

  emitListingCreated(actor.clubId, player.id, row.id, actor.userId);
  appendAuditEventAsync({
    actor: { userId: actor.userId, clubId: actor.clubId, ipAddress: null, userAgent: null },
    action: 'TRANSFER_LISTED', entityType: 'MarketplaceItem', entityId: row.id,
    payload: { playerId: player.id, askingPriceEur: Math.round(dto.askingPriceEur) },
  });
  return row;
}

// Only the owner may take his player off the market. No money moves, and the
// player was never anywhere but his own squad.
export async function delistPlayer(actor: MarketActor, listingId: string): Promise<MarketplaceItem> {
  const item = await prisma.marketplaceItem.findUnique({ where: { id: listingId } });
  if (!item || item.kind !== KIND) throw new NotFoundError('Transfer listing');
  if (item.clubId !== actor.clubId) throw new ForbiddenError('Only the selling club may delist');
  if (item.status !== 'ACTIVE') return item;

  const payload = item.payload as Record<string, unknown> | null;
  const playerId = payload && typeof payload.playerId === 'string' ? payload.playerId : null;

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.marketplaceItem.update({ where: { id: listingId }, data: { status: 'CLOSED' } });
    if (playerId) {
      const p = await tx.player.findUnique({ where: { id: playerId } });
      if (p) await setAvailability(tx, p, actor, false);
    }
    return row;
  });
  emitListingWithdrawn(actor.clubId, playerId, listingId, 'FIXED_PRICE', actor.userId);
  return updated;
}

// ── market visibility ────────────────────────────────────────────────────────
// The market is what the platform is currently selling. Every authenticated
// club sees every active listing, its own included, and each one says whose it
// is.
//
// This used to exclude the caller's own club in the query — `clubId: { not:
// actor.clubId }` — which conflated two different questions. "What is on the
// market" and "what may I buy" are not the same, and answering the first with
// the second made the market disagree with itself for the club that had just
// listed somebody: /feed and /my-listings both carry a club's own listing, and
// /auctions has always returned every auction with an `isMine` flag, so a
// seller with the only active listing on the platform saw it in Market
// activity and in My activity while the global board said "No club has a
// player on the market right now" and the live-listings counter read zero.
// One listing, three surfaces, two answers.
//
// So the row is returned and marked, exactly as an auction already is. Not
// being allowed to buy a player is a rule about an action, and it is enforced
// where the action is: purchase() refuses a club its own player, and so does
// every offer path. Hiding the row was never that rule — it only hid the fact.
export async function readMarket(actor: MarketActor, opts: { page?: number; limit?: number } = {}) {
  const { page = 1, limit = 50 } = opts;
  const where: Prisma.MarketplaceItemWhereInput = {
    kind:   KIND,
    status: 'ACTIVE',
    OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
  };
  const [items, total] = await Promise.all([
    prisma.marketplaceItem.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: Math.min(limit, 200) }),
    prisma.marketplaceItem.count({ where }),
  ]);
  // The Open Market is its own board. A listing published there is public in a
  // different place, and showing it here as well would put one player on two
  // boards at once. Nothing written before channels existed has one, so every
  // existing listing stays exactly where it was.
  const direct = items.filter((i) => !isOpenMarket(i));
  const listings = await Promise.all(direct.map((i) => hydrateListing(i, actor.clubId)));
  const shown = listings.filter(Boolean);
  return { items: shown, total: total - (items.length - direct.length), page, limit };
}

// A club's own listings, for its own management surface — clearly the other
// question, answered by a different call.
export async function readOwnListings(actor: MarketActor) {
  const items = await prisma.marketplaceItem.findMany({
    where: { kind: KIND, clubId: actor.clubId, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' }, take: 200,
  });
  const listings = await Promise.all(items.map((i) => hydrateListing(i, actor.clubId)));
  return { items: listings.filter(Boolean) };
}

// ── settlement ───────────────────────────────────────────────────────────────
// The four movements, in one database transaction. The listing is claimed by a
// conditional update: only a row still ACTIVE can be flipped to CLOSED, and only
// one transaction can win that flip. Everything else in the transaction happens
// downstream of the claim, so a second buyer, a double-click and a retried
// request all reach the same place — `claimed.count === 0` — and stop there.
// Cyber Defense R14: a purchase moves the player from the selling club to the buying club, so it acts across clubs on a named system path.
export async function purchase(actor: MarketActor, listingId: string) {
  return runAsSystem('transfer-settlement', async () => await purchaseUnscoped(actor, listingId));
}

async function purchaseUnscoped(actor: MarketActor, listingId: string) {
  const item = await prisma.marketplaceItem.findUnique({ where: { id: listingId } });
  if (!item || item.kind !== KIND)  throw new NotFoundError('Transfer listing');
  if (item.clubId === actor.clubId) throw new ForbiddenError('A club cannot buy its own player');
  if (item.status !== 'ACTIVE')     throw new ConflictError('Listing no longer available');
  // A listing's window is part of the deal the seller agreed to. The market
  // query hides an expired listing and the screen disables its button, but
  // neither is a rule — a club that already holds the listingId could sign a
  // player after the auction it was offered in had closed. The deadline is
  // enforced here, where the transfer actually happens.
  if (item.validUntil && item.validUntil.getTime() <= Date.now()) {
    throw new ConflictError('That listing has expired');
  }

  const payload = (item.payload ?? {}) as Record<string, unknown>;
  const playerId = typeof payload.playerId === 'string' ? payload.playerId : null;
  const feeEur   = typeof payload.askingPriceEur === 'number' ? Math.round(payload.askingPriceEur) : null;
  if (!playerId || feeEur === null) throw new BadRequestError('Listing is missing its player or price');

  // A cheap early refusal so an obviously unaffordable click does not open a
  // transaction. The check that actually decides runs inside it, with the row
  // locked and the club's auction leads subtracted.
  const buyerBalance = await getBalance(actor.clubId);
  if (buyerBalance.availableEur < feeEur) throw new BadRequestError('Insufficient transfer budget');
  await ensureBalance(item.clubId);

  let cancelledAuction: { listingId: string; playerId: string | null; sellerClubId: string } | null = null;
  const result = await prisma.$transaction(async (tx) => {
    await assertCanSpend(tx, actor.clubId, feeEur);
    // ── the claim. Exactly one caller can take a listing out of ACTIVE. ──
    // The deadline is part of the claim as well as the check above, so a
    // listing that lapses between the two cannot still be taken.
    const claimed = await tx.marketplaceItem.updateMany({
      where: {
        id: listingId, kind: KIND, status: 'ACTIVE',
        OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
      },
      data:  { status: 'CLOSED' },
    });
    if (claimed.count === 0) throw new ConflictError('Listing no longer available');

    const player = await tx.player.findUnique({ where: { id: playerId } });
    if (!player) throw new NotFoundError('Player');
    if (player.clubId !== item.clubId) throw new ConflictError('That player no longer belongs to the selling club');

    // 1 + 2 · the same Player row changes hands. One identity, one record.
    const buyerTeam = await defaultTeamFor(tx, actor.clubId, player.position);
    await tx.player.update({
      where: { id: playerId },
      data:  { clubId: actor.clubId, teamId: buyerTeam?.id ?? null },
    });

    // 3 · the buyer pays, once
    await tx.clubTransferBalance.upsert({
      where:  { clubId: actor.clubId },
      update: { spentEur: { increment: BigInt(feeEur) } },
      create: { clubId: actor.clubId, ...NO_BUDGET, spentEur: BigInt(feeEur) },
    });
    // 4 · the seller is paid, once
    await tx.clubTransferBalance.upsert({
      where:  { clubId: item.clubId },
      update: { earnedEur: { increment: BigInt(feeEur) } },
      create: { clubId: item.clubId, ...NO_BUDGET, earnedEur: BigInt(feeEur) },
    });

    // everything else open on this player closes with the sale — the same
    // cleanup acceptOffer runs, so a third club's pending offer cannot survive
    // a purchase and sit there looking as though it could still complete.
    const { auctionListingId } = await closeCompetingState(tx, playerId, item.clubId);
    if (auctionListingId) {
      cancelledAuction = await cancelAuctionForSettlement(tx, auctionListingId, playerId, item.clubId);
    }

    // one completed transfer, in the shape the platform already records
    const history = await tx.athleteTransferHistory.create({
      data: {
        athleteId:   playerId,
        fromClubRef: item.clubId,
        toClubRef:   actor.clubId,
        feeCents:    BigInt(feeEur) * BigInt(100),
        currency:    'EUR',
        occurredAt:  new Date(),
        payload:     { listingId, fromTeamId: player.teamId ?? null, toTeamId: buyerTeam?.id ?? null } as Prisma.InputJsonValue,
      },
    });
    return { playerId, feeEur, historyId: history.id, sellerClubId: item.clubId, buyerClubId: actor.clubId };
  });

  // A completed transfer is news for both clubs, whichever route completed it.
  // The fixed-price path used to move the player and tell nobody, so a seller
  // learned he had sold somebody only by noticing the squad was smaller.
  await notifyCancelled(cancelledAuction);
  await archiveShortlistAfterTransfer(result.playerId, result.buyerClubId);
  const [sellerName, buyerName, player] = await Promise.all([
    clubNameOf(result.sellerClubId), clubNameOf(result.buyerClubId),
    prisma.player.findUnique({ where: { id: result.playerId }, select: { firstName: true, lastName: true } }),
  ]);
  const who = player ? `${player.firstName} ${player.lastName}` : 'A player';
  const note = {
    type: 'TRANSFER_COMPLETED', listingId, playerId: result.playerId, feeEur: result.feeEur,
    from: result.sellerClubId, to: result.buyerClubId, historyId: result.historyId, mode: 'FIXED_PRICE',
  };
  await notifyClub(result.sellerClubId, 'TRANSFER_COMPLETED',
    `${who} has left for ${buyerName} for ${fmt(result.feeEur)}.`, null, note);
  await notifyClub(result.buyerClubId, 'TRANSFER_COMPLETED',
    `${who} has joined from ${sellerName} for ${fmt(result.feeEur)}.`, null, note);

  emitTransferCompleted(result.sellerClubId, result.buyerClubId, result.playerId, { listingId }, 'PURCHASE', actor.userId);
  appendAuditEventAsync({
    actor: { userId: actor.userId, clubId: actor.clubId, ipAddress: null, userAgent: null },
    action: 'TRANSFER_SETTLED', entityType: 'MarketplaceItem', entityId: listingId,
    payload: { playerId: result.playerId, feeEur: result.feeEur, from: result.sellerClubId, to: result.buyerClubId },
  });
  return result;
}

async function clubNameOf(clubId: string) {
  const c = await prisma.club.findUnique({ where: { id: clubId }, select: { name: true } });
  return c?.name ?? 'Unknown / unavailable club';
}

// ── what a completed transfer leaves behind ──────────────────────────────────
// A sold player is not still for sale, not still being negotiated, and not
// still on offer to anybody. acceptOffer had always cleaned up after itself;
// purchase and the auction did not, so a third club's pending offer survived a
// sale — addressed to a club that no longer owned him, unable ever to complete,
// and sitting in both clubs' activity looking live.
//
// One function now, called by all three settlements inside their own
// transaction. It returns any live auction it found so the caller can cancel it
// properly rather than silently closing it.
export async function closeCompetingState(
  tx: Prisma.TransactionClient,
  playerId: string,
  formerClubId: string,
  opts: { exceptOfferId?: string } = {},
): Promise<{ auctionListingId: string | null }> {
  // he is not for sale any more
  await tx.playerContractStatus.updateMany({
    where: { playerId }, data: { isAvailableForTransfer: false },
  });
  // every other negotiation on him is over
  await tx.transferOffer.updateMany({
    where: {
      playerId, status: 'PENDING',
      ...(opts.exceptOfferId ? { id: { not: opts.exceptOfferId } } : {}),
    },
    data: { status: 'REJECTED', respondedAt: new Date() },
  });
  await tx.transferInterest.updateMany({
    where: { playerId, status: { in: ['OPEN', 'INVITED'] } },
    data: { status: 'CLOSED', respondedAt: new Date() },
  });
  await tx.playerOfferToClub.updateMany({
    where: { playerId, status: { in: ['OPEN', 'INVITED'] } },
    data: { status: 'CLOSED', respondedAt: new Date() },
  });

  // and any other advert the former owner still had out on him. A fixed-price
  // listing is CLOSED; an auction is handed back to the caller, because an
  // auction ends as CANCELLED with its bidders told, not as CLOSED in silence.
  let auctionListingId: string | null = null;
  const others = await tx.marketplaceItem.findMany({
    where: { kind: KIND, clubId: formerClubId, status: 'ACTIVE' },
    select: { id: true, payload: true },
  });
  for (const l of others) {
    const pl = (l.payload ?? {}) as Record<string, unknown>;
    if (pl.playerId !== playerId) continue;
    if (pl.mode === 'AUCTION') { auctionListingId = l.id; continue; }
    await tx.marketplaceItem.update({ where: { id: l.id }, data: { status: 'CLOSED' } });
  }
  return { auctionListingId };
}

// ── one live transaction per player ──────────────────────────────────────────
// A footballer can be in one negotiation at a time. Two live routes to the same
// player is not a richer market, it is a market that has to break one of them:
// before this, a club could table a direct offer for a player already at
// auction, and accepting it tore the auction down under the clubs that were
// bidding on it. So the two are made mutually exclusive at the point each one
// starts, on the server, from the database — never from what the screen showed.
export async function activeAuctionForPlayer(playerId: string): Promise<MarketplaceItem | null> {
  const open = await findActiveListingForPlayer(playerId);
  if (!open) return null;
  const pl = (open.payload ?? {}) as Record<string, unknown>;
  return pl.mode === 'AUCTION' ? open : null;
}

// A pending offer is a live negotiation on this player. Putting him on the
// market while one is open is the same collision seen from the other side.
export async function pendingOfferForPlayer(playerId: string) {
  return prisma.transferOffer.findFirst({
    where: { playerId, status: 'PENDING' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, sellerClubId: true, buyerClubId: true, feeEur: true },
  });
}

// ── helpers ──────────────────────────────────────────────────────────────────
export async function findActiveListingForPlayer(playerId: string): Promise<MarketplaceItem | null> {
  const rows = await prisma.marketplaceItem.findMany({ where: { kind: KIND, status: 'ACTIVE' }, take: 500 });
  return rows.find((r) => {
    const pl = (r.payload ?? {}) as Record<string, unknown>;
    return pl.playerId === playerId;
  }) ?? null;
}

// A listing is read by every other club on the platform, so the footballer on it
// goes through the one public projection. This used to hand back the whole
// Player row — his email address, his guardian's name, email and phone number,
// his medical and payment status and his coaches' notes — to anybody who opened
// the market.
async function hydrateListing(item: MarketplaceItem, viewerClubId?: string | null) {
  const pl = (item.payload ?? {}) as Record<string, unknown>;
  const playerId = typeof pl.playerId === 'string' ? pl.playerId : null;
  if (!playerId) return null;
  const player = await prisma.player.findUnique({ where: { id: playerId }, select: publicPlayerSelect });
  if (!player) return null;
  const club = await prisma.club.findUnique({ where: { id: item.clubId }, select: publicClubSelect });
  return {
    listingId:      item.id,
    status:         item.status,
    // Whose listing this is, from the reader's point of view — the same flag
    // /auctions has always carried. It decides what the screen offers, never
    // whether the row exists.
    isMine:         viewerClubId != null && item.clubId === viewerClubId,
    askingPriceEur: typeof pl.askingPriceEur === 'number' ? pl.askingPriceEur : 0,
    validUntil:     item.validUntil,
    createdAt:      item.createdAt,
    sellerClubId:   item.clubId,
    sellerClubName: club?.name ?? 'Unknown club',
    sellerClub:     club ?? UNKNOWN_CLUB(item.clubId),
    sellerTeamId:   typeof pl.sellerTeamId === 'string' ? pl.sellerTeamId : null,
    player:         toPublicPlayer(player),
  };
}

// PlayerContractStatus is the platform's existing record of whether a player may
// be transferred; keeping it truthful is part of listing, not a second store.
export async function setAvailability(
  tx: Prisma.TransactionClient, player: Player, actor: MarketActor, on: boolean,
) {
  const existing = await tx.playerContractStatus.findUnique({ where: { playerId: player.id } });
  if (existing) {
    await tx.playerContractStatus.update({
      where: { playerId: player.id },
      data:  { isAvailableForTransfer: on, updatedBy: actor.userId },
    });
    return;
  }
  await tx.playerContractStatus.create({
    data: {
      clubId: player.clubId, playerId: player.id,
      contractExpiry: player.contractUntil ?? new Date(Date.now() + 365 * 24 * 3600_000),
      isAvailableForTransfer: on, updatedBy: actor.userId,
    },
  });
}

// Where a bought player lands. The buying club's senior team unless it has none,
// in which case he is club-owned but unassigned — never silently dropped.
export async function defaultTeamFor(tx: Prisma.TransactionClient, clubId: string, _position: string) {
  return tx.team.findFirst({ where: { clubId, isActive: true, kind: 'SENIOR' }, orderBy: { createdAt: 'asc' } })
      ?? tx.team.findFirst({ where: { clubId, isActive: true }, orderBy: { createdAt: 'asc' } });
}

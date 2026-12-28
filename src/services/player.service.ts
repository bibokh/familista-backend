// Familista — Player service (Phase 2)
// ─────────────────────────────────────────────────────────────────────────
// All player CRUD is club-scoped: every read/write enforces that the
// caller's clubId matches the player's clubId (or the caller is SUPER_ADMIN).
// Soft-delete uses Player.isActive — physical delete is gated to admins only
// and goes through deletePlayerHard.
//
// Every privileged write writes one PlayerAuditLog row inside the same
// transaction as the mutation, so audit + state stay consistent on failure.

import {
  Player,
  PlayerPosition,
  MedicalStatus,
  PaymentStatus,
  PlayerAuditAction,
  PlayerAttribute,
  Prisma,
  TeamKind,
} from '@prisma/client';
import { prisma } from '../config/database';
import { NotFoundError, ForbiddenError, ConflictError } from '../utils/errors';
import {
  publishPlayerCreated, publishPlayerUpdated, publishPlayerPhotoAttached,
  publishPlayerProfileUpdated, publishPlayerStatusChanged, publishPlayerPositionChanged,
  publishPlayerTeamChanged, publishPlayerSquadAdded, publishPlayerSquadRemoved,
} from '../fabric/producers/players.producer';
import {
  publishMedicalStatusUpdated, publishMedicalAvailabilityChanged, availableForSelection,
} from '../fabric/producers/medical.producer';
import { withMedicalContext } from '../fabric/producers/medical-context';
import { logger } from '../utils/logger';
import { namedFields } from './player-recorded';

// ─────────────────────────────────────────────────────────────────────────
// DTOs
// ─────────────────────────────────────────────────────────────────────────

export interface CreatePlayerDto {
  firstName: string;
  lastName: string;
  number: number;
  position: PlayerPosition;
  nationality: string;
  flag: string;
  dateOfBirth: string;
  height: number;
  weight: number;

  preferredFoot?: 'RIGHT' | 'LEFT' | 'BOTH';
  overallRating?: number;
  potential?: number;
  marketValue?: number;
  weeklyWage?: number;
  contractUntil?: string;
  avatar?: string;

  // Phase 2
  email?: string;
  parentName?: string;
  parentEmail?: string;
  parentPhone?: string;
  medicalStatus?: MedicalStatus;
  paymentStatus?: PaymentStatus;
  isActive?: boolean;
  notes?: string;
  roles?: string | null;
  condition?: number;
  morale?: string | null;
  form?: number | null;
  joinedAt?: string;

  // Phase A
  teamId?: string | null;
}

export interface UpdatePlayerDto extends Partial<CreatePlayerDto> {
  condition?: number;
  isInjured?: boolean;
}

export type PlayerSortKey =
  | 'name' | 'number' | 'position' | 'overallRating' | 'joinedAt' | 'createdAt';

export interface PlayerFilters {
  position?:      PlayerPosition;
  isInjured?:     boolean;
  isActive?:      boolean;
  medicalStatus?: MedicalStatus;
  paymentStatus?: PaymentStatus;
  search?:        string;
  minRating?:     number;
  maxRating?:     number;
  sortBy?:        PlayerSortKey;
  sortOrder?:     'asc' | 'desc';
  page?:          number;
  limit?:         number;
  // Phase A — scope by team
  teamId?:        string | 'NULL';   // 'NULL' = unassigned (no team)
  /**
   * The teams whose players this caller may read, when they may not read all of
   * them. Resolved from the caller's memberships by the controller — never from
   * the request — so a search cannot return a squad the searcher is not on.
   * Undefined means unrestricted, which is what a platform administrator, a
   * club-wide staff membership and a legacy account with no memberships get.
   */
  teamScope?:     string[];
}

// Actor passed in by the controller for audit attribution.
export interface PlayerActor {
  userId:     string;
  clubId:     string;
  role?:      string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

const ORDER_KEY: Record<PlayerSortKey, Prisma.PlayerOrderByWithRelationInput> = {
  name:          { lastName: 'asc' },
  number:        { number: 'asc' },
  position:      { position: 'asc' },
  overallRating: { overallRating: 'desc' },
  joinedAt:      { joinedAt: 'desc' },
  createdAt:     { createdAt: 'desc' },
};

function orderClause(sortBy?: PlayerSortKey, sortOrder?: 'asc' | 'desc'): Prisma.PlayerOrderByWithRelationInput {
  const base = ORDER_KEY[sortBy ?? 'overallRating'];
  if (!sortOrder) return base;
  // Swap direction
  const [k] = Object.entries(base)[0];
  return { [k]: sortOrder } as Prisma.PlayerOrderByWithRelationInput;
}

function snapshot(p: Player): Record<string, unknown> {
  // Only persist scalar fields in the audit log — avoid huge nested includes.
  const {
    id, firstName, lastName, number, position, nationality, flag, dateOfBirth,
    height, weight, preferredFoot, overallRating, potential, condition, isInjured,
    marketValue, weeklyWage, contractUntil, avatar, email, parentName, parentEmail,
    parentPhone, medicalStatus, paymentStatus, isActive, notes, joinedAt, clubId,
  } = p;
  return {
    id, firstName, lastName, number, position, nationality, flag, dateOfBirth,
    height, weight, preferredFoot, overallRating, potential, condition, isInjured,
    marketValue, weeklyWage, contractUntil, avatar, email, parentName, parentEmail,
    parentPhone, medicalStatus, paymentStatus, isActive, notes, joinedAt, clubId,
  };
}

// Enforces uniqueness of shirt number within active players of the same club.
// We DON'T put a @@unique on the schema so the migration doesn't fail if any
// historical duplicates already exist.
// A shirt number belongs to a team: the First Team and the Under 17 each have their own number 10.
async function assertShirtNumberFree(
  clubId: string,
  teamId: string | null,
  number: number,
  excludePlayerId?: string,
): Promise<void> {
  const where: Prisma.PlayerWhereInput = {
    clubId,
    teamId,
    number,
    isActive: true,
    ...(excludePlayerId ? { NOT: { id: excludePlayerId } } : {}),
  };
  const clash = await prisma.player.findFirst({ where, select: { id: true, firstName: true, lastName: true } });
  if (clash) {
    throw new ConflictError(
      `Shirt #${number} is already taken by ${clash.firstName} ${clash.lastName}`,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────

export async function getPlayers(clubId: string, filters: PlayerFilters = {}) {
  const {
    position, isInjured, isActive, medicalStatus, paymentStatus,
    search, minRating, maxRating, sortBy, sortOrder,
    page = 1, limit = 50,
  } = filters;
  const skip = (page - 1) * limit;

  const where: Prisma.PlayerWhereInput = {
    clubId,
    ...(position           && { position }),
    ...(medicalStatus      && { medicalStatus }),
    ...(paymentStatus      && { paymentStatus }),
    ...(isInjured !== undefined && { isInjured }),
    // Soft-deleted players (isActive=false) must NOT leak into the default
    // list — otherwise DELETE looks reverted after refresh / re-login.
    // Callers wanting archived rows pass ?isActive=false explicitly.
    isActive: isActive === undefined ? true : isActive,
    ...(filters.teamId === 'NULL' ? { teamId: null } : filters.teamId ? { teamId: filters.teamId } : {}),
    // A player belongs to a team, and a team's squad is that team's private
    // content. A caller who works on some of the club's teams sees the players
    // of those teams — and the club's players who are on no team at all, who
    // belong to no team workspace and are therefore nobody's private data.
    // A caller who works on none of them never reaches here: the route refuses
    // them before the query is built.
    // Written as AND rather than as a second OR: the search below is already an
    // OR, and two of them in one object would silently replace each other.
    ...(filters.teamScope
      ? { AND: [{ OR: [{ teamId: { in: filters.teamScope } }, { teamId: null }] }] }
      : {}),
    ...((minRating != null || maxRating != null) && {
      overallRating: {
        ...(minRating != null ? { gte: minRating } : {}),
        ...(maxRating != null ? { lte: maxRating } : {}),
      },
    }),
    ...(search && {
      OR: [
        { firstName:   { contains: search, mode: 'insensitive' } },
        { lastName:    { contains: search, mode: 'insensitive' } },
        { nationality: { contains: search, mode: 'insensitive' } },
        { email:       { contains: search, mode: 'insensitive' } },
      ],
    }),
  };

  const [players, total] = await Promise.all([
    prisma.player.findMany({
      where,
      include: {
        attributes: { orderBy: { recordedAt: 'desc' }, take: 1 },
        gpsData:    { orderBy: { recordedAt: 'desc' }, take: 1 },
        injuries:   { where: { returnedAt: null }, orderBy: { injuredAt: 'desc' }, take: 1 },
        device:     { select: { serialNumber: true, isOnline: true, batteryLevel: true } },
      },
      orderBy: orderClause(sortBy, sortOrder),
      skip,
      take: limit,
    }),
    prisma.player.count({ where }),
  ]);

  return { players, total, page, limit };
}

export async function getPlayerById(id: string, clubId: string) {
  const player = await prisma.player.findUnique({
    where: { id },
    include: {
      attributes: { orderBy: { recordedAt: 'desc' }, take: 1 },
      gpsData:    { orderBy: { recordedAt: 'desc' }, take: 10 },
      injuries:   { orderBy: { injuredAt: 'desc' } },
      matchStats: {
        include: { match: { select: { homeTeam: true, awayTeam: true, scheduledAt: true, result: true } } },
        orderBy: { match: { scheduledAt: 'desc' } },
        take: 10,
      },
      device: true,
    },
  });

  if (!player) throw new NotFoundError('Player');
  if (player.clubId !== clubId) throw new ForbiddenError();

  return player;
}

// ─────────────────────────────────────────────────────────────────────────
// WRITE (every mutation also writes a PlayerAuditLog row)
// ─────────────────────────────────────────────────────────────────────────

// Validate the requested teamId belongs to the actor's club (or is null), and
// hand back the squad's KIND. The kind comes off a query that already runs —
// one more column on a row we were fetching anyway — and it is what lets the
// fabric tell an academy move from a first-team one without a second read.
async function assertTeamInClub(
  clubId: string,
  teamId: string | null | undefined,
): Promise<TeamKind | null> {
  if (!teamId) return null;
  const team = await prisma.team.findUnique({
    where: { id: teamId }, select: { clubId: true, isActive: true, kind: true },
  });
  if (!team)                       throw new NotFoundError('Team');
  if (team.clubId !== clubId)      throw new ForbiddenError();
  return team.kind;
}

/** The kind of squad a player is in now, when nobody has already looked it up. */
async function teamKindOf(teamId: string | null | undefined): Promise<TeamKind | null> {
  if (!teamId) return null;
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { kind: true } });
  return team?.kind ?? null;
}

/**
 * Did this field actually MOVE?
 *
 * Dates and enums both arrive as strings on the DTO and as objects or enums on
 * the row, so a plain `!==` would call every resent date a change. Compared
 * through their own string forms, which is the comparison a person means.
 */
function differs(dto: Record<string, unknown>, before: Record<string, unknown>, field: string): boolean {
  const next = dto[field];
  const prev = before[field];
  if (next == null || prev == null) return next !== prev;
  if (prev instanceof Date) return new Date(String(next)).getTime() !== prev.getTime();
  return String(next) !== String(prev);
}

/** Every event this service may produce. One union, so the switch is total. */
type PlayerEventType =
  | 'player.created' | 'player.updated' | 'player.photo.attached'
  | 'player.profile.updated' | 'player.status.changed' | 'player.position.changed'
  | 'player.team.changed' | 'player.squad.added' | 'player.squad.removed';

/**
 * What a particular event needs beyond the player itself.
 *
 * Deliberately narrow: field NAMES, position TOKENS and team KINDS. There is no
 * member of this type into which a date of birth, a parent's telephone number,
 * a medical status or a wage could be put.
 */
interface PlayerEventDetail {
  changedFields?: readonly string[];
  from?: string | null;
  to?: string | null;
  teamKind?: string | null;
}

/**
 * Tell the Data Fabric that a player changed.
 *
 * WHY THIS IS NOT INSIDE THE TRANSACTION
 *
 * The audit row is written inside it, because audit and state must agree even
 * when the write fails. An EVENT is the opposite case: it announces a fact to
 * the rest of the platform, and announcing a change that then rolled back is
 * worse than not announcing it at all. So this is called after the commit, on
 * the value the commit produced.
 *
 * WHY THE PAYLOAD IS THIS SMALL
 *
 * A player row carries a date of birth, a parent's email and phone, a medical
 * status and free-text notes. None of that belongs in an event that fans out to
 * subscribers, a live owner view and eventually a broker — so the payload names
 * WHICH FIELDS changed and never what they changed to. A consumer that needs
 * the values reads the player through the service that authorises it.
 *
 * The publisher is detached and never rejects into its caller: a squad update
 * must not fail, or wait, because the fabric is unwell. Registration, payload
 * validation and the live-stream decision all happen inside it — see
 * `fabric/producers/players.producer.ts`, which is the only place a Players
 * event type or payload shape is declared.
 */
function emitPlayerEvent(
  eventType: PlayerEventType,
  actor: PlayerActor,
  player: Pick<Player, 'id' | 'clubId' | 'teamId'>,
  detail: PlayerEventDetail = {},
): void {
  const ctx = {
    playerId: player.id,
    clubId:   player.clubId,
    teamId:   player.teamId ?? null,
    actorUserId: actor.userId,
  };
  const kind = detail.teamKind ?? null;

  switch (eventType) {
    case 'player.created':          publishPlayerCreated(ctx, kind); return;
    case 'player.updated':          publishPlayerUpdated(ctx, detail.changedFields ?? [], kind); return;
    case 'player.photo.attached':   publishPlayerPhotoAttached(ctx, kind); return;
    case 'player.profile.updated':  publishPlayerProfileUpdated(ctx, detail.changedFields ?? [], kind); return;
    case 'player.status.changed':   publishPlayerStatusChanged(ctx, detail.changedFields ?? [], kind); return;
    case 'player.position.changed': publishPlayerPositionChanged(ctx, detail.from ?? null, detail.to ?? null, kind); return;
    case 'player.team.changed':     publishPlayerTeamChanged(ctx, detail.from ?? null, detail.to ?? null); return;
    case 'player.squad.added':      publishPlayerSquadAdded(ctx, detail.to ?? kind); return;
    case 'player.squad.removed':    publishPlayerSquadRemoved(ctx, detail.from ?? kind); return;
    default: return;
  }
}

/**
 * The fields that make up a player's PERSON, as opposed to his football.
 *
 * This is the group that holds a date of birth, a parent's name, a parent's
 * email and a parent's telephone number — a child's personal data and the
 * contact details of the adult responsible for them. A change to any of it
 * produces `player.profile.updated`, which the registry classifies RESTRICTED,
 * so a consumer can refuse the whole category without having to know which
 * field moved. The event still carries only the NAMES.
 */
const PROFILE_FIELDS = new Set([
  'firstName', 'lastName', 'nationality', 'flag', 'dateOfBirth',
  'height', 'weight', 'preferredFoot', 'avatar',
  'email', 'parentName', 'parentEmail', 'parentPhone',
]);

/**
 * The fields that describe whether a player is available, and on what terms.
 *
 * `medicalStatus` is in here and its VALUE never leaves the database. What
 * travels is the name of the field that moved — "a medical field changed" is
 * not medical information about a child; "he tore his ACL" is.
 */
const STATUS_FIELDS = new Set(['medicalStatus', 'paymentStatus', 'isActive', 'isInjured', 'condition']);

export async function createPlayer(actor: PlayerActor, dto: CreatePlayerDto): Promise<Player> {
  await assertShirtNumberFree(actor.clubId, dto.teamId ?? null, dto.number);
  const teamKind = await assertTeamInClub(actor.clubId, dto.teamId ?? null);

  const created = await prisma.$transaction(async (tx) => {
    const player = await tx.player.create({
      data: {
        firstName:    dto.firstName,
        lastName:     dto.lastName,
        number:       dto.number,
        position:     dto.position,
        nationality:  dto.nationality,
        flag:         dto.flag,
        dateOfBirth:  new Date(dto.dateOfBirth),
        height:       dto.height,
        weight:       dto.weight,
        preferredFoot:dto.preferredFoot,
        overallRating:dto.overallRating,
        // Nobody named a value or a wage: none is recorded, rather than the columns' sample amounts.
        potential:    dto.potential ?? dto.overallRating,
        marketValue:  dto.marketValue ?? 0,
        weeklyWage:   dto.weeklyWage ?? 0,
        roles:        dto.roles,
        morale:       dto.morale,
        form:         dto.form,
        contractUntil:dto.contractUntil ? new Date(dto.contractUntil) : undefined,
        avatar:       dto.avatar,
        email:        dto.email,
        parentName:   dto.parentName,
        parentEmail:  dto.parentEmail,
        parentPhone:  dto.parentPhone,
        medicalStatus:dto.medicalStatus,
        paymentStatus:dto.paymentStatus,
        isActive:     dto.isActive ?? true,
        notes:        dto.notes,
        condition:    dto.condition,
        joinedAt:     dto.joinedAt ? new Date(dto.joinedAt) : undefined,
        teamId:       dto.teamId ?? null,
        clubId:       actor.clubId,
      },
    });
    await tx.playerAuditLog.create({
      data: {
        playerId: player.id,
        clubId:   actor.clubId,
        userId:   actor.userId,
        action:   PlayerAuditAction.CREATE,
        after:    { ...snapshot(player), recorded: namedFields(dto) } as Prisma.InputJsonValue,
        ipAddress: actor.ipAddress ?? undefined,
        userAgent: actor.userAgent ?? undefined,
      },
    });
    return player;
  });

  // After the commit. See `emitPlayerEvent`. ONE event: a player arriving is a
  // player arriving, and firing `squad.added` beside it because he arrived with
  // a team would be the same fact said twice.
  emitPlayerEvent('player.created', actor, created, { teamKind });
  return created;
}

export async function updatePlayer(actor: PlayerActor, id: string, dto: UpdatePlayerDto): Promise<Player> {
  const existing = await getPlayerById(id, actor.clubId);

  const number = dto.number ?? existing.number;
  const teamId = dto.teamId === undefined ? existing.teamId : dto.teamId;
  if (number !== existing.number || (teamId ?? null) !== (existing.teamId ?? null)) {
    await assertShirtNumberFree(actor.clubId, teamId ?? null, number, id);
  }
  // The kind of squad he is moving INTO, from the check that already runs.
  let nextTeamKind: TeamKind | null = null;
  if (dto.teamId !== undefined) {
    nextTeamKind = await assertTeamInClub(actor.clubId, dto.teamId);
  }

  // Captured BEFORE the transaction. Read afterwards they would depend on the
  // update returning an object distinct from the one `existing` points at,
  // which is true of Prisma and is not a thing to rely on.
  const previousAvatar = existing.avatar;
  const previousPosition = existing.position;
  const previousTeamId = existing.teamId ?? null;

  const updated = await prisma.$transaction(async (tx) => {
    const data: Prisma.PlayerUpdateInput = {
      ...(dto.firstName     !== undefined && { firstName:     dto.firstName }),
      ...(dto.lastName      !== undefined && { lastName:      dto.lastName }),
      ...(dto.number        !== undefined && { number:        dto.number }),
      ...(dto.position      !== undefined && { position:      dto.position }),
      ...(dto.nationality   !== undefined && { nationality:   dto.nationality }),
      ...(dto.flag          !== undefined && { flag:          dto.flag }),
      ...(dto.dateOfBirth   !== undefined && { dateOfBirth:   new Date(dto.dateOfBirth) }),
      ...(dto.height        !== undefined && { height:        dto.height }),
      ...(dto.weight        !== undefined && { weight:        dto.weight }),
      ...(dto.preferredFoot !== undefined && { preferredFoot: dto.preferredFoot }),
      ...(dto.overallRating !== undefined && { overallRating: dto.overallRating }),
      ...(dto.potential     !== undefined && { potential:     dto.potential }),
      ...(dto.condition     !== undefined && { condition:     dto.condition }),
      ...(dto.isInjured     !== undefined && { isInjured:     dto.isInjured }),
      ...(dto.marketValue   !== undefined && { marketValue:   dto.marketValue }),
      ...(dto.weeklyWage    !== undefined && { weeklyWage:    dto.weeklyWage }),
      ...(dto.contractUntil !== undefined && { contractUntil: dto.contractUntil ? new Date(dto.contractUntil) : null }),
      ...(dto.avatar        !== undefined && { avatar:        dto.avatar }),
      ...(dto.email         !== undefined && { email:         dto.email }),
      ...(dto.parentName    !== undefined && { parentName:    dto.parentName }),
      ...(dto.parentEmail   !== undefined && { parentEmail:   dto.parentEmail }),
      ...(dto.parentPhone   !== undefined && { parentPhone:   dto.parentPhone }),
      ...(dto.medicalStatus !== undefined && { medicalStatus: dto.medicalStatus }),
      ...(dto.paymentStatus !== undefined && { paymentStatus: dto.paymentStatus }),
      ...(dto.isActive      !== undefined && { isActive:      dto.isActive }),
      ...(dto.notes         !== undefined && { notes:         dto.notes }),
      ...(dto.roles         !== undefined && { roles:         dto.roles }),
      ...(dto.morale        !== undefined && { morale:        dto.morale }),
      ...(dto.form          !== undefined && { form:          dto.form }),
      ...(dto.joinedAt      !== undefined && { joinedAt:      new Date(dto.joinedAt) }),
      ...(dto.teamId        !== undefined && { teamId:        dto.teamId ?? null }),
    };

    const row = await tx.player.update({ where: { id }, data });

    // Specialised audit actions when status changes
    let action: PlayerAuditAction = PlayerAuditAction.UPDATE;
    if      (dto.medicalStatus !== undefined && dto.medicalStatus !== existing.medicalStatus) action = PlayerAuditAction.MEDICAL_STATUS_CHANGED;
    else if (dto.paymentStatus !== undefined && dto.paymentStatus !== existing.paymentStatus) action = PlayerAuditAction.PAYMENT_STATUS_CHANGED;
    else if (dto.isActive === false && existing.isActive)                                     action = PlayerAuditAction.DEACTIVATE;
    else if (dto.isActive === true  && !existing.isActive)                                    action = PlayerAuditAction.REACTIVATE;

    await tx.playerAuditLog.create({
      data: {
        playerId: id,
        clubId:   actor.clubId,
        userId:   actor.userId,
        action,
        before:   snapshot(existing as Player) as Prisma.InputJsonValue,
        after:    { ...snapshot(row), recorded: namedFields(dto) } as Prisma.InputJsonValue,
        ipAddress: actor.ipAddress ?? undefined,
        userAgent: actor.userAgent ?? undefined,
      },
    });
    return row;
  });

  // After the commit, and derived from the DTO rather than from a diff of the
  // rows: `dto` is exactly the set of fields the caller asked to change, which
  // is what an observer wants to know. Field names only — see `emitPlayerEvent`.
  const changedFields = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);

  // The squad he is in NOW. Already known when the caller moved him; read once
  // otherwise, and not at all when he is in no squad.
  const currentTeamKind = dto.teamId !== undefined
    ? nextTeamKind
    : await teamKindOf(updated.teamId);

  // THE UMBRELLA. Fires for every successful update, whatever changed.
  emitPlayerEvent('player.updated', actor, updated, { changedFields, teamKind: currentTeamKind });

  // ── and the specific facts, each only when that thing actually MOVED ──────
  //
  // Not when the field merely appeared in the request: a PUT that resends a
  // player's existing position has not changed his position, and an event
  // saying otherwise is a lie a consumer would act on. Every one of these is a
  // different fact with a different name and a different sensitivity, which is
  // why they sit alongside `player.updated` rather than replacing it — the same
  // arrangement `player.photo.attached` has always had.

  // A photograph is its own event because it is its own kind of fact: the
  // taxonomy classifies `player.photo.attached` as RESTRICTED, where an
  // ordinary update is CONFIDENTIAL, and a consumer filtering on sensitivity
  // must be able to tell them apart without reading the payload.
  if (dto.avatar !== undefined && dto.avatar !== previousAvatar) {
    emitPlayerEvent('player.photo.attached', actor, updated, { teamKind: currentTeamKind });
  }

  // The person, as opposed to the footballer. RESTRICTED, because this is the
  // group that holds a date of birth and a parent's contact details.
  const asRecord = dto as unknown as Record<string, unknown>;
  const beforeRecord = existing as unknown as Record<string, unknown>;
  const profileChanged = changedFields.filter(
    (f) => PROFILE_FIELDS.has(f) && differs(asRecord, beforeRecord, f),
  );
  emitPlayerEvent('player.profile.updated', actor, updated, {
    changedFields: profileChanged, teamKind: currentTeamKind,
  });

  // Availability and standing. Names only — `medicalStatus` never travels.
  const statusChanged = changedFields.filter(
    (f) => STATUS_FIELDS.has(f) && differs(asRecord, beforeRecord, f),
  );
  emitPlayerEvent('player.status.changed', actor, updated, {
    changedFields: statusChanged, teamKind: currentTeamKind,
  });

  // ── and the same commit, told to the MEDICAL source ──────────────────────
  //
  // Not a second copy of the event above, and not a widening of it. The Players
  // event says WHICH FIELD NAMES a squad update touched, one of which happens
  // to be `medicalStatus`; it stays exactly as it was. These say that a medical
  // transition occurred, under `source = medical`, where a medical consumer,
  // an audit rule or a retention policy can find it without subscribing to
  // every squad edit in the club.
  //
  // Neither carries the status. `medical.status.updated` says only that it
  // moved; `medical.availability.changed` says only whether he can be selected,
  // and fires only when that boolean actually flips — RECOVERING to INJURED is
  // a real medical transition and is not a change in availability.
  if (dto.medicalStatus !== undefined && dto.medicalStatus !== existing.medicalStatus) {
    const ctx = {
      playerId: updated.id, clubId: updated.clubId,
      actorUserId: actor.userId, teamKind: currentTeamKind,
    };
    withMedicalContext(ctx, publishMedicalStatusUpdated);

    const wasAvailable = availableForSelection(existing.medicalStatus);
    const nowAvailable = availableForSelection(updated.medicalStatus);
    if (wasAvailable !== nowAvailable) {
      withMedicalContext(ctx, (c) => publishMedicalAvailabilityChanged(c, nowAvailable));
    }
  }

  if (dto.position !== undefined && dto.position !== previousPosition) {
    emitPlayerEvent('player.position.changed', actor, updated, {
      from: previousPosition, to: updated.position, teamKind: currentTeamKind,
    });
  }

  // A squad move is exactly one of three things, and never two of them.
  if (dto.teamId !== undefined && (dto.teamId ?? null) !== previousTeamId) {
    const previousKind = await teamKindOf(previousTeamId);
    if (previousTeamId === null)      emitPlayerEvent('player.squad.added',   actor, updated, { to: nextTeamKind });
    else if (updated.teamId === null) emitPlayerEvent('player.squad.removed', actor, updated, { from: previousKind });
    else emitPlayerEvent('player.team.changed', actor, updated, { from: previousKind, to: nextTeamKind });
  }

  return updated;
}

// Soft-delete: flips isActive=false and writes a DEACTIVATE audit row.
// Use `deletePlayerHard` for irreversible removal (CLUB_ADMIN only).
export async function softDeletePlayer(actor: PlayerActor, id: string, reason?: string): Promise<void> {
  const existing = await getPlayerById(id, actor.clubId);
  if (!existing.isActive) return; // idempotent
  await prisma.$transaction(async (tx) => {
    await tx.player.update({ where: { id }, data: { isActive: false } });
    await tx.playerAuditLog.create({
      data: {
        playerId: id,
        clubId:   actor.clubId,
        userId:   actor.userId,
        action:   PlayerAuditAction.DEACTIVATE,
        before:   snapshot(existing as Player) as Prisma.InputJsonValue,
        reason,
        ipAddress: actor.ipAddress ?? undefined,
        userAgent: actor.userAgent ?? undefined,
      },
    });
  });

  // After the commit, and only when something actually changed — the early
  // return above means an already-inactive player produces no event. The
  // REASON is not carried: it is free text somebody typed about a person, it is
  // already in the player audit log where it is read under authorisation, and
  // an observability surface is not where it belongs.
  emitPlayerEvent('player.status.changed', actor, existing as Player, {
    changedFields: ['isActive'],
    teamKind: await teamKindOf(existing.teamId),
  });
}

export async function reactivatePlayer(actor: PlayerActor, id: string, reason?: string): Promise<Player> {
  const existing = await getPlayerById(id, actor.clubId);
  if (existing.isActive) return existing as Player;
  const reactivated = await prisma.$transaction(async (tx) => {
    const updated = await tx.player.update({ where: { id }, data: { isActive: true } });
    await tx.playerAuditLog.create({
      data: {
        playerId: id,
        clubId:   actor.clubId,
        userId:   actor.userId,
        action:   PlayerAuditAction.REACTIVATE,
        after:    snapshot(updated) as Prisma.InputJsonValue,
        reason,
        ipAddress: actor.ipAddress ?? undefined,
        userAgent: actor.userAgent ?? undefined,
      },
    });
    return updated;
  });

  // Same rule, the other direction. An already-active player returned early and
  // reaches no event.
  emitPlayerEvent('player.status.changed', actor, reactivated, {
    changedFields: ['isActive'],
    teamKind: await teamKindOf(reactivated.teamId),
  });
  return reactivated;
}

// Hard delete — physical removal. Kept for backwards compatibility but
// the route is locked to CLUB_ADMIN. Audit row is written BEFORE delete so
// the audit survives the cascade.
export async function deletePlayerHard(actor: PlayerActor, id: string, reason?: string): Promise<void> {
  const existing = await getPlayerById(id, actor.clubId);
  await prisma.$transaction(async (tx) => {
    await tx.playerAuditLog.create({
      data: {
        playerId: id,
        clubId:   actor.clubId,
        userId:   actor.userId,
        action:   PlayerAuditAction.DELETE,
        before:   snapshot(existing as Player) as Prisma.InputJsonValue,
        reason,
        ipAddress: actor.ipAddress ?? undefined,
        userAgent: actor.userAgent ?? undefined,
      },
    });
    await tx.player.delete({ where: { id } });
  });
}

// ─────────────────────────────────────────────────────────────────────────
// GPS
// ─────────────────────────────────────────────────────────────────────────

export async function addGpsData(
  playerId: string,
  clubId: string,
  data: {
    topSpeed: number;
    avgSpeed: number;
    distance: number;
    sprintCount: number;
    heartRateAvg: number;
    heartRateMax: number;
    playerLoad: number;
    riskScore?: number;
    sessionType?: string;
    sessionId?: string;
  },
) {
  await getPlayerById(playerId, clubId);
  return prisma.playerGpsData.create({ data: { ...data, playerId } });
}

// ─────────────────────────────────────────────────────────────────────────
// Summaries
// ─────────────────────────────────────────────────────────────────────────

export async function getPlayerSeasonStats(playerId: string, clubId: string) {
  const { teamId } = await getPlayerById(playerId, clubId);

  const stats = await prisma.playerMatchStat.aggregate({
    where: { playerId },
    _sum: { goals: true, assists: true, minutesPlayed: true, shots: true, passes: true, tackles: true },
    _avg: { rating: true, passAccuracy: true },
    _count: { id: true },
  });

  const gps = await prisma.playerGpsData.aggregate({
    where: { playerId },
    _avg: { topSpeed: true, avgSpeed: true, distance: true, heartRateAvg: true, playerLoad: true },
    _max: { topSpeed: true },
  });

  return { teamId, stats: { matchStats: stats, gpsAverages: gps } };
}

export async function getPlayerAttendance(playerId: string, clubId: string) {
  const { teamId } = await getPlayerById(playerId, clubId);

  // Training attendance via PlayerTrainingStat rows. Only schema-valid fields
  // are aggregated here; richer metrics (rpe / load / distance) live on the
  // Phase O TrainingAttendanceRecord + Phase K BiomechanicalPacket surfaces.
  const [aggregate, recent] = await Promise.all([
    prisma.playerTrainingStat.aggregate({
      where:  { playerId },
      _count: { _all: true },
      _avg:   { rating: true },
    }),
    prisma.playerTrainingStat.findMany({
      where:   { playerId },
      include: { session: { select: { id: true, title: true, scheduledAt: true, duration: true } } },
      orderBy: { session: { scheduledAt: 'desc' } },
      take:    10,
    }),
  ]);

  const attendance = {
    aggregate: {
      sessions:  aggregate._count?._all ?? 0,
      avgRating: aggregate._avg?.rating ?? null,
    },
    recent: recent.map((r) => ({
      sessionId:   r.session.id,
      title:       r.session.title,
      scheduledAt: r.session.scheduledAt,
      durationMin: r.session.duration,
      attended:    r.attended,
      rating:      r.rating,
      notes:       r.notes,
    })),
  };
  return { teamId, attendance };
}

// ─────────────────────────────────────────────────────────────────────────
// Audit reads
// ─────────────────────────────────────────────────────────────────────────

export async function getPlayerAudit(
  playerId: string,
  clubId: string,
  opts: { page?: number; limit?: number; action?: PlayerAuditAction } = {},
) {
  const { teamId } = await getPlayerById(playerId, clubId);
  const page  = Math.max(1, opts.page  ?? 1);
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const where: Prisma.PlayerAuditLogWhereInput = {
    playerId,
    clubId,
    ...(opts.action ? { action: opts.action } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.playerAuditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip:    (page - 1) * limit,
      take:    limit,
    }),
    prisma.playerAuditLog.count({ where }),
  ]);
  return { items: rows, teamId, total, page, limit };
}

// ─────────────────────────────────────────────────────────────────────────
// Performance / Player Attributes
// ─────────────────────────────────────────────────────────────────────────

export interface AttributeDto {
  speed?:     number; // stored as pace
  agility?:   number;
  stamina?:   number;
  strength?:  number;
  balance?:   number;
  reaction?:  number; // stored as reflexes
  technique?: number; // stored as dribbling
  passing?:   number;
  shooting?:  number;
  defending?: number; // stored as tackling
}

function mapAttr(a: PlayerAttribute) {
  return {
    id:        a.id,
    playerId:  a.playerId,
    recordedAt:a.recordedAt,
    speed:     a.pace,
    agility:   a.agility,
    stamina:   a.stamina,
    strength:  a.strength,
    balance:   a.balance,
    reaction:  a.reflexes,
    technique: a.dribbling,
    passing:   a.passing,
    shooting:  a.shooting,
    defending: a.tackling,
  };
}

export async function recordPlayerAttributes(
  actor: PlayerActor,
  playerId: string,
  dto: AttributeDto,
): Promise<ReturnType<typeof mapAttr>> {
  const player = await prisma.player.findUnique({
    where:  { id: playerId },
    select: { clubId: true },
  });
  if (!player) throw new NotFoundError('Player');
  if (player.clubId !== actor.clubId) throw new ForbiddenError();

  const attr = await prisma.playerAttribute.create({
    data: {
      playerId,
      pace:      dto.speed     ?? null,
      agility:   dto.agility   ?? null,
      stamina:   dto.stamina   ?? null,
      strength:  dto.strength  ?? null,
      balance:   dto.balance   ?? null,
      reflexes:  dto.reaction  ?? null,
      dribbling: dto.technique ?? null,
      passing:   dto.passing   ?? null,
      shooting:  dto.shooting  ?? null,
      tackling:  dto.defending ?? null,
    },
  });
  return mapAttr(attr);
}

export async function getPlayerAttributeHistory(
  actor: PlayerActor,
  playerId: string,
): Promise<ReturnType<typeof mapAttr>[]> {
  const player = await prisma.player.findUnique({
    where:  { id: playerId },
    select: { clubId: true },
  });
  if (!player) throw new NotFoundError('Player');
  if (player.clubId !== actor.clubId) throw new ForbiddenError();

  const attrs = await prisma.playerAttribute.findMany({
    where:   { playerId },
    orderBy: { recordedAt: 'desc' },
  });
  return attrs.map(mapAttr);
}

export async function getSquadPerformance(clubId: string) {
  const players = await prisma.player.findMany({
    where: { clubId, isActive: true },
    select: {
      id: true, firstName: true, lastName: true,
      number: true, position: true, overallRating: true, avatar: true,
      attributes: { orderBy: { recordedAt: 'desc' }, take: 1 },
    },
    orderBy: { overallRating: 'desc' },
  });
  return players.map((p) => ({
    id:            p.id,
    firstName:     p.firstName,
    lastName:      p.lastName,
    number:        p.number,
    position:      p.position,
    overallRating: p.overallRating,
    avatar:        p.avatar,
    attributes:    p.attributes[0] ? mapAttr(p.attributes[0]) : null,
  }));
}

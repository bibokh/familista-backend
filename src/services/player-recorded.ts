// ─────────────────────────────────────────────────────────────────────────
// A player's condition, medical status and payment status, only where somebody
// recorded them.
//
// The three columns are NOT NULL with a default (100, HEALTHY and PAID), so a
// row nobody has said anything about reads as "fully fit", "healthy" and "has
// paid". None of them is a fact. Until the columns can hold "not recorded"
// themselves, this module answers it from what the platform already keeps:
//
//   • any value other than the column's default was entered by somebody;
//   • the default itself counts when the player's audit log says it was named
//     (`after.recorded`, written by player.service on every create and update),
//     or that the player held another value before.
//
// Everything that shows or computes with one of them reads it through here, and
// gets null when it is not recorded. Being available is another matter: it is
// `isInjured`, which is false until somebody reports an injury.
// ─────────────────────────────────────────────────────────────────────────
import type { MedicalStatus, PaymentStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';

/** What the columns hold when nobody named a value (prisma/schema.prisma, model Player). */
export const UNRECORDED_DEFAULTS = { condition: 100, medicalStatus: 'HEALTHY', paymentStatus: 'PAID' } as const;

/** The fields whose default must not pass for a statement. */
export const RECORDED_FIELDS = ['condition', 'medicalStatus', 'paymentStatus'] as const;
export type RecordedField = (typeof RECORDED_FIELDS)[number];

type Row = {
  id: string;
  condition?: number | null;
  medicalStatus?: MedicalStatus | string | null;
  paymentStatus?: PaymentStatus | string | null;
};
export type Recorded<T> = { [K in keyof T]: K extends RecordedField ? T[K] | null : T[K] };

/** The fields of `dto` whose recording has to be remembered: named, and with a value. */
export function namedFields(dto: object): RecordedField[] {
  const d = dto as Partial<Record<RecordedField, unknown>>;
  return RECORDED_FIELDS.filter((f) => d[f] !== undefined && d[f] !== null);
}

const evidenceOf = (field: RecordedField): Prisma.PlayerAuditLogWhereInput[] => [
  { after: { path: ['recorded'], array_contains: [field] } },
  { AND: [
    { before: { path: [field], not: UNRECORDED_DEFAULTS[field] } },
    { after: { path: [field], equals: UNRECORDED_DEFAULTS[field] } },
  ] },
];

/** Of these players, the ones whose default value in `field` was named by somebody. */
async function namedDefault(field: RecordedField, rows: readonly Row[]): Promise<Set<string>> {
  const ids = rows.filter((r) => r[field] === UNRECORDED_DEFAULTS[field]).map((r) => r.id);
  if (!ids.length) return new Set();
  const found = await prisma.playerAuditLog.findMany({
    where: { playerId: { in: [...new Set(ids)] }, OR: evidenceOf(field) },
    select: { playerId: true },
    distinct: ['playerId'],
  });
  return new Set(found.map((f) => f.playerId));
}

/** The same players, with null where the value is the column's default and nobody named it. */
export async function withRecorded<T extends Row>(rows: readonly T[]): Promise<Recorded<T>[]> {
  const named = await Promise.all(RECORDED_FIELDS.map((f) => namedDefault(f, rows)));
  return rows.map((row) => {
    const out: Row = { ...row };
    RECORDED_FIELDS.forEach((f, i) => {
      if (out[f] === UNRECORDED_DEFAULTS[f] && !named[i].has(row.id)) out[f] = null;
    });
    return out as Recorded<T>;
  });
}

/** One player, the same way. */
export async function withRecordedOne<T extends Row>(row: T): Promise<Recorded<T>> {
  return (await withRecorded([row]))[0];
}

/** A match sheet or a training register, with the players on it the same way. */
export async function sheetWithRecorded<L extends { player: Row }, S extends { playerStats: L[] }>(
  sheet: S & { playerStats: L[] },
): Promise<Omit<S, 'playerStats'> & { playerStats: Array<Omit<L, 'player'> & { player: Recorded<L['player']> }> }> {
  const { playerStats, ...rest } = sheet;
  const players = await withRecorded<L['player']>(playerStats.map((line) => line.player));
  return { ...rest, playerStats: playerStats.map((line, i) => ({ ...line, player: players[i] })) };
}

/**
 * Familista Design Studio — the Platform Owner's rollout control (M8a): which clubs the Club Design Studio, and each of
 * its parts, is released to.
 *
 * The studio (`club_design_studio`) is open in every club by default, as a permanent Club Workspace destination; the
 * Owner can close it for one club ("off") and its four parts follow it (entitlements.ts). Until now the only way to release it was the dormant admin router, so no mounted route could. This
 * control reaches exactly these five keys of a club's limits and nothing else: each is set "on" (a club override that
 * enables it), "off" (one that disables it) or "default" (no override: the club's plan and the flag decide). Changes
 * are single SQL statements on the arrays (atomic, never a read-modify-write), and audited with the club.
 *
 * The Owner's alone: mounted behind authenticate and assertPlatformOwner (src/routes/product-design.routes.ts).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { NotFoundError } from '../../utils/errors';
import { ownerAudit } from '../manufacturing/supplier.service';
import { CLOSED_BY_DEFAULT, DESIGN_PARTS, clubStudioEnabled, designParts, type DesignPart } from './entitlements';
import { CLUB_DESIGN_FEATURE } from './service';
import type { DesignActor } from './service';

export type RolloutKey = 'studio' | DesignPart;
export type Setting = 'on' | 'off' | 'default';
export const ROLLOUT_KEYS: Readonly<Record<RolloutKey, string>> = Object.freeze({ studio: CLUB_DESIGN_FEATURE, ...DESIGN_PARTS });
const ORDER: RolloutKey[] = ['studio', 'teamKit', 'brandKit', 'manufacturing', 'reviews', 'assistant'];
export const ROLLOUT_CLUB_LIMIT = 500;

function settingsOf(limits: { featuresEnabled: string[]; featuresDisabled: string[] } | null): Record<RolloutKey, Setting> {
  const out = {} as Record<RolloutKey, Setting>;
  for (const k of ORDER) {
    const key = ROLLOUT_KEYS[k];
    out[k] = limits?.featuresDisabled.includes(key) ? 'off' : limits?.featuresEnabled.includes(key) ? 'on' : 'default';
  }
  return out;
}

/** What each club has: its overrides for the five keys and what they amount to, with the same rules the routes enforce. */
async function effectiveOf(clubId: string) {
  const studio = await clubStudioEnabled(clubId);
  return { studio, ...(await designParts(clubId)) };
}

/** A page of clubs (Design System Control pages through a thousand; the studio room's Club releases reads the first). */
export async function listRollout(opts: { q?: string; offset?: number; limit?: number } = {}) {
  const take = Math.min(Math.max(opts.limit ?? ROLLOUT_CLUB_LIMIT, 1), ROLLOUT_CLUB_LIMIT);
  const where = opts.q ? { name: { contains: opts.q, mode: 'insensitive' as const } } : {};
  const total = await prisma.club.count({ where });
  const clubs = await prisma.club.findMany({
    where, skip: Math.max(opts.offset ?? 0, 0),
    orderBy: [{ name: 'asc' }, { id: 'asc' }], take,
    select: { id: true, name: true, plan: true, limits: { select: { featuresEnabled: true, featuresDisabled: true } } },
  });
  const flags = await prisma.featureFlag.findMany({ where: { key: { in: Object.values(ROLLOUT_KEYS) } }, select: { key: true, defaultEnabled: true, enabledForPlans: true } });
  const rows = await Promise.all(clubs.map(async (c) => ({ id: c.id, name: c.name, plan: c.plan, settings: settingsOf(c.limits), effective: await effectiveOf(c.id) })));
  return {
    keys: ORDER.map((k) => {
      const f = flags.find((x) => x.key === ROLLOUT_KEYS[k]);
      // A flag not in the database is on (the studio, and the parts within it), except manufacturing (entitlements.ts).
      return { key: k, feature: ROLLOUT_KEYS[k], plans: f ? f.enabledForPlans : [], defaultEnabled: f ? f.defaultEnabled : !CLOSED_BY_DEFAULT.includes(k as DesignPart), inDatabase: !!f };
    }),
    clubs: rows, truncated: clubs.length === ROLLOUT_CLUB_LIMIT, limit: ROLLOUT_CLUB_LIMIT, total, offset: Math.max(opts.offset ?? 0, 0), pageSize: take,
  };
}

/** Sets some of a club's five keys; the others, and every other feature of the club, are left as they are. */
export async function setRollout(actor: DesignActor, clubId: string, changes: Partial<Record<RolloutKey, Setting>>) {
  const keys = ORDER.filter((k) => changes[k] !== undefined);
  const club = await prisma.club.findUnique({ where: { id: clubId }, select: { id: true } });
  if (!club) throw new NotFoundError('Club');
  await prisma.$transaction(async (tx) => {
    const before = settingsOf(await tx.organizationLimits.findUnique({ where: { clubId }, select: { featuresEnabled: true, featuresDisabled: true } }));
    await tx.organizationLimits.upsert({ where: { clubId }, create: { clubId }, update: {} });
    for (const k of keys) {
      const key = ROLLOUT_KEYS[k], to = changes[k] as Setting;
      // One statement per key: out of both arrays, then into the one its setting names.
      await tx.$executeRaw(Prisma.sql`UPDATE "OrganizationLimits"
        SET "featuresEnabled"  = CASE WHEN ${to} = 'on'  THEN array_append(array_remove("featuresEnabled", ${key}), ${key})  ELSE array_remove("featuresEnabled", ${key}) END,
            "featuresDisabled" = CASE WHEN ${to} = 'off' THEN array_append(array_remove("featuresDisabled", ${key}), ${key}) ELSE array_remove("featuresDisabled", ${key}) END
        WHERE "clubId" = ${clubId}`);
    }
    const changed = keys.filter((k) => before[k] !== changes[k]).map((k) => ({ key: ROLLOUT_KEYS[k], from: before[k], to: changes[k] }));
    if (changed.length) {
      await ownerAudit(tx, actor, { action: 'design.rollout.changed', resourceType: 'Club', resourceId: clubId, clubId,
        metadata: { changed }, message: 'The Club Design Studio’s release to a club was changed' });
    }
  });
  const limits = await prisma.organizationLimits.findUnique({ where: { clubId }, select: { featuresEnabled: true, featuresDisabled: true } });
  return { club: { id: clubId, settings: settingsOf(limits), effective: await effectiveOf(clubId) } };
}

/**
 * The platform default of one of the six keys: the FeatureFlag row's defaultEnabled (created from the catalogue's name
 * when the database has none). A club's own override still wins either way. Audited; the plans list is left as it is.
 */
export async function setRolloutDefault(actor: DesignActor, key: RolloutKey, enabled: boolean) {
  const feature = ROLLOUT_KEYS[key];
  await prisma.$transaction(async (tx) => {
    const before = await tx.featureFlag.findUnique({ where: { key: feature }, select: { id: true, defaultEnabled: true } });
    const saved = before
      ? await tx.featureFlag.update({ where: { key: feature }, data: { defaultEnabled: enabled }, select: { id: true } })
      : await tx.featureFlag.create({ data: { key: feature, name: `Design Studio: ${key}`, defaultEnabled: enabled, enabledForPlans: [] }, select: { id: true } });
    if (!before || before.defaultEnabled !== enabled) {
      await ownerAudit(tx, actor, { action: 'design.rollout.default.changed', resourceType: 'FeatureFlag', resourceId: saved.id,
        metadata: { key: feature, from: before ? before.defaultEnabled : null, to: enabled }, message: 'A Design Studio platform default was changed' });
    }
  });
  return (await listRollout({ limit: 1 })).keys;
}

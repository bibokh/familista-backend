/**
 * Familista Design Studio — what a club's plan includes (M7a). Entitlements are configuration, enforced on the server;
 * no price is invented or shown here.
 *
 * `club_design_studio` is the studio itself, in every Club Workspace by default (the Owner's decision of 30 November
 * 2026: each club has its own isolated studio): a club override first (Club releases can switch it off for one club),
 * then the club's plan, then the flag's default, and a flag not in the database is on. See clubStudioEnabled.
 * Inside it, three parts can each be restricted by plan or by a club override:
 *   club_design_team_kit       team rosters, collections and their order sheet (M3)
 *   club_design_brand_kit      the brand kit: colours and logos (M2c)
 *   club_design_manufacturing  requests for quotation and orders (M4)
 *   club_design_reviews        comments on a saved version, and a club administrator's approval (M7b)
 * A part is evaluated in the same order as any feature, with one difference: a part whose flag is not in the database is
 * on, since it is part of a studio the club is already entitled to. So the parts change nothing until the Owner sets
 * them, and a part is never on where the studio is off.
 */
import { prisma } from '../../config/database';
import { CLUB_DESIGN_FEATURE } from './service';

export const DESIGN_PARTS = Object.freeze({
  teamKit: 'club_design_team_kit',
  brandKit: 'club_design_brand_kit',
  manufacturing: 'club_design_manufacturing',
  reviews: 'club_design_reviews',
  /** The design agents' assistance in the club's studio (Design System Control's design-specific stop). */
  assistant: 'club_design_assistant',
} as const);
export type DesignPart = keyof typeof DESIGN_PARTS;
export interface DesignParts { teamKit: boolean; brandKit: boolean; manufacturing: boolean; reviews: boolean; assistant: boolean }
export const NO_PARTS: Readonly<DesignParts> = Object.freeze({ teamKit: false, brandKit: false, manufacturing: false, reviews: false, assistant: false });
/**
 * Parts that are off unless the Owner turns them on. Manufacturing starts a supplier conversation, so it fails closed:
 * with no flag row it is off (the other parts follow the studio), and its catalogue default is off.
 */
export const CLOSED_BY_DEFAULT: readonly DesignPart[] = Object.freeze(['manufacturing']);

/**
 * Whether the club has its Design Studio. The same order as any feature (an Owner override for the club, then its
 * plan, then the flag's default), except that a flag not in the database is ON: the studio is part of every Club
 * Workspace. What it may do commercially stays with its parts (manufacturing is closed by default) and with services
 * that are not configured (payments, suppliers). Not a security boundary: tenancy is the database's.
 */
export async function clubStudioEnabled(clubId: string): Promise<boolean> {
  if (!clubId) return false;
  const limits = await prisma.organizationLimits.findUnique({ where: { clubId }, select: { featuresEnabled: true, featuresDisabled: true } });
  if (limits?.featuresDisabled.includes(CLUB_DESIGN_FEATURE)) return false;
  if (limits?.featuresEnabled.includes(CLUB_DESIGN_FEATURE)) return true;
  const club = await prisma.club.findUnique({ where: { id: clubId }, select: { plan: true } });
  if (!club) return false;
  const flag = await prisma.featureFlag.findUnique({ where: { key: CLUB_DESIGN_FEATURE }, select: { defaultEnabled: true, enabledForPlans: true } });
  if (!flag) return true;
  return flag.enabledForPlans.includes(club.plan) || flag.defaultEnabled;
}

/** Whether one part is included for the club, assuming the studio is (the caller checks the studio). */
export async function designPartEnabled(clubId: string, part: DesignPart): Promise<boolean> {
  const key = DESIGN_PARTS[part];
  const limits = await prisma.organizationLimits.findUnique({ where: { clubId }, select: { featuresEnabled: true, featuresDisabled: true } });
  if (limits?.featuresDisabled.includes(key)) return false;
  if (limits?.featuresEnabled.includes(key)) return true;
  const flag = await prisma.featureFlag.findUnique({ where: { key }, select: { defaultEnabled: true, enabledForPlans: true } });
  if (!flag) return !CLOSED_BY_DEFAULT.includes(part);
  const club = await prisma.club.findUnique({ where: { id: clubId }, select: { plan: true } });
  if (!club) return false;
  return flag.enabledForPlans.includes(club.plan) || flag.defaultEnabled;
}

/** Every part, for the session's capabilities: all off where the studio is off. */
export async function designParts(clubId: string): Promise<DesignParts> {
  if (!(await clubStudioEnabled(clubId))) return { ...NO_PARTS };
  const [teamKit, brandKit, manufacturing, reviews, assistant] = await Promise.all([
    designPartEnabled(clubId, 'teamKit'), designPartEnabled(clubId, 'brandKit'), designPartEnabled(clubId, 'manufacturing'), designPartEnabled(clubId, 'reviews'),
    designPartEnabled(clubId, 'assistant'),
  ]);
  return { teamKit, brandKit, manufacturing, reviews, assistant };
}

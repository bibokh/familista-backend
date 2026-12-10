// People & Access — roles, permissions and the effective-access inspector.
//
// Nothing here defines a permission. Every answer is read from the code that
// enforces it: ROLE_RANK and the membership guards for club roles, the
// capability matrix for platform roles, access-levels for Owner authority. A
// change to any of those changes this view, and a test pins the two together.

import { MembershipRole } from '@prisma/client';
import { prisma } from '../../config/database';
import { NotFoundError } from '../../utils/errors';
import { ROLE_RANK, meetsMembershipRank, strongestMembershipRole } from '../../middleware/tenant.middleware';
import { manageableRolesBelow } from '../../services/membership.service';
import { capabilityMatrix } from '../../middleware/admin-rbac.middleware';
import { isOperableLifecycle } from '../club-lifecycle.service';
import { IMMUTABLE_RULES } from './policies';
import { PeopleActor, ownerRead, text } from './shared';

/** How the club roles group on screen. Every MembershipRole appears exactly once (pinned by a test). */
export const CLUB_ROLE_GROUPS: ReadonlyArray<{ group: string; roles: MembershipRole[] }> = Object.freeze([
  { group: 'Club leadership', roles: [MembershipRole.CLUB_OWNER, MembershipRole.CLUB_ADMIN] },
  { group: 'Technical staff', roles: [MembershipRole.HEAD_COACH, MembershipRole.ASSISTANT_COACH, MembershipRole.GOALKEEPING_COACH, MembershipRole.FITNESS_COACH, MembershipRole.TECHNICAL_COACH, MembershipRole.TACTICAL_COACH, MembershipRole.PERFORMANCE_COACH] },
  { group: 'Academy', roles: [MembershipRole.YOUTH_COACH] },
  { group: 'Performance and medical', roles: [MembershipRole.ANALYST, MembershipRole.MEDICAL_STAFF, MembershipRole.PHYSIO] },
  { group: 'Recruitment and operations', roles: [MembershipRole.SCOUT, MembershipRole.FINANCE_MANAGER] },
  { group: 'Players and families', roles: [MembershipRole.PLAYER, MembershipRole.PARENT] },
  { group: 'Devices', roles: [MembershipRole.DEVICE] },
]);

/**
 * Whether the operator console that reads scoped platform roles is mounted in
 * this build. It is not (src/routes/index.ts mounts neither admin router), so a
 * scoped role is a recorded assignment with declared capabilities and no
 * surface yet. A test fails if a router is mounted without this changing.
 */
export const OPERATOR_CONSOLE_MOUNTED = false;

export async function rolesSurface(actor: PeopleActor) {
  await ownerRead(actor);
  const club = CLUB_ROLE_GROUPS.map((g) => ({
    group: g.group,
    roles: g.roles.map((role) => ({
      role,
      rank: ROLE_RANK[role] ?? 0,
      clubWide: meetsMembershipRank([role], MembershipRole.CLUB_ADMIN),
      presidentOnlyByOwner: role === MembershipRole.CLUB_OWNER,
      manages: manageableRolesBelow([role]),
    })),
  }));
  return {
    platform: {
      owner: { reachesSystem: true, description: 'The Platform Owner: the SUPER_ADMIN account role, or an active PLATFORM_OWNER assignment.' },
      matrix: capabilityMatrix(),
      operatorConsoleMounted: OPERATOR_CONSOLE_MOUNTED,
    },
    club,
    scopes: ['CLUB', 'TEAM'],
    invariants: IMMUTABLE_RULES.filter((r) => r.domain === 'Delegation'),
  };
}

/**
 * What one account may do, and why: in one club, or across every club it
 * belongs to. Effective access is what the guards would answer for it now;
 * inherited access is what comes from platform authority rather than a
 * membership; restrictions are the refusals it would meet.
 */
export async function inspectAccess(actor: PeopleActor, q: { userId?: unknown; clubId?: unknown }) {
  await ownerRead(actor);
  const userId = text(q.userId, 64);
  const clubFilter = text(q.clubId, 64);
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, firstName: true, lastName: true, role: true, isActive: true,
      platformAdmin: { select: { role: true, isActive: true } },
      memberships: {
        where: clubFilter ? { clubId: clubFilter } : {},
        select: {
          id: true, clubId: true, role: true, isActive: true, status: true, teamId: true,
          club: { select: { name: true, lifecycle: true } }, team: { select: { name: true } },
        },
      },
    },
  });
  if (!u) throw new NotFoundError('User');
  const owner = String(u.role) === 'SUPER_ADMIN' || (u.platformAdmin?.isActive === true && String(u.platformAdmin.role) === 'PLATFORM_OWNER');
  const scoped = u.platformAdmin && !owner ? { role: String(u.platformAdmin.role), active: u.platformAdmin.isActive } : null;

  const byClub = new Map<string, typeof u.memberships>();
  for (const m of u.memberships) byClub.set(m.clubId, [...(byClub.get(m.clubId) ?? []), m]);

  const clubs = [...byClub.entries()].map(([clubId, ms]) => {
    const live = ms.filter((m) => m.isActive && String(m.status) === 'ACTIVE');
    const roles = live.map((m) => m.role);
    const strongest = strongestMembershipRole(roles);
    const operable = isOperableLifecycle(ms[0]?.club?.lifecycle ?? null);
    const clubWideRow = live.some((m) => m.teamId === null);
    const restrictions: string[] = [];
    if (!u.isActive) restrictions.push('Account suspended: no session works anywhere');
    if (!operable) restrictions.push('Club suspended or archived: its workspace is closed');
    if (ms.some((m) => m.isActive && String(m.status) !== 'ACTIVE')) restrictions.push('A membership here is suspended');
    if (!owner) restrictions.push('Cannot appoint, replace or demote a president');
    if (!owner && strongest) restrictions.push(`Cannot manage a role ranked ${ROLE_RANK[strongest] ?? 0} or above`);
    return {
      clubId, clubName: ms[0]?.club?.name ?? null, lifecycle: String(ms[0]?.club?.lifecycle ?? ''),
      memberships: ms.map((m) => ({ id: m.id, role: String(m.role), active: m.isActive, status: String(m.status), team: m.team?.name ?? null })),
      effective: {
        strongestRole: strongest,
        rank: strongest ? ROLE_RANK[strongest] ?? 0 : 0,
        clubWide: owner || clubWideRow,
        teams: clubWideRow ? [] : live.map((m) => m.team?.name).filter((n): n is string => !!n),
        manageClub: owner || meetsMembershipRank(roles, MembershipRole.CLUB_ADMIN),
        manageableRoles: owner ? (Object.values(MembershipRole) as MembershipRole[]) : manageableRolesBelow(roles),
        appointPresident: owner,
      },
      restrictions,
    };
  });

  return {
    user: { id: u.id, name: `${u.firstName} ${u.lastName}`.trim(), email: u.email, accountRole: String(u.role), status: u.isActive ? 'ACTIVE' : 'SUSPENDED' },
    platform: {
      owner,
      scoped,
      inherited: owner
        ? 'Owner authority: every club, every role, SYSTEM.'
        : scoped ? 'A scoped platform role: no club authority and no SYSTEM.' : 'None: access comes only from memberships.',
    },
    clubs,
  };
}

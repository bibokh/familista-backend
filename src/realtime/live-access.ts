// Familista — Who may open a live match subscription
// ─────────────────────────────────────────────────────────────────────────
// One rule for the match WebSocket and the match SSE stream, and the same rule
// a request to /api/v1/matches/:id already meets (team-scope.middleware.ts,
// requireMatchTeamAccess): the club boundary first, then, for a match filed
// against a team, private sight of that team through the team access service.
// A live stream is that team's private work as it happens; being in the same
// club is not enough to watch it.

import { assertAnyTeamPrivateAccess, assertCanViewTeamPrivate } from '../identity/team-access.service';
import type { UserRole } from '@prisma/client';
import { roleForTeams } from '../identity/club-standing';
import type { LiveView } from '../security/biometric-telemetry';
import { PERFORMANCE_ROLES, holdsClubRole, type ClubRoleHolder } from '../security/club-roles';
import { ForbiddenError, NotFoundError } from '../utils/errors';

export interface LiveViewer {
  userId: string;
  clubId: string | null | undefined;
  role:   string | null | undefined;
}

export interface LiveMatch {
  clubId: string;
  teamId: string | null | undefined;
}

/** What the subscription belongs to and who opened it, as far as what is shown depends on it. */
export interface LiveReader extends ClubRoleHolder { role?: UserRole | null; clubId?: string | null }

/**
 * How `reader` sees what happens on a team's channel: in the role they hold
 * for THAT team, as a request naming the team would (security/role-reach.ts).
 */
export function liveViewOf(reader: LiveReader, teamId: string | null | undefined): LiveView {
  const role = reader.role && teamId && !reader.isPlatformOwner ? roleForTeams(reader.role, reader.clubAssignments ?? [], [teamId]) : reader.role;
  return { role, readsLoad: holdsClubRole(reader, PERFORMANCE_ROLES, teamId), reader };
}

const actorOf = (viewer: LiveViewer) => ({ userId: viewer.userId, clubId: viewer.clubId ?? '', role: viewer.role ?? undefined });
const refusal = (err: unknown) => err instanceof ForbiddenError || err instanceof NotFoundError;

/** Whether `viewer` may subscribe to `match` live. Never throws for a refusal. */
export async function mayWatchMatchLive(viewer: LiveViewer, match: LiveMatch): Promise<boolean> {
  if (viewer.role !== 'SUPER_ADMIN' && match.clubId !== viewer.clubId) return false;
  if (!match.teamId) return true;     // a match filed against no team keeps the club scope
  try {
    await assertCanViewTeamPrivate(actorOf(viewer), match.teamId);
    return true;
  } catch (err) {
    if (refusal(err)) return false;
    throw err;
  }
}

/**
 * Whether `viewer` may subscribe to a training session live: the club, then
 * the rule a read of the session meets (team-scope.middleware.ts,
 * requireTrainingSessionAccess) — private sight of its team, or, for a session
 * filed against no team, private sight of some team in the club.
 */
export async function mayWatchTrainingLive(viewer: LiveViewer, session: LiveMatch): Promise<boolean> {
  if (viewer.role !== 'SUPER_ADMIN' && session.clubId !== viewer.clubId) return false;
  try {
    if (session.teamId) await assertCanViewTeamPrivate(actorOf(viewer), session.teamId);
    else await assertAnyTeamPrivateAccess(actorOf(viewer));
    return true;
  } catch (err) {
    if (refusal(err)) return false;
    throw err;
  }
}

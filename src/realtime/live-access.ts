// Familista — Who may open a live match subscription
// ─────────────────────────────────────────────────────────────────────────
// One rule for the match WebSocket and the match SSE stream, and the same rule
// a request to /api/v1/matches/:id already meets (team-scope.middleware.ts,
// requireMatchTeamAccess): the club boundary first, then, for a match filed
// against a team, private sight of that team through the team access service.
// A live stream is that team's private work as it happens; being in the same
// club is not enough to watch it.

import { assertCanViewTeamPrivate } from '../identity/team-access.service';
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

/** Whether `viewer` may subscribe to `match` live. Never throws for a refusal. */
export async function mayWatchMatchLive(viewer: LiveViewer, match: LiveMatch): Promise<boolean> {
  if (viewer.role !== 'SUPER_ADMIN' && match.clubId !== viewer.clubId) return false;
  if (!match.teamId) return true;     // a match filed against no team keeps the club scope
  try {
    await assertCanViewTeamPrivate(
      { userId: viewer.userId, clubId: viewer.clubId ?? '', role: viewer.role ?? undefined },
      match.teamId,
    );
    return true;
  } catch (err) {
    if (err instanceof ForbiddenError || err instanceof NotFoundError) return false;
    throw err;
  }
}

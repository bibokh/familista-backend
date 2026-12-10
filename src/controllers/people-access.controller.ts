// SYSTEM › People & Access — HTTP shim over src/platform/people-access/*.
//
// Every handler is the Platform Owner's. The services check that themselves
// (and audit a refused write); this file only turns a request into arguments
// and a result into a response. No token, link or secret is added to a
// response here that the service did not decide to return.

import { Request, Response, NextFunction, RequestHandler } from 'express';
import { sendSuccess } from '../utils/response';
import type { PeopleActor } from '../platform/people-access/shared';
import * as users from '../platform/people-access/users';
import * as presidents from '../platform/people-access/presidents';
import * as admins from '../platform/people-access/platform-admins';
import * as roles from '../platform/people-access/roles';
import * as auditView from '../platform/people-access/audit';
import * as policies from '../platform/people-access/policies';
import { audit, ownerRead, ownerWrite } from '../platform/people-access/shared';

function actorOf(req: Request): PeopleActor {
  const u = req.user as unknown as { id?: string; role?: string; clubId?: string } | undefined;
  return {
    userId: u?.id ?? '',
    clubId: u?.clubId ?? null,
    role: u?.role,
    ipAddress: req.ip ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
  };
}

const body = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body : {});

function handle(run: (req: Request, actor: PeopleActor) => Promise<unknown>, message?: string): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      return sendSuccess(res, await run(req, actorOf(req)), message);
    } catch (err) { return next(err); }
  };
}

export const overview = handle((_req, a) => auditView.overviewFigures(a));

export const listUsers = handle((req, a) => users.listUsers(a, req.query));
export const userDetail = handle((req, a) => users.userDetail(a, req.params.userId));
export const suspendUser = handle((req, a) => users.suspendUser(a, req.params.userId, body(req).reason), 'Account suspended');
export const reactivateUser = handle((req, a) => users.reactivateUser(a, req.params.userId, body(req).reason), 'Account reactivated');
export const sendRecovery = handle((req, a) => users.sendRecovery(a, req.params.userId), 'Recovery email sent');
export const endUserSessions = handle((req, a) => users.endSessions(a, req.params.userId, body(req).reason), 'Sessions ended');

export const listSessions = handle((req, a) => users.listSessions(a, req.query));
export const endSession = handle((req, a) => users.endSession(a, req.params.sessionId), 'Session ended');

export const listPresidents = handle((req, a) => presidents.listPresidents(a, req.query));
export const presidentHistory = handle((req, a) => presidents.presidentHistory(a, req.query));
export const appointPresident = handle((req, a) => presidents.appointPresident(a, req.params.clubId, body(req)), 'President appointed');
export const replacePresident = handle((req, a) => presidents.replacePresident(a, req.params.clubId, body(req)), 'President replaced');
export const inviteSuccessor = handle((req, a) => presidents.inviteSuccessor(a, req.params.clubId, body(req)), 'Invitation created');
export const resendPresidential = handle((req, a) => presidents.resendPresidentialInvitation(a, req.params.invitationId), 'Invitation resent');
export const revokePresidential = handle((req, a) => presidents.revokePresidentialInvitation(a, req.params.invitationId, body(req).reason), 'Invitation revoked');

export const listPlatformAdmins = handle((_req, a) => admins.listPlatformAdmins(a));
export const appointPlatformAdmin = handle((req, a) => admins.appointPlatformAdmin(a, body(req)), 'Administrator appointed');
export const changePlatformAdminRole = handle((req, a) => admins.changePlatformAdminRole(a, req.params.adminId, body(req)), 'Role changed');
export const suspendPlatformAdmin = handle((req, a) => admins.setPlatformAdminActive(a, req.params.adminId, false, body(req).reason), 'Administrator suspended');
export const reactivatePlatformAdmin = handle((req, a) => admins.setPlatformAdminActive(a, req.params.adminId, true, body(req).reason), 'Administrator reactivated');
export const revokePlatformAdmin = handle((req, a) => admins.revokePlatformAdmin(a, req.params.adminId, body(req).reason), 'Administrator removed');

export const rolesSurface = handle((_req, a) => roles.rolesSurface(a));
export const inspectAccess = handle((req, a) => roles.inspectAccess(a, req.query));

export const listPolicies = handle(async (_req, a) => {
  await ownerRead(a);
  return { immutable: policies.IMMUTABLE_RULES, configurable: await policies.listPolicies() };
});

export const changePolicy = handle(async (req, a) => {
  const key = req.params.key;
  const t = { type: 'AccessPolicy', id: key };
  await ownerWrite(a, 'policy.change', 'ACCESS', t);
  const b = body(req);
  const out = await policies.writePolicy(key, b.value, b.reason, b.expectedVersion, a.userId);
  await audit(a, 'policy.change', 'ACCESS', t, 'SUCCESS', { reason: String(b.reason ?? '').trim(), from: String(out.before), to: String(out.after), version: out.version });
  return out;
}, 'Policy changed');

export const searchAudit = handle((req, a) => auditView.searchAudit(a, req.query));

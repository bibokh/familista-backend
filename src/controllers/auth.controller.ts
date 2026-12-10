import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as authService from '../services/auth.service';
import * as passwordResetService from '../services/password-reset.service';
import { sendSuccess } from '../utils/response';
import { ForbiddenError } from '../utils/errors';
import { config } from '../config';

// ─── Cookie helpers ────────────────────────────────────────────────────────────

// The SPA is hosted on its own origin (e.g. https://familista-v5.onrender.com)
// while the API lives on https://familista-backend.onrender.com. Those are
// cross-site, so the auth cookies must be SameSite=None to be sent on the
// SPA's fetch() calls — and SameSite=None REQUIRES Secure (https). In local
// dev (http, same-site) we fall back to Lax so cookies still work without TLS.
const CROSS_SITE_SAME_SITE = config.isProd ? ('none' as const) : ('lax' as const);
const COOKIE_SECURE        = config.isProd; // https on Render; required for SameSite=None

/** 15-minute access-token cookie — HttpOnly, Secure + SameSite=None in production. */
const ACCESS_COOKIE_OPTS = {
  httpOnly:  true,
  secure:    COOKIE_SECURE,
  sameSite:  CROSS_SITE_SAME_SITE,
  maxAge:    15 * 60 * 1000,           // 15 min in ms
  path:      '/',
};

/** 7-day refresh-token cookie — path-restricted to auth endpoints. */
const REFRESH_COOKIE_OPTS = {
  httpOnly:  true,
  secure:    COOKIE_SECURE,
  sameSite:  CROSS_SITE_SAME_SITE,
  maxAge:    7 * 24 * 60 * 60 * 1000, // 7 days in ms
  path:      '/api',                   // sent on all /api/* paths
};

/**
 * Exported so the invitation controller can end its flow the same way
 * registration does — signed in, with the same cookie options — rather than
 * growing a second, subtly different copy of them.
 */
export function setAuthCookies(res: Response, tokens: authService.TokenPair): void {
  res.cookie('access_token',  tokens.accessToken,  ACCESS_COOKIE_OPTS);
  res.cookie('refresh_token', tokens.refreshToken, REFRESH_COOKIE_OPTS);
}

function clearAuthCookies(res: Response): void {
  res.clearCookie('access_token',  { ...ACCESS_COOKIE_OPTS,  maxAge: 0 });
  res.clearCookie('refresh_token', { ...REFRESH_COOKIE_OPTS, maxAge: 0 });
}

/** Resolve refresh token: prefer HttpOnly cookie, fall back to request body. */
function resolveRefreshToken(req: Request): string | undefined {
  return (req.cookies as Record<string, string>)?.refresh_token
      || req.body?.refreshToken;
}

// ─── Validation schemas ────────────────────────────────────────────────────────

const loginSchema = z.object({
  body: z.object({
    email:    z.string().email(),
    password: z.string().min(1),
  }),
});

const changePasswordSchema = z.object({
  body: z.object({
    currentPassword: z.string().min(1),
    newPassword:     z.string().min(8),
  }),
});

// ─── Controllers ───────────────────────────────────────────────────────────────

/**
 * Self-registration is closed (Final Security Closure, Task 1).
 *
 * It used to create an account tied to whatever club the body named, with a
 * staff role the body chose — and since a request's club comes from the
 * account and most routes authorise by role, that was a working membership of
 * any club for anybody who knew its id. An account for a club now comes only
 * from that club's invitation (`/invitations/accept-with-account`), where the
 * club, the address and the role are the invitation's, never the caller's.
 *
 * Refused before the body is read and before the database is touched: nothing
 * about the request decides anything.
 */
export class SelfRegistrationClosedError extends ForbiddenError {
  public readonly code = 'SELF_REGISTRATION_CLOSED';
  constructor() { super('Accounts are created by invitation from a club. Ask your club to invite you.'); }
}

export async function register(_req: Request, _res: Response, next: NextFunction) {
  return next(new SelfRegistrationClosedError());
}

export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    await loginSchema.parseAsync({ body: req.body });
    const result = await authService.loginUser(req.body.email, req.body.password, {
      ipAddress: req.ip ?? null,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 256) : null,
    });
    if (authService.isLoginChallenge(result)) {
      // Cyber Defense, Step 7: the password was right and this account also
      // requires a code. No cookies, no tokens; the challenge is single-use.
      res.setHeader('Cache-Control', 'no-store');
      return sendSuccess(res, result, 'Enter your two-step sign-in code');
    }
    setAuthCookies(res, result.tokens);
    return sendSuccess(res, result, 'Login successful');
  } catch (err) { return next(err); }
}

const loginMfaSchema = z.object({
  body: z.object({
    challenge: z.string().min(1).max(200),
    code:      z.string().trim().min(6).max(32),
  }),
});

/** POST /auth/login/mfa — the second step; the only way from a challenge to a session. */
export async function loginMfa(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = await loginMfaSchema.parseAsync({ body: req.body ?? {} });
    const result = await authService.completeMfaLogin(parsed.body.challenge, parsed.body.code, {
      ipAddress: req.ip ?? null,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 256) : null,
    });
    res.setHeader('Cache-Control', 'no-store');
    setAuthCookies(res, result.tokens);
    return sendSuccess(res, result, 'Login successful');
  } catch (err) { return next(err); }
}

export async function refresh(req: Request, res: Response, next: NextFunction) {
  try {
    const token = resolveRefreshToken(req);
    if (!token) {
      // Zod-compatible 400 for missing token
      await z.object({ body: z.object({ refreshToken: z.string().min(1) }) })
        .parseAsync({ body: {} });
    }
    const tokens = await authService.refreshTokens(token!);
    setAuthCookies(res, tokens);
    return sendSuccess(res, tokens, 'Token refreshed');
  } catch (err) { return next(err); }
}

export async function logout(req: Request, res: Response, next: NextFunction) {
  try {
    const token = resolveRefreshToken(req);
    if (token) {
      await authService.logoutUser(token);
    }
    clearAuthCookies(res);
    return sendSuccess(res, null, 'Logged out successfully');
  } catch (err) { return next(err); }
}

export async function me(req: Request, res: Response, next: NextFunction) {
  try {
    // Names and club name beside the identity, so a client that stores nothing
    // (Cyber Defense R7) can show who is signed in after a reload.
    const profile = await authService.profileOf(req.user!.id);
    // R7: a setup-only administrator session says so, so a restored session
    // opens on the two-step setup rather than the app.
    const setupOnly = (req as Request & { sessionMfaState?: string }).sessionMfaState === 'setup-only';
    return sendSuccess(res, { ...req.user, ...profile, ...(setupOnly && { mfaEnrolmentRequired: true }) }, 'Profile fetched');
  } catch (err) { return next(err); }
}

export async function changePassword(req: Request, res: Response, next: NextFunction) {
  try {
    await changePasswordSchema.parseAsync({ body: req.body });
    await authService.changePassword(
      req.user!.id,
      req.body.currentPassword,
      req.body.newPassword
    );
    return sendSuccess(res, null, 'Password changed successfully');
  } catch (err) { return next(err); }
}

// ─── Password Reset ────────────────────────────────────────────────────────────

const forgotPasswordSchema = z.object({
  body: z.object({
    email: z.string().email('A valid email address is required'),
  }),
});

const resetPasswordSchema = z.object({
  body: z.object({
    token:       z.string().min(1, 'Reset token is required'),
    newPassword: z.string().min(8, 'Password must be at least 8 characters'),
  }),
});

const tokenParamSchema = z.object({
  params: z.object({
    token: z.string().min(1),
  }),
});

export async function forgotPassword(req: Request, res: Response, next: NextFunction) {
  try {
    await forgotPasswordSchema.parseAsync({ body: req.body });
    const result = await passwordResetService.requestPasswordReset(req.body.email);
    // Always return the same message regardless of whether the email exists (anti-enumeration)
    return sendSuccess(res, result, 'If that email is registered you will receive a reset link shortly');
  } catch (err) { return next(err); }
}

export async function validateResetToken(req: Request, res: Response, next: NextFunction) {
  try {
    await tokenParamSchema.parseAsync({ params: req.params });
    const result = await passwordResetService.validateResetToken(req.params.token);
    return sendSuccess(res, result, 'Token is valid');
  } catch (err) { return next(err); }
}

export async function resetPassword(req: Request, res: Response, next: NextFunction) {
  try {
    await resetPasswordSchema.parseAsync({ body: req.body });
    await passwordResetService.resetPassword(req.body.token, req.body.newPassword);
    return sendSuccess(res, null, 'Password has been reset successfully. Please log in with your new password.');
  } catch (err) { return next(err); }
}

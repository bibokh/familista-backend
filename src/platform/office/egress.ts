// The office's only way out: anonymous, read-only GETs to a fixed list of places
// ─────────────────────────────────────────────────────────────────────────────
// The delivery tools (delivery.ts) read GitHub and production's public health
// endpoint through this module and nothing else. What it allows is written here,
// not configured:
//
//   api.github.com                   GET, under /repos/<this repository>/, on the
//                                    routes ROUTES names, with the query keys they take
//   familista-backend.onrender.com   GET /api/health, no query
//   GitHub's Actions log stores      one redirect from a job's log endpoint, and only
//                                    there: *.actions.githubusercontent.com, or the
//                                    productionresultssa<N>.blob.core.windows.net hosts
//                                    GitHub publishes as its Actions blob storage
//
// Every other URL is refused before anything leaves the process. There is no
// method but GET, no request body, and no credential: the office stores none and
// sends none, and no Authorization header is ever built. Every request carries a
// timeout and a size cap, counts against the reading's request budget and, for
// GitHub, against an hourly ceiling kept below the limit GitHub grants an
// anonymous caller. A source that refuses, limits, times out or answers with
// something too large is reported with a fixed code, never estimated.
//
// FAMILISTA_OFFICE_EGRESS=off switches the network off: every read then answers
// EGRESS_OFF without connecting. The test setup sets it, so no test reaches the
// network unless it installs a recorded transport of its own.
//
// Everything that comes back is untrusted: delivery.ts keeps only the fields it
// names, bounds and cleans them, and never acts on what they say.

export const GITHUB_API_HOST = 'api.github.com';
export const PRODUCTION_HOST = 'familista-backend.onrender.com';
/**
 * The repository the office reads: the platform's own. Written here rather than imported, so the office's way out
 * depends on nothing of the agents module; a test pins it to the repository execution provenance names.
 */
export const OFFICE_REPOSITORY = 'bibokh/familista-backend';
/** Where a job log's redirect may lead: GitHub's Actions log hosts, and nowhere else. */
const LOG_REDIRECT_HOSTS = [/^[a-z0-9-]{1,63}\.actions\.githubusercontent\.com$/, /^productionresultssa\d{1,3}\.blob\.core\.windows\.net$/];

/** Why a source gave nothing: fixed codes, never a response body or an error's text. */
export type EgressGap = 'RATE_LIMITED' | 'UNREACHABLE' | 'REFUSED' | 'TOO_LARGE' | 'MALFORMED' | 'BUDGET_SPENT' | 'HOST_NOT_ALLOWED' | 'EGRESS_OFF';

export const EGRESS_LIMITS = Object.freeze({
  /** Per request, connection and body together. */
  timeoutMs: 8_000,
  /** A job's log is streamed: more time, still bounded. */
  logTimeoutMs: 20_000,
  jsonBytes: 1_000_000,
  logBytes: 12_000_000,
  /** GitHub grants an anonymous caller 60 requests an hour per address; the office keeps below it. */
  githubPerHour: 40,
  /** Requests one reading may make, across every host. */
  perReading: 8,
  /** A JSON answer is reused for this long, so a run's readings do not ask twice. */
  cacheMs: 60_000,
});

const USER_AGENT = 'familista-office-lab';
const REPO_PATH = `/repos/${OFFICE_REPOSITORY}`;
const Q = /^[A-Za-z0-9_.-]{1,40}$/;
/** The one query value that is not a plain word: the branch of a hand-off's pull request, in this repository. */
const HANDOFF_HEAD = /^bibokh:claude\/office-[0-9a-f]{12}$/;

/** The GitHub routes the office reads, and the query keys each takes. Nothing else is asked of GitHub. */
const ROUTES: Array<{ path: RegExp; query: string[]; values?: Record<string, RegExp> }> = [
  { path: /^\/pulls$/, query: ['state', 'sort', 'direction', 'per_page', 'head'], values: { head: HANDOFF_HEAD } },
  { path: /^\/pulls\/[1-9]\d{0,6}\/files$/, query: ['per_page'] },
  { path: /^\/issues$/, query: ['state', 'sort', 'direction', 'per_page'] },
  // Office M4: one issue or pull request the Owner names, and a pull request's head.
  { path: /^\/issues\/[1-9]\d{0,6}$/, query: [] },
  { path: /^\/pulls\/[1-9]\d{0,6}$/, query: [] },
  { path: /^\/branches\/main$/, query: [] },
  { path: /^\/commits\/[0-9a-f]{40}\/check-runs$/, query: ['per_page', 'filter'] },
  { path: /^\/actions\/jobs\/[1-9]\d{0,15}$/, query: [] },
  { path: /^\/actions\/jobs\/[1-9]\d{0,15}\/logs$/, query: [] },
  { path: /^\/actions\/workflows\/deploy\.yml\/runs$/, query: ['branch', 'per_page'] },
  // Office M4b-1: the check runs the Owner starts by hand (office-reproduce.yml, no other workflow's), a run's jobs,
  // and the one line the run publishes about its result.
  { path: /^\/actions\/workflows\/office-reproduce\.yml\/runs$/, query: ['branch', 'event', 'per_page'] },
  { path: /^\/actions\/runs\/[1-9]\d{0,15}\/jobs$/, query: ['filter', 'per_page'] },
  { path: /^\/check-runs\/[1-9]\d{0,15}\/annotations$/, query: ['per_page'] },
  // Office M5-1: the reviews of a hand-off's pull request, and the rules main's branch asks of it.
  { path: /^\/pulls\/[1-9]\d{0,6}\/reviews$/, query: ['per_page'] },
  { path: /^\/rules\/branches\/main$/, query: [] },
];

/** Why a URL is refused, or null when the office may ask for it. */
export function refusalOf(raw: string, opts: { redirectFromLog?: boolean } = {}): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return 'not a URL'; }
  if (url.protocol !== 'https:') return 'not https';
  if (url.username || url.password) return 'carries credentials';
  if (url.port) return 'names a port';
  if (url.hash) return 'carries a fragment';
  // Judged as written, before the URL parser resolves "..", "%2e%2e" or a backslash into some other path.
  const writtenPath = String(raw).replace(/^https:\/\/[^/?#]*/i, '').split('?')[0];
  if (/%|\.\.|\/\/|\\/.test(writtenPath) || /[\u0000-\u0020\u007f]/.test(raw)) return 'path is not plain';
  if (opts.redirectFromLog) return LOG_REDIRECT_HOSTS.some((re) => re.test(url.hostname)) ? null : 'redirect leaves GitHub';
  if (url.hostname === PRODUCTION_HOST) return url.pathname === '/api/health' && !url.search ? null : 'not the health endpoint';
  if (url.hostname !== GITHUB_API_HOST) return 'host not allowed';
  if (!url.pathname.startsWith(`${REPO_PATH}/`)) return 'not this repository';
  const rest = url.pathname.slice(REPO_PATH.length);
  const route = ROUTES.find((r) => r.path.test(rest));
  if (!route) return 'route not allowed';
  for (const [k, v] of url.searchParams) {
    if (!route.query.includes(k) || !(route.values?.[k] ?? Q).test(v)) return 'query not allowed';
  }
  return null;
}

/** GitHub REST URL for one of the allowed routes, under this repository. */
export const githubUrl = (route: string, query: Record<string, string | number> = {}): string => {
  const u = new URL(`https://${GITHUB_API_HOST}${REPO_PATH}${route}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, String(v));
  return u.toString();
};
export const HEALTH_URL = `https://${PRODUCTION_HOST}/api/health`;

// ── the transport ────────────────────────────────────────────────────────────

export interface EgressRequest { method: 'GET'; headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal }
export type Transport = (url: string, init: EgressRequest) => Promise<Response>;
const NETWORK: Transport = (url, init) => fetch(url, init);
let transport: Transport = NETWORK;

/**
 * Tests and the browser proof answer for GitHub and production from recordings. The allowlist, the budget and the
 * caps are applied before the transport is called, so a recording sees exactly what the network would. `null`
 * restores the network.
 */
export function useOfficeTransport(t: Transport | null): void {
  transport = t ?? NETWORK;
  resetOfficeEgress();
}

const cache = new Map<string, { at: number; value: unknown }>();
let githubCalls: number[] = [];
/** Once GitHub says the limit is reached, it is not asked again until the limit resets: no retry, no hammering. */
let githubLimitedUntil = 0;
/** Forget cached answers, the hourly count and a rate limit (tests, and a new transport). */
export function resetOfficeEgress(): void { cache.clear(); githubCalls = []; githubLimitedUntil = 0; }

/** The requests one reading may still make. */
export class EgressBudget {
  used = 0;
  constructor(readonly limit: number = EGRESS_LIMITS.perReading) {}
  take(): boolean { if (this.used >= this.limit) return false; this.used += 1; return true; }
}

function takeGithub(now: number): boolean {
  githubCalls = githubCalls.filter((t) => now - t < 3_600_000);
  if (githubCalls.length >= EGRESS_LIMITS.githubPerHour) return false;
  githubCalls.push(now);
  return true;
}

const headersFor = (host: string): Record<string, string> => (host === GITHUB_API_HOST
  ? { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': USER_AGENT }
  : { Accept: host === PRODUCTION_HOST ? 'application/json' : 'text/plain', 'User-Agent': USER_AGENT });

export type Got<T> = { ok: true; value: T; status: number; cached: boolean } | { ok: false; gap: EgressGap; status: number | null; host?: string };

function gapOf(res: Response, host: string): EgressGap {
  const limited = res.status === 429 || (res.status === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after')));
  if (!limited) return 'REFUSED';
  if (host === GITHUB_API_HOST) {
    const now = Date.now();
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    const after = Number(res.headers.get('retry-after')) * 1000;
    const until = Number.isFinite(reset) && reset > now ? reset : Number.isFinite(after) && after > 0 ? now + after : now + 60_000;
    githubLimitedUntil = Math.min(Math.max(until, now + 60_000), now + 3_600_000);
  }
  return 'RATE_LIMITED';
}

async function send(url: string, budget: EgressBudget, ms: number, opts: { redirectFromLog?: boolean } = {}):
  Promise<{ res: Response; host: string; done: () => void } | { gap: EgressGap; host?: string }> {
  if (refusalOf(url, opts)) return { gap: 'HOST_NOT_ALLOWED', host: hostOf(url) };
  const host = new URL(url).hostname;
  if (transport === NETWORK && process.env.FAMILISTA_OFFICE_EGRESS === 'off') return { gap: 'EGRESS_OFF' };
  if (host === GITHUB_API_HOST && Date.now() < githubLimitedUntil) return { gap: 'RATE_LIMITED' };
  if (!budget.take()) return { gap: 'BUDGET_SPENT' };
  if (host === GITHUB_API_HOST && !takeGithub(Date.now())) return { gap: 'BUDGET_SPENT' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await transport(url, { method: 'GET', headers: headersFor(host), redirect: 'manual', signal: ctl.signal });
    return { res, host, done: () => clearTimeout(timer) };
  } catch {
    clearTimeout(timer);
    return { gap: 'UNREACHABLE' };
  }
}

function hostOf(url: string): string | undefined {
  try { return new URL(url).hostname.slice(0, 120); } catch { return undefined; }
}

/** Read a body as text, at most `cap` bytes; null when it is larger or the read fails. */
async function bodyText(res: Response, cap: number): Promise<string | 'TOO_LARGE' | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) { await res.body?.cancel().catch(() => undefined); return 'TOO_LARGE'; }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) { await reader.cancel().catch(() => undefined); return 'TOO_LARGE'; }
      chunks.push(value);
    }
  } catch { return null; }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/** One GET of JSON from an allowed URL. */
export async function getJson(url: string, budget: EgressBudget): Promise<Got<unknown>> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < EGRESS_LIMITS.cacheMs) return { ok: true, value: hit.value, status: 200, cached: true };
  const sent = await send(url, budget, EGRESS_LIMITS.timeoutMs);
  if ('gap' in sent) return { ok: false, gap: sent.gap, status: null, ...(sent.host ? { host: sent.host } : {}) };
  const { res, done } = sent;
  try {
    if (res.status !== 200) { await res.body?.cancel().catch(() => undefined); return { ok: false, gap: gapOf(res, sent.host), status: res.status }; }
    const text = await bodyText(res, EGRESS_LIMITS.jsonBytes);
    if (text === 'TOO_LARGE') return { ok: false, gap: 'TOO_LARGE', status: res.status };
    if (text === null) return { ok: false, gap: 'UNREACHABLE', status: res.status };
    let value: unknown;
    try { value = JSON.parse(text); } catch { return { ok: false, gap: 'MALFORMED', status: res.status }; }
    if (cache.size > 64) cache.clear();
    cache.set(url, { at: Date.now(), value });
    return { ok: true, value, status: res.status, cached: false };
  } finally { done(); }
}

/**
 * A job's log, line by line, from GitHub or the one redirect GitHub answers with. Lines go to `onLine` as they
 * arrive and are not kept here; at most `logBytes` are read, and a longer log is reported as truncated.
 */
export async function getLogLines(url: string, budget: EgressBudget, onLine: (line: string) => void):
  Promise<Got<{ bytes: number; truncated: boolean; redirected: boolean }>> {
  let target = url;
  let redirected = false;
  let sent = await send(target, budget, EGRESS_LIMITS.logTimeoutMs);
  if ('gap' in sent) return { ok: false, gap: sent.gap, status: null, ...(sent.host ? { host: sent.host } : {}) };
  if ([301, 302, 303, 307, 308].includes(sent.res.status)) {
    const location = sent.res.headers.get('location') ?? '';
    sent.done();
    await sent.res.body?.cancel().catch(() => undefined);
    target = location;
    redirected = true;
    sent = await send(target, budget, EGRESS_LIMITS.logTimeoutMs, { redirectFromLog: true });
    if ('gap' in sent) return { ok: false, gap: sent.gap, status: null, ...(sent.host ? { host: sent.host } : {}) };
  }
  const { res, done } = sent;
  try {
    if (res.status !== 200) { await res.body?.cancel().catch(() => undefined); return { ok: false, gap: gapOf(res, sent.host), status: res.status }; }
    if (!res.body) return { ok: true, value: { bytes: 0, truncated: false, redirected }, status: 200, cached: false };
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let rest = '';
    let bytes = 0;
    let truncated = false;
    try {
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        bytes += value.byteLength;
        if (bytes > EGRESS_LIMITS.logBytes) { truncated = true; await reader.cancel().catch(() => undefined); break; }
        rest += decoder.decode(value, { stream: true });
        const parts = rest.split('\n');
        rest = parts.pop() ?? '';
        for (const p of parts) onLine(p);
      }
    } catch { return { ok: false, gap: 'UNREACHABLE', status: res.status }; }
    if (!truncated && rest) onLine(rest);
    return { ok: true, value: { bytes: Math.min(bytes, EGRESS_LIMITS.logBytes), truncated, redirected }, status: 200, cached: false };
  } finally { done(); }
}

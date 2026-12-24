/**
 * Recorded answers for the AI Office's delivery tools: GitHub's REST API, GitHub's Actions log store and
 * production's public health endpoint, as they really answered (tests/fixtures/office/github; trimmed, and the
 * one e-mail address in them replaced with an example one).
 *
 * One router, two ways to serve it:
 *   inProcessTransport(router)  answers with Response objects, for unit suites
 *   startServer(router)         a real HTTP server on 127.0.0.1 and a transport that sends every request to it
 *                               with the platform's own fetch, for the PostgreSQL suite and the browser proof
 * Either way the office's egress applies its allowlist, budget, timeouts and caps before the transport is
 * called, so the recording sees exactly the requests the network would. Every request is kept for assertions.
 *
 * CommonJS so that the browser proof (tools/components/agents-office-proof.cjs) uses the same recordings.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const DIR = path.join(__dirname, '..', 'fixtures', 'office', 'github');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
// A job log answers from inside the transport, where a missing file would only read as an unreachable host and a
// test would pass on the step-name fallback. Loaded here instead, so a fixture that is missing (the repository's
// .gitignore drops *.log, hence the .txt name) fails the suite at once, by name.
const JOB_LOG = read('job-failing-log.txt');
const REPO = '/repos/bibokh/familista-backend';
/** Main's head when CI passed (Office M2 merged) and the PR head whose CI failed on a moved replay digest. */
const PASSING = 'a81ecb2ea0020484158ea3901349a4f80c676371';
const FAILING = '8b0e0a8637d823f7f5006f30f483803ffccda225';
const FAILED_JOB = 157049029035;
const LOG_HOST = 'productionresultssa12.blob.core.windows.net';

/**
 * A router for one scenario. `s` may set: main ('passing' | 'failing'), rateLimited, githubStatus, logHost,
 * pulls (an array replacing the recorded list), health (an object), healthStatus, healthDown, hang (a host whose
 * answers never come), bigLog (bytes), items (issue or pull request objects by number, replacing a recording).
 *
 * Office M4's single items: issue-<n>.json and pull-<n>.json, as GitHub answered for #84, #189 and #221. #221 is
 * recorded with the head it had when its CI failed (FAILING), which is the head the CI recordings answer for.
 *
 * Office M4b-1's check runs: `dispatched`, an array of dispatched() below. CONSTRUCTED, not recorded: GitHub runs a
 * workflow by hand only once it is on the default branch, so office-reproduce.yml had no run to record when this was
 * written. The shapes are the ones GitHub answered for this repository's other runs, jobs and annotations.
 *
 * Office M5-1's hand-offs: rules-main.json is what GitHub answered for main's branch rules (trimmed to each rule and its
 * parameters). `handed`, an array of handedPull() below, is CONSTRUCTED: a hand-off's pull request cannot exist before the
 * hand-off. `ci` says which recording answers for a commit's checks: { <sha>: 'passing' | 'failing' | 'running' | 'none' }.
 * `rules` replaces the recorded rules, and rulesStatus answers that status instead.
 */
function router(s = {}) {
  return function answer(url) {
    const u = new URL(url);
    const json = (body, status = 200, headers = {}) => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    if (s.hang && u.hostname === s.hang) return { hang: true };
    if (u.hostname === 'familista-backend.onrender.com') {
      if (s.healthDown) return { fail: true };
      return json(s.health || read('health.json'), s.healthStatus || 200);
    }
    if (u.hostname === (s.logHost || LOG_HOST)) {
      if (s.bigLog) return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'x'.repeat(1000) + '\n', repeat: Math.ceil(s.bigLog / 1001) };
      return { status: 200, headers: { 'content-type': 'text/plain' }, body: JOB_LOG };
    }
    if (u.hostname !== 'api.github.com') return json({ message: 'Not Found' }, 404);
    if (s.rateLimited) return json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '60' });
    if (s.githubStatus) return json({ message: 'recorded failure' }, s.githubStatus);
    const p = u.pathname.slice(REPO.length);
    const main = s.main === 'failing' ? FAILING : PASSING;
    let m;
    const handed = s.handed || [];
    if (p === '/pulls' && u.searchParams.get('head')) return json(handed.filter((x) => `${x.owner}:${x.pull.head.ref}` === u.searchParams.get('head')).map((x) => x.listed));
    if (p === '/pulls' && u.searchParams.get('sort') === 'created') return json([...handed.map((x) => x.listed), ...(s.pulls || JSON.parse(read('pulls.json')))]);
    if ((m = /^\/pulls\/(\d+)(\/files|\/reviews)?$/.exec(p))) {
      const x = handed.find((y) => String(y.pull.number) === m[1]);
      if (x && m[2] === '/files') return json(x.files, x.filesStatus || 200);
      if (x && m[2] === '/reviews') return json(x.reviews, x.reviewsStatus || 200);
      if (x) return json(x.pull);
    }
    if (p === '/rules/branches/main') return json(s.rules || read('rules-main.json'), s.rulesStatus || 200);
    if (p === '/pulls') return json(s.pulls || read('pulls.json'));
    if ((m = /^\/pulls\/(\d+)\/files$/.exec(p))) {
      const f = path.join(DIR, `pull-${m[1]}-files.json`);
      return json(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '[]');
    }
    if (p === '/issues') return json(read('issues.json'));
    if ((m = /^\/(issues|pulls)\/(\d+)$/.exec(p))) {
      const own = s.items && s.items[m[2]];
      if (own) return json(m[1] === 'pulls' ? (own.pull || own) : own);
      const f = path.join(DIR, `${m[1] === 'issues' ? 'issue' : 'pull'}-${m[2]}.json`);
      return fs.existsSync(f) ? json(fs.readFileSync(f, 'utf8')) : json({ message: 'Not Found' }, 404);
    }
    if (p === '/branches/main') return json({ ...JSON.parse(read('branch-main.json')), commit: { sha: main } });
    if ((m = /^\/commits\/([0-9a-f]{40})\/check-runs$/.exec(p))) {
      const as = s.ci && s.ci[m[1]];
      if (as === 'none') return json({ total_count: 0, check_runs: [] });
      if (as) {
        const recorded = JSON.parse(read(as === 'failing' ? 'check-runs-failing.json' : 'check-runs-passing.json'));
        // Still running: the first required check has no conclusion yet.
        const rows = recorded.check_runs.map((c) => ({ ...c, head_sha: m[1], ...(as === 'running' && c.name.startsWith('validate') ? { status: 'in_progress', conclusion: null } : {}) }));
        return json({ ...recorded, check_runs: rows });
      }
      if (m[1] === FAILING) return json(read('check-runs-failing.json'));
      if (m[1] === PASSING) return json(read('check-runs-passing.json'));
      return json({ total_count: 0, check_runs: [] });
    }
    if (p === `/actions/jobs/${FAILED_JOB}`) return json(read('job-failing.json'));
    if (p === `/actions/jobs/${FAILED_JOB}/logs`) {
      return { status: 302, headers: { location: `https://${s.logHost || LOG_HOST}/actions-results/recorded/job-logs.txt?sv=2025-01-01&sig=recorded%2Bsignature%3D` }, body: '' };
    }
    if (p === '/actions/workflows/deploy.yml/runs') {
      const runs = JSON.parse(read('deploy-runs.json'));
      return json(runs);
    }
    const runs = s.dispatched || [];
    if (p === '/actions/workflows/office-reproduce.yml/runs') return json({ total_count: runs.length, workflow_runs: runs.map((x) => x.run) });
    if ((m = /^\/actions\/runs\/(\d+)\/jobs$/.exec(p))) {
      const x = runs.find((y) => String(y.run.id) === m[1]);
      return x ? json({ total_count: x.jobs.length, jobs: x.jobs }, x.jobsStatus || 200) : json({ message: 'Not Found' }, 404);
    }
    if ((m = /^\/check-runs\/(\d+)\/annotations$/.exec(p))) {
      const x = runs.find((y) => y.jobs.some((j) => String(j.id) === m[1]));
      return x ? json(x.annotations, x.annotationsStatus || 200) : json({ message: 'Not Found' }, 404);
    }
    return json({ message: 'Not Found' }, 404);
  };
}

/** The marker line a hand-off asks for, worked out here from its text and not with the platform's own code. */
function markerLine(handoff) {
  const above = handoff.text.slice(0, handoff.text.lastIndexOf('Office-hand-off: '));
  return `Office-hand-off: ${handoff.id} sha256:${crypto.createHash('sha256').update(above).digest('hex')}`;
}

/**
 * The pull request a session would open for a hand-off, as GitHub would answer for it (CONSTRUCTED from the shapes GitHub
 * answers for this repository's own). `o` may set: number, head, branch, base, state, draft, merged, mergeable, title,
 * body, association, userType, repo, commits, files, filesStatus, reviews, reviewsStatus.
 */
function handedPull(handoff, o = {}) {
  const at = '2026-12-24T09:00:00Z';
  const repo = o.repo || 'bibokh/familista-backend';
  const pull = {
    number: o.number || 301, title: o.title || 'The task, done', state: o.state || 'open', draft: 'draft' in o ? o.draft : true, merged: !!o.merged,
    merged_at: o.merged ? at : null, mergeable: 'mergeable' in o ? o.mergeable : true, commits: o.commits || 1, created_at: at, updated_at: at,
    body: 'body' in o ? o.body : `What changed and why.\n\n${markerLine(handoff)}`,
    user: { login: 'someone', id: 77, type: o.userType || 'User' }, author_association: o.association || 'OWNER',
    base: { ref: o.base || 'main' }, head: { ref: o.branch || handoff.branch, sha: o.head || PASSING, repo: { full_name: repo } },
  };
  const { merged, mergeable, commits, ...listed } = pull;
  return {
    pull, listed, owner: repo.split('/')[0], filesStatus: o.filesStatus, reviewsStatus: o.reviewsStatus, reviews: o.reviews || [],
    files: (o.files || handoff.files.slice(0, 1)).map((filename) => ({ filename, status: 'modified', additions: 3, deletions: 1 })),
  };
}

/** One review as GitHub answers for it. `who` only tells reviewers apart; it must never leave the reader. */
const review = (state, commit, o = {}) => ({ id: o.id || 1, state, commit_id: commit, submitted_at: '2026-12-24T10:00:00Z', body: 'a comment',
  user: { login: o.login || 'the-owner', id: o.who || 1, type: o.userType || 'User' }, author_association: o.association || 'OWNER' });

/** The line office-reproduce.yml publishes, computed here as the workflow computes it: not with the platform's own code. */
function resultLine(request, o = {}) {
  const asked = crypto.createHash('sha256').update(`${request.check}\n${request.sha}\n${request.tests.join(' ')}`).digest('hex');
  const f = { request: request.id, commit: request.sha, check: request.check, asked, exit: 0, passed: 12, failed: 0, skipped: 0, total: 12, seconds: 41, ...o };
  return Object.entries(f).map(([k, v]) => `${k}=${v}`).join(' ');
}

/**
 * One run of office-reproduce.yml for a prepared request, as GitHub would answer for it (CONSTRUCTED). `o` may set:
 * id, status, conclusion, title, event, branch, path, failedStep, line (fields of the result line, or null for none),
 * annotations (replacing them all), jobs, jobsStatus, annotationsStatus.
 */
function dispatched(request, o = {}) {
  const id = o.id || 51200000001;
  const conclusion = 'conclusion' in o ? o.conclusion : 'success';
  const at = '2026-12-23T10:00:00Z';
  const steps = ['Set up job', 'Validate the inputs', 'Checkout the commit', 'The commit is on a branch of this repository', 'Setup Node 20', 'Install deps', 'Prisma generate',
    'Migrate and build (tests only)', 'Run the check'];
  const failedStep = o.failedStep || (conclusion === 'failure' ? 'Run the check' : null);
  const note = (title, message, level = 'notice') => ({
    path: '.github', blob_href: `https://github.com/bibokh/familista-backend/blob/${request.sha}/.github`, start_line: 1, start_column: null, end_line: 1, end_column: null,
    annotation_level: level, title, message, raw_details: null,
  });
  return {
    run: {
      id, name: 'office-reproduce', path: o.path || '.github/workflows/office-reproduce.yml', run_number: o.number || 1, run_attempt: 1,
      display_title: o.title || `office-reproduce ${request.id} ${request.check} ${request.sha}`, event: o.event || 'workflow_dispatch',
      status: o.status || 'completed', conclusion, head_branch: o.branch || 'main', head_sha: PASSING, run_started_at: at, created_at: at, updated_at: at,
    },
    jobs: o.jobs || [{
      id: id + 1000, run_id: id, run_attempt: 1, name: 'run one fixed check', status: 'completed', conclusion, head_branch: 'main', workflow_name: 'office-reproduce',
      steps: steps.map((name, i) => ({ name, number: i + 1, status: 'completed',
        conclusion: failedStep && name === failedStep ? 'failure' : failedStep && i > steps.indexOf(failedStep) ? 'skipped' : 'success' })),
    }],
    annotations: o.annotations || [
      ...(conclusion === 'failure' ? [note('', 'Process completed with exit code 1.', 'failure')] : []),
      ...(o.line === null ? [] : [note('office-reproduce result', resultLine(request, { ...(conclusion === 'failure' ? { exit: 1, passed: 11, failed: 1 } : {}), ...o.line }))]),
    ],
    jobsStatus: o.jobsStatus, annotationsStatus: o.annotationsStatus,
  };
}

function record(requests, url, init) {
  requests.push({ url, method: init.method, headers: { ...init.headers }, hasBody: 'body' in init && init.body != null, redirect: init.redirect });
}

/** Answers in-process. */
function inProcessTransport(answer) {
  const requests = [];
  const transport = async (url, init) => {
    record(requests, url, init);
    const a = answer(url);
    if (a.fail) throw new TypeError('fetch failed');
    if (a.hang) {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
    const body = a.repeat ? new ReadableStream({
      start(c) { const chunk = new TextEncoder().encode(a.body); for (let i = 0; i < a.repeat; i += 1) c.enqueue(chunk); c.close(); },
    }) : (a.status === 302 ? null : a.body);
    return new Response(body, { status: a.status, headers: a.headers });
  };
  return { transport, requests };
}

/** A real HTTP server on 127.0.0.1; the transport sends each allowed request to it, with the original host in a header. */
async function startServer(answer) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const original = `https://${req.headers['x-recorded-host']}${req.url}`;
    const a = answer(original);
    if (a.fail) { req.socket.destroy(); return; }
    if (a.hang) return; // never answers: the caller's timeout ends it
    res.writeHead(a.status, a.headers);
    if (a.repeat) { for (let i = 0; i < a.repeat; i += 1) res.write(a.body); res.end(); return; }
    res.end(a.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const transport = (url, init) => {
    record(requests, url, init);
    const u = new URL(url);
    return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { ...init, headers: { ...init.headers, 'x-recorded-host': u.hostname } });
  };
  return {
    transport, requests, port,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

module.exports = { router, dispatched, resultLine, handedPull, markerLine, review, inProcessTransport, startServer, PASSING, FAILING, FAILED_JOB, LOG_HOST, DIR };

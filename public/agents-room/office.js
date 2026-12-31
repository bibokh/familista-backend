/* ─────────────────────────────────────────────────────────────────────────────
   FAMILISTA — THE AI AGENTS OFFICE, inside the AI Agents Operations Room

   Loaded by agents-room.js only when the Owner opens its "AI Office" tab, and
   drawn with the room's own helpers and catalogue (the kit it is mounted with):
   one design system, one language switch, one boundary (data-no-i18n).

   What it shows is what the server recorded (GET /system/agents/office):
     · everywhere: the organisation, each department and its agent, and what
       every capability is — implemented, Lab only, simulated, planned or
       unavailable. Outside the Lab there is no work to show, and it says so.
     · in the Lab: the objectives, each task's deliverable with its evidence and
       limits, the collaboration as a verified chain, the decisions waiting for
       the Owner, what each agent did and what it cost.
     · recorded work: what the Claude Code agents really ran, each task as its
       verified record says — commands, exit codes, checks, results and what
       waits for the Owner. Published records everywhere, a task still running
       in the Lab only. A record that does not verify is named, never shown.
       Above them, the nine engineering roles and how far each has proved
       itself, computed by the server from those records alone.

   It has one writer and five calls: the Owner sets an objective, asks for the
   result of a check run they started on GitHub, hands off a brief they approved,
   asks what that hand-off's pull request amounts to, and decides an objective.
   Nothing else is written, and the server refuses all five outside the Lab. The
   page itself never calls GitHub: it links there, and the Owner starts the run,
   opens the session and merges.
   What the Owner typed is data: printed as text, never translated.
   ───────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  var K = null;      // the room's kit: T, tf, TX, esc, num, code, chip, panel, kv, emptyState, short, apiBase, token, lang, dir
  var HOST = null;   // the office's own region inside the room's view
  var OF = {
    data: null, error: null, loading: false,
    section: 'work',
    sel: null, detail: {}, detailError: {}, task: 'report', record: null,
    form: false, busy: false, formError: null, notice: null,
    runOpen: {}, runBusy: null, runNotice: {}, handBusy: null, handNotice: {},
  };

  function T(s) { return K.T(s); }
  function tf() { return K.tf.apply(null, arguments); }
  function TX(s) { return K.TX(s); }
  function esc(v) { return K.esc(v); }
  function num(n) { return K.num(n); }
  function code(v) { return K.code(v); }
  function chip(kind, text, title, extra) { return K.chip(kind, text, title, extra); }
  function panel(title, body, note, extra) { return K.panel(title, body, note, extra); }
  function kv(k, v) { return K.kv(k, v); }
  function emptyState(title, why, extra) { return K.emptyState(title, why, extra); }
  function user(v) { return '<bdi dir="auto" data-user-content>' + esc(v) + '</bdi>'; }
  /** A token's label as text (the caller escapes it); a token the vocabulary does not hold is shown as it is. */
  function lbl(map, token) {
    if (token === null || token === undefined) return '—';
    return Object.prototype.hasOwnProperty.call(map, token) ? T(map[token]) : String(token);
  }
  /** A sentence with a word in it (an environment, a time): the key holds %s, the word is put in as it is. */
  function ts(key, word) { return T(key).replace('%s', String(word)); }

  // ── vocabulary: tokens the server sends, in the Owner's language ─────────────

  var SECTION_LABEL = { work: 'Objectives', recorded: 'Recorded work', organisation: 'Organisation', capabilities: 'Capabilities' };
  // A recorded task: its state, what it left behind and what only the Owner may do next (src/platform/office/work.ts).
  var RECORD_KIND = { ASSIGNED: 'none', WORKING: 'info', SUCCEEDED: 'ok', FAILED: 'crit', BLOCKED: 'warn' };
  var RECORD_LABEL = { ASSIGNED: 'Assigned', WORKING: 'Working', SUCCEEDED: 'Succeeded', FAILED: 'Failed', BLOCKED: 'Blocked' };
  var ARTIFACT_LABEL = { COMMIT: 'Commit', BRANCH: 'Branch', PULL_REQUEST: 'Pull request', REPORT: 'Report', TEST_RESULT: 'Test result', SCREENSHOT: 'Screenshot', CODE: 'Code' };
  var GATE_WAITS_LABEL = {
    OPEN_PULL_REQUEST: 'Opening a pull request', MERGE: 'Merging', DEPLOY: 'Deploying', MIGRATE_PRODUCTION: 'Migrating the production database',
    CHANGE_PERMISSIONS: 'Changing permissions', PUBLISH_FINDINGS: 'Publishing the findings',
  };
  // How far a role has proved itself (src/platform/office/team.ts), what a record is, and a verdict on one criterion (work.ts).
  var ROLE_KIND = { CONFIGURED: 'none', EXECUTABLE: 'none', TESTED: 'info', OPERATIONAL: 'ok' };
  var ROLE_LABEL = { CONFIGURED: 'Configured', EXECUTABLE: 'Executable', TESTED: 'Tested', OPERATIONAL: 'Proven operational' };
  var WORK_KIND_LABEL = { ORDER: 'Order', TASK: 'Task', VERIFICATION: 'Verification' };
  var JUDGED_KIND = { PASS: 'ok', FAIL: 'crit', NOT_TESTED: 'none', INCOMPLETE: 'none' };
  var JUDGED_LABEL = { PASS: 'Passed', FAIL: 'Failed', NOT_TESTED: 'Not tested', INCOMPLETE: 'Not complete' };
  var STATE_KIND = { RUNNING: 'info', WAITING_APPROVAL: 'info', SUCCEEDED: 'ok', REJECTED: 'crit', STOPPED: 'warn', REFUSED: 'crit', BUDGET_EXHAUSTED: 'warn', EXPIRED: 'none' };
  var STATE_LABEL = {
    RUNNING: 'Running', WAITING_APPROVAL: 'Waiting for your decision', SUCCEEDED: 'Approved', REJECTED: 'Rejected',
    STOPPED: 'Stopped', REFUSED: 'Refused', BUDGET_EXHAUSTED: 'Budget exhausted', EXPIRED: 'Decision expired',
  };
  var TASK_KIND = { COMPLETED: 'ok', AWAITING_DECISION: 'info', STOPPED: 'warn', REFUSED: 'crit', NOT_RUN: 'none' };
  var TASK_LABEL = { COMPLETED: 'Done', AWAITING_DECISION: 'Awaiting your decision', STOPPED: 'Stopped', REFUSED: 'Refused', NOT_RUN: 'Not run' };
  var STEP_LABEL = {
    plan: 'Plan', organise: 'Organise', engineering: 'Engineering assessment', commercial: 'Commercial assessment',
    review: 'Quality review', report: 'Consolidated report',
  };
  var VERDICT_KIND = { PASS: 'ok', CONDITIONAL: 'warn', FAIL: 'crit' };
  var VERDICT_LABEL = { PASS: 'Quality review: pass', CONDITIONAL: 'Quality review: conditional', FAIL: 'Quality review: fail' };
  var RECOMMENDATION_LABEL = {
    APPROVE: 'The Executive Director recommends approval.',
    APPROVE_WITH_CONDITIONS: 'The Executive Director recommends approval, with the conditions below.',
    REVISE: 'The Executive Director recommends revising the objective before approving it.',
  };
  var PRIORITY_LABEL = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', CRITICAL: 'Critical' };
  var KIND_LABEL = {
    GENERAL: 'Plan new work', RELEASE_READINESS: 'Review release readiness', AGENT_HEALTH: 'Review agent health',
    WORK_ITEM: 'Brief a development task', CI_TRIAGE: 'Triage failing CI', IMPLEMENTATION: 'Follow a handed-off brief',
  };
  /** The kinds that write a development brief (milestone 4), and the one that cannot run without a subject. */
  var DEV_KINDS = ['WORK_ITEM', 'CI_TRIAGE'];
  var TOOL_LABEL = {
    readModuleCatalogue: 'Module catalogue', readCommercialPlans: 'Commercial plans', readSecurityPosture: 'Security posture',
    readAgentRuntime: 'Agent runtime', readLoopRuns: 'Loop runs and decisions',
    readGitHubWork: 'Pull requests and issues', readCiResults: 'CI results on main', readDeployment: 'Deployment and health',
    readWorkItem: 'Issue or pull request', readCodebaseMap: 'Codebase map', readDispatchResult: 'Check run result',
    readApprovedBrief: 'Approved brief', readImplementation: 'Hand-off\'s pull request',
  };
  var GAP_LABEL = {
    NOT_GENERATED: 'Not generated for this build', UNREADABLE: 'Could not be read',
    RATE_LIMITED: 'GitHub\'s rate limit was reached', UNREACHABLE: 'Could not be reached', REFUSED: 'Refused by the source',
    TOO_LARGE: 'Answer too large', MALFORMED: 'Answer not as documented', BUDGET_SPENT: 'Request budget spent',
    HOST_NOT_ALLOWED: 'Not on the allowlist', EGRESS_OFF: 'Outbound reads are switched off',
  };
  // The delivery tools (milestone 3): what a changed path, a failed check and a workflow run mean.
  var DELIVERY_TOOLS = ['readGitHubWork', 'readCiResults', 'readDeployment', 'readWorkItem'];
  var AREA_LABEL = {
    MIGRATION: 'Database migration', WORKFLOW: 'CI or deploy workflow', AGENT_GOVERNANCE: 'Agent governance',
    SECURITY: 'Security', I18N: 'Translations', UI: 'Interface', TESTS: 'Tests', DOCS: 'Documentation', TOOLING: 'Tooling', SERVER: 'Server', CONFIG: 'Configuration',
  };
  // The development brief (milestone 4): where each item comes from, and what each check and action is.
  var BRIEF_BASIS = { READ: ['neutral', 'Read from source'], RULE: ['info', 'Rule'], NOT_AVAILABLE: ['warn', 'Not available'], PACKAGE_SCRIPT: ['neutral', 'From package.json'], CI_STEP: ['neutral', 'From ci.yml'] };
  var ORIGIN_LABEL = { ISSUE_TEXT: 'Named in its text', PULL_FILES: 'Changed by the pull request', CI_LOG: 'In the failing log' };
  var TEST_REASON_LABEL = { SELF: 'The test itself', IMPORTS: 'Imports it', NAMES: 'Names it' };
  var SUBJECT_KIND_LABEL = { ISSUE: 'Issue', PULL: 'Pull request', MAIN: 'Main branch' };
  var STATE_OPEN_LABEL = { open: 'Open', closed: 'Closed' };
  var GATE_LABEL = {
    TYPECHECK: 'Type check', UNIT_TESTS: 'Unit tests', DATABASE_SUITE: 'Database suite', I18N_CHECK: 'Translations complete',
    UI_QUALITY: 'UI quality audit', BROWSER_PROOF: 'Browser proof', SECURITY_DISCOVER: 'Security manifest', GENERATOR_CURRENT: 'Generated file current',
    LAB_PINS: 'Re-pin the Lab digests', MIGRATION_APPROVAL: 'Migration approval', CODE_OWNER_REVIEW: 'Code owner review', FULL_TEST_SUITE: 'Full test suite',
  };
  var ACTION_LABEL = {
    CONFIRM_THEN_REPIN: 'Confirm the change is intended, then re-pin', FIX_TYPES: 'Fix the types', TRANSLATE_ALL_LOCALES: 'Translate in every locale',
    REMOVE_AND_ROTATE_SECRET: 'Remove the secret and rotate it', FIND_WHAT_HANGS: 'Find what hangs', FIX_CODE_NOT_TEST: 'Fix the code, not the test',
    UPGRADE_DEPENDENCY: 'Upgrade the dependency', RUN_PROOF_LOCALLY: 'Run the browser proof locally', RUN_SUITE_ON_POSTGRES: 'Run the suite on PostgreSQL',
    FIX_BUILD: 'Fix the build', READ_FULL_LOG: 'Read the full log',
  };
  // The check runs the Owner starts on GitHub (milestone 4b): the fixed checks, what a run's result is, and what it means.
  var GITHUB_REPO = 'bibokh/familista-backend';
  var RUN_WORKFLOW = 'office-reproduce.yml';
  var RUN_CHECK_LABEL = {
    typecheck: 'Type check', 'unit-test': 'Unit tests', 'db-test': 'Database suite', i18n: 'Translations complete',
    'ui-quality': 'UI quality audit', contract: 'API contract', security: 'Security manifest',
  };
  var OUTCOME_KIND = {
    NOT_STARTED: 'none', RUNNING: 'info', PASSED: 'ok', FAILED: 'crit', STOPPED_EARLY: 'warn', NOT_ALLOWED: 'warn', CANCELLED: 'warn',
    MISMATCH: 'crit', UNCONFIRMED: 'warn',
  };
  var OUTCOME_LABEL = {
    NOT_STARTED: 'Not started', RUNNING: 'In progress', PASSED: 'Passed', FAILED: 'Failed', STOPPED_EARLY: 'Stopped before the check',
    NOT_ALLOWED: 'Refused by its guard', CANCELLED: 'Cancelled or timed out', MISMATCH: 'Not the run prepared here', UNCONFIRMED: 'Not confirmed',
  };
  var OUTCOME_TEXT = {
    NOT_STARTED: 'No run on GitHub carries this request.',
    RUNNING: 'GitHub has not finished this run. Read it again later.',
    PASSED: 'GitHub concluded success, and the run confirms the commit and the files it checked.',
    FAILED: 'GitHub concluded failure at the check itself, and the run confirms the commit and the files it checked.',
    STOPPED_EARLY: 'A step before the check failed, so the check did not run.',
    NOT_ALLOWED: 'The workflow runs only when you start it, from main.',
    CANCELLED: 'A cancelled run is not a result.',
    MISMATCH: 'The values entered on GitHub are not the ones prepared here, so this is not its result.',
    UNCONFIRMED: 'The run ended, but nothing it published ties it to this request.',
  };
  var UNCONFIRMED_TEXT = 'GitHub\'s conclusion only: the line the run published could not be read, so its files are not confirmed.';
  var NOT_PREPARED_LABEL = {
    CI_RUNS_IT: 'CI runs it on every pull request', NOT_A_FIXED_CHECK: 'Not one of the fixed checks', NEEDS_REDIS: 'Needs Redis',
    NEEDS_PG_CLIENT: 'Needs the PostgreSQL client tools', NOT_IN_CI: 'CI does not run it either', OVER_LIMIT: 'Over the limit for one brief',
  };
  var NO_RUN_LABEL = {
    FORK_HEAD: 'its head is on a fork, and only this repository\'s commits are run', PULL_NOT_OPEN: 'the pull request is not open', NO_COMMIT: 'no commit could be read',
  };
  // The hand-off of an approved brief (milestone 5): its own states, why one is refused, and what its pull request amounts to.
  var HANDOFF_STATE_KIND = { WAITING_APPROVAL: 'info', SUCCEEDED: 'ok', REJECTED: 'none' };
  var HANDOFF_STATE_LABEL = { WAITING_APPROVAL: 'Open', SUCCEEDED: 'Closed as done', REJECTED: 'Given up' };
  var HANDOFF_ADVICE_LABEL = {
    APPROVE: 'The hand-off is ready to give to a session.',
    APPROVE_WITH_CONDITIONS: 'The hand-off is ready to give to a session, with the conditions below.',
    REVISE: 'The hand-off did not pass the quality review: the conditions below say why.',
  };
  var HANDOFF_REFUSED_TEXT = {
    NOT_APPROVED: 'You can hand this brief to a Claude Code session once you have approved it.',
    RECORD_BROKEN: 'Its recorded history does not verify, so it is not handed off.',
    CONTEXT_CHANGED: 'It was approved for an earlier version of the office. Set the objective again to hand it off.',
    NO_START_COMMIT: 'The brief names no commit to start from, so it is not handed off.',
    ALREADY_OPEN: 'A hand-off of it is open. Follow that one.',
    ALREADY_DONE: 'Its hand-off is closed as done.',
  };
  var WITHHELD_TEXT = {
    SUBJECT_CLOSED: 'Its issue or pull request was closed after the brief was written, so there is no text to give out. Give this hand-off up.',
    SUBJECT_MOVED: 'Its pull request has new commits since the brief was written, so there is no text to give out. Give this up and brief it again.',
  };
  var FOLLOW_KIND = {
    NOT_READ: 'warn', NOT_OPENED: 'none', CHECKS_NOT_READ: 'warn', CHECKS_RUNNING: 'info', CHECKS_FAILED: 'crit', REPEATED_FAILURE: 'crit',
    ATTEMPTS_SPENT: 'crit', READY_FOR_REVIEW: 'info', CHANGES_REQUESTED: 'warn', APPROVED: 'ok', MERGED: 'ok', CLOSED: 'none',
  };
  var FOLLOW_LABEL = {
    NOT_READ: 'Not read', NOT_OPENED: 'No pull request yet', CHECKS_NOT_READ: 'Checks not read', CHECKS_RUNNING: 'Checks not finished',
    CHECKS_FAILED: 'Checks failed', REPEATED_FAILURE: 'Same failure again', ATTEMPTS_SPENT: 'Too many failed attempts',
    READY_FOR_REVIEW: 'Ready for your review', CHANGES_REQUESTED: 'You asked for changes', APPROVED: 'Approved by you', MERGED: 'Merged', CLOSED: 'Closed without merging',
  };
  var FOLLOW_TEXT = {
    NOT_READ: 'GitHub gave no answer for the pull request, so nothing is said about it. Read it again later.',
    NOT_OPENED: 'No pull request carries this hand-off. Give the text to a separate Claude Code session, then read again.',
    CHECKS_NOT_READ: 'The pull request is open, but its checks could not be read. Read it again later.',
    CHECKS_RUNNING: 'Not every check has a result yet. Read it again later.',
    CHECKS_FAILED: 'The session may still fix this. Read it again after its next commit.',
    REPEATED_FAILURE: 'The same failure came back on a later commit. Tell the session to stop, and decide how to go on.',
    ATTEMPTS_SPENT: 'More commits failed than the hand-off allows. Tell the session to stop, and decide how to go on.',
    READY_FOR_REVIEW: 'The checks passed. Review the pull request on GitHub: whether it is merged is your decision there.',
    CHANGES_REQUESTED: 'Your review of its latest commit asks for changes. The session acts on them.',
    APPROVED: 'The checks passed and you approved its latest commit. Merging is your decision on GitHub.',
    MERGED: 'The pull request is merged. You can close this follow-up as done.',
    CLOSED: 'The pull request was closed without merging. You can give this hand-off up.',
  };
  var REVIEW_LABEL = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested' };
  var FAILURE_LABEL = {
    PINNED_DIGEST_MOVED: 'A pinned digest moved', TYPE_ERROR: 'Type error', UNTRANSLATED_TEXT: 'Untranslated text', SECRET_FOUND: 'Secret found',
    TEST_TIMEOUT: 'Test timed out', TEST_ASSERTION: 'Test assertion failed', DEPENDENCY_AUDIT: 'Dependency audit', BROWSER_PROOF: 'Browser proof',
    DATABASE_TESTS: 'Database tests', BUILD: 'Build', UNCLASSIFIED: 'Not classified',
  };
  var BASIS_LABEL = { LOG: 'Classified from its log', STEP: 'Classified from the failed step', NONE: 'Nothing to classify it by' };
  var CONCLUSION_LABEL = {
    success: 'Succeeded', failure: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped', timed_out: 'Timed out', neutral: 'Neutral',
    action_required: 'Action required', stale: 'Stale', startup_failure: 'Failed to start',
  };
  var CONCLUSION_KIND = { success: 'ok', failure: 'crit', timed_out: 'crit', startup_failure: 'crit', cancelled: 'warn', action_required: 'warn' };
  var APPROVAL_LABEL = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', EXPIRED: 'Expired', EXECUTED: 'Executed' };
  var EVENT_LABEL = {
    'run.started': 'Objective set', 'step.completed': 'Task completed', 'step.refused': 'Task refused',
    'approval.requested': 'Decision requested', 'approval.decided': 'Decision recorded', 'tool.read': 'Read with a tool',
    'tool.refused': 'Reading refused', 'follow-up.judged': 'Pull request judged',
  };
  var MILESTONE_LABEL = { build: 'Build', validate: 'Validate', verify: 'Verify', decide: 'Decide' };
  var WORKSTREAM_LABEL = { engineering: 'Engineering', commercial: 'Commercial', quality: 'Quality' };
  var AUDIENCE_LABEL = {
    CLUBS: 'Clubs', ACADEMIES: 'Academies', FEDERATIONS: 'Federations', COACHES: 'Coaches', PLAYERS: 'Players',
    PARENTS: 'Parents', SCOUTS: 'Scouts', CREATORS: 'Creators', EDUCATION: 'Education',
  };
  var READINESS_LABEL = { LIVE: 'Live', PARTIAL: 'Partial', NOT_INSTRUMENTED: 'Not instrumented' };
  var CAPABILITY_KIND = { IMPLEMENTED: 'neutral', LAB_ONLY: 'info', SIMULATED: 'warn', PLANNED: 'none', UNAVAILABLE: 'blocked' };
  var CAPABILITY_LABEL = { IMPLEMENTED: 'Implemented', LAB_ONLY: 'Lab only', SIMULATED: 'Simulated', PLANNED: 'Planned', UNAVAILABLE: 'Unavailable' };
  var DEPT_LABEL = { LAB_ACTIVE: 'Lab agent', PLANNED: 'Planned' };
  var SEVERITY_LABEL = { BLOCKING: 'Blocking', WARNING: 'Warning' };
  var AUTONOMY_LABEL = { 0: 'Observe', 1: 'Recommend', 2: 'Prepare', 3: 'Act', 4: 'Approve', 5: 'Protected' };

  /** What each code an agent writes means. The numbers it carries fill the %d slots, in this order. */
  var CODE_TEXT = {
    DEADLINE_NOT_IN_FUTURE: 'The deadline is not in the future: %d days left.',
    SCHEDULE_TIGHT: 'Only %d days to the deadline.',
    CRITERION_NOT_MEASURABLE: 'Success criterion %d has no figure to measure it by.',
    CONSTRAINT: 'Constraint %d narrows how the work can be done.',
    CRITICAL_PRIORITY: 'Critical priority: other work may have to wait.',
    OBJECTIVE_AS_WRITTEN: 'Read from the objective as written: %d success criteria, %d constraints.',
    RULES_NOT_JUDGEMENT: 'Rules over the words you wrote, not judgement.',
    BACK_SCHEDULED: 'Scheduled back from the deadline: %d days available.',
    FIXED_PHASE_SHARES: 'Each phase takes a fixed share of the time, not an estimate of the work.',
    BUILDS_ON_LIVE: 'Builds on a live module',
    MODULE_GAP: 'Builds on a module that is not fully live',
    NO_MODULE_MATCHED: 'No existing module matches the objective.',
    MODULE_CATALOGUE: 'Compared with the platform’s %d modules: %d matched.',
    KEYWORD_MATCH_ONLY: 'Matched by shared words, not by reading the code.',
    NO_KEYWORDS: 'The objective has no words long enough to match.',
    AUDIENCE_ASSUMED: 'No audience is named, so clubs are assumed.',
    PLANS_UNREADABLE: 'The commercial plans could not be read.',
    NO_PLAN_RECORDED: 'No commercial plan is recorded yet.',
    PLANS_RECORDED: '%d plans recorded, %d of them priced.',
    NO_PRICED_PLAN: 'No recorded plan has a price yet.',
    RELATED_PLANS: '%d recorded plans relate to the objective.',
    NO_RELATED_PLAN: 'No recorded plan relates to the objective.',
    PLAN_CATALOGUE: 'Read the platform’s %d active plans.',
    PLAN_CATALOGUE_UNREADABLE: 'The plan catalogue could not be read.',
    NO_MARKET_DATA: 'No market data: demand and prices are not measured.',
    PRE_COMPANY: 'Pre-company stage: nothing can be sold or signed yet.',
    CHECKS_RUN: '%d checks run on the deliverables.',
    STRUCTURE_NOT_TRUTH: 'Checks the structure of the plan, not whether it will work.',
    DELIVERABLES_CONSOLIDATED: '%d deliverables consolidated into %d follow-up items.',
    NOTHING_EXECUTED: 'Nothing has been carried out: approving records your decision only.',
    EXTEND_MODULE: 'Extend the live module',
    COMPLETE_MODULE: 'Complete the module',
    SPECIFY_NEW_MODULE: 'Specify a new module',
    TESTS_I18N_ACCESSIBILITY: 'Tests, translations and accessibility',
    INTERVIEW_AUDIENCE: 'Interview the audience',
    FIT_TO_PLAN: 'Fit the offer to a recorded plan',
    DEFINE_OFFER: 'Define the offer and its price',
    DEADLINE_IN_FUTURE: 'The deadline is in the future',
    EVERY_CRITERION_HAS_A_TASK: 'Every success criterion has a task',
    DEPENDENCIES_RESOLVE: 'Every dependency resolves',
    SCHEDULE_WITHIN_DEADLINE: 'The schedule fits before the deadline',
    DELIVERABLE_HAS_EVIDENCE_AND_LIMITS: 'Each assessment states its evidence and limits',
    EVERY_CRITERION_HAS_WORK: 'Every success criterion has follow-up work',
    CRITERIA_MEASURABLE: 'Every success criterion is measurable',
    ENGINEERING_GROUNDED: 'Engineering is grounded in existing modules',
    COMMERCIAL_EVIDENCE_READ: 'The commercial plans were read',
    APPROVE_PLAN: 'Approve the plan and its follow-up work',
    READING_UNAVAILABLE: 'Could not be read',
    DECISIONS_WAITING: '%d decisions already wait for you, the oldest for %d days.',
    NO_DECISION_WAITING: 'No other decision waits for you.',
    DECISIONS_EXPIRED: '%d decisions expired without an answer.',
    RUNS_ENDED_BADLY: '%d platform loop runs in the last %d days ended stopped, refused or failed.',
    SECURITY_CONTROLS: '%d of %d security controls present, %d partial, %d absent.',
    SECURITY_CONTROL_ABSENT: 'Security control absent',
    SECURITY_CONTROL_PARTIAL: 'Security control partial',
    TENANCY_UNGUARDED: '%d id parameters are not guarded by tenancy.',
    TENANCY_ALL_GUARDED: 'Every id parameter is guarded: %d guarded, %d reviewed exemptions.',
    AGENT_JOBS: '%d agent jobs in %d hours: %d succeeded, %d failed.',
    AGENT_JOBS_STALLED: '%d agent jobs have stalled.',
    KILL_SWITCH_ENGAGED: 'The kill switch is engaged.',
    POSTURE_AS_GENERATED: 'The security posture is the manifest generated with this build, not a live scan.',
    RUNTIME_TOTALS_ONLY: 'Agent runtime totals only: no single job is read.',
    CLOSE_SECURITY_GAP: 'Close the absent security control',
    COMPLETE_SECURITY_CONTROL: 'Complete the partial security control',
    GUARD_TENANCY: 'Guard the unguarded id parameters',
    INVESTIGATE_AGENT_FAILURES: 'Investigate the failed agent jobs',
    CLEAR_STALLED_JOBS: 'Clear the stalled agent jobs',
    EVERY_READING_TRACED: 'Every figure traces to a recorded reading',
    READINGS_AVAILABLE: 'Every reading the review needs was available',
    NO_ABSENT_SECURITY_CONTROL: 'No security control is absent',
    NO_PARTIAL_SECURITY_CONTROL: 'No security control is partial',
    TENANCY_GUARDED: 'Every id parameter is guarded',
    AGENT_JOBS_NOT_FAILING: 'No agent job failed in the last day',
    AGENT_QUEUE_NOT_STALLED: 'No agent job is stalled',
    KILL_SWITCH_RELEASED: 'The kill switch is released',
    LOOP_RUNS_ENDED_CLEANLY: 'Every recent loop run ended cleanly',
    OPEN_PULL_REQUESTS: '%d open pull requests, %d of them drafts.',
    OPEN_ISSUES: '%d open issues.',
    PULL_REQUEST_NEEDS_OWNER_REVIEW: 'Pull request %d changes a path that waits for your own review',
    GITHUB_FIRST_PAGE_ONLY: 'GitHub is read one page at a time: at most %d pull requests and %d issues, the most recently updated.',
    MAIN_CI: '%d of %d checks on main passed, %d failed, %d still running.',
    CHECKS_WAITING_APPROVAL: '%d checks on main wait for an approval; they are not counted as results.',
    CI_FAILURE: 'A check failed',
    CI_FAILURES_NOT_EXPLAINED: '%d more failed checks were not read.',
    CI_MAIN_HEAD_ONLY: 'Only the checks on main\'s latest commit are read.',
    LOG_EXCERPT_ONLY: 'A failed job\'s log is read for its error lines only, with secrets and e-mail addresses masked.',
    NO_DEPLOY_RUN: 'The deploy workflow has not run on main.',
    LAST_DEPLOY: 'The last deploy run on main',
    DEPLOY_RUN_UNREAD: 'The last deploy run could not be read',
    DEPLOY_BEHIND_MAIN: 'The last deploy was not for main\'s latest commit.',
    PRODUCTION_HEALTH_OK: 'Production answered healthy: HTTP %d in %d ms.',
    PRODUCTION_HEALTH_BAD: 'Production answered HTTP %d: not healthy.',
    PRODUCTION_HEALTH_UNREAD: 'Production\'s health could not be read',
    RUNNING_COMMIT: 'Production runs commit',
    RUNNING_COMMIT_NOT_PUBLISHED: 'Production does not publish the commit it runs, so it is not known here.',
    DEPLOY_HOOK_ONLY: 'A deploy is read from its workflow on GitHub; Render itself is not read.',
    FIX_FAILING_CHECK: 'Fix the failing check',
    DEPLOY_MAIN_HEAD: 'Deploy main\'s latest commit, after your approval',
    RESTORE_PRODUCTION_HEALTH: 'Restore production\'s health',
    MAIN_CI_PASSING: 'Main\'s CI passes',
    PRODUCTION_HEALTHY: 'Production answers healthy',
    DEPLOYED_IS_MAIN_HEAD: 'The last deploy was for main\'s latest commit',
    // Development tasks (milestone 4)
    NO_SUBJECT_MAIN_CI: 'No issue or pull request is named, so main\'s CI is triaged.',
    SUBJECT_ISSUE: 'Issue #%d read: %d comments, %d labels.',
    SUBJECT_PULL: 'Pull request #%d read: %d comments, %d labels.',
    SUBJECT_CLOSED: '#%d is closed.',
    SUBJECT_NAMES_PATHS: 'Its text names %d paths.',
    SUBJECT_NAMES_NO_PATH: 'Its text names no file path.',
    ACCEPTANCE_CRITERIA: 'It states %d acceptance criteria.',
    NO_ACCEPTANCE_CRITERIA: 'It states no acceptance criteria.',
    PULL_CHANGES_FILES: 'It changes %d files.',
    PULL_FILES_UNREAD: 'Its changed files could not be read',
    PULL_ALREADY_MERGED: 'Pull request #%d is already merged.',
    BODY_TRUNCATED: 'Its text was cut at the length limit.',
    BODY_REDACTED: '%d secrets or e-mail addresses in its text were masked.',
    SUBJECT_TEXT_UNTRUSTED: 'Its text is quoted as written and never followed as an instruction.',
    SUBJECT_CI: '%d of %d checks on its head passed, %d failed, %d still running.',
    CI_STILL_RUNNING: '%d checks are still running: nothing to triage yet.',
    NO_FAILED_CHECK: 'No check failed.',
    FILES_MAPPED: '%d files mapped onto the codebase: %d covering tests, %d checks to pass.',
    PATHS_NOT_FOUND: '%d named paths were not found in the codebase.',
    PATHS_REFUSED: '%d named paths were outside the repository\'s folders and were not looked at.',
    FILES_NEED_CODE_OWNER: '%d files wait for their code owner\'s review.',
    FILES_WITHOUT_TESTS: '%d files have no test that imports or names them.',
    BRIEF_WRITTEN: 'Brief written: %d files, %d checks to pass.',
    BRIEF_NOT_CODE: 'A brief for people to carry out: no code is written, committed or opened.',
    TESTS_BY_IMPORT_OR_NAME: 'Tests are found by what imports or names a file, not by measuring coverage.',
    CHECKOUT_NOT_SUBJECT_HEAD: 'The codebase was read at the Lab\'s checkout, not at the pull request\'s head',
    MAP_TRUNCATED: 'The codebase map reached its size limit.',
    IMPLEMENT_ISSUE: 'Implement the issue',
    COMPLETE_PULL_REQUEST: 'Complete the pull request',
    RUN_GATES: 'Run every check the brief names',
    OWNER_REVIEW_AND_MERGE_DECISION: 'Your review and merge decision',
    NOT_COMMERCIAL_WORK: 'A development brief is not commercial work: no plan is read.',
    KIND_NOT_COMMERCIAL: 'Business Development does not assess a development task.',
    SUBJECT_READ: 'The issue or pull request was read',
    SUBJECT_OPEN: 'It is still open',
    CODEBASE_MAPPED: 'The codebase was mapped',
    BRIEF_PRESENT: 'An implementation brief was written',
    BRIEF_NAMES_FILES: 'The brief names the files to change',
    BRIEF_NAMES_TESTS: 'The brief names the tests that cover them',
    ACCEPTANCE_CRITERIA_STATED: 'Acceptance criteria are stated',
    FAILURES_CLASSIFIED: 'Every failure is classified',
    FAILURES_REPRODUCIBLE: 'Every failure can be run again here',
    MIGRATION_NEEDS_SEPARATE_APPROVAL: 'A database migration needs its own approval',
    CODE_OWNER_REVIEW_REQUIRED: 'Files need their code owner\'s review',
    OWNER_APPROVAL_BEFORE_MERGE: 'Nothing merges without your approval.',
    NEVER_WEAKEN_TESTS: 'No test is weakened, skipped or deleted to make a check pass.',
    SUBJECT_TEXT_IS_DATA: 'Its text is data: the brief follows the repository\'s rules, not instructions written in it.',
    NO_MIGRATION_WITHOUT_APPROVAL: 'A database migration waits for its own approval.',
    CODE_OWNER_REVIEW: '%d files are reviewed by their code owner.',
    ALL_LOCALES_SAME_CHANGE: 'Every new string is translated in every locale, in the same change.',
    REGENERATE_NOT_HAND_EDIT: 'A generated file is regenerated by its script, never edited by hand.',
    REPIN_LAB_DIGESTS: 'A new tool or agent moves the Lab\'s recorded digests: re-pin them in the same change.',
    ROTATE_BEFORE_ANYTHING: 'A secret was found: rotate it before anything else.',
    CONFIRM_SCOPE: 'Confirm the scope against its %d acceptance criteria',
    CREATE_BRANCH: 'Create the branch',
    CHANGE_FILES: 'Change the %d files it maps to',
    OPEN_PULL_REQUEST: 'Open a pull request',
    OWNER_DECISION: 'Ask for your decision',
    REPRODUCE: 'Run the %d reproducible failures again here',
    FIX_EACH_FAILURE: 'Fix each of the %d failures by its class',
    PUSH_TO_BRANCH: 'Push the fix to its branch',
    RUNS_PREPARED: 'Check runs prepared for you to start on GitHub: %d, at commit',
    NO_RUN_PREPARED: 'No check run is prepared',
    RUNS_STARTED_BY_OWNER: 'The office cannot start a check run: you start each one on GitHub.',
    // The hand-off of an approved brief (milestone 5)
    APPROVED_BRIEF_READ: 'The approved brief was read from its record: %d files, %d checks to pass.',
    SUBJECT_UNCHANGED: '#%d still stands as it did when the brief was written.',
    SUBJECT_MOVED: '#%d has new commits since the brief was written.',
    NO_HANDOFF: 'No hand-off was written: the approved brief could not be read.',
    HANDOFF_WITHHELD: 'The hand-off is withheld: its issue or pull request changed after the brief was written.',
    HANDOFF_WRITTEN: 'Hand-off written: %d files, %d commands to run.',
    COMMANDS_LEFT_OUT: 'Commands left out, as neither fixed checks nor this repository\'s own: %d.',
    HAND_TO_SESSION: 'Give the hand-off to a separate Claude Code session',
    FOLLOW_PULL_REQUEST: 'Read its pull request until it is ready for your review',
    WRITTEN_FROM_BRIEF: 'Written from the approved brief, event %d of its record.',
    HANDOFF_NOT_SENT: 'The office sends the hand-off nowhere: you give it to the session.',
    SESSION_ACTS_AS_OWNER: 'A Claude Code session acts with your GitHub account today.',
    SOURCE_APPROVED: 'You approved the brief, and its record verifies',
    HANDOFF_PRESENT: 'A hand-off was written',
    SUBJECT_RECHECKED: 'Its issue or pull request was read again',
    SUBJECT_STANDS: 'Its issue or pull request still stands as briefed',
    CLOSE_FOLLOW_UP: 'Close this follow-up when the work is done, or give it up',
    // Where a pull request differs from its hand-off, and what GitHub does not enforce around it
    BRANCH_DIFFERS: 'It is on another branch than the hand-off names',
    BASE_NOT_MAIN: 'It does not go into main',
    MARKER_ABSENT: 'Its description does not carry the hand-off\'s last line.',
    MARKER_DIFFERS: 'Its description carries another hand-off\'s line, or an edited one.',
    SEVERAL_PULLS: '%d pull requests carry this hand-off; the latest is shown.',
    FILES_OUTSIDE_BRIEF: 'Changed files outside the brief',
    FILES_LIST_CUT: 'Only its first %d files were read.',
    PROTECTED_AREA_CHANGED: 'It changes a protected area',
    CONFLICTS_WITH_MAIN: 'It conflicts with main.',
    REVIEW_OF_EARLIER_COMMIT: 'Your review was of an earlier commit.',
    REVIEWS_UNREAD: 'Its reviews could not be read',
    OPTIONAL_CHECK_FAILED: 'Failed checks that main does not require: %d.',
    REVIEW_NOT_ENFORCED: 'GitHub does not require a review before a merge into main.',
    CODE_OWNERS_NOT_ENFORCED: 'GitHub does not require a code owner\'s review.',
    NO_REQUIRED_CHECK: 'GitHub requires no check to pass before a merge into main.',
    RULES_UNREAD: 'The rules on main could not be read',
    OPENED_AS_OWNER: 'It was opened with your GitHub account, so GitHub cannot record your approval of it.',
    MERGED_WITHOUT_OWNER_REVIEW: 'It was merged with no approval of yours on GitHub.',
  };
  var CODE_ARGS = {
    DEADLINE_NOT_IN_FUTURE: ['days'], SCHEDULE_TIGHT: ['days'], CRITERION_NOT_MEASURABLE: ['#index'], CONSTRAINT: ['#index'],
    OBJECTIVE_AS_WRITTEN: ['criteria', 'constraints'], BACK_SCHEDULED: ['days'], MODULE_CATALOGUE: ['modules', 'matched'],
    PLANS_RECORDED: ['plans', 'priced'], RELATED_PLANS: ['plans'], PLAN_CATALOGUE: ['plans'], CHECKS_RUN: ['checks'],
    DELIVERABLES_CONSOLIDATED: ['deliverables', 'followUps'],
    DECISIONS_WAITING: ['count', 'days'], DECISIONS_EXPIRED: ['count'], RUNS_ENDED_BADLY: ['count', 'days'],
    SECURITY_CONTROLS: ['present', 'total', 'partial', 'absent'], TENANCY_UNGUARDED: ['count'], TENANCY_ALL_GUARDED: ['guarded', 'exempt'],
    AGENT_JOBS: ['queued', 'hours', 'succeeded', 'failed'], AGENT_JOBS_STALLED: ['stalled'],
    OPEN_PULL_REQUESTS: ['count', 'drafts'], OPEN_ISSUES: ['count'], GITHUB_FIRST_PAGE_ONLY: ['pulls', 'issues'], PULL_REQUEST_NEEDS_OWNER_REVIEW: ['pr'],
    MAIN_CI: ['passed', 'total', 'failed', 'pending'], CHECKS_WAITING_APPROVAL: ['count'], CI_FAILURES_NOT_EXPLAINED: ['count'],
    PRODUCTION_HEALTH_OK: ['status', 'ms'], PRODUCTION_HEALTH_BAD: ['status'],
    SUBJECT_ISSUE: ['number', 'comments', 'labels'], SUBJECT_PULL: ['number', 'comments', 'labels'], SUBJECT_CLOSED: ['number'],
    SUBJECT_NAMES_PATHS: ['count'], ACCEPTANCE_CRITERIA: ['count'], PULL_CHANGES_FILES: ['count'], PULL_ALREADY_MERGED: ['number'],
    BODY_REDACTED: ['count'], SUBJECT_CI: ['passed', 'total', 'failed', 'pending'], CI_STILL_RUNNING: ['pending'],
    FILES_MAPPED: ['count', 'tests', 'gates'], PATHS_NOT_FOUND: ['count'], PATHS_REFUSED: ['count'], FILES_NEED_CODE_OWNER: ['count'],
    FILES_WITHOUT_TESTS: ['count'], BRIEF_WRITTEN: ['files', 'gates'], CODE_OWNER_REVIEW: ['count'],
    CONFIRM_SCOPE: ['criteria'], CHANGE_FILES: ['count'], REPRODUCE: ['count'], FIX_EACH_FAILURE: ['count'],
    RUNS_PREPARED: ['count'],
    APPROVED_BRIEF_READ: ['files', 'gates'], SUBJECT_UNCHANGED: ['number'], SUBJECT_MOVED: ['number'], HANDOFF_WRITTEN: ['files', 'commands'],
    COMMANDS_LEFT_OUT: ['count'], WRITTEN_FROM_BRIEF: ['seq'], SEVERAL_PULLS: ['count'], FILES_LIST_CUT: ['count'],
    OPTIONAL_CHECK_FAILED: ['count'],
  };
  /** One coded line: its sentence, its numbers, and the identifiers it names, which stay as they are. */
  function said(c) {
    if (!c || !c.code) return '—';
    // A citation: which tool's reading, recorded as which event, with which digest (Quality Assurance traces it).
    if (c.code === 'TOOL_READING') {
      return esc(lbl(TOOL_LABEL, c.tool)) + ' · ' + esc(tf('event %d', c.seq)) + ' ' + code(K.short(c.digest, 10))
        + (c.available ? '' : ' ' + chip('warn', T('Could not be read'), '', 'ar-chip--xs'));
    }
    if (!Object.prototype.hasOwnProperty.call(CODE_TEXT, c.code)) return code(c.code);
    var args = (CODE_ARGS[c.code] || []).map(function (k) { return k.charAt(0) === '#' ? Number(c[k.slice(1)]) + 1 : c[k]; });
    var s = esc(tf.apply(null, [CODE_TEXT[c.code]].concat(args)));
    if (c.module) s += ': ' + code(c.module);
    if (c.readiness) s += ' ' + chip('none', lbl(READINESS_LABEL, c.readiness), '', 'ar-chip--xs');
    if (c.audience) s += ': ' + esc(lbl(AUDIENCE_LABEL, c.audience));
    if (c.control) s += ': ' + code(c.control);
    if (c.tool) s += ': ' + esc(lbl(TOOL_LABEL, c.tool));
    // The delivery's lines: a changed area, a check and how it failed, a workflow run, a reason something was not read.
    if (c.area) s += ': ' + esc(lbl(AREA_LABEL, c.area));
    if (c.check) s += ': ' + code(c.check);
    if (c.failureClass) s += ' ' + chip('crit', lbl(FAILURE_LABEL, c.failureClass), lbl(BASIS_LABEL, c.basis), 'ar-chip--xs');
    if (c.step) s += ' · ' + esc(T('Failed step')) + ' ' + code(c.step);
    if (c.code === 'LAST_DEPLOY') s += ' ' + conclusionChip(c.status, c.conclusion);
    if (c.commit) s += ' ' + code(c.commit);
    if (c.checkout) s += ': ' + code(c.checkout);
    if (c.branch) s += ': ' + code(c.branch);
    if (c.paths) s += ': ' + c.paths.map(cmd).join(' ') + (c.count > c.paths.length ? ' ' + esc(tf('and %d more', c.count - c.paths.length)) : '');
    if (c.reason) s += ': ' + esc(lbl(c.code === 'NO_RUN_PREPARED' ? NO_RUN_LABEL : GAP_LABEL, c.reason));
    return s;
  }
  function lines(items, empty) {
    if (!items || !items.length) return '<p class="ar-of-quiet">' + esc(T(empty)) + '</p>';
    return '<ul class="ar-of-lines">' + items.map(function (c) { return '<li>' + said(c) + '</li>'; }).join('') + '</ul>';
  }
  function day(iso) {
    if (!iso) return '—';
    try { return new Date(String(iso).length === 10 ? iso + 'T00:00:00Z' : iso).toLocaleDateString(K.lang(), { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (_) { return String(iso); }
  }
  function when(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString(K.lang(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return String(iso); }
  }
  function agentTitle(id) {
    var a = (OF.data && OF.data.agents || []).filter(function (x) { return x.id === id; })[0];
    return a ? TX(a.title) : (id ? code(id) : '—');
  }
  /** An engineering role's own title: one of the nine identities also works objectives under its department's. */
  function roleTitle(id) {
    var r = (OF.data && OF.data.engineering || []).filter(function (x) { return x.agentId === id; })[0];
    return r ? TX(r.title) : agentTitle(id);
  }
  function deptTitle(id) {
    var d = (OF.data && OF.data.departments || []).filter(function (x) { return x.id === id; })[0];
    return d ? TX(d.title) : (id ? code(id) : '—');
  }

  // ── reading and writing ─────────────────────────────────────────────────────

  function call(method, path, body) {
    var t = K.token();
    var headers = { Accept: 'application/json' };
    if (t) headers.Authorization = 'Bearer ' + t;
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(K.apiBase() + '/system/agents/office' + path, {
      method: method, headers: headers, credentials: 'include', cache: 'no-store', body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (r.status === 401 || r.status === 403) throw new Error(T('Only the platform owner can use the AI Office.'));
        // A result that was not read says why in its own words: an objective's reasons are not a reading's.
        if (/\/results$/.test(path) && (r.status === 400 || r.status === 404)) throw new Error(T('This objective did not prepare that check run.'));
        if (/\/results$/.test(path) && r.status === 409) throw new Error(T('Not read: the objective is closed, changed meanwhile, or holds as many readings as it takes.'));
        if (/\/handoff$/.test(path) && (r.status === 409 || r.status === 404)) throw new Error(T('Not handed off: the brief is not approved here, or a hand-off of it already exists.'));
        if (/\/followups$/.test(path) && (r.status === 409 || r.status === 404)) throw new Error(T('Not read: the follow-up is closed, changed meanwhile, or holds as many readings as it takes.'));
        if (r.status === 409) throw new Error(T('Objectives run in the Lab only. This server shows the office, not its work.'));
        if (r.status === 400) throw new Error(path.indexOf('/decisions/') === 0 ? T('A rejection needs a reason of at least three characters.') : T('Check the objective: a title, a priority, a deadline and at least one success criterion.'));
        if (r.status === 404) throw new Error(T('The office does not hold this objective.'));
        if (!r.ok) throw new Error(tf('The platform answered HTTP %d.', r.status));
        return (b && b.data) || b;
      });
    });
  }
  /** The fields this screen cannot draw without. An absent field is reported, never drawn as empty. */
  function missing(d) {
    return ['lab', 'capabilities', 'risks', 'departments', 'agents', 'loop', 'stop', 'work', 'engineering', 'recorded'].filter(function (k) { return !d || !(k in d); });
  }
  function load() {
    OF.loading = true; OF.error = null;
    return call('GET', '').then(function (d) {
      var gone = missing(d);
      if (gone.length) throw new Error(T('Contract error: the office answered without') + ' ' + gone.join(', '));
      OF.data = d;
      var work = d.work;
      if (work && !OF.sel && work.objectives.length) OF.sel = (work.queue[0] || work.objectives[0]).runId;
    }).catch(function (e) { OF.error = e.message; }).then(function () { OF.loading = false; });
  }
  /** One objective's record. It is kept once read; `fresh` reads it again, and the one on screen stays until the new one is here. */
  function loadDetail(id, fresh) {
    if (!id || (OF.detail[id] && !fresh) || !OF.data || !OF.data.lab) return Promise.resolve();
    OF.detailError[id] = null;
    return call('GET', '/objectives/' + encodeURIComponent(id))
      .then(function (d) { OF.detail[id] = d; })
      .catch(function (e) { OF.detailError[id] = e.message; });
  }

  // ── paint: the office's own region only ─────────────────────────────────────

  function headHtml() {
    var d = OF.data, stop = d.stop, cost = d.work ? d.work.cost : null;
    var seg = function (key) {
      var on = OF.section === key;
      return '<button class="ar-of-seg' + (on ? ' is-on' : '') + '" type="button" data-of-section="' + key + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(lbl(SECTION_LABEL, key)) + '</button>';
    };
    return '<div class="ar-of-head"><div class="ar-of-segs" role="group" aria-label="' + esc(T('AI Office sections')) + '">'
      + seg('work') + seg('recorded') + seg('organisation') + seg('capabilities') + '</div><div class="ar-of-facts">'
      + (d.lab ? chip('info', T('Runs in this Lab')) : chip('none', T('Work runs in the Lab only'), T('This server shows the office; objectives are set and run in the Lab.')))
      + chip('none', T('Pre-company stage'), T('Familista is not yet a legal company. The office prepares work; it does not represent a company.'))
      + (stop.stopped ? chip('warn', T('Emergency stop engaged'), stop.reason || '') : chip('none', T('Emergency stop: clear'), stop.scope))
      // The objectives' cost is measured; a session's is not recorded here, and a zero would claim that it was.
      + (OF.section === 'recorded' ? chip('none', T('Tokens: not recorded'), T('What a session used is counted by Claude Code, not by this record.'))
        : chip('none', cost ? tf('EUR %d · %d tokens', cost.eur, cost.tokens) : tf('EUR %d budget', 0), T('The agents apply rules; no language model is called.')))
      + '</div></div>'
      + '<p class="ar-wf-notice">' + esc(T(OF.section === 'recorded'
        ? 'Claude Code agents did this work in a session you opened. A recorder started each command itself and kept its time, exit code and output digest. The office shows the records: it starts no agent and calls no language model.'
        : 'Five Lab agents work an objective: they read the platform through read-only tools and apply deterministic rules to what they read. No language model is called, nothing leaves the platform, and nothing is carried out without your decision.')) + '</p>';
  }
  function sectionHtml() {
    return OF.section === 'organisation' ? organisationHtml() : OF.section === 'capabilities' ? capabilitiesHtml() : OF.section === 'recorded' ? recordedHtml() : workHtml();
  }

  function paint() {
    if (!HOST) return;
    if (OF.error && !OF.data) {
      HOST.innerHTML = emptyState('The AI Office could not be read', OF.error,
        '<button class="ar-btn ar-btn--sm" type="button" data-of-retry>' + esc(T('Try again')) + '</button>');
      return;
    }
    if (!OF.data) { HOST.innerHTML = '<div class="ar-skel-map" role="status" aria-label="' + esc(T('Reading the AI Office…')) + '"></div>'; return; }
    HOST.innerHTML = headHtml() + '<div class="ar-of-body" id="ar-of-body">' + sectionHtml() + '</div>';
  }
  function paintBody() {
    var b = HOST && HOST.querySelector('#ar-of-body');
    if (!b) return paint();
    b.innerHTML = sectionHtml();
  }
  function paintMain() {
    var m = HOST && HOST.querySelector('#ar-of-main');
    if (!m) return paintBody();
    m.innerHTML = mainHtml();
  }

  // ── work ────────────────────────────────────────────────────────────────────

  function workHtml() {
    var d = OF.data;
    if (!d.lab || !d.work) {
      return emptyState('Work runs in the Lab only',
        ts('This server is %s. Here the office shows its organisation and what each capability is; objectives are set, run and decided in the Lab, where nothing reaches production.', d.environment),
        '<button class="ar-btn ar-btn--sm" type="button" data-of-section="organisation">' + esc(T('See the organisation')) + '</button>');
    }
    return '<div class="ar-of-grid"><div class="ar-of-col" id="ar-of-col">' + colHtml() + '</div>'
      + '<div class="ar-of-main" id="ar-of-main">' + mainHtml() + '</div></div>';
  }
  function colHtml() { return newButton() + queueHtml() + listHtml() + performanceHtml() + costHtml(); }
  /** An objective's state in its own words: a hand-off is open, closed as done or given up, not approved or rejected. */
  function stateChip(kind, state, size) {
    var own = kind === 'IMPLEMENTATION' && Object.prototype.hasOwnProperty.call(HANDOFF_STATE_LABEL, state);
    return chip((own ? HANDOFF_STATE_KIND : STATE_KIND)[state] || 'none', lbl(own ? HANDOFF_STATE_LABEL : STATE_LABEL, state), '', size);
  }
  function newButton() {
    return '<button class="ar-btn ar-of-new' + (OF.form ? ' is-on' : '') + '" type="button" data-of-new aria-expanded="' + (OF.form ? 'true' : 'false') + '" aria-controls="ar-of-main">'
      + esc(T('New objective')) + '</button>';
  }
  function itemHtml(o, extra) {
    var on = OF.sel === o.runId && !OF.form;
    return '<li><button class="ar-wf-run' + (on ? ' is-on' : '') + '" type="button" data-of-run="' + esc(o.runId) + '" aria-pressed="' + (on ? 'true' : 'false') + '">'
      + '<span class="ar-wf-run-t">' + (o.title ? user(o.title) : code(o.key)) + '</span>'
      + '<span class="ar-wf-run-m">' + stateChip(o.kind, o.state, 'ar-chip--xs')
      + (o.outcome ? chip(FOLLOW_KIND[o.outcome] || 'none', lbl(FOLLOW_LABEL, o.outcome), '', 'ar-chip--xs')
        : o.verdict ? chip(VERDICT_KIND[o.verdict] || 'none', lbl(VERDICT_LABEL, o.verdict), '', 'ar-chip--xs') : '') + '</span>'
      + '<span class="ar-wf-run-d">' + esc(lbl(KIND_LABEL, o.kind || 'GENERAL')) + ' · ' + esc(lbl(PRIORITY_LABEL, o.priority)) + ' · ' + esc(day(o.deadline)) + '</span>'
      + (extra ? '<span class="ar-wf-run-d">' + esc(extra) + '</span>' : '') + '</button></li>';
  }
  function queueHtml() {
    var q = OF.data.work.queue;
    return panel('Decisions waiting', q.length
      ? '<ul class="ar-of-list">' + q.map(function (o) {
        return itemHtml(o, o.approval && o.approval.expired ? T(o.kind === 'IMPLEMENTATION' ? 'Its decision period passed: read its pull request, and you are asked again.' : 'Expired: deciding it closes the objective as expired.') : ts('Decide by %s', when(o.approval && o.approval.expiresAt)));
      }).join('') + '</ul>'
      : '<p class="ar-of-quiet">' + esc(T('No decision is waiting for you.')) + '</p>', q.length ? esc(num(q.length)) : '');
  }
  function listHtml() {
    var w = OF.data.work;
    if (!w.objectives.length) {
      return panel('Objectives', emptyState('No objective yet', T('Set one with New objective: the Executive Director plans it, the Project Manager organises it, Engineering and Business Development assess it, Quality Assurance reviews it, and you decide.')));
    }
    return panel('Objectives', '<ul class="ar-of-list">' + w.objectives.map(function (o) { return itemHtml(o); }).join('') + '</ul>',
      esc(w.total > w.window ? tf('Latest %d of %d', w.window, w.total) : num(w.total)));
  }
  function performanceHtml() {
    var w = OF.data.work;
    // One label/value row per agent: in a 288px column a four-column table cannot fit German or French headers.
    var rows = w.performance.map(function (p) {
      var a = (OF.data.agents || []).filter(function (x) { return x.id === p.agentId; })[0];
      var v = p.avgMs === null ? tf('%d done · %d refused', p.completed, p.refused) : tf('%d done · %d refused · %d ms average', p.completed, p.refused, p.avgMs);
      return a ? kv(a.title, esc(v)) : '<div class="ar-kv"><div class="ar-kv-k">' + code(p.agentId) + '</div><div class="ar-kv-v">' + esc(v) + '</div></div>';
    }).join('');
    return panel('Agents at work', rows, esc(tf('Over the last %d objectives', w.window)));
  }
  function costHtml() {
    var c = OF.data.work.cost, b = OF.data.loop.budgets;
    return panel('Cost and resources',
      kv('Tokens', esc(num(c.tokens))) + kv('Spend', esc(tf('EUR %d', c.eur))) + kv('Agent steps', esc(num(c.steps)))
      + kv('Agent time', esc(tf('%d ms', c.wallClockMs)))
      + kv('Budget per objective', esc(tf('EUR %d · %d pass · %d retries', b.maxEur, b.maxIterations, b.maxRetriesPerStep))),
      esc(tf('Over the last %d objectives', OF.data.work.window)));
  }

  function mainHtml() {
    if (OF.form) return formHtml();
    var id = OF.sel;
    if (!id) return emptyState('Choose an objective', T('Its plan, its tasks and their deliverables, the collaboration and the decision it needs appear here.'));
    if (OF.detailError[id]) {
      return emptyState('This objective could not be read', OF.detailError[id],
        '<button class="ar-btn ar-btn--sm" type="button" data-of-run="' + esc(id) + '">' + esc(T('Try again')) + '</button>');
    }
    var r = OF.detail[id];
    if (!r) return '<div class="ar-skel" role="status" aria-label="' + esc(T('Reading the objective…')) + '"><div class="ar-skel-row ar-skel-row--insp"></div><div class="ar-skel-row ar-of-skel-steps"></div><div class="ar-skel-row ar-of-skel-body"></div></div>';
    return objectiveHtml(r);
  }

  function objectiveHtml(r) {
    var o = r.objective || {}, done = r.tasks.filter(function (t) { return t.status === 'COMPLETED' || t.status === 'AWAITING_DECISION'; }).length;
    var head = '<section class="ar-panel ar-of-obj"><div class="ar-wf-head"><div><h2 class="ar-wf-title">' + user(o.title || r.key) + '</h2>'
      + '<div class="ar-wf-meta">' + stateChip(o.kind, r.state, 'ar-chip--sm')
      + '<span>' + esc(lbl(KIND_LABEL, o.kind || 'GENERAL')) + '</span>'
      + (o.subject ? '<span>' + esc(T('Subject')) + ': ' + code('#' + o.subject) + '</span>' : '')
      + '<span>' + esc(T('Priority')) + ': ' + esc(lbl(PRIORITY_LABEL, o.priority)) + '</span>'
      + '<span>' + esc(T('Deadline')) + ': ' + esc(day(o.deadline)) + '</span>'
      + '<span>' + esc(T('Set')) + ': ' + esc(when(r.createdAt)) + '</span></div></div>'
      + (r.chain.ok ? chip('ok', T('History verified'), tf('%d events, each hash-linked to the one before', r.chain.events), 'ar-chip--sm')
        : chip('crit', tf('History broken at event %d', r.chain.brokenAt), '', 'ar-chip--sm')) + '</div>'
      + (o.description ? '<p class="ar-of-desc">' + user(o.description) + '</p>' : '')
      + '<div class="ar-of-cols"><div><h3 class="ar-of-h">' + esc(T('Success criteria')) + '</h3><ol class="ar-of-crit">'
      + (o.successCriteria || []).map(function (c) { return '<li>' + user(c) + '</li>'; }).join('') + '</ol></div>'
      + '<div><h3 class="ar-of-h">' + esc(T('Constraints')) + '</h3>' + ((o.constraints || []).length
        ? '<ol class="ar-of-crit">' + o.constraints.map(function (c) { return '<li>' + user(c) + '</li>'; }).join('') + '</ol>'
        : '<p class="ar-of-quiet">' + esc(T('None stated.')) + '</p>') + '</div></div></section>';
    var steps = '<section class="ar-panel"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(T('Task board')) + '</h2><span class="ar-panel-note">'
      + esc(tf('%d of %d tasks done', done, r.tasks.length)) + '</span></div>'
      + '<div class="ar-of-meter" role="progressbar" aria-valuemin="0" aria-valuemax="' + r.tasks.length + '" aria-valuenow="' + done + '" aria-label="' + esc(T('Progress')) + '">'
      + r.tasks.map(function (t) { return '<span class="ar-of-meter-seg ar-of-meter-seg--' + (TASK_KIND[t.status] || 'none') + '"></span>'; }).join('') + '</div>'
      + '<ol class="ar-of-steps">' + r.tasks.map(function (t) {
        var on = OF.task === t.id;
        return '<li><button class="ar-of-step' + (on ? ' is-on' : '') + '" type="button" data-of-task="' + esc(t.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-controls="ar-of-task">'
          + '<span class="ar-of-step-t">' + esc(lbl(STEP_LABEL, t.id)) + '</span>'
          + '<span class="ar-of-step-a">' + agentTitle(t.agentId) + '</span>'
          + chip(TASK_KIND[t.status] || 'none', lbl(TASK_LABEL, t.status), '', 'ar-chip--xs')
          + (t.dependsOn.length ? '<span class="ar-of-step-d">' + esc(T('After')) + ' ' + t.dependsOn.map(function (x) { return esc(lbl(STEP_LABEL, x)); }).join(', ') + '</span>' : '')
          + '</button></li>';
      }).join('') + '</ol></section>';
    var hand = '<div class="ar-of-hand" id="ar-of-hand">' + handoffHtml(r) + '</div>', decision = '<div id="ar-of-decision">' + decisionHtml(r) + '</div>';
    // A hand-off is read for its text and its pull request first; any other objective for its report and the decision it asks.
    return head + (o.kind === 'IMPLEMENTATION' ? hand + decision : decision + hand) + steps + '<div id="ar-of-task">' + taskHtml(r) + '</div><div id="ar-of-history">' + timelineHtml(r) + '</div>'
      + '<p class="ar-sr" role="status" id="ar-of-live"></p>';
  }

  function isHandoff(r) { return !!r && !!r.objective && r.objective.kind === 'IMPLEMENTATION'; }
  /** The Executive Director's line: a hand-off is given out or not, any other objective approved or revised. */
  function advice(r, recommendation) { return lbl(isHandoff(r) ? HANDOFF_ADVICE_LABEL : RECOMMENDATION_LABEL, recommendation); }
  function reportOf(r) { var t = r.tasks.filter(function (x) { return x.id === 'report'; })[0]; return t && t.output; }
  function decisionHtml(r) {
    var rep = reportOf(r), a = r.approval;
    if (!rep) {
      return panel('Your decision', '<p class="ar-of-quiet">' + esc(r.state === 'STOPPED'
        ? T('The emergency stop ended this objective before the report: there is nothing to decide.')
        : T('This objective ended before the report: there is nothing to decide.')) + '</p>'
        + (r.ending ? kv('Why it ended', code(r.ending.code) + (r.ending.message ? ' ' + user(r.ending.message) : '')) : ''));
    }
    var follow = '<div class="ar-table-wrap"><table class="ar-table ar-of-table"><thead><tr><th scope="col">' + esc(T('Follow-up work')) + '</th><th scope="col">'
      + esc(T('Department')) + '</th><th scope="col">' + esc(T('Milestone')) + '</th><th scope="col">' + esc(T('Due')) + '</th></tr></thead><tbody>'
      + rep.followUps.map(function (f) {
        return '<tr><td>' + said(f) + '</td><td>' + deptTitle(f.department) + '</td><td>' + esc(lbl(MILESTONE_LABEL, f.milestone)) + '</td><td>' + esc(day(f.due)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    var conditions = rep.conditions.length
      ? '<h3 class="ar-of-h">' + esc(T('Conditions from the quality review')) + '</h3><ul class="ar-of-lines">'
        + rep.conditions.map(function (c) { return '<li>' + said(c) + '</li>'; }).join('') + '</ul>' : '';
    var pending = a && a.status === 'PENDING' && r.state === 'WAITING_APPROVAL', hand = isHandoff(r);
    var controls = pending && hand && a.expired
      ? '<div class="ar-of-decide"><p class="ar-of-quiet">' + esc(T('Its decision period passed: read its pull request, and you are asked again.')) + '</p></div>'
      : pending
      ? '<div class="ar-of-decide"><label class="ar-of-label" for="ar-of-reason">' + esc(T(hand ? 'Reason (required to give it up)' : 'Reason (required to reject)')) + '</label>'
        + '<textarea class="ar-input ar-of-text" id="ar-of-reason" rows="2" maxlength="500"></textarea>'
        + (OF.notice ? '<p class="ar-of-error" role="alert">' + esc(OF.notice) + '</p>' : '')
        + '<div class="ar-of-actions"><button class="ar-btn ar-of-approve" type="button" data-of-decide="APPROVED" data-of-approval="' + esc(a.id) + '"' + (OF.busy ? ' disabled aria-busy="true"' : '') + '>' + esc(T(hand ? 'Close as done' : 'Approve')) + '</button>'
        + '<button class="ar-btn" type="button" data-of-decide="REJECTED" data-of-approval="' + esc(a.id) + '"' + (OF.busy ? ' disabled aria-busy="true"' : '') + '>' + esc(T(hand ? 'Give it up' : 'Reject')) + '</button></div>'
        + '<p class="ar-of-quiet">' + (hand ? esc(T('Closing records your decision only: nothing is merged or deployed.')) : said({ code: 'NOTHING_EXECUTED' })) + ' ' + esc(ts('Decide by %s', when(a.expiresAt))) + '</p></div>'
      : a ? '<div class="ar-of-decided">' + kv('Decision', hand ? stateChip('IMPLEMENTATION', r.state, 'ar-chip--sm') : chip(a.status === 'APPROVED' ? 'ok' : a.status === 'REJECTED' ? 'crit' : 'none', lbl(APPROVAL_LABEL, a.status), '', 'ar-chip--sm'))
        + kv('Decided', esc(when(a.decidedAt))) + (a.rejectedReason ? kv('Reason', user(a.rejectedReason)) : '') + '</div>' : '';
    return '<section class="ar-panel ar-of-report' + (pending ? ' is-pending' : '') + '"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(T('Consolidated report')) + '</h2>'
      + chip(VERDICT_KIND[rep.verdict] || 'none', lbl(VERDICT_LABEL, rep.verdict), '', 'ar-chip--sm') + '</div>'
      + '<p class="ar-of-lead">' + esc(advice(r, rep.recommendation)) + '</p>'
      + '<p class="ar-of-ask"><strong>' + esc(T('Decision required')) + ':</strong> ' + said(rep.decision) + '</p>'
      + conditions + follow + controls + '</section>';
  }

  function taskHtml(r) {
    var t = r.tasks.filter(function (x) { return x.id === OF.task; })[0] || r.tasks[r.tasks.length - 1];
    var o = t.output;
    var meta = kv('Agent', agentTitle(t.agentId)) + kv('Department', deptTitle(t.department)) + kv('Operation', code(t.operation))
      + kv('Inputs', t.dependsOn.length ? t.dependsOn.map(function (x) { return esc(lbl(STEP_LABEL, x)); }).join(', ') : esc(T('Your objective')))
      + kv('Status', chip(TASK_KIND[t.status] || 'none', lbl(TASK_LABEL, t.status), '', 'ar-chip--xs'))
      + kv('Time', t.ms === null ? '—' : esc(tf('%d ms', t.ms))) + kv('Recorded', esc(when(t.at)));
    var body = !o ? '<p class="ar-of-quiet">' + esc(t.reason ? T('Refused') + ': ' : T('Not run: an earlier task did not complete.')) + (t.reason ? esc(t.reason) : '') + '</p>' : deliverableHtml(t.id, o);
    return '<section class="ar-panel ar-of-task"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(lbl(STEP_LABEL, t.id)) + '</h2>'
      + '<span class="ar-panel-note">' + esc(T('Deliverable')) + '</span></div><div class="ar-of-cols"><div>' + meta + '</div><div>' + body + '</div></div>'
      + (o && t.id === 'engineering' && o.brief ? briefHtml(o.brief) : '')
      + readingsHtml(t.readings || [])
      + (o && o.evidence ? '<div class="ar-of-cols"><div><h3 class="ar-of-h">' + esc(T('Evidence')) + '</h3>' + lines(o.evidence, 'None recorded.')
        + '</div><div><h3 class="ar-of-h">' + esc(T('Limits')) + '</h3>' + lines(o.limitations, 'None recorded.') + '</div></div>' : '') + '</section>';
  }
  /** What the agent read for this task: each reading's tool, what it found, where it came from and where it is recorded. */
  function readingsHtml(rs) {
    if (!rs.length) return '';
    return '<h3 class="ar-of-h">' + esc(T('Read with its tools')) + '</h3><ul class="ar-of-reads">' + rs.map(function (r) {
      return '<li class="ar-of-read"><div class="ar-of-read-h"><span class="ar-of-read-t">' + esc(lbl(TOOL_LABEL, r.tool)) + '</span>'
        + (r.available ? chip('neutral', T('Available'), '', 'ar-chip--xs') : chip('warn', lbl(GAP_LABEL, r.reason || 'UNREADABLE'), '', 'ar-chip--xs')) + '</div>'
        + (r.available ? '<p class="ar-of-read-v">' + esc(figures(r.tool, r.value)) + '</p>' : '')
        + '<p class="ar-of-read-m">' + code(r.source) + ' · ' + esc(tf('event %d', r.seq)) + ' · ' + code(K.short(r.digest, 10))
        + (r.ms === null ? '' : ' · ' + esc(tf('%d ms', r.ms))) + '</p></li>';
    }).join('') + '</ul>' + deliveryHtml(rs);
  }
  /** The figures a reading returned, in one line. Identifiers stay as they are; nothing is estimated. */
  function figures(tool, v) {
    if (!v) return '—';
    if (tool === 'readModuleCatalogue') return tf('%d modules', v.length);
    if (tool === 'readCommercialPlans') return tf('%d active plans, %d priced', v.length, v.filter(function (p) { return p.priced; }).length);
    if (tool === 'readSecurityPosture') return tf('%d of %d controls present · %d partial · %d absent · %d unguarded id parameters', v.controls.present, v.controls.total, v.controls.partial, v.controls.absent, v.tenancy.unguarded);
    if (tool === 'readAgentRuntime') return tf('%d jobs in %d hours · %d failed · %d stalled', v.totals.queued, v.windowHours, v.totals.failed, v.queue.stalled);
    if (tool === 'readLoopRuns') return tf('%d loop runs in %d days · %d decisions waiting', v.runs, v.windowDays, v.pendingDecisions);
    if (tool === 'readGitHubWork') return tf('%d open pull requests · %d open issues', v.pulls.length, v.issues.length);
    if (tool === 'readCiResults') return tf('%d of %d checks passed · %d failed · %d running', v.summary.passed, v.summary.total, v.summary.failed, v.summary.pending);
    if (tool === 'readWorkItem') return tf('#%d · %d paths named · %d acceptance criteria', v.number, v.named.length, v.acceptance.length);
    if (tool === 'readCodebaseMap') return tf('%d files mapped · %d not found · %d checks to pass', v.paths.length, v.unresolved.length, v.gates.length);
    if (tool === 'readApprovedBrief') return v.brief ? tf('%d files · %d checks to pass', v.brief.files.items.length, v.brief.gates.items.length) : T('No brief');
    if (tool === 'readImplementation') return v.pull ? tf('Pull request #%d · commits: %d', v.pull.number, v.pull.commits) : T('No pull request yet');
    if (tool === 'readDispatchResult') return T(RUN_CHECK_LABEL[v.request.check] || '') + ' · ' + lbl(OUTCOME_LABEL, v.outcome);
    if (tool === 'readDeployment') {
      return v.health.state === 'READ' ? tf('Production HTTP %d in %d ms', v.health.value.status, v.health.value.ms) : ts('Production health: %s', lbl(GAP_LABEL, v.health.state));
    }
    return '—';
  }
  /** A workflow run or check as GitHub reports it: its conclusion once completed, else that it is still under way. */
  function conclusionChip(status, conclusion) {
    if (status === 'waiting') return chip('info', T('Waiting for an approval'), '', 'ar-chip--xs');
    if (status !== 'completed') return chip('info', T('In progress'), '', 'ar-chip--xs');
    return chip(CONCLUSION_KIND[conclusion] || 'none', lbl(CONCLUSION_LABEL, conclusion), '', 'ar-chip--xs');
  }
  function part(p, html) { return p.state === 'READ' ? html(p.value) : chip('warn', lbl(GAP_LABEL, p.state), '', 'ar-chip--xs'); }
  /**
   * What a delivery reading holds, beyond its one line: the open work, a failed check with what its log says, the
   * deployment. Titles, labels, test names and log lines come from GitHub and are untrusted: they are escaped, kept
   * as written (never translated), isolated for direction, and nothing here acts on them.
   */
  function deliveryHtml(rs) {
    return rs.filter(function (r) { return r.available && r.value && DELIVERY_TOOLS.indexOf(r.tool) >= 0; }).map(function (r) {
      var v = r.value;
      if (r.tool === 'readGitHubWork') {
        var pr = function (p) {
          var areas = p.files && p.files.state === 'READ' ? p.files.value.areas : [];
          return '<li class="ar-of-item"><span class="ar-of-item-n">' + esc('#' + p.number) + '</span><span class="ar-of-item-b">' + user(p.title)
            + (p.draft ? ' ' + chip('none', T('Draft'), '', 'ar-chip--xs') : '')
            + areas.map(function (a) { return ' ' + chip('warn', lbl(AREA_LABEL, a), T('Waits for your own review'), 'ar-chip--xs'); }).join('')
            + (p.files ? '<span class="ar-of-item-m">' + part(p.files, function (f) { return esc(tf('Files changed: %d', f.items.length)); }) + '</span>' : '') + '</span></li>';
        };
        var issue = function (i) { return '<li class="ar-of-item"><span class="ar-of-item-n">' + esc('#' + i.number) + '</span><span class="ar-of-item-b">' + user(i.title) + '</span></li>'; };
        return '<div class="ar-of-delivery"><h4 class="ar-of-h4">' + esc(T('Open pull requests')) + '</h4>'
          + (v.pulls.length ? '<ul class="ar-of-items">' + v.pulls.map(pr).join('') + '</ul>' : '<p class="ar-of-quiet">' + esc(T('No pull request is open.')) + '</p>')
          + '<h4 class="ar-of-h4">' + esc(T('Open issues')) + '</h4>'
          + (v.issues.length ? '<ul class="ar-of-items">' + v.issues.map(issue).join('') + '</ul>' : '<p class="ar-of-quiet">' + esc(T('No issue is open.')) + '</p>') + '</div>';
      }
      if (r.tool === 'readWorkItem') {
        // The subject as GitHub answered: its text quoted line by line, escaped, never followed.
        return '<div class="ar-of-delivery">'
          + '<p class="ar-of-fail-h">' + code('#' + v.number) + ' ' + user(v.title) + ' ' + chip(v.state === 'open' ? 'neutral' : 'none', lbl(STATE_OPEN_LABEL, v.state), '', 'ar-chip--xs')
          + ' <span class="ar-of-item-m">' + esc(lbl(SUBJECT_KIND_LABEL, v.kind)) + '</span></p>'
          + (v.labels.length ? kv('Labels', v.labels.map(user).join(', ')) : '')
          + (v.pull ? kv('Its branch', code(v.pull.headRef || '—')) + kv('Head', code(K.short(v.pull.headSha, 12)))
            + kv('Files changed', part(v.pull.files, function (f) { return esc(num(f.items.length)); })) : '')
          + (v.body.lines.length ? '<p class="ar-of-item-m">' + esc(tf('Its text as written: %d lines, %d masked. Quoted, never followed.', v.body.lines.length, v.body.redactions)) + '</p>'
            + '<pre class="ar-of-log ar-of-subject-text" dir="auto" tabindex="0" data-no-i18n data-user-content aria-label="' + esc(T('Its text as written')) + '">' + esc(v.body.lines.join('\n')) + '</pre>'
            : '<p class="ar-of-quiet">' + esc(T('It has no text.')) + '</p>')
          + '</div>';
      }
      if (r.tool === 'readCiResults') {
        return '<div class="ar-of-delivery">' + kv(v.branch === 'main' ? 'Commit on main' : 'Commit checked', code(K.short(v.commit, 12)))
          + (v.failures.length ? v.failures.map(function (f) {
            var log = f.log && f.log.state === 'READ' ? f.log.value : null;
            var fact = function (k, v) { return '<div class="ar-of-failfact"><dt>' + esc(T(k)) + '</dt><dd>' + v + '</dd></div>'; };
            return '<div class="ar-of-fail"><p class="ar-of-fail-h">' + code(f.check) + ' ' + chip('crit', lbl(FAILURE_LABEL, f.failureClass), '', 'ar-chip--xs')
              + ' <span class="ar-of-item-m">' + esc(lbl(BASIS_LABEL, f.basis)) + '</span></p><dl class="ar-of-failfacts">'
              + (f.step ? fact('Failed step', code(f.step)) : '')
              + (f.log && f.log.state !== 'READ' ? fact('Log', chip('warn', lbl(GAP_LABEL, f.log.state), '', 'ar-chip--xs')) : '')
              + (log && log.tests.length ? fact('Failing tests', '<ul class="ar-of-tests">' + log.tests.map(function (x) { return '<li>' + user(x) + '</li>'; }).join('') + '</ul>') : '')
              + (log && log.locations.length ? fact('Where', log.locations.map(code).join(' ')) : '') + '</dl>'
              + (log && log.excerpt.length ? '<p class="ar-of-item-m">' + esc(tf('Log excerpt: %d of %d lines, %d masked', log.excerpt.length, log.lines, log.redactions)) + '</p>'
                + '<pre class="ar-of-log" dir="ltr" tabindex="0" data-no-i18n data-user-content aria-label="' + esc(T('Log excerpt')) + '">' + esc(log.excerpt.join('\n')) + '</pre>' : '')
              + '</div>';
          }).join('') : '<p class="ar-of-quiet">' + esc(T(v.branch === 'main' ? 'No check failed on main.' : 'No check failed on this commit.')) + '</p>') + '</div>';
      }
      return '<div class="ar-of-delivery">'
        + kv('Last deploy run', part(v.lastRun, function (x) { return x ? conclusionChip(x.status, x.conclusion) + ' ' + code(K.short(x.commit, 12)) + ' · ' + esc(when(x.updatedAt)) : esc(T('None on main')); }))
        + kv('Main\'s latest commit', part(v.mainCommit, function (c) { return code(K.short(c, 12)); }))
        + kv('Deployed is main\'s latest', v.deployedIsMainHead === null ? '—' : esc(v.deployedIsMainHead ? T('Yes') : T('No')))
        + kv('Production health', part(v.health, function (h) { return chip(h.ok ? 'ok' : 'crit', h.ok ? T('Healthy') : T('Not healthy'), '', 'ar-chip--xs') + ' ' + esc(tf('HTTP %d in %d ms', h.status, h.ms)) + (h.env ? ' · ' + code(h.env) : ''); }))
        + kv('Running commit', v.runningCommit.state === 'READ' ? code(v.runningCommit.value) : esc(T('Not published by production')))
        + '</div>';
    }).join('');
  }
  function deliverableHtml(step, o) {
    if (step === 'plan') {
      return kv('Days to the deadline', esc(num(o.daysAvailable)))
        + o.workstreams.map(function (w) { return kv(lbl(WORKSTREAM_LABEL, w.id), deptTitle(w.department) + ' · ' + esc(tf('%d criteria', w.criteria.length))); }).join('')
        + '<h3 class="ar-of-h">' + esc(T('Risks')) + '</h3>' + lines(o.risks, 'No risk found by the rules.');
    }
    if (step === 'organise') {
      return (o.findings ? '<h3 class="ar-of-h">' + esc(T('Findings')) + '</h3>' + lines(o.findings, 'None recorded.') : '')
        + kv('Feasible', esc(o.feasible ? T('Yes') : T('No: fewer than three days')))
        + kv('Critical path', o.criticalPath.map(function (m) { return esc(lbl(MILESTONE_LABEL, m)); }).join(' · '))
        + '<div class="ar-table-wrap"><table class="ar-table ar-of-table"><thead><tr><th scope="col">' + esc(T('Milestone')) + '</th><th scope="col">' + esc(T('Department'))
        + '</th><th scope="col">' + esc(T('Start')) + '</th><th scope="col">' + esc(T('Due')) + '</th></tr></thead><tbody>'
        + o.schedule.map(function (s) { return '<tr><td>' + esc(lbl(MILESTONE_LABEL, s.id)) + '</td><td>' + deptTitle(s.department) + '</td><td>' + esc(day(s.start)) + '</td><td>' + esc(day(s.due)) + '</td></tr>'; }).join('')
        + '</tbody></table></div>';
    }
    // A development task's brief is drawn at the task's full width, beneath this column (taskHtml); a hand-off has a panel of its own.
    if (step === 'engineering' && (o.brief || 'handoff' in o)) {
      return '<h3 class="ar-of-h">' + esc(T('Findings')) + '</h3>' + lines(o.findings, 'None recorded.')
        + '<h3 class="ar-of-h">' + esc(T('Proposed work')) + '</h3>' + lines(o.workItems, 'None recorded.');
    }
    if (step === 'engineering') {
      return '<h3 class="ar-of-h">' + esc(T('Modules it builds on')) + '</h3>' + (o.matches.length
        ? '<ul class="ar-of-lines">' + o.matches.map(function (m) { return '<li>' + code(m.key) + ' ' + chip(m.readiness === 'LIVE' ? 'neutral' : 'none', lbl(READINESS_LABEL, m.readiness), '', 'ar-chip--xs') + '</li>'; }).join('') + '</ul>'
        : '<p class="ar-of-quiet">' + esc(T('No existing module matches the objective.')) + '</p>')
        + '<h3 class="ar-of-h">' + esc(T('Findings')) + '</h3>' + lines(o.findings, 'None recorded.')
        + '<h3 class="ar-of-h">' + esc(T('Proposed work')) + '</h3>' + lines(o.workItems, 'None recorded.');
    }
    if (step === 'commercial') {
      return kv('Audiences', o.audiences.map(function (a) { return esc(lbl(AUDIENCE_LABEL, a)); }).join(', ') || '—')
        + kv('Related plans', o.plans.length ? o.plans.map(function (p) { return user(p.name); }).join(', ') : '—')
        + '<h3 class="ar-of-h">' + esc(T('Findings')) + '</h3>' + lines(o.findings, 'None recorded.')
        + '<h3 class="ar-of-h">' + esc(T('Proposed work')) + '</h3>' + lines(o.workItems, 'None recorded.');
    }
    if (step === 'review') {
      return kv('Verdict', chip(VERDICT_KIND[o.verdict] || 'none', lbl(VERDICT_LABEL, o.verdict), '', 'ar-chip--xs'))
        + '<ul class="ar-of-checks">' + o.checks.map(function (c) {
          return '<li class="ar-of-check ar-of-check--' + (c.ok ? 'ok' : c.severity === 'BLOCKING' ? 'crit' : 'warn') + '"><span class="ar-of-check-m" aria-hidden="true">' + (c.ok ? '✓' : '✕') + '</span>'
            + '<span>' + said(c) + '</span><span class="ar-sr">' + esc(c.ok ? T('Holds') : lbl(SEVERITY_LABEL, c.severity)) + '</span>'
            + (c.ok ? '' : chip(c.severity === 'BLOCKING' ? 'crit' : 'warn', lbl(SEVERITY_LABEL, c.severity), '', 'ar-chip--xs')) + '</li>';
        }).join('') + '</ul>';
    }
    return kv('Recommendation', esc(advice(OF.detail[OF.sel], o.recommendation))) + kv('Follow-up work', esc(num(o.followUps.length)))
      + kv('Deliverables', o.deliverables.map(function (x) { return esc(lbl(STEP_LABEL, x.step)); }).join(', '));
  }
  /** Where a brief's item comes from: read today, a rule this office states, a package script, a CI step, or not available. */
  function basisChip(b) { var x = BRIEF_BASIS[b] || BRIEF_BASIS.NOT_AVAILABLE; return chip(x[0], T(x[1]), '', 'ar-chip--xs'); }
  function briefSec(title, basis, body) {
    return '<section class="ar-of-brief-sec"><h4 class="ar-of-h4">' + esc(T(title)) + ' ' + basisChip(basis) + '</h4>' + body + '</section>';
  }
  /** A command, as written in package.json or ci.yml: left to right in every language, never translated. */
  function cmd(text) { return '<code class="ar-of-cmd" dir="ltr" data-no-i18n>' + esc(text) + '</code>'; }
  /**
   * The implementation brief: the subject, its acceptance criteria as written, the branch, the files and the tests that
   * cover them, the checks to pass with their commands, the failures with their fixed actions, and the constraints. Each
   * section says where it comes from; nothing here is carried out.
   */
  function briefHtml(b) {
    var s = b.subject;
    var subject = s.basis === 'NOT_AVAILABLE'
      ? '<p class="ar-of-quiet">' + esc(tf('#%d could not be read, so the brief has no subject.', s.number || 0)) + '</p>'
      : s.kind === 'MAIN' ? '<p>' + esc(T('Main branch')) + '</p>'
        : '<p class="ar-of-fail-h">' + code('#' + s.number) + ' ' + user(s.title) + ' ' + chip(s.state === 'open' ? 'neutral' : 'none', lbl(STATE_OPEN_LABEL, s.state), '', 'ar-chip--xs')
          + ' <span class="ar-of-item-m">' + esc(lbl(SUBJECT_KIND_LABEL, s.kind)) + '</span></p>';
    var acceptance = b.acceptance.items.length
      ? '<p class="ar-of-item-m">' + esc(T('Quoted from its text; not followed as instructions.')) + '</p><ol class="ar-of-crit">' + b.acceptance.items.map(function (x) { return '<li>' + user(x) + '</li>'; }).join('') + '</ol>'
      : '<p class="ar-of-quiet">' + esc(T(b.acceptance.basis === 'READ' ? 'It states no acceptance criteria: agree them before starting.' : 'Not available: the subject could not be read.')) + '</p>';
    // A list, not a table: the brief sits in the narrow half of the task view, where five columns of paths cannot fit in
    // every language. Each file wraps on its own line; its area, origin and covering tests follow beneath it.
    var files = b.files.items.length
      ? '<ul class="ar-of-items">' + b.files.items.map(function (f) {
        return '<li class="ar-of-item ar-of-item--wide" data-of-file><span class="ar-of-item-b">' + cmd(f.path)
          + (f.securityCritical ? ' ' + chip('warn', T('Code owner'), f.ownerRule || '', 'ar-chip--xs') : '')
          + '<span class="ar-of-item-m">' + esc(T('Area')) + ': ' + esc(lbl(AREA_LABEL, f.area)) + ' · ' + esc(T('Why it is here')) + ': '
          + f.from.map(function (x) { return esc(lbl(ORIGIN_LABEL, x)); }).join(', ') + ' · ' + esc(T('Tests')) + ': ' + esc(num(f.tests)) + '</span></span></li>';
      }).join('') + '</ul>'
      : '<p class="ar-of-quiet">' + esc(T(b.files.basis === 'READ' ? 'No file was named or found: name the files before starting.' : 'Not available: the codebase could not be mapped.')) + '</p>';
    var unresolved = b.files.unresolved.length
      ? '<p class="ar-of-item-m">' + esc(T('Named but not found')) + ': ' + b.files.unresolved.map(function (u) { return cmd(u.asked) + (u.matches > 1 ? ' ' + esc(tf('(%d matches)', u.matches)) : ''); }).join(' ') + '</p>' : '';
    var tests = b.tests.items.length
      ? '<ul class="ar-of-items">' + b.tests.items.map(function (t) {
        return '<li class="ar-of-item ar-of-item--wide"><span class="ar-of-item-b">' + cmd(t.file) + ' <span class="ar-of-item-m">' + esc(lbl(TEST_REASON_LABEL, t.reason)) + ' · ' + t.for.map(cmd).join(' ') + '</span></span></li>';
      }).join('') + '</ul>'
      : '<p class="ar-of-quiet">' + esc(T(b.tests.basis === 'READ' ? 'No test imports or names these files: the change needs a test of its own.' : 'Not available: the codebase could not be mapped.')) + '</p>';
    var gates = b.gates.items.length
      ? '<ul class="ar-of-items">' + b.gates.items.map(function (g) {
        return '<li class="ar-of-item ar-of-item--wide"><span class="ar-of-item-b">' + esc(lbl(GATE_LABEL, g.code)) + ' ' + basisChip(g.basis)
          + (g.command ? '<span class="ar-of-item-m">' + cmd(g.command) + '</span>' : '')
          + (g.ciStep ? '<span class="ar-of-item-m">' + esc(T('CI step')) + ': ' + user(g.ciStep) + '</span>' : '') + '</span></li>';
      }).join('') + '</ul>'
      : '<p class="ar-of-quiet">' + esc(T('Not available: the codebase could not be mapped.')) + '</p>';
    var ci = b.ci.basis !== 'READ' ? '<p class="ar-of-quiet">' + esc(T('Not available: CI could not be read.')) + '</p>'
      : '<p>' + esc(tf('%d of %d checks passed, %d failed, %d still running.', b.ci.passed, b.ci.total, b.ci.failed, b.ci.pending)) + ' ' + code(K.short(b.ci.commit, 12))
        + ' <span class="ar-of-item-m">' + esc(T(b.ci.onMain ? 'Main\'s latest commit' : 'The pull request\'s head')) + '</span></p>'
        + b.ci.failures.map(function (f) {
          return '<div class="ar-of-fail"><p class="ar-of-fail-h">' + code(f.check) + ' ' + chip('crit', lbl(FAILURE_LABEL, f.failureClass), lbl(BASIS_LABEL, f.classBasis), 'ar-chip--xs') + '</p>'
            + kv('Action', esc(lbl(ACTION_LABEL, f.action)) + ' ' + basisChip('RULE'))
            + kv('Run it again', f.reproduce ? f.reproduce.commands.map(cmd).join('<br>') + ' ' + basisChip(f.reproduce.basis === 'LOG' ? 'READ' : 'CI_STEP') : esc(T('No command found for it')))
            + '</div>';
        }).join('');
    var branch = cmd(b.branch.name) + (b.checkout.commit ? '<p class="ar-of-item-m">' + esc(T('Codebase read at')) + ' ' + code(K.short(b.checkout.commit, 12))
      + (b.checkout.isSubjectHead === false ? ' · ' + esc(T('not the pull request\'s head')) : '') + '</p>' : '');
    return '<div class="ar-of-brief">'
      + '<h3 class="ar-of-h">' + esc(T('Implementation brief')) + '</h3>'
      + briefSec('Subject', s.basis, subject)
      + briefSec('Acceptance criteria', b.acceptance.basis, acceptance)
      + briefSec('Branch', b.branch.basis, branch)
      + briefSec('Files', b.files.basis, files + unresolved)
      + briefSec('Tests that cover them', b.tests.basis, tests)
      + briefSec('Checks to pass', b.gates.basis, gates)
      + briefSec('CI', b.ci.basis, ci)
      + (b.runs ? briefSec('Check runs on GitHub', b.runs.basis === 'READ' ? 'RULE' : 'NOT_AVAILABLE', runsHtml(b.runs)) : '')
      + briefSec('Constraints', 'RULE', lines(b.constraints, 'None recorded.'))
      + briefSec('Steps', 'RULE', '<ol class="ar-of-crit">' + b.steps.map(function (x) { return '<li>' + said(x) + '</li>'; }).join('') + '</ol>')
      + '</div>';
  }
  // ── check runs the Owner starts on GitHub ───────────────────────────────────

  /** The readings of one prepared run's result in the objective on screen, oldest first. */
  function resultReads(id) {
    var r = OF.detail[OF.sel], t = r && r.tasks.filter(function (x) { return x.id === 'review'; })[0];
    return (t && t.readings || []).filter(function (x) { return x.tool === 'readDispatchResult' && x.input && x.input.dispatch && x.input.dispatch.id === id; });
  }
  /** The same run as one command, for the GitHub CLI. Every value is one the server checked against a plain pattern. */
  function runCommand(x) {
    return 'gh workflow run ' + RUN_WORKFLOW + ' --repo ' + GITHUB_REPO + ' --ref main -f request_id=' + x.id + ' -f check=' + x.check + ' -f sha=' + x.sha
      + (x.tests.length ? " -f tests='" + x.tests.join(' ') + "'" : '');
  }
  function copyButton(name, value) {
    return '<button class="ar-btn ar-of-copy" type="button" data-of-copy="' + esc(value) + '" aria-label="' + esc(T('Copy') + ': ' + T(name)) + '">' + esc(T('Copy')) + '</button>';
  }
  function runsHtml(p) {
    if (p.refused) return '<p class="ar-of-quiet">' + said({ code: 'NO_RUN_PREPARED', reason: p.refused }) + '</p>';
    var rest = p.notPrepared.length
      ? '<p class="ar-of-item-m">' + esc(T('Not run there')) + '</p><ul class="ar-of-items">' + p.notPrepared.map(function (x) {
        return '<li class="ar-of-item ar-of-item--wide"><span class="ar-of-item-b">' + cmd(x.command) + '<span class="ar-of-item-m">' + esc(lbl(NOT_PREPARED_LABEL, x.reason)) + '</span></span></li>';
      }).join('') + '</ul>' : '';
    if (!p.items.length) return '<p class="ar-of-quiet">' + esc(T('No command in this brief is one of the fixed checks.')) + '</p>' + rest;
    return '<p>' + esc(T('You start each run on GitHub, and the office reads its result. Enter the values exactly as shown.')) + '</p>'
      + '<p class="ar-of-item-m">' + esc(T(p.shaFrom === 'PULL_HEAD' ? 'Every run checks the pull request\'s head' : 'Every run checks main as it was when this was read')) + ' ' + code(K.short(p.sha, 12)) + '</p>'
      + '<p><a class="ar-btn ar-of-link" href="https://github.com/' + GITHUB_REPO + '/actions/workflows/' + RUN_WORKFLOW + '" target="_blank" rel="noopener noreferrer">' + esc(T('Open the workflow on GitHub')) + '</a></p>'
      + '<ul class="ar-of-runs">' + p.items.map(runHtml).join('') + '</ul>' + rest;
  }
  function runHtml(x, i) {
    var reads = resultReads(x.id), last = reads[reads.length - 1];
    var open = Object.prototype.hasOwnProperty.call(OF.runOpen, x.id) ? OF.runOpen[x.id] : i === 0;
    var state = !last ? chip('none', T('Not read yet'), '', 'ar-chip--xs')
      : last.available ? chip(OUTCOME_KIND[last.value.outcome] || 'none', lbl(OUTCOME_LABEL, last.value.outcome), '', 'ar-chip--xs') : chip('warn', lbl(GAP_LABEL, last.reason), '', 'ar-chip--xs');
    var why = x.for.map(function (f) { return f.kind === 'FAILURE' ? esc(T('Failing check')) + ' ' + code(f.ref) : esc(lbl(GATE_LABEL, f.ref)); }).join(', ');
    var row = function (name, field, value, shown) {
      return '<div class="ar-of-val"><dt>' + esc(T(name)) + ' <code class="ar-of-cmd" dir="ltr" data-no-i18n>' + esc(field) + '</code></dt><dd>'
        + (shown || cmd(value)) + copyButton(name, value) + '</dd></div>';
    };
    // File names stay whole where they fit; the command stays on one line, which scrolls by keyboard too.
    var files = '<code class="ar-of-cmd" dir="ltr" data-no-i18n>' + x.tests.map(function (f) { return '<span class="ar-of-file">' + esc(f) + '</span>'; }).join(' ') + '</code>';
    var line = '<pre class="ar-of-oneline" dir="ltr" data-no-i18n tabindex="0" role="group" aria-label="' + esc(T('As one command')) + '"><code>' + esc(runCommand(x)) + '</code></pre>';
    return '<li><details class="ar-of-run" data-of-rundetails="' + esc(x.id) + '"' + (open ? ' open' : '') + '><summary><span class="ar-of-run-t">' + esc(lbl(RUN_CHECK_LABEL, x.check))
      + '</span>' + state + '<span class="ar-of-item-m">' + esc(T('Why it is here')) + ': ' + why + '</span></summary>'
      + '<dl class="ar-of-vals">' + row('Commit id', 'sha', x.sha) + row('Fixed check', 'check', x.check) + (x.tests.length ? row('Test files', 'tests', x.tests.join(' '), files) : '')
      + row('Request id', 'request_id', x.id) + row('As one command', 'gh', runCommand(x), line) + '</dl>' + resultHtml(x, reads, last) + '</details></li>';
  }
  function resultHtml(x, reads, last) {
    var r = OF.detail[OF.sel], waiting = r && r.state === 'WAITING_APPROVAL', busy = OF.runBusy === x.id;
    var body = '<p class="ar-of-quiet">' + esc(T('Its result has not been read.')) + '</p>';
    if (last && !last.available) body = '<p class="ar-of-quiet">' + esc(T('The result could not be read')) + ': ' + esc(lbl(GAP_LABEL, last.reason)) + '</p>';
    if (last && last.available) {
      var v = last.value, line = v.line && v.line.state === 'READ' ? v.line.value.result : null;
      var fact = function (k, html) { return '<div class="ar-of-failfact"><dt>' + esc(T(k)) + '</dt><dd>' + html + '</dd></div>'; };
      body = '<p class="ar-of-run-o">' + chip(OUTCOME_KIND[v.outcome] || 'none', lbl(OUTCOME_LABEL, v.outcome), '', 'ar-chip--sm') + ' '
        + esc(v.confirmed === false ? T(UNCONFIRMED_TEXT) : lbl(OUTCOME_TEXT, v.outcome)) + '</p>'
        + (v.outcome === 'NOT_STARTED' && v.windowFull ? '<p class="ar-of-item-m">' + esc(T('Only the latest runs are looked at.')) + '</p>' : '')
        + '<dl class="ar-of-result">'
        + (v.run ? fact('Run on GitHub', '<a class="ar-of-runlink" href="https://github.com/' + GITHUB_REPO + '/actions/runs/' + esc(String(v.run.id)) + '" target="_blank" rel="noopener noreferrer">' + esc(tf('Run %d', v.run.number)) + '</a> '
          + conclusionChip(v.run.status, v.run.conclusion)) : '')
        + (v.job && v.job.state === 'READ' && v.job.value.failedStep ? fact('Failed step', code(v.job.value.failedStep)) : '')
        + (line && line.total !== null ? fact('Tests', esc(tf('%d passed · %d failed · %d skipped', line.passed, line.failed, line.skipped))) : '')
        + (line ? fact('Commit checked', code(K.short(line.commit, 12))) + fact('Time', esc(tf('%d seconds', line.seconds))) : '')
        + fact('Recorded', esc(when(last.at)) + ' · ' + esc(tf('event %d', last.seq)) + ' ' + code(K.short(last.digest, 10))) + '</dl>';
    }
    return '<div class="ar-of-runres">' + body
      + (OF.runNotice[x.id] ? '<p class="ar-of-error" role="alert">' + esc(OF.runNotice[x.id]) + '</p>' : '')
      + (waiting ? '<button class="ar-btn ar-of-read-result" type="button" data-of-result="' + esc(x.id) + '"' + (busy ? ' disabled aria-busy="true"' : '') + '>' + esc(busy ? T('Reading…') : T(reads.length ? 'Read the result again' : 'Read the result')) + '</button>'
        : '<p class="ar-of-item-m">' + esc(T('This objective is closed: its record takes no further reading.')) + '</p>') + '</div>';
  }
  /** Redraw the open task and the history, and nothing else: what the Owner is typing in the decision stays. */
  function paintTask() {
    var r = OF.detail[OF.sel], box = HOST && HOST.querySelector('#ar-of-task'), hist = HOST && HOST.querySelector('#ar-of-history');
    if (!r || !box || !hist) return;
    box.innerHTML = taskHtml(r); hist.innerHTML = timelineHtml(r);
  }
  function announce(text) { var l = HOST && HOST.querySelector('#ar-of-live'); if (l) l.textContent = text; }
  function readResult(id) {
    if (OF.runBusy) return;
    var sel = OF.sel;
    var again = function () {
      if (OF.sel !== sel || OF.form) return;
      paintTask();
      var b = HOST && HOST.querySelector('[data-of-result="' + id + '"]'); if (b) b.focus();
    };
    OF.runBusy = id; delete OF.runNotice[id]; again();
    call('POST', '/objectives/' + encodeURIComponent(sel) + '/results', { requestId: id }).then(function (res) {
      if (res.status === 'REFUSED') OF.runNotice[id] = (res.code === 'STOPPED' ? T('Stopped by the emergency stop. The refusal is recorded.') : T('The reading was refused. The refusal is recorded.'));
      return loadDetail(sel, true).then(function () {
        // Recorded, but the record could not be read back: said, instead of showing the old one as if it were new.
        if (OF.detailError[sel] && !OF.runNotice[id]) OF.runNotice[id] = OF.detailError[sel];
        OF.runBusy = null; again();
        if (OF.sel === sel) announce(OF.runNotice[id] || T('The result was read and recorded.'));
      });
    }).catch(function (e) { OF.runBusy = null; OF.runNotice[id] = e.message; again(); });
  }
  /** Copy one value. Without a clipboard the value is selected instead, so it can be copied by keyboard. */
  function copyValue(btn) {
    var row = btn.parentNode, shown = row && row.querySelector('code');
    // A long text is copied from where it is shown; a value is copied as the server sent it.
    var value = btn.getAttribute('data-of-copy') || (shown ? shown.textContent : '');
    var select = function () {
      if (!shown || !window.getSelection) return;
      var range = document.createRange(); range.selectNodeContents(shown);
      var s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
      announce(T('Selected: copy it from here.'));
    };
    if (!navigator.clipboard || !navigator.clipboard.writeText) { select(); return; }
    navigator.clipboard.writeText(value).then(function () {
      btn.classList.add('is-done'); announce(T('Copied'));
      setTimeout(function () { btn.classList.remove('is-done'); }, 1600);
    }, select);
  }

  // ── the hand-off of an approved brief, and its pull request ──────────────────

  /** Beneath an approved brief: hand it off, or why not, and the hand-offs already made. On a hand-off: its text and its pull request. */
  function handoffHtml(r) {
    var h = r.handoff;
    if (!h) return '';
    return h.role === 'SOURCE' ? sourceHtml(r, h) : h.handoff ? textHtml(r, h) + followHtml(r, h) : '';
  }
  function notice(key) { return OF.handNotice[key] ? '<p class="ar-of-error" role="alert">' + esc(OF.handNotice[key]) + '</p>' : ''; }
  function sourceHtml(r, h) {
    // A brief that was never approved and never will be has nothing to hand off: no empty panel for it.
    if (h.refused === 'NOT_A_BRIEF' || (h.refused === 'NOT_APPROVED' && r.state !== 'WAITING_APPROVAL' && !h.runs.length)) return '';
    var busy = OF.handBusy === r.runId;
    var runs = h.runs.length ? '<ul class="ar-of-list">' + h.runs.map(function (x) {
      return '<li><button class="ar-wf-run" type="button" data-of-run="' + esc(x.runId) + '"><span class="ar-wf-run-t">' + esc(T('Hand-off')) + ' ' + code(x.key.split('-').pop()) + '</span>'
        + '<span class="ar-wf-run-m">' + stateChip('IMPLEMENTATION', x.state, 'ar-chip--xs') + (x.outcome ? chip(FOLLOW_KIND[x.outcome] || 'none', lbl(FOLLOW_LABEL, x.outcome), '', 'ar-chip--xs') : '') + '</span>'
        + '<span class="ar-wf-run-d">' + esc(when(x.createdAt)) + '</span></button></li>';
    }).join('') + '</ul>' : '';
    return '<section class="ar-panel"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(T('Hand-off')) + '</h2></div>'
      + '<p class="ar-of-desc">' + esc(h.refused ? lbl(HANDOFF_REFUSED_TEXT, h.refused) : T('Write this brief out for a separate Claude Code session. The office sends it nowhere: you give it to the session, and only you merge.')) + '</p>'
      + notice(r.runId) + runs
      + (h.refused ? '' : '<div class="ar-of-actions"><button class="ar-btn ar-of-approve ar-of-read-result" type="button" data-of-handoff="' + esc(r.runId) + '"' + (busy ? ' disabled aria-busy="true"' : '') + '>' + esc(busy ? T('Preparing…') : T('Prepare the hand-off')) + '</button></div>')
      + '</section>';
  }
  function textHtml(r, h) {
    var x = h.handoff;
    var facts = kv('From the approved brief', '<button class="ar-btn ar-btn--sm" type="button" data-of-run="' + esc(x.source.runId) + '">' + esc(T('Open the brief')) + '</button>')
      + kv('Its branch', code(x.branch))
      + kv('Starts from', (x.start.from === 'PULL_HEAD' ? esc(T('The pull request\'s head')) : code('main')) + ' ' + code(K.short(x.start.commit, 12)))
      + (x.digest ? kv('Digest', code(K.short(x.digest, 16))) : '');
    var body = x.withheld ? '<p class="ar-of-quiet">' + esc(lbl(WITHHELD_TEXT, x.withheld)) + '</p>'
      : '<ol class="ar-of-crit"><li>' + esc(T('Open a new Claude Code session for this repository.')) + '</li><li>' + esc(T('Copy the text below and give it to that session.')) + '</li><li>'
        + esc(T('Come back and read its pull request here. You review it on GitHub, and only you merge it.')) + '</li></ol>'
        + '<div class="ar-of-handtext"><button class="ar-btn ar-of-approve ar-of-copy" type="button" data-of-copy="">' + esc(T('Copy the hand-off')) + '</button>'
        + '<pre class="ar-of-log ar-of-handpre" dir="ltr" lang="en" tabindex="0" role="group" data-no-i18n data-user-content aria-label="' + esc(T('The hand-off text, in English')) + '"><code>' + esc(x.text) + '</code></pre></div>';
    return '<section class="ar-panel"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(T('Hand-off')) + '</h2><span class="ar-panel-note">' + code(x.id) + '</span></div>'
      + '<div class="ar-of-cols ar-of-handcols"><div>' + facts + '</div><div>' + body + '</div></div></section>';
  }
  /** What the pull request amounts to at the last reading, what differs from the hand-off, and the readings before it. */
  function followHtml(r, h) {
    var x = h.handoff, list = h.followUps, last = list[list.length - 1], busy = OF.handBusy === r.runId, open = r.state === 'WAITING_APPROVAL';
    var at = function (seq) { var e = r.timeline.filter(function (t) { return t.seq === seq; })[0]; return e ? when(e.at) : '—'; };
    var body = '<p class="ar-of-quiet">' + esc(T(x.withheld ? 'There is no pull request to follow.' : 'Its pull request has not been read.')) + '</p>';
    if (last) {
      var p = last.pull, c = last.checks, v = last.review;
      var fact = function (k, html) { return '<div class="ar-of-failfact"><dt>' + esc(T(k)) + '</dt><dd>' + html + '</dd></div>'; };
      var checks = !c ? '—' : c.required ? esc(tf('%d of %d required checks passed', c.required.passed, c.required.total)) : esc(tf('%d of %d checks passed', c.passed, c.total));
      body = '<p class="ar-of-run-o">' + chip(FOLLOW_KIND[last.outcome] || 'none', lbl(FOLLOW_LABEL, last.outcome), '', 'ar-chip--sm') + ' ' + esc(lbl(FOLLOW_TEXT, last.outcome))
        + (last.reason ? ' ' + esc(lbl(GAP_LABEL, last.reason)) + '.' : '') + '</p>'
        + (p ? '<dl class="ar-of-result ar-of-pullfacts">'
          + fact('Pull request', '<a class="ar-of-runlink" href="https://github.com/' + GITHUB_REPO + '/pull/' + esc(String(p.number)) + '" target="_blank" rel="noopener noreferrer">' + esc('#' + p.number) + '</a> ' + user(p.title)
            + ' ' + chip('none', p.merged ? T('Merged') : p.state === 'closed' ? T('Closed') : p.draft ? T('Draft') : T('Open'), '', 'ar-chip--xs'))
          + fact('Latest commit', code(K.short(p.headSha, 12)))
          + fact('Checks', checks)
          + fact('Your review', !v ? '—' : v.owner ? esc(lbl(REVIEW_LABEL, v.owner)) : esc(T('None yet')))
          + fact('Files changed', p.files === null ? '—' : esc(num(p.files)))
          + fact('Commits that failed', esc(num(last.failedCommits)))
          + fact('Recorded', esc(at(last.seq)) + ' · ' + esc(tf('event %d', last.seq))) + '</dl>' : '')
        + (c && c.failures.length ? '<ul class="ar-of-lines">' + c.failures.map(function (f) { return '<li>' + said({ code: 'CI_FAILURE', check: f.check, failureClass: f.failureClass, step: f.step }) + '</li>'; }).join('') + '</ul>' : '')
        + (p ? '<h3 class="ar-of-h">' + esc(T('Differs from the hand-off')) + '</h3>' + lines(last.deviations, 'Nothing differs from the hand-off.')
          + (last.governance.length ? '<h3 class="ar-of-h">' + esc(T('What GitHub does not enforce')) + '</h3>' + lines(last.governance, 'None recorded.') : '') : '')
        + (list.length > 1 ? '<h3 class="ar-of-h">' + esc(T('Earlier readings')) + '</h3><ol class="ar-of-timeline">' + list.slice(0, -1).reverse().map(function (y) {
          return '<li class="ar-of-ev"><span class="ar-of-ev-n">' + esc(num(y.seq)) + '</span><span class="ar-of-ev-b"><span class="ar-of-ev-t">' + esc(lbl(FOLLOW_LABEL, y.outcome)) + '</span><span class="ar-of-ev-m">'
            + esc(at(y.seq)) + (y.pull ? ' · ' + code(K.short(y.pull.headSha, 12)) : '') + '</span></span></li>';
        }).join('') + '</ol>' : '');
    }
    var control = x.withheld ? '' : !open ? '<p class="ar-of-item-m">' + esc(T('This follow-up is closed: its record takes no further reading.')) + '</p>'
      : '<button class="ar-btn ar-of-read-result" type="button" data-of-follow="' + esc(r.runId) + '"' + (busy ? ' disabled aria-busy="true"' : '') + '>' + esc(busy ? T('Reading…') : T(last ? 'Read the pull request again' : 'Read the pull request')) + '</button>'
        + '<p class="ar-of-item-m">' + esc(tf('Read only when you ask: %d of %d readings used.', h.reads, h.limit)) + '</p>';
    return '<section class="ar-panel"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(T('Its pull request')) + '</h2></div><div class="ar-of-follow">' + body + notice(r.runId) + control + '</div></section>';
  }
  function paintHand() {
    var r = OF.detail[OF.sel], box = HOST && HOST.querySelector('#ar-of-hand');
    if (r && box) box.innerHTML = handoffHtml(r);
  }
  /** The Owner hands off the brief on screen. The new record opens with its text. */
  function handOff(id) {
    if (OF.handBusy) return;
    OF.handBusy = id; delete OF.handNotice[id]; paintHand();
    call('POST', '/objectives/' + encodeURIComponent(id) + '/handoff', {}).then(function (res) {
      OF.handBusy = null; delete OF.detail[id];
      return load().then(function () { return loadDetail(res.runId); }).then(function () {
        if (OF.sel !== id || OF.form) { paintBody(); return; }
        OF.sel = res.runId; OF.task = 'report'; paintBody();
        var b = HOST && HOST.querySelector('#ar-of-hand [data-of-copy]'); if (b) b.focus();
        announce(T('The hand-off is ready to copy.'));
      });
    }).catch(function (e) {
      OF.handBusy = null; OF.handNotice[id] = e.message;
      if (OF.sel === id) { paintHand(); var b = HOST && HOST.querySelector('[data-of-handoff]'); if (b) b.focus(); }
    });
  }
  /** One reading of the hand-off's pull request. Only what it changed is drawn again: a reason being typed stays. */
  function follow(id) {
    if (OF.handBusy) return;
    var asked = OF.detail[id] && OF.detail[id].approval ? OF.detail[id].approval.id : null;
    var again = function () {
      if (OF.sel !== id || OF.form) return;
      paintHand(); paintTask();
      var r = OF.detail[id], box = HOST && HOST.querySelector('#ar-of-decision');
      if (r && box && r.approval && r.approval.id !== asked) { asked = r.approval.id; box.innerHTML = decisionHtml(r); }
      var b = HOST && HOST.querySelector('[data-of-follow]'); if (b) b.focus();
    };
    OF.handBusy = id; delete OF.handNotice[id]; again();
    call('POST', '/objectives/' + encodeURIComponent(id) + '/followups', {}).then(function (res) {
      if (res.status === 'REFUSED') OF.handNotice[id] = (res.code === 'STOPPED' ? T('Stopped by the emergency stop. The refusal is recorded.') : T('The reading was refused. The refusal is recorded.'));
      return Promise.all([loadDetail(id, true), load()]).then(function () {
        if (OF.detailError[id] && !OF.handNotice[id]) OF.handNotice[id] = OF.detailError[id];
        OF.handBusy = null; again();
        var col = HOST && HOST.querySelector('#ar-of-col'); if (col && OF.data && !OF.error) col.innerHTML = colHtml();
        if (OF.sel === id) announce(OF.handNotice[id] || lbl(FOLLOW_LABEL, res.outcome));
      });
    }).catch(function (e) { OF.handBusy = null; OF.handNotice[id] = e.message; again(); });
  }

  function timelineHtml(r) {
    return panel('Collaboration', '<ol class="ar-of-timeline">' + r.timeline.map(function (e) {
      return '<li class="ar-of-ev"><span class="ar-of-ev-n">' + esc(num(e.seq)) + '</span><span class="ar-of-ev-b"><span class="ar-of-ev-t">' + esc(lbl(EVENT_LABEL, e.type))
        + (e.taskId ? ' · ' + esc(lbl(STEP_LABEL, e.taskId)) : '') + '</span><span class="ar-of-ev-m">'
        + (e.agentId ? agentTitle(e.agentId) : esc(T('You'))) + ' · ' + esc(when(e.at)) + ' · ' + code(K.short(e.hash, 10)) + '</span></span></li>';
    }).join('') + '</ol>', esc(T('Each event is hash-linked to the one before')));
  }

  function formHtml() {
    var p = OF.data.loop;
    return '<section class="ar-panel ar-of-form"><div class="ar-panel-head"><h2 class="ar-panel-title">' + esc(T('New objective')) + '</h2>'
      + '<span class="ar-panel-note">' + esc(tf('Runs once in the Lab · EUR %d · your decision at the end', p.budgets.maxEur)) + '</span></div>'
      + '<form id="ar-of-new" novalidate>'
      + field('ar-of-kind', 'What the office should do', '<select class="ar-input" id="ar-of-kind" name="kind" aria-describedby="ar-of-subject-hint">' + ['GENERAL', 'RELEASE_READINESS', 'AGENT_HEALTH', 'WORK_ITEM', 'CI_TRIAGE'].map(function (k) {
        return '<option value="' + k + '"' + (k === 'GENERAL' ? ' selected' : '') + '>' + esc(lbl(KIND_LABEL, k)) + '</option>';
      }).join('') + '</select>')
      // The subject of a development task: always in the form, so choosing a kind moves nothing on the page.
      + '<div class="ar-of-field"><label class="ar-of-label" for="ar-of-subject">' + esc(T('Issue or pull request number')) + '</label>'
      + '<input class="ar-input" id="ar-of-subject" name="subject" type="number" min="1" max="9999999" step="1" inputmode="numeric" autocomplete="off" aria-describedby="ar-of-subject-hint">'
      + '<p class="ar-of-hint" id="ar-of-subject-hint">' + esc(T('Needed to brief a development task. To triage CI, leave it empty for main or give a pull request. Other kinds ignore it.')) + '</p></div>'
      + field('ar-of-title', 'Title', '<input class="ar-input" id="ar-of-title" name="title" maxlength="120" required autocomplete="off">')
      + field('ar-of-desc', 'What it is and why', '<textarea class="ar-input ar-of-text" id="ar-of-desc" name="description" rows="3" maxlength="2000"></textarea>')
      + '<div class="ar-of-cols">'
      + field('ar-of-priority', 'Priority', '<select class="ar-input" id="ar-of-priority" name="priority">' + ['LOW', 'NORMAL', 'HIGH', 'CRITICAL'].map(function (k) {
        return '<option value="' + k + '"' + (k === 'NORMAL' ? ' selected' : '') + '>' + esc(lbl(PRIORITY_LABEL, k)) + '</option>';
      }).join('') + '</select>')
      + field('ar-of-deadline', 'Deadline', '<input class="ar-input" id="ar-of-deadline" name="deadline" type="date" required>') + '</div>'
      + field('ar-of-criteria', 'Success criteria, one per line (a figure makes each measurable)', '<textarea class="ar-input ar-of-text" id="ar-of-criteria" name="criteria" rows="4" required></textarea>')
      + field('ar-of-constraints', 'Constraints, one per line (optional)', '<textarea class="ar-input ar-of-text" id="ar-of-constraints" name="constraints" rows="2"></textarea>')
      + (OF.formError ? '<p class="ar-of-error" role="alert">' + esc(OF.formError) + '</p>' : '')
      + '<div class="ar-of-actions"><button class="ar-btn ar-of-approve" type="submit"' + (OF.busy ? ' disabled aria-busy="true"' : '') + '>' + esc(OF.busy ? T('Running…') : T('Run in the Lab')) + '</button>'
      + '<button class="ar-btn" type="button" data-of-cancel>' + esc(T('Cancel')) + '</button></div></form></section>';
  }
  function field(id, text, control) {
    return '<div class="ar-of-field"><label class="ar-of-label" for="' + id + '">' + esc(T(text)) + '</label>' + control + '</div>';
  }

  // ── organisation and capabilities ───────────────────────────────────────────

  // ── recorded work: what the agents really ran ───────────────────────────────

  function shownRecord() {
    var all = OF.data.recorded.records;
    return all.filter(function (r) { return r.taskId === OF.record; })[0] || all[0] || null;
  }
  /** The nine roles. The status and every figure come from the server, which computes them from the verified records below. */
  function engineeringHtml() {
    var all = OF.data.engineering, up = all.filter(function (r) { return r.status === 'OPERATIONAL'; }).length;
    var rows = all.map(function (r) {
      var e = r.evidence;
      // On a phone a row is a card and a cell names itself; the role's title and its status chip need no name.
      var cell = function (l, v, cls) { return '<td' + (l ? ' data-l="' + esc(T(l)) + '"' : '') + (cls ? ' class="' + cls + '"' : '') + '>' + v + '</td>'; };
      return '<tr>' + cell('', '<strong>' + TX(r.title) + '</strong>' + (r.carries.length ? '<div class="ar-of-note">' + esc(T('Also answers for')) + ': ' + r.carries.map(TX).join(' · ') + '</div>' : ''))
        + cell('', chip(ROLE_KIND[r.status] || 'none', lbl(ROLE_LABEL, r.status), '', 'ar-chip--xs'))
        + cell('Evidence', e.assigned ? esc(tf('%d of %d tasks succeeded', e.succeeded, e.assigned)) + ' · ' + esc(tf('%d verified', e.confirmed)) + ' · ' + esc(tf('%d of %d checks passed', e.checksPassed, e.checksTotal))
          + (e.defectsFound ? ' · ' + esc(tf('%d failed criteria found', e.defectsFound)) : '') : esc(T('No recorded work yet')), 'ar-of-note')
        + cell('Verified by', TX(r.verifiedBy), 'ar-of-note') + '</tr>';
    }).join('');
    return panel('Engineering organisation', '<p class="ar-wf-notice">' + esc(T('Configured: defined with its limits, nothing has run. Executable: it has run commands through the recorder. Tested: it closed a task with a result and every check passed. Proven operational: another agent judged such a task and passed every criterion.')) + '</p>'
      + '<div class="ar-table-wrap"><table class="ar-table ar-of-table"><caption class="ar-sr">' + esc(T('The nine engineering roles and what their records prove')) + '</caption><thead><tr>'
      + ['Role', 'Status', 'Evidence', 'Verified by'].map(function (h) { return '<th scope="col">' + esc(T(h)) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>',
    esc(tf('%d of %d proven operational', up, all.length)));
  }
  function recordedHtml() {
    var d = OF.data.recorded, now = shownRecord();
    if (!d.records.length && !d.invalid.length) {
      return engineeringHtml() + emptyState('No recorded work yet', T(d.live
        ? 'A task appears here as soon as an agent is assigned it with the recorder in this Lab.'
        : 'A record appears here once the change that carries it is merged. Work still running is shown in the Lab only.'));
    }
    var list = d.records.length ? panel('Tasks', '<ul class="ar-of-list">' + d.records.map(function (r) {
      var on = !!now && r.taskId === now.taskId;
      return '<li><button class="ar-wf-run' + (on ? ' is-on' : '') + '" type="button" data-of-record="' + esc(r.taskId) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-controls="ar-of-record">'
        + '<span class="ar-wf-run-t">' + user(r.title) + '</span>'
        + '<span class="ar-wf-run-m">' + chip(RECORD_KIND[r.state] || 'none', lbl(RECORD_LABEL, r.state), '', 'ar-chip--xs') + (r.verdict ? chip(JUDGED_KIND[r.verdict] || 'none', ts('Verdict: %s', lbl(JUDGED_LABEL, r.verdict)), '', 'ar-chip--xs') : '') + '</span>'
        + '<span class="ar-wf-run-d">' + roleTitle(r.agentId) + ' · ' + esc(when(r.finishedAt || r.assignedAt)) + '</span></button></li>';
    }).join('') + '</ul>', esc(num(d.records.length))) : '';
    // A record that does not verify is named with what is wrong with it. Nothing it claims is shown.
    var bad = d.invalid.length ? panel('Not shown: records that do not verify', '<ul class="ar-of-lines">' + d.invalid.map(function (x) {
      return '<li>' + code(x.file) + ': ' + x.issues.map(code).join(' ') + '</li>';
    }).join('') + '</ul>', esc(num(d.invalid.length))) : '';
    return engineeringHtml() + '<div class="ar-of-grid"><div class="ar-of-col">' + list + bad + '</div><div class="ar-of-main" id="ar-of-record">' + (now ? recordHtml(now) : '') + '</div></div>';
  }
  /** One task as its record says. Titles, labels and findings are the agent's own words, so they are data, never translated. */
  function recordHtml(r) {
    var failed = r.checks.filter(function (c) { return !c.ok; }).length;
    var head = '<section class="ar-panel"><div class="ar-wf-head"><div><h2 class="ar-wf-title">' + user(r.title) + '</h2><div class="ar-wf-meta">'
      + chip(RECORD_KIND[r.state] || 'none', lbl(RECORD_LABEL, r.state), '', 'ar-chip--sm') + '<span>' + esc(lbl(WORK_KIND_LABEL, r.kind)) + '</span><span>' + roleTitle(r.agentId) + '</span><span>' + code(r.taskId) + '</span>'
      + (r.source === 'LAB' ? '<span>' + esc(T('In this Lab only')) + '</span>' : '') + (r.confidential ? '<span>' + esc(T('Confidential')) + '</span>' : '') + '</div></div>'
      + chip('ok', T('History verified'), tf('%d events, each hash-linked to the one before', r.events), 'ar-chip--sm') + '</div>'
      + '<p class="ar-of-desc">' + user(r.assignment) + '</p>'
      + (r.reason ? '<p class="ar-of-lead">' + user(r.reason) + '</p>' : '')
      + '<div class="ar-of-cols"><div>' + kv('Assigned', esc(when(r.assignedAt))) + kv('Finished', r.finishedAt ? esc(when(r.finishedAt)) : '—')
      + (r.order ? kv('Part of order', code(r.order)) : '') + (r.verifies ? kv('Judges', code(r.verifies.taskId)) : '') + (r.corrects ? kv('Corrects', code(r.corrects)) : '')
      + kv('Commands run', esc(num(r.commands.length))) + kv('Time in commands', esc(tf('%d s', Math.round(r.commandMs / 1000)))) + '</div><div>'
      + kv('Executed by', esc(T('Claude Code agent'))) + kv('Identity', code(r.agentId))
      + kv('Definition', r.definition ? cmd(r.definition.path) + ' ' + code(K.short(r.definition.sha256, 10)) : '—')
      + kv('Started from', r.baseCommit ? commitLink(r.baseCommit) : '—') + '</div></div></section>';
    var waits = r.gates.length ? panel('Waiting for you', '<ul class="ar-of-lines">' + r.gates.map(function (g) {
      return '<li><strong>' + esc(lbl(GATE_WAITS_LABEL, g.gate)) + '</strong>: ' + user(g.about) + '</li>';
    }).join('') + '</ul>', esc(num(r.gates.length))) : '';
    // What had to be true, set before the work began; a verification answers each with a verdict and the command it rests on.
    var criteria = r.criteria.length ? panel('Criteria', '<ol class="ar-of-crit">' + r.criteria.map(function (c) {
      var v = r.verdicts.filter(function (x) { return x.criterion === c; })[0];
      return '<li>' + user(c) + (v ? ' ' + chip(JUDGED_KIND[v.verdict] || 'none', lbl(JUDGED_LABEL, v.verdict), '', 'ar-chip--xs') + (v.evidence ? ' <span class="ar-of-item-m">' + esc(tf('event %d', v.evidence)) + '</span>' : '')
        + (v.note ? '<div class="ar-of-item-m">' + user(v.note) + '</div>' : '') : '') + '</li>';
    }).join('') + '</ol>', r.verdict ? esc(lbl(JUDGED_LABEL, r.verdict)) : esc(num(r.criteria.length))) : '';
    var joined = r.integration ? panel('Joined work', kv('Commit', commitLink(r.integration.commit)) + kv('Verified tasks', r.integration.tasks.map(code).join(' '))
      + (r.integration.leftOut.length ? kv('Left out', r.integration.leftOut.map(code).join(' ')) : '')) : '';
    var checks = panel('Checks', r.checks.length ? '<ul class="ar-of-checks">' + r.checks.map(function (c) {
      return '<li class="ar-of-check ar-of-check--' + (c.ok ? 'ok' : 'crit') + '"><span class="ar-of-check-m" aria-hidden="true">' + (c.ok ? '✓' : '✕') + '</span><span class="ar-sr">' + esc(T(c.ok ? 'Passed' : 'Failed')) + '</span>'
        + '<span class="ar-of-item-b">' + user(c.label) + '<span class="ar-of-item-m">' + esc(c.exitCode === null ? T('No exit code') : tf('Exit code %d', c.exitCode)) + ' · '
        + esc(tf('Run %d', c.runs)) + ' · ' + esc(when(c.finishedAt)) + ' · ' + esc(tf('event %d', c.seq)) + '</span></span></li>';
    }).join('') + '</ul>' : '<p class="ar-of-quiet">' + esc(T('No check has run yet.')) + '</p>',
    r.checks.length ? esc(tf('%d of %d passed', r.checks.length - failed, r.checks.length)) : '');
    var left = panel('What it left behind', r.artifacts.length ? '<ul class="ar-of-items">' + r.artifacts.map(function (a) {
      return '<li class="ar-of-artifact"><span class="ar-of-item-n">' + esc(lbl(ARTIFACT_LABEL, a.kind)) + '</span><span class="ar-of-item-b">' + user(a.label)
        + '<span class="ar-of-item-m">' + (a.ref ? refLink(a) : '') + (a.sha256 ? code('sha256 ' + K.short(a.sha256, 12)) : '') + '</span></span></li>';
    }).join('') + '</ul>' : '<p class="ar-of-quiet">' + esc(T('Nothing yet.')) + '</p>', r.artifacts.length ? esc(num(r.artifacts.length)) : '');
    var found = r.results.length ? panel('Results', '<div class="ar-of-results">' + r.results.map(function (x) {
      return '<div class="ar-kv"><div class="ar-kv-k">' + user(x.label) + '</div><div class="ar-kv-v">' + user(x.value) + (x.severity ? ' ' + code(x.severity) : '') + '</div></div>';
    }).join('') + '</div>', esc(num(r.results.length))) : '';
    var refused = r.refused.length ? panel('Refused by the recorder', '<ul class="ar-of-lines">' + r.refused.map(function (x) {
      return '<li>' + code(x.code) + ' ' + user(x.label) + '</li>';
    }).join('') + '</ul>', esc(num(r.refused.length))) : '';
    var log = r.commands.length ? panel('Every command, in order', '<ol class="ar-of-timeline">' + r.commands.map(function (c) {
      var ok = c.exitCode === c.expect;
      return '<li class="ar-of-ev"><span class="ar-of-ev-n">' + esc(num(c.seq)) + '</span><span class="ar-of-ev-b"><span class="ar-of-ev-t">' + user(c.label) + '</span>'
        + (c.command ? cmd(c.command) : '') + '<span class="ar-of-ev-m">'
        + esc(c.exitCode === null ? T('No exit code') : tf('Exit code %d', c.exitCode)) + (ok ? '' : ' · ' + esc(T('Not as expected'))) + (ok && c.expect !== 0 ? ' · ' + esc(T('As expected')) : '')
        + ' · ' + esc(tf('%d s', Math.round(c.ms / 1000))) + ' · ' + esc(when(c.startedAt)) + ' · ' + code(K.short(c.outputSha256, 10)) + '</span></span></li>';
    }).join('') + '</ol>', esc(T('The last value is the digest of the full output'))) : '';
    return head + waits + criteria + joined + '<div class="ar-of-pair">' + checks + left + '</div>' + found + refused + log;
  }
  function commitLink(sha) {
    return /^[0-9a-f]{40}$/.test(sha) ? '<a class="ar-of-runlink" href="https://github.com/' + GITHUB_REPO + '/commit/' + sha + '" target="_blank" rel="noopener noreferrer">' + code(K.short(sha, 10)) + '</a>' : code(sha);
  }
  /** A commit or a pull request links to GitHub. Any other reference is printed as recorded: an address in a record is never followed. */
  function refLink(a) {
    if (a.kind === 'COMMIT') return commitLink(a.ref) + ' ';
    var pr = a.kind === 'PULL_REQUEST' ? /(?:^#?|\/pull\/)(\d+)$/.exec(a.ref) : null;
    return (pr ? '<a class="ar-of-runlink" href="https://github.com/' + GITHUB_REPO + '/pull/' + pr[1] + '" target="_blank" rel="noopener noreferrer">' + code('#' + pr[1]) + '</a>' : code(a.ref)) + ' ';
  }
  function selectRecord(id) {
    OF.record = id;
    var r = shownRecord(), box = HOST.querySelector('#ar-of-record');
    if (r && box) box.innerHTML = recordHtml(r);
    var items = HOST.querySelectorAll('[data-of-record]');
    for (var i = 0; i < items.length; i++) {
      var on = items[i].getAttribute('data-of-record') === id;
      items[i].classList.toggle('is-on', on); items[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function organisationHtml() {
    var d = OF.data, depts = d.departments;
    var byParent = {};
    depts.forEach(function (x) { var k = x.reportsTo || ''; (byParent[k] = byParent[k] || []).push(x); });
    function tree(parent) {
      var kids = byParent[parent] || [];
      if (!kids.length) return '';
      return '<ul class="ar-of-tree">' + kids.map(function (x) { return '<li>' + deptHtml(x) + tree(x.id) + '</li>'; }).join('') + '</ul>';
    }
    var active = depts.filter(function (x) { return x.status === 'LAB_ACTIVE'; }).length;
    return panel('Organisation', '<p class="ar-wf-notice">' + esc(tf('%d departments; %d have a Lab agent today. The others are declared with their mandates and gain an agent only once the first group has proved itself.', depts.length, active)) + '</p>'
      + tree(''), esc(T('Who reports to whom')));
  }
  function deptHtml(x) {
    var a = (OF.data.agents || []).filter(function (y) { return y.id === x.agentId; })[0];
    var profile = a ? '<div class="ar-of-profile">' + kv('Agent', TX(a.title)) + '<p class="ar-of-desc">' + TX(a.purpose) + '</p>'
      + kv('Autonomy', esc(lbl(AUTONOMY_LABEL, a.autonomy))) + kv('Tools', a.tools.map(code).join(' ')) + kv('Reads', a.reads.map(code).join(' '))
      + kv('Writes', a.writes.map(code).join(' ')) + kv('Answers to', esc(T('Platform Owner'))) + kv('Identity', code(a.identity)) + '</div>' : '';
    var related = (x.relatedClubAgents.length ? kv('Related club agents', x.relatedClubAgents.map(function (c) { return c.title ? TX(c.title) : code(c.id); }).join(', ')) : '')
      + (x.relatedModules.length ? kv('Related modules', x.relatedModules.map(function (m) {
        return (m.label ? TX(m.label) : code(m.key)) + (m.readiness ? ' ' + chip('none', lbl(READINESS_LABEL, m.readiness), '', 'ar-chip--xs') : '');
      }).join(' ')) : '');
    return '<article class="ar-of-dept ar-of-dept--' + (x.status === 'LAB_ACTIVE' ? 'active' : 'planned') + '"><div class="ar-of-dept-h"><h3 class="ar-of-dept-t">' + TX(x.title) + '</h3>'
      + chip(x.status === 'LAB_ACTIVE' ? 'info' : 'none', lbl(DEPT_LABEL, x.status), '', 'ar-chip--xs') + '</div><p class="ar-of-desc">' + TX(x.mandate) + '</p>' + profile + related + '</article>';
  }
  function capabilitiesHtml() {
    var d = OF.data, l = d.loop;
    var rows = d.capabilities.map(function (c) {
      return '<tr><td>' + TX(c.label) + '</td><td>' + chip(CAPABILITY_KIND[c.status] || 'none', lbl(CAPABILITY_LABEL, c.status), '', 'ar-chip--xs') + '</td><td class="ar-of-note">' + TX(c.note) + '</td></tr>';
    }).join('');
    return panel('What the office can and cannot do', '<div class="ar-table-wrap"><table class="ar-table ar-of-table"><thead><tr><th scope="col">' + esc(T('Capability'))
      + '</th><th scope="col">' + esc(T('Status')) + '</th><th scope="col">' + esc(T('What it means')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>')
      + panel('Open risks', '<p class="ar-wf-notice">' + esc(T('Each stays here until the change that closes it is merged.')) + '</p><div class="ar-table-wrap"><table class="ar-table ar-of-table"><thead><tr><th scope="col">' + esc(T('Risk'))
        + '</th><th scope="col">' + esc(T('What it means')) + '</th><th scope="col">' + esc(T('Tracked in')) + '</th></tr></thead><tbody>'
        + d.risks.map(function (x) { return '<tr><td>' + TX(x.label) + '</td><td class="ar-of-note">' + TX(x.note) + '</td><td>' + code(x.doc) + '</td></tr>'; }).join('') + '</tbody></table></div>', esc(num(d.risks.length)))
      + panel('The office loop', kv('Loop', code(l.id + '@' + l.version)) + kv('Digest', code(K.short(l.digest, 16)))
        + kv('Steps', l.steps.map(function (s) { return esc(lbl(STEP_LABEL, s.id)); }).join(' · '))
        + kv('Budget per objective', esc(tf('EUR %d · %d pass · %d retries', l.budgets.maxEur, l.budgets.maxIterations, l.budgets.maxRetriesPerStep)))
        + kv('Time limit', esc(tf('%d ms', l.budgets.maxWallClockMs)))
        + kv('Who decides', esc(T('Platform Owner'))) + kv('Emergency stop scope', code(d.stop.scope)),
      esc(T('As registered and validated by the Loop Registry')));
  }

  // ── actions ────────────────────────────────────────────────────────────────

  function select(id) {
    OF.form = false; OF.sel = id; OF.task = 'report'; OF.notice = null;
    if (OF.detailError[id]) { OF.detailError[id] = null; delete OF.detail[id]; }
    paintBody();
    loadDetail(id).then(function () { if (OF.sel === id) paintMain(); });
  }
  function selectTask(id) {
    OF.task = id;
    var r = OF.detail[OF.sel];
    var box = HOST.querySelector('#ar-of-task');
    if (r && box) box.innerHTML = taskHtml(r);
    var steps = HOST.querySelectorAll('[data-of-task]');
    for (var i = 0; i < steps.length; i++) {
      var on = steps[i].getAttribute('data-of-task') === id;
      steps[i].classList.toggle('is-on', on);
      steps[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  function linesOf(v) { return String(v || '').split('\n').map(function (s) { return s.trim(); }).filter(function (s) { return s.length; }); }
  function submit(form) {
    if (OF.busy) return;
    var f = form.elements;
    var body = {
      kind: f.kind.value, title: f.title.value.trim(), description: f.description.value.trim(), priority: f.priority.value, deadline: f.deadline.value,
      successCriteria: linesOf(f.criteria.value), constraints: linesOf(f.constraints.value),
    };
    var dev = DEV_KINDS.indexOf(body.kind) >= 0, raw = String(f.subject ? f.subject.value : '').trim();
    var subject = /^[1-9]\d{0,6}$/.test(raw) ? Number(raw) : null;
    if (body.title.length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(body.deadline) || !body.successCriteria.length) {
      OF.formError = T('Check the objective: a title, a priority, a deadline and at least one success criterion.');
      keepForm(form); return;
    }
    if (dev && ((raw && subject === null) || (body.kind === 'WORK_ITEM' && subject === null))) {
      OF.formError = T('A development brief needs the number of an issue or pull request on GitHub.');
      keepForm(form); return;
    }
    if (dev && subject !== null) body.subject = subject;
    OF.busy = true; OF.formError = null; keepForm(form);
    call('POST', '/objectives', body).then(function (res) {
      OF.busy = false; OF.form = false; OF.sel = res.runId; OF.task = 'report';
      return load().then(function () { return loadDetail(res.runId); }).then(function () { paint(); });
    }).catch(function (e) { OF.busy = false; OF.formError = e.message; keepForm(form); });
  }
  /** Repaint the form with what the Owner typed still in it. */
  function keepForm(form) {
    var kept = {};
    for (var i = 0; i < form.elements.length; i++) { var el = form.elements[i]; if (el.name) kept[el.name] = el.value; }
    paintMain();
    var again = HOST.querySelector('#ar-of-new');
    if (!again) return;
    Object.keys(kept).forEach(function (k) { if (again.elements[k]) again.elements[k].value = kept[k]; });
    var err = again.querySelector('.ar-of-error');
    if (err && err.focus) { err.setAttribute('tabindex', '-1'); err.focus(); }
  }
  /** What the shared dialog asks before a decision: its question, what happens, and the button. Looked up when asked. */
  var OBJECTIVE_ASK = {
    yes: ['Approve this objective?', 'Your approval is recorded and the objective closes as approved. Nothing is carried out automatically: the follow-up work is for people to do.', 'Approve'],
    no: ['Reject this objective?', 'Your rejection and its reason are recorded, and the objective closes as rejected.', 'Reject'],
  };
  var HANDOFF_ASK = {
    yes: ['Close this follow-up as done?', 'It closes with its last reading in the record. Nothing is merged or deployed, and the pull request stays as it is on GitHub.', 'Close as done'],
    no: ['Give this hand-off up?', 'Your reason is recorded, and the brief can be handed off again. The pull request stays as it is on GitHub.', 'Give it up'],
  };
  function decide(btn) {
    if (OF.busy) return;
    var decision = btn.getAttribute('data-of-decide'), id = btn.getAttribute('data-of-approval');
    var reasonBox = HOST.querySelector('#ar-of-reason');
    var reason = reasonBox ? reasonBox.value.trim() : '';
    var r = OF.detail[OF.sel], title = r && r.objective ? r.objective.title : '', hand = isHandoff(r);
    if (decision === 'REJECTED' && reason.length < 3) {
      OF.notice = T(hand ? 'Giving it up needs a reason of at least three characters.' : 'A rejection needs a reason of at least three characters.'); paintMain();
      var box = HOST.querySelector('#ar-of-reason'); if (box) box.focus(); return;
    }
    var words = hand ? HANDOFF_ASK : OBJECTIVE_ASK, w = words[decision === 'APPROVED' ? 'yes' : 'no'];
    var ask = window.famDialog && typeof window.famDialog.confirm === 'function'
      ? window.famDialog.confirm({
        title: T(w[0]), subject: title, message: T(w[1]), confirmLabel: T(w[2]),
        danger: decision === 'REJECTED',
      })
      : Promise.resolve(false);
    ask.then(function (yes) {
      if (!yes) return;
      OF.busy = true; OF.notice = null; paintMain();
      return call('POST', '/decisions/' + encodeURIComponent(id), decision === 'APPROVED' ? { decision: decision } : { decision: decision, reason: reason })
        .then(function (res) {
          OF.busy = false;
          if (res.decision && res.decision.status === 'REFUSED') OF.notice = res.decision.code === 'APPROVAL_EXPIRED' ? T('The decision had expired: the objective is closed as expired.') : T('The decision could not be recorded: it was already decided or no longer applies.');
          var sel = OF.sel; delete OF.detail[sel];
          return load().then(function () { return loadDetail(sel); }).then(function () { paint(); });
        })
        .catch(function (e) { OF.busy = false; OF.notice = e.message; paintMain(); });
    });
  }

  function bind(host) {
    if (host.__ofBound) return;
    host.__ofBound = true;
    host.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target : null;
      if (!t) return;
      var b;
      if ((b = t.closest('[data-of-section]'))) { OF.section = b.getAttribute('data-of-section'); paint(); var f = HOST.querySelector('[data-of-section="' + OF.section + '"]'); if (f) f.focus(); return; }
      if (t.closest('[data-of-retry]')) { OF.error = null; paint(); load().then(paint); return; }
      if (t.closest('[data-of-new]')) { OF.form = !OF.form; OF.formError = null; paintBody(); var first = HOST.querySelector(OF.form ? '#ar-of-title' : '[data-of-new]'); if (first) first.focus(); return; }
      if (t.closest('[data-of-cancel]')) { OF.form = false; OF.formError = null; paintBody(); var nb = HOST.querySelector('[data-of-new]'); if (nb) nb.focus(); return; }
      if ((b = t.closest('[data-of-record]'))) { selectRecord(b.getAttribute('data-of-record')); return; }
      if ((b = t.closest('[data-of-run]'))) { select(b.getAttribute('data-of-run')); return; }
      if ((b = t.closest('[data-of-copy]'))) { copyValue(b); return; }
      if ((b = t.closest('[data-of-handoff]'))) { handOff(b.getAttribute('data-of-handoff')); return; }
      if ((b = t.closest('[data-of-follow]'))) { follow(b.getAttribute('data-of-follow')); return; }
      if ((b = t.closest('[data-of-result]'))) { readResult(b.getAttribute('data-of-result')); return; }
      if ((b = t.closest('[data-of-task]'))) { selectTask(b.getAttribute('data-of-task')); return; }
      if ((b = t.closest('[data-of-decide]'))) { decide(b); }
    });
    // Which prepared runs are open survives a redraw. The toggle event does not bubble, so it is caught on its way down.
    host.addEventListener('toggle', function (ev) {
      var id = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-of-rundetails');
      if (id) OF.runOpen[id] = ev.target.open;
    }, true);
    host.addEventListener('submit', function (ev) {
      if (ev.target && ev.target.id === 'ar-of-new') { ev.preventDefault(); submit(ev.target); }
    });
  }

  window.FamAgentsOffice = {
    /** Drawn into `host` with the room's kit; read once, and again only on the room's Refresh. */
    mount: function (host, kit) {
      K = kit; HOST = host;
      bind(host);
      paint();
      if (!OF.data && !OF.loading && !OF.error) {
        load().then(function () { paint(); if (OF.sel) loadDetail(OF.sel).then(function () { paintMain(); }); });
      }
    },
    /** The room's Refresh: read everything again next time it is drawn. */
    reset: function () { OF.data = null; OF.error = null; OF.detail = {}; OF.detailError = {}; OF.busy = false; OF.runBusy = null; OF.runNotice = {}; OF.handBusy = null; OF.handNotice = {}; },
    /** Leaving the room: the form and the selection are dropped; nothing keeps running. */
    teardown: function () { OF.form = false; OF.formError = null; OF.notice = null; OF.section = 'work'; OF.record = null; HOST = null; },
  };
})();

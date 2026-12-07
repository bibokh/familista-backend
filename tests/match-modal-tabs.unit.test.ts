// W11 — the match modal's Overview, Lineup, Timeline, Tactical and AI tabs (docs/experience-upgrade/ROADMAP.md).
// Production's CSP refuses inline style attributes: every redraw of these tabs logged violations and leaned on the
// CSSOM rescue. They are built from the competition's shared panel, metric tiles and empty state now, and what a user
// or a club wrote stays data.

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const APP = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'public/app.css'), 'utf8');
const fnSource = (name: string) => { let i = APP.indexOf('function ' + name + '('); if (i < 0) throw new Error(name); if (APP.slice(i - 6, i) === 'async ') i -= 6; return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const TABS = ['paintOverviewTab', 'paintLineupTab', 'paintTimelineTab', 'paintTacticalTab', 'paintAITab'];

const ctx = vm.createContext({ KIND_ICON: { GOAL: 'G' }, computeHeatmap: () => [] });
vm.runInContext(['_esc', '_lgPanel', '_lgMetric', '_lgEmpty', '_mmLineupRow', ...TABS].map(fnSource).join('\n'), ctx);
const paint = (fn: string, m: unknown) => { const c = { innerHTML: '' }; vm.runInContext(fn, ctx)(c, m); return c.innerHTML; };

describe('the match modal tabs draw without inline style attributes', () => {
  it.each(TABS)('%s writes no style attribute and draws from the shared pieces', (fn) => {
    expect(fnSource(fn)).not.toMatch(/style="/);
    expect(fnSource(fn)).toMatch(/_lgPanel|_lgEmpty/);
  });
  it('the stylesheet carries their layout', () => {
    for (const cls of ['.mm-tab{', '.mm-li{', '.mm-tl-row{', '.mm-pitch{', '.mm-ai-pre{']) expect(CSS).toContain(cls);
  });
});

describe('they show what is recorded, and say so when nothing is', () => {
  it('a recorded zero is 0 and a figure the match does not keep is —', () => {
    const html = paint('paintOverviewTab', { shots: 0, corners: null, timeline: [] });
    expect(html).toMatch(/Shots<\/div><div class="lg-metric-v">0</);
    expect(html).toMatch(/Corners<\/div><div class="lg-metric-v"><span class="lg-na">—/);
  });
  it('each tab without data names what is missing and what would fill it', () => {
    expect(paint('paintLineupTab', {})).toContain('A lineup appears here once it is recorded for this match.');
    expect(paint('paintTimelineTab', {})).toContain('No events yet');
    expect(paint('paintTacticalTab', {})).toContain('The pitch fills in once a tactical snapshot is recorded for this match.');
    expect(paint('paintAITab', {})).toContain('No AI insights yet');
  });
  it('no developer instruction reaches the screen any more', () => {
    for (const fn of TABS) expect(fnSource(fn)).not.toMatch(/PUT \/|AIAgentJob|drains the queue|Phase D/);
  });
});

describe('what a club or a user wrote is data: escaped, and never translated', () => {
  const evil = '<img src=x onerror=alert(1)>';
  it('opposition notes, names and timeline notes are escaped and marked user content', () => {
    const o = paint('paintOverviewTab', { opponentNotes: evil });
    expect(o).not.toContain('<img'); expect(o).toMatch(/<p class="mm-notes" data-user-content>&lt;img/);
    const l = paint('paintLineupTab', { homeTeam: 'Home FC', lineups: [{ side: 'HOME', formation: '4-3-3', positions: [{ isStarter: true, jerseyNumber: 9, position: 'ST', name: evil, captainBand: true }] }] });
    expect(l).not.toContain('<img'); expect(l).toContain('<bdi data-user-content>Home FC</bdi>'); expect(l).toContain('<span class="mm-cap">C</span>');
    const t = paint('paintTimelineTab', { awayTeam: 'Rivals', timeline: [{ occurredAtMin: 31, kind: 'GOAL', side: 'AWAY', notes: evil, primaryPlayerId: evil, period: 1 }] });
    expect(t).not.toContain('<img'); expect(t).toContain('<bdi class="mm-tl-side" data-user-content>Rivals</bdi>');
  });
  it('the timeline names the side by its team, never by the bare token the catalogue reads as "Home"', () => {
    const t = paint('paintTimelineTab', { homeTeam: 'Home FC', timeline: [{ occurredAtMin: 12, kind: 'GOAL', side: 'HOME' }, { occurredAtMin: 13, kind: 'GOAL', side: 'UNKNOWN' }] });
    expect(t).not.toMatch(/>HOME</); expect(t).not.toContain('UNKNOWN');
  });
});

// ── Live, Fusion, Brain and Predict ────────────────────────────────────────────────────────────────────────────────
// The same rules, for the four tabs that read the live stream, the fusion frame, the match brain and the predictors.

const LIVE = ['_mmDot', '_mmNote', 'escapeHTML', 'paintLiveTab', 'paintFusionTab', 'paintBrainTab', 'renderPressureZones', 'paintPredictTab'];
const idle = () => ({ state: null, alerts: [], fusion: null, connected: false, lastEventAt: null });
const live = vm.createContext({ _matchLive: idle(), FamilistaAPI: {} as Record<string, unknown> });
vm.runInContext(['_esc', '_lgPanel', '_lgMetric', '_lgEmpty', ...LIVE].map(fnSource).join('\n'), live);
const api = (verb: 'get' | 'post', fn: () => unknown) => { live.FamilistaAPI = { [verb]: async () => fn() }; };
const draw = async (fn: string, m: unknown = { id: 'm1' }) => { const c = { innerHTML: '' }; await vm.runInContext(fn, live)(c, m); return c.innerHTML; };
const evil = '<img src=x onerror=alert(1)>';

describe('the Live, Fusion, Brain and Predict tabs draw without inline style attributes', () => {
  it.each(LIVE)('%s writes no style attribute', (fn) => expect(fnSource(fn)).not.toMatch(/style="|style=\\"/));
  it('a measured width is a data-fs declaration the CSSOM applies, clamped to the bar', async () => {
    api('get', () => ({ data: { momentum: { index: 3, notes: [] }, possession: { ourPct: 140, windowSec: 600, transitions: 4 }, graph: { nodes: [], lastChain: [] }, pressureZones: [] } }));
    const html = await draw('paintBrainTab');
    expect(html).toContain('data-fs="width:100%"');
    expect(html).not.toMatch(/width:1[1-9]\d%|width:-/);
  });
  it('the stylesheet carries their layout, and the bar animates on the one motion variable', () => {
    for (const cls of ['.mm-head{', '.mm-live-grid{', '.mm-brain{', '.mm-chain{', '.mm-sev--crit{', '.mm-zones{']) expect(CSS).toContain(cls);
    expect(CSS).toMatch(/\.mm-bar-f\{[^}]*transition:\s*width var\(--trans\)/);
  });
});

describe('the four tabs show what is recorded, and say so when nothing is', () => {
  beforeEach(() => { live._matchLive = idle(); });
  it('Live without a stream names what would fill each panel; a shape it does not have is —', async () => {
    const html = await draw('paintLiveTab');
    expect(html).toContain('No live player data yet'); expect(html).toContain('Open a device session to start streaming.');
    expect(html).toContain('No open alerts.'); expect(html).toContain('No device sessions.');
    expect(html).toMatch(/Pressing index<\/div><div class="lg-metric-v"><span class="lg-na">—/);
    expect(html).toMatch(/Players w\/ pos<\/div><div class="lg-metric-v">0</);
    expect(html).toContain('<span>Disconnected</span>');
  });
  it('a measured pressing index of 0 is 0, not —', async () => {
    live._matchLive = { ...idle(), connected: true, state: { phase: { phase: 'BUILD_UP', formation: '4-3-3', possession: 0 }, players: [], teamShape: { pressingIndex: 0 } } };
    const html = await draw('paintLiveTab');
    expect(html).toMatch(/Pressing index<\/div><div class="lg-metric-v">0</);
    expect(html).toContain('<span>possession</span> <bdi>0%</bdi>');
  });
  it('Fusion with no frame is an empty state; a failure is an alert, never a blank tab', async () => {
    api('get', () => ({ data: null }));
    expect(await draw('paintFusionTab')).toContain('Fusion rows appear once device sessions stream packets for this match.');
    live.FamilistaAPI = { get: async () => { throw { userMessage: evil }; } };
    const err = await draw('paintFusionTab');
    expect(err).toContain('role="alert"'); expect(err).not.toContain('<img');
  });
  it('Brain with no state is an empty state; an empty chain is —, and no opposition events is said in words', async () => {
    api('get', () => ({ data: null }));
    expect(await draw('paintBrainTab')).toContain('The match brain fills in as events are recorded for this match.');
    api('get', () => ({ data: { momentum: { index: 0, notes: [] }, possession: { ourPct: null, windowSec: 300, transitions: 0 }, graph: { nodes: [], lastChain: [] }, pressureZones: [] } }));
    const html = await draw('paintBrainTab');
    expect(html).toContain('<span class="lg-na">—</span>'); expect(html).toContain('No opposition events in window.');
    expect(html).toContain('mm-big--even');
  });
  it('Predict with nothing to flag says so; a kind the list does not know still shows', async () => {
    api('post', () => ({ data: [] }));
    expect(await draw('paintPredictTab')).toContain('The predictors found nothing to flag for this match.');
    api('post', () => ({ data: [{ kind: 'NEW_KIND', playerId: null, score: 0.8, rationale: 'r' }] }));
    const html = await draw('paintPredictTab');
    expect(html).toContain('NEW_KIND'); expect(html).not.toContain('No predictions'); expect(html).not.toContain('TACTICAL_COLLAPSE');
    expect(html).toContain('mm-sev--crit');
  });
});

describe('in the four tabs, what a club or a device wrote is data: escaped, and never translated', () => {
  beforeEach(() => { live._matchLive = idle(); });
  it('Live escapes player names, alert titles and device models', async () => {
    live._matchLive = { ...idle(), state: { phase: { phase: evil, formation: evil, possession: 50 }, players: [{ number: 9, name: evil, position: evil, hr: 150, tai: 0.5 }], openAlerts: [{ severity: 'CRITICAL', title: evil }], devices: [{ deviceModel: evil, health: 'STALE' }], teamShape: {} } };
    const html = await draw('paintLiveTab');
    expect(html).not.toContain('<img'); expect(html).toContain('<b data-user-content>&lt;img');
    expect(html).toContain('mm-dot--crit'); expect(html).toContain('mm-dot--warn');
  });
  it('Fusion escapes names and diagnostics and marks them user content', async () => {
    api('get', () => ({ data: { packetCounts: { [evil]: 3 }, rows: [{ player: { number: 4, firstName: evil, lastName: 'B' }, tai: { value: 0.1 }, bli: null, state: { distM: 1200 } }], diagnostics: { notes: [evil] }, teamMetrics: { players: 1, sessions: 1, totalPackets: 3 } } }));
    const html = await draw('paintFusionTab');
    expect(html).not.toContain('<img'); expect(html).toContain('<span data-user-content>&lt;img');
    expect(html).toContain('<li data-user-content>&lt;img'); expect(html).toContain('1200 m');
  });
  it('Brain escapes the chain and the notes; the chain reads left to right in every language', async () => {
    api('get', () => ({ data: { momentum: { index: -0.5, notes: [evil] }, possession: { ourPct: 40, windowSec: 600, transitions: 2 }, graph: { nodes: [{ id: 'a', minute: 12, kind: evil }, { id: 'b', minute: 13, kind: 'SHOT' }], lastChain: ['a', 'b'] }, pressureZones: [{ x: 50, y: 50, density: 2, recencyS: 10 }] } }));
    const html = await draw('paintBrainTab');
    expect(html).not.toContain('<img'); expect(html).toContain('mm-big--them');
    expect(html).toContain('<span class="mm-chain-ar" aria-hidden="true">→</span>');
    expect(html).not.toMatch(/251,\s*191,\s*36|#fbbf24/i); // the opposition's zones are theirs, never our amber
  });
  it('Predict escapes the rationale', async () => {
    api('post', () => ({ data: [{ kind: 'INJURY_RISK', playerId: 'p1', score: 0.6, rationale: evil }, { kind: 'INJURY_RISK', playerId: 'p2', score: 0.2, rationale: 'ok' }] }));
    const html = await draw('paintPredictTab');
    expect(html).not.toContain('<img'); expect(html).toContain('Injury risk'); expect(html).not.toContain('INJURY_RISK'); expect(html).toContain('2 players');
    expect(html.indexOf('mm-dot--warn')).toBeLessThan(html.indexOf('mm-dot--ok'));
  });
});

describe('a modal is a surface to read, not glass over the page', () => {
  it('in the neural theme the modal is opaque, after the 94 % glass that cards keep', () => {
    const glass = CSS.indexOf('body.fos-neural-theme .modal{\n  /* readable glass');
    const opaque = CSS.indexOf('body.fos-neural-theme .modal{ background: var(--bg-surface, var(--card)) !important; }');
    expect(glass).toBeGreaterThan(-1); expect(opaque).toBeGreaterThan(glass);
  });
});

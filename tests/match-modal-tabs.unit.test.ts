// W11 — the match modal's Overview, Lineup, Timeline, Tactical and AI tabs (docs/experience-upgrade/ROADMAP.md).
// Production's CSP refuses inline style attributes: every redraw of these tabs logged violations and leaned on the
// CSSOM rescue. They are built from the competition's shared panel, metric tiles and empty state now, and what a user
// or a club wrote stays data.

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const APP = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'public/app.css'), 'utf8');
const fnSource = (name: string) => { const i = APP.indexOf('function ' + name + '('); if (i < 0) throw new Error(name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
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

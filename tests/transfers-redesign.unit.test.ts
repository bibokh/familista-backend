/**
 * tests/transfers-redesign.unit.test.ts
 *
 * Transfers, presented as four workspaces instead of seven page-like tabs.
 *
 * This was an information-architecture and presentation change, and the thing
 * most worth guarding is that it was ONLY that. Every view still renders
 * through the builder it always rendered through; _TF.tab is still the view key
 * it always was, so the cross-links that set it from elsewhere in the module
 * keep working; and which workspace is on screen is derived from the view
 * rather than stored beside it, because two places holding that answer is how
 * they come to disagree.
 *
 * What is asserted here:
 *   · the four workspaces exist and every one of the seven old views is
 *     reachable through exactly one of them — nothing orphaned;
 *   · the builders, the API calls and the delegated actions are untouched;
 *   · a workspace change writes the body and the switches, not the shell;
 *   · the palette is dark and scoped, so Coach Market cannot be dragged into it.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const CSS = readFileSync(join(__dirname, '..', 'public', 'app.css'), 'utf8');

function fnBody(name: string) {
  const at = APP.search(new RegExp(`(async )?function ${name}\\s*\\(`));
  if (at < 0) return '';
  let i = APP.indexOf('{', at), depth = 0, j = i;
  for (; j < APP.length; j++) {
    if (APP[j] === '{') depth++;
    else if (APP[j] === '}' && --depth === 0) break;
  }
  return APP.slice(i, j);
}

const OLD_VIEWS = ['auctions', 'feed', 'offers', 'needs', 'activity', 'scouting', 'assistant'];

describe('Transfers is built on the Squad → Lineup shell', () => {
  it('the four modes are named, in order', () => {
    const m = APP.match(/var TF_MODES = \[[\s\S]*?\];/);
    expect(m).toBeTruthy();
    ['market', 'scouting', 'business', 'mine'].forEach((k) => expect(m![0]).toContain(`'${k}'`));
    ['Market', 'Scouting', 'Club Business', 'My Transfers'].forEach((k) => expect(m![0]).toContain(`'${k}'`));
  });

  it('and they are drawn in Lineup\'s own sub-header, with Lineup\'s own tabs', () => {
    const f = fnBody('_tfSubSwitchHtml');
    expect(f).toContain('sq-sub-header');
    expect(f).toContain('class="sql-tabs"');
    expect(f).toContain('class="sql-tab is-active"');
    expect(f).toContain('TF_MODES.map');
  });

  it('every view key the module has ever set lands in one of the four', () => {
    const map = APP.match(/var TF_VIEW_MODE = \{[\s\S]*?\};/)![0];
    OLD_VIEWS.concat(['open', 'biz-in', 'biz-out', 'biz-needs', 'biz-interest',
      'mt-action', 'mt-neg', 'mt-sent', 'mt-auc', 'mt-done'])
      .forEach((v) => expect(map).toMatch(
        new RegExp(`'?${v}'?:\\s*\\['(market|scouting|business|mine)'`)));
  });

  it('which mode is on screen is derived from the view, never stored beside it', () => {
    // Named _tfWsMode because _tfMode(p) already exists and answers a
    // different question — the two must not collide.
    expect(fnBody('_tfWsMode')).toContain('TF_VIEW_MODE[_TF.tab]');
    expect(APP).toContain("function _tfMode(p) { return p.listing === 'auction'");
    expect(APP).not.toMatch(/_TF\.mode\s*=/);
  });

  it('each mode carries its own chips, and they filter one table', () => {
    const c = APP.match(/var TF_CHIPS = \{[\s\S]*?\n\};/)![0];
    ['Open Market', 'Auctions', 'Offered to Clubs', 'Shortlisted'].forEach((x) => expect(c).toContain(x));
    ['Our Needs', 'Clubs Looking', 'They Want Our Players', 'Offers In', 'Offers Out']
      .forEach((x) => expect(c).toContain(x));
    ['Needs My Answer', 'Negotiations', 'My Listings', 'Completed', 'Rejected / Withdrawn']
      .forEach((x) => expect(c).toContain(x));
    // one table, whichever chip is on
    const v = fnBody('_tfViewHtml');
    expect((v.match(/sqlu-tablewrap/g) || []).length).toBe(1);
    expect(v).toContain('_tfTableData(C, mode, chip)');
  });

  it('the metric row is Lineup\'s .sqlu-dash, and carries the seven figures', () => {
    const h = fnBody('_tfHeaderHtml');
    expect(h).toContain('class="sqlu-dash"');
    expect(h).toContain('sqlu-stat sqlu-stat--');
    expect(h).toContain('sqlu-stat-l');
    expect(h).toContain('sqlu-stat-v');
    ['Transfer budget', 'Committed', 'Available', 'Active negotiations',
     'Shortlisted', 'Live listings', 'Active needs'].forEach((k) => expect(h).toContain(`'${k}'`));
  });

  it('the club\'s own desk is drawn for its staff; a member reads the market without a figure of it', () => {
    const run = (effectiveAccess: { canSetTransferBudget?: boolean; canUseTransferDesk?: boolean }, src: string, budget: object = { total: 48_000_000 }) => {
      /* eslint-disable-next-line no-new-func */
      const make = new Function('window', 'State', 'deps', `with (deps) {
        function _tfHasDesk() ${fnBody('_tfHasDesk')}}
        function _tfHeaderHtml(C) ${fnBody('_tfHeaderHtml')}}
        function _tfMkAct(r) ${fnBody('_tfMkAct')}}
        return { head: _tfHeaderHtml({}), act: _tfMkAct({ src: 'lot', lotId: 'x' }) };
      }`);
      const State = { context: { effectiveAccess }, club: { name: 'C' } };
      return make({ State }, State, {
        _access: (k: 'canSetTransferBudget') => !!effectiveAccess[k],
        _tfEconomy: () => ({ source: src, committed: 0, available: 0, ...budget }), _tfTeamRegistry: () => [], _tfCtxId: () => 'c',
        _tfLiveListingCount: () => 2, _TF_SCOUT: { shortIds: {} }, _tfEsc: String, _tfMoney: (v: number) => `EUR ${v}`,
        _tfHasSession: () => true, _tfActivitySignals: () => ({ live: 3 }), _tfNeedCounts: () => ({ active: 1 }),
      }) as { head: string; act: string };
    };
    const own = ['Transfer budget', 'Committed', 'Available', 'Active negotiations', 'Shortlisted'];
    const member = run({ canUseTransferDesk: false }, 'demo');
    for (const label of own) expect(member.head).not.toContain(label);
    expect(member.head).toContain('Live listings');
    expect([member.head.includes('EUR'), member.act]).toEqual([false, '']);
    const staff = run({ canUseTransferDesk: true }, 'server');
    for (const label of own) expect(staff.head).toContain(label);
    expect([staff.head.includes('EUR 48000000'), staff.act.includes('Make offer')]).toEqual([true, true]);
    // The server has not answered, or could not: nothing is made up in its place.
    expect(run({ canUseTransferDesk: true }, 'demo').head).not.toContain('EUR');
    // A budget nobody at the club entered is a dash, and only the people who keep its accounts are offered to enter one.
    const none = run({ canUseTransferDesk: true }, 'server', { total: 0, entered: false }).head, older = run({ canUseTransferDesk: true }, 'server', { total: 7, entered: false }).head;
    expect(none).toMatch(/Transfer budget<\/span><span class="sqlu-stat-v">—</);
    expect(older).toMatch(/EUR 7<i>Not recorded<\/i>/);
    expect([none, run({ canUseTransferDesk: true, canSetTransferBudget: true }, 'server').head].map((h) => h.includes('data-action="tfBudget"'))).toEqual([false, true]);
  });

  it('and Lineup itself is not touched — only its classes are scoped in', () => {
    // every adjustment lives under #pg-transfers
    const block = CSS.slice(CSS.indexOf('TRANSFERS · THE LINEUP SHELL'));
    const end = block.indexOf('THE MARKET · one screen');
    const b = end > 0 ? block.slice(0, end) : block;
    b.split('\n').filter((l) => /^\s*\.sq/.test(l))
      .forEach((l) => { throw new Error('unscoped Squad selector: ' + l); });
    expect(b).toContain('#pg-transfers .sqlu-dash');
  });

  it('a mode switch writes the body and the tabs, never the shell', () => {
    const g = fnBody('_tfGoView');
    expect(g).toContain('_tfRenderBody()');
    expect(g).toContain('_tfSyncSwitches()');
    expect(g).not.toContain('renderTransfersPage()');
    expect(fnBody('_tfSyncSwitches')).toContain("classList.toggle('is-active'");
  });
});

describe('nothing underneath was rewritten', () => {
  it('every view still renders, through a builder that reads the same data', () => {
    const f = fnBody('_tfViewHtml');
    // Club business and My transfers are now sectioned, so the two boards they
    // used to be single pages of are drawn by their own builders; every other
    // view still renders through exactly the builder it always did.
    ['_tfLuScouting', '_tfLuBusiness', '_tfLuMine', '_tfLuMarket']
      .forEach((b) => expect(fnBody('_tfTableData')).toContain(b));
    // the assistant's builder is still called, from inside scouting
    expect(fnBody('_tfScoutingHtml')).toContain('_tfAssistantHtml(C)');
    // the new builders draw from the module's own reads, computing nothing new
    // The table draws from the reads the module already makes, and computes
    // nothing of its own beyond the shape they share.
    ['_tfOMLoad()', '_tfO2CLoadBoard()', '_tfAucLoad()']
      .forEach((r) => expect(fnBody('_tfLuMarket')).toContain(r));
    ['_tfNegLoadActivity()', '_tfNegLoadNeeds()'].forEach((r) => expect(fnBody('_tfLuBusiness')).toContain(r));
    ['_tfNegLoadActivity()', '_tfNegLoadDeals()'].forEach((r) => expect(fnBody('_tfLuMine')).toContain(r));
    expect(fnBody('_tfMkAuctions')).toContain('_TF_AUC.items');
    expect(fnBody('_tfMkOpen')).toContain('_TF_OM.board');
    expect(fnBody('_tfMkLots')).toContain('_TF_SERVER_LOTS');
    expect(fnBody('_tfMkOffered')).toContain('_TF_O2C.board');
    // the sectioned surfaces read the module's existing loads, computing
    // nothing of their own
    expect(fnBody('_tfBizBody')).toContain('_tfNegLoadActivity()');
    expect(fnBody('_tfBizBody')).toContain('_tfO2CLoadBoard()');
    expect(fnBody('_tfBizBody')).toContain('_tfNegLoadNeeds()');
    expect(fnBody('_tfMineBody')).toContain('_tfNegLoadActivity()');
    expect(fnBody('_tfMineBody')).toContain('_tfNegLoadDeals()');
    expect(fnBody('_tfMineBody')).toContain('_tfOMLoad()');
    expect(fnBody('_tfxNeedListHtml')).toContain('_tfNeedRows().filter(_tfNeedPasses)');
  });

  it('and the presentation is cards and lanes, not a table', () => {
    // the market's own table is gone; the board is a grid of player cards,
    // drawn a page at a time through one builder the repaint shares
    expect(fnBody('_tfxMarketHtml')).toContain('_tfxGridHtml(pool, C)');
    expect(fnBody('_tfxGridHtml')).toContain('_tfxCardHtml(p, C)');
    expect(fnBody('_tfxGridHtml')).toContain('_TFX.all');
    expect(fnBody('_tfxRailHtml')).toContain('_tfxCardHtml(p, C)');
    expect(fnBody('_tfRepaintRows')).toContain('_tfxGridHtml(pool, C)');
    expect(fnBody('_tfxMarketHtml')).not.toContain('<table');
    expect(fnBody('_tfxDiscCardsHtml')).toContain('_tfxDiscCardHtml');
    // a card carries what a recruiter decides on — identity and money come
    // from the two shared blocks, so every card carries the same set
    const c = fnBody('_tfxCardHtml');
    ['_tfxIdentityHtml(p, p.club, p.qual, st)', '_tfxPriceHtml(p.mv, cost',
     '_tfCostOf(p)', '_tfStarBtn(p, C)'].forEach((x) => expect(c).toContain(x));
    expect(fnBody('_tfxPriceHtml')).toContain('<i>value</i>');
    // seven stages, and the desk among them
    const st = APP.match(/var TFX_STAGES = \[[\s\S]*?\];/)![0];
    ['received', 'desk', 'live', 'sent', 'bids', 'done', 'dead']
      .forEach((k) => expect(st).toContain(`'${k}'`));
  });

  it('the player is the visual focus of every card', () => {
    // one identity block, shared by the market, the auctions and scouting, so
    // a footballer is drawn the same way wherever he appears
    const id = fnBody('_tfxIdentityHtml');
    expect(id).toContain("_tfPortrait(p, 'xl')");
    expect(id).toContain('tfx-c-name');
    expect(id).toContain('tfx-ovr');
    ['_tfxCardHtml', '_tfxDiscCardHtml', '_tfAucRowHtml', '_tfxShortCardHtml']
      .forEach((f) => expect(fnBody(f)).toContain('_tfxIdentityHtml('));
    // the portrait is the largest thing on the card and the name reads as one
    expect(CSS).toMatch(/#pg-transfers \.tfx-c-por \.tf-po\{[^}]*width:66px/);
    expect(CSS).toMatch(/#pg-transfers \.tfx-c-name\{[^}]*font-size:15\.5px/);
    expect(CSS).toMatch(/#pg-transfers \.tfx-ovr b\{[^}]*font-size:23px/);
  });

  it('money is type on a baseline, not a pair of grey wells', () => {
    const f = fnBody('_tfxPriceHtml');
    expect(f).toContain('tfx-c-ask');
    expect(f).toContain('tfx-c-val');
    // the sunken two-cell grid the cards used to carry is gone
    expect(APP).not.toContain('tfx-c-money');
    // and the need card's three wells are type now too
    expect(CSS).toMatch(/#pg-transfers \.tf-nd-facts\{[^}]*background:transparent/);
  });

  it('an empty lane is a line, and a busy one gets the room', () => {
    const pipe = fnBody('_tfxPipelineHtml');
    expect(pipe).toContain("(empty ? ' is-empty' : '')");
    expect(pipe).toContain("(rows.length > 3 ? ' is-full' : '')");
    // the board uses the same rule through one lane builder
    expect(fnBody('_tfxBoardHtml')).toContain("(empty ? ' is-empty' : '')");
    expect(CSS).toContain('#pg-transfers .tfx-lane.is-full{ grid-column:span 2; }');
    expect(CSS).toMatch(/#pg-transfers \.tfx-lane\.is-empty \.tfx-lane-h\{/);
  });

  it('a quiet market fills itself from reads it already made', () => {
    const f = fnBody('_tfxQuietMarketHtml');
    // needs, the assistant, the shortlist and the market feed — all existing
    ['_TF_NEG.needs', '_tfRecommendations(C)', '_TF_SCOUT.shortlist', '_TF_NEG.feed']
      .forEach((x) => expect(f).toContain(x));
    // and it still says plainly that nothing is listed
    expect(f).toContain('_tfEmptyMarketMsg([], C)');
    // a section with nothing in it is not drawn at all
    expect(f).toContain('if (!n) return');
  });

  it('advanced scouting filters are disclosed, not removed', () => {
    const f = fnBody('_tfDiscFiltersHtml');
    expect(f).toContain('data-tf-dadv');
    expect(f).toContain('_TF_SCOUT.advOpen || advN > 0');   // a set filter cannot hide
    // every field the panel ever had is still bound to its own key
    ['search', 'position', 'secondaryPosition', 'preferredFoot', 'ageMin', 'ageMax',
     'ovrMin', 'ovrMax', 'valueMin', 'valueMax', 'transferStatus']
      .forEach((k) => expect(f).toContain(`'${k}'`));
    expect(CSS).toContain('#pg-transfers .tf-disc-adv{ display:none; }');
  });

  it('and a live bid still patches the card rather than rebuilding the board', () => {
    const f = fnBody('_tfPatchRow');
    expect(f).toContain(".tfx-c[data-tf-open=");
    expect(f).toContain('.tfx-c-ask b');
    // one place decides live from settled, so a repaint rebuilds what is shown
    const b = fnBody('_tfAucBoardHtml');
    expect(b).toContain("a.status === 'ACTIVE'");
    expect(fnBody('_tfxMarketHtml')).toContain('_tfAucBoardHtml()');
  });

  it('inspecting a player is a docked drawer, not a modal over the board', () => {
    const f = fnBody('_tfDetailHtml');
    expect(f).toContain('tfx-dr-box');
    expect(f).not.toContain("'<div class=\"tf-modal\" data-tf-modal=\"detail\">'");
    // anchored to the page, so it cannot displace the board or hide under the topbar
    expect(CSS).toContain('#pg-transfers .tfx-dr{ position:absolute; inset:0;');
    expect(CSS).toContain('#pg-transfers{ position:relative; }');
  });

  it('the view key is the one the rest of the module already sets', () => {
    // the cross-links that jump into a view from elsewhere still say _TF.tab
    ["_TF.tab = 'auctions'", "_TF.tab = 'needs'", "_TF.tab = 'activity'"]
      .forEach((x) => expect(APP).toContain(x));
  });

  it('the market reads exactly the endpoints it read before', () => {
    // The reads live in _tfSyncAllNow; _tfSyncAll is the coalescing wrapper in
    // front of it, so the same nine reads happen once rather than once per
    // entry into the module.
    const f = fnBody('_tfSyncAllNow');
    ['_tfSyncServerMarket()', '_tfSyncMyListings()', '_tfSyncBalance()', '_tfNotifLoad()',
     '_tfScoutLoadShortlist()', '_tfDeskLoad()', '_tfNegLoadNeeds()', '_tfNegLoadActivity()',
     '_tfAucLoad()'].forEach((q) => expect(f).toContain(q));
  });

  it('and that hydration is coalesced, so re-entering does not re-fire it', () => {
    const w = fnBody('_tfSyncAll');
    expect(w).toContain('_TF_SYNC.run');
    expect(w).toContain('TF_SYNC_FRESH_MS');
    expect(w).toContain('_tfSyncAllNow()');
    // a write still forces a real re-read — that is the case where the held
    // answer is exactly the wrong one
    expect(w).toContain('opts.force');
    expect(APP).toContain('_tfSyncAll({ force: true })');
  });

  it('and every action the board offers is still wired', () => {
    ['data-tf-auction-bid', 'data-tf-auction-place', 'data-tf-auction-cancel',
     'data-tf-offer-accept', 'data-tf-offer-reject', 'data-tf-offer-counter', 'data-tf-offer-withdraw',
     'data-tf-need-new', 'data-tf-need-matches', 'data-tf-need-offer', 'data-tf-need-edit',
     'data-tf-short', 'data-tf-sell-open', 'data-tf-delist', 'data-tf-bid',
     'data-tf-open-player', 'data-tf-compare', 'data-tf-sign']
      .forEach((a) => expect(APP).toContain(a));
  });

  it('the eight activity sections and five need views are all still there', () => {
    const acts = APP.match(/var TF_ACT_SECTIONS = \[[\s\S]*?\];/)![0];
    ['desk', 'live', 'sent', 'received', 'auctions', 'bids', 'done', 'dead']
      .forEach((k) => expect(acts).toContain(`'${k}'`));
    const nds = APP.match(/var TF_NEED_VIEWS = \[[\s\S]*?\];/)![0];
    ['all', 'urgent', 'matches', 'mine'].forEach((k) => expect(nds).toContain(`'${k}'`));
  });
});

describe('changing what is on screen does not rebuild the screen', () => {
  it('a view change writes the body and the switches, and nothing else', () => {
    const f = fnBody('_tfGoView');
    expect(f).toContain('_tfRenderBody();');
    expect(f).toContain('_tfSyncSwitches();');
    // the old behaviour: the whole shell, header included, for a change of tab
    expect(f).not.toContain('renderTransfersPage()');
  });

  it('the switches are class toggles, so no element is replaced', () => {
    const f = fnBody('_tfSyncSwitches');
    expect(f).toContain("classList.toggle('is-active'");
    expect(f).not.toContain('innerHTML');
  });

  it('and a mode click switches the mode without leaving the workspace', () => {
    const at = APP.indexOf("if ((el = t.closest('.sql-tab[data-tf-tab]')))");
    expect(at).toBeGreaterThan(0);
    const wire = APP.slice(at, at + 460);
    expect(wire).toContain('_tfRenderBody()');
    expect(wire).toContain('_tfSyncSwitches()');
    expect(wire).not.toContain('renderTransfersPage()');
  });
});

describe('the header is compact and premium, and the yellow is gone', () => {
  it('it names the module and the club, and states the five figures', () => {
    const f = fnBody('_tfHeaderHtml');
    expect(f).toContain('<h1>Transfers</h1>');
    // the club's own name, from the one place that reads it; never a constant
    expect(f).toContain('_tfHomeClubName()');
    expect(f).not.toContain('FC Familista');
    expect(fnBody('_tfHomeClubName')).toContain('State.club && State.club.name');
    // the figures are now stated in Lineup's own metric cards
    ["stat('Transfer budget'", "stat('Committed'", "stat('Available'",
     "stat('Active negotiations'", "stat('Shortlisted'", "stat('Live listings'",
     "stat('Active needs'"].forEach((c) => expect(f).toContain(c));
    // the destination selector is kept, compactly
    expect(f).toContain('teamSel');
  });

  it('the header band is no longer a slab of gold', () => {
    const head = CSS.slice(CSS.indexOf('.tf-head{'), CSS.indexOf('.tf-head{') + 320);
    expect(head).not.toContain('var(--tf-gold-hi)');
    expect(head).not.toContain('#8f6d13');
    expect(head).toContain('rgba(22,163,74');
  });

  it('and Transfers now carries a dark palette of its own', () => {
    const block = CSS.slice(CSS.indexOf('#pg-transfers{'), CSS.indexOf('#pg-transfers{') + 2600);
    expect(block).toContain('--tf-page:      #0a0e15');
    expect(block).toContain('--tf-gold:      #16a34a');   // Familista green as the accent
    expect(block).toContain('--tf-ink:       #e9eef6');
  });
});

describe('and the redesign could not reach Coach Market', () => {
  it('every override added for the dark skin names #pg-transfers', () => {
    // bounded to the block itself — everything after it belongs to another
    // module, and slicing to end-of-file would test that module instead
    const from = CSS.indexOf('/* ── Transfers is dark now:');
    const to = CSS.indexOf('/*', CSS.indexOf('#pg-transfers .tf-nd-when b:empty'));
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const tail = CSS.slice(from, to);
    const sels = (tail.match(/([^{}]+)\{/g) || [])
      .map((s) => s.replace(/\{$/, '').trim())
      .filter((s) => s && !s.startsWith('/*'));
    expect(sels.length).toBeGreaterThan(20);
    sels.forEach((s) => expect(s).toContain('#pg-transfers'));
  });

  it('and Coach Market keeps its own palette block untouched', () => {
    const cm = CSS.slice(CSS.indexOf('#pg-coach-market{'), CSS.indexOf('#pg-coach-market{') + 900);
    expect(cm).toContain('--tf-gold:      #10b981');
    expect(cm).toContain('--tf-page:      #0b0f16');
  });
});

describe('empty states are panels, not blank canvases', () => {
  it('the desk offers the two moves that exist from there', () => {
    const f = fnBody('_tfDeskHtml');
    expect(f).toContain('tf-empty');
    expect(f).toContain('data-tf-ws="scouting"');
    expect(f).toContain('data-tf-ws="business"');
  });

  it('and so does the assistant when it has nothing to recommend', () => {
    const f = fnBody('_tfAssistantHtml');
    expect(f).toContain('tf-empty');
    expect(f).toContain('data-tf-dview="search"');
    expect(CSS).toContain('.tf-empty{');
  });
});

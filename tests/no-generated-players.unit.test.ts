/**
 * tests/no-generated-players.unit.test.ts
 *
 * A footballer who was never a footballer must not reach the Player table.
 *
 * The Group 6 audit found the path: the Scouting tab generated twelve invented
 * players per team, confirming one pushed him into the browser's squad through
 * signPlayer, and the roster bootstrap then wrote that squad to the database as
 * real Player rows. It needed a club that had never hydrated, so it was narrow —
 * but on that path an invented footballer became a real, listable, sellable
 * player.
 *
 * The generator is gone. These tests are the guard against it coming back:
 * they read the shipped client and assert that the invented-club list, the
 * generated market and the scouting pool are not there, that the surfaces which
 * used to call them do not, and that no page and no route writes a squad for a
 * club that has not entered one.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');

// The body of a top-level `function name(...) { ... }`, by brace balance.
function bodyOf(name: string): string | null {
  const at = APP.indexOf(`\nfunction ${name}(`);
  if (at < 0) return null;
  let i = APP.indexOf('{', at), depth = 0;
  for (let j = i; j < APP.length; j++) {
    if (APP[j] === '{') depth++;
    else if (APP[j] === '}') { depth--; if (depth === 0) return APP.slice(i, j + 1); }
  }
  return null;
}

describe('the invented clubs and the generated market are gone', () => {
  it('the list of made-up club names does not exist any more', () => {
    expect(APP).not.toContain('var TF_CLUBS');
    for (const invented of ['Real Verano', 'AC Meridiano', 'Sporting Aurora', 'FC Nordvik',
                            'Riverport FC', 'Deportivo Cielo', 'Panthera FC']) {
      expect(APP).not.toContain(invented);
    }
  });

  it('the generated auction market and its invented rival bidders are gone', () => {
    expect(bodyOf('_tfMarket')).toBeNull();
    expect(APP).not.toContain('TF_AUCTION_SIZE');
  });

  it('the generated scouting pool and the credits that refreshed it are gone', () => {
    for (const dead of ['_tfScoutGenerate', '_tfScoutPool', '_tfScoutExpired',
                        '_tfSearchCost', '_tfRunSearch', 'TF_SCOUT_SIZE',
                        'TF_SEARCH_COST', 'TF_SCOUT_WINDOW_MS']) {
      expect(APP).not.toContain(dead);
    }
  });
});

describe('Scouting reads the server, not a generator', () => {
  const html = bodyOf('_tfScoutingHtml');

  it('the tab exists and is built from the discovery search', () => {
    expect(html).toBeTruthy();
    expect(APP).toContain("_tfNegApi('GET', '/discover'");
  });

  it('and it constructs no player of its own', () => {
    expect(html).not.toContain('_tfMakePlayer');
    expect(html).not.toContain('_tfScoutPool');
  });

  it('the shortlist is the server\'s, not an object in the page', () => {
    expect(APP).toContain("_tfNegApi('GET', '/shortlist')");
    expect(APP).toContain("_tfNegApi('POST', '/shortlist'");
    // the old per-context browser-only shortlist
    expect(APP).not.toContain('function _tfShort(');
  });
});

describe('a generated player cannot become a Player row', () => {
  it('the signing path refuses anything that is not a real listing', () => {
    const sign = bodyOf('_tfDoSign');
    expect(sign).toBeTruthy();
    // the branch that used to hand an invented footballer to the squad
    expect(sign).not.toContain('C.signPlayer');
    expect(sign).not.toContain('_tfSquadShape');
    expect(sign).toContain('not a real listing and cannot be signed');
  });

  it('the squad-shaped record that carried him into the roster is gone', () => {
    expect(bodyOf('_tfSquadShape')).toBeNull();
  });

  it('the page writes no squad for a club: opening one only reads its roster', () => {
    expect(APP).not.toContain('/transfer-market/bootstrap');
    expect(bodyOf('_thBootstrapPayload')).toBeNull();
    expect(bodyOf('_thPlayerPayload')).toBeNull();
  });

  it('and the route an older page may still call creates nothing', () => {
    const svc = readFileSync(join(__dirname, '..', 'src', 'transfer-market', 'transfer-market.service.ts'), 'utf8');
    const at = svc.indexOf('export async function bootstrapRoster');
    const body = svc.slice(at, svc.indexOf('\n}\n', at));
    expect(at).toBeGreaterThan(-1);
    expect(body).not.toMatch(/\.(create|createMany|upsert|update|updateMany|delete|deleteMany)\(/);
  });
});

describe('a real market player carries no invented attribute', () => {
  const lot = bodyOf('_tfLotFromServer');

  it('the lot built from a server listing invents no playstyle, ability or contract', () => {
    expect(lot).toBeTruthy();
    expect(lot).not.toContain('TF_PLAYSTYLES');
    expect(lot).not.toContain('TF_ABILITIES');
    expect(lot).toContain('lot.playstyle = null');
    expect(lot).toContain('lot.special = null');
    expect(lot).toContain('lot.contract = null');
  });

  it('and the market no longer offers a filter over an ability nobody has', () => {
    expect(APP).not.toContain('_tfSpecials');
    expect(APP).not.toContain("f.special !== 'ALL'");
    expect(APP).not.toContain('Special ability</span>');
  });

  it('a wage another club never published reads as undisclosed, not as zero', () => {
    expect(bodyOf('_tfWage')).toContain('Not disclosed');
    expect(lot).toContain('lot.wage = 0');
  });
});

describe('a listing the server never gave a deadline does not acquire one', () => {
  const lot = bodyOf('_tfLotFromServer');

  it('the lot takes the server\'s validUntil, or none at all', () => {
    expect(lot).toContain('lot.endsAt = rec.validUntil ? new Date(rec.validUntil).getTime() : null');
    // the fifteen-minute window it used to invent
    expect(lot).not.toContain('TF_LISTING_WINDOW_MS');
  });

  it('and a lot with no deadline reads as open rather than ended', () => {
    const st = bodyOf('_tfAucState');
    expect(st).toContain('p.endsAt == null');
    expect(st).toMatch(/AVAILABLE/);
  });

  it('its clock says so instead of counting down from nothing', () => {
    expect(bodyOf('_tfClockCell')).toContain('No deadline');
  });

  it('and the live tick skips it rather than marking it CLOSED', () => {
    expect(APP).toContain('if (p2.endsAt == null) continue;');
  });
});

describe('an empty market says which kind of empty it is', () => {
  it('the destination\'s signing window no longer hides listings invisibly', () => {
    const f = bodyOf('_tfPassFilters');
    expect(f).toBeTruthy();
    expect(f).not.toContain('_tfAgeRange');
  });

  it('and the empty message distinguishes "nothing listed" from "filtered out"', () => {
    const msg = bodyOf('_tfEmptyMarketMsg');
    expect(msg).toContain('No club has a player on the market');
    expect(msg).toContain('signing window');
    expect(msg).toContain('No listing matches these filters');
  });
});

describe('the header counts what the server holds, from the moment it opens', () => {
  it('needs and activity are read by the boot sync, not only by their own tabs', () => {
    const at = APP.indexOf('async function _tfSyncAll(');
    expect(at).toBeGreaterThan(-1);
    const sync = APP.slice(at, APP.indexOf('window._tfSyncAll', at));
    expect(sync).toContain('_tfNegLoadNeeds()');
    expect(sync).toContain('_tfNegLoadActivity()');
  });
});

describe('what remains of the generator is the logged-out demo, and only that', () => {
  it('its one caller is the fixture counterparty club', () => {
    const calls = APP.split('\n')
      .map((l, i) => ({ l, i }))
      .filter((r) => r.l.includes('_tfMakePlayer(') && !r.l.includes('function _tfMakePlayer'));
    expect(calls).toHaveLength(1);
    expect(calls[0].l).toContain('rival:');
  });

  it('which keeps its roster in its own store and is never a signing destination', () => {
    expect(APP).toContain('TF_LS_RIVAL');
    expect(bodyOf('_tfTeamRegistry')).not.toContain('TF_RIVAL_CLUB');
  });

  it('and the live market never returns a generated lot', () => {
    const lots = bodyOf('_tfLots');
    expect(lots).toBeTruthy();
    expect(lots).not.toContain('_tfMarket');
    expect(lots).toContain('_TF_SERVER_LOTS');
  });
});

/**
 * Events Center — the pure rules every route, the worker and the screens agree on.
 * The database half (RLS, routes, concurrency) is tests/events-center.integration.test.ts.
 */
import {
  allowedActions, bandEligible, bandLabel, CATEGORIES, CATEGORY_DEFAULTS, cleanStyles, countryKey, effectiveStatus, isExternal,
  type LifecycleFields, participantKey, playerBand, registrationOpenAt, resolveStyle, teamBand, visibleToClub, type VisibilityFields,
} from '../src/events-center/rules';
import { entrantName, minimisedName } from '../src/events-center/present';

const NOW = new Date('2026-12-14T12:00:00Z');
const h = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const ev = (over: Partial<LifecycleFields> = {}): LifecycleFields => ({
  status: 'SCHEDULED', publishedAt: h(-1), startsAt: h(48), endsAt: h(72), registrationOpensAt: null, registrationClosesAt: null, ...over,
});

describe('lifecycle as the clock sees it', () => {
  it('stored terminal states are kept; the rest follow the clock', () => {
    for (const s of ['DRAFT', 'CANCELLED', 'ARCHIVED', 'COMPLETED'] as const) expect(effectiveStatus(ev({ status: s }), NOW)).toBe(s);
    expect(effectiveStatus(ev(), NOW)).toBe('REGISTRATION_OPEN');
    expect(effectiveStatus(ev({ publishedAt: h(2) }), NOW)).toBe('SCHEDULED');          // publication still to come
    expect(effectiveStatus(ev({ registrationOpensAt: h(5) }), NOW)).toBe('SCHEDULED');  // registration not yet open
    expect(effectiveStatus(ev({ registrationClosesAt: h(-0.5) }), NOW)).toBe('SCHEDULED');
    expect(effectiveStatus(ev({ startsAt: h(-1), endsAt: h(1) }), NOW)).toBe('ACTIVE');
    expect(effectiveStatus(ev({ startsAt: h(-3), endsAt: h(-1) }), NOW)).toBe('COMPLETED');
  });

  it('registration closes at kick-off unless told otherwise, and never after the end', () => {
    expect(registrationOpenAt(ev(), NOW)).toBe(true);
    expect(registrationOpenAt(ev({ startsAt: h(-1), endsAt: h(2) }), NOW)).toBe(false);
    expect(registrationOpenAt(ev({ startsAt: h(-1), endsAt: h(2), registrationClosesAt: h(1) }), NOW)).toBe(true);
    expect(registrationOpenAt(ev({ status: 'DRAFT' }), NOW)).toBe(false);
    expect(registrationOpenAt(ev({ status: 'CANCELLED' }), NOW)).toBe(false);
  });

  it('actions follow the state: a draft is published or archived, a running event completed, a finished one archived', () => {
    expect(allowedActions(ev({ status: 'DRAFT', publishedAt: null }), NOW)).toMatchObject({ publish: true, archive: true, complete: false, results: false });
    expect(allowedActions(ev(), NOW)).toMatchObject({ publish: false, edit: true, cancel: true, complete: false, archive: false });
    expect(allowedActions(ev({ startsAt: h(-1), endsAt: h(1) }), NOW)).toMatchObject({ complete: true, results: true });
    expect(allowedActions(ev({ status: 'CANCELLED' }), NOW)).toMatchObject({ edit: false, cancel: false, archive: true });
    expect(allowedActions(ev({ status: 'ARCHIVED' }), NOW)).toMatchObject({ edit: false, cancel: false, archive: false, results: false });
  });
});

describe('visibility', () => {
  const lens = { clubId: 'c1', country: countryKey('Germany'), teamIds: ['t1', 't2'] };
  const vis = (over: Partial<VisibilityFields> = {}): VisibilityFields => ({
    scope: 'PLATFORM', ownerClubId: null, status: 'SCHEDULED', publishedAt: h(-1), visibility: 'PUBLIC', publication: 'NONE',
    targetClubIds: [], targetCountries: [], targetTeamIds: [], ...over,
  });

  it('a platform event reaches its targets by club, country (any spelling) or team, a public one everyone', () => {
    expect(visibleToClub(vis(), lens, NOW)).toBe(true);
    expect(visibleToClub(vis({ visibility: 'TARGETED', targetClubIds: ['c1'] }), lens, NOW)).toBe(true);
    expect(visibleToClub(vis({ visibility: 'TARGETED', targetCountries: [countryKey(' GERMANY ')] }), lens, NOW)).toBe(true);
    expect(visibleToClub(vis({ visibility: 'TARGETED', targetTeamIds: ['t2'] }), lens, NOW)).toBe(true);
    expect(visibleToClub(vis({ visibility: 'TARGETED', targetClubIds: ['c2'], targetCountries: ['spain'], targetTeamIds: ['t9'] }), lens, NOW)).toBe(false);
  });

  it('nothing unpublished is seen; a club event leaves its club only when external and approved', () => {
    expect(visibleToClub(vis({ status: 'DRAFT' }), lens, NOW)).toBe(false);
    expect(visibleToClub(vis({ publishedAt: h(1) }), lens, NOW)).toBe(false);
    const own = vis({ scope: 'CLUB', ownerClubId: 'c1', visibility: 'CLUB_INTERNAL' });
    expect(visibleToClub(own, lens, NOW)).toBe(true);
    expect(visibleToClub({ ...own, ownerClubId: 'c2' }, lens, NOW)).toBe(false);
    expect(visibleToClub({ ...own, ownerClubId: 'c2', visibility: 'PUBLIC', publication: 'PENDING' }, lens, NOW)).toBe(false);
    expect(visibleToClub({ ...own, ownerClubId: 'c2', visibility: 'PUBLIC', publication: 'APPROVED' }, lens, NOW)).toBe(true);
    expect(isExternal({ scope: 'CLUB', visibility: 'CLUB_INTERNAL', publication: 'APPROVED' })).toBe(false);
  });
});

describe('age bands', () => {
  it('a team\'s band is its kind; adult teams are open-aged', () => {
    expect(teamBand('ACADEMY_U13')).toBe(13);
    expect(teamBand('WOMEN_U17')).toBe(17);
    expect(teamBand('SENIOR')).toBe(99);
  });

  it('a player\'s band is whole years of age plus one, on the day the event starts', () => {
    const on = new Date('2026-12-20T00:00:00Z');
    expect(playerBand(new Date('2015-12-20T00:00:00Z'), on)).toBe(12);   // eleven today
    expect(playerBand(new Date('2015-12-21T00:00:00Z'), on)).toBe(11);   // eleven tomorrow
    expect(playerBand(new Date('1990-01-01T00:00:00Z'), on)).toBe(99);
  });

  it('eligibility and labels', () => {
    expect(bandEligible(13, 12, 16)).toBe(true);
    expect(bandEligible(11, 12, 16)).toBe(false);
    expect(bandEligible(99, 12, null)).toBe(true);
    expect(bandEligible(99, null, 18)).toBe(false);
    expect(bandLabel(12, 18)).toBe('U12 – U18');
    expect(bandLabel(14, 14)).toBe('U14');
    expect(bandLabel(8, null)).toBe('U8+');
    expect(bandLabel(null, 16)).toBe('≤ U16');
    expect(bandLabel(null, null)).toBeNull();
  });
});

describe('names and keys', () => {
  it('an entry is named by how it was entered, never by whichever relation is present', () => {
    const r = { club: { name: 'Familista FC' }, team: { name: 'U13' }, player: { firstName: 'Lena', lastName: 'Kraus' } };
    expect(entrantName({ participantType: 'CLUB', ...r })).toBe('Familista FC');
    expect(entrantName({ participantType: 'TEAM', ...r })).toBe('U13');
    expect(entrantName({ participantType: 'INDIVIDUAL', ...r })).toBe('Lena Kraus');
    expect(entrantName({ participantType: 'INDIVIDUAL', ...r }, false)).toBe('Lena K.');
    expect(minimisedName('', '')).toBe('—');
    expect(minimisedName('Rui', null)).toBe('Rui');
  });

  it('participant keys separate kinds; every category has artwork and an accent', () => {
    expect(participantKey('INDIVIDUAL', 'x')).toBe('player:x');
    expect(participantKey('TEAM', 'x')).toBe('team:x');
    expect(participantKey('CLUB', 'x')).toBe('club:x');
    for (const c of CATEGORIES) expect(CATEGORY_DEFAULTS[c]).toEqual({ accent: expect.any(String), artwork: expect.any(String) });
  });
});

describe('the look an event wears', () => {
  it('the organiser\'s choice, else the platform design, else the built-in look — each half on its own', () => {
    const builtIn = CATEGORY_DEFAULTS.TOURNAMENT;
    expect(resolveStyle('TOURNAMENT', null, null, {})).toEqual({ accent: builtIn.accent, artwork: builtIn.artwork, follows: { accent: true, artwork: true } });
    const styles = { TOURNAMENT: { accent: 'rose' as const } };
    // The platform restyled only the colour: the artwork still comes from the built-in look.
    expect(resolveStyle('TOURNAMENT', null, null, styles)).toMatchObject({ accent: 'rose', artwork: builtIn.artwork });
    // An explicit choice wins over the platform design, and is reported as not following it.
    expect(resolveStyle('TOURNAMENT', 'teal', 'sprint', styles)).toEqual({ accent: 'teal', artwork: 'sprint', follows: { accent: false, artwork: false } });
    // A stored value the platform no longer knows is not drawn; the next layer answers.
    expect(resolveStyle('TOURNAMENT', 'neon', 'unknown', styles)).toMatchObject({ accent: 'rose', artwork: builtIn.artwork, follows: { accent: true, artwork: true } });
  });

  it('a stored design keeps only known categories and values, and drops a category with nothing set', () => {
    expect(cleanStyles(null)).toEqual({});
    expect(cleanStyles([])).toEqual({});
    expect(cleanStyles({ TOURNAMENT: { accent: 'rose', artwork: 'nope' }, NOT_A_KIND: { accent: 'rose' }, TRAINING_CHALLENGE: { accent: 7 } }))
      .toEqual({ TOURNAMENT: { accent: 'rose' } });
  });
});

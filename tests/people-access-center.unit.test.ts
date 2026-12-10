/**
 * SYSTEM › People & Access — what holds without a database.
 *
 * The behaviour is proved on real PostgreSQL (people-access-center.integration.test.ts). This file pins the
 * structure that keeps it honest: every handler is behind the Owner check, every configurable policy is read by
 * the code it names, the roles view covers every club role, and nothing that leaves the audit copies a payload.
 */
import fs from 'fs';
import path from 'path';
import { MembershipRole } from '@prisma/client';
import { CLUB_ROLE_GROUPS, OPERATOR_CONSOLE_MOUNTED } from '../src/platform/people-access/roles';
import { CONFIGURABLE_POLICIES, IMMUTABLE_RULES } from '../src/platform/people-access/policies';
import { deviceLabel } from '../src/platform/people-access/shared';
import { roleChange } from '../src/platform/people-access/users';
import { SCOPED_ROLES } from '../src/platform/people-access/platform-admins';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SERVICES = ['users', 'presidents', 'platform-admins', 'roles', 'audit'].map((f) => `src/platform/people-access/${f}.ts`);

describe('every People & Access operation starts with the Owner check', () => {
  test.each(SERVICES)('%s', (file) => {
    const src = read(file);
    const fns = [...src.matchAll(/export async function (\w+)\([^)]*\)[^{]*\{\n([\s\S]*?)\n\}/g)];
    expect(fns.length).toBeGreaterThan(0);
    for (const [, name, body] of fns) {
      const first = body.split('\n').map((l) => l.trim()).find((l) => l.startsWith('await '));
      expect([name, /^await owner(Read|Write)\(actor/.test(first ?? '')]).toEqual([name, true]);
    }
  });

  test('the controller adds no route that skips a service, and every route is under /people-access', () => {
    const routes = read('src/routes/system.routes.ts').split('\n').filter((l) => l.includes('pa.'));
    expect(routes.length).toBeGreaterThanOrEqual(26);
    for (const r of routes) expect(r).toMatch(/^router\.(get|post)\('\/people-access\//);
    const ctrl = read('src/controllers/people-access.controller.ts');
    expect(ctrl).not.toMatch(/prisma\./);
  });
});

describe('policies', () => {
  test.each(CONFIGURABLE_POLICIES.map((p) => [p.key, p] as const))('%s is read by the code it names, within its bounds', (key, p) => {
    expect(read(p.enforcedBy)).toContain(`policyValue('${key}')`);
    expect(p.defaultValue).toBeGreaterThanOrEqual(p.min);
    expect(p.defaultValue).toBeLessThanOrEqual(p.max);
  });

  test('every immutable rule names a file that exists', () => {
    for (const r of IMMUTABLE_RULES) expect([r.id, fs.existsSync(path.join(ROOT, r.enforcedBy.split(' ')[0]))]).toEqual([r.id, true]);
  });
});

describe('roles', () => {
  test('the roles view lists every club role exactly once', () => {
    const listed = CLUB_ROLE_GROUPS.flatMap((g) => g.roles).sort();
    expect(listed).toEqual(Object.values(MembershipRole).sort());
  });

  test('Owner authority is never a scoped role', () => {
    expect(SCOPED_ROLES).not.toContain('PLATFORM_OWNER');
  });

  test('OPERATOR_CONSOLE_MOUNTED says what src/routes/index.ts mounts', () => {
    const index = read('src/routes/index.ts');
    const mounted = /from '\.\/admin(-dashboard)?\.routes'/.test(index);
    expect(OPERATOR_CONSOLE_MOUNTED).toBe(mounted);
  });
});

describe('nothing secret leaves', () => {
  test('a membership snapshot yields its role and active flag only', () => {
    const c = roleChange({ role: 'CLUB_ADMIN', isActive: true, tokenHash: 'x', email: 'a@b' }, { role: 'SCOUT', isActive: false, medical: 'y' });
    expect(c).toEqual({ from: 'CLUB_ADMIN', to: 'SCOUT', active: [true, false] });
  });

  test('the audit selects no payload, and no service selects a hash or a token', () => {
    const audit = read('src/platform/people-access/audit.ts');
    expect(audit).not.toMatch(/payload:\s*true/);
    for (const f of SERVICES) expect([f, /(passwordHash|tokenHash|token):\s*true/.test(read(f))]).toEqual([f, false]);
  });

  test('a device is read from the User-Agent or not at all', () => {
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1')).toBe('Safari · iOS');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0')).toBe('Firefox · Linux');
    expect(deviceLabel('curl/8.0')).toBeNull();
    expect(deviceLabel(null)).toBeNull();
  });

  // ── the SYSTEM workspace (public/system/people-center.js) ──────────────────
  describe('the workspace', () => {
    const UI = read('public/system/people-center.js');
    const CSS = read('public/system/people-center.css');
    const ROUTES = read('src/routes/system.routes.ts');

    test('every request it makes is a People & Access route on the server', () => {
      const calls = [...UI.matchAll(/(?:api|post)\('(\/[a-z-]+)/g)].map((m) => m[1]);
      expect(calls.length).toBeGreaterThan(15);
      for (const c of new Set(calls)) expect([c, ROUTES.includes(`'/people-access${c}`)]).toEqual([c, true]);
      expect(UI).toContain("window.syApi('/system/people-access' + path");
    });

    test('every change is asked through the platform dialog, and the ones that change access record a reason', () => {
      expect(UI).not.toMatch(/(?<![.\w])(alert|confirm|prompt)\(|window\.(alert|confirm|prompt)\(/);
      expect(UI).toContain("fields.push({ name: 'reason'");
      const calls = UI.split('\n').filter((l) => /\bpost\(/.test(l));
      for (const route of ['/suspend', '/reactivate', '/sessions/end', '/role', '/revoke', '/policies/', '/appoint', '/replace', '/invite']) {
        const hits = calls.filter((l) => l.includes(`'${route}`));
        expect([route, hits.length > 0]).toEqual([route, true]);
        for (const l of hits) expect([route, l.includes('reason: v.reason')]).toEqual([route, true]);
      }
      expect(UI).not.toMatch(/style="/);
    });

    test('the workspace scrolls inside itself, keeps a stable gutter, and lets a small window scroll normally', () => {
      expect(CSS).toMatch(/\.pc-body \{[^}]*overflow-y: auto; scrollbar-gutter: stable/);
      expect(CSS).toContain('@media (max-width: 980px), (max-height: 620px)');
      expect(CSS).toMatch(/@media \(pointer: coarse\)[^@]*min-height: 44px/);
      expect(CSS).toContain('@media (prefers-reduced-motion: reduce)');
      expect(read('public/system/system.js')).toContain("syncPeopleCenter()");
      expect(read('public/index.html')).toContain('/system/people-center.js?v=');
    });
  });
});

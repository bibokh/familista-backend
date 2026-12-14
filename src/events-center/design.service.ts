// Events Center — the platform's event design.
//
// The look every club's Events page draws with: for each kind of event, the banner artwork and accent its events
// wear when their organiser chose none, and the layout a club's page opens on. The Platform Owner sets it in Design
// System Control (public/design-system/events-design.js); everyone else reads it, through the events they are shown.
//
// One row (FamEventDesign, id = 1). No row means the built-in design (rules.ts CATEGORY_DEFAULTS, the list layout):
// a fresh platform needs nothing seeded. It holds no club or personal data, so it is not under row-level security;
// the write is the Owner's alone, checked here, refused and recorded otherwise, and versioned so two Owner sessions
// cannot overwrite each other unseen.
//
// Reads are cached for a few seconds per process: every list of events resolves its looks against the design, and
// the design changes a few times a year. A change made through this process is seen at once; another instance sees
// it within DESIGN_TTL_MS.

import { prisma } from '../config/database';
import { ConflictError } from '../utils/errors';
import { assertPlatformOwner } from '../platform/system.service';
import { auditWrite, type EventActor, refuse } from './support';
import {
  ACCENTS, ARTWORKS, CATEGORIES, CATEGORY_DEFAULTS, type CategoryStyles, cleanStyles, type EventLayout, LAYOUTS,
  resolveStyle,
} from './rules';
import type { DesignInput } from './schemas';

export const DESIGN_TTL_MS = 10_000;
const STALE = 'The event design was changed by someone else; reload it and try again';

export interface EventDesign {
  defaultLayout: EventLayout;
  styles: CategoryStyles;
  version: number;
  updatedAt: Date | null;
  updatedById: string | null;
}

const BUILT_IN: EventDesign = Object.freeze({ defaultLayout: 'list', styles: {}, version: 0, updatedAt: null, updatedById: null }) as EventDesign;

let cached: { at: number; value: EventDesign } | null = null;

/** The design now in force (cached briefly). A design that cannot be read is the built-in one, never an error page. */
export async function currentDesign(): Promise<EventDesign> {
  if (cached && Date.now() - cached.at < DESIGN_TTL_MS) return cached.value;
  const row = await prisma.famEventDesign.findUnique({ where: { id: 1 } });
  const value: EventDesign = row
    ? {
      defaultLayout: (LAYOUTS as readonly string[]).includes(row.defaultLayout) ? row.defaultLayout as EventLayout : 'list',
      styles: cleanStyles(row.styles), version: row.version, updatedAt: row.updatedAt, updatedById: row.updatedById,
    }
    : BUILT_IN;
  cached = { at: Date.now(), value };
  return value;
}

/** Forget the cached design (after a write, and between tests). */
export function forgetDesign(): void {
  cached = null;
}

/** The design as a page draws it: every category's resolved look, and where each half of it comes from. */
export function describeDesign(d: EventDesign) {
  return {
    defaultLayout: d.defaultLayout,
    version: d.version,
    updatedAt: d.updatedAt ? d.updatedAt.toISOString() : null,
    accents: ACCENTS,
    artworks: ARTWORKS,
    layouts: LAYOUTS,
    categories: CATEGORIES.map((c) => {
      const r = resolveStyle(c, null, null, d.styles);
      const set = d.styles[c] || {};
      return {
        category: c,
        accent: r.accent,
        artwork: r.artwork,
        builtIn: CATEGORY_DEFAULTS[c],
        source: { accent: set.accent ? 'platform' : 'built-in', artwork: set.artwork ? 'platform' : 'built-in' },
      };
    }),
  };
}

/** For any signed-in reader: a club's page reads the layout it opens on, and the Owner's room the whole design. */
export async function readDesign() {
  return describeDesign(await currentDesign());
}

/** The Owner alone changes the design; anyone else is refused, and the refusal is audited. */
export async function ownerDesignWrite(actor: EventActor): Promise<void> {
  try {
    await assertPlatformOwner({ userId: actor.userId, role: actor.role ?? null, isPlatformOwner: actor.isPlatformOwner });
  } catch (err) {
    await refuse(actor, 'design.update', { id: 'design' }, err as Error);
  }
}

/** The Owner's change. The whole design is sent with the version it was read at; a stale version is refused. */
export async function updateDesign(actor: EventActor, input: DesignInput) {
  await ownerDesignWrite(actor);
  // Keep only what differs from nothing: a category with neither half set follows its built-in look.
  const styles: CategoryStyles = cleanStyles(input.styles);
  const current = await prisma.famEventDesign.findUnique({ where: { id: 1 } });
  // The built-in design reads as version 0; the first stored design is version 1.
  if (input.version !== (current ? current.version : 0)) throw new ConflictError(STALE);
  if (!current) {
    try {
      await prisma.famEventDesign.create({ data: { id: 1, defaultLayout: input.defaultLayout, styles, version: 1, updatedById: actor.userId } });
    } catch (err) {
      // Two first saves at once: the row exists now, written by the other one.
      if ((err as { code?: string }).code === 'P2002') throw new ConflictError(STALE);
      throw err;
    }
  } else {
    const done = await prisma.famEventDesign.updateMany({
      where: { id: 1, version: current.version },
      data: { defaultLayout: input.defaultLayout, styles, version: { increment: 1 }, updatedById: actor.userId },
    });
    if (done.count === 0) throw new ConflictError(STALE);
  }
  forgetDesign();
  await auditWrite(actor, 'design.update', { id: 'design' }, { defaultLayout: input.defaultLayout, categories: Object.keys(styles) });
  return readDesign();
}

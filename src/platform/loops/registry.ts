// The Loop Registry — the one list of loops the platform has
// ─────────────────────────────────────────────────────────────────────────────
// FLEAO L2 (docs/fleao/ARCHITECTURE.md §4.1), mirroring the Agent Registry
// (agents/registry.ts). A loop manifest enters only if it validates against the
// Agent Registry it is built over (manifest.ts), only once per id, and is frozen
// on the way in, so what the registry holds is exactly what was reviewed.
//
// The registry is a value, not a service: no database, no network, no clock.
// Its digest commits to every loop and to the Agent Registry's own digest, so a
// run can record the security context it started under and halt with
// CONTEXT_CHANGED when either changes (ARCHITECTURE §4.3). It starts nothing.

import { deepFreeze, type AgentRegistry } from '../agents/registry';
import { digestOf, sha256 } from '../agents/trace-chain';
import { LoopManifestError, stepOrder, validateLoopManifest, type LoopDomain, type LoopManifest } from './manifest';
import type { AgentScope } from '../agents/manifest';

export type RegisteredLoop = Readonly<LoopManifest> & {
  readonly digest: string;
  /** The steps in the order a run takes them. */
  readonly order: readonly string[];
};

export class LoopRegistry {
  private readonly entries = new Map<string, RegisteredLoop>();

  constructor(readonly agents: AgentRegistry) {}

  /** Validate, copy, freeze and keep a manifest; refuse it with every reason otherwise. */
  register(manifest: LoopManifest): RegisteredLoop {
    const issues = validateLoopManifest(manifest, this.agents);
    if (typeof manifest.id === 'string' && this.entries.has(manifest.id)) {
      issues.push({ code: 'LOOP_ID_DUPLICATE', message: `"${manifest.id}" is already registered` });
    }
    if (issues.length > 0) throw new LoopManifestError(String(manifest.id), issues);
    const copy = JSON.parse(JSON.stringify(manifest)) as LoopManifest;
    const entry = deepFreeze({ ...copy, digest: digestOf(copy), order: stepOrder(copy.steps).order });
    this.entries.set(entry.id, entry);
    return entry;
  }

  get(id: string): RegisteredLoop | undefined { return this.entries.get(id); }

  /** Every loop, ordered by id. */
  list(): RegisteredLoop[] { return [...this.entries.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); }

  byDomain(domain: LoopDomain): RegisteredLoop[] { return this.list().filter((l) => l.domain === domain); }
  byScope(scope: AgentScope): RegisteredLoop[] { return this.list().filter((l) => l.scope === scope); }

  get size(): number { return this.entries.size; }

  /** One hash over every loop and the Agent Registry beneath them, independent of registration order. */
  digest(): string {
    return sha256([`agents:${this.agents.digest()}`, ...this.list().map((l) => `${l.id}@${l.version}:${l.digest}`)].join('\n'));
  }
}

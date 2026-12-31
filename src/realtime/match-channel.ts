// Familista — Realtime match channel (Phase C)
// ─────────────────────────────────────────────────────────────────────────
// In-process pub/sub for match events. The "topic" is the matchId.
// Subscribers register a callback; publishers fan out events to every
// subscriber on that match.
//
// This is intentionally a thin abstraction. In Phase D we swap the impl
// behind the same publish()/subscribe() facade for a Redis or NATS adapter
// — no other code in the codebase needs to change.

import type { LineupRule } from '../security/match-lineup';

export type MatchChannelEvent =
  | { kind: 'TIMELINE_ADDED';      matchId: string; clubId: string; payload: unknown }
  | { kind: 'TIMELINE_EDITED';     matchId: string; clubId: string; payload: unknown }
  | { kind: 'TIMELINE_DELETED';    matchId: string; clubId: string; payload: unknown }
  | { kind: 'STATUS_CHANGED';      matchId: string; clubId: string; payload: unknown }
  | { kind: 'LINEUP_SET';          matchId: string; clubId: string; payload: unknown }
  | { kind: 'SNAPSHOT_TAKEN';      matchId: string; clubId: string; payload: unknown }
  | { kind: 'SCORE_CHANGED';       matchId: string; clubId: string; payload: unknown }
  | { kind: 'AI_INSIGHT';          matchId: string; clubId: string; payload: unknown }
  // Phase E — realtime tactical twin + AI ops
  | { kind: 'RULES_ALERT';         matchId: string; clubId: string; payload: unknown }
  | { kind: 'AI_RECOMMENDATION';   matchId: string; clubId: string; payload: unknown }
  | { kind: 'AI_REPORT';           matchId: string; clubId: string; payload: unknown }
  // `lineups` says whose lineups are in the payload; it is read on the way out and not sent (match-lineup.ts).
  | { kind: 'LIVE_STATE_UPDATE';   matchId: string; clubId: string; payload: unknown; lineups?: LineupRule }
  | { kind: 'DEVICE_STATUS';       matchId: string; clubId: string; payload: unknown }
  | { kind: 'BIG_DATA_PUBLISH';    matchId: string; clubId: string; payload: unknown }
  // Phase 16 — live intelligence push (computed bundle → WS clients)
  | { kind: 'INTEL_UPDATE';        matchId: string; clubId: string; payload: unknown; lineups?: LineupRule }
  // Phase 16 — sensor possession tick (high-frequency, throttled by intel-broadcaster)
  | { kind: 'POSSESSION_TICK';     matchId: string; clubId: string; payload: unknown };

type Subscriber = (event: MatchChannelEvent) => void;

/**
 * A training session's live telemetry travels on the same channel, on a topic
 * of its own. The prefix cannot collide with a match id (a UUID), and the
 * event's `matchId` field carries the topic, as it does for a match.
 */
export const TRAINING_TOPIC_PREFIX = 'training:';
export function trainingTopic(trainingSessionId: string): string { return TRAINING_TOPIC_PREFIX + trainingSessionId; }
export function isTrainingTopic(topic: string): boolean { return topic.startsWith(TRAINING_TOPIC_PREFIX); }

// matchId -> set of subscribers
const subscribers: Map<string, Set<Subscriber>> = new Map();

// Global subscribers — receive every event regardless of matchId.
// Used by intel-broadcaster to intercept all significant match events.
const globalSubscribers: Set<Subscriber> = new Set();

export function subscribe(matchId: string, fn: Subscriber): () => void {
  let set = subscribers.get(matchId);
  if (!set) {
    set = new Set();
    subscribers.set(matchId, set);
  }
  set.add(fn);
  return () => {
    const cur = subscribers.get(matchId);
    if (!cur) return;
    cur.delete(fn);
    if (cur.size === 0) subscribers.delete(matchId);
  };
}

export function subscribeAll(fn: Subscriber): () => void {
  globalSubscribers.add(fn);
  return () => globalSubscribers.delete(fn);
}

// Phase D, arriving: the facade below is unchanged, and the Redis adapter this
// header promised is `infra/channel-bridge.ts`. It injects itself here rather
// than being imported, so this module keeps no dependency on the transport.
type RemotePublisher = (event: MatchChannelEvent) => void;
let remotePublish: RemotePublisher | null = null;
export function setRemotePublisher(fn: RemotePublisher | null): void { remotePublish = fn; }

function deliver(event: MatchChannelEvent): void {
  const set = subscribers.get(event.matchId);
  // Fan out to match-scoped subscribers — never let one exception poison the rest.
  if (set && set.size > 0) {
    for (const fn of set) {
      try { fn(event); } catch (_err) { /* swallow */ }
    }
  }
  // Fan out to global subscribers (intel-broadcaster et al.)
  for (const fn of globalSubscribers) {
    try { fn(event); } catch (_err) { /* swallow */ }
  }
}

export function publish(event: MatchChannelEvent): void {
  deliver(event);
  // And to the sockets held by the other processes, which subscribe to the same
  // match but are not reachable from this one's `subscribers` map.
  remotePublish?.(event);
}

/**
 * Deliver an event raised on another process. Local subscribers only — never
 * re-published, or the processes would bounce it between them.
 *
 * Note what this does NOT do: it does not reach `globalSubscribers` differently
 * from a local publish. The intel broadcaster is a global subscriber and it runs
 * in exactly one process (it holds the worker lease), so it sees each event once
 * — here if it is the leader, nowhere if it is not.
 */
export function deliverRemote(event: MatchChannelEvent): void {
  deliver(event);
}

export function subscriberCount(matchId?: string): number {
  if (matchId) return subscribers.get(matchId)?.size ?? 0;
  let n = 0;
  for (const s of subscribers.values()) n += s.size;
  return n;
}

// Inspect (used by realtime metrics / health endpoint)
export function snapshot() {
  const out: Record<string, number> = {};
  for (const [k, v] of subscribers.entries()) out[k] = v.size;
  return out;
}

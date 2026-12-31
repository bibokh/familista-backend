// Familista — Biometric telemetry on the way out
// ─────────────────────────────────────────────────────────────────────────
// Who may read a heart rate, an ECG trace, a biochemical reading, or a figure
// computed from one, wherever it leaves the platform: the live match channel
// (WebSocket and SSE), the tactical state, the fusion frame, the match brain,
// replay, the raw packet list and the predictions computed from them.
//
// This file decides nothing new. It applies two policies that already exist,
// each to its own records:
//
//   - Telemetry (a sensor reading, or a value computed from one) follows the
//     field registry: `SensorPacket.payload.bpm|ecg|lactateMmol` are BIOMETRIC
//     and readable by the MEDIC roles (sensitive-fields.ts).
//   - AI records (alerts, recommendations, reports) follow the AI read policy
//     (ai-read-policy.ts): a record a role may not read in full is withheld.
//
// A value withheld from a reader becomes `null` where the contract has a field
// for it, with `biometricsWithheld: true` beside it, so the screen can say
// "restricted" instead of drawing a measured zero or a made-up level. Nothing
// is ever replaced by an estimate.

import type { UserRole } from '@prisma/client';
import { withLineups, withoutPlayerLoad, type LiveIntelligenceBundle } from '../live-intelligence/live-intelligence.service';
import type { ClubReader } from './club-roles';
import { presentPicture, sightOf, type LineupRule } from './match-lineup';
import { roleCanRead } from './sensitive-fields';
import { presentAlert, presentMatchEvent, tierFor, tierOf } from './ai-read-policy';
import type { AIReadTier } from './ai-read-policy';

type Row = Record<string, unknown>;

/** Packet kinds whose payload is itself a biometric reading. */
export const BIOMETRIC_PACKET_KINDS: ReadonlySet<string> = new Set(['ECG', 'HEART_RATE', 'HEALTH_BUNDLE']);

/**
 * Keys that hold a biometric reading, or a value computed from one, in any
 * payload the platform emits. `tai` and `bli` fold heart rate in; the
 * predictive components name it outright. A biometric packet kind used as a
 * key (a per-kind packet count) goes too.
 */
export const BIOMETRIC_KEYS: ReadonlySet<string> = new Set([
  // a count or a map keyed by a biometric packet kind
  ...BIOMETRIC_PACKET_KINDS,
  // readings
  'bpm', 'ecg', 'hr', 'hrv', 'heartRate', 'heartRateAvg', 'heartRateMax', 'rrIntervalMs',
  'lactate', 'lactateMmol', 'cortisol', 'cortisolNgMl', 'glucose', 'glucoseMgDl',
  'hydration', 'hydrationPct', 'patchTemperature', 'spo2',
  // derived from a reading
  'tai', 'bli', 'hrStressIntegral', 'injuryRiskP', 'biochemFatigueDelta',
  'hrDrift', 'meanHr', 'samplesHr',
]);

/** Prediction kinds computed from medical status or heart rate (intel/predictive.service.ts). */
export const MEDICAL_PREDICTION_KINDS: readonly string[] = Object.freeze(['INJURY_RISK', 'FATIGUE_TRAJECTORY']);

const REGISTERED_BIOMETRIC_FIELDS = ['SensorPacket.payload.bpm', 'SensorPacket.payload.ecg', 'SensorPacket.payload.lactateMmol'];

/** Whether `role` may read biometric telemetry: every registered biometric field, per the field registry. */
export function mayReadBiometrics(role: string | null | undefined): boolean {
  return REGISTERED_BIOMETRIC_FIELDS.every((f) => roleCanRead(f, role));
}

function holdsBiometricKey(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== 'object' || depth > 12) return false;
  if (Array.isArray(value)) return value.some((v) => holdsBiometricKey(v, depth + 1));
  for (const [k, v] of Object.entries(value as Row)) {
    if (BIOMETRIC_KEYS.has(k)) return true;
    if (holdsBiometricKey(v, depth + 1)) return true;
  }
  return false;
}

function strip(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object' || depth > 12) return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((v) => strip(v, depth + 1));
  const out: Row = {};
  for (const [k, v] of Object.entries(value as Row)) {
    if (BIOMETRIC_KEYS.has(k)) continue;
    out[k] = strip(v, depth + 1);
  }
  return out;
}

/** `value` without any biometric key, at any depth. The same reference when there was nothing to remove. */
export function withoutBiometrics<T>(value: T): T {
  return holdsBiometricKey(value, 0) ? (strip(value, 0) as T) : value;
}

// ── Tactical state ──────────────────────────────────────────────────────────

interface LiveAlertLike { id: string; kind: string; agent?: string | null; healthContent?: boolean }
interface PlayerLike { hr?: number | null; tai?: number | null; alert?: string | null }
interface StateLike { players?: PlayerLike[]; openAlerts?: LiveAlertLike[] }

/**
 * The tier at which a reader may see one open alert carried in a live state.
 * The state is computed once for every reader, so it carries what the AI
 * policy needs (agent, kind, and whether the payload held health data); an
 * older frame that predates those fields is judged on its kind alone and its
 * payload is assumed to hold health data.
 */
function liveAlertTier(role: string | null | undefined, a: LiveAlertLike): AIReadTier {
  const tier = tierOf({ userId: '', clubId: null, role }, 'alert', { agent: a.agent ?? null, kind: a.kind });
  if (tier === 'FULL' && a.healthContent !== false && tierFor(role, 'MEDICAL') !== 'FULL') return 'SUMMARY';
  return tier;
}

/**
 * A tactical state (or anything spread from one, like the match brain) as
 * `role` may see it. Players keep position, speed and sprint; heart rate, TAI
 * and the alert level computed from them become null for a role that may not
 * read biometrics. Open alerts follow the AI policy: only those the role may
 * read in full are kept, as on the live channel.
 */
export function presentTacticalState<S extends StateLike>(role: string | null | undefined, state: S): S {
  if (!state || typeof state !== 'object') return state;
  const out = { ...state } as S & { biometricsWithheld?: true };
  if (Array.isArray(state.openAlerts)) {
    out.openAlerts = state.openAlerts.filter((a) => liveAlertTier(role, a) === 'FULL');
  }
  if (!mayReadBiometrics(role)) {
    const shown = withoutBiometrics(out);
    // The contract keeps the fields, so the screen says "withheld", not "absent".
    if (Array.isArray(state.players)) {
      shown.players = state.players.map((p) => ({ ...withoutBiometrics(p), hr: null, tai: null, alert: null }));
    }
    shown.biometricsWithheld = true;
    return shown;
  }
  return out;
}

// ── The live match channel ──────────────────────────────────────────────────

interface ChannelEventLike { kind: string; payload: unknown }

/** What a subscriber is for the team whose channel this is. */
export interface LiveView {
  role: UserRole | null | undefined;
  /** Whether they work with the players' load: the technical and the medical staff (`PERFORMANCE_ROLES`). */
  readsLoad: boolean;
  /** Who they are, for what depends on whose lineup it is (match-lineup.ts). Nobody: no lineup before kick-off, and no notes. */
  reader?: ClubReader;
}

const BIG_DATA_AI_TYPES: Readonly<Record<string, 'alert' | 'recommendation'>> = Object.freeze({
  AI_ALERT: 'alert', AI_RECOMMENDATION: 'recommendation',
});

function packetKindOf(payload: Row): string | null {
  const packet = payload.packet as Row | undefined;
  const k = packet && typeof packet === 'object' ? packet.kind : payload.kind;
  return typeof k === 'string' ? k : null;
}

/** A bundle and a state are computed once for everybody and say whose lineups are in them; one that does not say shows none. */
function withLineupsFor<E extends ChannelEventLike>(reader: ClubReader, event: E): E {
  if (!event.payload || (event.kind !== 'INTEL_UPDATE' && event.kind !== 'LIVE_STATE_UPDATE')) return event;
  const { lineups, ...sent } = event as E & { lineups?: LineupRule };
  const sight = sightOf(reader, lineups);
  const payload = event.kind === 'INTEL_UPDATE' ? withLineups(event.payload as LiveIntelligenceBundle, sight) : presentPicture(sight, event.payload);
  return { ...sent, payload } as unknown as E;
}

/**
 * One live-channel event as this subscriber may see it, or null when
 * the event is withheld. Applied per subscriber by the match WebSocket and the
 * match SSE stream.
 *
 *   - AI events (RULES_ALERT, AI_RECOMMENDATION, AI_REPORT) and an AI record
 *     relayed by the big-data publisher: the AI read policy, FULL or nothing.
 *   - A biometric packet (ECG, HEART_RATE, HEALTH_BUNDLE), whether announced
 *     as a sensor insight or relayed raw by the big-data publisher: withheld.
 *   - A batch summary: the biometric kinds leave the counts.
 *   - A state update: presentPicture and presentTacticalState.
 *   - The live intelligence bundle: with the lineups this subscriber sees, and
 *     without the players' load.
 *   - Anything else: biometric keys removed, at any depth.
 */
export function presentLiveEvent<E extends ChannelEventLike>({ role, readsLoad, reader }: LiveView, published: E): E | null {
  const event = withLineupsFor(reader, published);
  const visible = presentMatchEvent(role, event);
  if (!visible) return null;
  const p = (visible.payload && typeof visible.payload === 'object' ? visible.payload : null) as Row | null;

  if (visible.kind === 'BIG_DATA_PUBLISH' && p) {
    const aiType = BIG_DATA_AI_TYPES[String(p.type)];
    if (aiType) {
      const inner = (p.payload && typeof p.payload === 'object' ? p.payload : {}) as Row;
      if (tierOf({ userId: '', clubId: null, role }, aiType, inner) !== 'FULL') return null;
    }
  }
  if (visible.kind === 'LIVE_STATE_UPDATE' && p) {
    return { ...visible, payload: presentTacticalState(role, p as StateLike) };
  }
  if (visible.kind === 'INTEL_UPDATE' && p && !readsLoad) {
    return { ...visible, payload: withoutPlayerLoad(p as unknown as LiveIntelligenceBundle) };
  }
  if (mayReadBiometrics(role) || !p) return visible;

  if (visible.kind === 'AI_INSIGHT' && p.what === 'SENSOR_PACKET' && BIOMETRIC_PACKET_KINDS.has(String(p.sensorKind))) return null;
  if (visible.kind === 'AI_INSIGHT' && p.what === 'SENSOR_BATCH' && p.counts && typeof p.counts === 'object') {
    const counts: Record<string, number> = {};
    let n = 0;
    for (const [k, v] of Object.entries(p.counts as Record<string, number>)) {
      if (BIOMETRIC_PACKET_KINDS.has(k)) continue;
      counts[k] = v; n += typeof v === 'number' ? v : 0;
    }
    if (n === 0) return null;
    return { ...visible, payload: { ...p, n, counts } };
  }
  if (visible.kind === 'BIG_DATA_PUBLISH') {
    const inner = (p.payload && typeof p.payload === 'object' ? p.payload : null) as Row | null;
    const kind = inner ? packetKindOf(inner) : null;
    if ((p.type === 'SENSOR_PACKET' || p.type === 'FUSION_PACKET') && (kind === null || BIOMETRIC_PACKET_KINDS.has(kind))) return null;
  }
  return withoutBiometrics(visible);
}

// ── Records read back ───────────────────────────────────────────────────────

/**
 * Raw sensor packets as `role` may see them: a biometric packet is left out
 * entirely, and any other packet loses biometric keys from its payload.
 */
export function presentSensorPackets<P extends { kind: string; payload: unknown }>(role: string | null | undefined, packets: P[]): P[] {
  if (mayReadBiometrics(role)) return packets;
  return packets.filter((p) => !BIOMETRIC_PACKET_KINDS.has(String(p.kind))).map((p) => withoutBiometrics(p));
}

/** An AI alert row in a replay: the AI read policy, as the alert list applies it. */
export function presentReplayAlert(role: string | null | undefined, row: Row): { tier: AIReadTier; payload: Row | null } {
  const tier = tierOf({ userId: '', clubId: null, role }, 'alert', row);
  if (tier === 'NONE') return { tier, payload: null };
  if (tier === 'SUMMARY') return { tier, payload: presentAlert(row, 'SUMMARY') };
  return { tier, payload: { kind: row.kind, severity: row.severity, title: row.title, message: row.message, status: row.status, playerId: row.playerId } };
}

/** The prediction kinds `role` may list (a closed set; the rest are medical or biometric). */
export function readablePredictionKinds<K extends string>(role: string | null | undefined, all: readonly K[]): K[] {
  return mayReadBiometrics(role) ? [...all] : all.filter((k) => !MEDICAL_PREDICTION_KINDS.includes(k));
}

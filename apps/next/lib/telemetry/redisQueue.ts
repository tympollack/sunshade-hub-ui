import { randomUUID } from 'node:crypto';
import { validAnalyticsEvent, type ValidatedTelemetryEvent } from './validation';

export const TELEMETRY_EVENTS_QUEUE = 'telemetry_events_queue';
export const TELEMETRY_EVENTS_INFLIGHT_INDEX = 'telemetry_events_queue:inflight';
export const TELEMETRY_EVENTS_INFLIGHT_PREFIX = 'telemetry_events_queue:inflight:';
export const TELEMETRY_EVENTS_REQUEUED_PREFIX = 'telemetry_events_queue:requeued:';
const REDIS_REQUEUE_RECEIPT_TTL_SECS = 3600;

export interface TelemetryRedisClient {
  eval(script: string, keys: string[], args: unknown[]): Promise<unknown>;
  rpush(key: string, ...elements: string[]): Promise<number>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  llen(key: string): Promise<number>;
}

export interface BufferedTelemetryEntry {
  deliveryId: string;
  event: ValidatedTelemetryEvent;
}

export interface ClaimedTelemetryEntry extends BufferedTelemetryEntry {
  rawEndOffset: number;
}

export interface RedisClaim {
  claimId: string;
  rawCount: number;
  entries: ClaimedTelemetryEntry[];
}

// Idempotently claim pending & expired in-flight items under claimId. If claimId
// already owns an active claim (e.g., Upstash HTTP retry), return its existing
// list without touching stale or newly arrived pending items.
export const REDIS_CLAIM_SCRIPT = `
  local existingScore = redis.call("ZSCORE", KEYS[2], ARGV[1])
  if existingScore then
    return redis.call("LRANGE", KEYS[3], 0, -1)
  end
  local staleIds = redis.call("ZRANGEBYSCORE", KEYS[2], "-inf", ARGV[3])
  local items = {}
  for _, oldId in ipairs(staleIds) do
    local oldKey = ARGV[4] .. oldId
    local oldItems = redis.call("LRANGE", oldKey, 0, -1)
    for _, v in ipairs(oldItems) do
      table.insert(items, v)
    end
    redis.call("DEL", oldKey)
    redis.call("ZREM", KEYS[2], oldId)
  end
  local pending = redis.call("LRANGE", KEYS[1], 0, -1)
  if #pending > 0 then
    redis.call("DEL", KEYS[1])
    for _, v in ipairs(pending) do
      table.insert(items, v)
    end
  end
  if #items == 0 then
    return {}
  end
  for i = 1, #items, 500 do
    local last = math.min(i + 499, #items)
    redis.call("RPUSH", KEYS[3], unpack(items, i, last))
  end
  redis.call("ZADD", KEYS[2], ARGV[2], ARGV[1])
  return items
`;

// Trim an active claim down to targetRemainingLen (idempotent on retry) and
// refresh its lease timestamp after each committed RPC chunk.
export const REDIS_ADVANCE_CLAIM_SCRIPT = `
  local active = redis.call("ZSCORE", KEYS[1], ARGV[1])
  if not active then
    return 0
  end
  local targetLen = tonumber(ARGV[2])
  if not targetLen or targetLen <= 0 then
    redis.call("DEL", KEYS[2])
    redis.call("ZREM", KEYS[1], ARGV[1])
    return 1
  end
  local currentLen = redis.call("LLEN", KEYS[2])
  if currentLen > targetLen then
    redis.call("LTRIM", KEYS[2], -targetLen, -1)
  end
  redis.call("ZADD", KEYS[1], ARGV[3], ARGV[1])
  return 1
`;

export const REDIS_ACK_SCRIPT = `
  redis.call("DEL", KEYS[2])
  return redis.call("ZREM", KEYS[1], ARGV[1])
`;

// Requeue only if this worker still owns the claim (ZSCORE exists), recording a
// short-lived receipt key so Upstash retries return { 1, len } idempotently
// instead of misreading the committed requeue as stale reclamation.
export const REDIS_REQUEUE_SCRIPT = `
  if redis.call("EXISTS", KEYS[4]) == 1 then
    return { 1, redis.call("LLEN", KEYS[1]) }
  end
  local active = redis.call("ZSCORE", KEYS[2], ARGV[1])
  if not active then
    return { 0, redis.call("LLEN", KEYS[1]) }
  end
  redis.call("DEL", KEYS[3])
  redis.call("ZREM", KEYS[2], ARGV[1])
  for i = #ARGV, 4, -1 do
    redis.call("LPUSH", KEYS[1], ARGV[i])
  end
  local maxLen = tonumber(ARGV[2])
  local len = redis.call("LLEN", KEYS[1])
  if maxLen and len > maxLen then
    redis.call("LTRIM", KEYS[1], -maxLen, -1)
    len = maxLen
  end
  redis.call("SET", KEYS[4], "1", "EX", tonumber(ARGV[3]) or 3600)
  return { 1, len }
`;

export const REDIS_COUNT_SCRIPT = `
  local total = redis.call("LLEN", KEYS[1])
  local ids = redis.call("ZRANGE", KEYS[2], 0, -1)
  for _, id in ipairs(ids) do
    total = total + redis.call("LLEN", ARGV[1] .. id)
  end
  return total
`;

function parseCandidateEntry(candidate: unknown): BufferedTelemetryEntry | null {
  if (!candidate || typeof candidate !== 'object') return null;
  const record = candidate as Record<string, unknown>;
  if (typeof record.deliveryId === 'string' && record.deliveryId.trim().length > 0 && 'event' in record) {
    return validAnalyticsEvent(record.event)
      ? { deliveryId: record.deliveryId, event: record.event }
      : null;
  }
  return validAnalyticsEvent(candidate)
    ? { deliveryId: randomUUID(), event: candidate }
    : null;
}

/**
 * Parses and validates a buffered telemetry entry, accepting both serialized
 * JSON strings and objects already decoded by the Upstash REST Redis client.
 */
export function parseStoredTelemetryEntry(item: unknown): BufferedTelemetryEntry | null {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parseCandidateEntry(parsed);
    } catch {
      return null;
    }
  }
  return parseCandidateEntry(item);
}

/**
 * Parses and validates a buffered telemetry event, accepting both serialized
 * JSON strings and objects already decoded by the Upstash REST Redis client.
 */
export function parseStoredTelemetryEvent(item: unknown): ValidatedTelemetryEvent | null {
  return parseStoredTelemetryEntry(item)?.event ?? null;
}

export function serializeStoredEntry(entry: BufferedTelemetryEntry): string {
  return JSON.stringify({ deliveryId: entry.deliveryId, event: entry.event });
}

export function dedupeBufferedEntries<T extends BufferedTelemetryEntry>(entries: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const entry of entries) {
    if (seen.has(entry.deliveryId)) continue;
    seen.add(entry.deliveryId);
    unique.push(entry);
  }
  return unique;
}

export function combineAndDedupeSources(
  redisEntries: ClaimedTelemetryEntry[],
  localEntries: BufferedTelemetryEntry[],
  incomingEvents: ValidatedTelemetryEvent[]
): {
  combined: BufferedTelemetryEntry[];
  dedupedRedisCount: number;
  dedupedLocalCount: number;
} {
  const seen = new Set<string>(redisEntries.map((entry) => entry.deliveryId));
  const dedupedLocal: BufferedTelemetryEntry[] = [];
  for (const entry of localEntries) {
    if (seen.has(entry.deliveryId)) continue;
    seen.add(entry.deliveryId);
    dedupedLocal.push(entry);
  }

  const dedupedIncoming: BufferedTelemetryEntry[] = [];
  for (const event of incomingEvents) {
    const entry: BufferedTelemetryEntry = { deliveryId: randomUUID(), event };
    seen.add(entry.deliveryId);
    dedupedIncoming.push(entry);
  }

  return {
    combined: [...redisEntries, ...dedupedLocal, ...dedupedIncoming],
    dedupedRedisCount: redisEntries.length,
    dedupedLocalCount: dedupedLocal.length,
  };
}

export function boundEntries(
  entries: BufferedTelemetryEntry[],
  maxEvents: number,
  maxBytes: number
): BufferedTelemetryEntry[] {
  const sliced = entries.length > maxEvents ? entries.slice(entries.length - maxEvents) : entries;
  const kept: BufferedTelemetryEntry[] = [];
  let totalBytes = 0;

  for (let i = sliced.length - 1; i >= 0; i -= 1) {
    const item = sliced[i];
    const itemBytes = Buffer.byteLength(serializeStoredEntry(item), 'utf8') + 1;
    if (totalBytes + itemBytes > maxBytes) break;
    totalBytes += itemBytes;
    kept.push(item);
  }

  return kept.reverse();
}

export async function countRedisQueue(redis: TelemetryRedisClient): Promise<number> {
  const raw: unknown = await redis.eval(
    REDIS_COUNT_SCRIPT,
    [TELEMETRY_EVENTS_QUEUE, TELEMETRY_EVENTS_INFLIGHT_INDEX],
    [TELEMETRY_EVENTS_INFLIGHT_PREFIX]
  );
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  return redis.llen(TELEMETRY_EVENTS_QUEUE);
}

export async function pushRedisQueue(
  redis: TelemetryRedisClient,
  entries: BufferedTelemetryEntry[],
  maxBufferedEvents: number,
  maxBufferedBytes: number
): Promise<number> {
  const bounded = boundEntries(dedupeBufferedEntries(entries), maxBufferedEvents, maxBufferedBytes);
  if (bounded.length === 0) return countRedisQueue(redis);
  const serialized = bounded.map(serializeStoredEntry);
  const len = await redis.rpush(TELEMETRY_EVENTS_QUEUE, ...serialized);
  if (len > maxBufferedEvents) {
    await redis.ltrim(TELEMETRY_EVENTS_QUEUE, -maxBufferedEvents, -1);
    return maxBufferedEvents;
  }
  return len;
}

export async function ackRedisClaim(redis: TelemetryRedisClient, claimId: string): Promise<void> {
  await redis.eval(
    REDIS_ACK_SCRIPT,
    [TELEMETRY_EVENTS_INFLIGHT_INDEX, `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`],
    [claimId]
  );
}

export async function ackRedisBestEffort(redis: TelemetryRedisClient, claimId: string): Promise<void> {
  try {
    await ackRedisClaim(redis, claimId);
  } catch {
    try {
      await ackRedisClaim(redis, claimId);
    } catch {
      // Ignore after retry since Supabase persistence already succeeded
    }
  }
}

export async function advanceRedisClaim(
  redis: TelemetryRedisClient,
  claimId: string,
  targetRemainingRaw: number,
  nowMs: number
): Promise<boolean> {
  const raw: unknown = await redis.eval(
    REDIS_ADVANCE_CLAIM_SCRIPT,
    [TELEMETRY_EVENTS_INFLIGHT_INDEX, `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`],
    [claimId, String(Math.max(0, targetRemainingRaw)), String(nowMs)]
  );
  return Number(raw) === 1;
}

export async function claimRedisQueue(
  redis: TelemetryRedisClient,
  nowMs: number,
  claimStaleMs: number,
  claimId: string = randomUUID()
): Promise<RedisClaim | null> {
  const inflightKey = `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`;
  const raw: unknown = await redis.eval(
    REDIS_CLAIM_SCRIPT,
    [TELEMETRY_EVENTS_QUEUE, TELEMETRY_EVENTS_INFLIGHT_INDEX, inflightKey],
    [claimId, String(nowMs), String(nowMs - claimStaleMs), TELEMETRY_EVENTS_INFLIGHT_PREFIX]
  );
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }

  const byId = new Map<string, ClaimedTelemetryEntry>();
  const entries: ClaimedTelemetryEntry[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const parsed = parseStoredTelemetryEntry(raw[idx]);
    if (!parsed) continue;
    const rawEndOffset = idx + 1;
    const existing = byId.get(parsed.deliveryId);
    if (existing) {
      existing.rawEndOffset = rawEndOffset;
    } else {
      const entry: ClaimedTelemetryEntry = { ...parsed, rawEndOffset };
      byId.set(parsed.deliveryId, entry);
      entries.push(entry);
    }
  }

  if (entries.length === 0) {
    await ackRedisBestEffort(redis, claimId);
    return null;
  }
  return { claimId, rawCount: raw.length, entries };
}

export async function requeueRedisClaim(
  redis: TelemetryRedisClient,
  claimId: string,
  remaining: BufferedTelemetryEntry[],
  maxBufferedEvents: number,
  maxBufferedBytes: number
): Promise<{ requeued: boolean; bufferedCount: number }> {
  const bounded = boundEntries(dedupeBufferedEntries(remaining), maxBufferedEvents, maxBufferedBytes);
  const serialized = bounded.map(serializeStoredEntry);
  const raw: unknown = await redis.eval(
    REDIS_REQUEUE_SCRIPT,
    [
      TELEMETRY_EVENTS_QUEUE,
      TELEMETRY_EVENTS_INFLIGHT_INDEX,
      `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`,
      `${TELEMETRY_EVENTS_REQUEUED_PREFIX}${claimId}`,
    ],
    [claimId, String(maxBufferedEvents), String(REDIS_REQUEUE_RECEIPT_TTL_SECS), ...serialized]
  );
  if (Array.isArray(raw)) {
    const requeued = Number(raw[0]) === 1;
    const len = Number(raw[1]);
    return {
      requeued,
      bufferedCount: Number.isFinite(len) ? len : await countRedisQueue(redis),
    };
  }
  return { requeued: true, bufferedCount: await countRedisQueue(redis) };
}

export async function persistUnsentToRedis(
  redis: TelemetryRedisClient,
  claim: RedisClaim | null,
  sentCount: number,
  combined: BufferedTelemetryEntry[],
  nonRedisStartIndex: number,
  maxBufferedEvents: number,
  maxBufferedBytes: number
): Promise<number> {
  const remaining = combined.slice(sentCount);
  if (!claim) {
    return pushRedisQueue(redis, remaining, maxBufferedEvents, maxBufferedBytes);
  }
  const { requeued, bufferedCount } = await requeueRedisClaim(
    redis,
    claim.claimId,
    remaining,
    maxBufferedEvents,
    maxBufferedBytes
  );
  if (requeued) {
    return bufferedCount;
  }
  const nonRedisUnsent = combined.slice(Math.max(sentCount, nonRedisStartIndex));
  if (nonRedisUnsent.length > 0) {
    return pushRedisQueue(redis, nonRedisUnsent, maxBufferedEvents, maxBufferedBytes);
  }
  return countRedisQueue(redis);
}

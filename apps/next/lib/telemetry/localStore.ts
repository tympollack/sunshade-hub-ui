import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validAnalyticsEvent, type ValidatedTelemetryEvent } from './validation';

export const TELEMETRY_EVENTS_QUEUE = 'telemetry_events_queue';
export const TELEMETRY_EVENTS_INFLIGHT_INDEX = 'telemetry_events_queue:inflight';
export const TELEMETRY_EVENTS_INFLIGHT_PREFIX = 'telemetry_events_queue:inflight:';

export interface TelemetryRollupResult {
  mode: 'rollup' | 'redis-queue' | 'local-store' | 'unavailable';
  accepted: number;
  flushedFromLocal: number;
  bufferedCount: number;
}

export interface TelemetryStoreStatus {
  status: 'ok' | 'degraded';
  bufferedCount: number;
  lastFlushedAt: string | null;
  storage: 'redis' | 'ndjson' | 'memory' | 'unavailable';
}

export interface TelemetryRpcClient {
  rpc(
    fn: string,
    args: { p_events: ValidatedTelemetryEvent[] }
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export interface TelemetryRedisClient {
  eval(script: string, keys: string[], args: unknown[]): Promise<unknown>;
  rpush(key: string, ...elements: string[]): Promise<number>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  llen(key: string): Promise<number>;
}

export interface TelemetryLocalStoreOptions {
  storePath?: string;
  maxBufferedEvents?: number;
  maxBufferedBytes?: number;
  claimStaleMs?: number;
  now?: () => number;
  createRpcClient?: () => TelemetryRpcClient | null;
  createRedisClient?: () => TelemetryRedisClient | null;
}

const MAX_RPC_BATCH_SIZE = 50;
const DEFAULT_MAX_BUFFERED_EVENTS = 2000;
const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_CLAIM_STALE_MS = 120_000;

interface RedisClaim {
  claimId: string;
  events: ValidatedTelemetryEvent[];
}

// Reclaim any expired in-flight batches and drain pending items into a new claim
// before acknowledging, so a crash or Supabase failure never loses buffered events.
const REDIS_CLAIM_SCRIPT = `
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

const REDIS_ACK_SCRIPT = `
  redis.call("DEL", KEYS[2])
  return redis.call("ZREM", KEYS[1], ARGV[1])
`;

// Requeue only if this worker still owns the claim (ZSCORE exists); otherwise
// another worker already reclaimed the stale batch and owns its delivery.
const REDIS_REQUEUE_SCRIPT = `
  local active = redis.call("ZSCORE", KEYS[2], ARGV[1])
  if not active then
    return { 0, redis.call("LLEN", KEYS[1]) }
  end
  redis.call("DEL", KEYS[3])
  redis.call("ZREM", KEYS[2], ARGV[1])
  for i = #ARGV, 3, -1 do
    redis.call("LPUSH", KEYS[1], ARGV[i])
  end
  local maxLen = tonumber(ARGV[2])
  local len = redis.call("LLEN", KEYS[1])
  if maxLen and len > maxLen then
    redis.call("LTRIM", KEYS[1], -maxLen, -1)
    len = maxLen
  end
  return { 1, len }
`;

const REDIS_COUNT_SCRIPT = `
  local total = redis.call("LLEN", KEYS[1])
  local ids = redis.call("ZRANGE", KEYS[2], 0, -1)
  for _, id in ipairs(ids) do
    total = total + redis.call("LLEN", ARGV[1] .. id)
  end
  return total
`;

/**
 * Parses and validates a buffered telemetry entry, accepting both serialized
 * JSON strings and objects already decoded by the Upstash REST Redis client.
 */
export function parseStoredTelemetryEvent(item: unknown): ValidatedTelemetryEvent | null {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return validAnalyticsEvent(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (item && typeof item === 'object') {
    return validAnalyticsEvent(item) ? item : null;
  }
  return null;
}

function defaultStorePath(): string {
  return (
    process.env.SUNSHADE_TELEMETRY_STORE_PATH?.trim() ||
    path.join(os.tmpdir(), 'sunshade-telemetry', 'events.ndjson')
  );
}

function boundEvents(
  events: ValidatedTelemetryEvent[],
  maxEvents: number,
  maxBytes: number
): ValidatedTelemetryEvent[] {
  const sliced = events.length > maxEvents ? events.slice(events.length - maxEvents) : events;
  const kept: ValidatedTelemetryEvent[] = [];
  let totalBytes = 0;

  for (let i = sliced.length - 1; i >= 0; i -= 1) {
    const item = sliced[i];
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (totalBytes + itemBytes > maxBytes) break;
    totalBytes += itemBytes;
    kept.push(item);
  }

  return kept.reverse();
}

async function pushChunksToSupabase(
  client: TelemetryRpcClient,
  events: ValidatedTelemetryEvent[]
): Promise<{ sentCount: number; failed: boolean }> {
  let sentCount = 0;
  for (let i = 0; i < events.length; i += MAX_RPC_BATCH_SIZE) {
    const batch = events.slice(i, i + MAX_RPC_BATCH_SIZE);
    try {
      const { error } = await client.rpc('record_public_analytics_events', {
        p_events: batch,
      });
      if (error) {
        return { sentCount, failed: true };
      }
      sentCount += batch.length;
    } catch {
      return { sentCount, failed: true };
    }
  }
  return { sentCount, failed: false };
}

async function pushRedisQueue(
  redis: TelemetryRedisClient,
  events: ValidatedTelemetryEvent[],
  maxBufferedEvents: number,
  maxBufferedBytes: number
): Promise<number> {
  const bounded = boundEvents(events, maxBufferedEvents, maxBufferedBytes);
  if (bounded.length === 0) return countRedisQueue(redis);
  const serialized = bounded.map((e) => JSON.stringify(e));
  const len = await redis.rpush(TELEMETRY_EVENTS_QUEUE, ...serialized);
  if (len > maxBufferedEvents) {
    await redis.ltrim(TELEMETRY_EVENTS_QUEUE, -maxBufferedEvents, -1);
    return maxBufferedEvents;
  }
  return len;
}

async function countRedisQueue(redis: TelemetryRedisClient): Promise<number> {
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

async function ackRedisClaim(redis: TelemetryRedisClient, claimId: string): Promise<void> {
  await redis.eval(
    REDIS_ACK_SCRIPT,
    [TELEMETRY_EVENTS_INFLIGHT_INDEX, `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`],
    [claimId]
  );
}

async function ackRedisBestEffort(redis: TelemetryRedisClient, claimId: string): Promise<void> {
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

async function claimRedisQueue(
  redis: TelemetryRedisClient,
  nowMs: number,
  claimStaleMs: number
): Promise<RedisClaim | null> {
  const claimId = randomUUID();
  const inflightKey = `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`;
  const raw: unknown = await redis.eval(
    REDIS_CLAIM_SCRIPT,
    [TELEMETRY_EVENTS_QUEUE, TELEMETRY_EVENTS_INFLIGHT_INDEX, inflightKey],
    [claimId, String(nowMs), String(nowMs - claimStaleMs), TELEMETRY_EVENTS_INFLIGHT_PREFIX]
  );
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const events: ValidatedTelemetryEvent[] = [];
  for (const item of raw) {
    const parsed = parseStoredTelemetryEvent(item);
    if (parsed) {
      events.push(parsed);
    }
  }
  if (events.length === 0) {
    await ackRedisBestEffort(redis, claimId);
    return null;
  }
  return { claimId, events };
}

async function requeueRedisClaim(
  redis: TelemetryRedisClient,
  claimId: string,
  remaining: ValidatedTelemetryEvent[],
  maxBufferedEvents: number,
  maxBufferedBytes: number
): Promise<{ requeued: boolean; bufferedCount: number }> {
  const bounded = boundEvents(remaining, maxBufferedEvents, maxBufferedBytes);
  const serialized = bounded.map((e) => JSON.stringify(e));
  const raw: unknown = await redis.eval(
    REDIS_REQUEUE_SCRIPT,
    [
      TELEMETRY_EVENTS_QUEUE,
      TELEMETRY_EVENTS_INFLIGHT_INDEX,
      `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`,
    ],
    [claimId, String(maxBufferedEvents), ...serialized]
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

async function persistUnsentToRedis(
  redis: TelemetryRedisClient,
  claim: RedisClaim | null,
  sentCount: number,
  combined: ValidatedTelemetryEvent[],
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
  const nonRedisUnsent = combined.slice(Math.max(sentCount, claim.events.length));
  if (nonRedisUnsent.length > 0) {
    return pushRedisQueue(redis, nonRedisUnsent, maxBufferedEvents, maxBufferedBytes);
  }
  return countRedisQueue(redis);
}

export function createTelemetryLocalStore(options: TelemetryLocalStoreOptions = {}) {
  const storePath = options.storePath || defaultStorePath();
  const maxBufferedEvents = Math.max(10, Math.min(options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS, 10000));
  const maxBufferedBytes = Math.max(4096, Math.min(options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES, 8 * 1024 * 1024));
  const claimStaleMs = Math.max(10, options.claimStaleMs ?? DEFAULT_CLAIM_STALE_MS);
  const now = options.now ?? Date.now;
  let memoryFallback: ValidatedTelemetryEvent[] = [];
  let storageMode: 'ndjson' | 'memory' = 'ndjson';
  let lastFlushedAt: string | null = null;
  let opChain: Promise<unknown> = Promise.resolve();

  function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = opChain.then(fn, fn);
    opChain = next.catch(() => undefined);
    return next;
  }

  function isLocalFileFallbackAllowed(): boolean {
    if (options.storePath || process.env.SUNSHADE_TELEMETRY_STORE_PATH?.trim()) {
      return true;
    }
    return process.env.VERCEL !== '1';
  }

  async function readBufferedFile(): Promise<ValidatedTelemetryEvent[]> {
    if (storageMode === 'memory') {
      return [...memoryFallback];
    }
    try {
      const raw = await readFile(storePath, 'utf8');
      const parsed: ValidatedTelemetryEvent[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const event = parseStoredTelemetryEvent(line);
        if (event) {
          parsed.push(event);
        }
      }
      return parsed;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        return [];
      }
      storageMode = 'memory';
      return [...memoryFallback];
    }
  }

  async function writeBufferedFile(events: ValidatedTelemetryEvent[]): Promise<void> {
    const bounded = boundEvents(events, maxBufferedEvents, maxBufferedBytes);

    if (storageMode === 'memory') {
      memoryFallback = bounded;
      return;
    }

    try {
      await mkdir(path.dirname(storePath), { recursive: true });
      const payload = bounded.map((event) => JSON.stringify(event)).join('\n');
      await writeFile(storePath, payload ? `${payload}\n` : '', 'utf8');
    } catch {
      storageMode = 'memory';
      memoryFallback = bounded;
    }
  }

  function resolveRpcClient(): TelemetryRpcClient | null {
    return options.createRpcClient ? options.createRpcClient() : null;
  }

  function resolveRedisClient(): TelemetryRedisClient | null {
    return options.createRedisClient ? options.createRedisClient() : null;
  }

  async function fallbackToLocalOrUnavailable(
    remaining: ValidatedTelemetryEvent[],
    acceptedWhenStored: number,
    flushedFromLocal: number
  ): Promise<TelemetryRollupResult> {
    if (isLocalFileFallbackAllowed()) {
      await writeBufferedFile(remaining);
      const after = await readBufferedFile();
      return {
        mode: 'local-store',
        accepted: acceptedWhenStored,
        flushedFromLocal,
        bufferedCount: after.length,
      };
    }
    return {
      mode: 'unavailable',
      accepted: 0,
      flushedFromLocal,
      bufferedCount: 0,
    };
  }

  async function runIngestWithClient(
    client: TelemetryRpcClient,
    redis: TelemetryRedisClient | null,
    localBuffered: ValidatedTelemetryEvent[],
    events: ValidatedTelemetryEvent[]
  ): Promise<TelemetryRollupResult> {
    let activeRedis = redis;
    let claim: RedisClaim | null = null;
    if (activeRedis) {
      try {
        claim = await claimRedisQueue(activeRedis, now(), claimStaleMs);
      } catch {
        activeRedis = null;
      }
    }

    const redisBuffered = claim?.events ?? [];
    const combined = [...redisBuffered, ...localBuffered, ...events];
    const { sentCount, failed } = await pushChunksToSupabase(client, combined);

    if (!failed) {
      if (activeRedis && claim) {
        await ackRedisBestEffort(activeRedis, claim.claimId);
      }
      if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
        await writeBufferedFile([]);
      }
      lastFlushedAt = new Date(now()).toISOString();
      return {
        mode: 'rollup',
        accepted: events.length,
        flushedFromLocal: redisBuffered.length + localBuffered.length,
        bufferedCount: 0,
      };
    }

    const remaining = combined.slice(sentCount);
    const flushedFromLocal = Math.min(redisBuffered.length + localBuffered.length, sentCount);

    if (activeRedis) {
      try {
        const bufferedCount = await persistUnsentToRedis(
          activeRedis,
          claim,
          sentCount,
          combined,
          maxBufferedEvents,
          maxBufferedBytes
        );
        if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
          await writeBufferedFile([]);
        }
        return {
          mode: 'redis-queue',
          accepted: events.length,
          flushedFromLocal,
          bufferedCount,
        };
      } catch {
        // Fall through to local store if permitted
      }
    }

    return fallbackToLocalOrUnavailable(remaining, events.length, flushedFromLocal);
  }

  return {
    async ingest(
      events: ValidatedTelemetryEvent[],
      injectedRpc?: TelemetryRpcClient | null,
      injectedRedis?: TelemetryRedisClient | null
    ): Promise<TelemetryRollupResult> {
      return enqueueOp(async () => {
        const client = injectedRpc !== undefined ? injectedRpc : resolveRpcClient();
        const redis = injectedRedis !== undefined ? injectedRedis : resolveRedisClient();
        const localBuffered = isLocalFileFallbackAllowed() ? await readBufferedFile() : [];

        if (client) {
          return runIngestWithClient(client, redis, localBuffered, events);
        }

        const combined = [...localBuffered, ...events];
        if (redis) {
          try {
            const bufferedCount = await pushRedisQueue(
              redis,
              combined,
              maxBufferedEvents,
              maxBufferedBytes
            );
            if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
              await writeBufferedFile([]);
            }
            return {
              mode: 'redis-queue',
              accepted: events.length,
              flushedFromLocal: 0,
              bufferedCount,
            };
          } catch {
            // Fall through to local store if permitted
          }
        }

        return fallbackToLocalOrUnavailable(combined, events.length, 0);
      });
    },

    async flushBuffered(
      rpcClient: TelemetryRpcClient,
      redisClient?: TelemetryRedisClient | null
    ): Promise<{ flushed: number; remaining: number; failed: boolean }> {
      return enqueueOp(async () => {
        const localBuffered = isLocalFileFallbackAllowed() ? await readBufferedFile() : [];
        let activeRedis = redisClient !== undefined ? redisClient : resolveRedisClient();
        let claim: RedisClaim | null = null;
        if (activeRedis) {
          try {
            claim = await claimRedisQueue(activeRedis, now(), claimStaleMs);
          } catch {
            activeRedis = null;
          }
        }

        const redisBuffered = claim?.events ?? [];
        const combined = [...redisBuffered, ...localBuffered];
        if (combined.length === 0) {
          return { flushed: 0, remaining: 0, failed: false };
        }

        const { sentCount, failed } = await pushChunksToSupabase(rpcClient, combined);
        const remaining = combined.slice(sentCount);

        if (!failed) {
          if (activeRedis && claim) {
            await ackRedisBestEffort(activeRedis, claim.claimId);
          }
          if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
            await writeBufferedFile([]);
          }
          lastFlushedAt = new Date(now()).toISOString();
          return { flushed: sentCount, remaining: 0, failed: false };
        }

        if (activeRedis && remaining.length > 0) {
          try {
            await persistUnsentToRedis(
              activeRedis,
              claim,
              sentCount,
              combined,
              maxBufferedEvents,
              maxBufferedBytes
            );
            if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
              await writeBufferedFile([]);
            }
            return { flushed: sentCount, remaining: remaining.length, failed: true };
          } catch {
            // Fall through to local file if allowed
          }
        }

        if (isLocalFileFallbackAllowed()) {
          await writeBufferedFile(remaining);
        }
        return { flushed: sentCount, remaining: remaining.length, failed: true };
      });
    },

    async getStatus(injectedRedis?: TelemetryRedisClient | null): Promise<TelemetryStoreStatus> {
      return enqueueOp(async () => {
        const redis = injectedRedis !== undefined ? injectedRedis : resolveRedisClient();
        if (redis) {
          try {
            const bufferedCount = await countRedisQueue(redis);
            return {
              status: 'ok',
              bufferedCount,
              lastFlushedAt,
              storage: 'redis',
            };
          } catch {
            // Fall through to local status check
          }
        }

        if (!isLocalFileFallbackAllowed()) {
          return {
            status: 'degraded',
            bufferedCount: 0,
            lastFlushedAt,
            storage: 'unavailable',
          };
        }

        const buffered = await readBufferedFile();
        return {
          status: 'ok',
          bufferedCount: buffered.length,
          lastFlushedAt,
          storage: storageMode,
        };
      });
    },
  };
}

export const defaultTelemetryStore = createTelemetryLocalStore();

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ValidatedTelemetryEvent } from './validation';
import {
  ackRedisBestEffort,
  advanceRedisClaim,
  boundEntries,
  claimRedisQueue,
  combineAndDedupeSources,
  countRedisQueue,
  dedupeBufferedEntries,
  parseStoredTelemetryEntry,
  parseStoredTelemetryEvent,
  persistUnsentToRedis,
  pushRedisQueue,
  serializeStoredEntry,
  TELEMETRY_EVENTS_INFLIGHT_INDEX,
  TELEMETRY_EVENTS_INFLIGHT_PREFIX,
  TELEMETRY_EVENTS_QUEUE,
  TELEMETRY_EVENTS_REQUEUED_PREFIX,
  type BufferedTelemetryEntry,
  type ClaimedTelemetryEntry,
  type RedisClaim,
  type TelemetryRedisClient,
} from './redisQueue';

export {
  parseStoredTelemetryEvent,
  TELEMETRY_EVENTS_INFLIGHT_INDEX,
  TELEMETRY_EVENTS_INFLIGHT_PREFIX,
  TELEMETRY_EVENTS_QUEUE,
  TELEMETRY_EVENTS_REQUEUED_PREFIX,
  type TelemetryRedisClient,
};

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

function defaultStorePath(): string {
  return (
    process.env.SUNSHADE_TELEMETRY_STORE_PATH?.trim() ||
    path.join(os.tmpdir(), 'sunshade-telemetry', 'events.ndjson')
  );
}

async function pushChunksToSupabase(
  client: TelemetryRpcClient,
  combined: BufferedTelemetryEntry[],
  dedupedRedisCount: number,
  activeClaim: RedisClaim | null,
  activeRedis: TelemetryRedisClient | null,
  now: () => number
): Promise<{ sentCount: number; failed: boolean; remainingClaim: RedisClaim | null }> {
  let sentCount = 0;
  let remainingClaim = activeClaim;

  for (let i = 0; i < combined.length; i += MAX_RPC_BATCH_SIZE) {
    const batchEntries = combined.slice(i, i + MAX_RPC_BATCH_SIZE);
    try {
      const { error } = await client.rpc('record_public_analytics_events', {
        p_events: batchEntries.map((entry) => entry.event),
      });
      if (error) {
        return { sentCount, failed: true, remainingClaim };
      }
      sentCount += batchEntries.length;

      // Trim committed claim prefix immediately after each RPC chunk so a crash
      // before final ack cannot replay already-committed chunks on stale recovery.
      if (activeRedis && remainingClaim && i < dedupedRedisCount) {
        const committedEndIdx = Math.min(i + batchEntries.length, dedupedRedisCount) - 1;
        const lastClaimEntry = combined[committedEndIdx] as ClaimedTelemetryEntry;
        const allClaimCommitted = committedEndIdx >= dedupedRedisCount - 1;
        const targetRemainingRaw = allClaimCommitted
          ? 0
          : Math.max(0, remainingClaim.rawCount - lastClaimEntry.rawEndOffset);
        try {
          await advanceRedisClaim(
            activeRedis,
            remainingClaim.claimId,
            targetRemainingRaw,
            now()
          );
          if (targetRemainingRaw <= 0) {
            remainingClaim = null;
          }
        } catch {
          // Best-effort checkpoint; sentCount still prevents requeuing committed chunks
        }
      }
    } catch {
      return { sentCount, failed: true, remainingClaim };
    }
  }

  return { sentCount, failed: false, remainingClaim };
}

export function createTelemetryLocalStore(options: TelemetryLocalStoreOptions = {}) {
  const storePath = options.storePath || defaultStorePath();
  const maxBufferedEvents = Math.max(10, Math.min(options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS, 10000));
  const maxBufferedBytes = Math.max(4096, Math.min(options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES, 8 * 1024 * 1024));
  const claimStaleMs = Math.max(10, options.claimStaleMs ?? DEFAULT_CLAIM_STALE_MS);
  const now = options.now ?? Date.now;
  let memoryFallback: BufferedTelemetryEntry[] = [];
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

  async function readBufferedFile(): Promise<BufferedTelemetryEntry[]> {
    if (storageMode === 'memory') {
      return [...memoryFallback];
    }
    try {
      const raw = await readFile(storePath, 'utf8');
      const parsed: BufferedTelemetryEntry[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const entry = parseStoredTelemetryEntry(line);
        if (entry) {
          parsed.push(entry);
        }
      }
      return dedupeBufferedEntries(parsed);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        return [];
      }
      storageMode = 'memory';
      return [...memoryFallback];
    }
  }

  async function writeBufferedFile(entries: BufferedTelemetryEntry[]): Promise<void> {
    const bounded = boundEntries(dedupeBufferedEntries(entries), maxBufferedEvents, maxBufferedBytes);

    if (storageMode === 'memory') {
      memoryFallback = bounded;
      return;
    }

    try {
      await mkdir(path.dirname(storePath), { recursive: true });
      const payload = bounded.map(serializeStoredEntry).join('\n');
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
    entries: BufferedTelemetryEntry[],
    acceptedWhenStored: number,
    flushedFromLocal: number
  ): Promise<TelemetryRollupResult> {
    if (isLocalFileFallbackAllowed()) {
      await writeBufferedFile(entries);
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
    localBuffered: BufferedTelemetryEntry[],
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

    const { combined, dedupedRedisCount, dedupedLocalCount } = combineAndDedupeSources(
      claim?.entries ?? [],
      localBuffered,
      events
    );
    const { sentCount, failed, remainingClaim } = await pushChunksToSupabase(
      client,
      combined,
      dedupedRedisCount,
      claim,
      activeRedis,
      now
    );

    if (!failed) {
      if (activeRedis && remainingClaim) {
        await ackRedisBestEffort(activeRedis, remainingClaim.claimId);
      }
      if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
        await writeBufferedFile([]);
      }
      lastFlushedAt = new Date(now()).toISOString();
      return {
        mode: 'rollup',
        accepted: events.length,
        flushedFromLocal: dedupedRedisCount + dedupedLocalCount,
        bufferedCount: 0,
      };
    }

    const flushedFromLocal = Math.min(dedupedRedisCount + dedupedLocalCount, sentCount);
    // Keep claimed Redis events in Redis if requeue fails or ownership is uncertain;
    // local fallback only receives unsent entries that did not originate from the Redis claim.
    const nonRedisUnsent = combined.slice(Math.max(sentCount, dedupedRedisCount));

    if (activeRedis) {
      try {
        const bufferedCount = await persistUnsentToRedis(
          activeRedis,
          remainingClaim,
          sentCount,
          combined,
          dedupedRedisCount,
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
        // Fall through to local store for non-Redis entries only
      }
    }

    return fallbackToLocalOrUnavailable(nonRedisUnsent, events.length, flushedFromLocal);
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

        const { combined } = combineAndDedupeSources([], localBuffered, events);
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

        const { combined, dedupedRedisCount } = combineAndDedupeSources(
          claim?.entries ?? [],
          localBuffered,
          []
        );
        if (combined.length === 0) {
          return { flushed: 0, remaining: 0, failed: false };
        }

        const { sentCount, failed, remainingClaim } = await pushChunksToSupabase(
          rpcClient,
          combined,
          dedupedRedisCount,
          claim,
          activeRedis,
          now
        );
        const remainingCount = combined.length - sentCount;

        if (!failed) {
          if (activeRedis && remainingClaim) {
            await ackRedisBestEffort(activeRedis, remainingClaim.claimId);
          }
          if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
            await writeBufferedFile([]);
          }
          lastFlushedAt = new Date(now()).toISOString();
          return { flushed: sentCount, remaining: 0, failed: false };
        }

        const nonRedisUnsent = combined.slice(Math.max(sentCount, dedupedRedisCount));

        if (activeRedis && remainingCount > 0) {
          try {
            await persistUnsentToRedis(
              activeRedis,
              remainingClaim,
              sentCount,
              combined,
              dedupedRedisCount,
              maxBufferedEvents,
              maxBufferedBytes
            );
            if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
              await writeBufferedFile([]);
            }
            return { flushed: sentCount, remaining: remainingCount, failed: true };
          } catch {
            // Fall through to local file for non-Redis entries only
          }
        }

        if (isLocalFileFallbackAllowed() && (nonRedisUnsent.length > 0 || localBuffered.length > 0)) {
          await writeBufferedFile(nonRedisUnsent);
        }
        return { flushed: sentCount, remaining: remainingCount, failed: true };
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

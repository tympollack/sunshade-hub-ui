import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ValidatedTelemetryEvent } from './validation';

export const TELEMETRY_EVENTS_QUEUE = 'telemetry_events_queue';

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
  createRpcClient?: () => TelemetryRpcClient | null;
  createRedisClient?: () => TelemetryRedisClient | null;
}

const MAX_RPC_BATCH_SIZE = 50;
const DEFAULT_MAX_BUFFERED_EVENTS = 2000;
const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB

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

export function createTelemetryLocalStore(options: TelemetryLocalStoreOptions = {}) {
  const storePath = options.storePath || defaultStorePath();
  const maxBufferedEvents = Math.max(10, Math.min(options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS, 10000));
  const maxBufferedBytes = Math.max(4096, Math.min(options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES, 8 * 1024 * 1024));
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

  async function drainRedis(redis: TelemetryRedisClient): Promise<ValidatedTelemetryEvent[]> {
    const script = `
      local items = redis.call("LRANGE", KEYS[1], 0, -1)
      redis.call("DEL", KEYS[1])
      return items
    `;
    const raw = (await redis.eval(script, [TELEMETRY_EVENTS_QUEUE], [])) as string[] | null;
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const parsed: ValidatedTelemetryEvent[] = [];
    for (const item of raw) {
      try {
        parsed.push(JSON.parse(item) as ValidatedTelemetryEvent);
      } catch {
        // Skip malformed entries without blocking drain
      }
    }
    return parsed;
  }

  async function pushRedis(
    redis: TelemetryRedisClient,
    events: ValidatedTelemetryEvent[]
  ): Promise<number> {
    const bounded = boundEvents(events, maxBufferedEvents, maxBufferedBytes);
    if (bounded.length === 0) return 0;
    const serialized = bounded.map((e) => JSON.stringify(e));
    const len = await redis.rpush(TELEMETRY_EVENTS_QUEUE, ...serialized);
    if (len > maxBufferedEvents) {
      await redis.ltrim(TELEMETRY_EVENTS_QUEUE, -maxBufferedEvents, -1);
      return maxBufferedEvents;
    }
    return len;
  }

  async function readBufferedFile(): Promise<ValidatedTelemetryEvent[]> {
    if (storageMode === 'memory') {
      return [...memoryFallback];
    }
    try {
      const raw = await readFile(storePath, 'utf8');
      const parsed: ValidatedTelemetryEvent[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          parsed.push(JSON.parse(trimmed) as ValidatedTelemetryEvent);
        } catch {
          // Skip malformed lines without breaking rollup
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

  function resolveRpcClient(): TelemetryRpcClient | null {
    return options.createRpcClient ? options.createRpcClient() : null;
  }

  function resolveRedisClient(): TelemetryRedisClient | null {
    return options.createRedisClient ? options.createRedisClient() : null;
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
        let redisBuffered: ValidatedTelemetryEvent[] = [];
        let activeRedis = redis;
        if (activeRedis) {
          try {
            redisBuffered = await drainRedis(activeRedis);
          } catch {
            activeRedis = null;
          }
        }

        const combined = [...redisBuffered, ...localBuffered, ...events];

        if (client) {
          const { sentCount, failed } = await pushChunksToSupabase(client, combined);
          if (!failed) {
            if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
              await writeBufferedFile([]);
            }
            lastFlushedAt = new Date().toISOString();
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
              const bufferedCount = await pushRedis(activeRedis, remaining);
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

          if (isLocalFileFallbackAllowed()) {
            await writeBufferedFile(remaining);
            const after = await readBufferedFile();
            return {
              mode: 'local-store',
              accepted: events.length,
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

        if (activeRedis) {
          try {
            const bufferedCount = await pushRedis(activeRedis, combined);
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

        if (isLocalFileFallbackAllowed()) {
          await writeBufferedFile(combined);
          const after = await readBufferedFile();
          return {
            mode: 'local-store',
            accepted: events.length,
            flushedFromLocal: 0,
            bufferedCount: after.length,
          };
        }

        return {
          mode: 'unavailable',
          accepted: 0,
          flushedFromLocal: 0,
          bufferedCount: 0,
        };
      });
    },

    async flushBuffered(
      rpcClient: TelemetryRpcClient,
      redisClient?: TelemetryRedisClient | null
    ): Promise<{ flushed: number; remaining: number; failed: boolean }> {
      return enqueueOp(async () => {
        const localBuffered = isLocalFileFallbackAllowed() ? await readBufferedFile() : [];
        let redisBuffered: ValidatedTelemetryEvent[] = [];
        let activeRedis = redisClient ?? resolveRedisClient();
        if (activeRedis) {
          try {
            redisBuffered = await drainRedis(activeRedis);
          } catch {
            activeRedis = null;
          }
        }

        const combined = [...redisBuffered, ...localBuffered];
        if (combined.length === 0) {
          return { flushed: 0, remaining: 0, failed: false };
        }

        const { sentCount, failed } = await pushChunksToSupabase(rpcClient, combined);
        const remaining = combined.slice(sentCount);

        if (!failed) {
          if (isLocalFileFallbackAllowed() && localBuffered.length > 0) {
            await writeBufferedFile([]);
          }
          lastFlushedAt = new Date().toISOString();
          return { flushed: sentCount, remaining: 0, failed: false };
        }

        if (activeRedis && remaining.length > 0) {
          try {
            await pushRedis(activeRedis, remaining);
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
            const bufferedCount = await redis.llen(TELEMETRY_EVENTS_QUEUE);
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

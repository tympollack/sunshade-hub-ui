import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ValidatedTelemetryEvent } from './validation';

export interface TelemetryRollupResult {
  mode: 'rollup' | 'local-store';
  accepted: number;
  flushedFromLocal: number;
  bufferedCount: number;
}

export interface TelemetryStoreStatus {
  status: 'ok';
  bufferedCount: number;
  lastFlushedAt: string | null;
  storage: 'ndjson' | 'memory';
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
  createRpcClient?: () => TelemetryRpcClient | null;
}

const MAX_RPC_BATCH_SIZE = 50;

function defaultStorePath(): string {
  return (
    process.env.SUNSHADE_TELEMETRY_STORE_PATH?.trim() ||
    path.join(os.tmpdir(), 'sunshade-telemetry', 'events.ndjson')
  );
}

export function createTelemetryLocalStore(options: TelemetryLocalStoreOptions = {}) {
  const storePath = options.storePath || defaultStorePath();
  const maxBufferedEvents = Math.max(10, Math.min(options.maxBufferedEvents ?? 2000, 10000));
  let memoryFallback: ValidatedTelemetryEvent[] = [];
  let storageMode: 'ndjson' | 'memory' = 'ndjson';
  let lastFlushedAt: string | null = null;
  let opChain: Promise<unknown> = Promise.resolve();

  function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = opChain.then(fn, fn);
    opChain = next.catch(() => undefined);
    return next;
  }

  async function readBuffered(): Promise<ValidatedTelemetryEvent[]> {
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

  async function writeBuffered(events: ValidatedTelemetryEvent[]): Promise<void> {
    const bounded =
      events.length > maxBufferedEvents
        ? events.slice(events.length - maxBufferedEvents)
        : events;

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

  async function pushToSupabase(
    client: TelemetryRpcClient,
    events: ValidatedTelemetryEvent[]
  ): Promise<number> {
    let sent = 0;
    for (let i = 0; i < events.length; i += MAX_RPC_BATCH_SIZE) {
      const batch = events.slice(i, i + MAX_RPC_BATCH_SIZE);
      const { error } = await client.rpc('record_public_analytics_events', {
        p_events: batch,
      });
      if (error) {
        throw new Error('Failed to roll up telemetry events');
      }
      sent += batch.length;
    }
    return sent;
  }

  function resolveClient(): TelemetryRpcClient | null {
    if (options.createRpcClient) {
      return options.createRpcClient();
    }
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return null;
    }
    return null;
  }

  return {
    async ingest(
      events: ValidatedTelemetryEvent[],
      injectedClient?: TelemetryRpcClient | null
    ): Promise<TelemetryRollupResult> {
      return enqueueOp(async () => {
        const buffered = await readBuffered();
        const combined = [...buffered, ...events];
        const client = injectedClient !== undefined ? injectedClient : resolveClient();

        if (client) {
          let sentCount = 0;
          try {
            sentCount = await pushToSupabase(client, combined);
            await writeBuffered([]);
            lastFlushedAt = new Date().toISOString();
            return {
              mode: 'rollup',
              accepted: events.length,
              flushedFromLocal: buffered.length,
              bufferedCount: 0,
            };
          } catch {
            const remaining = combined.slice(sentCount);
            await writeBuffered(remaining);
            const after = await readBuffered();
            return {
              mode: 'local-store',
              accepted: events.length,
              flushedFromLocal: Math.min(buffered.length, sentCount),
              bufferedCount: after.length,
            };
          }
        }

        await writeBuffered(combined);
        const after = await readBuffered();
        return {
          mode: 'local-store',
          accepted: events.length,
          flushedFromLocal: 0,
          bufferedCount: after.length,
        };
      });
    },

    async getStatus(): Promise<TelemetryStoreStatus> {
      return enqueueOp(async () => {
        const buffered = await readBuffered();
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

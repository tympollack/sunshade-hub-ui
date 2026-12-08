import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTelemetryLocalStore, type TelemetryRedisClient } from '../lib/telemetry/localStore';
import {
  claimRedisQueue,
  REDIS_CLAIM_SCRIPT,
  TELEMETRY_EVENTS_INFLIGHT_INDEX,
  TELEMETRY_EVENTS_INFLIGHT_PREFIX,
  TELEMETRY_EVENTS_QUEUE,
} from '../lib/telemetry/redisQueue';
import { parseTelemetryBatch, type ValidatedTelemetryEvent } from '../lib/telemetry/validation';
import { publicCorsHeaders } from '../lib/public-edge';
import { GET as telemetryGet, OPTIONS as telemetryOptions, POST as telemetryPost } from '../app/api/telemetry/route';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
}));

import { HubTelemetryProvider } from '../components/telemetry/HubTelemetryProvider';

function createFakeRedis(options: { autoDecodeEval?: boolean } = {}): TelemetryRedisClient & {
  pending: string[];
  inflight: Map<string, { claimedAt: number; items: string[] }>;
  requeuedReceipts: Set<string>;
} {
  const pending: string[] = [];
  const inflight = new Map<string, { claimedAt: number; items: string[] }>();
  const requeuedReceipts = new Set<string>();

  const decodeIfEnabled = (raw: string): unknown => {
    if (!options.autoDecodeEval) return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };

  return {
    pending,
    inflight,
    requeuedReceipts,
    async eval(script, _keys, args) {
      if (script.includes('ZRANGEBYSCORE')) {
        const claimId = String(args[0]);
        const nowMs = Number(args[1]);
        const cutoffMs = Number(args[2]);
        const existing = inflight.get(claimId);
        if (existing) {
          return existing.items.map(decodeIfEnabled);
        }
        const items: string[] = [];
        for (const [oldId, entry] of Array.from(inflight.entries())) {
          if (entry.claimedAt <= cutoffMs) {
            items.push(...entry.items);
            inflight.delete(oldId);
          }
        }
        if (pending.length > 0) {
          items.push(...pending.splice(0, pending.length));
        }
        if (items.length === 0) return [];
        inflight.set(claimId, { claimedAt: nowMs, items: [...items] });
        return items.map(decodeIfEnabled);
      }

      if (script.includes('LPUSH')) {
        const claimId = String(args[0]);
        const maxLen = Number(args[1]);
        if (requeuedReceipts.has(claimId)) {
          return [1, pending.length];
        }
        if (!inflight.has(claimId)) {
          return [0, pending.length];
        }
        inflight.delete(claimId);
        const requeueItems = args.slice(3).map((item) => String(item));
        pending.unshift(...requeueItems);
        if (Number.isFinite(maxLen) && pending.length > maxLen) {
          pending.splice(0, pending.length - maxLen);
        }
        requeuedReceipts.add(claimId);
        return [1, pending.length];
      }

      if (script.includes('ZADD')) {
        const claimId = String(args[0]);
        const targetLen = Number(args[1]);
        const nowMs = Number(args[2]);
        const entry = inflight.get(claimId);
        if (!entry) return 0;
        if (!Number.isFinite(targetLen) || targetLen <= 0) {
          inflight.delete(claimId);
          return 1;
        }
        if (entry.items.length > targetLen) {
          entry.items = entry.items.slice(entry.items.length - targetLen);
        }
        entry.claimedAt = nowMs;
        return 1;
      }

      if (script.includes('ZREM')) {
        const claimId = String(args[0]);
        const deleted = inflight.delete(claimId);
        return deleted ? 1 : 0;
      }

      if (script.includes('ZRANGE')) {
        let total = pending.length;
        for (const entry of Array.from(inflight.values())) {
          total += entry.items.length;
        }
        return total;
      }

      return pending.splice(0, pending.length).map(decodeIfEnabled);
    },
    async rpush(_key, ...elements) {
      pending.push(...elements);
      return pending.length;
    },
    async ltrim(_key, start, stop) {
      if (start < 0 && stop === -1) {
        const keep = Math.abs(start);
        if (pending.length > keep) {
          pending.splice(0, pending.length - keep);
        }
      }
      return 'OK';
    },
    async llen() {
      return pending.length;
    },
  };
}

describe('Hub Edge Telemetry Collector & Local Store', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'sunshade-telemetry-test-'));
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.VERCEL;
    process.env.SUNSHADE_TELEMETRY_STORE_PATH = path.join(tempDir, 'events.ndjson');
  });

  afterEach(async () => {
    delete process.env.SUNSHADE_TELEMETRY_STORE_PATH;
    delete process.env.VERCEL;
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('rejects forbidden keys, query strings, and oversized event/batch payloads', () => {
    expect(parseTelemetryBatch({
      events: [{ name: 'pageview', appId: 'cozy', path: '/', occurredAt: '2026-12-07T15:00:00.000Z', payload: { accessToken: 'secret' } }],
    })).toBeNull();

    expect(parseTelemetryBatch({
      events: [{ name: 'pageview', appId: 'cozy', path: '/?token=abc', occurredAt: '2026-12-07T15:00:00.000Z' }],
    })).toBeNull();

    expect(parseTelemetryBatch({
      events: [{ name: 'pageview', appId: 'cozy', path: '/', occurredAt: '2026-12-07T15:00:00.000Z', payload: { blob: 'x'.repeat(5000) } }],
    })).toBeNull();

    const chunkedOversizeBatch = Array.from({ length: 12 }, (_, idx) => ({
      name: 'pageview',
      appId: 'cozy',
      path: `/p/${idx}`,
      occurredAt: '2026-12-07T15:00:00.000Z',
      payload: { detail: 'y'.repeat(3000) },
    }));
    expect(parseTelemetryBatch({ events: chunkedOversizeBatch })).toBeNull();

    expect(parseTelemetryBatch(
      { name: 'app_directory_launch', appId: 'sunshade-hub', path: '/dashboard', occurredAt: '2026-12-07T15:00:00.000Z', payload: { targetApp: 'cozy' } },
      { allowSingleEvent: true }
    )).toHaveLength(1);
  });

  it('persists only the unsent suffix on partial chunk failure to prevent duplicate rollups', async () => {
    const storePath = path.join(tempDir, 'partial-failure.ndjson');
    const store = createTelemetryLocalStore({ storePath });
    const initial50: ValidatedTelemetryEvent[] = Array.from({ length: 50 }, (_, idx) => ({
      name: 'pageview',
      appId: 'cozy',
      path: `/item/${idx}`,
      occurredAt: '2026-12-07T15:00:00.000Z',
    }));
    await store.ingest(initial50, null);

    let call = 0;
    const delivered: ValidatedTelemetryEvent[] = [];
    const partialRpc = vi.fn(async (_fn: string, args: { p_events: ValidatedTelemetryEvent[] }) => {
      call += 1;
      if (call === 2) return { data: null, error: new Error('chunk 2 failed') };
      delivered.push(...args.p_events);
      return { data: args.p_events.length, error: null };
    });

    const res1 = await store.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/item/50', occurredAt: '2026-12-07T15:01:00.000Z' }],
      { rpc: partialRpc }
    );
    expect(res1).toEqual({ mode: 'local-store', accepted: 1, flushedFromLocal: 50, bufferedCount: 1 });
    expect(delivered).toHaveLength(50);

    const res2 = await store.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/item/51', occurredAt: '2026-12-07T15:02:00.000Z' }],
      { rpc: partialRpc }
    );
    expect(res2).toEqual({ mode: 'rollup', accepted: 1, flushedFromLocal: 1, bufferedCount: 0 });
    expect(delivered.map((e) => e.path).slice(49)).toEqual(['/item/49', '/item/50', '/item/51']);
    expect(delivered).toHaveLength(52);
  });

  it('uses shared Redis fallback on Vercel and drains via flushBuffered, returning 503 when no durable store exists', async () => {
    delete process.env.SUNSHADE_TELEMETRY_STORE_PATH;
    process.env.VERCEL = '1';

    const ephemeralStore = createTelemetryLocalStore();
    const unavailable = await ephemeralStore.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/feed', occurredAt: '2026-12-07T15:00:00.000Z' }],
      null,
      null
    );
    expect(unavailable.mode).toBe('unavailable');

    const unavailableReq = new NextRequest('https://hub.sunshade.icu/api/telemetry', {
      method: 'POST',
      headers: { origin: 'https://cozy.sunshade.icu' },
      body: JSON.stringify({
        events: [{ name: 'pageview', appId: 'cozy', path: '/feed', occurredAt: '2026-12-07T15:00:00.000Z' }],
      }),
    });
    const unavailableRes = await telemetryPost(unavailableReq);
    expect(unavailableRes.status).toBe(503);

    const redis = createFakeRedis();
    const redisStore = createTelemetryLocalStore({ createRedisClient: () => redis });
    const queued = await redisStore.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/queued', occurredAt: '2026-12-07T15:00:00.000Z' }],
      null
    );
    expect(queued).toEqual({
      mode: 'redis-queue',
      accepted: 1,
      flushedFromLocal: 0,
      bufferedCount: 1,
    });

    const rpc = vi.fn(async () => ({ data: 1, error: null }));
    const drained = await redisStore.flushBuffered({ rpc }, redis);
    expect(drained).toEqual({ flushed: 1, remaining: 0, failed: false });
    expect((await redisStore.getStatus()).bufferedCount).toBe(0);
  });

  it('handles POST, GET, and OPTIONS on /api/telemetry with primary-domain and Pages CORS', async () => {
    const postReq = new NextRequest('https://hub.sunshade.icu/api/telemetry', {
      method: 'POST',
      headers: { origin: 'https://sunshade-links.pages.dev' },
      body: JSON.stringify({
        events: [
          {
            name: 'pageview',
            appId: 'sunshade-links',
            path: '/links',
            occurredAt: '2026-12-07T15:00:00.000Z',
          },
        ],
      }),
    });
    const postRes = await telemetryPost(postReq);
    expect(postRes.status).toBe(202);
    expect(postRes.headers.get('Access-Control-Allow-Origin')).toBe('https://sunshade-links.pages.dev');

    const getRes = await telemetryGet(new NextRequest('https://hub.sunshade.icu/api/telemetry'));
    expect(getRes.status).toBe(200);
    const statusJson = await getRes.json();
    expect(statusJson.status).toBe('ok');
    expect(statusJson.bufferedCount).toBeGreaterThanOrEqual(1);

    const optRes = await telemetryOptions(
      new NextRequest('https://hub.sunshade.icu/api/telemetry', {
        method: 'OPTIONS',
        headers: { origin: 'https://patchwork.pages.dev' },
      })
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('https://patchwork.pages.dev');
    expect(publicCorsHeaders('https://untrusted.example.com')['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('mounts HubTelemetryProvider and dispatches a cookieless pageview to /api/telemetry', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = render(
      <HubTelemetryProvider>
        <div>Hub Ready</div>
      </HubTelemetryProvider>
    );

    expect(screen.getByText('Hub Ready')).toBeInTheDocument();
    view.unmount();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/telemetry');
    const parsed = JSON.parse((init as RequestInit).body as string);
    expect(parsed.events[0]).toMatchObject({
      name: 'pageview',
      appId: 'sunshade-hub',
      path: '/dashboard',
    });
  });

  it('accepts and validates Upstash auto-decoded objects alongside JSON strings during Redis drain', async () => {
    delete process.env.SUNSHADE_TELEMETRY_STORE_PATH;
    process.env.VERCEL = '1';

    const validDecoded = {
      name: 'pageview',
      appId: 'cozy',
      path: '/decoded',
      occurredAt: '2026-12-07T15:00:00.000Z',
      payload: { source: 'upstash' },
    };
    const invalidDecoded = {
      name: 'pageview',
      appId: 'cozy',
      path: '/bad',
      occurredAt: '2026-12-07T15:00:00.000Z',
      payload: { accessToken: 'secret' },
    };
    const validSerialized = JSON.stringify({
      name: 'app_directory_launch',
      appId: 'sunshade-hub',
      path: '/stringified',
      occurredAt: '2026-12-07T15:01:00.000Z',
    });

    // Simulate @upstash/redis auto-decoding JSON entries in eval results into JS objects
    const redis = createFakeRedis({ autoDecodeEval: true });
    await redis.rpush(
      'telemetry_events_queue',
      JSON.stringify(validDecoded),
      JSON.stringify(invalidDecoded),
      'not-valid-json'
    );

    const store = createTelemetryLocalStore({ createRedisClient: () => redis });
    const delivered: ValidatedTelemetryEvent[] = [];
    const rpc = vi.fn(async (_fn: string, args: { p_events: ValidatedTelemetryEvent[] }) => {
      delivered.push(...args.p_events);
      return { data: args.p_events.length, error: null };
    });

    const res = await store.flushBuffered({ rpc }, redis);
    expect(res).toEqual({ flushed: 1, remaining: 0, failed: false });
    expect(delivered).toEqual([validDecoded]);
    expect(redis.inflight.size).toBe(0);
    expect((await store.getStatus()).bufferedCount).toBe(0);

    // Also test mixed decoded object + raw string directly returned from eval
    const mixedRedis: TelemetryRedisClient = {
      async eval(script) {
        if (script.includes('ZRANGEBYSCORE')) {
          return [validDecoded, validSerialized, invalidDecoded, '{broken'];
        }
        if (script.includes('ZREM')) return 1;
        if (script.includes('ZRANGE')) return 0;
        return 0;
      },
      async rpush() {
        return 0;
      },
      async ltrim() {
        return 'OK';
      },
      async llen() {
        return 0;
      },
    };
    const mixedDelivered: ValidatedTelemetryEvent[] = [];
    const mixedStore = createTelemetryLocalStore({ createRedisClient: () => mixedRedis });
    const mixedRes = await mixedStore.flushBuffered(
      {
        rpc: async (_fn, args) => {
          mixedDelivered.push(...args.p_events);
          return { data: args.p_events.length, error: null };
        },
      },
      mixedRedis
    );
    expect(mixedRes).toEqual({ flushed: 2, remaining: 0, failed: false });
    expect(mixedDelivered.map((e) => e.path)).toEqual(['/decoded', '/stringified']);
  });

  it('keeps Redis batches recoverable on RPC failure, partial failure, and stale worker crashes', async () => {
    delete process.env.SUNSHADE_TELEMETRY_STORE_PATH;
    process.env.VERCEL = '1';

    let nowMs = 1_000_000;
    const redis = createFakeRedis({ autoDecodeEval: true });
    const store = createTelemetryLocalStore({
      createRedisClient: () => redis,
      claimStaleMs: 500,
      now: () => nowMs,
    });

    // 1. Buffer 60 events in Redis and verify total RPC failure preserves all 60 without loss
    const batch60: ValidatedTelemetryEvent[] = Array.from({ length: 60 }, (_, idx) => ({
      name: 'pageview',
      appId: 'cozy',
      path: `/evt/${idx}`,
      occurredAt: '2026-12-07T15:00:00.000Z',
    }));
    await store.ingest(batch60, null);
    expect((await store.getStatus()).bufferedCount).toBe(60);

    const failingRpc = vi.fn(async () => ({ data: null, error: new Error('supabase down') }));
    const failedFlush = await store.flushBuffered({ rpc: failingRpc }, redis);
    expect(failedFlush).toEqual({ flushed: 0, remaining: 60, failed: true });
    expect(redis.pending).toHaveLength(60);
    expect(redis.inflight.size).toBe(0);

    // 2. Partial failure: first 50 succeed, remaining 10 fail -> only 10 stay buffered (no duplicate 50)
    let callIdx = 0;
    const delivered: ValidatedTelemetryEvent[] = [];
    const partialRpc = vi.fn(async (_fn: string, args: { p_events: ValidatedTelemetryEvent[] }) => {
      callIdx += 1;
      if (callIdx === 2) {
        return { data: null, error: new Error('chunk 2 timeout') };
      }
      delivered.push(...args.p_events);
      return { data: args.p_events.length, error: null };
    });

    const partialFlush = await store.flushBuffered({ rpc: partialRpc }, redis);
    expect(partialFlush).toEqual({ flushed: 50, remaining: 10, failed: true });
    expect(delivered).toHaveLength(50);
    expect(redis.pending).toHaveLength(10);
    expect(redis.inflight.size).toBe(0);

    // 3. Simulate abandoned in-flight claim (worker crashed after claim before ack/requeue)
    redis.inflight.set('crashed-claim-1', {
      claimedAt: nowMs,
      items: redis.pending.splice(0, redis.pending.length),
    });
    expect(redis.pending).toHaveLength(0);
    expect((await store.getStatus()).bufferedCount).toBe(10);

    // Before claimStaleMs elapses, another worker must NOT steal the active in-flight batch
    nowMs += 200;
    const activeRecovery = await store.flushBuffered({ rpc: partialRpc }, redis);
    expect(activeRecovery).toEqual({ flushed: 0, remaining: 0, failed: false });
    expect(redis.inflight.size).toBe(1);

    // After claimStaleMs elapses, the abandoned batch is reclaimed, delivered, and acked
    nowMs += 400;
    const staleRecovery = await store.flushBuffered(
      {
        rpc: async (_fn, args) => {
          delivered.push(...args.p_events);
          return { data: args.p_events.length, error: null };
        },
      },
      redis
    );
    expect(staleRecovery).toEqual({ flushed: 10, remaining: 0, failed: false });
    expect(delivered).toHaveLength(60);
    expect(delivered.map((e) => e.path)).toEqual(batch60.map((e) => e.path));
    expect(redis.inflight.size).toBe(0);
    expect((await store.getStatus()).bufferedCount).toBe(0);
  });

  it('prevents a timed-out worker from requeuing events already reclaimed by another worker', async () => {
    delete process.env.SUNSHADE_TELEMETRY_STORE_PATH;
    process.env.VERCEL = '1';

    let nowMs = 2_000_000;
    const redis = createFakeRedis({ autoDecodeEval: true });
    const workerA = createTelemetryLocalStore({
      createRedisClient: () => redis,
      claimStaleMs: 100,
      now: () => nowMs,
    });
    const workerB = createTelemetryLocalStore({
      createRedisClient: () => redis,
      claimStaleMs: 100,
      now: () => nowMs,
    });

    await workerA.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/race', occurredAt: '2026-12-07T15:00:00.000Z' }],
      null
    );

    const deliveredByB: ValidatedTelemetryEvent[] = [];
    const slowFailingRpcA = vi.fn(async () => {
      // Simulate workerA stalling past claimStaleMs while workerB reclaims & delivers
      nowMs += 200;
      await workerB.flushBuffered(
        {
          rpc: async (_fn, args) => {
            deliveredByB.push(...args.p_events);
            return { data: args.p_events.length, error: null };
          },
        },
        redis
      );
      return { data: null, error: new Error('workerA timed out') };
    });

    await workerA.flushBuffered({ rpc: slowFailingRpcA }, redis);
    expect(deliveredByB).toHaveLength(1);
    expect(deliveredByB[0].path).toBe('/race');
    expect(redis.pending).toHaveLength(0);
    expect(redis.inflight.size).toBe(0);
  });

  it('makes claiming idempotent for a given claimId when retried after new pending items arrive', async () => {
    const redis = createFakeRedis({ autoDecodeEval: true });
    const firstEvent = {
      name: 'pageview',
      appId: 'cozy',
      path: '/first',
      occurredAt: '2026-12-07T15:00:00.000Z',
    };
    const secondEvent = {
      name: 'pageview',
      appId: 'cozy',
      path: '/second',
      occurredAt: '2026-12-07T15:01:00.000Z',
    };
    await redis.rpush(TELEMETRY_EVENTS_QUEUE, JSON.stringify(firstEvent));

    const claimId = 'retry-claim-1';
    const keys = [
      TELEMETRY_EVENTS_QUEUE,
      TELEMETRY_EVENTS_INFLIGHT_INDEX,
      `${TELEMETRY_EVENTS_INFLIGHT_PREFIX}${claimId}`,
    ];
    const args = [claimId, '1000', '0', TELEMETRY_EVENTS_INFLIGHT_PREFIX];

    const firstAttempt = (await redis.eval(REDIS_CLAIM_SCRIPT, keys, args)) as ValidatedTelemetryEvent[];
    await redis.rpush(TELEMETRY_EVENTS_QUEUE, JSON.stringify(secondEvent));
    const retryAttempt = (await redis.eval(REDIS_CLAIM_SCRIPT, keys, args)) as ValidatedTelemetryEvent[];

    expect(firstAttempt.map((e) => e.path)).toEqual(['/first']);
    expect(retryAttempt.map((e) => e.path)).toEqual(['/first']);
    expect(redis.inflight.get(claimId)?.items).toHaveLength(1);
    expect(redis.pending).toHaveLength(1);

    const nextClaim = await claimRedisQueue(redis, 1001, 500, 'next-claim-2');
    expect(nextClaim?.entries.map((e) => e.event.path)).toEqual(['/second']);
  });

  it('trims committed chunks from the in-flight claim before crashing so stale recovery skips committed chunks', async () => {
    let nowMs = 3_000_000;
    const redis = createFakeRedis({ autoDecodeEval: true });
    const store = createTelemetryLocalStore({ createRedisClient: () => redis, claimStaleMs: 200, now: () => nowMs });
    const batch80: ValidatedTelemetryEvent[] = Array.from({ length: 80 }, (_, idx) => ({
      name: 'pageview',
      appId: 'cozy',
      path: `/chunk/${idx}`,
      occurredAt: '2026-12-07T15:00:00.000Z',
    }));
    await store.ingest(batch80, null);

    const delivered: ValidatedTelemetryEvent[] = [];
    const baseEval = redis.eval.bind(redis);
    const crashBeforeRequeueRedis: TelemetryRedisClient = {
      ...redis,
      async eval(script, keys, args) {
        if (script.includes('LPUSH')) throw new Error('process died before requeue');
        return baseEval(script, keys, args);
      },
    };

    let callCount = 0;
    await store.flushBuffered(
      {
        rpc: async (_fn, args) => {
          callCount += 1;
          if (callCount === 2) return { data: null, error: new Error('chunk 2 died') };
          delivered.push(...args.p_events);
          return { data: args.p_events.length, error: null };
        },
      },
      crashBeforeRequeueRedis
    );
    // Chunk 1 (50) committed and trimmed in-flight claim down to the remaining 30 uncommitted events
    expect(delivered).toHaveLength(50);
    expect(Array.from(redis.inflight.values())[0]?.items).toHaveLength(30);

    nowMs += 300;
    const recovered = await store.flushBuffered(
      {
        rpc: async (_fn, args) => {
          delivered.push(...args.p_events);
          return { data: args.p_events.length, error: null };
        },
      },
      redis
    );
    expect(recovered).toEqual({ flushed: 30, remaining: 0, failed: false });
    expect(delivered.map((e) => e.path)).toEqual(batch80.map((e) => e.path));
  });

  it('never copies claimed Redis events to local fallback and deduplicates uncertain requeues by deliveryId', async () => {
    const storePath = path.join(tempDir, 'no-dup-fallback.ndjson');
    const redis = createFakeRedis({ autoDecodeEval: true });
    const store = createTelemetryLocalStore({ storePath, createRedisClient: () => redis, claimStaleMs: 100 });
    await store.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/from-redis', occurredAt: '2026-12-07T15:00:00.000Z' }],
      null
    );

    const baseEval = redis.eval.bind(redis);
    const uncertainRequeueRedis: TelemetryRedisClient = {
      ...redis,
      async eval(script, keys, args) {
        const res = await baseEval(script, keys, args);
        if (script.includes('LPUSH')) throw new Error('requeue committed on Redis but HTTP reply was lost');
        return res;
      },
    };

    const res = await store.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/new-intake', occurredAt: '2026-12-07T15:01:00.000Z' }],
      { rpc: async () => ({ data: null, error: new Error('supabase offline') }) },
      uncertainRequeueRedis
    );
    expect(res).toEqual({ mode: 'local-store', accepted: 1, flushedFromLocal: 0, bufferedCount: 1 });

    const localContents = await readFile(storePath, 'utf8');
    expect(localContents).toContain('/new-intake');
    expect(localContents).not.toContain('/from-redis');

    const delivered: ValidatedTelemetryEvent[] = [];
    const flushed = await store.flushBuffered(
      {
        rpc: async (_fn, args) => {
          delivered.push(...args.p_events);
          return { data: args.p_events.length, error: null };
        },
      },
      redis
    );
    expect(flushed).toEqual({ flushed: 2, remaining: 0, failed: false });
    expect(delivered.map((e) => e.path)).toEqual(['/from-redis', '/new-intake']);
  });

  it('keeps requeue retry-stable on lost HTTP reply without duplicating intake events', async () => {
    const redis = createFakeRedis({ autoDecodeEval: true });
    const store = createTelemetryLocalStore({ createRedisClient: () => redis });
    await store.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/queued-1', occurredAt: '2026-12-07T15:00:00.000Z' }],
      null
    );

    const baseEval = redis.eval.bind(redis);
    let retried = false;
    const retryingRedis: TelemetryRedisClient = {
      ...redis,
      async eval(script, keys, args) {
        if (script.includes('LPUSH') && !retried) {
          retried = true;
          await baseEval(script, keys, args);
          return baseEval(script, keys, args);
        }
        return baseEval(script, keys, args);
      },
    };

    const res = await store.ingest(
      [{ name: 'pageview', appId: 'cozy', path: '/intake-2', occurredAt: '2026-12-07T15:01:00.000Z' }],
      { rpc: async () => ({ data: null, error: new Error('rpc down') }) },
      retryingRedis
    );
    expect(retried).toBe(true);
    expect(res).toEqual({ mode: 'redis-queue', accepted: 1, flushedFromLocal: 0, bufferedCount: 2 });
    expect(redis.pending).toHaveLength(2);
    expect(redis.inflight.size).toBe(0);
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTelemetryLocalStore, type TelemetryRedisClient } from '../lib/telemetry/localStore';
import { parseTelemetryBatch, type ValidatedTelemetryEvent } from '../lib/telemetry/validation';
import { publicCorsHeaders } from '../lib/public-edge';
import { GET as telemetryGet, OPTIONS as telemetryOptions, POST as telemetryPost } from '../app/api/telemetry/route';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
}));

import { HubTelemetryProvider } from '../components/telemetry/HubTelemetryProvider';

function createFakeRedis(): TelemetryRedisClient {
  const list: string[] = [];
  return {
    async eval(_script, _keys) {
      return list.splice(0, list.length);
    },
    async rpush(_key, ...elements) {
      list.push(...elements);
      return list.length;
    },
    async ltrim(_key, start, stop) {
      if (start < 0 && stop === -1) {
        const keep = Math.abs(start);
        if (list.length > keep) {
          list.splice(0, list.length - keep);
        }
      }
      return 'OK';
    },
    async llen() {
      return list.length;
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
    expect(
      parseTelemetryBatch({
        events: [
          {
            name: 'pageview',
            appId: 'cozy',
            path: '/',
            occurredAt: '2026-12-07T15:00:00.000Z',
            payload: { accessToken: 'secret' },
          },
        ],
      })
    ).toBeNull();

    expect(
      parseTelemetryBatch({
        events: [
          {
            name: 'pageview',
            appId: 'cozy',
            path: '/?token=abc',
            occurredAt: '2026-12-07T15:00:00.000Z',
          },
        ],
      })
    ).toBeNull();

    expect(
      parseTelemetryBatch({
        events: [
          {
            name: 'pageview',
            appId: 'cozy',
            path: '/',
            occurredAt: '2026-12-07T15:00:00.000Z',
            payload: { blob: 'x'.repeat(5000) },
          },
        ],
      })
    ).toBeNull();

    const chunkedOversizeBatch = Array.from({ length: 12 }, (_, idx) => ({
      name: 'pageview',
      appId: 'cozy',
      path: `/p/${idx}`,
      occurredAt: '2026-12-07T15:00:00.000Z',
      payload: { detail: 'y'.repeat(3000) },
    }));
    expect(parseTelemetryBatch({ events: chunkedOversizeBatch })).toBeNull();

    expect(
      parseTelemetryBatch(
        {
          name: 'app_directory_launch',
          appId: 'sunshade-hub',
          path: '/dashboard',
          occurredAt: '2026-12-07T15:00:00.000Z',
          payload: { targetApp: 'cozy' },
        },
        { allowSingleEvent: true }
      )
    ).toHaveLength(1);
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
      if (call === 2) {
        return { data: null, error: new Error('chunk 2 failed') };
      }
      delivered.push(...args.p_events);
      return { data: args.p_events.length, error: null };
    });

    const res1 = await store.ingest(
      [
        {
          name: 'pageview',
          appId: 'cozy',
          path: '/item/50',
          occurredAt: '2026-12-07T15:01:00.000Z',
        },
      ],
      { rpc: partialRpc }
    );

    expect(res1).toEqual({
      mode: 'local-store',
      accepted: 1,
      flushedFromLocal: 50,
      bufferedCount: 1,
    });
    expect(delivered).toHaveLength(50);

    const res2 = await store.ingest(
      [
        {
          name: 'pageview',
          appId: 'cozy',
          path: '/item/51',
          occurredAt: '2026-12-07T15:02:00.000Z',
        },
      ],
      { rpc: partialRpc }
    );

    expect(res2).toEqual({
      mode: 'rollup',
      accepted: 1,
      flushedFromLocal: 1,
      bufferedCount: 0,
    });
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
});

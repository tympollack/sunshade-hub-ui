import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTelemetryLocalStore } from '../lib/telemetry/localStore';
import { parseTelemetryBatch } from '../lib/telemetry/validation';
import { publicCorsHeaders } from '../lib/public-edge';
import { GET as telemetryGet, OPTIONS as telemetryOptions, POST as telemetryPost } from '../app/api/telemetry/route';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
}));

import { HubTelemetryProvider } from '../components/telemetry/HubTelemetryProvider';

describe('Hub Edge Telemetry Collector & Local Store', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'sunshade-telemetry-test-'));
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUNSHADE_TELEMETRY_STORE_PATH = path.join(tempDir, 'events.ndjson');
  });

  afterEach(async () => {
    delete process.env.SUNSHADE_TELEMETRY_STORE_PATH;
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('rejects batches containing forbidden identity/wallet/token keys or query params', () => {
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

  it('buffers events to local NDJSON store when offline and rolls them up on recovery', async () => {
    const storePath = path.join(tempDir, 'local-store.ndjson');
    const store = createTelemetryLocalStore({ storePath });

    const offlineResult = await store.ingest(
      [
        {
          name: 'pageview',
          appId: 'cozy',
          path: '/feed',
          occurredAt: '2026-12-07T15:00:00.000Z',
        },
      ],
      null
    );

    expect(offlineResult).toEqual({
      mode: 'local-store',
      accepted: 1,
      flushedFromLocal: 0,
      bufferedCount: 1,
    });
    expect((await store.getStatus()).bufferedCount).toBe(1);

    const rpc = vi.fn(async () => ({ data: 2, error: null }));
    const rollupResult = await store.ingest(
      [
        {
          name: 'pageview',
          appId: 'patchwork',
          path: '/audit',
          occurredAt: '2026-12-07T15:01:00.000Z',
        },
      ],
      { rpc }
    );

    expect(rpc).toHaveBeenCalledWith('record_public_analytics_events', {
      p_events: [
        {
          name: 'pageview',
          appId: 'cozy',
          path: '/feed',
          occurredAt: '2026-12-07T15:00:00.000Z',
        },
        {
          name: 'pageview',
          appId: 'patchwork',
          path: '/audit',
          occurredAt: '2026-12-07T15:01:00.000Z',
        },
      ],
    });
    expect(rollupResult).toEqual({
      mode: 'rollup',
      accepted: 1,
      flushedFromLocal: 1,
      bufferedCount: 0,
    });
    expect((await store.getStatus()).bufferedCount).toBe(0);
  });

  it('handles POST, GET, and OPTIONS on /api/telemetry with primary-domain CORS', async () => {
    const badReq = new NextRequest('https://hub.sunshade.icu/api/telemetry', {
      method: 'POST',
      headers: { origin: 'https://cozy.sunshade.icu' },
      body: JSON.stringify({ events: [{ name: 'Bad Name', appId: 'cozy', path: '/', occurredAt: '2026-12-07T15:00:00Z' }] }),
    });
    const badRes = await telemetryPost(badReq);
    expect(badRes.status).toBe(400);

    const postReq = new NextRequest('https://hub.sunshade.icu/api/telemetry', {
      method: 'POST',
      headers: { origin: 'https://cozy.sunshade.icu' },
      body: JSON.stringify({
        events: [
          {
            name: 'pageview',
            appId: 'cozy',
            path: '/feed',
            occurredAt: '2026-12-07T15:00:00.000Z',
          },
        ],
      }),
    });
    const postRes = await telemetryPost(postReq);
    expect(postRes.status).toBe(202);
    expect(postRes.headers.get('Access-Control-Allow-Origin')).toBe('https://cozy.sunshade.icu');

    const getRes = await telemetryGet(new NextRequest('https://hub.sunshade.icu/api/telemetry'));
    expect(getRes.status).toBe(200);
    const statusJson = await getRes.json();
    expect(statusJson.status).toBe('ok');
    expect(statusJson.bufferedCount).toBeGreaterThanOrEqual(1);

    const optRes = await telemetryOptions(
      new NextRequest('https://hub.sunshade.icu/api/telemetry', {
        method: 'OPTIONS',
        headers: { origin: 'https://patchwork-stag.sunshade.icu' },
      })
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('https://patchwork-stag.sunshade.icu');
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

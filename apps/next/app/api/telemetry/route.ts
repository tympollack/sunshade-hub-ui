import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../lib/public-edge';
import { defaultTelemetryStore } from '../../../lib/telemetry/localStore';
import { parseTelemetryBatch } from '../../../lib/telemetry/validation';

export const dynamic = 'force-dynamic';

function tryServiceClient() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  try {
    return createServiceClient();
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const events = parseTelemetryBatch(body, { allowSingleEvent: true });

  if (!events) {
    return publicJson(
      req,
      { error: 'Invalid telemetry event batch' },
      { status: 400, cacheControl: 'no-store' }
    );
  }

  const result = await defaultTelemetryStore.ingest(events, tryServiceClient());
  const res = publicJson(req, result, { status: 202, cacheControl: 'no-store' });
  res.headers.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  return res;
}

export async function GET(req: NextRequest) {
  const status = await defaultTelemetryStore.getStatus();
  const res = publicJson(req, status, { status: 200, cacheControl: 'no-store' });
  res.headers.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  return res;
}

export async function OPTIONS(req: NextRequest) {
  const res = publicOptions(req);
  res.headers.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

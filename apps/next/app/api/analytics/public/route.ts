import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../../lib/public-edge';
import { parseTelemetryBatch } from '../../../../lib/telemetry/validation';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const events = parseTelemetryBatch(body);

  if (!events) {
    return publicJson(req, { error: 'Invalid analytics event batch' }, { status: 400, cacheControl: 'no-store' });
  }

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase.rpc('record_public_analytics_events', {
      p_events: events,
    });

    if (error) {
      return publicJson(req, { error: 'Failed to store analytics events' }, { status: 502, cacheControl: 'no-store' });
    }

    const res = publicJson(req, { accepted: Number(data ?? events.length) }, { status: 202, cacheControl: 'no-store' });
    res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    return res;
  } catch {
    return publicJson(req, { error: 'Analytics intake is temporarily unavailable' }, { status: 503, cacheControl: 'no-store' });
  }
}

export async function OPTIONS(req: NextRequest) {
  const res = publicOptions(req);
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

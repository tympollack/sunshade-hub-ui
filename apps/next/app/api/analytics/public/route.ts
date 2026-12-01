import type { NextRequest } from 'next/server';
import { publicJson, publicOptions } from '../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,80}$/;
const FORBIDDEN_KEY_PATTERN = /(^|_)(email|user_?id|session|token|wallet|ip|cookie|password|secret)(_|$)/i;

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 4 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item, depth + 1));
  if (typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, nested]) => FORBIDDEN_KEY_PATTERN.test(key) || hasForbiddenKey(nested, depth + 1)
  );
}

function validEvent(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false;
  const row = event as Record<string, unknown>;
  return (
    typeof row.name === 'string' &&
    EVENT_NAME_PATTERN.test(row.name) &&
    typeof row.appId === 'string' &&
    row.appId.length <= 80 &&
    typeof row.path === 'string' &&
    row.path.length <= 240 &&
    typeof row.occurredAt === 'string' &&
    !Number.isNaN(Date.parse(row.occurredAt)) &&
    !hasForbiddenKey(row.payload)
  );
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const events = Array.isArray(body?.events) ? body.events : null;

  if (!events || events.length === 0 || events.length > 50 || !events.every(validEvent)) {
    return publicJson(req, { error: 'Invalid analytics event batch' }, { status: 400, cacheControl: 'no-store' });
  }

  const res = publicJson(req, { accepted: events.length }, { status: 202, cacheControl: 'no-store' });
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  return res;
}

export async function OPTIONS(req: NextRequest) {
  const res = publicOptions(req);
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

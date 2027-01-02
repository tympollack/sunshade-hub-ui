import { NextRequest } from 'next/server';
import { getUserFromToken } from '../../../../lib/supabase-server';
import {
  getDailyRallyStatus,
  incrementDailyRallyCounter,
} from '../../../../lib/dartup/dailyRallyCounter';
import { dartupApiJson, dartupApiOptions } from '../../../../lib/dartup/dartupApiCors';

async function requireUser(req: NextRequest) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = token ? await getUserFromToken(token) : null;
  return user?.id ? user : null;
}

/**
 * OPTIONS /api/dartup/rally-counter
 * Unauthenticated CORS preflight for the cross-origin Dart Up PWA.
 */
export async function OPTIONS(req: NextRequest) {
  return dartupApiOptions(req);
}

/**
 * GET /api/dartup/rally-counter
 * Returns the authenticated pilot's current daily match participation status.
 * Fails soft (200 with `degraded: true`) when Upstash Redis is unreachable.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) {
    return dartupApiJson(req, { error: 'Authentication required.' }, { status: 401 });
  }

  const status = await getDailyRallyStatus(user.id);
  return dartupApiJson(req, status, { status: 200 });
}

/**
 * POST /api/dartup/rally-counter
 * Atomically increments the authenticated pilot's daily match counter in
 * Upstash Redis (`dartup:rally:{utc_date}:{user_id}`) with TTL expiring at the
 * next UTC midnight. Fails soft (200 with `degraded: true`) if Redis is down.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) {
    return dartupApiJson(req, { error: 'Authentication required.' }, { status: 401 });
  }

  const result = await incrementDailyRallyCounter(user.id);
  return dartupApiJson(req, result, { status: 200 });
}

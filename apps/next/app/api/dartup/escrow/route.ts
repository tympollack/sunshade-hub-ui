import { NextRequest } from 'next/server';
import { createServiceClient, getUserFromToken } from '../../../../lib/supabase-server';
import { dartupApiJson, dartupApiOptions } from '../../../../lib/dartup/dartupApiCors';
import {
  hasValidEscrowServiceKey,
  isPositiveInteger,
  isProfileAdmin,
  isUuid,
  isValidIdempotencyKey,
  lockMatchEntry,
  refundTournamentMatch,
  settleTournamentMatch,
} from '../../../../lib/dartup/tournamentEscrow';

async function resolveCaller(req: NextRequest, service: any): Promise<{
  authenticated: boolean;
  userId: string | null;
  isPrivileged: boolean;
}> {
  if (hasValidEscrowServiceKey(req.headers.get('x-escrow-service-key'))) {
    return { authenticated: true, userId: null, isPrivileged: true };
  }

  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) {
    return { authenticated: false, userId: null, isPrivileged: false };
  }

  const user = await getUserFromToken(token);
  if (!user?.id) {
    return { authenticated: false, userId: null, isPrivileged: false };
  }

  const admin = await isProfileAdmin(service, user.id);
  return { authenticated: true, userId: user.id, isPrivileged: admin };
}

function resolveIdempotencyKey(req: NextRequest, bodyKey: unknown): {
  key?: string;
  error?: string;
} {
  const headerKey = req.headers.get('idempotency-key')?.trim() || '';
  const bodyStr = typeof bodyKey === 'string' ? bodyKey.trim() : '';

  if (headerKey && bodyStr && headerKey !== bodyStr) {
    return { error: 'Idempotency-Key header and body idempotency_key must match.' };
  }

  const candidate = headerKey || bodyStr;
  if (!isValidIdempotencyKey(candidate)) {
    return { error: 'A non-empty idempotency_key (max 160 chars) is required.' };
  }

  return { key: candidate };
}

/**
 * OPTIONS /api/dartup/escrow
 * Unauthenticated CORS preflight for the cross-origin Dart Up PWA.
 */
export async function OPTIONS(req: NextRequest) {
  return dartupApiOptions(req);
}

/**
 * POST /api/dartup/escrow
 *
 * P2P tournament escrow gateway backed by atomic, idempotent `dart_up` RPCs:
 * - `action: "lock_entry"`: Authenticated player (own user_id only) or admin/service.
 * - `action: "settle"`: Admin or escrow service key only.
 * - `action: "refund"`: Admin or escrow service key only (aborted match before start).
 */
export async function POST(req: NextRequest) {
  try {
    const service = createServiceClient();
    const caller = await resolveCaller(req, service);
    if (!caller.authenticated) {
      return dartupApiJson(req, { error: 'Authentication required.' }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return dartupApiJson(req, { error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const matchId = typeof body.match_id === 'string' ? body.match_id.trim() : '';
    if (!isUuid(matchId)) {
      return dartupApiJson(req, { error: 'Valid UUID match_id is required.' }, { status: 400 });
    }

    const idemp = resolveIdempotencyKey(req, body.idempotency_key);
    if (idemp.error || !idemp.key) {
      return dartupApiJson(req, { error: idemp.error }, { status: 400 });
    }

    if (action === 'lock_entry') {
      const userId = typeof body.user_id === 'string' ? body.user_id.trim() : '';
      const amountSht = body.amount_sht;
      if (!isUuid(userId)) {
        return dartupApiJson(req, { error: 'Valid UUID user_id is required.' }, { status: 400 });
      }
      if (!isPositiveInteger(amountSht)) {
        return dartupApiJson(
          req,
          { error: 'amount_sht must be a positive whole-token integer.' },
          { status: 400 }
        );
      }
      if (!caller.isPrivileged && caller.userId !== userId) {
        return dartupApiJson(
          req,
          { error: 'Forbidden: Cannot lock tournament entry for another user.' },
          { status: 403 }
        );
      }

      const metadata =
        body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
          ? (body.metadata as Record<string, unknown>)
          : {};

      const result = await lockMatchEntry(service, {
        matchId,
        userId,
        amountSht,
        idempotencyKey: idemp.key,
        metadata,
      });

      if (!result.ok) {
        return dartupApiJson(req, { error: result.error }, { status: result.status });
      }
      return dartupApiJson(req, result.data, { status: 200 });
    }

    if (action === 'settle') {
      if (!caller.isPrivileged) {
        return dartupApiJson(
          req,
          { error: 'Forbidden: Only escrow service or admin can settle matches.' },
          { status: 403 }
        );
      }

      const winnerId = typeof body.winner_id === 'string' ? body.winner_id.trim() : '';
      if (!isUuid(winnerId)) {
        return dartupApiJson(req, { error: 'Valid UUID winner_id is required.' }, { status: 400 });
      }

      const result = await settleTournamentMatch(service, {
        matchId,
        winnerId,
        idempotencyKey: idemp.key,
      });

      if (!result.ok) {
        return dartupApiJson(req, { error: result.error }, { status: result.status });
      }
      return dartupApiJson(req, result.data, { status: 200 });
    }

    if (action === 'refund') {
      if (!caller.isPrivileged) {
        return dartupApiJson(
          req,
          { error: 'Forbidden: Only escrow service or admin can refund matches.' },
          { status: 403 }
        );
      }

      const reason =
        typeof body.reason === 'string' && body.reason.trim().length > 0
          ? body.reason.trim().slice(0, 240)
          : null;

      const result = await refundTournamentMatch(service, {
        matchId,
        idempotencyKey: idemp.key,
        reason,
      });

      if (!result.ok) {
        return dartupApiJson(req, { error: result.error }, { status: result.status });
      }
      return dartupApiJson(req, result.data, { status: 200 });
    }

    return dartupApiJson(
      req,
      { error: 'Unknown escrow action. Expected lock_entry, settle, or refund.' },
      { status: 400 }
    );
  } catch (err: any) {
    return dartupApiJson(
      req,
      { error: err?.message || 'Tournament escrow request failed.' },
      { status: 500 }
    );
  }
}

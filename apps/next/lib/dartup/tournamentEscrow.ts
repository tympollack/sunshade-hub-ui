import crypto from 'node:crypto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isValidIdempotencyKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= 160
  );
}

/**
 * Constant-time comparison for the server-to-server Dart Up escrow service key.
 * Fails closed whenever DARTUP_ESCROW_SERVICE_KEY is not configured.
 */
export function hasValidEscrowServiceKey(provided: string | null): boolean {
  const configured = process.env.DARTUP_ESCROW_SERVICE_KEY;
  if (!configured || !provided) return false;
  const bufA = Buffer.from(provided, 'utf8');
  const bufB = Buffer.from(configured, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function isProfileAdmin(service: any, userId: string): Promise<boolean> {
  const { data, error } = await service
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .maybeSingle();
  if (error || !data) return false;
  return data.role === 'admin' || data.role === 'super_admin';
}

export function mapEscrowRpcErrorStatus(message: string): number {
  if (/Conflict:/i.test(message)) return 409;
  if (/Insufficient utility balance/i.test(message)) return 409;
  if (/Cannot (lock entry|settle escrow|refund escrow)/i.test(message)) return 409;
  if (/Escrow not found/i.test(message)) return 404;
  if (/Forbidden/i.test(message)) return 403;
  if (/required|must be|Invalid/i.test(message)) return 400;
  return 500;
}

export interface EscrowRpcResult {
  ok: boolean;
  status: number;
  data?: Record<string, unknown>;
  error?: string;
}

export async function lockMatchEntry(
  service: any,
  params: {
    matchId: string;
    userId: string;
    amountSht: number;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  }
): Promise<EscrowRpcResult> {
  const { data, error } = await service.schema('dart_up').rpc('lock_match_entry', {
    p_match_id: params.matchId,
    p_user_id: params.userId,
    p_amount: params.amountSht,
    p_idempotency_key: params.idempotencyKey,
    p_metadata: params.metadata ?? {},
  });

  if (error) {
    const msg = error.message || 'Failed to lock tournament escrow entry.';
    return { ok: false, status: mapEscrowRpcErrorStatus(msg), error: msg };
  }

  return { ok: true, status: 200, data: (data ?? {}) as Record<string, unknown> };
}

export async function settleTournamentMatch(
  service: any,
  params: {
    matchId: string;
    winnerId: string;
    idempotencyKey: string;
  }
): Promise<EscrowRpcResult> {
  const { data, error } = await service
    .schema('dart_up')
    .rpc('settle_match_escrow_idempotent', {
      p_match_id: params.matchId,
      p_winner_id: params.winnerId,
      p_idempotency_key: params.idempotencyKey,
    });

  if (error) {
    const msg = error.message || 'Failed to settle tournament escrow.';
    return { ok: false, status: mapEscrowRpcErrorStatus(msg), error: msg };
  }

  return { ok: true, status: 200, data: (data ?? {}) as Record<string, unknown> };
}

export async function refundTournamentMatch(
  service: any,
  params: {
    matchId: string;
    idempotencyKey: string;
    reason?: string | null;
  }
): Promise<EscrowRpcResult> {
  const { data, error } = await service.schema('dart_up').rpc('refund_match_escrow', {
    p_match_id: params.matchId,
    p_idempotency_key: params.idempotencyKey,
    p_reason: params.reason ?? null,
  });

  if (error) {
    const msg = error.message || 'Failed to refund tournament escrow.';
    return { ok: false, status: mapEscrowRpcErrorStatus(msg), error: msg };
  }

  return { ok: true, status: 200, data: (data ?? {}) as Record<string, unknown> };
}

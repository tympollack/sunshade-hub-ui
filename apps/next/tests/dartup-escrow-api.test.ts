import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { OPTIONS, POST } from '../app/api/dartup/escrow/route';

const { mockGetUserFromToken, mockCreateServiceClient } = vi.hoisted(() => ({
  mockGetUserFromToken: vi.fn(),
  mockCreateServiceClient: vi.fn(),
}));

vi.mock('../lib/supabase-server', () => ({
  getUserFromToken: mockGetUserFromToken,
  createServiceClient: mockCreateServiceClient,
}));

const MATCH_ID = '11111111-1111-4111-8111-111111111111';
const USER_1 = '22222222-2222-4222-8222-222222222222';
const USER_2 = '33333333-3333-4333-8333-333333333333';

function createFakeService(options: { role?: string } = {}) {
  const balances = new Map<string, number>([
    [USER_1, 500],
    [USER_2, 500],
  ]);
  const lockedByKey = new Map<string, { matchId: string; userId: string; amount: number }>();
  const escrows = new Map<
    string,
    { status: 'locked' | 'settled' | 'refunded'; total: number; winnerId?: string; settlementKey?: string; refundKey?: string }
  >();

  const rpc = vi.fn(async (name: string, args: Record<string, any>) => {
    if (name === 'lock_match_entry') {
      const existing = lockedByKey.get(args.p_idempotency_key);
      if (existing) {
        if (
          existing.matchId !== args.p_match_id ||
          existing.userId !== args.p_user_id ||
          existing.amount !== args.p_amount
        ) {
          return { data: null, error: { message: 'Conflict: idempotency key mismatch' } };
        }
        return {
          data: {
            success: true,
            status: 'already_locked',
            match_id: args.p_match_id,
            user_id: args.p_user_id,
            amount: args.p_amount,
            total_escrow_amount: escrows.get(args.p_match_id)?.total ?? 0,
            idempotency_key: args.p_idempotency_key,
            current_balance: balances.get(args.p_user_id) ?? 0,
          },
          error: null,
        };
      }

      const bal = balances.get(args.p_user_id) ?? 0;
      if (bal < args.p_amount) {
        return { data: null, error: { message: 'Insufficient utility balance' } };
      }

      const escrow = escrows.get(args.p_match_id) ?? { status: 'locked' as const, total: 0 };
      if (escrow.status !== 'locked') {
        return { data: null, error: { message: 'Cannot lock entry for finalized match escrow' } };
      }
      balances.set(args.p_user_id, bal - args.p_amount);
      escrow.total += args.p_amount;
      escrows.set(args.p_match_id, escrow);
      lockedByKey.set(args.p_idempotency_key, {
        matchId: args.p_match_id,
        userId: args.p_user_id,
        amount: args.p_amount,
      });

      return {
        data: {
          success: true,
          status: 'entry_locked',
          match_id: args.p_match_id,
          user_id: args.p_user_id,
          amount: args.p_amount,
          total_escrow_amount: escrow.total,
          idempotency_key: args.p_idempotency_key,
          new_balance: balances.get(args.p_user_id),
        },
        error: null,
      };
    }

    if (name === 'settle_match_escrow_idempotent') {
      const escrow = escrows.get(args.p_match_id);
      if (!escrow) return { data: null, error: { message: 'Escrow not found' } };
      if (escrow.status === 'settled') {
        if (escrow.winnerId === args.p_winner_id) {
          return {
            data: {
              success: true,
              status: 'already_settled',
              match_id: args.p_match_id,
              winner_id: args.p_winner_id,
              payout: escrow.total,
              idempotency_key: escrow.settlementKey,
              winner_current_balance: balances.get(args.p_winner_id) ?? 0,
            },
            error: null,
          };
        }
        return { data: null, error: { message: 'Conflict: already settled to different winner' } };
      }
      if (escrow.status !== 'locked') {
        return { data: null, error: { message: `Cannot settle escrow with status ${escrow.status}` } };
      }
      escrow.status = 'settled';
      escrow.winnerId = args.p_winner_id;
      escrow.settlementKey = args.p_idempotency_key;
      balances.set(args.p_winner_id, (balances.get(args.p_winner_id) ?? 0) + escrow.total);
      return {
        data: {
          success: true,
          status: 'escrow_settled',
          match_id: args.p_match_id,
          winner_id: args.p_winner_id,
          payout: escrow.total,
          idempotency_key: args.p_idempotency_key,
          winner_balance: balances.get(args.p_winner_id),
        },
        error: null,
      };
    }

    if (name === 'refund_match_escrow') {
      const escrow = escrows.get(args.p_match_id);
      if (!escrow) return { data: null, error: { message: 'Escrow not found' } };
      if (escrow.status === 'refunded') {
        return {
          data: {
            success: true,
            status: 'already_refunded',
            match_id: args.p_match_id,
            refunded_amount: escrow.total,
            idempotency_key: escrow.refundKey,
          },
          error: null,
        };
      }
      if (escrow.status !== 'locked') {
        return { data: null, error: { message: `Cannot refund escrow with status ${escrow.status}` } };
      }
      let entriesRefunded = 0;
      for (const entry of Array.from(lockedByKey.values())) {
        if (entry.matchId === args.p_match_id) {
          balances.set(entry.userId, (balances.get(entry.userId) ?? 0) + entry.amount);
          entriesRefunded += 1;
        }
      }
      escrow.status = 'refunded';
      escrow.refundKey = args.p_idempotency_key;
      return {
        data: {
          success: true,
          status: 'escrow_refunded',
          match_id: args.p_match_id,
          refunded_amount: escrow.total,
          entries_refunded: entriesRefunded,
          idempotency_key: args.p_idempotency_key,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `Unexpected RPC ${name}` } };
  });

  const service = {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn(async () => ({
            data: options.role ? { role: options.role } : { role: 'user' },
            error: null,
          })),
        })),
      })),
    })),
    schema: vi.fn(() => ({ rpc })),
  };

  return { service, rpc, balances };
}

describe('TASK-TOURNAMENT-ESCROW-SERVICE: /api/dartup/escrow', () => {
  const originalServiceKey = process.env.DARTUP_ESCROW_SERVICE_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DARTUP_ESCROW_SERVICE_KEY = 'test-escrow-secret-key';
    mockGetUserFromToken.mockResolvedValue({ id: USER_1 });
  });

  afterEach(() => {
    if (originalServiceKey === undefined) {
      delete process.env.DARTUP_ESCROW_SERVICE_KEY;
    } else {
      process.env.DARTUP_ESCROW_SERVICE_KEY = originalServiceKey;
    }
  });

  it('allows CORS preflight with Idempotency-Key header', async () => {
    const res = await OPTIONS(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'OPTIONS',
        headers: { Origin: 'https://dartup-stag.sunshade.icu' },
      })
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(
      'https://dartup-stag.sunshade.icu'
    );
    expect(res.headers.get('access-control-allow-headers')).toContain('Idempotency-Key');
  });

  it('locks entries idempotently and rejects duplicate charges and cross-user locks', async () => {
    const fake = createFakeService({ role: 'user' });
    mockCreateServiceClient.mockReturnValue(fake.service);

    // Cross-user lock rejected for non-admin
    const forbidden = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer player-1',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'lock_other_user',
        },
        body: JSON.stringify({
          action: 'lock_entry',
          match_id: MATCH_ID,
          user_id: USER_2,
          amount_sht: 100,
        }),
      })
    );
    expect(forbidden.status).toBe(403);

    // First lock succeeds
    const first = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer player-1',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'lock_p1_m1',
        },
        body: JSON.stringify({
          action: 'lock_entry',
          match_id: MATCH_ID,
          user_id: USER_1,
          amount_sht: 100,
        }),
      })
    );
    expect(first.status).toBe(200);
    expect((await first.json()).status).toBe('entry_locked');
    expect(fake.balances.get(USER_1)).toBe(400);

    // Duplicate lock with same idempotency key does NOT double-charge
    const replay = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer player-1',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'lock_p1_m1',
        },
        body: JSON.stringify({
          action: 'lock_entry',
          match_id: MATCH_ID,
          user_id: USER_1,
          amount_sht: 100,
        }),
      })
    );
    expect(replay.status).toBe(200);
    expect((await replay.json()).status).toBe('already_locked');
    expect(fake.balances.get(USER_1)).toBe(400);

    // Mismatched header and body idempotency key rejected
    const mismatch = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer player-1',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'header_key',
        },
        body: JSON.stringify({
          action: 'lock_entry',
          match_id: MATCH_ID,
          user_id: USER_1,
          amount_sht: 100,
          idempotency_key: 'body_key',
        }),
      })
    );
    expect(mismatch.status).toBe(400);
  });

  it('requires privileged caller for settle/refund and executes idempotent settlement', async () => {
    const fake = createFakeService({ role: 'user' });
    mockCreateServiceClient.mockReturnValue(fake.service);

    // Non-admin player cannot self-settle or self-refund
    const badSettle = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer player-1',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'settle_forged',
        },
        body: JSON.stringify({ action: 'settle', match_id: MATCH_ID, winner_id: USER_1 }),
      })
    );
    expect(badSettle.status).toBe(403);

    const badRefund = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer player-1',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'refund_forged',
        },
        body: JSON.stringify({ action: 'refund', match_id: MATCH_ID }),
      })
    );
    expect(badRefund.status).toBe(403);

    // Service key locks both players and settles idempotently
    for (const [uid, key] of [
      [USER_1, 'svc_lock_1'],
      [USER_2, 'svc_lock_2'],
    ] as const) {
      const r = await POST(
        new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
          method: 'POST',
          headers: {
            'x-escrow-service-key': 'test-escrow-secret-key',
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
          },
          body: JSON.stringify({
            action: 'lock_entry',
            match_id: MATCH_ID,
            user_id: uid,
            amount_sht: 100,
          }),
        })
      );
      expect(r.status).toBe(200);
    }

    const settle1 = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          'x-escrow-service-key': 'test-escrow-secret-key',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'settle_m1',
        },
        body: JSON.stringify({ action: 'settle', match_id: MATCH_ID, winner_id: USER_1 }),
      })
    );
    expect(settle1.status).toBe(200);
    expect((await settle1.json()).status).toBe('escrow_settled');
    expect(fake.balances.get(USER_1)).toBe(600);

    // Replay settle does not double-pay
    const settle2 = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          'x-escrow-service-key': 'test-escrow-secret-key',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'settle_m1',
        },
        body: JSON.stringify({ action: 'settle', match_id: MATCH_ID, winner_id: USER_1 }),
      })
    );
    expect(settle2.status).toBe(200);
    expect((await settle2.json()).status).toBe('already_settled');
    expect(fake.balances.get(USER_1)).toBe(600);
  });

  it('refunds aborted match cleanly once and is idempotent on replay', async () => {
    const fake = createFakeService({ role: 'admin' });
    mockCreateServiceClient.mockReturnValue(fake.service);

    await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          'x-escrow-service-key': 'test-escrow-secret-key',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'lock_abort_1',
        },
        body: JSON.stringify({
          action: 'lock_entry',
          match_id: MATCH_ID,
          user_id: USER_1,
          amount_sht: 75,
        }),
      })
    );
    expect(fake.balances.get(USER_1)).toBe(425);

    const ref1 = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer admin-token',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'refund_abort_1',
        },
        body: JSON.stringify({
          action: 'refund',
          match_id: MATCH_ID,
          reason: 'match_aborted_before_start',
        }),
      })
    );
    expect(ref1.status).toBe(200);
    const refBody1 = await ref1.json();
    expect(refBody1.status).toBe('escrow_refunded');
    expect(refBody1.refunded_amount).toBe(75);
    expect(fake.balances.get(USER_1)).toBe(500);

    const ref2 = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/escrow', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer admin-token',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'refund_abort_1',
        },
        body: JSON.stringify({
          action: 'refund',
          match_id: MATCH_ID,
          reason: 'match_aborted_before_start',
        }),
      })
    );
    expect(ref2.status).toBe(200);
    expect((await ref2.json()).status).toBe('already_refunded');
    expect(fake.balances.get(USER_1)).toBe(500);
  });
});

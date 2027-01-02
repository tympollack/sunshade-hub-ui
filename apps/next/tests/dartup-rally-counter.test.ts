import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildRallyCounterKey,
  getDailyRallyStatus,
  getNextUtcMidnightEpochSeconds,
  getUtcDateString,
  incrementDailyRallyCounter,
  isDartUpGameName,
  type RallyRedisClient,
} from '../lib/dartup/dailyRallyCounter';
import { GET, OPTIONS, POST } from '../app/api/dartup/rally-counter/route';
import { POST as ingestPost } from '../app/api/matches/ingest/route';

const { mockGetUserFromToken, mockGetRedis } = vi.hoisted(() => ({
  mockGetUserFromToken: vi.fn(),
  mockGetRedis: vi.fn(),
}));

vi.mock('../lib/supabase-server', () => ({
  getUserFromToken: mockGetUserFromToken,
}));

vi.mock('../lib/redis', () => ({
  getRedis: mockGetRedis,
}));

/**
 * In-memory atomic Redis simulator implementing INCR + TTL + EXPIREAT semantics
 * to verify concurrency and midnight expiration behavior.
 */
function createInMemoryRallyRedis() {
  const values = new Map<string, number>();
  const expirations = new Map<string, number>();
  let evalCalls = 0;

  const client: RallyRedisClient = {
    async eval(_script: string, keys: string[], args: unknown[]): Promise<number> {
      evalCalls += 1;
      const key = keys[0];
      const expireAt = Number(args[0]);
      // Simulate microtask boundary to expose any non-atomic races in callers
      await Promise.resolve();
      const next = (values.get(key) ?? 0) + 1;
      values.set(key, next);
      if (!expirations.has(key)) {
        expirations.set(key, expireAt);
      }
      return next;
    },
    async get(key: string): Promise<number | null> {
      return values.has(key) ? values.get(key)! : null;
    },
  };

  return { client, values, expirations, getEvalCalls: () => evalCalls };
}

describe('TASK-API-RALLY-COUNTER: Upstash Redis Atomic Daily Match Counter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserFromToken.mockResolvedValue({ id: 'pilot-uuid-1' });
  });

  it('formats key as dartup:rally:{utc_date}:{user_id} and computes next UTC midnight TTL', () => {
    const now = new Date('2027-01-02T23:55:10.500Z');
    const utcDate = getUtcDateString(now);
    expect(utcDate).toBe('2027-01-02');
    expect(buildRallyCounterKey(utcDate, 'pilot-uuid-1')).toBe(
      'dartup:rally:2027-01-02:pilot-uuid-1'
    );
    expect(getNextUtcMidnightEpochSeconds(now)).toBe(
      Math.floor(Date.UTC(2027, 0, 3, 0, 0, 0, 0) / 1000)
    );
  });

  it('recognizes Dart Up game name variants', () => {
    expect(isDartUpGameName('Dart Up!')).toBe(true);
    expect(isDartUpGameName('dart-up')).toBe(true);
    expect(isDartUpGameName('dart_up')).toBe(true);
    expect(isDartUpGameName('War: Second Wind')).toBe(false);
  });

  it('increments atomically under concurrent completions with zero race conditions', async () => {
    const fake = createInMemoryRallyRedis();
    const now = new Date('2027-01-02T12:00:00.000Z');

    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        incrementDailyRallyCounter('pilot-uuid-1', {
          redis: fake.client,
          now,
          dailyCap: 5,
        })
      )
    );

    const counts = results.map((r) => r.matches_today).sort((a, b) => a - b);
    expect(counts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(fake.getEvalCalls()).toBe(12);

    const key = 'dartup:rally:2027-01-02:pilot-uuid-1';
    expect(fake.values.get(key)).toBe(12);
    expect(fake.expirations.get(key)).toBe(
      Math.floor(Date.UTC(2027, 0, 3, 0, 0, 0, 0) / 1000)
    );

    const fifth = results.find((r) => r.matches_today === 5)!;
    expect(fifth.reward_eligible).toBe(true);
    expect(fifth.remaining_for_cap).toBe(0);

    const sixth = results.find((r) => r.matches_today === 6)!;
    expect(sixth.reward_eligible).toBe(false);
    expect(sixth.remaining_for_cap).toBe(0);

    const first = results.find((r) => r.matches_today === 1)!;
    expect(first.reward_eligible).toBe(true);
    expect(first.remaining_for_cap).toBe(4);
  });

  it('fails soft without throwing when Redis is unreachable', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const brokenRedis: RallyRedisClient = {
      async eval() {
        throw new Error('ECONNREFUSED');
      },
      async get() {
        throw new Error('ECONNREFUSED');
      },
    };

    const now = new Date('2027-01-02T08:00:00.000Z');
    const inc = await incrementDailyRallyCounter('pilot-uuid-2', {
      redis: brokenRedis,
      now,
      dailyCap: 5,
    });
    expect(inc).toEqual({
      matches_today: 0,
      reward_eligible: false,
      remaining_for_cap: 5,
      utc_date: '2027-01-02',
      daily_cap: 5,
      key: 'dartup:rally:2027-01-02:pilot-uuid-2',
      degraded: true,
    });

    const status = await getDailyRallyStatus('pilot-uuid-2', {
      redis: brokenRedis,
      now,
      dailyCap: 5,
    });
    expect(status.degraded).toBe(true);
    expect(status.reward_eligible).toBe(false);
    warnSpy.mockRestore();
  });

  it('serves authenticated GET, POST, and OPTIONS on /api/dartup/rally-counter', async () => {
    const fake = createInMemoryRallyRedis();
    mockGetRedis.mockReturnValue(fake.client);

    const preflight = await OPTIONS(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/rally-counter', {
        method: 'OPTIONS',
        headers: { Origin: 'https://dartup-stag.sunshade.icu' },
      })
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      'https://dartup-stag.sunshade.icu'
    );
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Idempotency-Key');

    const unauth = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/rally-counter', {
        method: 'POST',
      })
    );
    expect(unauth.status).toBe(401);

    const incRes = await POST(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/rally-counter', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-jwt',
          Origin: 'https://dartup-stag.sunshade.icu',
        },
      })
    );
    expect(incRes.status).toBe(200);
    const incBody = await incRes.json();
    expect(incBody.matches_today).toBe(1);
    expect(incBody.reward_eligible).toBe(true);
    expect(incBody.remaining_for_cap).toBe(4);
    expect(incBody.key).toMatch(/^dartup:rally:\d{4}-\d{2}-\d{2}:pilot-uuid-1$/);

    const getRes = await GET(
      new NextRequest('https://hub-stag.sunshade.icu/api/dartup/rally-counter', {
        method: 'GET',
        headers: { Authorization: 'Bearer valid-jwt' },
      })
    );
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.matches_today).toBe(1);
  });

  it('attaches daily_rally in POST /api/matches/ingest for Dart Up matches and fails soft if counter errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = createInMemoryRallyRedis();
    const lpush = vi.fn().mockResolvedValue(1);
    mockGetRedis.mockReturnValue({ ...fake.client, lpush });

    const dartUpRes = await ingestPost(
      new NextRequest('https://hub-stag.sunshade.icu/api/matches/ingest', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-jwt',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          game_name: 'Dart Up!',
          opponent_name: 'Star Dart Boss',
          result: 'victory',
          match_type: 'ranked_sector',
          moves: 42,
        }),
      })
    );
    expect(dartUpRes.status).toBe(200);
    const dartUpBody = await dartUpRes.json();
    expect(dartUpBody.success).toBe(true);
    expect(dartUpBody.queued).toBe(true);
    expect(dartUpBody.daily_rally.matches_today).toBe(1);
    expect(dartUpBody.daily_rally.reward_eligible).toBe(true);

    // If counter eval fails while queue push succeeds, match completion still returns 200
    mockGetRedis.mockReturnValue({
      lpush,
      eval: vi.fn().mockRejectedValue(new Error('timeout')),
    });
    const degradedRes = await ingestPost(
      new NextRequest('https://hub-stag.sunshade.icu/api/matches/ingest', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-jwt',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          game_name: 'Dart Up!',
          opponent_name: 'Rival Pilot',
          result: 'defeat',
          match_type: 'ranked_sector',
          moves: 18,
        }),
      })
    );
    expect(degradedRes.status).toBe(200);
    const degradedBody = await degradedRes.json();
    expect(degradedBody.success).toBe(true);
    expect(degradedBody.daily_rally.degraded).toBe(true);
    expect(degradedBody.daily_rally.reward_eligible).toBe(false);

    // Non-Dart-Up game does not increment rally counter
    const evalSpy = vi.fn();
    mockGetRedis.mockReturnValue({ lpush, eval: evalSpy });
    const otherRes = await ingestPost(
      new NextRequest('https://hub-stag.sunshade.icu/api/matches/ingest', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-jwt',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          game_name: 'War: Second Wind',
          opponent_name: 'AI',
          result: 'win',
          match_type: 'skirmish',
          moves: 12,
        }),
      })
    );
    expect(otherRes.status).toBe(200);
    const otherBody = await otherRes.json();
    expect(otherBody.daily_rally).toBeUndefined();
    expect(evalSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

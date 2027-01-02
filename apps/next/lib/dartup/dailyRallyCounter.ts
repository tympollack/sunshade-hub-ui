import { getRedis } from '../redis';

/**
 * Default number of daily Dart Up! matches eligible for participation rewards.
 * Can be overridden with the DARTUP_DAILY_RALLY_CAP environment variable.
 */
export const DEFAULT_DAILY_RALLY_CAP = 5;

/**
 * Redis Lua script that atomically increments a pilot's daily rally counter
 * and ensures the key expires at the next UTC midnight.
 *
 * Checking `TTL < 0` inside the same script prevents a crash between INCR and
 * EXPIREAT from leaving a permanent key and eliminates race conditions across
 * concurrent match completions.
 */
export const INCREMENT_RALLY_COUNTER_SCRIPT = `
  local count = redis.call("INCR", KEYS[1])
  local ttl = redis.call("TTL", KEYS[1])
  if ttl < 0 then
    redis.call("EXPIREAT", KEYS[1], tonumber(ARGV[1]))
  end
  return count
`;

export interface RallyRedisClient {
  eval(script: string, keys: string[], args: unknown[]): Promise<unknown>;
  get?(key: string): Promise<unknown>;
}

export interface DailyRallyResult {
  matches_today: number;
  reward_eligible: boolean;
  remaining_for_cap: number;
  utc_date: string;
  daily_cap: number;
  key: string;
  degraded?: boolean;
}

export interface DailyRallyOptions {
  redis?: RallyRedisClient;
  now?: Date;
  dailyCap?: number;
}

/** Formats a Date as UTC `YYYY-MM-DD`. */
export function getUtcDateString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Returns Unix epoch seconds for the next UTC midnight strictly after `now`. */
export function getNextUtcMidnightEpochSeconds(now: Date = new Date()): number {
  const nextMidnightMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  return Math.floor(nextMidnightMs / 1000);
}

/** Builds the canonical Upstash Redis key: `dartup:rally:{utc_date}:{user_id}`. */
export function buildRallyCounterKey(utcDate: string, userId: string): string {
  return `dartup:rally:${utcDate}:${userId}`;
}

/** Resolves the configured positive integer daily rally cap. */
export function resolveDailyRallyCap(override?: number): number {
  if (typeof override === 'number' && Number.isInteger(override) && override > 0) {
    return override;
  }
  const envVal = process.env.DARTUP_DAILY_RALLY_CAP;
  if (envVal) {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_DAILY_RALLY_CAP;
}

/** Returns true when a submitted `game_name` belongs to Dart Up!. */
export function isDartUpGameName(gameName: string): boolean {
  return /^dart[\s_-]*up!?$/i.test(gameName.trim());
}

function buildResult(
  matchesToday: number,
  dailyCap: number,
  utcDate: string,
  key: string,
  degraded = false
): DailyRallyResult {
  const safeCount =
    Number.isFinite(matchesToday) && matchesToday >= 0 ? Math.floor(matchesToday) : 0;
  return {
    matches_today: safeCount,
    reward_eligible: !degraded && safeCount > 0 && safeCount <= dailyCap,
    remaining_for_cap: Math.max(0, dailyCap - safeCount),
    utc_date: utcDate,
    daily_cap: dailyCap,
    key,
    ...(degraded ? { degraded: true } : {}),
  };
}

/**
 * Atomically increments a pilot's daily Dart Up! match counter in Upstash Redis.
 *
 * Fails soft when Redis is unreachable or misconfigured so match completion is
 * never blocked; degraded responses report `reward_eligible: false`.
 */
export async function incrementDailyRallyCounter(
  userId: string,
  options: DailyRallyOptions = {}
): Promise<DailyRallyResult> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    throw new Error('userId is required to increment the daily rally counter');
  }

  const now = options.now ?? new Date();
  const utcDate = getUtcDateString(now);
  const expireAt = getNextUtcMidnightEpochSeconds(now);
  const dailyCap = resolveDailyRallyCap(options.dailyCap);
  const key = buildRallyCounterKey(utcDate, cleanUserId);

  try {
    const redis: RallyRedisClient = options.redis ?? getRedis();
    const raw = await redis.eval(INCREMENT_RALLY_COUNTER_SCRIPT, [key], [String(expireAt)]);
    const count = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(count) || count < 1) {
      console.warn('[dailyRallyCounter] Unexpected Redis INCR result:', raw);
      return buildResult(0, dailyCap, utcDate, key, true);
    }
    return buildResult(count, dailyCap, utcDate, key, false);
  } catch (error) {
    console.warn('[dailyRallyCounter] Redis unreachable, failing soft:', error);
    return buildResult(0, dailyCap, utcDate, key, true);
  }
}

/**
 * Reads a pilot's current daily Dart Up! match count without incrementing.
 * Fails soft when Redis is unreachable or misconfigured.
 */
export async function getDailyRallyStatus(
  userId: string,
  options: DailyRallyOptions = {}
): Promise<DailyRallyResult> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    throw new Error('userId is required to read the daily rally counter');
  }

  const now = options.now ?? new Date();
  const utcDate = getUtcDateString(now);
  const dailyCap = resolveDailyRallyCap(options.dailyCap);
  const key = buildRallyCounterKey(utcDate, cleanUserId);

  try {
    const redis: RallyRedisClient = options.redis ?? getRedis();
    if (typeof redis.get !== 'function') {
      return buildResult(0, dailyCap, utcDate, key, true);
    }
    const raw = await redis.get(key);
    const count = raw === null || raw === undefined ? 0 : Number(raw);
    if (!Number.isFinite(count) || count < 0) {
      return buildResult(0, dailyCap, utcDate, key, true);
    }
    return {
      matches_today: Math.floor(count),
      reward_eligible: Math.floor(count) < dailyCap,
      remaining_for_cap: Math.max(0, dailyCap - Math.floor(count)),
      utc_date: utcDate,
      daily_cap: dailyCap,
      key,
    };
  } catch (error) {
    console.warn('[dailyRallyCounter] Redis unreachable on GET, failing soft:', error);
    return buildResult(0, dailyCap, utcDate, key, true);
  }
}

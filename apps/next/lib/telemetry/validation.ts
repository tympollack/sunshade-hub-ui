export const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,80}$/;
export const FORBIDDEN_KEY_PATTERN =
  /(^|_)(email|user_?id|session|token|wallet|ip|cookie|password|secret)(_|$)/i;
export const MAX_EVENT_BYTES = 4096;
export const MAX_BATCH_BYTES = 32768;

export interface ValidatedTelemetryEvent {
  name: string;
  appId: string;
  path: string;
  occurredAt: string;
  payload?: Record<string, unknown>;
}

export function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 4 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item, depth + 1));
  if (typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>).some(([key, nested]) => {
    const normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    return FORBIDDEN_KEY_PATTERN.test(normalizedKey) || hasForbiddenKey(nested, depth + 1);
  });
}

function serializedByteLength(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function validAnalyticsEvent(event: unknown): event is ValidatedTelemetryEvent {
  if (!event || typeof event !== 'object') return false;
  const row = event as Record<string, unknown>;
  return (
    typeof row.name === 'string' &&
    EVENT_NAME_PATTERN.test(row.name) &&
    typeof row.appId === 'string' &&
    row.appId.trim().length > 0 &&
    row.appId.length <= 80 &&
    typeof row.path === 'string' &&
    row.path.length <= 240 &&
    typeof row.occurredAt === 'string' &&
    !Number.isNaN(Date.parse(row.occurredAt)) &&
    !row.path.includes('?') &&
    !row.path.includes('#') &&
    !hasForbiddenKey(row.payload) &&
    serializedByteLength(row) <= MAX_EVENT_BYTES
  );
}

export function parseTelemetryBatch(
  body: unknown,
  options: { allowSingleEvent?: boolean; maxBatchSize?: number; maxBatchBytes?: number } = {}
): ValidatedTelemetryEvent[] | null {
  const maxBatchSize = options.maxBatchSize ?? 50;
  const maxBatchBytes = options.maxBatchBytes ?? MAX_BATCH_BYTES;
  if (!body || typeof body !== 'object') return null;

  const record = body as Record<string, unknown>;
  let candidates: unknown[] | null = null;
  if (Array.isArray(record.events)) {
    candidates = record.events;
  } else if (options.allowSingleEvent && typeof record.name === 'string') {
    candidates = [record];
  }

  if (!candidates || candidates.length === 0 || candidates.length > maxBatchSize) {
    return null;
  }

  if (!candidates.every(validAnalyticsEvent)) {
    return null;
  }

  if (serializedByteLength(candidates) > maxBatchBytes) {
    return null;
  }

  return candidates as ValidatedTelemetryEvent[];
}

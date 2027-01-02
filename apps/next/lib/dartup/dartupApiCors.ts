import { NextResponse } from 'next/server';
import { isAllowedCosmeticsOrigin } from './cosmeticsCors';

/**
 * Shared CORS headers for cross-origin Dart Up PWA API routes under /api/dartup/*.
 * Allows `Idempotency-Key` in addition to bearer auth headers.
 */
export function dartupApiCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key',
    'Access-Control-Max-Age': '86400',
  };
  if (isAllowedCosmeticsOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin!;
  }
  return headers;
}

export function dartupApiJson(
  req: Request,
  body: unknown,
  init: { status?: number } = {}
): NextResponse {
  const res = NextResponse.json(body, { status: init.status ?? 200 });
  for (const [key, value] of Object.entries(dartupApiCorsHeaders(req.headers.get('origin')))) {
    res.headers.set(key, value);
  }
  return res;
}

export function dartupApiOptions(req: Request): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: dartupApiCorsHeaders(req.headers.get('origin')),
  });
}

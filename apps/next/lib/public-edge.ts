import { NextResponse } from 'next/server';

const ALLOWED_PUBLIC_ORIGINS = new Set([
  'https://www.sunshade.icu',
  'https://sunshade.icu',
  'https://www-stag.sunshade.icu',
]);

export function publicCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (origin && ALLOWED_PUBLIC_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  return headers;
}

export function publicJson(
  req: Request,
  body: unknown,
  init: { status?: number; cacheControl?: string } = {}
): NextResponse {
  const res = NextResponse.json(body, { status: init.status ?? 200 });
  const headers = publicCorsHeaders(req.headers.get('origin'));
  Object.entries(headers).forEach(([key, value]) => res.headers.set(key, value));
  if (init.cacheControl) {
    res.headers.set('Cache-Control', init.cacheControl);
  }
  return res;
}

export function publicOptions(req: Request): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: publicCorsHeaders(req.headers.get('origin')),
  });
}

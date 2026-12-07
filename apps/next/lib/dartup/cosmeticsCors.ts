import { NextResponse } from 'next/server';

/**
 * CORS handling for the Dart Up cosmetics API.
 *
 * The Dart Up PWA is served from its own origin (dartup.sunshade.icu) and calls
 * this API cross-origin with an Authorization header, so browsers preflight
 * every request. Authentication is bearer-token based rather than cookies, but
 * the allowlist still restricts which origins may read responses. Additional
 * origins can be configured with DARTUP_COSMETICS_ALLOWED_ORIGINS (comma
 * separated); localhost/127.0.0.1 on any port is allowed for Flutter web
 * development.
 */

const DEFAULT_ALLOWED_ORIGINS = [
  'https://dartup.sunshade.icu',
  'https://dartup-stag.sunshade.icu',
];

const LOCAL_DEV_ORIGIN_PATTERN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function allowedOrigins(): Set<string> {
  const configured = process.env.DARTUP_COSMETICS_ALLOWED_ORIGINS;
  const origins = configured
    ? configured.split(',').map((origin) => origin.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  return new Set(origins);
}

export function isAllowedCosmeticsOrigin(origin: string | null): boolean {
  if (!origin) return false;
  return allowedOrigins().has(origin) || LOCAL_DEV_ORIGIN_PATTERN.test(origin);
}

export function cosmeticsCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  };
  if (isAllowedCosmeticsOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin!;
  }
  return headers;
}

export function cosmeticsJson(
  req: Request,
  body: unknown,
  init: { status?: number } = {}
): NextResponse {
  const res = NextResponse.json(body, { status: init.status ?? 200 });
  for (const [key, value] of Object.entries(cosmeticsCorsHeaders(req.headers.get('origin')))) {
    res.headers.set(key, value);
  }
  return res;
}

export function cosmeticsOptions(req: Request): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: cosmeticsCorsHeaders(req.headers.get('origin')),
  });
}

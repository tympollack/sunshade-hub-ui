import type { NextRequest } from 'next/server';
import { publicJson, publicOptions } from '../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

type ServiceCategory = 'Core Platform' | 'Civic & Social' | 'Arcade PWAs';

type ServiceDefinition = {
  id: string;
  name: string;
  domain: string;
  category: ServiceCategory;
};

const SERVICES: ServiceDefinition[] = [
  { id: 'hub', name: 'SunShade Hub', domain: 'https://hub.sunshade.icu', category: 'Core Platform' },
  { id: 'tracker', name: 'SunShade Tracker', domain: 'https://track.sunshade.icu', category: 'Core Platform' },
  { id: 'links', name: 'SunShade Links', domain: 'https://links.sunshade.icu', category: 'Core Platform' },
  { id: 'syndication', name: 'SunShade Syndication', domain: 'https://publish.sunshade.icu', category: 'Core Platform' },
  { id: 'patchwork', name: 'PatchWork', domain: 'https://patchwork.sunshade.icu', category: 'Civic & Social' },
  { id: 'maps', name: 'SunShade Maps', domain: 'https://maps.sunshade.icu', category: 'Civic & Social' },
  { id: 'cozy', name: 'Cozy', domain: 'https://cozy.sunshade.icu', category: 'Civic & Social' },
  { id: 'valerie', name: 'Project Valerie', domain: 'https://valerie.sunshade.icu', category: 'Civic & Social' },
  { id: 'dartup', name: 'Dart Up!', domain: 'https://dartup.sunshade.icu', category: 'Arcade PWAs' },
  { id: 'chess', name: 'SunShade Chess', domain: 'https://chess.sunshade.icu', category: 'Arcade PWAs' },
  { id: 'pukhuk', name: 'Puk Huk', domain: 'https://pukhuk.sunshade.icu', category: 'Arcade PWAs' },
];

function normalizeStatus(payload: any, httpOk: boolean): 'operational' | 'degraded' {
  if (!httpOk) return 'degraded';
  const status = String(payload?.status || '').toLowerCase();
  if (['ok', 'healthy', 'operational', 'online'].includes(status)) return 'operational';
  return 'degraded';
}

async function checkService(service: ServiceDefinition) {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  try {
    const response = await fetch(`${service.domain}/api/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
      headers: { Accept: 'application/json' },
    });
    const latencyMs = Date.now() - startedAt;
    const payload = await response.json().catch(() => null);

    return {
      id: service.id,
      name: service.name,
      domain: service.domain,
      category: service.category,
      status: normalizeStatus(payload, response.ok),
      latencyMs,
      checkedAt,
    };
  } catch {
    return {
      id: service.id,
      name: service.name,
      domain: service.domain,
      category: service.category,
      status: 'degraded' as const,
      latencyMs: Date.now() - startedAt,
      checkedAt,
    };
  }
}

export async function GET(req: NextRequest) {
  const results = await Promise.allSettled(SERVICES.map((service) => checkService(service)));
  const services = results.map((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    const service = SERVICES[index];
    return {
      id: service.id,
      name: service.name,
      domain: service.domain,
      category: service.category,
      status: 'degraded' as const,
      latencyMs: 2500,
      checkedAt: new Date().toISOString(),
    };
  });

  return publicJson(
    req,
    {
      overallStatus: services.every((service) => service.status === 'operational') ? 'operational' : 'degraded',
      services,
      generatedAt: new Date().toISOString(),
    },
    { cacheControl: 'public, s-maxage=30, stale-while-revalidate=60' }
  );
}

export async function OPTIONS(req: NextRequest) {
  return publicOptions(req);
}

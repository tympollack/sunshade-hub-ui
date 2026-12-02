import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

type HorizonRow = {
  id?: string;
  label?: string;
  completionPercent?: number;
  completedItems?: number;
  totalItems?: number;
};

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createServiceClient();
    const [pulseResult, horizonsResult] = await Promise.all([
      supabase.rpc('get_public_ecosystem_pulse'),
      supabase.rpc('get_public_strategic_horizons'),
    ]);

    if (pulseResult.error) {
      return publicJson(req, { error: 'Failed to load ecosystem pulse' }, { status: 502 });
    }
    if (horizonsResult.error) {
      return publicJson(req, { error: 'Failed to load strategic horizon progress' }, { status: 502 });
    }

    const pulse = (pulseResult.data || {}) as Record<string, unknown>;
    const hours = Number(pulse.totalHoursReclaimed ?? 0);
    const horizons = Array.isArray(horizonsResult.data) ? (horizonsResult.data as HorizonRow[]) : [];

    return publicJson(
      req,
      {
        generatedAt: pulse.generatedAt || new Date().toISOString(),
        metrics: {
          deliverablesShipped: num(pulse.totalTasksCompleted),
          engineeringHoursReclaimed: Number.isFinite(hours) ? hours : 0,
          civicHazardsRemediated: num(pulse.verifiedCivicHazards),
          activeContributors: num(pulse.activeContributorsCount),
          activeGames: num(pulse.activeGamesCount),
          platformCostUsd: num(pulse.platformCostUsd),
        },
        horizons: horizons.map((horizon) => ({
          id: horizon.id || 'unknown',
          label: horizon.label || 'Horizon',
          completionPercent: num(horizon.completionPercent),
          completedItems: num(horizon.completedItems),
          totalItems: num(horizon.totalItems),
        })),
      },
      { cacheControl: 'public, s-maxage=30, stale-while-revalidate=120' }
    );
  } catch {
    return publicJson(req, { error: 'Ecosystem pulse is temporarily unavailable' }, { status: 503 });
  }
}

export async function OPTIONS(req: NextRequest) {
  return publicOptions(req);
}

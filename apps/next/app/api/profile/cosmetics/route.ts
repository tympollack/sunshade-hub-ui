import { NextRequest } from 'next/server';
import { createServiceClient, getUserFromToken } from '../../../../lib/supabase-server';
import {
  equipCosmetics,
  isValidCosmeticAssetId,
  loadCosmeticsProfile,
  syncCabinetRewards,
} from '../../../../lib/dartup/cabinetCosmetics';
import { cosmeticsJson, cosmeticsOptions } from '../../../../lib/dartup/cosmeticsCors';

async function requireUser(req: NextRequest) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = token ? await getUserFromToken(token) : null;
  return user?.id ? user : null;
}

/**
 * OPTIONS /api/profile/cosmetics
 *
 * Unauthenticated CORS preflight for the cross-origin Dart Up PWA.
 */
export async function OPTIONS(req: NextRequest) {
  return cosmeticsOptions(req);
}

/**
 * GET /api/profile/cosmetics
 *
 * Dart Up client contract: returns the pilot's equipped hull skin and swarm
 * trail with sprite CDN URLs. Before reading, the route runs the idempotent
 * server-side sync that derives cabinet unlocks and Cast Ledger titles purely
 * from authoritative reels tables — client-submitted reward claims are never
 * trusted.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    if (!user) {
      return cosmeticsJson(req, { error: 'Authentication required.' }, { status: 401 });
    }

    const service = createServiceClient();
    const sync = await syncCabinetRewards(service, user.id);
    const profile = await loadCosmeticsProfile(service, user.id);

    return cosmeticsJson(req, {
      equipped_cosmetics: profile.equipped_cosmetics,
      owned_cosmetics: profile.owned_cosmetics,
      cast_ledger_titles: profile.cast_ledger_titles,
      pilot_registered: profile.pilot_registered,
      sync: sync.synced
        ? {
            synced: true,
            cosmetics_inserted: sync.result?.cosmetics_inserted ?? 0,
            titles_inserted: sync.result?.titles_inserted ?? 0,
          }
        : { synced: false },
    });
  } catch (err: any) {
    return cosmeticsJson(req, { error: err?.message || 'Failed to load cosmetics.' }, { status: 500 });
  }
}

/**
 * POST /api/profile/cosmetics
 *
 * Equips a hull skin and/or swarm trail. Ownership validation is enforced in
 * Postgres by `dart_up.equip_cosmetics`, which validates and commits both
 * selections in one transaction — a mixed owned/unowned request changes
 * nothing. Unowned prestige cosmetics are rejected even if the client claims
 * them.
 *
 * Body: { "hull_skin_id"?: string, "swarm_trail_id"?: string }
 */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req);
    if (!user) {
      return cosmeticsJson(req, { error: 'Authentication required.' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const hullSkinId = body?.hull_skin_id ?? body?.smuggler_hull_id ?? null;
    const swarmTrailId = body?.swarm_trail_id ?? null;

    if (hullSkinId === null && swarmTrailId === null) {
      return cosmeticsJson(
        req,
        { error: 'Provide hull_skin_id and/or swarm_trail_id to equip.' },
        { status: 400 }
      );
    }
    if (hullSkinId !== null && !isValidCosmeticAssetId(hullSkinId)) {
      return cosmeticsJson(req, { error: 'Invalid hull_skin_id format.' }, { status: 400 });
    }
    if (swarmTrailId !== null && !isValidCosmeticAssetId(swarmTrailId)) {
      return cosmeticsJson(req, { error: 'Invalid swarm_trail_id format.' }, { status: 400 });
    }

    const service = createServiceClient();
    const result = await equipCosmetics(service, user.id, {
      hullAssetId: hullSkinId,
      trailAssetId: swarmTrailId,
    });

    if (!result.success) {
      const status =
        result.code === 'COSMETIC_NOT_OWNED' ? 403 : result.code === 'PILOT_PROFILE_REQUIRED' ? 409 : 400;
      return cosmeticsJson(req, { error: result.error }, { status });
    }

    const profile = await loadCosmeticsProfile(service, user.id);
    return cosmeticsJson(req, {
      success: true,
      equipped_cosmetics: profile.equipped_cosmetics,
      owned_cosmetics: profile.owned_cosmetics,
    });
  } catch (err: any) {
    return cosmeticsJson(req, { error: err?.message || 'Failed to equip cosmetics.' }, { status: 500 });
  }
}

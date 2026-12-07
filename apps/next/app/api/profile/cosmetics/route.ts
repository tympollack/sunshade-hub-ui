import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getUserFromToken } from '../../../../lib/supabase-server';
import {
  equipCosmetic,
  isValidCosmeticAssetId,
  loadCosmeticsProfile,
  syncCabinetRewards,
} from '../../../../lib/dartup/cabinetCosmetics';

async function requireUser(req: NextRequest) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = token ? await getUserFromToken(token) : null;
  return user?.id ? user : null;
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
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const service = createServiceClient();
    const sync = await syncCabinetRewards(service, user.id);
    const profile = await loadCosmeticsProfile(service, user.id);

    return NextResponse.json({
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
    return NextResponse.json({ error: err?.message || 'Failed to load cosmetics.' }, { status: 500 });
  }
}

/**
 * POST /api/profile/cosmetics
 *
 * Equips a hull skin and/or swarm trail. Ownership validation is enforced in
 * Postgres by `dart_up.equip_cosmetic` — unowned prestige cosmetics are
 * rejected even if the client claims them.
 *
 * Body: { "hull_skin_id"?: string, "swarm_trail_id"?: string }
 */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const hullSkinId = body?.hull_skin_id ?? body?.smuggler_hull_id ?? null;
    const swarmTrailId = body?.swarm_trail_id ?? null;

    if (hullSkinId === null && swarmTrailId === null) {
      return NextResponse.json(
        { error: 'Provide hull_skin_id and/or swarm_trail_id to equip.' },
        { status: 400 }
      );
    }
    if (hullSkinId !== null && !isValidCosmeticAssetId(hullSkinId)) {
      return NextResponse.json({ error: 'Invalid hull_skin_id format.' }, { status: 400 });
    }
    if (swarmTrailId !== null && !isValidCosmeticAssetId(swarmTrailId)) {
      return NextResponse.json({ error: 'Invalid swarm_trail_id format.' }, { status: 400 });
    }

    const service = createServiceClient();
    const failures: Array<{ kind: string; code: string; error: string }> = [];

    if (hullSkinId !== null) {
      const result = await equipCosmetic(service, user.id, 'hull', hullSkinId);
      if (!result.success) failures.push({ kind: 'hull', code: result.code, error: result.error });
    }
    if (swarmTrailId !== null) {
      const result = await equipCosmetic(service, user.id, 'trail', swarmTrailId);
      if (!result.success) failures.push({ kind: 'trail', code: result.code, error: result.error });
    }

    if (failures.length > 0) {
      const first = failures[0];
      const status =
        first.code === 'COSMETIC_NOT_OWNED' ? 403 : first.code === 'PILOT_PROFILE_REQUIRED' ? 409 : 400;
      return NextResponse.json({ error: first.error, failures }, { status });
    }

    const profile = await loadCosmeticsProfile(service, user.id);
    return NextResponse.json({
      success: true,
      equipped_cosmetics: profile.equipped_cosmetics,
      owned_cosmetics: profile.owned_cosmetics,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to equip cosmetics.' }, { status: 500 });
  }
}

/**
 * Authoritative Dart Up cabinet cosmetics projection.
 *
 * Ownership and titles are derived server-side inside Postgres by
 * `dart_up.sync_cabinet_rewards` from authoritative `reels.showdown_reels` and
 * `reels.cast_ledger_entries` rows — never from client-submitted payloads.
 * This module only reads the canonized tables and shapes the response contract
 * consumed by the Dart Up game client (`gladiator_and_cosmetics_service.dart`).
 */

export const DARTUP_ASSETS_CDN_BASE_URL =
  process.env.DARTUP_ASSETS_CDN_BASE_URL ||
  'https://assets.sunshade.icu/@sunshade/assets';

const DEFAULT_HULL_ID = 'smuggler_hull_mk1';
const DEFAULT_TRAIL_ID = 'ion_cyan_trail';
const ASSET_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,80}$/;

export interface CosmeticCatalogRow {
  asset_id: string;
  cosmetic_kind: 'hull' | 'trail';
  display_name: string;
  rarity: string;
  primary_tint_hex: string;
  is_default: boolean;
  is_active: boolean;
  metadata?: Record<string, unknown>;
}

export interface CosmeticUnlockRow {
  user_id: string;
  cosmetic_kind: 'hull' | 'trail';
  asset_id: string;
  display_name: string;
  source_type: string;
  source_badge: string | null;
  source_match_id: string | null;
  unlocked_at: string;
}

function dartUpAssetCdnUrl(kind: 'hull' | 'trail', assetId: string) {
  const category = kind === 'hull' ? 'hulls' : 'trails';
  const cleanBase = DARTUP_ASSETS_CDN_BASE_URL.replace(/\/+$/, '');
  return `${cleanBase}/dart-up/${category}/${assetId}/manifest.json`;
}

/** Converts a `#RRGGBB` catalog hex string into the client's ARGB integer contract. */
function tintHexToArgbInt(hex: string | null | undefined) {
  const match = typeof hex === 'string' ? hex.match(/^#([0-9A-Fa-f]{6})$/) : null;
  if (!match) return 0xff00e5ff;
  return (0xff000000 | parseInt(match[1], 16)) >>> 0;
}

function isValidAssetId(value: unknown): value is string {
  return typeof value === 'string' && ASSET_ID_PATTERN.test(value);
}

/**
 * Runs the idempotent server-side derivation of cabinet unlocks and Cast Ledger
 * titles for a user. Failures here must not block the cosmetics read path — the
 * caller decides how to surface them.
 */
export async function syncCabinetRewards(service: any, userId: string) {
  const { data, error } = await service
    .schema('dart_up')
    .rpc('sync_cabinet_rewards', { p_user_id: userId });
  if (error) return { synced: false as const, error: error.message };
  return { synced: true as const, result: data };
}

/**
 * Loads the canonized cabinet state and shapes the Dart Up profile cosmetics
 * contract. Equipped resolution order per kind:
 *   1. pilot's explicit selection (if still an active catalog asset)
 *   2. newest owned unlock
 *   3. catalog default
 */
export async function loadCosmeticsProfile(service: any, userId: string) {
  const dartUp = service.schema('dart_up');

  const [catalogRes, unlocksRes, pilotRes, titlesRes] = await Promise.all([
    dartUp
      .from('cosmetic_catalog')
      .select('asset_id, cosmetic_kind, display_name, rarity, primary_tint_hex, is_default, is_active, metadata')
      .eq('is_active', true),
    dartUp
      .from('cosmetic_unlocks')
      .select('user_id, cosmetic_kind, asset_id, display_name, source_type, source_badge, source_match_id, unlocked_at')
      .eq('user_id', userId)
      .order('unlocked_at', { ascending: false }),
    dartUp
      .from('pilots')
      .select('user_id, callsign, equipped_hull_id, equipped_trail_id')
      .eq('user_id', userId)
      .maybeSingle(),
    service
      .schema('hub')
      .from('user_achievements')
      .select('achievement_key, unlocked_at')
      .eq('user_id', userId)
      .order('unlocked_at', { ascending: false }),
  ]);

  if (catalogRes.error) throw new Error(catalogRes.error.message);
  if (unlocksRes.error) throw new Error(unlocksRes.error.message);
  if (pilotRes.error) throw new Error(pilotRes.error.message);
  if (titlesRes.error) throw new Error(titlesRes.error.message);

  const catalog = (catalogRes.data ?? []) as CosmeticCatalogRow[];
  const unlocks = (unlocksRes.data ?? []) as CosmeticUnlockRow[];
  const pilot = pilotRes.data as {
    user_id: string;
    callsign: string;
    equipped_hull_id: string | null;
    equipped_trail_id: string | null;
  } | null;

  const catalogById = new Map(catalog.map((row) => [`${row.cosmetic_kind}:${row.asset_id}`, row]));

  function resolveEquipped(kind: 'hull' | 'trail') {
    const explicitId = kind === 'hull' ? pilot?.equipped_hull_id : pilot?.equipped_trail_id;
    if (isValidAssetId(explicitId)) {
      const explicit = catalogById.get(`${kind}:${explicitId}`);
      if (explicit) return explicit;
    }
    const newestOwned = unlocks.find((row) => row.cosmetic_kind === kind);
    if (newestOwned) {
      const ownedCatalogRow = catalogById.get(`${kind}:${newestOwned.asset_id}`);
      if (ownedCatalogRow) return ownedCatalogRow;
    }
    const fallbackId = kind === 'hull' ? DEFAULT_HULL_ID : DEFAULT_TRAIL_ID;
    const fallback = catalogById.get(`${kind}:${fallbackId}`);
    if (fallback) return fallback;
    return catalog.find((row) => row.cosmetic_kind === kind && row.is_default) ?? null;
  }

  const hull = resolveEquipped('hull');
  const trail = resolveEquipped('trail');

  const ownedAssetKeys = new Set(unlocks.map((row) => `${row.cosmetic_kind}:${row.asset_id}`));
  const ownedCosmetics = catalog
    .filter((row) => row.is_default || ownedAssetKeys.has(`${row.cosmetic_kind}:${row.asset_id}`))
    .map((row) => {
      const unlock = unlocks.find(
        (candidate) => candidate.cosmetic_kind === row.cosmetic_kind && candidate.asset_id === row.asset_id
      );
      return {
        asset_id: row.asset_id,
        cosmetic_kind: row.cosmetic_kind,
        display_name: row.display_name,
        rarity: row.rarity,
        primary_tint_hex: row.primary_tint_hex,
        sprite_cdn_url: dartUpAssetCdnUrl(row.cosmetic_kind, row.asset_id),
        is_default: row.is_default,
        source_badge: unlock?.source_badge ?? null,
        unlocked_at: unlock?.unlocked_at ?? null,
        equipped:
          (row.cosmetic_kind === 'hull' && hull?.asset_id === row.asset_id) ||
          (row.cosmetic_kind === 'trail' && trail?.asset_id === row.asset_id),
      };
    });

  const castLedgerTitles = ((titlesRes.data ?? []) as Array<{ achievement_key: string; unlocked_at: string }>)
    .filter((row) => row.achievement_key.startsWith('reels_cast_'))
    .map((row) => ({ achievement_key: row.achievement_key, unlocked_at: row.unlocked_at }));

  const fallbackTint = '#00E5FF';
  return {
    hullRow: hull,
    trailRow: trail,
    equipped_cosmetics: {
      hull_skin_id: hull?.asset_id ?? DEFAULT_HULL_ID,
      smuggler_hull_id: hull?.asset_id ?? DEFAULT_HULL_ID,
      hull_display_name: hull?.display_name ?? 'Smuggler Hull',
      hull_sprite_cdn_url: dartUpAssetCdnUrl('hull', hull?.asset_id ?? DEFAULT_HULL_ID),
      swarm_trail_id: trail?.asset_id ?? DEFAULT_TRAIL_ID,
      swarm_trail_display_name: trail?.display_name ?? 'Ion Cyan Swarm Trail',
      swarm_trail_sprite_cdn_url: dartUpAssetCdnUrl('trail', trail?.asset_id ?? DEFAULT_TRAIL_ID),
      primary_tint_hex: tintHexToArgbInt(hull?.primary_tint_hex ?? fallbackTint),
    },
    owned_cosmetics: ownedCosmetics,
    cast_ledger_titles: castLedgerTitles,
    pilot_registered: Boolean(pilot),
  };
}

export type EquipCosmeticErrorCode =
  | 'PILOT_PROFILE_REQUIRED'
  | 'COSMETIC_NOT_OWNED'
  | 'INVALID_INPUT'
  | 'UNKNOWN';

export function classifyEquipError(message: string): EquipCosmeticErrorCode {
  if (message.startsWith('PILOT_PROFILE_REQUIRED')) return 'PILOT_PROFILE_REQUIRED';
  if (message.startsWith('COSMETIC_NOT_OWNED')) return 'COSMETIC_NOT_OWNED';
  if (message.startsWith('Invalid cosmetic') || message.startsWith('At least one cosmetic')) return 'INVALID_INPUT';
  return 'UNKNOWN';
}

/**
 * Equips a hull and/or trail through the ownership-validated SQL RPC. Both
 * selections validate and commit in a single database transaction, so a mixed
 * owned/unowned request can never leave a partial loadout behind. Input
 * validation happens in Postgres as the final authority; the route performs
 * only enough pre-validation to keep obviously invalid input off the wire.
 */
export async function equipCosmetics(
  service: any,
  userId: string,
  selection: { hullAssetId?: string | null; trailAssetId?: string | null }
) {
  const { data, error } = await service.schema('dart_up').rpc('equip_cosmetics', {
    p_hull_asset_id: selection.hullAssetId ?? null,
    p_trail_asset_id: selection.trailAssetId ?? null,
    p_user_id: userId,
  });
  if (error) {
    return { success: false as const, code: classifyEquipError(error.message), error: error.message };
  }
  return { success: true as const, result: data };
}

export function isValidCosmeticAssetId(value: unknown): value is string {
  return isValidAssetId(value);
}

import { createSSRClient } from '../../utils/supabase/server';
import { normalizeFeatureFlags } from '../../lib/services/featureFlagsService';
import { resolveBroadcastAction } from './broadcastRouting';
import type {
  DashboardProfile,
  EdgeNode,
  DashboardData,
  GameStat,
  AchievementBadge,
  PointsLedgerItem,
  HubNotification,
} from './types';

async function safeQueryReels(supabase: any, userId: string) {
  if (typeof supabase?.schema !== 'function') {
    return { cartridges: [], unlocks: [], castBadges: [] };
  }
  try {
    const reelsSchema = supabase.schema('reels');
    const [cartridgeRes, unlockRes, castRes] = await Promise.all([
      reelsSchema.from('cartridges').select('*').eq('is_active', true).order('sort_order', { ascending: true }),
      reelsSchema.from('user_cartridge_unlocks').select('cartridge_id').eq('user_id', userId),
      reelsSchema.from('cast_ledger_entries').select('*').eq('user_id', userId).order('awarded_at', { ascending: false }).limit(20),
    ]);
    return {
      cartridges: cartridgeRes?.data ?? [],
      unlocks: (unlockRes?.data ?? []).map((r: any) => String(r.cartridge_id)),
      castBadges: castRes?.data ?? [],
    };
  } catch {
    return { cartridges: [], unlocks: [], castBadges: [] };
  }
}

export async function getDashboardData(): Promise<DashboardData & { userId: string | null }> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  if (!supabaseUrl || supabaseUrl.includes('placeholder.supabase.co')) {
    return {
      userId: null,
      profile: null,
      edgeNodes: [],
      gameLibrary: [],
      ledgerHistory: [],
      gameStats: [],
      hubAchievements: [],
      chessAchievements: [],
      userHubUnlocks: {},
      userChessUnlocks: {},
      hubEvents: [],
      notifications: [],
      featureFlags: normalizeFeatureFlags([]),
    };
  }

  const supabase = await createSSRClient();

  const [
    { data: { user } },
    { data: flagRows },
  ] = await Promise.all([
    supabase.auth.getUser(),
    supabase.from('hub_feature_flags').select('key, enabled'),
  ]);

  const featureFlags = normalizeFeatureFlags(flagRows);

  if (!user) {
    return {
      userId: null,
      profile: null,
      edgeNodes: [],
      gameLibrary: [],
      ledgerHistory: [],
      gameStats: [],
      hubAchievements: [],
      chessAchievements: [],
      userHubUnlocks: {},
      userChessUnlocks: {},
      hubEvents: [],
      notifications: [],
      featureFlags,
    };
  }

  const [
    { data: profileRow, error: profileError },
    { data: edgeRows },
    { data: gameLibraryRows },
    { data: hubLedgerRows },
    { data: gameStatsRows },
    { data: hubAchRows },
    { data: userHubAchRows },
    { data: chessAchRows },
    { data: userChessAchRows },
    { data: eventsRows },
    { data: broadcastRows, error: broadcastError },
    reelsData,
  ] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, username, display_name, global_hub_tokens, critterverse_elo, status, wallet_address, reputation_score, created_at, role, citizen_tier, public_profile_enabled, public_bio, public_links, featured_achievement_ids')
      .eq('id', user.id)
      .maybeSingle(),

    supabase
      .from('edge_nodes')
      .select('id, name, status, ip_address, region, latency_ms, cpu_usage_pct, memory_usage_pct, uptime, version')
      .eq('user_id', user.id),

    supabase
      .from('game_library')
      .select('*')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),

    supabase
      .from('hub_tokens_ledger')
      .select('id, user_id, amount, reason, reference_id, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(20),

    supabase
      .from('game_stats')
      .select('*')
      .eq('user_id', user.id),

    supabase
      .from('hub_achievements')
      .select('*'),

    supabase
      .from('user_hub_achievements')
      .select('achievement_id, unlocked_at')
      .eq('user_id', user.id),

    supabase
      .schema('chess')
      .from('achievements')
      .select('*'),

    supabase
      .schema('chess')
      .from('user_achievements')
      .select('achievement_id, unlocked_at')
      .eq('user_id', user.id),

    supabase
      .from('hub_events')
      .select('*')
      .eq('is_active', true)
      .order('start_time', { ascending: false }),

    supabase
      .from('hub_broadcasts')
      .select('id, title, message, category, is_active, created_at, expires_at, action_url, action_label')
      .eq('is_active', true)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order('created_at', { ascending: false })
      .limit(10),

    safeQueryReels(supabase, user.id),
  ]);

  // The public showcase columns ship in a database migration that may lag the
  // Hub deployment during rollout. Retry with the pre-existing profile shape so
  // the dashboard remains usable while still preferring the new fields.
  let effectiveProfileRow: any = profileRow;
  if (!effectiveProfileRow && profileError) {
    const { data: legacyProfileRow } = await supabase
      .from('profiles')
      .select('id, username, display_name, global_hub_tokens, critterverse_elo, status, wallet_address, reputation_score, created_at, role, citizen_tier')
      .eq('id', user.id)
      .maybeSingle();
    effectiveProfileRow = legacyProfileRow;
  }

  const profile: DashboardProfile | null = effectiveProfileRow
    ? {
        id: user.id,
        display_name: effectiveProfileRow.display_name,
        email: user.email ?? '',
        global_hub_tokens: effectiveProfileRow.global_hub_tokens ?? 0,
        critterverse_elo: effectiveProfileRow.critterverse_elo ?? 1200,
        status: effectiveProfileRow.status ?? 'pending_invite',
        wallet_address: effectiveProfileRow.wallet_address ?? null,
        reputation_score: effectiveProfileRow.reputation_score ?? 100,
        created_at: effectiveProfileRow.created_at ?? new Date().toISOString(),
        citizen_tier:
          effectiveProfileRow.citizen_tier && effectiveProfileRow.citizen_tier !== 'Active Citizen'
            ? effectiveProfileRow.citizen_tier
            : (effectiveProfileRow.global_hub_tokens ?? 0) >= 5000
            ? 'Founder Citizen'
            : (effectiveProfileRow.global_hub_tokens ?? 0) >= 1000
            ? 'Core Citizen'
            : 'Active Citizen',
        avatar_url: user.user_metadata?.avatar_url ?? null,
        username: effectiveProfileRow.username ?? null,
        public_profile_enabled: (effectiveProfileRow as any).public_profile_enabled ?? false,
        public_bio: (effectiveProfileRow as any).public_bio ?? null,
        public_links: (effectiveProfileRow as any).public_links ?? {},
        featured_achievement_ids: (effectiveProfileRow as any).featured_achievement_ids ?? [],
      }
    : null;

  const userHubUnlocks: Record<string, boolean> = {};
  userHubAchRows?.forEach((r) => {
    userHubUnlocks[r.achievement_id] = true;
  });

  const userChessUnlocks: Record<string, boolean> = {};
  userChessAchRows?.forEach((r) => {
    userChessUnlocks[r.achievement_id] = true;
  });

  const hubAchievements: AchievementBadge[] = (hubAchRows ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    description: a.description,
    reward_tokens: a.reward_tokens,
    game: 'SunShade Hub',
    unlocked: !!userHubUnlocks[a.id],
    rarity: (a.reward_tokens ?? 0) >= 1000 ? 'Legendary' : (a.reward_tokens ?? 0) >= 500 ? 'Epic' : 'Rare',
  }));

  const chessAchievements: AchievementBadge[] = (chessAchRows ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    description: a.description,
    reward_points: a.reward_points,
    game: 'SunShade Chess',
    unlocked: !!userChessUnlocks[a.id],
    rarity: (a.reward_points ?? 0) >= 1000 ? 'Legendary' : (a.reward_points ?? 0) >= 500 ? 'Epic' : (a.reward_points ?? 0) >= 100 ? 'Rare' : 'Common',
  }));

  const ledgerHistory: PointsLedgerItem[] = (hubLedgerRows ?? []).map((r) => ({
    id: r.id,
    user_id: r.user_id,
    amount: r.amount,
    reason: r.reason || 'reward',
    reference_id: r.reference_id,
    created_at: r.created_at,
  }));

  const gameStats: GameStat[] = (gameStatsRows ?? []).map((s) => ({
    id: s.id,
    game_name: s.game_name,
    matches_played: s.matches_played ?? 0,
    wins: s.wins ?? 0,
    win_rate: s.win_rate ?? 0,
    local_currency: s.local_currency ?? 0,
    achievements_unlocked: s.achievements_unlocked ?? 0,
    achievements_total: s.achievements_total ?? 0,
    updated_at: s.updated_at,
  }));

  // Build dynamic notifications from live broadcasts, ledger, nodes, and system events
  const notifications: HubNotification[] = [];

  // Expiry and custom action routing columns ship in a database migration that
  // may lag the Hub deployment during rollout. Retry with the baseline shape so
  // live broadcasts remain visible during migration rollout.
  interface BroadcastRow {
    id: string;
    title: string;
    message: string;
    category?: string | null;
    is_active?: boolean;
    created_at: string;
    expires_at?: string | null;
    action_url?: string | null;
    action_label?: string | null;
  }
  let effectiveBroadcastRows: BroadcastRow[] = (broadcastRows ?? []) as BroadcastRow[];
  if (effectiveBroadcastRows.length === 0 && broadcastError) {
    const { data: legacyBroadcastRows } = await supabase
      .from('hub_broadcasts')
      .select('id, title, message, category, is_active, created_at')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(10);
    effectiveBroadcastRows = (legacyBroadcastRows ?? []) as BroadcastRow[];
  }

  // 1. Live Ecosystem Broadcasts from Admin Gateway (Highest Priority)
  const nowMs = Date.now();
  effectiveBroadcastRows
    .filter((b) => {
      if (b.is_active === false) return false;
      if (b.expires_at) {
        const expiresAtMs = Date.parse(b.expires_at);
        if (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs) return false;
      }
      return true;
    })
    .forEach((b) => {
      const action = resolveBroadcastAction({
        id: b.id,
        category: b.category,
        action_url: b.action_url,
        action_label: b.action_label,
      });

      notifications.push({
        id: `broadcast-${b.id}`,
        category: b.category?.toLowerCase() === 'maintenance' ? 'node' : 'announcement',
        title: b.title,
        message: b.message,
        created_at: b.created_at,
        link: action.link,
        action_label: action.label,
        action_kind: action.kind,
        ...(action.view ? { action_view: action.view } : {}),
        ...(action.drawer ? { action_drawer: action.drawer } : {}),
      });
    });

  // 2. Welcome announcement fallback (if no live broadcasts exist)
  if (notifications.length === 0) {
    notifications.push({
      id: 'notif-welcome',
      category: 'announcement',
      title: 'Welcome to SunShade Hub Alpha',
      message: 'Welcome to the SunShade Network Genesis Hub. Connect edge nodes, explore multiplayer titles, and claim cross-app ecosystem rewards.',
      created_at: effectiveProfileRow?.created_at || new Date().toISOString(),
      link: '#',
      action_label: 'Explore Games',
    });
  }

  // 3. Token reward notifications from recent ledger items
  ledgerHistory.slice(0, 3).forEach((item) => {
    notifications.push({
      id: `notif-reward-${item.id}`,
      category: 'reward',
      title: `+${item.amount} HT Reward Claimed`,
      message: `You received ${item.amount} Hub Tokens for ${item.reason.replace(/_/g, ' ')} (Ref: ${item.reference_id || 'REWARD'}).`,
      created_at: item.created_at,
    });
  });

  // 4. Edge node cluster health notifications
  const onlineCount = (edgeRows ?? []).filter((n) => n.status === 'online').length;
  if (edgeRows && edgeRows.length > 0) {
    notifications.push({
      id: 'notif-nodes',
      category: 'node',
      title: 'Edge Compute Cluster Status',
      message: `${onlineCount} of ${edgeRows.length} registered edge nodes are active and syncing telemetry.`,
      created_at: new Date().toISOString(),
    });
  }

  // 5. Security notifications
  if (effectiveProfileRow?.wallet_address) {
    notifications.push({
      id: 'notif-wallet-linked',
      category: 'security',
      title: 'Web3 Identity Wallet Linked',
      message: `Your citizen account is verified with wallet ${effectiveProfileRow.wallet_address.substring(0, 6)}...${effectiveProfileRow.wallet_address.substring(effectiveProfileRow.wallet_address.length - 4)}.`,
      created_at: effectiveProfileRow.created_at || new Date().toISOString(),
    });
  }

  return {
    userId: user.id,
    profile,
    edgeNodes: (edgeRows ?? []) as EdgeNode[],
    gameLibrary: (gameLibraryRows ?? []) as any[],
    ledgerHistory,
    gameStats,
    hubAchievements,
    chessAchievements,
    userHubUnlocks,
    userChessUnlocks,
    hubEvents: (eventsRows ?? []) as any[],
    notifications,
    featureFlags,
    arcadeCartridges: reelsData.cartridges as Array<Record<string, any>>,
    arcadeUnlockedIds: reelsData.unlocks,
    castLedgerEntries: reelsData.castBadges as Array<Record<string, any>>,
  };
}

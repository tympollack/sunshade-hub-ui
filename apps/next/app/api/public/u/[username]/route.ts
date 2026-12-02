import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PublicAchievement = {
  key: string;
  name: string;
  description: string;
  appId: string;
  points: number;
  icon: string | null;
  unlockedAt: string | null;
  featured: true;
};

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 64);
}

function achievementFromDashboardRow(row: any, unlock: any, appId: string): PublicAchievement {
  return {
    key: String(row?.id || unlock?.achievement_id || ''),
    name: row?.name || row?.title || 'Achievement',
    description: row?.description || '',
    appId,
    points: num(row?.reward_points),
    icon: row?.icon || null,
    unlockedAt: unlock?.unlocked_at || null,
    featured: true,
  };
}

async function loadPinnedDashboardAchievements(supabase: any, userId: string, featuredIds: string[]) {
  const uuidIds = featuredIds.filter((id) => UUID_PATTERN.test(id));
  if (uuidIds.length === 0) return [] as PublicAchievement[];

  const [hubUnlocksResult, hubCatalogResult, chessUnlocksResult, chessCatalogResult] = await Promise.all([
    supabase.from('user_hub_achievements').select('achievement_id,unlocked_at').eq('user_id', userId).in('achievement_id', uuidIds),
    supabase.from('hub_achievements').select('*').in('id', uuidIds),
    supabase.schema('chess').from('user_achievements').select('achievement_id,unlocked_at').eq('user_id', userId).in('achievement_id', uuidIds),
    supabase.schema('chess').from('achievements').select('*').in('id', uuidIds),
  ]);

  // These legacy dashboard tables are not all managed by migrations and the
  // chess schema is not guaranteed to be exposed by every environment. Badges
  // are additive profile decoration, so unavailable sources degrade to an
  // empty list rather than taking down the entire public profile.
  const achievements: PublicAchievement[] = [];
  if (!hubUnlocksResult.error && !hubCatalogResult.error) {
    const catalog = new Map((hubCatalogResult.data || []).map((row: any) => [String(row.id), row]));
    for (const unlock of hubUnlocksResult.data || []) {
      const row: any = catalog.get(String(unlock.achievement_id));
      if (row) achievements.push(achievementFromDashboardRow(row, unlock, 'hub'));
    }
  }
  if (!chessUnlocksResult.error && !chessCatalogResult.error) {
    const catalog = new Map((chessCatalogResult.data || []).map((row: any) => [String(row.id), row]));
    for (const unlock of chessUnlocksResult.data || []) {
      const row: any = catalog.get(String(unlock.achievement_id));
      if (row) achievements.push(achievementFromDashboardRow(row, unlock, 'chess'));
    }
  }
  return achievements;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ username: string }> }
) {
  const { username: rawUsername } = await params;
  const username = normalizeUsername(decodeURIComponent(rawUsername || ''));

  if (!username) {
    return publicJson(req, { error: 'Profile is private or not found' }, { status: 404, cacheControl: 'private, no-store' });
  }

  try {
    const supabase = createServiceClient();
    const { data: profilePayload, error: profileError } = await supabase.rpc('get_public_profile_by_username', {
      p_username: username,
    });

    if (profileError) {
      return publicJson(req, { error: 'Failed to load public profile' }, { status: 502, cacheControl: 'private, no-store' });
    }

    const profile = profilePayload && typeof profilePayload === 'object' ? (profilePayload as any) : null;
    if (!profile || !profile.username) {
      return publicJson(req, { error: 'Profile is private or not found' }, { status: 404, cacheControl: 'private, no-store' });
    }

    const featuredIds = Array.isArray(profile.featured_achievement_ids)
      ? profile.featured_achievement_ids.map(String).filter(Boolean).slice(0, 4)
      : [];

    const [progressionResult, dashboardAchievements] = await Promise.all([
      featuredIds.length
        ? supabase.rpc('get_public_profile_achievements', {
            p_user_id: profile.user_id,
            p_featured_ids: featuredIds,
          })
        : Promise.resolve({ data: [], error: null }),
      loadPinnedDashboardAchievements(supabase, profile.user_id, featuredIds),
    ]);

    if (progressionResult.error) {
      return publicJson(req, { error: 'Failed to load public achievements' }, { status: 502, cacheControl: 'private, no-store' });
    }

    const progressionAchievements = Array.isArray(progressionResult.data)
      ? (progressionResult.data as PublicAchievement[])
      : [];
    const achievementsByKey = new Map<string, PublicAchievement>();
    for (const achievement of [...progressionAchievements, ...dashboardAchievements]) {
      if (achievement.key) achievementsByKey.set(achievement.key, achievement);
    }

    return publicJson(
      req,
      {
        username: profile.username,
        displayName: profile.display_name || profile.username,
        avatarUrl: profile.avatar_url,
        publicBio: profile.public_bio,
        publicLinks: profile.public_links || {},
        featuredAchievementIds: featuredIds,
        ladderTier: profile.ladder_tier || 'leaf_contributor',
        hoursSponsored: num(profile.hours_sponsored),
        totalPatronageCredits: num(profile.total_patronage_credits),
        unlockedAchievementsCount: num(profile.unlocked_achievements_count),
        achievementPoints: num(profile.achievement_points),
        verifiedCivicNodesCount: num(profile.verified_civic_nodes_count),
        arcadeChaptersCompleted: num(profile.arcade_chapters_completed),
        arcadeCartridgesPlayed: num(profile.arcade_cartridges_played),
        arcadeBestScore: num(profile.arcade_best_score),
        achievements: Array.from(achievementsByKey.values()),
      },
      { cacheControl: 'private, no-store' }
    );
  } catch {
    return publicJson(req, { error: 'Public profile is temporarily unavailable' }, { status: 503, cacheControl: 'private, no-store' });
  }
}

export async function OPTIONS(req: NextRequest) {
  return publicOptions(req);
}

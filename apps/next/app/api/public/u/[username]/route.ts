import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 64);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ username: string }> }
) {
  const { username: rawUsername } = await params;
  const username = normalizeUsername(decodeURIComponent(rawUsername || ''));

  if (!username) {
    return publicJson(req, { error: 'Profile is private or not found' }, { status: 404 });
  }

  try {
    const supabase = createServiceClient();
    const { data: profile, error: profileError } = await supabase
      .from('v_public_contributor_leaderboard')
      .select('*')
      .ilike('username', username)
      .maybeSingle();

    if (profileError) {
      return publicJson(req, { error: 'Failed to load public profile' }, { status: 502 });
    }

    if (!profile) {
      return publicJson(req, { error: 'Profile is private or not found' }, { status: 404 });
    }

    const { data: unlocks, error: unlocksError } = await supabase
      .schema('hub')
      .from('user_achievements')
      .select('achievement_key,unlocked_at')
      .eq('user_id', profile.user_id)
      .order('unlocked_at', { ascending: false });

    if (unlocksError) {
      return publicJson(req, { error: 'Failed to load public achievements' }, { status: 502 });
    }

    const keys = (unlocks || []).map((unlock: any) => unlock.achievement_key).filter(Boolean);
    const { data: catalog, error: catalogError } = keys.length
      ? await supabase
          .schema('hub')
          .from('achievements')
          .select('achievement_key,app_id,name,description,points,icon')
          .in('achievement_key', keys)
      : { data: [], error: null };

    if (catalogError) {
      return publicJson(req, { error: 'Failed to load achievement metadata' }, { status: 502 });
    }

    const catalogByKey = new Map((catalog || []).map((item: any) => [item.achievement_key, item]));
    const featured = new Set((profile.featured_achievement_ids || []) as string[]);
    const achievements = (unlocks || []).map((unlock: any) => {
      const meta: any = catalogByKey.get(unlock.achievement_key) || {};
      return {
        key: unlock.achievement_key,
        name: meta.name || unlock.achievement_key,
        description: meta.description || '',
        appId: meta.app_id || 'hub',
        points: num(meta.points),
        icon: meta.icon || null,
        unlockedAt: unlock.unlocked_at,
        featured: featured.has(unlock.achievement_key),
      };
    });

    return publicJson(
      req,
      {
        username: profile.username,
        displayName: profile.display_name || profile.username,
        avatarUrl: profile.avatar_url,
        publicBio: profile.public_bio,
        publicLinks: profile.public_links || {},
        featuredAchievementIds: profile.featured_achievement_ids || [],
        ladderTier: profile.ladder_tier || 'leaf_contributor',
        hoursSponsored: num(profile.hours_sponsored),
        totalPatronageCredits: num(profile.total_patronage_credits),
        unlockedAchievementsCount: num(profile.unlocked_achievements_count),
        achievementPoints: num(profile.achievement_points),
        verifiedCivicNodesCount: num(profile.verified_civic_nodes_count),
        arcadeChaptersCompleted: num(profile.arcade_chapters_completed),
        arcadeCartridgesPlayed: num(profile.arcade_cartridges_played),
        arcadeBestScore: num(profile.arcade_best_score),
        achievements,
      },
      { cacheControl: 'public, s-maxage=60, stale-while-revalidate=300' }
    );
  } catch {
    return publicJson(req, { error: 'Public profile is temporarily unavailable' }, { status: 503 });
  }
}

export async function OPTIONS(req: NextRequest) {
  return publicOptions(req);
}

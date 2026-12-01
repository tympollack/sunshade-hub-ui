import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

const CATEGORIES = new Set(['all', 'builders', 'civic', 'arcade']);

type LeaderboardRow = {
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  public_bio: string | null;
  public_links: Record<string, unknown> | null;
  featured_achievement_ids: string[] | null;
  total_patronage_credits: number | string | null;
  hours_sponsored: number | string | null;
  ladder_tier: string | null;
  unlocked_achievements_count: number | string | null;
  achievement_points: number | string | null;
  verified_civic_nodes_count: number | string | null;
  arcade_chapters_completed: number | string | null;
  arcade_cartridges_played: number | string | null;
  arcade_best_score: number | string | null;
};

function num(value: number | string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mapRow(row: LeaderboardRow) {
  return {
    username: row.username,
    displayName: row.display_name || row.username,
    avatarUrl: row.avatar_url,
    publicBio: row.public_bio,
    publicLinks: row.public_links || {},
    featuredAchievementIds: row.featured_achievement_ids || [],
    totalPatronageCredits: num(row.total_patronage_credits),
    hoursSponsored: num(row.hours_sponsored),
    ladderTier: row.ladder_tier || 'leaf_contributor',
    unlockedAchievementsCount: num(row.unlocked_achievements_count),
    achievementPoints: num(row.achievement_points),
    verifiedCivicNodesCount: num(row.verified_civic_nodes_count),
    arcadeChaptersCompleted: num(row.arcade_chapters_completed),
    arcadeCartridgesPlayed: num(row.arcade_cartridges_played),
    arcadeBestScore: num(row.arcade_best_score),
  };
}

function sortRows(rows: ReturnType<typeof mapRow>[], category: string) {
  const sorted = [...rows];
  if (category === 'builders') {
    sorted.sort((a, b) => b.totalPatronageCredits - a.totalPatronageCredits || b.achievementPoints - a.achievementPoints);
  } else if (category === 'civic') {
    sorted.sort((a, b) => b.verifiedCivicNodesCount - a.verifiedCivicNodesCount || b.achievementPoints - a.achievementPoints);
  } else if (category === 'arcade') {
    sorted.sort((a, b) => b.arcadeChaptersCompleted - a.arcadeChaptersCompleted || b.arcadeBestScore - a.arcadeBestScore);
  } else {
    sorted.sort((a, b) => b.achievementPoints - a.achievementPoints || b.hoursSponsored - a.hoursSponsored);
  }
  return sorted;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const category = searchParams.get('category') || 'all';
  const limit = Math.max(1, Math.min(Number.parseInt(searchParams.get('limit') || '25', 10) || 25, 100));

  if (!CATEGORIES.has(category)) {
    return publicJson(req, { error: 'Invalid leaderboard category' }, { status: 400 });
  }

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from('v_public_contributor_leaderboard')
      .select('*')
      .limit(500);

    if (error) {
      return publicJson(req, { error: 'Failed to load public leaderboard' }, { status: 502 });
    }

    const entries = sortRows(((data || []) as LeaderboardRow[]).map(mapRow), category)
      .slice(0, limit)
      .map((entry, index) => ({ rank: index + 1, ...entry }));

    return publicJson(
      req,
      { category, entries, generatedAt: new Date().toISOString() },
      { cacheControl: 'public, s-maxage=60, stale-while-revalidate=300' }
    );
  } catch {
    return publicJson(req, { error: 'Public leaderboard is temporarily unavailable' }, { status: 503 });
  }
}

export async function OPTIONS(req: NextRequest) {
  return publicOptions(req);
}

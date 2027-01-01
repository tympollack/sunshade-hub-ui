import React from 'react';
import Image from 'next/image';
import { headers } from 'next/headers';
import { Play, Sparkles } from 'lucide-react';
import { createSSRClient } from '../../../utils/supabase/server';
import { isStagingEnvironment } from '../../../lib/env';

interface FeaturedSummaryRow {
  game_slug: string;
  display_name: string;
  active_stage_count: number;
  current_daily_bucket_key: number;
  active_window_id: string | null;
  active_stage_id: string | null;
  active_stage_name: string | null;
  structure_hp_remaining: number | null;
  structure_max_hp: number | null;
  window_status: string | null;
}

interface PlayerProfileRow {
  display_name: string;
  kicker_level: number;
  kicker_xp: number;
  total_damage_usd: number;
  total_props_broken: number;
  total_kicks: number;
  total_authority_subverted: number;
}

/**
 * Featured Ball-Kick Server Component widget for SunShade Hub Overview.
 * Reads live anon-safe daily event summary from `ballkick.v_hub_featured_summary`
 * and optional signed-in player stats from `ballkick.player_profiles`.
 * Query failures throw so the surrounding <WidgetErrorBoundary> isolates errors cleanly.
 */
export async function BallKickWidget({
  userId,
}: {
  userId: string | null;
}) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const isOfflinePlaceholder = supabaseUrl.includes('placeholder.supabase.co');

  let summary: FeaturedSummaryRow | null = null;
  let player: PlayerProfileRow | null = null;

  if (!isOfflinePlaceholder) {
    const supabase = await createSSRClient();

    const [summaryRes, profileRes] = await Promise.all([
      supabase
        .schema('ballkick')
        .from('v_hub_featured_summary')
        .select(
          'game_slug, display_name, active_stage_count, current_daily_bucket_key, active_window_id, active_stage_id, active_stage_name, structure_hp_remaining, structure_max_hp, window_status'
        )
        .limit(1)
        .maybeSingle(),
      userId
        ? supabase
            .schema('ballkick')
            .from('player_profiles')
            .select(
              'display_name, kicker_level, kicker_xp, total_damage_usd, total_props_broken, total_kicks, total_authority_subverted'
            )
            .eq('user_id', userId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (summaryRes.error) {
      throw new Error(`Ball-Kick featured summary failed: ${summaryRes.error.message}`);
    }
    if (profileRes.error) {
      throw new Error(`Ball-Kick profile lookup failed: ${profileRes.error.message}`);
    }

    summary = summaryRes.data as FeaturedSummaryRow | null;
    player = profileRes.data as PlayerProfileRow | null;
  }

  const requestHost = (await headers()).get('host') ?? undefined;
  const ballKickUrl = isStagingEnvironment(requestHost)
    ? 'https://ballkick-stag.sunshade.icu'
    : 'https://ballkick.sunshade.icu';

  const dailyLabel = summary?.active_stage_name
    ? `${summary.active_stage_name} (${summary.structure_hp_remaining ?? 0}/${summary.structure_max_hp ?? 0} HP)`
    : 'Ready — Drop In';

  return (
    <section
      data-testid="ballkick-featured-widget"
      className="relative overflow-hidden rounded-2xl border border-orange-500/30 bg-[#161412] shadow-lg"
    >
      <div className="relative min-h-[240px] sm:min-h-[260px] flex flex-col justify-between p-6 sm:p-8">
        <Image
          src="/apps/ballkick_hero.webp"
          alt="Ball-Kick sunny backyard fence scene"
          fill
          priority
          sizes="(max-width: 1024px) 100vw, 1200px"
          className="object-cover object-center"
        />
        <div
          className="absolute inset-0 bg-gradient-to-r from-[#11100e]/95 via-[#11100e]/75 to-[#11100e]/20"
          aria-hidden="true"
        />

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-4 max-w-xl">
            <div className="relative w-16 h-16 shrink-0 rounded-2xl overflow-hidden border-2 border-amber-400/70 shadow-md">
              <Image
                src="/apps/ballkick_icon.webp"
                alt="Ball-Kick icon"
                fill
                sizes="64px"
                className="object-cover"
              />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/20 border border-amber-400/40 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-300 mb-2">
                <Sparkles className="w-3 h-3" />
                <span>Featured Game</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
                Ball-Kick
              </h2>
              <p className="text-sm text-zinc-200 mt-1">
                One kick. Wild physics. Shared casual destruction, Target Practice across 100 levels to Pro, and snappy air combos.
              </p>
            </div>
          </div>

          <a
            href={ballKickUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 shrink-0 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold px-6 py-3 text-sm sm:text-base shadow-lg shadow-orange-600/30 transition-colors"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>Play Now</span>
          </a>
        </div>

        <div className="relative z-10 grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6">
          <StatTile label="Active Stages" value={summary ? String(summary.active_stage_count) : '—'} />
          <StatTile label="Daily Event Room" value={dailyLabel} />
          <StatTile
            label={player ? `Kicker · ${player.display_name}` : 'Skill Level'}
            value={player ? `Lv ${player.kicker_level} (${player.kicker_xp.toLocaleString()} XP)` : 'Lv 1 (0 XP)'}
          />
          <StatTile
            label="Lifetime Damage"
            value={player ? `$${player.total_damage_usd.toLocaleString()}` : '$0'}
          />
        </div>

        {!player && (
          <p className="relative z-10 text-xs text-zinc-300/90 mt-3">
            {userId
              ? 'No Ball-Kick profile synced yet — play a round to start tracking your damage and 100-level progression.'
              : 'Play instantly in the browser as a guest — no account required.'}
          </p>
        )}
      </div>
    </section>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-black/55 backdrop-blur-sm border border-white/15 px-3.5 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-zinc-300">{label}</p>
      <p className="text-sm font-bold text-white truncate mt-0.5">{value}</p>
    </div>
  );
}

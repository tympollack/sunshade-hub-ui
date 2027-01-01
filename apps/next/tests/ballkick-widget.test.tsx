import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

interface QueryResult {
  data: unknown;
  error: { message: string } | null;
}

const state: { summary: QueryResult; profile: QueryResult } = {
  summary: { data: null, error: null },
  profile: { data: null, error: null },
};

function makeChain(result: () => QueryResult) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'limit']) {
    q[method] = () => q;
  }
  q.maybeSingle = () => Promise.resolve(result());
  return q;
}

let mockHost = 'hub.sunshade.icu';

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: mockHost }),
}));

vi.mock('../utils/supabase/server', () => ({
  createSSRClient: async () => ({
    schema: () => ({
      from: (table: string) =>
        table === 'v_hub_featured_summary'
          ? makeChain(() => state.summary)
          : makeChain(() => state.profile),
    }),
  }),
}));

import { BallKickWidget } from '../app/dashboard/widgets/BallKickWidget';

beforeEach(() => {
  mockHost = 'hub.sunshade.icu';
  state.summary = {
    data: {
      game_slug: 'ballkick',
      display_name: 'Ball-Kick',
      active_stage_count: 5,
      current_daily_bucket_key: 20270101,
      active_window_id: 'win-1',
      active_stage_id: 'backyard_fence',
      active_stage_name: 'Backyard Fence',
      structure_hp_remaining: 420,
      structure_max_hp: 500,
      window_status: 'active',
    },
    error: null,
  };
  state.profile = {
    data: {
      display_name: 'Slugger',
      kicker_level: 14,
      kicker_xp: 2450,
      total_damage_usd: 18500,
      total_props_broken: 62,
      total_kicks: 140,
      total_authority_subverted: 4,
    },
    error: null,
  };
});

describe('BallKickWidget', () => {
  it('renders guest mode for signed-out users with WebP artwork and Play Now link', async () => {
    render(await BallKickWidget({ userId: null }));

    expect(screen.getByTestId('ballkick-featured-widget')).toBeTruthy();
    expect(screen.getByText('Featured Game')).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy();
    expect(screen.getByText('Backyard Fence (420/500 HP)')).toBeTruthy();
    expect(screen.getByText('Lv 1 (0 XP)')).toBeTruthy();
    expect(screen.getByText('$0')).toBeTruthy();
    expect(screen.getByText(/Play instantly in the browser as a guest/i)).toBeTruthy();

    const playLink = screen.getByRole('link', { name: /Play Now/i });
    expect(playLink.getAttribute('href')).toBe('https://ballkick.sunshade.icu');

    const hero = screen.getByAltText('Ball-Kick sunny backyard fence scene');
    const icon = screen.getByAltText('Ball-Kick icon');
    expect(hero.getAttribute('src')).toContain('ballkick_hero.webp');
    expect(icon.getAttribute('src')).toContain('ballkick_icon.webp');
  });

  it('renders signed-in player stats and daily event room status', async () => {
    render(await BallKickWidget({ userId: 'user-123' }));

    expect(screen.getByText('Kicker · Slugger')).toBeTruthy();
    expect(screen.getByText('Lv 14 (2,450 XP)')).toBeTruthy();
    expect(screen.getByText('$18,500')).toBeTruthy();
  });

  it('renders clean empty states when no summary or profile exists yet', async () => {
    state.summary = { data: null, error: null };
    state.profile = { data: null, error: null };
    render(await BallKickWidget({ userId: 'user-123' }));

    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.getByText('Ready — Drop In')).toBeTruthy();
    expect(screen.getByText(/No Ball-Kick profile synced yet/i)).toBeTruthy();
  });

  it('routes Play Now to the staging hostname on staging and loopback hosts', async () => {
    for (const host of ['hub-stag.sunshade.icu', 'localhost:3000', '127.0.0.1:3000']) {
      mockHost = host;
      const { unmount } = render(await BallKickWidget({ userId: null }));
      const playLink = screen.getByRole('link', { name: /Play Now/i });
      expect(playLink.getAttribute('href')).toBe('https://ballkick-stag.sunshade.icu');
      unmount();
    }
  });

  it('throws on query error so WidgetErrorBoundary isolates failures', async () => {
    state.summary = { data: null, error: { message: 'timeout' } };
    await expect(BallKickWidget({ userId: 'user-123' })).rejects.toThrow(/timeout/);
  });
});

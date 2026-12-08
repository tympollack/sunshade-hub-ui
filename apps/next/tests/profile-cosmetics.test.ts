import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, OPTIONS, POST } from '../app/api/profile/cosmetics/route';

const { mockGetUserFromToken, mockServiceClient } = vi.hoisted(() => ({
  mockGetUserFromToken: vi.fn(),
  mockServiceClient: vi.fn(),
}));

vi.mock('../lib/supabase-server', () => ({
  getUserFromToken: mockGetUserFromToken,
  createServiceClient: mockServiceClient,
}));

const CATALOG_ROWS = [
  {
    asset_id: 'smuggler_hull_mk1',
    cosmetic_kind: 'hull',
    display_name: 'Smuggler Hull',
    rarity: 'standard',
    primary_tint_hex: '#00E5FF',
    is_default: true,
    is_active: true,
    metadata: {},
  },
  {
    asset_id: 'ion_cyan_trail',
    cosmetic_kind: 'trail',
    display_name: 'Ion Cyan Swarm Trail',
    rarity: 'standard',
    primary_tint_hex: '#00E5FF',
    is_default: true,
    is_active: true,
    metadata: {},
  },
  {
    asset_id: 'smuggler_hull_ghoststripe',
    cosmetic_kind: 'hull',
    display_name: 'Ghost Stripe hull livery',
    rarity: 'rare',
    primary_tint_hex: '#67E8F9',
    is_default: false,
    is_active: true,
    metadata: {},
  },
  {
    asset_id: 'crimson_manifest_trail',
    cosmetic_kind: 'trail',
    display_name: 'Crimson Manifest drone swarm',
    rarity: 'epic',
    primary_tint_hex: '#F43F5E',
    is_default: false,
    is_active: true,
    metadata: {},
  },
];

function makeService({
  unlocks = [] as any[],
  pilot = null as any,
  titles = [] as any[],
  equipError = null as null | { message: string },
} = {}) {
  const rpc = vi.fn((name: string, _args?: unknown) => {
    if (name === 'sync_cabinet_rewards') {
      return Promise.resolve({
        data: { success: true, cosmetics_inserted: 0, titles_inserted: 0 },
        error: null,
      });
    }
    if (name === 'equip_cosmetics') {
      return Promise.resolve(
        equipError
          ? { data: null, error: equipError }
          : { data: { success: true }, error: null }
      );
    }
    return Promise.resolve({ data: null, error: { message: `Unexpected rpc ${name}` } });
  });

  function fromTable(table: string) {
    if (table === 'cosmetic_catalog') {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ data: CATALOG_ROWS, error: null }),
        }),
      };
    }
    if (table === 'cosmetic_unlocks') {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            order: vi.fn().mockResolvedValue({ data: unlocks, error: null }),
          }),
        }),
      };
    }
    if (table === 'pilots') {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({ data: pilot, error: null }),
          }),
        }),
      };
    }
    if (table === 'user_achievements') {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            order: vi.fn().mockResolvedValue({ data: titles, error: null }),
          }),
        }),
      };
    }
    throw new Error(`Unexpected table ${table}`);
  }

  const service = {
    rpc,
    schema: vi.fn(() => ({ rpc, from: vi.fn(fromTable) })),
  };
  return { service, rpc };
}

function authedRequest(url: string, init: { method?: string; body?: string } = {}) {
  return new NextRequest(url, {
    method: init.method,
    body: init.body,
    headers: { Authorization: 'Bearer test-token' },
  });
}

describe('/api/profile/cosmetics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated GET requests', async () => {
    mockGetUserFromToken.mockResolvedValue(null);
    const res = await GET(new NextRequest('http://localhost/api/profile/cosmetics'));
    expect(res.status).toBe(401);
  });

  it('returns fallback default cosmetics for authenticated users without unlocks', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service } = makeService();
    mockServiceClient.mockReturnValue(service);

    const res = await GET(authedRequest('http://localhost/api/profile/cosmetics'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.error).toBeUndefined();
    expect(json.equipped_cosmetics.hull_skin_id).toBe('smuggler_hull_mk1');
    expect(json.equipped_cosmetics.swarm_trail_id).toBe('ion_cyan_trail');
    expect(json.pilot_registered).toBe(false);
  });

  it('runs the server-derived sync before reading cabinet state', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service, rpc } = makeService();
    mockServiceClient.mockReturnValue(service);

    await GET(authedRequest('http://localhost/api/profile/cosmetics'));

    expect(rpc).toHaveBeenCalledWith('sync_cabinet_rewards', { p_user_id: 'user-1' });
  });

  it('projects owned prestige cosmetics and titles into the client contract', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service } = makeService({
      unlocks: [
        {
          user_id: 'user-1',
          cosmetic_kind: 'hull',
          asset_id: 'smuggler_hull_ghoststripe',
          display_name: 'Ghost Stripe hull livery',
          source_type: 'reels_showdown_win',
          source_badge: null,
          source_match_id: 'match-1',
          unlocked_at: '2026-12-01T00:00:00Z',
        },
        {
          user_id: 'user-1',
          cosmetic_kind: 'trail',
          asset_id: 'crimson_manifest_trail',
          display_name: 'Crimson Manifest drone swarm',
          source_type: 'reels_cast_ledger',
          source_badge: 'SMUGGLER_KING',
          source_match_id: 'match-2',
          unlocked_at: '2026-12-02T00:00:00Z',
        },
      ],
      pilot: {
        user_id: 'user-1',
        callsign: 'Ace',
        equipped_hull_id: 'smuggler_hull_ghoststripe',
        equipped_trail_id: 'crimson_manifest_trail',
      },
      titles: [{ achievement_key: 'reels_cast_smuggler_king', unlocked_at: '2026-12-02T00:00:00Z' }],
    });
    mockServiceClient.mockReturnValue(service);

    const res = await GET(authedRequest('http://localhost/api/profile/cosmetics'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.equipped_cosmetics.hull_skin_id).toBe('smuggler_hull_ghoststripe');
    expect(json.equipped_cosmetics.smuggler_hull_id).toBe('smuggler_hull_ghoststripe');
    expect(json.equipped_cosmetics.hull_display_name).toBe('Ghost Stripe hull livery');
    expect(json.equipped_cosmetics.hull_sprite_cdn_url).toBe(
      'https://assets.sunshade.icu/@sunshade/assets/dart-up/hulls/smuggler_hull_ghoststripe/manifest.json'
    );
    expect(json.equipped_cosmetics.swarm_trail_id).toBe('crimson_manifest_trail');
    expect(json.equipped_cosmetics.swarm_trail_sprite_cdn_url).toBe(
      'https://assets.sunshade.icu/@sunshade/assets/dart-up/trails/crimson_manifest_trail/manifest.json'
    );
    // #67E8F9 as ARGB int
    expect(json.equipped_cosmetics.primary_tint_hex).toBe(0xff67e8f9);
    expect(json.owned_cosmetics.map((row: any) => row.asset_id)).toEqual(
      expect.arrayContaining(['smuggler_hull_mk1', 'smuggler_hull_ghoststripe', 'crimson_manifest_trail'])
    );
    expect(json.owned_cosmetics.find((row: any) => row.asset_id === 'smuggler_hull_ghoststripe').equipped).toBe(true);
    expect(json.cast_ledger_titles).toEqual([
      { achievement_key: 'reels_cast_smuggler_king', unlocked_at: '2026-12-02T00:00:00Z' },
    ]);
  });

  it('auto-equips newest owned unlock when pilot has no explicit selection', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service } = makeService({
      unlocks: [
        {
          user_id: 'user-1',
          cosmetic_kind: 'hull',
          asset_id: 'smuggler_hull_ghoststripe',
          display_name: 'Ghost Stripe hull livery',
          source_type: 'reels_showdown_win',
          source_badge: null,
          source_match_id: 'match-1',
          unlocked_at: '2026-12-01T00:00:00Z',
        },
      ],
    });
    mockServiceClient.mockReturnValue(service);

    const res = await GET(authedRequest('http://localhost/api/profile/cosmetics'));
    const json = await res.json();

    expect(json.equipped_cosmetics.hull_skin_id).toBe('smuggler_hull_ghoststripe');
    expect(json.equipped_cosmetics.swarm_trail_id).toBe('ion_cyan_trail');
  });

  it('rejects unauthenticated POST requests', async () => {
    mockGetUserFromToken.mockResolvedValue(null);
    const res = await POST(
      new NextRequest('http://localhost/api/profile/cosmetics', {
        method: 'POST',
        body: JSON.stringify({ hull_skin_id: 'smuggler_hull_mk1' }),
      })
    );
    expect(res.status).toBe(401);
  });

  it('rejects malformed asset ids before hitting the database', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service, rpc } = makeService();
    mockServiceClient.mockReturnValue(service);

    const res = await POST(
      authedRequest('http://localhost/api/profile/cosmetics', {
        method: 'POST',
        body: JSON.stringify({ hull_skin_id: 'INVALID ID!!' }),
      })
    );
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalledWith('equip_cosmetics', expect.anything());
  });

  it('equips cosmetics through one atomic ownership-validated RPC call', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service, rpc } = makeService({
      pilot: {
        user_id: 'user-1',
        callsign: 'Ace',
        equipped_hull_id: 'smuggler_hull_mk1',
        equipped_trail_id: null,
      },
    });
    mockServiceClient.mockReturnValue(service);

    const res = await POST(
      authedRequest('http://localhost/api/profile/cosmetics', {
        method: 'POST',
        body: JSON.stringify({ hull_skin_id: 'smuggler_hull_mk1', swarm_trail_id: 'ion_cyan_trail' }),
      })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    const equipCalls = rpc.mock.calls.filter(([name]) => name === 'equip_cosmetics');
    expect(equipCalls).toHaveLength(1);
    expect(equipCalls[0][1]).toEqual({
      p_hull_asset_id: 'smuggler_hull_mk1',
      p_trail_asset_id: 'ion_cyan_trail',
      p_user_id: 'user-1',
    });
  });

  it('passes null for unrequested slots so the database validates atomically', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service, rpc } = makeService();
    mockServiceClient.mockReturnValue(service);

    await POST(
      authedRequest('http://localhost/api/profile/cosmetics', {
        method: 'POST',
        body: JSON.stringify({ swarm_trail_id: 'ion_cyan_trail' }),
      })
    );

    expect(rpc).toHaveBeenCalledWith('equip_cosmetics', {
      p_hull_asset_id: null,
      p_trail_asset_id: 'ion_cyan_trail',
      p_user_id: 'user-1',
    });
  });

  it('maps ownership violations to 403 without exposing internals', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service } = makeService({
      equipError: { message: 'COSMETIC_NOT_OWNED: Cosmetic "smuggler_hull_ghostship_plating" has not been unlocked' },
    });
    mockServiceClient.mockReturnValue(service);

    const res = await POST(
      authedRequest('http://localhost/api/profile/cosmetics', {
        method: 'POST',
        body: JSON.stringify({ hull_skin_id: 'smuggler_hull_ghostship_plating' }),
      })
    );
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toContain('COSMETIC_NOT_OWNED');
  });

  it('maps missing pilot profiles to 409', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service } = makeService({
      equipError: { message: 'PILOT_PROFILE_REQUIRED: Launch Dart Up and register a callsign before equipping cosmetics' },
    });
    mockServiceClient.mockReturnValue(service);

    const res = await POST(
      authedRequest('http://localhost/api/profile/cosmetics', {
        method: 'POST',
        body: JSON.stringify({ swarm_trail_id: 'ion_cyan_trail' }),
      })
    );

    expect(res.status).toBe(409);
  });

  describe('CORS handling for the cross-origin Dart Up PWA', () => {
    const dartUpOrigin = 'https://dartup.sunshade.icu';

    function preflight(origin: string | null) {
      return new NextRequest('http://localhost/api/profile/cosmetics', {
        method: 'OPTIONS',
        headers: origin ? { Origin: origin } : {},
      });
    }

    it('answers preflight without requiring authentication', async () => {
      mockGetUserFromToken.mockResolvedValue(null);
      const res = await OPTIONS(preflight(dartUpOrigin));

      expect(res.status).toBe(204);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(dartUpOrigin);
      expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
      expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Content-Type');
      expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET');
      expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
      expect(res.headers.get('Vary')).toBe('Origin');
    });

    it('does not grant access to unlisted origins', async () => {
      const res = await OPTIONS(preflight('https://evil.example.com'));
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });

    it('allows localhost development origins on any port', async () => {
      const res = await OPTIONS(preflight('http://localhost:54777'));
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:54777');
    });

    it('returns CORS headers on authenticated GET responses', async () => {
      mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
      const { service } = makeService();
      mockServiceClient.mockReturnValue(service);

      const req = new NextRequest('http://localhost/api/profile/cosmetics', {
        headers: { Authorization: 'Bearer test-token', Origin: dartUpOrigin },
      });
      const res = await GET(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(dartUpOrigin);
    });

    it('returns CORS headers on error responses', async () => {
      mockGetUserFromToken.mockResolvedValue(null);
      const req = new NextRequest('http://localhost/api/profile/cosmetics', {
        headers: { Origin: dartUpOrigin },
      });
      const res = await GET(req);

      expect(res.status).toBe(401);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(dartUpOrigin);
    });
  });
});

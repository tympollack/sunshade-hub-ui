import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as serverMatchPost } from '../app/api/arcade/server-match/route';

const { mockGetUserFromToken, mockServiceClient } = vi.hoisted(() => ({
  mockGetUserFromToken: vi.fn(),
  mockServiceClient: vi.fn(),
}));

vi.mock('../lib/supabase-server', () => ({
  getUserFromToken: mockGetUserFromToken,
  createServiceClient: mockServiceClient,
}));

function makeReelsService() {
  const rpc = vi.fn().mockResolvedValue({
    data: { success: true, status: 'canonized', reel_id: 'reel-1' },
    error: null,
  });
  const matchRow = {
    user_id: 'user-1',
    cartridge_id: 'smuggler-run',
    root_seed_hash: 'server-root-hash',
  };
  const rollRows = [
    {
      roll_index: 0,
      status: 'resolved',
      selected_tier: 'tier1_favorable',
      selected_sub_seed: 'server-sub-seed-0',
      normalized_ratio: 0.82,
      is_double_one_misfire: false,
      win_probability: 0.54,
      score_after: 120,
      resolution_receipt: {},
    },
    {
      roll_index: 1,
      status: 'resolved',
      selected_tier: 'tier2_clutch',
      selected_sub_seed: 'server-sub-seed-1',
      normalized_ratio: 0.91,
      is_double_one_misfire: false,
      win_probability: 0.67,
      score_after: 260,
      resolution_receipt: {},
    },
  ];

  const reels = {
    rpc,
    from: vi.fn((table: string) => {
      if (table === 'matches') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({ data: matchRow, error: null }),
            }),
          }),
        };
      }
      if (table === 'cartridges') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  title: 'Smuggler Run',
                  manifest: { dramaWeights: {}, supportsPresencePiP: false },
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'roll_events') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: rollRows, error: null }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }),
  };
  const service = { schema: vi.fn(() => reels) };
  return { service, reels, rpc };
}

describe('/api/arcade/server-match', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated authoritative arcade actions', async () => {
    mockGetUserFromToken.mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/arcade/server-match', {
      method: 'POST',
      body: JSON.stringify({ action: 'finalize_showdown', matchId: 'match-1' }),
    });
    const res = await serverMatchPost(req);
    expect(res.status).toBe(401);
  });

  it('canonizes showdown reels from server roll events instead of forged client bundles', async () => {
    mockGetUserFromToken.mockResolvedValue({ id: 'user-1' });
    const { service, rpc } = makeReelsService();
    mockServiceClient.mockReturnValue(service);

    const req = new NextRequest('http://localhost/api/arcade/server-match', {
      method: 'POST',
      headers: { Authorization: 'Bearer token' },
      body: JSON.stringify({
        action: 'finalize_showdown',
        matchId: '11111111-1111-4111-8111-111111111111',
        isPublic: true,
        bundle: {
          title: 'FORGED CLIENT TITLE',
          finalScore: 999999,
          telemetryFrames: [{ score: 999999 }],
        },
      }),
    });
    const res = await serverMatchPost(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(rpc).toHaveBeenCalledWith(
      'record_showdown_and_badges',
      expect.objectContaining({
        p_match_id: '11111111-1111-4111-8111-111111111111',
        p_title: 'Smuggler Run — 60s Showdown Reel',
        p_is_public: true,
      })
    );
    const args = rpc.mock.calls[0][1];
    expect(args.p_title).not.toContain('FORGED');
    expect(args.p_telemetry_frames).toHaveLength(2);
    expect(args.p_telemetry_frames[0].score).toBe(120);
    expect(args.p_telemetry_frames[1].score).toBe(260);
    expect(JSON.stringify(args.p_telemetry_frames)).not.toContain('999999');
  });
});

import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getUserFromToken } from '../../../../lib/supabase-server';

export async function POST(req: NextRequest) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = token ? await getUserFromToken(token) : null;
  if (!user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const bundle = body?.bundle;
  if (!bundle?.matchId || !bundle?.cartridgeId) {
    return NextResponse.json({ error: 'A showdown bundle with matchId and cartridgeId is required.' }, { status: 400 });
  }
  const service = createServiceClient();
  const { data, error } = await service.rpc('persist_arcade_showdown_reel', {
    p_match_id: bundle.matchId,
    p_user_id: user.id,
    p_cartridge_id: bundle.cartridgeId,
    p_title: bundle.title || '60s Showdown Reel',
    p_final_score: Math.max(0, Math.floor(Number(bundle.finalScore ?? 0))),
    p_win_probability: Number(bundle.didWin ? 0.5 : 0.49),
    p_timeline_plan: bundle.timelinePlan ?? {},
    p_telemetry_frames: bundle.telemetryFrames ?? [],
    p_miracle_candidate: bundle.miracleCandidate ?? null,
    p_miracle_snapshot: bundle.miracleSnapshot ?? null,
    p_is_public: body.isPublic !== false,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

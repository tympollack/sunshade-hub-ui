import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getUserFromToken } from '../../../../lib/supabase-server';
import {
  SUB_SEED_TIERS,
  createMiracleSeedSnapshot,
  detectMiracleSeedCandidate,
} from '@digitalcanopy/reels-engine';
import {
  TELEMETRY_FLAG_BLIND_RECOVERY,
  TELEMETRY_FLAG_MISFIRE,
  createDirectorTimelineFromTrajectory,
  type TelemetryFrame,
} from '@digitalcanopy/dramacast';

async function requireUser(req: NextRequest) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = token ? await getUserFromToken(token) : null;
  return user?.id ? user : null;
}

async function assertMatchOwner(service: any, matchId: string, userId: string) {
  const { data, error } = await service
    .schema('reels')
    .from('matches')
    .select('user_id')
    .eq('id', matchId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || String(data.user_id).toLowerCase() !== userId.toLowerCase()) {
    throw new Error('Match not found for this citizen.');
  }
}

async function assertStubOwner(service: any, stubId: string, userId: string) {
  const { data, error } = await service
    .schema('reels')
    .from('bonus_stubs')
    .select('user_id')
    .eq('stub_id', stubId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || String(data.user_id).toLowerCase() !== userId.toLowerCase()) {
    throw new Error('Bonus stub not found for this citizen.');
  }
}


async function buildAuthoritativeShowdownPayload(reels: any, matchId: string) {
  const { data: match, error: matchError } = await reels
    .from('matches')
    .select('user_id, cartridge_id, root_seed_hash')
    .eq('id', matchId)
    .maybeSingle();
  if (matchError) throw new Error(matchError.message);
  if (!match) throw new Error('Match not found.');

  const [{ data: cartridge, error: cartridgeError }, { data: rollRows, error: rollsError }] = await Promise.all([
    reels
      .from('cartridges')
      .select('title, manifest')
      .eq('id', match.cartridge_id)
      .maybeSingle(),
    reels
      .from('roll_events')
      .select(
        'roll_index, status, selected_tier, selected_sub_seed, normalized_ratio, is_double_one_misfire, win_probability, score_after, resolution_receipt'
      )
      .eq('match_id', matchId)
      .order('roll_index', { ascending: true }),
  ]);
  if (cartridgeError) throw new Error(cartridgeError.message);
  if (rollsError) throw new Error(rollsError.message);

  const authoritativeRolls = (rollRows ?? []).filter(
    (row: any) =>
      row.status === 'resolved' &&
      row.resolution_receipt?.appliedToMatch !== false
  );
  if (authoritativeRolls.length === 0) {
    throw new Error('No resolved authoritative rolls exist for this match yet.');
  }

  let hullIntegrity = 100;
  let contrabandHoldCount = 0;
  let previousWinProbability = 0.42;
  const steps = authoritativeRolls.map((row: any) => {
    const ratio = Number(row.normalized_ratio ?? 0);
    const selectedTier = String(row.selected_tier || 'tier0_baseline');
    const isMisfire = Boolean(row.is_double_one_misfire);

    if (isMisfire) {
      hullIntegrity = Math.max(3, hullIntegrity - 35);
    } else {
      if (selectedTier === 'tier2_clutch' || selectedTier === 'tier3_miracle') {
        contrabandHoldCount += 1;
      }
      if (hullIntegrity < 100 && ratio >= 0.75) {
        hullIntegrity = Math.min(100, hullIntegrity + 8);
      }
    }

    const winProbability = Number(row.win_probability ?? previousWinProbability);
    const score = Number(row.score_after ?? 0);
    const step = {
      rollIndex: Number(row.roll_index ?? 0),
      winProbability,
      selectedTier,
      selectedSubSeed: String(row.selected_sub_seed || ''),
      normalizedSkillRatio: ratio,
      isDoubleOneMisfire: isMisfire,
      isBlindCheckRecovery:
        ratio >= 0.8 &&
        (previousWinProbability < 0.2 || selectedTier === 'tier2_clutch' || selectedTier === 'tier3_miracle'),
      contrabandHoldCount,
      hullIntegrity,
      boardState: {
        rollIndex: Number(row.roll_index ?? 0),
        scoreAtCheckpoint: score,
        winProbabilityAtCheckpoint: winProbability,
        hullIntegrity,
        contrabandHoldCount,
      },
      score,
    };
    previousWinProbability = winProbability;
    return step;
  });

  const finalScore = Number(steps[steps.length - 1]?.score ?? 0);
  const finalWinProbability = Number(steps[steps.length - 1]?.winProbability ?? 0.42);
  const didWin = finalWinProbability >= 0.5 || finalScore >= 500;
  const manifest = cartridge?.manifest && typeof cartridge.manifest === 'object' ? cartridge.manifest : {};
  const { breakdowns, plan } = createDirectorTimelineFromTrajectory(steps as any, {
    matchId,
    cartridgeId: String(match.cartridge_id),
    targetDurationMs: 60_000,
    dramaWeights: manifest.dramaWeights,
    supportsPresencePiP: manifest.supportsPresencePiP,
  });

  const telemetryFrames: TelemetryFrame[] = steps.map((step: any, idx: number) => {
    const tierIdx = Math.max(0, SUB_SEED_TIERS.indexOf(step.selectedTier as any)) as 0 | 1 | 2 | 3;
    let flags = 0;
    if (step.isDoubleOneMisfire) flags |= TELEMETRY_FLAG_MISFIRE;
    if (step.isBlindCheckRecovery) flags |= TELEMETRY_FLAG_BLIND_RECOVERY;
    return {
      seq: idx,
      tMs: idx * 3000,
      rollIndex: step.rollIndex,
      winProbability: step.winProbability,
      dramaIndex: breakdowns[idx]?.dramaIndex ?? 0,
      score: step.score,
      tierIndex: tierIdx,
      flags,
      stateDelta: {
        hullIntegrity: step.hullIntegrity,
        contrabandHoldCount: step.contrabandHoldCount,
      },
    };
  });

  const ledgerCtx = {
    matchId,
    cartridgeId: String(match.cartridge_id),
    rootSeed: String(match.root_seed_hash || ''),
    playerId: String(match.user_id),
    didWin,
    steps: steps as any,
  };
  const miracleCandidate = detectMiracleSeedCandidate(ledgerCtx as any);
  const miracleSnapshot = miracleCandidate ? createMiracleSeedSnapshot(miracleCandidate, steps as any) : null;

  return {
    title: `${cartridge?.title || 'Hub Arcade'} — 60s Showdown Reel`,
    peakDrama: Math.max(0, ...breakdowns.map((row: any) => Number(row.dramaIndex ?? 0))),
    timelinePlan: plan,
    telemetryFrames,
    miracleCandidate,
    miracleSnapshot,
  };
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '');
    const service = createServiceClient();
    const reels = service.schema('reels');

    if (action === 'start') {
      const cartridgeId = String(body.cartridgeId || '');
      if (!cartridgeId) return NextResponse.json({ error: 'cartridgeId is required.' }, { status: 400 });
      const { data, error } = await reels.rpc('start_arcade_match', {
        p_cartridge_id: cartridgeId,
        p_idempotency_key: String(body.idempotencyKey || crypto.randomUUID()),
        p_user_id: user.id,
      });
      if (error) throw new Error(error.message);
      return NextResponse.json(data);
    }

    if (action === 'pull') {
      const matchId = String(body.matchId || '');
      await assertMatchOwner(service, matchId, user.id);
      const { data, error } = await reels.rpc('pull_deterministic_roll', {
        p_match_id: matchId,
        p_idempotency_key: String(body.idempotencyKey || crypto.randomUUID()),
      });
      if (error) throw new Error(error.message);
      return NextResponse.json(data);
    }

    if (action === 'resolve') {
      const matchId = String(body.matchId || '');
      const submission = body.submission || {};
      await assertMatchOwner(service, matchId, user.id);
      const { data, error } = await reels.rpc('resolve_blind_skill_check', {
        p_match_id: matchId,
        p_roll_index: Number(submission.rollIndex),
        p_minigame_id: String(submission.minigameId || 'precision-pulse'),
        p_raw_score: Number(submission.rawScore ?? 0),
        p_max_score: Number(submission.maxScore ?? 1),
        p_idempotency_key: String(body.idempotencyKey || `resolve:${matchId}:${submission.rollIndex}`),
      });
      if (error) throw new Error(error.message);
      return NextResponse.json(data);
    }

    if (action === 'bank_stub') {
      const matchId = String(body.matchId || '');
      await assertMatchOwner(service, matchId, user.id);
      const { data, error } = await reels.rpc('bank_bonus_stub', {
        p_match_id: matchId,
        p_roll_index: Number(body.rollIndex),
        p_sealed_payload: String(body.sealedPayload || `server-vault:${matchId}:${body.rollIndex}`),
        p_expires_at: body.expiresAt ?? null,
      });
      if (error) throw new Error(error.message);
      return NextResponse.json(data);
    }

    if (action === 'claim_stub') {
      const stubId = String(body.stubId || '');
      await assertStubOwner(service, stubId, user.id);
      const submission = body.submission || {};
      const { data, error } = await reels.rpc('resolve_bonus_stub', {
        p_stub_id: stubId,
        p_idempotency_key: String(body.idempotencyKey || `claim:${stubId}`),
        p_minigame_id: String(submission.minigameId || 'auto-vault-claim'),
        p_raw_score: Number(submission.rawScore ?? 50),
        p_max_score: Number(submission.maxScore ?? 100),
      });
      if (error) throw new Error(error.message);
      if (data?.resolution?.matchId) {
        const { data: rollEvent } = await reels
          .from('roll_events')
          .select('win_probability, is_double_one_misfire')
          .eq('match_id', data.resolution.matchId)
          .eq('roll_index', Number(data.resolution.rollIndex ?? 0))
          .maybeSingle();
        data.resolution.winProbabilityAfter = rollEvent?.win_probability;
        data.resolution.isDoubleOneMisfire = Boolean(rollEvent?.is_double_one_misfire);
      }
      return NextResponse.json(data);
    }

    if (action === 'finalize_showdown') {
      const matchId = String(body.matchId || '');
      await assertMatchOwner(service, matchId, user.id);
      const authoritativePayload = await buildAuthoritativeShowdownPayload(reels, matchId);
      const { data, error } = await reels.rpc('record_showdown_and_badges', {
        p_match_id: matchId,
        p_title: authoritativePayload.title,
        p_peak_drama_index: authoritativePayload.peakDrama,
        p_timeline_plan: authoritativePayload.timelinePlan,
        p_telemetry_frames: authoritativePayload.telemetryFrames,
        p_miracle_candidate: authoritativePayload.miracleCandidate,
        p_miracle_snapshot: authoritativePayload.miracleSnapshot,
        p_is_public: body.isPublic !== false,
      });
      if (error) throw new Error(error.message);
      return NextResponse.json(data);
    }

    return NextResponse.json({ error: 'Unknown arcade server-match action.' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Arcade server action failed.' }, { status: 500 });
  }
}

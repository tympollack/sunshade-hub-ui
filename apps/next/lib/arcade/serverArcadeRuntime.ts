import {
  SUB_SEED_TIERS,
  createMiracleSeedSnapshot,
  detectMiracleSeedCandidate,
  evaluateCastLedgerBadges,
  type BankedStub,
  type BlindCheckResult,
  type BlindSkillSubmission,
  type ClientRollPreview,
  type StubResolutionRecord,
  type TierProbabilityDistribution,
} from '@digitalcanopy/reels-engine';
import {
  TELEMETRY_FLAG_BLIND_RECOVERY,
  TELEMETRY_FLAG_MISFIRE,
  createDirectorTimelineFromTrajectory,
  type TelemetryFrame,
} from '@digitalcanopy/dramacast';
import { supabase } from '@digitalcanopy/supabase';
import type { ArcadeCartridge } from './cartridges';
import type { ActiveCabinetState, ShowdownBundle } from './arcadeSessionService';

function idempotencySuffix(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function tierProbabilities(ratio: number): TierProbabilityDistribution {
  const t0 = 0.7 - 0.65 * ratio;
  const t1 = 0.2 + 0.3 * ratio * (1 - ratio);
  const t2 = 0.08 + 0.32 * ratio;
  const t3 = Math.max(0.02, 1 - (t0 + t1 + t2));
  const sum = t0 + t1 + t2 + t3;
  return {
    tier0_baseline: t0 / sum,
    tier1_favorable: t1 / sum,
    tier2_clutch: t2 / sum,
    tier3_miracle: t3 / sum,
  };
}

async function postArcadeAction(action: string, payload: Record<string, any>): Promise<any> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in again to continue this authoritative arcade match.');
  const res = await fetch('/api/arcade/server-match', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...payload }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.success === false) {
    throw new Error(body?.error || 'Authoritative arcade action failed.');
  }
  return body;
}

export class ServerArcadeCabinetRuntime {
  readonly matchId: string;
  readonly rootSeed: string;
  readonly cartridge: ArcadeCartridge;
  readonly playerId: string;

  private score = 0;
  private winProbability = 0.42;
  private hullIntegrity = 100;
  private contrabandHoldCount = 0;
  private chapterIndex = 0;
  private pullsConsumed = 0;
  private chapterComplete = false;
  private pendingRollPreview: ClientRollPreview | null = null;
  private lastCheckResult: BlindCheckResult | null = null;
  private activeStubs: BankedStub[] = [];
  private readonly steps: ShowdownBundle['steps'] = [];

  private constructor(options: {
    matchId: string;
    rootSeedHash: string;
    cartridge: ArcadeCartridge;
    playerId: string;
    pullsConsumed?: number;
    chapterIndex?: number;
    status?: string;
  }) {
    this.matchId = options.matchId;
    this.rootSeed = options.rootSeedHash;
    this.cartridge = options.cartridge;
    this.playerId = options.playerId;
    this.pullsConsumed = Number(options.pullsConsumed ?? 0);
    this.chapterIndex = Number(options.chapterIndex ?? 0);
    this.chapterComplete = options.status === 'chapter_complete';
  }

  static async start(options: {
    cartridge: ArcadeCartridge;
    playerId: string;
  }): Promise<ServerArcadeCabinetRuntime> {
    const result = await postArcadeAction('start', {
      cartridgeId: options.cartridge.id,
      idempotencyKey: `start:${options.playerId}:${options.cartridge.id}:${idempotencySuffix()}`,
    });
    return new ServerArcadeCabinetRuntime({
      matchId: String(result.match_id),
      rootSeedHash: String(result.root_seed_hash || ''),
      cartridge: options.cartridge,
      playerId: options.playerId,
      pullsConsumed: result.pulls_consumed,
      chapterIndex: result.chapter_index,
      status: result.match_status,
    });
  }

  async pullNextRoll(): Promise<ClientRollPreview> {
    if (this.pendingRollPreview) return this.pendingRollPreview;
    if (this.pullsConsumed >= this.cartridge.pullsPerChapter) {
      throw new Error('Chapter boundary reached. Cut the Showdown Reel before starting another chapter.');
    }
    const result = await postArcadeAction('pull', {
      matchId: this.matchId,
      idempotencyKey: `pull:${this.matchId}:${this.pullsConsumed}`,
    });
    const preview: ClientRollPreview = {
      index: Number(result.roll_index),
      commitmentHash: String(result.commitment_hash),
      eventTag: String(result.event_tag || 'UNKNOWN_EVENT'),
    };
    this.pendingRollPreview = preview;
    this.pullsConsumed = Number(result.pulls_consumed ?? this.pullsConsumed + 1);
    this.chapterComplete = Boolean(result.is_chapter_boundary_reached);
    return preview;
  }

  async submitBlindSkillCheck(submission: BlindSkillSubmission): Promise<BlindCheckResult> {
    const result = await postArcadeAction('resolve', {
      matchId: this.matchId,
      submission,
      idempotencyKey: `resolve:${this.matchId}:${submission.rollIndex}`,
    });
    const ratio = Number(result.normalized_ratio ?? 0);
    const selectedTierIndex = Number(result.selected_tier_index ?? 0) as 0 | 1 | 2 | 3;
    const check: BlindCheckResult = {
      rollIndex: Number(result.roll_index ?? submission.rollIndex),
      minigameId: String(result.minigame_id || submission.minigameId),
      normalizedRatio: ratio,
      selectedTierIndex,
      selectedTier: String(result.selected_tier || SUB_SEED_TIERS[selectedTierIndex]) as BlindCheckResult['selectedTier'],
      selectedSubSeed: String(result.selected_sub_seed || ''),
      selectionRoll: Number(result.selection_roll ?? 0),
      tierProbabilities: tierProbabilities(ratio),
      isDoubleOneMisfire: Boolean(result.is_double_one_misfire),
    };

    const prevProb = this.winProbability;
    this.score = Number(result.score_after ?? this.score);
    this.winProbability = Number(result.win_probability ?? this.winProbability);
    if (check.isDoubleOneMisfire) {
      this.hullIntegrity = Math.max(3, this.hullIntegrity - 35);
    } else {
      if (check.selectedTier === 'tier2_clutch' || check.selectedTier === 'tier3_miracle') {
        this.contrabandHoldCount += 1;
      }
      if (this.hullIntegrity < 100 && ratio >= 0.75) {
        this.hullIntegrity = Math.min(100, this.hullIntegrity + 8);
      }
    }

    this.steps.push({
      rollIndex: check.rollIndex,
      winProbability: this.winProbability,
      selectedTier: check.selectedTier,
      selectedSubSeed: check.selectedSubSeed,
      normalizedSkillRatio: ratio,
      isDoubleOneMisfire: check.isDoubleOneMisfire,
      isBlindCheckRecovery:
        ratio >= 0.8 &&
        (prevProb < 0.2 || check.selectedTier === 'tier2_clutch' || check.selectedTier === 'tier3_miracle'),
      contrabandHoldCount: this.contrabandHoldCount,
      hullIntegrity: this.hullIntegrity,
      boardState: {
        rollIndex: check.rollIndex,
        scoreAtCheckpoint: this.score,
        winProbabilityAtCheckpoint: this.winProbability,
        hullIntegrity: this.hullIntegrity,
        contrabandHoldCount: this.contrabandHoldCount,
      },
      score: this.score,
    });

    this.pendingRollPreview = null;
    this.lastCheckResult = check;
    return check;
  }

  async bankPendingRollAsStub(expiresAt: string | null = null): Promise<BankedStub> {
    if (!this.pendingRollPreview) throw new Error('No pending roll is available to bank.');
    const result = await postArcadeAction('bank_stub', {
      matchId: this.matchId,
      rollIndex: this.pendingRollPreview.index,
      sealedPayload: this.pendingRollPreview.commitmentHash,
      expiresAt,
    });
    const stub: BankedStub = {
      stubId: String(result.stub_id),
      matchId: this.matchId,
      cartridgeId: this.cartridge.id,
      rollIndex: Number(result.roll_index),
      sealedPayload: this.pendingRollPreview.commitmentHash,
      expiresAt: result.expires_at ?? expiresAt,
    };
    this.activeStubs = [...this.activeStubs.filter((row) => row.stubId !== stub.stubId), stub];
    this.pendingRollPreview = null;
    return stub;
  }

  async claimVaultedStub(stubId: string, submission?: BlindSkillSubmission): Promise<StubResolutionRecord> {
    const result = await postArcadeAction('claim_stub', {
      stubId,
      submission,
      idempotencyKey: `claim:${stubId}`,
    });
    const resolution = result.resolution || {};
    const record: StubResolutionRecord = {
      stubId: String(resolution.stubId || stubId),
      matchId: String(resolution.matchId || this.matchId),
      cartridgeId: String(resolution.cartridgeId || this.cartridge.id),
      rollIndex: Number(resolution.rollIndex ?? 0),
      resolvedAt: String(resolution.resolvedAt || new Date().toISOString()),
      selectedSubSeed: String(resolution.selectedSubSeed || ''),
      selectedTier: String(resolution.selectedTier || 'tier0_baseline') as StubResolutionRecord['selectedTier'],
      outcomeHash: String(resolution.outcomeHash || ''),
      submission,
    };
    const ratio = Number(resolution.normalizedRatio ?? 0);
    const prevProb = this.winProbability;
    this.score = Number(resolution.scoreAfter ?? this.score);
    this.winProbability = Number(resolution.winProbabilityAfter ?? this.winProbability);
    const isMisfire = Boolean(resolution.isDoubleOneMisfire);
    if (isMisfire) {
      this.hullIntegrity = Math.max(3, this.hullIntegrity - 35);
    } else {
      if (record.selectedTier === 'tier2_clutch' || record.selectedTier === 'tier3_miracle') {
        this.contrabandHoldCount += 1;
      }
      if (this.hullIntegrity < 100 && ratio >= 0.75) {
        this.hullIntegrity = Math.min(100, this.hullIntegrity + 8);
      }
    }
    if (!this.steps.some((step) => step.rollIndex === record.rollIndex)) {
      this.steps.push({
        rollIndex: record.rollIndex,
        winProbability: this.winProbability,
        selectedTier: record.selectedTier,
        selectedSubSeed: record.selectedSubSeed,
        normalizedSkillRatio: ratio,
        isDoubleOneMisfire: isMisfire,
        isBlindCheckRecovery:
          ratio >= 0.8 &&
          (prevProb < 0.2 || record.selectedTier === 'tier2_clutch' || record.selectedTier === 'tier3_miracle'),
        contrabandHoldCount: this.contrabandHoldCount,
        hullIntegrity: this.hullIntegrity,
        boardState: {
          rollIndex: record.rollIndex,
          scoreAtCheckpoint: this.score,
          winProbabilityAtCheckpoint: this.winProbability,
          hullIntegrity: this.hullIntegrity,
          contrabandHoldCount: this.contrabandHoldCount,
        },
        score: this.score,
      });
    }
    this.activeStubs = this.activeStubs.filter((stub) => stub.stubId !== stubId);
    return record;
  }

  acknowledgeNextChapter(): void {
    if (!this.chapterComplete) throw new Error('Cannot advance chapter yet.');
  }

  async getSnapshot(): Promise<ActiveCabinetState> {
    return {
      matchId: this.matchId,
      rootSeed: this.rootSeed,
      cartridge: this.cartridge,
      chapterIndex: this.chapterIndex,
      pullsConsumed: this.pullsConsumed,
      pullsPerChapter: this.cartridge.pullsPerChapter,
      pullsRemaining: Math.max(0, this.cartridge.pullsPerChapter - this.pullsConsumed),
      score: this.score,
      winProbability: this.winProbability,
      hullIntegrity: this.hullIntegrity,
      contrabandHoldCount: this.contrabandHoldCount,
      pendingRollPreview: this.pendingRollPreview,
      lastCheckResult: this.lastCheckResult,
      steps: [...this.steps],
      activeStubs: [...this.activeStubs],
      salvageSummary: null,
      isChapterComplete: this.chapterComplete,
      miracleChallengeTargetScore: null,
    };
  }

  buildShowdownBundle(): ShowdownBundle {
    const didWin = this.winProbability >= 0.5 || this.score >= 500;
    const { breakdowns, plan } = createDirectorTimelineFromTrajectory(this.steps, {
      matchId: this.matchId,
      cartridgeId: this.cartridge.id,
      targetDurationMs: 60_000,
      dramaWeights: this.cartridge.manifest.dramaWeights,
      supportsPresencePiP: this.cartridge.manifest.supportsPresencePiP,
    });
    const telemetryFrames: TelemetryFrame[] = this.steps.map((step, idx) => {
      const tierIdx = Math.max(0, SUB_SEED_TIERS.indexOf(step.selectedTier)) as 0 | 1 | 2 | 3;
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
          hullIntegrity: step.hullIntegrity ?? 100,
          contrabandHoldCount: step.contrabandHoldCount ?? 0,
        },
      };
    });
    const ledgerCtx = {
      matchId: this.matchId,
      cartridgeId: this.cartridge.id,
      rootSeed: this.rootSeed,
      playerId: this.playerId,
      didWin,
      steps: this.steps,
    };
    const miracleCandidate = detectMiracleSeedCandidate(ledgerCtx);
    const miracleSnapshot = miracleCandidate ? createMiracleSeedSnapshot(miracleCandidate, this.steps) : null;
    return {
      matchId: this.matchId,
      cartridgeId: this.cartridge.id,
      title: `${this.cartridge.title} — 60s Showdown Reel`,
      didWin,
      finalScore: this.score,
      steps: [...this.steps],
      breakdowns,
      timelinePlan: plan,
      telemetryFrames,
      miracleCandidate,
      miracleSnapshot,
      castBadges: evaluateCastLedgerBadges(ledgerCtx),
    };
  }
}

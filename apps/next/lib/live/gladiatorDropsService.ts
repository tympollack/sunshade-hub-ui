import type { LiveHudTriggerEvent } from './useLiveReactionSync';

export const CREATOR_SPLIT_RATE = 0.95;
export const PLATFORM_SPLIT_RATE = 0.05;

export type LiveContributionType = 'gladiator_drop' | 'creator_cheer' | 'creator_sub';

export interface GladiatorDropDefinition {
  id: string;
  name: string;
  description: string;
  costTokens: number;
  effectCode: string;
  cooldownSec: number;
  badgeEmoji: string;
}

export interface CreatorSubTierDefinition {
  id: string;
  name: string;
  costTokens: number;
  perks: string;
}

export interface RevenueSplitBreakdown {
  grossTokens: number;
  creatorShareTokens: number;
  platformShareTokens: number;
  creatorPercent: 95;
  platformPercent: 5;
}

export const GLADIATOR_DROP_CATALOG: GladiatorDropDefinition[] = [
  {
    id: 'shield-surge',
    name: 'Shield Surge',
    description: 'Boosts arena hull telemetry shield +15% during live run.',
    costTokens: 50,
    effectCode: 'HULL_SHIELD_BOOST',
    cooldownSec: 15,
    badgeEmoji: '🛡️',
  },
  {
    id: 'warp-overdrive',
    name: 'Warp Overdrive',
    description: 'Triggers a Drama Index surge pulse on the WebGL stage.',
    costTokens: 100,
    effectCode: 'DRAMA_SPIKE_MULTIPLIER',
    cooldownSec: 30,
    badgeEmoji: '⚡',
  },
  {
    id: 'miracle-boost',
    name: 'Miracle Boost',
    description: 'Arms a clutch crowd-rally banner for the next blind skill-check.',
    costTokens: 250,
    effectCode: 'SUBSEED_LUCK_BOOST',
    cooldownSec: 45,
    badgeEmoji: '🔥',
  },
  {
    id: 'gladiator-supply',
    name: 'Gladiator Supply Drop',
    description: 'Full arena telemetry drop + priority highlight stamp.',
    costTokens: 500,
    effectCode: 'FULL_ARENA_SUPPLY',
    cooldownSec: 60,
    badgeEmoji: '👑',
  },
];

export const CREATOR_SUB_TIERS: CreatorSubTierDefinition[] = [
  {
    id: 'sub-tier-1',
    name: 'Citizen Sub • Tier 1',
    costTokens: 500,
    perks: '95% direct creator payout + live badge',
  },
  {
    id: 'sub-tier-2',
    name: 'Vanguard Sub • Tier 2',
    costTokens: 1000,
    perks: '95% direct creator payout + priority reaction cues',
  },
  {
    id: 'sub-tier-3',
    name: 'Founder Sub • Tier 3',
    costTokens: 2500,
    perks: '95% direct creator payout + Miracle Seed shoutout',
  },
];

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeEntityId(raw: string): string {
  return (raw || '').trim().toLowerCase();
}

export function calculateCreatorRevenueSplit(grossTokens: number): RevenueSplitBreakdown {
  if (!Number.isFinite(grossTokens) || !Number.isInteger(grossTokens) || grossTokens <= 0) {
    throw new Error('Gross token amount must be a positive integer.');
  }

  const creatorShareTokens = Math.round(grossTokens * CREATOR_SPLIT_RATE);
  const platformShareTokens = grossTokens - creatorShareTokens;

  return {
    grossTokens,
    creatorShareTokens,
    platformShareTokens,
    creatorPercent: 95,
    platformPercent: 5,
  };
}

export function buildHudTriggerEvent(params: {
  id: string;
  actionType: LiveContributionType;
  senderName: string;
  creatorName: string;
  label: string;
  split: RevenueSplitBreakdown;
  effectCode?: string;
  subTierId?: string;
  perks?: string;
  senderId?: string;
  creatorId?: string;
  matchId?: string;
}): LiveHudTriggerEvent {
  const {
    id,
    actionType,
    senderName,
    creatorName,
    label,
    split,
    effectCode,
    subTierId,
    perks,
    senderId,
    creatorId,
    matchId,
  } = params;
  const prefix =
    actionType === 'creator_sub'
      ? '👑 NEW SUB'
      : actionType === 'gladiator_drop'
      ? '⚡ GLADIATOR DROP'
      : '🔥 CHEER';

  return {
    id,
    kind: actionType,
    message: `${prefix}: ${senderName} → ${label} for ${creatorName} (${split.creatorShareTokens} HT to creator / 95-5 split)`,
    grossTokens: split.grossTokens,
    creatorShareTokens: split.creatorShareTokens,
    platformShareTokens: split.platformShareTokens,
    createdAt: new Date().toISOString(),
    effectCode,
    subTierId,
    perks,
    senderId,
    creatorId,
    matchId,
  };
}

async function rollbackSenderWallet(
  supabaseClient: any,
  senderId: string,
  expectedAfterDebit: number,
  restoreBalance: number,
  nowIso: string
) {
  await supabaseClient
    .from('user_token_wallets')
    .update({ utility_balance: restoreBalance, updated_at: nowIso })
    .eq('user_id', senderId)
    .eq('utility_balance', expectedAfterDebit);
}

async function rollbackCreatorWallet(
  supabaseClient: any,
  creatorId: string,
  expectedAfterCredit: number,
  restoreBalance: number,
  nowIso: string
) {
  await supabaseClient
    .from('user_token_wallets')
    .update({ utility_balance: restoreBalance, updated_at: nowIso })
    .eq('user_id', creatorId)
    .eq('utility_balance', expectedAfterCredit);
}

async function creditCreatorWalletAtomically(
  supabaseClient: any,
  creatorId: string,
  creditAmount: number,
  nowIso: string
): Promise<{ prevBalance: number; nextBalance: number }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: creatorWallet, error: creatorWalletErr } = await supabaseClient
      .from('user_token_wallets')
      .select('utility_balance')
      .eq('user_id', creatorId)
      .maybeSingle();

    if (creatorWalletErr) {
      throw new Error(`Failed to fetch creator wallet: ${creatorWalletErr.message}`);
    }

    if (!creatorWallet) {
      const { error: insertErr } = await supabaseClient
        .from('user_token_wallets')
        .insert({ user_id: creatorId, utility_balance: creditAmount, updated_at: nowIso });
      if (!insertErr) {
        return { prevBalance: 0, nextBalance: creditAmount };
      }
      if (insertErr.message?.includes('duplicate') || insertErr.code === '23505') {
        continue;
      }
      throw new Error(`Failed to initialize creator wallet: ${insertErr.message}`);
    }

    const prevBalance = Number(creatorWallet.utility_balance ?? 0);
    const nextBalance = prevBalance + creditAmount;

    const { data: updatedRows, error: updateErr } = await supabaseClient
      .from('user_token_wallets')
      .update({ utility_balance: nextBalance, updated_at: nowIso })
      .eq('user_id', creatorId)
      .eq('utility_balance', prevBalance)
      .select('utility_balance');

    if (updateErr) {
      throw new Error(`Failed to credit creator share: ${updateErr.message}`);
    }
    if (!Array.isArray(updatedRows) || updatedRows.length > 0) {
      return { prevBalance, nextBalance };
    }
  }

  throw new Error('Concurrent creator wallet update conflict; please retry.');
}

export async function executeCreatorSplitTransaction(params: {
  senderId: string;
  senderName: string;
  creatorId: string;
  creatorName: string;
  actionType: LiveContributionType;
  grossTokens: number;
  idempotencyKey: string;
  dropId?: string;
  matchId?: string;
  supabaseClient: any;
}): Promise<{
  success: true;
  idempotentReplay: boolean;
  split: RevenueSplitBreakdown;
  senderRemainingBalance: number;
  hudTrigger: LiveHudTriggerEvent;
}> {
  const {
    senderId,
    senderName,
    creatorId,
    creatorName,
    actionType,
    grossTokens,
    idempotencyKey,
    dropId,
    matchId,
    supabaseClient,
  } = params;

  const normSenderId = normalizeEntityId(senderId);
  const normCreatorId = normalizeEntityId(creatorId);

  if (!normSenderId || !normCreatorId) {
    throw new Error('Both senderId and creatorId are required.');
  }
  if (normSenderId === normCreatorId) {
    throw new Error('Creators cannot send Gladiator Drops or cheers to themselves.');
  }
  if (!idempotencyKey || !idempotencyKey.trim()) {
    throw new Error('idempotencyKey is required.');
  }

  let effectiveTokens = grossTokens;
  let itemLabel = actionType === 'creator_sub' ? 'Creator Subscription' : 'Audience Cheer';
  let effectCode: string | undefined;
  let subTierId: string | undefined;
  let perks: string | undefined;

  if (actionType === 'gladiator_drop') {
    const drop = GLADIATOR_DROP_CATALOG.find((d) => d.id === dropId);
    if (!drop) {
      throw new Error(`Unknown Gladiator Drop "${dropId ?? ''}".`);
    }
    effectiveTokens = drop.costTokens;
    itemLabel = `${drop.badgeEmoji} ${drop.name}`;
    effectCode = drop.effectCode;
  } else if (actionType === 'creator_sub') {
    const tier = CREATOR_SUB_TIERS.find((t) => t.id === dropId) ?? CREATOR_SUB_TIERS[0];
    effectiveTokens = tier.costTokens;
    itemLabel = tier.name;
    subTierId = tier.id;
    perks = tier.perks;
  }

  const split = calculateCreatorRevenueSplit(effectiveTokens);
  const cleanKey = idempotencyKey.trim();

  const normalizedMatchId = matchId && UUID_REGEX.test(matchId) ? matchId : null;
  const { data: rpcResult, error: rpcError } = await supabaseClient.rpc('execute_live_contribution', {
    p_sender_id: normSenderId,
    p_creator_id: normCreatorId,
    p_action_type: actionType,
    p_gross_tokens: split.grossTokens,
    p_idempotency_key: cleanKey,
    p_match_id: normalizedMatchId,
    p_effect_code: effectCode ?? null,
    p_item_label: itemLabel,
    p_sender_name: senderName,
    p_creator_name: creatorName,
    p_sub_tier_id: subTierId ?? null,
    p_perks: perks ?? null,
  });

  if (rpcError) {
    throw new Error(rpcError.message || 'Failed to execute atomic live contribution.');
  }

  const senderRemainingBalance = Number(rpcResult?.sender_remaining_balance ?? 0);

  return {
    success: true,
    idempotentReplay: rpcResult?.status === 'already_processed',
    split,
    senderRemainingBalance,
    hudTrigger: buildHudTriggerEvent({
      id: cleanKey,
      actionType,
      senderName,
      creatorName,
      label: itemLabel,
      split,
      effectCode,
      subTierId,
      perks,
      senderId: normSenderId,
      creatorId: normCreatorId,
      matchId,
    }),
  };
}

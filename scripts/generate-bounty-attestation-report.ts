#!/usr/bin/env node
/**
 * Bi-Weekly $SHT Payout Attestation & $599 1099-NEC Threshold Report
 * Task: TASK-OPS-SHT-PAYOUT-ATTESTATION-LEDGER
 *
 * Read-only finance ops audit summarizing completed bounty items, $SHT ledger
 * transactions clamped per ISO UTC week against the 1.2M/week (20h) governor
 * cap, and cumulative YTD USD cash-out proximity to the $599 annual W-9 /
 * 1099-NEC reporting gate.
 *
 * Flags:
 *   --mock          Run against deterministic mock fixtures (zero DB calls)
 *   --days <n>      Window length in days (default: 14 when omitted)
 *   --as-of <iso>   End of reporting window (default: current time when omitted)
 *   --json          Emit JSON output instead of Markdown
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const WEEKLY_SHT_CAP = 1_200_000;
export const ANNUAL_1099_THRESHOLD_USD = 599;
export const W9_WARNING_RATIO = 0.8;
export const W9_WARNING_THRESHOLD_USD = Math.round(ANNUAL_1099_THRESHOLD_USD * W9_WARNING_RATIO * 100) / 100;

export interface BountyCompletionRecord {
  task_ref_id: string;
  contributor_id: string;
  contributor_handle?: string;
  email?: string;
  wallet_address?: string;
  legal_name?: string;
  tin?: string;
  completed_at: string;
  sht_earned: number;
}

export interface LedgerPayoutRecord {
  transaction_id: string;
  contributor_id: string;
  occurred_at: string;
  usd_cashout: number;
}

export interface ContributorWeeklyBucket {
  week_key: string;
  raw_sht: number;
  clamped_sht: number;
  exceeded: boolean;
}

export interface ContributorAttestationRow {
  contributor_id: string;
  display_handle: string;
  completed_tasks: number;
  raw_sht_earned: number;
  clamped_sht_payout: number;
  window_cap_sht: number;
  cap_utilization_pct: number;
  cap_exceeded: boolean;
  weekly_breakdown: ContributorWeeklyBucket[];
  ytd_usd_cashout: number;
  threshold_pct: number;
  w9_required: boolean;
  hold_payout: boolean;
  pii_redacted: true;
}

export interface AttestationReport {
  window_start: string;
  window_end: string;
  window_days: number;
  weekly_sht_cap: number;
  window_sht_cap: number;
  annual_1099_threshold_usd: number;
  w9_warning_threshold_usd: number;
  contributors: ContributorAttestationRow[];
  flagged_w9_count: number;
  hold_payout_count: number;
  markdown: string;
}

export interface ParsedCliArgs {
  mock: boolean;
  json: boolean;
  windowDays: number;
  asOf: Date;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WALLET_RE = /\b0x[a-fA-F0-9]{20,}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;

/**
 * Redact PII from contributor handles / display identifiers.
 */
export function redactPiiIdentifier(value: string, fallbackId: string): string {
  const cleaned = String(value || '')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(WALLET_RE, '[REDACTED_WALLET]')
    .replace(SSN_RE, '[REDACTED_TIN]')
    .trim();

  if (!cleaned || cleaned.includes('[REDACTED_')) {
    const suffix = String(fallbackId).replace(/[^A-Za-z0-9]/g, '').slice(-6) || 'anon';
    return `contributor-${suffix}`;
  }
  return cleaned;
}

/**
 * Return ISO UTC week bucket key (`YYYY-Www`, Monday-Sunday).
 */
export function getIsoWeekKey(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Strict CLI argument parser: defaults apply ONLY when a flag is absent.
 * Missing or invalid values for `--days` or `--as-of` throw a descriptive error.
 */
export function parseAttestationArgs(argv: string[]): ParsedCliArgs {
  const mock = argv.includes('--mock');
  const json = argv.includes('--json');

  let windowDays = 14;
  let asOf = mock ? new Date('2026-12-31T23:59:59.000Z') : new Date();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--days') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --days. Expected a positive integer.');
      }
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid value "${next}" for --days. Expected a positive integer.`);
      }
      windowDays = parsed;
      i++;
    } else if (arg === '--as-of') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --as-of. Expected an ISO-8601 date or timestamp.');
      }
      const parsedMs = Date.parse(next);
      if (!Number.isFinite(parsedMs)) {
        throw new Error(`Invalid value "${next}" for --as-of. Expected an ISO-8601 date or timestamp.`);
      }
      asOf = new Date(parsedMs);
      i++;
    }
  }

  return { mock, json, windowDays, asOf };
}

export const MOCK_COMPLETIONS: BountyCompletionRecord[] = [
  {
    task_ref_id: 'TASK-OPS-CANOPY-NAMESPACE-AUDIT',
    contributor_id: 'usr_alpha_001',
    contributor_handle: 'alpha-builder',
    email: 'alpha@example.com',
    wallet_address: '0x1234567890abcdef1234567890abcdef12345678',
    completed_at: '2026-12-26T12:00:00.000Z',
    sht_earned: 1_500_000,
  },
  {
    task_ref_id: 'TASK-DEMO-DOCS-01',
    contributor_id: 'usr_alpha_001',
    contributor_handle: 'alpha-builder',
    completed_at: '2026-12-29T12:00:00.000Z',
    sht_earned: 1_100_000,
  },
  {
    task_ref_id: 'TASK-DEMO-UI-02',
    contributor_id: 'usr_beta_002',
    contributor_handle: 'beta@example.com',
    completed_at: '2026-12-30T09:00:00.000Z',
    sht_earned: 400_000,
  },
];

export const MOCK_PAYOUTS: LedgerPayoutRecord[] = [
  {
    transaction_id: 'tx_1',
    contributor_id: 'usr_alpha_001',
    occurred_at: '2026-06-15T00:00:00.000Z',
    usd_cashout: 500,
  },
  {
    transaction_id: 'tx_2',
    contributor_id: 'usr_beta_002',
    occurred_at: '2026-11-10T00:00:00.000Z',
    usd_cashout: 220,
  },
];

/**
 * Pure aggregator generating the bi-weekly payout attestation and W-9/1099-NEC audit report.
 * Clamps each ISO UTC week independently to `WEEKLY_SHT_CAP` before summing the window payout.
 */
export function buildAttestationReport(
  completions: BountyCompletionRecord[],
  payouts: LedgerPayoutRecord[],
  options: {
    asOf?: Date;
    windowDays?: number;
  } = {}
): AttestationReport {
  const asOf = options.asOf || new Date();
  const windowDays = Math.max(1, options.windowDays ?? 14);
  const windowEndMs = asOf.getTime();
  const windowStartMs = windowEndMs - windowDays * 86_400_000;
  const targetYear = asOf.getUTCFullYear();
  const windowWeeks = windowDays / 7;
  const windowCapSht = Math.round(WEEKLY_SHT_CAP * windowWeeks);

  const byContributor = new Map<
    string,
    {
      handle: string;
      tasks: number;
      rawSht: number;
      weeklyRaw: Map<string, number>;
      ytdUsd: number;
    }
  >();

  const ensureContributor = (id: string, rawHandle?: string) => {
    let entry = byContributor.get(id);
    if (!entry) {
      entry = {
        handle: redactPiiIdentifier(rawHandle || '', id),
        tasks: 0,
        rawSht: 0,
        weeklyRaw: new Map(),
        ytdUsd: 0,
      };
      byContributor.set(id, entry);
    } else if (rawHandle && entry.handle.startsWith('contributor-')) {
      entry.handle = redactPiiIdentifier(rawHandle, id);
    }
    return entry;
  };

  for (const c of completions) {
    const completedMs = Date.parse(c.completed_at);
    if (!Number.isFinite(completedMs)) continue;
    if (completedMs < windowStartMs || completedMs > windowEndMs) continue;

    const entry = ensureContributor(c.contributor_id, c.contributor_handle);
    const amount = Math.max(0, Number(c.sht_earned) || 0);
    const weekKey = getIsoWeekKey(c.completed_at);
    entry.tasks += 1;
    entry.rawSht += amount;
    entry.weeklyRaw.set(weekKey, (entry.weeklyRaw.get(weekKey) || 0) + amount);
  }

  for (const p of payouts) {
    const occurredMs = Date.parse(p.occurred_at);
    if (!Number.isFinite(occurredMs)) continue;
    const payoutYear = new Date(occurredMs).getUTCFullYear();
    if (payoutYear !== targetYear || occurredMs > windowEndMs) continue;

    const entry = ensureContributor(p.contributor_id);
    entry.ytdUsd += Math.max(0, Number(p.usd_cashout) || 0);
  }

  const contributors: ContributorAttestationRow[] = [...byContributor.entries()]
    .map(([contributor_id, data]) => {
      const weeklyBreakdown: ContributorWeeklyBucket[] = [...data.weeklyRaw.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([week_key, raw_sht]) => ({
          week_key,
          raw_sht,
          clamped_sht: Math.min(raw_sht, WEEKLY_SHT_CAP),
          exceeded: raw_sht > WEEKLY_SHT_CAP,
        }));

      const clampedSht = weeklyBreakdown.reduce((sum, w) => sum + w.clamped_sht, 0);
      const capExceeded = weeklyBreakdown.some((w) => w.exceeded);
      const capUtilizationPct = windowCapSht > 0
        ? Math.round((data.rawSht / windowCapSht) * 1000) / 10
        : 0;
      const ytdUsd = Math.round(data.ytdUsd * 100) / 100;
      const thresholdPct = Math.round((ytdUsd / ANNUAL_1099_THRESHOLD_USD) * 1000) / 10;
      const w9Required = ytdUsd >= W9_WARNING_THRESHOLD_USD;
      const holdPayout = ytdUsd >= ANNUAL_1099_THRESHOLD_USD;

      return {
        contributor_id,
        display_handle: data.handle,
        completed_tasks: data.tasks,
        raw_sht_earned: data.rawSht,
        clamped_sht_payout: clampedSht,
        window_cap_sht: windowCapSht,
        cap_utilization_pct: capUtilizationPct,
        cap_exceeded: capExceeded,
        weekly_breakdown: weeklyBreakdown,
        ytd_usd_cashout: ytdUsd,
        threshold_pct: thresholdPct,
        w9_required: w9Required,
        hold_payout: holdPayout,
        pii_redacted: true as const,
      };
    })
    .sort((a, b) => a.contributor_id.localeCompare(b.contributor_id));

  const flaggedW9Count = contributors.filter((c) => c.w9_required).length;
  const holdPayoutCount = contributors.filter((c) => c.hold_payout).length;

  const windowStartIso = new Date(windowStartMs).toISOString();
  const windowEndIso = new Date(windowEndMs).toISOString();

  const mdLines = [
    '# Bi-Weekly $SHT Payout Attestation & 1099-NEC Threshold Report',
    '',
    `- **Window:** ${windowStartIso.slice(0, 10)} to ${windowEndIso.slice(0, 10)} (${windowDays} days)`,
    `- **Weekly Governor Cap:** ${WEEKLY_SHT_CAP.toLocaleString('en-US')} $SHT/week (Window reference: ${windowCapSht.toLocaleString('en-US')} $SHT)`,
    `- **W-9 Warning Threshold (80% of $${ANNUAL_1099_THRESHOLD_USD}):** $${W9_WARNING_THRESHOLD_USD.toFixed(2)}`,
    `- **Flagged W-9 Required:** ${flaggedW9Count} | **Hold Payout (>= $${ANNUAL_1099_THRESHOLD_USD}):** ${holdPayoutCount}`,
    '',
    '| Contributor | Tasks | Raw $SHT | Clamped $SHT | Cap Breach | YTD USD | 1099 % | W-9 Required | Hold |',
    '| --- | ---: | ---: | ---: | :---: | ---: | ---: | :---: | :---: |',
    ...contributors.map(
      (c) =>
        `| ${c.display_handle} (\`${c.contributor_id}\`) | ${c.completed_tasks} | ${c.raw_sht_earned.toLocaleString('en-US')} | ${c.clamped_sht_payout.toLocaleString('en-US')} | ${c.cap_exceeded ? 'YES' : 'NO'} | $${c.ytd_usd_cashout.toFixed(2)} | ${c.threshold_pct}% | ${c.w9_required ? 'YES' : 'NO'} | ${c.hold_payout ? 'HOLD' : 'OK'} |`
    ),
  ];

  return {
    window_start: windowStartIso,
    window_end: windowEndIso,
    window_days: windowDays,
    weekly_sht_cap: WEEKLY_SHT_CAP,
    window_sht_cap: windowCapSht,
    annual_1099_threshold_usd: ANNUAL_1099_THRESHOLD_USD,
    w9_warning_threshold_usd: W9_WARNING_THRESHOLD_USD,
    contributors,
    flagged_w9_count: flaggedW9Count,
    hold_payout_count: holdPayoutCount,
    markdown: mdLines.join('\n'),
  };
}

/**
 * Fetch real completed bounty records and settled payouts via Supabase REST (read-only).
 * Always checks HTTP responses and returns errors explicitly.
 */
export async function fetchLiveAttestationData(
  windowStartIso: string,
  windowEndIso: string,
  yearStartIso: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<{ completions: BountyCompletionRecord[]; payouts: LedgerPayoutRecord[] }> {
  const supabaseUrl = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !serviceKey) {
    throw new Error(
      'Missing SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and/or SUPABASE_SERVICE_ROLE_KEY for live report mode. Pass --mock for offline dry-run.'
    );
  }

  const headers: Record<string, string> = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json',
  };

  const completionsUrl =
    `${supabaseUrl}/rest/v1/hub_tokens_ledger` +
    `?select=id,user_id,amount,reason,created_at` +
    `&created_at=gte.${encodeURIComponent(windowStartIso)}` +
    `&created_at=lte.${encodeURIComponent(windowEndIso)}` +
    `&amount=gt.0`;
  const payoutsUrl =
    `${supabaseUrl}/rest/v1/hub_bounty_payouts` +
    `?select=id,contributor_id,usd_amount,settled_at` +
    `&settled_at=gte.${encodeURIComponent(yearStartIso)}` +
    `&settled_at=lte.${encodeURIComponent(windowEndIso)}`;

  const [compRes, payRes] = await Promise.all([
    fetchImpl(completionsUrl, { headers }),
    fetchImpl(payoutsUrl, { headers }),
  ]);

  if (!compRes.ok) {
    throw new Error(`Failed querying hub_tokens_ledger: HTTP ${compRes.status}`);
  }
  if (!payRes.ok) {
    throw new Error(`Failed querying hub_bounty_payouts: HTTP ${payRes.status}`);
  }

  const rawCompletions = (await compRes.json()) as Array<{
    id: string;
    user_id: string;
    amount: number;
    reason?: string;
    created_at: string;
  }>;
  const rawPayouts = (await payRes.json()) as Array<{
    id: string;
    contributor_id: string;
    usd_amount: number;
    settled_at: string;
  }>;

  const completions: BountyCompletionRecord[] = (Array.isArray(rawCompletions) ? rawCompletions : []).map((r) => ({
    task_ref_id: r.reason || r.id,
    contributor_id: r.user_id,
    completed_at: r.created_at,
    sht_earned: Number(r.amount) || 0,
  }));
  const payouts: LedgerPayoutRecord[] = (Array.isArray(rawPayouts) ? rawPayouts : []).map((r) => ({
    transaction_id: r.id,
    contributor_id: r.contributor_id,
    occurred_at: r.settled_at,
    usd_cashout: Number(r.usd_amount) || 0,
  }));

  return { completions, payouts };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseAttestationArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  const { mock, json, windowDays, asOf } = parsed;
  let completions: BountyCompletionRecord[];
  let payouts: LedgerPayoutRecord[];

  if (mock) {
    completions = MOCK_COMPLETIONS;
    payouts = MOCK_PAYOUTS;
  } else {
    const windowEndIso = asOf.toISOString();
    const windowStartIso = new Date(asOf.getTime() - windowDays * 86_400_000).toISOString();
    const yearStartIso = new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1)).toISOString();
    try {
      const live = await fetchLiveAttestationData(windowStartIso, windowEndIso, yearStartIso);
      completions = live.completions;
      payouts = live.payouts;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  const report = buildAttestationReport(completions, payouts, { asOf, windowDays });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(report.markdown);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => {
    process.exitCode = code;
  });
}

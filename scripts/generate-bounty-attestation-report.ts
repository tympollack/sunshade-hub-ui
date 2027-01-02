#!/usr/bin/env node
/**
 * Bi-Weekly $SHT Payout Attestation & $599 1099-NEC Threshold Report
 * Task: TASK-OPS-SHT-PAYOUT-ATTESTATION-LEDGER
 *
 * Read-only finance ops audit summarizing completed bounty items, $SHT ledger
 * transactions against the 1.2M/week (20h) governor cap, and cumulative YTD
 * USD cash-out proximity to the $599 annual W-9 / 1099-NEC reporting gate.
 *
 * Flags:
 *   --mock          Run against deterministic mock fixtures (zero DB calls)
 *   --days <n>      Window length in days (default: 14)
 *   --as-of <iso>   End of reporting window (default: current time)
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

export interface ContributorAttestationRow {
  contributor_id: string;
  display_handle: string;
  completed_tasks: number;
  raw_sht_earned: number;
  clamped_sht_payout: number;
  window_cap_sht: number;
  cap_utilization_pct: number;
  cap_exceeded: boolean;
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
    entry.tasks += 1;
    entry.rawSht += Math.max(0, Number(c.sht_earned) || 0);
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
      const clampedSht = Math.min(data.rawSht, windowCapSht);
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
        cap_exceeded: data.rawSht > windowCapSht,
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
    `- **Window Governor Cap:** ${windowCapSht.toLocaleString('en-US')} $SHT (${WEEKLY_SHT_CAP.toLocaleString('en-US')}/week)`,
    `- **W-9 Warning Threshold (80% of $${ANNUAL_1099_THRESHOLD_USD}):** $${W9_WARNING_THRESHOLD_USD.toFixed(2)}`,
    `- **Flagged W-9 Required:** ${flaggedW9Count} | **Hold Payout (>= $${ANNUAL_1099_THRESHOLD_USD}):** ${holdPayoutCount}`,
    '',
    '| Contributor | Tasks | Raw $SHT | Clamped $SHT | Cap % | YTD USD | 1099 % | W-9 Required | Hold |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |',
    ...contributors.map(
      (c) =>
        `| ${c.display_handle} (\`${c.contributor_id}\`) | ${c.completed_tasks} | ${c.raw_sht_earned.toLocaleString('en-US')} | ${c.clamped_sht_payout.toLocaleString('en-US')} | ${c.cap_utilization_pct}% | $${c.ytd_usd_cashout.toFixed(2)} | ${c.threshold_pct}% | ${c.w9_required ? 'YES' : 'NO'} | ${c.hold_payout ? 'HOLD' : 'OK'} |`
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

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const isMock = argv.includes('--mock');
  const isJson = argv.includes('--json');

  const daysIdx = argv.indexOf('--days');
  const windowDays = daysIdx >= 0 && argv[daysIdx + 1] ? Number(argv[daysIdx + 1]) : 14;
  const asOfIdx = argv.indexOf('--as-of');
  const asOf =
    asOfIdx >= 0 && argv[asOfIdx + 1]
      ? new Date(argv[asOfIdx + 1])
      : isMock
        ? new Date('2026-12-31T23:59:59.000Z')
        : new Date();

  if (!isMock) {
    console.error(
      'Live Supabase query mode requires configured SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY and human review. Use --mock for offline dry-run verification.'
    );
    return 1;
  }

  const report = buildAttestationReport(MOCK_COMPLETIONS, MOCK_PAYOUTS, {
    asOf,
    windowDays,
  });

  if (isJson) {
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

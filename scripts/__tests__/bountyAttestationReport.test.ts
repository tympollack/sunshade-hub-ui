import { describe, expect, it, vi } from 'vitest';
import {
  buildAttestationReport,
  fetchLiveAttestationData,
  getIsoWeekKey,
  MOCK_COMPLETIONS,
  MOCK_PAYOUTS,
  parseAttestationArgs,
  redactPiiIdentifier,
  W9_WARNING_THRESHOLD_USD,
} from '../generate-bounty-attestation-report';

describe('bountyAttestationReport', () => {
  it('clamps $SHT payouts per ISO week independently so unused weeks cannot mask an overrun', () => {
    const singleWeekOverrun = buildAttestationReport(
      [
        {
          task_ref_id: 'T-CONCENTRATED',
          contributor_id: 'usr_alpha_001',
          contributor_handle: 'alpha-builder',
          completed_at: '2026-12-26T12:00:00.000Z',
          sht_earned: 1_500_000,
        },
      ],
      [],
      { asOf: new Date('2026-12-26T12:00:00.000Z'), windowDays: 14 }
    );

    const alphaOverrun = singleWeekOverrun.contributors[0];
    expect(alphaOverrun.raw_sht_earned).toBe(1_500_000);
    expect(alphaOverrun.clamped_sht_payout).toBe(1_200_000);
    expect(alphaOverrun.cap_exceeded).toBe(true);
    expect(alphaOverrun.weekly_breakdown).toEqual([
      {
        week_key: getIsoWeekKey('2026-12-26T12:00:00.000Z'),
        raw_sht: 1_500_000,
        clamped_sht: 1_200_000,
        exceeded: true,
      },
    ]);
  });

  it('aggregates mock window totals and flags >=80% of $599', () => {
    const report = buildAttestationReport(MOCK_COMPLETIONS, MOCK_PAYOUTS, {
      asOf: new Date('2026-12-31T23:59:59.000Z'),
      windowDays: 14,
    });

    expect(report.window_sht_cap).toBe(2_400_000);
    expect(report.w9_warning_threshold_usd).toBe(W9_WARNING_THRESHOLD_USD);
    expect(report.flagged_w9_count).toBe(1);
    expect(report.hold_payout_count).toBe(0);

    const alpha = report.contributors.find((c) => c.contributor_id === 'usr_alpha_001')!;
    expect(alpha.completed_tasks).toBe(2);
    expect(alpha.raw_sht_earned).toBe(2_600_000);
    // Week 52 clamped to 1.2M + Week 53 = 1.1M -> 2.3M clamped total
    expect(alpha.clamped_sht_payout).toBe(2_300_000);
    expect(alpha.cap_exceeded).toBe(true);
    expect(alpha.ytd_usd_cashout).toBe(500);
    expect(alpha.w9_required).toBe(true);
    expect(alpha.hold_payout).toBe(false);

    const beta = report.contributors.find((c) => c.contributor_id === 'usr_beta_002')!;
    expect(beta.raw_sht_earned).toBe(400_000);
    expect(beta.clamped_sht_payout).toBe(400_000);
    expect(beta.cap_exceeded).toBe(false);
    expect(beta.w9_required).toBe(false);
    expect(beta.display_handle).toBe('contributor-eta002');
  });

  it('rejects missing or invalid --days / --as-of flags instead of silently defaulting', () => {
    expect(() => parseAttestationArgs(['--mock', '--days'])).toThrow(/--days/);
    expect(() => parseAttestationArgs(['--mock', '--days', '--json'])).toThrow(/--days/);
    expect(() => parseAttestationArgs(['--mock', '--days', '0'])).toThrow(/--days/);
    expect(() => parseAttestationArgs(['--mock', '--as-of'])).toThrow(/--as-of/);
    expect(() => parseAttestationArgs(['--mock', '--as-of', '--json'])).toThrow(/--as-of/);
    expect(() => parseAttestationArgs(['--mock', '--as-of', 'not-a-date'])).toThrow(/--as-of/);

    const ok = parseAttestationArgs(['--mock', '--days', '7', '--as-of', '2026-12-31T00:00:00.000Z']);
    expect(ok.windowDays).toBe(7);
    expect(ok.asOf.toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });

  it('queries Supabase REST in live mode and reports missing env or HTTP errors', async () => {
    await expect(
      fetchLiveAttestationData('2026-12-01T00:00:00Z', '2026-12-15T00:00:00Z', '2026-01-01T00:00:00Z', {})
    ).rejects.toThrow(/SUPABASE_URL/);

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('hub_tokens_ledger')) {
        return new Response(
          JSON.stringify([{ id: 'l1', user_id: 'usr_live', amount: 50000, reason: 'T-LIVE', created_at: '2026-12-10T00:00:00Z' }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify([{ id: 'p1', contributor_id: 'usr_live', usd_amount: 120, settled_at: '2026-09-01T00:00:00Z' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const live = await fetchLiveAttestationData(
      '2026-12-01T00:00:00Z',
      '2026-12-15T00:00:00Z',
      '2026-01-01T00:00:00Z',
      { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' },
      fetchMock as unknown as typeof fetch
    );
    expect(live.completions).toHaveLength(1);
    expect(live.payouts).toHaveLength(1);
  });

  it('sets hold_payout when YTD cash-out reaches or exceeds $599 and redacts all PII', () => {
    const report = buildAttestationReport(
      [
        {
          task_ref_id: 'T1',
          contributor_id: 'usr_gamma_003',
          contributor_handle: 'gamma@secret.org',
          email: 'gamma@secret.org',
          wallet_address: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
          legal_name: 'Private Person',
          tin: '123-45-6789',
          completed_at: '2026-12-30T10:00:00.000Z',
          sht_earned: 100_000,
        },
      ],
      [
        {
          transaction_id: 'p1',
          contributor_id: 'usr_gamma_003',
          occurred_at: '2026-08-01T00:00:00.000Z',
          usd_cashout: 599,
        },
      ],
      { asOf: new Date('2026-12-31T00:00:00.000Z'), windowDays: 14 }
    );

    expect(report.hold_payout_count).toBe(1);
    expect(report.contributors[0].hold_payout).toBe(true);
    expect(report.markdown).not.toContain('gamma@secret.org');
    expect(report.markdown).not.toContain('0xabcdef');
    expect(report.markdown).not.toContain('Private Person');
    expect(report.markdown).not.toContain('123-45-6789');
    expect(redactPiiIdentifier('user@example.com', 'usr_999')).toBe('contributor-usr999');
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildAttestationReport,
  MOCK_COMPLETIONS,
  MOCK_PAYOUTS,
  redactPiiIdentifier,
  W9_WARNING_THRESHOLD_USD,
} from '../generate-bounty-attestation-report';

describe('bountyAttestationReport', () => {
  it('clamps $SHT payouts to the 1.2M/week (2.4M per 14d) governor cap and flags >=80% of $599', () => {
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
    expect(alpha.clamped_sht_payout).toBe(2_400_000);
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

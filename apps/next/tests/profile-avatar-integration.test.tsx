import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { invalidateUserAvatarCache, primeUserAvatarCache } from '@digitalcanopy/ui';
import { ProfileView } from '../app/dashboard/views/ProfileView';
import { HeaderAvatarButton } from '../app/dashboard/components/UniversalProfileCard';
import { getAvatarStudioUrl } from '../lib/env';
import type { DashboardProfile } from '../app/dashboard/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
  }),
}));

vi.mock('../app/dashboard/actions/profile-actions', () => ({
  updateCitizenProfile: vi.fn(async () => ({ success: true })),
}));

const sampleProfile: DashboardProfile = {
  id: 'citizen-uuid-001',
  email: 'citizen@sunshade.icu',
  display_name: 'Tymz',
  avatar_url: 'https://cdn.sunshade.icu/legacy-avatar.png',
  citizen_tier: 'Founding Citizen',
  reputation_score: 98,
  global_hub_tokens: 2500,
  critterverse_elo: 1200,
  status: 'active',
  created_at: '2026-07-01T00:00:00Z',
};

describe('SunShade Hub ProfileView Avatar Integration (TASK-AVATAR-COZY-HUB-WIRED)', () => {
  beforeEach(() => {
    invalidateUserAvatarCache();
  });

  it('renders AvatarLandscape backdrop, 512px AvatarChip, zero canvas nodes, and Edit Avatar CTA', () => {
    primeUserAvatarCache('citizen-uuid-001', {
      chip: 'https://assets.sunshade.icu/renders/citizen-uuid-001/7/chip.webp',
      profile: 'https://assets.sunshade.icu/renders/citizen-uuid-001/7/profile.webp',
      landscape: 'https://assets.sunshade.icu/renders/citizen-uuid-001/7/landscape.webp',
    });

    const { container } = render(
      <ProfileView
        profile={sampleProfile}
        session={{ user: { id: 'citizen-uuid-001', email: 'citizen@sunshade.icu' } }}
        hubTokens={2500}
      />
    );

    expect(container.querySelectorAll('canvas').length).toBe(0);

    const landscapeImg = screen.getByTestId('hub-profile-landscape-img') as HTMLImageElement;
    expect(landscapeImg.src).toBe(
      'https://assets.sunshade.icu/renders/citizen-uuid-001/7/landscape.webp'
    );
    fireEvent.load(landscapeImg);
    expect(screen.getByTestId('hub-profile-landscape-scrim')).toBeDefined();

    const avatarImg = screen.getByTestId('hub-profile-avatar-img') as HTMLImageElement;
    expect(avatarImg.src).toBe(
      'https://assets.sunshade.icu/renders/citizen-uuid-001/7/profile.webp'
    );

    const editLink = screen.getByRole('link', { name: /Edit Avatar/i });
    expect(editLink.getAttribute('href')).toBe(getAvatarStudioUrl());
    expect(getAvatarStudioUrl('hub-stag.sunshade.icu')).toBe('https://avatar-stag.sunshade.icu');
    expect(getAvatarStudioUrl('hub.sunshade.icu')).toBe('https://avatar.sunshade.icu');
  });

  for (const format of ['jpeg', 'gif', 'avif'] as const) {
    it(`renders inline ${format} legacy fallback in the profile when no Studio render exists`, () => {
      const dataUrl = `data:image/${format};base64,AAAA`;
      primeUserAvatarCache('citizen-uuid-001', {
        chip: null,
        profile: null,
        landscape: null,
      });

      render(
        <ProfileView
          profile={{ ...sampleProfile, avatar_url: dataUrl }}
          session={{ user: { id: 'citizen-uuid-001', email: 'citizen@sunshade.icu' } }}
          hubTokens={2500}
        />
      );

      const legacyImg = screen.getByTestId('hub-profile-avatar-legacy-img') as HTMLImageElement;
      expect(legacyImg.src).toBe(dataUrl);
    });

    it(`renders inline ${format} legacy fallback in the dashboard header when no Studio render exists`, () => {
      const dataUrl = `data:image/${format};base64,AAAA`;
      primeUserAvatarCache('citizen-uuid-001', {
        chip: null,
        profile: null,
        landscape: null,
      });

      render(
        <HeaderAvatarButton
          userId="citizen-uuid-001"
          fallbackUrl={dataUrl}
          displayName="Tymz"
          onClick={() => {}}
        />
      );

      const legacyImg = screen.getByTestId('hub-header-avatar-legacy-img') as HTMLImageElement;
      expect(legacyImg.src).toBe(dataUrl);
    });
  }

  it('uses the inline legacy fallback when a Studio render fails to load', () => {
    const dataUrl = 'data:image/jpeg;base64,AAAA';
    primeUserAvatarCache('citizen-uuid-001', {
      chip: 'https://assets.sunshade.icu/renders/citizen-uuid-001/broken/chip.webp',
      profile: null,
      landscape: null,
    });

    render(
      <HeaderAvatarButton
        userId="citizen-uuid-001"
        fallbackUrl={dataUrl}
        displayName="Tymz"
        onClick={() => {}}
      />
    );

    fireEvent.error(screen.getByTestId('hub-header-avatar-img'));

    const legacyImg = screen.getByTestId('hub-header-avatar-legacy-img') as HTMLImageElement;
    expect(legacyImg.src).toBe(dataUrl);
  });
});

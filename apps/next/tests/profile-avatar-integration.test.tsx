import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { invalidateUserAvatarCache, primeUserAvatarCache } from '@digitalcanopy/ui';
import { ProfileView } from '../app/dashboard/views/ProfileView';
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
});

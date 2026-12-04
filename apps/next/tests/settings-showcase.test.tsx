import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsView } from '../app/dashboard/views/SettingsView';
import type { DashboardProfile } from '../app/dashboard/types';

const mockUpdateCitizenProfile = vi.fn();

vi.mock('../app/dashboard/actions/profile-actions', () => ({
  updateCitizenProfile: (...args: any[]) => mockUpdateCitizenProfile(...args),
}));

vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'dark', setTheme: vi.fn() }),
}));

vi.mock('@digitalcanopy/supabase', () => ({
  supabase: {
    auth: {
      updateUser: vi.fn().mockResolvedValue({ error: null }),
    },
  },
}));

describe('SettingsView Public Showcase username handling', () => {
  const legacyProfileWithoutUsername: DashboardProfile = {
    id: 'user-legacy-1',
    display_name: 'NeoCow',
    email: 'neocow@gmail.com',
    global_hub_tokens: 1000,
    critterverse_elo: 1200,
    status: 'active',
    username: null,
    public_profile_enabled: false,
    public_bio: null,
    public_links: {},
    featured_achievement_ids: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prevents enabling public profile without a username and keeps toggle off', async () => {
    render(
      <SettingsView
        session={{ user: { email: 'neocow@gmail.com' } }}
        profile={legacyProfileWithoutUsername}
        onOpenSecurityDrawer={vi.fn()}
        onOpenBroadcastDrawer={vi.fn()}
      />
    );

    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);

    expect(mockUpdateCitizenProfile).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(
      screen.getByText(/Choose a public username below/i)
    ).toBeInTheDocument();
  });

  it('saves a newly entered username and enables public showcase in one click', async () => {
    mockUpdateCitizenProfile.mockResolvedValueOnce({
      success: true,
      data: {
        username: 'neocow',
        public_profile_enabled: true,
      },
    });
    const onProfileUpdate = vi.fn();

    render(
      <SettingsView
        session={{ user: { email: 'neocow@gmail.com' } }}
        profile={legacyProfileWithoutUsername}
        onProfileUpdate={onProfileUpdate}
        onOpenSecurityDrawer={vi.fn()}
        onOpenBroadcastDrawer={vi.fn()}
      />
    );

    const usernameInput = screen.getByLabelText(/Public username/i);
    fireEvent.change(usernameInput, { target: { value: 'NeoCow' } });
    expect(usernameInput).toHaveValue('neocow');

    const toggle = screen.getByRole('switch');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockUpdateCitizenProfile).toHaveBeenCalledWith({
        publicProfileEnabled: true,
        username: 'neocow',
        publicBio: '',
        publicLinks: {},
        featuredAchievementIds: [],
      });
    });

    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-checked', 'true');
    });
    expect(onProfileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        username: 'neocow',
        public_profile_enabled: true,
      })
    );
    expect(screen.getByText('https://www.sunshade.icu/u/neocow')).toBeInTheDocument();
  });

  it('reverts toggle to false when server rejects enabling showcase', async () => {
    mockUpdateCitizenProfile.mockResolvedValueOnce({
      success: false,
      error: 'That username is already taken. Please choose another one.',
    });

    render(
      <SettingsView
        session={{ user: { email: 'neocow@gmail.com' } }}
        profile={legacyProfileWithoutUsername}
        onOpenSecurityDrawer={vi.fn()}
        onOpenBroadcastDrawer={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText(/Public username/i), {
      target: { value: 'taken_name' },
    });

    const toggle = screen.getByRole('switch');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(
        screen.getByText('That username is already taken. Please choose another one.')
      ).toBeInTheDocument();
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('clears a saved username when showcase is off by sending username: null', async () => {
    mockUpdateCitizenProfile.mockResolvedValueOnce({
      success: true,
      data: {
        username: null,
        public_profile_enabled: false,
      },
    });
    const onProfileUpdate = vi.fn();

    render(
      <SettingsView
        session={{ user: { email: 'neocow@gmail.com' } }}
        profile={{
          ...legacyProfileWithoutUsername,
          username: 'alex_m',
          public_profile_enabled: false,
        }}
        onProfileUpdate={onProfileUpdate}
        onOpenSecurityDrawer={vi.fn()}
        onOpenBroadcastDrawer={vi.fn()}
      />
    );

    const usernameInput = screen.getByLabelText(/Public username/i);
    expect(usernameInput).toHaveValue('alex_m');
    fireEvent.change(usernameInput, { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Public Showcase/i }));

    await waitFor(() => {
      expect(mockUpdateCitizenProfile).toHaveBeenCalledWith({
        publicProfileEnabled: false,
        username: null,
        publicBio: '',
        publicLinks: {},
        featuredAchievementIds: [],
      });
    });

    await waitFor(() => {
      expect(usernameInput).toHaveValue('');
    });
    expect(onProfileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        username: null,
        public_profile_enabled: false,
      })
    );
  });
});

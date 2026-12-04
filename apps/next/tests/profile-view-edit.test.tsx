import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProfileView } from '../app/dashboard/views/ProfileView';
import type { DashboardProfile } from '../app/dashboard/types';

const mockUpdateCitizenProfile = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../app/dashboard/actions/profile-actions', () => ({
  updateCitizenProfile: (...args: any[]) => mockUpdateCitizenProfile(...args),
}));

describe('ProfileView edit form draft preservation and username clearing', () => {
  const baseProfile: DashboardProfile = {
    id: 'user-123',
    display_name: 'Alex',
    username: 'alex_m',
    email: 'alex@sunshade.icu',
    global_hub_tokens: 100,
    critterverse_elo: 1200,
    status: 'active',
    wallet_address: '',
    avatar_url: 'https://assets.sunshade.icu/avatars/old.png',
    public_profile_enabled: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves unsaved username and displayName drafts when avatar_url updates', async () => {
    mockUpdateCitizenProfile.mockResolvedValueOnce({
      success: true,
      data: { avatar_url: null },
    });
    const onProfileUpdate = vi.fn();

    const { rerender } = render(
      <ProfileView
        profile={baseProfile}
        session={{ user: { id: baseProfile.id, email: baseProfile.email } }}
        hubTokens={100}
        onProfileUpdate={onProfileUpdate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Edit Profile/i }));

    const usernameInput = screen.getByLabelText(/Public Username/i);
    const displayNameInput = screen.getByLabelText(/Citizen Display Alias/i);
    fireEvent.change(usernameInput, { target: { value: 'alex_mercer' } });
    fireEvent.change(displayNameInput, { target: { value: 'Alex Mercer' } });

    fireEvent.click(screen.getByRole('button', { name: /Remove/i }));

    await waitFor(() => {
      expect(mockUpdateCitizenProfile).toHaveBeenCalledWith({ avatarUrl: null });
    });

    rerender(
      <ProfileView
        profile={{ ...baseProfile, avatar_url: null }}
        session={{ user: { id: baseProfile.id, email: baseProfile.email } }}
        hubTokens={100}
        onProfileUpdate={onProfileUpdate}
      />
    );

    expect(screen.getByLabelText(/Public Username/i)).toHaveValue('alex_mercer');
    expect(screen.getByLabelText(/Citizen Display Alias/i)).toHaveValue('Alex Mercer');
  });

  it('sends username: null when clearing saved handle with showcase off', async () => {
    mockUpdateCitizenProfile.mockResolvedValueOnce({
      success: true,
      data: {
        display_name: 'Alex',
        username: null,
        wallet_address: null,
        avatar_url: baseProfile.avatar_url,
      },
    });
    const onProfileUpdate = vi.fn();

    render(
      <ProfileView
        profile={baseProfile}
        session={{ user: { id: baseProfile.id, email: baseProfile.email } }}
        hubTokens={100}
        onProfileUpdate={onProfileUpdate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Edit Profile/i }));
    fireEvent.change(screen.getByLabelText(/Public Username/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Profile/i }));

    await waitFor(() => {
      expect(mockUpdateCitizenProfile).toHaveBeenCalledWith({
        displayName: 'Alex',
        username: null,
        walletAddress: '',
        avatarUrl: baseProfile.avatar_url,
      });
    });

    expect(onProfileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ username: null })
    );
  });
});

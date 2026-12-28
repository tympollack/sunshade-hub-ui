import { describe, it, expect, vi, beforeEach } from 'vitest';
import { updateCitizenProfile } from '../app/dashboard/actions/profile-actions';

// Mock Supabase server client
const mockGetUser = vi.fn();
const mockUpdateUser = vi.fn();
const mockProfilesUpdate = vi.fn();
const mockProfilesEq = vi.fn();

vi.mock('../utils/supabase/server', () => ({
  createSSRClient: vi.fn().mockImplementation(async () => ({
    auth: {
      getUser: mockGetUser,
      updateUser: mockUpdateUser,
    },
    from: vi.fn().mockImplementation((_table: string) => ({
      update: mockProfilesUpdate.mockReturnValue({
        eq: mockProfilesEq,
      }),
    })),
  })),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

describe('updateCitizenProfile Server Action', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: 'user-abc-123', email: 'citizen@sunshade.icu' } },
      error: null,
    });
    mockProfilesEq.mockResolvedValue({ error: null });
    mockUpdateUser.mockResolvedValue({ data: {}, error: null });
  });

  it('rejects display name shorter than 2 characters', async () => {
    const res = await updateCitizenProfile({ displayName: 'A' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/at least 2 characters/i);
  });

  it('rejects display name longer than 32 characters', async () => {
    const res = await updateCitizenProfile({ displayName: 'A'.repeat(33) });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/cannot exceed 32 characters/i);
  });

  it('rejects invalid wallet address format', async () => {
    const res = await updateCitizenProfile({ walletAddress: 'invalid-wallet-format' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Invalid wallet address format/i);
  });

  it('accepts valid Ethereum 0x wallet address', async () => {
    const validEth = '0x1234567890abcdef1234567890abcdef12345678';
    const res = await updateCitizenProfile({ walletAddress: validEth });
    expect(res.success).toBe(true);
    expect(res.data?.wallet_address).toBe(validEth);
  });

  it('rejects untrusted or malicious avatar URLs', async () => {
    const res = await updateCitizenProfile({
      avatarUrl: 'https://evil-site.com/avatar.png',
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Invalid avatar URL format or origin/i);
  });

  it('accepts trusted SunShade and Supabase avatar URLs', async () => {
    const res = await updateCitizenProfile({
      avatarUrl: 'https://assets.sunshade.icu/avatars/user-123.png',
    });
    expect(res.success).toBe(true);
    expect(res.data?.avatar_url).toBe('https://assets.sunshade.icu/avatars/user-123.png');
  });

  it('accepts valid base64 data URIs for avatar', async () => {
    const validDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const res = await updateCitizenProfile({
      avatarUrl: validDataUrl,
    });
    expect(res.success).toBe(true);
    expect(res.data?.avatar_url).toBe(validDataUrl);
  });

  it('handles avatar removal with null avatarUrl without requiring displayName', async () => {
    const res = await updateCitizenProfile({
      avatarUrl: null,
    });
    expect(res.success).toBe(true);
    expect(mockUpdateUser).toHaveBeenCalledWith({
      data: { avatar_url: null },
    });
  });

  it('normalizes and saves valid public username', async () => {
    const res = await updateCitizenProfile({
      username: ' Neo_Cow1 ',
      publicProfileEnabled: true,
    });
    expect(res.success).toBe(true);
    expect(mockProfilesUpdate).toHaveBeenCalledWith({
      username: 'neo_cow1',
      public_profile_enabled: true,
    });
    expect(res.data?.username).toBe('neo_cow1');
    expect(res.data?.public_profile_enabled).toBe(true);
  });

  it('rejects invalid username format before hitting database', async () => {
    const shortRes = await updateCitizenProfile({ username: 'ab' });
    expect(shortRes.success).toBe(false);
    expect(shortRes.error).toMatch(/between 3 and 32 characters/i);

    const charRes = await updateCitizenProfile({ username: 'bad-handle!' });
    expect(charRes.success).toBe(false);
    expect(charRes.error).toMatch(/lowercase letters, numbers, and underscores/i);
    expect(mockProfilesUpdate).not.toHaveBeenCalled();
  });

  it('rejects enabling public profile with empty username', async () => {
    const res = await updateCitizenProfile({
      username: '',
      publicProfileEnabled: true,
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/choose a username/i);
    expect(mockProfilesUpdate).not.toHaveBeenCalled();
  });

  it('maps username uniqueness violation (23505) to a username-specific message', async () => {
    mockProfilesEq.mockResolvedValueOnce({
      error: {
        code: '23505',
        message: 'duplicate key value violates unique constraint "idx_profiles_username_unique"',
      },
    });
    const res = await updateCitizenProfile({ username: 'taken_user' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/username is already taken/i);
  });

  it('maps chk_profiles_public_username_required (23514) to a clear message', async () => {
    mockProfilesEq.mockResolvedValueOnce({
      error: {
        code: '23514',
        message: 'new row for relation "profiles" violates check constraint "chk_profiles_public_username_required"',
      },
    });
    const res = await updateCitizenProfile({ publicProfileEnabled: true });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/username is required before enabling your public profile/i);
  });
});

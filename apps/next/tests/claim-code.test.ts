import { describe, it, expect, vi, beforeEach } from 'vitest';
import { POST } from '../app/api/auth/claim-code/route';

const mockRpc = vi.fn();
const mockGetUserById = vi.fn();
const mockUpdateUserById = vi.fn();
const mockCreateUser = vi.fn();
const mockDeleteUser = vi.fn();
const mockGenerateLink = vi.fn();

const mockConflictMaybeSingle = vi.fn();
const mockConflictIlike = vi.fn();
const mockExistingProfileMaybeSingle = vi.fn();
const mockUpsert = vi.fn();
const mockAuthCodeUpdateEq = vi.fn();

vi.mock('../lib/supabase-server', () => ({
  createServiceClient: () => ({
    rpc: mockRpc,
    auth: {
      admin: {
        getUserById: mockGetUserById,
        updateUserById: mockUpdateUserById,
        createUser: mockCreateUser,
        deleteUser: mockDeleteUser,
        generateLink: mockGenerateLink,
      },
    },
    from: vi.fn((table: string) => {
      if (table === 'profiles') {
        return {
          select: vi.fn((cols: string) => {
            if (cols === 'id') {
              return {
                ilike: vi.fn((column: string, pattern: string) => {
                  mockConflictIlike(column, pattern);
                  return {
                    neq: vi.fn(() => ({ maybeSingle: mockConflictMaybeSingle })),
                    maybeSingle: mockConflictMaybeSingle,
                  };
                }),
                eq: vi.fn(() => ({ maybeSingle: mockExistingProfileMaybeSingle })),
              };
            }
            return {
              eq: vi.fn(() => ({ maybeSingle: mockExistingProfileMaybeSingle })),
            };
          }),
          upsert: mockUpsert,
          update: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })),
        };
      }
      if (table === 'user_auth_codes') {
        return {
          update: vi.fn(() => ({ eq: mockAuthCodeUpdateEq })),
        };
      }
      return {};
    }),
  }),
}));

describe('POST /api/auth/claim-code username safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockResolvedValue({
      data: { success: true, user_id: 'user-1', email: 'citizen@sunshade.icu' },
      error: null,
    });
    mockConflictMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockExistingProfileMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockGetUserById.mockResolvedValue({ data: { user: null }, error: null });
    mockUpsert.mockResolvedValue({ error: null });
    mockUpdateUserById.mockResolvedValue({ error: null });
    mockDeleteUser.mockResolvedValue({ error: null });
    mockGenerateLink.mockResolvedValue({
      data: { properties: { action_link: 'https://hub.sunshade.icu/auth/callback?token=abc' } },
      error: null,
    });
    mockAuthCodeUpdateEq.mockResolvedValue({ error: null });
  });

  it('returns 409 before mutating Auth credentials when username is already taken', async () => {
    mockConflictMaybeSingle.mockResolvedValueOnce({ data: { id: 'other-user' }, error: null });

    const req = new Request('http://localhost:3000/api/auth/claim-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'ABCD1234',
        email: 'citizen@sunshade.icu',
        username: 'taken_user',
        password: 'NewPassword123!',
      }),
    }) as any;
    req.nextUrl = new URL('http://localhost:3000/api/auth/claim-code');

    const res = await POST(req);
    expect(res.status).toBe(409);
    expect(mockUpdateUserById).not.toHaveBeenCalled();
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it('escapes underscores when checking username conflicts so they are not ILIKE wildcards', async () => {
    const req = new Request('http://localhost:3000/api/auth/claim-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'ABCD1234',
        email: 'citizen@sunshade.icu',
        username: 'alex_m',
        password: 'NewPassword123!',
      }),
    }) as any;
    req.nextUrl = new URL('http://localhost:3000/api/auth/claim-code');

    await POST(req);
    expect(mockConflictIlike).toHaveBeenCalledWith('username', 'alex\\_m');
  });

  it('rolls back newly created Auth user if a 23505 username race occurs during upsert', async () => {
    mockCreateUser.mockResolvedValueOnce({
      data: { user: { id: 'new-user-99' } },
      error: null,
    });
    mockUpsert.mockResolvedValueOnce({
      error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_profiles_username_unique"' },
    });

    const req = new Request('http://localhost:3000/api/auth/claim-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'ABCD1234',
        email: 'new@sunshade.icu',
        username: 'race_user',
        password: 'NewPassword123!',
      }),
    }) as any;
    req.nextUrl = new URL('http://localhost:3000/api/auth/claim-code');

    const res = await POST(req);
    expect(res.status).toBe(409);
    expect(mockDeleteUser).toHaveBeenCalledWith('new-user-99');
    expect(mockGenerateLink).not.toHaveBeenCalled();
  });
});

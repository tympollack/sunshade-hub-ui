import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  parseDashboardDestination,
  resolveBroadcastAction,
  resolveEnabledDashboardView,
  resolveNotificationAction,
} from '../app/dashboard/broadcastRouting';
import { NotificationsModal } from '../app/dashboard/components/NotificationsModal';
import type { HubNotification } from '../app/dashboard/types';

vi.mock('next/link', () => ({
  default: ({
    href,
    onClick,
    className,
    children,
  }: {
    href: string;
    onClick?: React.MouseEventHandler<HTMLAnchorElement>;
    className?: string;
    children?: React.ReactNode;
  }) => (
    <a href={href} onClick={onClick} className={className}>
      {children}
    </a>
  ),
}));

const mockCreateSSRClient = vi.fn();
vi.mock('../utils/supabase/server', () => ({
  createSSRClient: () => mockCreateSSRClient(),
}));

describe('resolveBroadcastAction', () => {
  it('resolves dashboard view deep-links for path and query-only formats', () => {
    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: '/dashboard?view=Edge%20Nodes',
        action_label: 'Inspect Cluster',
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?view=Edge%20Nodes',
      label: 'Inspect Cluster',
      view: 'Edge Nodes',
    });

    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: '?tab=profile',
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?tab=profile',
      label: 'Ecosystem Notice',
      view: 'Profile',
    });

    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: '/dashboard?view=arcade',
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?view=arcade',
      label: 'Ecosystem Notice',
      view: 'Arcade Deck',
    });
  });

  it('resolves relative ecosystem routes and trusted external HTTPS links', () => {
    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: '/games/chess',
        action_label: 'Play Chess',
      })
    ).toEqual({
      kind: 'relative',
      link: '/games/chess',
      label: 'Play Chess',
    });

    expect(
      resolveBroadcastAction({
        category: 'Maintenance',
        action_url: 'https://status.sunshade.icu/incidents/42',
        action_label: 'Incident Report',
      })
    ).toEqual({
      kind: 'external',
      link: 'https://status.sunshade.icu/incidents/42',
      label: 'Incident Report',
    });

    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: 'https://votary.app/polls',
      })
    ).toEqual({
      kind: 'external',
      link: 'https://votary.app/polls',
      label: 'Ecosystem Notice',
    });
  });

  it('resolves allowlisted ecosystem app deep-links', () => {
    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: 'cozy://events/spring',
        action_label: 'Open Cozy',
      })
    ).toEqual({
      kind: 'deep_link',
      link: 'cozy://events/spring',
      label: 'Open Cozy',
    });

    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: 'dartup://match/lobby',
      })
    ).toEqual({
      kind: 'deep_link',
      link: 'dartup://match/lobby',
      label: 'Ecosystem Notice',
    });
  });

  it('falls back safely when action_url is missing, untrusted, or malformed', () => {
    const unsafeInputs = [
      '',
      '#',
      '   ',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/path',
      '/\\evil.example',
      'https://evil.example/phish',
      'http://status.sunshade.icu/insecure',
      'unknownscheme://open/something',
      '/games/chess\nHeader: injected',
    ];

    for (const action_url of unsafeInputs) {
      expect(
        resolveBroadcastAction({
          category: 'Maintenance',
          action_url,
        })
      ).toEqual({
        kind: 'view',
        link: '/dashboard?view=Edge%20Nodes',
        label: 'System Status',
        view: 'Edge Nodes',
      });
    }

    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: null,
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?view=Game%20Library',
      label: 'Ecosystem Notice',
      view: 'Game Library',
    });
  });

  it('ignores inherited prototype keys and respects Arcade Deck feature flag', () => {
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const resolved = resolveBroadcastAction({
        category: 'General',
        action_url: `/dashboard?view=${key}`,
      });
      expect(typeof resolved.view).not.toBe('function');
      expect(resolved.view).toBeUndefined();
      expect(resolveEnabledDashboardView(key, true)).toBeNull();
    }

    const notifResolved = resolveNotificationAction({
      id: 'proto-1',
      category: 'announcement',
      title: 'Test',
      message: 'Body',
      created_at: '2026-12-28T00:00:00Z',
      action_kind: 'view',
      action_view: 'constructor',
      action_label: 'Open',
    });
    expect(notifResolved.view).toBe('Game Library');

    expect(parseDashboardDestination('?view=arcade', false)).toEqual({});
    expect(parseDashboardDestination('?view=arcade', true)).toEqual({ view: 'Arcade Deck' });
    expect(resolveEnabledDashboardView('Arcade Deck', false)).toBeNull();
    expect(resolveEnabledDashboardView('Arcade Deck', true)).toBe('Arcade Deck');
  });

  it('preserves supported drawer params on dashboard broadcast links', () => {
    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: '/dashboard?view=Settings&drawer=security',
        action_label: 'Open Security Settings',
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?view=Settings&drawer=security',
      label: 'Open Security Settings',
      view: 'Settings',
      drawer: 'security',
    });

    expect(
      resolveBroadcastAction({
        category: 'General',
        action_url: '?drawer=syndication',
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?drawer=syndication',
      label: 'Ecosystem Notice',
      drawer: 'broadcast',
    });

    expect(parseDashboardDestination('?view=Settings&drawer=security', false)).toEqual({
      view: 'Settings',
      drawer: 'security',
    });
  });
});

describe('resolveNotificationAction & NotificationsModal routing', () => {
  const notifications: HubNotification[] = [
    {
      id: 'broadcast-view',
      category: 'announcement',
      title: 'Update Your Security Keys',
      message: 'Review your account settings.',
      created_at: '2026-12-28T00:00:00Z',
      link: '/dashboard?view=Settings',
      action_label: 'Open Settings',
      action_kind: 'view',
      action_view: 'Settings',
    },
    {
      id: 'broadcast-relative',
      category: 'announcement',
      title: 'Live Broadcast Starting',
      message: 'Join the stream.',
      created_at: '2026-12-28T00:00:00Z',
      link: '/live',
      action_label: 'Watch Live',
      action_kind: 'relative',
    },
    {
      id: 'broadcast-external',
      category: 'node',
      title: 'Maintenance Window',
      message: 'See status page.',
      created_at: '2026-12-28T00:00:00Z',
      link: 'https://status.sunshade.icu',
      action_label: 'Status Page',
      action_kind: 'external',
    },
    {
      id: 'broadcast-deeplink',
      category: 'announcement',
      title: 'Cozy Festival',
      message: 'Launch Cozy app.',
      created_at: '2026-12-28T00:00:00Z',
      link: 'cozy://events/festival',
      action_label: 'Launch Cozy',
      action_kind: 'deep_link',
    },
  ];

  it('re-validates untrusted links on resolveNotificationAction', () => {
    expect(
      resolveNotificationAction({
        id: 'unsafe-1',
        category: 'announcement',
        title: 'Bad',
        message: 'Bad link',
        created_at: '2026-12-28T00:00:00Z',
        link: 'javascript:alert(1)',
        action_label: 'Click Me',
        action_kind: 'external',
      })
    ).toEqual({
      kind: 'view',
      link: '/dashboard?view=Game%20Library',
      label: 'Click Me',
      view: 'Game Library',
    });
  });

  it('routes view buttons, drawer destinations, relative links, external links, and deep-links properly', () => {
    const onClose = vi.fn();
    const onNavigateView = vi.fn();
    const onNavigateDestination = vi.fn();

    render(
      <NotificationsModal
        isOpen={true}
        onClose={onClose}
        notifications={[
          ...notifications,
          {
            id: 'broadcast-security-drawer',
            category: 'announcement',
            title: 'Review 2FA',
            message: 'Open security drawer.',
            created_at: '2026-12-28T00:00:00Z',
            link: '/dashboard?view=Settings&drawer=security',
            action_label: 'Open Security Settings',
            action_kind: 'view',
            action_view: 'Settings',
            action_drawer: 'security',
          },
        ]}
        readIds={new Set()}
        onMarkAllAsRead={vi.fn()}
        onDismissNotification={vi.fn()}
        onNavigateView={onNavigateView}
        onNavigateDestination={onNavigateDestination}
      />
    );

    // Custom view button overrides announcement default ("Game Library")
    fireEvent.click(screen.getByRole('button', { name: /Open Settings/i }));
    expect(onNavigateDestination).toHaveBeenCalledWith({ view: 'Settings', drawer: undefined });
    expect(onClose).toHaveBeenCalledTimes(1);

    // View + drawer destination preserves drawer param
    fireEvent.click(screen.getByRole('button', { name: /Open Security Settings/i }));
    expect(onNavigateDestination).toHaveBeenCalledWith({ view: 'Settings', drawer: 'security' });
    expect(onNavigateView).not.toHaveBeenCalled();

    // Relative ecosystem route renders internal link
    const liveLink = screen.getByRole('link', { name: /Watch Live/i });
    expect(liveLink).toHaveAttribute('href', '/live');

    // Trusted external link opens in a new tab safely
    const statusLink = screen.getByRole('link', { name: /Status Page/i });
    expect(statusLink).toHaveAttribute('href', 'https://status.sunshade.icu');
    expect(statusLink).toHaveAttribute('target', '_blank');
    expect(statusLink).toHaveAttribute('rel', 'noopener noreferrer');

    // Allowlisted deep-link renders custom scheme href without forcing _blank
    const deepLink = screen.getByRole('link', { name: /Launch Cozy/i });
    expect(deepLink).toHaveAttribute('href', 'cozy://events/festival');
    expect(deepLink).not.toHaveAttribute('target');
  });
});

describe('getDashboardData broadcast routing integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example-stag.supabase.co';
  });

  interface QueryResult {
    data: unknown;
    error?: { code?: string; message?: string } | null;
  }

  interface MockChain {
    select: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    or: ReturnType<typeof vi.fn>;
    order: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    maybeSingle: ReturnType<typeof vi.fn>;
    then: Promise<QueryResult>['then'];
  }

  function buildSupabaseMock(
    broadcastHandler: (meta: { cols: string; orFilters: string[] }) => Promise<QueryResult>
  ) {
    const makeChain = (result: QueryResult): MockChain => {
      const resolved = Promise.resolve({ data: result.data, error: result.error ?? null });
      const chain: MockChain = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        or: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => resolved),
        maybeSingle: vi.fn(() => resolved),
        then: resolved.then.bind(resolved),
      };
      return chain;
    };

    return {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'user-1', email: 'citizen@sunshade.icu', user_metadata: {} } },
        }),
      },
      schema: vi.fn(() => ({
        from: vi.fn(() => makeChain({ data: [] })),
      })),
      from: vi.fn((table: string) => {
        if (table === 'hub_broadcasts') {
          let selectedCols = '';
          const orFilters: string[] = [];
          const chain: Pick<MockChain, 'select' | 'eq' | 'or' | 'order' | 'limit'> = {
            select: vi.fn((cols: string) => {
              selectedCols = cols;
              return chain;
            }),
            eq: vi.fn(() => chain),
            or: vi.fn((filter: string) => {
              orFilters.push(filter);
              return chain;
            }),
            order: vi.fn(() => chain),
            limit: vi.fn(() => broadcastHandler({ cols: selectedCols, orFilters })),
          };
          return chain;
        }
        if (table === 'profiles') {
          return makeChain({
            data: {
              id: 'user-1',
              display_name: 'Tester',
              global_hub_tokens: 100,
              created_at: '2026-01-01T00:00:00Z',
            },
          });
        }
        return makeChain({ data: [] });
      }),
    };
  }

  it('filters expired broadcasts at the query layer and wires custom destination + drawer routing', async () => {
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const pastIso = new Date(Date.now() - 86_400_000).toISOString();
    const calls: Array<{ cols: string; orFilters: string[] }> = [];

    mockCreateSSRClient.mockResolvedValue(
      buildSupabaseMock(async (meta) => {
        calls.push(meta);
        return {
          data: [
            {
              id: 'b-active',
              title: 'Security Notice',
              message: 'Check 2FA',
              category: 'General',
              is_active: true,
              created_at: '2026-12-28T00:00:00Z',
              expires_at: futureIso,
              action_url: '/dashboard?view=Settings&drawer=security',
              action_label: 'Open Security',
            },
            {
              id: 'b-expired',
              title: 'Old Notice',
              message: 'Should be filtered out',
              category: 'General',
              is_active: true,
              created_at: '2026-12-20T00:00:00Z',
              expires_at: pastIso,
              action_url: '/live',
              action_label: 'Expired',
            },
          ],
          error: null,
        };
      })
    );

    const { getDashboardData } = await import('../app/dashboard/data');
    const data = await getDashboardData();

    expect(calls).toHaveLength(1);
    expect(calls[0].orFilters).toHaveLength(1);
    expect(calls[0].orFilters[0]).toMatch(/^expires_at\.is\.null,expires_at\.gt\./);
    expect(data.notifications).toHaveLength(1);
    expect(data.notifications[0]).toMatchObject({
      id: 'broadcast-b-active',
      link: '/dashboard?view=Settings&drawer=security',
      action_label: 'Open Security',
      action_kind: 'view',
      action_view: 'Settings',
      action_drawer: 'security',
    });
  });

  it('falls back to legacy hub_broadcasts columns without expires_at filter if migration columns are missing', async () => {
    const calls: Array<{ cols: string; orFilters: string[] }> = [];
    mockCreateSSRClient.mockResolvedValue(
      buildSupabaseMock(async (meta) => {
        calls.push(meta);
        if (meta.cols.includes('action_url')) {
          return { data: null, error: { code: '42703', message: 'column action_url does not exist' } };
        }
        return {
          data: [
            {
              id: 'b-legacy',
              title: 'Legacy Notice',
              message: 'Still shown during rollout',
              category: 'Maintenance',
              is_active: true,
              created_at: '2026-12-28T00:00:00Z',
            },
          ],
          error: null,
        };
      })
    );

    const { getDashboardData } = await import('../app/dashboard/data');
    const data = await getDashboardData();

    expect(calls).toHaveLength(2);
    expect(calls[0].cols).toContain('action_url');
    expect(calls[0].orFilters).toHaveLength(1);
    expect(calls[1].cols).not.toContain('action_url');
    expect(calls[1].orFilters).toHaveLength(0);
    expect(data.notifications[0]).toMatchObject({
      id: 'broadcast-b-legacy',
      link: '/dashboard?view=Edge%20Nodes',
      action_label: 'System Status',
      action_kind: 'view',
      action_view: 'Edge Nodes',
    });
  });
});

import { isValidRedirectUrl } from '../../lib/auth/redirectValidator';
import type { HubNotification } from './types';

export type BroadcastActionKind = 'view' | 'relative' | 'external' | 'deep_link';

export interface ResolvedNotificationAction {
  kind: BroadcastActionKind;
  link: string;
  label: string;
  view?: string;
}

export interface BroadcastRecord {
  id?: string;
  category?: string | null;
  action_url?: string | null;
  action_label?: string | null;
}

const ALLOWED_DEEP_LINK_SCHEMES = new Set([
  'cozy:',
  'critterverse:',
  'dartup:',
  'fingerfever:',
  'lexshade:',
  'patchwork:',
  'pocketpitch:',
  'pukhuk:',
  'sunshade:',
  'valerie:',
]);

const DASHBOARD_VIEWS: Record<string, string> = {
  overview: 'Overview',
  arcade: 'Arcade Deck',
  'arcade deck': 'Arcade Deck',
  'game library': 'Game Library',
  'medical vault': 'Medical Vault',
  'edge nodes': 'Edge Nodes',
  profile: 'Profile',
  settings: 'Settings',
};

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function getDefaultViewForCategory(category?: string | null): string {
  const normalized = (category || '').toLowerCase().trim();
  if (normalized === 'maintenance' || normalized === 'node') {
    return 'Edge Nodes';
  }
  if (normalized === 'reward') {
    return 'Profile';
  }
  if (normalized === 'security') {
    return 'Settings';
  }
  return 'Game Library';
}

function getDefaultLabelForCategory(category?: string | null): string {
  const normalized = (category || '').toLowerCase().trim();
  return normalized === 'maintenance' || normalized === 'node'
    ? 'System Status'
    : 'Ecosystem Notice';
}

function extractDashboardView(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, 'https://hub.sunshade.icu');
    const path = parsed.pathname.toLowerCase();
    if (path !== '/dashboard' && path !== '/') {
      return null;
    }
    const viewParam = (parsed.searchParams.get('view') || parsed.searchParams.get('tab') || '')
      .toLowerCase()
      .trim();
    if (!viewParam) {
      return null;
    }
    return DASHBOARD_VIEWS[viewParam] ?? null;
  } catch {
    return null;
  }
}

function isAllowedDeepLink(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return ALLOWED_DEEP_LINK_SCHEMES.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Resolves a raw broadcast destination URL into a validated routing target.
 * Supports:
 * - Internal dashboard view deep-links (e.g. `/dashboard?view=Edge%20Nodes` or `?view=Profile`)
 * - Relative ecosystem routes (e.g. `/live`, `/games/chess`)
 * - Trusted external SunShade/Votary HTTPS origins (via `isValidRedirectUrl`)
 * - Allowlisted native SunShade app deep-link schemes (e.g. `cozy://`, `dartup://`)
 * Falls back safely to the category's default dashboard view when absent or invalid.
 */
export function resolveBroadcastAction(broadcast: BroadcastRecord): ResolvedNotificationAction {
  const defaultView = getDefaultViewForCategory(broadcast.category);
  const label = broadcast.action_label?.trim() || getDefaultLabelForCategory(broadcast.category);
  const rawUrl = typeof broadcast.action_url === 'string' ? broadcast.action_url.trim() : '';

  if (rawUrl && rawUrl !== '#' && !hasControlChars(rawUrl)) {
    // Query-only dashboard view deep-link (e.g. ?view=Edge%20Nodes)
    if (rawUrl.startsWith('?')) {
      const view = extractDashboardView(`/dashboard${rawUrl}`);
      if (view) {
        return {
          kind: 'view',
          link: `/dashboard?view=${encodeURIComponent(view)}`,
          label,
          view,
        };
      }
    }

    // Relative path (guard against protocol-relative // and backslashes via isValidRedirectUrl)
    if (rawUrl.startsWith('/') && isValidRedirectUrl(rawUrl)) {
      const view = extractDashboardView(rawUrl);
      if (view) {
        return {
          kind: 'view',
          link: rawUrl,
          label,
          view,
        };
      }
      return {
        kind: 'relative',
        link: rawUrl,
        label,
      };
    }

    // Native ecosystem deep-link scheme (e.g. cozy://events/spring)
    if (isAllowedDeepLink(rawUrl)) {
      return {
        kind: 'deep_link',
        link: rawUrl,
        label,
      };
    }

    // Trusted external HTTPS (or localhost dev) URL
    if (isValidRedirectUrl(rawUrl)) {
      return {
        kind: 'external',
        link: rawUrl,
        label,
      };
    }
  }

  return {
    kind: 'view',
    link: `/dashboard?view=${encodeURIComponent(defaultView)}`,
    label,
    view: defaultView,
  };
}

/**
 * Resolves the clickable destination for any HubNotification rendered in NotificationsModal.
 */
export function resolveNotificationAction(notif: HubNotification): ResolvedNotificationAction {
  const defaultView = getDefaultViewForCategory(notif.category);
  const label = notif.action_label?.trim() || getDefaultLabelForCategory(notif.category);

  if (notif.action_kind === 'view' && notif.action_view) {
    return {
      kind: 'view',
      link: notif.link || `/dashboard?view=${encodeURIComponent(notif.action_view)}`,
      label,
      view: notif.action_view,
    };
  }

  if (
    notif.action_kind &&
    notif.link &&
    notif.link !== '#' &&
    (notif.action_kind === 'deep_link' ? isAllowedDeepLink(notif.link) : isValidRedirectUrl(notif.link))
  ) {
    return {
      kind: notif.action_kind,
      link: notif.link,
      label,
    };
  }

  if (notif.link && notif.link !== '#') {
    return resolveBroadcastAction({
      category: notif.category,
      action_url: notif.link,
      action_label: label,
    });
  }

  return {
    kind: 'view',
    link: `/dashboard?view=${encodeURIComponent(defaultView)}`,
    label,
    view: defaultView,
  };
}

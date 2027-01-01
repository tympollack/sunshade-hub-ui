import { describe, it, expect, vi, beforeEach } from 'vitest';
import React, { act } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ECOSYSTEM_APPS } from '../data/ecosystemApps';
import { AppCard, AppRegistryGrid, resolveLaunchUrl, sharesSunShadeCookieDomain } from '../components/launchpad/AppCard';

let mockSession: any = {
  access_token: 'test_access_token_123',
  refresh_token: 'test_refresh_token_456',
};

vi.mock('@digitalcanopy/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: mockSession } })),
    },
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

describe('Dynamic App Registry & AppCard Showcase', () => {
  beforeEach(() => {
    mockSession = {
      access_token: 'test_access_token_123',
      refresh_token: 'test_refresh_token_456',
    };
  });

  it('contains valid metadata for all 9 required SunShade ecosystem applications', () => {
    const requiredApps = [
      'Ball-Kick',
      'War: Second Wind',
      'Puk Huk',
      'Cozy',
      'PatchWork',
      'Project Valerie',
      'Makerverse',
      'Dart Up!',
      'SunShade Links',
    ];

    expect(ECOSYSTEM_APPS.length).toBe(9);

    for (const appName of requiredApps) {
      const app = ECOSYSTEM_APPS.find((a) => a.name === appName);
      expect(app).toBeDefined();
      expect(app!.bio).toBeTruthy();
      expect(app!.version).toMatch(/^v\d+\.\d+\.\d+/);
      expect(app!.bannerUrl).toMatch(/\.webp$/);
      expect(app!.blurDataUrl).toBeTruthy();
      expect(['Production', 'Local Mesh Only', 'Beta']).toContain(app!.releaseTag);
      expect(app!.launchRoute).toBeTruthy();
      expect(['Play Now', 'Launch']).toContain(app!.ctaType);
    }
  });

  it('renders AppCard with 16:9 banner, release tag chip, version chip, and bio', () => {
    const wswApp = ECOSYSTEM_APPS.find((a) => a.id === 'wsw')!;
    render(<AppCard app={wswApp} />);

    expect(screen.getByText('War: Second Wind')).toBeInTheDocument();
    expect(screen.getByText(wswApp.bio)).toBeInTheDocument();
    expect(screen.getByText(wswApp.version)).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.getByText('Game')).toBeInTheDocument();

    const img = screen.getByAltText('War: Second Wind');
    expect(img).toBeInTheDocument();
    expect(img.getAttribute('src')).toContain('wsw.webp');
  });

  it('keeps fragment handoff when Hub is hosted outside the shared cookie domain', async () => {
    const cozyApp = ECOSYSTEM_APPS.find((a) => a.id === 'cozy')!;
    const onLaunchMock = vi.fn();

    render(<AppCard app={cozyApp} onLaunch={onLaunchMock} />);

    const launchBtn = screen.getByRole('button', { name: /Launch/i });
    await act(async () => {
      fireEvent.click(launchBtn);
    });

    await waitFor(() => {
      expect(onLaunchMock).toHaveBeenCalled();
    });

    const [calledApp, finalUrl] = onLaunchMock.mock.calls[0];
    expect(calledApp.id).toBe('cozy');
    expect(finalUrl).toContain('https://cozy-stag.sunshade.icu');
    expect(finalUrl).toContain('access_token=test_access_token_123');
    expect(finalUrl).toContain('refresh_token=test_refresh_token_456');
  });

  it('routes Ball-Kick Launchpad URLs via isStagingEnvironment on loopback and prod hosts', () => {
    expect(resolveLaunchUrl('https://ballkick.sunshade.icu', 'localhost')).toBe('https://ballkick-stag.sunshade.icu/');
    expect(resolveLaunchUrl('https://ballkick.sunshade.icu', '127.0.0.1')).toBe('https://ballkick-stag.sunshade.icu/');
    expect(resolveLaunchUrl('https://ballkick.sunshade.icu', 'hub-stag.sunshade.icu')).toBe('https://ballkick-stag.sunshade.icu/');
    expect(resolveLaunchUrl('https://ballkick.sunshade.icu', 'hub.sunshade.icu')).toBe('https://ballkick.sunshade.icu');
  });

  it('shares the Hub cookie only when both Hub and target are SunShade domains', () => {
    expect(sharesSunShadeCookieDomain('hub.sunshade.icu', 'https://links.sunshade.icu')).toBe(true);
    expect(sharesSunShadeCookieDomain('hub-stag.sunshade.icu', 'https://links-stag.sunshade.icu')).toBe(true);
    expect(sharesSunShadeCookieDomain('sunshade-hub-ui.vercel.app', 'https://links-stag.sunshade.icu')).toBe(false);
    expect(sharesSunShadeCookieDomain('hub.sunshade.icu', 'https://example.com')).toBe(false);
  });

  it('adds a Links launchpad card for the production links service', () => {
    const linksApp = ECOSYSTEM_APPS.find((a) => a.id === 'links');
    expect(linksApp).toBeDefined();
    expect(linksApp!.name).toBe('SunShade Links');
    expect(linksApp!.launchRoute).toBe('https://links.sunshade.icu');
    expect(linksApp!.ssoSupported).toBe(true);
    expect(linksApp!.category).toBe('Platform Utility');
  });

  it('renders responsive 1-column mobile, 2-column tablet, 3-column desktop grid in AppRegistryGrid', () => {
    const { container } = render(<AppRegistryGrid apps={ECOSYSTEM_APPS} />);

    const grid = screen.getByTestId('app-registry-grid');
    expect(grid).toBeInTheDocument();
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).toContain('sm:grid-cols-2');
    expect(grid.className).toContain('lg:grid-cols-3');

    expect(container.querySelectorAll('[data-testid^="app-card-"]').length).toBe(9);
  });

  it('renders Dart Up! AppCard with Play Now cta and 16:9 banner', () => {
    const dartApp = ECOSYSTEM_APPS.find((a) => a.id === 'dartup')!;
    render(<AppCard app={dartApp} />);

    expect(screen.getByText('Dart Up!')).toBeInTheDocument();
    expect(screen.getByText(dartApp.bio)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Play Now/i })).toBeInTheDocument();
  });
});

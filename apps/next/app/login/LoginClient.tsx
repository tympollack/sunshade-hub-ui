'use client';

import Image from 'next/image';
import React, { useCallback, useEffect, useState, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@digitalcanopy/supabase';
import { Sparkles, Compass, Key, ExternalLink, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { HubLoginForm } from './HubLoginForm';
import {
  getValidatedRedirectUrl,
  resolvePostAuthRedirectUrl,
} from '../../lib/env';

function getAppNameFromUrl(url: string): string | null {
  try {
    if (url.startsWith('/')) return null;
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();

    if (host === 'votary.app' || host.endsWith('.votary.app')) {
      return 'The Votary';
    }

    if (host.endsWith('.sunshade.icu')) {
      const parts = host.split('.');
      const appSubdomain = parts[0].replace('-stag', '');
      return appSubdomain.charAt(0).toUpperCase() + appSubdomain.slice(1);
    }

    if (host.endsWith('.vercel.app')) {
      // e.g. cozy-git-feature-graphics-remodel-sunshade-systems.vercel.app -> Cozy
      const prefix = host.split('-')[0];
      if (prefix && prefix !== 'sunshade') {
        return prefix.charAt(0).toUpperCase() + prefix.slice(1);
      }
      return 'SunShade App';
    }
  } catch {
    // Ignore error
  }
  return null;
}

export default function LoginClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // Inspect all common SSO handshake query parameter names (including redirectTo)
  const rawTargetUrl =
    searchParams.get('redirectTo') ||
    searchParams.get('redirect_to') ||
    searchParams.get('redirect') ||
    searchParams.get('returnTo') ||
    searchParams.get('return_to') ||
    searchParams.get('next') ||
    searchParams.get('callbackUrl') ||
    searchParams.get('callback') ||
    searchParams.get('app_url') ||
    searchParams.get('url');

  const wantsVerify = searchParams.get('verify') === 'true';
  const handshakeTargetUrl = useMemo(() => getValidatedRedirectUrl(rawTargetUrl, '/dashboard'), [rawTargetUrl]);
  const targetAppName = useMemo(() => getAppNameFromUrl(handshakeTargetUrl), [handshakeTargetUrl]);

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [redirecting, setRedirecting] = useState(false);

  const performHandshakeRedirect = useCallback((target: string, session?: any) => {
    setRedirecting(true);
    if (wantsVerify) {
      const verifyTarget =
        target && target !== '/verify' && !target.startsWith('/verify?')
          ? `/verify?redirectTo=${encodeURIComponent(target)}`
          : target || '/verify';
      router.replace(verifyTarget);
      return;
    }

    const resolved = resolvePostAuthRedirectUrl(target, session);
    if (resolved.kind === 'internal') {
      router.replace(resolved.url);
      return;
    }

    window.location.href = resolved.url;
  }, [router, wantsVerify]);

  useEffect(() => {
    let isMounted = true;

    const checkExistingSession = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (session && isMounted) {
        performHandshakeRedirect(handshakeTargetUrl, session);
      } else if (isMounted) {
        setCheckingAuth(false);
      }
    };

    checkExistingSession();

    // Listen for auth state changes (e.g. password login, magic link, code claim)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && isMounted) {
        performHandshakeRedirect(handshakeTargetUrl, session);
      }
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [handshakeTargetUrl, performHandshakeRedirect]);

  if (checkingAuth || redirecting) {
    return (
      <div
        className="min-h-screen w-full flex flex-col items-center justify-center p-4 selection:bg-orange-500/30 text-white font-sans"
        style={{
          background: 'radial-gradient(ellipse at top, #1c140e 0%, #111111 50%, #0a0a0a 100%)',
        }}
      >
        <Image src="/logo.png" alt="SunShade Systems" width={256} height={80} className="w-64 h-auto mb-6 object-contain" />
        <div className="flex items-center gap-2 text-xs font-mono text-orange-400 animate-pulse">
          <ShieldCheck className="w-4 h-4 text-orange-500 shrink-0" />
          <span>
            {redirecting
              ? `Completing SSO Handshake${targetAppName ? ` for ${targetAppName}` : ''}...`
              : 'Initializing SunShade Auth Portal...'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen w-full flex flex-col items-center justify-center p-4 sm:p-6 selection:bg-orange-500/30 selection:text-white relative overflow-x-hidden my-auto"
      style={{
        background: 'radial-gradient(ellipse at top, #1c140e 0%, #111111 50%, #0a0a0a 100%)',
      }}
    >
      {/* Ambient Backdrop Glows */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0">
        <div
          className="absolute w-72 h-72 rounded-full blur-3xl top-0 left-0 opacity-35"
          style={{ background: 'radial-gradient(circle, rgba(234,88,12,0.3) 0%, transparent 70%)' }}
        />
        <div
          className="absolute w-72 h-72 rounded-full blur-3xl bottom-0 right-0 opacity-30"
          style={{ background: 'radial-gradient(circle, rgba(249,115,22,0.2) 0%, transparent 70%)' }}
        />
      </div>

      <div className="relative z-10 w-full max-w-md p-6 sm:p-8 rounded-3xl bg-zinc-900/90 backdrop-blur-xl border border-orange-500/30 shadow-2xl shadow-orange-950/20 space-y-6 animate-in fade-in zoom-in-95 duration-300 mx-auto">
        
        {/* Header Branding & Handshake Context */}
        <div className="text-center space-y-3">
          <div className="flex justify-center mb-1">
            <Image src="/logo.png" alt="SunShade Systems" width={115} height={36} className="h-9 object-contain" />
          </div>

          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-[11px] font-bold font-mono tracking-wider text-orange-400 bg-orange-950/40 border border-orange-500/30 uppercase">
              <Sparkles className="w-3 h-3 text-orange-400" />
              <span>
                {targetAppName ? `SSO Handshake: ${targetAppName}` : 'Central SSO Gateway'}
              </span>
            </div>
            <h1 className="text-2xl font-extrabold text-zinc-100 tracking-tight mt-1.5">
              Sign In to SunShade Hub
            </h1>
            <p className="text-xs text-zinc-300 max-w-xs mx-auto mt-1 leading-relaxed">
              {targetAppName ? (
                <span className="flex items-center justify-center gap-1">
                  <span>Authenticating to return to</span>
                  <strong className="text-orange-400">{targetAppName}</strong>
                  <ExternalLink className="w-3 h-3 text-orange-400 inline" />
                </span>
              ) : (
                'Access your ecosystem profile, edge nodes, and game library applications.'
              )}
            </p>
          </div>
        </div>

        {/* Auth Form Box */}
        <div className="flex justify-center">
          <HubLoginForm />
        </div>

        {/* Helper Links: Forgot Password & Claim Code CTA */}
        <div className="pt-2 text-center border-t border-zinc-800/80 space-y-1">
          <div className="flex items-center justify-center">
            <Link
              href={`/forgot-password${
                handshakeTargetUrl !== '/dashboard' || wantsVerify
                  ? `?${[
                      handshakeTargetUrl !== '/dashboard'
                        ? `redirect_to=${encodeURIComponent(handshakeTargetUrl)}`
                        : '',
                      wantsVerify ? 'verify=true' : '',
                    ]
                      .filter(Boolean)
                      .join('&')}`
                  : ''
              }`}
              className="inline-flex items-center gap-1.5 min-h-[36px] py-1.5 px-2 text-xs font-semibold text-zinc-300 hover:text-orange-400 transition-colors"
            >
              <Key className="w-3.5 h-3.5 text-orange-400" />
              <span>Forgot your password? Reset it here →</span>
            </Link>
          </div>

          <div className="flex items-center justify-center">
            <Link
              href={`/claim${
                handshakeTargetUrl !== '/dashboard' || wantsVerify
                  ? `?${[
                      handshakeTargetUrl !== '/dashboard'
                        ? `redirect_to=${encodeURIComponent(handshakeTargetUrl)}`
                        : '',
                      wantsVerify ? 'verify=true' : '',
                    ]
                      .filter(Boolean)
                      .join('&')}`
                  : ''
              }`}
              className="inline-flex items-center gap-1.5 min-h-[36px] py-1.5 px-2 text-xs font-semibold text-orange-400 hover:text-orange-300 transition-colors"
            >
              <Key className="w-3.5 h-3.5" />
              <span>Have an 8-character activation code? Claim code here →</span>
            </Link>
          </div>

          <div className="flex items-center justify-center gap-1.5 text-[11px] font-mono text-zinc-400 pt-1">
            <Compass className="w-3.5 h-3.5 text-zinc-400" />
            <span>SunShade Ecosystem • Central SSO Gateway</span>
          </div>
        </div>

      </div>
    </div>
  );
}

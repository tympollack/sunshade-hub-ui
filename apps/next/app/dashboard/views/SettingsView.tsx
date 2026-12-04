'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useTheme } from 'next-themes';
import { supabase } from '@digitalcanopy/supabase';
import { updateCitizenProfile } from '../actions/profile-actions';
import { normalizeProfileUsername, validateProfileUsername } from '../../../lib/username';
import type { AchievementBadge, DashboardProfile } from '../types';
import {
  Sun,
  Moon,
  Lock,
  ShieldCheck,
  Share2,
  Key,
  Check,
  LogOut,
  Globe,
  Copy,
} from 'lucide-react';

interface SettingsViewProps {
  session: any;
  profile?: DashboardProfile | null;
  hubAchievements?: AchievementBadge[];
  chessAchievements?: AchievementBadge[];
  userHubUnlocks?: Record<string, boolean>;
  userChessUnlocks?: Record<string, boolean>;
  onProfileUpdate?: (updated: Partial<DashboardProfile>) => void;
  onOpenSecurityDrawer: () => void;
  onOpenBroadcastDrawer: () => void;
}

export function SettingsView({
  session,
  profile,
  hubAchievements = [],
  chessAchievements = [],
  userHubUnlocks = {},
  userChessUnlocks = {},
  onProfileUpdate,
  onOpenSecurityDrawer,
  onOpenBroadcastDrawer,
}: SettingsViewProps) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  // In-portal Password Update State
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordStatus, setPasswordStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [updatingPassword, setUpdatingPassword] = useState(false);

  // Auth Code State
  const [requestCodeSubmitted, setRequestCodeSubmitted] = useState(false);
  const [isGeneratingUserCode, setIsGeneratingUserCode] = useState(false);

  // Public Showcase State
  const [usernameInput, setUsernameInput] = useState(profile?.username || '');
  const [savedUsername, setSavedUsername] = useState(profile?.username || '');
  const [publicProfileEnabled, setPublicProfileEnabled] = useState(Boolean(profile?.public_profile_enabled));
  const [publicBio, setPublicBio] = useState(profile?.public_bio || '');
  const [publicLinkRows, setPublicLinkRows] = useState<Array<{ label: string; url: string }>>(() =>
    Object.entries(profile?.public_links || {}).map(([label, url]) => ({ label, url: String(url) })).slice(0, 4)
  );
  const [featuredAchievementIds, setFeaturedAchievementIds] = useState<string[]>(profile?.featured_achievement_ids || []);
  const [showcaseStatus, setShowcaseStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [savingShowcase, setSavingShowcase] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const usernameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setUsernameInput(profile?.username || '');
    setSavedUsername(profile?.username || '');
    setPublicProfileEnabled(Boolean(profile?.public_profile_enabled));
    setPublicBio(profile?.public_bio || '');
    setPublicLinkRows(Object.entries(profile?.public_links || {}).map(([label, url]) => ({ label, url: String(url) })).slice(0, 4));
    setFeaturedAchievementIds(profile?.featured_achievement_ids || []);
  }, [profile?.username, profile?.public_profile_enabled, profile?.public_bio, profile?.public_links, profile?.featured_achievement_ids]);

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordStatus(null);

    if (newPassword.length < 8) {
      setPasswordStatus({ type: 'error', text: 'Password must be at least 8 characters long.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordStatus({ type: 'error', text: 'Passwords do not match.' });
      return;
    }

    setUpdatingPassword(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setPasswordStatus({ type: 'success', text: 'Password updated successfully!' });
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => setPasswordStatus(null), 5000);
    } catch (err: any) {
      setPasswordStatus({ type: 'error', text: err.message || 'Failed to update password.' });
    } finally {
      setUpdatingPassword(false);
    }
  };

  const handleRequestUserCode = async () => {
    const userEmail = session?.user?.email;
    if (!userEmail) {
      alert('Your account email could not be found. Please sign in again.');
      return;
    }

    setIsGeneratingUserCode(true);
    try {
      const res = await fetch('/api/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: userEmail, note: 'Requested from Dashboard Settings' }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Failed to submit code request');
      }
      setRequestCodeSubmitted(true);
    } catch (err: any) {
      alert(err.message || 'Error submitting code request');
    } finally {
      setIsGeneratingUserCode(false);
    }
  };

  const unlockedBadges = [...hubAchievements, ...chessAchievements]
    .filter((badge, index, all) => all.findIndex((candidate) => candidate.id === badge.id) === index)
    .filter((badge) => badge.unlocked || userHubUnlocks[badge.id] || userChessUnlocks[badge.id]);

  const normalizedUsername = normalizeProfileUsername(usernameInput);
  const activeUsername = savedUsername || profile?.username || '';
  const usernameValidation = normalizedUsername ? validateProfileUsername(normalizedUsername) : null;
  const publicProfileUrl = activeUsername ? `https://www.sunshade.icu/u/${encodeURIComponent(activeUsername)}` : null;

  const handleToggleFeaturedAchievement = (id: string) => {
    setFeaturedAchievementIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 4) return current;
      return [...current, id];
    });
  };

  const handleSavePublicShowcase = async (enabledOverride?: boolean) => {
    const previousEnabled = publicProfileEnabled;
    const nextEnabled = enabledOverride ?? publicProfileEnabled;
    setShowcaseStatus(null);

    if (enabledOverride === false) {
      setSavingShowcase(true);
      try {
        const res = await updateCitizenProfile({ publicProfileEnabled: false });
        if (!res.success) {
          throw new Error(res.error || 'Failed to update public showcase settings.');
        }
        setPublicProfileEnabled(false);
        onProfileUpdate?.({ public_profile_enabled: false });
        setShowcaseStatus({ type: 'success', text: 'Public showcase disabled.' });
        setTimeout(() => setShowcaseStatus(null), 4000);
      } catch (err: any) {
        setPublicProfileEnabled(previousEnabled);
        setShowcaseStatus({ type: 'error', text: err.message || 'Failed to update public showcase settings.' });
      } finally {
        setSavingShowcase(false);
      }
      return;
    }

    if (normalizedUsername) {
      const validation = validateProfileUsername(normalizedUsername);
      if (!validation.valid) {
        setShowcaseStatus({ type: 'error', text: validation.error || 'Invalid username.' });
        usernameInputRef.current?.focus();
        return;
      }
    } else if (nextEnabled) {
      setShowcaseStatus({
        type: 'error',
        text: 'Choose a public username below (3–32 lowercase letters, numbers, or underscores) before enabling your public profile.',
      });
      usernameInputRef.current?.focus();
      return;
    }

    setSavingShowcase(true);

    const publicLinks = Object.fromEntries(
      publicLinkRows
        .map((row) => [row.label.trim(), row.url.trim()] as const)
        .filter(([label, url]) => label && url)
        .slice(0, 4)
    );

    const shouldSetUsername = Boolean(normalizedUsername && normalizedUsername !== activeUsername);
    const shouldClearUsername = Boolean(!nextEnabled && activeUsername && !normalizedUsername);
    const usernamePayload = shouldSetUsername
      ? { username: normalizedUsername }
      : shouldClearUsername
        ? { username: null }
        : {};

    try {
      const res = await updateCitizenProfile({
        publicProfileEnabled: nextEnabled,
        ...usernamePayload,
        publicBio,
        publicLinks,
        featuredAchievementIds,
      });

      if (!res.success) {
        throw new Error(res.error || 'Failed to update public showcase settings.');
      }

      const hasReturnedUsername = Boolean(res.data && 'username' in res.data && res.data.username !== undefined);
      const nextUsername = hasReturnedUsername
        ? (res.data!.username ?? null)
        : shouldSetUsername
          ? normalizedUsername
          : shouldClearUsername
            ? null
            : (activeUsername || null);
      setSavedUsername(nextUsername || '');
      setUsernameInput(nextUsername || '');
      setPublicProfileEnabled(nextEnabled);
      onProfileUpdate?.({
        ...(shouldSetUsername || shouldClearUsername || hasReturnedUsername ? { username: nextUsername } : {}),
        public_profile_enabled: nextEnabled,
        public_bio: publicBio.trim() || null,
        public_links: publicLinks,
        featured_achievement_ids: featuredAchievementIds,
      });
      setShowcaseStatus({ type: 'success', text: 'Public showcase settings saved.' });
      setTimeout(() => setShowcaseStatus(null), 4000);
    } catch (err: any) {
      setPublicProfileEnabled(previousEnabled);
      setShowcaseStatus({ type: 'error', text: err.message || 'Failed to update public showcase settings.' });
    } finally {
      setSavingShowcase(false);
    }
  };

  const handleTogglePublicProfile = async () => {
    const nextEnabled = !publicProfileEnabled;
    await handleSavePublicShowcase(nextEnabled);
  };

  const handleCopyPublicUrl = async () => {
    if (!publicProfileUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(publicProfileUrl);
    setCopyStatus('Copied');
    setTimeout(() => setCopyStatus(null), 2500);
  };

  return (
    <div className="max-w-2xl mx-auto w-full space-y-6 pb-12">
      <h2 className="text-2xl font-bold text-zinc-900 dark:text-white">Account Settings & Security</h2>

      <div className="bg-white dark:bg-[#161616] border border-zinc-200 dark:border-zinc-800/60 rounded-xl overflow-hidden shadow-sm dark:shadow-none divide-y divide-zinc-200 dark:divide-zinc-800/60">
        {/* Appearance */}
        <div className="p-6">
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">Appearance</h3>
          <div className="flex items-center justify-between">
            <div>
              <p className="font-medium text-zinc-800 dark:text-zinc-200">Theme</p>
              <p className="text-sm text-zinc-500 dark:text-zinc-400">Toggle light or dark mode</p>
            </div>
            {mounted && (
              <button
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                className="px-4 py-2 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 font-medium rounded-lg transition-colors flex items-center gap-2"
              >
                {theme === 'dark' ? <><Sun size={16} /> Light Mode</> : <><Moon size={16} /> Dark Mode</>}
              </button>
            )}
          </div>
        </div>

        {/* Public Showcase */}
        <div className="p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div>
              <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-1 flex items-center gap-2">
                <Globe className="text-orange-500 w-5 h-5 shrink-0" />
                <span>Public Showcase (www.sunshade.icu)</span>
              </h3>
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                Opt in to the public leaderboard and profile page. Only your username, display name, avatar, public bio,
                links, and pinned achievements are shown. Private token balances and personal wallet ledgers are never shown publicly.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={publicProfileEnabled}
              onClick={handleTogglePublicProfile}
              disabled={savingShowcase}
              className={`flex items-center min-h-[36px] min-w-[64px] rounded-full border px-1 transition-colors disabled:opacity-50 ${
                publicProfileEnabled
                  ? 'bg-orange-600 border-orange-500 justify-end'
                  : 'bg-zinc-200 dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 justify-start'
              }`}
            >
              <span className="block h-7 w-7 rounded-full bg-white shadow-sm" aria-hidden="true" />
              <span className="sr-only">{publicProfileEnabled ? 'Disable public profile' : 'Enable public profile'}</span>
            </button>
          </div>

          {showcaseStatus && (
            <div
              className={`p-3 rounded-lg text-xs font-semibold ${
                showcaseStatus.type === 'success'
                  ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
                  : 'bg-rose-500/10 text-rose-500 border border-rose-500/20'
              }`}
            >
              {showcaseStatus.text}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="public-username" className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Public username
              </label>
              {!activeUsername && (
                <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                  Required to enable showcase
                </span>
              )}
            </div>
            <div className="flex items-center rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 focus-within:border-orange-500 transition-colors overflow-hidden">
              <span className="px-3 py-2 text-xs font-mono text-zinc-500 dark:text-zinc-400 border-r border-zinc-200 dark:border-zinc-800 select-none shrink-0">
                www.sunshade.icu/u/
              </span>
              <input
                ref={usernameInputRef}
                id="public-username"
                type="text"
                value={usernameInput}
                onChange={(event) => setUsernameInput(event.target.value.toLowerCase().replace(/\s+/g, ''))}
                maxLength={32}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="your_handle"
                className="w-full px-3 py-2 text-sm font-mono bg-transparent outline-none text-zinc-900 dark:text-zinc-100"
              />
            </div>
            {usernameInput && usernameValidation && !usernameValidation.valid ? (
              <p className="text-xs text-rose-500">{usernameValidation.error}</p>
            ) : (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                3–32 lowercase letters, numbers, or underscores.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <label htmlFor="public-bio" className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              Public bio
            </label>
            <textarea
              id="public-bio"
              value={publicBio}
              onChange={(event) => setPublicBio(event.target.value.slice(0, 280))}
              rows={3}
              maxLength={280}
              placeholder="Share the work you want people to see."
              className="w-full px-3.5 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 text-zinc-900 dark:text-zinc-100 transition-colors resize-none"
            />
            <p className="text-xs text-zinc-500 dark:text-zinc-400 text-right">{publicBio.length}/280</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Public links</label>
              <button
                type="button"
                onClick={() => setPublicLinkRows((rows) => (rows.length >= 4 ? rows : [...rows, { label: '', url: '' }]))}
                disabled={publicLinkRows.length >= 4 || savingShowcase}
                className="text-xs font-semibold text-orange-600 dark:text-orange-400 disabled:opacity-40"
              >
                Add link
              </button>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">HTTPS links only. Add up to four public destinations.</p>
            {publicLinkRows.length === 0 ? (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">No public links added.</p>
            ) : (
              <div className="space-y-2">
                {publicLinkRows.map((row, index) => (
                  <div key={index} className="grid grid-cols-1 sm:grid-cols-[140px_1fr_auto] gap-2">
                    <input
                      value={row.label}
                      onChange={(event) => setPublicLinkRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value.slice(0, 40) } : item))}
                      placeholder="Label"
                      aria-label={`Public link ${index + 1} label`}
                      className="min-h-[40px] px-3 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 text-zinc-900 dark:text-zinc-100"
                    />
                    <input
                      value={row.url}
                      onChange={(event) => setPublicLinkRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, url: event.target.value.slice(0, 500) } : item))}
                      placeholder="https://example.com/work"
                      aria-label={`Public link ${index + 1} URL`}
                      inputMode="url"
                      className="min-h-[40px] px-3 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 text-zinc-900 dark:text-zinc-100"
                    />
                    <button
                      type="button"
                      onClick={() => setPublicLinkRows((rows) => rows.filter((_, itemIndex) => itemIndex !== index))}
                      className="min-h-[40px] px-3 text-xs font-semibold text-rose-500 border border-zinc-300 dark:border-zinc-700 rounded-lg"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Featured achievements</label>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">{featuredAchievementIds.length}/4 pinned</span>
            </div>
            {unlockedBadges.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {unlockedBadges.slice(0, 12).map((badge) => {
                  const selected = featuredAchievementIds.includes(badge.id);
                  const disabled = !selected && featuredAchievementIds.length >= 4;
                  return (
                    <button
                      key={badge.id}
                      type="button"
                      aria-pressed={selected}
                      disabled={disabled || savingShowcase}
                      onClick={() => handleToggleFeaturedAchievement(badge.id)}
                      className={`min-h-[44px] rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-45 ${
                        selected
                          ? 'border-orange-500/60 bg-orange-500/10 text-orange-700 dark:text-orange-300'
                          : 'border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300'
                      }`}
                    >
                      <span className="block text-xs font-semibold">{badge.name}</span>
                      <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">{badge.game || 'SunShade'}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                Unlock an achievement in Hub or arcade apps to pin it here.
              </p>
            )}
          </div>

          {publicProfileEnabled && publicProfileUrl && (
            <div className="rounded-xl border border-orange-500/20 bg-orange-500/5 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-orange-600 dark:text-orange-400 mb-2">Public profile preview</p>
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <code className="flex-1 break-all text-xs text-zinc-700 dark:text-zinc-300">{publicProfileUrl}</code>
                <button
                  type="button"
                  onClick={handleCopyPublicUrl}
                  className="min-h-[36px] px-3 py-2 bg-orange-600 hover:bg-orange-500 text-white font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 text-xs shrink-0"
                >
                  <Copy size={14} />
                  {copyStatus || 'Copy link'}
                </button>
              </div>
            </div>
          )}

          {!activeUsername && !normalizedUsername && (
            <p className="text-sm text-amber-600 dark:text-amber-400">
              Choose a public username above before enabling your public profile URL.
            </p>
          )}

          <button
            type="button"
            onClick={() => handleSavePublicShowcase()}
            disabled={savingShowcase}
            className="px-4 py-2 bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white font-semibold text-xs rounded-lg transition-colors"
          >
            {savingShowcase ? 'Saving Public Showcase...' : 'Save Public Showcase'}
          </button>
        </div>

        {/* Change Password in Settings */}
        <div className="p-6 space-y-4">
          <div>
            <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-1">Security & Password</h3>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Update your citizen account password securely.</p>
          </div>

          {passwordStatus && (
            <div
              className={`p-3 rounded-lg text-xs font-semibold ${
                passwordStatus.type === 'success'
                  ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
                  : 'bg-rose-500/10 text-rose-500 border border-rose-500/20'
              }`}
            >
              {passwordStatus.text}
            </div>
          )}

          <form onSubmit={handleUpdatePassword} className="space-y-3 max-w-md">
            <input
              type="password"
              placeholder="New Password (min 8 chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
              className="w-full px-3.5 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 text-zinc-900 dark:text-zinc-100 transition-colors"
            />
            <input
              type="password"
              placeholder="Confirm New Password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              className="w-full px-3.5 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 text-zinc-900 dark:text-zinc-100 transition-colors"
            />
            <button
              type="submit"
              disabled={updatingPassword}
              className="px-4 py-2 bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5"
            >
              <Lock size={14} />
              {updatingPassword ? 'Updating Password...' : 'Update Password'}
            </button>
          </form>
        </div>

        {/* Deliberation Security Architecture */}
        <div className="p-6">
          <div className="flex flex-col sm:flex-row sm:items-start sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-1 flex items-center gap-2">
                <ShieldCheck className="text-orange-500 w-5 h-5 shrink-0" />
                <span>How We Protect Deliberation</span>
              </h3>
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                Learn how anti-bandwagoning lockboxes, zero-knowledge proofs, and sybil resistance preserve civic consensus.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenSecurityDrawer}
                className="px-4 py-2 bg-orange-600/10 hover:bg-orange-600/20 text-orange-600 dark:text-orange-400 border border-orange-500/30 font-semibold rounded-lg transition-colors flex items-center gap-2 text-xs shrink-0"
              >
                <ShieldCheck size={14} />
                <span>View Deliberation Security</span>
              </button>
              <button
                type="button"
                onClick={onOpenBroadcastDrawer}
                className="px-4 py-2 bg-orange-600 hover:bg-orange-500 text-white font-semibold rounded-lg transition-colors flex items-center gap-2 text-xs shrink-0 shadow-sm shadow-orange-600/20"
                data-testid="btn-open-broadcast-drawer"
              >
                <Share2 size={14} />
                <span>Social Broadcast Preview</span>
              </button>
            </div>
          </div>
        </div>

        {/* User Auth Code */}
        <div className="p-6">
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-2">User Auth Code</h3>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4">
            Request an 8-character auth code from admins to sign in on another device or grant Hub access.
          </p>

          {requestCodeSubmitted ? (
            <div className="bg-emerald-500/10 border border-emerald-500/40 rounded-xl p-4 flex items-center gap-3">
              <Check className="text-emerald-400 shrink-0" size={20} />
              <div>
                <span className="text-sm font-semibold text-emerald-400 block">Request Submitted</span>
                <span className="text-xs text-zinc-400 block">An admin will review your request and issue an 8-character auth code.</span>
              </div>
            </div>
          ) : (
            <button
              onClick={handleRequestUserCode}
              disabled={isGeneratingUserCode}
              className="px-4 py-2.5 bg-orange-600 hover:bg-orange-500 text-white font-medium rounded-lg transition-colors flex items-center gap-2 text-sm disabled:opacity-50"
            >
              <Key size={16} />
              {isGeneratingUserCode ? 'Submitting Request...' : 'Request User Code'}
            </button>
          )}
        </div>

        {/* Account Actions */}
        <div className="p-6">
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">Account Actions</h3>
          <button
            onClick={() => supabase.auth.signOut()}
            className="px-4 py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 font-medium rounded-lg transition-colors flex items-center gap-2 text-sm"
          >
            <LogOut size={16} /> Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}

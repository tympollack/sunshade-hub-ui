'use client';

import React from 'react';
import {
  Shield,
  Wallet,
  Copy,
  Check,
  Edit3,
  Clock,
  UserCheck,
  Camera,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { AvatarLandscape, useUserAvatar } from '@digitalcanopy/ui';
import { getAvatarStudioUrl } from '../../../lib/env';
import { AvatarChipWithLegacyFallback } from './AvatarChipWithLegacyFallback';

const PROFILE_AVATAR_HOOK_OPTIONS = { revalidateOnFocus: true } as const;

export interface HeaderAvatarButtonProps {
  userId?: string | null;
  fallbackUrl?: string | null;
  displayName?: string | null;
  onClick: () => void;
}

export function HeaderAvatarButton({
  userId,
  fallbackUrl,
  displayName,
  onClick,
}: HeaderAvatarButtonProps) {
  const initial = (displayName || 'C').charAt(0).toUpperCase();
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-full overflow-hidden bg-gradient-to-br from-orange-500 to-orange-700 dark:from-orange-600 dark:to-orange-800 flex items-center justify-center shadow-lg shadow-orange-500/20 border border-orange-400/30 hover:scale-105 transition-transform"
      title="View Profile"
      aria-label="View Profile"
    >
      <AvatarChipWithLegacyFallback
        userId={userId ?? null}
        fallbackUrl={fallbackUrl ?? null}
        displayName={displayName ?? 'Citizen'}
        size={36}
        bordered={false}
        hookOptions={PROFILE_AVATAR_HOOK_OPTIONS}
        className="w-full h-full"
        fallback={<span className="font-bold text-sm text-white">{initial}</span>}
        testID="hub-header-avatar"
      />
    </button>
  );
}

export interface UniversalProfileCardProps {
  citizenId: string;
  avatarUserId: string | null;
  displayName: string;
  username?: string | null;
  email: string;
  initialLetter: string;
  citizenTier?: string | null;
  reputationScore?: number | null;
  memberSinceDate: string;
  walletAddress: string;
  avatarUrl: string | null;
  isEditing: boolean;
  isUploadingAvatar: boolean;
  copiedId: boolean;
  copiedWallet: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onAvatarFileSelected: (file: File) => void;
  onToggleEdit: () => void;
  onCopyId: () => void;
  onCopyWallet: () => void;
  children?: React.ReactNode;
}

export function UniversalProfileCard({
  citizenId,
  avatarUserId,
  displayName,
  username,
  email,
  initialLetter,
  citizenTier,
  reputationScore,
  memberSinceDate,
  walletAddress,
  avatarUrl,
  isEditing,
  isUploadingAvatar,
  copiedId,
  copiedWallet,
  fileInputRef,
  onAvatarFileSelected,
  onToggleEdit,
  onCopyId,
  onCopyWallet,
  children,
}: UniversalProfileCardProps) {
  const { landscapeUrl } = useUserAvatar(avatarUserId, PROFILE_AVATAR_HOOK_OPTIONS);
  const hasLandscapeBackdrop = Boolean(landscapeUrl);
  const avatarStudioUrl = getAvatarStudioUrl();

  return (
    <div
      className={`border rounded-2xl p-6 sm:p-8 shadow-sm dark:shadow-none relative overflow-hidden transition-colors duration-200 ${
        hasLandscapeBackdrop
          ? 'bg-stone-950 border-zinc-800/80'
          : 'bg-white dark:bg-[#161616] border-zinc-200 dark:border-zinc-800/60'
      }`}
    >
      <AvatarLandscape
        userId={avatarUserId}
        layout="fill"
        scrim
        hookOptions={PROFILE_AVATAR_HOOK_OPTIONS}
        testID="hub-profile-landscape"
      />

      <div className="flex flex-col md:flex-row items-center md:items-start gap-6 relative z-10">
        {/* Avatar with Studio WebP render + legacy upload trigger */}
        <div className="relative group shrink-0">
          <input
            type="file"
            ref={fileInputRef}
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onAvatarFileSelected(file);
              e.target.value = '';
            }}
          />

          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden bg-gradient-to-br from-orange-500 via-orange-600 to-amber-700 dark:from-orange-600 dark:to-orange-800 flex items-center justify-center shadow-xl shadow-orange-500/25 border-2 border-orange-400/40 relative">
            <AvatarChipWithLegacyFallback
              userId={avatarUserId}
              fallbackUrl={avatarUrl}
              displayName={displayName || email}
              size={112}
              resolution="profile"
              shape="rounded"
              bordered={false}
              hookOptions={PROFILE_AVATAR_HOOK_OPTIONS}
              className="w-full h-full"
              style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
              fallback={
                <span className="font-extrabold text-4xl sm:text-5xl text-white tracking-tight drop-shadow-md">
                  {initialLetter}
                </span>
              }
              testID="hub-profile-avatar"
            />

            {/* Hover upload button overlay */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploadingAvatar}
              className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-white cursor-pointer"
              title="Upload Profile Image"
            >
              {isUploadingAvatar ? (
                <Loader2 size={24} className="animate-spin text-orange-400" />
              ) : (
                <>
                  <Camera size={22} className="mb-1" />
                  <span className="text-[10px] font-bold uppercase tracking-wider">Change</span>
                </>
              )}
            </button>
          </div>

          <div
            className="absolute -bottom-2 -right-2 bg-emerald-500 text-white p-1.5 rounded-full border-2 border-white dark:border-[#161616] shadow-md"
            title="Verified Citizen"
          >
            <UserCheck size={14} />
          </div>
        </div>

        <div className="flex-1 text-center md:text-left space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-2.5">
              <h2
                className={`text-2xl sm:text-3xl font-extrabold tracking-tight ${
                  hasLandscapeBackdrop ? 'text-white drop-shadow-sm' : 'text-zinc-900 dark:text-white'
                }`}
              >
                {displayName || 'Citizen'}
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${
                  hasLandscapeBackdrop
                    ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/35 backdrop-blur-sm'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {citizenTier || 'Active Citizen'}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-center sm:justify-end gap-2 self-center sm:self-auto">
              <a
                href={avatarStudioUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-stone-950 shadow-sm transition-colors"
              >
                <Sparkles size={14} />
                Edit Avatar
              </a>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploadingAvatar}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors ${
                  hasLandscapeBackdrop
                    ? 'bg-black/45 hover:bg-black/60 text-orange-200 border-orange-400/35 backdrop-blur-sm'
                    : 'bg-orange-500/10 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 border-orange-500/20'
                }`}
              >
                <Camera size={14} />
                {isUploadingAvatar ? 'Uploading...' : 'Upload Image'}
              </button>
              <button
                onClick={onToggleEdit}
                className={`inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
                  hasLandscapeBackdrop
                    ? 'bg-black/45 hover:bg-black/60 text-zinc-100 border border-white/15 backdrop-blur-sm'
                    : 'bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200'
                }`}
              >
                <Edit3 size={14} />
                {isEditing ? 'Cancel Edit' : 'Edit Profile'}
              </button>
            </div>
          </div>

          <div
            className={`flex flex-wrap items-center justify-center md:justify-start gap-2 text-sm font-medium ${
              hasLandscapeBackdrop ? 'text-zinc-200 drop-shadow-xs' : 'text-zinc-500 dark:text-zinc-400'
            }`}
          >
            <span>{email}</span>
            {username && (
              <span
                className={`font-mono text-xs px-2 py-0.5 rounded-md border ${
                  hasLandscapeBackdrop
                    ? 'bg-orange-500/20 text-orange-200 border-orange-400/35 backdrop-blur-sm'
                    : 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20'
                }`}
              >
                @{username}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center md:justify-start gap-3 pt-2 text-xs text-zinc-500 dark:text-zinc-400">
            <div
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border ${
                hasLandscapeBackdrop
                  ? 'bg-black/45 text-zinc-100 border-white/15 backdrop-blur-sm'
                  : 'bg-zinc-100 dark:bg-zinc-800/60 border-zinc-200 dark:border-zinc-700/50'
              }`}
            >
              <span className={hasLandscapeBackdrop ? 'text-zinc-300 font-mono' : 'text-zinc-400 font-mono'}>ID:</span>
              <span className={hasLandscapeBackdrop ? 'font-mono text-white' : 'font-mono text-zinc-700 dark:text-zinc-300'}>
                {citizenId.substring(0, 8)}...{citizenId.substring(citizenId.length - 4)}
              </span>
              <button
                onClick={onCopyId}
                className="hover:text-orange-500 dark:hover:text-orange-400 p-0.5 transition-colors"
                title="Copy Citizen UUID"
              >
                {copiedId ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
              </button>
            </div>

            <div
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border ${
                hasLandscapeBackdrop
                  ? 'bg-black/45 text-zinc-100 border-white/15 backdrop-blur-sm'
                  : 'bg-zinc-100 dark:bg-zinc-800/60 border-zinc-200 dark:border-zinc-700/50'
              }`}
            >
              <Clock size={12} className={hasLandscapeBackdrop ? 'text-zinc-300' : 'text-zinc-400'} />
              <span>Member since {memberSinceDate}</span>
            </div>

            <div
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border ${
                hasLandscapeBackdrop
                  ? 'bg-black/45 text-zinc-100 border-white/15 backdrop-blur-sm'
                  : 'bg-zinc-100 dark:bg-zinc-800/60 border-zinc-200 dark:border-zinc-700/50'
              }`}
            >
              <Shield size={12} className="text-orange-500" />
              <span>Reputation: {reputationScore ?? 100}/100</span>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-center md:justify-start gap-2">
            <div className="inline-flex items-center gap-2 text-xs bg-zinc-50 dark:bg-zinc-900/80 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800">
              <Wallet size={14} className="text-orange-500 shrink-0" />
              {walletAddress ? (
                <>
                  <span className="font-mono text-zinc-700 dark:text-zinc-300">
                    {walletAddress.substring(0, 6)}...{walletAddress.substring(walletAddress.length - 4)}
                  </span>
                  <button
                    onClick={onCopyWallet}
                    className="hover:text-orange-500 dark:hover:text-orange-400 transition-colors"
                    title="Copy Wallet Address"
                  >
                    {copiedWallet ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  </button>
                </>
              ) : (
                <span className="text-zinc-400 italic">No Web3 wallet linked</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {children && <div className="relative z-10">{children}</div>}
    </div>
  );
}

'use client';

import React, { useRef } from 'react';
import { Check, Loader2, Trash2, Upload } from 'lucide-react';

interface ProfileEditFormProps {
  displayName: string;
  username: string;
  walletAddress: string;
  avatarUrl: string | null;
  initialLetter: string;
  isSaving: boolean;
  isUploadingAvatar: boolean;
  onDisplayNameChange: (value: string) => void;
  onUsernameChange: (value: string) => void;
  onWalletAddressChange: (value: string) => void;
  onAvatarFileSelected: (file: File) => void;
  onRemoveAvatar: () => void;
  onCancel: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

/** Inline citizen profile edit form for display alias, public username, wallet, and avatar. */
export function ProfileEditForm({
  displayName,
  username,
  walletAddress,
  avatarUrl,
  initialLetter,
  isSaving,
  isUploadingAvatar,
  onDisplayNameChange,
  onUsernameChange,
  onWalletAddressChange,
  onAvatarFileSelected,
  onRemoveAvatar,
  onCancel,
  onSubmit,
}: ProfileEditFormProps) {
  const editFileInputRef = useRef<HTMLInputElement>(null);

  return (
    <form
      onSubmit={onSubmit}
      className="mt-6 pt-6 border-t border-zinc-200 dark:border-zinc-800/80 space-y-4 animate-in fade-in duration-200"
    >
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label
            htmlFor="profile-edit-display-name"
            className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5"
          >
            Citizen Display Alias
          </label>
          <input
            id="profile-edit-display-name"
            type="text"
            value={displayName}
            onChange={(e) => onDisplayNameChange(e.target.value)}
            placeholder="e.g. NeoCow, CipherKnight"
            maxLength={32}
            required
            className="w-full px-3.5 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 dark:focus:border-orange-500 text-zinc-900 dark:text-zinc-100 transition-colors"
          />
        </div>

        <div>
          <label
            htmlFor="profile-edit-username"
            className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5"
          >
            Public Username
          </label>
          <input
            id="profile-edit-username"
            type="text"
            value={username}
            onChange={(e) => onUsernameChange(e.target.value.toLowerCase().replace(/\s+/g, ''))}
            placeholder="e.g. neocow"
            maxLength={32}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="w-full px-3.5 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 dark:focus:border-orange-500 text-zinc-900 dark:text-zinc-100 font-mono transition-colors"
          />
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
            3–32 lowercase letters, numbers, or underscores
          </p>
        </div>

        <div>
          <label
            htmlFor="profile-edit-wallet"
            className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5"
          >
            Linked Web3 / Identity Wallet
          </label>
          <input
            id="profile-edit-wallet"
            type="text"
            value={walletAddress}
            onChange={(e) => onWalletAddressChange(e.target.value)}
            placeholder="0x... (Ethereum) or Solana address"
            className="w-full px-3.5 py-2 text-sm bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-lg outline-none focus:border-orange-500 dark:focus:border-orange-500 text-zinc-900 dark:text-zinc-100 font-mono transition-colors"
          />
        </div>
      </div>

      <div className="p-4 bg-zinc-50 dark:bg-zinc-900/50 rounded-xl border border-zinc-200 dark:border-zinc-800">
        <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-2">
          Profile Avatar Picture
        </label>
        <div className="flex flex-col sm:flex-row items-center gap-4">
          <div className="w-16 h-16 rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-800 flex items-center justify-center shrink-0 border border-zinc-300 dark:border-zinc-700">
            {avatarUrl ? (
              <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
            ) : (
              <span className="font-bold text-xl text-zinc-500">{initialLetter}</span>
            )}
          </div>

          <div className="flex-1 flex flex-wrap items-center gap-3">
            <input
              type="file"
              ref={editFileInputRef}
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onAvatarFileSelected(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => editFileInputRef.current?.click()}
              disabled={isUploadingAvatar}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-orange-600 hover:bg-orange-500 text-white transition-colors flex items-center gap-2 disabled:opacity-50"
            >
              {isUploadingAvatar ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              {isUploadingAvatar ? 'Uploading Image...' : 'Upload Image (PNG, JPG, WebP)'}
            </button>

            {avatarUrl && (
              <button
                type="button"
                onClick={onRemoveAvatar}
                disabled={isUploadingAvatar}
                className="px-3 py-2 text-xs font-medium rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 transition-colors flex items-center gap-1.5"
              >
                <Trash2 size={13} />
                Remove
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-xs font-medium rounded-lg bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 transition-colors"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSaving || isUploadingAvatar}
          className="px-5 py-2 text-xs font-semibold rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white shadow-md shadow-orange-600/20 transition-colors flex items-center gap-1.5"
        >
          {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
          {isSaving ? 'Saving Updates...' : 'Save Profile'}
        </button>
      </div>
    </form>
  );
}

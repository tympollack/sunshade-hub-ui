'use server';

import { createSSRClient } from '../../../utils/supabase/server';
import { revalidatePath } from 'next/cache';
import { validateProfileUsername } from '../../../lib/username';

export interface UpdateProfileParams {
  username?: string | null;
  displayName?: string;
  walletAddress?: string;
  avatarUrl?: string | null;
  publicProfileEnabled?: boolean;
  publicBio?: string;
  publicLinks?: Record<string, string>;
  featuredAchievementIds?: string[];
}

export interface UpdateProfileResult {
  success: boolean;
  message?: string;
  error?: string;
  data?: {
    username?: string | null;
    display_name?: string;
    wallet_address?: string | null;
    avatar_url?: string | null;
    public_profile_enabled?: boolean;
    public_bio?: string | null;
    public_links?: Record<string, string>;
    featured_achievement_ids?: string[];
  };
}

function isValidAvatarUrl(urlStr: string): boolean {
  if (typeof urlStr !== 'string' || !urlStr.trim()) return false;
  if (/^data:image\/(jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(urlStr)) {
    return true;
  }
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'assets.sunshade.icu' ||
      hostname.endsWith('.sunshade.icu') ||
      hostname.endsWith('.supabase.co')
    ) {
      return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

export async function updateCitizenProfile(params: UpdateProfileParams): Promise<UpdateProfileResult> {
  try {
    const supabase = await createSSRClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: 'Unauthorized. Please sign in.' };
    }

    const updates: Record<string, any> = {};

    if (params.username !== undefined) {
      if (params.username === null || params.username.trim() === '') {
        if (params.publicProfileEnabled === true) {
          return {
            success: false,
            error: 'Choose a username (3–32 lowercase letters, numbers, or underscores) before enabling your public profile.',
          };
        }
        if (params.username === null) {
          updates.username = null;
        }
      } else {
        const validation = validateProfileUsername(params.username);
        if (!validation.valid) {
          return { success: false, error: validation.error };
        }
        updates.username = validation.normalized;
      }
    }

    if (params.displayName !== undefined && params.displayName !== '') {
      const trimmed = params.displayName.trim();
      if (trimmed.length < 2) {
        return { success: false, error: 'Display name must be at least 2 characters.' };
      }
      if (trimmed.length > 32) {
        return { success: false, error: 'Display name cannot exceed 32 characters.' };
      }
      updates.display_name = trimmed;
    }

    if (params.walletAddress !== undefined) {
      const trimmed = params.walletAddress.trim();
      if (trimmed.length > 0) {
        if (!/^(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(trimmed)) {
          return { success: false, error: 'Invalid wallet address format (Ethereum 0x... or Solana base58 expected).' };
        }
        updates.wallet_address = trimmed;
      } else {
        updates.wallet_address = null;
      }
    }

    if (params.publicProfileEnabled !== undefined) {
      updates.public_profile_enabled = params.publicProfileEnabled === true;
    }

    if (params.publicBio !== undefined) {
      const trimmed = params.publicBio.trim();
      if (trimmed.length > 280) {
        return { success: false, error: 'Public bio cannot exceed 280 characters.' };
      }
      updates.public_bio = trimmed || null;
    }

    if (params.publicLinks !== undefined) {
      const cleanLinks: Record<string, string> = {};
      for (const [key, value] of Object.entries(params.publicLinks || {})) {
        const cleanKey = key.trim().slice(0, 32);
        const cleanValue = String(value).trim().slice(0, 300);
        if (!cleanKey || !cleanValue) continue;
        try {
          const url = new URL(cleanValue);
          if (url.protocol === 'https:') cleanLinks[cleanKey] = url.toString();
        } catch {
          return { success: false, error: 'Public links must be valid HTTPS URLs.' };
        }
      }
      updates.public_links = cleanLinks;
    }

    if (params.featuredAchievementIds !== undefined) {
      const ids = Array.from(new Set(params.featuredAchievementIds.map((id) => String(id).trim()).filter(Boolean)));
      if (ids.length > 4) {
        return { success: false, error: 'You can pin up to 4 featured achievements.' };
      }
      if (ids.some((id) => id.length > 120)) {
        return { success: false, error: 'Featured achievement identifiers are too long.' };
      }
      updates.featured_achievement_ids = ids;
    }

    if (params.avatarUrl !== undefined) {
      if (params.avatarUrl !== null && !isValidAvatarUrl(params.avatarUrl)) {
        return { success: false, error: 'Invalid avatar URL format or origin.' };
      }

      await supabase.auth.updateUser({
        data: { avatar_url: params.avatarUrl },
      });
    }

    if (Object.keys(updates).length > 0) {
      const { error: updateError } = await supabase
        .from('profiles')
        .update(updates)
        .eq('id', user.id);

      if (updateError) {
        const errorText = `${updateError.message || ''} ${updateError.details || ''} ${updateError.hint || ''}`.toLowerCase();
        if (updateError.code === '23505') {
          if (errorText.includes('username')) {
            return { success: false, error: 'That username is already taken. Please choose another one.' };
          }
          if (errorText.includes('wallet')) {
            return { success: false, error: 'This wallet address is already linked to another citizen account.' };
          }
          if (updates.username !== undefined && updates.wallet_address === undefined) {
            return { success: false, error: 'That username is already taken. Please choose another one.' };
          }
          return { success: false, error: 'This wallet address is already linked to another citizen account.' };
        }
        if (updateError.code === '23514' || errorText.includes('chk_profiles_public_username_required')) {
          return {
            success: false,
            error: 'A username is required before enabling your public profile. Set a username and try again.',
          };
        }
        if (errorText.includes('chk_profiles_username_format')) {
          return {
            success: false,
            error: 'Username must be 3–32 characters using only lowercase letters, numbers, and underscores.',
          };
        }
        return { success: false, error: updateError.message || 'Failed to update profile.' };
      }
    }

    revalidatePath('/dashboard');

    return {
      success: true,
      message: 'Profile updated successfully.',
      data: {
        username: updates.username,
        display_name: updates.display_name,
        wallet_address: updates.wallet_address,
        avatar_url: params.avatarUrl,
        public_profile_enabled: updates.public_profile_enabled,
        public_bio: updates.public_bio,
        public_links: updates.public_links,
        featured_achievement_ids: updates.featured_achievement_ids,
      },
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'An unexpected error occurred.' };
  }
}

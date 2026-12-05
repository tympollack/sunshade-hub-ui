'use client';

import React, { useState } from 'react';
import { AvatarChip } from '@digitalcanopy/ui';

const INLINE_LEGACY_AVATAR_PATTERN = /^data:image\/(jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/;

type AvatarChipProps = React.ComponentProps<typeof AvatarChip>;

function getInitials(name?: string | null): string {
  if (!name || !name.trim()) return '?';
  const cleaned = name.trim().replace(/^@/, '');
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function getInlineLegacyAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return INLINE_LEGACY_AVATAR_PATTERN.test(trimmed) ? trimmed : null;
}

interface LegacyInlineAvatarImageProps {
  url: string;
  testID: string;
  children: React.ReactNode;
}

function LegacyInlineAvatarImage({ url, testID, children }: LegacyInlineAvatarImageProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (failedUrl === url) return <>{children}</>;

  return (
    <img
      src={url}
      alt=""
      aria-hidden="true"
      data-testid={`${testID}-legacy-img`}
      className="h-full w-full object-cover"
      onError={() => setFailedUrl(url)}
    />
  );
}

/**
 * AvatarChip wrapper that preserves inline legacy uploads whose MIME types are
 * broader than the pre-rendered Studio formats accepted by @digitalcanopy/ui.
 */
export function AvatarChipWithLegacyFallback({
  userId,
  src,
  fallbackUrl,
  displayName,
  alt,
  size,
  resolution,
  shape,
  bordered,
  hookOptions,
  fallback,
  className,
  style,
  testID = 'canopy-avatar-chip',
}: AvatarChipProps) {
  const inlineLegacyUrl = getInlineLegacyAvatarUrl(fallbackUrl);
  const fallbackContent = fallback ?? <span>{getInitials(displayName)}</span>;

  return (
    <AvatarChip
      userId={userId}
      src={src}
      fallbackUrl={inlineLegacyUrl ? null : fallbackUrl}
      displayName={displayName}
      alt={alt}
      size={size}
      resolution={resolution}
      shape={shape}
      bordered={bordered}
      hookOptions={hookOptions}
      className={className}
      style={style}
      testID={testID}
      fallback={
        inlineLegacyUrl ? (
          <LegacyInlineAvatarImage url={inlineLegacyUrl} testID={testID}>
            {fallbackContent}
          </LegacyInlineAvatarImage>
        ) : (
          fallback
        )
      }
    />
  );
}

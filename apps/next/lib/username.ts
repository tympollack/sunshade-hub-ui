export const PROFILE_USERNAME_PATTERN = /^[a-z0-9_]{3,32}$/;

/** Normalize a raw handle input by trimming whitespace and lowercasing. */
export function normalizeProfileUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Validate a profile username against the database handle format constraint. */
export function validateProfileUsername(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizeProfileUsername(raw);

  if (!normalized) {
    return {
      valid: false,
      normalized,
      error: 'A username is required (3–32 lowercase letters, numbers, or underscores).',
    };
  }

  if (normalized.length < 3 || normalized.length > 32) {
    return {
      valid: false,
      normalized,
      error: 'Username must be between 3 and 32 characters.',
    };
  }

  if (!PROFILE_USERNAME_PATTERN.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Username can only contain lowercase letters, numbers, and underscores.',
    };
  }

  return { valid: true, normalized };
}

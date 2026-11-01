import crypto from 'crypto';

/**
 * Centralized Security Configuration & Fail-Closed Startup Validation
 * 
 * Rules:
 * 1. Both JWT_SECRET and TURN_SECRET must be defined and non-empty.
 * 2. Both secrets must be at least 32 characters in length.
 * 3. Startup fails immediately (throws descriptive Error) if either is missing or < 32 chars.
 * 4. Fallback strings are strictly eliminated across all modules.
 * 5. Optional TURN_SECRET_PREVIOUS (used during staged A -> A+B -> B rotation) must also
 *    be at least 32 characters when provided.
 */

export interface SecurityConfig {
  jwtSecret: string;
  turnSecret: string;
  turnSecretPrevious?: string;
}

export const MIN_SECRET_LENGTH = 32;

/**
 * Validates critical security configuration at application/service startup.
 * Throws an explicit fatal Error if requirements are not met (fail-closed).
 */
export function validateSecurityConfig(): SecurityConfig {
  const jwtSecret = process.env.JWT_SECRET;
  const turnSecret = process.env.TURN_SECRET;
  const turnSecretPrevious = process.env.TURN_SECRET_PREVIOUS;

  const errors: string[] = [];

  if (!jwtSecret || typeof jwtSecret !== 'string' || jwtSecret.trim() === '') {
    errors.push('JWT_SECRET is missing or empty');
  } else if (jwtSecret.length < MIN_SECRET_LENGTH) {
    errors.push(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters long (got ${jwtSecret.length})`);
  }

  if (!turnSecret || typeof turnSecret !== 'string' || turnSecret.trim() === '') {
    errors.push('TURN_SECRET is missing or empty');
  } else if (turnSecret.length < MIN_SECRET_LENGTH) {
    errors.push(`TURN_SECRET must be at least ${MIN_SECRET_LENGTH} characters long (got ${turnSecret.length})`);
  }

  if (turnSecretPrevious !== undefined && turnSecretPrevious.trim() !== '') {
    if (turnSecretPrevious.length < MIN_SECRET_LENGTH) {
      errors.push(`TURN_SECRET_PREVIOUS must be at least ${MIN_SECRET_LENGTH} characters long when set (got ${turnSecretPrevious.length})`);
    }
  }

  if (errors.length > 0) {
    const errorMsg = `[SECURITY FATAL] Centralized security validation failed:\n  - ${errors.join('\n  - ')}`;
    throw new Error(errorMsg);
  }

  return {
    jwtSecret: jwtSecret!,
    turnSecret: turnSecret!,
    ...(turnSecretPrevious && turnSecretPrevious.trim() !== '' ? { turnSecretPrevious } : {}),
  };
}

/**
 * Retrieves the validated JWT_SECRET.
 * Throws immediately if missing or shorter than MIN_SECRET_LENGTH.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`[SECURITY FATAL] JWT_SECRET is invalid or not configured (min length: ${MIN_SECRET_LENGTH})`);
  }
  return secret;
}

/**
 * Retrieves the validated TURN_SECRET.
 * Throws immediately if missing or shorter than MIN_SECRET_LENGTH.
 */
export function getTurnSecret(): string {
  const secret = process.env.TURN_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`[SECURITY FATAL] TURN_SECRET is invalid or not configured (min length: ${MIN_SECRET_LENGTH})`);
  }
  return secret;
}

/**
 * Retrieves the optional previous TURN secret during a staged secret rotation window (A -> A+B -> B).
 * Returns undefined if not configured. Throws if configured but shorter than MIN_SECRET_LENGTH.
 */
export function getTurnSecretPrevious(): string | undefined {
  const secret = process.env.TURN_SECRET_PREVIOUS;
  if (!secret || secret.trim() === '') {
    return undefined;
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`[SECURITY FATAL] TURN_SECRET_PREVIOUS is invalid (min length: ${MIN_SECRET_LENGTH})`);
  }
  return secret;
}

/**
 * Returns all currently accepted TURN secrets in priority order ([active, previous?]).
 */
export function getAcceptedTurnSecrets(): string[] {
  const active = getTurnSecret();
  const previous = getTurnSecretPrevious();
  if (previous && previous !== active) {
    return [active, previous];
  }
  return [active];
}

/**
 * Computes a non-reversible 8-character SHA-256 hex fingerprint of a secret
 * for safe multi-replica consistency checks without exposing secret material.
 */
export function getSecretFingerprint(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex').slice(0, 8);
}

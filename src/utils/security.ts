import bcrypt from 'bcryptjs';
import { logger } from '../logger';

const BCRYPT_SALT_ROUNDS = 10;
// Standard bcrypt hash: $2a$, $2b$, or $2y$ + 2 digit cost + $ + 53 base64 characters = 60 chars
const BCRYPT_HASH_PREFIX = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/**
 * Hashes a room access PIN using bcrypt with a salt.
 */
export async function hashPin(pin: string): Promise<string> {
  if (!pin || pin.trim() === '') {
    throw new Error('Access PIN to hash cannot be empty');
  }
  return bcrypt.hash(pin.trim(), BCRYPT_SALT_ROUNDS);
}

/**
 * Verifies a candidate PIN against a stored bcrypt hash or legacy plaintext PIN.
 * Backward-compatible: If the stored value is not a bcrypt hash, it falls back to
 * direct equality comparison and logs a security notice for migration.
 */
export async function verifyPin(
  candidatePin: string | undefined | null,
  storedPinOrHash: string | undefined | null
): Promise<boolean> {
  if (!candidatePin || !storedPinOrHash) {
    return false;
  }

  const trimmedCandidate = candidatePin.trim();

  // If the stored value matches standard bcrypt hash pattern
  if (BCRYPT_HASH_PREFIX.test(storedPinOrHash)) {
    try {
      return await bcrypt.compare(trimmedCandidate, storedPinOrHash);
    } catch (err) {
      logger.error('Error verifying bcrypt PIN hash', err);
      return false;
    }
  }

  // Backward-compatible legacy plaintext fallback
  const matches = trimmedCandidate === storedPinOrHash;
  if (matches) {
    logger.warn('Legacy plaintext PIN matched. PIN will be migrated on next room update.');
  }
  return matches;
}

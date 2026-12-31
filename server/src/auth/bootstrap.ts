/**
 * Bootstrap: reads ADMIN_TOKEN from env and creates exactly one `human` token.
 * Idempotent across restarts — does NOT create a duplicate if a human token
 * with label 'admin' already exists.
 *
 * SECURITY:
 *  - The ADMIN_TOKEN raw value is only used to hash and store; it is NOT logged.
 *  - If ADMIN_TOKEN is not set, bootstrap is skipped (server can still run if a
 *    human token was created previously).
 */
import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { logger } from '../logger.js';
import { hashSecret } from './mint.js';
import { listActiveTokens, listTokens } from '../db/repositories/token.js';
import { verifyHashConstantTime } from './resolve.js';
import { insertToken } from '../db/repositories/token.js';

export const BOOTSTRAP_LABEL = 'admin';

export interface BootstrapResult {
  created: boolean;
  tokenId: string | null;
}

/**
 * Ensures exactly one active `human` token with label 'admin' exists.
 * Re-runs are safe (idempotent): if the token already exists, nothing is created.
 *
 * @param db - database connection (already migrated)
 * @param adminToken - raw ADMIN_TOKEN secret (from env); undefined means skip
 * @returns BootstrapResult indicating whether a new token was created
 */
export function bootstrapAdminToken(
  db: Database.Database,
  adminToken: string | undefined
): BootstrapResult {
  if (!adminToken) {
    logger.info({ msg: 'ADMIN_TOKEN not set; skipping bootstrap' });
    return { created: false, tokenId: null };
  }

  // Idempotency: check if an unscoped human token labelled 'admin' already exists
  const allActiveTokens = listActiveTokens(db);
  const existing = allActiveTokens.find(
    t => t.role === 'human' && t.project_id === null && t.label === BOOTSTRAP_LABEL
  );
  if (existing) {
    logger.info({ msg: 'Bootstrap: human admin token already exists', token_id: existing.id });
    return { created: false, tokenId: existing.id };
  }

  // Revocation is permanent: a restart must not bring the same secret back.
  const revoked = listTokens(db).find(
    t => t.revoked_at !== null && verifyHashConstantTime(adminToken, t.secret_hash)
  );
  if (revoked) {
    logger.warn({
      msg: 'Bootstrap: ADMIN_TOKEN belongs to a revoked token; skipping. Set a new ADMIN_TOKEN.',
      token_id: revoked.id,
    });
    return { created: false, tokenId: null };
  }

  // SECURITY: hash the ADMIN_TOKEN; never log its value
  const secret_hash = hashSecret(adminToken);
  const tokenId = `tk_${randomBytes(16).toString('hex')}`;
  const token = insertToken(db, {
    id: tokenId,
    role: 'human',
    label: BOOTSTRAP_LABEL,
    secret_hash,
  });
  logger.info({ msg: 'Bootstrap: created human admin token', token_id: token.id });
  return { created: true, tokenId: token.id };
}

import jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { query, withTransaction } from '../../lib/db';
import { cacheGet, cacheSet, getRedis } from '../../lib/cache';
import { logger } from '../../lib/logger';
import { AppResult, ok, err, UUID } from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// Auth Module
// Supports both local JWT (dev) and OIDC (prod). Switch via AUTH_MODE env var.
// ─────────────────────────────────────────────────────────────────────────────

export interface TokenPayload {
  sub: string;       // user_id
  email: string;
  jti: string;       // token ID for revocation
  tenant_id?: string;
  iat: number;
  exp: number;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: 'Bearer';
}

const ACCESS_TOKEN_EXPIRY = (process.env.JWT_EXPIRY ?? '8h') as `${number}${'s'|'m'|'h'|'d'}`;
const REFRESH_TOKEN_EXPIRY = '30d' as `${number}${'s'|'m'|'h'|'d'}`;
const REVOKED_TOKEN_TTL = 8 * 3600 + 300; // access token expiry + buffer

// ── Local auth (email + password) ─────────────────────────────────────────────

export async function loginLocal(
  email: string,
  password: string,
  tenantId?: UUID
): Promise<AppResult<AuthTokens>> {
  const result = await query(
    'SELECT id, email, password_hash, is_active FROM users WHERE email = $1',
    [email.toLowerCase()]
  );

  if (result.rows.length === 0) {
    // Timing-safe: still hash even on not-found
    await bcrypt.hash(password, 10);
    return err('UNAUTHORIZED', 'Invalid credentials');
  }

  const user = result.rows[0];

  if (!user.is_active) {
    return err('UNAUTHORIZED', 'Account is deactivated');
  }

  if (!user.password_hash) {
    return err('UNAUTHORIZED', 'Password authentication not configured for this account');
  }

  const valid = await bcrypt.compare(password, user.password_hash as string);
  if (!valid) {
    await logSecurityEvent(user.id as UUID, tenantId ?? null, 'LOGIN_FAILED', { email });
    return err('UNAUTHORIZED', 'Invalid credentials');
  }

  await logSecurityEvent(user.id as UUID, tenantId ?? null, 'LOGIN_SUCCESS', { email });
  return ok(await issueTokens(user.id as UUID, user.email as string, tenantId));
}

// ── Token issuance ────────────────────────────────────────────────────────────

export async function issueTokens(
  userId: UUID,
  email: string,
  tenantId?: UUID
): Promise<AuthTokens> {
  const jti = uuidv4();
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET not configured');

  const payload: Omit<TokenPayload, 'iat' | 'exp'> = {
    sub: userId,
    email,
    jti,
    ...(tenantId ? { tenant_id: tenantId } : {}),
  };

  const access_token = jwt.sign(payload, secret, {
    expiresIn: ACCESS_TOKEN_EXPIRY,
    issuer: 'greenfield',
  });

  const refresh_token = jwt.sign(
    { sub: userId, jti: uuidv4(), type: 'refresh', tenant_id: tenantId },
    secret,
    { expiresIn: REFRESH_TOKEN_EXPIRY, issuer: 'greenfield' }
  );

  return {
    access_token,
    refresh_token,
    expires_in: 8 * 3600,
    token_type: 'Bearer',
  };
}

// ── Token verification ────────────────────────────────────────────────────────

export async function verifyToken(token: string): Promise<TokenPayload | null> {
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET not configured');

    const decoded = jwt.verify(token, secret, {
      issuer: 'greenfield',
    }) as TokenPayload;

    // Check revocation list (Redis-cached)
    const isRevoked = await cacheGet<boolean>(`revoked:${decoded.jti}`);
    if (isRevoked) return null;

    // Double-check DB
    const revoked = await query(
      'SELECT jti FROM revoked_tokens WHERE jti = $1',
      [decoded.jti]
    );
    if (revoked.rows.length > 0) {
      await cacheSet(`revoked:${decoded.jti}`, true, REVOKED_TOKEN_TTL);
      return null;
    }

    return decoded;
  } catch {
    return null;
  }
}

// ── OIDC token verification ───────────────────────────────────────────────────

const jwksClients = new Map<string, ReturnType<typeof jwksClient>>();

export async function verifyOidcToken(
  token: string,
  tenantId: UUID
): Promise<TokenPayload | null> {
  try {
    const configResult = await query(
      'SELECT issuer, jwks_uri, audience, tenant_claim FROM tenant_oidc_config WHERE tenant_id = $1',
      [tenantId]
    );

    if (configResult.rows.length === 0) return null;
    const config = configResult.rows[0];

    if (!jwksClients.has(tenantId)) {
      jwksClients.set(
        tenantId,
        jwksClient({
          jwksUri: config.jwks_uri as string,
          cache: true,
          cacheMaxEntries: 10,
          cacheMaxAge: 3600_000,
        })
      );
    }

    const client = jwksClients.get(tenantId)!;
    const header = jwt.decode(token, { complete: true })?.header;
    if (!header?.kid) return null;

    const key = await client.getSigningKey(header.kid);
    const signingKey = key.getPublicKey();

    const decoded = jwt.verify(token, signingKey, {
      issuer: config.issuer as string,
      audience: config.audience as string | undefined,
    }) as Record<string, unknown>;

    return {
      sub: decoded.sub as string,
      email: (decoded.email ?? '') as string,
      jti: (decoded.jti ?? decoded.sub) as string,
      tenant_id: tenantId,
      iat: decoded.iat as number,
      exp: decoded.exp as number,
    };
  } catch (error) {
    logger.warn('OIDC token verification failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

// ── Token revocation ──────────────────────────────────────────────────────────

export async function revokeToken(jti: string, userId: UUID): Promise<void> {
  await query(
    `INSERT INTO revoked_tokens (jti, user_id, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '${REVOKED_TOKEN_TTL} seconds')
     ON CONFLICT (jti) DO NOTHING`,
    [jti, userId]
  );
  await cacheSet(`revoked:${jti}`, true, REVOKED_TOKEN_TTL);
}

// ── Refresh token handling ────────────────────────────────────────────────────

export async function refreshTokens(
  refreshToken: string
): Promise<AppResult<AuthTokens>> {
  const secret = process.env.JWT_SECRET;
  if (!secret) return err('INTERNAL_ERROR', 'JWT_SECRET not configured');

  try {
    const decoded = jwt.verify(refreshToken, secret) as {
      sub: string;
      jti: string;
      type?: string;
      tenant_id?: string;
    };

    if (decoded.type !== 'refresh') {
      return err('UNAUTHORIZED', 'Invalid token type');
    }

    // Invalidate old refresh token
    await revokeToken(decoded.jti, decoded.sub);

    const userResult = await query(
      'SELECT id, email FROM users WHERE id = $1 AND is_active = TRUE',
      [decoded.sub]
    );
    if (userResult.rows.length === 0) {
      return err('UNAUTHORIZED', 'User not found');
    }

    const user = userResult.rows[0];
    return ok(
      await issueTokens(user.id as UUID, user.email as string, decoded.tenant_id)
    );
  } catch {
    return err('UNAUTHORIZED', 'Invalid or expired refresh token');
  }
}

// ── Security audit log ────────────────────────────────────────────────────────

export async function logSecurityEvent(
  userId: UUID | null,
  tenantId: UUID | null,
  eventType: string,
  metadata: Record<string, unknown>
): Promise<void> {
  try {
    await query(
      `INSERT INTO security_audit_log (user_id, tenant_id, event_type, metadata)
       VALUES ($1, $2, $3, $4)`,
      [userId, tenantId, eventType, JSON.stringify(metadata)]
    );
  } catch (error) {
    logger.error('Failed to write security audit log', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// ── Password management ───────────────────────────────────────────────────────

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function createUser(
  email: string,
  displayName: string,
  password?: string
): Promise<AppResult<{ id: UUID }>> {
  const existing = await query('SELECT id FROM users WHERE email = $1', [
    email.toLowerCase(),
  ]);
  if (existing.rows.length > 0) {
    return err('VALIDATION_ERROR', 'Email already registered');
  }

  const hash = password ? await hashPassword(password) : null;
  const result = await query(
    `INSERT INTO users (email, display_name, password_hash)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [email.toLowerCase(), displayName, hash]
  );

  return ok({ id: result.rows[0].id as UUID });
}

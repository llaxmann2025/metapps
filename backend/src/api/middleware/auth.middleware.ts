import { Request, Response, NextFunction } from 'express';
import { verifyToken, verifyOidcToken } from '../../modules/auth/auth.service';
import { getActorContext } from '../../lib/actor';
import { logger } from '../../lib/logger';

// ─────────────────────────────────────────────────────────────────────────────
// Auth Middleware
// Validates Bearer token, resolves full ActorContext.
// Never trusts client-supplied role data.
// ─────────────────────────────────────────────────────────────────────────────

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      actor: import('../../lib/types').ActorContext;
      tenantId: string | null;
    }
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: 'Missing Bearer token' });
    return;
  }

  const token = authHeader.slice(7);
  const tenantId = (req.headers['x-tenant-id'] as string) || null;

  let decoded: { sub: string; email: string; jti: string; tenant_id?: string } | null = null;

  // Try local JWT first, then OIDC
  const authMode = process.env.AUTH_MODE ?? 'local';

  if (authMode === 'oidc' && tenantId) {
    decoded = await verifyOidcToken(token, tenantId);
  }

  if (!decoded) {
    decoded = await verifyToken(token);
  }

  if (!decoded) {
    res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired token' });
    return;
  }

  const resolvedTenantId = tenantId ?? decoded.tenant_id ?? null;

  try {
    const actor = await getActorContext(decoded.sub, resolvedTenantId);

    if (!actor.email) {
      res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: 'User not found or inactive' });
      return;
    }

    req.actor = actor;
    req.tenantId = resolvedTenantId;
    next();
  } catch (error) {
    logger.error('Error resolving actor context', {
      user_id: decoded.sub,
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: 'Authentication error' });
  }
}

export function requireTenantAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.actor?.is_tenant_admin) {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Tenant admin role required',
    });
    return;
  }
  next();
}

export function requireGlobalAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.actor?.is_global_admin) {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Global admin role required',
    });
    return;
  }
  next();
}

export function requireTenantMembership(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.tenantId || !req.actor?.tenant_role) {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Tenant membership required. Provide X-Tenant-ID header.',
    });
    return;
  }
  next();
}

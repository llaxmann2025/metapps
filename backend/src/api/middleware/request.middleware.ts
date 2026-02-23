import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import rateLimit from 'express-rate-limit';
import { httpRequestDuration } from '../../lib/metrics';
import { logger } from '../../lib/logger';

// ── Request ID ────────────────────────────────────────────────────────────────

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requestId = (req.headers['x-request-id'] as string) || uuidv4();
  req.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  next();
}

// ── Request logging ───────────────────────────────────────────────────────────

export function requestLogger(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const startTime = Date.now();
  const end = res.end.bind(res);

  res.end = function (...args: Parameters<typeof end>) {
    const duration = (Date.now() - startTime) / 1000;

    httpRequestDuration.observe(
      { method: req.method, route: req.route?.path ?? req.path, status: String(res.statusCode) },
      duration
    );

    logger.info('Request', {
      request_id: req.requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: Date.now() - startTime,
      user_id: req.actor?.user_id,
      tenant_id: req.tenantId,
    });

    return end(...args);
  };

  next();
}

// ── Rate limiting ─────────────────────────────────────────────────────────────

export const apiRateLimit = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? '60000'),
  max: parseInt(process.env.RATE_LIMIT_MAX ?? '200'),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.tenantId ?? req.ip ?? 'anonymous',
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    message: 'Too many requests. Please slow down.',
  },
});

export const strictRateLimit = rateLimit({
  windowMs: 60_000,
  max: 10,
  keyGenerator: (req) => req.ip ?? 'anonymous',
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    message: 'Too many login attempts. Please wait.',
  },
});

// ── Global error handler ──────────────────────────────────────────────────────

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  logger.error('Unhandled error', {
    request_id: req.requestId,
    error: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
  });

  res.status(500).json({
    ok: false,
    code: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred',
    request_id: req.requestId,
  });
}

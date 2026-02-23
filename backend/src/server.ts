import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import { getPool } from './lib/db';
import { getRedis } from './lib/cache';
import { logger } from './lib/logger';
import { requestIdMiddleware, requestLogger, apiRateLimit, errorHandler } from './api/middleware/request.middleware';
import routes from './api/routes/index';
import { startEffectsRunner } from './modules/effects/effects.runner';
import { startScheduler } from './modules/scheduler/scheduler.service';

async function bootstrap() {
  const app = express();

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'"],
      },
    },
    hsts: { maxAge: 31536000, includeSubDomains: true },
  }));

  app.use(cors({
    origin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(','),
    credentials: true,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Tenant-ID', 'X-Request-ID', 'Idempotency-Key'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }));

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(requestIdMiddleware);
  app.use(requestLogger);
  app.use(apiRateLimit);
  app.set('trust proxy', 1);

  if (process.env.NODE_ENV !== 'test') {
    app.use(morgan('combined', { stream: { write: (msg) => logger.info(msg.trim()) } }));
  }

  app.use(routes);
  app.use((_req, res) => res.status(404).json({ ok: false, code: 'NOT_FOUND', message: 'Route not found' }));
  app.use(errorHandler);

  const port = parseInt(process.env.PORT ?? '3000');

  try {
    await getPool().query('SELECT 1');
    logger.info('Database connection established');
  } catch (err) {
    logger.error('Failed to connect to database', { error: err });
    process.exit(1);
  }

  getRedis();

  if (process.env.DISABLE_EFFECTS !== 'true') startEffectsRunner();
  if (process.env.DISABLE_SCHEDULER !== 'true') startScheduler();

  const server = app.listen(port, () => {
    logger.info('Greenfield API server started', { port, env: process.env.NODE_ENV ?? 'development', pid: process.pid });
  });

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received, shutting down gracefully`);
    server.close(async () => {
      const { closePool } = await import('./lib/db');
      const { closeRedis } = await import('./lib/cache');
      await Promise.all([closePool(), closeRedis()]);
      logger.info('Server shut down cleanly');
      process.exit(0);
    });
    setTimeout(() => { logger.error('Forced shutdown after timeout'); process.exit(1); }, 30_000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => logger.error('Unhandled promise rejection', { reason }));
  process.on('uncaughtException', (err) => { logger.error('Uncaught exception', { error: err.message, stack: err.stack }); process.exit(1); });

  return app;
}

bootstrap().catch((err) => { console.error('Fatal bootstrap error:', err); process.exit(1); });

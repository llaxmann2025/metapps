import Redis from 'ioredis';
import { logger } from './logger';

// ─────────────────────────────────────────────────────────────────────────────
// Redis Cache Abstraction
// Cloud-agnostic: works with ElastiCache, Azure Cache, GCP Memorystore, local.
// ─────────────────────────────────────────────────────────────────────────────

let client: Redis;

export function getRedis(): Redis {
  if (!client) {
    client = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: false,
    });

    client.on('error', (err) => {
      logger.error('Redis error', { error: err.message });
    });

    client.on('connect', () => {
      logger.info('Redis connected');
    });
  }
  return client;
}

export async function closeRedis(): Promise<void> {
  if (client) {
    await client.quit();
  }
}

// ── Cache helpers ─────────────────────────────────────────────────────────────

export async function cacheGet<T>(key: string): Promise<T | null> {
  const raw = await getRedis().get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function cacheSet<T>(key: string, value: T, ttlSeconds = 300): Promise<void> {
  await getRedis().setex(key, ttlSeconds, JSON.stringify(value));
}

export async function cacheDel(key: string): Promise<void> {
  await getRedis().del(key);
}

export async function cacheDelPattern(pattern: string): Promise<void> {
  const keys = await getRedis().keys(pattern);
  if (keys.length > 0) {
    await getRedis().del(...keys);
  }
}

// ── Distributed locks ─────────────────────────────────────────────────────────

export async function acquireLock(
  key: string,
  ttlSeconds = 30
): Promise<string | null> {
  const token = Math.random().toString(36).substring(2);
  const result = await getRedis().set(
    `lock:${key}`,
    token,
    'EX',
    ttlSeconds,
    'NX'
  );
  return result === 'OK' ? token : null;
}

export async function releaseLock(key: string, token: string): Promise<boolean> {
  const script = `
    if redis.call("get", KEYS[1]) == ARGV[1] then
      return redis.call("del", KEYS[1])
    else
      return 0
    end
  `;
  const result = await getRedis().eval(script, 1, `lock:${key}`, token);
  return result === 1;
}

// ── Pub/sub (internal domain events) ─────────────────────────────────────────

export async function publish(channel: string, message: Record<string, unknown>): Promise<void> {
  await getRedis().publish(channel, JSON.stringify(message));
}

export function subscribe(
  channel: string,
  handler: (message: Record<string, unknown>) => Promise<void>
): void {
  const subscriber = client.duplicate();
  subscriber.subscribe(channel);
  subscriber.on('message', async (_ch, raw) => {
    try {
      const message = JSON.parse(raw);
      await handler(message);
    } catch (err) {
      logger.error('Error handling pub/sub message', {
        channel,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

// ── Health check ──────────────────────────────────────────────────────────────

export async function checkRedisHealth(): Promise<boolean> {
  try {
    await getRedis().ping();
    return true;
  } catch {
    return false;
  }
}

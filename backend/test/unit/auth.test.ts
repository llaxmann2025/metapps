import { hashPassword, verifyToken } from '../../src/modules/auth/auth.service';
import { computeEffectKey } from '../../src/lib/fingerprint';

// Mock DB and cache to avoid real connections in unit tests
jest.mock('../../src/lib/db', () => ({
  query: jest.fn().mockResolvedValue({ rows: [] }),
  withTransaction: jest.fn().mockImplementation((fn: (c: unknown) => unknown) => fn({})),
  getPool: jest.fn().mockReturnValue({ query: jest.fn().mockResolvedValue({ rows: [] }) }),
}));

jest.mock('../../src/lib/cache', () => ({
  cacheGet: jest.fn().mockResolvedValue(null),
  cacheSet: jest.fn().mockResolvedValue(undefined),
  cacheDel: jest.fn().mockResolvedValue(undefined),
  getRedis: jest.fn(),
}));

describe('Auth Service', () => {
  describe('hashPassword', () => {
    it('returns a bcrypt hash', async () => {
      const hash = await hashPassword('myPassword123');
      expect(hash).toMatch(/^\$2[aby]\$/);
    });

    it('produces different hashes for same input', async () => {
      const h1 = await hashPassword('password');
      const h2 = await hashPassword('password');
      expect(h1).not.toBe(h2);
    });
  });

  describe('verifyToken', () => {
    beforeEach(() => {
      process.env.JWT_SECRET = 'test-secret-at-least-32-chars-long-enough';
    });

    it('returns null for invalid token', async () => {
      const result = await verifyToken('not.a.token');
      expect(result).toBeNull();
    });

    it('returns null for expired token', async () => {
      const jwt = await import('jsonwebtoken');
      const token = jwt.sign({ sub: 'user1', email: 'a@b.com', jti: 'jti1' }, process.env.JWT_SECRET!, { expiresIn: -1 });
      const result = await verifyToken(token);
      expect(result).toBeNull();
    });
  });
});

describe('computeEffectKey', () => {
  it('produces same key for same input', () => {
    const k1 = computeEffectKey('notify_actor', { template_key: 'welcome' });
    const k2 = computeEffectKey('notify_actor', { template_key: 'welcome' });
    expect(k1).toBe(k2);
  });

  it('produces different keys for different types', () => {
    const k1 = computeEffectKey('notify_actor', { template_key: 'welcome' });
    const k2 = computeEffectKey('notify_assignee', { template_key: 'welcome' });
    expect(k1).not.toBe(k2);
  });
});

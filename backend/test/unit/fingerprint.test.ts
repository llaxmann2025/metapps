import {
  computeEventFingerprint,
  computeProjectionFingerprint,
  computeEffectKey,
} from '../../src/lib/fingerprint';

describe('Fingerprinting', () => {
  describe('computeEventFingerprint', () => {
    it('produces consistent output for same inputs', () => {
      const a = computeEventFingerprint('obj-1', 5, { amount: 100, title: 'Test' });
      const b = computeEventFingerprint('obj-1', 5, { title: 'Test', amount: 100 });
      expect(a).toBe(b); // key order does not affect fingerprint
    });

    it('produces different output for different inputs', () => {
      const a = computeEventFingerprint('obj-1', 1, { amount: 100 });
      const b = computeEventFingerprint('obj-1', 2, { amount: 100 });
      expect(a).not.toBe(b);
    });

    it('returns a 64-char hex string', () => {
      const fp = computeEventFingerprint('id', 0, {});
      expect(fp).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe('computeProjectionFingerprint', () => {
    it('is deterministic', () => {
      const a = computeProjectionFingerprint('id', 3, 'approved', { x: 1 });
      const b = computeProjectionFingerprint('id', 3, 'approved', { x: 1 });
      expect(a).toBe(b);
    });

    it('differs when state changes', () => {
      const a = computeProjectionFingerprint('id', 3, 'pending', { x: 1 });
      const b = computeProjectionFingerprint('id', 3, 'approved', { x: 1 });
      expect(a).not.toBe(b);
    });
  });

  describe('computeEffectKey', () => {
    it('produces consistent key for same effect', () => {
      const a = computeEffectKey('notify_actor', { template_key: 'foo', channels: ['email'] });
      const b = computeEffectKey('notify_actor', { channels: ['email'], template_key: 'foo' });
      expect(a).toBe(b);
    });

    it('differs for different effect types', () => {
      const a = computeEffectKey('notify_actor', { template_key: 'foo' });
      const b = computeEffectKey('notify_assignee', { template_key: 'foo' });
      expect(a).not.toBe(b);
    });
  });
});

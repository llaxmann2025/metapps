import { createHash } from 'crypto';

// ─────────────────────────────────────────────────────────────────────────────
// Fingerprinting
// SHA-256 fingerprints enable tamper detection on events and projections.
// ─────────────────────────────────────────────────────────────────────────────

export function computeEventFingerprint(
  objectId: string,
  seq: number,
  payload: Record<string, unknown>
): string {
  const data = JSON.stringify({
    object_id: objectId,
    seq,
    payload: sortKeys(payload),
  });
  return createHash('sha256').update(data).digest('hex');
}

export function computeProjectionFingerprint(
  objectId: string,
  seq: number,
  currentState: string,
  payload: Record<string, unknown>
): string {
  const data = JSON.stringify({
    object_id: objectId,
    seq,
    current_state: currentState,
    payload: sortKeys(payload),
  });
  return createHash('sha256').update(data).digest('hex');
}

export function computeEffectKey(
  effectType: string,
  effectConfig: Record<string, unknown>
): string {
  const data = `${effectType}:${JSON.stringify(sortKeys(effectConfig))}`;
  return createHash('sha256').update(data).digest('hex').substring(0, 16);
}

// Deterministic JSON serialisation (sorted keys)
function sortKeys(obj: Record<string, unknown>): Record<string, unknown> {
  if (typeof obj !== 'object' || obj === null) return obj;
  return Object.keys(obj)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      const val = obj[key];
      acc[key] =
        typeof val === 'object' && val !== null && !Array.isArray(val)
          ? sortKeys(val as Record<string, unknown>)
          : val;
      return acc;
    }, {});
}

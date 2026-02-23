import axios, { AxiosError } from 'axios';
import { createHmac } from 'crypto';
import { logger } from '../../lib/logger';

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Dispatcher
// HMAC-SHA256 signed outbound webhooks. Consumers verify via X-Greenfield-Signature header.
// ─────────────────────────────────────────────────────────────────────────────

interface WebhookRequest {
  url: string;
  method: 'POST' | 'PUT';
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  timeout_ms?: number;
  secret?: string;
}

export async function dispatchWebhook(req: WebhookRequest): Promise<void> {
  const body = JSON.stringify(req.body);
  const timestamp = Math.floor(Date.now() / 1000).toString();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Greenfield-Timestamp': timestamp,
    ...req.headers,
  };

  // Sign payload if secret provided
  if (req.secret) {
    const signature = createHmac('sha256', req.secret)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    headers['X-Greenfield-Signature'] = `v1=${signature}`;
  }

  try {
    const response = await axios({
      method: req.method,
      url: req.url,
      data: body,
      headers,
      timeout: req.timeout_ms ?? 10_000,
      validateStatus: (status) => status >= 200 && status < 300,
    });

    logger.debug('Webhook delivered', {
      url: req.url,
      status: response.status,
    });
  } catch (error) {
    const axiosError = error as AxiosError;
    logger.warn('Webhook delivery failed', {
      url: req.url,
      status: axiosError.response?.status,
      error: axiosError.message,
    });
    throw error;
  }
}

// Verify incoming webhook signature (for consumers validating our requests)
export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string,
  signature: string,
  secret: string,
  toleranceSeconds = 300
): boolean {
  // Check timestamp freshness
  const ts = parseInt(timestamp);
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSeconds) {
    return false;
  }

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  // Constant-time comparison
  const sigValue = signature.replace('v1=', '');
  if (expected.length !== sigValue.length) return false;

  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ sigValue.charCodeAt(i);
  }
  return mismatch === 0;
}

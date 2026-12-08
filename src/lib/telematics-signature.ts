import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signatures for the telematics ingest.
 *
 * The provider signs `${timestamp}.${body}` with a shared secret and sends
 * both headers. Signing the timestamp with the body is what makes a captured
 * request useless to replay: change the timestamp and the signature breaks,
 * keep it and the request falls outside the window.
 */

export const SIGNATURE_HEADER = 'x-karrent-signature';
export const TIMESTAMP_HEADER = 'x-karrent-timestamp';
/** How old a signed request may be, in seconds. */
export const REPLAY_WINDOW_SECONDS = 300;

export function signTelematics(body: string, timestamp: number, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export type SignatureCheck =
  | { valid: true }
  | { valid: false; reason: 'MISSING' | 'MALFORMED' | 'EXPIRED' | 'MISMATCH' };

export function verifyTelematicsSignature(input: {
  body: string;
  signature: string | null;
  timestamp: string | null;
  secret: string;
  nowSeconds: number;
}): SignatureCheck {
  if (!input.signature || !input.timestamp) return { valid: false, reason: 'MISSING' };

  const timestamp = Number(input.timestamp);
  if (!Number.isInteger(timestamp) || !/^sha256=[0-9a-f]{64}$/.test(input.signature)) {
    return { valid: false, reason: 'MALFORMED' };
  }
  if (Math.abs(input.nowSeconds - timestamp) > REPLAY_WINDOW_SECONDS) {
    return { valid: false, reason: 'EXPIRED' };
  }

  const expected = Buffer.from(signTelematics(input.body, timestamp, input.secret));
  const received = Buffer.from(input.signature);
  // Constant-time, so the comparison leaks nothing about how much matched.
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { valid: false, reason: 'MISMATCH' };
  }
  return { valid: true };
}

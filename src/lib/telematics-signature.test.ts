import { describe, expect, it } from 'vitest';
import { signTelematics, verifyTelematicsSignature } from './telematics-signature';

const secret = 'test-secret-not-a-real-one';
const body = JSON.stringify({ deviceId: 'KT-DE-04100', readings: [] });
const now = 1_765_200_000;

describe('verifyTelematicsSignature', () => {
  it('accepts a request signed with the shared secret', () => {
    const signature = signTelematics(body, now, secret);
    expect(verifyTelematicsSignature({ body, signature, timestamp: String(now), secret, nowSeconds: now + 20 })).toEqual({ valid: true });
  });

  it('refuses a body changed after signing', () => {
    const signature = signTelematics(body, now, secret);
    const tampered = body.replace('04100', '04101');
    expect(verifyTelematicsSignature({ body: tampered, signature, timestamp: String(now), secret, nowSeconds: now }).valid).toBe(false);
  });

  it('refuses a replay outside the window, even with a valid signature', () => {
    const signature = signTelematics(body, now, secret);
    expect(verifyTelematicsSignature({ body, signature, timestamp: String(now), secret, nowSeconds: now + 301 })).toEqual({ valid: false, reason: 'EXPIRED' });
  });

  it('refuses a fresh timestamp grafted onto an old signature', () => {
    const signature = signTelematics(body, now, secret);
    expect(verifyTelematicsSignature({ body, signature, timestamp: String(now + 600), secret, nowSeconds: now + 600 })).toEqual({ valid: false, reason: 'MISMATCH' });
  });

  it('refuses the wrong secret, and missing or malformed headers', () => {
    const signature = signTelematics(body, now, 'another-secret');
    expect(verifyTelematicsSignature({ body, signature, timestamp: String(now), secret, nowSeconds: now }).valid).toBe(false);
    expect(verifyTelematicsSignature({ body, signature: null, timestamp: String(now), secret, nowSeconds: now })).toEqual({ valid: false, reason: 'MISSING' });
    expect(verifyTelematicsSignature({ body, signature: 'sha256=nothex', timestamp: String(now), secret, nowSeconds: now })).toEqual({ valid: false, reason: 'MALFORMED' });
  });
});

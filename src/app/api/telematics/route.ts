import { NextResponse } from 'next/server';
import { ingestTelematics } from '@/lib/server/telematics';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyTelematicsSignature,
} from '@/lib/telematics-signature';
import { telematicsPayloadSchema } from '@/lib/validation';

/**
 * Inbound webhook for the telematics provider.
 *
 * Authenticated by signature rather than by session: the caller is a machine,
 * and the shared secret never leaves the two servers. Nothing is parsed, let
 * alone written, before the signature checks out.
 */

/** 500 readings is far more than any one delivery holds; this keeps a bad sender cheap. */
const MAX_BODY_BYTES = 256_000;

export async function POST(request: Request) {
  const secret = process.env.TELEMATICS_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: 'Telematics ingest is not configured.' }, { status: 503 });
  }

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Payload too large.' }, { status: 413 });
  }
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Payload too large.' }, { status: 413 });
  }

  const check = verifyTelematicsSignature({
    body,
    signature: request.headers.get(SIGNATURE_HEADER),
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    secret,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!check.valid) {
    // One answer for every failure, so a caller learns nothing about which part was wrong.
    return NextResponse.json({ error: 'Signature rejected.' }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: 'Body is not JSON.' }, { status: 400 });
  }
  const parsed = telematicsPayloadSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid payload.' },
      { status: 400 },
    );
  }

  const result = await ingestTelematics(parsed.data);
  if (result.status === 'UNKNOWN_DEVICE') {
    return NextResponse.json({ error: 'Unknown device.' }, { status: 404 });
  }
  return NextResponse.json(
    { accepted: result.accepted, rejected: result.rejected, coarsened: result.coarsened },
    { status: 202 },
  );
}

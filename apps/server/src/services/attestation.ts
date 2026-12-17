import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';

export type AttestationEvidence = { platform: 'android'; challenge: string; integrityToken: string };

export async function forwardAttestation(deps: AppDeps, authorization: string, evidence?: AttestationEvidence) {
  const gateway = deps.config.dailyStormAttestationGatewayUrl;
  const unavailable = new HttpError(503, 'ATTESTATION_UNAVAILABLE', 'Ranked verification is down right now. Try practice instead.');
  if (!gateway || !deps.config.dailyStormAttestationSecret) throw unavailable;
  const endpoint = '/v1/daily-storm/attestation' + (evidence ? '' : '/challenge');
  const signal = AbortSignal.timeout(5_000);
  let response: Response;
  try {
    response = await fetch(new URL(endpoint, gateway), {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(evidence ?? {}),
    });
  } catch {
    throw unavailable;
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429) throw new HttpError(429, 'RATE_LIMITED', 'Slow down a little. Try again in a minute.');
    if (evidence && [400, 401, 403, 409, 422].includes(response.status)) {
      throw new HttpError(403, 'ATTESTATION_REQUIRED', 'We could not verify this device.');
    }
    throw unavailable;
  }
  const field = evidence ? 'attestation' : 'challenge';
  const result: unknown = await response.json().catch(() => null);
  const value: unknown = result && typeof result === 'object' ? Object.getOwnPropertyDescriptor(result, field)?.value : null;
  if (typeof value !== 'string' || !value.trim() || value.length > (evidence ? 16_384 : 512)) throw unavailable;
  return value;
}

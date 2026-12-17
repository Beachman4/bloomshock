import { ApiProtocolError, record, type ApiClient } from './api';

type DeviceEvidence = { readonly platform: 'android'; readonly integrityToken: string };

/** The gateway binds the platform verdict to the session and signs the short-lived reveal assertion. */
export function createRankedProof(api: ApiClient, attest: (challenge: string) => Promise<DeviceEvidence>) {
  return async () => {
    const account = api.authenticatedAccountId;
    if (!account) return;
    try {
      const challenge = await api.request('/v1/daily-storm/attestation/challenge', value => {
        const challenge = record(value)?.challenge;
        if (typeof challenge !== 'string' || !challenge || challenge.length > 512) throw new ApiProtocolError();
        return challenge;
      }, { method: 'POST', body: {} });
      if (api.authenticatedAccountId !== account) return;
      const evidence = await attest(challenge);
      if (api.authenticatedAccountId !== account) return;
      const proof = await api.request('/v1/daily-storm/attestation', value => {
        const proof = record(value)?.attestation;
        if (typeof proof !== 'string' || !proof || proof.length > 16_384) throw new ApiProtocolError();
        return proof;
      }, { method: 'POST', body: { challenge, ...evidence } });
      return api.authenticatedAccountId === account ? proof : undefined;
    } catch {
      // The reveal endpoint decides whether this deployment permits play without attestation.
      return undefined;
    }
  };
}

import { assertAccountActive, issueSession } from '../auth.js';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { OAuthProvider, Reader } from '../store/index.js';
import { deviceKeyHash } from './accounts.js';
import { matchesSecret } from './moderation.js';
import { createOAuthVerifier } from './oauth-verify.js';
import type { OAuthVerifier } from './oauth-verify.js';
import { reportUtcOffset } from './quiet-hours.js';
import { deferPostHog } from './posthog.js';
import { lockAccounts } from './wallet.js';

export interface LinkOAuthInput {
  readonly provider: OAuthProvider;
  readonly idToken: string;
  readonly nonce?: string;
}

export interface SignInWithOAuthInput {
  readonly provider: OAuthProvider;
  readonly idToken: string;
  readonly nonce?: string;
  readonly deviceKey?: string;
  readonly utcOffsetMinutes?: number;
  readonly testerProof?: string;
}

function verifierOf(deps: AppDeps): OAuthVerifier {
  return deps.oauthVerifier ?? createOAuthVerifier(deps.config, deps.clock);
}

export async function linkedOAuthProviders(reader: Reader, accountId: string): Promise<readonly OAuthProvider[]> {
  const rows = await reader.find('oauth_identities', { account_id: accountId }, { orderBy: [['provider', 'asc']] });
  return rows.map(row => row.provider);
}

function alreadyLinkedError(): HttpError {
  return new HttpError(409, 'OAUTH_ALREADY_LINKED',
    'This account is already linked to another Bloomshock garden. Use Sign In to restore it.');
}

function providerAlreadyLinkedError(): HttpError {
  return new HttpError(409, 'PROVIDER_ALREADY_LINKED', 'Unlink your current account before linking a new one.');
}

function accountNotFoundError(): HttpError {
  return new HttpError(404, 'OAUTH_ACCOUNT_NOT_FOUND',
    'No Bloomshock garden is linked to that account yet. Link it from Settings first.');
}

export async function linkOAuthAccount(
  deps: AppDeps,
  accountId: string,
  input: LinkOAuthInput,
): Promise<{ readonly linked: true; readonly providers: readonly OAuthProvider[] }> {
  const { sub } = await verifierOf(deps)(input.provider, input.idToken, input.nonce);
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    assertAccountActive(account);

    const existingBySub = await tx.get('oauth_identities', { provider: input.provider, provider_sub: sub }, { forUpdate: true });
    if (existingBySub) {
      if (existingBySub.account_id === accountId) {
        return { linked: true as const, providers: await linkedOAuthProviders(tx, accountId) };
      }
      throw alreadyLinkedError();
    }

    const [existingByAccount] = await tx.find('oauth_identities', { account_id: accountId, provider: input.provider }, {
      limit: 1, forUpdate: true,
    });
    if (existingByAccount) throw providerAlreadyLinkedError();

    const inserted = await tx.insertIfAbsent('oauth_identities', {
      provider: input.provider,
      provider_sub: sub,
      account_id: accountId,
      linked_at: deps.clock.now(),
    });
    if (!inserted) {
      const racedBySub = await tx.get('oauth_identities', { provider: input.provider, provider_sub: sub });
      if (racedBySub) {
        if (racedBySub.account_id === accountId) {
          return { linked: true as const, providers: await linkedOAuthProviders(tx, accountId) };
        }
        throw alreadyLinkedError();
      }
      throw providerAlreadyLinkedError();
    }

    deferPostHog(tx, {
      distinct_id: accountId,
      event: 'oauth_linked',
      timestamp: new Date(inserted.linked_at).toISOString(),
      properties: { provider: input.provider },
    });
    return { linked: true as const, providers: await linkedOAuthProviders(tx, accountId) };
  });
}

export async function unlinkOAuthAccount(
  deps: AppDeps,
  accountId: string,
  provider: OAuthProvider,
): Promise<{ readonly unlinked: true; readonly providers: readonly OAuthProvider[] }> {
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    assertAccountActive(account);

    const [existing] = await tx.find('oauth_identities', { account_id: accountId, provider }, { limit: 1, forUpdate: true });
    if (existing) {
      await tx.delete('oauth_identities', { provider: existing.provider, provider_sub: existing.provider_sub });
      deferPostHog(tx, {
        distinct_id: accountId,
        event: 'oauth_unlinked',
        timestamp: new Date(deps.clock.now()).toISOString(),
        properties: { provider },
      });
    }
    return { unlinked: true as const, providers: await linkedOAuthProviders(tx, accountId) };
  });
}

export async function signInWithOAuth(
  deps: AppDeps,
  input: SignInWithOAuthInput,
): Promise<{
  readonly accountId: string;
  readonly token: string;
  readonly internalTest: boolean;
  readonly providers: readonly OAuthProvider[];
}> {
  const internalTest = matchesSecret(input.testerProof, deps.config.testerBuildToken ?? '');
  if ((input.testerProof !== undefined || deps.config.testerOnlyGuests) && !internalTest) {
    throw new HttpError(403, 'TESTER_BUILD_UNVERIFIED', 'This test build could not be verified.');
  }

  const { sub } = await verifierOf(deps)(input.provider, input.idToken, input.nonce);
  const deviceHash = input.deviceKey === undefined
    ? null
    : deviceKeyHash(deps.config.serverSecret, input.deviceKey, internalTest);

  return deps.store.transaction(async tx => {
    const now = deps.clock.now();
    const identity = await tx.get('oauth_identities', { provider: input.provider, provider_sub: sub });
    if (!identity) throw accountNotFoundError();

    const holder = deviceHash ? (await tx.find('accounts', { device_key_hash: deviceHash }, { limit: 1 }))[0] : undefined;
    const locked = await lockAccounts(tx, holder ? [identity.account_id, holder.id] : [identity.account_id]);

    const currentIdentity = await tx.get('oauth_identities', { provider: input.provider, provider_sub: sub }, { forUpdate: true });
    if (!currentIdentity || currentIdentity.account_id !== identity.account_id) throw accountNotFoundError();

    const target = locked.get(identity.account_id)!;
    assertAccountActive(target);
    if (target.internal_test !== internalTest) {
      throw new HttpError(403, 'TESTER_BUILD_UNVERIFIED', 'This account belongs to a different build environment.');
    }

    if (deviceHash !== null) {
      if (holder && holder.id !== target.id) {
        const lockedHolder = locked.get(holder.id);
        if (lockedHolder && lockedHolder.device_key_hash === deviceHash) {
          await tx.update('accounts', lockedHolder.id, { device_key_hash: null });
        }
      }
      if (target.device_key_hash !== deviceHash) {
        await tx.update('accounts', target.id, { device_key_hash: deviceHash });
      }
    }

    if (input.utcOffsetMinutes !== undefined) {
      await reportUtcOffset(tx, target, input.utcOffsetMinutes, now);
    }

    const providers = await linkedOAuthProviders(tx, target.id);
    deferPostHog(tx, {
      distinct_id: target.id,
      event: 'oauth_signed_in',
      timestamp: new Date(now).toISOString(),
      properties: { provider: input.provider, internal_test: target.internal_test },
    });
    return {
      accountId: target.id,
      token: issueSession(deps.config.jwtSecret, target.id, now, deps.config.sessionTtlMs),
      internalTest: target.internal_test,
      providers,
    };
  });
}

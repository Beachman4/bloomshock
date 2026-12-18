export type OAuthProvider = 'google' | 'apple';

export const OAUTH_PROVIDERS = ['google', 'apple'] as const satisfies readonly OAuthProvider[];

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return value === 'google' || value === 'apple';
}

export interface GoogleClientEnv {
  readonly EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?: string | undefined;
  readonly EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID?: string | undefined;
}

const googleClientIdPattern = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\.apps\.googleusercontent\.com$/;

/** Extracts the reversed client ID URL scheme for a Google OAuth client ID. */
export function googleReversedScheme(clientId: string | undefined): string | undefined {
  const trimmed = clientId?.trim();
  if (!trimmed) return undefined;
  const match = googleClientIdPattern.exec(trimmed);
  if (!match?.[1]) return undefined;
  return `com.googleusercontent.apps.${match[1]}`;
}

export function googleRedirectUri(clientId: string | undefined): string | undefined {
  const scheme = googleReversedScheme(clientId);
  return scheme ? `${scheme}:/oauth2redirect/google` : undefined;
}

export function isMatchingGoogleRedirectUrl(url: string | null | undefined, redirectUri: string): boolean {
  if (!url) return false;
  const lowerUrl = url.toLowerCase();
  const lowerRedirect = redirectUri.toLowerCase();
  if (lowerUrl.startsWith(lowerRedirect)) return true;
  const colon = lowerRedirect.indexOf(':');
  if (colon <= 0) return false;
  const schemePrefix = lowerRedirect.slice(0, colon + 1);
  return lowerUrl.startsWith(schemePrefix) && lowerUrl.includes('/oauth2redirect');
}

export function googleClientIdForPlatform(platform: string, env: GoogleClientEnv): string | undefined {
  const raw = platform === 'ios' ? env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID
    : platform === 'android' ? env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID
    : undefined;
  const trimmed = raw?.trim();
  return trimmed && googleReversedScheme(trimmed) ? trimmed : undefined;
}

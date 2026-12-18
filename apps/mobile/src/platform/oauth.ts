import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';
import { googleClientIdForPlatform, googleRedirectUri, type GoogleClientEnv } from './oauth-helpers';

export type { OAuthProvider } from './oauth-helpers';

export interface OAuthIdTokenResult {
  readonly idToken: string;
  readonly nonce: string;
}

const googleDiscovery = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
} as const;

function googleEnv(): GoogleClientEnv {
  return {
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
    EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
  };
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export async function isAppleOAuthAvailable(): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  try {
    const AppleAuthentication = await import('expo-apple-authentication');
    return await AppleAuthentication.isAvailableAsync();
  } catch {
    return false;
  }
}

export function isGoogleOAuthAvailable(): boolean {
  return googleClientIdForPlatform(Platform.OS, googleEnv()) !== undefined;
}

export async function requestAppleIdToken(): Promise<OAuthIdTokenResult | null> {
  if (!(await isAppleOAuthAvailable())) {
    throw new Error('Apple sign-in isn’t available on this device.');
  }
  const AppleAuthentication = await import('expo-apple-authentication');
  const rawNonce = randomUUID();
  const hashedNonce = await digestStringAsync(CryptoDigestAlgorithm.SHA256, rawNonce);
  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [],
      nonce: hashedNonce,
    });
    if (!credential.identityToken) {
      throw new Error('Apple didn’t return a sign-in token. Try again.');
    }
    return { idToken: credential.identityToken, nonce: rawNonce };
  } catch (error) {
    if (errorCode(error) === 'ERR_REQUEST_CANCELED') return null;
    throw error;
  }
}

export async function requestGoogleIdToken(): Promise<OAuthIdTokenResult | null> {
  const clientId = googleClientIdForPlatform(Platform.OS, googleEnv());
  const redirectUri = googleRedirectUri(clientId);
  if (!clientId || !redirectUri) {
    throw new Error('Google sign-in isn’t configured in this build.');
  }
  const WebBrowser = await import('expo-web-browser');
  WebBrowser.maybeCompleteAuthSession();
  const { AuthRequest, ResponseType, exchangeCodeAsync } = await import('expo-auth-session');
  const rawNonce = randomUUID();
  const request = new AuthRequest({
    clientId,
    redirectUri,
    responseType: ResponseType.Code,
    usePKCE: true,
    scopes: ['openid'],
    extraParams: { nonce: rawNonce, prompt: 'select_account' },
  });
  const result = await request.promptAsync(googleDiscovery);
  if (result.type === 'cancel' || result.type === 'dismiss') return null;
  if (result.type !== 'success') {
    const detail = result.type === 'error' ? result.error?.message : undefined;
    throw new Error(detail || 'Google sign-in didn’t finish. Try again.');
  }
  const code = result.params.code;
  if (!code) {
    throw new Error('Google sign-in didn’t return an authorization code. Try again.');
  }
  const tokens = await exchangeCodeAsync({
    clientId,
    code,
    redirectUri,
    ...(request.codeVerifier ? { extraParams: { code_verifier: request.codeVerifier } } : {}),
  }, googleDiscovery);
  if (!tokens.idToken) {
    throw new Error('Google didn’t return a sign-in token. Try again.');
  }
  return { idToken: tokens.idToken, nonce: rawNonce };
}

export function isOAuthRedirectPath(path: string): boolean {
  return /^com\.googleusercontent\.apps\./i.test(path) || /(?:^|\/)oauth2redirect(?:\/|\?|$)/i.test(path);
}

/**
 * Intercept custom-scheme Google OAuth redirects so expo-router does not treat
 * `/oauth2redirect/google?code=...` as an unmatched navigation route while
 * `expo-auth-session` completes the token exchange on the current screen.
 */
export function redirectSystemPath({ path, initial }: { readonly path: string; readonly initial: boolean }): string | null {
  if (isOAuthRedirectPath(path)) {
    return initial ? '/' : null;
  }
  return path;
}

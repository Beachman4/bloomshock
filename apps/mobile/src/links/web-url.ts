export const DEFAULT_WEB_BASE_URL = 'https://bloomshock.app';
export const LEGACY_WEB_BASE_URL = 'https://bloomshock.the9grounds.com';
export const WEB_BASE_URL = (process.env.EXPO_PUBLIC_WEB_BASE_URL?.trim() || DEFAULT_WEB_BASE_URL).replace(/\/+$/, '');
export const MODERATION_EMAIL = 'support@the9grounds.com';

import { WEB_BASE_URL } from '../links/web-url';

/** Friends answer this on the web, without installing anything. */
export const dareUrl = (code: string) => `${WEB_BASE_URL}/h/${encodeURIComponent(code)}`;

export interface ShatterShare {
  readonly name: string;
  readonly shatterPercent: number;
  readonly dareCode?: string | undefined;
}

/** The link always sits on its own last line, where every chat app turns it into a tap target. */
export function shatterMessage({ name, shatterPercent, dareCode }: ShatterShare): string {
  return dareCode === undefined
    ? `I held my ${name} at ${shatterPercent}% shatter. It’s gone.\n${WEB_BASE_URL}`
    : `I held my ${name} at ${shatterPercent}% shatter. Would you?\n${dareUrl(dareCode)}`;
}

export interface SharedImage { readonly uri: string; readonly contentUri?: string | undefined }

export type SharePlan =
  | { readonly via: 'native'; readonly message: string; readonly contentUri: string }
  | { readonly via: 'system'; readonly content: { message: string; url?: string } };

/** The message, link included, goes out on every path. Only the picture is optional. */
export function planShare(platform: string, message: string, image: SharedImage | undefined, androidImages: boolean): SharePlan {
  if (platform === 'android' && image?.contentUri && androidImages) return { via: 'native', message, contentUri: image.contentUri };
  // iOS attaches a file URL next to the text. Android's own sheet takes text alone.
  return { via: 'system', content: platform === 'ios' && image ? { message, url: image.uri } : { message } };
}

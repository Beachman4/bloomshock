import { LEGACY_WEB_BASE_URL, WEB_BASE_URL } from '../links/web-url';
import type { StringStorage } from '../platform/storage';
import { ApiProtocolError, record, type ApiClient } from './api';

export const attributionConsentKey = 'attribution.consent.v1';
const recordedKey = 'attribution.install.v1';
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const policy = process.env.EXPO_PUBLIC_INSTALL_ATTRIBUTION_POLICY;
export const installMeasurementAllowed = policy !== 'disabled';

export function installMeasurementEnabled(storage: StringStorage) {
  const preference = storage.getString(attributionConsentKey);
  return installMeasurementAllowed && (preference === '1' || (preference === undefined && policy !== 'opt-in'));
}

interface Campaign { readonly cohortId: string; readonly channel: string }

/** A provider can supply a Play referrer or equivalent MMP campaign parameters. */
export interface InstallAttributionProvider {
  readReferrer(): Promise<string | null>;
}

function campaignFrom(query: string, source: string): Campaign | undefined {
  // React Native's URLSearchParams can throw on malformed percent encoding.
  let params: URLSearchParams;
  try { params = new URLSearchParams(query); } catch { return; }
  const campaign = params.get('utm_campaign') ?? params.get('af_c') ?? params.get('campaign') ?? params.get('cohort_id');
  const channel = params.get('utm_source') ?? params.get('pid') ?? source;
  // Test cohorts are reserved for the authenticated tester-build path.
  const cohortId = campaign?.trim().toLowerCase().replace(/\s+/g, '-');
  if (!cohortId || !identifier.test(cohortId) || /^(?:organic$|(?:test|internal)(?:$|[-_.]))/.test(cohortId)) return;
  const channelId = channel.trim().toLowerCase().replace(/\s+/g, '-');
  return { cohortId, channel: identifier.test(channelId) ? channelId : source };
}

export function createInstallAttribution({ api, storage, provider }: {
  api: ApiClient; storage: StringStorage; provider: InstallAttributionProvider;
}) {
  let launchUrl: string | undefined;
  let referrer: Promise<string | null> | undefined;
  let flight: Promise<void> | undefined;
  const enabled = () => installMeasurementEnabled(storage);
  return {
    rememberLaunch(url: string) {
      if (/^bloomshock:\/\//i.test(url) || url.startsWith(WEB_BASE_URL + '/') || url.startsWith(LEGACY_WEB_BASE_URL + '/')) {
        launchUrl ??= url;
      }
    },
    sync(accountId: string) {
      if (!enabled() || storage.getString(recordedKey) || api.authenticatedAccountId !== accountId) return Promise.resolve();
      if (flight) return flight;
      flight = (async () => {
        const fromProvider = await (referrer ??= provider.readReferrer().catch(() => {
          referrer = undefined;
          return null;
        }));
        if (!enabled() || api.authenticatedAccountId !== accountId) return;
        // The default covers the store referrer. Keep launch-link attribution behind explicit consent.
        const query = storage.getString(attributionConsentKey) === '1' ? launchUrl?.split('?')[1]?.split('#')[0] : undefined;
        const fromLink = query ? campaignFrom(query, 'deep-link') : undefined;
        const campaign = (fromProvider ? campaignFrom(fromProvider, 'play-install-referrer') : undefined) ?? fromLink;
        if (!campaign) return;
        await api.request('/v1/attribution/install', value => {
          if (typeof record(value)?.attributed !== 'boolean') throw new ApiProtocolError();
        }, { method: 'POST', body: campaign });
        storage.set(recordedKey, '1');
        launchUrl = undefined;
      })().catch(() => undefined).finally(() => { flight = undefined; });
      return flight;
    },
  };
}

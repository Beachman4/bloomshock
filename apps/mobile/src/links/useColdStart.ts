import * as Notifications from 'expo-notifications';
import { randomUUID } from 'expo-crypto';
import { useNavigationContainerRef, usePathname, useRootNavigationState, useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { gardenStore, installAttribution, serverClock, useGarden } from '../game/native-store';
import { selectFtueComplete } from '../game/store';
import { storage } from '../platform/native-storage';
import { recordPushOpened, syncPushDevice, syncPushOpens } from '../platform/notifications';
import { startupAt } from '../platform/first-frame';
import { parsePublicLink, publicInviter } from './routes';
import { saveTutorialDestination } from './route-screen';
import { rememberPushShop } from './push-destinations';

const offsetKey = 'clock_offset_ms';
const openedKey = 'push.opened';
const coldStartDecisionMs = 350;
let initialUrlHandled: string | undefined;
let notificationHandled: string | undefined;
type PendingRoute = { href: Href; mark?: 'link' | 'push'; inviter?: string; refreshHome?: boolean; publicDare?: boolean };
let pendingLaunch: PendingRoute | undefined;
serverClock.persistOffset(Number(storage.getString(offsetKey)), offset => storage.set(offsetKey, String(offset)));

function openedPushes(): string[] {
  try {
    const saved: unknown = JSON.parse(storage.getString(openedKey) ?? '[]');
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch { return []; }
}

export function useColdStart() {
  const router = useRouter();
  const root = useRootNavigationState();
  const navigation = useNavigationContainerRef();
  const pathname = usePathname();
  const [pending, setPending] = useState(() => pendingLaunch);
  const [initialChecked, setInitialChecked] = useState(false);
  const account = useGarden(state => state.mode === 'server' ? state.server?.accountId : undefined);
  const foreground = useGarden(state => state.foreground);
  useEffect(() => {
    if (account && foreground) {
      void syncPushDevice();
      void syncPushOpens();
    }
  }, [account, foreground]);
  const ready = Boolean(root?.key);
  useEffect(() => {
    if (!ready || !pending || !navigation.isReady()) return;
    const state = gardenStore.getState();
    if (pending.publicDare || selectFtueComplete(state)) router.replace(pending.href);
    else {
      if (pending.inviter) state.setInviter(pending.inviter);
      saveTutorialDestination(pending.href);
      if (pathname !== '/ftue') router.replace('/ftue');
    }
    if (pending.refreshHome) state.refreshAfterNotification();
    if (pending.mark) {
      console.info('Bloomshock cold-start ' + pending.mark + ' routed in ' + Math.round(performance.now() - startupAt) + ' ms');
    }
    if (pendingLaunch === pending) pendingLaunch = undefined;
    setPending(undefined);
  }, [navigation, pathname, pending, ready, router]);
  useEffect(() => {
    let active = true;
    let scheduledNotification: string | undefined;
    let recentUrl: string | null | undefined;
    let recentAt = -Infinity;
    const timeouts = new Set<ReturnType<typeof setTimeout>>();
    const queue = (route: PendingRoute) => {
      pendingLaunch = route;
      setPending(route);
    };
    const openUrl = (url: string | null, initial = false) => {
      const link = url && parsePublicLink(url);
      if (!active || !link) return;
      const now = performance.now();
      if (url === recentUrl && now - recentAt < 600 || initial && url === initialUrlHandled) return;
      recentUrl = url;
      recentAt = now;
      if (initial) initialUrlHandled = url ?? undefined;
      // Expo Router already receives canonical links. Normalize custom schemes and
      // the legacy web host to the same route, including the web entry ticket.
      const inviter = link.kind === 'invite' ? publicInviter(link.code) : undefined;
      const href: Href = link.kind === 'sos' ? { pathname: '/s/[token]', params: { token: link.token } }
        : link.kind === 'replay' ? { pathname: '/r/[code]', params: { code: link.code } }
        : link.kind === 'hold' ? { pathname: '/h/[code]', params: { code: link.code } }
        : link.kind === 'invite' ? '/'
        : link.kind === 'daily' ? { pathname: '/d/[day]/[code]', params: { day: String(link.day), code: link.code } }
        : { pathname: '/(tabs)/daily-storm', params: { entryTicket: link.entryTicket } };
      queue({ href, ...(inviter ? { inviter } : {}), ...(link.kind === 'hold' ? { publicDare: true } : {}),
        ...(initial ? { mark: 'link' } : {}) });
    };
    const openPush = (response: Notifications.NotificationResponse, initial = false) => {
      const { identifier, content } = response.notification.request;
      if (!active || notificationHandled === identifier || scheduledNotification === identifier) return;
      scheduledNotification = identifier;
      const finish = (href: Href, refreshHome = false) => {
        if (!active) return;
        notificationHandled = identifier;
        void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        queue({ href, refreshHome, ...(initial ? { mark: 'push' } : {}) });
        setInitialChecked(true);
      };
      const requestAt = performance.now();
      const verify = import('./push');
      const timeout = setTimeout(() => {
        timeouts.delete(timeout);
        const checkedAt = Date.now();
        if (initial) console.info('Bloomshock push payload checked at ' + Math.round(performance.now() - startupAt) + ' ms');
        const offset = serverClock.clock_offset_ms;
        void verify.then(({ routePushPayload }) => {
          if (!active) return;
          const data = content.data;
          const opened = openedPushes();
          const destination = routePushPayload(data, { wallNowMs: checkedAt, clock_offset_ms: offset,
            publicKey: process.env.EXPO_PUBLIC_PUSH_PUBLIC_KEY ?? '', opened: new Set(opened) });
          if (destination.kind !== 'home' && typeof data.notificationId === 'string' && typeof data.signedMicroPayload === 'string') {
            storage.set(openedKey, JSON.stringify([...opened, data.notificationId, data.signedMicroPayload].slice(-256)));
            void recordPushOpened(data.notificationId);
          }
          const href: Href = destination.kind === 'raid' || destination.kind === 'raid_settled'
            ? { pathname: '/raid/[id]', params: { id: destination.raidId, settled: destination.kind === 'raid_settled' ? '1' : '0' } }
            : destination.kind === 'shop' || destination.kind === 'bell_jar'
              ? { pathname: '/raid/push-shop', params: { token: rememberPushShop(randomUUID(), destination) } }
              : '/';
          finish(href, destination.kind === 'home' || destination.kind === 'forecast');
        }).catch(() => finish('/', true));
      }, Math.max(0, coldStartDecisionMs - (performance.now() - (initial ? startupAt : requestAt))));
      timeouts.add(timeout);
    };
    const links = Linking.addEventListener('url', event => openUrl(event.url));
    const pushes = Notifications.addNotificationResponseReceivedListener(response => openPush(response));
    void Promise.all([Linking.getInitialURL().catch(() => null), Notifications.getLastNotificationResponseAsync().catch(() => null)])
      .then(([url, response]) => {
        if (!active) return;
        if (url) installAttribution.rememberLaunch(url);
        if (url && parsePublicLink(url)) { openUrl(url, true); setInitialChecked(true); }
        else if (response && response.notification.request.identifier !== notificationHandled) openPush(response, true);
        else if (!scheduledNotification) setInitialChecked(true);
      });
    return () => {
      active = false;
      links.remove();
      pushes.remove();
      timeouts.forEach(clearTimeout);
    };
  }, []);
  return ready && initialChecked && !pending;
}

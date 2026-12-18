import { useGlobalSearchParams, useNavigation, useNavigationContainerRef, usePathname, useRouter, type Href } from 'expo-router';
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react';
import { useGarden } from '../game/native-store';
import { selectFtueComplete } from '../game/store';
import { storage } from '../platform/native-storage';
import { publicInviter } from './routes';

const destinationKey = 'tutorial.pending-destination';
const webHandoffKey = 'tutorial.web-handoff-source';

export function saveWebHandoffSource(source: string) {
  storage.set(webHandoffKey, source);
}

export function consumeWebHandoffSource(): string | undefined {
  const source = storage.getString(webHandoffKey);
  if (source) storage.delete(webHandoffKey);
  return source;
}

export function saveTutorialDestination(href: Href) {
  if (href !== '/') storage.set(destinationKey, JSON.stringify(href));
}

export function readTutorialDestination(): Href | undefined {
  try {
    const value: unknown = JSON.parse(storage.getString(destinationKey) ?? 'null');
    if (typeof value === 'string' && /^\/(?!\/)/.test(value)) return value as Href;
    if (value && typeof value === 'object' && 'pathname' in value && typeof value.pathname === 'string' &&
        /^\/(?!\/)/.test(value.pathname)) return value as Href;
  } catch { /* Invalid local destination. */ }
}

export function clearTutorialDestination() {
  storage.delete(destinationKey);
}

export function TutorialGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const screen = useNavigation();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const complete = useGarden(selectFtueComplete);
  const setInviter = useGarden(state => state.setInviter);
  useEffect(() => {
    if (complete) return;
    let navigated = false;
    const go = () => {
      if (navigated || !screen.isFocused() || pathname === '/ftue') return;
      navigated = true;
      if (pathname !== '/') {
        const inviter = pathname.startsWith('/invite/') ? publicInviter(params.code) : undefined;
        if (inviter) {
          setInviter(inviter);
          saveWebHandoffSource('invite');
        } else {
          saveWebHandoffSource(pathname);
        }
        const { code: _code, day: _day, token: _token, id: _id, ...query } = params;
        if (!pathname.startsWith('/invite/')) saveTutorialDestination({ pathname, params: query } as Href);
      }
      router.replace('/ftue');
    };
    const stopReady = navigation.addListener('ready', go);
    const stopFocus = screen.addListener('focus', () => { if (navigation.isReady()) go(); });
    const frame = requestAnimationFrame(() => { if (navigation.isReady()) go(); });
    return () => { stopReady(); stopFocus(); cancelAnimationFrame(frame); };
  }, [complete, navigation, params, pathname, router, screen, setInviter]);
  return complete ? children : null;
}

export function routeScreen(
  load: () => Promise<{ default: ComponentType }>,
  options: boolean | { readonly tutorial?: boolean } = true,
) {
  const tutorial = typeof options === 'boolean' ? options : (options.tutorial ?? true);
  const Screen = lazy(load);
  return function RouteScreen() {
    const content = <Suspense fallback={null}><Screen /></Suspense>;
    return tutorial ? <TutorialGate>{content}</TutorialGate> : content;
  };
}

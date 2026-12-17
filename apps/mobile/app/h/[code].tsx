import { useLocalSearchParams } from 'expo-router';
import { lazy, Suspense } from 'react';
import { validPublicCode } from '../../src/links/routes';
import { Notice, Screen } from '../../src/ui';

const HoldDare = lazy(() => import('../../src/links/HoldDare'));

export default function HoldLink() {
  const { code } = useLocalSearchParams<{ code: string }>();
  if (!validPublicCode(code)) return <Screen><Notice>This dare link doesn’t work.</Notice></Screen>;
  return <Suspense fallback={<Screen><Notice>Opening the dare…</Notice></Screen>}><HoldDare key={code} code={code} /></Suspense>;
}

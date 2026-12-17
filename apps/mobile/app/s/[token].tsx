import { useLocalSearchParams } from 'expo-router';
import { lazy, Suspense } from 'react';
import { TutorialGate } from '../../src/links/route-screen';
import { validPublicCode } from '../../src/links/routes';
import { Notice, Screen } from '../../src/ui';

const SosLanding = lazy(() => import('../../src/links/SosLanding'));

export default function SosLink() {
  const { token } = useLocalSearchParams<{ token: string }>();
  return validPublicCode(token) ? <TutorialGate><Suspense fallback={null}><SosLanding token={token} /></Suspense></TutorialGate> : <Screen><Notice>This SOS link doesn’t work.</Notice></Screen>;
}

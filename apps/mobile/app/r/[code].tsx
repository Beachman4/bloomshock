import { useLocalSearchParams } from 'expo-router';
import { lazy, Suspense } from 'react';
import { TutorialGate } from '../../src/links/route-screen';
import { validPublicCode } from '../../src/links/routes';
import { Notice, Screen } from '../../src/ui';

const ReplayLanding = lazy(() => import('../../src/links/ReplayLanding'));

export default function ReplayLink() {
  const { code } = useLocalSearchParams<{ code: string }>();
  return validPublicCode(code) ? <TutorialGate><Suspense fallback={null}><ReplayLanding code={code} /></Suspense></TutorialGate> : <Screen><Notice>This replay link doesn’t work.</Notice></Screen>;
}

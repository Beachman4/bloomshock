import { useLocalSearchParams } from 'expo-router';
import { lazy, Suspense } from 'react';
import { TutorialGate } from '../../../src/links/route-screen';
import { validPublicCode } from '../../../src/links/routes';
import { Notice, Screen } from '../../../src/ui';

const DailyStorm = lazy(() => import('../../../src/daily/DailyStorm'));

export default function DailyStormLink() {
  const { day, code } = useLocalSearchParams<{ day: string; code: string }>();
  if (typeof day !== 'string' || !/^[1-9][0-9]{0,9}$/.test(day) || !validPublicCode(code)) {
    return <Screen><Notice>This Daily Storm link doesn’t work.</Notice></Screen>;
  }
  return <TutorialGate><Suspense fallback={null}><DailyStorm sharedDay={Number(day)} /></Suspense></TutorialGate>;
}

import { useEffect, useState } from 'react';
import { useSharedValue, withTiming } from 'react-native-reanimated';

export function useBoardEffects(ready: boolean, reducedMotion: boolean, onBoardPaint?: () => void) {
  const [stage, setStage] = useState(0);
  const ambient = useSharedValue(0);
  const glow = useSharedValue(0);
  const shaders = useSharedValue(0);

  useEffect(() => {
    if (!ready || stage >= 3) return;
    let frame = requestAnimationFrame(() => {
      if (stage === 0) frame = requestAnimationFrame(() => setStage(1));
      else setStage(stage + 1);
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, stage]);

  useEffect(() => {
    if (ready && stage > 0) onBoardPaint?.();
  }, [ready, stage > 0, onBoardPaint]);

  useEffect(() => {
    if (stage < 1) return;
    ambient.value = reducedMotion ? 1 : withTiming(1, { duration: 300 });
  }, [stage >= 1, reducedMotion, ambient]);
  useEffect(() => {
    if (stage < 2) return;
    glow.value = reducedMotion ? 1 : withTiming(1, { duration: 300 });
  }, [stage >= 2, reducedMotion, glow]);
  useEffect(() => {
    if (stage < 3) return;
    shaders.value = reducedMotion ? 1 : withTiming(1, { duration: 300 });
  }, [stage >= 3, reducedMotion, shaders]);
  return { stage, ambient, glow, shaders };
}

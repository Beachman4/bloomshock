import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

export function useCanvasFocused() {
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));
  return focused;
}

export function useCanvasActive() {
  const focused = useCanvasFocused();
  const foreground = useAppForeground();
  return focused && foreground;
}

export function useAppForeground() {
  const initial = AppState.currentState;
  const [foreground, setForeground] = useState(initial !== 'background' && initial !== 'inactive');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);
  return foreground;
}

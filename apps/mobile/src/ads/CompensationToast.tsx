import { useEffect, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { playCue } from '../audio/manager';
import { useGarden } from '../game/native-store';
import { colors, fonts, space } from '../theme';
import { compensationMessage } from './rewarded';
import { rewardedAds } from './useRewardedAd';

export function CompensationToast() {
  const server = useGarden(state => state.mode === 'server' && state.foreground ? state.server : null);
  const insets = useSafeAreaInsets();
  const showing = useSyncExternalStore(rewardedAds.subscribe, () => rewardedAds.snapshot().presenting);
  const [toast, setToast] = useState<{ account: string; ids: string[] } | null>(null);
  useEffect(() => {
    if (!server || toast || showing) return;
    const ids = rewardedAds.unseen(server.accountId, server.snapshot.pendingAdCompensations.map(entry => entry.attemptId));
    if (ids.length) setToast({ account: server.accountId, ids });
  }, [server, toast, showing]);
  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(null), 5_000);
    return () => clearTimeout(timeout);
  }, [toast]);
  if (!toast || server?.accountId !== toast.account || showing) return null;
  return <View pointerEvents="none" style={[styles.toast, { top: insets.top + space.sm }]} onLayout={() => {
    const ids = rewardedAds.unseen(toast.account, toast.ids);
    if (ids.length) {
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(compensationMessage);
      void rewardedAds.markShown(toast.account, ids).catch(() => undefined);
      playCue('reward_comp');
    }
  }}>
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.message}>{compensationMessage}</Text>
  </View>;
}

const styles = StyleSheet.create({
  toast: { position: 'absolute', left: space.md, right: space.md, zIndex: 10, elevation: 8,
    padding: space.md, backgroundColor: colors.panel, borderColor: colors.brass, borderWidth: StyleSheet.hairlineWidth },
  message: { color: colors.text, fontFamily: fonts.label, fontSize: 17 },
});

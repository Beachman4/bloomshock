import { usePathname } from 'expo-router';
import { memo, useEffect, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { rewardedAds } from '../ads/useRewardedAd';
import { playCue } from '../audio/manager';
import { useGarden } from '../game/native-store';
import { haptic } from '../platform/haptics';
import { isOtaBannerRouteAllowed, otaUpdates } from '../platform/ota';
import { colors, fonts, space } from '../theme';
import { Icon, navigationBottomInset } from './index';

function isTabPathname(pathname: string | null | undefined): boolean {
  if (!pathname) return true;
  const p = pathname.trim().toLowerCase();
  return p === '/' || p === '/shop' || p === '/hatchery' || p === '/social' || p.startsWith('/(tabs)');
}

function UpdateCard({ bottom, applying, onUpdate, onDismiss }: {
  readonly bottom: number;
  readonly applying: boolean;
  readonly onUpdate: () => void;
  readonly onDismiss: () => void;
}) {
  const opacity = useSharedValue(0);
  const shift = useSharedValue(18);
  useEffect(() => {
    opacity.value = withTiming(1, { duration: 220, easing: Easing.out(Easing.quad) });
    shift.value = withTiming(0, { duration: 240, easing: Easing.out(Easing.back(1.1)) });
  }, [opacity, shift]);
  const animStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: shift.value }],
  }));

  return (
    <Animated.View style={[styles.card, { bottom }, animStyle]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="New update ready. Press to restart and update Bloomshock."
        disabled={applying}
        onPress={onUpdate}
        style={({ pressed }) => [styles.mainHit, pressed && styles.pressed]}>
        <View style={styles.crest}>
          <Icon name="replay" size={16} color={colors.obsidian} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.kicker} numberOfLines={1}>NEW UPDATE READY</Text>
          <Text style={styles.sub} numberOfLines={1}>
            {applying ? 'Restarting to apply…' : 'Press to update Bloomshock'}
          </Text>
        </View>
        <View style={[styles.ctaPill, applying && styles.ctaDisabled]}>
          <Text style={styles.ctaText}>{applying ? 'Updating' : 'Update'}</Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss update banner for now"
        disabled={applying}
        onPress={onDismiss}
        hitSlop={8}
        style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
        <Icon name="close" size={14} color={colors.muted} />
      </Pressable>
    </Animated.View>
  );
}

export const OtaUpdateBanner = memo(function OtaUpdateBanner() {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const foreground = useGarden(state => state.foreground);
  const adPresenting = useSyncExternalStore(rewardedAds.subscribe, () => rewardedAds.snapshot().presenting, () => false);
  const ota = useSyncExternalStore(otaUpdates.subscribe, otaUpdates.snapshot, otaUpdates.snapshot);

  useEffect(() => {
    const timer = setTimeout(() => { void otaUpdates.check(); }, 2_500);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (foreground) void otaUpdates.check();
  }, [foreground]);

  if (!ota.ready || ota.dismissed || adPresenting || !isOtaBannerRouteAllowed(pathname)) {
    return null;
  }

  const bottom = navigationBottomInset(insets.bottom) + (isTabPathname(pathname) ? 68 : space.md);

  return (
    <View pointerEvents="box-none" style={styles.overlay}>
      <UpdateCard
        bottom={bottom}
        applying={ota.applying}
        onUpdate={() => {
          playCue('ui_tap');
          haptic('success');
          void otaUpdates.apply();
        }}
        onDismiss={() => {
          playCue('ui_tap');
          otaUpdates.dismiss();
        }}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 85, elevation: 85 },
  card: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(11, 19, 23, 0.96)',
    borderWidth: 1.25,
    borderColor: colors.gold,
    shadowColor: colors.gold,
    shadowOpacity: 0.34,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  mainHit: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  crest: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  copy: { flex: 1, minWidth: 0, gap: 1 },
  kicker: {
    color: colors.gold,
    fontFamily: fonts.label,
    fontSize: 12,
    letterSpacing: 1.1,
  },
  sub: {
    color: colors.text,
    fontFamily: fonts.body,
    fontSize: 13.5,
  },
  ctaPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 7,
    backgroundColor: colors.gold,
  },
  ctaDisabled: { opacity: 0.6 },
  ctaText: {
    color: colors.obsidian,
    fontFamily: fonts.label,
    fontSize: 12.5,
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.78 },
});

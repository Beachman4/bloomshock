import { Tabs, usePathname } from 'expo-router';
import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { playCue } from '../../src/audio/manager';
import { useGarden } from '../../src/game/native-store';
import { selectFtueComplete } from '../../src/game/store';
import { colors, fonts, useGlyphFont } from '../../src/theme';
import { Icon, navigationBottomInset, TabSceneContext, type IconName } from '../../src/ui';

const tabs = [
  { name: 'index', title: 'Garden', icon: 'garden' },
  { name: 'shop', title: 'Shop', icon: 'shop' },
  { name: 'daily-storm', title: 'Daily Storm', icon: 'daily' },
  { name: 'hatchery', title: 'Hatchery', icon: 'hatchery' },
  { name: 'social', title: 'Social', icon: 'social' },
] as const satisfies readonly { name: string; title: string; icon: IconName }[];

const tabNames = tabs.map(tab => tab.name);

function DeferredGardenTour({ bottomInset, barHeight }: { bottomInset: number; barHeight: number }) {
  const pathname = usePathname();
  const gardenReady = useGarden(state => state.foreground && selectFtueComplete(state));
  const [Overlay, setOverlay] = useState<typeof import('../../src/tour/GardenTour').GardenTour>();
  useEffect(() => {
    if (Overlay || pathname !== '/' || !gardenReady) return;
    let active = true;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void import('../../src/tour/GardenTour').then(({ GardenTour }) => {
          if (active) setOverlay(() => GardenTour);
        }).catch(() => undefined);
      });
    });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [Overlay, pathname, gardenReady]);
  return pathname === '/' && gardenReady && Overlay
    ? <Overlay tabNames={tabNames} barHeight={barHeight} bottomInset={bottomInset} /> : null;
}

const GardenTabs = memo(function GardenTabs() {
  const glyphsReady = useGlyphFont();
  const { bottom } = useSafeAreaInsets();
  const bottomInset = navigationBottomInset(bottom);
  const barHeight = 58 + bottomInset;
  if (!glyphsReady) return null;
  return (
    <TabSceneContext.Provider value>
      <Tabs screenListeners={({ navigation }) => ({
        tabPress: event => {
          if (navigation.isFocused()) return;
          requestAnimationFrame(() => {
            if (!event.defaultPrevented && navigation.isFocused()) playCue('ui_tab');
          });
        },
      })} screenOptions={{
        headerShown: false, tabBarActiveTintColor: colors.gold, tabBarInactiveTintColor: colors.muted,
        sceneStyle: { backgroundColor: colors.obsidian },
        tabBarStyle: [styles.bar, { height: barHeight, paddingBottom: bottomInset }],
        tabBarItemStyle: styles.item,
        tabBarLabelPosition: 'below-icon',
      }}>
        {tabs.map(({ name, title, icon }) => <Tabs.Screen key={name} name={name} options={{
          title, tabBarAccessibilityLabel: title,
          tabBarLabel: ({ color }) => <Text numberOfLines={1} maxFontSizeMultiplier={1.1} adjustsFontSizeToFit
            style={[styles.label, { color }]}>{name === 'daily-storm' ? 'Daily' : title}</Text>,
          tabBarIcon: ({ focused, color }) => <View style={styles.icon}>
            {focused && <View style={styles.glow} />}
            <Icon name={icon} color={color} size={22} />
          </View>,
        }} />)}
      </Tabs>
      <DeferredGardenTour bottomInset={bottomInset} barHeight={barHeight} />
    </TabSceneContext.Provider>
  );
});

export default GardenTabs;

const styles = StyleSheet.create({
  bar: { backgroundColor: colors.deep, borderTopColor: colors.brass, borderTopWidth: StyleSheet.hairlineWidth },
  item: { paddingHorizontal: 1, paddingVertical: 3, justifyContent: 'center' },
  label: { width: '100%', fontFamily: fonts.label, fontSize: 12, textAlign: 'center',
    includeFontPadding: false },
  icon: { alignItems: 'center', justifyContent: 'center', width: 32, height: 29 },
  glow: { position: 'absolute', top: 0, width: 18, height: 1, backgroundColor: colors.gold, borderRadius: 1,
    shadowColor: colors.gold, shadowOpacity: 0.8, shadowRadius: 4, shadowOffset: { width: 0, height: 0 }, elevation: 2 },
});

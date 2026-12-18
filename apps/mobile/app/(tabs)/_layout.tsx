import { Tabs, usePathname } from 'expo-router';
import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { playCue } from '../../src/audio/manager';
import { useGarden } from '../../src/game/native-store';
import { selectFtueComplete } from '../../src/game/store';
import { colors, fonts, useGlyphFont } from '../../src/theme';
import { Icon, navigationBottomInset, TabSceneContext, type IconName } from '../../src/ui';
import { useTabBadges } from '../../src/ui/badges';
import { GlobalHud } from '../../src/ui/GlobalHud';

const tabs = [
  { name: 'index', title: 'Garden', icon: 'garden' },
  { name: 'shop', title: 'Shop', icon: 'shop' },
  { name: 'daily-storm', title: 'Play', icon: 'daily' },
  { name: 'hatchery', title: 'Hatchery', icon: 'hatchery' },
  { name: 'social', title: 'Social', icon: 'guild' },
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
  const ftueComplete = useGarden(selectFtueComplete);
  const badges = useTabBadges();
  const { bottom } = useSafeAreaInsets();
  const bottomInset = navigationBottomInset(bottom);
  const barHeight = 58 + bottomInset;
  if (!glyphsReady) return null;
  return (
    <TabSceneContext.Provider value>
      <View style={styles.root}>
        {ftueComplete && <SafeAreaView edges={['top', 'left', 'right']} style={styles.hudSafe}>
          <GlobalHud />
        </SafeAreaView>}
        <View style={styles.tabsWrap}>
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
            {tabs.map(({ name, title, icon }) => {
              const hasBadge = badges[name];
              return <Tabs.Screen key={name} name={name} options={{
                title, tabBarAccessibilityLabel: hasBadge ? `${title}, action ready` : title,
                tabBarLabel: ({ color }) => <Text numberOfLines={1} maxFontSizeMultiplier={1.1} adjustsFontSizeToFit
                  style={[styles.label, { color }]}>{title}</Text>,
                tabBarIcon: ({ focused, color }) => <View style={styles.icon}>
                  {focused && <View style={styles.glow} />}
                  <Icon name={icon} color={color} size={22} />
                  {hasBadge && <View style={name === 'hatchery' || name === 'shop' ? styles.goldDot : styles.redDot} />}
                </View>,
              }} />;
            })}
          </Tabs>
        </View>
      </View>
      <DeferredGardenTour bottomInset={bottomInset} barHeight={barHeight} />
    </TabSceneContext.Provider>
  );
});

export default GardenTabs;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.obsidian },
  hudSafe: { backgroundColor: colors.deep },
  tabsWrap: { flex: 1 },
  bar: { backgroundColor: colors.deep, borderTopColor: colors.brass, borderTopWidth: StyleSheet.hairlineWidth },
  item: { paddingHorizontal: 1, paddingVertical: 3, justifyContent: 'center' },
  label: { width: '100%', fontFamily: fonts.label, fontSize: 12, textAlign: 'center', includeFontPadding: false },
  icon: { alignItems: 'center', justifyContent: 'center', width: 34, height: 29 },
  glow: { position: 'absolute', top: 0, width: 18, height: 1, backgroundColor: colors.gold, borderRadius: 1,
    shadowColor: colors.gold, shadowOpacity: 0.8, shadowRadius: 4, shadowOffset: { width: 0, height: 0 }, elevation: 2 },
  redDot: {
    position: 'absolute', top: 2, right: 3, width: 8, height: 8, borderRadius: 4,
    backgroundColor: colors.crimson, borderWidth: 1, borderColor: colors.deep,
  },
  goldDot: {
    position: 'absolute', top: 2, right: 3, width: 8, height: 8, borderRadius: 4,
    backgroundColor: colors.gold, borderWidth: 1, borderColor: colors.deep,
  },
});

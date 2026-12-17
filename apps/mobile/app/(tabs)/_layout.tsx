import { Tabs } from 'expo-router';
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts, useGlyphFont } from '../../src/theme';
import { Icon, navigationBottomInset, TabSceneContext, type IconName } from '../../src/ui';

const tabs = [
  { name: 'index', title: 'Garden', icon: 'garden' },
  { name: 'shop', title: 'Shop', icon: 'shop' },
  { name: 'daily-storm', title: 'Daily Storm', icon: 'daily' },
  { name: 'hatchery', title: 'Hatchery', icon: 'hatchery' },
  { name: 'social', title: 'Social', icon: 'social' },
] as const satisfies readonly { name: string; title: string; icon: IconName }[];

const GardenTabs = memo(function GardenTabs() {
  const glyphsReady = useGlyphFont();
  const { bottom } = useSafeAreaInsets();
  const bottomInset = navigationBottomInset(bottom);
  if (!glyphsReady) return null;
  return (
    <TabSceneContext.Provider value>
      <Tabs screenOptions={{
        headerShown: false, tabBarActiveTintColor: colors.gold, tabBarInactiveTintColor: colors.muted,
        sceneStyle: { backgroundColor: colors.obsidian },
        tabBarStyle: [styles.bar, { height: 58 + bottomInset, paddingBottom: bottomInset }],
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

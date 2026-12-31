import { Tabs } from 'expo-router';
import { Image, type ImageSourcePropType, type ColorValue } from 'react-native';

// Keep web navigation aligned with the actual customer native tabs.
// The previous Expo Starter home/explore triggers redirected valid routes to home.
const homeIcon = require('@/assets/images/tabIcons/home.png') as ImageSourcePropType;
const featureIcon = require('@/assets/images/tabIcons/explore.png') as ImageSourcePropType;
const icon = (source: ImageSourcePropType, color: ColorValue) => (
  <Image source={source} style={{ width: 23, height: 23, tintColor: color }} resizeMode="contain" />
);

export default function AppTabs() {
  return (
    <Tabs screenOptions={{
      headerShown: false,
      tabBarStyle: { backgroundColor: '#FFFFFF', borderTopColor: '#D9EEF4', height: 64, paddingTop: 6, paddingBottom: 8 },
      tabBarActiveTintColor: '#45B8CC',
      tabBarInactiveTintColor: '#688795',
      tabBarLabelStyle: { fontSize: 12, fontWeight: '700' },
    }}>
      <Tabs.Screen name="index" options={{ title: 'الرئيسية', tabBarIcon: ({ color }) => icon(homeIcon, color) }} />
      <Tabs.Screen name="orders" options={{ title: 'الطلبات', tabBarIcon: ({ color }) => icon(featureIcon, color) }} />
      <Tabs.Screen name="consultation" options={{ title: 'الاستشارة', tabBarIcon: ({ color }) => icon(featureIcon, color) }} />
      <Tabs.Screen name="account" options={{ title: 'حسابي', tabBarIcon: ({ color }) => icon(homeIcon, color) }} />
    </Tabs>
  );
}

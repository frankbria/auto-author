import Feather from '@expo/vector-icons/Feather';
import { Tabs } from 'expo-router';

import { colors, fonts } from '@/theme';

export default function TabLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.cta,
        tabBarInactiveTintColor: colors.mutedInk,
        tabBarStyle: { backgroundColor: colors.white, borderTopColor: colors.line, minHeight: 64 },
        tabBarLabelStyle: { fontFamily: fonts.semibold, fontSize: 13 },
        sceneStyle: { backgroundColor: colors.paper },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: 'Today', tabBarIcon: ({ color, size }) => <Feather name="sun" color={color as string} size={size} /> }}
      />
      <Tabs.Screen
        name="books"
        options={{ title: 'Books', tabBarIcon: ({ color, size }) => <Feather name="book" color={color as string} size={size} /> }}
      />
      <Tabs.Screen
        name="settings"
        options={{ title: 'Settings', tabBarIcon: ({ color, size }) => <Feather name="settings" color={color as string} size={size} /> }}
      />
    </Tabs>
  );
}

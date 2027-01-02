import Constants from 'expo-constants';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Body, Button, Card, Heading, Screen } from '@/components/ui';
import { config } from '@/lib/config';
import { useSession } from '@/lib/session-context';
import { colors, fonts, space } from '@/theme';

export default function SettingsScreen() {
  const { user, signOut } = useSession();
  const [busy, setBusy] = useState(false);

  const onSignOut = async () => {
    setBusy(true);
    await signOut();
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <Heading>Settings</Heading>
        <Card>
          <Text style={styles.label}>Signed in as</Text>
          <Text style={styles.value}>{user?.email}</Text>
        </Card>
        <Card>
          <Text style={styles.label}>Your account</Text>
          <Body muted>Your profile, password and two-step sign-in are managed on the web.</Body>
          <View style={{ marginTop: space.sm }}>
            <Button
              label="Open account settings"
              variant="secondary"
              accessibilityHint="Opens the web page"
              onPress={() => void WebBrowser.openBrowserAsync(`${config.webUrl}/dashboard/settings`)}
            />
          </View>
        </Card>
        <Button label="Sign out" onPress={onSignOut} busy={busy} accessibilityHint="Removes your session from this phone" />
        <Text style={styles.footer}>
          Version {Constants.expoConfig?.version ?? '?'}
          {config.appEnv !== 'production' ? ` · ${config.appEnv}` : ''}
        </Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg },
  label: { fontFamily: fonts.semibold, fontSize: 15, color: colors.mutedInk },
  value: { fontFamily: fonts.bold, fontSize: 18, color: colors.ink },
  footer: { fontFamily: fonts.regular, fontSize: 14, color: colors.mutedInk, textAlign: 'center' },
});

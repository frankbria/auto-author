import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { Body, Button, ErrorNote, Field, Heading, Screen, TextLink } from '@/components/ui';
import { authClient } from '@/lib/auth-client';
import { verifySecondStep, type AuthClientLike } from '@/lib/session';
import { colors, fonts, space } from '@/theme';

const TOTP_LENGTH = 6;

/** The second step of sign-in, for accounts with two-step sign-in on. */
export default function TwoFactorScreen() {
  const [code, setCode] = useState('');
  const [backupCode, setBackupCode] = useState(false);
  const [trustDevice, setTrustDevice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A typed 6-digit code is sent once; editing it after an error sends again.
  const autoSent = useRef(false);

  const submit = async (value = code) => {
    if (busy || !value) return;
    setBusy(true);
    setError(null);
    const outcome = await verifySecondStep(authClient as unknown as AuthClientLike, value, { backupCode, trustDevice });
    setBusy(false);
    if (outcome.kind === 'error') {
      setError(outcome.message);
      setCode('');
      autoSent.current = false;
    }
    // Signed in: the root layout opens the app as the session arrives.
  };

  const onChange = (value: string) => {
    const next = backupCode ? value : value.replace(/\D/g, '').slice(0, TOTP_LENGTH);
    setCode(next);
    if (!backupCode && next.length === TOTP_LENGTH && !autoSent.current) {
      autoSent.current = true;
      void submit(next);
    }
  };

  const switchMode = () => {
    setBackupCode((b) => !b);
    setCode('');
    setError(null);
    autoSent.current = false;
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={{ gap: space.sm }}>
          <Heading>Two-step sign-in</Heading>
          <Body muted>
            {backupCode ? 'Enter one of your single-use backup codes.' : 'Enter the 6-digit code from your authenticator app.'}
          </Body>
        </View>
        <Field
          key={backupCode ? 'backup' : 'totp'}
          label={backupCode ? 'Backup code' : 'Verification code'}
          value={code}
          onChangeText={onChange}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={backupCode ? 'default' : 'number-pad'}
          autoComplete={backupCode ? 'off' : 'one-time-code'}
          textContentType="oneTimeCode"
          maxLength={backupCode ? 64 : TOTP_LENGTH}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
        <View style={styles.trust}>
          <Text style={styles.trustLabel} nativeID="trust-label">
            Trust this phone for 30 days
          </Text>
          <Switch
            value={trustDevice}
            onValueChange={setTrustDevice}
            accessibilityLabelledBy="trust-label"
            accessibilityLabel="Trust this phone for 30 days"
            trackColor={{ true: colors.ink, false: colors.line }}
            thumbColor={colors.white}
          />
        </View>
        <ErrorNote message={error} />
        <Button label="Verify" onPress={() => void submit()} busy={busy} disabled={!code} />
        <View style={styles.links}>
          <TextLink label={backupCode ? 'Use authenticator code instead' : 'Use a backup code instead'} onPress={switchMode} />
          <TextLink label="Back to sign in" onPress={() => router.back()} />
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingTop: space.xl * 2, gap: space.lg },
  trust: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  trustLabel: { fontFamily: fonts.regular, fontSize: 16, color: colors.ink, flex: 1 },
  links: { gap: space.md, alignItems: 'center' },
});

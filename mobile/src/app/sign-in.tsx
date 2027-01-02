import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Logo } from '@/components/Logo';
import { Body, Button, ErrorNote, Field, Heading, Screen, TextLink } from '@/components/ui';
import { authClient } from '@/lib/auth-client';
import { config } from '@/lib/config';
import { signIn, type AuthClientLike } from '@/lib/session';
import { colors, fonts, space } from '@/theme';

export default function SignInScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const outcome = await signIn(authClient as unknown as AuthClientLike, email, password);
    setBusy(false);
    if (outcome.kind === 'error') {
      setError(outcome.message);
      return;
    }
    setPassword('');
    // Signed in: the root layout opens the app as the session arrives.
    if (outcome.kind === 'second-step') router.push('/two-factor');
  };

  // Account set-up and recovery stay on the web (design brief §3).
  const openWeb = (path: string) => void WebBrowser.openBrowserAsync(`${config.webUrl}${path}`);

  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Logo />
          <View style={{ gap: space.sm }}>
            <Heading>Welcome back</Heading>
            <Body muted>Sign in with your Auto Author account. Your books and answers are already here.</Body>
          </View>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="username"
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
          />
          <View style={{ gap: space.sm }}>
            <Field
              ref={passwordRef}
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
              returnKeyType="go"
              onSubmitEditing={submit}
            />
            <View style={styles.forgot}>
              <TextLink label="Forgot password?" hint="Opens the web page to reset it" onPress={() => openWeb('/auth/forgot-password')} />
            </View>
          </View>
          <ErrorNote message={error} />
          <Button label="Sign in" onPress={submit} busy={busy} />
          <Text style={styles.newHere}>
            New to Auto Author?{' '}
            <TextLink label="Start your free trial" hint="Opens sign-up on the web" onPress={() => openWeb('/auth/sign-up')} />
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingTop: space.xl * 2, gap: space.lg },
  forgot: { alignItems: 'flex-end' },
  newHere: { fontFamily: fonts.regular, fontSize: 16, color: colors.ink, textAlign: 'center' },
});

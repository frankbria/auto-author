import type { ComponentRef, ReactNode, Ref } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, fonts, radius, space } from '@/theme';

export function Screen({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return (
    <SafeAreaView style={[styles.screen, style]} edges={['top', 'left', 'right']}>
      {children}
    </SafeAreaView>
  );
}

export function Heading({ children }: { children: ReactNode }) {
  return (
    <Text style={styles.heading} accessibilityRole="header">
      {children}
    </Text>
  );
}

export function Body({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && { color: colors.mutedInk }]}>{children}</Text>;
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  busy?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
}

export function Button({ label, onPress, variant = 'primary', busy = false, disabled = false, accessibilityHint }: ButtonProps) {
  const primary = variant === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.primary : styles.secondary,
        pressed && (primary ? styles.primaryPressed : styles.secondaryPressed),
        (disabled || busy) && styles.dimmed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={primary ? colors.white : colors.ink} />
      ) : (
        <Text style={[styles.buttonText, { color: primary ? colors.white : colors.ink }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function TextLink({ label, onPress, hint }: { label: string; onPress: () => void; hint?: string }) {
  return (
    <Text accessibilityRole="link" accessibilityHint={hint} onPress={onPress} style={styles.link} suppressHighlighting>
      {label}
    </Text>
  );
}

interface FieldProps extends TextInputProps {
  label: string;
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

export function Field({ label, style, ref, ...input }: FieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        placeholderTextColor={colors.mutedInk}
        style={[styles.input, style]}
        {...input}
      />
    </View>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <View style={styles.errorNote} accessibilityLiveRegion="polite" accessibilityRole="alert">
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

export function Card({ children, tone = 'white' }: { children: ReactNode; tone?: 'white' | 'sage' }) {
  return <View style={[styles.card, tone === 'sage' && styles.sageCard]}>{children}</View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  heading: { fontFamily: fonts.extrabold, fontSize: 32, lineHeight: 38, color: colors.ink },
  body: { fontFamily: fonts.regular, fontSize: 17, lineHeight: 25, color: colors.ink },
  button: {
    minHeight: 56,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
  },
  primary: { backgroundColor: colors.cta },
  primaryPressed: { backgroundColor: colors.ctaPressed },
  secondary: { backgroundColor: colors.white, borderWidth: 1.5, borderColor: colors.line },
  secondaryPressed: { backgroundColor: colors.sage },
  dimmed: { opacity: 0.6 },
  buttonText: { fontFamily: fonts.bold, fontSize: 18 },
  link: { fontFamily: fonts.bold, fontSize: 16, color: colors.ctaPressed, textDecorationLine: 'underline' },
  field: { gap: space.sm },
  label: { fontFamily: fonts.semibold, fontSize: 15, color: colors.ink },
  input: {
    minHeight: 52,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    borderRadius: radius.input,
    backgroundColor: colors.white,
    paddingHorizontal: space.md,
    fontFamily: fonts.regular,
    fontSize: 17,
    color: colors.ink,
  },
  errorNote: { backgroundColor: colors.blush, borderRadius: radius.input, padding: space.md },
  errorText: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 21, color: colors.ink },
  card: {
    backgroundColor: colors.white,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: space.lg,
    gap: space.sm,
  },
  sageCard: { backgroundColor: colors.sage, borderColor: colors.sage },
});

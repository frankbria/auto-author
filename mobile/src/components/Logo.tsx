import { StyleSheet, Text, View } from 'react-native';

import { colors, fonts } from '@/theme';

/** The round "A" mark from the design brief's sign-in screen. */
export function Logo() {
  return (
    <View style={styles.circle} accessible accessibilityRole="image" accessibilityLabel="Auto Author">
      <Text style={styles.letter}>A</Text>
      <View style={styles.swoosh} />
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.sun,
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: { fontFamily: fonts.extrabold, fontSize: 38, lineHeight: 44, color: colors.ink },
  swoosh: {
    position: 'absolute',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.cta,
    top: 35,
    transform: [{ rotate: '-6deg' }],
  },
});

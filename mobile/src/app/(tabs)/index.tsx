import { router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Body, Button, Card, Screen } from '@/components/ui';
import { greeting, todayLabel } from '@/lib/greeting';
import { useSession } from '@/lib/session-context';
import { colors, fonts, space } from '@/theme';

/**
 * Today. The next interview question lands here once answering from the phone
 * is built (slice 06); until then it says so plainly and points to the books.
 */
export default function TodayScreen() {
  const { user } = useSession();
  const now = new Date();
  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={{ gap: space.xs }}>
          <Text style={styles.date}>{todayLabel(now)}</Text>
          <Text style={styles.greeting} accessibilityRole="header">
            {greeting(user?.name, now)}
          </Text>
        </View>
        <Card tone="sage">
          <Text style={styles.kicker}>COMING SOON</Text>
          <Text style={styles.cardTitle}>Your next interview question will appear here.</Text>
          <Body>Soon you’ll answer it by voice, even with no signal. For now, your books are one tap away.</Body>
          <View style={{ marginTop: space.sm }}>
            <Button label="See your books" onPress={() => router.navigate('/books')} />
          </View>
        </Card>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg },
  date: { fontFamily: fonts.regular, fontSize: 17, color: colors.mutedInk },
  greeting: { fontFamily: fonts.extrabold, fontSize: 32, lineHeight: 38, color: colors.ink },
  kicker: { fontFamily: fonts.bold, fontSize: 13, letterSpacing: 1.5, color: colors.mutedInk },
  cardTitle: { fontFamily: fonts.extrabold, fontSize: 22, lineHeight: 28, color: colors.ink },
});

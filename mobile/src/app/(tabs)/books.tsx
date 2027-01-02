import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { Body, Button, Card, ErrorNote, Heading, Screen } from '@/components/ui';
import { ApiError, type Book } from '@/lib/api';
import { chapterCount } from '@/lib/books';
import { config } from '@/lib/config';
import { useSession } from '@/lib/session-context';
import { colors, fonts, space } from '@/theme';

type State = { kind: 'loading' } | { kind: 'ready'; books: Book[] } | { kind: 'error'; message: string; terms?: boolean };

export default function BooksScreen() {
  const { api } = useSession();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    () =>
      api.listBooks().then(
        (books): State => ({ kind: 'ready', books }),
        // A 401 has already sent the app back to sign-in.
        (error): State => ({
          kind: 'error',
          message: error instanceof ApiError ? error.message : 'Something went wrong. Try again.',
          terms: error instanceof ApiError && error.code === 'TERMS_NOT_ACCEPTED',
        }),
      ),
    [api],
  );

  useEffect(() => {
    let current = true;
    void load().then((next) => current && setState(next));
    return () => {
      current = false;
    };
  }, [load]);

  const retry = async () => {
    setState({ kind: 'loading' });
    setState(await load());
  };

  const refresh = async () => {
    setRefreshing(true);
    setState(await load());
    setRefreshing(false);
  };

  return (
    <Screen>
      <FlatList
        contentContainerStyle={styles.content}
        data={state.kind === 'ready' ? state.books : []}
        keyExtractor={(book) => book.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.ink} />}
        ListHeaderComponent={<Heading>Your books</Heading>}
        ListEmptyComponent={
          state.kind === 'loading' ? (
            <Body muted>Loading your books…</Body>
          ) : state.kind === 'error' ? (
            <View style={{ gap: space.md }}>
              <ErrorNote message={state.message} />
              {state.terms ? (
                <Button
                  label="Review the Terms on the web"
                  accessibilityHint="Opens Auto Author in the browser, where you can accept them"
                  onPress={() => void WebBrowser.openBrowserAsync(`${config.webUrl}/dashboard`)}
                />
              ) : null}
              <Button label="Try again" variant="secondary" onPress={() => void retry()} />
            </View>
          ) : (
            <Card>
              <Text style={styles.title}>No books yet</Text>
              <Body muted>Create your first book on the web. It will show up here, ready for your answers.</Body>
            </Card>
          )
        }
        renderItem={({ item }) => (
          <View accessible accessibilityLabel={`${item.title}${item.subtitle ? `, ${item.subtitle}` : ''}, ${chapterCount(item)}`}>
            <Card>
              <Text style={styles.title}>{item.title}</Text>
              {item.subtitle ? <Text style={styles.subtitle}>{item.subtitle}</Text> : null}
              <Text style={styles.meta}>{chapterCount(item)}</Text>
            </Card>
          </View>
        )}
        ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg },
  title: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 26, color: colors.ink },
  subtitle: { fontFamily: fonts.regular, fontSize: 16, color: colors.mutedInk },
  meta: { fontFamily: fonts.semibold, fontSize: 15, color: colors.mutedInk },
});

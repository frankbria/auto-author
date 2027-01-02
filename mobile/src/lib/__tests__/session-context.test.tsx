import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { SessionProvider, useSession } from '../session-context';

type SessionData = { user: { name: string; email: string }; session: { id: string } } | null;

const mockState: { data: SessionData; isPending: boolean } = { data: null, isPending: true };
const mockSignOut = jest.fn();
let mockRerender: () => Promise<void> = async () => {};

jest.mock('../auth-client', () => ({
  STORAGE_PREFIX: 'autoauthor',
  authClient: {
    useSession: () => mockState,
    getCookie: async () => '',
    signOut: () => mockSignOut(),
  },
}));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, deleteItemAsync: async () => undefined }));
jest.mock('../config', () => ({ config: { appEnv: 'staging', webUrl: 'https://w.test', apiUrl: 'https://a.test/api/v1' } }));

const signOuts: Promise<void>[] = [];
function Probe() {
  const { checking, user, signOut } = useSession();
  return (
    <>
      <Text>{`${checking ? 'checking' : 'ready'} ${user?.email ?? 'signed-out'}`}</Text>
      {/* Two requests answering 401 at once each ask for a sign-out. */}
      <Text onPress={() => signOuts.push(signOut(), signOut())}>sign out twice</Text>
    </>
  );
}

async function mount() {
  const view = await render(
    <SessionProvider>
      <Probe />
    </SessionProvider>,
  );
  mockRerender = () =>
    view.rerender(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );
  return view;
}

const signedIn: SessionData = { user: { name: 'Dana Reyes', email: 'dana@example.com' }, session: { id: 's1' } };

beforeEach(() => {
  mockState.data = null;
  mockState.isPending = true;
  mockSignOut.mockReset();
});

it('blocks only until the first session check', async () => {
  await mount();
  expect(screen.getByText('checking signed-out')).toBeTruthy();
  mockState.isPending = false;
  await mockRerender();
  expect(screen.getByText('ready signed-out')).toBeTruthy();
  // better-auth refreshes after the password step: the two-step screen stays.
  mockState.isPending = true;
  await mockRerender();
  expect(screen.getByText('ready signed-out')).toBeTruthy();
});

it('holds the app while a sign-out runs, and runs one at a time', async () => {
  mockState.data = signedIn;
  mockState.isPending = false;
  let finish!: () => void;
  mockSignOut.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
  await mount();
  expect(screen.getByText('ready dana@example.com')).toBeTruthy();

  signOuts.length = 0;
  await act(async () => {
    fireEvent.press(screen.getByText('sign out twice'));
  });
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  expect(screen.getByText('checking signed-out')).toBeTruthy();

  await act(async () => {
    finish();
    await Promise.all(signOuts);
  });
  expect(screen.getByText('ready signed-out')).toBeTruthy();

  // A later sign-in has a new session id and is shown.
  mockState.data = { ...signedIn!, session: { id: 's2' } };
  await mockRerender();
  expect(screen.getByText('ready dana@example.com')).toBeTruthy();
});

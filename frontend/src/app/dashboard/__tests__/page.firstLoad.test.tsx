/**
 * One dropped connection must not be the first thing a new user sees (#1408).
 * The real client; only the network is stubbed.
 */
import { act, render, screen } from '@testing-library/react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/lib/auth-client';
import Dashboard from '@/app/dashboard/page';

jest.mock('@/lib/auth-client');
jest.mock('next/navigation', () => ({ useRouter: jest.fn() }));

const ERROR = 'Failed to load your books. Please try again.';
const BOOK = { id: 'b1', title: 'My Book', toc_items: [], updated_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' };
const DROPPED = () => Promise.reject(new TypeError('Failed to fetch'));
const answer = (status: number, body: unknown) => () =>
  Promise.resolve({
    ok: status < 400,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response);

describe("the dashboard's first load", () => {
  const network = jest.fn();
  const realFetch = global.fetch;
  const session = { data: { user: { id: 'u' }, session: { id: 's' } }, isPending: false, error: null };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    network.mockReset();
    global.fetch = network;
    (useRouter as jest.Mock).mockReturnValue({ push: jest.fn() });
    (useSession as jest.Mock).mockReturnValue(session);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    global.fetch = realFetch;
  });
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it('is tried again, quietly, after a dropped connection', async () => {
    network.mockImplementationOnce(DROPPED).mockImplementationOnce(answer(200, [BOOK]));
    render(<Dashboard />);

    await wait(0);
    expect(screen.queryByText(ERROR)).toBeNull();
    await wait(5000);

    expect(screen.getByText('My Book')).toBeInTheDocument();
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('shows the error if the second try is dropped too, and stops there', async () => {
    network.mockImplementation(DROPPED);
    render(<Dashboard />);
    await wait(60_000);

    expect(screen.getByText(ERROR)).toBeInTheDocument();
    expect(network).toHaveBeenCalledTimes(2);
  });

  it.each([429, 500, 503])('shows the error at once when the server answered %i', async (status) => {
    network.mockImplementation(answer(status, { detail: 'no' }));
    render(<Dashboard />);
    await wait(0);
    expect(screen.getByText(ERROR)).toBeInTheDocument();
    await wait(60_000);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('does not ask again if they leave before the second try', async () => {
    network.mockImplementation(DROPPED);
    const { unmount } = render(<Dashboard />);
    await wait(0);
    unmount();
    await wait(60_000);
    expect(network).toHaveBeenCalledTimes(1);
  });
});

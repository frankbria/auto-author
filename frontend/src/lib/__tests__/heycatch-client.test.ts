jest.mock('@heycatch/sdk', () => ({
  analytics: { init: jest.fn(), optInCapturing: jest.fn(), optOutCapturing: jest.fn() },
}));

import { isSignedOut, startAnalytics } from '@/lib/heycatch-client';
import { HEYCATCH_PROJECT_KEY, beforeSend } from '@/lib/heycatch-analytics';

function fakeSdk() {
  return { init: jest.fn(), optInCapturing: jest.fn(), optOutCapturing: jest.fn() };
}

function fakeStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const signedOut = () => Promise.resolve(true);
const signedIn = () => Promise.resolve(false);

const page = (pathname: string, extra: Record<string, unknown> = {}) => ({
  hostname: 'dev.autoauthor.app',
  pathname,
  origin: 'https://dev.autoauthor.app',
  navigator: {},
  ...extra,
});

describe('startAnalytics', () => {
  it('starts opted out with the agreed settings and nothing that names the visitor', () => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/'), signedOut);
    expect(controller.started).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledWith({
      projectKey: HEYCATCH_PROJECT_KEY,
      install: { framework: 'nextjs', frameworkVersion: '16', agent: 'claude-code' },
      site: 'landing',
      persistence: 'localStorage',
      optOutCapturingByDefault: true,
      beforeSend,
    });
    const config = sdk.init.mock.calls[0][0];
    expect(config).not.toHaveProperty('apiHost');
    expect(config).not.toHaveProperty('tracingHosts');
  });

  it('opts in on a public page once the session check says signed out', async () => {
    const sdk = fakeSdk();
    startAnalytics(sdk, page('/pricing'), signedOut);
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);
  });

  it('stays opted out on a public page for a signed-in visitor (Codex, #1527)', async () => {
    const sdk = fakeSdk();
    startAnalytics(sdk, page('/'), signedIn);
    await flush();
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
  });

  it('never asks about the session, or opts in, on a first load of a page that is not public', async () => {
    for (const path of ['/dashboard', '/dashboard/books/1', '/auth/reset-password', '/profile']) {
      const sdk = fakeSdk();
      const check = jest.fn(signedOut);
      startAnalytics(sdk, page(path), check);
      await flush();
      expect(check).not.toHaveBeenCalled();
      expect(sdk.optInCapturing).not.toHaveBeenCalled();
    }
  });

  it.each(['localhost', 'autoauthor.app', 'preview.example.com'])('does not start on %s', async (hostname) => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/', { hostname }), signedOut);
    expect(controller.started).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    controller.navigate('/pricing');
    await flush();
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
  });

  it.each([{ globalPrivacyControl: true }, { doNotTrack: '1' }])('does not start for a browser sending %o', async (navigator) => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/', { navigator }), signedOut);
    expect(controller.started).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    controller.navigate('/dashboard');
    controller.navigate('/');
    await flush();
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
    expect(sdk.optOutCapturing).not.toHaveBeenCalled();
  });

  it('does nothing on the server', () => {
    const sdk = fakeSdk();
    expect(startAnalytics(sdk, null, signedOut).started).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('clears a remembered opt-in or opt-out before starting, and nothing else', () => {
    const storage = fakeStorage({ __ph_opt_in_out_hck_pk_x: '0', other: 'keep', ph_hck_posthog: '{}' });
    startAnalytics(fakeSdk(), page('/', { storage }), signedOut);
    expect([...storage.map.keys()].sort()).toEqual(['other', 'ph_hck_posthog']);
  });

  it('still starts when local storage throws', () => {
    const sdk = fakeSdk();
    const storage = { length: 1, key: () => { throw new Error('blocked'); }, removeItem: jest.fn() };
    expect(startAnalytics(sdk, page('/', { storage }), signedOut).started).toBe(true);
  });
});

describe('navigation', () => {
  it('opts out on entering a page that is not public and back in on returning, once per change', async () => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/'), signedOut);
    await flush();
    controller.navigate('/pricing');
    controller.navigate('/blog/an-article?x=1');
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);
    expect(sdk.optOutCapturing).not.toHaveBeenCalled();

    controller.navigate('/dashboard');
    controller.navigate('/dashboard/books/1');
    expect(sdk.optOutCapturing).toHaveBeenCalledTimes(1);

    controller.navigate('https://dev.autoauthor.app/pricing');
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(2);

    controller.navigate('/auth/reset-password?token=abc');
    expect(sdk.optOutCapturing).toHaveBeenCalledTimes(2);
  });

  it('stops counting on the public pages once the visitor has signed in', async () => {
    const sdk = fakeSdk();
    let out = true;
    const controller = startAnalytics(sdk, page('/auth/sign-in'), () => Promise.resolve(out));
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);

    out = false; // the visitor signs in and is sent to /pricing
    controller.navigate('/pricing');
    // capture stops at once, before the check answers
    expect(sdk.optOutCapturing).toHaveBeenCalledTimes(1);
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);

    controller.navigate('/');
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);
  });

  it('counts again after signing out', async () => {
    const sdk = fakeSdk();
    let out = false;
    const controller = startAnalytics(sdk, page('/dashboard'), () => Promise.resolve(out));
    out = true;
    controller.navigate('/');
    await flush();
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);
  });

  it('ignores a slow answer for a page the visitor has already left', async () => {
    const sdk = fakeSdk();
    let release!: (v: boolean) => void;
    const slow = () => new Promise<boolean>((resolve) => (release = resolve));
    const controller = startAnalytics(sdk, page('/'), slow);
    controller.navigate('/dashboard');
    release(true);
    await flush();
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
  });
});

describe('isSignedOut', () => {
  const respond = (body: unknown, ok = true) =>
    jest.fn().mockResolvedValue({ ok, json: () => Promise.resolve(body) }) as unknown as typeof fetch;

  it('is true only when the session endpoint answers null', async () => {
    const f = respond(null);
    await expect(isSignedOut(f)).resolves.toBe(true);
    expect((f as unknown as jest.Mock).mock.calls[0][0]).toBe('/api/auth/get-session');
  });

  it('counts a session, an error status or a failed request as signed in', async () => {
    await expect(isSignedOut(respond({ session: {}, user: {} }))).resolves.toBe(false);
    await expect(isSignedOut(respond(null, false))).resolves.toBe(false);
    await expect(isSignedOut(jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch)).resolves.toBe(false);
  });
});

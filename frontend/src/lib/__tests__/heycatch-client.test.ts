jest.mock('@heycatch/sdk', () => ({
  analytics: { init: jest.fn(), optInCapturing: jest.fn(), optOutCapturing: jest.fn() },
}));

import { startAnalytics } from '@/lib/heycatch-client';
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

const page = (pathname: string, extra: Record<string, unknown> = {}) => ({
  hostname: 'dev.autoauthor.app',
  pathname,
  origin: 'https://dev.autoauthor.app',
  navigator: {},
  ...extra,
});

describe('startAnalytics', () => {
  it('starts on a public page with the agreed settings and nothing that names the visitor', () => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/'));
    expect(controller.started).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledWith({
      projectKey: HEYCATCH_PROJECT_KEY,
      install: { framework: 'nextjs', frameworkVersion: '16', agent: 'claude-code' },
      site: 'landing',
      persistence: 'localStorage',
      optOutCapturingByDefault: false,
      beforeSend,
    });
    const config = sdk.init.mock.calls[0][0];
    expect(config).not.toHaveProperty('apiHost');
    expect(config).not.toHaveProperty('tracingHosts');
  });

  it('starts opted out on a first load of a page that is not public', () => {
    for (const path of ['/dashboard', '/dashboard/books/1', '/auth/reset-password', '/profile']) {
      const sdk = fakeSdk();
      startAnalytics(sdk, page(path));
      expect(sdk.init.mock.calls[0][0].optOutCapturingByDefault).toBe(true);
    }
  });

  it.each(['localhost', 'autoauthor.app', 'preview.example.com'])('does not start on %s', (hostname) => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/', { hostname }));
    expect(controller.started).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    controller.navigate('/pricing');
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
  });

  it.each([{ globalPrivacyControl: true }, { doNotTrack: '1' }])('does not start for a browser sending %o', (navigator) => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/', { navigator }));
    expect(controller.started).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    controller.navigate('/dashboard');
    controller.navigate('/');
    expect(sdk.optInCapturing).not.toHaveBeenCalled();
    expect(sdk.optOutCapturing).not.toHaveBeenCalled();
  });

  it('does nothing on the server', () => {
    const sdk = fakeSdk();
    expect(startAnalytics(sdk, null).started).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('clears a remembered opt-in or opt-out before starting, and nothing else', () => {
    const storage = fakeStorage({ __ph_opt_in_out_hck_pk_x: '0', other: 'keep', ph_hck_posthog: '{}' });
    startAnalytics(fakeSdk(), page('/', { storage }));
    expect([...storage.map.keys()].sort()).toEqual(['other', 'ph_hck_posthog']);
  });

  it('still starts when local storage throws', () => {
    const sdk = fakeSdk();
    const storage = { length: 1, key: () => { throw new Error('blocked'); }, removeItem: jest.fn() };
    expect(startAnalytics(sdk, page('/', { storage })).started).toBe(true);
  });
});

describe('navigation', () => {
  it('opts out on entering a page that is not public and back in on returning, once per change', () => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/'));
    controller.navigate('/pricing');
    controller.navigate('/blog/an-article?x=1');
    expect(sdk.optOutCapturing).not.toHaveBeenCalled();
    expect(sdk.optInCapturing).not.toHaveBeenCalled();

    controller.navigate('/dashboard');
    controller.navigate('/dashboard/books/1');
    expect(sdk.optOutCapturing).toHaveBeenCalledTimes(1);

    controller.navigate('https://dev.autoauthor.app/pricing');
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);

    controller.navigate('/auth/reset-password?token=abc');
    expect(sdk.optOutCapturing).toHaveBeenCalledTimes(2);
  });

  it('opts in when a visitor who landed on a signed-in page goes to a public one', () => {
    const sdk = fakeSdk();
    const controller = startAnalytics(sdk, page('/dashboard'));
    controller.navigate('/');
    expect(sdk.optInCapturing).toHaveBeenCalledTimes(1);
    expect(sdk.optOutCapturing).not.toHaveBeenCalled();
  });
});

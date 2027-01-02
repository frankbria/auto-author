import {
  ANALYTICS_HOSTS,
  beforeSend,
  cleanUrl,
  isAnalyticsHost,
  isPublicPath,
  sendsPrivacySignal,
  type CapturedEvent,
} from '@/lib/heycatch-analytics';

describe('the host gate', () => {
  it('sends from staging and live only', () => {
    expect([...ANALYTICS_HOSTS].sort()).toEqual(['app.autoauthor.app', 'dev.autoauthor.app']);
    expect(isAnalyticsHost('dev.autoauthor.app')).toBe(true);
    expect(isAnalyticsHost('app.autoauthor.app')).toBe(true);
  });

  it.each(['localhost', '127.0.0.1', 'autoauthor.app', 'www.autoauthor.app', 'preview.autoauthor.app', 'app.autoauthor.app.evil.test'])(
    'sends nothing from %s',
    (host) => expect(isAnalyticsHost(host)).toBe(false)
  );
});

describe('public pages', () => {
  it.each(['/', '/pricing', '/pricing/', '/blog', '/blog/', '/blog/some-article', '/privacy', '/terms', '/auth/sign-in', '/auth/sign-up'])(
    '%s is public',
    (path) => expect(isPublicPath(path)).toBe(true)
  );

  it.each([
    '/dashboard',
    '/dashboard/books/abc',
    '/dashboard/books/abc/summary',
    '/dashboard/settings',
    '/dashboard/help',
    '/profile',
    // the auth pages that carry or follow a token
    '/auth/reset-password',
    '/auth/forgot-password',
    '/auth/verify-email',
    '/auth/verify-2fa',
    '/blog/a/b',
    '/api/auth/magic-link/verify',
    '/pricingx',
  ])('%s is not public', (path) => expect(isPublicPath(path)).toBe(false));
});

describe('privacy signals', () => {
  it('honours Global Privacy Control and Do Not Track', () => {
    expect(sendsPrivacySignal({ globalPrivacyControl: true })).toBe(true);
    expect(sendsPrivacySignal({ doNotTrack: '1' })).toBe(true);
  });

  it('sends when neither is set', () => {
    expect(sendsPrivacySignal({})).toBe(false);
    expect(sendsPrivacySignal({ globalPrivacyControl: false, doNotTrack: '0' })).toBe(false);
    expect(sendsPrivacySignal({ doNotTrack: null })).toBe(false);
    expect(sendsPrivacySignal(undefined)).toBe(false);
  });
});

describe('cleanUrl', () => {
  it('keeps utm_* parameters and drops every other one and the fragment', () => {
    expect(
      cleanUrl('https://app.autoauthor.app/pricing?utm_source=x&token=abc&utm_campaign=heycatch&code=1#access_token=z')
    ).toBe('https://app.autoauthor.app/pricing?utm_source=x&utm_campaign=heycatch');
  });

  it('leaves a clean address as it is', () => {
    expect(cleanUrl('https://app.autoauthor.app/')).toBe('https://app.autoauthor.app/');
  });

  it('cuts a non-URL value at ? or #', () => {
    expect(cleanUrl('/auth/reset-password?token=abc')).toBe('/auth/reset-password');
    expect(cleanUrl('$direct')).toBe('$direct');
  });
});

describe('beforeSend', () => {
  const pageview = (url: string, extra: Partial<CapturedEvent> = {}): CapturedEvent => ({
    event: '$pageview',
    properties: { $current_url: url, $pathname: new URL(url).pathname },
    ...extra,
  });

  it('drops session recordings', () => {
    for (const event of ['$snapshot', '$snapshot_items', '$session_recording_started']) {
      expect(beforeSend({ event, properties: { $current_url: 'https://app.autoauthor.app/' } })).toBeNull();
    }
  });

  it('drops any event from a page that is not public, or from no page at all', () => {
    expect(beforeSend(pageview('https://app.autoauthor.app/dashboard'))).toBeNull();
    expect(beforeSend(pageview('https://app.autoauthor.app/auth/reset-password?token=abc'))).toBeNull();
    expect(beforeSend({ event: '$autocapture', properties: {} })).toBeNull();
    expect(beforeSend(null)).toBeNull();
  });

  it('keeps public events with every address cleaned, including the person properties', () => {
    const event = pageview('https://app.autoauthor.app/?utm_source=x&ref=secret#frag', {
      properties: {
        $current_url: 'https://app.autoauthor.app/?utm_source=x&ref=secret#frag',
        $pathname: '/?ref=secret',
        $referrer: 'https://app.autoauthor.app/auth/reset-password?token=abc',
        $initial_referrer: 'https://mail.example/?id=1',
        $browser: 'Chrome',
      },
      $set_once: { $initial_current_url: 'https://app.autoauthor.app/pricing?session=1', $initial_pathname: '/pricing?session=1' },
      $set: { $current_url: 'https://app.autoauthor.app/?x=1' },
    });
    const kept = beforeSend(event)!;
    expect(kept.properties).toEqual({
      $current_url: 'https://app.autoauthor.app/?utm_source=x',
      $pathname: '/',
      $referrer: 'https://app.autoauthor.app/auth/reset-password',
      $initial_referrer: 'https://mail.example/',
      $browser: 'Chrome',
    });
    expect(kept.$set_once).toEqual({ $initial_current_url: 'https://app.autoauthor.app/pricing', $initial_pathname: '/pricing' });
    expect(kept.$set).toEqual({ $current_url: 'https://app.autoauthor.app/' });
  });

  it('cleans an address under any key, such as the session entry URL staging showed leaking', () => {
    const kept = beforeSend({
      event: '$pageview',
      properties: {
        $current_url: 'https://app.autoauthor.app/',
        $session_entry_url: 'https://app.autoauthor.app/?utm_source=x&ref=secret#frag',
        $session_entry_referrer: 'https://mail.example/?id=1',
        $session_entry_pathname: '/?ref=secret',
        some_future_url: 'http://app.autoauthor.app/auth/sign-in?redirect=%2Fdashboard',
        $title: 'Pricing? Yes #1',
      },
    })!;
    expect(kept.properties).toEqual({
      $current_url: 'https://app.autoauthor.app/',
      $session_entry_url: 'https://app.autoauthor.app/?utm_source=x',
      $session_entry_referrer: 'https://mail.example/',
      $session_entry_pathname: '/',
      some_future_url: 'http://app.autoauthor.app/auth/sign-in',
      $title: 'Pricing? Yes #1',
    });
  });

  it('judges the page by $pathname when there is no $current_url', () => {
    expect(beforeSend({ event: '$pageleave', properties: { $pathname: '/pricing' } })).not.toBeNull();
    expect(beforeSend({ event: '$pageleave', properties: { $pathname: '/profile' } })).toBeNull();
  });
});

/**
 * Performance warnings reach Sentry only from a real person's browser on the
 * live site, once per metric per page load. Staging and test browsers spend the
 * shared Sentry allowance the live site needs for real errors.
 */

jest.mock('web-vitals', () => ({
  onCLS: jest.fn(),
  onINP: jest.fn(),
  onFCP: jest.fn(),
  onLCP: jest.fn(),
  onTTFB: jest.fn(),
}), { virtual: true });

import { onCLS, onLCP } from 'web-vitals';
import * as Sentry from '@sentry/nextjs';
import { PerformanceTracker, initializeWebVitals, resetPerformanceWarnings } from '../metrics';

const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADLESS = CHROME.replace('Chrome/', 'HeadlessChrome/');

const saved = {
  nodeEnv: process.env.NODE_ENV,
  environment: process.env.NEXT_PUBLIC_ENVIRONMENT,
};

function setEnv(name: 'NODE_ENV' | 'NEXT_PUBLIC_ENVIRONMENT', value: string | undefined) {
  const env = process.env as Record<string, string | undefined>;
  if (value === undefined) delete env[name];
  else env[name] = value;
}

function browser({ userAgent = CHROME, webdriver = false } = {}) {
  jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(window.navigator, 'webdriver', { value: webdriver, configurable: true });
}

/** Report a poor CLS through the real web-vitals callback. */
function poorCLS(value = 0.3) {
  const cb = (onCLS as jest.Mock).mock.calls.at(-1)[0];
  cb({ name: 'CLS', value });
}

beforeEach(() => {
  setEnv('NODE_ENV', 'production');
  setEnv('NEXT_PUBLIC_ENVIRONMENT', 'production');
  browser();
  resetPerformanceWarnings();
  (Sentry.captureMessage as jest.Mock).mockClear();
  (onCLS as jest.Mock).mockClear();
  (onLCP as jest.Mock).mockClear();
  initializeWebVitals();
});

afterEach(() => {
  setEnv('NODE_ENV', saved.nodeEnv);
  setEnv('NEXT_PUBLIC_ENVIRONMENT', saved.environment);
  jest.restoreAllMocks();
  Object.defineProperty(window.navigator, 'webdriver', { value: false, configurable: true });
});

describe('who sends performance warnings', () => {
  it('a real browser on the live site sends a poor metric', () => {
    poorCLS();
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect((Sentry.captureMessage as jest.Mock).mock.calls[0][0]).toBe('Performance regression: CLS');
  });

  it('staging sends nothing', () => {
    setEnv('NEXT_PUBLIC_ENVIRONMENT', 'staging');
    poorCLS();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('a build with no environment named sends nothing', () => {
    setEnv('NEXT_PUBLIC_ENVIRONMENT', undefined);
    poorCLS();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('a browser driven by automation (navigator.webdriver) sends nothing', () => {
    browser({ webdriver: true });
    poorCLS();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('headless Chrome sends nothing, even without the webdriver flag', () => {
    browser({ userAgent: HEADLESS });
    poorCLS();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('a slow custom operation from a test browser sends nothing either', () => {
    browser({ userAgent: HEADLESS });
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    const tracker = new PerformanceTracker('slow-export', 1000);
    now.mockReturnValue(1500);
    tracker.end();
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });
});

describe('one warning per metric per page load', () => {
  it('a CLS reported again on the same page load is not sent again', () => {
    poorCLS(0.3);
    poorCLS(0.4);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
  });

  it('a different poor metric on the same page load still sends', () => {
    poorCLS();
    const lcp = (onLCP as jest.Mock).mock.calls.at(-1)[0];
    lcp({ name: 'LCP', value: 5000 });
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(2);
  });

  it('a metric that was not poor does not use up its warning', () => {
    poorCLS(0.05);
    poorCLS(0.3);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
  });

  it('a skipped page (staging) does not use up the warning either', () => {
    setEnv('NEXT_PUBLIC_ENVIRONMENT', 'staging');
    poorCLS();
    setEnv('NEXT_PUBLIC_ENVIRONMENT', 'production');
    poorCLS();
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
  });
});

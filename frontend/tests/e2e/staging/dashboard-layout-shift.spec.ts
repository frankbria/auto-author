import type { Browser } from '@playwright/test';
import { test, expect } from './fixtures/auth.fixture';

/**
 * A signed-in dashboard settles without jumping: layout shift on a plain load,
 * no clicks or scrolling, stays under 0.1 (web-vitals' "good") at desktop and
 * phone widths.
 *
 * Every shift and the elements it moved are attached to the run as
 * layout-shifts-<width>.json. The elements are named by tag, id, test id and
 * classes only, never by their text: the header shows the account, and
 * test-results/ is uploaded from a public repo (#599).
 */

const GOOD_CLS = 0.1;
const SETTLE_MS = 5000;

const VIEWPORTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];

type Shift = {
  t: number;
  value: number;
  hadRecentInput: boolean;
  sources: { node: string | null; from: Rect; to: Rect }[];
};
type Rect = { x: number; y: number; w: number; h: number } | null;

/** Runs in the page before its own scripts: records every layout-shift entry. */
function observeLayoutShifts() {
  const w = window as unknown as { __shifts: unknown[] };
  w.__shifts = [];
  const describe = (node: Node | null) => {
    if (!node) return null;
    if (!(node instanceof Element)) return node.nodeName;
    const testid = node.getAttribute('data-testid');
    const classes = (node.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 6);
    return (
      node.tagName.toLowerCase() +
      (node.id ? `#${node.id}` : '') +
      (testid ? `[data-testid=${testid}]` : '') +
      classes.map((c) => `.${c}`).join('')
    );
  };
  const rect = (r: DOMRectReadOnly | undefined) =>
    r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const e = entry as PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
        sources?: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
      };
      w.__shifts.push({
        t: e.startTime, // unrounded too: rounding can split a session window at the 1 s gap
        value: e.value, // unrounded: rounding each shift before summing moves the threshold
        hadRecentInput: e.hadRecentInput,
        sources: (e.sources || []).map((s) => ({
          node: describe(s.node),
          from: rect(s.previousRect),
          to: rect(s.currentRect),
        })),
      });
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

/** web-vitals' CLS: the largest session window (gaps under 1 s, at most 5 s), input left out. */
function cumulativeLayoutShift(shifts: Shift[]): number {
  let best = 0;
  let sum = 0;
  let first = -Infinity;
  let last = -Infinity;
  for (const s of shifts.filter((x) => !x.hadRecentInput)) {
    if (s.t - last < 1000 && s.t - first < 5000) {
      sum += s.value;
    } else {
      sum = s.value;
      first = s.t;
    }
    last = s.t;
    best = Math.max(best, sum);
  }
  return best;
}

async function loadDashboard(
  browser: Browser,
  storageState: string,
  baseURL: string | undefined,
  vp: (typeof VIEWPORTS)[number]
) {
  const { name, ...options } = vp;
  // The project's baseURL, the same origin the auth fixture signed in on.
  const context = await browser.newContext({ storageState, baseURL, ...options });
  await context.addInitScript(observeLayoutShifts);
  const page = await context.newPage();
  try {
    await page.goto('/dashboard');
    // Settled: books or the empty state show. Not merely "the skeleton is gone",
    // which the error state would also satisfy, measuring nothing we care about.
    await expect(
      page.getByTestId('book-card').first().or(page.getByRole('heading', { name: 'Start Your First Book' }))
    ).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('dashboard-skeleton')).toHaveCount(0);
    await page.waitForTimeout(SETTLE_MS);
    const shifts = await page.evaluate(() => (window as unknown as { __shifts: Shift[] }).__shifts);
    const cards = await page.getByTestId('book-card').count();
    return { viewport: name, cls: cumulativeLayoutShift(shifts), cards, shifts };
  } finally {
    await context.close();
  }
}

test.describe('Dashboard layout shift on a plain load', () => {
  for (const vp of VIEWPORTS) {
    test(`${vp.name}: CLS stays under ${GOOD_CLS}`, async ({ browser, workerStorageState }, testInfo) => {
      const result = await loadDashboard(browser, workerStorageState, testInfo.project.use.baseURL, vp);
      console.log(
        `dashboard layout shift, ${result.viewport}: CLS ${result.cls.toFixed(4)}, ` +
          `${result.shifts.length} shift(s), ${result.cards} book card(s)`
      );
      await testInfo.attach(`layout-shifts-${vp.name}.json`, {
        body: JSON.stringify(result, null, 2),
        contentType: 'application/json',
      });
      expect(result.cls, JSON.stringify(result.shifts, null, 2)).toBeLessThan(GOOD_CLS);
    });
  }
});

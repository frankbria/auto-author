import { readFileSync } from 'fs';
import { expect, test, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { API, DATABASE, MONGO } from '../../../playwright.real-auth.config';
import { signUpAndVerify } from './helpers';

/**
 * The Export dialog's last button can be reached (#1381).
 *
 * The dialog was taller than the window, centred and did not scroll, so
 * "Export PDF" sat below the screen and the title above it. `click()` alone
 * would not tell a user's scroll from Playwright's own, so each case scrolls
 * the way a person does and then checks the button is on screen.
 */

const SCREENS = [
  { name: 'laptop', width: 1440, height: 900, touch: false },
  { name: 'tall-desktop', width: 1440, height: 1300, touch: false },
  { name: 'phone', width: 412, height: 839, touch: true },
  { name: 'small-phone', width: 360, height: 640, touch: true },
  { name: 'phone-landscape', width: 844, height: 390, touch: true },
];

test.use({ hasTouch: true });

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export Book' });
const exportPdf = (page: Page) => dialog(page).getByRole('button', { name: 'Export PDF' });

/** A signed-in trial user with one written chapter. Returns the book's id. */
async function bookWithAChapter(page: Page, email: string): Promise<string> {
  await signUpAndVerify(page, email);
  const created = await page.request.post(`${API}/books/`, { data: { title: 'The Decision Brief' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const title = 'Name the Decision Before You Price the Work';
  const outline = await page.request.put(`${API}/books/${id}/toc`, {
    data: {
      toc: {
        chapters: [{ id: 'ch1', title, description: '', level: 1, order: 1, subchapters: [] }],
        total_chapters: 1,
      },
    },
  });
  expect(outline.status()).toBe(200);
  const { toc } = await (await page.request.get(`${API}/books/${id}/toc`)).json();
  const written = await page.request.patch(`${API}/books/${id}/chapters/${toc.chapters[0].id}/content`, {
    data: { content: '<p>Clients ask for deliverables, but they are paying for help with a decision.</p>' },
  });
  expect(written.status()).toBe(200);
  return id;
}

async function openDialog(page: Page, id: string) {
  await page.goto(`/dashboard/books/${id}`);
  await page.getByRole('button', { name: 'Export Book' }).first().click();
  await expect(exportPdf(page)).toBeEnabled();
  // Let the zoom-in finish, or the box below is measured mid-animation.
  await dialog(page).evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
}

/** Scrolls as a person does: finger drags on a touch screen, the wheel elsewhere. */
async function scrollToTheEnd(page: Page, screen: (typeof SCREENS)[number]) {
  const x = screen.width / 2;
  if (!screen.touch) {
    await page.mouse.move(x, screen.height / 2);
    await page.mouse.wheel(0, 3000);
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const top = () => dialog(page).evaluate((e) => e.scrollTop);
  for (let drag = 0, before = -1; drag < 15 && (await top()) > before; drag++) {
    before = await top();
    const from = Math.round(screen.height * 0.8);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
    for (let y = from - 20; y >= screen.height * 0.2; y -= 20) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300); // the fling settles
  }
}

test('a trial user can scroll to Export PDF, use it and cancel on every screen size', async ({ page }, testInfo) => {
  test.setTimeout(480_000); // five screens, two openings each
  const id = await bookWithAChapter(page, `export-trial-${Date.now()}@example.com`);

  for (const screen of SCREENS) {
    await test.step(`${screen.name} ${screen.width}x${screen.height}`, async () => {
      await page.setViewportSize({ width: screen.width, height: screen.height });
      await openDialog(page, id);
      const box = (await dialog(page).boundingBox())!;
      testInfo.annotations.push({
        type: 'layout',
        description: `${screen.name} ${screen.width}x${screen.height}: dialog top=${Math.round(box.y)} bottom=${Math.round(box.y + box.height)}`,
      });
      await testInfo.attach(`${screen.name}-open`, { body: await page.screenshot(), contentType: 'image/png' });
      await scrollToTheEnd(page, screen);
      await expect(exportPdf(page), `Export PDF on ${screen.name}`).toBeInViewport({ ratio: 1, timeout: 5_000 });
      await testInfo.attach(`${screen.name}-scrolled`, { body: await page.screenshot(), contentType: 'image/png' });
      expect(box.y, `dialog top on ${screen.name}`).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `dialog bottom on ${screen.name}`).toBeLessThanOrEqual(screen.height);

      // Cancel sits beside it and still closes the dialog.
      const cancel = dialog(page).getByRole('button', { name: 'Cancel' });
      await (screen.touch ? cancel.tap() : cancel.click());
      await expect(dialog(page)).toBeHidden();

      // The trial's answer is unchanged: no file, and the way to Pro.
      await openDialog(page, id);
      await scrollToTheEnd(page, screen);
      await expect(exportPdf(page)).toBeInViewport({ ratio: 1, timeout: 5_000 });
      await (screen.touch ? exportPdf(page).tap() : exportPdf(page).click());
      await expect(page.getByText(/Exporting your book is part of Pro/)).toBeVisible();
      await expect(page.getByRole('link', { name: 'Upgrade to Pro' })).toBeVisible();
    });
  }
});

test('a Pro user can export with the pointer, by touch and from the keyboard', async ({ page }) => {
  const email = `export-pro-${Date.now()}@example.com`;
  const id = await bookWithAChapter(page, email);
  // Stripe's webhook sets this in production; nothing here buys anything.
  const mongo = await new MongoClient(MONGO).connect();
  try {
    const updated = await mongo.db(DATABASE).collection('users').updateOne({ email }, { $set: { plan: 'pro' } });
    expect(updated.matchedCount).toBe(1);
  } finally {
    await mongo.close();
  }

  const expectPdf = async (activate: () => Promise<void>) => {
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await activate();
    const file = await (await download).path();
    expect(readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-');
  };

  for (const screen of [SCREENS[0], SCREENS[2]]) {
    await test.step(`${screen.touch ? 'touch' : 'pointer'} on ${screen.name}`, async () => {
      await page.setViewportSize({ width: screen.width, height: screen.height });
      await openDialog(page, id);
      await scrollToTheEnd(page, screen);
      await expect(exportPdf(page)).toBeInViewport({ ratio: 1, timeout: 5_000 });
      await expectPdf(() => (screen.touch ? exportPdf(page).tap() : exportPdf(page).click()));
    });
  }

  await test.step('keyboard on laptop', async () => {
    await page.setViewportSize({ width: SCREENS[0].width, height: SCREENS[0].height });
    await openDialog(page, id);
    const focused = () => exportPdf(page).evaluate((e) => e === document.activeElement);
    for (let i = 0; i < 30 && !(await focused()); i++) {
      await page.keyboard.press('Tab');
      // Focus stays in the dialog, and whatever has it is on screen.
      expect(await dialog(page).evaluate((e) => e.contains(document.activeElement))).toBe(true);
      await expect(page.locator(':focus')).toBeInViewport();
    }
    expect(await focused()).toBe(true);
    await expectPdf(() => page.keyboard.press('Enter'));
  });
});

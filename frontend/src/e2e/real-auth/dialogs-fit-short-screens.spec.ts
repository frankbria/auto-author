import { expect, test, type Locator, type Page } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, TITLES, bookWith, fitsTheScreen, settled, signUpAndVerify } from './helpers';

/**
 * Every dialog scrolls when the screen is shorter than it is (#1424).
 *
 * Create New Book was 800px tall and did not scroll, so on a short phone a new
 * user could not reach its button. jsdom has no layout: only a browser shows it.
 */

const SHORT_SCREENS = [
  { width: 360, height: 560 },
  { width: 360, height: 640 },
  { width: 844, height: 390 },
];

test.use({ hasTouch: true });

/** Drags a finger up (to read on) or down (to go back) until the dialog stops moving. */
async function drag(page: Page, dialog: Locator, direction: 'on' | 'back') {
  const { width, height } = page.viewportSize()!;
  const cdp = await page.context().newCDPSession(page);
  const top = () => dialog.evaluate((e) => e.scrollTop);
  for (let turn = 0, before = -1; turn < 15 && (await top()) !== before; turn++) {
    before = await top();
    const [from, to] = direction === 'on' ? [0.8, 0.2] : [0.2, 0.8];
    const at = (part: number) => [{ x: width / 2, y: Math.round(height * part) }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
    for (let step = 1; step <= 12; step++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from + ((to - from) * step) / 12) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300); // the fling settles
  }
}

test('a finger reaches every button of the dialogs on a short screen (#1424)', async ({ page }) => {
  test.setTimeout(300_000);
  await signUpAndVerify(page, `short-screen-${Date.now()}@example.com`);
  const { id, ids } = await bookWith(page, TITLES);
  // The outline page asks before deleting only a chapter with writing in it.
  const written = await page.request.patch(`${API}/books/${id}/chapters/${ids[0]}/content`, {
    headers: SAME_ORIGIN, data: { content: '<p>Checking every detail.</p>' },
  });
  expect(written.status()).toBe(200);
  for (const screen of SHORT_SCREENS) {
    const size = `${screen.width}x${screen.height}`;
    await test.step(size, async () => {
      await page.setViewportSize(screen);
      await page.goto('/dashboard');
      await page.getByRole('button', { name: /create new book/i }).first().click();
      const create = page.getByRole('dialog', { name: 'Create New Book' });
      await settled(create);
      await fitsTheScreen(page, create, `create at ${size}`);
      await drag(page, create, 'on');
      for (const name of ['Create Book', 'Cancel']) {
        await expect.soft(create.getByRole('button', { name }), `${name} at ${size}`).toBeInViewport({ ratio: 1, timeout: 3_000 });
      }
      await drag(page, create, 'back');
      const close = create.getByRole('button', { name: 'Close' });
      await expect.soft(close, `Close at ${size}`).toBeInViewport({ ratio: 1, timeout: 3_000 });
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: /delete/i }).first().click();
      const deletion = page.getByRole('dialog', { name: /delete/i });
      await settled(deletion);
      await fitsTheScreen(page, deletion, `delete book at ${size}`);
      await drag(page, deletion, 'on');
      await expect.soft(deletion.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1, timeout: 3_000 });

      await page.goto('/profile');
      await page.getByRole('button', { name: /delete account/i }).first().click();
      const account = page.getByRole('dialog', { name: 'Delete account' });
      await settled(account);
      await fitsTheScreen(page, account, `delete account at ${size}`);

      await page.goto(`/dashboard/books/${id}/edit-toc`);
      await page.getByTitle('Delete Chapter').first().click();
      const chapter = page.getByRole('alertdialog');
      await settled(chapter);
      await fitsTheScreen(page, chapter, `delete chapter at ${size}`);
    });
  }
});

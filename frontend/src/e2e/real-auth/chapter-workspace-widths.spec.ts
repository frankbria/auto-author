import { expect, test, type Page } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { signUpAndVerify } from './helpers';

/**
 * The chapter workspace can be used at every width (#1381).
 *
 * On phones the chapter picker and the writing area shared one row, so the
 * editor was 0px wide and the picker covered the Interview Questions tab. At
 * exactly 768px the mobile layout was chosen but its picker was hidden.
 * jsdom has no layout, so only a browser can show either one.
 */

const FIRST = 'Name the Decision Before You Price the Work';
const SECOND = 'Scope Only the Work That Informs It';
/** Room for a sentence: about 30 characters at the editor's text size. */
const USABLE_WIDTH = 240;
/** The editor's own minimum height. */
const USABLE_HEIGHT = 500;
/** The project's touch target on phones; see components/ui/button.tsx. */
const TOUCH_TARGET = 44;
const WIDTHS = [360, 390, 412, 600, 767, 768, 1024, 1440];
const PHONE_WIDTHS = WIDTHS.filter((w) => w < 768);
const MENU_ACTIONS = ['Edit', 'Mark as Draft', 'Mark as In Progress', 'Mark as Completed', 'Mark as Published', 'Delete'];
const spare = (width: number) => `Spare chapter ${width}`;

test.use({ hasTouch: true });

const chapter = (id: string, title: string, order: number) => ({
  id, title, description: '', level: 1, order, subchapters: [],
});

const editor = (page: Page) => page.locator('.tiptap-editor [contenteditable="true"]');
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

/** The picker on phones, the chapter list from 768px up. */
async function selectChapter(page: Page, width: number, title: string) {
  if (width < 768) {
    await page.getByRole('combobox').tap();
    await page.getByRole('option', { name: title }).tap();
  } else {
    await page.locator('[data-testid="chapter-tab"]:not([data-tab])').filter({ hasText: title }).tap();
  }
}

async function swipeLeft(page: Page) {
  // On a 360px phone the text sits at the bottom of the screen, so a touch just
  // below it would miss the page. Bring it to the middle, as a reader would.
  await editor(page).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = (await editor(page).boundingBox())!;
  const y = Math.round(box.y + 60);
  expect(y, 'the swipe must start on the screen').toBeLessThan(page.viewportSize()!.height);
  const cdp = await page.context().newCDPSession(page);
  const at = (x: number) => [{ x: Math.round(x), y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(box.x + box.width - 20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(box.x + box.width / 2) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(box.x + 20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Opens Chapter options and taps one action. */
async function tapMenuAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'Chapter options', exact: true }).tap();
  await page.getByRole('button', { name, exact: true }).tap();
  await expect(page.getByRole('button', { name, exact: true })).toBeHidden();
}

test('every chapter option is a 44px target and works on phones', async ({ page }, testInfo) => {
  test.setTimeout(480_000);
  await signUpAndVerify(page, `workspace-menu-${Date.now()}@example.com`);
  const created = await page.request.post(`${API}/books/`, { data: { title: 'The Decision Brief' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const chapters = [chapter('ch1', FIRST, 1), ...PHONE_WIDTHS.map((w, i) => chapter(`spare${w}`, spare(w), i + 2))];
  const outline = await page.request.put(`${API}/books/${id}/toc`, {
    data: { toc: { chapters, total_chapters: chapters.length } },
  });
  expect(outline.status()).toBe(200);

  for (const width of PHONE_WIDTHS) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 840 });
      await page.goto(`/dashboard/books/${id}`);
      await expect(tab(page, 'Chapter Editor')).toBeVisible();
      await selectChapter(page, width, FIRST);
      await expect(editor(page)).toBeVisible();

      const trigger = page.getByRole('button', { name: 'Chapter options', exact: true });
      await trigger.tap();
      const sizes: string[] = [];
      for (const name of MENU_ACTIONS) {
        const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        sizes.push(`${name} ${Math.round(box.width)}x${Math.round(box.height)}`);
        expect.soft(box.height, `${name} height at ${width}px`).toBeGreaterThanOrEqual(TOUCH_TARGET);
        expect.soft(box.x, `${name} left edge at ${width}px`).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width, `${name} right edge at ${width}px`).toBeLessThanOrEqual(width);
      }
      const dots = (await trigger.boundingBox())!;
      testInfo.annotations.push({
        type: 'layout',
        description: `${width}px: trigger ${Math.round(dots.width)}x${Math.round(dots.height)}; ${sizes.join(', ')}`,
      });
      await testInfo.attach(`menu-${width}`, { body: await page.screenshot(), contentType: 'image/png' });

      await page.getByRole('button', { name: 'Edit', exact: true }).tap();
      await expect(editor(page)).toBeFocused();

      // The server only allows neighbouring steps, so go up to published and back down.
      for (const name of [
        'Mark as In Progress', 'Mark as Completed', 'Mark as Published',
        'Mark as Completed', 'Mark as In Progress', 'Mark as Draft',
      ]) {
        const saved = page.waitForResponse((r) => r.url().endsWith('/bulk-status') && r.request().method() === 'PATCH');
        await tapMenuAction(page, name);
        expect((await saved).status(), `${name} at ${width}px`).toBe(200);
      }

      await selectChapter(page, width, spare(width));
      await expect(page.getByRole('combobox')).toContainText(spare(width));
      const deleted = page.waitForResponse((r) => r.request().method() === 'DELETE');
      await tapMenuAction(page, 'Delete');
      expect((await deleted).ok(), `Delete at ${width}px`).toBe(true);
      const { toc } = await (await page.request.get(`${API}/books/${id}/toc`)).json();
      const titles = toc.chapters.map((c: { title: string }) => c.title);
      expect(titles).not.toContain(spare(width));
      expect(titles).toContain(FIRST);
    });
  }
});

test('a writer can open the interview, write and change chapter at every width', async ({ page }, testInfo) => {
  test.setTimeout(480_000); // eight widths, each waiting for an autosave
  await signUpAndVerify(page, `workspace-widths-${Date.now()}@example.com`);
  const created = await page.request.post(`${API}/books/`, { data: { title: 'The Decision Brief' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const outline = await page.request.put(`${API}/books/${id}/toc`, {
    data: { toc: { chapters: [chapter('ch1', FIRST, 1), chapter('ch2', SECOND, 2)], total_chapters: 2 } },
  });
  expect(outline.status()).toBe(200);

  for (const width of WIDTHS) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 840 });
      await page.goto(`/dashboard/books/${id}`);
      await expect(tab(page, 'Chapter Editor')).toBeVisible();
      await selectChapter(page, width, FIRST);

      // `tap` fails when anything covers the tab, which is what the picker did.
      await tab(page, 'Interview Questions').tap({ timeout: 10_000 });
      await expect(page.getByRole('button', { name: 'Generate Interview Questions' })).toBeVisible();
      await testInfo.attach(`interview-${width}`, { body: await page.screenshot(), contentType: 'image/png' });

      await tab(page, 'Chapter Editor').tap();
      await expect(editor(page)).toBeVisible();
      await editor(page).scrollIntoViewIfNeeded();
      const box = (await editor(page).boundingBox())!;
      const area = (await page.locator('.tiptap-editor').boundingBox())!;
      const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      testInfo.annotations.push({
        type: 'layout',
        description: `${width}px: editor x=${Math.round(box.x)} width=${Math.round(box.width)}, writing area height=${Math.round(area.height)}, page scrollWidth=${pageWidth}`,
      });
      expect(box.width, `editor width at ${width}px`).toBeGreaterThanOrEqual(USABLE_WIDTH);
      expect(area.height, `writing area height at ${width}px`).toBeGreaterThanOrEqual(USABLE_HEIGHT);
      expect(box.x + box.width, `editor's right edge at ${width}px`).toBeLessThanOrEqual(width);
      expect(pageWidth, `page must not scroll sideways at ${width}px`).toBeLessThanOrEqual(width);

      const written = `Written at ${width} pixels.`;
      const saved = page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && /\/chapters\/[^/]+\/content$/.test(new URL(r.url()).pathname),
        { timeout: 30_000 }
      );
      await editor(page).tap();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type(written);
      expect((await saved).status()).toBe(200);
      await testInfo.attach(`editor-${width}`, { body: await page.screenshot(), contentType: 'image/png' });

      // Leave the chapter and come back: both the selection and the text hold.
      if (width < 768) {
        await swipeLeft(page);
        await expect(page.getByRole('combobox')).toContainText(SECOND);
      } else {
        await selectChapter(page, width, SECOND);
      }
      await expect(editor(page)).not.toContainText(written);
      await selectChapter(page, width, FIRST);
      await expect(editor(page)).toContainText(written);
    });
  }
});

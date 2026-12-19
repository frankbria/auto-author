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
  const box = (await editor(page).boundingBox())!;
  const y = Math.round(box.y + 60);
  const cdp = await page.context().newCDPSession(page);
  const at = (x: number) => [{ x: Math.round(x), y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(box.x + box.width - 20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(box.x + box.width / 2) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(box.x + 20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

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

  for (const width of [360, 390, 412, 600, 767, 768, 1024, 1440]) {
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

import { expect, test, type Page } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, bookWith, signUpAndVerify } from './helpers';

/**
 * Undo never takes back a chapter's own text (#1441). One Ctrl+Z after opening a
 * chapter emptied it, and autosave stored that. Browsers have an undo of their
 * own too, which takes over when the editor has nothing left to undo, so this
 * presses real keys and reads what the server holds.
 */
const WRITTEN = ['Words written last week.', 'Words of the second chapter.'];
const text = (page: Page) => page.locator('.tiptap-editor [contenteditable="true"]');
const press = async (page: Page, keys: string, times: number) => {
  for (let i = 0; i < times; i++) await page.keyboard.press(keys);
};
/** Longer than the autosave delay, and its request. */
const pastAutosave = (page: Page) => page.waitForTimeout(6000);

test('Ctrl+Z after opening a chapter or switching to another keeps its text', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAndVerify(page, `undo-${Date.now()}@example.com`);
  const { id, ids } = await bookWith(page, ['One', 'Two']);
  const content = (chapter: string) => `${API}/books/${id}/chapters/${chapter}/content`;
  const stored = async (index: number) => (await (await page.request.get(content(ids[index]))).json()).content;
  for (const [i, words] of WRITTEN.entries()) {
    const saved = await page.request.patch(content(ids[i]), { headers: SAME_ORIGIN, data: { content: `<p>${words}</p>` } });
    expect(saved.status()).toBe(200);
  }

  await page.goto(`/dashboard/books/${id}?chapter=${ids[0]}`);
  await expect(text(page)).toHaveText(WRITTEN[0]);
  await text(page).click();
  await press(page, 'Control+z', 3);
  await pastAutosave(page);
  expect(await stored(0)).toBe(`<p>${WRITTEN[0]}</p>`);
  await expect(text(page)).toHaveText(WRITTEN[0]);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();

  // Their own typing can still be undone and redone, and no more than that.
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' And today.');
  await expect(text(page)).toHaveText(`${WRITTEN[0]} And today.`);
  await press(page, 'Control+z', 6);
  await expect(text(page)).toHaveText(WRITTEN[0]);
  await press(page, 'Control+Shift+Z', 6);
  await expect(text(page)).toHaveText(`${WRITTEN[0]} And today.`);
  await pastAutosave(page);
  expect(await stored(0)).toBe(`<p>${WRITTEN[0]} And today.</p>`);

  await page.locator('[data-testid="chapter-tab"]:not([data-tab])').filter({ hasText: 'Two' }).click();
  await expect(text(page)).toHaveText(WRITTEN[1]);
  await text(page).click();
  await press(page, 'Control+z', 3);
  await press(page, 'Control+Shift+Z', 3);
  await pastAutosave(page);
  await expect(text(page)).toHaveText(WRITTEN[1]);
  expect(await stored(1)).toBe(`<p>${WRITTEN[1]}</p>`);
  expect(await stored(0)).toBe(`<p>${WRITTEN[0]} And today.</p>`);
});

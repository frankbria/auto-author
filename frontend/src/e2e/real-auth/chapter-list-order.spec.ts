import { expect, test } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, TITLES, bookWith, signUpAndVerify } from './helpers';

test('the desktop chapter list follows the outline until the writer moves a chapter (#1425)', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAndVerify(page, `chapter-order-${Date.now()}@example.com`);
  const { id, ids } = await bookWith(page, TITLES);
  const rows = page.locator('[data-testid="chapter-tab"]:not([data-tab])');
  const listed = () => rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-rfd-draggable-id')));
  const open = async (index: number) => {
    const saved = page.waitForResponse((r) => r.url().endsWith('/chapters/tab-state') && r.request().method() === 'POST');
    await rows.filter({ hasText: TITLES[index] }).click();
    expect((await saved).status()).toBe(200);
  };

  // A list saved by the old fault, on the server only, as from another computer.
  const wrong = [ids[0], ids[3], ids[4], ids[5], ids[1], ids[2]];
  const old = await page.request.post(`${API}/books/${id}/chapters/tab-state`, {
    headers: SAME_ORIGIN,
    data: { active_chapter_id: ids[0], open_tab_ids: [ids[0]], tab_order: wrong },
  });
  expect(old.status()).toBe(200);
  await page.goto(`/dashboard/books/${id}`);
  await expect.poll(listed).toEqual(ids);

  await open(1);
  await open(2);
  expect(await listed()).toEqual(ids);

  await page.reload();
  await expect.poll(listed).toEqual(ids);

  // Moved by the writer: kept, though more chapters are opened.
  await rows.first().focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  await page.keyboard.press('Space');
  const own = [ids[1], ids[0], ...ids.slice(2)];
  await expect.poll(listed).toEqual(own);
  await open(5);
  await page.reload();
  await expect.poll(listed).toEqual(own);

  const { toc } = await (await page.request.get(`${API}/books/${id}/toc`)).json();
  expect(toc.chapters.map((c: { id: string }) => c.id), 'the outline is untouched').toEqual(ids);
});

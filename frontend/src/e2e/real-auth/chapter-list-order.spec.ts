import { expect, test } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, TITLES, bookWith, signUpAndVerify } from './helpers';

test('the desktop chapter list follows the outline and cannot be dragged (#1425, #1435)', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpAndVerify(page, `chapter-order-${Date.now()}@example.com`);
  const { id, ids } = await bookWith(page, TITLES);
  const rows = page.locator('[data-testid="chapter-tab"]:not([data-tab])');
  const listed = () => rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-chapter-id')));
  const open = async (index: number) => {
    const saved = page.waitForResponse((r) => r.url().endsWith('/chapters/tab-state') && r.request().method() === 'POST');
    await rows.filter({ hasText: TITLES[index] }).click();
    expect((await saved).status()).toBe(200);
  };

  // A list someone had dragged, on the server only, as from another computer.
  const wrong = [ids[0], ids[3], ids[4], ids[5], ids[1], ids[2]];
  const old = await page.request.post(`${API}/books/${id}/chapters/tab-state`, {
    headers: SAME_ORIGIN,
    data: { active_chapter_id: ids[0], open_tab_ids: [ids[0]], tab_order: wrong, custom_order: true },
  });
  expect(old.status()).toBe(200);
  await page.goto(`/dashboard/books/${id}`);
  await expect.poll(listed).toEqual(ids);

  await open(1);
  await open(2);
  expect(await listed()).toEqual(ids);

  await page.reload();
  await expect.poll(listed).toEqual(ids);

  // Neither a mouse nor the keys that used to move a chapter do so now.
  const from = (await rows.nth(0).boundingBox())!;
  const to = (await rows.nth(3).boundingBox())!;
  await page.mouse.move(from.x + 30, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 30, to.y + to.height - 4, { steps: 15 });
  await page.mouse.up();
  await rows.first().focus();
  for (const key of ['Space', 'ArrowDown', 'Space']) await page.keyboard.press(key);
  await page.waitForTimeout(500);
  expect(await listed()).toEqual(ids);

  // Closed, then reopened: back in its place.
  await rows.nth(1).getByRole('button', { name: 'Close chapter' }).click();
  await expect.poll(listed).toEqual([ids[0], ...ids.slice(2)]);
  await page.getByRole('button', { name: /all chapters/i }).click();
  await page.getByRole('menuitem', { name: TITLES[1] }).click();
  await expect.poll(listed).toEqual(ids);

  // Moved on the outline page: the list follows.
  await page.goto(`/dashboard/books/${id}/edit-toc`);
  await page.getByRole('button', { name: `Move ${TITLES[0]} down`, exact: true }).click();
  await page.getByRole('button', { name: 'Save & Continue' }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/books/${id}$`));
  await expect.poll(listed).toEqual([ids[1], ids[0], ...ids.slice(2)]);
});

import { expect, test } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, signUpAndVerify } from './helpers';

/**
 * A new user can start a book without AI (#1428): from the new book's page to
 * text saved in a chapter they added, on a phone, with no AI request.
 */
test('a new user adds chapters by hand and writes in one, without AI', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signUpAndVerify(page, `by-hand-${Date.now()}@example.com`);
  const created = await page.request.post(`${API}/books/`, { headers: SAME_ORIGIN, data: { title: 'The Decision Brief' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();

  const ai: string[] = [];
  page.on('request', (r) => {
    if (/analyze-summary|generate|toc-readiness|draft|enhance/.test(new URL(r.url()).pathname) && r.url().startsWith(API)) ai.push(r.url());
  });

  await page.goto(`/dashboard/books/${id}`);
  const link = page.getByRole('link', { name: 'Add them yourself' });
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The link is inside its panel, not spilling out of it.
  await expect(link).toBeVisible();
  const panel = (await page.getByTestId('no-chapters').boundingBox())!;
  const box = (await link.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(panel.y + panel.height);

  await link.click();
  await page.getByRole('button', { name: 'Add First Chapter' }).click();
  await page.keyboard.type('One-to-ones');
  await page.getByRole('button', { name: 'Add Chapter', exact: true }).click();
  await page.getByRole('button', { name: 'Save & Continue' }).click();
  const untitled = page.getByRole('textbox', { name: 'Chapter title' }).nth(1);
  await expect(untitled).toBeFocused();
  await expect(page.getByText('This chapter needs a title')).toBeVisible();
  await page.keyboard.type('Delegating');
  await page.getByRole('button', { name: 'Save & Continue' }).click();

  await expect(page).toHaveURL(new RegExp(`/dashboard/books/${id}$`));
  await expect(page.getByRole('combobox')).toContainText('One-to-ones');
  await expect(page.getByRole('link', { name: 'Add them yourself' })).toHaveCount(0);
  await page.locator('.tiptap-editor [contenteditable="true"]').click();
  await page.keyboard.type('Checking every detail.');
  await expect(page.getByTestId('save-status-indicator')).toHaveAttribute('data-save-status', 'saved');

  const { toc } = await (await page.request.get(`${API}/books/${id}/toc`)).json();
  expect(toc.chapters.map((c: { title: string; description: string }) => [c.title, c.description])).toEqual([
    ['One-to-ones', ''],
    ['Delegating', ''],
  ]);
  expect(ai).toEqual([]);
});

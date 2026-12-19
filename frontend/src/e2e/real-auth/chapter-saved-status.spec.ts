import { expect, test } from '@playwright/test';
import { bookWith, signUpAndVerify } from './helpers';

test('a reopened chapter says it is saved, and a changed one that it is not yet (#1427)', async ({ page }) => {
  await signUpAndVerify(page, `saved-status-${Date.now()}@example.com`);
  const { id } = await bookWith(page, ['One-to-ones']);
  await page.goto(`/dashboard/books/${id}`);
  const text = page.locator('.tiptap-editor [contenteditable="true"]');
  const status = page.getByTestId('save-status-indicator');
  await text.click();
  await page.keyboard.type('Checking every detail.');
  await expect(status).toHaveText('Not saved yet');
  await expect(status).toHaveText(/^Saved \d/, { timeout: 15_000 });
  await page.reload();
  await expect(text).toContainText('Checking every detail.');
  await expect(status).toHaveText('Saved');
});

import { expect, test, type Page } from '@playwright/test';
import { LONG_TITLE, TITLES, bookWith, fitsTheScreen, settled, signUpAndVerify } from './helpers';

test.use({ hasTouch: true });

const noSidewaysScroll = async (page: Page, what: string) =>
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what}: sideways scroll`).toBe(0);

test('the chapter picker, outline page and settings tabs fit a 360px phone (#1426)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 740 });
  await signUpAndVerify(page, `phone-layout-${Date.now()}@example.com`);
  const { id } = await bookWith(page, TITLES);

  await page.goto(`/dashboard/books/${id}`);
  await page.getByRole('combobox').tap();
  await settled(page.getByRole('listbox'));
  await fitsTheScreen(page, page.getByRole('listbox'), 'picker');
  for (const title of TITLES) {
    const row = page.getByRole('option', { name: title });
    // Centred: at the list's edge, the arrow that appears on scrolling moves the row out again.
    await row.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    expect.soft((await row.boundingBox())!.height, `${title}: height`).toBeGreaterThanOrEqual(44);
    await fitsTheScreen(page, row.getByText(title, { exact: true }), `${title}: title`);
    await expect.soft(row.getByText('0w', { exact: true }), `${title}: word count`).toBeInViewport({ ratio: 1 });
  }
  await page.getByRole('option', { name: LONG_TITLE }).tap();
  await expect(page.getByRole('combobox')).toContainText(LONG_TITLE);
  await fitsTheScreen(page, page.getByRole('combobox'), 'picker button');
  await noSidewaysScroll(page, 'book page');

  await page.getByRole('button', { name: 'Chapter Options', exact: true }).tap();
  const sheet = page.getByRole('dialog');
  await settled(sheet);
  const last = sheet.getByText(TITLES[5], { exact: true });
  await last.scrollIntoViewIfNeeded();
  await fitsTheScreen(page, last, 'last chapter in the options sheet');
  await page.keyboard.press('Escape');

  await page.goto(`/dashboard/books/${id}/edit-toc`);
  const deletes = page.getByTitle('Delete Chapter');
  await expect(deletes).toHaveCount(TITLES.length);
  await noSidewaysScroll(page, 'outline page');
  const row = (await page.locator('[data-chapter-row]').first().boundingBox())!;
  const farthest = (await deletes.first().boundingBox())!;
  expect.soft(farthest.x + farthest.width, 'the last button is inside its card').toBeLessThanOrEqual(row.x + row.width);

  await page.goto('/dashboard/settings');
  for (const name of ['Writing', 'Export', 'Notifications', 'Billing', 'Security']) {
    await fitsTheScreen(page, page.getByRole('tab', { name }), `${name} tab`);
  }
  await noSidewaysScroll(page, 'settings');
});

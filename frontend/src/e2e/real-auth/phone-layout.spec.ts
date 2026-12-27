import { expect, test, type Page } from '@playwright/test';
import { LONG_TITLE, TITLES, bookWith, fitsTheScreen, settled, signUpAndVerify } from './helpers';

test.use({ hasTouch: true });

const noSidewaysScroll = async (page: Page, what: string) =>
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what}: sideways scroll`).toBe(0);

test('the chapter picker, outline page and settings tabs fit a 360px phone (#1426), and the tabs a 393 and 412px one', async ({ page }) => {
  test.setTimeout(180_000);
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

  // The settings tabs: one row at every phone width, scrolling sideways inside the bar when they don't fit,
  // each tab 44px tall and reached with the arrow keys (the 27 Dec check found Security alone on a second row).
  const names = ['Writing', 'Export', 'Notifications', 'Billing', 'Security'];
  for (const width of [360, 393, 412]) {
    await page.setViewportSize({ width, height: 740 });
    await page.goto('/dashboard/settings');
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(names.length);
    const boxes = await Promise.all(names.map((name) => page.getByRole('tab', { name }).boundingBox()));
    for (const [i, box] of boxes.entries()) {
      expect.soft(box!.y, `${width}px: ${names[i]} on the first tab's row`).toBe(boxes[0]!.y);
      expect.soft(box!.height, `${width}px: ${names[i]} height`).toBeGreaterThanOrEqual(44);
    }
    await noSidewaysScroll(page, `settings at ${width}px`);

    await page.getByRole('tab', { name: 'Writing' }).focus();
    for (const name of names) {
      if (name !== 'Writing') await page.keyboard.press('ArrowRight');
      await expect.soft(page.getByRole('tab', { name }), `${width}px: ${name} chosen with the keyboard`).toHaveAttribute('aria-selected', 'true');
      await fitsTheScreen(page, page.getByRole('tab', { name }), `${width}px: ${name} tab, once chosen`);
    }
  }

  // A link that opens the last tab shows it, not the first ones.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/dashboard/settings?tab=security');
  await expect(page.getByRole('tab', { name: 'Security' })).toHaveAttribute('aria-selected', 'true');
  await fitsTheScreen(page, page.getByRole('tab', { name: 'Security' }), 'Security tab, opened by a link');

  // Chosen while every tab fits (a phone on its side), then the phone is turned upright: it stays in view.
  await page.setViewportSize({ width: 740, height: 360 });
  await page.goto('/dashboard/settings?tab=security');
  await expect(page.getByRole('tab', { name: 'Security' })).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 360, height: 740 });
  await expect.poll(async () => {
    const box = (await page.getByRole('tab', { name: 'Security' }).boundingBox())!;
    return box.x + box.width <= 360 && box.x >= 0;
  }, { message: 'Security tab in view after the phone is turned upright' }).toBe(true);
});

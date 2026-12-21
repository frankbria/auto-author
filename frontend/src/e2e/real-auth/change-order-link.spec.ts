import { expect, test } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { bookWith, signUpAndVerify } from './helpers';

/** The chapter list says where the order is changed, and going there keeps unsaved text (#1440). */
for (const { size, width, height } of [{ size: 'desktop', width: 1440, height: 900 }, { size: 'phone', width: 360, height: 740 }]) {
  test(`Change order keeps text typed a moment before, on a ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signUpAndVerify(page, `change-order-${Date.now()}@example.com`);
    const { id, ids } = await bookWith(page, ['One', 'Two', 'Three']);
    await page.goto(`/dashboard/books/${id}?chapter=${ids[0]}`);
    const text = page.locator('.tiptap-editor [contenteditable="true"]');
    await expect(text).toBeVisible();

    if (size === 'desktop') {
      const rows = page.locator('[data-testid="chapter-tab"]:not([data-tab])');
      const from = (await rows.nth(0).getByText('One').boundingBox())!;
      const to = (await rows.nth(2).getByText('Three').boundingBox())!;
      await page.mouse.move(from.x + 4, from.y + 8);
      await page.mouse.down();
      await page.mouse.move(to.x + 30, to.y + 8, { steps: 15 });
      await page.mouse.up();
      expect(await page.evaluate(() => getSelection()!.toString()), 'dragging over the list selects nothing').toBe('');
      await rows.nth(0).click();
    }

    // The save made on leaving takes a while, as it can on a phone: the outline
    // must not be read before it lands, or saving the order is refused.
    await page.route('**/content', async (route) => {
      if (route.request().method() === 'PATCH') await new Promise((resolve) => setTimeout(resolve, 2000));
      await route.continue();
    });
    await text.click();
    await page.keyboard.type('Typed just before leaving.');
    if (size === 'phone') await page.getByRole('button', { name: 'Chapter Options', exact: true }).click();
    const link = page.getByRole('link', { name: 'Change order' });
    if (size === 'phone') expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/books/${id}/edit-toc$`));

    await page.getByRole('button', { name: 'Move One down', exact: true }).click();
    await page.getByRole('button', { name: 'Save & Continue' }).click();
    await expect(page).toHaveURL(new RegExp(`/books/${id}$`));
    const stored = await (await page.request.get(`${API}/books/${id}/chapters/${ids[0]}/content`)).json();
    expect(stored.content).toContain('Typed just before leaving.');
    const { toc } = await (await page.request.get(`${API}/books/${id}/toc`)).json();
    expect(toc.chapters.map((c: { id: string }) => c.id)).toEqual([ids[1], ids[0], ids[2]]);
  });
}

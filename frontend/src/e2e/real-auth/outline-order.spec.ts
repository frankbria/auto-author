import { expect, test, type Page } from '@playwright/test';
import { API } from '../../../playwright.real-auth.config';
import { TITLES, bookWith, fitsTheScreen, signUpAndVerify } from './helpers';

/**
 * A writer can put chapters in any order on the outline page (#1434). Dragging
 * down one place did nothing and nothing could be dragged to the end. jsdom has
 * no layout and no mouse, so only this shows that a real drag works.
 */
const titles = (page: Page) => page.getByRole('textbox', { name: /title$/ }).evaluateAll((all) => all.map((t) => (t as HTMLInputElement).value));
const row = (page: Page, index: number) => page.locator('[data-chapter-row]').nth(index);

/** Drags one row onto a part of another (0 is its top edge, 1 its bottom), checking the line all the way. */
async function drag(page: Page, from: number, to: number, part: number) {
  await row(page, from).scrollIntoViewIfNeeded();
  const handle = (await row(page, from).getByTitle('Drag to reorder').boundingBox())!;
  const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  const box = (await row(page, to).boundingBox())!;
  const end = { x: box.x + box.width / 3, y: box.y + box.height * part };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // The last steps cross the title and description, where the highlight used to go out.
  for (let step = 1; step <= 20; step++) {
    const at = { x: start.x + ((end.x - start.x) * step) / 20, y: start.y + ((end.y - start.y) * step) / 20 };
    await page.mouse.move(at.x, at.y);
    const own = (await row(page, from).boundingBox())!;
    if (at.y < own.y - 12 || at.y > own.y + own.height + 12) {
      await expect(page.getByTestId('drop-line'), `the line shows at step ${step}`).toHaveCount(1);
    }
  }
  const line = (await page.getByTestId('drop-line').boundingBox())!;
  await page.mouse.up();
  await expect(page.getByTestId('drop-line')).toHaveCount(0);
  return { line, target: box };
}

test('a writer drags chapters one place down, to the end and back with a mouse', async ({ page }) => {
  test.setTimeout(180_000);
  // Tall enough for every row, so no drag depends on scrolling.
  await page.setViewportSize({ width: 1440, height: 1500 });
  await signUpAndVerify(page, `outline-order-${Date.now()}@example.com`);
  const [a, b, c, d] = ['Alpha', 'Beta', 'Gamma', 'Delta'];
  const { id, ids } = await bookWith(page, [a, b, c, d]);
  await page.goto(`/dashboard/books/${id}/edit-toc`);
  await expect.poll(() => titles(page)).toEqual([a, b, c, d]);

  const down = await drag(page, 0, 1, 0.8);
  expect(down.line.y, 'the line is below the row').toBeGreaterThan(down.target.y + down.target.height - 2);
  await expect.poll(() => titles(page)).toEqual([b, a, c, d]);

  await drag(page, 0, 3, 0.9);
  await expect.poll(() => titles(page)).toEqual([a, c, d, b]);

  const up = await drag(page, 3, 0, 0.2);
  expect(up.line.y, 'the line is above the row').toBeLessThan(up.target.y);
  await expect.poll(() => titles(page)).toEqual([b, a, c, d]);

  await page.getByRole('button', { name: 'Save & Continue' }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/books/${id}$`));
  const { toc } = await (await page.request.get(`${API}/books/${id}/toc`)).json();
  expect(toc.chapters.map((ch: { id: string }) => ch.id)).toEqual([ids[1], ids[0], ids[2], ids[3]]);
});

test('the buttons move a chapter from the keyboard, and on a 360px phone', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 740 });
  await signUpAndVerify(page, `outline-buttons-${Date.now()}@example.com`);
  const { id } = await bookWith(page, TITLES);
  await page.goto(`/dashboard/books/${id}/edit-toc`);
  await expect.poll(() => titles(page)).toEqual(TITLES);

  const down = page.getByRole('button', { name: `Move ${TITLES[0]} down`, exact: true });
  await down.focus();
  for (let place = 2; place <= TITLES.length; place++) {
    await page.keyboard.press('Enter');
    await expect(page.getByText(`${TITLES[0]}, chapter ${place} of ${TITLES.length}`)).toHaveRole('status');
    await expect(down).toBeFocused();
    await fitsTheScreen(page, down, `the button at place ${place}`);
  }
  await expect(down).toHaveAttribute('aria-disabled', 'true');
  expect(await titles(page)).toEqual([...TITLES.slice(1), TITLES[0]]);

  const first = row(page, 0);
  await first.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const title = (await first.getByRole('textbox', { name: 'Chapter title' }).boundingBox())!;
  expect.soft(title.width, 'the title has the line to itself').toBeGreaterThan(250);
  for (const name of [/^Move .* up$/, /^Move .* down$/, 'Add Subchapter', 'Delete Chapter']) {
    const button = first.getByRole('button', { name });
    const box = (await button.boundingBox())!;
    expect.soft(Math.min(box.width, box.height), `${name}: size`).toBeGreaterThanOrEqual(44);
    expect.soft(box.y, `${name}: under the title`).toBeGreaterThanOrEqual(title.y + title.height);
  }
});

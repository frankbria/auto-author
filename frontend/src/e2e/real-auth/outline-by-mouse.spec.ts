import { expect, test, type Locator, type Page } from '@playwright/test';
import { bookWith, signUpAndVerify } from './helpers';

/**
 * Moving chapters with a finger or a mouse, and editing their text (#1439).
 * Only a real browser has a screen to press the same spot of, and Firefox and
 * Chromium differ in what a draggable row does to the text in it.
 */
const titles = (page: Page) => page.getByRole('textbox', { name: /title$/ }).evaluateAll((all) => all.map((t) => (t as HTMLInputElement).value));
const move = (page: Page, title: string, way: 'up' | 'down') => page.getByRole('button', { name: `Move ${title} ${way}`, exact: true });
const top = async (at: Locator) => (await at.boundingBox())!.y;

async function openOutline(page: Page, book: string, first: string) {
  await page.goto(`/dashboard/books/${book}/edit-toc`);
  await expect(page.getByRole('textbox', { name: 'Chapter title' }).first()).toHaveValue(first);
}

/** Presses one point on the screen `times` times, expecting `title` to go one place further each time, up to the end. */
async function pressInPlace(page: Page, title: string, way: 'up' | 'down', times: number, press: (x: number, y: number) => Promise<void>) {
  const button = move(page, title, way);
  await button.evaluate((e) => e.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
  const { x, y, width, height } = (await button.boundingBox())!;
  const spot = [x + width / 2, y + height / 2] as const;
  const status = page.getByText(new RegExp(`^${title}, (sub)?chapter \\d+ of \\d+$`));
  for (let n = 1; n <= times; n++) {
    const ended = (await button.getAttribute('aria-disabled')) === 'true';
    const before = await titles(page);
    await press(...spot);
    if (ended) expect(await titles(page), 'nothing moves past the end').toEqual(before);
    else await expect.poll(() => titles(page), `press ${n} moves it`).not.toEqual(before);
    await expect(status).toHaveCount(1);
    expect(Math.abs((await top(button)) - y), `the button stays put after press ${n}`).toBeLessThan(1.5);
    const under = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.getAttribute('aria-label'), spot);
    expect(under, `what is under the finger after press ${n}`).toBe(`Move ${title} ${way}`);
  }
}

const LONG = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

for (const { how, width, height } of [
  { how: 'a finger at 360px', width: 360, height: 740 },
  { how: 'a mouse', width: 1440, height: 900 },
  { how: 'a mouse on a page too short to scroll', width: 1440, height: 1500 },
]) {
  test.describe(how, () => {
    test.use({ viewport: { width, height }, hasTouch: width === 360 });

    test('pressing one spot keeps moving the same chapter', async ({ page }) => {
      test.setTimeout(300_000);
      await signUpAndVerify(page, `press-${Date.now()}@example.com`);
      const press = (x: number, y: number) => (width === 360 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));

      const short = await bookWith(page, ['A', 'B', 'C']);
      await openOutline(page, short.id, 'A');
      await pressInPlace(page, 'A', 'down', 3, press);
      expect(await titles(page)).toEqual(['B', 'C', 'A']);
      await pressInPlace(page, 'A', 'up', 3, press);
      expect(await titles(page)).toEqual(['A', 'B', 'C']);
      await openOutline(page, short.id, 'A');
      await pressInPlace(page, 'C', 'up', 3, press);
      expect(await titles(page)).toEqual(['C', 'A', 'B']);

      // With space open above the page, using something else moves nothing.
      const field = page.getByRole('textbox', { name: 'Chapter title' }).nth(0);
      const was = await top(field);
      const box = (await field.boundingBox())!;
      await press(box.x + 20, box.y + box.height / 2);
      await expect(field).toBeFocused();
      await page.waitForTimeout(500);
      expect(Math.abs((await top(field)) - was)).toBeLessThan(1.5);

      const long = await bookWith(page, LONG);
      await openOutline(page, long.id, 'One');
      await pressInPlace(page, 'One', 'down', 10, press);
      expect(await titles(page)).toEqual([...LONG.slice(1), 'One']);
      await pressInPlace(page, 'One', 'up', 10, press);
      expect(await titles(page)).toEqual(LONG);

      const nested = await bookWith(page, ['P', 'Q', 'R', 'S'], { 0: ['p1'], 1: ['q1', 'q2', 'q3'] });
      await openOutline(page, nested.id, 'P');
      await pressInPlace(page, 'P', 'down', 4, press);
      expect(await titles(page)).toEqual(['Q', 'q1', 'q2', 'q3', 'R', 'S', 'P', 'p1']);
      await pressInPlace(page, 'P', 'up', 4, press);
      expect(await titles(page)).toEqual(['P', 'p1', 'Q', 'q1', 'q2', 'q3', 'R', 'S']);
      await pressInPlace(page, 'q1', 'down', 3, press);
      expect(await titles(page)).toEqual(['P', 'p1', 'Q', 'q2', 'q3', 'q1', 'R', 'S']);

      await page.getByRole('button', { name: 'Save & Continue' }).click();
      await expect(page).toHaveURL(new RegExp(`/dashboard/books/${nested.id}$`));
    });
  });
}

/** The height of the blank space above the page. */
const spaceAbove = (page: Page) => page.evaluate(() => {
  const space = document.querySelector<HTMLElement>('main [aria-hidden="true"]:has(+ .container)');
  if (!space) throw new Error('no space above the page');
  return space.offsetHeight;
});

for (const { how, width, height } of [{ how: 'on a desktop', width: 1440, height: 900 }, { how: 'on a 360px phone', width: 360, height: 740 }]) {
  test(`the page never bounces back when the blank space closes at the bottom, ${how} (#1445)`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await signUpAndVerify(page, `bounce-${Date.now()}@example.com`);
    const { id } = await bookWith(page, ['A', 'B', 'C']);
    for (const [way, go] of [
      ['End', () => page.keyboard.press('End')],
      ['a jump to the bottom', () => page.evaluate(() => window.scrollTo({ top: 1e6, behavior: 'instant' }))],
      ['Add Chapter', () => page.getByRole('button', { name: 'Add Chapter' }).click()],
    ] as const) {
      await openOutline(page, id, 'A');
      await pressInPlace(page, 'C', 'up', 2, (x, y) => page.mouse.click(x, y));
      expect(await spaceAbove(page), `${way}: there is space to close`).toBeGreaterThan(50);

      // Going down the page, what is on it only ever moves up the screen.
      await page.evaluate(() => {
        const title = document.querySelector('input[aria-label="Chapter title"]')!;
        const seen: number[] = [];
        Object.assign(window, { seen });
        const look = () => { seen.push(title.getBoundingClientRect().top); requestAnimationFrame(look); };
        look();
      });
      await go();
      await expect.poll(() => spaceAbove(page), `${way}: the space closes`).toBe(0);
      await page.waitForTimeout(500);
      const back = await page.evaluate(() => {
        const { seen } = window as unknown as { seen: number[] };
        return Math.max(...seen.map((at, i) => at - seen[Math.max(0, i - 1)]));
      });
      expect(back, `${way}: how far the page came back`).toBeLessThan(1.5);
    }
  });
}

test('a title and a description behave like any text box, and the handle still drags', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1200 });
  await signUpAndVerify(page, `titles-${Date.now()}@example.com`);
  const text = 'Alpha Bravo Charlie Delta';
  const { id } = await bookWith(page, [text, 'Second']);
  await openOutline(page, id, text);
  const title = page.getByRole('textbox', { name: 'Chapter title' }).first();
  const description = page.getByPlaceholder('Chapter description (optional)').first();
  await description.fill(text);

  for (const [name, field] of [['title', title], ['description', description]] as const) {
    const box = (await field.boundingBox())!;
    /** The middle of a character, measured in the field's own font. */
    const at = async (index: number) => {
      const [x, y] = await field.evaluate((e, i) => {
        const style = getComputedStyle(e);
        const pen = document.createElement('canvas').getContext('2d')!;
        pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const value = (e as HTMLInputElement).value;
        const left = parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
        const line = e.tagName === 'TEXTAREA' ? parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2 : (e as HTMLElement).offsetHeight / 2;
        return [left + pen.measureText(value.slice(0, i)).width + pen.measureText(value[i]).width / 2, line];
      }, index);
      return [box.x + x, box.y + y] as const;
    };
    const selected = () => field.evaluate((e) => {
      const { selectionStart, selectionEnd, value } = e as HTMLInputElement;
      return { start: selectionStart!, text: value.slice(selectionStart!, selectionEnd!) };
    });

    await page.mouse.click(...(await at(8)));
    const caret = await selected();
    expect(caret.text, `${name}: a click selects nothing`).toBe('');
    expect(Math.abs(caret.start - 8), `${name}: a click puts the cursor there`).toBeLessThanOrEqual(1);

    await page.waitForTimeout(600); // or the next press counts as a third click
    await page.mouse.dblclick(...(await at(8)));
    expect((await selected()).text.trim(), `${name}: a double-click selects the word`).toBe('Bravo');

    await page.waitForTimeout(600);
    await page.mouse.click(...(await at(22)));
    await page.waitForTimeout(600);
    await page.mouse.move(...(await at(6)));
    await page.mouse.down();
    await page.mouse.move(...(await at(19)), { steps: 12 });
    await expect(page.getByTestId('drop-line')).toHaveCount(0);
    await page.mouse.up();
    expect((await selected()).text, `${name}: dragging selects`).toMatch(/ravo Charli/);
  }
  expect(await titles(page)).toEqual([text, 'Second']);

  const handle = (await page.getByTitle('Drag to reorder').first().boundingBox())!;
  const below = (await page.locator('[data-chapter-row]').nth(1).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(below.x + 200, below.y + below.height - 10, { steps: 15 });
  await expect(page.getByTestId('drop-line')).toHaveCount(1);
  await page.mouse.up();
  await expect.poll(() => titles(page)).toEqual(['Second', text]);
});

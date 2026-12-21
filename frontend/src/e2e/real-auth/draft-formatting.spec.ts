import { execFileSync } from 'child_process';
import * as path from 'path';
import { expect, test, type Locator } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { API, DATABASE, MONGO, WEB } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, bookWith, fitsTheScreen, signUpAndVerify } from './helpers';

/**
 * An AI draft keeps its paragraphs, subheadings, emphasis and lists from the
 * preview to the exported file (#1452). The Markdown stands in for the model,
 * which these tests never call; the server's own code turns it into HTML here.
 */
const TITLE = 'Naming the Decision';
const MARKDOWN = `**Chapter 3: ${TITLE}**

Ray put the **62-page** report on a *shelf*.

It stayed there.

## Three parts

- a verb
- an owner

1. Write it down.
2. Read it out.

[Add: what Ray said next]`;

const draft = () =>
  execFileSync(
    'uv',
    ['run', 'python', '-c', 'import sys; from app.services.ai.editor_html import draft_to_html; print(draft_to_html(sys.argv[1], sys.argv[2]), end="")', MARKDOWN, TITLE],
    { cwd: path.resolve(__dirname, '../../../../backend'), encoding: 'utf8' },
  );

async function looksRight(text: Locator) {
  await expect(text.locator('h2')).toHaveText('Three parts');
  await expect(text.locator('strong')).toHaveText('62-page');
  await expect(text.locator('em')).toHaveText('shelf');
  await expect(text.locator('ul li')).toHaveText(['a verb', 'an owner']);
  await expect(text.locator('ol li')).toHaveText(['Write it down.', 'Read it out.']);
  await expect(text).toContainText('[Add: what Ray said next]');
  await expect(text).not.toContainText(/\*\*|##|Chapter 3/);
  // Seen, not only marked up: apart, larger, and with a bullet.
  const first = text.getByText('Ray put the');
  // Measured together, because the page may still be scrolling.
  const gap = await first.evaluate((p) => p.nextElementSibling!.getBoundingClientRect().top - p.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThan(4);
  const size = (l: Locator) => l.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(await size(text.locator('h2'))).toBeGreaterThan(await size(first));
  expect(await text.locator('ul').evaluate((e) => getComputedStyle(e).listStyleType)).toBe('disc');
}

test('a draft looks right in the preview, in the editor after a reload, and in an export', async ({ page }) => {
  const email = `formatting-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);
  const { id: book, ids } = await bookWith(page, [TITLE]);
  const mongo = await new MongoClient(MONGO).connect();
  await mongo.db(DATABASE).collection('users').updateOne({ email }, { $set: { plan: 'pro' } });
  await mongo.close();

  const html = draft();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route(`${API}/books/*/chapters/*/generate-draft`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({
      headers: { 'Access-Control-Allow-Origin': WEB, 'Access-Control-Allow-Credentials': 'true' },
      json: {
        success: true, draft: html, suggestions: [],
        metadata: { word_count: 32, estimated_reading_time: 1, writing_style: 'conversational' },
      },
    });
  });

  await page.goto(`/dashboard/books/${book}?chapter=${ids[0]}`);
  await page.getByRole('button', { name: 'Generate AI Draft' }).click();
  await page.getByLabel('Answer to question 1').fill('An answer.');
  await page.getByRole('button', { name: 'Generate Draft', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Read this before you use it/)).toBeVisible();
  await looksRight(dialog.locator('.prose'));

  // The pop-up covers the buttons, and stays while the mouse rests on it.
  await page.mouse.move(5, 5);
  await expect(page.getByText('Draft Generated!')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Use This Draft' }).scrollIntoViewIfNeeded();
  for (const name of ['Generate New Draft', 'Use This Draft']) {
    await fitsTheScreen(page, dialog.getByRole('button', { name }), name);
  }
  await page.getByRole('button', { name: 'Use This Draft' }).click();
  const editor = page.locator('.ProseMirror');
  await looksRight(editor);
  const stored = async () =>
    (await (await page.request.get(`${API}/books/${book}/chapters/${ids[0]}/content`)).json()).content;
  await expect.poll(stored, { timeout: 20_000 }).toContain('Three parts');
  await page.reload();
  await looksRight(editor);

  const exported = await page.request.get(`${API}/books/${book}/export/markdown`, { headers: SAME_ORIGIN });
  expect(exported.status()).toBe(200);
  const file = await exported.text();
  expect(file).toContain(`## Chapter 1: ${TITLE}`);
  expect(file).toContain('Ray put the **62-page** report on a _shelf_.\n\nIt stayed there.');
  expect(file).toContain('* a verb\n* an owner');
  expect(file).not.toContain('Chapter 3');
});

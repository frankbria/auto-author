import { expect, test, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { API, DATABASE, MONGO, WEB } from '../../../playwright.real-auth.config';
import { bookWith, signUpAndVerify } from './helpers';

/**
 * Progress milestones (#1385) for a real account, in a real browser: only it
 * can say whether a draft or a notice was on the screen.
 *
 * The draft is a stand-in, answered here in place of the AI provider, which
 * these tests never call. Everything after it is real: the preview, the save,
 * the request that reports it and the account's record.
 */

const DRAFT = 'A stand-in paragraph nobody should find in the milestones.';

let mongo: MongoClient;
test.beforeAll(async () => {
  mongo = await new MongoClient(MONGO).connect();
});
test.afterAll(async () => {
  await mongo.close();
});
const users = () => mongo.db(DATABASE).collection('users');
const milestones = async (email: string) => (await users().findOne({ email }))?.milestones ?? {};
const steps = async (email: string) => Object.keys(await milestones(email)).sort();

/** Answers the next draft requests with DRAFT, once `ready` resolves. */
async function standInDraft(page: Page, ready: Promise<void> = Promise.resolve()) {
  await page.route(`${API}/books/*/chapters/*/generate-draft`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await ready;
    await route.fulfill({
      status: 200,
      headers: { 'Access-Control-Allow-Origin': WEB, 'Access-Control-Allow-Credentials': 'true' },
      json: {
        success: true,
        draft: `<p>${DRAFT}</p>`,
        metadata: { word_count: 9, estimated_reading_time: 1, writing_style: 'conversational' },
        suggestions: [],
      },
    });
  });
}

async function askForDraft(page: Page) {
  await page.getByRole('button', { name: 'Generate AI Draft' }).click();
  await page.getByLabel('Answer to question 1').fill('An answer.');
  await page.getByRole('button', { name: 'Generate Draft', exact: true }).click();
}

test('each step is dated once, with nothing else kept, set or sent elsewhere', async ({ page, context }) => {
  const email = `milestones-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);
  const { id: book, ids } = await bookWith(page, ['One', 'Two']);
  await expect.poll(() => steps(email)).toEqual(['book']);
  const cookies = (await context.cookies()).map((c) => c.name).sort();

  const hosts = new Set<string>();
  const reports: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http')) hosts.add(url.hostname);
    if (/\/(milestones|seen)$/.test(url.pathname) && request.method() === 'POST') {
      reports.push(`${url.pathname} ${request.postData() ?? ''}`);
    }
  });

  await standInDraft(page);
  await page.goto(`/dashboard/books/${book}?chapter=${ids[0]}`);
  await askForDraft(page);
  await expect(page.getByRole('dialog').getByText(DRAFT)).toBeVisible();
  await expect.poll(() => steps(email)).toEqual(['book', 'preview']);

  await page.getByRole('button', { name: 'Use This Draft' }).click();
  await expect(page.locator('.ProseMirror')).toContainText(DRAFT);
  await expect.poll(() => steps(email), { timeout: 15_000 }).toEqual(['book', 'preview', 'used']);

  // What the server records when it drafts a chapter; the stand-in skipped it.
  await users().updateOne({ email }, { $set: { trial_draft_chapters: [`${book}:${ids[0]}`] } });
  await page.goto(`/dashboard/books/${book}?chapter=${ids[1]}`);
  // Opening the chapter isn't meeting the limit.
  await expect(page.getByRole('tab', { name: 'Interview Questions' })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await steps(email)).toEqual(['book', 'preview', 'used']);
  await page.getByRole('tab', { name: 'Interview Questions' }).click();
  await expect(page.getByRole('heading', { name: "You've used your trial chapter" })).toBeVisible();
  await expect.poll(() => steps(email)).toEqual(['book', 'limit', 'limit_reason', 'preview', 'used']);

  const kept = await milestones(email);
  expect(kept.limit_reason).toBe('second_chapter');
  for (const step of ['book', 'preview', 'used', 'limit']) {
    expect((kept[step] as Date).toISOString()).toMatch(/^\d{4}-\d\d-\d\dT00:00:00\.000Z$/);
  }
  expect(reports).toEqual([
    '/api/v1/users/me/milestones {"step":"preview"}',
    `/api/v1/books/${book}/chapters/${ids[1]}/trial/seen `,
  ]);
  expect((await context.cookies()).map((c) => c.name).sort()).toEqual(cookies);
  expect([...hosts]).toEqual([new URL(WEB).hostname]);
});

test('a draft that arrives after its dialog was closed counts only once it is opened', async ({ page }) => {
  const email = `milestones-closed-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);
  const { id: book, ids } = await bookWith(page, ['One']);
  let arrive!: () => void;
  await standInDraft(page, new Promise((resolve) => { arrive = resolve; }));

  await page.goto(`/dashboard/books/${book}?chapter=${ids[0]}`);
  await askForDraft(page);
  await expect(page.getByText('Generating Chapter Draft')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  arrive();
  await expect(page.getByText('Draft Generated!')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await steps(email)).toEqual(['book']);

  await page.getByRole('button', { name: 'Generate AI Draft' }).click();
  await expect(page.getByRole('dialog').getByText(DRAFT)).toBeVisible();
  await expect.poll(() => steps(email)).toEqual(['book', 'preview']);
});

import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { MongoClient, type Document } from 'mongodb';
import { API, DATABASE, MONGO } from '../../../playwright.real-auth.config';
import { SAME_ORIGIN, bookWith, fitsTheScreen, signUpAndVerify } from './helpers';

/**
 * The chapter interview (#1453): new questions, and a chapter saved before it
 * with fiction types, the model's own hints, and more questions than the API
 * returns by default. The questions are put in the database because these tests
 * never call the model; answers go through the API.
 */
const HINT = "A few sentences is enough. Names, numbers and what people actually said help most. If a question doesn't fit, skip it.";
const NEW = [
  "Think of a time when naming the decision transformed a client's project. What was the first sign it was working?",
  "When you're naming a decision, what are the first words you write on the page?",
  "Tell me about a situation where the decision wasn't named clearly. What was the first thing that went wrong?",
  'What do most independent consultants misunderstand about defining a decision?',
  'Describe a moment when you realized a decision needed to be named differently for a family business.',
  'How did you first test the method of naming decisions with clients, and what was the outcome?',
];
const OLD = Array.from({ length: 12 }, (_, i) => `How would you structure part ${i + 1} of this chapter to meet its goals?`);

const stored = (texts: string[], old: boolean, ids: { book_id: string; chapter_id: string; user_id: string }): Document[] =>
  texts.map((question_text, i) => ({
    ...ids, question_text, question_type: 'plot', difficulty: old ? 'hard' : 'medium', category: 'plot', order: i + 1,
    metadata: old
      ? { suggested_response_length: '200-300 words', help_text: 'Think about your plot.', examples: ['An old example'] }
      : { suggested_response_length: '' },
    generated_at: new Date(), created_at: new Date(), updated_at: new Date(), regeneration_count: 0,
  }));

async function openInterview(page: Page, book: string, chapter: string) {
  await page.goto(`/dashboard/books/${book}?chapter=${chapter}`);
  await page.getByRole('tab', { name: 'Interview Questions' }).click();
}

async function picture(page: Page, info: TestInfo, name: string) {
  await page.getByRole('heading', { name: /^Question \d+ of \d+$/ }).evaluate((h) => window.scrollTo({ top: h.getBoundingClientRect().top + window.scrollY - 120, behavior: 'instant' }));
  await info.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

for (const width of [360, 1440]) {
  test(`new and old questions can be read, skipped and answered at ${width}px`, async ({ page }, info) => {
    test.setTimeout(180_000);
    const email = `interview-${width}-${Date.now()}@example.com`;
    await signUpAndVerify(page, email);
    const { id: book, ids: [fresh, old] } = await bookWith(page, ['Naming the Decision', 'Making It Stick']);
    const mongo = await new MongoClient(MONGO).connect();
    const db = mongo.db(DATABASE);
    const { owner_id: user_id } = (await db.collection('books').findOne({ title: 'The Decision Brief' }, { sort: { _id: -1 } }))!;
    await db.collection('questions').insertMany(stored(NEW, false, { book_id: book, chapter_id: fresh, user_id }));
    const { insertedIds } = await db.collection('questions').insertMany(stored(OLD, true, { book_id: book, chapter_id: old, user_id }));
    await mongo.close();
    for (const i of [0, 1, 2]) {
      const saved = await page.request.put(`${API}/books/${book}/chapters/${old}/questions/${insertedIds[i]}/response`, {
        headers: SAME_ORIGIN, data: { response_text: `Saved answer number ${i + 1}, from before.`, status: 'completed' },
      });
      expect(saved.ok(), await saved.text()).toBe(true);
    }
    await page.setViewportSize({ width, height: width < 768 ? 740 : 900 });

    await openInterview(page, book, fresh);
    await expect(page.getByRole('heading', { name: 'Question 1 of 6' })).toBeVisible();
    const answer = page.getByRole('textbox', { name: /response|content text input/i });
    await expect(answer).toHaveAccessibleDescription(HINT);
    await page.getByText(HINT).scrollIntoViewIfNeeded();
    await fitsTheScreen(page, page.getByText(HINT), 'the hint');
    await picture(page, info, `new-question-${width}`);
    // Clipped by the card, a button can be on the screen and still out of sight.
    const card = (await page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: 'Question 1 of 6' }) }).last().boundingBox())!;
    for (const name of ['Save Draft', 'Complete Response', 'Rate question as poor', 'Rate question as good', 'Generate a new question', 'Previous', 'Next']) {
      const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect.soft(box.x + box.width, `${name} is inside the card`).toBeLessThanOrEqual(card.x + card.width);
    }
    const skip = page.getByRole('button', { name: 'Skip this question' });
    await skip.scrollIntoViewIfNeeded();
    await info.attach(`buttons-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('button', { name: 'Rate question as good' }).click({ trial: true });
    await page.getByRole('button', { name: 'Generate a new question' }).click({ trial: true });
    await skip.click();
    await expect(page.getByRole('heading', { name: 'Question 2 of 6' })).toBeVisible();
    await expect(page.getByText(NEW[1]).first()).toBeVisible();
    await page.getByRole('textbox', { name: /content text input/i }).fill('We wrote it on one page.');
    await page.getByRole('button', { name: 'Complete Response' }).click();
    await expect(page.getByRole('button', { name: 'Edit Response' })).toBeVisible();

    // The first three are answered and nine are not: that is enough for a draft.
    await openInterview(page, book, old);
    await expect(page.getByRole('heading', { name: /^Question \d+ of 12$/ })).toBeVisible();
    await expect(page.getByText(HINT)).toBeVisible();
    await expect(page.getByText(/Think about your plot|An old example|Suggested length|plot question/i)).toHaveCount(0);
    await expect(page.getByText('3 of 12 questions completed')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate Draft from Answers' })).toBeEnabled();
    await expect(page.getByText('You can create a draft now. Each extra answer gives it more to work with.')).toBeVisible();
    await expect(page.getByText('Saved answer number 1, from before.')).toBeVisible();
    await picture(page, info, `old-question-${width}`);
  });
}

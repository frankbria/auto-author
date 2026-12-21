import { createHmac } from 'crypto';
import { expect, test, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import {
  API,
  DATABASE,
  MONGO,
  STRIPE_TEST_PRICE_ID,
  STRIPE_TEST_WEBHOOK_SECRET,
} from '../../../playwright.real-auth.config';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../../lib/constants/contact';
import { SAME_ORIGIN, signUpAndVerify } from './helpers';

/**
 * The two places a trial user becomes a Pro user, against the real backend and
 * database: the notice when the trial runs out, and the return from checkout.
 *
 * Stripe is never called. The subscription event is built here and signed with
 * the test server's own webhook secret, so the backend verifies and applies it
 * as it would Stripe's; the hosted checkout page itself is not covered.
 */

let mongo: MongoClient;
test.beforeAll(async () => {
  mongo = await new MongoClient(MONGO).connect();
});
test.afterAll(async () => {
  await mongo.close();
});
const db = () => mongo.db(DATABASE);
const userId = async (email: string) => String((await db().collection('users').findOne({ email }))?._id);

let deliveries = 0;
async function deliverSubscription(
  page: Page,
  authId: string,
  { type = 'updated', cancelAt = null, plan = 'pro' }: { type?: string; cancelAt?: number | null; plan?: string } = {}
) {
  const now = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    id: `evt_${authId}_${++deliveries}`,
    object: 'event',
    type: `customer.subscription.${type}`,
    created: now,
    data: {
      object: {
        id: `sub_${authId}`,
        object: 'subscription',
        customer: `cus_${authId}`,
        status: type === 'deleted' ? 'canceled' : 'active',
        // What the portal sends in flexible billing mode, the default for new subscriptions.
        cancel_at: cancelAt,
        cancel_at_period_end: false,
        metadata: { auth_id: authId },
        items: { data: [{ price: { id: STRIPE_TEST_PRICE_ID } }] },
      },
    },
  });
  const signature = createHmac('sha256', STRIPE_TEST_WEBHOOK_SECRET).update(`${now}.${payload}`).digest('hex');
  const response = await page.request.post(`${API}/webhooks/stripe`, {
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${now},v1=${signature}` },
    data: payload,
  });
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'processed', plan });
}
const deliverActiveSubscription = (page: Page, authId: string) =>
  deliverSubscription(page, authId, { type: 'created' });

test('the page back from checkout becomes Pro by itself when the webhook arrives', async ({ page }) => {
  const email = `checkout-return-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);

  await page.goto('/dashboard/settings?checkout=success');
  await expect(page.getByRole('status').filter({ hasText: 'Confirming your subscription' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upgrade to Pro' })).toHaveCount(0);
  // The redirect alone changed nothing.
  expect((await db().collection('users').findOne({ email }))?.plan ?? 'free').toBe('free');

  await deliverActiveSubscription(page, await userId(email));

  await expect(page.getByText("You're on the Pro plan")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Manage billing' })).toBeVisible();
});

test('billing says when a cancelled plan ends, until it is reactivated or over', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const email = `cancelled-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);
  const id = await userId(email);
  const ends = new Date();
  ends.setDate(ends.getDate() + 30);
  const cancelAt = Math.floor(ends.getTime() / 1000);
  const moment = await page.evaluate(
    (seconds) =>
      new Date(seconds * 1000).toLocaleString('en-US', {
        year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }),
    cancelAt
  );
  const billing = () => page.goto('/dashboard/settings?tab=billing');
  const cancelled = page.getByText('Your Pro plan is cancelled');

  await deliverActiveSubscription(page, id);
  await deliverSubscription(page, id, { cancelAt });
  await billing();
  await expect(cancelled).toBeVisible();
  await expect(page.getByText(`You can use Pro until ${moment}, and you won't be charged again.`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Manage billing' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await deliverSubscription(page, id);
  await billing();
  await expect(page.getByText("You're on the Pro plan")).toBeVisible();
  await expect(cancelled).toHaveCount(0);

  await deliverSubscription(page, id, { cancelAt });
  await deliverSubscription(page, id, { type: 'deleted', cancelAt, plan: 'free' });
  await billing();
  await expect(page.getByText('Free trial', { exact: true })).toBeVisible();
  await expect(cancelled).toHaveCount(0);
});

test('a payment that never confirms leaves a way to reach support, on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signUpAndVerify(page, `never-confirmed-${Date.now()}@example.com`);

  await page.clock.install();
  await page.goto('/dashboard/settings?checkout=success');
  const support = page.getByRole('link', { name: SUPPORT_EMAIL });
  await expect(page.getByRole('status').filter({ hasText: 'Confirming your subscription' })).toBeVisible();
  await expect(support).toHaveCount(0);

  await page.clock.fastForward(61_000);
  const status = page.getByRole('status').filter({ hasText: "We haven't received confirmation yet" });
  await expect(status).toContainText(SUPPORT_EMAIL);
  await expect(support).toHaveAttribute('href', SUPPORT_MAILTO);
  await support.scrollIntoViewIfNeeded();
  const box = await support.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  // By keyboard: one Tab on from the link is "Check again".
  await page.getByRole('button', { name: 'Check again' }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(support).toBeFocused();
});

test('running out of the trial in a chapter offers the way to billing', async ({ page }) => {
  const email = `trial-used-up-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);

  const created = await page.request.post(`${API}/books/`, {
    headers: SAME_ORIGIN,
    data: { title: 'Trial used up' },
  });
  expect(created.status()).toBe(201);
  const { id: book } = await created.json();
  const saved = await page.request.put(`${API}/books/${book}/toc`, {
    headers: SAME_ORIGIN,
    data: {
      toc: {
        chapters: [{ id: 'ch-1', title: 'One', description: '', level: 1, order: 1, subchapters: [] }],
      },
    },
  });
  expect(saved.status()).toBe(200);
  const chapter = (await saved.json()).toc.chapters[0].id;

  // All 30 spent, so the next request is refused before any model is called.
  const id = await userId(email);
  await db()
    .collection<{ _id: string; user_id: string; count: number }>('usage_counters')
    .insertOne({ _id: `${id}:trial:total`, user_id: id, count: 30 });

  await page.goto(`/dashboard/books/${book}?chapter=${chapter}`);
  await page.getByRole('tab', { name: /Interview Questions/i }).click();
  await page.getByRole('button', { name: /generate.*questions/i }).first().click();

  const notice = page.locator('[data-sonner-toast]').filter({ hasText: 'Free trial used up' });
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Upgrade' }).click();
  await expect(page).toHaveURL(/\/dashboard\/settings\?tab=billing/);
  await expect(page.getByRole('tab', { name: 'Billing' })).toHaveAttribute('aria-selected', 'true');
});

test('a second chapter says it needs Pro before its questions, until they upgrade', async ({ page }) => {
  const email = `second-chapter-${Date.now()}@example.com`;
  await signUpAndVerify(page, email);
  const created = await page.request.post(`${API}/books/`, {
    headers: SAME_ORIGIN,
    data: { title: 'Two chapters' },
  });
  const { id: book } = await created.json();
  const chapter = (id: string, order: number) => ({ id, title: id, description: '', level: 1, order, subchapters: [] });
  const saved = await page.request.put(`${API}/books/${book}/toc`, {
    headers: SAME_ORIGIN,
    data: { toc: { chapters: [chapter('ch-1', 1), chapter('ch-2', 2)] } },
  });
  const [first, second] = (await saved.json()).toc.chapters.map((c: { id: string }) => c.id);
  // What a draft of the first chapter records; no model is called here.
  await db()
    .collection('users')
    .updateOne({ email }, { $set: { trial_draft_chapters: [`${book}:${first}`] } });

  await page.goto(`/dashboard/books/${book}?chapter=${second}`);
  await page.getByRole('tab', { name: 'Interview Questions' }).click();
  await expect(page.getByRole('heading', { name: "You've used your trial chapter" })).toBeVisible();
  const generate = page.getByRole('button', { name: 'Generate Interview Questions' });
  await expect(generate).toHaveCount(0);
  const refused = await page.request.post(`${API}/books/${book}/chapters/${second}/generate-questions`, {
    headers: SAME_ORIGIN,
    data: { count: 5 },
  });
  expect(refused.status()).toBe(402);

  // They upgrade in another tab and come back to this one.
  await deliverActiveSubscription(page, await userId(email));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(generate).toBeVisible();
});

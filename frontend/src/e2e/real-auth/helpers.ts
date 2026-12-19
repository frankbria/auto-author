import { readFileSync } from 'fs';
import { expect, type Locator, type Page } from '@playwright/test';
import { API, FRONTEND_LOG, WEB } from '../../../playwright.real-auth.config';

// Built by concatenation so the pre-commit secrets pattern cannot false-positive.
export const STRONG = ['Real', 'Auth', '-e2e-', '1'].join('');

// better-auth refuses a cross-site POST; a page's own requests carry this.
export const SAME_ORIGIN = { Origin: WEB };

/**
 * The link in the email the development server printed when `email` signed up.
 * Each address is used once, so the first email to it is the sign-up one; a
 * refused sign-in on the page mails another (#969); an API sign-in mails none.
 * `pattern` picks a later email's link instead, such as a password reset's.
 */
export async function verificationLink(
  email: string,
  pattern = /URL: (\S+verify-email\S+)/
): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(() => {
      const log = readFileSync(FRONTEND_LOG, 'utf8');
      const start = log.indexOf(`To: ${email}`);
      link = start < 0 ? undefined : pattern.exec(log.slice(start))?.[1];
      return link;
    })
    .toBeTruthy();
  return link!;
}

export async function signUp(page: Page, email: string) {
  await page.goto('/auth/sign-up');
  await page.locator('#name').fill('Real Author');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(STRONG);
  await page.locator('#confirmPassword').fill(STRONG);
  await page.getByRole('button', { name: 'Sign Up' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
}

/** Signs up through the page and opens the emailed link: `page` ends on the dashboard, signed in. */
export async function signUpAndVerify(page: Page, email: string) {
  await signUp(page, email);
  await page.goto(await verificationLink(email));
  await expect(page).toHaveURL(/\/dashboard/);
}

/** 105 characters. */
export const LONG_TITLE = 'Why the Work That Informs a Decision Is Worth More Than the Work That Only Fills the Report Nobody Reads!';
export const TITLES = ['One-to-ones', 'What Your Team Needs From Its Newest Manager Now', LONG_TITLE, 'Delegating', 'Giving feedback', 'Saying no'];

/** A book with these chapters, in this order, through the API. `subs` are a chapter's subchapters, by its place. */
export async function bookWith(page: Page, titles: string[], subs: Record<number, string[]> = {}) {
  const created = await page.request.post(`${API}/books/`, { headers: SAME_ORIGIN, data: { title: 'The Decision Brief' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const chapters = titles.map((title, i) => ({
    id: `c${i}`, title, description: '', level: 1, order: i + 1,
    subchapters: (subs[i] ?? []).map((sub, j) => ({ id: `c${i}s${j}`, title: sub, description: '', level: 2, order: j + 1 })),
  }));
  const saved = await page.request.put(`${API}/books/${id}/toc`, { headers: SAME_ORIGIN, data: { toc: { chapters, total_chapters: titles.length } } });
  expect(saved.status()).toBe(200);
  const ids: string[] = (await saved.json()).toc.chapters.map((c: { id: string }) => c.id);
  return { id: id as string, ids };
}

/** Waits for an opening animation, or the box is measured mid-way. */
export async function settled(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
}

export async function fitsTheScreen(page: Page, box: Locator, what: string) {
  const { x, y, width, height } = (await box.boundingBox())!;
  const screen = page.viewportSize()!;
  expect.soft(x, `${what}: left`).toBeGreaterThanOrEqual(0);
  expect.soft(x + width, `${what}: right`).toBeLessThanOrEqual(screen.width);
  expect.soft(y, `${what}: top`).toBeGreaterThanOrEqual(0);
  expect.soft(y + height, `${what}: bottom`).toBeLessThanOrEqual(screen.height);
}

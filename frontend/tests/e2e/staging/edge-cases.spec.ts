import { Page, expect } from '@playwright/test';
import { test } from './fixtures/auth.fixture';
import { addSummary, createBook, READY_SUMMARY, seedToc } from './fixtures/journey.helpers';

async function createBookOnPage(page: Page, title: string): Promise<string> {
  const id = await createBook(page, title);
  expect(id).toMatch(/^[a-f0-9]+$/);
  return id;
}

async function expectAuthenticatedDashboard(page: Page): Promise<void> {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.locator('h1, h2')).toContainText(/dashboard|books/i, {
    timeout: 15_000,
  });
}

// Mutation testing note: these specs validate live staging environment behavior and
// cross-process browser/network effects; local production-code mutation is not practical.
test.describe('Staging edge cases', () => {
  test('session expiration redirects protected pages back to sign-in', async ({
    authenticatedPage: page,
  }) => {
    await expectAuthenticatedDashboard(page);

    await page.context().clearCookies();
    await page.goto('/dashboard');

    await expect(page).toHaveURL(/\/auth\/sign-in|\/sign-in|\/login/, {
      timeout: 20_000,
    });
    await expect(page.locator('input[type="email"]')).toBeVisible();
  });

  test('concurrent book creation succeeds for separate tabs in the same session', async ({
    authenticatedPage: page,
  }) => {
    const secondPage = await page.context().newPage();
    const timestamp = Date.now();

    try {
      const [firstBookId, secondBookId] = await Promise.all([
        createBookOnPage(page, `Concurrent Edge Book A ${timestamp}`),
        createBookOnPage(secondPage, `Concurrent Edge Book B ${timestamp}`),
      ]);

      expect(firstBookId).not.toBe(secondBookId);
    } finally {
      await secondPage.close();
    }
  });

  test('network interruption during TOC readiness shows retryable error UI', async ({
    authenticatedPage: page,
  }) => {
    const bookId = await createBookOnPage(page, `Network Edge Book ${Date.now()}`);
    let abortedReadiness = false;

    // The wizard analyzes the summary first. Lose that request too: an AI outage
    // there ends the wizard before the readiness check (#1407, #1312).
    await page.route(/\/api\/v1\/books\/[^/]+\/analyze-summary$/, (route) =>
      route.abort('internetdisconnected')
    );

    await page.route(/\/api\/v1\/books\/[^/]+\/toc-readiness$/, async (route) => {
      if (!abortedReadiness) {
        abortedReadiness = true;
        await route.abort('internetdisconnected');
        return;
      }
      await route.continue();
    });

    await addSummary(page, bookId, READY_SUMMARY);

    await expect(page.getByRole('heading', { name: /something went wrong/i })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole('button', { name: /try again/i })).toBeVisible();
  });

  test('large table of contents with 50 chapters renders and saves from edit screen', async ({
    authenticatedPage: page,
  }) => {
    const bookId = await createBookOnPage(page, `Large TOC Edge Book ${Date.now()}`);
    await seedToc(page, bookId, 50);

    await page.goto(`/dashboard/books/${bookId}/edit-toc`);
    await expect(page.getByRole('heading', { name: /edit table of contents/i })).toBeVisible();
    await expect(page.locator('input[value^="Seeded Chapter"]')).toHaveCount(50, {
      timeout: 20_000,
    });

    const saveResponse = page.waitForResponse(
      (response) =>
        response.url().includes(`/books/${bookId}/toc`) &&
        response.request().method() === 'PUT' &&
        response.status() < 400,
      { timeout: 30_000 }
    );

    await page.getByRole('button', { name: /save & continue/i }).click();
    await saveResponse;
    await expect(page).toHaveURL(new RegExp(`/dashboard/books/${bookId}(?:[/?#]|$)`));
  });

  test('Unicode metadata is preserved in dashboard rendering', async ({ authenticatedPage: page }) => {
    const title = `Unicode Edge Café 東京 🚀 ${Date.now()}`;
    await createBookOnPage(page, title);

    await page.goto('/dashboard');
    await expect(page.getByText(title)).toBeVisible({ timeout: 20_000 });
  });

  test('XSS-like book metadata is rendered as inert text, not executable markup', async ({
    authenticatedPage: page,
  }) => {
    const marker = `xss-edge-${Date.now()}`;
    const xssTitle = `<img src=x onerror="window.__${marker}=true"> ${marker}`;

    await createBookOnPage(page, xssTitle);
    await page.goto('/dashboard');

    await expect(page.getByText(marker)).toBeVisible({ timeout: 20_000 });
    const executed = await page.evaluate((key) => Boolean((window as unknown as Record<string, unknown>)[`__${key}`]), marker);
    expect(executed).toBe(false);
  });
});

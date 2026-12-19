import { Page, Response, expect } from '@playwright/test';

/**
 * Shared, web-first helpers for the staging authoring journey (Issue #105).
 *
 * Every step asserts on real DOM state or real network round-trips — no
 * page.waitForTimeout() and no silent `if (isVisible)` skips (both forbidden by
 * CLAUDE.md). Selectors mirror the actual components, not guesses:
 *   - book create  -> BookCreationWizard dialog
 *   - summary      -> /summary page (auto-saves on a 1s debounce; no Save button)
 *   - TOC wizard   -> auto readiness -> ClarifyingQuestions -> TocReview
 *   - chapter Q&A  -> ChapterEditor "Interview Questions" tab -> QuestionContainer
 */

// Staging API host. Seeding calls go here with the page's own session cookie.
export const API_BASE_URL =
  process.env.STAGING_API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  'https://api.dev.autoauthor.app/api/v1';

// Book detail URL after creation, e.g. /dashboard/books/<objectId>
const BOOK_DETAIL_RE = /\/dashboard\/books\/[a-f0-9]+(?:[/?#]|$)/;

// AI-backed steps on staging can take a while (readiness + generation chains).
const AI_TIMEOUT = 90_000;

// The wizard's AI round-trips. Chapter-level generate-questions matches too.
const AI_ENDPOINT_RE = /\/(analyze-summary|toc-readiness|generate-questions)$/;

const aiResponses = new WeakMap<Page, string[]>();

/**
 * One log line per AI response: status plus the fields that explain a verdict
 * or an error, never the whole body (#775). These endpoints carry no
 * credentials or account email, and the line goes to the job log, which
 * GitHub masks; the results JSON that also captures stdout is never uploaded.
 */
async function describeAiResponse(res: Response): Promise<string> {
  const path = new URL(res.url()).pathname.replace(/[a-f0-9]{24}/g, ':id');
  const body = await res.json().catch(() => null);
  const detail = body?.detail;
  const line: Record<string, unknown> = { path, status: res.status() };
  if (res.status() >= 400) {
    // Two error shapes: {error_code, message} and the structured ErrorResponse
    // {error, details: [{code}]} that chapter generate-questions returns.
    line.error_code = detail?.error_code ?? detail?.details?.[0]?.code;
    line.detail_code = detail?.details?.[0]?.code;
    line.message = typeof detail === 'string' ? detail : (detail?.message ?? detail?.error);
  } else if (body && typeof body === 'object') {
    line.keys = Object.keys(body);
    line.meets_minimum_requirements = body.meets_minimum_requirements;
    if (Array.isArray(body.questions)) line.questions = body.questions.length;
  }
  return JSON.stringify(line);
}

function watchAiResponses(page: Page): void {
  if (aiResponses.has(page)) return;
  const lines: string[] = [];
  aiResponses.set(page, lines);
  page.on('response', async (res) => {
    if (!AI_ENDPOINT_RE.test(new URL(res.url()).pathname)) return;
    const line = await describeAiResponse(res);
    lines.push(line);
    console.log(`[staging-ai] ${line}`);
  });
}

function aiResponseLog(page: Page): string {
  const lines = aiResponses.get(page) ?? [];
  return lines.length ? lines.join('\n') : '(no AI responses recorded)';
}

/**
 * A detailed, well-structured summary that the AI readiness analyzer reliably
 * judges ready (meets_minimum_requirements=true): clear topic + scope, explicit
 * part/chapter structure, named audience, and a basic→advanced progression.
 * A thin summary gets a (successful) "not ready" verdict and stalls the wizard.
 */
export const READY_SUMMARY =
  'This is a practical, hands-on guide to machine learning for working software engineers who ' +
  'already know how to code but have no formal ML background. The book progresses from ' +
  'fundamentals to production. Part 1 introduces core concepts: what machine learning is, ' +
  'supervised versus unsupervised learning, and the typical model lifecycle. Part 2 covers data ' +
  'preparation, feature engineering, and how to split and validate datasets. Part 3 walks through ' +
  'building and evaluating models — linear models, decision trees, and neural networks — with ' +
  'worked Python examples in each chapter. Part 4 focuses on getting models into production: ' +
  'packaging, serving them behind an API, monitoring for drift, and retraining. Each chapter ends ' +
  'with exercises and a runnable example so readers can apply the material immediately. By the end, ' +
  'an engineer can take a business problem, build a model, evaluate it honestly, and ship it.';

/**
 * Create a book through the dashboard modal and return its id.
 *
 * The dashboard closes the modal and navigates to the book detail page after a
 * ~1.5s success delay (handleBookCreated), so we assert on the create POST first
 * and then wait for the eventual navigation rather than an immediate URL change.
 */
export async function createBook(page: Page, title: string): Promise<string> {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/dashboard/);

  await page
    .getByRole('button', { name: /create.*book|new book|add book/i })
    .first()
    .click();

  const dialog = page.getByRole('dialog');
  const titleInput = dialog.getByPlaceholder(/enter book title/i);
  await expect(titleInput).toBeVisible();
  await titleInput.fill(title);

  const createResponse = page.waitForResponse(
    (res) => res.url().includes('/books') && res.request().method() === 'POST',
    { timeout: 30_000 }
  );
  await dialog.getByRole('button', { name: /^create book$/i }).click();

  const res = await createResponse;
  expect(res.status(), `Book creation returned ${res.status()}`).toBeLessThan(400);

  await page.waitForURL(BOOK_DETAIL_RE, { timeout: 30_000 });
  const match = page.url().match(/\/books\/([a-f0-9]+)/);
  expect(match, `Could not extract book id from ${page.url()}`).not.toBeNull();
  return match![1];
}

/**
 * Save a TOC of `chapterCount` chapters through the API and verify it persisted.
 * No AI: this is how a spec gets chapters without driving the TOC wizard.
 */
export async function seedToc(page: Page, bookId: string, chapterCount: number): Promise<void> {
  const toc = {
    chapters: Array.from({ length: chapterCount }, (_, index) => ({
      id: `seed-ch-${index + 1}`,
      title: `Seeded Chapter ${index + 1}`,
      description: `Seeded staging chapter ${index + 1}`,
      level: 1,
      order: index + 1,
      status: 'draft',
      word_count: 0,
      estimated_reading_time: 0,
      subchapters: [],
    })),
    total_chapters: chapterCount,
    estimated_pages: chapterCount * 10,
    structure_notes: 'Seeded by the staging E2E suite',
  };

  // The endpoint reads data.get("toc"), so the payload must be wrapped. Sent flat,
  // it resolves to {} -> chapters [] -> an empty TOC saved with a 200, which is why
  // a spec once asserted a successful PUT and then found 0 chapters on the edit
  // screen.
  const response = await page.request.put(`${API_BASE_URL}/books/${bookId}/toc`, {
    data: { toc },
  });

  expect(response.status(), await response.text()).toBeLessThan(400);

  // A 200 is not proof of persistence here — verify the chapters actually landed.
  const saved = await page.request.get(`${API_BASE_URL}/books/${bookId}/toc`);
  expect(saved.status(), await saved.text()).toBeLessThan(400);
  const savedBody = await saved.json();
  const savedChapters =
    savedBody?.toc?.chapters ?? savedBody?.table_of_contents?.chapters ?? savedBody?.chapters ?? [];
  expect(savedChapters, 'TOC PUT returned 2xx but persisted no chapters').toHaveLength(chapterCount);
}

/**
 * Create a book with a summary and a TOC entirely through the API (#916) and
 * return its id. Zero AI calls: specs that only need "a book with chapters"
 * use this instead of the dashboard modal + TOC wizard, which cost about five
 * live OpenAI calls per run.
 */
export async function seedBookWithToc(page: Page, title: string, chapterCount = 3): Promise<string> {
  const created = await page.request.post(`${API_BASE_URL}/books/`, { data: { title } });
  expect(created.status(), await created.text()).toBe(201);
  const bookId: string = (await created.json()).id;
  expect(bookId).toMatch(/^[a-f0-9]+$/);

  const summary = await page.request.put(`${API_BASE_URL}/books/${bookId}/summary`, {
    data: { summary: READY_SUMMARY },
  });
  expect(summary.status(), await summary.text()).toBeLessThan(400);

  await seedToc(page, bookId, chapterCount);
  return bookId;
}

/**
 * Add a summary and advance to the TOC wizard.
 *
 * The summary page loads the existing summary on mount (GET) and a localStorage
 * effect can clear freshly-typed text — the "fill race" from #105. We wait for
 * that load to settle, then fill and verify the value actually stuck before
 * submitting via "Continue to TOC Generation".
 */
export async function addSummary(page: Page, bookId: string, summary: string): Promise<void> {
  const summaryLoaded = page
    .waitForResponse(
      (res) =>
        /\/books\/[a-f0-9]+\/summary/.test(res.url()) && res.request().method() === 'GET',
      { timeout: 20_000 }
    )
    .catch(() => null); // a brand-new book may 404 the summary GET; either way the load settled

  await page.goto(`/dashboard/books/${bookId}/summary`);
  await summaryLoaded;
  // Let any trailing load/restore effects (which can reset the field) settle.
  await page.waitForLoadState('networkidle').catch(() => {});

  const editor = page.getByRole('textbox', { name: /book summary/i });
  await expect(editor).toBeVisible();

  // The load effect's setSummary can clear the field AFTER a one-shot fill, so
  // re-fill until the value sticks AND the submit button actually enables
  // (enabled === summary valid && not loading). toPass retries the whole block.
  const continueBtn = page.getByRole('button', { name: /continue to toc generation/i });
  await expect(async () => {
    if ((await editor.inputValue()) !== summary) {
      await editor.fill(summary);
    }
    await expect(continueBtn).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  // The wizard fires its AI calls on mount, so listen before navigating.
  watchAiResponses(page);
  await continueBtn.click();
  await page.waitForURL(/\/generate-toc/, { timeout: 20_000 });
}

/**
 * Drive the TOC wizard end to end: it auto-runs the readiness check and
 * auto-generates the clarifying questions, so we wait for the question UI,
 * answer every question, generate, then accept on the review screen.
 */
export async function completeTocWizard(page: Page): Promise<void> {
  const answerBox = page.getByPlaceholder(/type your answer here/i);
  // Stop at whichever terminal step the wizard reaches; an error or NOT_READY
  // step will never turn into questions, so waiting out the timeout only hides
  // which one it was. The failure names the step's heading and every AI response.
  const deadEnd = page.getByRole('heading', {
    name: /something went wrong|summary needs more detail|ai usage limit reached|ai service unavailable|upgrade required/i,
  });
  await answerBox
    .or(deadEnd)
    .waitFor({ timeout: AI_TIMEOUT })
    .catch(() => {}); // the assertion below reports the timeout with context
  const reached = (await deadEnd.isVisible()) ? await deadEnd.textContent() : 'neither';
  expect(
    await answerBox.isVisible(),
    `Clarifying questions never appeared (wizard step: ${reached}).\n` +
      `AI responses:\n${aiResponseLog(page)}`
  ).toBe(true);

  // ClarifyingQuestions shows one question at a time with a Q1..Qn overview.
  const overview = page.getByRole('button', { name: /^Q\d+$/ });
  const questionCount = await overview.count();
  for (let i = 0; i < questionCount; i++) {
    await overview.nth(i).click();
    await answerBox.fill(`Detailed answer #${i + 1} to guide table-of-contents generation.`);
  }

  const generate = page.getByRole('button', { name: /generate table of contents/i });
  await expect(generate).toBeEnabled();
  await generate.click();

  const accept = page.getByRole('button', { name: /accept & continue/i });
  await expect(accept).toBeVisible({ timeout: AI_TIMEOUT });
  await accept.click();
  await page.waitForURL(/\/edit-toc/, { timeout: 30_000 });
}

/**
 * Open the book's first chapter in the tabbed editor. useChapterTabs auto-opens
 * the first chapter, so the editor (and its Write / Interview Questions tabs)
 * renders without extra clicks.
 */
export async function openChapterEditor(page: Page, bookId: string): Promise<void> {
  await page.goto(`/dashboard/books/${bookId}`);
  await expect(page.getByRole('tab', { name: /interview questions/i })).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Switch to the Interview Questions tab, generate questions if needed, answer the
 * first one, and wait for the save PUT to land. Returns the saved answer text.
 */
export async function answerFirstChapterQuestion(page: Page, answer: string): Promise<void> {
  // A seeded book skips addSummary, which is where logging otherwise starts.
  watchAiResponses(page);
  await page.getByRole('tab', { name: /interview questions/i }).click();

  // Fresh chapter -> the generator is shown; generate the interview questions.
  const generateBtn = page.getByRole('button', { name: /generate interview questions/i });
  await expect(generateBtn).toBeVisible({ timeout: 15_000 });
  await generateBtn.click();

  const responseBox = page.getByPlaceholder(/type your response here/i);
  await expect(responseBox).toBeVisible({ timeout: AI_TIMEOUT });
  await responseBox.fill(answer);

  // QuestionDisplay saves via PUT .../questions/{id}/response; wait for the round-trip.
  const saved = page.waitForResponse(
    (res) =>
      /\/questions\/[^/]+\/response$/.test(res.url()) &&
      res.request().method() === 'PUT' &&
      res.status() < 400,
    { timeout: 30_000 }
  );
  await page.getByRole('button', { name: /complete response/i }).click();
  await saved;
}

/**
 * Re-open the Interview Questions tab after a reload and read back the persisted
 * answer (QuestionDisplay prefills from getQuestionResponse on mount).
 */
export async function readFirstChapterAnswer(page: Page): Promise<string> {
  await page.getByRole('tab', { name: /interview questions/i }).click();
  const responseBox = page.getByPlaceholder(/type your response here/i);
  await expect(responseBox).toBeVisible({ timeout: 30_000 });

  // Visibility is not readiness. After a reload the textarea mounts empty and is
  // populated once the saved response arrives, so reading inputValue() the moment
  // it becomes visible races the fetch and returns "" — which then reads as an
  // Issue #54 persistence regression when the answer is in fact saved (verified
  // directly in the question_responses collection).
  //
  // Wait for the box to hold something before reading. The caller still asserts
  // WHICH text it holds, so this removes the race without weakening the check.
  await expect(responseBox).not.toHaveValue('', { timeout: 30_000 });
  return responseBox.inputValue();
}

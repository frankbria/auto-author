import type { Metadata } from 'next';
import Link from 'next/link';
import SiteFooter from '@/components/SiteFooter';
import MarketingHeader from '@/components/marketing/MarketingHeader';
import { hasBlogArticles } from '@/lib/blog/next';
import Analytics from '@/components/marketing/Analytics';
import HeroIllustration from '@/components/marketing/HeroIllustration';
import ScreenshotGallery from '@/components/marketing/ScreenshotGallery';

export const metadata: Metadata = {
  title: 'Auto Author: your book is already in your head',
  description:
    'Auto Author interviews you chapter by chapter and turns your answers into a book draft you edit and own.',
};

// The public landing page. Copy follows the positioning Frank adopted on
// 2026-10-28 (Dropbox /Ideation/Auto_Author/auto-author-positioning-pricing.md,
// sections 5 to 7). Every claim here is one the app backs; that doc's
// "Do not claim" list (voice cloning, a talking interviewer, publishing,
// human editing, speed or revenue promises, a "free plan") stays off this page,
// and src/__tests__/HomePage.test.tsx checks it.

const PROOF_POINTS = [
  {
    title: 'It interviews you',
    tint: 'bg-sun',
    body: 'Questions for every chapter, not one prompt for the whole book.',
  },
  {
    title: 'Talk or type',
    tint: 'bg-blush',
    body: 'Answer by typing or by speaking.',
  },
  {
    title: 'You stay in control',
    tint: 'bg-sage',
    body: 'A real editor, and your manuscript exports as DOCX, EPUB, PDF or Markdown (on Pro).',
  },
];

const STEPS = [
  'Describe your book in a few paragraphs, typed or dictated.',
  'Answer a handful of questions Auto Author asks about the book as a whole.',
  'Get a proposed table of contents, and edit it until it is the book you mean.',
  'For each chapter, answer the interview questions Auto Author asks, by typing or speaking.',
  'Auto Author drafts the chapter from your answers, so the stories and examples are yours.',
  'Edit the draft in a full editor, with AI help to change the style of a passage.',
  'Export your manuscript as PDF, DOCX, EPUB or Markdown (Pro).',
];

const COMPARISONS = [
  {
    against: 'a general AI chat',
    body: 'Not a blank chat box. A book structure and an interview for every chapter, with drafts built from your answers.',
  },
  {
    against: 'one-shot AI book generators',
    body: 'They write a book about your topic from a few questions. Auto Author asks for every chapter, and drafts from what you said.',
  },
  {
    against: 'a ghostwriter',
    body: "The ghostwriter's interview process, at a self-serve price. You keep editorial control.",
  },
];

// The marketing pages wear their own warm, always-light palette (`.marketing`
// in marketing.css), so nothing here uses `primary` or `dark:` classes. Contrast
// for every pairing is pinned in src/__tests__/theme/marketing-palette-contrast.test.ts.
const CTA =
  'rounded-full bg-cta px-7 py-3.5 font-bold text-white shadow-[0_10px_24px_-12px_rgb(154_52_18/70%)] hover:bg-cta-deep';
const SECONDARY = 'rounded-full border-2 border-ink px-7 py-3 font-bold text-ink hover:bg-sage';

export default async function Home() {
  return (
    <div className="marketing min-h-screen flex flex-col bg-background text-foreground">
      <MarketingHeader showBlogLink={await hasBlogArticles()} />
      <main id="main-content" tabIndex={-1} className="w-full flex-1">
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-14 sm:py-20 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <div className="min-w-0 text-center lg:text-left">
            <h1 className="text-4xl font-extrabold leading-[1.08] tracking-tight text-ink sm:text-5xl lg:text-6xl">
              Your book is already in your head.{' '}
              <span className="text-cta-deep">Auto Author helps you get it onto the page.</span>
            </h1>
            <p className="mx-auto mt-6 max-w-xl text-lg text-muted-ink lg:mx-0">
              You already know what your book should say. You say it to clients every week. Auto Author
              asks the right questions for each chapter, lets you answer by typing or talking, and drafts
              the chapter from what you said. Then you edit it in a real editor. With Pro, you can export it
              as DOCX, EPUB or PDF.
            </p>
            <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center lg:justify-start">
              <Link href="/auth/sign-up" data-goatcounter-click="cta-hero-trial" className={CTA}>
                Try Auto Author on one chapter, free
              </Link>
              <Link href="/pricing" className={SECONDARY}>
                See pricing
              </Link>
            </div>
            <p className="mt-4 text-sm text-muted-ink">
              For consultants, coaches and experts writing the book their work is built on.
            </p>
          </div>
          <HeroIllustration className="mx-auto w-full max-w-md lg:max-w-none" />
        </section>

        <section aria-labelledby="proof" className="bg-sage">
          <div className="mx-auto max-w-6xl px-4 py-14">
            <h2 id="proof" className="sr-only">
              What makes it different
            </h2>
            <div className="grid gap-6 md:grid-cols-3">
              {PROOF_POINTS.map((p) => (
                <div key={p.title} className="rounded-3xl bg-white p-7 shadow-[0_14px_32px_-24px_rgb(31_59_58/50%)]">
                  <span aria-hidden="true" className={`mb-4 block h-10 w-10 rounded-2xl ${p.tint}`} />
                  <h3 className="text-xl font-extrabold text-ink">{p.title}</h3>
                  <p className="mt-2 text-muted-ink">{p.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="screens" className="mx-auto max-w-6xl px-4 py-16">
          <div className="mb-10 max-w-2xl">
            <h2 id="screens" className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
              See it at work
            </h2>
            <p className="mt-3 text-lg text-muted-ink">
              From the first outline to a chapter draft you can edit, here is what writing with Auto Author
              looks like.
            </p>
          </div>
          <ScreenshotGallery />
        </section>

        <section aria-labelledby="how" className="bg-sun">
          <div className="mx-auto max-w-3xl px-4 py-16">
            <div>
              <h2 id="how" className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
                How it works
              </h2>
              <ol className="mt-8 space-y-4">
                {STEPS.map((step, i) => (
                  <li key={step} className="flex items-start gap-4 rounded-2xl bg-white/70 p-4">
                    <span
                      aria-hidden="true"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cta font-extrabold text-white"
                    >
                      {i + 1}
                    </span>
                    <span className="pt-1.5 text-ink">{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <section aria-labelledby="compare" className="bg-blush">
          <div className="mx-auto max-w-6xl px-4 py-16">
            <h2 id="compare" className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
              How it compares
            </h2>
            <dl className="mt-8 grid gap-6 md:grid-cols-3">
              {COMPARISONS.map((c) => (
                <div key={c.against} className="rounded-3xl bg-white p-7">
                  <dt className="font-extrabold text-ink">Compared with {c.against}</dt>
                  <dd className="mt-2 text-muted-ink">{c.body}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="mx-auto max-w-3xl px-4 py-20 text-center">
          <h2 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
            See it work on your own material
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-lg text-muted-ink">
            The free trial takes one chapter from questions to draft, so you can judge the result before
            you pay. No card needed.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link href="/auth/sign-up" data-goatcounter-click="cta-footer-trial" className={CTA}>
              Start free trial
            </Link>
            <Link href="/pricing" className="font-bold text-cta-deep underline underline-offset-4">
              Compare the free trial and Pro
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
      <Analytics />
    </div>
  );
}

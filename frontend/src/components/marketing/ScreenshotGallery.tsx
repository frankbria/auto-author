import Image from 'next/image';

// Real screens from the app, captured from a seeded local build
// (frontend/public/screenshots). Captions and alt text describe what each
// screen shows and make no claim the landing page's positioning rules out.

export const SCREENSHOTS = [
  {
    src: '/screenshots/dashboard.webp',
    width: 1280,
    height: 800,
    caption: 'All your books in one place',
    alt: 'The Auto Author dashboard listing three books in progress.',
  },
  {
    src: '/screenshots/book-overview.webp',
    width: 1280,
    height: 800,
    caption: 'A plan for the whole book',
    alt: "A book's overview page with its chapter list, the steps still to do and its word count.",
  },
  {
    src: '/screenshots/interview-questions.webp',
    width: 1440,
    height: 877,
    caption: 'Questions for every chapter',
    alt: 'An interview question for one chapter, with a box for the answer and a button to answer by speaking.',
  },
  {
    src: '/screenshots/chapter-editor.webp',
    width: 1440,
    height: 877,
    caption: 'A draft you edit and own',
    alt: "The chapter editor showing a draft built from the author's answers, with AI writing tools above it.",
  },
] as const;

export default function ScreenshotGallery() {
  return (
    <ul className="grid gap-8 md:grid-cols-2">
      {SCREENSHOTS.map((shot, i) => (
        <li key={shot.src}>
          <figure className="overflow-hidden rounded-2xl border border-border bg-white shadow-[0_18px_40px_-24px_rgb(31_59_58/45%)]">
            <div aria-hidden="true" className="flex gap-1.5 border-b border-border bg-paper px-4 py-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-blush" />
              <span className="h-2.5 w-2.5 rounded-full bg-sun" />
              <span className="h-2.5 w-2.5 rounded-full bg-sage" />
            </div>
            <Image
              src={shot.src}
              width={shot.width}
              height={shot.height}
              alt={shot.alt}
              sizes="(min-width: 768px) 50vw, 100vw"
              className="h-auto w-full"
              loading={i < 2 ? 'eager' : 'lazy'}
            />
            <figcaption className="border-t border-border px-5 py-3 font-semibold text-ink">
              {shot.caption}
            </figcaption>
          </figure>
        </li>
      ))}
    </ul>
  );
}

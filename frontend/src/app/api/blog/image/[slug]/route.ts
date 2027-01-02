import { decodeSlug } from '@/lib/blog/format';
import { getBlogStore } from '@/lib/blog/next';

// A blog article's hero image, from our own stored copy, so visitors' browsers
// never reach a HeyCatch host. Only image types we accepted on download.

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  try {
    const image = await (await getBlogStore()).getImage(decodeSlug(slug));
    if (!image) return new Response('Not found', { status: 404 });
    return new Response(Buffer.from(image.data), {
      status: 200,
      headers: {
        'Content-Type': image.content_type,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

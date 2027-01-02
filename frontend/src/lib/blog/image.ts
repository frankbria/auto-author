// Copies an article's hero image into our storage, so visitors' browsers never
// load it from HeyCatch. https only, no redirects, image types only, 5 MB at most
// (checked while reading, so a body with no Content-Length cannot run past it).

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface FetchedImage {
  contentType: string;
  data: Uint8Array;
}

export function createImageFetcher({
  fetch: fetchFn = (url, init) => fetch(url, init),
  timeoutMs = 10_000,
  maxBytes = MAX_IMAGE_BYTES,
}: { fetch?: Fetch; timeoutMs?: number; maxBytes?: number } = {}) {
  return async function fetchImage(url: string): Promise<FetchedImage | null> {
    if (!/^https:\/\//i.test(url)) return null;
    let response: Response;
    try {
      response = await fetchFn(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      return null;
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !IMAGE_TYPES.has(contentType) || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return null;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    } catch {
      return null;
    }
    if (size === 0) return null;

    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { contentType, data };
  };
}

// JSON-LD for an article page: HeyCatch's jsonLd object, with url and
// mainEntityOfPage pointing at our canonical when it leaves them out, serialised
// so it cannot close its own <script> element.

export function serializeJsonLd(jsonLd: unknown, canonicalUrl: string): string | null {
  if (!jsonLd || typeof jsonLd !== 'object' || Array.isArray(jsonLd)) return null;
  const data = { ...(jsonLd as Record<string, unknown>) };
  if (Object.keys(data).length === 0) return null;
  if (!data.url) data.url = canonicalUrl;
  if (!data.mainEntityOfPage) data.mainEntityOfPage = canonicalUrl;
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

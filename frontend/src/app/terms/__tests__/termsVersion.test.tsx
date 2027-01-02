/**
 * The Terms copy and TERMS_VERSION change together (#961).
 *
 * New accounts record TERMS_VERSION as the version they accepted (#789). Editing
 * the copy without bumping it would record the old version against new text, so
 * the rendered text is pinned to the version here.
 *
 * Changed the Terms on purpose? Set TERMS_VERSION in src/lib/constants/legal.ts
 * to today's date, then set RECORDED below to that version and the digest this
 * test prints.
 */
import { createHash } from 'crypto';
import { render } from '@testing-library/react';
import TermsPage from '@/app/terms/page';
import { TERMS_VERSION } from '@/lib/constants/legal';

// 27 Dec 2026: the "operated by" line now names the business "dba Auto Author"
// (owner's decision). A correction of the operator's trade name, not a change
// to the terms, so TERMS_VERSION stays and nobody is asked to accept again;
// only the digest moved.
// 2 Jan 2027: section 10 now gives the business postal address (owner's
// request). A mailing address, not a change to the terms: again only the digest moved.
const RECORDED = {
  version: '2026-11-25',
  digest: '18396dcd6c6d73a9789bff901d1ed0d5c62261937f281d63e1308ae142ebf6d1',
};

function termsDigest(): string {
  const { container } = render(<TermsPage />);
  const text = (container.querySelector('main')?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(text).digest('hex');
}

it('pins the rendered Terms to TERMS_VERSION (#961)', () => {
  const digest = termsDigest();
  expect({ version: TERMS_VERSION, digest }).toEqual(RECORDED);
});

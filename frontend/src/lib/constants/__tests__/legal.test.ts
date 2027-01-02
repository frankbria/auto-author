import { BUSINESS_POSTAL_ADDRESS, TERMS_VERSION } from '@/lib/constants/legal';

describe('BUSINESS_POSTAL_ADDRESS', () => {
  // The owner gave these exact lines on 2 Jan 2027; /privacy, /terms and every
  // email footer show them as they stand here.
  it('is the business address, line for line, as the owner gave it', () => {
    expect(BUSINESS_POSTAL_ADDRESS).toEqual([
      'Noatak Enterprises, LLC',
      '2501 W Happy Valley Rd Suite 4',
      '#1054',
      'Phoenix, AZ 85085',
      'United States',
    ]);
  });

  // Adding a mailing address is not a terms change: a new version would make
  // every account accept again (#961).
  it('came in without a new Terms version', () => {
    expect(TERMS_VERSION).toBe('2026-11-25');
  });
});

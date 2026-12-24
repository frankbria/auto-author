/** @jest-environment node */
// better-auth/api is mapped to src/__mocks__/better-auth-api.ts (ESM-only
// library). better-auth applying RATE_LIMIT is checked on staging; this holds
// the rules to what the docs say and the per-address cap to its behaviour.
import { RATE_LIMIT, RESENDS_PER_ADDRESS, capResendsPerAddress, resetResendCounts } from '@/lib/auth-rate-limit';
import { EMAIL_REFUSALS } from '@/lib/auth-email-messages';

const HOUR = 60 * 60 * 1000;
const resend = (email: unknown) => ({ path: '/send-verification-email', body: { email } });

beforeEach(() => resetResendCounts());

describe('the IP rate limits', () => {
  it('allow 5 sign-ups and 3 resends an hour per IP', () => {
    expect(RATE_LIMIT.customRules).toEqual({
      '/sign-up/email': { window: 3600, max: 5 },
      '/send-verification-email': { window: 3600, max: 3 },
    });
  });
});

describe('capResendsPerAddress', () => {
  it(`allows ${RESENDS_PER_ADDRESS} resends a day to one address, then refuses with its code and words`, () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) capResendsPerAddress(resend('a@gmail.com'), t + i);
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 10)).toThrow(
      expect.objectContaining({
        status: 'TOO_MANY_REQUESTS',
        body: { code: 'VERIFICATION_EMAIL_DAILY_LIMIT', message: EMAIL_REFUSALS.VERIFICATION_EMAIL_DAILY_LIMIT },
      })
    );
  });

  it('counts an address the same whatever its case or spacing', () => {
    const t = Date.now();
    capResendsPerAddress(resend('A@Gmail.com'), t);
    capResendsPerAddress(resend(' a@gmail.com'), t);
    capResendsPerAddress(resend('a@GMAIL.COM '), t);
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t)).toThrow();
  });

  it('counts +tagged addresses as the inbox they reach', () => {
    const t = Date.now();
    capResendsPerAddress(resend('a+1@gmail.com'), t);
    capResendsPerAddress(resend('a+2@gmail.com'), t);
    capResendsPerAddress(resend('a@gmail.com'), t);
    expect(() => capResendsPerAddress(resend('a+3@gmail.com'), t)).toThrow();
    expect(() => capResendsPerAddress(resend('ab@gmail.com'), t)).not.toThrow();
  });

  it('counts each address on its own', () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) capResendsPerAddress(resend('a@gmail.com'), t);
    expect(() => capResendsPerAddress(resend('b@gmail.com'), t)).not.toThrow();
  });

  it('allows the address again 24 hours after its oldest resend', () => {
    const t = Date.now();
    capResendsPerAddress(resend('a@gmail.com'), t);
    capResendsPerAddress(resend('a@gmail.com'), t + HOUR);
    capResendsPerAddress(resend('a@gmail.com'), t + 2 * HOUR);
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 23 * HOUR)).toThrow();
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 24 * HOUR)).not.toThrow();
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 24 * HOUR + 1)).toThrow();
  });

  it('does not count a refused request', () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) capResendsPerAddress(resend('a@gmail.com'), t);
    for (let i = 0; i < 5; i++) expect(() => capResendsPerAddress(resend('a@gmail.com'), t + HOUR)).toThrow();
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 24 * HOUR)).not.toThrow();
  });

  it('looks at no other path, and leaves a missing address to better-auth', () => {
    const t = Date.now();
    for (let i = 0; i < 10; i++) {
      capResendsPerAddress({ path: '/sign-up/email', body: { email: 'a@gmail.com' } }, t);
      capResendsPerAddress(resend(undefined), t);
      capResendsPerAddress(resend(['a@gmail.com']), t);
    }
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t)).not.toThrow();
  });
});

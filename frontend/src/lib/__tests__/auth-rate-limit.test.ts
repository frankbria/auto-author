/** @jest-environment node */
// better-auth/api is mapped to src/__mocks__/better-auth-api.ts (ESM-only
// library). better-auth applying RATE_LIMIT is checked on staging; this holds
// the rules to what the docs say and the per-address cap to its behaviour.
import {
  RATE_LIMIT,
  RESENDS_PER_ADDRESS,
  capResendsPerAddress,
  recordResend,
  resetResendCounts,
} from '@/lib/auth-rate-limit';
import { EMAIL_REFUSALS } from '@/lib/auth-email-messages';

const HOUR = 60 * 60 * 1000;
const resend = (email: unknown) => ({ path: '/send-verification-email', body: { email } });
const RESEND_REQUEST = new Request('https://app.test/api/auth/send-verification-email', { method: 'POST' });
const SIGN_UP_REQUEST = new Request('https://app.test/api/auth/sign-up/email', { method: 'POST' });

/** A resend that better-auth answered by sending a link: the check, then the send. */
function resendSent(email: string, now: number) {
  capResendsPerAddress(resend(email), now);
  recordResend(email, RESEND_REQUEST, now);
}

beforeEach(() => resetResendCounts());

describe('the IP rate limits', () => {
  it('allow 5 sign-ups and 3 resends an hour per IP', () => {
    expect(RATE_LIMIT.customRules).toEqual({
      '/sign-up/email': { window: 3600, max: 5 },
      '/send-verification-email': { window: 3600, max: 3 },
    });
  });
});

describe('the per-address resend cap', () => {
  it(`allows ${RESENDS_PER_ADDRESS} sent resends a day to one address, then refuses with its code and words`, () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) resendSent('a@gmail.com', t + i);
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 10)).toThrow(
      expect.objectContaining({
        status: 'TOO_MANY_REQUESTS',
        body: { code: 'VERIFICATION_EMAIL_DAILY_LIMIT', message: EMAIL_REFUSALS.VERIFICATION_EMAIL_DAILY_LIMIT },
      })
    );
  });

  it('counts only links sent: asking for an address with no unverified account uses none', () => {
    const t = Date.now();
    // better-auth sends nothing for these, so recordResend is never called.
    for (let i = 0; i < 10; i++) capResendsPerAddress(resend('not-signed-up-yet@gmail.com'), t);
    expect(() => capResendsPerAddress(resend('not-signed-up-yet@gmail.com'), t)).not.toThrow();
  });

  it('does not count the email sent at sign-up, or a send no request caused', () => {
    const t = Date.now();
    for (let i = 0; i < 5; i++) {
      recordResend('a@gmail.com', SIGN_UP_REQUEST, t);
      recordResend('a@gmail.com', undefined, t);
    }
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t)).not.toThrow();
  });

  it('counts an address the same whatever its case or spacing', () => {
    const t = Date.now();
    resendSent('A@Gmail.com', t);
    resendSent(' a@gmail.com', t);
    resendSent('a@GMAIL.COM ', t);
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t)).toThrow();
  });

  it('counts +tagged addresses as the inbox they reach', () => {
    const t = Date.now();
    resendSent('a+1@gmail.com', t);
    resendSent('a+2@gmail.com', t);
    resendSent('a@gmail.com', t);
    expect(() => capResendsPerAddress(resend('a+3@gmail.com'), t)).toThrow();
    expect(() => capResendsPerAddress(resend('ab@gmail.com'), t)).not.toThrow();
  });

  it('counts each address on its own', () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) resendSent('a@gmail.com', t);
    expect(() => capResendsPerAddress(resend('b@gmail.com'), t)).not.toThrow();
  });

  it('allows the address again 24 hours after its oldest resend', () => {
    const t = Date.now();
    resendSent('a@gmail.com', t);
    resendSent('a@gmail.com', t + HOUR);
    resendSent('a@gmail.com', t + 2 * HOUR);
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 23 * HOUR)).toThrow();
    expect(() => resendSent('a@gmail.com', t + 24 * HOUR)).not.toThrow();
    expect(() => capResendsPerAddress(resend('a@gmail.com'), t + 24 * HOUR + 1)).toThrow();
  });

  it('looks at no other path, and leaves a missing address to better-auth', () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) resendSent('a@gmail.com', t);
    expect(() => capResendsPerAddress({ path: '/sign-up/email', body: { email: 'a@gmail.com' } }, t)).not.toThrow();
    expect(() => capResendsPerAddress(resend(undefined), t)).not.toThrow();
    expect(() => capResendsPerAddress(resend(['a@gmail.com']), t)).not.toThrow();
  });
});

/** @jest-environment node */
// better-auth applying RATE_LIMIT is checked on staging; this holds the rules
// to what the docs say and the per-address cap to its behaviour. The cap as
// auth.ts's send callback uses it is in auth-email-verification.test.ts.
import { RATE_LIMIT, RESENDS_PER_ADDRESS, inboxKey, resetResendCounts, takeResend } from '@/lib/auth-rate-limit';

const HOUR = 60 * 60 * 1000;
const RESEND = new Request('https://app.test/api/auth/send-verification-email', { method: 'POST' });
const SIGN_UP = new Request('https://app.test/api/auth/sign-up/email', { method: 'POST' });

const take = (email: string, now: number) => takeResend(email, RESEND, now);

beforeEach(() => resetResendCounts());

describe('the IP rate limits', () => {
  it('allow 5 sign-ups and 3 resends an hour per IP', () => {
    expect(RATE_LIMIT.customRules).toEqual({
      '/sign-up/email': { window: 3600, max: 5 },
      '/send-verification-email': { window: 3600, max: 3 },
    });
  });
});

describe('inboxKey', () => {
  it.each([
    [' First.Last+news@Gmail.com ', 'firstlast@gmail.com'],
    ['f.i.r.s.t@googlemail.com', 'first@googlemail.com'],
    ['first.last+a+b@example.org', 'first.last@example.org'],
    ['a@b@example.org', 'a@b@example.org'],
    ['no-at-sign', 'no-at-sign'],
  ])('%s -> %s', (email, key) => expect(inboxKey(email)).toBe(key));
});

describe('takeResend', () => {
  it(`gives ${RESENDS_PER_ADDRESS} resends a day to one address, then says capped`, () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) expect(typeof take('a@gmail.com', t + i)).toBe('function');
    expect(take('a@gmail.com', t + 10)).toBe('capped');
  });

  it('ignores the email sent at sign-up, and a send no request caused', () => {
    const t = Date.now();
    for (let i = 0; i < 5; i++) {
      expect(takeResend('a@gmail.com', SIGN_UP, t)).toBeNull();
      expect(takeResend('a@gmail.com', undefined, t)).toBeNull();
    }
    expect(typeof take('a@gmail.com', t)).toBe('function');
  });

  it('gives the resend back when asked (a failed send)', () => {
    const t = Date.now();
    const giveBack = take('a@gmail.com', t) as () => void;
    take('a@gmail.com', t + 1);
    take('a@gmail.com', t + 2);
    expect(take('a@gmail.com', t + 3)).toBe('capped');
    giveBack();
    expect(typeof take('a@gmail.com', t + 4)).toBe('function');
    expect(take('a@gmail.com', t + 5)).toBe('capped');
  });

  it('gives back only the one resend, even among others in the same millisecond', () => {
    const t = Date.now();
    const giveBack = take('a@gmail.com', t) as () => void;
    take('a@gmail.com', t);
    take('a@gmail.com', t);
    giveBack();
    giveBack(); // twice is still one
    expect(typeof take('a@gmail.com', t)).toBe('function');
    expect(take('a@gmail.com', t)).toBe('capped');
  });

  it('counts an address the same whatever its case or spacing', () => {
    const t = Date.now();
    take('A@Gmail.com', t);
    take(' a@gmail.com', t);
    take('a@GMAIL.COM ', t);
    expect(take('a@gmail.com', t)).toBe('capped');
  });

  it('counts +tagged addresses as the inbox they reach', () => {
    const t = Date.now();
    take('a+1@gmail.com', t);
    take('a+2@gmail.com', t);
    take('a@gmail.com', t);
    expect(take('a+3@gmail.com', t)).toBe('capped');
    expect(typeof take('ab@gmail.com', t)).toBe('function');
  });

  it('counts each address on its own', () => {
    const t = Date.now();
    for (let i = 0; i < RESENDS_PER_ADDRESS; i++) take('a@gmail.com', t);
    expect(typeof take('b@gmail.com', t)).toBe('function');
  });

  it('gives the address a resend again 24 hours after its oldest one', () => {
    const t = Date.now();
    take('a@gmail.com', t);
    take('a@gmail.com', t + HOUR);
    take('a@gmail.com', t + 2 * HOUR);
    expect(take('a@gmail.com', t + 23 * HOUR)).toBe('capped');
    expect(typeof take('a@gmail.com', t + 24 * HOUR)).toBe('function');
    expect(take('a@gmail.com', t + 24 * HOUR + 1)).toBe('capped');
  });
});

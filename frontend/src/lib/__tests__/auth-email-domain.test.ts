/** @jest-environment node */
// better-auth/api is mapped to src/__mocks__/better-auth-api.ts (ESM-only
// library); the APIError there keeps the status and body this checks. DNS is
// given as a stand-in resolver so each answer DNS can give is covered without
// the network; the real lookups are checked on staging.
import {
  domainReceivesMail,
  emailDomain,
  isDisposableDomain,
  rejectUnusableEmail,
  testEmailDomains,
} from '@/lib/auth-email-domain';
import { DISPOSABLE_EMAIL_DOMAINS, DISPOSABLE_EMAIL_DOMAINS_COMMIT } from '@/lib/disposable-email-domains';
import { EMAIL_REFUSALS } from '@/lib/auth-email-messages';

const dnsError = (code: string) => Object.assign(new Error(code), { code });

/** A resolver that answers each lookup from `answers`: records, or an error code. */
function resolver(answers: { mx?: unknown[] | string; a?: unknown[] | string; aaaa?: unknown[] | string }) {
  const answer = (value: unknown[] | string = 'ENODATA') =>
    typeof value === 'string' ? Promise.reject(dnsError(value)) : Promise.resolve(value);
  return {
    resolveMx: jest.fn(() => answer(answers.mx)),
    resolve4: jest.fn(() => answer(answers.a)),
    resolve6: jest.fn(() => answer(answers.aaaa)),
  } as unknown as Parameters<typeof domainReceivesMail>[1];
}

const STAGING = { NEXT_PUBLIC_ENVIRONMENT: 'staging', NODE_ENV: 'production' } as NodeJS.ProcessEnv;
const LIVE = { NEXT_PUBLIC_ENVIRONMENT: 'production', NODE_ENV: 'production' } as NodeJS.ProcessEnv;
const LOCAL = { NEXT_PUBLIC_ENVIRONMENT: 'test', NODE_ENV: 'development' } as NodeJS.ProcessEnv;

describe('the vendored throwaway-domain list', () => {
  it('is the pinned upstream copy, one plain domain per line', () => {
    const domains = DISPOSABLE_EMAIL_DOMAINS.split('\n');
    expect(DISPOSABLE_EMAIL_DOMAINS_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(domains.length).toBeGreaterThan(1000);
    expect(domains.every((d) => /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(d) && d.includes('.'))).toBe(true);
  });

  it.each(['euploading.com', 'guerrillamailblock.com', 'mail.tm', 'mailinator.com'])(
    'lists %s, a domain our own checks have used or a well-known one',
    (domain) => expect(isDisposableDomain(domain)).toBe(true)
  );

  it('lists a subdomain of a listed domain', () => {
    expect(isDisposableDomain('inbox.mailinator.com')).toBe(true);
  });

  it('stays fast on a domain of thousands of labels', () => {
    const huge = `${'a.'.repeat(50_000)}mailinator.com`;
    const started = Date.now();
    expect(isDisposableDomain(huge)).toBe(false); // longer than any real domain
    expect(isDisposableDomain(`${'a.'.repeat(100)}mailinator.com`)).toBe(true);
    expect(Date.now() - started).toBeLessThan(50);
  });

  it.each(['gmail.com', 'example.com', 'autoauthor.app', 'resend.dev', 'com'])('does not list %s', (domain) =>
    expect(isDisposableDomain(domain)).toBe(false)
  );
});

describe('emailDomain', () => {
  it.each([
    ['Someone@Example.COM', 'example.com'],
    ['a@b@gmail.com', 'gmail.com'],
    ['person@gmail.com.', 'gmail.com'],
    ['no-at-sign', ''],
  ])('%s -> %s', (email, domain) => expect(emailDomain(email)).toBe(domain));
});

describe('the staging test-domain switch', () => {
  it('reads AUTH_TEST_EMAIL_DOMAINS, comma-separated, any case and spacing', () => {
    expect(testEmailDomains(' Euploading.com, ,mail.tm ', 'staging')).toEqual(
      new Set(['euploading.com', 'mail.tm'])
    );
  });

  it('is ignored by a production image whatever the .env says', () => {
    expect(testEmailDomains('euploading.com', 'production').size).toBe(0);
    expect(testEmailDomains('euploading.com', 'Production').size).toBe(0);
  });
});

describe('domainReceivesMail', () => {
  it('is yes with an MX record', async () => {
    expect(await domainReceivesMail('d.test', resolver({ mx: [{ exchange: 'mx.d.test', priority: 10 }] }))).toBe('yes');
  });

  it('is no with a null MX (RFC 7505), without falling back to A', async () => {
    const r = resolver({ mx: [{ exchange: '', priority: 0 }], a: ['192.0.2.1'] });
    expect(await domainReceivesMail('d.test', r)).toBe('no');
  });

  it('is no when the domain does not exist', async () => {
    expect(await domainReceivesMail('d.test', resolver({ mx: 'ENOTFOUND' }))).toBe('no');
  });

  it('falls back to an A or AAAA record when there is no MX', async () => {
    expect(await domainReceivesMail('d.test', resolver({ a: ['192.0.2.1'] }))).toBe('yes');
    expect(await domainReceivesMail('d.test', resolver({ aaaa: ['2001:db8::1'] }))).toBe('yes');
  });

  it('is no with no MX, A or AAAA record', async () => {
    expect(await domainReceivesMail('d.test', resolver({}))).toBe('no');
  });

  it.each(['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED'])('is unknown when DNS fails with %s', async (code) => {
    expect(await domainReceivesMail('d.test', resolver({ mx: code }))).toBe('unknown');
    expect(await domainReceivesMail('d.test', resolver({ a: code }))).toBe('unknown');
  });

  it('is unknown when DNS is slower than the time allowed', async () => {
    const slow = {
      resolveMx: () => new Promise(() => {}),
      resolve4: jest.fn(),
      resolve6: jest.fn(),
    } as unknown as Parameters<typeof domainReceivesMail>[1];
    expect(await domainReceivesMail('d.test', slow, 20)).toBe('unknown');
  });
});

describe('rejectUnusableEmail', () => {
  const signUp = (email: string) => ({ path: '/sign-up/email', body: { email, password: 'x' } });
  const resend = (email: string) => ({ path: '/send-verification-email', body: { email } });
  const noMail = jest.fn(async () => 'no' as const);
  const unknown = jest.fn(async () => 'unknown' as const);

  it.each([signUp, resend])('refuses a throwaway domain, with its code and words', async (request) => {
    await expect(
      rejectUnusableEmail(request('someone@euploading.com'), { env: STAGING, receivesMail: unknown })
    ).rejects.toMatchObject({
      status: 'BAD_REQUEST',
      body: { code: 'EMAIL_DOMAIN_DISPOSABLE', message: EMAIL_REFUSALS.EMAIL_DOMAIN_DISPOSABLE },
    });
  });

  it('allows a domain the staging switch names, skipping the DNS check too', async () => {
    const testDomains = testEmailDomains('euploading.com', 'staging');
    await expect(
      rejectUnusableEmail(signUp('aa-verify-1@euploading.com'), { env: STAGING, testDomains, receivesMail: noMail })
    ).resolves.toBeUndefined();
  });

  it('refuses that same domain on live, where the switch is ignored', async () => {
    const testDomains = testEmailDomains('euploading.com', 'production');
    await expect(
      rejectUnusableEmail(signUp('aa-verify-1@euploading.com'), { env: LIVE, testDomains, receivesMail: unknown })
    ).rejects.toMatchObject({ body: { code: 'EMAIL_DOMAIN_DISPOSABLE' } });
  });

  it('refuses a sign-up whose domain receives no mail, on staging and live', async () => {
    for (const env of [STAGING, LIVE]) {
      await expect(
        rejectUnusableEmail(signUp('someone@gmial.example'), { env, receivesMail: noMail })
      ).rejects.toMatchObject({
        status: 'BAD_REQUEST',
        body: { code: 'EMAIL_DOMAIN_NO_MAIL', message: EMAIL_REFUSALS.EMAIL_DOMAIN_NO_MAIL },
      });
    }
  });

  it('allows the sign-up when DNS cannot say', async () => {
    await expect(
      rejectUnusableEmail(signUp('someone@gmail.com'), { env: LIVE, receivesMail: unknown })
    ).resolves.toBeUndefined();
  });

  it('skips the DNS check in local and CI runs, which sign up with example.com', async () => {
    const receivesMail = jest.fn(async () => 'no' as const);
    await expect(
      rejectUnusableEmail(signUp('someone@example.com'), { env: LOCAL, receivesMail })
    ).resolves.toBeUndefined();
    expect(receivesMail).not.toHaveBeenCalled();
  });

  it('checks DNS at sign-up only, not at resend', async () => {
    const receivesMail = jest.fn(async () => 'no' as const);
    await expect(
      rejectUnusableEmail(resend('someone@gmail.com'), { env: LIVE, receivesMail })
    ).resolves.toBeUndefined();
    expect(receivesMail).not.toHaveBeenCalled();
  });

  it('refuses a domain longer than any real one, before any lookup', async () => {
    const receivesMail = jest.fn(async () => 'yes' as const);
    await expect(
      rejectUnusableEmail(signUp(`a@${'a.'.repeat(200)}gmail.com`), { env: LIVE, receivesMail })
    ).rejects.toMatchObject({ body: { code: 'EMAIL_DOMAIN_NO_MAIL' } });
    expect(receivesMail).not.toHaveBeenCalled();
  });

  it('looks at no other path, and leaves a missing address to better-auth', async () => {
    await expect(
      rejectUnusableEmail({ path: '/sign-in/email', body: { email: 'a@euploading.com' } }, { env: LIVE })
    ).resolves.toBeUndefined();
    await expect(
      rejectUnusableEmail({ path: '/sign-up/email', body: { email: ['a@euploading.com'] } }, { env: LIVE })
    ).resolves.toBeUndefined();
  });
});

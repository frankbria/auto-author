# Sign-up email limits

Every sign-up and every "resend the link" sends a verification email from our sending domain. These limits keep anyone from spending that domain's reputation on addresses that never asked for mail. They live in the frontend's better-auth setup and store nothing.

## What is refused

| Request | Limit | What the person sees |
|---|---|---|
| Sign-up (`/api/auth/sign-up/email`) | 5 an hour per IP | "Too many attempts. Please try again later" |
| Resend (`/api/auth/send-verification-email`, also used by the sign-in page for an unverified account) | 3 an hour per IP | "Too many requests. Please try again later." |
| Resend, per address | 3 links a day per address, from any IP | nothing different: the extra link just isn't sent (see below) |
| Sign-up or resend from a throwaway-mail domain | always | "This email service gives out temporary addresses…" |
| Sign-up from a domain with no mail (no MX, A or AAAA record, or a null MX) | always, on staging and live | "That email domain doesn't receive mail…" |

- **IP limits** are better-auth's own limiter (`rateLimit.customRules`, `frontend/src/lib/auth-rate-limit.ts`). It counts per client IP (from nginx's `X-Real-IP`, see `auth-ip.ts`) and path, and a window runs from the last request it let through. It is on wherever `NODE_ENV` is `production` (staging and live), off under `next dev`.
- **The per-address cap** (`takeResend`, same file) works where the email is sent, in `auth.ts`'s `sendVerificationEmail`. It counts the links sent for resends by a hash of the address, lowercased, without any `+tag` and, at Gmail, without dots and with googlemail.com read as gmail.com, so a single inbox can't be flooded through many IPs.
  - It checks and counts in one synchronous step, so a burst of concurrent resends can't all slip under it.
  - Over the cap, the link is skipped silently and a warning is logged. better-auth answers every resend the same, whether or not the address has an account. A refusal would tell a stranger which addresses have an unverified account.
  - The email sent at sign-up isn't counted, and asking for an address with no unverified account sends nothing, so it uses none of the owner's resends.
  - A send that fails (the provider is down) gives its resend back.
- **Both are in memory**, which is right for the one frontend container we run. A restart clears them. A second instance would need `rateLimit.storage: "database"` and a shared store for the cap.
- **Throwaway domains** come from the public [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains) blocklist (CC0), copied at one commit into `frontend/src/lib/disposable-email-domains.ts`. A subdomain of a listed domain is refused too. Auto Music Studio plans to use the same list. To refresh it, run `python3 scripts/update_disposable_email_domains.py <commit sha>` and open a PR.
- **The mail check** (`domainReceivesMail`, `auth-email-domain.ts`) looks up the domain in DNS: never the address, and only at sign-up. A slow or failed lookup (1.5 s per query, 3 s in all) lets the sign-up through. It runs only where real users are. Local and CI runs sign up with `example.com`, whose null MX would refuse them.

No CAPTCHA and no outside service sees the visitor.

## The staging switch: `AUTH_TEST_EMAIL_DOMAINS`

Our own staging checks sign up with throwaway addresses on purpose: `email-verification.spec.ts` reads its email in a mail.tm inbox. Staging's `/opt/auto-author/.env` lets named domains through:

```
AUTH_TEST_EMAIL_DOMAINS=euploading.com
```

The value is comma-separated domains, with case and spaces ignored. A named domain skips the throwaway and mail checks, but not the rate limits. Restart the frontend container after changing it.

- mail.tm's domain changes now and then. When it does, the spec fails with "Staging refused mail.tm's domain … add it to AUTH_TEST_EMAIL_DOMAINS". Add the new domain.
- **Never on live.** `docker-compose.production.yml` sets it to empty whatever the `.env` holds. The production image also ignores it, because it is built with `NEXT_PUBLIC_ENVIRONMENT=production`.

## Emails per staging run

`email-verification.spec.ts` is the only staging E2E spec that signs up. Every other spec signs in as the standing test user, and a verified sign-in sends nothing. So one full staging E2E run sends **one** verification email. The manual `staging-billing-check.yml` sends one more, to a `resend.dev` test address.

Browser checks done by hand on staging or live send one email per sign-up. They are now held to the IP limit above. On live they need a real, lasting address, because throwaway domains are refused there.

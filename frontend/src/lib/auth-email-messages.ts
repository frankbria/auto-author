/**
 * What a person reads when the server refuses an address. Shared by
 * the server checks (auth-email-domain.ts) and the pages,
 * which match on the error code and show these words.
 */
export const EMAIL_REFUSALS = {
  EMAIL_DOMAIN_DISPOSABLE:
    "This email service gives out temporary addresses. Please use an address you'll keep, so you can always get back into your account.",
  EMAIL_DOMAIN_NO_MAIL: "That email domain doesn't receive mail. Please check the address for typos.",
} as const;

export type EmailRefusalCode = keyof typeof EMAIL_REFUSALS;

/** The words for a refusal code the server sent, or undefined for any other error. */
export function emailRefusalMessage(code: string | undefined): string | undefined {
  return code && Object.hasOwn(EMAIL_REFUSALS, code) ? EMAIL_REFUSALS[code as EmailRefusalCode] : undefined;
}

import { rejectWeakPassword } from "./auth-password-policy";
import { rejectUnusableEmail } from "./auth-email-domain";
import { capResendsPerAddress } from "./auth-rate-limit";

/**
 * Runs before every better-auth request, after its IP rate limiter. Each check
 * looks only at the paths it names and throws a better-auth APIError to refuse.
 * The address checks come before the resend count, so a refused address uses
 * none of its resends.
 */
export async function beforeAuthRequest(ctx: { path?: string; body?: unknown }) {
  await rejectWeakPassword(ctx); // #794
  await rejectUnusableEmail(ctx);
  capResendsPerAddress(ctx);
}

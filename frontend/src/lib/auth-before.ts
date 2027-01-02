import { rejectWeakPassword } from "./auth-password-policy";
import { rejectUnusableEmail } from "./auth-email-domain";
import { rejectAppSchemeRedirect } from "./auth-mobile";

/**
 * Runs before every better-auth request, after its IP rate limiter. Each check
 * looks only at the paths it names and throws a better-auth APIError to refuse.
 * The per-address resend cap is applied where the email is sent (auth.ts).
 */
export async function beforeAuthRequest(ctx: { path?: string; body?: unknown; query?: unknown }) {
  await rejectAppSchemeRedirect(ctx); // the phone app's scheme is trusted, never a redirect target
  await rejectWeakPassword(ctx); // #794
  await rejectUnusableEmail(ctx);
}

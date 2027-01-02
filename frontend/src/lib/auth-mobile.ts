import { APIError } from "better-auth/api";

/**
 * Sign-in from the Auto Author phone app (mobile/), through better-auth's Expo
 * plugin. The app sends its scheme as `expo-origin` on a request with no
 * Origin header; the plugin copies it into Origin, and better-auth's origin
 * check accepts it because it is listed here. A browser always sends Origin,
 * so web sign-in is untouched.
 */

/** The app's URL scheme; `scheme` in mobile/app.config.ts must match. */
export const MOBILE_APP_SCHEME = "autoauthor";

/** Added to better-auth's trusted origins, next to its base URL. */
export const MOBILE_TRUSTED_ORIGINS = [`${MOBILE_APP_SCHEME}://`];

/**
 * Fields better-auth reads as "where to send the person next". On a verify-email
 * or callback redirect to a trusted non-web scheme, the Expo plugin appends the
 * Set-Cookie header to that address, so a link crafted to return to the app's
 * scheme would hand the session to whichever app answers it (on Android, any
 * app can claim a scheme). The phone app never sends one of these, so each is
 * refused when it names the scheme.
 */
const REDIRECT_FIELDS = ["callbackURL", "newUserCallbackURL", "errorCallbackURL", "redirectTo"];

const APP_SCHEME_PREFIX = `${MOBILE_APP_SCHEME}:`;

function namesAppScheme(fields: unknown): boolean {
  if (!fields || typeof fields !== "object") return false;
  const record = fields as Record<string, unknown>;
  return REDIRECT_FIELDS.some((key) => {
    const value = record[key];
    return typeof value === "string" && value.trim().toLowerCase().startsWith(APP_SCHEME_PREFIX);
  });
}

export async function rejectAppSchemeRedirect(ctx: { body?: unknown; query?: unknown }) {
  if (namesAppScheme(ctx.body) || namesAppScheme(ctx.query)) {
    throw new APIError("BAD_REQUEST", { message: "Invalid redirect address" });
  }
}

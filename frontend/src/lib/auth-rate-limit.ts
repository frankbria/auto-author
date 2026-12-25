import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";

import { EMAIL_REFUSALS } from "./auth-email-messages";

/**
 * Limits on the two requests that send a verification email, so nobody can
 * spend our sending reputation on addresses that never asked for mail.
 *
 * better-auth's limiter counts per client IP and path. Its windows run from the
 * last request it allowed: once `max` is reached, the next one is let through
 * only `window` seconds after the last success. The defaults it replaces here
 * are 3 per 10s for sign-up and 3 per 60s for resends.
 *
 * Storage is better-auth's in-memory default, and the per-address cap below is
 * in memory too: right for the one frontend instance we run, and nothing is
 * written to the database. A restart clears both. A second instance would need
 * `storage: "database"` (and a shared store for the cap) to keep counting
 * across instances.
 */
export const RATE_LIMIT = {
  customRules: {
    "/sign-up/email": { window: 60 * 60, max: 5 },
    "/send-verification-email": { window: 60 * 60, max: 3 },
  },
};

export const RESENDS_PER_ADDRESS = 3;
const ADDRESS_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED_ADDRESSES = 10_000;

/** Send times by address hash. Hashed so the addresses themselves never sit in memory here. */
const sends = new Map<string, number[]>();

/**
 * One key per inbox: lowercased, and without a "+tag", since a+1@ and a+2@
 * reach the same inbox at most providers. Merging a few that don't only makes
 * the cap stricter.
 */
const keyFor = (email: string) =>
  createHash("sha256")
    .update(email.trim().toLowerCase().replace(/\+[^@]*(?=@[^@]*$)/, ""))
    .digest("hex");

const recentSends = (key: string, now: number) =>
  (sends.get(key) ?? []).filter((t) => now - t < ADDRESS_WINDOW_MS);

/**
 * Before a resend: refuses once the address has had its links for the day,
 * whatever IPs ask, so one inbox can't be flooded through many IPs. Counts only
 * links actually sent (`recordResend`), so asking for an address with no
 * unverified account uses none of its owner's resends.
 */
export function capResendsPerAddress(ctx: { path?: string; body?: unknown }, now = Date.now()) {
  if (ctx.path !== "/send-verification-email") return;
  const email = (ctx.body as Record<string, unknown> | undefined)?.email;
  if (typeof email !== "string" || !email.trim()) return;

  if (recentSends(keyFor(email), now).length >= RESENDS_PER_ADDRESS) {
    throw new APIError("TOO_MANY_REQUESTS", {
      message: EMAIL_REFUSALS.VERIFICATION_EMAIL_DAILY_LIMIT,
      code: "VERIFICATION_EMAIL_DAILY_LIMIT",
    });
  }
}

/**
 * Called as a verification email goes out. Counts it when it answers a resend,
 * not a sign-up: `request` is the request that caused it (absent for a
 * server-side call, which isn't a resend).
 */
export function recordResend(email: string, request: Request | undefined, now = Date.now()) {
  if (!request || !new URL(request.url).pathname.endsWith("/send-verification-email")) return;
  const key = keyFor(email);
  const recent = recentSends(key, now);
  sends.delete(key); // re-inserted last, so the oldest-used entries are first in line to go
  sends.set(key, [...recent, now]);
  if (sends.size > MAX_TRACKED_ADDRESSES) {
    sends.delete(sends.keys().next().value!);
  }
}

/** For tests: forget every count. */
export function resetResendCounts() {
  sends.clear();
}

import { createHash } from "node:crypto";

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

/** Providers that ignore dots in the local part: f.irst@ and first@ are one inbox. */
const DOTLESS = new Set(["gmail.com", "googlemail.com"]);

/**
 * One key per inbox: lowercased, without a "+tag" (a+1@ and a+2@ reach the
 * same inbox at most providers), and without dots at Gmail. Merging a few that
 * are really different only makes the cap stricter.
 */
export function inboxKey(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at < 0) return address;
  let domain = address.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com"; // the same inboxes
  let local = address.slice(0, at).replace(/\+.*$/, "");
  if (DOTLESS.has(domain)) local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

const keyFor = (email: string) => createHash("sha256").update(inboxKey(email)).digest("hex");

const recentSends = (key: string, now: number) =>
  (sends.get(key) ?? []).filter((t) => now - t < ADDRESS_WINDOW_MS);

/**
 * Takes one of the address's resends as its verification email goes out:
 * check and count in one synchronous step, so concurrent resends can't all
 * slip under the cap. Returns null when the email isn't a resend (`request` is
 * the request that caused it: a sign-up, or absent for a server-side call),
 * "capped" when the address has had its links for the day, else a function
 * that gives the resend back if the send fails.
 *
 * A capped resend is skipped silently. better-auth answers every resend the
 * same, account or not, and a refusal here would tell a stranger which
 * addresses have an unverified account.
 */
export function takeResend(
  email: string,
  request: Request | undefined,
  now = Date.now()
): null | "capped" | (() => void) {
  if (!request || !new URL(request.url).pathname.endsWith("/send-verification-email")) return null;
  const key = keyFor(email);
  const recent = recentSends(key, now);
  if (recent.length >= RESENDS_PER_ADDRESS) return "capped";
  sends.delete(key); // re-inserted last, so the oldest-used entries are first in line to go
  sends.set(key, [...recent, now]);
  if (sends.size > MAX_TRACKED_ADDRESSES) {
    sends.delete(sends.keys().next().value!);
  }
  let givenBack = false;
  return () => {
    // Exactly this one: concurrent resends can share a millisecond.
    if (givenBack) return;
    givenBack = true;
    const times = sends.get(key) ?? [];
    const i = times.indexOf(now);
    if (i < 0) return;
    const left = [...times.slice(0, i), ...times.slice(i + 1)];
    if (left.length) sends.set(key, left);
    else sends.delete(key);
  };
}

/** For tests: forget every count. */
export function resetResendCounts() {
  sends.clear();
}

import { Resolver } from "node:dns/promises";
import { APIError } from "better-auth/api";

import { DISPOSABLE_EMAIL_DOMAINS } from "./disposable-email-domains";
import { EMAIL_REFUSALS } from "./auth-email-messages";
import { isDeployedEnv } from "./deployed-env";

/**
 * Refuses sign-up addresses that can't be a lasting inbox: a throwaway-mail
 * domain, or a domain that receives no mail at all. Each one still costs a
 * verification email from the shared sending domain, and its account can never
 * be recovered by its owner.
 *
 * Nothing is stored and nothing leaves the server but a DNS lookup of the
 * domain (never the address).
 */

/** The better-auth paths that send a verification email, with the body field naming the address. */
const SENDS_VERIFICATION = new Set(["/sign-up/email", "/send-verification-email"]);

const disposable = new Set(DISPOSABLE_EMAIL_DOMAINS.split("\n"));

/** The part after the last @, lowercased, with no trailing dot; "" when there is none. */
export function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
}

/** The longest a domain name can be (RFC 1035); longer is no real address. */
const MAX_DOMAIN_LENGTH = 253;

/**
 * True for a listed domain or any subdomain of one (mail.x.example under
 * x.example). Linear in the domain's length, and bounded: each suffix is a
 * slice at the next dot, so a domain of thousands of labels costs no more than
 * its characters.
 */
export function isDisposableDomain(domain: string): boolean {
  if (domain.length > MAX_DOMAIN_LENGTH) return false;
  for (let at = 0; at !== -1; at = domain.indexOf(".", at) + 1 || -1) {
    const suffix = domain.slice(at);
    if (!suffix.includes(".")) return false;
    if (disposable.has(suffix)) return true;
  }
  return false;
}

/**
 * Domains our own staging checks sign up with on purpose (a mail.tm inbox, for
 * one), from `AUTH_TEST_EMAIL_DOMAINS`, comma-separated. Set only in staging's
 * .env. A production image ignores it whatever the box's .env says, so a
 * copied .env can't open live to throwaway addresses: Next writes the
 * build's NEXT_PUBLIC_ENVIRONMENT into the code where it is named in full, as
 * in the default below, and the production image is built with "production".
 */
export function testEmailDomains(
  raw = process.env.AUTH_TEST_EMAIL_DOMAINS,
  environment = process.env.NEXT_PUBLIC_ENVIRONMENT
): Set<string> {
  if ((environment ?? "").toLowerCase() === "production") return new Set();
  return new Set(
    (raw ?? "")
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
  );
}

type MailLookup = Pick<Resolver, "resolveMx" | "resolve4" | "resolve6">;

/** Answers that mean the name has no such record; any other DNS error says nothing. */
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND"]);

const DNS_TIMEOUT_MS = 1500;
const OVERALL_TIMEOUT_MS = 3000;

async function has(lookup: () => Promise<unknown[]>): Promise<boolean> {
  try {
    return (await lookup()).length > 0;
  } catch (error) {
    if (NO_RECORD.has((error as { code?: string }).code ?? "")) return false;
    throw error;
  }
}

/**
 * Whether a domain can receive mail: "yes" for an MX record (or, with none, an
 * A or AAAA record, which mail falls back to); "no" when DNS says it has none,
 * or a "null MX" (RFC 7505) says it accepts no mail; "unknown" when DNS itself
 * failed or was slow, which must never cost a real person their sign-up.
 */
export async function domainReceivesMail(
  domain: string,
  resolver: MailLookup = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 }),
  timeoutMs = OVERALL_TIMEOUT_MS
): Promise<"yes" | "no" | "unknown"> {
  const lookup = async (): Promise<"yes" | "no"> => {
    try {
      const mx = await resolver.resolveMx(domain);
      if (mx.length > 0) return mx.some((r) => r.exchange && r.exchange !== ".") ? "yes" : "no";
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (code === "ENOTFOUND") return "no"; // the domain doesn't exist
      if (code !== "ENODATA") throw error;
    }
    if (await has(() => resolver.resolve4(domain))) return "yes";
    return (await has(() => resolver.resolve6(domain))) ? "yes" : "no";
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"unknown">((resolve) => {
    timer = setTimeout(() => resolve("unknown"), timeoutMs);
  });
  try {
    return await Promise.race([lookup().catch(() => "unknown" as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

interface Options {
  env?: NodeJS.ProcessEnv;
  testDomains?: Set<string>;
  receivesMail?: (domain: string) => Promise<"yes" | "no" | "unknown">;
}

/**
 * Runs before every better-auth request. Refuses a throwaway domain at sign-up
 * and at resend, and a domain with no mail at sign-up. The DNS check runs only
 * where real users are (staging and live): local and CI test runs sign up with
 * example.com addresses, whose null MX would refuse them.
 */
export async function rejectUnusableEmail(
  ctx: { path?: string; body?: unknown },
  { env = process.env, testDomains = testEmailDomains(), receivesMail = domainReceivesMail }: Options = {}
) {
  const path = ctx.path ?? "";
  if (!SENDS_VERIFICATION.has(path)) return;
  const email = (ctx.body as Record<string, unknown> | undefined)?.email;
  if (typeof email !== "string") return; // better-auth's own validation answers this
  const domain = emailDomain(email);
  if (!domain || testDomains.has(domain)) return;
  if (domain.length > MAX_DOMAIN_LENGTH) {
    throw new APIError("BAD_REQUEST", {
      message: EMAIL_REFUSALS.EMAIL_DOMAIN_NO_MAIL,
      code: "EMAIL_DOMAIN_NO_MAIL",
    });
  }

  if (isDisposableDomain(domain)) {
    throw new APIError("BAD_REQUEST", {
      message: EMAIL_REFUSALS.EMAIL_DOMAIN_DISPOSABLE,
      code: "EMAIL_DOMAIN_DISPOSABLE",
    });
  }
  if (path === "/sign-up/email" && isDeployedEnv(env) && (await receivesMail(domain)) === "no") {
    throw new APIError("BAD_REQUEST", {
      message: EMAIL_REFUSALS.EMAIL_DOMAIN_NO_MAIL,
      code: "EMAIL_DOMAIN_NO_MAIL",
    });
  }
}

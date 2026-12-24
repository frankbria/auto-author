import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { useRouter, useSearchParams } from "next/navigation";
import SignInPage from "@/app/auth/sign-in/page";
// auth-client is the real module; better-auth/react is moduleNameMapper'd to
// src/__mocks__/better-auth-react.ts, so signIn.email is already a jest.fn.
import { authClient } from "@/lib/auth-client";

jest.mock("next/navigation", () => ({
  useRouter: jest.fn(),
  useSearchParams: jest.fn(),
}));

const mockSignInEmail = authClient.signIn.email as unknown as jest.Mock;
const mockSendVerificationEmail =
  authClient.sendVerificationEmail as unknown as jest.Mock;

function setup(redirectParam: string | null) {
  (useSearchParams as jest.Mock).mockReturnValue(
    new URLSearchParams(redirectParam === null ? "" : { redirect: redirectParam })
  );
  const push = jest.fn();
  (useRouter as jest.Mock).mockReturnValue({ push });
  render(<SignInPage />);
  return { push };
}

async function signIn() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/email/i), "test@example.com");
  // Dummy credential kept under 8 chars so the pre-commit secrets pattern
  // (password + 8+-char quoted string) can't false-positive on it.
  await user.type(screen.getByLabelText(/^password$/i), "pw1234");
  await user.click(screen.getByRole("button", { name: /sign in/i }));
}

describe("SignInPage redirect handling", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSignInEmail.mockResolvedValue({ data: { user: {} }, error: null });
  });

  it("redirects to /dashboard when no redirect param is present", async () => {
    const { push } = setup(null);
    await signIn();
    expect(push).toHaveBeenCalledWith("/dashboard");
  });

  it("follows a safe same-origin relative redirect", async () => {
    const { push } = setup("/dashboard/books/1");
    await signIn();
    expect(push).toHaveBeenCalledWith("/dashboard/books/1");
  });

  it("falls back to /dashboard for an absolute external redirect", async () => {
    const { push } = setup("https://evil.com");
    await signIn();
    expect(push).toHaveBeenCalledWith("/dashboard");
  });

  it("falls back to /dashboard for a protocol-relative redirect", async () => {
    const { push } = setup("//evil.com");
    await signIn();
    expect(push).toHaveBeenCalledWith("/dashboard");
  });

  it("falls back to /dashboard for a javascript: redirect", async () => {
    const { push } = setup("javascript:alert(1)");
    await signIn();
    expect(push).toHaveBeenCalledWith("/dashboard");
  });

  // #969 demo: a callbackURL on sign-in makes better-auth answer redirect:true,
  // and its client redirectPlugin then reloads the whole page. The mocked client
  // runs no plugins, so what is pinned is the cause: no callbackURL is sent.
  it("signs in with a client-side transition, sending no callbackURL", async () => {
    const { push } = setup("/dashboard/books/1");
    await signIn();
    expect(mockSignInEmail).toHaveBeenCalledWith({
      email: "test@example.com",
      password: "pw1234",
    });
    expect(push).toHaveBeenCalledWith("/dashboard/books/1");
  });

  it("does not navigate at all when sign-in fails", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { message: "Invalid credentials" },
    });
    const { push } = setup("/dashboard/books/1");
    await signIn();
    expect(mockSignInEmail).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("SignInPage error and 2FA handling (#198)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("tells an unverified account to use the link it was just sent (#792)", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified", status: 403 },
    });
    const { push } = setup(null);
    await signIn();
    expect(
      await screen.findByText(/verify your email address.*sent you a new link/i)
    ).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  // #969: the server no longer mails on a refused sign-in (sendOnSignIn: false);
  // the page sends the one link, aimed at the sanitized destination.
  it("sends exactly one verification link toward the destination when refused as unverified", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified", status: 403 },
    });
    setup("/dashboard/books/1");
    await signIn();
    await screen.findByText(/verify your email address/i);
    expect(mockSendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(mockSendVerificationEmail).toHaveBeenCalledWith({
      email: "test@example.com",
      callbackURL: "/auth/verify-email?next=%2Fdashboard%2Fbooks%2F1",
    });
  });

  it("never points that link off-site", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified", status: 403 },
    });
    setup("https://evil.com");
    await signIn();
    await screen.findByText(/verify your email address/i);
    expect(mockSendVerificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ callbackURL: "/auth/verify-email?next=%2Fdashboard" })
    );
  });

  it("says so when the new link could not be sent", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified", status: 403 },
    });
    mockSendVerificationEmail.mockResolvedValueOnce({
      data: null,
      error: { status: 429, message: "Too many requests" },
    });
    setup(null);
    await signIn();
    expect(
      await screen.findByText(/could not send a new link/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/sent you a new link/i)).not.toBeInTheDocument();
  });

  it("says when the address has had its links for the day", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified", status: 403 },
    });
    mockSendVerificationEmail.mockResolvedValueOnce({
      data: null,
      error: { status: 429, code: "VERIFICATION_EMAIL_DAILY_LIMIT", message: "x" },
    });
    setup(null);
    await signIn();
    expect(await screen.findByText(/check your spam folder, or try again tomorrow/i)).toBeInTheDocument();
    expect(screen.getByText(/verify your email address to sign in/i)).toBeInTheDocument();
  });

  it("sends no verification link for any other refusal", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { message: "Invalid credentials" },
    });
    setup(null);
    await signIn();
    await screen.findByText("Email or password is incorrect");
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it("renders the mapped user-friendly message when credentials are rejected", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { message: "Invalid credentials" },
    });
    setup(null);
    await signIn();
    expect(
      await screen.findByText("Email or password is incorrect")
    ).toBeInTheDocument();
  });

  it("shows a generic message (never the raw backend text) for an unmatched error (#215)", async () => {
    mockSignInEmail.mockResolvedValue({
      data: null,
      error: { message: "Backend raised an unexpected 500 at layer xyz" },
    });
    setup(null);
    await signIn();
    expect(
      await screen.findByText("Failed to sign in. Please try again")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Backend raised|layer xyz/i)).not.toBeInTheDocument();
  });

  it("returns early on twoFactorRedirect: no navigation, no error (2FA race guard, #64)", async () => {
    // A 2FA-enabled account resolves with a twoFactorRedirect flag instead of
    // a session; the twoFactorClient plugin owns the /auth/verify-2fa
    // navigation, so the page must NOT race it with router.push(redirect).
    mockSignInEmail.mockResolvedValue({
      data: { twoFactorRedirect: true },
      error: null,
    });
    const { push } = setup("/dashboard/books/1");
    await signIn();
    expect(mockSignInEmail).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("stashes the sanitized redirect for the verify-2fa page on twoFactorRedirect (#237)", async () => {
    // The 2FA flow navigates away via the twoFactorClient plugin, losing the
    // ?redirect deep-link. The sign-in page persists it to sessionStorage so
    // the verify-2fa page can honor it after verification.
    sessionStorage.clear();
    mockSignInEmail.mockResolvedValue({
      data: { twoFactorRedirect: true },
      error: null,
    });
    setup("/dashboard/books/1");
    await signIn();
    expect(sessionStorage.getItem("auth:postVerifyRedirect")).toBe(
      "/dashboard/books/1"
    );
  });

  it("overwrites a stale stash when a fresh 2FA sign-in has no deep-link (#237)", async () => {
    // A prior abandoned 2FA attempt in the same tab may have left a stale
    // deep-link. A new sign-in with no ?redirect must not inherit it — the
    // default /dashboard target overwrites the stash rather than skipping it.
    sessionStorage.setItem("auth:postVerifyRedirect", "/dashboard/books/1");
    mockSignInEmail.mockResolvedValue({
      data: { twoFactorRedirect: true },
      error: null,
    });
    setup(null);
    await signIn();
    expect(sessionStorage.getItem("auth:postVerifyRedirect")).toBe("/dashboard");
  });
});

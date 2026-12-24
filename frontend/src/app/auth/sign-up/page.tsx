"use client";

import { useState, useSyncExternalStore } from "react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ResendVerificationButton } from "@/components/auth/ResendVerificationButton";
import { verificationCallbackURL } from "@/lib/verify-email";
import { emailRefusalMessage } from "@/lib/auth-email-messages";
import {
  PasswordRequirements,
  isPasswordValid,
} from "@/components/auth/PasswordRequirements";
import { HugeiconsIcon } from "@hugeicons/react";
import { ViewIcon, ViewOffIcon, Alert02Icon } from "@hugeicons/core-free-icons";
import Link from "next/link";

/**
 * Maps error messages to user-friendly text
 */
function getErrorMessage(error: { message?: string; code?: string } | null): string {
  if (!error) return "";

  // A throwaway or mail-less address: the server's own words say what to do.
  const refusal = emailRefusalMessage(error.code);
  if (refusal) return refusal;

  const message = error.message?.toLowerCase() || "";
  const code = error.code?.toLowerCase() || "";

  // No "account already exists" case: with requireEmailVerification, better-auth
  // answers a duplicate sign-up with the same generic success as a new one (#969).
  if (
    message.includes("invalid email") ||
    message.includes("email format") ||
    code.includes("invalid_email")
  ) {
    return "Please enter a valid email address";
  }

  if (
    message.includes("password") &&
    (message.includes("weak") || message.includes("requirements"))
  ) {
    return "Password does not meet security requirements";
  }

  if (
    message.includes("rate") ||
    message.includes("limit") ||
    message.includes("too many") ||
    code.includes("rate_limit")
  ) {
    return "Too many attempts. Please try again later";
  }

  if (
    message.includes("network") ||
    message.includes("fetch") ||
    message.includes("connection")
  ) {
    return "Connection error. Please check your internet";
  }

  // Unmatched: show a safe generic message, never the raw backend text (#215).
  return "Unable to create account. Please try again later";
}

// The page wears the marketing palette (see auth/layout.tsx): the brand's link,
// and a focus ring at full strength, since half of this one is under 3:1.
const LINK = "font-semibold text-cta-deep underline underline-offset-4";
const FIELD = "focus-visible:ring-ring";
const INVALID_FIELD = "border-destructive focus-visible:ring-destructive";

// Marks "Check your email" in the URL, so a reload returns to it. It says nothing
// about who signed up: the address is never put in the URL or stored.
const CHECK_EMAIL = "#check-email";
function onHashChange(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

/** Centres both views of this page under the header. */
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      {children}
    </div>
  );
}

export default function SignUpPage() {

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Set once the account exists: there is no session until the link is opened (#792).
  const [sentTo, setSentTo] = useState("");
  // After a reload the address is gone, but the next step is still the email (#1409).
  const awaitingEmail = useSyncExternalStore(
    onHashChange,
    () => window.location.hash === CHECK_EMAIL,
    () => false
  );

  // Email validation
  const isEmailValid = email === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const emailTouched = email.length > 0;

  // Password match validation
  const passwordsMatch = password === confirmPassword || confirmPassword === "";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    // Validate email format
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Please enter a valid email address");
      return;
    }

    // Validate passwords match
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    // Validate password requirements using the component's validation
    if (!isPasswordValid(password)) {
      setError("Password does not meet all requirements");
      return;
    }

    setLoading(true);

    try {
      const { data, error: signUpError } = await authClient.signUp.email({
        email,
        password,
        name,
        // Where the emailed link lands: it reads ?error=, then goes on (#969).
        callbackURL: verificationCallbackURL("/dashboard"),
      });

      if (signUpError) {
        setError(getErrorMessage(signUpError));
        return;
      }

      setSentTo(email);
      window.history.replaceState(window.history.state, "", CHECK_EMAIL);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes("network") || err.message.includes("fetch")) {
          setError("Connection error. Please check your internet");
        } else {
          setError("Unable to create account. Please try again later");
        }
      } else {
        setError("An unexpected error occurred");
      }
    } finally {
      setLoading(false);
    }
  }

  function startAgain() {
    setSentTo("");
    window.location.hash = "";
  }

  if (sentTo || awaitingEmail) {
    return (
      <Shell>
        <Card className="w-full max-w-md rounded-3xl">
          <CardHeader>
            <CardTitle className="text-2xl font-extrabold">
              <h1>Check your email</h1>
            </CardTitle>
            <CardDescription>
              We sent a verification link to{" "}
              {sentTo ? <strong>{sentTo}</strong> : "the address you signed up with"}. Open it to
              finish creating your account. The link expires in one hour.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {sentTo ? (
              <>
                <p className="text-sm text-muted-foreground">
                  No email? Check your spam folder, or send a new link.
                </p>
                <ResendVerificationButton
                  email={sentTo}
                  callbackURL={verificationCallbackURL("/dashboard")}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                No email? Check your spam folder, or{" "}
                <Link href="/auth/sign-in" className={LINK}>
                  sign in
                </Link>{" "}
                and we&apos;ll send a new link.
              </p>
            )}
            <button type="button" onClick={startAgain} className={`text-sm ${LINK} max-md:min-h-11`}>
              Use a different address
            </button>
          </CardContent>
        </Card>
      </Shell>
    );
  }

  return (
    <Shell>
      <Card className="w-full max-w-md rounded-3xl">
        <CardHeader>
          <CardTitle className="text-2xl font-extrabold">
            <h1>Start your free trial</h1>
          </CardTitle>
          <CardDescription className="space-y-2">
            <p>Take one chapter from questions to draft. No card needed.</p>
            <p>
              Next, we&apos;ll email you a link to confirm your address. Open it to
              get started.
            </p>
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <HugeiconsIcon icon={Alert02Icon} size={16} />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                type="text"
                autoComplete="name"
                className={FIELD}
                placeholder="John Doe"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                disabled={loading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                disabled={loading}
                className={
                  emailTouched && !isEmailValid ? INVALID_FIELD : FIELD
                }
              />
              {emailTouched && !isEmailValid && (
                <p className="text-sm text-destructive">
                  Please enter a valid email address
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  disabled={loading}
                  className={`pr-10 max-md:pr-14 ${FIELD}`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center justify-center text-muted-foreground hover:text-foreground max-md:min-h-11 max-md:min-w-11"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <HugeiconsIcon icon={ViewOffIcon} size={16} />
                  ) : (
                    <HugeiconsIcon icon={ViewIcon} size={16} />
                  )}
                </button>
              </div>
              <PasswordRequirements password={password} showStrength />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirmPassword">Confirm Password</Label>
              <div className="relative">
                <Input
                  id="confirmPassword"
                  type={showConfirmPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  disabled={loading}
                  className={`pr-10 max-md:pr-14 ${
                    !passwordsMatch ? INVALID_FIELD : FIELD
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center justify-center text-muted-foreground hover:text-foreground max-md:min-h-11 max-md:min-w-11"
                  aria-label={
                    showConfirmPassword ? "Hide password" : "Show password"
                  }
                >
                  {showConfirmPassword ? (
                    <HugeiconsIcon icon={ViewOffIcon} size={16} />
                  ) : (
                    <HugeiconsIcon icon={ViewIcon} size={16} />
                  )}
                </button>
              </div>
              {!passwordsMatch && (
                <p className="text-sm text-destructive">Passwords do not match</p>
              )}
            </div>
          </CardContent>
          <CardFooter className="flex flex-col space-y-4 pt-4">
            {/* #335: legal docs must be reachable from the sign-up flow.
                #789: above the button, so it is read before the account exists. */}
            <p className="text-xs text-center text-muted-foreground">
              By creating an account, you agree to our{" "}
              <Link
                href="/terms"
                className={LINK}
              >
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link
                href="/privacy"
                className={LINK}
              >
                Privacy Policy
              </Link>
              .
            </p>
            <Button
              type="submit"
              busy={loading}
              className="h-11 w-full rounded-full bg-cta font-bold text-white hover:bg-cta-deep focus-visible:ring-ring focus-visible:ring-offset-2"
              disabled={loading || !isPasswordValid(password) || !passwordsMatch}
            >
              {loading ? "Creating account..." : "Sign Up"}
            </Button>
            <p className="text-sm text-center text-muted-foreground">
              Already have an account?{" "}
              <Link
                href="/auth/sign-in"
                className={LINK}
              >
                Sign in
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </Shell>
  );
}

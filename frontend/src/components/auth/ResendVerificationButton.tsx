"use client";

import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { emailRefusalMessage } from "@/lib/auth-email-messages";

// The server allows 3 resends an hour per IP and 3 a day per address
// (auth-rate-limit.ts, rate limiting on in production); this keeps a user
// from spending them all in one burst of clicks.
const COOLDOWN_MS = 60_000;

/** Sends another verification link to an address the page already knows (#969). */
export function ResendVerificationButton({
  email,
  callbackURL,
}: {
  email: string;
  callbackURL: string;
}) {
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!cooldownUntil) return;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= cooldownUntil) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  const secondsLeft = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
  const blocked = sending || secondsLeft > 0;

  function startCooldown() {
    const t = Date.now();
    setNow(t);
    setCooldownUntil(t + COOLDOWN_MS);
  }

  async function resend() {
    if (blocked) return;
    setSending(true);
    setMessage("");
    try {
      const { error } = await authClient.sendVerificationEmail({ email, callbackURL });
      if (!error) {
        // Neutral on purpose: an address over its daily cap gets no email, and the
        // answer can't say so without telling strangers which addresses have accounts.
        setMessage(`If ${email} still needs verifying, we've sent it a new link. An address gets 3 a day, so check your spam folder too.`);
        startCooldown();
      } else if (emailRefusalMessage(error.code)) {
        setMessage(emailRefusalMessage(error.code)!);
      } else if (error.status === 429) {
        setMessage("Too many requests. Please try again later.");
        startCooldown();
      } else {
        setMessage("We could not send a new link. Please try again.");
      }
    } catch {
      setMessage("Connection error. Please check your internet and try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-2">
      {/* aria-disabled, not disabled: the button keeps keyboard focus while it
          waits, and is not dimmed, so the countdown in its label stays legible. */}
      <Button
        type="button"
        variant="outline"
        className="w-full"
        busy={sending}
        disabled={false}
        aria-disabled={blocked}
        onClick={resend}
      >
        {sending
          ? "Sending..."
          : secondsLeft > 0
            ? `Resend verification email (${secondsLeft}s)`
            : "Resend verification email"}
      </Button>
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
    </div>
  );
}

"use client";

// One email field, two ways in: type a password, or get a one-time link by
// email. Password sign-in always works; the link needs outbound email.

import { MailCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/client";

type Pending = "password" | "link" | null;

/** Turns a Better Auth error into one plain sentence. */
function describeError(error: { status?: number; code?: string }): string {
  if (error.status === 429) return "Too many attempts. Wait a minute, then try again.";
  if (error.code === "INVALID_EMAIL_OR_PASSWORD") return "That email and password don't match. Check both and try again.";
  if (error.status === 403 || error.code === "FAILED_TO_CREATE_SESSION") {
    return "This account can't sign in to the helpdesk. Ask an admin for access.";
  }
  return "Couldn't sign you in. Try again in a moment.";
}

type FieldErrors = { email?: string; password?: string };

// A light shape check (something@something.tld); the server decides the rest.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginForm({
  magicLinkAvailable,
  initialError,
  nextPath,
}: {
  magicLinkAvailable: boolean;
  initialError: string | null;
  /** Already checked on the server to be a path on this site. */
  nextPath: string;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(initialError);
  const [linkSentTo, setLinkSentTo] = useState<string | null>(null);
  // The buttons stay enabled; problems show under each field on submit.
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  function checkEmail(): string | undefined {
    if (!email.trim()) return "Enter your email.";
    if (!EMAIL_PATTERN.test(email.trim())) return "Enter a valid email address.";
    return undefined;
  }

  async function signInWithPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: FieldErrors = { email: checkEmail(), password: password ? undefined : "Enter your password." };
    setFieldErrors(errors);
    setError(null);
    if (errors.email || errors.password) return;
    setPending("password");
    const { error: authError } = await authClient.signIn.email({ email, password });
    if (authError) {
      setError(describeError(authError));
      setPending(null);
      return;
    }
    // Keep the button busy while the inbox loads.
    router.replace(nextPath);
    router.refresh();
  }

  async function sendLink() {
    const emailError = checkEmail();
    setFieldErrors({ email: emailError });
    setError(null);
    if (emailError) return;
    setPending("link");
    const { error: authError } = await authClient.signIn.magicLink({
      email,
      callbackURL: nextPath,
      errorCallbackURL: "/login",
    });
    setPending(null);
    if (authError) {
      setError(describeError(authError));
      return;
    }
    // Same message whether or not the address has an account, so this form
    // can't be used to find out who works here.
    setLinkSentTo(email);
  }

  if (linkSentTo) {
    return (
      <div className="enter mt-8 rounded-xl border bg-card p-5" role="status">
        <MailCheck aria-hidden className="size-5 text-success" />
        <h2 className="mt-3 text-base">Check your email</h2>
        <p className="mt-1 text-[0.88rem] leading-relaxed text-muted-foreground">
          If <span className="font-medium text-foreground break-all">{linkSentTo}</span> has a helpdesk account, a
          sign-in link is on its way. It works once and expires in 10 minutes.
        </p>
        <Button
          variant="outline"
          className="press mt-4 h-11 w-full sm:h-9"
          onClick={() => {
            setLinkSentTo(null);
            setPassword("");
          }}
        >
          Use another email
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={signInWithPassword} className="mt-8 grid gap-4" noValidate>
      {error && <FormMessage tone="error">{error}</FormMessage>}

      <Field label="Email" htmlFor="email" error={fieldErrors.email}>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          inputMode="email"
          required
          aria-invalid={!!fieldErrors.email}
          aria-describedby={fieldErrors.email ? "email-error" : undefined}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>

      <Field label="Password" htmlFor="password" error={fieldErrors.password}>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          aria-invalid={!!fieldErrors.password}
          aria-describedby={fieldErrors.password ? "password-error" : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>

      <Button type="submit" className="press h-11 w-full sm:h-9" disabled={pending !== null}>
        {pending === "password" ? "Signing in…" : "Sign in"}
      </Button>

      <div className="flex items-center gap-3 text-[0.75rem] text-muted-foreground" aria-hidden>
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>

      {magicLinkAvailable ? (
        <Button
          type="button"
          variant="outline"
          className="press h-11 w-full sm:h-9"
          disabled={pending !== null}
          onClick={sendLink}
        >
          {pending === "link" ? "Sending link…" : "Email me a sign-in link"}
        </Button>
      ) : (
        <p className="text-center text-[0.82rem] leading-snug text-muted-foreground">
          Sign-in links need outbound email, which isn&apos;t set up yet. Use your password.
        </p>
      )}
    </form>
  );
}

// Small form building blocks shared by sign-in, setup and settings forms.
// Inputs are 44px tall on phones (easy to tap) and 36px on desktop, where a
// denser layout fits more on screen.

import { Input as BaseInput } from "@/components/ui/input";
import { Label as BaseLabel } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    <BaseLabel
      className={cn("text-[0.82rem] leading-snug", className)}
      {...props}
    />
  );
}

/** shadcn's Input, made 44px tall on phones (easy to tap) and 36px on desktop. */
export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <BaseInput
      className={cn("h-11 bg-card px-3 sm:h-9", className)}
      {...props}
    />
  );
}

export function Select({
  className,
  ...props
}: React.ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "h-11 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-base outline-none sm:h-9 sm:text-sm",
        "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25",
        // Same disabled look as Input (shadcn), so a locked form reads as one in both themes.
        "disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 dark:disabled:bg-input/80",
        className,
      )}
      {...props}
    />
  );
}

/** A label, its control, an optional hint and the field's own error, stacked. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  hint?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-[0.8rem] text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[0.8rem] leading-snug text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** A form-level message (error or success), announced to screen readers. */
export function FormMessage({
  tone,
  children,
}: {
  tone: "error" | "success";
  children: React.ReactNode;
}) {
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-lg px-3 py-2 text-[0.82rem] leading-snug",
        tone === "error"
          ? "bg-destructive/10 text-destructive"
          : "bg-success-soft text-success",
      )}
    >
      {children}
    </p>
  );
}

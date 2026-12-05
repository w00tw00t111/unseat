// Typed errors thrown by services.
//
// Every surface (server actions, route handlers, the REST API and MCP server
// in v1.5) maps these to the same HTTP status codes, so a service never has to
// know who called it. Throw these; never throw raw strings.

export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = code;
    this.code = code;
    this.status = status;
  }
}

/** The thing asked for doesn't exist (or the actor may not know it exists). */
export class NotFound extends AppError {
  constructor(message = "Not found") {
    super("NotFound", 404, message);
  }
}

/** The actor is known but isn't allowed to do this. */
export class Forbidden extends AppError {
  constructor(message = "Forbidden") {
    super("Forbidden", 403, message);
  }
}

/** Input failed validation. `issues` maps field paths to messages. */
export class ValidationFailed extends AppError {
  readonly issues: Record<string, string>;

  constructor(issues: Record<string, string>, message = "Validation failed") {
    super("ValidationFailed", 422, message);
    this.issues = issues;
  }
}

/** The change clashes with the current state (duplicate, already done, stale). */
export class Conflict extends AppError {
  constructor(message = "Conflict") {
    super("Conflict", 409, message);
  }
}

/** Turns any thrown value into a JSON-safe body and status for HTTP responses. */
export function toHttpError(err: unknown): { status: number; body: Record<string, unknown> } {
  if (err instanceof ValidationFailed) {
    return { status: err.status, body: { error: err.code, message: err.message, issues: err.issues } };
  }
  if (err instanceof AppError) {
    return { status: err.status, body: { error: err.code, message: err.message } };
  }
  // Unknown errors never leak internals (stack traces, SQL) to the caller.
  return { status: 500, body: { error: "Internal", message: "Something went wrong" } };
}

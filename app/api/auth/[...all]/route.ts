// Better Auth's HTTP endpoints: sign in, sign out, magic link verify, session.
// All the rules live in lib/auth/auth.ts; this file only hands requests over.

import { getAuth } from "@/lib/auth/auth";

async function handle(request: Request): Promise<Response> {
  const auth = await getAuth();
  return auth.handler(request);
}

export const GET = handle;
export const POST = handle;

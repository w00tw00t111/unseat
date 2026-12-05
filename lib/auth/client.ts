// Better Auth's browser client, used by the sign-in forms.
//
// The forms call the /api/auth endpoints over HTTP (not auth.api from a
// server action) on purpose: Better Auth's rate limits run on HTTP requests,
// so this keeps password guessing and magic-link spam limited.

import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({ plugins: [magicLinkClient()] });

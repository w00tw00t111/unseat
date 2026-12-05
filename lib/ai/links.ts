// Links to published KB articles that customers can open without signing in
// (the /help/[id] page). Used for the "Sources" list under AI answers.
//
// The base URL comes from the app's one shared helper (publicBaseUrl), read
// at runtime so one Docker image serves any install (Rule 3). When it can't
// be known, there is no safe absolute URL to put in an email, so callers show
// the article title without a link.

import { publicBaseUrl } from "@/lib/auth/base-url";

type Env = Record<string, string | undefined>;

export function publicArticleUrl(articleId: string, env: Env = process.env): string | null {
  const base = publicBaseUrl(env);
  return base ? `${base}/help/${encodeURIComponent(articleId)}` : null;
}

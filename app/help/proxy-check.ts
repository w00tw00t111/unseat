// The help-center part of proxy.ts: a real HTTP 404 for links to articles
// that don't exist or aren't published.
//
// Why in Proxy and not in the page: with Cache Components, Next.js sends the
// page's static shell (and a 200 status) before the page's own database
// lookup finishes, so notFound() in the page can only show the not-found
// content, not change the status. Proxy runs before any of that starts.
// (Next 16 docs: guides/streaming.md, "The HTTP contract".)

import { NextResponse, type NextRequest } from "next/server";
import { systemActor } from "@/lib/auth/actor";
import { getPublishedByIds } from "@/lib/services/kb";

/** Paths this check cares about: /help/<one segment>. */
const HELP_ARTICLE = /^\/help\/([^/]+)$/;

/**
 * Returns a 404 rewrite for drafts, unknown ids and malformed ids (all the
 * same page), or null to carry on: the article is published, the path isn't
 * a help article, or the database failed (the page then shows its own state).
 *
 * requestHeaders, when given, are the headers proxy.ts has already cleaned
 * (its own client-IP header set or removed). Without them a rewrite forwards
 * the client's original headers, so the page would see whatever was sent.
 */
export async function checkHelpArticle(request: NextRequest, requestHeaders?: Headers): Promise<NextResponse | null> {
  const match = HELP_ARTICLE.exec(request.nextUrl.pathname);
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    id = ""; // A broken %-escape is just another malformed id.
  }
  try {
    const [article] = id ? await getPublishedByIds(systemActor(), [id]) : [];
    if (article) return null;
  } catch (err) {
    console.error("help proxy: article lookup failed", err);
    return null;
  }
  // A path no route matches, so Next.js serves its not-found page with a
  // real 404 status.
  return NextResponse.rewrite(new URL("/help/_/missing", request.url), requestHeaders ? { request: { headers: requestHeaders } } : undefined);
}

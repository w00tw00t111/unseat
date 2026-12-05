// /kb: the knowledge base. Search in plain language, or browse newest first.

import { FileText, Plus, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Input } from "@/components/shell/form-controls";
import { Snippet } from "@/components/kb/snippet";
import { requireStaff } from "@/lib/auth/session";
import * as kb from "@/lib/services/kb";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Knowledge base" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

const BUTTON =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
}

export default async function KbPage({ searchParams }: PageProps<"/kb">) {
  await connection();
  const { actor } = await requireStaff();
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim() : "";
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;

  // Agents see drafts too; search covers drafts so they can find their own work.
  const page = query
    ? await kb.search(actor, { query, publishedOnly: false, cursor, limit: 25 })
    : await kb.list(actor, { cursor, limit: 25 });
  const items = page.items as (kb.KbArticleDto & { snippet?: string })[];
  const moreHref = page.nextCursor ? `/kb?${new URLSearchParams({ ...(query ? { q: query } : {}), cursor: page.nextCursor })}` : null;

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Knowledge base</h1>
          <p className="mt-1 text-[0.85rem] text-muted-foreground">
            Published articles answer customers and ground every AI reply.
          </p>
        </div>
        <Link href="/kb/new" className={cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}>
          <Plus aria-hidden className="size-4" />
          New article
        </Link>
      </div>

      <form role="search" action="/kb" className="mt-5 flex gap-2">
        <label htmlFor="kb-search" className="sr-only">
          Search articles
        </label>
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id="kb-search" name="q" type="search" defaultValue={query} placeholder="Ask a question, e.g. how do I connect to the VPN?" className="pl-9" />
        </div>
        <button type="submit" className={cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>
          Search articles
        </button>
      </form>

      <section aria-label={query ? "Search results" : "Articles"} className="mt-5">
        {query && (
          <p className="mb-2 flex items-center justify-between text-[0.8rem] text-muted-foreground">
            <span>
              {items.length ? `Best matches for "${query}"` : `No articles match "${query}"`}
            </span>
            <Link href="/kb" className="inline-flex min-h-11 shrink-0 items-center rounded px-1 text-link sm:min-h-0 underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline">
              Clear search
            </Link>
          </p>
        )}

        {items.length === 0 ? (
          <div className="grid place-items-center rounded-xl border border-dashed bg-card px-6 py-14 text-center">
            <FileText aria-hidden className="size-6 text-muted-foreground" />
            <p className="mt-3 text-sm font-medium">{query ? "Try fewer or different words" : "No articles yet"}</p>
            <p className="mt-1 max-w-sm text-[0.82rem] text-muted-foreground">
              {query
                ? "Search matches the words in titles and article text."
                : "Write the answers your team gives most often. The AI only replies from published articles."}
            </p>
          </div>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {items.map((article, i) => (
              <li key={article.id} className="enter-row" style={{ "--i": Math.min(i, 8) } as React.CSSProperties}>
                <Link
                  href={`/kb/${article.id}`}
                  className="press group flex min-h-14 flex-col gap-1 px-4 py-3 outline-none focus-visible:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/60"
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[0.9rem] font-medium">{article.title}</span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[0.7rem] font-medium",
                        article.published ? "bg-success-soft text-success" : "bg-warning-soft text-warning",
                      )}
                    >
                      {article.published ? "Published" : "Draft"}
                    </span>
                    <time dateTime={article.updatedAt} className="hidden w-24 shrink-0 text-right font-mono text-[0.72rem] text-muted-foreground sm:block">
                      {formatDate(article.updatedAt)}
                    </time>
                  </span>
                  {article.snippet && <Snippet text={article.snippet} />}
                </Link>
              </li>
            ))}
          </ul>
        )}

        {moreHref && (
          <div className="mt-3 flex justify-center">
            <Link href={moreHref} className={cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>
              Show more articles
            </Link>
          </div>
        )}
      </section>
    </div>
  );
}

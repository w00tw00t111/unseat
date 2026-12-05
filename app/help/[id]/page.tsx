// /help/[id]: one published knowledge base article, readable without signing in.
//
// AI answers link here in their "Sources" list, because customers never sign
// in and can't open /kb. Rules for this page:
// - Published articles only. A draft and an id that doesn't exist get the
//   exact same 404, so nobody can probe for drafts.
// - No customer or ticket data, ever: it shows the article and nothing else.
// - Not indexed by search engines (noindex here, plus robots.txt).

import { LifeBuoy } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { PROSE_CLASSES } from "@/components/kb/prose";
import { renderMarkdown } from "@/components/kb/render-markdown";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { systemActor } from "@/lib/auth/actor";
import * as kb from "@/lib/services/kb";

// Articles change; read the database on every request (docs/decisions.md D30).
export const instant = false;

async function loadPublished(id: string): Promise<kb.KbArticleDto | null> {
  // getPublishedByIds ignores drafts and malformed ids, so both end up as null.
  const [article] = await kb.getPublishedByIds(systemActor(), [id]);
  return article ?? null;
}

export async function generateMetadata({ params }: PageProps<"/help/[id]">): Promise<Metadata> {
  await connection();
  const article = await loadPublished((await params).id);
  return {
    title: article ? article.title : "Article not found",
    robots: { index: false, follow: false },
  };
}

export default async function HelpArticlePage({ params }: PageProps<"/help/[id]">) {
  await connection();
  const article = await loadPublished((await params).id);
  if (!article) notFound();

  const updated = new Date(article.updatedAt).toLocaleDateString("en", { month: "long", day: "numeric", year: "numeric" });

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex h-14 items-center justify-between border-b bg-card px-4 sm:px-6">
        <span className="flex items-center gap-2 text-[0.95rem] font-semibold tracking-tight">
          <LifeBuoy aria-hidden className="size-4 text-muted-foreground" />
          Help center
        </span>
        <ThemeSwitcher />
      </header>

      <main className="flex flex-1 justify-center px-4 py-8 sm:px-6 sm:py-14">
        <article className="enter w-full max-w-2xl">
          <p className="font-mono text-[0.72rem] uppercase tracking-wider text-muted-foreground">
            Updated <time dateTime={article.updatedAt}>{updated}</time>
          </p>
          <h1 className="mt-2 text-3xl leading-tight sm:text-4xl">{article.title}</h1>
          {/* renderMarkdown escapes all HTML first and only allows safe links. */}
          <div className={`mt-6 ${PROSE_CLASSES}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(article.bodyMd) }} />
          <p className="mt-10 border-t pt-5 text-[0.85rem] text-muted-foreground">
            Still stuck? Reply to the email you received and a person from the support team will help.
          </p>
        </article>
      </main>
    </div>
  );
}

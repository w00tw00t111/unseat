// /kb/[id]: edit an article.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ArticleEditor } from "@/components/kb/article-editor";
import { requireStaff } from "@/lib/auth/session";
import { NotFound, ValidationFailed } from "@/lib/errors";
import * as kb from "@/lib/services/kb";

export const metadata: Metadata = { title: "Edit article" };
export const instant = false;

export default async function EditArticlePage({ params, searchParams }: PageProps<"/kb/[id]">) {
  await connection();
  const { actor } = await requireStaff();
  const { id } = await params;
  const { created } = await searchParams;

  let article: kb.KbArticleDto;
  try {
    article = await kb.get(actor, { id });
  } catch (err) {
    // A bad id in the address is just "not found", not a crash.
    if (err instanceof NotFound || err instanceof ValidationFailed) notFound();
    throw err;
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
      <p className="font-mono text-[0.72rem] uppercase tracking-wider text-muted-foreground">Edit article</p>
      <h1 className="mt-1 mb-5 truncate text-2xl">{article.title}</h1>
      <ArticleEditor key={article.id} article={article} justCreated={created === "1"} />
    </div>
  );
}

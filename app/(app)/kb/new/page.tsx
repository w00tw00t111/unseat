// /kb/new: write a new article.

import type { Metadata } from "next";
import { connection } from "next/server";
import { ArticleEditor } from "@/components/kb/article-editor";
import { requireStaff } from "@/lib/auth/session";

export const metadata: Metadata = { title: "New article" };
export const instant = false;

export default async function NewArticlePage() {
  await connection();
  await requireStaff();
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="mb-5 text-2xl">New article</h1>
      <ArticleEditor article={null} />
    </div>
  );
}

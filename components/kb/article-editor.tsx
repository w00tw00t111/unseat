"use client";

// The article editor: title, Markdown body with a Write / Preview switch, and
// a Published switch. Preview uses the same safe renderer as the saved page.

import { Eye, PencilLine } from "lucide-react";
import Link from "next/link";
import { useActionState, useMemo, useState } from "react";
import { saveArticleAction, type ArticleFormState } from "@/app/(app)/kb/actions";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PROSE_CLASSES } from "./prose";
import { renderMarkdown } from "./render-markdown";

type Article = { id: string; title: string; bodyMd: string; published: boolean } | null;

const INITIAL: ArticleFormState = { error: null, issues: {}, savedAt: null };

export function ArticleEditor({ article, justCreated = false }: { article: Article; justCreated?: boolean }) {
  const [state, formAction, pending] = useActionState(saveArticleAction, INITIAL);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [title, setTitle] = useState(article?.title ?? "");
  const [body, setBody] = useState(article?.bodyMd ?? "");
  const [published, setPublished] = useState(article?.published ?? false);
  const preview = useMemo(() => (mode === "preview" ? renderMarkdown(body) : ""), [mode, body]);

  const savedNote = state.savedAt
    ? `Saved at ${new Date(state.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : justCreated
      ? "Article created"
      : null;

  return (
    <form action={formAction} className="grid gap-4" noValidate>
      {article && <input type="hidden" name="id" value={article.id} />}
      {state.error && <FormMessage tone="error">{state.error}</FormMessage>}

      <Field label="Title" htmlFor="title" error={state.issues.title}>
        <Input
          id="title"
          name="title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Reset your password"
          required
          aria-invalid={!!state.issues.title}
          className="text-base font-medium sm:text-[0.95rem]"
        />
      </Field>

      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="flex items-center justify-between gap-2 border-b px-2 py-1.5">
          <div role="tablist" aria-label="Editor mode" className="flex gap-1 rounded-lg bg-secondary p-0.5">
            {(
              [
                { id: "write", label: "Write", Icon: PencilLine },
                { id: "preview", label: "Preview", Icon: Eye },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mode === id}
                aria-controls={`panel-${id}`}
                onClick={() => setMode(id)}
                className={cn(
                  "press flex h-11 items-center gap-1.5 rounded-md px-3 text-[0.82rem] text-muted-foreground outline-none sm:h-7 sm:px-2.5",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                  mode === id ? "bg-card font-medium text-foreground shadow-xs" : "[@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                )}
              >
                <Icon aria-hidden className="size-3.5" />
                {label}
              </button>
            ))}
          </div>
          <span className="hidden pr-2 font-mono text-[0.72rem] text-muted-foreground sm:inline">Markdown: # heading, **bold**, - list, [link](url)</span>
        </div>

        {/* The textarea stays mounted (hidden in preview) so its value is always submitted. */}
        <div id="panel-write" role="tabpanel" hidden={mode !== "write"}>
          <label htmlFor="bodyMd" className="sr-only">
            Article body (Markdown)
          </label>
          <textarea
            id="bodyMd"
            name="bodyMd"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={18}
            spellCheck
            placeholder={"Short intro.\n\n## Steps\n\n1. First step\n2. Second step"}
            aria-invalid={!!state.issues.bodyMd}
            className="block min-h-[22rem] w-full resize-y bg-transparent px-4 py-3 font-mono text-[0.85rem] leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:bg-background/40"
          />
        </div>
        <div id="panel-preview" role="tabpanel" hidden={mode !== "preview"} className="min-h-[22rem] px-4 py-3 sm:px-6 sm:py-5">
          {body.trim() ? (
            <>
              <h1 className="mb-3 text-2xl">{title || "Untitled article"}</h1>
              <div className={PROSE_CLASSES} dangerouslySetInnerHTML={{ __html: preview }} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing to preview yet. Write the article first.</p>
          )}
        </div>
      </div>
      {state.issues.bodyMd && <p className="text-[0.8rem] text-destructive">{state.issues.bodyMd}</p>}

      <div className="flex flex-col-reverse gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-0">
          <input
            type="checkbox"
            name="published"
            checked={published}
            onChange={(e) => setPublished(e.target.checked)}
            className="peer sr-only"
            role="switch"
            aria-checked={published}
          />
          <span
            aria-hidden
            className={cn(
              "relative h-5 w-9 shrink-0 rounded-full bg-input transition-colors duration-150",
              "peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background",
              "after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-card after:shadow-sm after:transition-transform after:duration-200 after:ease-[var(--ease-out)]",
              published && "bg-success after:translate-x-4",
            )}
          />
          <span className="grid">
            <span className="text-sm font-medium">{published ? "Published" : "Draft"}</span>
            <span className="text-[0.78rem] text-muted-foreground">
              {published ? "Search and the AI can use this article." : "Only agents can see drafts."}
            </span>
          </span>
        </label>

        <div className="flex items-center gap-3">
          {savedNote && !pending && (
            <span role="status" className="text-[0.8rem] text-muted-foreground">
              {savedNote}
            </span>
          )}
          <Link
            href="/kb"
            className="press inline-flex h-11 items-center rounded-lg px-3 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
          >
            Back to articles
          </Link>
          <Button type="submit" disabled={pending} className="press h-11 flex-1 px-4 sm:h-8 sm:flex-none">
            {pending ? "Saving..." : article ? "Save article" : "Create article"}
          </Button>
        </div>
      </div>
    </form>
  );
}

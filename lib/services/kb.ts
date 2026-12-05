// Knowledge base service: the only code that reads or writes KB articles.
//
// Search uses Postgres full-text search (prod Section 10): the `search` column
// is a tsvector Postgres keeps up to date, with title words weighted above
// body words. No embeddings, because Anthropic has no embeddings API and
// vector search would force every install to have an OpenAI key.

import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan, can } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { kbArticles } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import { DEMO_KB_ARTICLES } from "./kb-demo-articles";
import { PageInput, parseInput, type Page } from "./shared";

export type KbArticleDto = {
  id: string;
  title: string;
  bodyMd: string;
  published: boolean;
  updatedAt: string;
};

/** A search hit: the article plus a short plain-text snippet around the match. */
export type KbSearchHit = KbArticleDto & { snippet: string; rank: number };

export const SearchKbInput = PageInput.extend({
  query: z.string().trim().min(1).max(500),
  publishedOnly: z.boolean().default(true),
});

export const ListKbInput = PageInput.extend({
  publishedOnly: z.boolean().default(false),
});

export const GetKbInput = z.object({ id: z.string().uuid() });

export const SaveKbInput = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(300),
  bodyMd: z.string().max(100_000),
  published: z.boolean().default(false),
});

type Row = typeof kbArticles.$inferSelect;

function toDto(row: Pick<Row, "id" | "title" | "bodyMd" | "published" | "updatedAt">): KbArticleDto {
  return {
    id: row.id,
    title: row.title,
    bodyMd: row.bodyMd,
    published: row.published,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Only people who can write the KB see drafts. The AI, API keys and MCP
 * tokens only ever see published articles, so an unfinished draft can't end
 * up in a customer reply.
 */
function mustSeePublishedOnly(actor: Actor, publishedOnly: boolean): boolean {
  return publishedOnly || !can(actor, "kb.write");
}

// Cursors are opaque to callers: base64 of a small JSON object.
function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
function decodeCursor<T>(cursor: string | undefined, schema: z.ZodType<T>): T | null {
  if (!cursor) return null;
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    return null; // A broken cursor just starts from the first page.
  }
}

const SearchCursor = z.object({ r: z.number(), id: z.string().uuid() });
const ListCursor = z.object({ u: z.string(), id: z.string().uuid() });

/**
 * Finds articles for a plain-language question.
 *
 * First try: websearch_to_tsquery, which needs every meaningful word to match
 * (precise for short queries like "reset password"). If that finds nothing,
 * fall back to matching ANY of the words, ranked by how many and how well, so
 * a long question ("my VPN keeps dropping when I work from home, what do I
 * do?") still finds the VPN article.
 */
export async function search(actor: Actor, input: z.input<typeof SearchKbInput>): Promise<Page<KbSearchHit>> {
  assertCan(actor, "kb.read");
  const { query, publishedOnly, cursor, limit } = parseInput(SearchKbInput, input);
  const onlyPublished = mustSeePublishedOnly(actor, publishedOnly);

  const strict = sql`websearch_to_tsquery('english', ${query})`;
  // Turn the query's words into "word1 | word2 | ..." (OR), using Postgres's
  // own stemming. Empty when the query was only stop words.
  const loose = sql`(select coalesce(nullif(string_agg(quote_literal(lexeme), ' | '), ''), '')::tsquery
      from unnest(to_tsvector('english', ${query})) as t(lexeme))`;

  const strictHits = await runSearch(strict, onlyPublished, cursor, limit);
  if (strictHits.items.length > 0 || cursor) return strictHits;

  // The any-word fallback matches loosely ("laptop" alone also hits the VPN
  // article), so it keeps a hit only when BOTH hold (the best hit always stays):
  // - it ranks at least 30% as well as the best hit, and
  // - it matches more than half as many of the question's words as the best hit.
  // One page only: a fallback list is short by design, so no next cursor.
  const matched = sql<number>`(select count(*) from unnest(to_tsvector('english', ${query})) as t(lexeme)
      where ${kbArticles.search} @@ quote_literal(lexeme)::tsquery)`;
  const looseHits = await runSearch(loose, onlyPublished, undefined, limit, matched);
  const best = looseHits.items[0];
  const items = looseHits.items.filter(
    (hit, i) =>
      i === 0 ||
      (hit.rank >= best.rank * FALLBACK_MIN_RANK_SHARE && (hit.matchedTerms ?? 0) > (best.matchedTerms ?? 0) * FALLBACK_MIN_TERM_SHARE),
  );
  // Drop the helper count before returning (callers don't need it).
  for (const hit of items) delete hit.matchedTerms;
  return { items, nextCursor: null };
}

/** Any-word fallback: drop hits ranked below this share of the best hit... */
export const FALLBACK_MIN_RANK_SHARE = 0.3;
/** ...or matching no more than this share of the best hit's matched words. */
export const FALLBACK_MIN_TERM_SHARE = 0.5;

async function runSearch(
  tsquery: SQL,
  onlyPublished: boolean,
  cursor: string | undefined,
  limit: number,
  matchedTerms?: SQL<number>,
): Promise<Page<KbSearchHit & { matchedTerms?: number }>> {
  const db = getDb();
  const rank = sql<number>`ts_rank(${kbArticles.search}, ${tsquery})`;
  const after = decodeCursor(cursor, SearchCursor);

  const where: SQL[] = [sql`${kbArticles.search} @@ ${tsquery}`];
  if (onlyPublished) where.push(eq(kbArticles.published, true));
  // Keyset pagination on (rank desc, id): stable even while articles change.
  if (after) where.push(sql`(${rank} < ${after.r} or (${rank} = ${after.r} and ${kbArticles.id} > ${after.id}))`);

  const rows = await db
    .select({
      id: kbArticles.id,
      title: kbArticles.title,
      bodyMd: kbArticles.bodyMd,
      published: kbArticles.published,
      updatedAt: kbArticles.updatedAt,
      rank,
      // ts_headline marks matches with our own markers; the UI escapes the
      // text and only then turns the markers into <mark> (never raw HTML).
      snippet: sql<string>`ts_headline('english', ${kbArticles.bodyMd}, ${tsquery},
        'StartSel=[[, StopSel=]], MaxWords=30, MinWords=12, MaxFragments=1')`,
      matchedTerms: matchedTerms ?? sql<number>`0`,
    })
    .from(kbArticles)
    .where(and(...where))
    .orderBy(desc(rank), kbArticles.id)
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ ...toDto(r), rank: Number(r.rank), snippet: r.snippet, matchedTerms: Number(r.matchedTerms) })),
    nextCursor: rows.length > limit && last ? encodeCursor({ r: Number(last.rank), id: last.id }) : null,
  };
}

/** All articles, newest change first. For the /kb page when there's no search. */
export async function list(actor: Actor, input: z.input<typeof ListKbInput>): Promise<Page<KbArticleDto>> {
  assertCan(actor, "kb.read");
  const { publishedOnly, cursor, limit } = parseInput(ListKbInput, input);
  const after = decodeCursor(cursor, ListCursor);

  const where: SQL[] = [];
  if (mustSeePublishedOnly(actor, publishedOnly)) where.push(eq(kbArticles.published, true));
  if (after) {
    // Compare in Postgres with the exact stored timestamp (microseconds); a JS
    // Date only keeps milliseconds and would skip or repeat rows.
    const at = sql`${after.u}::timestamptz`;
    where.push(sql`(${kbArticles.updatedAt} < ${at} or (${kbArticles.updatedAt} = ${at} and ${kbArticles.id} > ${after.id}))`);
  }

  const rows = await getDb()
    .select({
      id: kbArticles.id,
      title: kbArticles.title,
      bodyMd: kbArticles.bodyMd,
      published: kbArticles.published,
      updatedAt: kbArticles.updatedAt,
      exactUpdatedAt: sql<string>`${kbArticles.updatedAt}::text`,
    })
    .from(kbArticles)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(kbArticles.updatedAt), kbArticles.id)
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toDto),
    nextCursor: rows.length > limit && last ? encodeCursor({ u: last.exactUpdatedAt, id: last.id }) : null,
  };
}

export async function get(actor: Actor, input: z.input<typeof GetKbInput>): Promise<KbArticleDto> {
  assertCan(actor, "kb.read");
  const { id } = parseInput(GetKbInput, input);
  const rows = await getDb().select().from(kbArticles).where(eq(kbArticles.id, id)).limit(1);
  const row = rows[0];
  // A draft is "not found" for anyone who may not see drafts.
  if (!row || (!row.published && !can(actor, "kb.write"))) throw new NotFound("Article not found");
  return toDto(row);
}

/** Several published articles by id, in one query. Used by the AI pipeline. */
export async function getPublishedByIds(actor: Actor, ids: string[]): Promise<KbArticleDto[]> {
  assertCan(actor, "kb.read");
  const valid = ids.filter((id) => z.string().uuid().safeParse(id).success);
  if (!valid.length) return [];
  const rows = await getDb()
    .select()
    .from(kbArticles)
    .where(and(inArray(kbArticles.id, valid), eq(kbArticles.published, true)));
  return rows.map(toDto);
}

/** Creates an article (no id) or updates one (with id). */
export async function save(actor: Actor, input: z.input<typeof SaveKbInput>): Promise<KbArticleDto> {
  assertCan(actor, "kb.write");
  const data = parseInput(SaveKbInput, input);
  const db = getDb();

  if (data.id) {
    const rows = await db
      .update(kbArticles)
      .set({ title: data.title, bodyMd: data.bodyMd, published: data.published, updatedAt: new Date() })
      .where(eq(kbArticles.id, data.id))
      .returning();
    if (!rows[0]) throw new NotFound("Article not found");
    return toDto(rows[0]);
  }

  const rows = await db
    .insert(kbArticles)
    .values({
      title: data.title,
      bodyMd: data.bodyMd,
      published: data.published,
      // Only signed-in people are authors; system seeds have no author.
      authorId: actor.type === "user" ? actor.id : null,
    })
    .returning();
  return toDto(rows[0]);
}

/**
 * Adds the demo articles (fictional "Acme Robotics" IT team). The setup
 * wizard calls this when the admin keeps "Seed demo data" on. Safe to call
 * twice: articles whose title already exists are skipped.
 */
export async function seedDemoArticles(actor: Actor): Promise<{ created: number }> {
  assertCan(actor, "kb.write");
  const db = getDb();
  const titles = DEMO_KB_ARTICLES.map((a) => a.title);
  const existing = await db.select({ title: kbArticles.title }).from(kbArticles).where(inArray(kbArticles.title, titles));
  const have = new Set(existing.map((r) => r.title));
  const missing = DEMO_KB_ARTICLES.filter((a) => !have.has(a.title));
  if (missing.length) {
    await db.insert(kbArticles).values(missing.map((a) => ({ title: a.title, bodyMd: a.bodyMd, published: true })));
  }
  return { created: missing.length };
}

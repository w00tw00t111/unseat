// Keeps public.ai_model_prices in step with the prices the app uses.
//
// Default prices live in code (lib/ai/provider-info.ts) and only an admin's
// overrides are stored in settings, so SQL alone can't see the full list.
// This table is the copy that reporting.ai_runs joins to work out cost_usd.
// A model with no price has no row, so its cost stays null (D101), and an
// override that's removed falls back to the default on the next sync.

import "server-only";
import { inArray } from "drizzle-orm";
import { DEFAULT_PRICES } from "@/lib/ai/registry";
import type { Db } from "@/lib/db/client";
import { aiModelPrices } from "@/lib/db/schema";
import { getSetting } from "@/lib/settings";

type ModelPrice = { input: number; output: number };
type DbOrTx = Pick<Db, "select" | "insert" | "delete">;

/**
 * Makes the table match defaults merged with overrides. Pass the overrides
 * when they were just saved in the same transaction; otherwise they're read.
 * Writes only what changed, so calling it often (the sweep) is cheap.
 */
export async function syncModelPrices(
  db: DbOrTx,
  overrides?: Record<string, ModelPrice>,
): Promise<{ upserted: number; removed: number }> {
  const stored = overrides ?? (await getSetting("ai", db)).prices;
  const wanted: Record<string, ModelPrice> = { ...DEFAULT_PRICES, ...stored };

  const rows = await db.select().from(aiModelPrices);
  const current = new Map(rows.map((r) => [r.model, r]));

  const gone = rows.filter((r) => !(r.model in wanted)).map((r) => r.model);
  if (gone.length) await db.delete(aiModelPrices).where(inArray(aiModelPrices.model, gone));

  let upserted = 0;
  for (const [model, price] of Object.entries(wanted)) {
    const row = current.get(model);
    if (row && Number(row.inputPerMillion) === price.input && Number(row.outputPerMillion) === price.output) continue;
    await db
      .insert(aiModelPrices)
      .values({ model, inputPerMillion: price.input, outputPerMillion: price.output })
      .onConflictDoUpdate({
        target: aiModelPrices.model,
        set: { inputPerMillion: price.input, outputPerMillion: price.output, updatedAt: new Date() },
      });
    upserted++;
  }
  return { upserted, removed: gone.length };
}

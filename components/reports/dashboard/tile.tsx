// One dashboard tile: a saved report's numbers, loaded on its own so a slow
// report doesn't hold up the rest of the dashboard.

import { CircleAlert, EyeOff } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { ReportView } from "@/components/reports/report-view";
import { Skeleton } from "@/components/ui/skeleton";
import type { Actor } from "@/lib/auth/actor";
import { AppError } from "@/lib/errors";
import type { RangePresetValue } from "@/lib/reports/definition";
import { formatDayRange } from "@/lib/reports/format";
import * as saved from "@/lib/services/reports-saved";
import { cn } from "@/lib/utils";
import { TileMenu } from "./dashboard-controls";

const SPAN = { third: "lg:col-span-2", half: "lg:col-span-3", full: "md:col-span-2 lg:col-span-6" } as const;

export function DashboardTile({
  actor,
  tile,
  range,
  canEdit,
  first,
  last,
}: {
  actor: Actor;
  tile: saved.DashboardTileDto;
  range: RangePresetValue | null;
  canEdit: boolean;
  first: boolean;
  last: boolean;
}) {
  const name = tile.report?.name ?? "A private report";
  return (
    <section aria-label={name} className={cn("flex min-w-0 flex-col rounded-xl border bg-card p-4", SPAN[tile.size])}>
      <div className="flex items-start gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[0.9rem] font-medium">
          {tile.report ? (
            <Link href={`/reports/saved/${tile.report.id}`} className="outline-none focus-visible:underline [@media(hover:hover)_and_(pointer:fine)]:hover:underline">
              {tile.report.name}
            </Link>
          ) : (
            name
          )}
        </h2>
        {canEdit && <TileMenu tileId={tile.id} size={tile.size} first={first} last={last} name={name} />}
      </div>
      <div className="mt-2 min-h-0 flex-1">
        {tile.report ? (
          <Suspense fallback={<TileSkeleton />}>
            <TileBody actor={actor} reportId={tile.report.id} range={range} />
          </Suspense>
        ) : (
          <p className="flex items-start gap-2 py-4 text-[0.8rem] text-muted-foreground">
            <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" />
            This report is private to its owner now, so it&apos;s hidden here.
          </p>
        )}
      </div>
    </section>
  );
}

async function TileBody({ actor, reportId, range }: { actor: Actor; reportId: string; range: RangePresetValue | null }) {
  let result: Awaited<ReturnType<typeof saved.runSavedReport>>["result"] | null = null;
  try {
    result = (await saved.runSavedReport(actor, { id: reportId, rangePreset: range ?? undefined })).result;
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
  }
  if (result) {
    return (
      <>
        <p className="-mt-1.5 mb-2 text-[0.75rem] text-muted-foreground">{result.metric.snapshot ? "Right now" : formatDayRange(result.range.fromDay, result.range.toDay)}</p>
        <ReportView result={result} size="compact" />
      </>
    );
  }
  // For example a custom field it uses was archived.
  return (
    <p role="alert" className="flex items-start gap-2 py-4 text-[0.8rem]">
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      This report can&apos;t run right now. Open it to fix its settings.
    </p>
  );
}

function TileSkeleton() {
  return (
    <div aria-hidden className="grid gap-2.5 py-1">
      <Skeleton className="h-3 w-3/4" />
      <Skeleton className="h-3 w-1/2" />
      <Skeleton className="h-3 w-2/3" />
      <Skeleton className="h-3 w-1/3" />
    </div>
  );
}

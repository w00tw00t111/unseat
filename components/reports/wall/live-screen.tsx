"use client";

// The live board for signed-in staff: refreshes through a server action.

import { liveBoardAction } from "@/app/(app)/reports/live/actions";
import type { WallboardData } from "@/lib/services/wallboards";
import { WallboardScreen, type LoadResult } from "./wallboard-screen";

const load = async (): Promise<LoadResult> => ({ ok: true, data: await liveBoardAction() });

export function LiveScreen({ initial }: { initial: WallboardData }) {
  return <WallboardScreen initial={initial} load={load} variant="page" />;
}

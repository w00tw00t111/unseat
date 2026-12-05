"use server";

// The live board's refresh, for signed-in staff at /reports/live.

import { requireStaff } from "@/lib/auth/session";
import * as wallboards from "@/lib/services/wallboards";

export async function liveBoardAction(): Promise<wallboards.WallboardData> {
  const { actor } = await requireStaff();
  return wallboards.liveBoard(actor);
}

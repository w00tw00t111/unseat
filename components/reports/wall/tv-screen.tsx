"use client";

// The wallboard on a TV: polls its own link's JSON route.

import { WallboardScreen, type LoadResult } from "./wallboard-screen";
import type { WallboardData } from "@/lib/services/wallboards";

export function TvScreen({ token, initial }: { token: string; initial: WallboardData }) {
  const load = async (): Promise<LoadResult> => {
    const res = await fetch(`/api/wall/${encodeURIComponent(token)}`, { cache: "no-store" });
    if (res.status === 404) return { ok: false, gone: true };
    if (!res.ok) return { ok: false, gone: false };
    return { ok: true, data: (await res.json()) as WallboardData };
  };
  return <WallboardScreen initial={initial} load={load} variant="tv" />;
}

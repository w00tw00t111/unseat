// /wall/uw_<token>: a TV wallboard. Open the link on the office screen and
// leave it; it refreshes itself. There's no sign-in: the secret link is the
// key, and it shows team totals only (lib/services/wallboards.ts).
//
// Outside the signed-in area on purpose, so it never redirects a TV to the
// sign-in page.

import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { TvScreen } from "@/components/reports/wall/tv-screen";
import { wallboardActor } from "@/lib/auth/actor";
import { CLIENT_IP_HEADER_NAME } from "@/lib/auth/client-ip";
import * as wallboards from "@/lib/services/wallboards";
import { cn } from "@/lib/utils";

// The URL holds a secret: keep it out of search engines and other sites' logs.
export const metadata: Metadata = { title: "Wallboard", robots: { index: false, follow: false }, referrer: "no-referrer" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

function Message({ title, detail }: { title: string; detail: string }) {
  return (
    <main className="grid min-h-dvh place-items-center p-8 text-center">
      <div className="max-w-md">
        <h1 className="text-xl">{title}</h1>
        <p className="mt-2 text-muted-foreground">{detail}</p>
      </div>
    </main>
  );
}

export default async function WallboardPage({ params }: PageProps<"/wall/[token]">) {
  await connection();
  const { token } = await params;
  // Only the proxy's own header, never X-Forwarded-For (lib/auth/client-ip.ts).
  const link = await wallboards.openWallboardLink(token, (await headers()).get(CLIENT_IP_HEADER_NAME) || null);
  if (link.status === "rate_limited") {
    return <Message title="Too many requests" detail="Wait a minute, then reload the page." />;
  }
  if (link.status === "not_found") {
    return <Message title="This wallboard link doesn't work" detail="It may have been turned off or replaced. Ask an admin for a new link (Reports › Wallboards)." />;
  }
  const initial = await wallboards.wallboardData(wallboardActor(link.id), link.id);
  return (
    <main className={cn("min-h-dvh", CHART_COLORS)}>
      <TvScreen token={token} initial={initial} />
    </main>
  );
}

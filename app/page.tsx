// "/" for signed-out visitors: the public landing page.
//
// The proxy (lib/auth/proxy-check.ts, checkHome) answers first: a new install
// gets a 307 to /setup and signed-in staff a 307 to /tickets, so this page
// only renders for everyone else. It reads nothing from the database, so it
// is built once and served as a static file.

import { LandingPage } from "@/components/landing/landing-page";
import { landingMetadata } from "@/components/landing/metadata";

export const metadata = landingMetadata;

export default function Home() {
  return <LandingPage />;
}

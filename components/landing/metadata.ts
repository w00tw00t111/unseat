// Title, description and share card for the landing page.
//
// The share image path is relative on purpose. A fixed metadataBase would be
// baked in at build time, and one Docker image serves installs at many
// addresses, so Next.js fills in its own fallback origin instead.

import type { Metadata } from "next";

const description =
  "Open-source helpdesk for IT teams. Email in, AI triage and answers from your knowledge base, a hand-off to your team for the rest. Onboarding and offboarding runbooks, and a Power BI connection. Bring your own OpenAI or Anthropic key. $0 per seat, MIT licence.";

export const landingMetadata: Metadata = {
  title: { absolute: "Unseat · Open-source helpdesk for IT teams, $0 per seat" },
  description,
  openGraph: {
    type: "website",
    siteName: "Unseat",
    title: "Unseat · Open-source helpdesk for IT teams, $0 per seat",
    description,
    images: [{ url: "/landing/share.jpg", width: 1200, height: 630, alt: "The Unseat landing page beside a ticket the AI has triaged." }],
  },
  twitter: { card: "summary_large_image" },
};

// The "Deploy to Vercel" button URL.
//
// It clones this repo into the visitor's Vercel account and provisions:
//   - Neon Postgres (sets DATABASE_URL and DATABASE_URL_UNPOOLED)
//   - a Vercel Blob store (sets BLOB_READ_WRITE_TOKEN)
//   - Resend (sets RESEND_API_KEY)
// Docs: https://vercel.com/docs/deploy-button
//
// The README embeds the exact URL built here; deploy-button.test.ts keeps them in sync.

export const REPO_URL = "https://github.com/w00tw00t111/unseat";

export const DEPLOY_STORES = [
  { type: "integration", integrationSlug: "neon", productSlug: "neon", protocol: "storage" },
  { type: "blob", access: "private" },
  { type: "integration", integrationSlug: "resend", productSlug: "resend-email" },
] as const;

export function deployButtonUrl(): string {
  const params = new URLSearchParams({
    "repository-url": REPO_URL,
    "project-name": "unseat",
    "repository-name": "unseat",
    stores: JSON.stringify(DEPLOY_STORES),
  });
  return `https://vercel.com/new/clone?${params.toString()}`;
}

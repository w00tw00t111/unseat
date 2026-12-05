import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // One self-contained server folder for the Docker image (Azure Container
  // Apps runs the same image). Vercel ignores this and builds its own way.
  output: "standalone",

  // Lets several dev servers share one working tree, each with its own build
  // folder (e.g. NEXT_DIST_DIR=.next-inbox). Unset everywhere else.
  distDir: process.env.NEXT_DIST_DIR || ".next",

  // Next.js 16 defaults. Pages that read the database per request use
  // `export const instant = false` (see docs/decisions.md D30).
  cacheComponents: true,
  partialPrefetching: true,

  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

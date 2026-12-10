import type { NextConfig } from "next";

/** The documentation is also served on its own host; keep in step with site.docsHost. */
const DOCS_HOST = "docs.rexo.email";

const nextConfig: NextConfig = {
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
  async rewrites() {
    return {
      // On docs.rexo.email the docs sit at the root: "/" shows /docs and
      // "/warm-up" shows /docs/warm-up. Framework assets, the API and paths
      // already under /docs pass through untouched.
      beforeFiles: [
        { source: "/", has: [{ type: "host", value: DOCS_HOST }], destination: "/docs" },
        {
          source: "/:path((?!_next/|docs(?:/|$)|api/|icon\\.svg|opengraph-image|robots\\.txt|sitemap\\.xml|manifest\\.webmanifest).+)",
          has: [{ type: "host", value: DOCS_HOST }],
          destination: "/docs/:path",
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;

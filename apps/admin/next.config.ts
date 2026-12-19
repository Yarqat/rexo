import type { NextConfig } from "next";

// Development only: where to forward /api/* so the browser sees one origin.
const apiProxy =
  process.env.NODE_ENV === "production" ? "" : (process.env.REXO_API_PROXY ?? "").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  // Caddy sends /admin* here (contract section 3).
  basePath: "/admin",
  output: "standalone",
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async redirects() {
    // Sequences became workflows; a migrated sequence keeps its id.
    return [{ source: "/campaigns/sequences/:path*", destination: "/campaigns/workflows/:path*", permanent: false }];
  },
  async rewrites() {
    if (!apiProxy) return [];
    return [{ source: "/api/:path*", destination: `${apiProxy}/api/:path*`, basePath: false }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // An admin console has no reason to be framed, sniffed or indexed.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;

import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Inside the monorepo, dependencies are linked from the workspace root, so both
// the bundler and the standalone file tracer must start there. The Docker image
// is built from this directory alone, where the app is its own root.
const workspaceRoot = path.join(__dirname, "../..");
const root = fs.existsSync(path.join(workspaceRoot, "pnpm-workspace.yaml")) ? workspaceRoot : __dirname;

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  poweredByHeader: false,
  // These talk to sockets and the file system; they run as plain Node modules, not bundled.
  serverExternalPackages: ["imapflow", "nodemailer", "ioredis", "sanitize-html", "htmlparser2", "postcss", "libmime", "iconv-lite"],
  turbopack: {
    root,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;

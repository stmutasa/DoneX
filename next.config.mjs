// Identifies this build. Baked into both the client bundle and the server at
// build time (via `env`), so a running client can compare itself against the
// deployed server and notice when it is out of date — an installed PWA can
// otherwise keep an old bundle alive for days.
//
// It MUST come from the environment: this config is evaluated once per
// compilation (server and client separately), so generating a value here
// would hand the two halves different ids and fake a permanent update prompt.
// The Dockerfile stamps one per image build; "dev" disables the check.
const buildId =
  process.env.NEXT_PUBLIC_BUILD_ID?.trim() ||
  process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ||
  "dev";

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  serverExternalPackages: ["better-sqlite3"],
  eslint: { ignoreDuringBuilds: true },
  env: { NEXT_PUBLIC_BUILD_ID: buildId },
  // Pictures are served as they are. Next's resizing address would answer
  // anyone and write to the disk, and nothing here uses it.
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "*": ["node_modules/sharp/**", "node_modules/@img/**", "node_modules/typescript/**"],
  },
  // A tab already visited opens without asking the server for it again. The
  // pages hold no data of their own; their lists are always asked for.
  experimental: { staleTimes: { dynamic: 1800, static: 1800 } },
  ...(buildId === "dev" ? {} : { generateBuildId: async () => buildId }),
  headers: async () => [
    {
      source: "/sw.js",
      headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Service-Worker-Allowed", value: "/" },
      ],
    },
    {
      // Without this the lists go out uncompressed, ten times the size: Next
      // keeps the type a route sets as a list, and its gzip only knows plain
      // text. It overrides the route's own type, so only for routes that
      // answer JSON and nothing else (src/lib/nextConfig.test.ts checks).
      source:
        "/api/:list(tasks|notes|inbox|logbook|joint|projects|trips|usage|stats|tags|settings|calendar|nearby)/:rest*",
      headers: [{ key: "Content-Type", value: "application/json" }],
    },
  ],
};

export default nextConfig;

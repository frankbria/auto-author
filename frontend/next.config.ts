import type { NextConfig } from "next";
import path from "node:path";

// HeyCatch's built-in short-link platforms: /<char> → utm_source=<platform>.
const HEYCATCH_SHORT_LINK_PLATFORMS: Record<string, string> = {
  x: "x",
  f: "facebook",
  i: "instagram",
  r: "reddit",
  l: "linkedin",
  t: "tiktok",
  y: "youtube",
  h: "threads",
  p: "pinterest",
};

const nextConfig: NextConfig = {
  // Next generates AGENTS.md and CLAUDE.md on every `next dev` start (#611).
  // Turned off rather than ignored: this repo already has a considered root
  // CLAUDE.md, and a second auto-generated instruction file one directory down
  // competes with it silently — every agent session started in `frontend/`
  // would read the generated one as project instructions. They were also
  // untracked and unignored, so any `git add -A` mid-task swept them in.
  // `frontend/.gitignore` still lists both as a second line of defence, in case
  // a future Next version regenerates them regardless of this flag.
  agentRules: false,

  // Emit a self-contained server bundle at .next/standalone for container images
  // (#427). This is additive: `next build` still produces the normal .next output,
  // so `next start` — which the current PM2 deploy uses — keeps working unchanged.
  output: "standalone",
  // Pin the trace root to this directory. The repo root carries its own
  // package.json (a PM2 shell), so Next walked further up and rooted the trace at
  // the home directory — emitting the server at
  // .next/standalone/projects/auto-author/frontend/server.js and sweeping ~/.nvm
  // into a 197 MB bundle. Pinning it puts the entrypoint at the documented
  // .next/standalone/server.js, which is what the Dockerfile COPYs.
  outputFileTracingRoot: path.join(__dirname),

  // No `X-Powered-By: Next.js` on every answer (#814).
  poweredByHeader: false,

  // Enable SWC minification and optimization
  // swcMinify: true,

  // Explicitly enable SWC compilation
  compiler: {
    // This ensures SWC is used even with custom Babel config
    styledComponents: true,
  },

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          // Content-Security-Policy is set per-request in src/middleware.ts
          // (#190) — it carries a nonce, which a static header can't.
          {
            // No includeSubDomains (#814): a browser keeps it for the year, and
            // it would cover every name under the domain, including ones not
            // yet chosen. Adding it later is one line; taking it back is not.
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Permissions-Policy',
            // microphone=(self): voice input (VoiceTextInput) needs getUserMedia
            // on our own origin (#772). () blocked it with no user-side fix.
            value: 'camera=(), microphone=(self), geolocation=()',
          },
        ],
      },
    ];
  },

  async redirects() {
    return [
      // HeyCatch short links (its guide, step 4): /a-/z and /0-/9 send a visitor
      // to the home page with the channel in utm_* tags, which the analytics keep.
      // No real route is one character long; if one is ever added, leave its
      // character out of both the list and the pattern.
      ...Object.entries(HEYCATCH_SHORT_LINK_PLATFORMS).map(([char, platform]) => ({
        source: `/${char}`,
        destination: `/?utm_source=${platform}&utm_campaign=heycatch&utm_content=${char}`,
        statusCode: 302 as const,
      })),
      {
        source: '/:char([a-z0-9])',
        destination: '/?utm_campaign=heycatch&utm_content=:char',
        statusCode: 302 as const,
      },
      {
        source: '/sign-in',
        destination: '/sign-in/',
        permanent: true,
      },
      {
        source: '/sign-up',
        destination: '/sign-up/',
        permanent: true,
      },
      // Legacy chapter URL: the book page opens the chapter named in ?chapter=
      // (#855). A redirect here, not a page, so no editor ever mounts (#1094).
      {
        source: '/dashboard/books/:bookId/chapters/:chapterId',
        destination: '/dashboard/books/:bookId?chapter=:chapterId',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;

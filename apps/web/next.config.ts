import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

/** No page of this app may be framed, which rules out clickjacking. */
const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  // For the production image: a server with only the files it needs. Not the
  // default, because `next start` does not support it.
  ...(process.env['NEXT_OUTPUT'] === 'standalone' && {
    output: 'standalone',
    outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  }),
  // Workspace packages export TypeScript sources (D20).
  transpilePackages: ['@codearbiter/shared'],
  images: { unoptimized: true },
  poweredByHeader: false,
  headers: () => Promise.resolve([{ source: '/:path*', headers: SECURITY_HEADERS }]),
};

export default config;

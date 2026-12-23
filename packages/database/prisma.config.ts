import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Variables already set in the environment win over the file.
const envFile = new URL('../../.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

// `prisma generate` runs on install, where there is no database to point at.
const url = process.env['DATABASE_URL'];

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  ...(url ? { datasource: { url } } : {}),
});

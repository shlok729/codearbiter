import { createDatabase, seedDatabase } from '../src/index.ts';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL is not set');

const db = createDatabase({ url });
try {
  const report = await seedDatabase(db, process.env);
  console.log(
    `Admin ${report.adminCreated ? 'created' : 'already present'}; ` +
      `problems added: ${report.problemsCreated.join(', ') || 'none'}`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Seeding failed');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}

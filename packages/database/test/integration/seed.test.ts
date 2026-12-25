import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { seedDatabase, verifyPassword } from '../../src/index.ts';
import { useDatabase } from './support.ts';

const database = useDatabase();
const PACKAGE_DIR = fileURLToPath(new URL('../..', import.meta.url));

const env = {
  SEED_ADMIN_USERNAME: 'root',
  SEED_ADMIN_EMAIL: 'Root@Example.test',
  SEED_ADMIN_PASSWORD: 'a long test password',
};

describe('seed', () => {
  it('creates an admin and published problems with sample and hidden tests', async () => {
    const db = database.db();
    const report = await seedDatabase(db, env);
    expect(report.adminCreated).toBe(true);
    expect(report.problemsCreated).toHaveLength(12);

    const admin = await db.user.findUniqueOrThrow({ where: { email: 'root@example.test' } });
    expect(admin.role).toBe('ADMIN');
    expect(admin.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(admin.passwordHash, env.SEED_ADMIN_PASSWORD)).toBe(true);

    const problems = await db.problem.findMany({
      include: { publishedVersion: { include: { testCases: true } } },
    });
    expect(problems).toHaveLength(12);
    // The first four problems have three hidden tests, the curated ones 5 to 8.
    const starters = ['sum-of-two', 'maximum-of-list', 'reverse-a-word', 'count-primes'];
    for (const problem of problems) {
      const tests = problem.publishedVersion?.testCases ?? [];
      const hidden = tests.filter((test) => !test.isSample).length;
      expect(tests.filter((test) => test.isSample)).toHaveLength(2);
      if (starters.includes(problem.slug)) expect(hidden).toBe(3);
      else expect([problem.slug, hidden >= 5 && hidden <= 8]).toEqual([problem.slug, true]);
    }
  });

  it('changes nothing when run again, including through the script', async () => {
    const db = database.db();
    const snapshot = () =>
      Promise.all([
        db.user.findMany({ orderBy: { id: 'asc' } }),
        db.problem.findMany({ orderBy: { id: 'asc' } }),
        db.problemVersion.findMany({ orderBy: { id: 'asc' } }),
        db.testCase.findMany({ orderBy: { id: 'asc' } }),
      ]);
    const before = await snapshot();

    const output = execFileSync('node', ['prisma/seed.ts'], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, ...env, DATABASE_URL: database.url() },
      encoding: 'utf8',
    });
    expect(output).toContain('Admin already present; problems added: none');
    expect(await snapshot()).toEqual(before);
  });

  it('refuses to promote an existing account', async () => {
    const db = database.db();
    await db.user.create({
      data: { username: 'squatter', email: 'taken@example.test', passwordHash: 'x' },
    });
    await expect(
      seedDatabase(db, { ...env, SEED_ADMIN_EMAIL: 'taken@example.test' }),
    ).rejects.toThrow('not an admin');
    const user = await db.user.findUniqueOrThrow({ where: { email: 'taken@example.test' } });
    expect(user.role).toBe('USER');
  });

  it('has no default credentials', async () => {
    await expect(seedDatabase(database.db(), {})).rejects.toThrow(
      'SEED_ADMIN_USERNAME, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD',
    );
  });
});

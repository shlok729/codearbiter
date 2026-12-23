import { RegisterRequest } from '@codearbiter/shared';
import type { Database } from './client.ts';
import { hashPassword } from './passwords.ts';
import { SEED_PROBLEMS, type SeedProblem } from './seed-data.ts';

export interface SeedReport {
  adminCreated: boolean;
  problemsCreated: string[];
}

/** Adds the admin account and the starter problems. Existing rows are left alone. */
export async function seedDatabase(db: Database, env: NodeJS.ProcessEnv): Promise<SeedReport> {
  const parsed = RegisterRequest.safeParse({
    username: env['SEED_ADMIN_USERNAME'],
    email: env['SEED_ADMIN_EMAIL'],
    password: env['SEED_ADMIN_PASSWORD'],
  });
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => `SEED_ADMIN_${String(issue.path[0]).toUpperCase()}`);
    throw new Error(`Set valid values for: ${[...new Set(fields)].join(', ')}`);
  }
  const { username, email, password } = parsed.data;

  let admin = await db.user.findUnique({ where: { email }, select: { id: true, role: true } });
  const adminCreated = !admin;
  // Never promote an account: anyone could have registered this address first.
  if (admin && admin.role !== 'ADMIN') {
    throw new Error('SEED_ADMIN_EMAIL belongs to an account that is not an admin');
  }
  admin ??= await db.user.create({
    data: { username, email, passwordHash: await hashPassword(password), role: 'ADMIN' },
    select: { id: true, role: true },
  });

  const problemsCreated: string[] = [];
  for (const problem of SEED_PROBLEMS) {
    if (await db.problem.findUnique({ where: { slug: problem.slug }, select: { id: true } })) {
      continue;
    }
    await createPublishedProblem(db, admin.id, problem);
    problemsCreated.push(problem.slug);
  }
  return { adminCreated, problemsCreated };
}

async function createPublishedProblem(db: Database, adminId: string, seed: SeedProblem) {
  const tests = [
    ...seed.samples.map((test) => ({ isSample: true, test })),
    ...seed.hidden.map((test) => ({ isSample: false, test })),
  ].map(({ isSample, test: [input, expectedOutput] }, index) => ({
    ordinal: index + 1,
    isSample,
    input: Buffer.from(input),
    expectedOutput: Buffer.from(expectedOutput),
  }));

  await db.$transaction(async (tx) => {
    const problem = await tx.problem.create({ data: { slug: seed.slug, createdBy: adminId } });
    const version = await tx.problemVersion.create({
      data: {
        problemId: problem.id,
        versionNumber: 1,
        title: seed.title,
        statementMd: seed.statementMd,
        timeLimitMs: seed.timeLimitMs,
        memoryLimitMb: seed.memoryLimitMb,
        createdBy: adminId,
      },
    });
    await tx.testCase.createMany({
      data: tests.map((test) => ({ ...test, problemVersionId: version.id })),
    });
    await tx.problemVersion.update({
      where: { id: version.id },
      data: { state: 'PUBLISHED', publishedAt: new Date() },
    });
    await tx.problem.update({
      where: { id: problem.id },
      data: { publishedVersionId: version.id },
    });
  });
}

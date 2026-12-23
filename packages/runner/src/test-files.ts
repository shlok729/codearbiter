import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_EXPECTED_OUTPUT_BYTES, MAX_TEST_INPUT_BYTES } from '@codearbiter/shared';
import type { TestCase } from './judge.ts';

/** Reads a file after checking its size. */
export async function readLimited(path: string, maxBytes: number): Promise<Buffer> {
  const { size } = await stat(path);
  if (size > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
  return readFile(path);
}

/** Loads `NAME.in` and `NAME.out` pairs, with numbers in names sorted by value. */
export async function loadTests(directory: string): Promise<TestCase[]> {
  const files = new Set(await readdir(directory));
  const names = [...files]
    .filter((file) => file.endsWith('.in'))
    .map((file) => file.slice(0, -'.in'.length))
    .sort(new Intl.Collator('en', { numeric: true }).compare);
  if (names.length === 0) throw new Error(`No .in files in ${directory}`);

  const unpaired = [...files].filter(
    (file) => file.endsWith('.out') && !files.has(`${file.slice(0, -'.out'.length)}.in`),
  );
  unpaired.push(...names.filter((name) => !files.has(`${name}.out`)).map((name) => `${name}.in`));
  if (unpaired.length > 0) throw new Error(`Test files without a pair: ${unpaired.join(', ')}`);

  return Promise.all(
    names.map(async (name) => ({
      input: await readLimited(join(directory, `${name}.in`), MAX_TEST_INPUT_BYTES),
      expectedOutput: await readLimited(join(directory, `${name}.out`), MAX_EXPECTED_OUTPUT_BYTES),
    })),
  );
}

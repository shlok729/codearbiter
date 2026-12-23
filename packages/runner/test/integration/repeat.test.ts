import { describe, expect, it } from 'vitest';
import { judge, loadConfig } from '../../src/index.ts';
import { FIXTURES } from '../support/fixtures.ts';

const RUNS = 20;

// Fixtures run side by side; the 20 runs of each fixture are consecutive.
describe.concurrent('repeatability', { timeout: 300_000 }, () => {
  it.each(FIXTURES)(`$name gives $verdict in ${RUNS} consecutive runs`, async (fixture) => {
    const verdicts: string[] = [];
    for (let run = 0; run < RUNS; run++) {
      verdicts.push((await judge(fixture.request(), loadConfig())).verdict);
    }
    expect(verdicts).toEqual(Array<string>(RUNS).fill(fixture.verdict));
  });
});

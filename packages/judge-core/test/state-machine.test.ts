import { RunStatus } from '@codearbiter/shared';
import { describe, expect, it } from 'vitest';
import { assertTransition, canTransition } from '../src/index.ts';

describe('judge run state machine', () => {
  it('allows exactly the documented transitions', () => {
    const allowed = RunStatus.options.flatMap((from) =>
      RunStatus.options.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`),
    );
    expect(allowed.sort()).toEqual(
      [
        'QUEUED>COMPILING',
        'COMPILING>COMPILING',
        'COMPILING>JUDGING',
        'COMPILING>COMPLETED',
        'COMPILING>QUEUED',
        'JUDGING>COMPILING',
        'JUDGING>COMPLETED',
        'JUDGING>QUEUED',
      ].sort(),
    );
  });

  it('throws on an illegal transition', () => {
    expect(() => {
      assertTransition('COMPLETED', 'QUEUED');
    }).toThrow('COMPLETED to QUEUED');
    expect(() => {
      assertTransition('QUEUED', 'COMPILING');
    }).not.toThrow();
  });
});

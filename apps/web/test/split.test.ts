import { describe, expect, it } from 'vitest';
import { clampRatio } from '../src/lib/split';

const bounds = { size: 1000, minFirst: 200, minSecond: 400 };

describe('split sizes', () => {
  it('keep both panes at their minimum or more', () => {
    expect(clampRatio(0.5, bounds)).toBe(0.5);
    expect(clampRatio(0, bounds)).toBe(0.2);
    expect(clampRatio(1, bounds)).toBe(0.6);
  });

  it('share a space too small for both in proportion', () => {
    expect(clampRatio(0.9, { ...bounds, size: 500 })).toBeCloseTo(1 / 3);
  });

  it('are left alone before anything has a size', () => {
    expect(clampRatio(0.4, { ...bounds, size: 0 })).toBe(0.4);
  });
});

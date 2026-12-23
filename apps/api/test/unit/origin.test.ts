import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { requireOrigin } from '../../src/middleware/origin.ts';

const check = requireOrigin('https://judge.example');

function passes(method: string, origin?: string): boolean {
  let called = false;
  const headers = origin === undefined ? {} : { origin };
  const req = { method, headers } as unknown as Request;
  try {
    void check(req, {} as unknown as Response, () => (called = true));
  } catch {
    return false;
  }
  return called;
}

describe('the Origin check', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('requires the exact origin on %s', (method) => {
    expect(passes(method, 'https://judge.example')).toBe(true);
    for (const origin of [
      undefined,
      'null',
      'http://judge.example',
      'https://judge.example.evil.test',
      'https://judge.example:8443',
    ]) {
      expect(passes(method, origin)).toBe(false);
    }
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])('lets %s through', (method) => {
    expect(passes(method)).toBe(true);
  });
});

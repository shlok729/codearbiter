import { describe, expect, it } from 'vitest';
import { parseReport } from '../../src/report.ts';

const report = {
  v: 1,
  error: null,
  gvisor: false,
  exitCode: 0,
  signal: null,
  cpuTimeUs: 1,
  wallTimeUs: 1,
  memoryPeakBytes: 1,
  oomKills: 0,
  cpuLimitExceeded: false,
  wallLimitExceeded: false,
  memoryLimitExceeded: false,
  outputLimitExceeded: false,
  artifactLimitExceeded: false,
  stdoutBytes: 0,
  artifactBytes: 0,
  stderrTruncated: false,
  stderrBase64: '',
};
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

describe('parseReport', () => {
  it('accepts one valid line', () => {
    expect(parseReport(line(report))).toEqual({ ok: true, report });
  });

  it.each([
    ['nothing', ''],
    ['a missing newline', JSON.stringify(report)],
    ['two reports', line(report) + line(report)],
    ['text before the report', `x\n${line(report)}`],
    ['text that is not JSON', 'Error response from daemon: no such image\n'],
    ['an unknown field', line({ ...report, extra: 1 })],
    ['a missing field', line({ ...report, cpuTimeUs: undefined })],
    ['a wrong type', line({ ...report, cpuTimeUs: '1' })],
    ['a negative count', line({ ...report, oomKills: -1 })],
    ['another version', line({ ...report, v: 2 })],
  ])('rejects %s', (_name, text) => {
    expect(parseReport(text).ok).toBe(false);
  });

  it('does not quote program output from a report that was cut short', () => {
    const text = line({ ...report, stderrBase64: 'c2VjcmV0' }).slice(0, -3);
    const parsed = parseReport(text);
    if (parsed.ok) throw new Error('accepted');
    expect(parsed.error).toContain('"exitCode":0');
    expect(parsed.error).not.toContain('c2Vj');
  });

  it('passes on a fault reported by the supervisor', () => {
    expect(parseReport(line({ v: 1, error: 'fork (errno 11)' }))).toEqual({
      ok: false,
      error: 'supervisor: fork (errno 11)',
    });
  });

  it('keeps Docker errors readable', () => {
    expect(parseReport('Error: no such image\n')).toMatchObject({
      error: expect.stringContaining('no such image') as string,
    });
  });
});

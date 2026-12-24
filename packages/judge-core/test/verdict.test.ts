import { describe, expect, it } from 'vitest';
import { classifyCompile, classifyRun, type ExecutionReport } from '../src/index.ts';

const clean: ExecutionReport = {
  exitCode: 0,
  signal: null,
  cpuTimeUs: 1000,
  wallTimeUs: 1000,
  memoryPeakBytes: 1_000_000,
  oomKills: 0,
  cpuLimitExceeded: false,
  wallLimitExceeded: false,
  memoryLimitExceeded: false,
  outputLimitExceeded: false,
  artifactLimitExceeded: false,
};
const killed = { exitCode: null, signal: 9 };

const run = (report: Partial<ExecutionReport> | null, dockerOomKilled = false) =>
  classifyRun({ report: report && { ...clean, ...report }, dockerOomKilled });
const compile = (report: Partial<ExecutionReport> | null, dockerOomKilled = false, text = '') =>
  classifyCompile({ report: report && { ...clean, ...report }, dockerOomKilled }, text);

describe('classifyRun', () => {
  it('treats a missing report as an infrastructure error', () => {
    expect(run(null)).toEqual({ kind: 'INFRASTRUCTURE_ERROR' });
  });

  it('treats a missing report with a Docker OOM kill as MLE', () => {
    expect(run(null, true)).toEqual({ kind: 'FAILED', outcome: 'MLE', reason: null });
  });

  it('passes a clean exit on to output comparison', () => {
    expect(run({})).toEqual({ kind: 'FINISHED' });
  });

  it.each([
    ['output limit', { outputLimitExceeded: true, ...killed }, 'RE', 'OUTPUT_LIMIT'],
    ['OOM kill', { oomKills: 1, ...killed }, 'MLE', null],
    ['OOM kill of a child process only', { oomKills: 1 }, 'MLE', null],
    ['memory limit enforced by the supervisor', { memoryLimitExceeded: true, ...killed }, 'MLE', null],
    ['CPU limit', { cpuLimitExceeded: true, ...killed }, 'TLE', null],
    ['wall limit', { wallLimitExceeded: true, ...killed }, 'TLE', null],
    ['CPU limit crossed just before a clean exit', { cpuLimitExceeded: true }, 'TLE', null],
    ['signal', { exitCode: null, signal: 11 }, 'RE', null],
    ['non-zero exit', { exitCode: 3 }, 'RE', null],
  ] as const)('classifies %s', (_name, report, outcome, reason) => {
    expect(run(report)).toEqual({ kind: 'FAILED', outcome, reason });
  });

  it('treats a language heap limit as MLE, but not for output overflow', () => {
    const report = { ...clean, exitCode: 3 };
    const classify = (extra: Partial<ExecutionReport>) =>
      classifyRun({ report: { ...report, ...extra }, dockerOomKilled: false, heapExhausted: true });
    expect(classify({})).toEqual({ kind: 'FAILED', outcome: 'MLE', reason: null });
    expect(classify({ outputLimitExceeded: true })).toMatchObject({ outcome: 'RE' });
  });

  it('applies the documented order when several conditions hold', () => {
    const all = { outputLimitExceeded: true, oomKills: 1, cpuLimitExceeded: true, ...killed };
    expect(run(all)).toMatchObject({ outcome: 'RE', reason: 'OUTPUT_LIMIT' });
    expect(run({ ...all, outputLimitExceeded: false })).toMatchObject({ outcome: 'MLE' });
    expect(run({ ...all, outputLimitExceeded: false, oomKills: 0 })).toMatchObject({
      outcome: 'TLE',
    });
  });
});

describe('classifyCompile', () => {
  it('distinguishes success, user errors, limits and infrastructure errors', () => {
    expect(compile({})).toEqual({ kind: 'COMPILED' });
    expect(compile({ exitCode: 1 })).toEqual({ kind: 'COMPILE_ERROR', reason: null });
    expect(compile(null)).toEqual({ kind: 'INFRASTRUCTURE_ERROR' });
    expect(compile(null, true)).toEqual({ kind: 'COMPILE_ERROR', reason: 'COMPILE_LIMIT' });
  });

  it.each([
    { oomKills: 1, exitCode: 1 },
    { cpuLimitExceeded: true, ...killed },
    { wallLimitExceeded: true, ...killed },
    { artifactLimitExceeded: true },
  ])('reports COMPILE_LIMIT for %j', (report) => {
    expect(compile(report)).toEqual({ kind: 'COMPILE_ERROR', reason: 'COMPILE_LIMIT' });
  });

  it('recognises file limits from the compiler driver message', () => {
    const text = 'g++: fatal error: File size limit exceeded signal terminated program as';
    expect(compile({ exitCode: 1 }, false, text)).toEqual({
      kind: 'COMPILE_ERROR',
      reason: 'COMPILE_LIMIT',
    });
  });
});

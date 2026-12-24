#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { constants } from 'node:os';
import { parseArgs } from 'node:util';
import {
  Language,
  MAX_SOURCE_BYTES,
  ProblemLimits,
  type JudgeResult,
} from '@codearbiter/shared';
import { z } from 'zod';
import { loadConfig, type RunnerConfig } from './config.ts';
import { InfrastructureError } from './errors.ts';
import { judge, type JudgeRequest } from './judge.ts';
import { loadTests, readLimited } from './test-files.ts';

const USAGE = `Usage: arbiter-runner run --language cpp20|java|python --source FILE
         --tests DIR [--time-limit-ms 1000] [--memory-limit-mb 256] [--json]

DIR holds pairs of files: NAME.in and NAME.out.

Exit codes: 0 judged (any user verdict), 1 judge failure (IE), 2 invalid usage,
130 or 143 interrupted.

Environment: SANDBOX_RUNTIME (runc or runsc), JUDGE_CPUSET, JUDGE_JOB_ROOT,
JUDGE_INSTANCE_ID, SANDBOX_IMAGE_CPP20, SANDBOX_IMAGE_JAVA, SANDBOX_IMAGE_PYTHON
`;

interface Invocation {
  request: JudgeRequest;
  config: RunnerConfig;
  json: boolean;
}

async function parseInvocation(argv: string[]): Promise<Invocation> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      language: { type: 'string' },
      source: { type: 'string' },
      tests: { type: 'string' },
      'time-limit-ms': { type: 'string', default: '1000' },
      'memory-limit-mb': { type: 'string', default: '256' },
      json: { type: 'boolean', default: false },
    },
  });
  if (positionals.length !== 1 || positionals[0] !== 'run') throw new Error('Expected: run');
  if (!values.language || !values.source || !values.tests) {
    throw new Error('--language, --source and --tests are required');
  }
  const language = Language.safeParse(values.language.toUpperCase());
  if (!language.success) throw new Error(`Unknown language: ${values.language}`);
  const limits = ProblemLimits.safeParse({
    timeLimitMs: Number(values['time-limit-ms']),
    memoryLimitMb: Number(values['memory-limit-mb']),
  });
  if (!limits.success) throw new Error(z.prettifyError(limits.error));

  const config = loadConfig();
  if (!config.images[language.data]) throw new Error(`Language not available: ${language.data}`);

  return {
    config,
    json: values.json,
    request: {
      judgeRunId: randomUUID(),
      leaseToken: '0',
      language: language.data,
      limits: limits.data,
      source: await readLimited(values.source, MAX_SOURCE_BYTES),
      tests: await loadTests(values.tests),
    },
  };
}

function formatResult(result: JudgeResult): string {
  const measure = (timeMs: number | null, memoryKb: number | null) =>
    timeMs === null || memoryKb === null ? '' : `  ${timeMs} ms  ${memoryKb} KiB`;
  const reason = result.verdictReason ? ` (${result.verdictReason})` : '';
  return [
    `${result.verdict}${reason}${measure(result.timeMs, result.memoryKb)}`,
    ...result.tests.map(
      (test) => `  test ${test.ordinal}: ${test.outcome}${measure(test.timeMs, test.memoryKb)}`,
    ),
    ...(result.compileOutput ? ['', result.compileOutput.trimEnd()] : []),
  ].join('\n');
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(USAGE);
    return argv.length === 0 ? 2 : 0;
  }

  let invocation: Invocation;
  try {
    invocation = await parseInvocation(argv);
  } catch (error) {
    process.stderr.write(`${message(error)}\n\n${USAGE}`);
    return 2;
  }

  // Stay alive until the container and the job directory have been removed.
  const abort = new AbortController();
  let interruptedBy: 'SIGINT' | 'SIGTERM' | undefined;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      interruptedBy ??= signal;
      abort.abort();
    });
  }

  const { request, config, json } = invocation;
  let result: JudgeResult;
  try {
    result = await judge(request, config, abort.signal);
  } catch (error) {
    if (interruptedBy) {
      process.stderr.write('Interrupted\n');
      return 128 + constants.signals[interruptedBy];
    }
    // Anything else thrown here, such as a full disk, is also the judge's fault.
    const known = error instanceof InfrastructureError;
    const detail = !known && error instanceof Error ? error.stack : undefined;
    process.stderr.write(`Judge failure: ${detail ?? message(error)}\n`);
    result = {
      verdict: 'IE',
      verdictReason: null,
      timeMs: null,
      memoryKb: null,
      compileOutput: null,
      tests: [],
    };
  }
  process.stdout.write(`${json ? JSON.stringify(result, null, 2) : formatResult(result)}\n`);
  return result.verdict === 'IE' ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));

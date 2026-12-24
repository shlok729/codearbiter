import { z } from 'zod';

const count = z.int().min(0);

const MeasuredReport = z.strictObject({
  v: z.literal(1),
  error: z.null(),
  /** Whether the sandbox ran on gVisor's kernel. */
  gvisor: z.boolean(),
  exitCode: count.max(255).nullable(),
  signal: count.max(64).nullable(),
  cpuTimeUs: count,
  wallTimeUs: count,
  memoryPeakBytes: count,
  oomKills: count,
  cpuLimitExceeded: z.boolean(),
  wallLimitExceeded: z.boolean(),
  /** Only from supervisors that enforce the memory limit themselves. */
  memoryLimitExceeded: z.boolean(),
  outputLimitExceeded: z.boolean(),
  artifactLimitExceeded: z.boolean(),
  stdoutBytes: count,
  artifactBytes: count,
  stderrTruncated: z.boolean(),
  stderrBase64: z.base64(),
});

const FaultReport = z.strictObject({ v: z.literal(1), error: z.string() });

export type SupervisorReport = z.infer<typeof MeasuredReport>;

export type ParsedReport = { ok: true; report: SupervisorReport } | { ok: false; error: string };

/**
 * For error messages, which are logged. A report that was cut short can end in
 * the program's stderr, and a program can print its hidden input there.
 */
const excerpt = (text: string) => (text.split('"stderrBase64"')[0] ?? '').slice(0, 300).trim();

/** Accepts exactly one JSON line and nothing else. */
export function parseReport(text: string): ParsedReport {
  if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) {
    // Docker's own errors arrive here too, so keep the start of the text.
    return { ok: false, error: `no supervisor report: ${excerpt(text) || '(empty)'}` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: `no supervisor report: ${excerpt(text)}` };
  }
  const parsed = z.union([MeasuredReport, FaultReport]).safeParse(value);
  if (!parsed.success) return { ok: false, error: 'malformed supervisor report' };
  if (parsed.data.error !== null) return { ok: false, error: `supervisor: ${parsed.data.error}` };
  return { ok: true, report: parsed.data };
}

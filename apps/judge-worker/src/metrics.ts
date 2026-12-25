import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from '@prometheus-io/client';
import type { OutboxBacklog, RunFacts, SettledRun, UnfinishedRuns } from '@codearbiter/database';
import { Language, Verdict } from '@codearbiter/shared';

// Counters describe this process since it started. PostgreSQL has the full history.
//
// Every known series starts at 0. Prometheus sees no increase in one that first
// appears as 1, so the first event of each kind would be missing from every rate.

const JUDGING_BUCKETS = [0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 45, 60, 120, 300, 600, 1800];

const triggerOf = (run: Pick<RunFacts, 'rejudge'>) => (run.rejudge ? 'rejudge' : 'submission');

const RUN_LABELS = Language.options.flatMap((language) =>
  ['submission', 'rejudge'].map((trigger) => ({ language, trigger })),
);

function createRegistry(): Registry {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  return registry;
}

/** A run can end in a worker, or as IE in the reaper. */
function outcomeMetrics(registry: Registry, source: 'worker' | 'reaper') {
  const registers = [registry];
  const verdicts = new Counter({
    name: 'codearbiter_verdicts_total',
    help: 'Judge runs completed by this process.',
    labelNames: ['language', 'verdict', 'trigger'],
    registers,
  });
  const timeToVerdict = new Histogram({
    name: 'codearbiter_time_to_verdict_seconds',
    help: 'From the creation of a run to its verdict, including waiting and retries.',
    labelNames: ['language', 'trigger'],
    buckets: JUDGING_BUCKETS,
    registers,
  });
  const retries = new Counter({
    name: 'codearbiter_infrastructure_failures_total',
    help: 'Runs that could not be judged, and were queued again or failed for good.',
    labelNames: ['source', 'outcome'],
    registers,
  });
  for (const labels of RUN_LABELS) {
    timeToVerdict.zero(labels);
    for (const verdict of Verdict.options) verdicts.inc({ ...labels, verdict }, 0);
  }
  for (const outcome of ['requeued', 'failed']) retries.inc({ source, outcome }, 0);

  /** Call only after the verdict is stored. */
  const completed = (run: RunFacts, verdict: Verdict, ageMs: number) => {
    const labels = { language: run.language, trigger: triggerOf(run) };
    verdicts.inc({ ...labels, verdict });
    timeToVerdict.observe(labels, ageMs / 1000);
  };
  return {
    completed,
    settled: (run: SettledRun) => {
      retries.inc({ source, outcome: run.outcome });
      if (run.outcome === 'failed') completed(run, 'IE', run.ageMs);
    },
  };
}

export type WorkerMetrics = ReturnType<typeof createWorkerMetrics>;

export function createWorkerMetrics(capacity: number) {
  const registry = createRegistry();
  const registers = [registry];
  new Gauge({
    name: 'codearbiter_worker_capacity',
    help: 'Runs this worker can judge at once.',
    registers,
  }).set(capacity);
  const queueWait = new Histogram({
    name: 'codearbiter_queue_wait_seconds',
    help: 'From the creation of a run to its first claim.',
    labelNames: ['language', 'trigger'],
    buckets: [0.05, 0.1, 0.25, 0.5, ...JUDGING_BUCKETS.slice(1)],
    registers,
  });
  const sandboxStart = new Histogram({
    name: 'codearbiter_sandbox_start_seconds',
    help: 'Creating and starting a container and collecting its output.',
    labelNames: ['stage'],
    buckets: [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.75, 1, 2, 5, 15],
    registers,
  });
  const sandboxExecute = new Histogram({
    name: 'codearbiter_sandbox_execute_seconds',
    help: 'Wall time of the compiler (stage compile) or the program (stage run).',
    labelNames: ['stage', 'language'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 20, 60],
    registers,
  });
  for (const labels of RUN_LABELS) queueWait.zero(labels);
  for (const stage of ['compile', 'run']) {
    sandboxStart.zero({ stage });
    for (const language of Language.options) sandboxExecute.zero({ stage, language });
  }
  return {
    registry,
    sandboxStart,
    sandboxExecute,
    ...outcomeMetrics(registry, 'worker'),
    claimed: (run: RunFacts & { attempt: number }) => {
      if (run.attempt > 1) return; // The rest was not spent in the queue.
      queueWait.observe({ language: run.language, trigger: triggerOf(run) }, run.ageMs / 1000);
    },
    activeRuns: new Gauge({
      name: 'codearbiter_active_runs',
      help: 'Runs this worker is judging.',
      registers,
    }),
    fencedWrites: new Counter({
      name: 'codearbiter_fenced_writes_total',
      help: 'Writes refused because this worker no longer held the lease.',
      registers,
    }),
  };
}

export interface Backlog {
  outbox: OutboxBacklog;
  runs: UnfinishedRuns;
  queue: { waiting: number; active: number };
}

export type PublisherMetrics = ReturnType<typeof createPublisherMetrics>;

/** `read` is called for every scrape. Every publisher reports the same backlog, so never add them up. */
export function createPublisherMetrics(read: () => Promise<Backlog>) {
  const registry = createRegistry();
  const registers = [registry];
  const outboxEvents = new Gauge({
    name: 'codearbiter_outbox_events',
    help: 'Outbox events not yet published, including retries that are not due.',
    labelNames: ['status'],
    registers,
  });
  const outboxAge = new Gauge({
    name: 'codearbiter_outbox_oldest_due_seconds',
    help: 'How long the oldest due event has been waiting. 0 when none is due.',
    registers,
  });
  const queueJobs = new Gauge({
    name: 'codearbiter_queue_jobs',
    help: 'Jobs in BullMQ.',
    labelNames: ['state'],
    registers,
  });
  const runs = new Gauge({
    name: 'codearbiter_unfinished_runs',
    help: 'Unfinished judge runs in PostgreSQL.',
    labelNames: ['status'],
    registers,
  });
  const up = new Gauge({
    name: 'codearbiter_backlog_readable',
    help: 'Whether the backlog could be read for this scrape. 0 means that its metrics are missing.',
    registers,
  });

  async function refresh(): Promise<void> {
    try {
      const backlog = await read();
      outboxEvents.set({ status: 'pending' }, backlog.outbox.pending);
      outboxEvents.set({ status: 'publishing' }, backlog.outbox.publishing);
      outboxAge.set(backlog.outbox.oldestDueSeconds ?? 0);
      for (const [status, count] of Object.entries(backlog.runs)) runs.set({ status }, count);
      for (const [state, count] of Object.entries(backlog.queue)) queueJobs.set({ state }, count);
      up.set(1);
    } catch {
      // Old numbers would look current, so report none.
      outboxAge.remove();
      for (const gauge of [outboxEvents, queueJobs, runs]) gauge.reset();
      up.set(0);
    }
  }
  return {
    registry,
    refresh,
    ...outcomeMetrics(registry, 'reaper'),
    reaped: new Counter({
      name: 'codearbiter_reaped_leases_total',
      help: 'Runs whose worker stopped renewing its lease.',
      registers,
    }),
    recovered: new Counter({
      name: 'codearbiter_recovered_jobs_total',
      help: 'Queued runs dispatched again because Redis had lost their job.',
      registers,
    }),
  };
}

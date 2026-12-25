// k6 scenarios, started by run.mjs. Each iteration is one user submitting one
// program and following its event stream until the verdict, as the web app does.
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';

const { origin, users, problems, programs, order } = JSON.parse(open('/bench/data.json'));
const ITERATIONS = Number(__ENV.ITERATIONS);
const wait = __ENV.PHASE !== 'burst';

const scenarios = {
  // As many as the judge can take: a new submission follows each verdict.
  saturated: { executor: 'shared-iterations', vus: 16, iterations: ITERATIONS, maxDuration: '60m' },
  // The same evenly spaced arrivals, however fast the judge is.
  steady: {
    executor: 'constant-arrival-rate',
    rate: Number(__ENV.RATE_PER_MINUTE),
    timeUnit: '1m',
    duration: `${Math.round((ITERATIONS * 60) / Number(__ENV.RATE_PER_MINUTE))}s`,
    preAllocatedVUs: 40,
    gracefulStop: '10m',
  },
  // Far more at once than the judge can take. Nobody waits.
  burst: { executor: 'shared-iterations', vus: 20, iterations: ITERATIONS, maxDuration: '5m' },
};

export const options = {
  scenarios: { [__ENV.PHASE]: scenarios[__ENV.PHASE] },
  // The certificate comes from Caddy's own authority.
  insecureSkipTLSVerify: true,
  summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max'],
};

const verdictSeconds = new Trend('submit_to_verdict_seconds');
const wrong = new Rate('wrong_or_missing_verdict');

export default function () {
  const program = programs[order[exec.scenario.iterationInTest % order.length]];
  const user = users[(exec.vu.idInTest - 1) % users.length];
  const headers = { Origin: origin, Cookie: user.cookie };
  const started = Date.now();
  const submitted = http.post(
    `${origin}/api/v1/submissions`,
    JSON.stringify({
      problemId: problems[program.problem],
      language: program.language,
      sourceCode: program.source,
    }),
    {
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'Idempotency-Key': `${__ENV.PHASE}-${exec.scenario.iterationInTest}`,
      },
      tags: { name: 'submit' },
    },
  );
  const accepted = check(submitted, { accepted: (reply) => reply.status === 202 });
  if (!wait) return;
  if (!accepted) {
    wrong.add(true);
    return;
  }
  // The API ends the stream after the verdict, so this returns at that moment.
  const stream = http.get(`${origin}/api/v1/submissions/${submitted.json('submissionId')}/events`, {
    headers,
    timeout: '14m',
    tags: { name: 'follow' },
  });
  verdictSeconds.add((Date.now() - started) / 1000);
  const events = [...String(stream.body).matchAll(/^event: submission\ndata: (.*)$/gm)];
  const last = events.length > 0 ? JSON.parse(events[events.length - 1][1]) : {};
  const right = check(last, { 'verdict is the expected one': (view) => view.verdict === program.verdict });
  wrong.add(!right);
}

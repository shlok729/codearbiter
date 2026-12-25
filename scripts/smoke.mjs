// Smoke test of the production stack: real images, Caddy, gVisor, Prometheus,
// Grafana, and a backup restored into a new database.
// Usage: pnpm test:smoke          (after scripts/build-images.sh)
//   KEEP=1 leaves the stack running, to look at, and prints how to remove it.
import console from 'node:console';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createStack, docker, ROOT, SUM, until } from './lib/stack.mjs';

const TLE = '#include <cstdio>\nint main(){for(volatile int i=0;;)i=i+1;}\n';
const PASSWORD = 'correct horse battery';

let failures = 0;
function check(name, passed, detail = '') {
  if (!passed) failures += 1;
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` (${detail})`}`);
}

const stack = await createStack('smoke', { JUDGE_WORKERS: 2 });
const { compose, sql } = stack;
const backups = mkdtempSync(join(tmpdir(), 'codearbiter-smoke-backup-'));
const visitors = [];

try {
  stack.up();
  console.log(`# ${stack.project} is up; ${stack.seed()}`);

  // --- Entrance ---
  const page = await stack.send('GET', '/login');
  check('the web app is served over HTTPS', page.status === 200 && page.text.includes('<html'));
  const hidden = await Promise.all(['/metrics', '/readyz', '/healthz'].map((path) => stack.send('GET', path)));
  check('/metrics, /readyz and /healthz are not public', hidden.every((reply) => reply.status === 404));
  const published = compose(['ps', '--format', '{{.Service}} {{.Ports}}'])
    .split('\n')
    .filter((line) => line.includes('->'))
    .map((line) => line.split(' ')[0]);
  check(
    'only Caddy, and Prometheus and Grafana on loopback, have host ports',
    [...new Set(published)].sort().join() === 'caddy,grafana,prometheus',
    [...new Set(published)].sort().join(),
  );
  const user = stack.client();
  const account = { username: 'visitor', email: 'visitor@example.test', password: PASSWORD };
  const closed = await user.call('POST', '/auth/register', account);
  check('registration is closed by default', closed.body?.error?.code === 'REGISTRATION_DISABLED');

  // --- Accounts ---
  stack.configure({ REGISTRATION_ENABLED: 'true' });
  stack.up();
  const cookie = (await user.register(account)).headers['set-cookie'][0];
  check(
    'the session cookie is HttpOnly, Secure and SameSite=Lax',
    ['HttpOnly', 'Secure', 'SameSite=Lax'].every((flag) => cookie.includes(flag)),
  );
  await user.login(account);
  const me = await user.call('GET', '/auth/me');
  check('a user registers and logs in through Caddy', me.body?.user?.username === 'visitor');
  const foreign = await user.call('POST', '/auth/logout', undefined, { Origin: 'https://evil.example' });
  check('a request from another origin is refused', foreign.body?.error?.code === 'ORIGIN_REJECTED');
  const problems = await stack.send('GET', '/problems', { headers: { Cookie: user.cookie } });
  check('pages know the signed-in user', problems.status === 200 && problems.text.includes('visitor'));

  // --- Judging, with live updates ---
  const { body: problem } = await user.call('GET', '/problems/sum-of-two');
  const judged = await Promise.all(
    Object.entries({ ...SUM, WRONG: SUM.PYTHON.replace('+', '-') }).map(async ([language, source]) => {
      const { submissionId } = await user.submit(problem.id, language === 'WRONG' ? 'PYTHON' : language, source);
      const stream = await user.events(submissionId);
      await stream.ended;
      return { language, stream };
    }),
  );
  for (const { language, stream } of judged) {
    const { events } = stream;
    const last = events.filter((one) => one.event === 'submission').at(-1);
    const expected = language === 'WRONG' ? 'WA' : 'AC';
    const spread = events.length > 0 ? Math.round(events.at(-1).at - events[0].at) : 0;
    check(
      `${language === 'WRONG' ? 'a wrong program' : language} gets ${expected}, live over SSE`,
      // Buffering anywhere would deliver every event at the same moment.
      last?.data.verdict === expected && events.at(-1).event === 'end' && events.length >= 5 && spread > 500,
      `${events.length} events over ${spread} ms`,
    );
  }
  check(
    'every run used gVisor',
    sql("SELECT string_agg(DISTINCT sandbox_runtime, ',') FROM judge_runs WHERE status = 'COMPLETED'") === 'runsc',
  );

  const { submissionId } = await user.submit(problem.id, 'CPP20', TLE);
  const open = await Promise.all(Array.from({ length: 5 }, () => user.events(submissionId)));
  const sixth = await user.events(submissionId);
  for (const stream of open) stream.close();
  const slot = await until('a free stream', async () => {
    const again = await user.events(submissionId);
    if (again.status === 200) return again;
    return null;
  }, 5000).catch(() => null);
  check(
    'closing a tab frees its event stream',
    open.every((stream) => stream.status === 200) && sixth.status === 429 && slot !== null,
  );
  await slot?.ended;

  // --- Client addresses: two visitors with addresses of their own ---
  const LOGIN = `
    const https = require('node:https');
    const attempt = (i) => new Promise((resolve, reject) => {
      const body = JSON.stringify({ email: 'x' + i + '@example.test', password: 'wrong password' });
      const request = https.request({ host: 'caddy', servername: 'localhost', rejectUnauthorized: false,
        method: 'POST', path: '/api/v1/auth/login', headers: { Host: 'localhost', Origin: '${stack.origin}',
        'Content-Type': 'application/json', 'Content-Length': body.length,
        'X-Forwarded-For': '198.51.100.' + i } }, (reply) => { reply.resume(); resolve(reply.statusCode); });
      request.on('error', reject); request.end(body);
    });
    (async () => { const seen = []; for (let i = 0; i < Number(process.argv[1]); i++) seen.push(await attempt(i));
      console.log(seen.join(' ')); })();`;
  for (const name of ['one', 'two']) {
    const id = `${stack.project}-visitor-${name}`;
    docker(['run', '--detach', '--name', id, '--network', `${stack.project}_public`, 'codearbiter/api:latest', 'sleep', '600']);
    visitors.push(id);
  }
  const [flood, other] = [[visitors[0], '32'], [visitors[1], '1']].map(([id, count]) =>
    docker(['exec', id, 'node', '-e', LOGIN, count]).trim().split(' '),
  );
  check(
    'each address has its own login limit, whatever X-Forwarded-For says',
    flood.filter((status) => status === '401').length === 30 && flood.at(-1) === '429' && other[0] === '401',
    `first address: ${flood.filter((status) => status === '401').length} answered, then ${flood.at(-1)}; second: ${other[0]}`,
  );

  // --- Observability ---
  const targets = await until('Prometheus to scrape every target', async () => {
    const { activeTargets } = await stack.prometheus('/api/v1/targets?state=active');
    return activeTargets.length === 5 && activeTargets.every((one) => one.health === 'up') ? activeTargets : null;
  }).catch(() => []);
  check('Prometheus reaches every process', targets.length === 5, targets.map((one) => one.labels.job).sort().join());
  const metric = async (query) =>
    Number((await stack.prometheus(`/api/v1/query?query=${encodeURIComponent(query)}`)).result[0]?.value[1] ?? NaN);
  for (const query of [
    'sum(codearbiter_verdicts_total)',
    // What the dashboard shows. It misses series that do not start at 0.
    'sum(increase(codearbiter_verdicts_total[5m]))',
    'sum(codearbiter_time_to_verdict_seconds_count)',
    'sum(codearbiter_queue_wait_seconds_count)',
    'sum(codearbiter_sandbox_execute_seconds_count{stage="compile"})',
    'sum(codearbiter_sandbox_start_seconds_count{stage="run"})',
    'sum(codearbiter_worker_capacity)',
    'sum(codearbiter_http_request_duration_seconds_count)',
    'sum(codearbiter_rate_limited_total)',
    'min(codearbiter_backlog_readable)',
  ]) {
    // It may take until the next scrape to show.
    const value = await until(query, async () => (await metric(query)) || null, 25_000).catch(() => NaN);
    check(query, value > 0, value);
  }
  const health = await stack.grafana('/api/health');
  check('Grafana is healthy', health.database === 'ok', `version ${health.version}`);
  const { dashboard } = await stack.grafana('/api/dashboards/uid/codearbiter');
  const source = await stack.grafana('/api/datasources/uid/prometheus/health');
  check('its data source works', source.status === 'OK', source.message);
  const expressions = dashboard.panels.flatMap((panel) => (panel.targets ?? []).map((target) => target.expr));
  const broken = [];
  for (const expression of expressions) {
    const query = expression.replaceAll('$__rate_interval', '1m');
    await stack.prometheus(`/api/v1/query?query=${encodeURIComponent(query)}`).catch(() => broken.push(expression));
  }
  check('every query of the provisioned dashboard is valid', expressions.length > 0 && broken.length === 0, `${expressions.length} queries`);

  // --- Backup and restore ---
  const script = (name, ...args) =>
    execFileSync(join(ROOT, 'scripts', name), args, {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ENV_FILE: stack.envFile, PROJECT: stack.project },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').at(-1);
  // Nothing may change between the backup and the comparison.
  compose(['stop', 'api', 'publisher', 'judge-worker'], { stdio: 'ignore' });
  const file = script('backup-db.sh', backups);
  check('a backup is written, for its owner only', (statSync(file).mode & 0o777) === 0o600 && readFileSync(file).subarray(0, 5).toString() === 'PGDMP', `${statSync(file).size} bytes`);
  script('restore-db.sh', file, 'restored');
  const tables = sql("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1").split('\n');
  // Every row of every table, whatever its order.
  const contents = (database) =>
    tables.map((table) =>
      sql(`SELECT '${table} ' || count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM "${table}" t`, database),
    );
  const [before, after] = [contents('codearbiter'), contents('restored')];
  check('every row is restored', before.join() === after.join(), after.map((line) => line.split(' ').slice(0, 2).join('=')).join(' '));
  const SCHEMA = `SELECT string_agg(d, E'\\n' ORDER BY d) FROM (
    SELECT pg_get_triggerdef(oid) d FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = pronamespace WHERE nspname = 'public'
    UNION ALL SELECT conrelid::regclass || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
    UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'public') x`;
  check('triggers, functions, constraints and indexes are restored', sql(SCHEMA) === sql(SCHEMA, 'restored'),
    `${sql('SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal', 'restored')} triggers`);
  const refused = (work) => {
    try {
      work();
      return '';
    } catch (error) {
      return String(error.stderr);
    }
  };
  const edit = refused(() => compose(['exec', '-T', 'postgres', 'psql', '-U', 'codearbiter', '-d', 'restored', '-v', 'VERBOSITY=verbose', '-v', 'ON_ERROR_STOP=1', '-c', "UPDATE problem_versions SET title = 'x' WHERE state = 'PUBLISHED'"], { stdio: 'pipe' }));
  check('a published version is still immutable after the restore', edit.includes('CA001'));
  check('a restore never touches an existing database', refused(() => script('restore-db.sh', file, 'restored')).includes('already exists'));

  // The restored database must also serve: judge against it.
  stack.configure({ POSTGRES_DB: 'restored' });
  stack.up();
  const back = stack.client();
  await back.login(account);
  const { submissionId: again } = await back.submit(problem.id, 'PYTHON', SUM.PYTHON);
  const stream = await back.events(again);
  await stream.ended;
  check('the stack runs on the restored database', stream.events.at(-2)?.data.verdict === 'AC');
} catch (error) {
  failures += 1;
  console.error(error);
  for (const service of ['api', 'judge-worker', 'publisher', 'migrate', 'caddy']) {
    console.error(`--- ${service}\n${compose(['logs', '--tail', '15', service]).slice(-3000)}`);
  }
}

for (const id of visitors) docker(['rm', '--force', id]);
rmSync(backups, { recursive: true });
if (process.env.KEEP) {
  console.log(`# Kept. Site ${stack.origin}, Grafana http://127.0.0.1:${stack.grafanaPort}, environment ${stack.envFile}`);
  console.log(`# Remove it with: docker compose -p ${stack.project} down --volumes`);
} else {
  const left = stack.close();
  check('no sandbox or job directory is left', left.containers.length + left.directories.length === 0);
}
console.log(failures === 0 ? '# all checks passed' : `# ${failures} checks failed`);
process.exitCode = failures === 0 ? 0 : 1;

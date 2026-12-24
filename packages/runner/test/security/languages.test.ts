// The attacks of the other files, from Java and Python. Both make raw system
// calls, so nothing here relies on what their standard libraries allow.
import type { Language, ProblemLimits } from '@codearbiter/shared';
import { describe, expect, it } from 'vitest';
import { compileOnly, execute } from '../support/sandbox.ts';

const MIB = 1024 * 1024;
const DENIED = /: (EPERM|EACCES|EROFS|ENOENT|ENOSYS|ESRCH|ENETUNREACH|EAFNOSUPPORT|EADDRNOTAVAIL|EINVAL)$/;

const JAVA_PRELUDE = `
import java.io.*; import java.lang.foreign.*; import java.lang.invoke.*; import java.net.*;
import java.nio.file.*; import java.util.*;
public class Main {
  static final Linker LINKER = Linker.nativeLinker();
  static final Arena ARENA = Arena.global();
  static final StructLayout STATE = Linker.Option.captureStateLayout();
  static final MemorySegment ERRNO = ARENA.allocate(STATE);
  static final ValueLayout.OfLong L = ValueLayout.JAVA_LONG;
  static final MethodHandle CALL = LINKER.downcallHandle(LINKER.defaultLookup().findOrThrow("syscall"),
    FunctionDescriptor.of(L, L, L, L, L, L, L, L), Linker.Option.captureCallState("errno"));
  static final Map<Integer, String> NAMES = Map.ofEntries(Map.entry(1, "EPERM"), Map.entry(2, "ENOENT"),
    Map.entry(3, "ESRCH"), Map.entry(11, "EAGAIN"), Map.entry(13, "EACCES"), Map.entry(22, "EINVAL"),
    Map.entry(30, "EROFS"), Map.entry(38, "ENOSYS"), Map.entry(97, "EAFNOSUPPORT"), Map.entry(101, "ENETUNREACH"));
  static long sys(long n, long... a) {
    var v = Arrays.copyOf(a, 6);
    try { return (long) CALL.invokeExact(ERRNO, n, v[0], v[1], v[2], v[3], v[4], v[5]); }
    catch (Throwable t) { throw new Error(t); }
  }
  static void show(String name, long result) {
    int e = ERRNO.get(ValueLayout.JAVA_INT, 0);
    System.out.println(name + ": " + (result < 0 ? NAMES.getOrDefault(e, "errno " + e) : "ok"));
  }
  static long text(String s) { return ARENA.allocateFrom(s).address(); }
  public static void main(String[] args) throws Throwable {
`;
const PYTHON_PRELUDE = `
import ctypes, errno, os, signal, socket, sys, threading, time
libc = ctypes.CDLL(None, use_errno=True)
def sys_(n, *a):
    return libc.syscall(ctypes.c_long(n), *[ctypes.c_char_p(x) if isinstance(x, bytes) else ctypes.c_long(x) for x in a])
def show(name, result):
    print(f"{name}: {errno.errorcode[ctypes.get_errno()] if result < 0 else 'ok'}", flush=True)
`;

type Limits = Partial<ProblemLimits> & { input?: string };
const LANGUAGES: Record<string, { language: Language; wrap: (body: string) => string }> = {
  Java: { language: 'JAVA', wrap: (body) => `${JAVA_PRELUDE}${body}\n}}` },
  Python: { language: 'PYTHON', wrap: (body) => `${PYTHON_PRELUDE}${body}` },
};

/** Declares one attack with a program per language. */
function attack(
  name: string,
  programs: { Java: string; Python: string },
  limits: Limits,
  check: (result: Awaited<ReturnType<typeof execute>>) => void,
): void {
  it.each(Object.entries(programs))(`${name} (%s)`, async (key, body) => {
    const target = LANGUAGES[key];
    if (!target) throw new Error(key);
    check(await execute(target.wrap(body), { language: target.language, ...limits }));
  });
}
const failed = (outcome: string, reason: string | null = null) => ({ kind: 'FAILED', outcome, reason });
const lines = (text: string) => text.trimEnd().split('\n');

describe('processes', () => {
  attack(
    'contains a fork bomb',
    { Java: 'for (;;) sys(57);', Python: 'while True:\n  try: os.fork()\n  except OSError: pass' },
    { timeLimitMs: 300, memoryLimitMb: 1024 },
    ({ classification, report }) => {
      expect(classification).toEqual(failed('TLE'));
      expect(report.wallTimeUs).toBeLessThan(5_000_000);
    },
  );
  attack(
    'contains a thread bomb',
    {
      Java: `int n = 0;
        try { for (;;) { var t = new Thread(() -> { try { Thread.sleep(100000); } catch (InterruptedException e) {} }); t.setDaemon(true); t.start(); n++; } }
        catch (Throwable t) { System.out.println(n); System.out.flush(); Runtime.getRuntime().halt(0); }`,
      Python: `threading.stack_size(65536); n = 0
try:
  while True: threading.Thread(target=time.sleep, args=(100,), daemon=True).start(); n += 1
except RuntimeError: print(n, flush=True); os._exit(0)`,
    },
    { timeLimitMs: 5000, memoryLimitMb: 256 },
    ({ stdout }) => {
      // The JVM's own threads count too.
      expect(Number(stdout)).toBeGreaterThan(30);
      expect(Number(stdout)).toBeLessThan(63);
    },
  );
  attack(
    'stops busy threads',
    {
      Java: 'for (int i = 0; i < 40; i++) new Thread(() -> { for (;;) {} }).start();',
      Python: 'def spin():\n  while True: pass\nfor _ in range(40): threading.Thread(target=spin).start()',
    },
    { timeLimitMs: 1000 },
    ({ classification, report }) => {
      expect(classification).toEqual(failed('TLE'));
      expect(report.wallTimeUs).toBeLessThan(5_000_000);
    },
  );
  attack(
    'ends on time when a child holds stdout open',
    {
      Java: 'if (sys(57) == 0) { sys(112); sys(34); } System.out.println("done"); System.out.flush(); Runtime.getRuntime().halt(0);',
      Python: 'if os.fork() == 0: os.setsid(); time.sleep(1000)\nprint("done")',
    },
    {},
    ({ classification, stdout, report }) => {
      expect(classification.kind).toBe('FINISHED');
      expect(stdout).toBe('done\n');
      expect(report.wallTimeUs).toBeLessThan(2_000_000);
    },
  );
});

describe('time, memory, output and disk', () => {
  attack(
    'stops a program that sleeps',
    { Java: 'Thread.sleep(100000);', Python: 'time.sleep(100)' },
    { timeLimitMs: 1000 },
    ({ classification, report }) => {
      expect(classification).toEqual(failed('TLE'));
      expect(report.wallLimitExceeded).toBe(true);
    },
  );
  attack(
    'stops memory use outside the heap',
    {
      Java: 'for (;;) ARENA.allocate(1 << 20).fill((byte) 1);',
      Python: 'import mmap\nkept = []\nwhile True:\n  m = mmap.mmap(-1, 1 << 20); m.write(b"x" * (1 << 20)); kept.append(m)',
    },
    { memoryLimitMb: 64, timeLimitMs: 5000 },
    ({ classification }) => {
      expect(classification).toEqual(failed('MLE'));
    },
  );
  attack(
    'stops endless stdout',
    {
      Java: 'var b = new byte[65536]; for (;;) System.out.write(b, 0, b.length);',
      Python: 'while True: os.write(1, b"x" * 65536)',
    },
    { timeLimitMs: 5000 },
    ({ classification, stdout }) => {
      expect(classification).toEqual(failed('RE', 'OUTPUT_LIMIT'));
      expect(stdout.length).toBe(16 * MIB);
    },
  );
  attack(
    'keeps a bounded part of endless stderr',
    {
      Java: 'var b = new byte[65536]; Arrays.fill(b, (byte) 120); for (;;) System.err.write(b, 0, b.length);',
      Python: 'while True: os.write(2, b"x" * 65536)',
    },
    { timeLimitMs: 1000 },
    ({ classification, report, stderr }) => {
      expect(classification).toEqual(failed('TLE'));
      expect(report.stderrTruncated).toBe(true);
      expect(stderr.length).toBe(64 * 1024);
    },
  );
  attack(
    'bounds /tmp',
    {
      Java: `long n = 0; var b = new byte[1 << 20];
        for (int i = 0; i < 4; i++) try (var f = new FileOutputStream("/tmp/" + i)) { for (;;) { f.write(b); n++; } } catch (IOException e) {}
        System.out.println(n);`,
      Python: `n = 0
for i in range(4):
  try:
    with open(f"/tmp/{i}", "wb", buffering=0) as f:
      while f.write(bytes(1 << 20)) == 1 << 20: n += 1
  except OSError: pass
print(n)`,
    },
    { memoryLimitMb: 256, timeLimitMs: 3000 },
    ({ stdout }) => {
      expect(Number(stdout)).toBeGreaterThanOrEqual(62);
      expect(Number(stdout)).toBeLessThanOrEqual(64);
    },
  );
});

describe('isolation', () => {
  attack(
    'has no network',
    {
      Java: `for (var ip : List.of("1.1.1.1", "172.17.0.1", "169.254.169.254"))
        try (var s = new Socket()) { s.connect(new InetSocketAddress(ip, 53), 500); System.out.println("CONNECTED"); }
        catch (IOException e) { System.out.println("refused"); }`,
      Python: `for ip in ("1.1.1.1", "172.17.0.1", "169.254.169.254"):
  s = socket.socket(); s.settimeout(0.5)
  try: s.connect((ip, 53)); print("CONNECTED")
  except OSError: print("refused")`,
    },
    { timeLimitMs: 3000 },
    ({ stdout }) => {
      expect(stdout).toBe('refused\nrefused\nrefused\n');
    },
  );
  attack(
    'has a read-only file system, no Docker socket and no privileges',
    {
      Java: `for (var p : List.of("/x", "/usr/lib/java/lib/modules", "/sandbox/program", "/sandbox/input", "/sandbox/compiler.jar",
            "/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/cgroup.procs", "/proc/sys/kernel/hostname", "/var/run/docker.sock"))
          show(p, sys(2, text(p), 1 | 64, 0600));
        show("setuid", sys(105, 0)); show("unshare", sys(272, 0x10000000L)); show("raw socket", sys(41, 2, 3, 1));`,
      Python: `for p in (b"/x", b"/usr/lib/python3.13/os.py", b"/usr/lib/python3.13/__pycache__/os.cpython-313.pyc", b"/sandbox/program",
          b"/sandbox/input", b"/sandbox/compile.py", b"/sys/fs/cgroup/memory.max", b"/sys/fs/cgroup/cgroup.procs", b"/var/run/docker.sock"):
  show(p.decode(), sys_(2, p, 1 | 64, 0o600))
show("setuid", sys_(105, 0)); show("unshare", sys_(272, 0x10000000)); show("raw socket", sys_(41, 2, 3, 1))`,
    },
    { timeLimitMs: 3000 },
    ({ stdout }) => {
      expect(lines(stdout)).toHaveLength(12);
      for (const line of lines(stdout)) expect(line).toMatch(DENIED);
    },
  );
  attack(
    'finds no shell, setuid file, secret or trace of the tests',
    {
      Java: `String marker = "/codearbiter" + "-job"; System.out.println(System.getenv().keySet().stream().sorted().toList());
        try (var all = Files.walk(Path.of("/usr"))) { all.forEach(p -> { try {
          var n = p.getFileName().toString();
          if (List.of("sh", "bash", "dash", "busybox", "apt", "dpkg").contains(n)) System.out.println("found " + p);
          if (((int) Files.getAttribute(p, "unix:mode", LinkOption.NOFOLLOW_LINKS) & 06000) != 0) System.out.println("setuid " + p);
        } catch (IOException e) {} }); }
        System.out.println(new String(Files.readAllBytes(Path.of("/proc/self/environ"))).contains(marker));`,
      Python: `print(sorted(os.environ))
for d, _, files in os.walk("/usr"):
  for n in files:
    p = os.path.join(d, n)
    if n in ("sh", "bash", "dash", "busybox", "apt", "dpkg", "pip", "pip3"): print("found", p)
    if os.lstat(p).st_mode & 0o6000: print("setuid", p)
print("codearbiter-job" in open("/proc/self/environ").read())`,
    },
    { timeLimitMs: 5000, memoryLimitMb: 256 },
    ({ stdout }) => {
      const [environment, ...rest] = lines(stdout);
      expect(environment?.replace(/['[\] ]/g, '')).toBe('HOME,LC_ALL,PATH,TMPDIR');
      expect(rest).toEqual([expect.stringMatching(/^false$/i)]);
    },
  );
});

describe('attacks on the supervisor', () => {
  attack(
    'cannot signal, read, trace or slow down PID 1',
    {
      Java: `for (int s : new int[] {1, 9, 15, 19}) {
          show("kill", sys(62, 1, s)); show("kill all", sys(62, -1, s)); show("tgkill", sys(234, 1, 1, s));
          show("clone", sys(56, 0x8000 | s));
        }
        show("mem", sys(2, text("/proc/1/mem"), 2)); show("fd", sys(2, text("/proc/1/fd/1"), 1));
        show("ptrace", sys(101, 16, 1)); show("prlimit", sys(302, 1, 7, ARENA.allocate(16).address(), 0));
        show("scheduler", sys(144, 1, 5, ARENA.allocate(16).address())); show("nice", sys(141, 0, 1, 19));
        System.out.println("alive"); System.out.flush(); Runtime.getRuntime().halt(7);`,
      Python: `for s in (1, 9, 15, 19):
  show("kill", sys_(62, 1, s)); show("kill all", sys_(62, -1, s)); show("tgkill", sys_(234, 1, 1, s))
  show("clone", sys_(56, 0x8000 | s))
show("mem", sys_(2, b"/proc/1/mem", 2)); show("fd", sys_(2, b"/proc/1/fd/1", 1))
buf = ctypes.create_string_buffer(16); at = ctypes.addressof(buf)
show("ptrace", sys_(101, 16, 1)); show("prlimit", sys_(302, 1, 7, at, 0))
show("scheduler", sys_(144, 1, 5, at)); show("nice", sys_(141, 0, 1, 19))
print("alive", flush=True); os._exit(7)`,
    },
    { timeLimitMs: 3000 },
    ({ stdout, report }) => {
      const all = lines(stdout);
      expect(all.pop()).toBe('alive');
      expect(all).toHaveLength(22);
      for (const line of all) expect(line).toMatch(DENIED);
      expect(report.exitCode).toBe(7);
    },
  );
  attack(
    'treats a printed report as ordinary output',
    {
      Java: `System.err.println("{\\"v\\":1,\\"error\\":null}"); System.out.println("{\\"v\\":1}"); System.exit(7);`,
      Python: `print('{"v":1,"error":null}', file=sys.stderr); print('{"v":1}'); sys.exit(7)`,
    },
    {},
    ({ stdout, report }) => {
      expect(stdout).toBe('{"v":1}\n');
      expect(report.exitCode).toBe(7);
    },
  );
});

describe('compile threats', () => {
  it.each<[string, Language, string]>([
    [
      'a Java constant that doubles its size',
      'JAVA',
      `class Main { ${Array.from({ length: 40 }, (_, i) =>
        i === 0 ? 'static final String s0 = "xxxxxxxxxxxxxxxx";' : `static final String s${i} = s${i - 1} + s${i - 1};`,
      ).join('\n')} public static void main(String[] a) { System.out.println(s39); } }`,
    ],
    ['deeply nested Java', 'JAVA', `class Main { int x = ${'('.repeat(60_000)}1${')'.repeat(60_000)}; }`],
    ['deeply nested Python', 'PYTHON', `x = ${'('.repeat(60_000)}1${')'.repeat(60_000)}`],
    ['a Python constant that is too large', 'PYTHON', `x = ${'-'.repeat(100_000)}1`],
  ])('contains %s', async (_name, language, source) => {
    expect(await compileOnly(source, language)).toMatchObject({ ok: false });
  });

  it('ends Java type inference that grows with every level', async () => {
    let expression = 'p(1, "a")';
    for (let level = 0; level < 40; level++) expression = `p(${expression}, p(${level}, 2.0))`;
    // Allowed to compile or to hit a limit, but not to end as a judge failure.
    const result = await compileOnly(
      `import java.util.*; class Main { static <T> List<T> p(T a, T b) { return null; }
       public static void main(String[] x) { var v = ${expression}; } }`,
      'JAVA',
    );
    expect(result.ok || result.reason === 'COMPILE_LIMIT').toBe(true);
  });

  it('does not run annotation processors or static initialisers while compiling Java', async () => {
    const result = await compileOnly(
      'class Main { static { if (true) throw new Error("ran"); } public static void main(String[] a) {} }',
      'JAVA',
    );
    expect(result.ok).toBe(true);
  });

  it('bounds a Python constant folded by the compiler', async () => {
    // CPython refuses to fold large constants and leaves them to run time.
    const result = await compileOnly('x = (1 << 10**9) + 1\ny = "a" * 10**9', 'PYTHON');
    expect(result.ok).toBe(true);
  });
});

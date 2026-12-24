import { describe, expect, it } from 'vitest';
import { effectiveLimits, judge, loadConfig } from '../../src/index.ts';
import { compileOnly, execute, submission } from '../support/sandbox.ts';

const config = loadConfig();
const java = (body: string, imports = '') =>
  `${imports}\npublic class Main { public static void main(String[] args) throws Exception { ${body} } }`;

describe('Java', () => {
  const run = (source: string, options = {}) => execute(source, { language: 'JAVA', ...options });

  it('runs at the smallest memory limit a problem can have', async () => {
    const request = submission(java('System.out.println("small");'), [['', 'small']], { memoryLimitMb: 16 }, 'JAVA');
    expect((await judge(request, config)).verdict).toBe('AC');
  });

  it('gives the heap the whole problem limit, plus an allowance outside it', async () => {
    const { stdout } = await run(java('System.out.println(Runtime.getRuntime().maxMemory() >> 20);'), {
      memoryLimitMb: 256,
    });
    // The serial collector never counts one of its two survivor spaces.
    expect(Number(stdout)).toBeGreaterThanOrEqual(240);
    expect(Number(stdout)).toBeLessThanOrEqual(256);
    expect(effectiveLimits('JAVA', { timeLimitMs: 1000, memoryLimitMb: 256 })).toEqual({
      timeLimitMs: 1300,
      memoryLimitMb: 416,
    });
  });

  it('reports heap exhaustion as MLE even when the program catches it', async () => {
    const { classification } = await run(
      java('try { var l = new java.util.ArrayList<long[]>(); for (;;) l.add(new long[1 << 17]); } catch (OutOfMemoryError e) { System.out.println("caught"); }'),
      { memoryLimitMb: 64 },
    );
    expect(classification).toEqual({ kind: 'FAILED', outcome: 'MLE', reason: null });
  });

  it('does not mistake exit code 3 for heap exhaustion', async () => {
    const { classification } = await run(java('System.exit(3);'));
    expect(classification).toEqual({ kind: 'FAILED', outcome: 'RE', reason: null });
  });

  it('supports nested classes, records, lambdas, threads and deep recursion', async () => {
    const { stdout } = await run(
      `import java.util.*; import java.util.concurrent.*; import java.util.stream.*;
       interface Shape { double area(); }
       record Square(double side) implements Shape { public double area() { return side * side; } }
       public class Main {
         static class Node { Node next; }
         static int depth(int n) { return n == 0 ? 0 : 1 + depth(n - 1); }
         public static void main(String[] args) throws Exception {
           System.out.println(Stream.of(new Square(2), new Square(3)).mapToDouble(Shape::area).sum());
           try (var pool = Executors.newFixedThreadPool(8)) {
             System.out.println(pool.submit(() -> new Node().next == null).get());
           }
           System.out.println(depth(100_000));
         }
       }`,
      { timeLimitMs: 3000 },
    );
    expect(stdout).toBe('13.0\ntrue\n100000\n');
  });

  it('reads and writes UTF-8', async () => {
    const { stdout } = await run(
      java('var in = new Scanner(System.in); System.out.println(in.nextLine() + " é😀");', 'import java.util.*;'),
      { input: 'ü' },
    );
    expect(stdout).toBe('ü é😀\n');
  });

  it.each([
    ['a missing Main class', 'class Other { public static void main(String[] a) {} }', 'no class named Main'],
    ['a public class of another name', 'public class Other {}', 'Main.java:1: error: class Other is public'],
    ['a Main class in a package', 'package p; public class Main {}', 'no class named Main'],
  ])('gives CE for %s', async (_name, source, message) => {
    const result = await compileOnly(source, 'JAVA');
    expect(result).toMatchObject({ ok: false, reason: null });
    if (!result.ok) expect(result.diagnostics).toContain(message);
  });
});

describe('Python', () => {
  const run = (source: string, options = {}) => execute(source, { language: 'PYTHON', ...options });

  it('has the usual standard library', async () => {
    const { stdout } = await run(
      `import array, bisect, collections, dataclasses, datetime, decimal, fractions, functools, hashlib, heapq
import io, itertools, json, math, operator, os, queue, random, re, statistics, string, struct, sys, threading, typing
import copy, enum, bz2, lzma, zlib, ctypes, multiprocessing, asyncio, unicodedata, time
print(decimal.Decimal("0.1") + 1, hashlib.sha256(b"").hexdigest()[:8], math.isqrt(99))`,
    );
    expect(stdout).toBe('1.1 e3b0c442 9\n');
  });

  it('runs isolated and leaves no bytecode', async () => {
    const { stdout } = await run(
      `import sys
f = sys.flags
print(f.isolated, f.ignore_environment, f.no_user_site, f.safe_path, f.dont_write_bytecode, f.utf8_mode)
print([p for p in sys.path if "sandbox" in p or "tmp" in p or p == ""], "site-packages" in str(sys.path))`,
    );
    expect(stdout).toBe('1 1 1 True 1 1\n[] False\n');
  });

  it('keeps exit() and quit()', async () => {
    const { report } = await run('exit(0) if input() == "1" else quit(4)', { input: '2' });
    expect(report.exitCode).toBe(4);
  });

  it('reads and writes UTF-8', async () => {
    const { stdout } = await run('print(input() + " é😀")', { input: 'ü' });
    expect(stdout).toBe('ü é😀\n');
  });

  it('reports a caught allocation beyond the limit as MLE', async () => {
    const { classification } = await run(
      'try:\n  x = [bytearray(1 << 20) for _ in range(10**6)]\nexcept MemoryError:\n  print("caught")',
      { memoryLimitMb: 64 },
    );
    expect(classification).toEqual({ kind: 'FAILED', outcome: 'MLE', reason: null });
  });

  it.each([
    ['a syntax error', 'print(1)\nx = = 2\n', 'File "main.py", line 2'],
    ['bad indentation', 'if True:\nprint(1)', 'IndentationError'],
    ['a NUL byte', 'print(1)\0', 'null bytes'],
  ])('gives CE for %s before any test runs', async (_name, source, message) => {
    const result = await compileOnly(source, 'PYTHON');
    expect(result).toMatchObject({ ok: false, reason: null });
    if (!result.ok) expect(result.diagnostics).toContain(message);
  });

  it('does not run the program while checking it', async () => {
    const result = await compileOnly('raise SystemExit("ran")', 'PYTHON');
    expect(result.ok).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { compileOnly } from '../support/sandbox.ts';

describe('compile threats', () => {
  it.each([
    ['including /dev/zero', '#include </dev/zero>\nint main(){}'],
    ['including /dev/random', '#include </dev/random>\nint main(){}'],
    [
      'a template bomb',
      `template<int D, class A, class B> struct T {
         using L = typename T<D-1, T<D,A,B>, A>::type; using R = typename T<D-1, B, T<D,B,A>>::type;
         using type = T<D, L, R>;
       };
       template<class A, class B> struct T<0,A,B> { using type = T; };
       T<40,int,long>::type x; int main(){}`,
    ],
    [
      'a macro bomb',
      `#define A(x) x x x x x x x x x x
       #define B(x) A(A(A(A(A(x)))))
       int main(){ int i=0; B(B(i++;)) }`,
    ],
    [
      'a huge initialised array',
      'int a[100000000] = {1}; int main(){ return a[5]; }',
    ],
  ])('limits %s', async (_name, source) => {
    expect(await compileOnly(source)).toMatchObject({ ok: false, reason: 'COMPILE_LIMIT' });
  });

  it('limits a constexpr bomb', async () => {
    // GCC has its own limits on constant evaluation and may stop first.
    const result = await compileOnly(
      `constexpr long f(long n){ long s=0; for(long i=0;i<n;i++) for(long j=0;j<200000;j++) s+=i^j; return s; }
       template<long N> struct S { static constexpr long v = f(100) + S<N-1>::v; };
       template<> struct S<0> { static constexpr long v = 0; };
       static_assert(S<800>::v != 1); int main(){}`,
    );
    expect(result.ok).toBe(false);
  });

  it('truncates endless diagnostics', async () => {
    const name = 'x'.repeat(4000);
    const uses = Array.from({ length: 15 }, (_, i) => `int v${i} = ${name}${i};`).join('\n');
    const result = await compileOnly(`${uses}\nint main(){}`);
    if (result.ok) throw new Error('Expected a compile error');
    expect(result.diagnostics).toContain('[output truncated]');
    expect(Buffer.byteLength(result.diagnostics)).toBeLessThan(64 * 1024 + 100);
  });

  it('exposes nothing from the host through includes', async () => {
    const passwd = await compileOnly('#include "/etc/passwd"\nint main(){}');
    if (passwd.ok) throw new Error('Expected a compile error');
    expect(passwd.diagnostics).toContain('sandbox');
    expect(passwd.diagnostics).not.toContain('root');

    for (const path of ['/var/run/docker.sock', '/etc/shadow', '/etc/hostname-of-host']) {
      const result = await compileOnly(`#include "${path}"\nint main(){}`);
      expect(result).toMatchObject({ ok: false, diagnostics: expect.stringMatching(/No such file/) as string });
    }
  });
});

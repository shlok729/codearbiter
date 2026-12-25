'use client';

import { UserResponse } from '@codearbiter/shared';
import Link from 'next/link';
import { api } from '../lib/api';
import { ErrorNote } from './error-note';
import { useAction } from './use-action';

export function AuthForm({ mode, next }: { mode: 'login' | 'register'; next: string }) {
  const { pending, error, run } = useAction();
  const register = mode === 'register';

  function submit(form: FormData) {
    const fields = register ? ['username', 'email', 'password'] : ['email', 'password'];
    const body = Object.fromEntries(fields.map((name) => [name, form.get(name)]));
    void run(async () => {
      await api(UserResponse, `/auth/${mode}`, { method: 'POST', body });
      window.location.assign(next);
    });
  }

  const other = register ? '/login' : '/register';

  return (
    <main className="mx-auto w-full max-w-sm space-y-5 px-4 py-14">
      <header className="space-y-1 text-center">
        <h1>{register ? 'Create an account' : 'Log in'}</h1>
        <p className="muted">
          {register ? 'Start solving in a minute.' : 'Welcome back to CodeArbiter.'}
        </p>
      </header>
      <form
        className="card space-y-4 shadow-xl shadow-black/30"
        onSubmit={(event) => {
          event.preventDefault();
          submit(new FormData(event.currentTarget));
        }}
        // The API validates, so that its messages are the ones shown.
        noValidate
      >
        {register && (
          <label className="block">
            <span className="label">Username</span>
            <input className="input" name="username" autoComplete="username" />
          </label>
        )}
        <label className="block">
          <span className="label">Email</span>
          <input className="input" name="email" type="email" autoComplete="email" />
        </label>
        <label className="block">
          <span className="label">Password</span>
          <input
            className="input"
            name="password"
            type="password"
            autoComplete={register ? 'new-password' : 'current-password'}
          />
        </label>
        <ErrorNote error={error} />
        <button type="submit" className="btn btn-primary w-full" disabled={pending}>
          {register ? 'Register' : 'Log in'}
        </button>
      </form>
      <p className="muted text-center">
        {register ? 'Already have an account? ' : 'No account yet? '}
        <Link className="link" href={`${other}?next=${encodeURIComponent(next)}`}>
          {register ? 'Log in' : 'Register'}
        </Link>
      </p>
    </main>
  );
}

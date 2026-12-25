import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md space-y-4 px-4 py-20 text-center">
      <p aria-hidden="true" className="font-mono text-5xl font-semibold text-zinc-700">404</p>
      <h1>Page not found</h1>
      <p className="muted">
        <Link className="link" href="/problems">
          Back to the problems
        </Link>
      </p>
    </main>
  );
}

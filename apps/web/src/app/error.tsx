'use client';

// `retry` asks the server again; `reset` would only redraw what already failed.
export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="page">
      <h1>Something went wrong</h1>
      <p className="muted">The page could not be loaded. The service may be temporarily unavailable.</p>
      <button type="button" className="btn" onClick={retry}>
        Try again
      </button>
    </main>
  );
}

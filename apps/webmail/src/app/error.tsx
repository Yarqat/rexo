"use client";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="field grid min-h-dvh place-items-center px-4">
      <div role="alert" className="max-w-sm rounded-3xl border border-line bg-surface p-7 text-center shadow-lift">
        <h1 className="heading text-2xl">Something went wrong</h1>
        <p className="prose-body mt-2 text-sm text-muted">
          The page could not be shown. Your mail is safe on the server. Try again; if it keeps happening, tell your administrator.
        </p>
        <button type="button" onClick={reset} className="mt-5 inline-flex h-10 items-center rounded-full bg-ink px-5 text-sm font-semibold text-bg">
          Try again
        </button>
      </div>
    </main>
  );
}

import Link from "next/link";

export default function NotFound() {
  return (
    <main className="field grid min-h-dvh place-items-center px-4">
      <div className="max-w-sm rounded-3xl border border-line bg-surface p-7 text-center shadow-lift">
        <h1 className="heading text-2xl">Page not found</h1>
        <p className="prose-body mt-2 text-sm text-muted">There is nothing at this address. Your mail is where you left it.</p>
        <Link href="/" className="mt-5 inline-flex h-10 items-center rounded-full bg-ink px-5 text-sm font-semibold text-bg">
          Go to your mail
        </Link>
      </div>
    </main>
  );
}

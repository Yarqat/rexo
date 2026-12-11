import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { PreviewGate } from "@/components/preview-gate";
import { currentSession } from "@/lib/server/http";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  let signedIn = false;
  try {
    signedIn = (await currentSession()) !== null;
  } catch {
    signedIn = false;
  }
  if (signedIn) redirect("/");

  return (
    <main className="field grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <svg viewBox="0 0 64 64" className="size-9" aria-hidden>
            <rect width="64" height="64" rx="16" fill="var(--brand)" />
            <path d="M13 21h38v24a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z" fill="#fff" />
            <path d="m13 21 19 15 19-15" fill="none" stroke="var(--brand)" strokeWidth="4" strokeLinejoin="round" />
          </svg>
          <span className="heading text-xl">Rexo mail</span>
        </div>
        <div className="rounded-3xl border border-line bg-surface p-6 shadow-lift sm:p-7">
          <h1 className="heading text-2xl">Sign in</h1>
          <p className="prose-body mt-1.5 text-sm text-muted">Use your email address and its password.</p>
          <PreviewGate>
            <LoginForm expired={params.expired === "1"} />
          </PreviewGate>
        </div>
        <p className="prose-body mt-5 text-center text-xs text-muted">
          Forgot your password? Whoever manages your email can set a new one for you.
        </p>
      </div>
    </main>
  );
}

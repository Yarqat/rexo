import { cx } from "@/lib/cx";
import { Logo } from "./ui";

/** The calm full-page backdrop behind sign-in and first-run setup. */
export function AuthFrame({ children, wide = false, title }: { children: React.ReactNode; wide?: boolean; title: string }) {
  return (
    <div className="field flex min-h-dvh flex-col items-center px-4 py-8 sm:py-14">
      <title>{`${title} | Rexo.email admin`}</title>
      <div className="mb-7">
        <Logo />
      </div>
      <main id="main" className={cx("w-full", wide ? "max-w-2xl" : "max-w-md")}>
        {children}
      </main>
      <p className="mt-8 text-center text-xs text-muted">Rexo.email admin panel. Your mail, your server, your control.</p>
    </div>
  );
}

export function AuthCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx("rounded-3xl border border-line bg-surface p-6 shadow-lift sm:p-8", className)}>{children}</div>;
}

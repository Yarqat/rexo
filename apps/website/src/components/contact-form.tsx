"use client";

import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, Check, LoaderCircle } from "lucide-react";
import { useId, useState } from "react";

type Errors = Partial<Record<"name" | "email" | "message", string>>;

const field =
  "w-full rounded-xl border border-line-strong bg-surface px-4 outline-none transition-colors placeholder:text-muted/70 focus:border-brand aria-[invalid=true]:border-pink";

/** A plain contact form: name, email, optional company, message. */
export function ContactForm() {
  const id = useId();
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setState("sending");
    setErrors({});
    setFailure("");
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.fromEntries(data)),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) return setState("done");
      setErrors(json.errors ?? {});
      setFailure(json.error ?? "Something went wrong. Please try again.");
    } catch {
      setFailure("We could not reach the server. Check your connection and try again.");
    }
    setState("idle");
  }

  return (
    <div className="rounded-[2rem] border border-line bg-surface p-6 shadow-lift sm:p-8">
      <AnimatePresence mode="wait" initial={false}>
        {state === "done" ? (
          <motion.div
            key="done"
            role="status"
            className="flex min-h-[380px] flex-col items-center justify-center text-center"
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
          >
            <motion.span
              className="grid size-16 place-items-center rounded-full bg-mint text-white"
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", stiffness: 300, damping: 14, delay: 0.1 }}
            >
              <Check className="size-8" strokeWidth={3} aria-hidden />
            </motion.span>
            <h3 className="display mt-6 text-4xl">Message sent.</h3>
            <p className="prose-body mt-3 max-w-[34ch] text-muted">Thank you. We will reply to the email address you gave.</p>
          </motion.div>
        ) : (
          <motion.form key="form" onSubmit={submit} noValidate className="grid gap-5" exit={{ opacity: 0 }}>
            <div className="grid gap-5 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-semibold">
                Your name
                <input name="name" autoComplete="name" required aria-invalid={!!errors.name} aria-describedby={`${id}-name`} className={`${field} h-12`} />
                {errors.name && <span id={`${id}-name`} className="font-normal text-pink">{errors.name}</span>}
              </label>
              <label className="grid gap-2 text-sm font-semibold">
                Email address
                <input name="email" type="email" autoComplete="email" required aria-invalid={!!errors.email} aria-describedby={`${id}-email`} className={`${field} h-12`} />
                {errors.email && <span id={`${id}-email`} className="font-normal text-pink">{errors.email}</span>}
              </label>
            </div>
            <label className="grid gap-2 text-sm font-semibold">
              <span>
                Company <span className="font-normal text-muted">(optional)</span>
              </span>
              <input name="company" autoComplete="organization" className={`${field} h-12`} />
            </label>
            <label className="grid gap-2 text-sm font-semibold">
              How can we help?
              <textarea
                name="message"
                rows={5}
                required
                aria-invalid={!!errors.message}
                aria-describedby={`${id}-message`}
                placeholder="Tell us what you need: how many mailboxes, what you use today, any questions."
                className={`${field} resize-y py-3 leading-relaxed`}
              />
              {errors.message && <span id={`${id}-message`} className="font-normal text-pink">{errors.message}</span>}
            </label>

            {/* Left empty by people; filled in by bots. */}
            <input name="website" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" />

            {failure && (
              <p role="alert" className="rounded-xl bg-pink-tint px-4 py-3 text-sm font-medium text-pink">
                {failure}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <button
                type="submit"
                disabled={state === "sending"}
                className="group inline-flex h-12 items-center justify-center gap-2 rounded-full bg-ink px-7 font-semibold text-bg transition-colors duration-300 hover:bg-brand hover:text-white disabled:opacity-70"
              >
                {state === "sending" ? (
                  <>
                    <LoaderCircle className="size-4 animate-spin" aria-hidden /> Sending
                  </>
                ) : (
                  <>
                    Send message
                    <ArrowUpRight className="size-4 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
                  </>
                )}
              </button>
              <p className="text-sm text-muted">We use your details only to reply to you.</p>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  );
}

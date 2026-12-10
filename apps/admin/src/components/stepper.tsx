import { Check } from "lucide-react";
import { cx } from "@/lib/cx";

/**
 * Progress through a wizard. Wide screens list every step; narrow screens
 * show "Step 2 of 5" and the current step's name over a progress band.
 */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  const percent = Math.round(((current + 1) / steps.length) * 100);
  // With many steps there is only room to name the current one; the rest keep their numbers.
  const crowded = steps.length > 4;
  return (
    <div>
      <p className="text-sm font-semibold md:hidden">
        <span className="text-muted">
          Step {current + 1} of {steps.length}:
        </span>{" "}
        {steps[current]}
      </p>
      <ol className="hidden items-center gap-2 md:flex">
        {steps.map((step, index) => {
          const done = index < current;
          const active = index === current;
          return (
            <li key={step} className="flex min-w-0 items-center gap-2" aria-current={active ? "step" : undefined}>
              <span
                className={cx(
                  "nums grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
                  done ? "bg-pass text-bg" : active ? "bg-ink text-bg" : "bg-line text-muted",
                )}
              >
                {done ? <Check className="size-3.5" aria-hidden /> : index + 1}
              </span>
              <span className={cx("truncate text-sm", active ? "font-semibold" : "text-muted", crowded && !active && "sr-only")}>
                {step}
                {done ? <span className="sr-only"> (done)</span> : null}
              </span>
              {index < steps.length - 1 ? <span className="mx-1 h-px w-5 shrink-0 bg-line-strong" aria-hidden /> : null}
            </li>
          );
        })}
      </ol>
      <div className="mt-3 h-1 overflow-hidden rounded-full bg-line" aria-hidden>
        <div className="spectrum h-full rounded-full transition-[width] duration-300" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

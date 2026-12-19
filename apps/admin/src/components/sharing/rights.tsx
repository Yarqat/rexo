"use client";

import { useId } from "react";
import type { Rights } from "@/lib/api/types";
import { RIGHT_INFO, setRight, type RightKey } from "@/lib/sharing";
import { cx } from "../ui";

/**
 * Checkboxes for the four rights. `only` limits which are offered (a
 * personal mailbox can only be delegated reading and sending on behalf).
 */
export function RightsEditor({
  value,
  onChange,
  only,
  disabled,
  legend = "What they may do",
  compact = false,
  labels,
}: {
  value: Rights;
  onChange: (rights: Rights) => void;
  only?: RightKey[];
  disabled?: boolean;
  legend?: string;
  /** One line of checkboxes without the explanations, for lists. */
  compact?: boolean;
  /** Overrides the explanation shown for a right. */
  labels?: Partial<Record<RightKey, string>>;
}) {
  const id = useId();
  const offered = RIGHT_INFO.filter((info) => !only || only.includes(info.key));
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className={cx(compact ? "sr-only" : "mb-1.5 text-sm font-semibold")}>{legend}</legend>
      <ul className={cx(compact ? "flex flex-wrap gap-x-4 gap-y-2" : "flex flex-col gap-2.5")}>
        {offered.map((info) => (
          <li key={info.key}>
            <label className={cx("flex cursor-pointer gap-3", compact ? "items-center text-sm" : "items-start")} htmlFor={`${id}-${info.key}`}>
              <input
                id={`${id}-${info.key}`}
                type="checkbox"
                checked={value[info.key]}
                onChange={(event) => onChange(setRight(value, info.key, event.target.checked))}
                className={cx("size-4 shrink-0 accent-[var(--brand)]", !compact && "mt-0.5")}
              />
              <span className="min-w-0">
                <span className={cx(compact ? "" : "block text-sm font-semibold")}>{info.label}</span>
                {compact ? null : <span className="prose-body block text-sm text-muted">{labels?.[info.key] ?? info.help}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

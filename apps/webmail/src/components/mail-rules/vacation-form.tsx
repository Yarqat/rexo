"use client";

import { AlignLeft, Check, LayoutTemplate, type LucideIcon, Paintbrush } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { LIMITS, type MailRulesState, type VacationSettings } from "@/lib/shared/mail-rules";
import { Button, cx, Field, InlineError, inputClass } from "../ui";
import { emptyReplyDesign } from "./designer/email-design";
import { ReplyDesignerDialog, ReplyThumb } from "./reply-designer";

function FormatOption({ selected, icon: Icon, title, description, onSelect }: { selected: boolean; icon: LucideIcon; title: string; description: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cx(
        "flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-colors",
        selected ? "border-brand bg-brand-tint" : "border-line-strong hover:bg-blush",
      )}
    >
      <span className={cx("grid size-9 shrink-0 place-items-center rounded-xl", selected ? "bg-brand text-white" : "bg-blush text-brand-text")}>
        <Icon className="size-[18px]" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          {title}
          {selected ? <Check className="size-4 text-brand-text" aria-hidden /> : null}
        </span>
        <span className="mt-0.5 block text-xs text-muted">{description}</span>
      </span>
    </button>
  );
}

/** "+0100" for the browser's offset from UTC at the start of that day. */
export function zoneFor(date: string | null): string {
  if (!date) return "+0000";
  const [y, m, d] = date.split("-").map(Number);
  const minutes = -new Date(y!, (m ?? 1) - 1, d ?? 1).getTimezoneOffset();
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")}`;
}

export function VacationForm({ state, onSaved }: { state: MailRulesState; onSaved: (state: MailRulesState) => void }) {
  const [form, setForm] = useState<VacationSettings>(state.vacation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState(false);
  const [designing, setDesigning] = useState(false);
  const designed = form.format === "designed";
  const set = (patch: Partial<VacationSettings>) => {
    setDone(false);
    setForm((f) => ({ ...f, ...patch }));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const vacation = { ...form, startZone: zoneFor(form.startDate), endZone: zoneFor(form.endDate), format: designed ? "designed" : "plain" };
      const saved = await api<MailRulesState>("/mailapi/mail-rules", { method: "PUT", body: { vacation } });
      onSaved(saved);
      setForm(saved.vacation);
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5" aria-label="Automatic reply">
      <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line-strong p-3.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand">
        <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span className="grid gap-0.5">
          <span className="text-sm font-semibold">Send an automatic reply</span>
          <span className="text-xs text-muted">
            People who write to you get this message, once every few days each. Mailing lists, newsletters, other automatic messages and no-reply
            addresses never get one.
          </span>
        </span>
      </label>

      <div className={cx("grid gap-5", !form.enabled && "opacity-60")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First day (optional)" error={error?.fields.startDate}>
            {(p) => <input {...p} type="date" value={form.startDate ?? ""} onChange={(e) => set({ startDate: e.target.value || null })} className={inputClass} />}
          </Field>
          <Field label="Last day (optional)" error={error?.fields.endDate}>
            {(p) => <input {...p} type="date" value={form.endDate ?? ""} min={form.startDate ?? undefined} onChange={(e) => set({ endDate: e.target.value || null })} className={inputClass} />}
          </Field>
        </div>
        <Field label="Subject (optional)" hint="Left empty, replies are titled “Auto:” followed by the subject of the message being answered." error={error?.fields.subject}>
          {(p) => <input {...p} value={form.subject} maxLength={LIMITS.subject} onChange={(e) => set({ subject: e.target.value })} className={inputClass} />}
        </Field>
        <div className="grid gap-2">
          <span id="reply-format" className="text-sm font-semibold">
            Reply as
          </span>
          <div role="radiogroup" aria-labelledby="reply-format" className="grid gap-2 sm:grid-cols-2">
            <FormatOption
              selected={!designed}
              icon={AlignLeft}
              title="Plain text"
              description="Simple words, shown the same in every mail app."
              onSelect={() => set({ format: "plain" })}
            />
            <FormatOption
              selected={designed}
              icon={LayoutTemplate}
              title="Designed"
              description="Headings, pictures, a button and your signature."
              onSelect={() => set({ format: "designed", design: form.design ?? emptyReplyDesign() })}
            />
          </div>
        </div>
        {designed ? (
          <div className="grid gap-3">
            {form.design ? <ReplyThumb design={form.design} /> : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" onClick={() => setDesigning(true)}>
                <Paintbrush className="size-4" aria-hidden />
                Open the designer
              </Button>
              <span className="text-xs text-muted">People whose mail app shows only plain text get a text version made from the design.</span>
            </div>
            {error?.fields.design ? <InlineError>{error.fields.design}</InlineError> : null}
          </div>
        ) : (
          <Field label="Message" error={error?.fields.message}>
            {(p) => (
              <textarea
                {...p}
                value={form.message}
                maxLength={LIMITS.message}
                rows={6}
                placeholder="Thank you for your message. I am away until Monday 6 January and will reply when I am back."
                onChange={(e) => set({ message: e.target.value })}
                className={cx(inputClass, "h-auto resize-y py-2 leading-relaxed")}
              />
            )}
          </Field>
        )}
        <Field label="Reply to the same person at most once every" hint="In days, from 1 to 30." error={error?.fields.days}>
          {(p) => (
            <div className="flex items-center gap-2">
              <input
                {...p}
                type="number"
                min={LIMITS.minDays}
                max={LIMITS.maxDays}
                value={form.days}
                onChange={(e) => set({ days: Number(e.target.value) })}
                className={cx(inputClass, "w-24")}
              />
              <span className="text-sm text-muted">days</span>
            </div>
          )}
        </Field>
        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" checked={form.onlyContacts} onChange={(e) => set({ onlyContacts: e.target.checked })} className="mt-0.5 size-4 accent-[var(--brand)]" />
          <span className="grid gap-0.5">
            <span className="text-sm font-semibold">Only reply to people I have written to</span>
            <span className="text-xs text-muted">
              The list is made from your Sent folder each time you save
              {state.vacation.onlyContacts && state.contactsCount > 0 ? ` (now ${state.contactsCount.toLocaleString()} addresses)` : ""}.
            </span>
          </span>
        </label>
        {state.aliases.length > 0 && (
          <p className="text-xs text-muted">Mail sent to {state.aliases.join(", ")} is answered too, from the address it was sent to.</p>
        )}
      </div>

      {error && Object.keys(error.fields).length === 0 && <InlineError>{error.message}</InlineError>}
      {designing && form.design ? (
        <ReplyDesignerDialog
          value={form.design}
          onCancel={() => setDesigning(false)}
          onDone={(design) => {
            setDesigning(false);
            set({ design });
          }}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" type="submit" busy={busy}>
          Save automatic reply
        </Button>
        <span className="text-sm text-muted" aria-live="polite">
          {done ? (form.enabled ? "Saved. The automatic reply is on." : "Saved. The automatic reply is off.") : ""}
        </span>
      </div>
    </form>
  );
}

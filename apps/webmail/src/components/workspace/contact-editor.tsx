"use client";

import { ArrowLeft, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import type { Contact, ContactInput, EmailType, PhoneType } from "@/lib/shared/workspace";
import { Button, cx, Field, IconButton, InlineError, inputClass } from "../ui";

const EMPTY: ContactInput = {
  fullName: "",
  firstName: "",
  lastName: "",
  emails: [{ type: "work", value: "" }],
  phones: [],
  organization: "",
  title: "",
  address: { street: "", city: "", region: "", postcode: "", country: "" },
  birthday: "",
  notes: "",
  groups: [],
};

function toForm(c: Contact | null): ContactInput {
  if (!c) return { ...EMPTY, emails: [...EMPTY.emails], address: { ...EMPTY.address } };
  const { name: _n, etag: _e, uid: _u, ...rest } = c;
  void _n;
  void _e;
  void _u;
  return { ...rest, emails: rest.emails.length > 0 ? rest.emails : [{ type: "work", value: "" }], birthday: /^\d{4}-\d{2}-\d{2}$/.test(rest.birthday) ? rest.birthday : "" };
}

/** Creates or changes a contact. Shown in the right-hand pane, or full screen on a phone. */
export function ContactEditor({
  contact,
  groups,
  onCancel,
  onSaved,
}: {
  contact: Contact | null;
  groups: string[];
  onCancel: () => void;
  onSaved: (saved: Contact, isNew: boolean) => void | Promise<void>;
}) {
  const [form, setForm] = useState<ContactInput>(() => toForm(contact));
  const [groupText, setGroupText] = useState((contact?.groups ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const listId = useId();
  const set = (patch: Partial<ContactInput>) => setForm((f) => ({ ...f, ...patch }));
  // A year-less birthday from another app cannot be shown in a date field; it is kept unless changed.
  const keepsYearless = !!contact && /^--\d{2}-\d{2}$/.test(contact.birthday);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: ContactInput = {
      ...form,
      birthday: form.birthday || (keepsYearless ? contact!.birthday : ""),
      emails: form.emails.filter((x) => x.value.trim()),
      phones: form.phones.filter((x) => x.value.trim()),
      groups: groupText
        .split(",")
        .map((g) => g.trim())
        .filter(Boolean),
    };
    try {
      const saved = contact
        ? await api<Contact>("/mailapi/workspace/contacts", { method: "PUT", body: { ...body, target: { name: contact.name, etag: contact.etag } } })
        : await api<Contact>("/mailapi/workspace/contacts", { method: "POST", body });
      await onSaved(saved, !contact);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const fields = error?.fields ?? {};
  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2">
        <IconButton label="Cancel" onClick={onCancel} className="md:hidden">
          <ArrowLeft className="size-4" aria-hidden />
        </IconButton>
        <h2 className="heading mr-auto truncate pl-1 text-base">{contact ? "Edit contact" : "New contact"}</h2>
        <Button variant="ghost" onClick={onCancel} className="hidden md:inline-flex">
          Cancel
        </Button>
        <Button variant="primary" type="submit" form="contact-form" busy={busy}>
          Save
        </Button>
      </div>
      <div className="pane-scroll min-h-0 flex-1">
        <form id="contact-form" onSubmit={submit} className="mx-auto grid max-w-2xl gap-5 px-4 py-6 md:px-7">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="First name">{(p) => <input {...p} value={form.firstName} maxLength={200} autoComplete="off" autoFocus onChange={(e) => set({ firstName: e.target.value })} className={inputClass} />}</Field>
            <Field label="Last name">{(p) => <input {...p} value={form.lastName} maxLength={200} autoComplete="off" onChange={(e) => set({ lastName: e.target.value })} className={inputClass} />}</Field>
          </div>
          <Field label="Display name" hint="Leave empty to use the first and last name." error={fields.fullName}>
            {(p) => <input {...p} value={form.fullName} maxLength={300} autoComplete="off" onChange={(e) => set({ fullName: e.target.value })} className={inputClass} />}
          </Field>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-semibold">Email addresses</legend>
            {form.emails.map((em, i) => (
              <div key={i} className="flex gap-2">
                <select aria-label={`Kind of email address ${i + 1}`} value={em.type} onChange={(e) => set({ emails: form.emails.map((x, j) => (j === i ? { ...x, type: e.target.value as EmailType } : x)) })} className={cx(inputClass, "w-28 shrink-0")}>
                  <option value="work">Work</option>
                  <option value="home">Home</option>
                  <option value="other">Other</option>
                </select>
                <input type="email" aria-label={`Email address ${i + 1}`} value={em.value} maxLength={254} onChange={(e) => set({ emails: form.emails.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} className={inputClass} />
                <IconButton label={`Remove email address ${i + 1}`} onClick={() => set({ emails: form.emails.filter((_, j) => j !== i) })}>
                  <X className="size-4" aria-hidden />
                </IconButton>
              </div>
            ))}
            <button type="button" className="flex items-center gap-1.5 justify-self-start text-sm font-semibold text-brand-text hover:underline" onClick={() => set({ emails: [...form.emails, { type: "other", value: "" }] })}>
              <Plus className="size-3.5" aria-hidden /> Add an email address
            </button>
            <InlineError>{fields.emails}</InlineError>
          </fieldset>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-semibold">Phone numbers</legend>
            {form.phones.map((ph, i) => (
              <div key={i} className="flex gap-2">
                <select aria-label={`Kind of phone number ${i + 1}`} value={ph.type} onChange={(e) => set({ phones: form.phones.map((x, j) => (j === i ? { ...x, type: e.target.value as PhoneType } : x)) })} className={cx(inputClass, "w-28 shrink-0")}>
                  <option value="cell">Mobile</option>
                  <option value="work">Work</option>
                  <option value="home">Home</option>
                  <option value="other">Other</option>
                </select>
                <input type="tel" aria-label={`Phone number ${i + 1}`} value={ph.value} maxLength={50} onChange={(e) => set({ phones: form.phones.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} className={inputClass} />
                <IconButton label={`Remove phone number ${i + 1}`} onClick={() => set({ phones: form.phones.filter((_, j) => j !== i) })}>
                  <X className="size-4" aria-hidden />
                </IconButton>
              </div>
            ))}
            <button type="button" className="flex items-center gap-1.5 justify-self-start text-sm font-semibold text-brand-text hover:underline" onClick={() => set({ phones: [...form.phones, { type: "cell", value: "" }] })}>
              <Plus className="size-3.5" aria-hidden /> Add a phone number
            </button>
            <InlineError>{fields.phones}</InlineError>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Organisation">{(p) => <input {...p} value={form.organization} maxLength={300} onChange={(e) => set({ organization: e.target.value })} className={inputClass} />}</Field>
            <Field label="Job title">{(p) => <input {...p} value={form.title} maxLength={300} onChange={(e) => set({ title: e.target.value })} className={inputClass} />}</Field>
          </div>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-semibold">Address</legend>
            <input aria-label="Street" placeholder="Street" value={form.address.street} maxLength={500} onChange={(e) => set({ address: { ...form.address, street: e.target.value } })} className={inputClass} />
            <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
              <input aria-label="Town or city" placeholder="Town or city" value={form.address.city} maxLength={200} onChange={(e) => set({ address: { ...form.address, city: e.target.value } })} className={inputClass} />
              <input aria-label="Postcode" placeholder="Postcode" value={form.address.postcode} maxLength={50} onChange={(e) => set({ address: { ...form.address, postcode: e.target.value } })} className={inputClass} />
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <input aria-label="Region" placeholder="Region or state" value={form.address.region} maxLength={200} onChange={(e) => set({ address: { ...form.address, region: e.target.value } })} className={inputClass} />
              <input aria-label="Country" placeholder="Country" value={form.address.country} maxLength={200} onChange={(e) => set({ address: { ...form.address, country: e.target.value } })} className={inputClass} />
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Birthday" error={fields.birthday} hint={keepsYearless && !form.birthday ? "A birthday without a year is saved; enter a full date to replace it." : undefined}>
              {(p) => <input {...p} type="date" value={form.birthday} onChange={(e) => set({ birthday: e.target.value })} className={inputClass} />}
            </Field>
            <Field label="Groups" hint="Separate groups with commas, for example: Suppliers, Family">
              {(p) => (
                <>
                  <input {...p} list={listId} value={groupText} maxLength={2000} onChange={(e) => setGroupText(e.target.value)} className={inputClass} autoComplete="off" />
                  <datalist id={listId}>
                    {groups.map((g) => (
                      <option key={g} value={groupText.trim() ? `${groupText.replace(/[^,]*$/, "").trim()} ${g}`.trim() : g} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
          </div>

          <Field label="Notes">
            {(p) => <textarea {...p} value={form.notes} rows={4} maxLength={10_000} onChange={(e) => set({ notes: e.target.value })} className={cx(inputClass, "h-auto resize-y py-2 leading-relaxed")} />}
          </Field>

          {error && <InlineError>{error.message}</InlineError>}
        </form>
      </div>
    </>
  );
}

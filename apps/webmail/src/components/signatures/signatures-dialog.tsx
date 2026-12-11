"use client";

import { Copy, ImagePlus, LayoutTemplate, Plus, Signature as SignatureIcon, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher, messageOf, withAccount } from "@/lib/client/api";
import { ACCENTS, buildLayout, EMPTY_FIELDS, LAYOUTS, type LayoutFields, type LayoutId } from "@/lib/client/signature-layouts";
import { newSignatureId, saveSignatureBook, signatureSnippet, useSignatureBook } from "@/lib/client/signatures";
import { identityLabel, type Identity } from "@/lib/shared/sharing";
import { MAX_SIGNATURE_NAME, MAX_SIGNATURES, type Signature, type SignatureBook, type SignatureChoice } from "@/lib/shared/signatures";
import type { SessionInfo } from "@/lib/shared/types";
import { Button, cx, ErrorState, IconButton, InlineError, inputClass, Modal, Spinner } from "../ui";
import { addSignaturePicture, pictureError, SignatureEditor } from "./signature-editor";

export function SignaturesDialog({ open, session, onClose, onSaved }: { open: boolean; session: SessionInfo; onClose: () => void; onSaved?: (book: SignatureBook) => void }) {
  // Remounting on open starts from what is saved, so abandoned edits do not linger.
  return open ? <SignaturesForm session={session} onClose={onClose} onSaved={onSaved} /> : null;
}

function SignaturesForm({ session, onClose, onSaved }: { session: SessionInfo; onClose: () => void; onSaved?: (book: SignatureBook) => void }) {
  const { book: loaded, error, loading, mutate } = useSignatureBook();
  return (
    <Modal open wide="xl" onClose={onClose} title="Signatures" footer={loaded ? undefined : <Button variant="ghost" onClick={onClose}>Close</Button>}>
      {loading ? (
        <div className="grid h-64 place-items-center">
          <Spinner label="Loading signatures" />
        </div>
      ) : error || !loaded ? (
        <ErrorState message={error?.message ?? "Signatures could not be loaded."} onRetry={() => void mutate()} />
      ) : (
        <Editor initial={loaded} session={session} onClose={onClose} onSaved={onSaved} />
      )}
    </Modal>
  );
}

type View = { kind: "edit" } | { kind: "design" };

function Editor({ initial, session, onClose, onSaved }: { initial: SignatureBook; session: SessionInfo; onClose: () => void; onSaved?: (book: SignatureBook) => void }) {
  const [book, setBook] = useState<SignatureBook>(initial);
  const [selected, setSelected] = useState<string | null>(initial.items[0]?.id ?? null);
  const [view, setView] = useState<View>(initial.items.length === 0 ? { kind: "design" } : { kind: "edit" });
  // A new seed remounts the editor, for a signature whose text was replaced from outside it.
  const [seed, setSeed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const identities = useSWR<{ items: Identity[] }, ApiError>("/mailapi/sharing/identities", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const others = (identities.data?.items ?? []).filter((i) => i.kind !== "own" && i.address !== session.address.toLowerCase());

  const current = book.items.find((s) => s.id === selected) ?? null;
  const full = book.items.length >= MAX_SIGNATURES;

  const patch = (id: string, change: Partial<Signature>) => setBook((b) => ({ ...b, items: b.items.map((s) => (s.id === id ? { ...s, ...change } : s)) }));

  const add = (name: string, html: string) => {
    if (full) return;
    const id = newSignatureId();
    setBook((b) => {
      const first = b.items.length === 0;
      return {
        ...b,
        items: [...b.items, { id, name, html, updatedAt: new Date().toISOString() }],
        // The first signature is used everywhere straight away; later ones wait to be chosen.
        defaults: first ? { newMessages: id, replies: id } : b.defaults,
      };
    });
    setSelected(id);
    setView({ kind: "edit" });
    setSeed((n) => n + 1);
  };

  const remove = (id: string) => {
    const clear = (c: SignatureChoice): SignatureChoice => ({ newMessages: c.newMessages === id ? null : c.newMessages, replies: c.replies === id ? null : c.replies });
    setBook((b) => ({
      items: b.items.filter((s) => s.id !== id),
      defaults: clear(b.defaults),
      byAddress: Object.fromEntries(Object.entries(b.byAddress).map(([a, c]) => [a, clear(c)])),
    }));
    const next = book.items.find((s) => s.id !== id)?.id ?? null;
    setSelected(next);
    if (!next) setView({ kind: "design" });
    setSeed((n) => n + 1);
  };

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await saveSignatureBook(book);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(0, "unexpected", messageOf(err));
      setProblem(e);
      // Point at the signature the problem is in.
      const field = Object.keys(e.fields)[0];
      const index = field ? /^items\.(\d+)\./.exec(field)?.[1] : undefined;
      if (index !== undefined && book.items[Number(index)]) {
        setSelected(book.items[Number(index)]!.id);
        setView({ kind: "edit" });
      }
    } finally {
      setBusy(false);
    }
  };

  const currentIndex = current ? book.items.indexOf(current) : -1;
  const nameError = currentIndex >= 0 ? problem?.fields[`items.${currentIndex}.name`] : undefined;
  const htmlError = currentIndex >= 0 ? problem?.fields[`items.${currentIndex}.html`] : undefined;

  return (
    <div className="grid gap-6">
      <div className="grid gap-5 md:grid-cols-[13rem_minmax(0,1fr)]">
        <aside className="grid content-start gap-2">
          <ul className="grid gap-1" aria-label="Your signatures">
            {book.items.map((s) => {
              const where = usedFor(book, s.id);
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(s.id);
                      setView({ kind: "edit" });
                    }}
                    aria-current={view.kind === "edit" && selected === s.id ? "true" : undefined}
                    className={cx(
                      "grid w-full gap-0.5 rounded-xl border px-3 py-2 text-left",
                      view.kind === "edit" && selected === s.id ? "border-brand bg-brand-tint" : "border-transparent hover:bg-blush",
                    )}
                  >
                    <span className="truncate text-sm font-semibold">{s.name || "Untitled"}</span>
                    <span className="truncate text-xs text-muted">{signatureSnippet(s.html) || "Empty"}</span>
                    {where && <span className="truncate text-[0.7rem] font-medium text-brand-text">{where}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="grid gap-1.5 border-t border-line pt-2">
            <Button className="justify-start" disabled={full} onClick={() => add(`Signature ${book.items.length + 1}`, "")}>
              <Plus className="size-4" aria-hidden /> New blank signature
            </Button>
            <Button className="justify-start" disabled={full} onClick={() => setView({ kind: "design" })}>
              <LayoutTemplate className="size-4" aria-hidden /> Start from a design
            </Button>
            {full && <p className="text-xs text-muted">You have {MAX_SIGNATURES} signatures, the most you can keep. Delete one to add another.</p>}
          </div>
        </aside>

        <section className="min-w-0">
          {view.kind === "design" ? (
            <DesignBuilder
              session={session}
              onCancel={book.items.length > 0 ? () => setView({ kind: "edit" }) : undefined}
              onUse={(name, html) => add(name, html)}
            />
          ) : current ? (
            <div className="grid gap-3">
              <div className="flex items-end gap-2">
                <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-semibold">
                  Name
                  <input
                    value={current.name}
                    maxLength={MAX_SIGNATURE_NAME}
                    onChange={(e) => patch(current.id, { name: e.target.value })}
                    aria-invalid={nameError ? true : undefined}
                    className={cx(inputClass, "font-normal")}
                    placeholder="For example: Work, Short, Personal"
                  />
                </label>
                <IconButton label={`Make a copy of ${current.name}`} disabled={full} onClick={() => add(`${current.name} copy`.slice(0, MAX_SIGNATURE_NAME), current.html)}>
                  <Copy className="size-4" aria-hidden />
                </IconButton>
                <IconButton label={`Delete ${current.name}`} onClick={() => remove(current.id)}>
                  <Trash2 className="size-4" aria-hidden />
                </IconButton>
              </div>
              <InlineError>{nameError}</InlineError>
              <SignatureEditor key={`${current.id}-${seed}`} label={current.name || "Signature"} initialHtml={current.html} onChange={(html) => patch(current.id, { html })} />
              <InlineError>{htmlError}</InlineError>
              <p className="text-xs text-muted">
                Shown on white, the way most people will see it. Pictures are sent inside the message, so they show without anyone having to load images.
              </p>
            </div>
          ) : null}
        </section>
      </div>

      {book.items.length > 0 && (
        <section className="grid gap-3 border-t border-line pt-5" aria-labelledby="signature-defaults">
          <div>
            <h3 id="signature-defaults" className="text-sm font-semibold">
              Which signature to add
            </h3>
            <p className="text-xs text-muted">Added when you start writing. You can switch or remove it in each message.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="pb-2 pr-3 font-semibold">When writing from</th>
                  <th className="pb-2 pr-3 font-semibold">New messages</th>
                  <th className="pb-2 font-semibold">Replies and forwards</th>
                </tr>
              </thead>
              <tbody>
                <ChoiceRow label={session.address} items={book.items} value={book.defaults} onChange={(defaults) => defaults && setBook((b) => ({ ...b, defaults }))} />
                {others.map((i) => (
                  <ChoiceRow
                    key={i.address}
                    label={identityLabel(i)}
                    items={book.items}
                    value={book.byAddress[i.address] ?? null}
                    inherit={session.address}
                    onChange={(choice) =>
                      setBook((b) => {
                        const byAddress = { ...b.byAddress };
                        if (choice) byAddress[i.address] = choice;
                        else delete byAddress[i.address];
                        return { ...b, byAddress };
                      })
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {problem && <InlineError>{problem.message}</InlineError>}

      <div className="-mx-5 -mb-4 flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} onClick={() => void save()}>
          Save signatures
        </Button>
      </div>
    </div>
  );
}

/** "New messages and replies", "New messages" or "" for the list. */
function usedFor(book: SignatureBook, id: string): string {
  const n = book.defaults.newMessages === id;
  const r = book.defaults.replies === id;
  const extra = Object.values(book.byAddress).some((c) => c.newMessages === id || c.replies === id);
  const own = n && r ? "New messages and replies" : n ? "New messages" : r ? "Replies" : "";
  return own || (extra ? "Used for another address" : "");
}

function ChoiceRow({
  label,
  items,
  value,
  inherit,
  onChange,
}: {
  label: string;
  items: Signature[];
  /** null: this address uses the own address's choice. */
  value: SignatureChoice | null;
  /** Set for other addresses: offers "same as" that address. */
  inherit?: string;
  onChange: (choice: SignatureChoice | null) => void;
}) {
  const select = (which: keyof SignatureChoice) => (
    <select
      aria-label={`${which === "newMessages" ? "New messages" : "Replies and forwards"} from ${label}`}
      value={value === null ? "__inherit" : (value[which] ?? "")}
      onChange={(e) => {
        const v = e.target.value;
        if (v === "__inherit") return onChange(null);
        const base: SignatureChoice = value ?? { newMessages: null, replies: null };
        onChange({ ...base, [which]: v || null });
      }}
      className={cx(inputClass, "h-9 w-full min-w-0")}
    >
      {inherit && <option value="__inherit">Same as {inherit}</option>}
      <option value="">No signature</option>
      {items.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name || "Untitled"}
        </option>
      ))}
    </select>
  );
  return (
    <tr className="border-t border-line">
      <td className="max-w-56 truncate py-2 pr-3 font-medium" title={label}>
        {label}
      </td>
      <td className="py-2 pr-3">{select("newMessages")}</td>
      <td className="py-2">{select("replies")}</td>
    </tr>
  );
}

/* --------------------------------- Designs -------------------------------- */

const FIELD_ROWS: Array<{ key: keyof LayoutFields; label: string; placeholder: string; type?: string; autoComplete?: string }> = [
  { key: "name", label: "Name", placeholder: "Maya Lindqvist", autoComplete: "name" },
  { key: "title", label: "Job title", placeholder: "Design lead", autoComplete: "organization-title" },
  { key: "company", label: "Company", placeholder: "Lindqvist Studio", autoComplete: "organization" },
  { key: "phone", label: "Phone", placeholder: "+46 8 123 45 67", type: "tel", autoComplete: "tel" },
  { key: "mobile", label: "Mobile", placeholder: "+46 70 123 45 67", type: "tel" },
  { key: "email", label: "Email", placeholder: "maya@example.org", type: "email", autoComplete: "email" },
  { key: "website", label: "Website", placeholder: "example.org" },
  { key: "address", label: "Address", placeholder: "Hornsgatan 12, Stockholm", autoComplete: "street-address" },
  { key: "linkedin", label: "LinkedIn", placeholder: "linkedin.com/in/your-name" },
  { key: "x", label: "X", placeholder: "x.com/your-name" },
  { key: "meeting", label: "Booking link", placeholder: "Where people book a call with you" },
];

function DesignBuilder({ session, onUse, onCancel }: { session: SessionInfo; onUse: (name: string, html: string) => void; onCancel?: () => void }) {
  const [layout, setLayout] = useState<LayoutId>("logo");
  const [fields, setFields] = useState<LayoutFields>({ ...EMPTY_FIELDS, name: session.settings.displayName, email: session.address });
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState("");
  const set = (patch: Partial<LayoutFields>) => setFields((f) => ({ ...f, ...patch }));
  const info = LAYOUTS.find((l) => l.id === layout)!;

  // The preview shows the picture through the tab's mailbox; the saved design keeps the plain address.
  const previewHtml = useMemo(() => buildLayout(layout, { ...fields, image: fields.image ? withAccount(fields.image) : "" }), [layout, fields]);
  const empty = !fields.name.trim() && !fields.title.trim() && !fields.company.trim() && !fields.phone.trim();

  const pickPicture = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setProblem("");
    try {
      set({ image: await addSignaturePicture(file) });
    } catch (err) {
      setProblem(pictureError(err));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-2">
        <SignatureIcon className="size-4 text-brand-text" aria-hidden />
        <h3 className="mr-auto text-sm font-semibold">Start from a design</h3>
        {onCancel && (
          <IconButton label="Back to your signatures" onClick={onCancel}>
            <X className="size-4" aria-hidden />
          </IconButton>
        )}
      </div>

      <fieldset>
        <legend className="sr-only">Design</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {LAYOUTS.map((l) => (
            <label
              key={l.id}
              className={cx(
                "grid cursor-pointer gap-0.5 rounded-xl border px-2.5 py-2 text-left has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand",
                layout === l.id ? "border-brand bg-brand-tint" : "border-line-strong hover:bg-blush",
              )}
            >
              <input type="radio" name="signature-layout" value={l.id} checked={layout === l.id} onChange={() => setLayout(l.id)} className="sr-only" />
              <LayoutGlyph id={l.id} />
              <span className="text-sm font-semibold">{l.label}</span>
              <span className="text-[0.7rem] leading-snug text-muted">{l.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="grid content-start gap-3">
          <div className="grid gap-2.5 sm:grid-cols-2">
            {FIELD_ROWS.map((r) => (
              <label key={r.key} className={cx("grid gap-1 text-xs font-semibold", r.key === "address" || r.key === "meeting" ? "sm:col-span-2" : "")}>
                {r.label}
                <input
                  type={r.type ?? "text"}
                  autoComplete={r.autoComplete ?? "off"}
                  value={fields[r.key]}
                  maxLength={200}
                  placeholder={r.placeholder}
                  onChange={(e) => set({ [r.key]: e.target.value })}
                  className={cx(inputClass, "h-9 font-normal")}
                />
              </label>
            ))}
          </div>

          {info.picture && (
            <div className="grid gap-1.5">
              <span className="text-xs font-semibold">{info.picture === "photo" ? "Photo" : "Logo"}</span>
              <div className="flex items-center gap-2">
                <label className={cx("inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border border-line-strong px-3 text-sm font-medium hover:bg-blush has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand", uploading && "opacity-60")}>
                  <ImagePlus className="size-4" aria-hidden />
                  {uploading ? "Adding…" : fields.image ? "Change picture" : "Add a picture"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    className="sr-only"
                    disabled={uploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      void pickPicture(file);
                    }}
                  />
                </label>
                {fields.image && (
                  <Button variant="ghost" className="h-9" onClick={() => set({ image: "" })}>
                    Remove
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted">{info.picture === "photo" ? "A square photo works best. It is shown round." : "PNG with a clear background works best."} Large pictures are made smaller for you.</p>
            </div>
          )}
          <InlineError>{problem}</InlineError>

          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-xs font-semibold">Accent colour</legend>
            <div className="flex flex-wrap gap-2">
              {ACCENTS.map((a) => (
                <label key={a.value} title={a.label} className={cx("grid size-8 cursor-pointer place-items-center rounded-full border-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand", fields.accent === a.value ? "border-ink" : "border-transparent")}>
                  <input type="radio" name="signature-accent" value={a.value} checked={fields.accent === a.value} onChange={() => set({ accent: a.value })} className="sr-only" aria-label={a.label} />
                  <span className="size-6 rounded-full" style={{ background: a.value }} />
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="grid content-start gap-2">
          <span className="text-xs font-semibold text-muted">Preview</span>
          <div className="overflow-hidden rounded-2xl border border-line bg-white px-5 py-5 text-[#1b1f2a]">
            <p className="mb-4 text-sm text-[#5b6475]">Thanks, talk soon.</p>
            {empty ? (
              <p className="text-sm text-[#9aa1ad]">Fill in your details to see your signature here.</p>
            ) : (
              // Built by buildLayout from escaped text and our own picture address: no markup from outside.
              <div className="signature-preview overflow-x-auto" dangerouslySetInnerHTML={{ __html: previewHtml }} />
            )}
          </div>
          <Button variant="primary" className="justify-self-start" disabled={empty || uploading} onClick={() => onUse(fields.company.trim() ? `${fields.company.trim()}` : info.label, buildLayout(layout, fields))}>
            Use this design
          </Button>
          <p className="text-xs text-muted">You can change anything afterwards: text, colours, links and pictures.</p>
        </div>
      </div>
    </div>
  );
}

/** A small drawing of each design for the picker. */
function LayoutGlyph({ id }: { id: LayoutId }) {
  const bar = (w: string, strong = false) => <span className={cx("block h-1.5 rounded-full", strong ? "bg-ink/70" : "bg-line-strong")} style={{ width: w }} />;
  return (
    <span aria-hidden className="mb-1 flex h-10 items-center gap-1.5 rounded-lg bg-blush/70 px-2">
      {id === "logo" && <span className="size-6 shrink-0 rounded-md bg-brand/70" />}
      {id === "photo" && <span className="size-6 shrink-0 rounded-full bg-brand/70" />}
      {id === "compact" ? (
        <span className="flex flex-1 gap-1">
          {bar("30%", true)}
          {bar("25%")}
          {bar("30%")}
        </span>
      ) : (
        <span className={cx("grid flex-1 gap-1", (id === "simple" || id === "logo") && "border-l-2 border-brand pl-1.5")}>
          {bar("70%", true)}
          {bar("50%")}
          {id === "banner" ? <span className="block h-2 w-3/4 rounded-sm bg-brand/70" /> : bar("80%")}
        </span>
      )}
    </span>
  );
}

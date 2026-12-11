"use client";

import { ArrowLeft, Building2, Cake, Download, Mail, Menu as MenuIcon, NotebookText, Pencil, Phone, Plus, Search, Smartphone, Tag, Trash2, Upload, UserRound, Users } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf, accountHeaders } from "@/lib/client/api";
import { formatDay } from "@/lib/client/dates";
import type { SessionInfo } from "@/lib/shared/types";
import type { Contact, ImportResult } from "@/lib/shared/workspace";
import { Avatar, Button, ConfirmDialog, cx, EmptyState, ErrorState, IconButton, inputClass, Modal, useToast } from "../ui";
import { ContactEditor } from "./contact-editor";
import { Sidebar, WorkspaceShell } from "./shell";
import { SyncCard } from "./sync-card";

const KEY = "/mailapi/workspace/contacts";

export function ContactsApp() {
  return <WorkspaceShell loadingLabel="Opening your contacts">{(session) => <ContactsWorkspace session={session} />}</WorkspaceShell>;
}

export function displayName(c: Contact): string {
  return c.fullName || [c.firstName, c.lastName].filter(Boolean).join(" ") || c.organization || c.emails[0]?.value || c.phones[0]?.value || "Unnamed";
}

function fold(v: string): string {
  return v.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function matches(c: Contact, q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  const hay = fold([displayName(c), c.organization, c.title, ...c.emails.map((e) => e.value), ...c.phones.map((p) => p.value), ...c.groups].join(" "));
  return words.every((w) => hay.includes(w));
}

function ContactsWorkspace({ session }: { session: SessionInfo }) {
  const toast = useToast();
  const contacts = useSWR<{ items: Contact[] }, ApiError>(KEY, fetcher, { revalidateOnFocus: true });
  const list = useMemo(() => contacts.data?.items ?? [], [contacts.data]);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ contact: Contact | null } | null>(null);
  const [deleting, setDeleting] = useState<Contact | null>(null);
  const [busy, setBusy] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of list) for (const g of c.groups) counts.set(g, (counts.get(g) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [list]);
  const shown = useMemo(() => list.filter((c) => (!group || c.groups.includes(group)) && (!query.trim() || matches(c, query))), [list, group, query]);
  const current = list.find((c) => c.name === selected) ?? null;

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`${KEY}?name=${encodeURIComponent(deleting.name)}&etag=${encodeURIComponent(deleting.etag)}`, { method: "DELETE" });
      toast(`${displayName(deleting)} deleted.`);
      if (selected === deleting.name) setSelected(null);
      setDeleting(null);
      await contacts.mutate();
    } catch (err) {
      toast(messageOf(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File) {
    const format = /\.csv$/i.test(file.name) || file.type === "text/csv" ? "csv" : /\.(vcf|vcard)$/i.test(file.name) || file.type.includes("vcard") ? "vcf" : null;
    if (!format) {
      toast("Choose a vCard (.vcf) or CSV (.csv) file.", "error");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast("The file is too large. It can be up to 10 MB.", "error");
      return;
    }
    setBusy(true);
    toast("Importing contacts…");
    try {
      const response = await fetch(`${KEY}/import?format=${format}`, {
        method: "POST",
        headers: { ...accountHeaders(), "content-type": format === "csv" ? "text/csv" : "text/vcard", "x-rexo-csrf": session.csrf, accept: "application/json" },
        body: file,
        credentials: "same-origin",
      });
      const body = (await response.json().catch(() => null)) as (ImportResult & { error?: { message: string } }) | null;
      if (!response.ok || !body || body.error) throw new ApiError(response.status, "import_failed", body?.error?.message ?? "The file could not be imported. Try again.");
      toast(
        `${body.imported === 1 ? "1 contact" : `${body.imported} contacts`} imported.${body.skipped > 0 ? ` ${body.skipped} could not be read and ${body.skipped === 1 ? "was" : "were"} skipped.` : ""}`,
        body.skipped > 0 ? "error" : "info",
      );
      await contacts.mutate();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "The file could not be imported. Check your connection and try again.", "error");
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  const navButton = (label: string, value: string | null, count: number, icon: React.ReactNode) => (
    <li key={value ?? "__all"}>
      <button
        type="button"
        aria-current={group === value ? "page" : undefined}
        onClick={() => {
          setGroup(value);
          setRailOpen(false);
        }}
        className={cx(
          "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
          group === value ? "bg-surface font-semibold shadow-sm ring-1 ring-line" : "text-muted hover:bg-surface/70 hover:text-ink",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs tabular-nums text-muted">{count}</span>
      </button>
    </li>
  );

  return (
    <div className="app-shell grid grid-cols-1 bg-bg md:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:grid-cols-[232px_minmax(0,360px)_minmax(0,1fr)]">
      <Sidebar area="contacts" title="Rexo contacts" session={session} open={railOpen} onClose={() => setRailOpen(false)}>
        <div className="px-1 pb-3">
          <Button
            variant="brand"
            className="w-full"
            onClick={() => {
              setRailOpen(false);
              setEditing({ contact: null });
            }}
          >
            <Plus className="size-4" aria-hidden /> New contact
          </Button>
        </div>
        <ul className="grid gap-0.5">{navButton("All contacts", null, list.length, <Users className="size-4 shrink-0" aria-hidden />)}</ul>
        <p className="label mt-4 px-2.5 text-[0.65rem] text-muted">Groups</p>
        {groups.length === 0 ? (
          <p className="px-2.5 py-1 text-xs text-muted">Add a group to a contact to see it here.</p>
        ) : (
          <ul className="grid gap-0.5">{groups.map(([g, n]) => navButton(g, g, n, <Tag className="size-4 shrink-0" aria-hidden />))}</ul>
        )}
        <div className="mt-4 grid gap-0.5 px-0">
          <input ref={fileInput} type="file" accept=".vcf,.vcard,.csv,text/vcard,text/csv" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} />
          <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm text-muted hover:bg-surface/70 hover:text-ink disabled:opacity-50">
            <Upload className="size-4 shrink-0" aria-hidden /> Import vCard or CSV
          </button>
          <a href={`${KEY}/export?format=vcf`} download="contacts.vcf" className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-muted hover:bg-surface/70 hover:text-ink">
            <Download className="size-4 shrink-0" aria-hidden /> Export as vCard
          </a>
          <a href={`${KEY}/export?format=csv`} download="contacts.csv" className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-muted hover:bg-surface/70 hover:text-ink">
            <Download className="size-4 shrink-0" aria-hidden /> Export as CSV
          </a>
          <button type="button" onClick={() => setSyncOpen(true)} className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm text-muted hover:bg-surface/70 hover:text-ink">
            <Smartphone className="size-4 shrink-0" aria-hidden /> Sync with your phone
          </button>
        </div>
      </Sidebar>

      <section aria-label="Contact list" className={cx("min-h-0 min-w-0 flex-col border-r border-line", current || editing ? "hidden md:flex" : "flex")}>
        <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2">
          <IconButton label="Open menu" onClick={() => setRailOpen(true)} className="lg:hidden">
            <MenuIcon className="size-4" aria-hidden />
          </IconButton>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={group ? `Search ${group}` : "Search contacts"} aria-label="Search contacts" className={cx(inputClass, "rounded-full pl-9")} />
          </div>
          <IconButton label="New contact" onClick={() => setEditing({ contact: null })} className="lg:hidden">
            <Plus className="size-4" aria-hidden />
          </IconButton>
        </div>
        <div className="pane-scroll min-h-0 flex-1">
          {contacts.error && !contacts.data ? (
            <ErrorState message={contacts.error.message} onRetry={() => void contacts.mutate()} />
          ) : !contacts.data ? (
            <div className="grid gap-3 p-4" aria-busy="true" aria-label="Loading contacts">
              {[70, 55, 62, 48, 66].map((w, i) => (
                <div key={i} className="flex items-center gap-3">
                  <div className="skeleton size-9 !rounded-full" />
                  <div className="skeleton h-4" style={{ width: `${w}%` }} />
                </div>
              ))}
            </div>
          ) : list.length === 0 ? (
            <EmptyState icon={<UserRound className="size-5" aria-hidden />} title="No contacts yet">
              <p>Add people you write to, or import a vCard or CSV file from another address book.</p>
            </EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState icon={<Search className="size-5" aria-hidden />} title="No matches">
              <p>No contact matches {query.trim() ? `“${query.trim()}”` : "this group"}.</p>
            </EmptyState>
          ) : (
            <ul aria-label={`${shown.length} contacts`}>
              {shown.map((c) => (
                <li key={c.name}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(c.name);
                      setEditing(null);
                    }}
                    aria-current={selected === c.name ? "true" : undefined}
                    className={cx("flex w-full items-center gap-3 border-b border-line px-4 py-2.5 text-left hover:bg-blush", selected === c.name && "bg-brand-tint/60")}
                  >
                    <Avatar name={displayName(c)} seed={c.emails[0]?.value ?? c.name} className="size-9 text-xs" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{displayName(c)}</span>
                      <span className="block truncate text-xs text-muted">{c.emails[0]?.value ?? c.phones[0]?.value ?? c.organization}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section aria-label="Contact" className={cx("min-h-0 min-w-0 flex-col bg-bg", current || editing ? "flex" : "hidden md:flex")}>
        {editing ? (
          <ContactEditor
            key={editing.contact?.name ?? "new"}
            contact={editing.contact}
            groups={groups.map(([g]) => g)}
            onCancel={() => setEditing(null)}
            onSaved={async (saved, isNew) => {
              setEditing(null);
              setSelected(saved.name);
              toast(isNew ? "Contact added." : "Contact saved.");
              await contacts.mutate();
            }}
          />
        ) : current ? (
          <ContactDetail contact={current} onBack={() => setSelected(null)} onEdit={() => setEditing({ contact: current })} onDelete={() => setDeleting(current)} />
        ) : (
          <div className="grid flex-1 place-items-center">
            <EmptyState icon={<UserRound className="size-5" aria-hidden />} title="No contact open">
              <p>Choose a contact to see their details.</p>
            </EmptyState>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={deleting !== null}
        danger
        busy={busy}
        title={`Delete ${deleting ? displayName(deleting) : "contact"}?`}
        confirmLabel="Delete contact"
        onClose={() => setDeleting(null)}
        onConfirm={() => void remove()}
      >
        <p>The contact is removed from every phone and app that syncs this address book. This cannot be undone.</p>
      </ConfirmDialog>
      <Modal open={syncOpen} onClose={() => setSyncOpen(false)} title="Sync with your phone" wide>
        <SyncCard session={session} plain />
      </Modal>
    </div>
  );
}

const EMAIL_LABELS = { home: "Home", work: "Work", other: "Email" } as const;
const PHONE_LABELS = { cell: "Mobile", home: "Home", work: "Work", other: "Phone" } as const;

function ContactDetail({ contact, onBack, onEdit, onDelete }: { contact: Contact; onBack: () => void; onEdit: () => void; onDelete: () => void }) {
  const name = displayName(contact);
  const a = contact.address;
  const address = [a.street, [a.postcode, a.city].filter(Boolean).join(" "), a.region, a.country].filter(Boolean);
  const birthday = /^\d{4}-\d{2}-\d{2}$/.test(contact.birthday)
    ? formatDay(contact.birthday, { day: "numeric", month: "long", year: "numeric" })
    : /^--\d{2}-\d{2}$/.test(contact.birthday)
      ? formatDay(`2000${contact.birthday.slice(1)}`, { day: "numeric", month: "long" })
      : "";
  const row = (icon: React.ReactNode, label: string, children: React.ReactNode) => (
    <div className="flex gap-3 py-2.5">
      <span className="mt-0.5 text-muted">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">{label}</p>
        <div className="break-words text-sm">{children}</div>
      </div>
    </div>
  );
  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2">
        <IconButton label="Back to contacts" onClick={onBack} className="md:hidden">
          <ArrowLeft className="size-4" aria-hidden />
        </IconButton>
        <span className="mr-auto" />
        <IconButton label="Edit contact" onClick={onEdit}>
          <Pencil className="size-4" aria-hidden />
        </IconButton>
        <IconButton label="Delete contact" onClick={onDelete}>
          <Trash2 className="size-4" aria-hidden />
        </IconButton>
      </div>
      <div className="pane-scroll min-h-0 flex-1">
        <article className="mx-auto max-w-2xl px-4 py-6 md:px-7">
          <div className="flex items-center gap-4">
            <Avatar name={name} seed={contact.emails[0]?.value ?? contact.name} className="size-16 text-lg" />
            <div className="min-w-0">
              <h2 className="heading break-words text-xl md:text-2xl">{name}</h2>
              {(contact.title || contact.organization) && <p className="text-sm text-muted">{[contact.title, contact.organization].filter(Boolean).join(", ")}</p>}
            </div>
          </div>
          {contact.groups.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Groups">
              {contact.groups.map((g) => (
                <li key={g} className="rounded-full bg-brand-tint px-2.5 py-0.5 text-xs font-semibold text-brand-text">
                  {g}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface px-4">
            {contact.emails.map((e, i) => (
              <div key={`e${i}`}>{row(<Mail className="size-4" aria-hidden />, EMAIL_LABELS[e.type], <span className="select-all">{e.value}</span>)}</div>
            ))}
            {contact.phones.map((p, i) => (
              <div key={`p${i}`}>
                {row(
                  <Phone className="size-4" aria-hidden />,
                  PHONE_LABELS[p.type],
                  <a href={`tel:${p.value.replace(/[^\d+]/g, "")}`} className="text-brand-text hover:underline">
                    {p.value}
                  </a>,
                )}
              </div>
            ))}
            {address.length > 0 && row(<Building2 className="size-4" aria-hidden />, "Address", <span className="whitespace-pre-line">{address.join("\n")}</span>)}
            {birthday && row(<Cake className="size-4" aria-hidden />, "Birthday", birthday)}
            {contact.notes && row(<NotebookText className="size-4" aria-hidden />, "Notes", <span className="whitespace-pre-wrap">{contact.notes}</span>)}
            {contact.emails.length === 0 && contact.phones.length === 0 && address.length === 0 && !birthday && !contact.notes && (
              <p className="py-4 text-sm text-muted">No other details yet. Choose edit to add an email address or phone number.</p>
            )}
          </div>
        </article>
      </div>
    </>
  );
}

/**
 * Ready-made signature designs. Each turns a few details into HTML that mail
 * apps draw the same way: tables for layout, inline styles only, web-safe
 * fonts, and pictures with a fixed width. The result can then be changed
 * freely in the signature editor.
 */

export interface LayoutFields {
  name: string;
  title: string;
  company: string;
  phone: string;
  mobile: string;
  email: string;
  website: string;
  address: string;
  linkedin: string;
  x: string;
  meeting: string;
  /** A signature picture address (logo or photo), or "". */
  image: string;
  accent: string;
}

export type LayoutId = "simple" | "logo" | "photo" | "banner" | "compact";

export const LAYOUTS: Array<{ id: LayoutId; label: string; hint: string; picture: "logo" | "photo" | null }> = [
  { id: "simple", label: "Simple", hint: "Name, role and contact details", picture: null },
  { id: "logo", label: "Logo beside", hint: "Your logo next to the details", picture: "logo" },
  { id: "photo", label: "Photo", hint: "A round photo of you", picture: "photo" },
  { id: "banner", label: "Logo below", hint: "Details, then a wide logo", picture: "logo" },
  { id: "compact", label: "One line", hint: "Short, good for replies", picture: null },
];

/** Accent colours that read well on white and in dark mail apps. */
export const ACCENTS: Array<{ value: string; label: string }> = [
  { value: "#1f5bff", label: "Cobalt" },
  { value: "#0f8f7e", label: "Teal" },
  { value: "#6d45e8", label: "Violet" },
  { value: "#c27a00", label: "Amber" },
  { value: "#c2347f", label: "Magenta" },
  { value: "#2b2f38", label: "Graphite" },
];

export const EMPTY_FIELDS: LayoutFields = {
  name: "",
  title: "",
  company: "",
  phone: "",
  mobile: "",
  email: "",
  website: "",
  address: "",
  linkedin: "",
  x: "",
  meeting: "",
  image: "",
  accent: ACCENTS[0]!.value,
};

const FONT = "font-family:Arial,Helvetica,sans-serif";
const INK = "#1b1f2a";
const MUTED = "#5b6475";

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** An address as a link target: web addresses get https://, anything odd is dropped. */
export function webLink(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  const url = /^https?:\/\//i.test(v) ? v : `https://${v.replace(/^\/+/, "")}`;
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes(".") ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** A web address as people read it: no scheme, no trailing slash. */
function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
}

function telLink(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

function safeColor(value: string): string {
  return /^#[0-9a-f]{6}$/i.test(value) ? value : ACCENTS[0]!.value;
}

function link(href: string, text: string, color: string): string {
  // One piece of contact detail never breaks across lines; the gaps between them can.
  return `<a href="${esc(href)}" style="color:${color};text-decoration:none;white-space:nowrap">${esc(text)}</a>`;
}

/** Phone, email and web as separate pieces, each a link. */
function contactBits(f: LayoutFields, accent: string): string[] {
  const bits: string[] = [];
  if (f.phone.trim()) bits.push(link(telLink(f.phone), f.phone.trim(), INK));
  if (f.mobile.trim()) bits.push(link(telLink(f.mobile), f.mobile.trim(), INK));
  if (f.email.trim()) bits.push(link(`mailto:${f.email.trim()}`, f.email.trim(), INK));
  const site = webLink(f.website);
  if (site) bits.push(link(site, shortUrl(site), accent));
  return bits;
}

function socialBits(f: LayoutFields, accent: string): string[] {
  const bits: string[] = [];
  const linkedin = webLink(f.linkedin);
  if (linkedin) bits.push(link(linkedin, "LinkedIn", accent));
  const x = webLink(f.x);
  if (x) bits.push(link(x, "X", accent));
  const meeting = webLink(f.meeting);
  if (meeting) bits.push(link(meeting, "Book a meeting", accent));
  return bits;
}

const dot = `<span style="color:#c3c8d2">&nbsp;&nbsp;·&nbsp;&nbsp;</span>`;

/** The name, role and contact lines shared by most designs. */
function details(f: LayoutFields, accent: string): string {
  const lines: string[] = [];
  if (f.name.trim()) lines.push(`<div style="${FONT};font-size:15px;line-height:20px;font-weight:bold;color:${INK}">${esc(f.name.trim())}</div>`);
  const role = [f.title.trim(), f.company.trim()].filter(Boolean);
  if (role.length > 0) {
    const company = f.company.trim() ? `<span style="color:${accent};font-weight:bold">${esc(f.company.trim())}</span>` : "";
    const text = f.title.trim() && company ? `${esc(f.title.trim())}, ${company}` : f.title.trim() ? esc(f.title.trim()) : company;
    lines.push(`<div style="${FONT};font-size:13px;line-height:19px;color:${MUTED}">${text}</div>`);
  }
  const contact = contactBits(f, accent);
  if (contact.length > 0) lines.push(`<div style="${FONT};font-size:13px;line-height:19px;color:${INK};padding-top:6px">${contact.join(dot)}</div>`);
  if (f.address.trim()) lines.push(`<div style="${FONT};font-size:12px;line-height:18px;color:${MUTED}">${esc(f.address.trim())}</div>`);
  const social = socialBits(f, accent);
  if (social.length > 0) lines.push(`<div style="${FONT};font-size:12px;line-height:18px;padding-top:6px">${social.join(dot)}</div>`);
  return lines.join("");
}

function picture(src: string, width: number, round: boolean, alt: string): string {
  const radius = round ? `border-radius:${width}px;` : "";
  return `<img src="${esc(src)}" alt="${esc(alt)}" width="${width}" style="width:${width}px;max-width:${width}px;height:auto;border:0;${radius}">`;
}

export function buildLayout(id: LayoutId, f: LayoutFields): string {
  const accent = safeColor(f.accent);
  const alt = f.company.trim() || f.name.trim() || "Logo";
  const table = (inner: string) => `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tbody>${inner}</tbody></table>`;

  switch (id) {
    case "simple":
      return table(`<tr><td style="border-left:3px solid ${accent};padding:2px 0 2px 12px">${details(f, accent)}</td></tr>`);
    case "logo": {
      const pic = f.image ? `<td valign="middle" style="padding:0 14px 0 0">${picture(f.image, 80, false, alt)}</td>` : "";
      return table(`<tr>${pic}<td valign="middle" style="border-left:2px solid ${accent};padding:2px 0 2px 14px">${details(f, accent)}</td></tr>`);
    }
    case "photo": {
      const pic = f.image ? `<td valign="middle" style="padding:0 14px 0 0">${picture(f.image, 72, true, f.name.trim() || "Photo")}</td>` : "";
      return table(`<tr>${pic}<td valign="middle">${details(f, accent)}</td></tr>`);
    }
    case "banner": {
      const pic = f.image ? `<tr><td style="padding:12px 0 0 0">${picture(f.image, 200, false, alt)}</td></tr>` : "";
      return table(`<tr><td style="border-top:2px solid ${accent};padding:10px 0 0 0">${details(f, accent)}</td></tr>${pic}`);
    }
    case "compact": {
      const bits: string[] = [];
      if (f.name.trim()) bits.push(`<b style="color:${INK}">${esc(f.name.trim())}</b>`);
      const role = [f.title.trim(), f.company.trim()].filter(Boolean).join(", ");
      if (role) bits.push(`<span style="color:${MUTED}">${esc(role)}</span>`);
      bits.push(...contactBits(f, accent));
      return `<div style="${FONT};font-size:13px;line-height:19px">${bits.join(dot)}</div>`;
    }
  }
}

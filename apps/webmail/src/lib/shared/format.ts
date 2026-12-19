import type { Address } from "./types";

/** `"Hana Novak" <hana@example.org>` for display and for editing recipients. */
export function formatAddress(a: Address): string {
  if (!a.name || a.name === a.address) return a.address;
  const needsQuotes = /[",;:<>@()[\]\\.]/.test(a.name);
  const name = needsQuotes ? `"${a.name.replace(/(["\\])/g, "\\$1")}"` : a.name;
  return `${name} <${a.address}>`;
}

export function formatAddressList(list: Address[]): string {
  return list.map(formatAddress).join(", ");
}

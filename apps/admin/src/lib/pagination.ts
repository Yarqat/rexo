export const DEFAULT_PAGE_SIZE = 25;

export function pageCount(total: number, pageSize: number): number {
  if (total <= 0 || pageSize <= 0) return 1;
  return Math.ceil(total / pageSize);
}

/** Keeps a page number inside what exists, e.g. after the last row of a page is deleted. */
export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(Math.max(1, Math.floor(page) || 1), pageCount(total, pageSize));
}

/** "26 to 50 of 132" */
export function rangeLabel(page: number, pageSize: number, total: number): string {
  if (total <= 0) return "0 results";
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  if (first > total) return `0 of ${total}`;
  return `${first} to ${last} of ${total}`;
}

/**
 * Splits a newest-first list into the day groups shown as sticky headings:
 * Today, Yesterday, This week, Earlier this month, then one per month.
 */

export interface DayGroup<T> {
  key: string;
  label: string;
  items: T[];
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Monday 00:00 of the week `d` falls in. */
function startOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const offset = (day.getDay() + 6) % 7;
  day.setDate(day.getDate() - offset);
  return day;
}

/** Which group a date belongs to, relative to `now`. */
export function dayGroupOf(iso: string, now: Date): { key: string; label: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { key: "unknown", label: "Earlier" };
  const today = startOfDay(now);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  // Mail dated in the future (a sender's wrong clock) belongs with today's.
  if (d >= today) return { key: "today", label: "Today" };
  if (d >= yesterday) return { key: "yesterday", label: "Yesterday" };
  if (d >= startOfWeek(now)) return { key: "week", label: "This week" };
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return { key: "month", label: "Earlier this month" };
  const sameYear = d.getFullYear() === now.getFullYear();
  const label = d.toLocaleDateString("en-GB", sameYear ? { month: "long" } : { month: "long", year: "numeric" });
  return { key: `m-${d.getFullYear()}-${d.getMonth()}`, label };
}

/** Keeps the list's order; consecutive items in the same group share one heading. */
export function groupByDay<T>(items: T[], dateOf: (item: T) => string, now = new Date()): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const item of items) {
    const { key, label } = dayGroupOf(dateOf(item), now);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label, items: [item] });
  }
  return groups;
}

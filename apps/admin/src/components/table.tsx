"use client";

import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { useId } from "react";
import type { Paged } from "@/lib/api/types";
import type { ListControls, QueryState } from "@/lib/hooks";
import { pageCount, rangeLabel } from "@/lib/pagination";
import { ErrorState, NoMatches, SkeletonRows } from "./states";
import { Button, Card, cx } from "./ui";

export interface Column<T> {
  id: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  /** Hide this column on narrow screens; put what matters into the first column too. */
  hideBelow?: "sm" | "md" | "lg";
  align?: "right";
  /** Extra classes for the cells, e.g. a width. */
  className?: string;
}

const HIDE = { sm: "max-sm:hidden", md: "max-md:hidden", lg: "max-lg:hidden" };

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  caption,
  dim,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Read by screen readers to say what the table lists. */
  caption: string;
  dim?: boolean;
}) {
  return (
    <div className={cx("overflow-x-auto transition-opacity", dim && "opacity-60")}>
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line">
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={cx(
                  "label whitespace-nowrap px-5 py-3 text-[0.6875rem] text-muted",
                  column.hideBelow && HIDE[column.hideBelow],
                  column.align === "right" && "text-right",
                )}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={rowKey(row)} className="transition-colors hover:bg-blush/60">
              {columns.map((column) => (
                <td
                  key={column.id}
                  className={cx(
                    "px-5 py-3.5 align-middle",
                    column.hideBelow && HIDE[column.hideBelow],
                    column.align === "right" && "text-right",
                    column.className,
                  )}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SearchBox({
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cx("relative min-w-0 flex-1 max-sm:basis-full sm:max-w-xs", className)}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input
        id={id}
        type="text"
        inputMode="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder ?? label}
        autoComplete="off"
        spellCheck={false}
        className="h-10 w-full rounded-full border border-line-strong bg-surface pl-10 pr-9 text-base placeholder:text-muted/70 hover:border-ink/40 sm:text-sm"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted hover:bg-blush hover:text-ink"
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  disabled,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  disabled?: boolean;
}) {
  const pages = pageCount(total, pageSize);
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
      <p className="nums text-sm text-muted" aria-live="polite">
        {rangeLabel(page, pageSize, total)}
      </p>
      {pages > 1 ? (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" icon={ChevronLeft} disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
            Previous
          </Button>
          <span className="nums px-1 text-sm text-muted max-sm:sr-only">
            Page {page} of {pages}
          </span>
          <Button variant="outline" size="sm" disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}>
            Next
            <ChevronRight className="size-4" aria-hidden />
          </Button>
        </div>
      ) : null}
    </nav>
  );
}

/**
 * A complete list panel: search and filters on top, then loading, error,
 * permission-denied, empty, no-match or the table, then paging.
 */
export function ListCard<T>({
  query,
  controls,
  columns,
  rowKey,
  caption,
  searchLabel,
  filters,
  empty,
  filtered = false,
}: {
  query: QueryState<Paged<T>>;
  controls: ListControls;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  caption: string;
  /** Omit to hide the search box. */
  searchLabel?: string;
  filters?: React.ReactNode;
  /** Shown when there is nothing at all (no search, no filter). */
  empty: React.ReactNode;
  /** True when a filter other than search is narrowing the list. */
  filtered?: boolean;
}) {
  const data = query.data;
  let body: React.ReactNode;
  if (query.error) {
    body = <ErrorState error={query.error} onRetry={query.reload} />;
  } else if (query.loading || !data) {
    body = <SkeletonRows />;
  } else if (data.items.length === 0 && data.total > 0 && controls.page > 1) {
    body = (
      <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted">
        There is nothing left on this page.
        <Button variant="outline" size="sm" onClick={() => controls.setPage(1)}>
          Go to the first page
        </Button>
      </div>
    );
  } else if (data.items.length === 0) {
    body = controls.q ? (
      <NoMatches search={controls.q} onClear={() => controls.setSearch("")} />
    ) : filtered ? (
      <p className="px-5 py-10 text-center text-sm text-muted">Nothing matches these filters.</p>
    ) : (
      empty
    );
  } else {
    body = (
      <>
        <DataTable columns={columns} rows={data.items} rowKey={rowKey} caption={caption} dim={query.refreshing} />
        <Pagination
          page={controls.page}
          pageSize={data.pageSize}
          total={data.total}
          onPage={controls.setPage}
          disabled={query.refreshing}
        />
      </>
    );
  }

  const showToolbar = Boolean(searchLabel || filters) && !(query.error && query.error.isForbidden);
  return (
    <Card className="overflow-hidden">
      {showToolbar ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
          {searchLabel ? <SearchBox value={controls.search} onChange={controls.setSearch} label={searchLabel} /> : null}
          {filters}
        </div>
      ) : null}
      {body}
    </Card>
  );
}

/** A compact dropdown used as a table filter. */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 max-w-full rounded-full border border-line-strong bg-surface pl-4 pr-8 text-base hover:border-ink/40 sm:text-sm"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

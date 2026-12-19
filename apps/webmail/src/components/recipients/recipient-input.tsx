"use client";

import { useEffect, useId, useRef, useState } from "react";
import { fetchSuggestions } from "@/lib/client/suggest-sources";
import { addressesIn, applySuggestion, currentToken } from "@/lib/shared/suggest";
import type { ContactSuggestion } from "@/lib/shared/types";
import { Avatar, cx } from "../ui";

const DEBOUNCE_MS = 120;

interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  placeholder?: string;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
}

/**
 * A recipient field (To, Cc or Bcc) that suggests addresses as you type,
 * following the WAI-ARIA combobox pattern: arrow keys move through the list,
 * Enter picks, Escape closes, and the list is announced to screen readers.
 */
export function RecipientInput({ id, value, onChange, inputRef, placeholder, invalid, describedBy, className }: Props) {
  const listId = useId();
  const [items, setItems] = useState<ContactSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Tab completes only after the arrow keys were used; otherwise it moves on to the next field as usual.
  const [navigated, setNavigated] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const request = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      request.current?.abort();
    },
    [],
  );

  const close = () => {
    window.clearTimeout(timer.current);
    request.current?.abort();
    setOpen(false);
    setNavigated(false);
  };

  const lookUp = (text: string, caret: number | null) => {
    window.clearTimeout(timer.current);
    request.current?.abort();
    // Suggestions are for the recipient being typed at the end of the field.
    const { token } = currentToken(text);
    if (!token || token.length > 100 || (caret !== null && caret < text.length)) {
      setOpen(false);
      return;
    }
    timer.current = window.setTimeout(() => {
      const controller = new AbortController();
      request.current = controller;
      fetchSuggestions(token, controller.signal, addressesIn(text.slice(0, currentToken(text).start))).then(
        (found) => {
          if (controller.signal.aborted) return;
          setItems(found);
          setActive(0);
          setNavigated(false);
          setOpen(found.length > 0);
        },
        () => {},
      );
    }, DEBOUNCE_MS);
  };

  const choose = (item: ContactSuggestion) => {
    onChange(applySuggestion(value, item));
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || items.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setNavigated(true);
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length));
    } else if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || (e.key === "Tab" && navigated && !e.shiftKey)) {
      const item = items[active];
      if (!item) return;
      e.preventDefault();
      choose(item);
    } else if (e.key === "Escape") {
      // Closes the list only; the compose window stays open.
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const optionId = (i: number) => `${listId}-option-${i}`;
  const expanded = open && items.length > 0;

  return (
    <div className="relative min-w-0 flex-1">
      <input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          lookUp(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={expanded ? optionId(active) : undefined}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        inputMode="email"
        placeholder={placeholder}
        className={cx("w-full", className)}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Suggested addresses"
        hidden={!expanded}
        className="rise pane-scroll absolute left-0 right-0 top-full z-40 max-h-72 rounded-2xl border border-line bg-surface p-1.5 shadow-lift"
      >
        {items.map((item, i) => (
          <li
            key={item.email.toLowerCase()}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            // Keeps focus in the field, so the click lands before the field's blur closes the list.
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setActive(i)}
            onClick={() => choose(item)}
            className={cx("flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-sm", i === active && "bg-blush")}
          >
            <Avatar name={item.name || item.email} seed={item.email.toLowerCase()} className="size-7 text-[0.6rem]" />
            <span className="min-w-0 flex-1">
              {item.name && <span className="block truncate font-medium">{item.name}</span>}
              <span className={cx("block truncate", item.name ? "text-xs text-muted" : "font-medium")}>{item.email}</span>
            </span>
          </li>
        ))}
      </ul>
      <span className="sr-only" aria-live="polite">
        {expanded ? `${items.length} ${items.length === 1 ? "suggestion" : "suggestions"}. Use the arrow keys to choose.` : ""}
      </span>
    </div>
  );
}

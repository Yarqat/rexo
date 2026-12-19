"use client";

import { splitMatches } from "@/lib/client/highlight";

/** Text with search matches drawn in the Rexo highlighter. */
export function Hl({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0 || !text) return <>{text}</>;
  return (
    <>
      {splitMatches(text, terms).map((seg, i) =>
        seg.match ? (
          <mark key={i} className="hl-match">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

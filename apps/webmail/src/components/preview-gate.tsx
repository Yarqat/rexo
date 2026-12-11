"use client";

import { useEffect, useState } from "react";

/**
 * True only in `next dev` with NEXT_PUBLIC_WEBMAIL_PREVIEW=1. Both values are
 * fixed when the code is built, so in a production build this is a constant
 * `false` and the preview module below is never bundled.
 */
export const PREVIEW = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_WEBMAIL_PREVIEW === "1";

/**
 * In the development preview, holds the app back until made-up mail answers
 * every `/mailapi/*` request. Otherwise renders its children straight away.
 */
export function PreviewGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(!PREVIEW);
  useEffect(() => {
    // The condition is written out in full so the bundler can see it is false in production and drop the import.
    if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_WEBMAIL_PREVIEW === "1") {
      void import("@/lib/client/preview/install").then(({ installPreview, runPreviewSteps }) => {
        installPreview();
        runPreviewSteps();
        setReady(true);
      });
    }
  }, []);
  return ready ? <>{children}</> : null;
}

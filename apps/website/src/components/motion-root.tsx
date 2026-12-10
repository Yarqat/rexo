"use client";

import { MotionConfig } from "motion/react";

/** Honours the visitor's reduced-motion setting for every animation on the site. */
export function MotionRoot({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

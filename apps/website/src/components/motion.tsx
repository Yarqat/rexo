"use client";

import { motion, useScroll, useSpring, useTransform, useVelocity, type Variants } from "motion/react";

const ease = [0.22, 1, 0.36, 1] as const;

/** Fades and lifts content into place the first time it scrolls into view. */
export function Reveal({
  children,
  delay = 0,
  y = 28,
  className,
  as = "div",
}: {
  children: React.ReactNode;
  delay?: number;
  y?: number;
  className?: string;
  as?: "div" | "li" | "section" | "article";
}) {
  const Tag = motion[as];
  return (
    <Tag
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-80px" }}
      transition={{ duration: 0.7, delay, ease }}
    >
      {children}
    </Tag>
  );
}

const groupVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.07, delayChildren: 0.05 } },
};
const itemVariants: Variants = {
  hidden: { opacity: 0, y: 24 },
  show: { opacity: 1, y: 0, transition: { duration: 0.6, ease } },
};

export function Stagger({
  children,
  className,
  as = "div",
}: {
  children: React.ReactNode;
  className?: string;
  as?: "div" | "ul" | "ol" | "dl";
}) {
  const Tag = motion[as];
  return (
    <Tag
      className={className}
      variants={groupVariants}
      initial="hidden"
      whileInView="show"
      viewport={{ once: true, margin: "-80px" }}
    >
      {children}
    </Tag>
  );
}

export function StaggerItem({
  children,
  className,
  as = "div",
}: {
  children: React.ReactNode;
  className?: string;
  as?: "div" | "li" | "article";
}) {
  const Tag = motion[as];
  return (
    <Tag className={className} variants={itemVariants}>
      {children}
    </Tag>
  );
}

/** Headline that rises word by word from behind a mask. */
export function RisingWords({
  text,
  className,
  delay = 0,
  as = "h1",
  accentLine,
}: {
  text: string;
  className?: string;
  delay?: number;
  as?: "h1" | "h2" | "p";
  /** Index of a line to mark with the highlighter. */
  accentLine?: number;
}) {
  const Tag = motion[as];
  const lines = text.split("\n");
  let i = 0;
  return (
    <Tag className={className} aria-label={text.replace(/\n/g, " ")}>
      {lines.map((line, li) => (
        <span key={li} className="block" aria-hidden>
          {line.split(" ").map((word, wi) => {
            const d = delay + i++ * 0.06;
            return (
              <span key={wi} className="-mb-[0.18em] inline-block overflow-hidden px-[0.04em] pb-[0.18em] align-bottom">
                <motion.span
                  className={`inline-block ${li === accentLine ? "hl" : ""}`}
                  initial={{ y: "110%", rotate: 4 }}
                  animate={{ y: 0, rotate: 0 }}
                  transition={{ duration: 0.85, delay: d, ease }}
                >
                  {word}
                  {" "}
                </motion.span>
              </span>
            );
          })}
        </span>
      ))}
    </Tag>
  );
}

/** Wraps a control so it leans toward the pointer. */
export function Magnetic({ children, className }: { children: React.ReactNode; className?: string }) {
  const x = useSpring(0, { stiffness: 220, damping: 16 });
  const y = useSpring(0, { stiffness: 220, damping: 16 });
  return (
    <motion.span
      className={`inline-block ${className ?? ""}`}
      style={{ x, y }}
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse") return;
        const r = e.currentTarget.getBoundingClientRect();
        x.set((e.clientX - (r.left + r.width / 2)) * 0.22);
        y.set((e.clientY - (r.top + r.height / 2)) * 0.3);
      }}
      onPointerLeave={() => {
        x.set(0);
        y.set(0);
      }}
    >
      {children}
    </motion.span>
  );
}

const dots = ["bg-brand", "bg-pink", "bg-orange", "bg-sun", "bg-mint", "bg-sky", "bg-violet"];

/** A band of text that drifts sideways and leans with scroll speed. */
export function Marquee({ items, className }: { items: string[]; className?: string }) {
  const { scrollY } = useScroll();
  const v = useVelocity(scrollY);
  const skew = useSpring(useTransform(v, [-2500, 0, 2500], [10, 0, -10], { clamp: true }), {
    stiffness: 180,
    damping: 30,
  });
  const row = [...items, ...items];
  return (
    <div className={`overflow-hidden ${className ?? ""}`} aria-hidden>
      <motion.div style={{ skewX: skew }}>
        <div className="marquee-track flex w-max animate-marquee">
          {[0, 1].map((k) => (
            <ul key={k} className="flex shrink-0 items-center">
              {row.map((t, i) => (
                <li key={i} className="flex items-center">
                  <span className="heading px-7 text-[clamp(1.2rem,2vw,1.6rem)] text-ink/80">{t}</span>
                  <span className={`size-2.5 rounded-full ${dots[i % dots.length]}`} />
                </li>
              ))}
            </ul>
          ))}
        </div>
      </motion.div>
    </div>
  );
}

/** Scroll progress drawn as a band of the site's colours along the top edge. */
export function ScrollProgress() {
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, { stiffness: 140, damping: 26 });
  return <motion.div aria-hidden className="spectrum fixed inset-x-0 top-0 z-[60] h-[4px] origin-left" style={{ scaleX }} />;
}

"use client";

import {
  motion,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import { BadgeCheck, CalendarDays, Check, CheckCheck, Sparkles } from "lucide-react";
import { useRef } from "react";
import { contact, site } from "@/lib/site";
import { Button, Container } from "./ui";
import { Magnetic, RisingWords } from "./motion";
import { ProductStage } from "./product-stage";

/*
  The hero is the product itself: the workspace window rises out of a pastel
  sky crossed by mail in flight, and four small cards sit around it, one for
  each thing people ask about first (calendar, delivery status, AI drafting,
  address checking).
*/

function Floating({
  children,
  className,
  px,
  py,
  depth,
  delay,
  rotate = 0,
}: {
  children: React.ReactNode;
  className: string;
  px: MotionValue<number>;
  py: MotionValue<number>;
  depth: number;
  delay: number;
  rotate?: number;
}) {
  const x = useSpring(useTransform(px, (v) => v * depth), { stiffness: 90, damping: 18 });
  const y = useSpring(useTransform(py, (v) => v * depth), { stiffness: 90, damping: 18 });
  return (
    <motion.div className={`absolute z-20 hidden 2xl:block ${className}`} style={{ x, y }}>
      <motion.div
        initial={{ opacity: 0, scale: 0.6, y: 40, rotate: rotate * 3 }}
        animate={{ opacity: 1, scale: 1, y: 0, rotate }}
        transition={{ type: "spring", stiffness: 170, damping: 16, delay }}
      >
        <motion.div
          animate={{ y: [0, -9, 0] }}
          transition={{ duration: 5 + depth / 20, repeat: Infinity, ease: "easeInOut", delay }}
          className="rounded-2xl border border-line bg-surface p-4 shadow-lift"
        >
          {children}
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

const routes = [
  { id: "route-a", d: "M -60 560 C 220 220, 480 90, 740 230 S 1230 430, 1500 110", color: "var(--brand)", dur: 22, begin: 0 },
  { id: "route-b", d: "M -60 170 C 280 40, 470 400, 820 310 S 1190 30, 1500 320", color: "var(--orange)", dur: 27, begin: -9 },
  { id: "route-c", d: "M 1500 600 C 1210 520, 1090 180, 760 130 S 250 330, -60 80", color: "var(--mint)", dur: 31, begin: -17 },
];

/** Dotted flight paths with a small envelope riding each one. */
function Routes() {
  const reduced = useReducedMotion();
  return (
    <svg viewBox="0 0 1440 700" preserveAspectRatio="xMidYMid slice" className="size-full" fill="none">
      {routes.map((r) => (
        <g key={r.id}>
          <path id={r.id} d={r.d} stroke={r.color} strokeOpacity="0.35" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="1 12" />
          {!reduced && (
            <g>
              <rect x="-17" y="-12" width="34" height="24" rx="5" fill={r.color} />
              <path d="m-14 -8 14 10 14 -10" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              <animateMotion dur={`${r.dur}s`} begin={`${r.begin}s`} repeatCount="indefinite" rotate="auto">
                <mpath href={`#${r.id}`} />
              </animateMotion>
            </g>
          )}
        </g>
      ))}
    </svg>
  );
}

export function Hero() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
  const drift = useTransform(scrollYProgress, [0, 1], [0, 140]);
  const px = useMotionValue(0);
  const py = useMotionValue(0);

  return (
    <section
      ref={ref}
      className="bg-bg p-2 sm:p-3"
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse") return;
        const r = e.currentTarget.getBoundingClientRect();
        px.set((e.clientX - r.left) / r.width - 0.5);
        py.set((e.clientY - r.top) / r.height - 0.5);
      }}
    >
      <div className="field relative overflow-hidden rounded-[1.75rem] sm:rounded-[2.5rem]">
        {/* Faint ruled grid, like squared paper, fading out toward the product */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(var(--line)_1px,transparent_1px),linear-gradient(90deg,var(--line)_1px,transparent_1px)] bg-[size:56px_56px] [mask-image:linear-gradient(#000,transparent_62%)]"
        />
        {/* Mail in flight: envelopes travel dotted routes across the sky */}
        <motion.div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-[760px] [mask-image:radial-gradient(ellipse_42%_46%_at_50%_44%,transparent_60%,#000_100%)]"
          style={{ y: drift }}
        >
          <Routes />
        </motion.div>

        <Container className="relative flex flex-col items-center pt-32 text-center sm:pt-40">
          <motion.p
            className="label inline-flex items-center gap-2.5 rounded-full border border-line bg-surface/80 px-3.5 py-1.5 text-xs backdrop-blur-sm"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
          >
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-70" />
              <span className="relative inline-flex size-2 rounded-full bg-brand" />
            </span>
            {site.stage} · free and open source
          </motion.p>

          <RisingWords
            text={"Your mail. Your server.\nYour control."}
            accentLine={1}
            className="display mt-7 text-[clamp(2.7rem,8.2vw,6.8rem)]"
            delay={0.1}
          />

          <motion.p
            className="prose-body mt-7 max-w-[54ch] text-lg text-muted sm:text-xl"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.7 }}
          >
            Rexo.email is an email and workspace server you host yourself. Mail, calendar, contacts and campaigns
            for every domain you own, on one Linux VPS, with no fee per user.
          </motion.p>

          <motion.div
            className="mt-9 flex flex-wrap items-center justify-center gap-3"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.85 }}
          >
            <Magnetic>
              <Button href={contact}>Contact us</Button>
            </Magnetic>
            <Button href="/features" variant="ghost">
              Every feature, A to Z
            </Button>
          </motion.div>

          <motion.ul
            className="mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm font-medium text-muted"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.8, delay: 1.05 }}
          >
            {["Free and open source", "No fee per user", "Unlimited domains", "Runs on your own server"].map((t) => (
              <li key={t} className="flex items-center gap-2">
                <span className="grid size-4 place-items-center rounded-full bg-mint text-white">
                  <Check className="size-2.5" strokeWidth={4} aria-hidden />
                </span>
                {t}
              </li>
            ))}
          </motion.ul>
        </Container>

        <div className="relative mx-auto mt-14 w-full max-w-[1080px] px-3 pb-10 sm:mt-16 sm:px-8 sm:pb-16">
          <motion.div
            initial={{ opacity: 0, y: 80 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 1, delay: 0.9, ease: [0.22, 1, 0.36, 1] }}
          >
            {/* Light pooling under the window so it reads as lifted off the page */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-[8%] bottom-0 top-[18%] rounded-[50%] bg-brand opacity-25 blur-[90px]"
            />
            <ProductStage autoplay />
          </motion.div>

          {/* The side cards live in the margins and never cover the window. */}
          <Floating px={px} py={py} depth={-24} delay={1.5} rotate={-4} className="-left-[228px] top-32 w-52">
            <p className="label flex items-center gap-1.5 text-[0.62rem] text-violet">
              <CalendarDays className="size-3.5" aria-hidden /> Next up
            </p>
            <p className="display mt-1 text-4xl">14:00</p>
            <p className="text-sm font-semibold">Design review</p>
            <p className="text-xs text-muted">Wed 9 Dec · 3 guests</p>
          </Floating>

          <Floating px={px} py={py} depth={22} delay={1.7} rotate={4} className="-right-[228px] top-40 w-52">
            <p className="label text-[0.62rem] text-muted">Invoice for November</p>
            <ul className="mt-2 grid gap-1.5 text-sm">
              <li className="flex items-center gap-2 text-muted">
                <CheckCheck className="size-4" aria-hidden /> Sent 09:41
              </li>
              <li className="flex items-center gap-2 text-mint">
                <CheckCheck className="size-4" aria-hidden /> Delivered 09:41
              </li>
              <li className="flex items-center gap-2 font-semibold text-sky">
                <CheckCheck className="size-4" aria-hidden /> Read 09:58
              </li>
            </ul>
          </Floating>

          <Floating px={px} py={py} depth={-18} delay={1.9} rotate={3} className="-left-[228px] bottom-32 w-52">
            <p className="label flex items-center gap-1.5 text-[0.62rem] text-pink">
              <Sparkles className="size-3.5" aria-hidden /> Draft reply
            </p>
            <p className="mt-2 text-sm leading-snug">
              &ldquo;Thanks Amara, the signed copy is received. See you on the 3rd for the keys.&rdquo;
            </p>
            <p className="mt-2 text-xs text-muted">In your company&apos;s tone · you send it</p>
          </Floating>

          <Floating px={px} py={py} depth={26} delay={2.1} rotate={-3} className="-right-[228px] bottom-44 w-52">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <BadgeCheck className="size-5 text-mint" aria-hidden /> Address checked
            </p>
            <p className="mt-1 truncate text-xs text-muted">lukas.brandt@example.com</p>
            <p className="mt-2 inline-block rounded-full bg-mint-tint px-2 py-0.5 text-xs font-semibold text-mint">
              Valid, safe to send
            </p>
          </Floating>
        </div>
      </div>
    </section>
  );
}

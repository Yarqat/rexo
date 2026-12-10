"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion, useMotionValueEvent, useScroll } from "motion/react";
import { Menu, Moon, Sun, X } from "lucide-react";
import { useEffect, useState } from "react";
import { contact, nav, site } from "@/lib/site";
import { Logo } from "./ui";
import { ScrollProgress } from "./motion";

function ThemeToggle() {
  const toggle = () => {
    const root = document.documentElement;
    const current =
      root.dataset.theme ?? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      localStorage.setItem("rexo-theme", next);
    } catch {}
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Switch between light and dark theme"
      className="grid size-10 place-items-center rounded-full text-ink transition-colors hover:bg-blush"
    >
      <Sun className="hidden size-[18px] [[data-theme=dark]_&]:block" aria-hidden />
      <Moon className="size-[18px] [[data-theme=dark]_&]:hidden" aria-hidden />
    </button>
  );
}

export function Nav() {
  const pathname = usePathname();
  const { scrollY } = useScroll();
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);

  useMotionValueEvent(scrollY, "change", (y) => {
    const prev = scrollY.getPrevious() ?? 0;
    setHidden(y > 240 && y > prev && !open);
  });

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <>
      <ScrollProgress />
      <motion.header
        className="fixed inset-x-0 top-0 z-50 px-3 pt-4 sm:px-6"
        animate={{ y: hidden ? "-130%" : 0 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="mx-auto flex h-14 max-w-[1240px] items-center justify-between rounded-full border border-line bg-surface/90 pl-4 pr-2 shadow-lift backdrop-blur-md">
          <Link href="/" aria-label="Rexo.email home" onClick={() => setOpen(false)}>
            <Logo />
          </Link>
          <nav aria-label="Main" className="hidden lg:block">
            <ul className="flex items-center">
              {nav.map((item) => {
                const active = pathname === item.href;
                return (
                  <li key={item.href} className="relative">
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className="relative block px-3.5 py-2 text-[0.95rem] font-medium text-ink/80 transition-colors hover:text-ink"
                    >
                      {active && (
                        <motion.span
                          layoutId="nav-pill"
                          className="absolute inset-0 rounded-full bg-blush"
                          transition={{ type: "spring", stiffness: 400, damping: 32 }}
                        />
                      )}
                      <span className="relative">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Link
              href={contact}
              className="hidden h-10 items-center rounded-full bg-ink px-5 text-[0.95rem] font-semibold text-bg transition-colors duration-300 hover:bg-brand hover:text-white sm:inline-flex"
            >
              Contact us
            </Link>
            <button
              type="button"
              className="grid size-10 place-items-center rounded-full text-ink hover:bg-blush lg:hidden"
              aria-expanded={open}
              aria-controls="mobile-menu"
              aria-label={open ? "Close menu" : "Open menu"}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
            </button>
          </div>
        </div>
      </motion.header>

      <AnimatePresence>
        {open && (
          <motion.div
            id="mobile-menu"
            className="field-deep fixed inset-0 z-40 flex flex-col px-6 pb-10 pt-28 text-white lg:hidden"
            initial={{ clipPath: "circle(0% at calc(100% - 3rem) 3rem)" }}
            animate={{ clipPath: "circle(150% at calc(100% - 3rem) 3rem)" }}
            exit={{ clipPath: "circle(0% at calc(100% - 3rem) 3rem)" }}
            transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          >
            <nav aria-label="Mobile">
              <ul className="flex flex-col gap-1">
                {nav.map((item, i) => (
                  <motion.li
                    key={item.href}
                    initial={{ opacity: 0, x: -24 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.15 + i * 0.05 }}
                  >
                    <Link
                      href={item.href}
                      onClick={() => setOpen(false)}
                      className="display block py-2 text-[clamp(2rem,9vw,3rem)]"
                    >
                      {item.label}
                    </Link>
                  </motion.li>
                ))}
              </ul>
            </nav>
            <p className="label mt-auto text-sm text-white/80">{site.stage} · free and open source</p>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

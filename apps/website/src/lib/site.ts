import { docPages } from "./docs";

/** Single source of truth for site-wide facts. Change a value here and every page follows. */
export const site = {
  name: "Rexo.email",
  short: "Rexo",
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://rexo.email",
  /** Host that serves the documentation on its own (see the rewrites in next.config.ts). */
  docsHost: "docs.rexo.email",
  github: process.env.NEXT_PUBLIC_GITHUB_URL ?? "https://github.com/Yarqat/rexo",
  license: "AGPL-3.0",
  maker: { name: "Yarqat", domain: "yarqat.com", href: "https://yarqat.com" },
  supportEmail: "fahad@yarqat.com",
  social: [
    { name: "LinkedIn", href: "https://www.linkedin.com/in/shahfahadai" },
    { name: "Facebook", href: "https://www.facebook.com/shahfahadai/" },
    { name: "Instagram", href: "https://www.instagram.com/shahfahadai/" },
  ],
  stage: "Early release",
  /** The one-line install, exactly as the installer's own help prints it. */
  installCommand: "curl -fsSL https://rexo.email/install.sh | sudo bash",
  installUrl: "https://rexo.email/install.sh",
  tagline: "Your mail. Your server. Your control.",
  description:
    "Rexo.email is a free, open-source email and workspace server you host yourself. One install on a Linux VPS gives you mail, webmail with calendar and contacts, and an admin panel for unlimited domains, with no per-user fees. Campaigns follow in a later release.",
  // Fixed so sitemap and structured data stay deterministic between builds.
  updated: "2026-12-11",
} as const;

export const nav = [
  { href: "/features", label: "Features" },
  { href: "/workspace", label: "Workspace" },
  { href: "/self-hosting", label: "Self-hosting" },
  { href: "/docs", label: "Docs" },
  { href: "/open-source", label: "Open source" },
] as const;

/** Every page that belongs in the sitemap. */
export const routes: string[] = [
  "/",
  ...nav.map((n) => n.href),
  ...docPages.map((p) => p.href).filter((h) => h !== "/docs"),
];

/**
 * The VPS provider the site points people to. This is a referral link: the
 * site owner may be rewarded when someone signs up through it, and every
 * place it appears says so.
 */
export const vps = {
  name: "Hostinger",
  href: "https://www.hostinger.com/pk?REFERRALCODE=2LZSIUKLIFYS",
} as const;

/** Where every "Contact us" button leads: the contact form on the home page. */
export const contact = "/#contact";

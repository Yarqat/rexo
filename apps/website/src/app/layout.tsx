import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { site } from "@/lib/site";
import { Nav } from "@/components/nav";
import { Footer } from "@/components/footer";
import { JsonLd } from "@/components/json-ld";
import { MotionRoot } from "@/components/motion-root";

const body = Geist({ variable: "--font-body", subsets: ["latin"], display: "swap" });
const code = Geist_Mono({ variable: "--font-code", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: {
    default: "Rexo.email: open-source, self-hosted email and workspace server",
    template: "%s | Rexo.email",
  },
  description: site.description,
  applicationName: site.name,
  creator: site.maker.name,
  publisher: site.maker.name,
  keywords: [
    "self-hosted email",
    "open source email server",
    "self-hosted mail server",
    "email hosting software",
    "webmail",
    "self-hosted calendar",
    "multi-domain email hosting",
    "Postfix Dovecot Rspamd",
  ],
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: site.name,
    url: site.url,
    title: "Rexo.email: your mail, your server, your control",
    description: site.description,
    locale: "en",
  },
  twitter: {
    card: "summary_large_image",
    title: "Rexo.email: your mail, your server, your control",
    description: site.description,
  },
  robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 } },
  category: "technology",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef5ff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0f1a" },
  ],
};

// Applies a saved theme before first paint so there is no flash.
const themeScript = `try{var t=localStorage.getItem("rexo-theme");if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${body.variable} ${code.variable} antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh overflow-x-clip">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg"
        >
          Skip to content
        </a>
        <MotionRoot>
          <Nav />
          <main id="main">{children}</main>
          <Footer />
        </MotionRoot>
        <JsonLd
          data={{
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "WebSite",
                "@id": `${site.url}/#website`,
                url: site.url,
                name: site.name,
                description: site.description,
                inLanguage: "en",
              },
              {
                "@type": "Organization",
                "@id": `${site.url}/#org`,
                name: site.name,
                url: site.url,
                logo: `${site.url}/icon.svg`,
                parentOrganization: { "@type": "Organization", name: site.maker.name, url: site.maker.href },
                contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: site.supportEmail },
                sameAs: [site.github, ...site.social.map((s) => s.href)],
              },
            ],
          }}
        />
      </body>
    </html>
  );
}

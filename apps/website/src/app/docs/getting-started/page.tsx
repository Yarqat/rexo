import { Callout, DocPage, H2, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";
import { vps } from "@/lib/site";

export const metadata = pageMeta({
  title: "Getting started",
  description:
    "What you need to host Rexo.email and how installation will work: server requirements, the checks the installer runs, the browser setup wizard and the ports to open.",
  path: "/docs/getting-started",
});

export default function GettingStarted() {
  return (
    <DocPage
      href="/docs/getting-started"
      title="Getting started"
      lede="What to have ready, and what happens between running the installer and sending your first message."
      planned
    >
      <H2 id="need">What you need</H2>
      <List
        items={[
          "A Linux server (VPS) running Ubuntu 24.04 or Debian 12 or 13, with nothing else installed on it",
          "A static public IP address and root access",
          "A domain name whose DNS records you can edit",
          <>A hostname for the server, such as <Mono>mail.yourdomain.com</Mono></>,
          "Outgoing mail (port 25) allowed by your provider. Many block it by default, so ask before you buy",
        ]}
      />
      <Table
        head={["Size", "Processor", "Memory", "Good for"]}
        rows={[
          ["Small", "2 vCPU", "2 GB", "A family or a few colleagues, virus scanning off"],
          ["Recommended", "2 to 4 vCPU", "4 to 8 GB", "A small business"],
          ["Hosting", "4 to 8+ vCPU", "8 to 16+ GB", "Several organisations on one server"],
        ]}
      />
      <P>These sizes are starting targets and will be replaced with measured figures before release.</P>
      <Callout title="Looking for a server?">
        We suggest a VPS from{" "}
        <a className="font-semibold text-brand-text underline underline-offset-4" href={vps.href} target="_blank" rel="sponsored noopener noreferrer">
          {vps.name}
        </a>
        . This is a referral link, so Rexo may be rewarded if you sign up through it. Whichever provider you choose,
        confirm that the plan allows outgoing mail on port 25.
      </Callout>

      <H2 id="install">How installation will work</H2>
      <List
        ordered
        items={[
          "You run one command on the server. It will be published with the first signed release.",
          "The installer checks the system: operating system, memory, disk, hostname, other mail software, and whether port 25 is open.",
          "It shows you its plan, including every port it will open and where data will be kept, and waits for a yes.",
          "It installs and starts the services, then sends a test message to itself to confirm mail flows.",
          "It prints a one-time link. You open it in a browser to create the owner account and add your first domain.",
          "The wizard gives you the DNS records to add, checks them, and creates your first mailbox.",
        ]}
      />
      <P>
        The installer is safe to run again. A second run resumes or repairs an installation instead of starting over,
        and uninstalling removes only what Rexo added while keeping your mail by default.
      </P>

      <H2 id="ports">Ports</H2>
      <Table
        head={["Port", "Used for", "Default"]}
        rows={[
          ["25", "Mail between servers", "Required"],
          ["465, 587", "Sending from mail apps, encrypted", "On"],
          ["993", "Reading mail from apps, encrypted", "On"],
          ["443", "Webmail, admin panel, API", "On"],
          ["80", "Certificate checks and redirect to the secure site", "As needed"],
        ]}
      />

      <H2 id="next">Next</H2>
      <P>
        Once the server is running, the work that decides whether your mail is trusted happens in DNS. Continue with
        the DNS records guide, then read about warming up a new domain before you send in volume.
      </P>
    </DocPage>
  );
}

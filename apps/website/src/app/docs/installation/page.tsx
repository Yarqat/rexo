import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";
import { site, vps } from "@/lib/site";

export const metadata = pageMeta({
  title: "Installation",
  description:
    "Install Rexo.email on a Linux server with one command: requirements, supported distributions, every installer option, unattended installs, what the installer changes and what it leaves alone.",
  path: "/docs/installation",
});

const unattended = `curl -fsSL https://rexo.email/install.sh | sudo bash -s -- \\
  --hostname mail.example.org \\
  --email admin@example.org \\
  --yes`;

const downloadFirst = `curl -fsSL https://rexo.email/install.sh -o install.sh
less install.sh
sudo bash install.sh`;

export default function Installation() {
  return (
    <DocPage
      href="/docs/installation"
      title="Installation"
      lede="One command installs Rexo.email on a fresh Linux server. It checks the server first, shows you its plan, and changes nothing until you say yes."
    >
      <Callout tone="warn" title="Rexo.email is new software">
        This is an early release. Try it on a fresh server first, and keep your current mail where it is until you are
        happy with how Rexo works for you.
      </Callout>

      <H2 id="need">What you need</H2>
      <List
        items={[
          "A Linux server (a VPS is fine) with nothing else installed on it: no other mail server and no hosting control panel",
          "Root access, through sudo or as root",
          "A static public IPv4 address",
          <>A hostname for the server, such as <Mono>mail.example.org</Mono>, and access to the DNS of that domain</>,
          "Outgoing connections on port 25 allowed by your provider. Many providers block it until you ask, so check before you buy",
          "A way to set reverse DNS (PTR) for the server's IP address, usually in your provider's control panel",
        ]}
      />
      <Callout title="Looking for a server?">
        We suggest a VPS from{" "}
        <a className="font-semibold text-brand-text underline underline-offset-4" href={vps.href} target="_blank" rel="sponsored noopener noreferrer">
          {vps.name}
        </a>
        . This is a referral link, so Rexo may be rewarded if you sign up through it. Whichever provider you choose,
        confirm that the plan allows outgoing mail on port 25 and lets you set reverse DNS.
      </Callout>

      <H3 id="size">Server size</H3>
      <P>
        These are the limits the installer itself checks. They are minimums, not measured capacity figures: how far a
        server goes depends on how many mailboxes you have and how much mail they keep.
      </P>
      <Table
        head={["", "Memory", "Disk", "Processor"]}
        rows={[
          ["Minimum", "2 GB", "8 GB free (the installer stops below this)", "1 core works, slowly"],
          ["Recommended", "2 GB or more", "20 GB free or more, plus room for mail", "2 cores or more"],
          ["With virus scanning", "4 GB or more (required)", "As above", "2 cores or more"],
        ]}
      />
      <P>
        Rexo&apos;s containers are built on the server during installation, which takes several minutes and needs
        memory. On a 2 GB server, adding swap space helps the first build. Disk space is mostly mail, so plan for the
        total size of every mailbox you intend to host, plus backups.
      </P>

      <H3 id="distributions">Supported Linux distributions</H3>
      <P>The installer works on 64-bit Intel or AMD (x86_64) and 64-bit ARM (arm64) servers running:</P>
      <Table
        head={["Family", "Distributions", "Oldest version"]}
        rows={[
          ["Debian and Ubuntu", "Debian, Ubuntu, and derivatives such as Linux Mint, Pop!_OS, Raspberry Pi OS, Devuan, Kali, Zorin, elementary OS and KDE neon", "Debian 11, Ubuntu 20.04"],
          ["Red Hat", "RHEL, Rocky Linux, AlmaLinux, CentOS Stream, Oracle Linux, CloudLinux, Fedora", "Version 8 (Fedora 39)"],
          ["Amazon", "Amazon Linux 2023", "2023 only"],
          ["SUSE", "openSUSE Leap, Tumbleweed and Slowroll, SLES", "Leap and SLES 15"],
          ["Arch", "Arch Linux, Manjaro, EndeavourOS, CachyOS, Garuda", "Rolling"],
          ["Alpine", "Alpine Linux", "3.18"],
        ]}
      />
      <P>The installer refuses to continue, and changes nothing, when:</P>
      <List
        items={[
          "the machine is not Linux, or the distribution is not one of the families above",
          "the release is older than the versions listed, or it is Amazon Linux 2",
          "it is an image-based system that cannot install packages the usual way, such as openSUSE MicroOS or SLE Micro",
          "the processor is not 64-bit (32-bit ARM and 32-bit Intel are not supported)",
          "another mail server is running, or a hosting control panel is installed, or another mail system runs in Docker",
          <>one of the ports Rexo needs (25, 80, 443, 465, 587, 993, 4190) is already in use</>,
          <>the <Mono>docker</Mono> command is Podman rather than Docker</>,
          <>less than 8 GB of disk is free, or <Mono>/opt/rexo</Mono> already exists with files the installer did not create</>,
          "the server cannot reach the internet over HTTPS, or cannot look up names in DNS",
          "virus scanning was asked for on a server with less than 4 GB of memory",
        ]}
      />

      <H2 id="install">Install</H2>
      <P>Sign in to the server over SSH and run:</P>
      <Code label="Install Rexo.email" copy>
        {site.installCommand}
      </Code>
      <P>
        The installer asks for the server&apos;s hostname, an optional email address for certificate notices, and
        confirmation before it changes anything. When it finishes it prints a one-time setup link.
      </P>

      <H3 id="download-first">Prefer to read it first?</H3>
      <P>
        Piping a script into a shell means trusting it unread. You can download the installer, read it, and then run
        the copy you read. The script is one file of plain Bash, and nothing in it runs until the last line.
      </P>
      <Code label="Download, read, then run" copy={downloadFirst}>
        {downloadFirst}
      </Code>
      <P>
        To see what it would do without changing anything, add <Mono>--dry-run</Mono>. It runs every check and prints
        the plan.
      </P>

      <H3 id="signed">Signed releases</H3>
      <P>
        The installer installs the latest published release of Rexo. Each release comes with a list of SHA-256
        checksums and an Ed25519 signature of that list. The installer checks the signature with the public key
        written inside the installer, then checks the downloaded source against the signed checksum, and only then
        unpacks it. If either check fails it stops and changes nothing. The check uses the <Mono>openssl</Mono>{" "}
        command, which the installer adds when it is missing.
      </P>
      <P>
        While no release has been published yet, the installer uses the development version (<Mono>main</Mono>) and
        says plainly that it is not signed. It never falls back to <Mono>main</Mono> when a release exists but cannot
        be checked.
      </P>

      <H2 id="options">Installer options</H2>
      <Table
        head={["Option", "What it does"]}
        rows={[
          [<Mono key="h">--hostname &lt;name&gt;</Mono>, <>The server&apos;s full name, such as <Mono>mail.example.org</Mono>. Required for unattended installs. It must be a public name, not an IP address.</>],
          [<Mono key="e">--email &lt;address&gt;</Mono>, "Contact address for certificate notices from Let's Encrypt. Optional."],
          [<Mono key="r">--ref &lt;ref&gt;</Mono>, <>For advanced use: install this tag, branch or commit instead of the latest signed release. Only release tags such as <Mono>v1.2.0</Mono> are checked against a signature; anything else is installed unverified, with a warning.</>],
          [<Mono key="a">--antivirus</Mono>, "Turn on virus scanning with ClamAV. Needs 4 GB of memory."],
          [<Mono key="n">--no-antivirus</Mono>, "Turn virus scanning off. Off is the default for a new install."],
          [<Mono key="c">--config &lt;file&gt;</Mono>, "Read settings from a file, for unattended installs (see below)."],
          [<Mono key="y">--yes</Mono>, <>Answer yes to the questions, including &quot;continue despite warnings&quot;. Also <Mono>-y</Mono>.</>],
          [<Mono key="d">--dry-run</Mono>, "Check the server and show what would be done. Changes nothing."],
          [<Mono key="v">--version</Mono>, "Print the installer version."],
          [<Mono key="p">--help</Mono>, <>Show the options. Also <Mono>-h</Mono>.</>],
        ]}
      />
      <P>
        Options that take a value also accept the <Mono>--option=value</Mono> form. When you pipe the installer into
        Bash, put the options after <Mono>bash -s --</Mono>.
      </P>

      <H3 id="unattended">Unattended installs</H3>
      <P>
        With <Mono>--yes</Mono> and <Mono>--hostname</Mono> the installer asks nothing and runs from start to finish,
        which suits provisioning scripts and cloud-init:
      </P>
      <Code label="Install without questions" copy={unattended}>
        {unattended}
      </Code>
      <P>
        The same settings can come from a file. One setting per line; <Mono>#</Mono> starts a comment. Options given
        on the command line win over the file.
      </P>
      <Code label="/root/rexo.conf">{`hostname = mail.example.org
email = admin@example.org
antivirus = no
yes = true`}</Code>
      <Code label="Use the file" copy="sudo bash install.sh --config /root/rexo.conf">
        {"sudo bash install.sh --config /root/rexo.conf"}
      </Code>
      <P>
        Without <Mono>--yes</Mono> and without a terminal, the installer stops at the first question rather than guess.
      </P>

      <H2 id="checks">What the installer checks</H2>
      <P>Before it changes anything, the installer looks at the server and sorts what it finds into three kinds:</P>
      <List
        items={[
          <><strong>Problems</strong> stop the install, with the fix for each. Nothing is changed. The list of refusals above covers them.</>,
          <><strong>Warnings</strong> let you continue after a confirmation, because Rexo can be installed but mail will not work properly until each one is dealt with.</>,
          <><strong>OK</strong> lines confirm what was checked.</>,
        ]}
      />
      <P>The warnings are:</P>
      <List
        items={[
          "less than 2 GB of memory, less than 20 GB of free disk, or only one processor core",
          "the clock is not kept in sync, which breaks certificates and sign-in codes",
          "the hostname does not point to this server yet, or points somewhere else",
          "the server's IP address has no reverse DNS (PTR), or it does not match the hostname",
          "outgoing port 25 looks blocked: the installer tries to reach three large mail providers",
        ]}
      />

      <H2 id="changes">What it changes, and what it leaves alone</H2>
      <P>After you confirm the plan, the installer:</P>
      <List
        ordered
        items={[
          <>installs <Mono>curl</Mono>, <Mono>tar</Mono>, <Mono>gzip</Mono> and CA certificates if any are missing;</>,
          "installs Docker Engine and the Compose plugin, from Docker's own repository where Docker publishes one for your distribution and from the distribution's packages otherwise. A Docker that is already installed is left as it is;",
          <>downloads the Rexo source into <Mono>/opt/rexo/src</Mono>;</>,
          <>writes its settings to <Mono>/opt/rexo/.env</Mono>, readable by root only, with newly generated passwords and keys;</>,
          <>installs the <A href="/docs/rexo-command">rexo command</A> at <Mono>/usr/local/bin/rexo</Mono>;</>,
          "builds Rexo's containers on the server and starts them, then waits until every service reports healthy.",
        ]}
      />
      <Table
        head={["Where", "What"]}
        rows={[
          [<Mono key="1">/opt/rexo</Mono>, "Install folder: source, settings, the rexo tools"],
          [<Mono key="2">/opt/rexo/.env</Mono>, "Passwords and keys. Back this file up; it is never regenerated"],
          [<Mono key="3">/opt/rexo/backups</Mono>, <>Backups made with <Mono>rexo backup</Mono></>],
          ["Docker volumes", <>Mail, the database, DKIM keys and certificates. Their names start with <Mono>rexo_</Mono></>],
          [<Mono key="5">/var/log/rexo-install.log</Mono>, "Install log, with passwords and keys removed"],
        ]}
      />
      <P>The installer never touches:</P>
      <List
        items={[
          <>
            <strong>Firewall rules.</strong> If it finds an active firewall (ufw, firewalld, nftables or iptables), it
            prints the exact commands to open Rexo&apos;s ports for you to run yourself.
          </>,
          "Other packages, other containers, or an existing mail server. It refuses to install next to another mail system rather than remove it.",
          "Your provider's firewall or security group. Open TCP 25, 80, 443, 465, 587, 993 and 4190 there too.",
          "A port 25 block. If your provider blocks outgoing mail, Rexo tells you and does not try to work around it.",
        ]}
      />
      <P>
        Running the installer again is safe. On a server where Rexo is installed it repairs or updates the
        installation and keeps every password, key, setting and message. If a step fails, nothing is rolled back: fix
        the cause it reports and run the same command again, and it continues from where it stopped.
      </P>

      <H3 id="ports">Ports</H3>
      <Table
        head={["Port", "Used for"]}
        rows={[
          ["25", "Mail between servers"],
          ["465", "Sending from mail apps, encrypted from the start (SSL/TLS)"],
          ["587", "Sending from mail apps, encryption required (STARTTLS)"],
          ["993", "Reading mail from apps (IMAP), encrypted"],
          ["4190", "Mail filter rules from apps that support ManageSieve"],
          ["80", "Certificate checks and the redirect to HTTPS"],
          ["443", "Webmail, admin panel and API"],
        ]}
      />
      <P>
        The mail ports accept IPv4 connections only in this release. The database and every internal service stay
        private inside the server.
      </P>

      <H2 id="end">When it finishes</H2>
      <P>The installer prints a summary. The important parts are:</P>
      <List
        ordered
        items={[
          <>
            <strong>The one-time setup link</strong>, of the form <Mono>https://mail.example.org/admin/setup?token=…</Mono>.
            Keep it private: whoever opens it first creates the owner account. It works once. Show it again at any time
            with <Mono>sudo rexo setup-link</Mono>. It opens only once the hostname points to the server and the
            certificate has been issued, usually a few minutes after the DNS record is in place.
          </>,
          <>
            <strong>The addresses</strong>: webmail at <Mono>https://mail.example.org/</Mono> and the admin panel at{" "}
            <Mono>https://mail.example.org/admin</Mono>.
          </>,
          <>
            <strong>The DNS records to add next</strong>: an A record for the hostname, reverse DNS (PTR) for the IP
            address, and an MX record for each mail domain. An AAAA record is listed too when the server has IPv6; it
            is optional. The admin panel shows the full set for every domain you add (see{" "}
            <A href="/docs/setup">First-time setup</A>).
          </>,
          <>
            <strong>A checklist</strong> of what is done and what is still to do, and the firewall commands if a
            firewall is active.
          </>,
        ]}
      />

      <H2 id="ready">Installed is not the same as ready to send mail</H2>
      <P>
        When the installer finishes, the software is running. Mail flows properly only once these are also true. The
        installer&apos;s checklist marks each one as done or to do, and <Mono>sudo rexo doctor</Mono> checks them again
        at any time.
      </P>
      <List
        items={[
          "The hostname points to the server (A record), so the certificate can be issued",
          "Reverse DNS (PTR) of the server's IP address is the hostname",
          "Outgoing port 25 is open at your provider",
          "Setup is finished in the browser, a domain is added and verified, and its DNS records are in place",
          "A mailbox exists, and a test message to and from another provider arrives in both directions",
        ]}
      />
      <P>
        Continue with <A href="/docs/setup">First-time setup</A>.
      </P>
    </DocPage>
  );
}

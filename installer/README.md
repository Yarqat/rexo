# Rexo.email installer

Two bash scripts:

| File         | What it is                                                              |
| ------------ | ----------------------------------------------------------------------- |
| `install.sh` | The one-command installer. Also loaded as a library by `rexo`.          |
| `rexo`       | The host command for day-to-day work, installed at `/usr/local/bin/rexo`. |

> **Not yet verified on a real server.** Everything here is covered by the
> tests in `tests/`, which run the scripts against stand-ins for Docker and the
> package managers. No part has been run on real Linux yet. Expect to fix
> things on the first real install of each distribution.

## Installing

```bash
curl -fsSL https://rexo.email/install.sh | sudo bash
```

Or from a copy of the repository:

```bash
sudo bash installer/install.sh --hostname mail.example.org
```

The installer asks for the server's full name if you do not pass one. Questions
are read from the terminal, so they work under `curl | bash`.

To look before you leap:

```bash
curl -fsSL https://rexo.email/install.sh | sudo bash -s -- --dry-run --hostname mail.example.org
```

A dry run checks the server and prints every command a real run would use. It
changes nothing: no packages, no files, no log, no lock.

### Options

| Option              | Meaning                                                              |
| ------------------- | -------------------------------------------------------------------- |
| `--hostname <name>` | Full name of the server, for example `mail.example.org`              |
| `--email <address>` | Contact address for Let's Encrypt notices (optional)                 |
| `--ref <ref>`       | Version to install: a tag, branch or commit. Default `main`          |
| `--antivirus`       | Turn on ClamAV virus scanning. Needs 4 GB of memory                  |
| `--no-antivirus`    | Turn it off again                                                    |
| `--config <file>`   | Read settings from a file, for unattended installs                   |
| `--yes`             | Do not ask for confirmation                                          |
| `--dry-run`         | Check and show the plan; change nothing                              |
| `--version`, `--help` |                                                                    |

Run from a checkout without `--ref`, the installer copies that checkout instead
of downloading. With `--ref` it always downloads from GitHub.

### Unattended installs

```ini
# rexo.conf
hostname = mail.example.org
email = admin@example.org
ref = main
antivirus = no
yes = true
```

```bash
sudo bash install.sh --config rexo.conf
```

The file is read as plain settings, never executed. Options on the command line
win over the file. Without `yes = true` (or `--yes`) the installer still stops
to ask, and fails if there is no terminal to ask on.

## What it does, in order

1. Works out the distribution and processor from `/etc/os-release` and `uname`.
2. Checks the server and reports every problem at once, before changing
   anything. Problems stop the install. Warnings ask whether to continue.
3. Shows the plan and waits for a yes.
4. Installs what is missing: download tools, Docker, the Compose plugin.
5. Fetches the source into `/opt/rexo/src`.
6. Writes `/opt/rexo/.env` (mode 600, owner root) with freshly generated secrets.
7. Installs the `rexo` command.
8. Builds and starts the containers, then waits for them to be healthy. If one
   is not, it names the service and prints its last log lines.
9. Prints the one-time setup link, the DNS records to add and what is still
   needed before mail can flow.

### Checks

| Check | Result when it fails |
| ----- | -------------------- |
| Memory under 2 GB | Warning |
| `--antivirus` with under 4 GB | Stops |
| Under 8 GB of free disk (new install) | Stops; under 20 GB warns |
| One processor core | Warning |
| Clock not synchronised | Warning |
| DNS lookups or outbound HTTPS not working | Stops |
| Hostname is not a full public name | Stops |
| Hostname does not point to this server | Warning (the certificate cannot be issued until it does) |
| Reverse DNS missing or different | Warning |
| Outbound port 25 blocked | Warning, with what to ask the provider |
| Port 25, 80, 443, 465, 587, 993 or 4190 in use by something else | Stops |
| Another mail server running, or a hosting control panel installed | Stops |
| `docker` is really Podman | Stops |
| `/opt/rexo` exists and is not a Rexo install | Stops |

The outbound port 25 test opens and closes one connection to each of three
large mail providers with a short timeout. It sends nothing.

### Supported distributions

x86_64 and arm64 only. Anything not listed is refused with an explanation.

| Family | Tested for by ID | Docker comes from | Services |
| ------ | ---------------- | ----------------- | -------- |
| Debian, Ubuntu (20.04+, Debian 11+) and derivatives | apt | Docker's own apt repository. Falls back to `docker.io` if that repository has no packages for the release | systemd |
| RHEL, Rocky, AlmaLinux, CentOS Stream (8+), Fedora (39+) | dnf, or yum | Docker's own rpm repository (`rhel`, `centos` or `fedora`) | systemd |
| Amazon Linux 2023 | dnf | Amazon's `docker` package; Docker publishes no repository for it | systemd |
| openSUSE Leap, Tumbleweed, SLES (15+) | zypper | Distribution packages `docker`, `docker-compose`, `docker-buildx` | systemd |
| Arch and derivatives | pacman | Distribution packages `docker`, `docker-compose`, `docker-buildx` | systemd |
| Alpine (3.18+) | apk | Distribution packages `docker`, `docker-cli-compose`, `docker-cli-buildx` | OpenRC |

Where a distribution has Docker but no Compose v2 package, the installer
downloads the Compose release binary from Docker's GitHub releases, checks it
against the published SHA-256, and places it in
`/usr/local/lib/docker/cli-plugins`.

If Docker is already installed it is used as it is and never reinstalled.

Notes for specific systems:

- **Alpine** has no bash or curl by default: `apk add bash curl` first. Docker
  needs the `community` repository.
- **openSUSE and SLES** start Postfix by default. The installer will stop and
  tell you; turn it off yourself with `systemctl disable --now postfix`. On
  SLES, Docker needs the Containers Module.
- **Arch**: the installer does not run a full system upgrade. If the package
  database is stale, run `pacman -Syu` and start again.
- **RHEL family**: `podman-docker`, `buildah` or `runc` can conflict with
  Docker's packages. The installer reports it; it will not remove them.
- Amazon Linux 2, image-based systems (MicroOS, SLE Micro) and anything else
  are refused.

### What it will not do

- Change firewall rules. It detects ufw, firewalld, nftables and iptables and
  prints the exact commands for you to run.
- Remove or reconfigure software it did not install, including other mail
  servers, Docker, or packages that are in the way.
- Regenerate secrets. An existing `/opt/rexo/.env` keeps every password and key.

### Running it again

Safe at any time. A second run repairs or updates the install: it keeps the
hostname, the secrets and all data, fetches the source again, rebuilds and
restarts. If a run stops half way, run the same command again.

Two runs cannot overlap: the installer and the `rexo` commands that change
something share one lock.

### Outside services contacted

`github.com` (source, and the Compose binary if needed), `download.docker.com`
and the distribution's package mirrors, `icanhazip.com` (falls back to
`api.ipify.org`, `ifconfig.me`) to learn the public IP, public DNS for the
hostname and reverse DNS checks (`dig` or `host` if present, otherwise
`cloudflare-dns.com` over HTTPS), and port 25 on three large mail providers.

### Files

| Path | What |
| ---- | ---- |
| `/opt/rexo/src` | Source the containers are built from |
| `/opt/rexo/src.previous` | The source before the last update |
| `/opt/rexo/.env` | Settings and secrets, root only |
| `/opt/rexo/.install-state` | Which version was installed and when |
| `/opt/rexo/installer/` | Copies of `install.sh` and `rexo` used by the command |
| `/opt/rexo/backups/` | Archives made by `rexo backup` |
| `/usr/local/bin/rexo` | The command |
| `/var/log/rexo-install.log` | Log of the installer and of `rexo` commands that change something. Secrets are removed before anything is written |

## The `rexo` command

All commands need root. On RHEL-family systems `sudo` leaves `/usr/local/bin`
out of its search path, so use `sudo /usr/local/bin/rexo` there, or a root shell.

| Command | What it does |
| ------- | ------------ |
| `rexo status` | Containers, health, which certificate is in use, disk space |
| `rexo logs [service] [-f] [--tail N]` | Recent log lines |
| `rexo start`, `rexo stop`, `rexo restart [service]` | |
| `rexo update [--ref <ref>] [--yes]` | Backs up the database, fetches the version, rebuilds, checks health, and prints how to go back |
| `rexo backup [--db-only] [--offline]` | Writes one archive and a `.sha256` file to `/opt/rexo/backups` |
| `rexo restore <file> [--skip-checksum]` | Verifies the checksum, asks you to type `restore`, offers a safety backup, then replaces the data |
| `rexo doctor` | Runs the installer's checks again plus checks of the running install, with a fix for each finding |
| `rexo setup-link` | Shows the one-time setup link, or says setup is already done |
| `rexo uninstall [--purge-data]` | Removes Rexo. See below |

### Backups

`rexo backup` writes `rexo-backup-<UTC time>.tar` containing:

| Member | Content |
| ------ | ------- |
| `manifest.txt` | When, which server, which version, what is inside |
| `db.dump` | `pg_dump` of the `rexo` database, custom format |
| `maildata.tar.gz` | The whole mail volume |
| `dkim.tar.gz` | The DKIM keys |
| `env` | A copy of `/opt/rexo/.env` |

The archive contains the server's secrets and every message. It is written
with mode 600; keep it that way wherever you copy it.

Mail keeps flowing during a backup, so a message that arrives while the copy
is running may be missing from it. `--offline` pauses Postfix and Dovecot for
the duration of the mail copy for a consistent result.

A backup needs free space for roughly twice its final size while it is being
assembled. A backup kept on the same server does not protect against losing
the server: copy both files elsewhere.

`rexo update` makes a database-only archive (`rexo-db-<time>.tar`) first.

### Restoring

`rexo restore <file>` stops the web and mail services, recreates the database
from the dump, replaces the contents of the mail and DKIM volumes, and starts
everything again. If the backup's secret key differs from this server's, the
key from the backup is put into `.env`, because settings stored in the database
are encrypted with it. Other passwords in `.env` are left as they are.

To move to a new server: install Rexo there, copy the archive and its
`.sha256` file over, and run `rexo restore`.

### Uninstalling

`rexo uninstall` offers a backup, then asks you to type `uninstall`. It removes
Rexo's containers, network, locally built images, the source and the command.

It keeps the Docker volumes (mail, database, keys, certificates),
`/opt/rexo/.env` (the volumes are useless without its passwords) and
`/opt/rexo/backups`. Installing again picks them up.

`rexo uninstall --purge-data` also deletes the volumes and `.env`, after a
second typed confirmation. Backups are never deleted. Docker is never removed.

## Tests

```bash
bash installer/tests/run.sh              # everything
bash installer/tests/run.sh test_lock    # named tests only
```

Plain bash, no framework, no root, no Docker, runs on macOS and Linux. Each
external command is replaced by a stub on `PATH` and every path points into a
temporary folder. Covered: distribution detection against sample `os-release`
files for each family, argument and config parsing, hostname validation, `.env`
generation and idempotence, redaction, locking, source fetching, the dry-run
path for every family, a full install and re-run against a fake Docker, health
failure reporting, and the backup, restore and uninstall safeguards.

Set `REXO_TEST_TRANSCRIPT=/some/file` to keep everything the scripts printed.

The scripts are written for bash 3.2 and later and pass ShellCheck 0.12.

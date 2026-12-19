/**
 * Configuration is read from the environment once, at start. Anything wrong
 * stops the process with a message that names the variable, because a
 * half-configured mail control plane is worse than one that will not start.
 */

export const CONFIG = Symbol('REXO_CONFIG');

export interface AppConfig {
  nodeEnv: string;
  port: number;
  hostname: string;
  /**
   * REXO_VERSION: the product version (1.0.0). On servers installed before
   * the VERSION file it is the commit id or the release tag instead
   * (src/system/versions.ts, normalizeInstalled, reads both).
   */
  version: string;
  /** REXO_COMMIT: the full commit id of the installed source, or empty when not known. */
  commit: string;
  databaseUrl: string;
  redisUrl: string;
  /** 32 bytes decoded from REXO_SECRET_KEY. */
  secretKey: Buffer;
  /** Empty when the installer has not set one; first-run setup is then refused. */
  bootstrapToken: string;
  queueAgentUrl: string;
  queueAgentToken: string;
  /**
   * Shared secret webmail sends to /api/v1/internal/*. Empty when it is not
   * set; every internal route is then refused.
   */
  internalToken: string;
  rspamdUrl: string;
  rspamdPassword: string;
  antivirus: boolean;
  /**
   * REXO_CAMPAIGNS: the installer's answer to "Will you send newsletters or
   * marketing email from this server?". Only seeds the campaigns switch the
   * first time it is read (src/campaigns-switch); null when not set, which
   * keeps campaigns on (servers installed before the question existed).
   */
  campaignsAtInstall: boolean | null;
  dkimDir: string;
  /** Directory written into paths.map; differs from dkimDir only in tests. */
  dkimMapDir: string;
  /** Dovecot's quota figures, written by the Dovecot container (see UsageService). */
  usageFile: string;
  usageRecheckSeconds: number;
  postfixAddr: string;
  dovecotAddr: string;
  clamavAddr: string;
  /** Public sending IP for the PTR check; looked up from the hostname when empty. */
  publicIp: string;
  dnsServers: string[];
  dnsTimeoutMs: number;
  cookieSecure: boolean;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  rateLimitIpPerMinute: number;
  rateLimitTokenPerMinute: number;
  rateLimitAuthPerMinute: number;
  loginMaxFailures: number;
  loginWindowSeconds: number;
  loginLockoutSeconds: number;
  // --- mail-ops ---
  /** The mail-ops agent in the Postfix container (reports, held mail, relay maps). */
  mailOpsAgentUrl: string;
  /** Where the API writes maps for Rspamd (shared read-only with the rspamd container). */
  mailOpsDir: string;
  /** host:port of the local recursive resolver for GET /services; empty leaves the check out. */
  resolverAddr: string;
  // --- campaigns ---
  campaigns: CampaignsConfig;
  // --- migration-backup-release ---
  /** The migration agent in the Dovecot container. An empty token turns moving mail in off. */
  migrationAgentUrl: string;
  migrationAgentToken: string;
  /** The backup agent in the backup container. An empty token turns remote backups off. */
  backupAgentUrl: string;
  backupAgentToken: string;
  // --- updates ---
  updates: UpdatesConfig;
  // --- setup checklist ---
  setupChecklist: SetupChecklistConfig;
}

/** The "Finish setting up" checklist's live checks (apps/api/src/system/setup-*.ts). */
export interface SetupChecklistConfig {
  /**
   * A well-known mail server to test outbound port 25 against: connect,
   * read its greeting, say QUIT. REXO_SETUP_SMTP_PROBE; changed only for tests.
   */
  smtpProbeAddr: string;
  /**
   * Where to ask for this server's certificate, with the host name as SNI.
   * Caddy on the private network by default, so a host without hairpin NAT
   * still gets an answer. REXO_SETUP_TLS_ADDR.
   */
  tlsAddr: string;
  /** Each network probe gives up after this long. */
  probeTimeoutMs: number;
}

/** Update checks and updates from the admin panel (apps/api/src/system/). */
export interface UpdatesConfig {
  /** False when REXO_UPDATE_CHECK=off: GitHub is never asked, whatever the admin panel setting says. */
  check: boolean;
  /** GitHub's REST API. Changed only to point tests at a stand-in. */
  checkUrl: string;
  /** Where a branch's VERSION file is read ({base}/{repository}/{branch}/VERSION). Changed only for tests. */
  rawUrl: string;
  /** The installer's run folder, mounted read-only: version.json, update-status.json, update.log. */
  hostDir: string;
  /** The one host folder the API may write to: a file there asks the host to run `rexo update`. */
  requestDir: string;
  /**
   * Where a release news sign-up goes ({base}/signup), only when the owner
   * asks for it. REXO_NEWS_URL; the same setting the installer uses.
   */
  newsUrl: string;
}

/** Settings for campaigns (apps/api/src/campaigns/). */
export interface CampaignsConfig {
  /** Postfix's private campaign listener (host:port), on the rexo_campaigns network. */
  smtpAddr: string;
  /** Start of the public links in campaign messages (unsubscribe, confirm, clicks). */
  publicUrl: string;
  /** Address-verification services; changed only to point tests at a stand-in. */
  zeroBounceUrl: string;
  neverBounceUrl: string;
  /** Background sending; tests turn the timer off and drive the engine themselves. */
  engineTimer: boolean;
  /**
   * Rspamd's controller, for the content spam score in the pre-send check
   * (POST /checkv2 over the internal network, with the controller password).
   * Defaults to REXO_RSPAMD_URL.
   */
  spamCheckUrl: string;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `Rexo API cannot start because its configuration is not valid:\n` +
        problems.map((p) => `  - ${p}`).join('\n') +
        `\nCheck /opt/rexo/.env (or your shell environment) and try again.`,
    );
    this.name = 'ConfigError';
  }
}

type Env = Record<string, string | undefined>;

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function loadConfig(env: Env = process.env): AppConfig {
  const problems: string[] = [];

  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) {
      problems.push(`${name} is missing.`);
      return '';
    }
    return value;
  };

  const optional = (name: string, fallback: string): string => {
    const value = env[name]?.trim();
    return value ? value : fallback;
  };

  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${name} must be a whole number between ${min} and ${max}.`);
      return fallback;
    }
    return n;
  };

  const flag = (name: string, fallback: boolean): boolean => {
    const raw = env[name]?.trim().toLowerCase();
    if (!raw) return fallback;
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    problems.push(`${name} must be 0 or 1.`);
    return fallback;
  };

  // on/off as well as 1/0 and true/false, for settings people type into .env by hand.
  const onOff = (name: string, fallback: boolean): boolean => {
    const raw = env[name]?.trim().toLowerCase();
    if (!raw) return fallback;
    if (['1', 'true', 'on', 'yes'].includes(raw)) return true;
    if (['0', 'false', 'off', 'no'].includes(raw)) return false;
    problems.push(`${name} must be on or off.`);
    return fallback;
  };

  const url = (name: string, value: string, protocols: string[]): string => {
    if (!value) return value;
    try {
      const parsed = new URL(value);
      if (!protocols.includes(parsed.protocol)) {
        problems.push(`${name} must start with ${protocols.map((p) => `${p}//`).join(' or ')}.`);
      }
    } catch {
      problems.push(`${name} is not a valid URL.`);
    }
    return value;
  };

  const hostPort = (name: string, fallback: string): string => {
    const value = optional(name, fallback);
    if (!/^[a-zA-Z0-9.\-[\]:]+:\d{1,5}$/.test(value)) {
      problems.push(`${name} must look like host:port.`);
    }
    return value;
  };

  const hostname = required('REXO_HOSTNAME').toLowerCase();
  if (hostname && !HOSTNAME_RE.test(hostname)) {
    problems.push('REXO_HOSTNAME must be a fully qualified hostname such as mail.example.org.');
  }

  // CONTRACTS.md section 4: the two URLs are derived inside the container
  // from the passwords in /opt/rexo/.env when they are not given directly.
  const derived: Env = { ...env };
  if (!env.DATABASE_URL?.trim() && env.REXO_DB_APP_PASSWORD?.trim()) {
    derived.DATABASE_URL = `postgresql://rexo_app:${encodeURIComponent(env.REXO_DB_APP_PASSWORD.trim())}@postgres:5432/rexo`;
  }
  if (!env.REDIS_URL?.trim() && env.REDIS_PASSWORD?.trim()) {
    derived.REDIS_URL = `redis://:${encodeURIComponent(env.REDIS_PASSWORD.trim())}@redis:6379`;
  }
  const requiredUrl = (name: string): string => {
    const value = derived[name]?.trim();
    if (!value) problems.push(`${name} is missing.`);
    return value ?? '';
  };

  const databaseUrl = url('DATABASE_URL', requiredUrl('DATABASE_URL'), ['postgresql:', 'postgres:']);
  const redisUrl = url('REDIS_URL', requiredUrl('REDIS_URL'), ['redis:', 'rediss:']);

  const secretHex = required('REXO_SECRET_KEY');
  if (secretHex && !/^[0-9a-fA-F]{64}$/.test(secretHex)) {
    problems.push('REXO_SECRET_KEY must be exactly 64 hexadecimal characters.');
  }

  // Optional: the compose file passes an empty value when it is not set, and
  // a server that is already set up has no further use for it.
  const bootstrapToken = optional('REXO_BOOTSTRAP_TOKEN', '');
  if (bootstrapToken && bootstrapToken.length < 16) {
    problems.push('REXO_BOOTSTRAP_TOKEN must be at least 16 characters.');
  }

  const queueAgentToken = required('REXO_QUEUE_AGENT_TOKEN');
  // Optional so an older .env still starts the API; webmail's extra features
  // then answer that they are unavailable until `rexo update` adds it.
  const internalToken = optional('REXO_INTERNAL_TOKEN', '');
  if (internalToken && internalToken.length < 32) {
    problems.push('REXO_INTERNAL_TOKEN must be at least 32 characters.');
  }
  const queueAgentUrl = url(
    'REXO_QUEUE_AGENT_URL',
    optional('REXO_QUEUE_AGENT_URL', 'http://postfix:8025'),
    ['http:', 'https:'],
  ).replace(/\/+$/, '');
  const rspamdUrl = url('REXO_RSPAMD_URL', optional('REXO_RSPAMD_URL', 'http://rspamd:11334'), [
    'http:',
    'https:',
  ]).replace(/\/+$/, '');

  const dkimDir = optional('REXO_DKIM_DIR', '/var/lib/rexo/dkim');
  if (!dkimDir.startsWith('/')) problems.push('REXO_DKIM_DIR must be an absolute path.');
  const dkimMapDir = optional('REXO_DKIM_MAP_DIR', dkimDir);

  const usageFile = optional('REXO_USAGE_FILE', '/var/lib/rexo/usage/usage.json');
  if (!usageFile.startsWith('/')) problems.push('REXO_USAGE_FILE must be an absolute path.');

  const publicIp = optional('REXO_PUBLIC_IP', '');
  const dnsServers = optional('REXO_DNS_SERVERS', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const config: AppConfig = {
    nodeEnv: optional('NODE_ENV', 'production'),
    port: integer('PORT', 4000, 1, 65535),
    hostname,
    version: optional('REXO_VERSION', 'dev'),
    commit: optional('REXO_COMMIT', ''),
    databaseUrl,
    redisUrl,
    secretKey: Buffer.from(/^[0-9a-fA-F]{64}$/.test(secretHex) ? secretHex : '', 'hex'),
    bootstrapToken,
    queueAgentUrl,
    queueAgentToken,
    internalToken,
    rspamdUrl,
    rspamdPassword: optional('RSPAMD_CONTROLLER_PASSWORD', ''),
    antivirus: flag('REXO_ANTIVIRUS', false),
    campaignsAtInstall: env.REXO_CAMPAIGNS?.trim() ? flag('REXO_CAMPAIGNS', true) : null,
    dkimDir,
    dkimMapDir,
    usageFile,
    usageRecheckSeconds: integer('REXO_USAGE_RECHECK_SECONDS', 5, 0, 3600),
    postfixAddr: hostPort('REXO_POSTFIX_ADDR', 'postfix:25'),
    dovecotAddr: hostPort('REXO_DOVECOT_ADDR', 'dovecot:143'),
    clamavAddr: hostPort('REXO_CLAMAV_ADDR', 'clamav:3310'),
    publicIp,
    dnsServers,
    dnsTimeoutMs: integer('REXO_DNS_TIMEOUT_MS', 4000, 100, 30000),
    cookieSecure: flag('REXO_COOKIE_SECURE', true),
    sessionIdleMinutes: integer('REXO_SESSION_IDLE_MINUTES', 480, 5, 43200),
    sessionMaxHours: integer('REXO_SESSION_MAX_HOURS', 168, 1, 8760),
    rateLimitIpPerMinute: integer('REXO_RATE_LIMIT_IP_PER_MINUTE', 300, 1, 1000000),
    rateLimitTokenPerMinute: integer('REXO_RATE_LIMIT_TOKEN_PER_MINUTE', 600, 1, 1000000),
    rateLimitAuthPerMinute: integer('REXO_RATE_LIMIT_AUTH_PER_MINUTE', 20, 1, 1000000),
    loginMaxFailures: integer('REXO_LOGIN_MAX_FAILURES', 5, 1, 1000),
    loginWindowSeconds: integer('REXO_LOGIN_WINDOW_SECONDS', 900, 1, 86400),
    loginLockoutSeconds: integer('REXO_LOGIN_LOCKOUT_SECONDS', 900, 1, 86400),
    // --- mail-ops ---
    mailOpsAgentUrl: url('REXO_MAILOPS_AGENT_URL', optional('REXO_MAILOPS_AGENT_URL', 'http://postfix:8026'), [
      'http:',
      'https:',
    ]).replace(/\/+$/, ''),
    mailOpsDir: optional('REXO_MAILOPS_DIR', '/var/lib/rexo/mail-ops'),
    resolverAddr: env.REXO_RESOLVER_ADDR?.trim() ? hostPort('REXO_RESOLVER_ADDR', '') : '',
    // --- campaigns ---
    campaigns: {
      smtpAddr: hostPort('REXO_CAMPAIGNS_SMTP_ADDR', 'postfix-campaigns:2525'),
      publicUrl: url('REXO_PUBLIC_URL', optional('REXO_PUBLIC_URL', hostname ? `https://${hostname}` : ''), ['http:', 'https:']).replace(/\/+$/, ''),
      zeroBounceUrl: url('REXO_ZEROBOUNCE_URL', optional('REXO_ZEROBOUNCE_URL', 'https://api.zerobounce.net'), ['http:', 'https:']).replace(/\/+$/, ''),
      neverBounceUrl: url('REXO_NEVERBOUNCE_URL', optional('REXO_NEVERBOUNCE_URL', 'https://api.neverbounce.com'), ['http:', 'https:']).replace(/\/+$/, ''),
      engineTimer: flag('REXO_CAMPAIGNS_ENGINE_TIMER', true),
      spamCheckUrl: url('REXO_CAMPAIGNS_SPAMCHECK_URL', optional('REXO_CAMPAIGNS_SPAMCHECK_URL', rspamdUrl), ['http:', 'https:']).replace(/\/+$/, ''),
    },
    // --- migration-backup-release ---
    // Optional so an older .env still starts the API; the two features then
    // say they are unavailable until `rexo update` adds the tokens.
    migrationAgentUrl: url(
      'REXO_MIGRATION_AGENT_URL',
      optional('REXO_MIGRATION_AGENT_URL', 'http://dovecot-migrate:8028'),
      ['http:', 'https:'],
    ).replace(/\/+$/, ''),
    migrationAgentToken: optional('REXO_MIGRATION_AGENT_TOKEN', ''),
    backupAgentUrl: url('REXO_BACKUP_AGENT_URL', optional('REXO_BACKUP_AGENT_URL', 'http://backup-agent:8027'), [
      'http:',
      'https:',
    ]).replace(/\/+$/, ''),
    backupAgentToken: optional('REXO_BACKUP_AGENT_TOKEN', ''),
    // --- updates ---
    updates: {
      check: onOff('REXO_UPDATE_CHECK', true),
      checkUrl: url('REXO_UPDATE_CHECK_URL', optional('REXO_UPDATE_CHECK_URL', 'https://api.github.com'), ['http:', 'https:']).replace(/\/+$/, ''),
      rawUrl: url('REXO_UPDATE_RAW_URL', optional('REXO_UPDATE_RAW_URL', 'https://raw.githubusercontent.com'), ['http:', 'https:']).replace(/\/+$/, ''),
      hostDir: optional('REXO_HOST_DIR', '/var/lib/rexo/host'),
      requestDir: optional('REXO_HOST_REQUEST_DIR', '/var/lib/rexo/host-request'),
      newsUrl: url('REXO_NEWS_URL', optional('REXO_NEWS_URL', 'https://rexo.email/api/installs'), ['http:', 'https:']).replace(/\/+$/, ''),
    },
    // --- setup checklist ---
    setupChecklist: {
      smtpProbeAddr: hostPort('REXO_SETUP_SMTP_PROBE', 'gmail-smtp-in.l.google.com:25'),
      tlsAddr: hostPort('REXO_SETUP_TLS_ADDR', 'caddy:443'),
      probeTimeoutMs: integer('REXO_SETUP_PROBE_TIMEOUT_MS', 5000, 100, 30000),
    },
  };
  if (!config.mailOpsDir.startsWith('/')) problems.push('REXO_MAILOPS_DIR must be an absolute path.');
  if (!config.updates.hostDir.startsWith('/')) problems.push('REXO_HOST_DIR must be an absolute path.');
  if (!config.updates.requestDir.startsWith('/')) problems.push('REXO_HOST_REQUEST_DIR must be an absolute path.');
  for (const name of ['REXO_MIGRATION_AGENT_TOKEN', 'REXO_BACKUP_AGENT_TOKEN']) {
    const value = env[name]?.trim();
    if (value && value.length < 16) problems.push(`${name} must be at least 16 characters.`);
  }

  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

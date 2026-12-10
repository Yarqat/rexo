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
  version: string;
  databaseUrl: string;
  redisUrl: string;
  /** 32 bytes decoded from REXO_SECRET_KEY. */
  secretKey: Buffer;
  bootstrapToken: string;
  queueAgentUrl: string;
  queueAgentToken: string;
  rspamdUrl: string;
  rspamdPassword: string;
  antivirus: boolean;
  dkimDir: string;
  /** Directory written into paths.map; differs from dkimDir only in tests. */
  dkimMapDir: string;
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

  const bootstrapToken = required('REXO_BOOTSTRAP_TOKEN');
  if (bootstrapToken && bootstrapToken.length < 16) {
    problems.push('REXO_BOOTSTRAP_TOKEN must be at least 16 characters.');
  }

  const queueAgentToken = required('REXO_QUEUE_AGENT_TOKEN');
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
    databaseUrl,
    redisUrl,
    secretKey: Buffer.from(/^[0-9a-fA-F]{64}$/.test(secretHex) ? secretHex : '', 'hex'),
    bootstrapToken,
    queueAgentUrl,
    queueAgentToken,
    rspamdUrl,
    rspamdPassword: optional('RSPAMD_CONTROLLER_PASSWORD', ''),
    antivirus: flag('REXO_ANTIVIRUS', false),
    dkimDir,
    dkimMapDir,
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
  };

  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

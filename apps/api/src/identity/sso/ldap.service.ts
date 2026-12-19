import { Inject, Injectable } from '@nestjs/common';
import type { SsoProvider } from '@prisma/client';
import { Client } from 'ldapts';
import { log } from '../../common/logger';
import { type LdapConfig, ldapConfigOf, SsoProvidersService } from './sso-providers.service';
import { SsoError, type SsoIdentity } from './sso-sign-in.service';

const TIMEOUT_MS = 10_000;

export interface LdapEntry {
  dn: string;
  attributes: Record<string, string[]>;
}

/** One connection to the directory. */
export interface LdapSession {
  bind(dn: string, password: string): Promise<void>;
  search(baseDn: string, filter: string, attributes: string[]): Promise<LdapEntry[]>;
  close(): Promise<void>;
}

/** Opens encrypted connections (ldaps://, or ldap:// upgraded with STARTTLS before anything is sent). */
export interface LdapConnector {
  connect(config: LdapConfig): Promise<LdapSession>;
}

export const LDAP_CONNECTOR = Symbol('REXO_LDAP_CONNECTOR');

function asStrings(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((v) => (Buffer.isBuffer(v) ? v.toString('utf8') : String(v)));
}

/** The real connector, on ldapts. Certificates are verified; TLS 1.2 or newer. */
export const ldaptsConnector: LdapConnector = {
  async connect(config) {
    const url = new URL(config.url);
    const tlsOptions = { servername: url.hostname, minVersion: 'TLSv1.2' as const, rejectUnauthorized: true };
    const client = new Client({
      url: config.url,
      timeout: TIMEOUT_MS,
      connectTimeout: TIMEOUT_MS,
      ...(url.protocol === 'ldaps:' ? { tlsOptions } : {}),
      strictDN: true,
    });
    if (url.protocol === 'ldap:') {
      if (!config.startTls) throw new Error('Plain LDAP without STARTTLS is not allowed.');
      await client.startTLS(tlsOptions);
    }
    return {
      bind: async (dn, password) => {
        await client.bind(dn, password);
      },
      search: async (baseDn, filter, attributes) => {
        const { searchEntries } = await client.search(baseDn, { scope: 'sub', filter, attributes, sizeLimit: 2, timeLimit: 10 });
        return searchEntries.map((e) => {
          const attrs: Record<string, string[]> = {};
          for (const [k, v] of Object.entries(e)) if (k !== 'dn') attrs[k.toLowerCase()] = asStrings(v);
          return { dn: e.dn, attributes: attrs };
        });
      },
      close: async () => {
        await client.unbind().catch(() => undefined);
      },
    };
  },
};

/** RFC 4515: what someone types can never change the meaning of the filter. */
export function escapeFilterValue(value: string): string {
  let out = '';
  for (const c of value) {
    out += c === '\\' || c === '*' || c === '(' || c === ')' || c === '\0' ? `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}` : c;
  }
  return out;
}

function normaliseDn(dn: string): string {
  return dn.replace(/\s*,\s*/g, ',').replace(/\s*=\s*/g, '=').toLowerCase();
}

/**
 * LDAP sign-in for administrators: the service account searches for the
 * person, then the person's own entry is bound with the password they typed.
 * Group mappings, when there are any, decide who may sign in at all and
 * which organisations a newly created administrator gets.
 */
@Injectable()
export class LdapService {
  constructor(
    @Inject(LDAP_CONNECTOR) private readonly connector: LdapConnector,
    private readonly providers: SsoProvidersService,
  ) {}

  async authenticate(provider: SsoProvider, username: string, password: string): Promise<SsoIdentity> {
    const cfg = ldapConfigOf(provider);
    const typed = username.trim();
    // An empty password would be an "unauthenticated bind", which many
    // directories accept as success. Never let one through.
    if (!typed || !password) throw new SsoError('invalid_credentials', 'The user name or password is not correct.');
    let session: LdapSession | null = null;
    try {
      session = await this.connector.connect(cfg);
      if (cfg.bindDn) await session.bind(cfg.bindDn, this.providers.openSecret(provider));
      const filter = cfg.userFilter.split('{username}').join(escapeFilterValue(typed));
      const entries = await session.search(cfg.baseDn, filter, [cfg.emailAttribute, cfg.groupAttribute, 'cn', 'displayName']);
      if (entries.length !== 1) throw new SsoError('invalid_credentials', 'The user name or password is not correct.');
      const entry = entries[0] as LdapEntry;
      try {
        await session.bind(entry.dn, password);
      } catch {
        throw new SsoError('invalid_credentials', 'The user name or password is not correct.');
      }
      const email = entry.attributes[cfg.emailAttribute.toLowerCase()]?.[0] ?? '';
      if (!email) throw new SsoError('sso_failed', 'Your directory entry has no email address. Ask your directory administrator.');
      const name = entry.attributes.displayname?.[0] ?? entry.attributes.cn?.[0] ?? '';
      const groups = new Set((entry.attributes[cfg.groupAttribute.toLowerCase()] ?? []).map(normaliseDn));
      let orgs: string[] = provider.provisionOrganizationId ? [provider.provisionOrganizationId] : [];
      if (cfg.groupMappings.length > 0) {
        const matched = cfg.groupMappings.filter((m) => groups.has(normaliseDn(m.group)));
        if (matched.length === 0) {
          throw new SsoError('sso_not_allowed', 'Your directory account is not in a group that may sign in here.', 403);
        }
        orgs = [...new Set(matched.map((m) => m.organizationId))];
      }
      return { email, name, provisionOrganizationIds: orgs };
    } catch (err) {
      if (err instanceof SsoError) throw err;
      log('warn', 'LDAP sign-in could not reach or use the directory.', { provider: provider.id, err });
      throw new SsoError('sso_failed', 'The directory could not be reached. Try again, or sign in another way.', 502);
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** For the "Test" button: connect over TLS and bind as the service account (when one is set). */
  async test(provider: SsoProvider): Promise<{ ok: boolean; message: string }> {
    const cfg = ldapConfigOf(provider);
    let session: LdapSession | null = null;
    try {
      session = await this.connector.connect(cfg);
      if (cfg.bindDn) await session.bind(cfg.bindDn, this.providers.openSecret(provider));
      return {
        ok: true,
        message: cfg.bindDn
          ? 'Connected over an encrypted connection and signed in as the service account.'
          : 'Connected over an encrypted connection.',
      };
    } catch (err) {
      return { ok: false, message: `The directory could not be used: ${err instanceof Error ? err.message : 'unknown problem'}.` };
    } finally {
      await session?.close().catch(() => undefined);
    }
  }
}

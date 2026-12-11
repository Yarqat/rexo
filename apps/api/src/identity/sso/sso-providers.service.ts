import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, SsoProvider } from '@prisma/client';
import { AuditService, type AuditContext } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import { SecretBox } from '../../common/crypto';
import { conflict, notFound, validationFailed } from '../../common/errors';
import { type AppConfig, CONFIG } from '../../config/config';
import { PrismaService } from '../../infra/prisma.service';
import type {
  AutoProvisionDto,
  CreateSsoProviderDto,
  LdapConfigInputDto,
  OidcConfigInputDto,
  PublicSsoDto,
  SsoProviderDto,
  SsoSettingsDto,
  SsoSettingsUpdateDto,
  UpdateSsoProviderDto,
} from './sso.dto';
import { SsoPolicyService } from './sso-policy.service';

export const SSO_SECRET_PURPOSE = 'sso-secret';
export const OIDC_CALLBACK_PATH = '/api/v1/auth/sso/oidc/callback';
export const DEFAULT_LDAP_FILTER = '(|(uid={username})(mail={username}))';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  scopes: string;
  emailClaim: string;
  requireVerifiedEmail: boolean;
}

export interface LdapConfig {
  url: string;
  startTls: boolean;
  bindDn: string;
  baseDn: string;
  userFilter: string;
  emailAttribute: string;
  groupAttribute: string;
  groupMappings: Array<{ group: string; organizationId: string }>;
}

/** http is accepted only for an identity provider on this machine (development and tests). */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

export function oidcConfigOf(row: SsoProvider): OidcConfig {
  const c = (row.config ?? {}) as Partial<OidcConfig>;
  return {
    issuer: c.issuer ?? '',
    clientId: c.clientId ?? '',
    scopes: c.scopes || 'openid email profile',
    emailClaim: c.emailClaim || 'email',
    requireVerifiedEmail: c.requireVerifiedEmail !== false,
  };
}

export function ldapConfigOf(row: SsoProvider): LdapConfig {
  const c = (row.config ?? {}) as Partial<LdapConfig>;
  return {
    url: c.url ?? '',
    startTls: c.startTls === true,
    bindDn: c.bindDn ?? '',
    baseDn: c.baseDn ?? '',
    userFilter: c.userFilter || DEFAULT_LDAP_FILTER,
    emailAttribute: c.emailAttribute || 'mail',
    groupAttribute: c.groupAttribute || 'memberOf',
    groupMappings: Array.isArray(c.groupMappings) ? c.groupMappings : [],
  };
}

/** Owner-only management of the identity providers and the "require single sign-on" switch. */
@Injectable()
export class SsoProvidersService {
  private readonly box: SecretBox;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly policy: SsoPolicyService,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  get redirectUri(): string {
    return `https://${this.config.hostname}${OIDC_CALLBACK_PATH}`;
  }

  openSecret(row: SsoProvider): string {
    return row.secretEnc ? this.box.open(SSO_SECRET_PURPOSE, row.secretEnc) : '';
  }

  toDto(row: SsoProvider): SsoProviderDto {
    const secretSet = Boolean(row.secretEnc);
    return {
      id: row.id,
      kind: row.kind as 'oidc' | 'ldap',
      name: row.name,
      enabled: row.enabled,
      oidc:
        row.kind === 'oidc'
          ? { ...oidcConfigOf(row), clientSecretSet: secretSet, clientSecretLast4: row.secretLast4, redirectUri: this.redirectUri }
          : null,
      ldap: row.kind === 'ldap' ? { ...ldapConfigOf(row), bindPasswordSet: secretSet, bindPasswordLast4: row.secretLast4 } : null,
      autoProvision: { enabled: row.autoProvision, organizationId: row.provisionOrganizationId },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async publicInfo(): Promise<PublicSsoDto> {
    const rows = await this.prisma.ssoProvider.findMany({ where: { enabled: true }, orderBy: { createdAt: 'asc' } });
    const settings = await this.policy.settings();
    return { providers: rows.map((r) => ({ id: r.id, kind: r.kind as 'oidc' | 'ldap', name: r.name })), requireSso: settings.requireSso };
  }

  async list(): Promise<{ items: SsoProviderDto[] }> {
    const rows = await this.prisma.ssoProvider.findMany({ orderBy: { createdAt: 'asc' } });
    return { items: rows.map((r) => this.toDto(r)) };
  }

  async find(id: string): Promise<SsoProvider> {
    const row = await this.prisma.ssoProvider.findUnique({ where: { id } });
    if (!row) throw notFound('This sign-in provider');
    return row;
  }

  private mergeOidc(current: OidcConfig, input: OidcConfigInputDto): OidcConfig {
    const next: OidcConfig = {
      issuer: input.issuer !== undefined ? input.issuer.trim().replace(/\/+$/, '') : current.issuer,
      clientId: input.clientId !== undefined ? input.clientId.trim() : current.clientId,
      scopes: input.scopes !== undefined ? input.scopes.trim() || 'openid email profile' : current.scopes,
      emailClaim: input.emailClaim !== undefined ? input.emailClaim.trim() || 'email' : current.emailClaim,
      requireVerifiedEmail: input.requireVerifiedEmail ?? current.requireVerifiedEmail,
    };
    const fields: Record<string, string> = {};
    try {
      const u = new URL(next.issuer);
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) {
        fields['oidc.issuer'] = 'The issuer address must start with https://.';
      }
    } catch {
      fields['oidc.issuer'] = 'Enter the issuer address from your identity provider, starting with https://.';
    }
    if (!next.clientId) fields['oidc.clientId'] = 'Enter the client ID from your identity provider.';
    if (!next.scopes.split(/\s+/).includes('openid')) fields['oidc.scopes'] = 'The scopes must include "openid".';
    if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(next.emailClaim)) fields['oidc.emailClaim'] = 'Enter a claim name such as "email".';
    if (Object.keys(fields).length) throw validationFailed(fields);
    return next;
  }

  private async mergeLdap(current: LdapConfig, input: LdapConfigInputDto): Promise<LdapConfig> {
    const next: LdapConfig = {
      url: input.url !== undefined ? input.url.trim() : current.url,
      startTls: input.startTls ?? current.startTls,
      bindDn: input.bindDn !== undefined ? input.bindDn.trim() : current.bindDn,
      baseDn: input.baseDn !== undefined ? input.baseDn.trim() : current.baseDn,
      userFilter: input.userFilter !== undefined ? input.userFilter.trim() || DEFAULT_LDAP_FILTER : current.userFilter,
      emailAttribute: input.emailAttribute !== undefined ? input.emailAttribute.trim() || 'mail' : current.emailAttribute,
      groupAttribute: input.groupAttribute !== undefined ? input.groupAttribute.trim() || 'memberOf' : current.groupAttribute,
      groupMappings: input.groupMappings
        ? input.groupMappings.map((m) => ({ group: m.group.trim(), organizationId: m.organizationId }))
        : current.groupMappings,
    };
    const fields: Record<string, string> = {};
    let protocol = '';
    try {
      protocol = new URL(next.url).protocol;
    } catch {
      fields['ldap.url'] = 'Enter the directory address, such as ldaps://ldap.example.com.';
    }
    if (protocol && protocol !== 'ldaps:' && protocol !== 'ldap:') fields['ldap.url'] = 'The address must start with ldaps:// or ldap://.';
    // Passwords must never cross the network in the clear.
    if (protocol === 'ldap:' && !next.startTls) {
      fields['ldap.url'] = 'Use ldaps://, or turn on STARTTLS, so passwords are always encrypted.';
    }
    if (protocol === 'ldaps:' && next.startTls) fields['ldap.startTls'] = 'Turn STARTTLS off with ldaps://; the connection is already encrypted.';
    if (!next.baseDn) fields['ldap.baseDn'] = 'Enter where to search for people, such as ou=people,dc=example,dc=com.';
    if (!next.userFilter.includes('{username}')) fields['ldap.userFilter'] = 'The filter must contain {username}.';
    if (!/^[A-Za-z][A-Za-z0-9-]{0,99}$/.test(next.emailAttribute)) fields['ldap.emailAttribute'] = 'Enter an attribute name such as "mail".';
    if (!/^[A-Za-z][A-Za-z0-9-]{0,99}$/.test(next.groupAttribute)) fields['ldap.groupAttribute'] = 'Enter an attribute name such as "memberOf".';
    if (next.groupMappings.length) {
      const ids = [...new Set(next.groupMappings.map((m) => m.organizationId))];
      const found = await this.prisma.organization.count({ where: { id: { in: ids } } });
      if (found !== ids.length) fields['ldap.groupMappings'] = 'Each group must point to an organisation that exists.';
    }
    if (Object.keys(fields).length) throw validationFailed(fields);
    return next;
  }

  private async provisioning(input: AutoProvisionDto | undefined, row: SsoProvider | null): Promise<{ autoProvision: boolean; provisionOrganizationId: string | null }> {
    const enabled = input ? input.enabled : (row?.autoProvision ?? false);
    const organizationId = input ? input.organizationId : (row?.provisionOrganizationId ?? null);
    if (organizationId) {
      const org = await this.prisma.organization.findUnique({ where: { id: organizationId } });
      if (!org) throw validationFailed({ 'autoProvision.organizationId': 'Choose an organisation that exists.' });
    }
    if (enabled && !organizationId) {
      // LDAP with group mappings provisions into the mapped organisations instead.
      const ldapMapped = row?.kind === 'ldap' && ldapConfigOf(row).groupMappings.length > 0;
      if (!ldapMapped) throw validationFailed({ 'autoProvision.organizationId': 'Choose the organisation new administrators join.' });
    }
    return { autoProvision: enabled, provisionOrganizationId: organizationId };
  }

  async create(actor: Actor, dto: CreateSsoProviderDto, ctx: AuditContext): Promise<SsoProviderDto> {
    if ((await this.prisma.ssoProvider.count()) >= 10) {
      throw conflict('sso_provider_limit', 'There can be up to 10 sign-in providers. Remove one first.');
    }
    let config: Prisma.InputJsonValue;
    let secret: string | undefined;
    if (dto.kind === 'oidc') {
      if (dto.ldap) throw validationFailed({ ldap: 'Leave this out for an OIDC provider.' });
      config = this.mergeOidc(oidcConfigOf({ config: {} } as SsoProvider), dto.oidc ?? {}) as unknown as Prisma.InputJsonValue;
      secret = dto.oidc?.clientSecret;
    } else {
      if (dto.oidc) throw validationFailed({ oidc: 'Leave this out for an LDAP provider.' });
      const merged = await this.mergeLdap(ldapConfigOf({ config: {} } as SsoProvider), dto.ldap ?? {});
      config = merged as unknown as Prisma.InputJsonValue;
      secret = dto.ldap?.bindPassword;
    }
    const draft = { kind: dto.kind, config, autoProvision: false, provisionOrganizationId: null } as unknown as SsoProvider;
    const provisioning = await this.provisioning(dto.autoProvision, draft);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.ssoProvider.create({
        data: {
          kind: dto.kind,
          name: dto.name.trim(),
          enabled: dto.enabled ?? false,
          config,
          ...(secret ? { secretEnc: this.box.seal(SSO_SECRET_PURPOSE, secret), secretLast4: secret.slice(-4) } : {}),
          ...provisioning,
        },
      });
      await this.audit.record(
        { action: 'sso.provider_create', actor, targetType: 'sso_provider', targetId: created.id, target: created.name, details: { kind: dto.kind } },
        ctx,
        tx,
      );
      return created;
    });
    return this.toDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateSsoProviderDto, ctx: AuditContext): Promise<SsoProviderDto> {
    const existing = await this.find(id);
    const data: Prisma.SsoProviderUpdateInput = {};
    const changed: string[] = [];
    if (dto.name !== undefined) {
      data.name = dto.name.trim();
      changed.push('name');
    }
    if (dto.enabled !== undefined) {
      if (!dto.enabled && existing.enabled) await this.assertNotLastRequired(existing.id);
      data.enabled = dto.enabled;
      changed.push('enabled');
    }
    let merged: SsoProvider = existing;
    if (existing.kind === 'oidc' && dto.ldap) throw validationFailed({ ldap: 'This is an OIDC provider.' });
    if (existing.kind === 'ldap' && dto.oidc) throw validationFailed({ oidc: 'This is an LDAP provider.' });
    if (dto.oidc) {
      data.config = this.mergeOidc(oidcConfigOf(existing), dto.oidc) as unknown as Prisma.InputJsonValue;
      if (dto.oidc.clientSecret) {
        data.secretEnc = this.box.seal(SSO_SECRET_PURPOSE, dto.oidc.clientSecret);
        data.secretLast4 = dto.oidc.clientSecret.slice(-4);
        changed.push('secret');
      }
      changed.push('config');
    }
    if (dto.ldap) {
      const cfg = await this.mergeLdap(ldapConfigOf(existing), dto.ldap);
      data.config = cfg as unknown as Prisma.InputJsonValue;
      merged = { ...existing, config: cfg as unknown as Prisma.JsonValue };
      if (dto.ldap.bindPassword) {
        data.secretEnc = this.box.seal(SSO_SECRET_PURPOSE, dto.ldap.bindPassword);
        data.secretLast4 = dto.ldap.bindPassword.slice(-4);
        changed.push('secret');
      }
      changed.push('config');
    }
    if (dto.autoProvision) {
      Object.assign(data, await this.provisioning(dto.autoProvision, merged));
      changed.push('autoProvision');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.ssoProvider.update({ where: { id: existing.id }, data });
      await this.audit.record(
        { action: 'sso.provider_update', actor, targetType: 'sso_provider', targetId: existing.id, target: updated.name, details: { changed } },
        ctx,
        tx,
      );
      return updated;
    });
    return this.toDto(row);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.find(id);
    if (existing.enabled) await this.assertNotLastRequired(existing.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.ssoProvider.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'sso.provider_delete', actor, targetType: 'sso_provider', targetId: existing.id, target: existing.name },
        ctx,
        tx,
      );
    });
  }

  /** While single sign-on is required, the last enabled provider cannot be turned off or removed. */
  private async assertNotLastRequired(id: string): Promise<void> {
    const settings = await this.policy.settings();
    if (!settings.requireSso) return;
    const others = await this.prisma.ssoProvider.count({ where: { enabled: true, id: { not: id } } });
    if (others === 0) {
      throw conflict(
        'sso_provider_required',
        'Single sign-on is required, and this is the only provider turned on. Turn off "Require single sign-on" first.',
      );
    }
  }

  async settings(): Promise<SsoSettingsDto> {
    return this.policy.settings();
  }

  async updateSettings(actor: Actor, dto: SsoSettingsUpdateDto, ctx: AuditContext): Promise<SsoSettingsDto> {
    const current = await this.policy.settings();
    const next = {
      requireSso: dto.requireSso ?? current.requireSso,
      breakGlassAdminIds: dto.breakGlassAdminIds ? [...new Set(dto.breakGlassAdminIds.map((s) => s.toLowerCase()))] : current.breakGlassAdminIds,
    };
    if (next.breakGlassAdminIds.length) {
      const owners = await this.prisma.admin.findMany({
        where: { id: { in: next.breakGlassAdminIds }, disabled: false, roles: { some: { role: 'owner' } } },
        select: { id: true },
      });
      if (owners.length !== next.breakGlassAdminIds.length) {
        throw validationFailed({ breakGlassAdminIds: 'Break-glass accounts must be active server owners.' });
      }
    }
    if (next.requireSso) {
      if ((await this.prisma.ssoProvider.count({ where: { enabled: true } })) === 0) {
        throw validationFailed({ requireSso: 'Turn on a sign-in provider before requiring single sign-on.' });
      }
      if (next.breakGlassAdminIds.length === 0) {
        throw validationFailed({
          breakGlassAdminIds: 'Choose at least one owner who can still sign in with a password, in case the provider is down.',
        });
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await this.policy.save(next, tx);
      await this.audit.record({ action: 'sso.settings_change', actor, targetType: 'settings', target: 'single sign-on', details: next }, ctx, tx);
    });
    return next;
  }
}

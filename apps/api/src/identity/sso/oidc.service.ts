import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { SsoProvider } from '@prisma/client';
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';
import { randomToken, safeEqual, sha256 } from '../../common/crypto';
import { log } from '../../common/logger';
import { RedisService } from '../../infra/redis.service';
import { isLoopbackHost, oidcConfigOf, SsoProvidersService } from './sso-providers.service';
import { SsoError, type SsoIdentity } from './sso-sign-in.service';

const STATE_SECONDS = 600;
const HTTP_TIMEOUT_MS = 10_000;
const DISCOVERY_CACHE_MS = 60 * 60 * 1000;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
}

interface PendingState {
  providerId: string;
  verifier: string;
  nonce: string;
  /** Hash of the browser-binding cookie set at the start. */
  binding: string;
}

function base64url(buf: Buffer): string {
  return buf.toString('base64url');
}

/** https only, except an identity provider on this machine (development, tests). */
function allowedUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname));
  } catch {
    return false;
  }
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const text = await res.text();
  if (text.length > 1_000_000) throw new Error('The answer from the identity provider is too large.');
  if (!res.ok) throw new Error(`The identity provider answered with status ${res.status}.`);
  return JSON.parse(text) as unknown;
}

/**
 * OpenID Connect sign-in for administrators: authorization code flow with
 * PKCE (S256), `state` bound to the browser by a cookie, `nonce` checked in
 * the ID token, which is verified against the provider's published keys
 * (jose). Endpoints come from the provider's discovery document.
 */
@Injectable()
export class OidcService {
  private readonly discoveries = new Map<string, { at: number; doc: Discovery }>();
  private readonly jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

  constructor(
    private readonly redis: RedisService,
    private readonly providers: SsoProvidersService,
  ) {}

  async discover(issuer: string, fresh = false): Promise<Discovery> {
    const cached = this.discoveries.get(issuer);
    if (!fresh && cached && Date.now() - cached.at < DISCOVERY_CACHE_MS) return cached.doc;
    if (!allowedUrl(issuer)) throw new Error('The issuer address must start with https://.');
    const doc = (await fetchJson(`${issuer}/.well-known/openid-configuration`)) as Partial<Discovery>;
    if (doc.issuer?.replace(/\/+$/, '') !== issuer) {
      throw new Error('The identity provider reports a different issuer address than the one entered.');
    }
    for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
      if (typeof doc[key] !== 'string' || !allowedUrl(doc[key])) {
        throw new Error(`The identity provider's settings have no usable ${key}.`);
      }
    }
    const full = doc as Discovery;
    this.discoveries.set(issuer, { at: Date.now(), doc: full });
    return full;
  }

  /** Builds the address to send the browser to, and the value of the browser-binding cookie. */
  async start(provider: SsoProvider): Promise<{ url: string; binding: string }> {
    const cfg = oidcConfigOf(provider);
    let doc: Discovery;
    try {
      doc = await this.discover(cfg.issuer);
    } catch (err) {
      log('warn', 'Could not read the identity provider settings.', { provider: provider.id, err });
      throw new SsoError('sso_failed', 'The sign-in provider could not be reached. Try again, or sign in another way.', 502);
    }
    const state = randomToken(32);
    const nonce = randomToken(24);
    const verifier = randomToken(48);
    const binding = randomToken(24);
    const pending: PendingState = { providerId: provider.id, verifier, nonce, binding: sha256(binding) };
    await this.redis.client.set(`sso:oidc:${sha256(state)}`, JSON.stringify(pending), 'EX', STATE_SECONDS);
    const url = new URL(doc.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', cfg.clientId);
    url.searchParams.set('redirect_uri', this.providers.redirectUri);
    url.searchParams.set('scope', cfg.scopes);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', base64url(createHash('sha256').update(verifier).digest()));
    url.searchParams.set('code_challenge_method', 'S256');
    return { url: url.toString(), binding };
  }

  /** Finishes the flow and returns who signed in. Throws SsoError with a code for the sign-in page. */
  async callback(code: string, state: string, binding: string | undefined): Promise<{ provider: SsoProvider; identity: SsoIdentity }> {
    if (!code || !state || state.length > 200 || code.length > 4000) {
      throw new SsoError('sso_failed', 'The sign-in provider sent back an incomplete answer.');
    }
    const raw = await this.redis.client.getdel(`sso:oidc:${sha256(state)}`);
    if (!raw) throw new SsoError('sso_expired', 'Signing in took too long. Start again.');
    const pending = JSON.parse(raw) as PendingState;
    // The state must come back to the browser that started the sign-in,
    // or someone could sign a victim's browser into the attacker's account.
    if (!binding || !safeEqual(sha256(binding), pending.binding)) {
      throw new SsoError('sso_expired', 'Signing in must be finished in the same browser it was started in. Start again.');
    }
    const provider = await this.providers.find(pending.providerId).catch(() => null);
    if (!provider || !provider.enabled || provider.kind !== 'oidc') {
      throw new SsoError('sso_failed', 'This sign-in provider is not available any more.');
    }
    const cfg = oidcConfigOf(provider);
    try {
      const doc = await this.discover(cfg.issuer);
      const secret = this.providers.openSecret(provider);
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.providers.redirectUri,
        code_verifier: pending.verifier,
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      const methods = doc.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
      if (secret && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) {
        form.set('client_id', cfg.clientId);
        form.set('client_secret', secret);
      } else if (secret) {
        const user = encodeURIComponent(cfg.clientId);
        const pass = encodeURIComponent(secret);
        headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
      } else {
        form.set('client_id', cfg.clientId);
      }
      const tokens = (await fetchJson(doc.token_endpoint, { method: 'POST', headers, body: form.toString() })) as { id_token?: unknown };
      if (typeof tokens.id_token !== 'string') throw new Error('No ID token in the answer.');
      let keys = this.jwks.get(doc.jwks_uri);
      if (!keys) {
        keys = createRemoteJWKSet(new URL(doc.jwks_uri), { timeoutDuration: HTTP_TIMEOUT_MS });
        this.jwks.set(doc.jwks_uri, keys);
      }
      const { payload } = await jwtVerify(tokens.id_token, keys, {
        issuer: doc.issuer,
        audience: cfg.clientId,
        algorithms: ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'],
        clockTolerance: 60,
      });
      if (typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, pending.nonce)) throw new Error('The ID token is not for this sign-in.');
      return { provider, identity: this.identityFrom(payload, cfg.emailClaim, cfg.requireVerifiedEmail, provider) };
    } catch (err) {
      if (err instanceof SsoError) throw err;
      log('warn', 'Single sign-on failed.', { provider: provider.id, err });
      throw new SsoError('sso_failed', 'The sign-in provider did not confirm who you are. Try again.');
    }
  }

  private identityFrom(payload: JWTPayload, emailClaim: string, requireVerified: boolean, provider: SsoProvider): SsoIdentity {
    const email = payload[emailClaim];
    if (typeof email !== 'string' || !email) throw new SsoError('sso_failed', 'The sign-in provider did not give an email address.');
    if (requireVerified && payload.email_verified !== true) {
      throw new SsoError('sso_email_unverified', 'The sign-in provider has not confirmed this email address.', 403);
    }
    const name = typeof payload.name === 'string' ? payload.name : '';
    return {
      email,
      name,
      provisionOrganizationIds: provider.provisionOrganizationId ? [provider.provisionOrganizationId] : [],
    };
  }

  /** For the "Test" button: can the discovery document be read? */
  async test(provider: SsoProvider): Promise<{ ok: boolean; message: string }> {
    try {
      const doc = await this.discover(oidcConfigOf(provider).issuer, true);
      return { ok: true, message: `Connected. Sign-in goes to ${new URL(doc.authorization_endpoint).host}.` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'The identity provider could not be reached.' };
    }
  }
}

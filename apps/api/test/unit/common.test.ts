import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateAdminDto } from '../../src/admins/admins.dto';
import { Actor } from '../../src/auth/actor';
import { PasswordsService } from '../../src/auth/passwords.service';
import { randomToken, safeEqual, SecretBox, sha256 } from '../../src/common/crypto';
import { ApiError } from '../../src/common/errors';
import { IdPipe } from '../../src/common/id.pipe';
import { clientKey } from '../../src/common/ip';
import { redact } from '../../src/common/logger';
import { toOpenApi31 } from '../../src/common/openapi';
import { paging } from '../../src/common/pagination.dto';
import { flattenValidationErrors } from '../../src/common/validation';
import { normalizeQueueItem, QUEUE_ID_RE } from '../../src/queue/queue.service';

describe('secret storage', () => {
  const box = new SecretBox(Buffer.alloc(32, 7));

  it('round-trips and never repeats a ciphertext', () => {
    const a = box.seal('totp', 'JBSWY3DPEHPK3PXP');
    const b = box.seal('totp', 'JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(a).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open('totp', a)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('cannot be opened for another purpose, with another key, or after tampering', () => {
    const sealed = box.seal('totp', 'secret');
    expect(() => box.open('dkim', sealed)).toThrow();
    expect(() => new SecretBox(Buffer.alloc(32, 8)).open('totp', sealed)).toThrow();
    const parts = sealed.split('.');
    const flipped = Buffer.from(parts[3] ?? '', 'base64');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(() => box.open('totp', [parts[0], parts[1], parts[2], flipped.toString('base64')].join('.'))).toThrow();
    expect(() => box.open('totp', 'not-sealed')).toThrow();
  });

  it('needs a 32-byte key', () => {
    expect(() => new SecretBox(Buffer.alloc(16))).toThrow();
  });
});

describe('token helpers', () => {
  it('compares in constant time whatever the lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });

  it('makes long random tokens and stable hashes', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('passwords', () => {
  const passwords = new PasswordsService();

  it('hashes admin passwords with Argon2id and verifies them', async () => {
    const hash = await passwords.hashAdminPassword('correct-horse-battery-1');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await passwords.verifyAdminPassword(hash, 'correct-horse-battery-1')).toBe(true);
    expect(await passwords.verifyAdminPassword(hash, 'correct-horse-battery-2')).toBe(false);
    expect(await passwords.verifyAdminPassword(null, 'anything')).toBe(false);
    expect(await passwords.verifyAdminPassword('not-a-hash', 'anything')).toBe(false);
  });

  it('hashes mailbox passwords as bcrypt 2b with cost 12', async () => {
    const hash = await passwords.hashMailboxPassword('mailbox-password-1');
    expect(hash).toMatch(/^\$2b\$12\$[./A-Za-z0-9]{53}$/);
    expect(await passwords.verifyMailboxPassword(hash, 'mailbox-password-1')).toBe(true);
    expect(await passwords.verifyMailboxPassword(hash, 'mailbox-password-2')).toBe(false);
  });

  it('enforces the password policy with a field error', () => {
    const fields = (fn: () => void): Record<string, string> | undefined => {
      try {
        fn();
      } catch (err) {
        return (err as ApiError).fields;
      }
      return undefined;
    };
    expect(fields(() => passwords.checkPolicy('short', 'admin'))?.password).toMatch(/at least 10/);
    expect(fields(() => passwords.checkPolicy('aaaaaaaaaaaa', 'admin'))?.password).toMatch(/easy to guess/);
    expect(fields(() => passwords.checkPolicy('é'.repeat(40), 'mailbox'))?.password).toMatch(/72/);
    expect(fields(() => passwords.checkPolicy('x1'.repeat(101), 'admin'))?.password).toBeTruthy();
    expect(fields(() => passwords.checkPolicy('a-fine-password-1', 'mailbox'))).toBeUndefined();
    expect(fields(() => passwords.checkPolicy('x', 'admin', 'newPassword'))?.newPassword).toBeTruthy();
  });
});

describe('log redaction', () => {
  it('hides anything that looks like a credential, at any depth', () => {
    const out = redact({
      email: 'hana@example.org',
      password: 'p',
      newPassword: 'p',
      nested: { apiToken: 't', totpSecret: 's', list: [{ Authorization: 'Bearer x', ok: 1 }] },
      cookie: 'c',
      passwordHash: 'h',
      privateKey: 'k',
      recoveryCodes: ['a'],
      count: 3n,
      when: new Date('2026-12-11T00:00:00Z'),
    }) as Record<string, unknown>;
    expect(JSON.stringify(out)).toBe(
      JSON.stringify({
        email: 'hana@example.org',
        password: '[redacted]',
        newPassword: '[redacted]',
        nested: { apiToken: '[redacted]', totpSecret: '[redacted]', list: [{ Authorization: '[redacted]', ok: 1 }] },
        cookie: '[redacted]',
        passwordHash: '[redacted]',
        privateKey: '[redacted]',
        recoveryCodes: '[redacted]',
        count: '3',
        when: '2026-12-11T00:00:00.000Z',
      }),
    );
  });

  it('reduces errors to name and message', () => {
    expect(redact({ err: new TypeError('boom') })).toEqual({ err: { name: 'TypeError', message: 'boom' } });
  });
});

describe('validation messages', () => {
  it('are plain, keyed by field, and reach into nested lists', async () => {
    const dto = plainToInstance(CreateAdminDto, {
      email: 'not-an-email',
      name: '',
      roles: [{ role: 'superuser' }, { role: 'org_admin', organizationId: 'nope' }],
      extra: true,
    });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    expect(flattenValidationErrors(errors)).toEqual({
      email: 'Enter a valid email address.',
      name: 'This field is required.',
      password: 'This field is required.',
      'roles.0.role': 'This is not one of the allowed values.',
      'roles.1.organizationId': 'This is not a valid id.',
      extra: 'This field is not recognised. Remove it and try again.',
    });
  });
});

describe('ids, paging and the queue', () => {
  it('turns anything that is not a UUID into a 404', () => {
    const pipe = new IdPipe();
    expect(pipe.transform('3F2504E0-4F89-41D3-9A0C-0305E82C3301')).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    for (const bad of ['1', '', "' OR 1=1 --", '3f2504e0-4f89-41d3-9a0c-0305e82c330', '../etc/passwd']) {
      expect(() => pipe.transform(bad)).toThrow(ApiError);
    }
  });

  it('computes offsets with defaults', () => {
    expect(paging({})).toEqual({ page: 1, pageSize: 25, skip: 0, take: 25, q: '' });
    expect(paging({ page: 3, pageSize: 10, q: '  hana ' })).toEqual({ page: 3, pageSize: 10, skip: 20, take: 10, q: 'hana' });
  });

  it('only accepts Postfix queue ids', () => {
    for (const ok of ['A1B2C3', 'ABCDEF0123456789ABCD']) expect(QUEUE_ID_RE.test(ok)).toBe(true);
    for (const bad of ['a1b2c3', 'A1B2C', 'A1B2C3G', 'A1B2C3/..', 'ABCDEF0123456789ABCDE', 'ALL', '-d ALL']) expect(QUEUE_ID_RE.test(bad)).toBe(false);
  });

  it('normalises postqueue output and drops junk', () => {
    expect(normalizeQueueItem({ queue_name: 'deferred', queue_id: 'A1B2C3', arrival_time: 1765400000, message_size: 10, sender: 's@example.org', recipients: [{ address: 'r@example.net', delay_reason: 'why' }, 'junk'], extra: 1 })).toEqual({
      id: 'A1B2C3',
      queueName: 'deferred',
      sender: 's@example.org',
      recipients: [{ address: 'r@example.net', delayReason: 'why' }],
      size: 10,
      arrivedAt: new Date(1765400000000),
      reason: 'why',
    });
    expect(normalizeQueueItem({ queue_id: 'A1B2C3' })).toMatchObject({ id: 'A1B2C3', recipients: [], size: 0, arrivedAt: null, reason: null });
    expect(normalizeQueueItem(null)).toBeNull();
    expect(normalizeQueueItem('text')).toBeNull();
    expect(normalizeQueueItem({ sender: 'x' })).toBeNull();
  });
});

describe('OpenAPI 3.1 conversion', () => {
  it('replaces nullable with type unions', () => {
    expect(toOpenApi31({ type: 'string', nullable: true, format: 'date-time' })).toEqual({ type: ['string', 'null'], format: 'date-time' });
    expect(toOpenApi31({ nullable: true, allOf: [{ $ref: '#/components/schemas/X' }] })).toEqual({
      anyOf: [{ allOf: [{ $ref: '#/components/schemas/X' }] }, { type: 'null' }],
    });
    expect(toOpenApi31({ properties: { a: { type: 'number', nullable: false }, b: [{ type: 'object', nullable: true }] } })).toEqual({
      properties: { a: { type: 'number' }, b: [{ type: ['object', 'null'] }] },
    });
  });
});

describe('tenant scope', () => {
  const actor = (roles: Array<{ role: 'owner' | 'org_admin' | 'domain_admin'; organizationId?: string; domainId?: string }>): Actor =>
    new Actor('admin-1', 'a@example.org', 'A', roles.map((r) => ({ role: r.role, organizationId: r.organizationId ?? null, domainId: r.domainId ?? null })), 'session', 's', null);

  it('gives the owner everything', () => {
    const owner = actor([{ role: 'owner' }]);
    expect(owner.isOwner).toBe(true);
    expect(owner.orgWhere()).toEqual({});
    expect(owner.domainWhere()).toEqual({});
    expect(owner.mailboxWhere()).toEqual({});
    expect(owner.auditWhere()).toEqual({});
  });

  it('limits an organisation administrator to their organisations', () => {
    const a = actor([{ role: 'org_admin', organizationId: 'org-1' }, { role: 'org_admin', organizationId: 'org-1' }]);
    expect(a.orgWhere()).toEqual({ id: { in: ['org-1'] } });
    expect(a.domainWhere()).toEqual({ OR: [{ organizationId: { in: ['org-1'] } }, { id: { in: [] } }] });
    expect(a.domainManageWhere()).toEqual({ organizationId: { in: ['org-1'] } });
    expect(a.mailboxWhere()).toEqual({ domain: a.domainWhere() });
    expect(a.aliasWhere()).toEqual({ domain: a.domainWhere() });
    expect(a.canManageOrganization('org-1')).toBe(true);
    expect(a.canManageOrganization('org-2')).toBe(false);
  });

  it('limits a domain administrator to their domains and no organisation', () => {
    const d = actor([{ role: 'domain_admin', organizationId: 'org-1', domainId: 'dom-1' }]);
    expect(d.orgWhere()).toEqual({ id: { in: [] } });
    expect(d.domainWhere()).toEqual({ OR: [{ organizationId: { in: [] } }, { id: { in: ['dom-1'] } }] });
    expect(d.domainManageWhere()).toEqual({ organizationId: { in: [] } });
  });

  it('matches nothing when there are no roles', () => {
    const none = actor([]);
    expect(none.isOwner).toBe(false);
    expect(none.orgWhere()).toEqual({ id: { in: [] } });
    expect(none.domainWhere()).toEqual({ OR: [{ organizationId: { in: [] } }, { id: { in: [] } }] });
    expect(none.auditWhere()).toEqual({ organizationId: { in: [] } });
    expect(none.hasAnyRole(['owner', 'org_admin', 'domain_admin'])).toBe(false);
  });
});

describe('the client key used for rate limits and sign-in lockouts', () => {
  it('keeps an IPv4 address as it is, also when written in IPv6 form', () => {
    expect(clientKey('198.51.100.7')).toBe('198.51.100.7');
    expect(clientKey('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(clientKey('::FFFF:198.51.100.7')).toBe('198.51.100.7');
  });

  it('counts IPv6 addresses by their /64, however they are written', () => {
    const key = '2001:db8:1:2::/64';
    for (const ip of ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:DB8:1:2:a:b:c:d', '2001:db8:1:2::', '2001:db8:1:2::9%eth0']) {
      expect(clientKey(ip), ip).toBe(key);
    }
    expect(clientKey('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    expect(clientKey('::1')).toBe('0:0:0:0::/64');
    expect(clientKey('2001:db8::')).toBe('2001:db8:0:0::/64');
    expect(clientKey('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
  });

  it('passes anything else through unchanged', () => {
    expect(clientKey('unknown')).toBe('unknown');
  });
});

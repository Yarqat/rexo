import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLI_ACTION, CLI_ACTOR, EXIT, runCli } from '../../src/cli/reset-admin-password';
import { type Client, OWNER, startApp, type TestApp } from './harness';

const API_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(API_ROOT, 'dist', 'cli', 'reset-admin-password.js');
const PASSWORD = 'first-good-password-1';

interface Run {
  code: number;
  out: string;
  err: string;
  /** Whether the script asked for standard input at all. */
  readInput: boolean;
}

/**
 * `rexo reset-admin-password` runs dist/cli/reset-admin-password.js in the
 * api container. These tests run the same code against a real database:
 * in process for most cases, and the compiled file as a separate program.
 */
describe('reset-admin-password (the script behind sudo rexo reset-admin-password)', () => {
  let t: TestApp;
  let owner: Client;
  let orgId: string;

  const cli = async (argv: string[], input = ''): Promise<Run> => {
    const result: Run = { code: -1, out: '', err: '', readInput: false };
    result.code = await runCli(
      argv,
      {},
      {
        readInput: async () => {
          result.readInput = true;
          return input;
        },
        out: (text) => (result.out += text),
        err: (text) => (result.err += text),
      },
      t.db,
    );
    return result;
  };

  const program = (argv: string[], input: string): Promise<{ code: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [SCRIPT, ...argv], {
        cwd: API_ROOT,
        env: { PATH: process.env.PATH ?? '', DATABASE_URL: t.config.databaseUrl },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      const guard = setTimeout(() => child.kill('SIGKILL'), 30000);
      child.once('exit', (code) => {
        clearTimeout(guard);
        resolve({ code, stdout, stderr });
      });
      child.stdin.end(input);
    });

  const addAdmin = async (email: string): Promise<{ id: string; client: Client }> => {
    const res = await owner.post('/admins', { email, name: email.split('@')[0], password: PASSWORD, roles: [{ role: 'org_admin', organizationId: orgId }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = t.client();
    expect((await client.login(email, PASSWORD)).status).toBe(200);
    return { id: res.body.id, client };
  };

  const hashOf = async (email: string): Promise<string> => (await t.db.admin.findUniqueOrThrow({ where: { email } })).passwordHash;

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgId = (await owner.get('/organizations')).body.items[0].id;
  });
  afterAll(async () => {
    await t.close();
  });

  it('lists the administrators, owners first, with their roles', async () => {
    await addAdmin('list-me@example.org');
    const res = await cli(['--list']);
    expect(res.code).toBe(EXIT.ok);
    expect(res.readInput).toBe(false);
    const lines = res.out.split('\n');
    expect(lines[0]).toBe(`${OWNER.email}\tserver owner\t`);
    expect(lines).toContain('list-me@example.org\torganisation admin (Example Org)\t');
  });

  it("sets a password that the normal sign-in accepts, and signs the owner out everywhere", async () => {
    const before = await hashOf(OWNER.email);
    const res = await cli([], `${OWNER.email.toUpperCase()}\nfrom-the-terminal-pass-1\nfrom-the-terminal-pass-1\n`);
    expect(res.err).toBe('');
    expect(res.code).toBe(EXIT.ok);
    expect(res.out).toContain(`Password changed for ${OWNER.email}.`);
    const after = await hashOf(OWNER.email);
    expect(after).not.toBe(before);
    expect(after).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    expect((await owner.get('/auth/me')).status).toBe(401);
    expect((await t.client().login(OWNER.email, OWNER.password)).status).toBe(401);
    const fresh = t.client();
    expect((await fresh.login(OWNER.email, 'from-the-terminal-pass-1')).status).toBe(200);
    owner = fresh;

    const audit = await t.db.auditEvent.findFirst({ where: { action: CLI_ACTION }, orderBy: { at: 'desc' } });
    expect(audit).toMatchObject({ actor: CLI_ACTOR, actorId: null, target: OWNER.email, targetType: 'admin' });
    expect(audit?.details).toMatchObject({ signedOut: 1, secondFactorRemoved: false });
    expect(JSON.stringify(audit)).not.toContain('from-the-terminal-pass-1');
  });

  it('fails clearly, changing nothing, for an address that is not an administrator', async () => {
    const res = await cli([], 'nobody@example.org\nwhatever-password-1\nwhatever-password-1\n');
    expect(res.code).toBe(EXIT.notAdmin);
    expect(res.err).toContain('nobody@example.org is not an administrator on this server');
    expect(res.err).toContain('--list');
  });

  it('refuses passwords that do not match, or break the admin panel rules', async () => {
    const ada = await addAdmin('ada@example.org');
    const before = await hashOf('ada@example.org');
    const mismatch = await cli([], 'ada@example.org\nfirst-try-password-1\nsecond-try-password-2\n');
    expect(mismatch.code).toBe(EXIT.mismatch);
    expect(mismatch.err).toContain('do not match');
    const short = await cli([], 'ada@example.org\nshort\nshort\n');
    expect(short.code).toBe(EXIT.weakPassword);
    expect(short.err).toContain('Use at least 10 characters.');
    const easy = await cli([], 'ada@example.org\naaaaaaaaaaaa\naaaaaaaaaaaa\n');
    expect(easy.code).toBe(EXIT.weakPassword);
    expect(easy.err).toContain('too easy to guess');
    expect(await hashOf('ada@example.org')).toBe(before);
    expect((await ada.client.get('/auth/me')).status).toBe(200);
  });

  it('keeps two-step sign-in and passkeys unless asked to remove them', async () => {
    const bea = await addAdmin('bea@example.org');
    await t.db.admin.update({
      where: { id: bea.id },
      data: { totpSecretEnc: 'sealed-secret', totpEnabledAt: new Date(), recoveryCodeHashes: ['a', 'b'] },
    });
    await t.db.webauthnCredential.create({
      data: { adminId: bea.id, credentialId: 'cred-bea-1', publicKey: Buffer.from('key'), deviceType: 'singleDevice', name: 'Phone' },
    });

    expect((await cli([], 'bea@example.org\nkeep-the-factor-pass-1\nkeep-the-factor-pass-1\n')).code).toBe(EXIT.ok);
    let row = await t.db.admin.findUniqueOrThrow({ where: { id: bea.id } });
    expect(row.totpEnabledAt).not.toBeNull();
    expect(row.recoveryCodeHashes).toHaveLength(2);
    expect(await t.db.webauthnCredential.count({ where: { adminId: bea.id } })).toBe(1);

    const res = await cli(['--remove-second-factor'], 'bea@example.org\ndrop-the-factor-pass-2\ndrop-the-factor-pass-2\n');
    expect(res.code).toBe(EXIT.ok);
    expect(res.out).toContain('Two-step sign-in is off and 1 passkey(s) were removed.');
    row = await t.db.admin.findUniqueOrThrow({ where: { id: bea.id } });
    expect(row).toMatchObject({ totpSecretEnc: null, totpPendingSecretEnc: null, totpEnabledAt: null, recoveryCodeHashes: [] });
    expect(await t.db.webauthnCredential.count({ where: { adminId: bea.id } })).toBe(0);
    const audit = await t.db.auditEvent.findFirst({ where: { action: CLI_ACTION, targetId: bea.id }, orderBy: { at: 'desc' } });
    expect(audit?.details).toMatchObject({ secondFactorRemoved: true, webauthnCredentialsRemoved: 1 });
    // Password alone now signs in.
    expect((await t.client().login('bea@example.org', 'drop-the-factor-pass-2')).status).toBe(200);
  });

  it('drops a reset link still waiting for the account', async () => {
    const cy = await addAdmin('cy@example.org');
    const link = await owner.post(`/admins/${cy.id}/password-reset-link`, {});
    expect(link.status).toBe(200);
    expect((await cli([], 'cy@example.org\nterminal-wins-pass-1\nterminal-wins-pass-1\n')).code).toBe(EXIT.ok);
    expect((await t.client().post('/auth/password-reset/check', { token: link.body.token })).status).toBe(410);
  });

  it('never takes the password from the command line', async () => {
    const before = await hashOf('ada@example.org');
    for (const argv of [['new-password-on-argv-1'], ['--password=new-password-on-argv-1'], ['ada@example.org', 'new-password-on-argv-1']]) {
      const res = await cli(argv, 'ada@example.org\nfrom-stdin-password-1\nfrom-stdin-password-1\n');
      expect(res.code).toBe(EXIT.usage);
      expect(res.readInput).toBe(false);
      expect(res.err).toContain('read from standard input, never from the command line');
    }
    expect(await hashOf('ada@example.org')).toBe(before);
  });

  describe('the compiled script', () => {
    it('has been built', () => {
      expect(existsSync(SCRIPT), 'run "pnpm build" (the test script does) before these tests').toBe(true);
    });

    it('reads the email and both passwords from standard input', async () => {
      await addAdmin('dee@example.org');
      const res = await program([], 'dee@example.org\ncompiled-script-pass-1\ncompiled-script-pass-1\n');
      expect(res.stderr).toBe('');
      expect(res.code).toBe(0);
      expect(res.stdout).toContain('Password changed for dee@example.org.');
      expect((await t.client().login('dee@example.org', 'compiled-script-pass-1')).status).toBe(200);
    });

    it('lists, and refuses a password given as an argument', async () => {
      const list = await program(['--list'], '');
      expect(list.code).toBe(0);
      expect(list.stdout).toContain('dee@example.org\torganisation admin (Example Org)\t');
      const refused = await program(['dee@example.org', 'argv-password-123'], '');
      expect(refused.code).toBe(EXIT.usage);
      expect(refused.stderr).toContain('never from the command line');
      expect((await t.client().login('dee@example.org', 'compiled-script-pass-1')).status).toBe(200);
    });
  });
});

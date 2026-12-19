/**
 * Sets a new password for an administrator, from the server's terminal.
 * `sudo rexo reset-admin-password` runs it in the api container:
 *
 *   node dist/cli/reset-admin-password.js --list
 *   node dist/cli/reset-admin-password.js [--remove-second-factor] < input
 *
 * The input is three lines on standard input: the email address, the new
 * password, and the password again. Nothing secret is ever read from the
 * command line or the environment, so it never shows in a process list.
 *
 * The password follows the same rules as the admin panel, is hashed the same
 * way, every session of the account ends, and the change is written to the
 * audit log as done by "rexo CLI". With --remove-second-factor, two-step
 * sign-in is turned off and the account's passkeys are removed as well.
 */
import 'reflect-metadata';
import type { AdminRoleKind } from '@prisma/client';
import { PrismaClient } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PasswordsService } from '../auth/passwords.service';
import { ApiError } from '../common/errors';
import { setLogSilent } from '../common/logger';
import type { PrismaService } from '../infra/prisma.service';

/** How the change shows in the audit log. */
export const CLI_ACTOR = 'rexo CLI';
export const CLI_ACTION = 'admin.password_reset_cli';

/** Exit codes the rexo command tells apart. */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  notAdmin: 3,
  weakPassword: 4,
  mismatch: 5,
  mailboxSignIn: 6,
} as const;

/** More than three lines of a 1000-character password and an address. */
const MAX_INPUT_BYTES = 8192;

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

export interface CliOptions {
  list: boolean;
  removeSecondFactor: boolean;
}

const USAGE =
  'Usage: reset-admin-password.js --list\n' +
  '       reset-admin-password.js [--remove-second-factor] < three lines: email, new password, new password again\n';

/**
 * Only the two switches are accepted. Anything else, in particular anything
 * that looks like a password or an address, is refused: the password must
 * never be on the command line, where every user of the machine can see it.
 */
export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { list: false, removeSecondFactor: false };
  for (const arg of argv) {
    if (arg === '--list') options.list = true;
    else if (arg === '--remove-second-factor') options.removeSecondFactor = true;
    else {
      throw new CliError(
        `Unknown argument. The email address and the password are read from standard input, never from the command line.\n${USAGE}`,
        EXIT.usage,
      );
    }
  }
  if (options.list && options.removeSecondFactor) {
    throw new CliError(`--list takes no other option.\n${USAGE}`, EXIT.usage);
  }
  return options;
}

export interface ResetInput {
  email: string;
  password: string;
  confirmation: string;
}

/** Three lines: email, password, password again. A trailing CR (a pasted Windows line end) is dropped. */
export function parseInput(text: string): ResetInput {
  if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
    throw new CliError('The input is too long.', EXIT.usage);
  }
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  const [email = '', password = '', confirmation = ''] = lines;
  if (!email.trim()) throw new CliError('No email address was given on standard input.', EXIT.usage);
  if (!password) throw new CliError('No new password was given on standard input.', EXIT.usage);
  return { email: email.trim().toLowerCase(), password, confirmation };
}

export interface AdminListing {
  email: string;
  roles: string;
  status: '' | 'turned off' | 'signs in with mailbox';
}

const ROLE_WORDS: Record<AdminRoleKind, string> = {
  owner: 'server owner',
  org_admin: 'organisation admin',
  domain_admin: 'domain admin',
  campaign_manager: 'campaigns',
};

/** Every administrator, owners first, with their roles in words. */
export async function listAdmins(prisma: PrismaClient): Promise<AdminListing[]> {
  const rows = await prisma.admin.findMany({
    orderBy: { email: 'asc' },
    include: { roles: { include: { organization: { select: { name: true } }, domain: { select: { name: true } } } } },
  });
  const listing = rows.map((row) => {
    const roles = row.roles.map((r) => {
      const where = r.domain?.name ?? r.organization?.name;
      return where && r.role !== 'owner' ? `${ROLE_WORDS[r.role]} (${where})` : ROLE_WORDS[r.role];
    });
    const status: AdminListing['status'] = row.mailboxId !== null ? 'signs in with mailbox' : row.disabled ? 'turned off' : '';
    return {
      email: row.email,
      roles: [...new Set(roles)].join(', ') || 'no role',
      status,
      owner: row.roles.some((r) => r.role === 'owner'),
    };
  });
  listing.sort((a, b) => Number(b.owner) - Number(a.owner));
  return listing.map(({ email, roles, status }) => ({ email, roles, status }));
}

/** One administrator per line: email, roles and status, separated by tabs. Tabs and line breaks inside a field become spaces. */
export function formatListing(rows: AdminListing[]): string {
  const clean = (value: string): string => value.replace(/[\t\r\n]+/g, ' ');
  return rows.map((r) => `${clean(r.email)}\t${clean(r.roles)}\t${r.status}\n`).join('');
}

export interface ResetOutcome {
  adminId: string;
  email: string;
  disabled: boolean;
  sessionsEnded: number;
  secondFactorRemoved: boolean;
  passkeysRemoved: number;
}

/**
 * The change itself, in one transaction: the new hash, the account's
 * sessions ended, any waiting reset link dropped, optionally the second
 * factor removed, and the audit row.
 */
export async function resetAdminPassword(
  prisma: PrismaClient,
  input: ResetInput,
  options: { removeSecondFactor: boolean },
  passwords = new PasswordsService(),
): Promise<ResetOutcome> {
  if (input.password !== input.confirmation) {
    throw new CliError('The two passwords do not match.', EXIT.mismatch);
  }
  const admin = await prisma.admin.findUnique({ where: { email: input.email }, include: { roles: true } });
  if (!admin) {
    throw new CliError(
      `${input.email} is not an administrator on this server. To see the administrators, run: sudo rexo reset-admin-password --list`,
      EXIT.notAdmin,
    );
  }
  if (admin.mailboxId !== null) {
    throw new CliError(
      `${admin.email} signs in to the admin panel with their mailbox password, so it is not changed here. Set a new password for the mailbox on the Mailboxes page, or they change it in webmail.`,
      EXIT.mailboxSignIn,
    );
  }
  try {
    passwords.checkPolicy(input.password, 'admin');
  } catch (err) {
    if (err instanceof ApiError) {
      throw new CliError(err.fields?.password ?? err.message, EXIT.weakPassword);
    }
    throw err;
  }
  const passwordHash = await passwords.hashAdminPassword(input.password);
  const orgIds = new Set(admin.roles.map((r) => r.organizationId).filter((id): id is string => Boolean(id)));
  // The audit service writes through the transaction client passed to it.
  const audit = new AuditService(prisma as unknown as PrismaService);

  return prisma.$transaction(async (tx) => {
    await tx.admin.update({
      where: { id: admin.id },
      data: {
        passwordHash,
        ...(options.removeSecondFactor
          ? { totpSecretEnc: null, totpPendingSecretEnc: null, totpEnabledAt: null, recoveryCodeHashes: [] }
          : {}),
      },
    });
    const passkeys = options.removeSecondFactor
      ? (await tx.webauthnCredential.deleteMany({ where: { adminId: admin.id } })).count
      : 0;
    const sessions = await tx.session.deleteMany({ where: { adminId: admin.id } });
    await tx.adminPasswordReset.deleteMany({ where: { adminId: admin.id, usedAt: null } });
    await audit.record(
      {
        action: CLI_ACTION,
        actorLabel: CLI_ACTOR,
        targetType: 'admin',
        targetId: admin.id,
        target: admin.email,
        organizationId: orgIds.size === 1 ? [...orgIds][0] : null,
        details: {
          signedOut: sessions.count,
          secondFactorRemoved: options.removeSecondFactor,
          // Not "passkeys…": the audit log redacts keys that look like "pass".
          ...(options.removeSecondFactor ? { webauthnCredentialsRemoved: passkeys } : {}),
        },
      },
      {},
      tx,
    );
    return {
      adminId: admin.id,
      email: admin.email,
      disabled: admin.disabled,
      sessionsEnded: sessions.count,
      secondFactorRemoved: options.removeSecondFactor,
      passkeysRemoved: passkeys,
    };
  });
}

/** The connection string the container uses (see docker-entrypoint.sh). */
export function databaseUrl(env: NodeJS.ProcessEnv): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (env.REXO_DB_APP_PASSWORD) {
    return `postgresql://rexo_app:${encodeURIComponent(env.REXO_DB_APP_PASSWORD)}@postgres:5432/rexo`;
  }
  throw new CliError('Cannot reach the database: DATABASE_URL is not set. Run this inside the api container.', EXIT.failed);
}

export interface CliIo {
  /** Everything on standard input; only read when a password is needed. */
  readInput: () => Promise<string>;
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Runs one invocation and returns the exit code. */
export async function runCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo, client?: PrismaClient): Promise<number> {
  let prisma: PrismaClient | undefined = client;
  try {
    const options = parseArgs(argv);
    prisma ??= new PrismaClient({ datasources: { db: { url: databaseUrl(env) } } });
    if (options.list) {
      io.out(formatListing(await listAdmins(prisma)));
      return EXIT.ok;
    }
    const input = parseInput(await io.readInput());
    const outcome = await resetAdminPassword(prisma, input, options);
    io.out(`Password changed for ${outcome.email}.\n`);
    if (outcome.secondFactorRemoved) {
      io.out(`Two-step sign-in is off and ${outcome.passkeysRemoved} passkey(s) were removed.\n`);
    }
    if (outcome.disabled) {
      io.out('Note: this account is turned off. It cannot sign in until an owner turns it back on.\n');
    }
    return EXIT.ok;
  } catch (err) {
    if (err instanceof CliError) {
      io.err(`${err.message}\n`);
      return err.exitCode;
    }
    const message = err instanceof Error ? err.message.split('\n')[0] : String(err);
    io.err(`Could not change the password: ${message}\n`);
    return EXIT.failed;
  } finally {
    if (prisma && !client) await prisma.$disconnect();
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    chunks.push(chunk);
    // Enough to tell that it is too long (parseInput refuses it).
    if (size > MAX_INPUT_BYTES) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Run only when started as a program, not when a test imports it.
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  setLogSilent(true);
  void runCli(process.argv.slice(2), process.env, {
    readInput: readStdin,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  }).then((code) => {
    process.exitCode = code;
  });
}

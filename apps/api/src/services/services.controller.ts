import { Socket } from 'node:net';
import { Controller, Get, Inject, Injectable } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public, Roles } from '../auth/decorators';
import { ApiError } from '../common/errors';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { resolverStatus } from '../mail-ops/resolver-check';
import { readVersionFile } from '../system/host-update.service';
import { commitIds, installedChannel, normalizeInstalled } from '../system/versions';
import { HealthDto, ServiceStatusDto } from './services.dto';

const CHECK_TIMEOUT_MS = 3000;

function splitHostPort(addr: string): { host: string; port: number } {
  const i = addr.lastIndexOf(':');
  return { host: addr.slice(0, i).replace(/^\[|\]$/g, ''), port: Number(addr.slice(i + 1)) };
}

/** Resolves with null when a TCP connection opens, or a short reason when it does not. */
export function tcpProbe(addr: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<string | null> {
  const { host, port } = splitHostPort(addr);
  return new Promise((resolve) => {
    const socket = new Socket();
    let settled = false;
    const done = (reason: string | null): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reason);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(null));
    socket.once('timeout', () => done('no answer in time'));
    socket.once('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? '';
      done(code === 'ECONNREFUSED' ? 'connection refused' : code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'host not found' : 'cannot connect');
    });
    socket.connect(port, host);
  });
}

async function timed<T>(work: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@Injectable()
export class ServicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async postgresUp(): Promise<boolean> {
    try {
      await timed(this.prisma.$queryRaw`SELECT 1`);
      return true;
    } catch {
      return false;
    }
  }

  async redisUp(): Promise<boolean> {
    try {
      return (await timed(this.redis.client.ping())) === 'PONG';
    } catch {
      return false;
    }
  }

  private async rspamdProblem(): Promise<string | null> {
    try {
      const response = await fetch(`${this.config.rspamdUrl}/ping`, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
      return response.ok ? null : `answered with status ${response.status}`;
    } catch {
      return 'cannot connect';
    }
  }

  async all(): Promise<ServiceStatusDto[]> {
    const checkedAt = new Date();
    const entry = (name: string, problem: string | null, upDetail: string): ServiceStatusDto => ({
      name,
      status: problem === null ? 'up' : 'down',
      state: problem === null ? 'up' : 'down',
      detail: problem === null ? upDetail : `Not reachable: ${problem}.`,
      checkedAt,
    });

    const [postgres, redis, postfix, dovecot, rspamd, clamav, resolver] = await Promise.all([
      this.postgresUp(),
      this.redisUp(),
      tcpProbe(this.config.postfixAddr),
      tcpProbe(this.config.dovecotAddr),
      this.rspamdProblem(),
      this.config.antivirus ? tcpProbe(this.config.clamavAddr) : Promise.resolve(null),
      // mail-ops: the local recursive resolver, when this server has one.
      this.config.resolverAddr ? resolverStatus(this.config.resolverAddr, CHECK_TIMEOUT_MS) : Promise.resolve(null),
    ]);

    return [
      entry('postgres', postgres ? null : 'the database did not answer', 'Database is answering.'),
      entry('redis', redis ? null : 'Redis did not answer', 'Redis is answering.'),
      entry('postfix', postfix, 'Accepting connections on the mail port.'),
      entry('dovecot', dovecot, 'Accepting connections on the mailbox port.'),
      entry('rspamd', rspamd, 'Spam filter is answering.'),
      this.config.antivirus
        ? entry('clamav', clamav, 'Virus scanner is accepting connections.')
        : // `status` stays "down" for older clients; `state` says why.
          { name: 'clamav', status: 'down', state: 'disabled', detail: 'Virus scanning is turned off on this server.', checkedAt },
      ...(resolver ? [entry('resolver', resolver.problem, resolver.detail)] : []),
    ];
  }
}

/** 503 that still carries `{ status, version }` next to the standard error body. */
class HealthError extends ApiError {
  constructor(body: HealthDto) {
    super(503, 'degraded', 'The API cannot reach its database or Redis.', undefined, { ...body });
  }
}

@ApiTags('system')
@Controller()
export class ServicesController {
  constructor(
    private readonly services: ServicesService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Liveness for the container health check. 503 when the database or Redis is away. */
  @Public()
  @Get('health')
  async health(): Promise<HealthDto> {
    const [db, redis, file] = await Promise.all([this.services.postgresUp(), this.services.redisUp(), readVersionFile(this.config.updates.hostDir)]);
    // The version this API was started with (REXO_VERSION, REXO_COMMIT); how
    // the server was installed comes from the installer's version.json.
    const running = normalizeInstalled(this.config.version, this.config.commit);
    const channel = installedChannel({ ...running, source: file?.source ?? null, signed: file?.signed ?? false });
    const body: HealthDto = { status: db && redis ? 'ok' : 'degraded', version: running.version, commit: commitIds(running.commit), channel };
    if (body.status !== 'ok') throw new HealthError(body);
    return body;
  }

  /** Whether each part of the mail server is reachable. Owner only. */
  @Roles('owner')
  @Get('services')
  list(): Promise<ServiceStatusDto[]> {
    return this.services.all();
  }
}

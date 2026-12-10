import { createSocket, type Socket } from 'node:dgram';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config';
import { DnsLookupError, DnsResolver } from '../../src/domains/dns-resolver';

/**
 * A tiny DNS server on a local UDP port, so the real resolver wrapper
 * (Node's c-ares, timeouts and error mapping) is exercised without the internet.
 */
type Mode = 'nxdomain' | 'silent' | 'txt' | 'servfail';

function questionEnd(query: Buffer): number {
  let offset = 12;
  while (query[offset] !== 0) offset += (query[offset] ?? 0) + 1;
  return offset + 5; // zero label + QTYPE + QCLASS
}

function respond(query: Buffer, mode: Mode): Buffer | null {
  if (mode === 'silent') return null;
  const end = questionEnd(query);
  const header = Buffer.from(query.subarray(0, 12));
  header.writeUInt16BE(0, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);
  const question = query.subarray(12, end);
  if (mode === 'nxdomain' || mode === 'servfail') {
    header.writeUInt16BE(mode === 'nxdomain' ? 0x8183 : 0x8182, 2);
    return Buffer.concat([header, question]);
  }
  // One TXT record split into two character-strings, as long DKIM keys are.
  header.writeUInt16BE(0x8180, 2);
  header.writeUInt16BE(1, 6);
  const parts = ['v=DKIM1; k=rsa; ', 'p=ABCDEF'];
  const rdata = Buffer.concat(parts.map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])));
  const answer = Buffer.concat([
    Buffer.from([0xc0, 0x0c]), // pointer to the name in the question
    Buffer.from([0x00, 0x10, 0x00, 0x01]), // TXT, IN
    Buffer.from([0x00, 0x00, 0x00, 0x3c]), // TTL 60
    Buffer.from([rdata.length >> 8, rdata.length & 0xff]),
    rdata,
  ]);
  return Buffer.concat([header, question, answer]);
}

describe('DNS resolver wrapper', () => {
  let server: Socket;
  let mode: Mode = 'nxdomain';
  let resolver: DnsResolver;

  beforeAll(async () => {
    server = createSocket('udp4');
    server.on('message', (message, remote) => {
      const reply = respond(message, mode);
      if (reply) server.send(reply, remote.port, remote.address);
    });
    await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve));
    const port = server.address().port;
    resolver = new DnsResolver(
      loadConfig({
        REXO_HOSTNAME: 'mail.example.org',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/rexo',
        REDIS_URL: 'redis://localhost:6379',
        REXO_SECRET_KEY: 'ab'.repeat(32),
        REXO_BOOTSTRAP_TOKEN: 'a-long-bootstrap-token-value',
        REXO_QUEUE_AGENT_TOKEN: 'queue-token',
        REXO_DNS_SERVERS: `127.0.0.1:${port}`,
        REXO_DNS_TIMEOUT_MS: '200',
      }),
    );
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns an empty list when the name does not exist', async () => {
    mode = 'nxdomain';
    expect(await resolver.txt('_rexo-verify.example.org')).toEqual([]);
    expect(await resolver.mx('example.org')).toEqual([]);
    expect(await resolver.a('mail.example.org')).toEqual([]);
    expect(await resolver.ptr('203.0.113.25')).toEqual([]);
  });

  it('joins the chunks of a long TXT record', async () => {
    mode = 'txt';
    expect(await resolver.txt('rexo202612._domainkey.example.org')).toEqual(['v=DKIM1; k=rsa; p=ABCDEF']);
  });

  it('reports a failed lookup, not "no record", when the server errors', async () => {
    mode = 'servfail';
    await expect(resolver.txt('example.org')).rejects.toBeInstanceOf(DnsLookupError);
  });

  it('gives up within the time limit when DNS does not answer', async () => {
    mode = 'silent';
    const started = Date.now();
    await expect(resolver.txt('example.org')).rejects.toBeInstanceOf(DnsLookupError);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

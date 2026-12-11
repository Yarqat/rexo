import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface SunkMessage {
  from: string;
  mailParams: string;
  to: string;
  rcptParams: string;
  data: string;
}

/**
 * A stand-in for Postfix's campaign listener: speaks enough SMTP for the
 * engine, records every accepted message, and can be told to refuse,
 * defer, or hang up at chosen moments.
 */
export class SmtpSink {
  server: Server;
  messages: SunkMessage[] = [];
  /** Recipients answered with 550 at RCPT. */
  reject = new Set<string>();
  /** Answer every MAIL FROM with 451 while true. */
  tempfail = false;
  /** Close the connection after receiving the next message's data, without answering. */
  hangUpAfterData = 0;
  port = 0;

  constructor() {
    this.server = createServer((socket) => this.session(socket));
  }

  get addr(): string {
    return `127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  to(address: string): SunkMessage[] {
    return this.messages.filter((m) => m.to === address);
  }

  private session(socket: Socket): void {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let data: string[] = [];
    let current: Partial<SunkMessage> = {};
    const reply = (line: string): void => {
      socket.write(`${line}\r\n`);
    };
    reply('220 sink.example.org ESMTP');
    socket.on('error', () => undefined);
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            const message = { ...current, data: data.join('\r\n') } as SunkMessage;
            data = [];
            if (this.hangUpAfterData > 0) {
              this.hangUpAfterData -= 1;
              // Accepted on our side, but the client never hears it.
              this.messages.push(message);
              socket.destroy();
              return;
            }
            this.messages.push(message);
            reply('250 2.0.0 Ok: queued as ABC123');
          } else {
            data.push(line.startsWith('..') ? line.slice(1) : line);
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO')) {
          socket.write('250-sink.example.org\r\n250-PIPELINING\r\n250-DSN\r\n250 8BITMIME\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          if (this.tempfail) {
            reply('451 4.7.1 Try again later');
            continue;
          }
          const match = /^MAIL FROM:<([^>]*)>(.*)$/i.exec(line);
          current = { from: match?.[1] ?? '', mailParams: (match?.[2] ?? '').trim() };
          reply('250 2.1.0 Ok');
        } else if (upper.startsWith('RCPT TO:')) {
          const match = /^RCPT TO:<([^>]*)>(.*)$/i.exec(line);
          const to = match?.[1] ?? '';
          if (this.reject.has(to)) {
            reply('550 5.7.1 Message refused');
            continue;
          }
          current.to = to;
          current.rcptParams = (match?.[2] ?? '').trim();
          reply('250 2.1.5 Ok');
        } else if (upper === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (upper === 'RSET') {
          current = {};
          reply('250 2.0.0 Ok');
        } else if (upper === 'QUIT') {
          reply('221 2.0.0 Bye');
          socket.end();
        } else {
          reply('502 5.5.2 Error: command not recognized');
        }
      }
    });
  }
}

/** Header value from a raw message (first occurrence, unfolded). */
export function headerOf(raw: string, name: string): string | undefined {
  const head = raw.split('\r\n\r\n')[0] ?? '';
  const unfolded = head.replace(/\r\n[ \t]+/g, ' ');
  const line = unfolded.split('\r\n').find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line?.slice(name.length + 1).trim();
}

/** Decodes quoted-printable bodies so tests can look for links. */
export function decodeQp(raw: string): string {
  return Buffer.from(raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
}

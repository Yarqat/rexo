import { connect, type Socket } from 'node:net';

/**
 * A small SMTP client for handing campaign mail to Postfix's private
 * campaign listener. It only ever talks to that listener on the internal
 * network, so it needs no TLS or sign-in; what it does need, and what
 * general-purpose libraries make awkward, is exact knowledge of whether a
 * message was accepted. That decides whether a retry may send it again.
 */

export type SmtpStage = 'connect' | 'greeting' | 'ehlo' | 'mail' | 'rcpt' | 'data' | 'end';

export class SmtpError extends Error {
  constructor(
    message: string,
    /** SMTP reply code, or 0 when the connection failed. */
    readonly code: number,
    readonly stage: SmtpStage,
    /**
     * True when the message may have been accepted: the whole message was
     * handed over but no answer came back. Such a message must not be sent
     * again automatically.
     */
    readonly uncertain = false,
  ) {
    super(message);
    this.name = 'SmtpError';
  }

  /** 4xx, or no connection: trying again later can work. */
  get temporary(): boolean {
    return this.code === 0 || (this.code >= 400 && this.code < 500);
  }
}

interface Reply {
  code: number;
  text: string;
}

/** xtext (RFC 3461) for ENVID and ORCPT values. */
export function xtext(value: string): string {
  return value.replace(/[^\x21-\x7e]|[+=]/g, (c) => `+${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/** Lines starting with a dot get a second one (RFC 5321 4.5.2), and every line ends CRLF. */
export function dotStuff(data: string): string {
  const normal = data.replace(/\r\n|\r|\n/g, '\r\n');
  const stuffed = normal.replace(/(^|\r\n)\./g, '$1..');
  return stuffed.endsWith('\r\n') ? stuffed : `${stuffed}\r\n`;
}

export interface Envelope {
  from: string;
  to: string;
  /** Returned in delivery reports, so a report can be matched without reading the message. */
  envid?: string;
}

export class SmtpConnection {
  private buffer = '';
  private waiting: ((reply: Reply | Error) => void) | null = null;
  private replies: Array<Reply | Error> = [];
  private partial: string[] = [];
  private dsn = false;
  private closed = false;

  private constructor(
    private readonly socket: Socket,
    private readonly timeoutMs: number,
  ) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', (err) => this.push(err));
    socket.on('close', () => {
      this.closed = true;
      this.push(new Error('The mail server closed the connection.'));
    });
  }

  static async open(host: string, port: number, heloName: string, timeoutMs = 30_000): Promise<SmtpConnection> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = connect({ host, port });
      const timer = setTimeout(() => {
        s.destroy();
        reject(new SmtpError(`No connection to ${host}:${port} within ${timeoutMs / 1000} seconds.`, 0, 'connect'));
      }, timeoutMs);
      s.once('connect', () => {
        clearTimeout(timer);
        resolve(s);
      });
      s.once('error', (err) => {
        clearTimeout(timer);
        reject(new SmtpError(`Could not connect to ${host}:${port}: ${err.message}`, 0, 'connect'));
      });
    });
    const conn = new SmtpConnection(socket, timeoutMs);
    try {
      conn.expect(await conn.read('greeting'), [220], 'greeting');
      const ehlo = await conn.command(`EHLO ${heloName}`, 'ehlo');
      conn.expect(ehlo, [250], 'ehlo');
      conn.dsn = /(^|\n)DSN(\s|$)/im.test(ehlo.text);
      return conn;
    } catch (err) {
      conn.destroy();
      throw err;
    }
  }

  get supportsDsn(): boolean {
    return this.dsn;
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) {
        this.push(new Error(`The mail server sent something unexpected: ${line.slice(0, 200)}`));
        continue;
      }
      this.partial.push(match[3] ?? '');
      if (match[2] === ' ') {
        this.push({ code: Number(match[1]), text: this.partial.join('\n') });
        this.partial = [];
      }
    }
  }

  private push(item: Reply | Error): void {
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve(item);
    } else {
      this.replies.push(item);
    }
  }

  private async read(stage: SmtpStage, uncertain = false): Promise<Reply> {
    const next = this.replies.shift();
    const settle = (item: Reply | Error): Reply => {
      if (item instanceof Error) throw new SmtpError(item.message, 0, stage, uncertain);
      return item;
    };
    if (next) return settle(next);
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new SmtpError(`The mail server did not answer within ${this.timeoutMs / 1000} seconds.`, 0, stage, uncertain));
        this.destroy();
      }, this.timeoutMs);
      this.waiting = (item) => {
        clearTimeout(timer);
        try {
          resolve(settle(item));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
    });
  }

  private write(data: string): void {
    if (this.closed) throw new SmtpError('The connection to the mail server is closed.', 0, 'connect');
    this.socket.write(data);
  }

  private async command(line: string, stage: SmtpStage): Promise<Reply> {
    this.write(`${line}\r\n`);
    return this.read(stage);
  }

  private expect(reply: Reply, codes: number[], stage: SmtpStage): void {
    if (!codes.includes(reply.code)) {
      throw new SmtpError(`${reply.code} ${reply.text.replace(/\n/g, ' ')}`.slice(0, 500), reply.code, stage);
    }
  }

  /** Hands over one message for one recipient. Resolves with the server's answer when it was accepted. */
  async send(envelope: Envelope, data: string): Promise<string> {
    const mailParams = this.dsn ? ` RET=HDRS${envelope.envid ? ` ENVID=${xtext(envelope.envid)}` : ''}` : '';
    const rcptParams = this.dsn ? ` NOTIFY=SUCCESS,FAILURE,DELAY ORCPT=rfc822;${xtext(envelope.to)}` : '';
    try {
      this.expect(await this.command(`MAIL FROM:<${envelope.from}>${mailParams}`, 'mail'), [250], 'mail');
      this.expect(await this.command(`RCPT TO:<${envelope.to}>${rcptParams}`, 'rcpt'), [250, 251], 'rcpt');
      this.expect(await this.command('DATA', 'data'), [354], 'data');
    } catch (err) {
      // Nothing was handed over; reset so the connection can be used again.
      if (err instanceof SmtpError && err.code > 0 && !this.closed) {
        await this.command('RSET', 'mail').catch(() => undefined);
      }
      throw err;
    }
    this.write(`${dotStuff(data)}.\r\n`);
    // From here on a lost answer means "maybe sent".
    const reply = await this.read('end', true);
    this.expect(reply, [250], 'end');
    return `${reply.code} ${reply.text}`.slice(0, 500);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      this.write('QUIT\r\n');
      await this.read('end').catch(() => undefined);
    } catch {
      // Already gone.
    }
    this.destroy();
  }

  destroy(): void {
    this.closed = true;
    this.socket.destroy();
  }
}

export function parseHostPort(addr: string): { host: string; port: number } {
  const index = addr.lastIndexOf(':');
  return { host: addr.slice(0, index).replace(/^\[|\]$/g, ''), port: Number(addr.slice(index + 1)) };
}

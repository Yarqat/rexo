import { gunzipSync, inflateRawSync } from 'node:zlib';

/**
 * Unpacks the compressed attachments reports arrive in (zip with one file,
 * or gzip) without trusting anything they say about themselves: the output
 * is capped by zlib itself (`maxOutputLength`), so a small "zip bomb" stops
 * at the cap instead of filling memory. Encrypted, multi-volume and Zip64
 * archives are refused; reports never use them.
 */

export class ArchiveError extends Error {
  constructor(
    public readonly code: 'too_large' | 'unreadable' | 'unsupported',
    message: string,
  ) {
    super(message);
    this.name = 'ArchiveError';
  }
}

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const MAX_ZIP_ENTRIES = 20;

export function isZip(data: Buffer): boolean {
  return data.length >= 4 && data.readUInt32LE(0) === ZIP_LOCAL;
}

export function isGzip(data: Buffer): boolean {
  return data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b;
}

function capped<T>(work: () => T, maxBytes: number): T {
  try {
    return work();
  } catch (err) {
    if (err instanceof RangeError || (err as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new ArchiveError('too_large', `The report is larger than ${Math.round(maxBytes / 1024 / 1024)} MB once unpacked.`);
    }
    throw new ArchiveError('unreadable', 'The compressed report could not be unpacked.');
  }
}

export function gunzipLimited(data: Buffer, maxBytes: number): Buffer {
  return capped(() => gunzipSync(data, { maxOutputLength: maxBytes }), maxBytes);
}

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

function zipEntries(data: Buffer): ZipEntry[] {
  // The end-of-central-directory record is in the last 22 + 65535 bytes.
  const start = Math.max(0, data.length - 22 - 0xffff);
  let end = -1;
  for (let i = data.length - 22; i >= start; i -= 1) {
    if (data.readUInt32LE(i) === ZIP_END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ArchiveError('unreadable', 'The zip file is damaged (no directory).');
  const disk = data.readUInt16LE(end + 4);
  const count = data.readUInt16LE(end + 10);
  const cdOffset = data.readUInt32LE(end + 16);
  if (disk !== 0) throw new ArchiveError('unsupported', 'Zip files split across several parts are not supported.');
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ArchiveError('unsupported', 'Zip64 files are not supported.');
  if (count > MAX_ZIP_ENTRIES) throw new ArchiveError('unsupported', 'The zip file holds too many files.');

  const entries: ZipEntry[] = [];
  let at = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== ZIP_CENTRAL) {
      throw new ArchiveError('unreadable', 'The zip file is damaged (directory entry).');
    }
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const compressedSize = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const localOffset = data.readUInt32LE(at + 42);
    const name = data.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    entries.push({ name, method, flags, compressedSize, size, localOffset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * The first file in the zip whose name ends with one of `extensions`
 * (falling back to the only file there is), unpacked and capped.
 */
export function unzipFirst(data: Buffer, extensions: string[], maxBytes: number): { name: string; data: Buffer } {
  const entries = zipEntries(data).filter((e) => !e.name.endsWith('/'));
  const entry =
    entries.find((e) => extensions.some((ext) => e.name.toLowerCase().endsWith(ext))) ??
    (entries.length === 1 ? entries[0] : undefined);
  if (!entry) throw new ArchiveError('unreadable', 'The zip file holds no report.');
  if (entry.flags & 0x1) throw new ArchiveError('unsupported', 'Encrypted zip files are not supported.');
  if (entry.size === 0xffffffff || entry.compressedSize === 0xffffffff) {
    throw new ArchiveError('unsupported', 'Zip64 files are not supported.');
  }
  if (entry.size > maxBytes) {
    throw new ArchiveError('too_large', `The report is larger than ${Math.round(maxBytes / 1024 / 1024)} MB once unpacked.`);
  }
  const at = entry.localOffset;
  if (at + 30 > data.length || data.readUInt32LE(at) !== ZIP_LOCAL) {
    throw new ArchiveError('unreadable', 'The zip file is damaged (file header).');
  }
  const begin = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
  const stored = data.subarray(begin, begin + entry.compressedSize);
  if (stored.length !== entry.compressedSize) throw new ArchiveError('unreadable', 'The zip file is cut short.');
  if (entry.method === 0) {
    if (stored.length > maxBytes) throw new ArchiveError('too_large', 'The report is too large.');
    return { name: entry.name, data: Buffer.from(stored) };
  }
  if (entry.method !== 8) throw new ArchiveError('unsupported', 'The zip file uses a compression method that is not supported.');
  return { name: entry.name, data: capped(() => inflateRawSync(stored, { maxOutputLength: maxBytes }), maxBytes) };
}

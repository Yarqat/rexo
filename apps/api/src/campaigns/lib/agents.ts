import { BlockList, isIPv4, isIPv6 } from 'node:net';

/**
 * Who opened or clicked, as far as one request shows. The user agent and
 * address are read here and dropped: only a mail-app family, a system
 * family and a "looks like a machine" verdict are kept. Everything is an
 * estimate; nothing is looked up anywhere else (no IP geolocation, no
 * outside services).
 */

export const MAIL_CLIENTS = ['apple_mail', 'gmail', 'outlook', 'yahoo', 'thunderbird', 'samsung', 'browser', 'other', 'unknown'] as const;
export type MailClient = (typeof MAIL_CLIENTS)[number];
export const OS_FAMILIES = ['ios', 'android', 'macos', 'windows', 'linux', 'chromeos', 'other', 'unknown'] as const;
export type OsFamily = (typeof OS_FAMILIES)[number];
export const MACHINE_REASONS = ['apple_privacy', 'image_proxy', 'scanner', 'too_soon', 'burst'] as const;
export type MachineReason = (typeof MACHINE_REASONS)[number];

export type EventType = 'open' | 'click' | 'web_view';

/** An open or click this soon after sending (or after the delivery report) is almost never a person. */
export const TOO_SOON_MS = 30_000;
/** Clicks on this many different links of one message within BURST_WINDOW_MS are a link scanner. */
export const BURST_LINKS = 3;
export const BURST_WINDOW_MS = 5_000;

export interface Agent {
  client: MailClient;
  os: OsFamily;
  /** Apple Mail Privacy Protection fetches every image when mail arrives, opened or not. */
  applePrivacy: boolean;
  /** A web mail service fetching the images for its users (Gmail, Yahoo). */
  imageProxy: boolean;
  /** A security scanner, link checker or script, by its user agent or request. */
  scanner: boolean;
}

// Apple's own network, from which Mail Privacy Protection fetches images.
const APPLE = new BlockList();
APPLE.addSubnet('17.0.0.0', 8, 'ipv4');
// Image proxies of a large web mail service (the same ranges the mailbox tracking uses).
const GOOGLE_PROXY = new BlockList();
GOOGLE_PROXY.addSubnet('66.102.0.0', 20, 'ipv4');
GOOGLE_PROXY.addSubnet('66.249.80.0', 20, 'ipv4');

/**
 * Security gateways, link checkers, previews and scripts. Kept to words
 * that people's mail apps never send; anything missed is only counted as a
 * person.
 */
const SCANNER_RE =
  /\b(\w*bot|crawler|spider|scanner|curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|java\/|okhttp|libwww|lwp::|httpclient|axios|node-fetch|undici|headlesschrome|phantomjs|barracuda|mimecast|proofpoint|ironport|symantec|messagelabs|forcepoint|trendmicro|trend micro|sophos|zscaler|fortinet|fortiguard|cisco|checkpoint|safelinks|microsoft office protocol discovery|slackbot|facebookexternalhit|linkedinbot|twitterbot|whatsapp|telegrambot|discordbot|skypeuripreview|preview)\b/i;

function plainIp(ip: string): string {
  const value = (ip ?? '').trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped?.[1] && isIPv4(mapped[1])) return mapped[1];
  return value.split('%')[0] ?? value;
}

function inList(list: BlockList, ip: string): boolean {
  const value = plainIp(ip);
  if (isIPv4(value)) return list.check(value, 'ipv4');
  if (isIPv6(value)) return list.check(value, 'ipv6');
  return false;
}

function osOf(ua: string): OsFamily {
  if (/\b(iPhone|iPad|iPod)\b/.test(ua) || /\biOS\b/.test(ua)) return 'ios';
  if (/\bAndroid\b/i.test(ua)) return 'android';
  if (/\bCrOS\b/.test(ua)) return 'chromeos';
  if (/\b(Macintosh|Mac OS X|macOS)\b/.test(ua)) return 'macos';
  if (/\bWindows\b/i.test(ua)) return 'windows';
  if (/\b(Linux|X11)\b/.test(ua)) return 'linux';
  return ua.trim() ? 'other' : 'unknown';
}

/** The mail app or browser family and system from a user agent, plus the signs of a machine. */
export function classifyAgent(userAgent: string | undefined, ip = ''): Agent {
  const ua = (userAgent ?? '').slice(0, 512);
  const scanner = SCANNER_RE.test(ua);
  if (/GoogleImageProxy|ggpht\.com/i.test(ua) || (inList(GOOGLE_PROXY, ip) && !scanner)) {
    return { client: 'gmail', os: 'unknown', applePrivacy: false, imageProxy: true, scanner: false };
  }
  if (/YahooMailProxy/i.test(ua)) return { client: 'yahoo', os: 'unknown', applePrivacy: false, imageProxy: true, scanner: false };
  // Mail Privacy Protection: Apple's network, often with a bare "Mozilla/5.0".
  if (inList(APPLE, ip) || ua.trim() === 'Mozilla/5.0') {
    return { client: 'apple_mail', os: 'unknown', applePrivacy: true, imageProxy: false, scanner: false };
  }
  const os = osOf(ua);
  let client: MailClient;
  if (!ua.trim()) client = 'unknown';
  else if (/\b(Microsoft Outlook|MSOffice|ms-office|Outlook-iOS|Outlook-Android|OutlookMobile|Microsoft Office\/)/i.test(ua)) client = 'outlook';
  else if (/\bThunderbird\//i.test(ua)) client = 'thunderbird';
  else if (/\bSamsungBrowser\b.*\bEmail\b|\bcom\.samsung\.android\.email/i.test(ua)) client = 'samsung';
  else if (/\bYahooMobile|\bYMobile|\bYahoo\b/i.test(ua)) client = 'yahoo';
  else if (/\bGmail\b|com\.google\.android\.gm\b/i.test(ua)) client = 'gmail';
  else if (/\b(Chrome|Chromium|Firefox|Edg|OPR|SamsungBrowser|CriOS|FxiOS)\//.test(ua)) client = 'browser';
  // Safari proper says Version/x Safari/y; Apple Mail is WebKit without them.
  else if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) client = 'browser';
  else if (/AppleWebKit\//.test(ua) && (os === 'ios' || os === 'macos')) client = 'apple_mail';
  else client = 'other';
  return { client, os, applePrivacy: false, imageProxy: false, scanner };
}

export interface Timing {
  /** When the message was handed over. */
  sentAt: Date | null;
  /** When the receiving server reported delivery, when it did. */
  deliveredAt: Date | null;
}

/** Within a few seconds after sending or after the delivery report. */
export function tooSoon(at: Date, timing: Timing): boolean {
  const near = (ref: Date | null): boolean => ref !== null && at.getTime() - ref.getTime() >= -1000 && at.getTime() - ref.getTime() < TOO_SOON_MS;
  return near(timing.sentAt) || near(timing.deliveredAt);
}

export interface Verdict {
  machine: boolean;
  reason: MachineReason | '';
}

const HUMAN: Verdict = { machine: false, reason: '' };

/**
 * Whether an open looks automatic. Apple's privacy protection and
 * security scanners always do. An image proxy (Gmail, Yahoo) usually
 * fetches when the person opens the message, so only its fetches right
 * after delivery count as automatic.
 */
export function openVerdict(agent: Agent, at: Date, timing: Timing): Verdict {
  if (agent.scanner) return { machine: true, reason: 'scanner' };
  if (agent.applePrivacy) return { machine: true, reason: 'apple_privacy' };
  if (tooSoon(at, timing)) return { machine: true, reason: agent.imageProxy ? 'image_proxy' : 'too_soon' };
  return HUMAN;
}

/** Whether a click (or a web-version view) looks automatic. HEAD requests are never a person. */
export function clickVerdict(agent: Agent, at: Date, timing: Timing, method = 'GET'): Verdict {
  if (agent.scanner || method.toUpperCase() === 'HEAD') return { machine: true, reason: 'scanner' };
  if (tooSoon(at, timing)) return { machine: true, reason: 'too_soon' };
  return HUMAN;
}

/**
 * A link scanner opens many links of a message at once. True when, with
 * this click, BURST_LINKS different links were clicked within
 * BURST_WINDOW_MS.
 */
export function isBurst(recent: ReadonlyArray<{ linkIdx: number | null; at: Date }>, linkIdx: number, at: Date): boolean {
  const since = at.getTime() - BURST_WINDOW_MS;
  const links = new Set<number>([linkIdx]);
  for (const r of recent) if (r.linkIdx !== null && r.at.getTime() >= since && r.at.getTime() <= at.getTime() + 1000) links.add(r.linkIdx);
  return links.size >= BURST_LINKS;
}

/** Mailbox providers in reports: the engine's four, with Apple's iCloud apart from the rest. */
export const REPORT_PROVIDERS = ['gmail', 'outlook', 'yahoo', 'icloud', 'other'] as const;
export type ReportProvider = (typeof REPORT_PROVIDERS)[number];

const ICLOUD = new Set(['icloud.com', 'me.com', 'mac.com']);

/** Same rules as providerOf in addresses.ts, plus iCloud. */
export function reportProviderOf(email: string): ReportProvider {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
  if (/^(outlook|hotmail|live|msn|windowslive|passport)\.[a-z.]+$/.test(domain)) return 'outlook';
  if (/^((yahoo|ymail|rocketmail|aol|aim)\.[a-z.]+|verizon\.net)$/.test(domain)) return 'yahoo';
  if (ICLOUD.has(domain)) return 'icloud';
  return 'other';
}

/** The same as reportProviderOf, as SQL on an address column. Must stay in step with it. */
export const REPORT_PROVIDER_SQL = (column: string): string => `CASE
  WHEN split_part(${column}, '@', 2) IN ('gmail.com', 'googlemail.com') THEN 'gmail'
  WHEN split_part(${column}, '@', 2) ~ '^(outlook|hotmail|live|msn|windowslive|passport)\\.[a-z.]+$' THEN 'outlook'
  WHEN split_part(${column}, '@', 2) ~ '^((yahoo|ymail|rocketmail|aol|aim)\\.[a-z.]+|verizon\\.net)$' THEN 'yahoo'
  WHEN split_part(${column}, '@', 2) IN ('icloud.com', 'me.com', 'mac.com') THEN 'icloud'
  ELSE 'other' END`;

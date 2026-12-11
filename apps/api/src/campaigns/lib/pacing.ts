import type { MailboxProvider } from './addresses';

/**
 * Sending pace, warm-up schedule and the safety thresholds. Pure functions
 * so the rules can be tested and read in one place.
 */

/** Messages per minute to each provider from one sending domain, before any slow-down. */
export const PROVIDER_PER_MINUTE: Record<MailboxProvider, number> = {
  gmail: 60,
  outlook: 30,
  yahoo: 30,
  other: 120,
};

/**
 * The warm-up schedule's cap for each of the first 30 days (index 0 is day
 * 1), following the cautious schedule in the warm-up guide. After day 30 the
 * cap grows by half every three days until it reaches the target.
 */
const SCHEDULE = [
  50, 50, 50, 100, 100, 100, 100, 250, 250, 300, 350, 400, 450, 500, 1000, 1000, 1250, 1500, 1500, 1750, 2000, 2500, 3000, 3500,
  4000, 4500, 5000, 5000, 5000, 5000,
];

export function warmupCap(day: number, target: number): number {
  const d = Math.max(1, Math.floor(day));
  let cap: number;
  if (d <= SCHEDULE.length) cap = SCHEDULE[d - 1] as number;
  else cap = Math.round(5000 * Math.pow(1.5, Math.floor((d - SCHEDULE.length - 1) / 3) + 1));
  return Math.max(1, Math.min(cap, target));
}

/** First schedule day whose cap reaches the target: how long the warm-up will take, at the earliest. */
export function warmupDaysToTarget(target: number): number {
  for (let day = 1; day <= 365; day += 1) if (warmupCap(day, target) >= target) return day;
  return 365;
}

export interface DayStats {
  sent: number;
  delivered: number;
  deferred: number;
  bounced: number;
  complained: number;
}

/** Daily health limits from the warm-up guide. */
export const DAILY_BOUNCE_LIMIT = 0.02;
export const DAILY_COMPLAINT_LIMIT = 0.003;
/** A provider is slowed down when this share of its messages was deferred or bounced in a day. */
export const PROVIDER_DEFERRAL_LIMIT = 0.1;
export const PROVIDER_BOUNCE_LIMIT = 0.05;
/** Days a provider slow-down lasts, and how much of the normal pace it keeps. */
export const SLOWDOWN_DAYS = 2;
export const SLOWDOWN_FACTOR = 0.5;
/** Too few messages say nothing about health. */
const MIN_DAILY_SAMPLE = 20;

export interface WarmupDecision {
  day: number;
  note: string;
}

/**
 * Called once per UTC day with the previous day's numbers. The schedule
 * advances only after a healthy day that used at least half of its cap,
 * holds after a quiet day, and steps back three days after an unhealthy one.
 */
export function nextWarmupDay(current: number, yesterday: DayStats, yesterdayCap: number): WarmupDecision {
  if (yesterday.sent >= MIN_DAILY_SAMPLE) {
    const bounceRate = yesterday.bounced / yesterday.sent;
    const complaintRate = yesterday.complained / yesterday.sent;
    if (bounceRate > DAILY_BOUNCE_LIMIT || complaintRate > DAILY_COMPLAINT_LIMIT) {
      const why =
        bounceRate > DAILY_BOUNCE_LIMIT
          ? `${percent(bounceRate)} of yesterday's messages bounced (the safe level is under ${percent(DAILY_BOUNCE_LIMIT)})`
          : `${percent(complaintRate)} of yesterday's messages were reported as spam (the safe level is under ${percent(DAILY_COMPLAINT_LIMIT)})`;
      const day = Math.max(1, current - 3);
      return { day, note: `Stepped back to day ${day} because ${why}. Clean the list before sending more.` };
    }
  }
  if (yesterday.sent >= Math.ceil(yesterdayCap / 2)) {
    return { day: current + 1, note: `Moved on to day ${current + 1}: yesterday was healthy.` };
  }
  return {
    day: current,
    note: `Holding at day ${current}: yesterday used less than half of its limit, so there is not enough history yet to send more.`,
  };
}

export interface Slowdown {
  factor: number;
  /** UTC date (YYYY-MM-DD) after which the normal pace returns. */
  until: string;
  reason: string;
}

export function providerSlowdown(provider: MailboxProvider, stats: DayStats, today: string): Slowdown | null {
  if (stats.sent < MIN_DAILY_SAMPLE) return null;
  const deferralRate = stats.deferred / stats.sent;
  const bounceRate = stats.bounced / stats.sent;
  if (deferralRate <= PROVIDER_DEFERRAL_LIMIT && bounceRate <= PROVIDER_BOUNCE_LIMIT) return null;
  const name = PROVIDER_LABEL[provider];
  const reason =
    deferralRate > PROVIDER_DEFERRAL_LIMIT
      ? `${name} delayed ${percent(deferralRate)} of yesterday's messages`
      : `${percent(bounceRate)} of yesterday's messages to ${name} bounced`;
  return { factor: SLOWDOWN_FACTOR, until: addDays(today, SLOWDOWN_DAYS), reason: `${reason}, so ${name} gets half the usual pace for ${SLOWDOWN_DAYS} days.` };
}

export const PROVIDER_LABEL: Record<MailboxProvider, string> = {
  gmail: 'Gmail',
  outlook: 'Outlook and Hotmail',
  yahoo: 'Yahoo and AOL',
  other: 'Other providers',
};

/** Campaign auto-pause: checked as reports come in. */
export const CAMPAIGN_BOUNCE_LIMIT = 0.05;
export const CAMPAIGN_BOUNCE_MIN_SENT = 50;
export const CAMPAIGN_COMPLAINT_LIMIT = 0.003;
export const CAMPAIGN_COMPLAINT_MIN_SENT = 200;
/** Ten complaints pause a campaign whatever its size. */
export const CAMPAIGN_COMPLAINT_MAX = 10;
/** Soft bounces in a row (with no delivery between) before an address is suppressed. */
export const SOFT_BOUNCE_LIMIT = 3;

export interface CampaignHealth {
  sent: number;
  bounced: number;
  complained: number;
}

/** The reason to pause, or null while the campaign is within safe levels. */
export function pauseReason(h: CampaignHealth): string | null {
  if (h.sent >= CAMPAIGN_BOUNCE_MIN_SENT && h.bounced / h.sent > CAMPAIGN_BOUNCE_LIMIT) {
    return `Paused automatically: ${h.bounced} of ${h.sent} messages bounced (${percent(h.bounced / h.sent)}), above the safe level of ${percent(CAMPAIGN_BOUNCE_LIMIT)}. The list probably has old or mistyped addresses; check it before resuming.`;
  }
  if (h.complained >= CAMPAIGN_COMPLAINT_MAX || (h.sent >= CAMPAIGN_COMPLAINT_MIN_SENT && h.complained / h.sent > CAMPAIGN_COMPLAINT_LIMIT)) {
    return `Paused automatically: ${h.complained} people reported this campaign as spam (${percent(h.sent ? h.complained / h.sent : 0)} of ${h.sent} sent), above the safe level of ${percent(CAMPAIGN_COMPLAINT_LIMIT)}. Make sure everyone on the list asked for this mail before resuming.`;
  }
  return null;
}

export function percent(rate: number): string {
  const value = rate * 100;
  return `${value < 1 && value > 0 ? value.toFixed(1) : Math.round(value)}%`;
}

export function utcDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return utcDay(date);
}

/** Start of the next UTC day. */
export function nextUtcMidnight(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** Server answers and reasons are stored on one line, at most 500 characters. */
export function trimDetail(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 500);
}

import { describe, expect, it } from 'vitest';
import {
  delayAmount,
  delayMinutes,
  describeDelay,
  describeWindow,
  inWindow,
  isValidTimeZone,
  localClock,
  nextWindowOpen,
  type SendingWindow,
  workflowPauseReason,
} from '../../src/campaigns/lib/workflow-schedule';

const at = (iso: string): Date => new Date(iso);
const WEEKDAYS = [1, 2, 3, 4, 5];

describe('sequence delays', () => {
  it('turns minutes, hours and days into minutes and back', () => {
    expect(delayMinutes(0, 'minutes')).toBe(0);
    expect(delayMinutes(45, 'minutes')).toBe(45);
    expect(delayMinutes(3, 'hours')).toBe(180);
    expect(delayMinutes(2, 'days')).toBe(2880);
    expect(delayMinutes(-4, 'days')).toBe(0);
    expect(delayAmount(2880, 'days')).toBe(2);
    expect(delayAmount(180, 'hours')).toBe(3);
  });

  it('describes a delay the way it was entered', () => {
    expect(describeDelay(0, 'days')).toBe('no wait');
    expect(describeDelay(1440, 'days')).toBe('1 day');
    expect(describeDelay(4320, 'days')).toBe('3 days');
    expect(describeDelay(60, 'hours')).toBe('1 hour');
    expect(describeDelay(30, 'minutes')).toBe('30 minutes');
  });
});

describe('the sending window', () => {
  const office: SendingWindow = { start: 9 * 60, end: 17 * 60, days: WEEKDAYS, timeZone: 'Europe/London' };

  it('knows real time zones only', () => {
    expect(isValidTimeZone('Europe/London')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('reads the local clock, including summer time', () => {
    // Winter: London is on UTC.
    expect(localClock(at('2026-12-18T10:30:00Z'), 'Europe/London')).toEqual({ weekday: 5, minutes: 630 });
    // Summer: London is an hour ahead.
    expect(localClock(at('2026-07-01T10:30:00Z'), 'Europe/London')).toEqual({ weekday: 3, minutes: 690 });
    // Past midnight UTC is still the evening before in New York.
    expect(localClock(at('2026-12-19T02:00:00Z'), 'America/New_York')).toEqual({ weekday: 5, minutes: 21 * 60 });
  });

  it('is open between the times on the chosen days only', () => {
    expect(inWindow(at('2026-12-18T09:00:00Z'), office)).toBe(true); // Friday 09:00
    expect(inWindow(at('2026-12-18T16:59:00Z'), office)).toBe(true);
    expect(inWindow(at('2026-12-18T17:00:00Z'), office)).toBe(false); // closes at 17:00
    expect(inWindow(at('2026-12-18T08:59:00Z'), office)).toBe(false);
    expect(inWindow(at('2026-12-19T12:00:00Z'), office)).toBe(false); // Saturday
    // In summer 09:00 in London is 08:00 UTC.
    expect(inWindow(at('2026-07-01T08:00:00Z'), office)).toBe(true);
    expect(inWindow(at('2026-07-01T16:30:00Z'), office)).toBe(false);
    expect(inWindow(at('2026-12-19T12:00:00Z'), null)).toBe(true);
    expect(inWindow(at('2026-12-19T12:00:00Z'), { ...office, days: [] })).toBe(true);
  });

  it('finds the next opening: later today, tomorrow, or after the weekend', () => {
    const inside = at('2026-12-18T10:15:42Z');
    expect(nextWindowOpen(inside, office)).toBe(inside);
    expect(nextWindowOpen(at('2026-12-18T07:12:30Z'), office).toISOString()).toBe('2026-12-18T09:00:00.000Z');
    // Friday evening waits for Monday morning.
    expect(nextWindowOpen(at('2026-12-18T18:00:00Z'), office).toISOString()).toBe('2026-12-21T09:00:00.000Z');
    expect(nextWindowOpen(at('2026-12-19T12:00:00Z'), null).toISOString()).toBe('2026-12-19T12:00:00.000Z');
  });

  it('opens at the same local time across the spring change to summer time', () => {
    const everyDay: SendingWindow = { start: 9 * 60, end: 17 * 60, days: [], timeZone: 'Europe/London' };
    // Saturday 28 March, after closing; clocks go forward that night.
    expect(nextWindowOpen(at('2026-03-28T17:30:00Z'), everyDay).toISOString()).toBe('2026-03-29T08:00:00.000Z');
    // New York skips 02:00 to 03:00 on 8 March: a window from 02:30 opens at 03:00 local, the first minute after it.
    const night: SendingWindow = { start: 150, end: 240, days: [], timeZone: 'America/New_York' };
    expect(nextWindowOpen(at('2026-03-08T05:00:00Z'), night).toISOString()).toBe('2026-03-08T07:00:00.000Z');
  });

  it('opens at the same local time across the autumn change back', () => {
    const everyDay: SendingWindow = { start: 9 * 60, end: 17 * 60, days: [], timeZone: 'Europe/London' };
    // Saturday 24 October 21:00 summer time; the clocks go back that night.
    expect(nextWindowOpen(at('2026-10-24T20:00:00Z'), everyDay).toISOString()).toBe('2026-10-25T09:00:00.000Z');
    // New York repeats 01:00 to 02:00 on 1 November; the window opens at the first 01:30.
    const repeated: SendingWindow = { start: 90, end: 120, days: [], timeZone: 'America/New_York' };
    expect(nextWindowOpen(at('2026-11-01T04:00:00Z'), repeated).toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('handles time zones a quarter of an hour off and short windows', () => {
    // Kathmandu is UTC+05:45. A 15-minute window from 09:00 local.
    const short: SendingWindow = { start: 9 * 60, end: 9 * 60 + 15, days: [], timeZone: 'Asia/Kathmandu' };
    expect(nextWindowOpen(at('2026-01-01T00:00:00Z'), short).toISOString()).toBe('2026-01-01T03:15:00.000Z');
    // Tokyo, weekdays only, from a Sunday.
    const tokyo: SendingWindow = { start: 10 * 60, end: 12 * 60, days: WEEKDAYS, timeZone: 'Asia/Tokyo' };
    expect(nextWindowOpen(at('2026-12-20T03:00:00Z'), tokyo).toISOString()).toBe('2026-12-21T01:00:00.000Z');
  });

  it('describes itself in plain words', () => {
    expect(describeWindow(office)).toBe('Monday to Friday, 09:00 to 17:00 (Europe/London)');
    expect(describeWindow({ ...office, days: [] })).toBe('Every day, 09:00 to 17:00 (Europe/London)');
    expect(describeWindow({ ...office, days: [6, 0] })).toBe('Saturday and Sunday, 09:00 to 17:00 (Europe/London)');
    expect(describeWindow({ start: 510, end: 1230, days: [1, 3], timeZone: 'UTC' })).toBe('Monday, Wednesday, 08:30 to 20:30 (UTC)');
  });
});

describe('the automatic pause for workflows', () => {
  it('uses the campaign thresholds', () => {
    expect(workflowPauseReason({ sent: 49, bounced: 10, complained: 0 })).toBeNull();
    expect(workflowPauseReason({ sent: 100, bounced: 5, complained: 0 })).toBeNull();
    expect(workflowPauseReason({ sent: 100, bounced: 6, complained: 0 })).toMatch(/^Paused automatically: 6 of the 100 messages sent in the last 30 days bounced \(6%\)/);
    expect(workflowPauseReason({ sent: 100, bounced: 0, complained: 9 })).toBeNull();
    expect(workflowPauseReason({ sent: 20, bounced: 0, complained: 10 })).toMatch(/10 people reported messages from this workflow as spam/);
    expect(workflowPauseReason({ sent: 1000, bounced: 0, complained: 4 })).toMatch(/spam/);
    expect(workflowPauseReason({ sent: 1000, bounced: 0, complained: 3 })).toBeNull();
  });
});

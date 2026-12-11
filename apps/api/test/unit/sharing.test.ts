import { describe, expect, it } from 'vitest';
import { findGroupLoop } from '../../src/sharing/group-loop';
import { normalizeAllowedSender } from '../../src/sharing/groups.service';
import { normalizeHeldEntry } from '../../src/sharing/moderation.service';
import { mergeRights, NO_RIGHTS } from '../../src/sharing/rights';

describe('findGroupLoop', () => {
  const edges = new Map<string, string[]>([
    ['b', ['c']],
    ['c', ['d']],
    ['x', ['a']],
  ]);

  it('finds nothing when nesting ends at people', () => {
    expect(findGroupLoop('a', ['b'], edges)).toBeNull();
    expect(findGroupLoop('a', [], edges)).toBeNull();
  });

  it('finds a circle through several groups and reports the path', () => {
    const withBack = new Map(edges).set('d', ['a']);
    expect(findGroupLoop('a', ['b'], withBack)).toEqual(['a', 'b', 'c', 'd', 'a']);
  });

  it('finds a group containing itself', () => {
    expect(findGroupLoop('a', ['a'], edges)).toEqual(['a', 'a']);
  });

  it('copes with circles that do not involve the group being changed', () => {
    const elsewhere = new Map<string, string[]>([
      ['b', ['c']],
      ['c', ['b']],
    ]);
    expect(findGroupLoop('a', ['b'], elsewhere)).toBeNull();
  });
});

describe('mergeRights', () => {
  it('needs at least one right, and read for write', () => {
    expect(() => mergeRights(NO_RIGHTS, {})).toThrow();
    expect(() => mergeRights(NO_RIGHTS, { write: true })).toThrow();
    expect(mergeRights(NO_RIGHTS, { sendAs: true })).toEqual({ read: false, write: false, sendAs: true, sendOnBehalf: false });
    expect(mergeRights({ read: true, write: true, sendAs: false, sendOnBehalf: false }, { sendOnBehalf: true })).toEqual({
      read: true,
      write: true,
      sendAs: false,
      sendOnBehalf: true,
    });
  });
});

describe('normalizeAllowedSender', () => {
  it('accepts addresses and whole domains, lowercased', () => {
    expect(normalizeAllowedSender(' Partner@Example.NET ')).toEqual({ ok: true, value: 'partner@example.net' });
    expect(normalizeAllowedSender('@Example.com')).toEqual({ ok: true, value: '@example.com' });
    expect(normalizeAllowedSender('@localhost').ok).toBe(false);
    expect(normalizeAllowedSender('nobody').ok).toBe(false);
  });
});

describe('normalizeHeldEntry', () => {
  it('reads the queue agent entry and strips +extensions from group addresses', () => {
    expect(
      normalizeHeldEntry({
        queue_id: 'AB12CD34',
        arrival_time: 1700000000,
        message_size: 12,
        sender: 'a@example.net',
        from: 'A <a@example.net>',
        subject: 'Hi',
        original_recipients: ['Team+x@Example.org', 7],
      }),
    ).toEqual({
      id: 'AB12CD34',
      sender: 'a@example.net',
      from: 'A <a@example.net>',
      subject: 'Hi',
      size: 12,
      arrivedAt: new Date(1700000000 * 1000),
      originalRecipients: ['team@example.org'],
    });
  });

  it('ignores entries without a valid queue id', () => {
    expect(normalizeHeldEntry({ queue_id: '../etc' })).toBeNull();
    expect(normalizeHeldEntry(null)).toBeNull();
  });
});

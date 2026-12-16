import { describe, expect, it } from 'vitest';
import { parseEvent } from './parse-event';

describe('parseEvent', () => {
  it.each([
    ['user.registered', { to: 'a@b.c', firstName: 'A' }],
    ['user.deleted', { to: 'a@b.c', firstName: 'A' }],
    ['system.critical-error', { message: 'boom' }],
    ['system.critical-error', { message: 'boom', stack: 'at x', context: 'GET /x' }],
  ])('accepts a valid %s event', (pattern, data) => {
    expect(parseEvent(pattern, data)).toEqual({ type: pattern, ...data });
  });

  it('keeps only the contract fields', () => {
    expect(parseEvent('user.registered', { to: 'a@b.c', firstName: 'A', extra: 1 })).toEqual({
      type: 'user.registered',
      to: 'a@b.c',
      firstName: 'A',
    });
  });

  it.each([
    ['user.registered', { firstName: 'A' }],
    ['user.registered', { to: 'not-an-email', firstName: 'A' }],
    ['user.deleted', { to: 'a@b.c', firstName: '' }],
    ['user.deleted', { to: 'a@b.c', firstName: 42 }],
    ['system.critical-error', { message: '' }],
    ['system.critical-error', { message: 'boom', stack: 42 }],
    ['system.critical-error', null],
    ['system.critical-error', 'boom'],
    ['order.created', { to: 'a@b.c' }],
  ])('rejects %s with data %j', (pattern, data) => {
    expect(parseEvent(pattern, data)).toBeNull();
  });
});

import { NotificationEvent } from '../contracts/notification-events';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const optionalString = (v: unknown): v is string | undefined =>
  v === undefined || typeof v === 'string';
const looksLikeEmail = (v: unknown): v is string => nonEmpty(v) && /^[^@\s]+@[^@\s]+$/.test(v);

/**
 * Builds the event from a message pattern and its data, or returns null when the message does not
 * match the contract (such a message can never succeed, so it is dead-lettered without retries).
 * Only the contract's fields are kept.
 */
export function parseEvent(pattern: string, data: unknown): NotificationEvent | null {
  if (!isObject(data)) return null;
  switch (pattern) {
    case 'user.registered':
    case 'user.deleted':
      if (!looksLikeEmail(data.to) || !nonEmpty(data.firstName)) return null;
      return { type: pattern, to: data.to, firstName: data.firstName };
    case 'system.critical-error': {
      const { message, stack, context } = data;
      if (!nonEmpty(message) || !optionalString(stack) || !optionalString(context)) return null;
      return {
        type: pattern,
        message,
        ...(stack !== undefined && { stack }),
        ...(context !== undefined && { context }),
      };
    }
    default:
      return null;
  }
}

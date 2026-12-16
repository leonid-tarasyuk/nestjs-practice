/**
 * Contract between the API (publisher) and the notification service (consumer).
 * This file exists twice, byte for byte:
 *   src/modules/notifications/notification-events.ts            (API)
 *   notification-service/src/contracts/notification-events.ts   (notification service)
 * Change both together; a test in the API fails when they differ.
 *
 * An event is published with pattern = its `type` and data = the event without `type`.
 */

export const NOTIFICATIONS_QUEUE = 'notifications';
export const NOTIFICATIONS_DLQ = 'notifications.dlq';

/** Both sides declare the queue with exactly these arguments (RabbitMQ refuses a mismatch). */
export const NOTIFICATIONS_QUEUE_OPTIONS = {
  durable: true,
  arguments: {
    'x-dead-letter-exchange': '',
    'x-dead-letter-routing-key': NOTIFICATIONS_DLQ,
  },
};

/** Dead letters hold personal data (email, first name): kept 7 days, at most 10 000. */
export const NOTIFICATIONS_DLQ_OPTIONS = {
  durable: true,
  arguments: {
    'x-message-ttl': 7 * 24 * 60 * 60 * 1000,
    'x-max-length': 10_000,
  },
};

export type NotificationEvent =
  | { type: 'user.registered'; to: string; firstName: string }
  | { type: 'user.deleted'; to: string; firstName: string }
  | { type: 'system.critical-error'; message: string; stack?: string; context?: string };

export type NotificationEventType = NotificationEvent['type'];

/** What travels in the message body: the event without its `type`. */
export type NotificationPayload<T extends NotificationEventType = NotificationEventType> = Omit<
  Extract<NotificationEvent, { type: T }>,
  'type'
>;

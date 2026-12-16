import type { ConfirmChannel } from 'amqplib';
import { NOTIFICATIONS_DLQ, NOTIFICATIONS_QUEUE } from '../contracts/notification-events';

/** Headers RabbitMQ adds when dead-lettering; they would be misleading on a replayed message. */
const DEAD_LETTER_HEADERS = new Set([
  'x-death',
  'x-first-death-exchange',
  'x-first-death-queue',
  'x-first-death-reason',
  'x-last-death-exchange',
  'x-last-death-queue',
  'x-last-death-reason',
]);

/**
 * Moves the dead letters back to the notifications queue (e.g. after the SMTP server is fixed).
 * Only the messages present at the start are replayed: one that fails again is dead-lettered
 * again while this runs, and must not be replayed in a loop. A message is removed from the
 * dead-letter queue only after the broker confirmed the republish. Returns how many were moved.
 */
export async function replayDeadLetters(channel: ConfirmChannel): Promise<number> {
  const { messageCount } = await channel.checkQueue(NOTIFICATIONS_DLQ);
  let replayed = 0;
  while (replayed < messageCount) {
    const message = await channel.get(NOTIFICATIONS_DLQ, { noAck: false });
    if (!message) break;
    const headers = Object.fromEntries(
      Object.entries(message.properties.headers ?? {}).filter(([k]) => !DEAD_LETTER_HEADERS.has(k)),
    );
    try {
      channel.sendToQueue(NOTIFICATIONS_QUEUE, message.content, {
        ...message.properties,
        headers,
        persistent: true,
      });
      await channel.waitForConfirms();
    } catch (err) {
      channel.nack(message, false, true); // stays in the dead-letter queue
      throw err;
    }
    channel.ack(message);
    replayed++;
  }
  return replayed;
}

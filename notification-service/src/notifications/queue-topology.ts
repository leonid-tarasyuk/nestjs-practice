import { connect } from 'amqplib';
import { NOTIFICATIONS_DLQ, NOTIFICATIONS_DLQ_OPTIONS } from '../contracts/notification-events';

/**
 * Declares the dead-letter queue. Nest declares only the queue it consumes, and RabbitMQ drops
 * dead letters routed to a queue that does not exist. Idempotent.
 */
export async function assertDeadLetterQueue(url: string): Promise<void> {
  const connection = await connect(url);
  try {
    const channel = await connection.createChannel();
    await channel.assertQueue(NOTIFICATIONS_DLQ, NOTIFICATIONS_DLQ_OPTIONS);
  } finally {
    await connection.close();
  }
}

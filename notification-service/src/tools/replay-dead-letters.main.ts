import 'reflect-metadata';
import { connect } from 'amqplib';
import { envValidationSchema } from '../config/env.validation';
import { replayDeadLetters } from './replay-dead-letters';

/** npm run dlq:replay — moves notifications.dlq back to notifications. Needs RABBITMQ_URL. */
async function main() {
  const { error, value: env } = envValidationSchema.validate(process.env, { allowUnknown: true });
  if (error) throw new Error(`Invalid environment: ${error.message}`);
  const connection = await connect(env.RABBITMQ_URL as string);
  try {
    const channel = await connection.createConfirmChannel();
    const replayed = await replayDeadLetters(channel);
    console.log(`[dlq:replay] Moved ${replayed} message(s) back to the notifications queue`);
  } finally {
    await connection.close();
  }
}

main().catch((err) => {
  console.error(`[dlq:replay] Failed: ${(err as Error).message}`);
  process.exit(1);
});

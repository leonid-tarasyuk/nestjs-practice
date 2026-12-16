import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { AppModule } from './app.module';
import { envValidationSchema } from './config/env.validation';
import { NOTIFICATIONS_QUEUE, NOTIFICATIONS_QUEUE_OPTIONS } from './contracts/notification-events';
import { assertDeadLetterQueue } from './notifications/queue-topology';

async function bootstrap() {
  // The RabbitMQ URL is needed before the Nest app exists. ConfigModule.forRoot() (run when
  // AppModule is imported) loads .env asynchronously, so wait for it before reading process.env.
  await ConfigModule.envVariablesLoaded;
  const { error, value: env } = envValidationSchema.validate(process.env, { allowUnknown: true });
  if (error) throw new Error(`Invalid environment: ${error.message}`);
  const url = env.RABBITMQ_URL as string;

  await assertDeadLetterQueue(url);

  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.RMQ,
    options: {
      urls: [url],
      queue: NOTIFICATIONS_QUEUE,
      queueOptions: NOTIFICATIONS_QUEUE_OPTIONS,
      noAck: false,
      prefetchCount: 10,
    },
  });
  app.enableShutdownHooks();
  await app.listen();
  new Logger('Bootstrap').log(`Consuming "${NOTIFICATIONS_QUEUE}"`);
}

bootstrap().catch((err) => {
  new Logger('Bootstrap').error(`Notification service failed to start: ${(err as Error).message}`);
  process.exit(1);
});

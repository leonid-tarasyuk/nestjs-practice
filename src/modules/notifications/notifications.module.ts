import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { NOTIFICATIONS_QUEUE, NOTIFICATIONS_QUEUE_OPTIONS } from './notification-events';
import { NOTIFICATIONS_CLIENT, NotificationService } from './notification.service';

/** Publishes notification events to RabbitMQ (consumed by notification-service). */
@Global()
@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: NOTIFICATIONS_CLIENT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          transport: Transport.RMQ,
          options: {
            urls: [config.getOrThrow<string>('RABBITMQ_URL')],
            queue: NOTIFICATIONS_QUEUE,
            queueOptions: NOTIFICATIONS_QUEUE_OPTIONS,
            persistent: true,
          },
        }),
      },
    ]),
  ],
  providers: [NotificationService],
  exports: [NotificationService],
})
export class NotificationsModule {}

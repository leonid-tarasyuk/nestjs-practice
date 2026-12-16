import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { envValidationSchema } from './config/env.validation';
import { EmailChannel } from './notifications/channels/email.channel';
import { NOTIFICATION_CHANNELS, NotificationChannel } from './notifications/notification-channel';
import { NotificationDispatcher } from './notifications/notification-dispatcher';
import {
  DEFAULT_RETRY_DELAYS_MS,
  NotificationsConsumer,
  RETRY_DELAYS_MS,
} from './notifications/notifications.consumer';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validationSchema: envValidationSchema })],
  controllers: [NotificationsConsumer],
  providers: [
    EmailChannel,
    {
      provide: NOTIFICATION_CHANNELS,
      useFactory: (...channels: NotificationChannel[]) => channels,
      inject: [EmailChannel],
    },
    NotificationDispatcher,
    {
      provide: RETRY_DELAYS_MS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<number[]>('RETRY_DELAYS_MS') ?? DEFAULT_RETRY_DELAYS_MS,
    },
  ],
})
export class AppModule {}

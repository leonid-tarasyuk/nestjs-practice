import { Global, Module } from '@nestjs/common';
import { EmailChannel } from './channels/email.channel';
import { NotificationService } from './notification.service';
import { NOTIFICATION_CHANNELS, NotificationChannel } from './notification.types';

@Global()
@Module({
  providers: [
    EmailChannel,
    {
      provide: NOTIFICATION_CHANNELS,
      useFactory: (...channels: NotificationChannel[]) => channels,
      inject: [EmailChannel],
    },
    NotificationService,
  ],
  exports: [NotificationService],
})
export class NotificationsModule {}

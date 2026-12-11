import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { createTransport } from 'nodemailer';
import { OrdersModule } from '@/modules/orders/orders.module';
import { UsersModule } from '@/modules/users/users.module';
import { OutboxEvent } from './entities/outbox-event.entity';
import { NOTIFICATION_SENDER } from './notification-sender';
import { OutboxJobs } from './outbox.jobs';
import { OutboxService } from './outbox.service';
import { MAIL_TRANSPORT, SmtpNotificationSender } from './smtp-notification-sender';

// The outbox and the worker that delivers it. Notifications -> Orders, Users (never the other way
// round): other modules write OutboxEvent rows with their OWN transaction manager (the entity is the
// seam), so they do not import this module.
@Module({
  imports: [TypeOrmModule.forFeature([OutboxEvent]), OrdersModule, UsersModule],
  providers: [
    OutboxService,
    OutboxJobs,
    {
      provide: MAIL_TRANSPORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createTransport(config.getOrThrow<string>('mail.smtpUrl')),
    },
    { provide: NOTIFICATION_SENDER, useClass: SmtpNotificationSender },
  ],
})
export class NotificationsModule {}

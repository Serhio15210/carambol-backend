import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SendMailOptions } from 'nodemailer';
import { OrdersService } from '@/modules/orders/orders.service';
import { UsersService } from '@/modules/users/users.service';
import { OutboxEvent } from './entities/outbox-event.entity';
import { NotificationSender } from './notification-sender';
import { renderMessage } from './render-message';
import { OrderEventPayload } from './types/order-event-payload';

// The SMTP connection (nodemailer) behind a token: unit tests pass a fake that records the letters.
export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');
export type MailTransport = { sendMail(options: SendMailOptions): Promise<unknown> };

// Builds the message from FRESH data (the event holds only ids) and sends it by email.
// shortcut: SMS goes to the log only; plug a real SMS provider in behind this same class.
@Injectable()
export class SmtpNotificationSender implements NotificationSender {
  private readonly logger = new Logger(SmtpNotificationSender.name);

  constructor(
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
    private readonly users: UsersService,
    private readonly orders: OrdersService,
    private readonly config: ConfigService,
  ) {}

  // Delivers ONE event:
  //   1) the user: this.users.findOneById(payload.userId). Gone (deleted) -> nothing to deliver:
  //      return WITHOUT an error (a retry would never help, the worker must mark it sent).
  //   2) the orders: this.orders.findForNotification(payload.orderIds), then renderMessage(event.type, orders).
  //   3) the SMS (shortcut, log only), for every user: this.logger.log(`SMS to user ${user.id}: ${subject}`)
  //      (the id, not the phone number: no personal data in logs). No email address -> stop here; otherwise this.mail.sendMail({ from, to, subject,
  //      text, messageId }). from: this.config.getOrThrow<string>('mail.from'). messageId: built from
  //      event.id, e.g. `<${event.id}@carambol.local>`, the same on every retry of this event.
  //   4) an SMTP error is NOT caught: it must reach the worker, which schedules the retry.
  async send(event: OutboxEvent): Promise<void> {
    const payload = event.payload as OrderEventPayload;
    const user = await this.users.findOneById(payload.userId);
    if (!user) {
      this.logger.warn(`User ${payload.userId} not found, skipping notification ${event.id}`);
      return;
    }
    const orders = await this.orders.findForNotification(payload.orderIds);
    const { subject, text } = renderMessage(event.type, orders);
    this.logger.log(`SMS to user ${user.id}: ${subject}`);
    if (!user.email) {
      return;
    }
    await this.mail.sendMail({
      from: this.config.getOrThrow<string>('mail.from'),
      to: user.email,
      subject,
      text,
      messageId: `<${event.id}@carambol.local>`,
    });
  }
}

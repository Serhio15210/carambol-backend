import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SendMailOptions } from 'nodemailer';
import { AdminEventsGateway } from './admin-events.gateway';
import { OrdersService } from '@/modules/orders/orders.service';
import { UsersService } from '@/modules/users/users.service';
import { OutboxEvent } from './entities/outbox-event.entity';
import { NotificationSender } from './notification-sender';
import { OrderEventType, renderMessage } from './render-message';
import { OrderEventPayload } from './types/order-event-payload';
import { OutboxEventType } from './types/outbox-event-type.enum';
import { AccountLinkPayload } from './types/account-link-payload';
import { PhoneCodePayload } from './types/phone-code-payload';

// The SMTP connection (nodemailer) behind a token: unit tests pass a fake that records the letters.
export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');
export type MailTransport = { sendMail(options: SendMailOptions): Promise<unknown> };

// Builds the message from FRESH data (the event holds only ids) and sends it by email.
// shortcut: SMS goes to the log only; plug a real SMS provider in behind this same class.
type AccountLink = { subject: string; urlConfigKey: string; text: (link: string) => string };

// Emails about the account itself (lesson 25): a link with a one-time token, no orders.
const ACCOUNT_LINKS: Partial<Record<OutboxEventType, AccountLink>> = {
  [OutboxEventType.PasswordResetRequested]: {
    subject: 'Reset your password',
    urlConfigKey: 'mail.passwordResetUrl',
    text: (link) =>
      [
        'Somebody asked to reset the password of your Carambol account.',
        `Open this link within 30 minutes to choose a new password: ${link}`,
        'If it was not you, ignore this email: your password stays the same.',
      ].join('\n'),
  },
  [OutboxEventType.EmailVerificationRequested]: {
    subject: 'Confirm your email',
    urlConfigKey: 'mail.emailVerifyUrl',
    text: (link) =>
      [
        'Please confirm that this email address belongs to you.',
        `Open this link within 24 hours: ${link}`,
        'If you did not create a Carambol account, ignore this email.',
      ].join('\n'),
  },
};

@Injectable()
export class SmtpNotificationSender implements NotificationSender {
  private readonly logger = new Logger(SmtpNotificationSender.name);

  constructor(
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
    private readonly users: UsersService,
    private readonly orders: OrdersService,
    private readonly config: ConfigService,
    private readonly adminEvents: AdminEventsGateway,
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
  // Lesson 24: the admin panel gets a signal about the booking, in real time.
  //   this.adminEvents.notifyClub(clubId, event.type, { clubId, orderIds: payload.orderIds })
  //   clubId: the club of the orders (all orders of one event are in one club): orders[0].table.room.club.id
  //   WHERE: the signal is for the CLUB, not for the user, so the "deleted user -> return" must not stop it.
  //   Load the orders first, notify, and only then do the user part (SMS, email).
  //   A retry after an SMTP error notifies again: harmless, the panel re-reads the list on a signal.
  async send(event: OutboxEvent): Promise<void> {
    if (event.type === OutboxEventType.PhoneCodeRequested) {
      // shortcut: the SMS "provider" is the log, so in development the code is read from the log.
      // A real provider (Twilio, TurboSMS) replaces this line; then the code must never be logged.
      const { userId, code, purpose } = event.payload as PhoneCodePayload;
      const what = purpose === 'login' ? 'login code' : 'phone confirmation code';
      this.logger.log(`SMS to user ${userId}: your Carambol ${what} is ${code}`);
      return;
    }
    const accountLink = ACCOUNT_LINKS[event.type];
    if (accountLink) {
      return this.sendAccountLink(event, accountLink);
    }
    const payload = event.payload as OrderEventPayload;
    const orders = await this.orders.findForNotification(payload.orderIds);
    const clubId = orders[0].table.room.club.id;
    this.adminEvents.notifyClub(clubId, event.type, {
      clubId,
      orderIds: payload.orderIds,
    });
    const user = await this.users.findOneById(payload.userId);
    if (!user) {
      this.logger.warn(`User ${payload.userId} not found, skipping notification ${event.id}`);
      return;
    }

    const { subject, text } = renderMessage(event.type as OrderEventType, orders);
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

  // Lesson 25: the link carries the token itself; it lives as long as its Redis key.
  private async sendAccountLink(event: OutboxEvent, accountLink: AccountLink): Promise<void> {
    const payload = event.payload as AccountLinkPayload;
    const user = await this.users.findOneById(payload.userId);
    if (!user?.email) {
      this.logger.warn(`User ${payload.userId} has no email, skipping notification ${event.id}`);
      return;
    }
    const link = `${this.config.getOrThrow<string>(accountLink.urlConfigKey)}?token=${payload.token}`;
    await this.mail.sendMail({
      from: this.config.getOrThrow<string>('mail.from'),
      to: user.email,
      subject: accountLink.subject,
      text: accountLink.text(link),
      messageId: `<${event.id}@carambol.local>`,
    });
  }
}

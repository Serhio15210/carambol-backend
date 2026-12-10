import { ConfigService } from '@nestjs/config';
import type { SendMailOptions } from 'nodemailer';
import { Order } from '@/modules/orders/entities/order.entity';
import { OrdersService } from '@/modules/orders/orders.service';
import { User } from '@/modules/users/entities/user.entity';
import { UsersService } from '@/modules/users/users.service';
import { OutboxEvent } from './entities/outbox-event.entity';
import { SmtpNotificationSender } from './smtp-notification-sender';
import { OutboxEventType } from './types/outbox-event-type.enum';

const EVENT = {
  id: 'evt-1',
  type: OutboxEventType.OrderReserved,
  payload: { userId: 'u1', orderIds: ['o1'] },
} as unknown as OutboxEvent;

const ORDER = {
  id: 'o1',
  startsAt: new Date('2030-01-07T10:00:00Z'),
  endsAt: new Date('2030-01-07T12:00:00Z'),
  priceCents: 0,
  table: { number: 3, room: { club: { name: 'Demo Club', timezone: 'Europe/Kyiv' } } },
} as unknown as Order;

function setup(user: Partial<User> | null) {
  const letters: SendMailOptions[] = [];
  const mail = {
    fail: false,
    sendMail: jest.fn((options: SendMailOptions) => {
      if (mail.fail) {
        return Promise.reject(new Error('SMTP 421 try again later'));
      }
      letters.push(options);
      return Promise.resolve({});
    }),
  };
  const users = { findOneById: jest.fn().mockResolvedValue(user) };
  const orders = { findForNotification: jest.fn().mockResolvedValue([ORDER]) };
  const config = { getOrThrow: jest.fn().mockReturnValue('Carambol <no-reply@carambol.local>') };
  const sender = new SmtpNotificationSender(
    mail,
    users as unknown as UsersService,
    orders as unknown as OrdersService,
    config as unknown as ConfigService,
  );
  return { sender, mail, letters, users, orders };
}

describe('SmtpNotificationSender.send (your part)', () => {
  it('reads the FRESH user and the orders of the event and sends one email', async () => {
    const { sender, letters, users, orders } = setup({ id: 'u1', email: 'ivan@example.com' });

    await sender.send(EVENT);

    expect(users.findOneById).toHaveBeenCalledWith('u1');
    expect(orders.findForNotification).toHaveBeenCalledWith(['o1']);
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({
      from: 'Carambol <no-reply@carambol.local>',
      to: 'ivan@example.com',
      subject: 'Your booking is confirmed',
    });
    expect(letters[0].text).toContain('Demo Club, table 3: 07/01/2030, 12:00-14:00');
  });

  it('the Message-ID comes from the event id: a retry of the same event carries the same one', async () => {
    const { sender, letters } = setup({ id: 'u1', email: 'ivan@example.com' });

    await sender.send(EVENT);
    await sender.send(EVENT);

    expect(letters[0].messageId).toContain('evt-1');
    expect(letters[1].messageId).toBe(letters[0].messageId);
  });

  it('a deleted user: nothing is sent and NO error (a retry would never help)', async () => {
    const { sender, mail } = setup(null);

    await expect(sender.send(EVENT)).resolves.toBeUndefined();

    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('a user without an email address: no email and no error', async () => {
    const { sender, mail } = setup({ id: 'u1', email: null });

    await expect(sender.send(EVENT)).resolves.toBeUndefined();

    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('the SMTP server fails: the error reaches the worker (so it schedules a retry)', async () => {
    const { sender, mail } = setup({ id: 'u1', email: 'ivan@example.com' });
    mail.fail = true;

    await expect(sender.send(EVENT)).rejects.toThrow('SMTP 421');
  });
});

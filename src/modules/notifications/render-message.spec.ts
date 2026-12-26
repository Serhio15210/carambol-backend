import { Order } from '@/modules/orders/entities/order.entity';
import { OrderEventType, renderMessage } from './render-message';
import { OutboxEventType } from './types/outbox-event-type.enum';

const order = (startsAt: string, endsAt: string, priceCents: number, timezone = 'Europe/Kyiv') =>
  ({
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    priceCents,
    table: { number: 3, room: { club: { name: 'Carambol Demo Club', timezone } } },
  }) as unknown as Order;

describe('renderMessage', () => {
  it('names the club and the table and shows the time in the club time zone (Kyiv is UTC+2 in January)', () => {
    const message = renderMessage(OutboxEventType.OrderReserved, [
      order('2030-01-07T10:00:00Z', '2030-01-07T12:00:00Z', 2000),
    ]);

    expect(message.subject).toBe('Your booking is confirmed');
    expect(message.text).toContain(
      '- Carambol Demo Club, table 3: 07/01/2030, 12:00-14:00 (20.00 USD)',
    );
  });

  it('a free booking shows no price; London is UTC+0 in January', () => {
    const message = renderMessage(OutboxEventType.OrderCancelled, [
      order('2030-01-07T10:00:00Z', '2030-01-07T11:00:00Z', 0, 'Europe/London'),
    ]);

    expect(message.subject).toBe('Your booking was cancelled');
    expect(message.text).toContain('table 3: 07/01/2030, 10:00-11:00');
    expect(message.text).not.toContain('USD');
  });

  it('every event type has its own subject', () => {
    const subjects = Object.values(OutboxEventType)
      .filter(
        (type) =>
          ![
            'password.reset_requested',
            'email.verification_requested',
            'phone.code_requested',
          ].includes(type),
      )
      .map((type) => renderMessage(type as OrderEventType, []).subject);

    expect(new Set(subjects).size).toBe(subjects.length);
  });
});

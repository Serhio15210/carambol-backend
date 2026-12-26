import { Order } from '@/modules/orders/entities/order.entity';
import { OutboxEventType } from './types/outbox-event-type.enum';

export type Message = { subject: string; text: string };

// The events about bookings: account emails (lesson 25) are built elsewhere, they have no orders.
export type OrderEventType = Exclude<
  OutboxEventType,
  | OutboxEventType.PasswordResetRequested
  | OutboxEventType.EmailVerificationRequested
  | OutboxEventType.PhoneCodeRequested
>;

const SUBJECTS: Record<OrderEventType, string> = {
  [OutboxEventType.OrderReserved]: 'Your booking is confirmed',
  [OutboxEventType.OrderCancelled]: 'Your booking was cancelled',
  [OutboxEventType.PaymentExpired]: 'Your booking was not paid in time',
  [OutboxEventType.PaymentRefunded]: 'Your late payment was refunded',
};

const INTROS: Record<OrderEventType, string> = {
  [OutboxEventType.OrderReserved]: 'See you at the table:',
  [OutboxEventType.OrderCancelled]:
    'This booking was cancelled. If you paid for it, the money goes back to your card:',
  [OutboxEventType.PaymentExpired]:
    'The payment did not arrive in time, so the tables were released:',
  [OutboxEventType.PaymentRefunded]:
    'Your payment arrived after the booking had expired, so the money goes back to your card:',
};

// "07/01/2030, 12:00" in the club's own time zone: the customer thinks in the club's local time.
function localTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

// One line per booked table. The orders must come with table.room.club (findForNotification).
// shortcut: English plain text only; add HTML and the user's language when there is a frontend.
export function renderMessage(type: OrderEventType, orders: Order[]): Message {
  const lines = orders.map((order) => {
    const club = order.table.room.club;
    const ends = localTime(order.endsAt, club.timezone).split(', ')[1];
    const price = order.priceCents > 0 ? ` (${(order.priceCents / 100).toFixed(2)} USD)` : '';
    return `- ${club.name}, table ${order.table.number}: ${localTime(order.startsAt, club.timezone)}-${ends}${price}`;
  });
  return { subject: SUBJECTS[type], text: [INTROS[type], ...lines].join('\n') };
}

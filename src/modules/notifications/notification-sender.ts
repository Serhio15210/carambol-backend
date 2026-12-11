import { OutboxEvent } from './entities/outbox-event.entity';

// Turns ONE outbox event into a message for its user and sends it. Throws when it could not:
// the worker then leaves the event for another attempt. Behind a token, like the payment gateway,
// so tests (and later a real email/SMS provider) can be swapped in.
export const NOTIFICATION_SENDER = Symbol('NOTIFICATION_SENDER');

export interface NotificationSender {
  send(event: OutboxEvent): Promise<void>;
}

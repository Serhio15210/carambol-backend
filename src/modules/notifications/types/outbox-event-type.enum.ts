// What happened (a fact, not "which email"). The worker picks the message (email/SMS text) by this type.
export enum OutboxEventType {
  // A booking became reserved: a free booking was created, or a paid one got its payment confirmed.
  OrderReserved = 'order.reserved',
  // A reserved booking was cancelled by its owner or an admin (a paid one also got its share back).
  OrderCancelled = 'order.cancelled',
  // A paid booking was not paid in time: the cron job cancelled it.
  PaymentExpired = 'payment.expired',
  // The money came after the booking had expired: it was given back.
  PaymentRefunded = 'payment.refunded',
  // Somebody asked to reset the password of this account (lesson 25): the email carries the link.
  PasswordResetRequested = 'password.reset_requested',
  // The owner asked to prove the email address (lesson 25): the email carries the link.
  EmailVerificationRequested = 'email.verification_requested',
  // A 6-digit code to prove the phone number (lesson 25): goes by SMS.
  PhoneCodeRequested = 'phone.code_requested',
}

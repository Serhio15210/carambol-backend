// shortcut: the raw token sits in the outbox row until the worker sends the email. It dies with the
// Redis key after 30 minutes, so an old row is useless; store an encrypted token if the outbox lives longer.
// A link in an email (lesson 25): password reset, email verification.
export type AccountLinkPayload = {
  userId: string;
  token: string;
};

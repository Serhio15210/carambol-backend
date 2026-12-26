// shortcut: the raw code sits in the outbox row until the SMS is sent; it is useless after 10 minutes
// (the Redis key is gone) and after 5 wrong attempts.
export type PhoneCodePayload = {
  userId: string;
  code: string;
  // What the code is for (lesson 25): a code is bound to its purpose, a verify code cannot log in.
  purpose: 'verify' | 'login';
};

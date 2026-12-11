// Only references (the student's decision): the worker reads the fresh user contact and booking data
// when it sends, so no personal data is copied into the outbox.
export type OrderEventPayload = {
  userId: string;
  orderIds: string[];
};
